import { Router, type Request, type Response } from 'express';
import { randomBytes } from 'node:crypto';
import { getAuthUser, requireAuth, type AuthUser } from '../auth/middleware';
import { isOverDailyQuota, makeOnModelCall } from '../auth/quota';
import { resolveLLMConfig } from '../llmConfig';
import { mapAgentError } from '../errorMap';
import { runChatTurn } from '../../shared/agent/chatEngine';
import { MAX_MESSAGE_CHARS } from '../../shared/assistant/limits';
import { shouldConsiderAssistant } from '../../shared/assistant/trigger';
import { isTerminalRunStatus } from '../../shared/assistant/types';
import type { AssistantRun, AssistantRunEvent } from '../../shared/assistant/types';
import type { AgeGroup, CanvasArtifact, ChatTurnRequest, PlayZone } from '../../shared/types';
import { planAssistantTurn } from './planner';
import { cancelActiveRun, runPlan } from './executor';
import { runStore } from './runStore';
import { AGE_GROUPS, PLAY_ZONES } from './tools/shared';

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

export function createAssistantRouter(): Router {
  const router = Router();
  router.use(requireAuth);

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
      const ageGroupHint =
        typeof body.ageGroupHint === 'string' && (AGE_GROUPS as string[]).includes(body.ageGroupHint)
          ? (body.ageGroupHint as AgeGroup)
          : undefined;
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
      const llmConfig = resolveLLMConfig({});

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
        // 服务端同样先跑触发判断，防止直接调接口绕过。
        if (!shouldConsiderAssistant(message)) {
          await runSingle();
          return;
        }

        const planned = await planAssistantTurn(
          { message, history, activeArtifact, ageGroupHint, sceneHint, childAliasHint },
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
          llmConfig: resolveLLMConfig({}),
          onModelCall: makeOnModelCall(user)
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

  return router;
}