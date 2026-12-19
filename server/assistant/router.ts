import { Router, type Request, type Response } from 'express';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getAuthUser, requireAuth, type AuthUser } from '../auth/middleware';
import { isOverDailyQuota, makeOnModelCall } from '../auth/quota';
import { getEffectiveLLMConfig } from '../modelConfig/store';
import { mapAgentError } from '../errorMap';
import { classContextToAgeGroup, normalizeClassContext } from '../../shared/classContext';
import { runChatTurn } from '../../shared/agent/chatEngine';
import { MAX_MESSAGE_CHARS } from '../../shared/assistant/limits';
import { shouldConsiderAssistant } from '../../shared/assistant/trigger';
import { isTerminalRunStatus } from '../../shared/assistant/types';
import type { AssistantRun, AssistantRunEvent } from '../../shared/assistant/types';
import type { AgeGroup, CanvasArtifact, ChatTurnRequest, KbSearchResponse, PlayZone } from '../../shared/types';
import { inferClassContext } from './classInfer';
import { planAssistantTurn } from './planner';
import { cancelActiveRun, runPlan } from './executor';
import { runStore } from './runStore';
import { AGE_GROUPS, PLAY_ZONES, type KbToolSearchOutcome } from './tools/shared';
import { exportFilePath } from './tools/exportDoc';
import { buildMemoryContext, captureMemoryFromMessage, rememberSessionContext } from '../memory/store';

type HistoryTurn = { role: 'user' | 'assistant'; content: string };

function sanitizeHistory(raw: unknown): HistoryTurn[] {
  if (!Array.isArray(raw)) return [];
  const out: HistoryTurn[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const role = (item as { role?: unknown }).role;
    const content = (item as { content?: unknown }).content;
    if ((role === 'user' || role === 'assistant') && typeof content === 'string' && content.trim()) {
      out.push({ role, content: content.slice(0, 4000) });
    }
  }
  return out.slice(-12);
}

function sanitizeActiveArtifact(raw: unknown): CanvasArtifact | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const module = (raw as { module?: unknown }).module;
  if (module !== 'lesson-optimizer' && module !== 'observation-tracker' && module !== 'toy-3d-studio') {
    return undefined;
  }
  return raw as CanvasArtifact;
}

function quotaExceededResponse(res: Response, user: AuthUser): boolean {
  if (isOverDailyQuota(user)) {
    res.status(429).json({ ok: false, code: 'QUOTA_EXCEEDED', message: '今天用得太多了，明天再来。' });
    return true;
  }
  return false;
}

function runNotFound(res: Response): void {
  res.status(404).json({ ok: false, code: 'RUN_NOT_FOUND', message: '找不到这个计划，请重新发一次。' });
}

/**
 * searchKnowledge 专用桥：用当前请求的登录 Cookie 在进程内调用服务端 POST /api/kb/search。
 * 工具本身不直接读知识库 JSON，身份只来自当前登录 Cookie。
 */
async function kbSearchViaHttp(
  req: Request,
  input: { query: string; category?: string; topK?: number }
): Promise<KbToolSearchOutcome> {
  const port = req.socket.localPort;
  const cookie = req.headers.cookie ?? '';
  if (!port) return { ok: false, reason: 'unavailable' };
  if (!cookie) return { ok: false, reason: 'unauthorized', status: 401 };
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/api/kb/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        query: input.query,
        ...(input.topK ? { topK: input.topK } : {}),
        ...(input.category ? { categories: [input.category] } : {})
      })
    });
    if (resp.status === 401) return { ok: false, reason: 'unauthorized', status: 401 };
    if (resp.status === 503 || resp.status === 429) return { ok: false, reason: 'unavailable', status: resp.status };
    if (!resp.ok) return { ok: false, reason: 'error', status: resp.status };
    const data = (await resp.json()) as KbSearchResponse;
    return { ok: true, data };
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
}

export function createAssistantRouter(): Router {
  const router = Router();
  router.use(requireAuth);

  /* ---------------- POST /api/assistant/class-context ---------------- */
  /** 班型识别：模型只提出建议（classType/className/classCount/confidence），由前端/教师决定是否采用。 */
  router.post('/class-context', async (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const message = typeof body.message === 'string' ? body.message.trim() : '';
      if (!message) {
        res.status(400).json({ ok: false, code: 'BAD_REQUEST', message: '请输入要识别的内容。' });
        return;
      }
      if (message.length > MAX_MESSAGE_CHARS) {
        res.status(400).json({ ok: false, code: 'BAD_REQUEST', message: `一次最多输入 ${MAX_MESSAGE_CHARS} 个字。` });
        return;
      }
      if (quotaExceededResponse(res, user)) return;
      const history = sanitizeHistory(body.history);
      const suggestion = await inferClassContext(
        { message, history },
        { llmConfig: getEffectiveLLMConfig(), onModelCall: makeOnModelCall(user) }
      );
      res.json({ ok: true, suggestion });
    } catch {
      if (!res.headersSent) {
        res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message: '班型识别暂时不可用，请稍后再试。' });
      }
    }
  });

  /* ---------------- POST /api/assistant/plan ---------------- */
  router.post('/plan', async (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const message = typeof body.message === 'string' ? body.message.trim() : '';
      if (!message) {
        res.status(400).json({ ok: false, code: 'BAD_REQUEST', message: '请输入要发给助手的话。' });
        return;
      }
      if (message.length > MAX_MESSAGE_CHARS) {
        res.status(400).json({
          ok: false,
          code: 'BAD_REQUEST',
          message: `一次最多输入 ${MAX_MESSAGE_CHARS} 个字，请分几次发。`
        });
        return;
      }

      // 只读取规划所需的上下文字段；客户端传来的 llmConfig / apiKey / userId 等一律忽略。
      const conversationId =
        typeof body.conversationId === 'string' && body.conversationId.trim()
          ? body.conversationId.trim().slice(0, 80)
          : undefined;
      const history = sanitizeHistory(body.history);
      const activeArtifact = sanitizeActiveArtifact(body.activeArtifact);
      const classContext = normalizeClassContext(body.classContext);
      // 新任务班型以当前会话 classContext 为准：带了 classContext 就只从它推导年龄段；
      // 仅兼容未带 classContext 的旧单轮请求时才读取 ageGroupHint。
      const rawAgeGroupHint =
        typeof body.ageGroupHint === 'string' && (AGE_GROUPS as string[]).includes(body.ageGroupHint)
          ? (body.ageGroupHint as AgeGroup)
          : undefined;
      const ageGroupHint = classContext ? classContextToAgeGroup(classContext) ?? undefined : rawAgeGroupHint;
      const sceneHint =
        typeof body.sceneHint === 'string' && (PLAY_ZONES as string[]).includes(body.sceneHint)
          ? (body.sceneHint as PlayZone)
          : undefined;
      const childAliasHint =
        typeof body.childAliasHint === 'string' && body.childAliasHint.trim()
          ? body.childAliasHint.trim().slice(0, 20)
          : undefined;
      const allowCreateCompanionActivity = body.allowCreateCompanionActivity === true;

      if (quotaExceededResponse(res, user)) return;
      const onModelCall = makeOnModelCall(user);
      const llmConfig = getEffectiveLLMConfig();

      const reqAbort = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) reqAbort.abort();
      });

      const chatRequest: ChatTurnRequest = {
        message,
        preferredIntent: 'auto',
        ageGroupHint,
        sceneHint,
        childAliasHint,
        allowCreateCompanionActivity,
        history,
        activeArtifact
      };

      const runSingle = async (): Promise<void> => {
        const chat = await runChatTurn(chatRequest, {
          llmConfig,
          signal: reqAbort.signal,
          onModelCall
        });
        if (reqAbort.signal.aborted || res.writableEnded) return;
        res.json({ ok: true, mode: 'single', chat });
      };

      try {
        // 记忆捕获（服务端完成）：会话记忆 + 老师明确说“记住：…”；说“不要记住”时不写长期记忆
        try {
          if (conversationId) {
            rememberSessionContext(user.id, { sessionId: conversationId, history, message });
          }
          captureMemoryFromMessage(user.id, message, {
            ...(conversationId ? { sessionId: conversationId } : {}),
            ...(classContext ? { classContext } : {}),
            ...(childAliasHint ? { childAlias: childAliasHint } : {})
          });
        } catch {
          // 记忆失败不影响本轮规划
        }

        // 相关长期记忆（只注入当前账号且相关的教师/班级/同学/会话记忆，限长 600 字）
        const relevantMemory = buildMemoryContext(user.id, {
          ...(conversationId ? { sessionId: conversationId } : {}),
          ...(classContext ? { classContext } : {}),
          ...(childAliasHint ? { childAlias: childAliasHint } : {})
        });

        // 服务端同样先跑触发判断，防止直接调接口绕过。
        if (!shouldConsiderAssistant(message)) {
          await runSingle();
          return;
        }

        const planned = await planAssistantTurn(
          { message, history, activeArtifact, ageGroupHint, sceneHint, childAliasHint, classContext, memoryContext: relevantMemory },
          { llmConfig, signal: reqAbort.signal, onModelCall }
        );
        if (reqAbort.signal.aborted || res.writableEnded) return;

        if (planned.kind === 'single') {
          await runSingle();
          return;
        }
        if (planned.kind === 'clarify') {
          res.json({
            ok: true,
            mode: 'clarify',
            reply: planned.plan.reply || planned.plan.missing[0]?.question || '',
            missing: planned.plan.missing
          });
          return;
        }

        const now = new Date().toISOString();
        const run: AssistantRun = {
          runId: `run_${randomBytes(6).toString('hex')}`,
          userId: user.id,
          ...(conversationId ? { conversationId } : {}),
          ...(classContext ? { classContext } : {}),
          llmConfigVersion: llmConfig.configVersion,
          status: 'planned',
          plan: planned.plan,
          steps: planned.plan.steps.map((step) => ({ stepId: step.id, status: 'pending' as const })),
          createdAt: now,
          updatedAt: now
        };
        await runStore.create(run);
        res.json({ ok: true, mode: 'plan', runId: run.runId, plan: run.plan, run });
      } catch (err) {
        if (reqAbort.signal.aborted) return;
        const mapped = mapAgentError(err);
        if (!res.headersSent) {
          res.status(mapped.status).json({ ok: false, code: mapped.code, message: mapped.message });
        }
      }
    } catch {
      if (!res.headersSent) {
        res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message: '服务暂时不可用，请稍后再试。' });
      }
    }
  });

  /* ---------------- POST /api/assistant/run (SSE) ---------------- */
  router.post('/run', async (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const runId = typeof body.runId === 'string' ? body.runId : '';
      const idempotencyKey = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
      if (!runId || !idempotencyKey) {
        res.status(400).json({ ok: false, code: 'BAD_REQUEST', message: '请求内容不完整，请重新发一次。' });
        return;
      }

      const run = await runStore.get(user.id, runId);
      if (!run) {
        runNotFound(res);
        return;
      }

      if (await runStore.existsActiveByUser(user.id, run.runId)) {
        res.status(409).json({
          ok: false,
          code: 'ANOTHER_RUN_ACTIVE',
          message: '上一个计划还没做完，请等它结束，或者先点「取消」。'
        });
        return;
      }
      if (run.status === 'running') {
        res.status(409).json({ ok: false, code: 'RUN_ALREADY_RUNNING', message: '这个计划正在处理中，请稍等。' });
        return;
      }
      if (run.status === 'awaiting_confirmation') {
        res.status(409).json({
          ok: false,
          code: 'CONFIRMATION_REQUIRED',
          message: '这一步需要您先确认，确认后才会继续。'
        });
        return;
      }

      // 终态 run：只回放，不记录幂等键；未开始的 run 记录幂等键。
      if (!isTerminalRunStatus(run.status)) {
        run.idempotencyKey = idempotencyKey;
        delete run.cancelReason;
        await runStore.save(run);
      }

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      if (typeof (res as { flushHeaders?: () => void }).flushHeaders === 'function') {
        (res as unknown as { flushHeaders: () => void }).flushHeaders();
      }

      const abortCtrl = new AbortController();
      let clientClosed = false;
      res.on('close', () => {
        if (!res.writableEnded) {
          clientClosed = true;
          abortCtrl.abort();
        }
      });
      const emit = (event: AssistantRunEvent): void => {
        if (clientClosed || res.writableEnded) return;
        res.write(`event: ${event.event}\n`);
        res.write(`data: ${JSON.stringify(event.data)}\n\n`);
      };

      try {
        await runPlan({
          run,
          user: { id: user.id },
          signal: abortCtrl.signal,
          emit,
          llmConfig: getEffectiveLLMConfig(run.llmConfigVersion),
          onModelCall: makeOnModelCall(user),
          kbSearch: (input) => kbSearchViaHttp(req, input)
        });
      } catch (err) {
        const mapped = mapAgentError(err);
        emit({ event: 'error', data: { code: mapped.code, message: mapped.message, retryable: false } });
      } finally {
        if (!res.writableEnded) res.end();
      }
    } catch {
      if (!res.headersSent) {
        res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message: '服务暂时不可用，请稍后再试。' });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  /* ---------------- GET /api/assistant/runs/:runId ---------------- */
  router.get('/runs/:runId', async (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const run = await runStore.get(user.id, String(req.params.runId ?? ''));
      if (!run) {
        runNotFound(res);
        return;
      }
      res.json({ ok: true, run });
    } catch {
      res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message: '服务暂时不可用，请稍后再试。' });
    }
  });

  /* ---------------- POST /api/assistant/runs/:runId/cancel ---------------- */
  router.post('/runs/:runId/cancel', async (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const runId = String(req.params.runId ?? '');
      const run = await runStore.get(user.id, runId);
      if (!run) {
        runNotFound(res);
        return;
      }
      if (isTerminalRunStatus(run.status)) {
        res.json({ ok: true, run });
        return;
      }

      const wasActive = cancelActiveRun(run.runId, 'user_cancelled');
      const now = new Date().toISOString();
      for (const state of run.steps) {
        if (state.status === 'pending' || (wasActive && state.status === 'running')) {
          state.status = 'cancelled';
          state.reason = 'cancelled';
          state.finishedAt = now;
        }
      }
      run.status = 'cancelled';
      run.cancelReason = 'user_cancelled';
      await runStore.save(run);
      res.json({ ok: true, run });
    } catch {
      res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message: '服务暂时不可用，请稍后再试。' });
    }
  });

  /* ---------------- POST /api/assistant/runs/:runId/confirm ---------------- */
  /** 教师确认/取消需要确认的步骤（写档案、收藏方案、导出文档）。重复提交幂等。 */
  router.post('/runs/:runId/confirm', async (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const runId = String(req.params.runId ?? '');
      const run = await runStore.get(user.id, runId);
      if (!run) {
        runNotFound(res);
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const stepId = typeof body.stepId === 'string' ? body.stepId : '';
      const decision = body.decision === 'cancel' ? 'cancel' : body.decision === 'approve' ? 'approve' : '';
      if (!stepId || !decision) {
        res.status(400).json({ ok: false, code: 'BAD_REQUEST', message: '请求内容不完整。' });
        return;
      }
      const state = run.steps.find((s) => s.stepId === stepId);
      if (!state) {
        res.status(404).json({ ok: false, code: 'STEP_NOT_FOUND', message: '找不到这一步。' });
        return;
      }
      // 幂等：已完成的步骤再次确认 → 直接返回当前快照，不重复执行
      if (state.status === 'completed' || state.status === 'cancelled') {
        res.json({ ok: true, run });
        return;
      }
      if (run.status === 'running') {
        res.status(409).json({ ok: false, code: 'RUN_ALREADY_RUNNING', message: '这个计划正在处理中，请稍等。' });
        return;
      }
      const now = new Date().toISOString();
      if (decision === 'approve') {
        if (state.status !== 'awaiting_confirm' && state.confirmed !== true) {
          res.status(409).json({ ok: false, code: 'NOT_AWAITING_CONFIRM', message: '这一步现在不需要确认。' });
          return;
        }
        state.confirmed = true;
        state.confirmedAt = state.confirmedAt ?? now;
        if (state.status === 'awaiting_confirm') state.status = 'pending';
        if (run.status === 'awaiting_confirmation' || run.status === 'partially_completed' || run.status === 'failed') {
          run.status = 'planned';
        }
        await runStore.save(run);
        res.json({ ok: true, run });
        return;
      }
      // cancel：这一步以及后面还没做的步骤全部取消，run 置 cancelled
      for (const s of run.steps) {
        if (s.stepId === stepId || s.status === 'pending' || s.status === 'awaiting_confirm') {
          if (s.status !== 'completed' && s.status !== 'cancelled') {
            s.status = 'cancelled';
            s.reason = 'user_cancelled';
            s.finishedAt = now;
          }
        }
      }
      run.status = 'cancelled';
      run.cancelReason = 'user_cancelled';
      run.updatedAt = now;
      await runStore.save(run);
      res.json({ ok: true, run });
    } catch {
      res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message: '服务暂时不可用，请稍后再试。' });
    }
  });

  /* ---------------- POST /api/assistant/runs/:runId/resume ---------------- */
  /** needs_input 回答后从原步骤继续：把补充内容填进缺失参数，步骤恢复 pending，由 /run 接着执行。 */
  router.post('/runs/:runId/resume', async (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const runId = String(req.params.runId ?? '');
      const run = await runStore.get(user.id, runId);
      if (!run) {
        runNotFound(res);
        return;
      }
      if (run.status === 'running') {
        res.status(409).json({ ok: false, code: 'RUN_ALREADY_RUNNING', message: '这个计划正在处理中，请稍等。' });
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const requestedStepId = typeof body.stepId === 'string' ? body.stepId : '';
      const target = requestedStepId
        ? run.steps.find((s) => s.stepId === requestedStepId && s.status === 'needs_input')
        : run.steps.find((s) => s.status === 'needs_input');
      if (!target) {
        res.status(409).json({ ok: false, code: 'NOT_NEEDS_INPUT', message: '这个计划现在不需要补充信息。' });
        return;
      }
      const planStep = run.plan.steps.find((s) => s.id === target.stepId);
      if (!planStep) {
        runNotFound(res);
        return;
      }
      const answers =
        body.answers && typeof body.answers === 'object' && !Array.isArray(body.answers)
          ? (body.answers as Record<string, unknown>)
          : {};
      const inputText = typeof body.input === 'string' ? body.input.trim() : '';
      const missingFields = target.error?.missingFields ?? [];
      const filled: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(answers)) {
        if (v !== undefined && v !== null && String(v).trim() !== '') filled[k] = v;
      }
      if (inputText) {
        const candidates = missingFields.filter((f) => filled[f] === undefined);
        if (candidates.length === 1) {
          filled[candidates[0]] = inputText;
        } else if (candidates.length === 0 && missingFields.length === 0) {
          // 没有声明缺失字段时，优先填 rawText / query
          filled[Object.prototype.hasOwnProperty.call(planStep.args, 'rawText') ? 'rawText' : 'query'] = inputText;
        } else if (candidates.length > 1) {
          res.status(400).json({
            ok: false,
            code: 'NEEDS_INPUT_FIELDS',
            message: `这一步还缺 ${candidates.join('、')}，请分项补充。`,
            missingFields: candidates
          });
          return;
        }
      }
      if (Object.keys(filled).length === 0) {
        res.status(400).json({ ok: false, code: 'BAD_REQUEST', message: '请补充需要的信息后再继续。' });
        return;
      }
      planStep.args = { ...planStep.args, ...filled };
      target.status = 'pending';
      delete target.error;
      delete target.finishedAt;
      if (run.status !== 'planned') run.status = 'planned';
      run.updatedAt = new Date().toISOString();
      await runStore.save(run);
      res.json({ ok: true, run });
    } catch {
      res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message: '服务暂时不可用，请稍后再试。' });
    }
  });

  /* ---------------- GET /api/assistant/exports/:exportId ---------------- */
  /** 导出文档下载：只能下载当前登录账号自己的导出文件。 */
  router.get('/exports/:exportId', (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const exportId = String(req.params.exportId ?? '');
      const format = req.query.format === 'txt' ? 'txt' : 'md';
      let file: string;
      try {
        file = exportFilePath(user.id, exportId, format);
      } catch {
        res.status(404).json({ ok: false, code: 'NOT_FOUND', message: '找不到这份导出文档。' });
        return;
      }
      if (!fs.existsSync(file)) {
        res.status(404).json({ ok: false, code: 'NOT_FOUND', message: '找不到这份导出文档。' });
        return;
      }
      const fileName = `export-${exportId}.${format}`;
      res.setHeader('Content-Type', format === 'txt' ? 'text/plain; charset=utf-8' : 'text/markdown; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`);
      res.send(fs.readFileSync(file));
    } catch {
      res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message: '下载失败，请稍后再试。' });
    }
  });

  return router;
}