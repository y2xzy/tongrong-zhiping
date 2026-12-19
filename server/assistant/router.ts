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
import { createModelRequestId } from '../../shared/agent/modelDiagnostics';
import { makeEvidenceSearchForUser } from '../kb/evidenceService';
import { MAX_MESSAGE_CHARS } from '../../shared/assistant/limits';
import { shouldConsiderAssistant } from '../../shared/assistant/trigger';
import { isTerminalRunStatus } from '../../shared/assistant/types';
import type {
  AssistantRun,
  AssistantRunEvent,
  AssistantRunEventRecord as EventRecord
} from '../../shared/assistant/types';
import type { AgeGroup, CanvasArtifact, ChatTurnRequest, PlayZone } from '../../shared/types';
import { inferClassContext } from './classInfer';
import { planAssistantTurn } from './planner';
import {
  appendRunEvent,
  buildFallbackReplayRecords,
  makeStepEventData,
  makeStepIdempotencyKey,
  makeSummaryEvent,
  snapshotRunWithoutEvents
} from './runEvents';
import { runStore, findRunOwner } from './runStore';
import {
  clearInputPauseTimer,
  enqueueAndLaunchRunLocked,
  hasActiveExecutionForUser,
  isExecutionActive,
  pauseExpiredInputRun,
  publishRunEvent,
  requestCancelActiveRun,
  subscribeRunEvents,
  waitForExecution,
  withRunLock
} from './runManager';
import { AGE_GROUPS, PLAY_ZONES } from './tools/shared';
import { EXPORT_RETENTION_DAYS } from '../../shared/privacy/dataPolicy';
import { appendPrivacyAudit } from '../privacy/audit';
import { isTombstoned } from '../privacy/tombstones';
import { exportFilePath, exportsDirForUser, purgeExpiredExports } from './tools/exportDoc';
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

async function runNotFoundFor(
  res: Response,
  user: AuthUser,
  runId: string
): Promise<void> {
  const owner = await findRunOwner(runId).catch(() => null);
  if (owner && owner !== user.id) {
    appendPrivacyAudit({
      action: 'authz_denied',
      actorUserId: user.id,
      actorUsername: user.username,
      ownerUserId: owner,
      resourceType: 'run',
      resourceId: runId,
      outcome: 'denied'
    });
  }
  runNotFound(res);
}

/* -------------------------- SSE 事件流（带 seq / 游标 / 断线只取消订阅） -------------------------- */

function parseCursor(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, Math.floor(raw));
  if (typeof raw === 'string' && raw.trim() !== '') {
    const n = Number(raw.trim());
    if (Number.isFinite(n) && n >= 0) return Math.floor(n);
  }
  return 0;
}

function collectRunRecords(run: AssistantRun): EventRecord[] {
  const events = Array.isArray(run.events) ? [...run.events].sort((a, b) => a.seq - b.seq) : [];
  if (events.length > 0) return events;
  const canFallback =
    isTerminalRunStatus(run.status) ||
    run.status === 'awaiting_confirmation' ||
    run.status === 'needs_input' ||
    run.status === 'paused';
  return canFallback ? buildFallbackReplayRecords(run) : [];
}

function openSseHeaders(res: Response): void {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof (res as { flushHeaders?: () => void }).flushHeaders === 'function') {
    (res as unknown as { flushHeaders: () => void }).flushHeaders();
  }
}

function writeSseRecord(res: Response, record: EventRecord): void {
  if (res.writableEnded) return;
  // id 行供 EventSource Last-Event-ID 游标；data 内附带 seq 供 fetch 解析端去重
  res.write(`id: ${record.seq}\n`);
  res.write(`event: ${record.event}\n`);
  res.write(`data: ${JSON.stringify({ ...record.data, seq: record.seq })}\n\n`);
}

/**
 * 从 cursor（已收到的最大 seq）开始回放持久事件，并接续 live 订阅。
 * 客户端断开只清理订阅与定时器，绝不取消服务端正在执行的任务。
 */
async function streamRunSse(
  req: Request,
  res: Response,
  userId: string,
  runId: string,
  initialCursor: number
): Promise<void> {
  openSseHeaders(res);

  let ended = false;
  let lastSeq = initialCursor;
  let replaying = true;
  let unsubscribe: (() => void) | null = null;
  let heartbeat: NodeJS.Timeout | null = null;
  let watcher: NodeJS.Timeout | null = null;

  const cleanup = () => {
    if (unsubscribe) {
      unsubscribe();
      unsubscribe = null;
    }
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
    if (watcher) {
      clearInterval(watcher);
      watcher = null;
    }
  };
  const finish = () => {
    if (ended) return;
    ended = true;
    cleanup();
    if (!res.writableEnded) res.end();
  };

  // 断开连接（关闭标签页/刷新/网络断）：只标记流结束并清理订阅，不 abort 后台任务
  req.on('close', () => {
    if (!ended) {
      ended = true;
      cleanup();
    }
  });
  res.on('close', () => {
    if (!ended) {
      ended = true;
      cleanup();
    }
  });

  const send = (record: EventRecord): void => {
    if (ended || res.writableEnded) return;
    if (!record || typeof record.seq !== 'number' || record.seq <= lastSeq) return;
    lastSeq = record.seq;
    writeSseRecord(res, record);
  };

  const pending: EventRecord[] = [];
  unsubscribe = subscribeRunEvents(runId, (record) => {
    if (ended) return;
    if (replaying) {
      pending.push(record);
      return;
    }
    if (record.seq <= lastSeq) return;
    send(record);
    if (record.event === 'summary') finish();
  });

  heartbeat = setInterval(() => {
    if (!ended && !res.writableEnded) res.write(': ping\n\n');
  }, 15_000);
  heartbeat.unref?.();

  try {
    const fresh = await runStore.get(userId, runId);
    if (!fresh) {
      finish();
      return;
    }
    for (const record of collectRunRecords(fresh)) send(record);

    replaying = false;
    const buffered = pending.sort((a, b) => a.seq - b.seq);
    pending.length = 0;
    for (const record of buffered) {
      if (record.seq <= lastSeq) continue;
      send(record);
      if (record.event === 'summary') {
        finish();
        return;
      }
    }
    if (ended) return;

    if (!isExecutionActive(runId)) {
      // 回放期间执行可能刚好收口：补读一次持久日志，避免漏掉最后的事件
      const latest = await runStore.get(userId, runId).catch(() => null);
      if (latest) {
        for (const record of collectRunRecords(latest)) {
          if (record.seq > lastSeq) send(record);
        }
      }
      finish();
      return;
    }

    // 本进程有活跃执行：等执行结束或收到 live summary；兜底轮询防止 summary 恰好落在回放与订阅之间
    watcher = setInterval(() => {
      if (ended) return;
      if (isExecutionActive(runId)) return;
      void (async () => {
        if (ended) return;
        const latest = await runStore.get(userId, runId).catch(() => null);
        if (latest && !ended) {
          for (const record of collectRunRecords(latest)) {
            if (record.seq > lastSeq) {
              send(record);
              if (record.event === 'summary') {
                finish();
                return;
              }
            }
          }
        }
        finish();
      })();
    }, 150);
    watcher.unref?.();
  } catch {
    finish();
  }
}

function appendCancellationEvents(run: AssistantRun): EventRecord[] {
  const records: EventRecord[] = [];
  records.push(
    appendRunEvent(run, { event: 'plan', data: snapshotRunWithoutEvents(run) as AssistantRun })
  );
  for (const state of run.steps) {
    records.push(
      appendRunEvent(run, {
        event: 'step',
        data: makeStepEventData(run.runId, state)
      } as AssistantRunEvent)
    );
  }
  records.push(appendRunEvent(run, makeSummaryEvent(run)));
  return records;
}

async function persistAndPublishRecords(run: AssistantRun, records: EventRecord[]): Promise<void> {
  await runStore.save(run);
  for (const record of records) publishRunEvent(run.runId, record);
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
      const requestId = createModelRequestId();
      const suggestion = await inferClassContext(
        { message, history },
        { llmConfig: getEffectiveLLMConfig(), onModelCall: makeOnModelCall(user), requestId }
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
      const customScene =
        typeof body.customScene === 'string' && body.customScene.trim()
          ? body.customScene.trim().slice(0, 40)
          : undefined;
      const allowCreateCompanionActivity = body.allowCreateCompanionActivity === true;

      if (quotaExceededResponse(res, user)) return;
      const onModelCall = makeOnModelCall(user);
      const llmConfig = getEffectiveLLMConfig();
      const requestId = createModelRequestId();

      const reqAbort = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) reqAbort.abort();
      });

      const chatRequest: ChatTurnRequest = {
        message,
        preferredIntent: 'auto',
        ageGroupHint,
        sceneHint,
        ...(customScene ? { customScene } : {}),
        childAliasHint,
        allowCreateCompanionActivity,
        history,
        activeArtifact
      };

      const runSingle = async (): Promise<void> => {
        const chat = await runChatTurn(chatRequest, {
          llmConfig,
          evidenceSearch: makeEvidenceSearchForUser(user.id),
          signal: reqAbort.signal,
          onModelCall,
          requestId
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
          {
            message,
            history,
            activeArtifact,
            ageGroupHint,
            sceneHint,
            ...(customScene ? { customScene } : {}),
            childAliasHint,
            classContext,
            memoryContext: relevantMemory
          },
          { llmConfig, signal: reqAbort.signal, onModelCall, requestId }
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
        const runId = `run_${randomBytes(6).toString('hex')}`;
        const run: AssistantRun = {
          runId,
          userId: user.id,
          ...(conversationId ? { conversationId } : {}),
          ...(classContext ? { classContext } : {}),
          llmConfigVersion: llmConfig.configVersion,
          status: 'planned',
          plan: planned.plan,
          steps: planned.plan.steps.map((step) => ({
            stepId: step.id,
            status: 'pending' as const,
            idempotencyKey: makeStepIdempotencyKey(runId, step.id),
            attempts: 0
          })),
          planVersion: 1,
          retryCount: 0,
          recoveryCount: 0,
          eventSeq: 0,
          events: [],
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
  /**
   * 启动任务并订阅事件流；也支持对终态 run 做事件回放（带 cursor/Last-Event-ID）。
   * 任务在后台执行，SSE 断开不会取消服务端任务。
   */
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
      const cursor = Math.max(
        parseCursor(body.cursor),
        parseCursor(req.headers['last-event-id'])
      );

      type Decision =
        | { kind: 'error'; status: number; code: string; message: string }
        | { kind: 'stream'; run: AssistantRun };

      // 账号级互斥：同一账号同一时刻只允许一个启动决策，避免并发 /run 同时通过活跃任务预检
      const decision: Decision = await withRunLock(`user-run-start:${user.id}`, () =>
        withRunLock(runId, async () => {
        const run = await runStore.get(user.id, runId);
        if (!run) return { kind: 'error', status: 404, code: 'RUN_NOT_FOUND', message: '找不到这个计划，请重新发一次。' };

        if (run.status === 'running' || run.status === 'queued' || isExecutionActive(runId)) {
          return {
            kind: 'error',
            status: 409,
            code: 'RUN_ALREADY_RUNNING',
            message: '这个计划正在处理中，请稍等。'
          };
        }
        if ((await runStore.existsActiveByUser(user.id, run.runId)) || hasActiveExecutionForUser(user.id, run.runId)) {
          return {
            kind: 'error',
            status: 409,
            code: 'ANOTHER_RUN_ACTIVE',
            message: '上一个计划还没做完，请等它结束，或者先点「取消」。'
          };
        }
        if (run.status === 'awaiting_confirmation') {
          return {
            kind: 'error',
            status: 409,
            code: 'CONFIRMATION_REQUIRED',
            message: '这一步需要您先确认，确认后才会继续。'
          };
        }
        if (run.status === 'needs_input' || run.status === 'paused') {
          return {
            kind: 'error',
            status: 409,
            code: 'RESUME_REQUIRED',
            message: '这个计划在等您补充信息，补充后点「继续完成计划」才会接着做。'
          };
        }
        if (isTerminalRunStatus(run.status)) {
          return { kind: 'stream', run };
        }
        if (run.status !== 'planned') {
          return {
            kind: 'error',
            status: 409,
            code: 'RUN_NOT_STARTABLE',
            message: '这个计划现在不能开始，请重新发一次。'
          };
        }

        run.idempotencyKey = idempotencyKey;
        delete run.cancelReason;
        await enqueueAndLaunchRunLocked(user, run);
        return { kind: 'stream', run };
        })
      );

      if (decision.kind === 'error') {
        res.status(decision.status).json({ ok: false, code: decision.code, message: decision.message });
        return;
      }
      await streamRunSse(req, res, user.id, runId, cursor);
    } catch {
      if (!res.headersSent) {
        res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message: '服务暂时不可用，请稍后再试。' });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  /* ---------------- GET /api/assistant/runs/:runId/events (SSE 重连/刷新恢复) ---------------- */
  router.get('/runs/:runId/events', async (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const runId = String(req.params.runId ?? '');
      const run = await pauseExpiredInputRun(user.id, runId);
      if (!run) {
        await runNotFoundFor(res, user, runId);
        return;
      }
      const cursor = Math.max(
        parseCursor(req.query.cursor),
        parseCursor(req.headers['last-event-id'])
      );
      await streamRunSse(req, res, user.id, runId, cursor);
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
      const runId = String(req.params.runId ?? '');
      const run = await pauseExpiredInputRun(user.id, runId);
      if (!run) {
        await runNotFoundFor(res, user, runId);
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
      const initial = await runStore.get(user.id, runId);
      if (!initial) {
        await runNotFoundFor(res, user, runId);
        return;
      }
      if (isTerminalRunStatus(initial.status)) {
        res.json({ ok: true, run: initial });
        return;
      }

      const wasActive = requestCancelActiveRun(runId, 'user_cancelled');
      if (wasActive) {
        await waitForExecution(runId, 6000);
        const after = await runStore.get(user.id, runId);
        if (after && isTerminalRunStatus(after.status)) {
          res.json({ ok: true, run: after });
          return;
        }
      }

      const cancelled = await withRunLock(runId, async () => {
        const run = await runStore.get(user.id, runId);
        if (!run) return null;
        if (isTerminalRunStatus(run.status)) return run;
        if (isExecutionActive(runId)) {
          requestCancelActiveRun(runId, 'user_cancelled');
          return null;
        }
        const now = new Date().toISOString();
        for (const state of run.steps) {
          if (
            state.status === 'pending' ||
            state.status === 'awaiting_confirm' ||
            state.status === 'needs_input' ||
            state.status === 'running'
          ) {
            state.status = 'cancelled';
            state.reason = 'cancelled';
            state.finishedAt = now;
          }
        }
        run.status = 'cancelled';
        run.cancelReason = 'user_cancelled';
        run.errorCategory = 'user_cancelled';
        run.currentStepId = undefined;
        run.lease = null;
        clearInputPauseTimer(runId);
        run.updatedAt = now;
        const records = appendCancellationEvents(run);
        await persistAndPublishRecords(run, records);
        return run;
      });

      if (!cancelled) {
        await waitForExecution(runId, 6000);
        const after = await runStore.get(user.id, runId);
        if (!after) {
          await runNotFoundFor(res, user, runId);
          return;
        }
        res.json({ ok: true, run: after });
        return;
      }
      res.json({ ok: true, run: cancelled });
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
      const body = (req.body ?? {}) as Record<string, unknown>;
      const stepId = typeof body.stepId === 'string' ? body.stepId : '';
      const decision = body.decision === 'cancel' ? 'cancel' : body.decision === 'approve' ? 'approve' : '';
      if (!stepId || !decision) {
        res.status(400).json({ ok: false, code: 'BAD_REQUEST', message: '请求内容不完整。' });
        return;
      }

      type ConfirmResult =
        | { kind: 'json'; status: number; payload: Record<string, unknown> }
        | { kind: 'ok'; run: AssistantRun };

      const result: ConfirmResult = await withRunLock(runId, async () => {
        const run = await runStore.get(user.id, runId);
        if (!run) return { kind: 'json', status: 404, payload: { ok: false, code: 'RUN_NOT_FOUND', message: '找不到这个计划，请重新发一次。' } };
        const state = run.steps.find((s) => s.stepId === stepId);
        if (!state) return { kind: 'json', status: 404, payload: { ok: false, code: 'STEP_NOT_FOUND', message: '找不到这一步。' } };
        // 幂等：已完成的步骤再次确认 → 直接返回当前快照，不重复执行
        if (state.status === 'completed' || state.status === 'cancelled') {
          return { kind: 'ok', run };
        }
        // 幂等：教师已经确认过该步骤（包括已进入执行/已完成）再次提交确认 → 返回当前快照，不再改状态或追加事件
        if (decision === 'approve' && state.confirmed === true) {
          return { kind: 'ok', run };
        }
        if (run.status === 'running' || run.status === 'queued' || isExecutionActive(runId)) {
          return { kind: 'json', status: 409, payload: { ok: false, code: 'RUN_ALREADY_RUNNING', message: '这个计划正在处理中，请稍等。' } };
        }
        const now = new Date().toISOString();
        if (decision === 'approve') {
          if (state.status !== 'awaiting_confirm' && state.confirmed !== true) {
            return { kind: 'json', status: 409, payload: { ok: false, code: 'NOT_AWAITING_CONFIRM', message: '这一步现在不需要确认。' } };
          }
          state.confirmed = true;
          state.confirmedAt = state.confirmedAt ?? now;
          const confirmedTool = run.plan.steps.find((item) => item.id === stepId)?.tool;
          if (confirmedTool === 'exportDoc') {
            const fields = (state.data as { confirm?: { sensitiveFields?: unknown } } | undefined)?.confirm?.sensitiveFields;
            appendPrivacyAudit({
              action: 'export_confirm',
              actorUserId: user.id,
              actorUsername: user.username,
              resourceType: 'run',
              resourceId: run.runId,
              outcome: 'allowed',
              detail: {
                stepId,
                decision,
                sensitiveFields: Array.isArray(fields) ? fields.join(',') : ''
              }
            });
          }
          if (state.status === 'awaiting_confirm') state.status = 'pending';
          if (run.status === 'awaiting_confirmation' || run.status === 'partially_completed' || run.status === 'failed') {
            run.status = 'planned';
            run.planVersion = (run.planVersion ?? 1) + 1;
            delete run.errorCategory;
          }
          run.updatedAt = now;
          await runStore.save(run);
          return { kind: 'ok', run };
        }

        // cancel：这一步以及后面还没做的步骤全部取消，run 置 cancelled
        for (const s of run.steps) {
          if (s.stepId === stepId || s.status === 'pending' || s.status === 'awaiting_confirm' || s.status === 'needs_input') {
            if (s.status !== 'completed' && s.status !== 'cancelled') {
              s.status = 'cancelled';
              s.reason = 'user_cancelled';
              s.finishedAt = now;
            }
          }
        }
        run.status = 'cancelled';
        run.cancelReason = 'user_cancelled';
        run.errorCategory = 'user_cancelled';
        run.currentStepId = undefined;
        run.lease = null;
        clearInputPauseTimer(runId);
        run.updatedAt = now;
        const records = appendCancellationEvents(run);
        await persistAndPublishRecords(run, records);
        return { kind: 'ok', run };
      });

      if (result.kind === 'json') {
        res.status(result.status).json(result.payload);
        return;
      }
      res.json({ ok: true, run: result.run });
    } catch {
      res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message: '服务暂时不可用，请稍后再试。' });
    }
  });

  /* ---------------- POST /api/assistant/runs/:runId/resume ---------------- */
  /** needs_input / paused 回答后从原步骤继续：把补充内容填进缺失参数，步骤恢复 pending，由 /run 接着执行。 */
  router.post('/runs/:runId/resume', async (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const runId = String(req.params.runId ?? '');
      const body = (req.body ?? {}) as Record<string, unknown>;

      type ResumeResult =
        | { kind: 'json'; status: number; payload: Record<string, unknown> }
        | { kind: 'ok'; run: AssistantRun };

      const result: ResumeResult = await withRunLock(runId, async () => {
        const run = await runStore.get(user.id, runId);
        if (!run) return { kind: 'json', status: 404, payload: { ok: false, code: 'RUN_NOT_FOUND', message: '找不到这个计划，请重新发一次。' } };
        const requestedStepId = typeof body.stepId === 'string' ? body.stepId : '';
        // 幂等：刚 resume 完、计划尚未重新执行前重复提交 → 返回同一快照，不再增加 planVersion 或重复改参数
        if (run.status === 'planned' && run.resumedAt) {
          const alreadyResumed = requestedStepId
            ? run.steps.find((s) => s.stepId === requestedStepId && s.status === 'pending')
            : run.steps.find((s) => s.stepId === run.currentStepId && s.status === 'pending') ??
              run.steps.find((s) => s.status === 'pending');
          if (alreadyResumed) return { kind: 'ok', run };
        }
        if (run.status === 'running' || run.status === 'queued' || isExecutionActive(runId)) {
          return { kind: 'json', status: 409, payload: { ok: false, code: 'RUN_ALREADY_RUNNING', message: '这个计划正在处理中，请稍等。' } };
        }
        const target = requestedStepId
          ? run.steps.find((s) => s.stepId === requestedStepId && s.status === 'needs_input')
          : run.steps.find((s) => s.status === 'needs_input');
        if (!target) {
          return { kind: 'json', status: 409, payload: { ok: false, code: 'NOT_NEEDS_INPUT', message: '这个计划现在不需要补充信息。' } };
        }
        const planStep = run.plan.steps.find((s) => s.id === target.stepId);
        if (!planStep) {
          return { kind: 'json', status: 404, payload: { ok: false, code: 'RUN_NOT_FOUND', message: '找不到这个计划，请重新发一次。' } };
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
            return {
              kind: 'json',
              status: 400,
              payload: {
                ok: false,
                code: 'NEEDS_INPUT_FIELDS',
                message: `这一步还缺 ${candidates.join('、')}，请分项补充。`,
                missingFields: candidates
              }
            };
          }
        }
        if (Object.keys(filled).length === 0) {
          return { kind: 'json', status: 400, payload: { ok: false, code: 'BAD_REQUEST', message: '请补充需要的信息后再继续。' } };
        }

        const now = new Date().toISOString();
        planStep.args = { ...planStep.args, ...filled };
        target.status = 'pending';
        delete target.error;
        delete target.finishedAt;
        delete run.needsInputSince;
        delete run.pausedAt;
        delete run.pauseReason;
        delete run.errorCategory;
        run.resumedAt = now;
        run.planVersion = (run.planVersion ?? 1) + 1;
        run.status = 'planned';
        run.lease = null;
        run.updatedAt = now;
        clearInputPauseTimer(runId);
        await runStore.save(run);
        return { kind: 'ok', run };
      });

      if (result.kind === 'json') {
        res.status(result.status).json(result.payload);
        return;
      }
      res.json({ ok: true, run: result.run });
    } catch {
      res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message: '服务暂时不可用，请稍后再试。' });
    }
  });

  /* ---------------- GET /api/assistant/exports/:exportId ---------------- */
  /** 导出文档下载：只能下载当前登录账号自己的导出文件；下载/越权/过期都写隐私审计。 */
  router.get('/exports/:exportId', (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const exportId = String(req.params.exportId ?? '');
      const format = req.query.format === 'txt' ? 'txt' : 'md';
      purgeExpiredExports();
      if (isTombstoned('account', user.id, user.id) || isTombstoned('export', exportId, user.id)) {
        res.status(404).json({ ok: false, code: 'NOT_FOUND', message: '找不到这份导出文档。' });
        return;
      }
      let file: string;
      try {
        file = exportFilePath(user.id, exportId, format);
      } catch {
        res.status(404).json({ ok: false, code: 'NOT_FOUND', message: '找不到这份导出文档。' });
        return;
      }
      if (!fs.existsSync(file)) {
        // 若是其他账号的导出文件，只写越权审计，不泄露存在性
        let otherOwner: string | null = null;
        try {
          const exportsRoot = path.dirname(path.dirname(exportsDirForUser(user.id)));
          for (const dirName of fs.readdirSync(exportsRoot)) {
            const candidate = path.join(exportsRoot, dirName, `${exportId}.${format}`);
            if (dirName !== path.basename(exportsDirForUser(user.id)) && fs.existsSync(candidate)) {
              otherOwner = dirName;
              break;
            }
          }
        } catch {
          // 导出根目录不存在时按普通 404 处理
        }
        if (otherOwner) {
          appendPrivacyAudit({
            action: 'authz_denied',
            actorUserId: user.id,
            actorUsername: user.username,
            ownerUserId: otherOwner,
            resourceType: 'export',
            resourceId: exportId,
            outcome: 'denied',
            detail: { format }
          });
        }
        res.status(404).json({ ok: false, code: 'NOT_FOUND', message: '找不到这份导出文档。' });
        return;
      }
      const stat = fs.statSync(file);
      const maxAgeMs = EXPORT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
      if (Date.now() - stat.mtimeMs > maxAgeMs) {
        fs.rmSync(file, { force: true });
        res.status(404).json({ ok: false, code: 'NOT_FOUND', message: '这份导出文档已超过保存期限并清理，请重新生成。' });
        return;
      }
      appendPrivacyAudit({
        action: 'export_download',
        actorUserId: user.id,
        actorUsername: user.username,
        resourceType: 'export',
        resourceId: exportId,
        outcome: 'allowed',
        detail: { format, size: stat.size, retentionDays: EXPORT_RETENTION_DAYS }
      });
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