import type { AgentStageEvent, LLMConfig } from '../../shared/types';
import type {
  AssistantPlanStep,
  AssistantRun,
  AssistantRunEvent,
  AssistantRunEventRecord,
  AssistantStepError,
  AssistantStepState,
  AssistantToolName
} from '../../shared/assistant/types';
import { isTerminalRunStatus } from '../../shared/assistant/types';
import {
  RUN_MAX_MS,
  STEP_MAX_ATTEMPTS,
  STEP_RETRY_BASE_DELAY_MS,
  STEP_TIMEOUT_MS
} from '../../shared/assistant/limits';
import { resolveLLMConfig } from '../llmConfig';
import { runStore, type AssistantRunStore } from './runStore';
import {
  appendRunEvent,
  buildSummaryReply,
  makeSummaryEvent,
  normalizeAssistantRun,
  snapshotRunWithoutEvents,
  translateSkipReason
} from './runEvents';
import {
  assistantTools,
  CONFIRM_REQUIRED_TOOLS,
  toStepError,
  type AssistantTool,
  type AssistantToolContext,
  type AssistantToolResult
} from './tools';
import type { KbToolSearchOutcome } from './tools/shared';
import { isAgeGroup, isPlayZone } from './tools/shared';
import {
  DATA_POLICY,
  EXPORT_RETENTION_DAYS,
  SENSITIVITY_LEVELS,
  detectSensitiveFieldsForExport
} from '../../shared/privacy/dataPolicy';
import { appendPrivacyAudit } from '../privacy/audit';
import { normalizeWriteArgs } from './toolContent';
import { createModelRequestId } from '../../shared/agent/modelDiagnostics';

export { buildSummaryReply, translateSkipReason } from './runEvents';

interface ActiveRunEntry {
  controller: AbortController;
  cancelReason: string | null;
}

/** 正在执行的 run → AbortController，供同进程取消接口中止；仅作执行信号，不是任务状态来源。 */
const activeRuns = new Map<string, ActiveRunEntry>();

export function cancelActiveRun(runId: string, reason = 'user_cancelled'): boolean {
  const entry = activeRuns.get(runId);
  if (!entry) return false;
  entry.cancelReason = reason;
  entry.controller.abort();
  return true;
}

export function isRunActive(runId: string): boolean {
  return activeRuns.has(runId);
}

function stepEventData(runId: string, state: AssistantStepState) {
  return {
    runId,
    stepId: state.stepId,
    status: state.status,
    ...(state.reason !== undefined ? { reason: state.reason } : {}),
    ...(state.outputRef !== undefined ? { outputRef: state.outputRef } : {}),
    ...(state.error !== undefined ? { error: state.error } : {}),
    ...(typeof state.attempts === 'number' && state.attempts > 0 ? { attempts: state.attempts } : {})
  };
}

/* -------------------------- $ref 解析 -------------------------- */

class UnresolvedRefError extends Error {
  constructor(ref: string) {
    super(`unresolved ref: ${ref}`);
    this.name = 'UnresolvedRefError';
  }
}

const REF_PATTERN = /^s([1-4])\.(.+)$/;

function isEmptyValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value as Record<string, unknown>).length === 0;
  return false;
}

function resolveSingleRef(ref: string, run: AssistantRun): unknown {
  const match = REF_PATTERN.exec(ref.trim());
  if (!match) throw new UnresolvedRefError(ref);
  const stepId = `s${match[1]}`;
  const path = match[2];
  const state = run.steps.find((item) => item.stepId === stepId);
  if (!state || state.status !== 'completed') throw new UnresolvedRefError(ref);

  let value: unknown;
  if (path === 'artifact') {
    value = state.artifact;
  } else if (path.startsWith('artifact.')) {
    // 支持 s1.artifact.childAlias / s1.artifact.summary 等字段级引用
    let current: unknown = state.artifact;
    for (const seg of path.slice('artifact.'.length).split('.')) {
      if (!current || typeof current !== 'object') {
        current = undefined;
        break;
      }
      current = (current as Record<string, unknown>)[seg];
    }
    value = current;
  } else if (path === 'citations') {
    const artifact = state.artifact as { ragCitations?: unknown } | undefined;
    value = artifact?.ragCitations;
  } else if (path === 'data') {
    value = state.data;
  } else if (path.startsWith('data.')) {
    const key = path.slice('data.'.length);
    let current: unknown = state.data;
    for (const seg of key.split('.')) {
      if (current === null || current === undefined) {
        current = undefined;
        break;
      }
      if (typeof current !== 'object' || Array.isArray(current)) {
        current = undefined;
        break;
      }
      current = (current as Record<string, unknown>)[seg];
    }
    value = current;
  } else {
    throw new UnresolvedRefError(ref);
  }
  if (isEmptyValue(value)) throw new UnresolvedRefError(ref);
  return value;
}

/** 解析参数里所有 { "$ref": "..." }（整值或嵌在字符串中）；整值解析失败抛 UnresolvedRefError。 */
export function resolveRefs(value: unknown, run: AssistantRun): unknown {
  if (Array.isArray(value)) return value.map((item) => resolveRefs(item, run));
  if (typeof value === 'string' && value.includes('"$ref"')) {
    // 模型有时把引用嵌在长文本里（例如导出正文中的 {"$ref":"s1.data"}），能解析就替换成上一步内容
    return value.replace(/\{\s*"\$ref"\s*:\s*"([^"]+)"\s*\}/g, (raw, ref: string) => {
      try {
        const resolved = resolveSingleRef(ref, run);
        return typeof resolved === 'string' ? resolved : JSON.stringify(resolved);
      } catch {
        return raw;
      }
    });
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(obj, '$ref')) {
      const ref = obj.$ref;
      if (typeof ref !== 'string') throw new UnresolvedRefError('bad-ref');
      return resolveSingleRef(ref, run);
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj)) out[key] = resolveRefs(obj[key], run);
    return out;
  }
  return value;
}

/* -------------------------- 确认预检 -------------------------- */

/** 写入/导出工具执行前的参数预检：缺信息先走 needs_input，不要让老师先确认一个还没填全的操作。 */
export function precheckConfirmTool(
  tool: AssistantPlanStep['tool'],
  rawArgs: Record<string, unknown>
): { message: string; missingFields: string[] } | null {
  const args = normalizeWriteArgs(tool, rawArgs);
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : isAgeGroup(v) || isPlayZone(v) ? v : '');
  if (tool === 'saveArchive') {
    const missing: string[] = [];
    const labels: string[] = [];
    if (!str(args.childAlias)) {
      missing.push('childAlias');
      labels.push('孩子的化名');
    }
    if (!isAgeGroup(args.ageGroup)) {
      missing.push('ageGroup');
      labels.push('班型');
    }
    if (!isPlayZone(args.playZone)) {
      missing.push('playZone');
      labels.push('发生场景');
    }
    if (str(args.summary).length < 5) {
      missing.push('summary');
      labels.push('要存进档案的内容');
    }
    return missing.length > 0 ? { message: `存进成长档案还差这些信息：${labels.join('、')}。`, missingFields: missing } : null;
  }
  if (tool === 'savePlan') {
    const missing: string[] = [];
    const labels: string[] = [];
    if (!str(args.title).slice(0, 60)) {
      missing.push('title');
      labels.push('方案标题');
    }
    if (str(args.summary).length < 5) {
      missing.push('summary');
      labels.push('方案内容摘要');
    }
    return missing.length > 0 ? { message: `收藏方案还差这些信息：${labels.join('、')}。`, missingFields: missing } : null;
  }
  if (tool === 'exportDoc') {
    const missing: string[] = [];
    const labels: string[] = [];
    if (!str(args.title)) {
      missing.push('title');
      labels.push('文档标题');
    }
    if (str(args.content).length < 10) {
      missing.push('content');
      labels.push('要导出的正文');
    }
    return missing.length > 0 ? { message: `导出文档还差这些信息：${labels.join('、')}。`, missingFields: missing } : null;
  }
  return null;
}

/** 给确认卡片看的白话说明（不展示工具名/参数名）。 */
export function buildConfirmSummary(step: AssistantPlanStep, rawArgs: Record<string, unknown>): Record<string, unknown> {
  const args = normalizeWriteArgs(step.tool, rawArgs);
  if (step.tool === 'saveArchive') {
    return {
      action: '保存到成长档案',
      title: `把“${String(args.childAlias ?? '')}”的记录存进成长档案`,
      lines: [
        `孩子化名：${String(args.childAlias ?? '')}`,
        `班型：${String(args.ageGroup ?? '')}`,
        `场景：${String(args.playZone ?? '')}`,
        `内容：${String(args.summary ?? '').slice(0, 80)}`
      ]
    };
  }
  if (step.tool === 'savePlan') {
    return {
      action: '收藏班级方案',
      title: `收藏方案《${String(args.title ?? '')}》`,
      lines: [`摘要：${String(args.summary ?? '').slice(0, 80)}`]
    };
  }
  if (step.tool === 'exportDoc') {
    const title = String(args.title ?? '');
    const content = String(args.content ?? '');
    const sensitiveFields = detectSensitiveFieldsForExport({ title, content });
    const fieldLabels = sensitiveFields.map((field) => `${field.label}（${SENSITIVITY_LEVELS[field.level].label}）`);
    return {
      action: '导出文档',
      title: `导出文档《${title}》`,
      contentRange: `《${title}》，正文约 ${content.length} 字`,
      sensitiveFields: sensitiveFields.map((field) => field.label),
      saveLocation: '服务端临时导出区（仅当前登录账号可下载）；下载到电脑后的副本由您自行保管',
      retentionDays: EXPORT_RETENTION_DAYS,
      confirmationResult: '尚未确认：确认前不会生成文件；确认后只生成一次',
      lines: [
        `内容范围：《${title}》，正文约 ${content.length} 字`,
        `敏感字段：${fieldLabels.join('、')}`,
        `保存位置：服务端临时导出区（仅当前登录账号可下载）；下载到电脑后的副本由您自行保管`,
        `保存期限：服务端保留 ${EXPORT_RETENTION_DAYS} 天后自动清理`,
        `确认结果：确认前不会生成文件；确认后只生成一次（${DATA_POLICY.exportFile.levelLabel}）`
      ]
    };
  }
  return { action: '需要确认', title: step.reason, lines: [] };
}

/* -------------------------- 执行器 -------------------------- */

export interface RunPlanOptions {
  run: AssistantRun;
  user: { id: string };
  signal?: AbortSignal;
  emit: (event: AssistantRunEvent) => void;
  /** 持久化事件记录回调（SSE 层凭此按 seq 推送实时事件；断线只影响订阅，不影响执行） */
  onEventRecord?: (record: AssistantRunEventRecord) => void;
  /** 取消原因提供者（由 runner 管理，取消接口设置） */
  getCancelReason?: () => string | null;
  tools?: Partial<Record<AssistantToolName, AssistantTool>>;
  llmConfig?: LLMConfig;
  onModelCall?: () => void;
  kbSearch?: (input: { query: string; category?: string; topK?: number }) => Promise<KbToolSearchOutcome>;
  store?: AssistantRunStore;
  /** 仅测试用：缩短总超时 / 单步超时 / 重试退避与次数。 */
  maxMs?: number;
  stepTimeoutMs?: number;
  retryDelayMs?: number;
  maxStepAttempts?: number;
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (ms <= 0) {
      resolve(!signal.aborted);
      return;
    }
    if (signal.aborted) {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export async function runPlan(options: RunPlanOptions): Promise<AssistantRun> {
  const { run, user, emit } = options;
  if (run.userId !== user.id) throw new Error('RUN_NOT_FOUND');
  normalizeAssistantRun(run);

  const store = options.store ?? runStore;
  const toolMap: Record<AssistantToolName, AssistantTool> = { ...assistantTools, ...(options.tools ?? {}) };
  const llmConfig = options.llmConfig ?? resolveLLMConfig({});
  const onModelCall = options.onModelCall ?? (() => undefined);
  const modelRequestId = createModelRequestId();
  const now = () => new Date().toISOString();
  const stepTimeoutMs = options.stepTimeoutMs ?? STEP_TIMEOUT_MS;
  const retryDelayMs = options.retryDelayMs ?? STEP_RETRY_BASE_DELAY_MS;
  const maxStepAttempts = Math.max(1, options.maxStepAttempts ?? STEP_MAX_ATTEMPTS);

  // 所有持久化（状态变更与事件保存）共用一条串行链：先落盘再推送实时订阅，避免断线重连漏事件或乱序。
  let writeChain: Promise<void> = Promise.resolve();
  const enqueueWrite = (task: () => Promise<void>): Promise<void> => {
    const next = writeChain.then(task, task);
    writeChain = next.catch(() => undefined);
    return next;
  };
  const persistRun = (): Promise<void> => {
    run.updatedAt = now();
    return enqueueWrite(async () => {
      await store.save(run);
    });
  };
  const emitRaw = (event: AssistantRunEvent) => {
    try {
      emit(event);
    } catch {
      // 旧调用方（单元测试收集器）抛错不影响执行
    }
  };
  const publishRecord = (record: AssistantRunEventRecord) => {
    if (!options.onEventRecord) return;
    try {
      options.onEventRecord(record);
    } catch {
      // 订阅者异常不影响执行
    }
  };
  const emitAndPersist = (event: AssistantRunEvent): Promise<void> => {
    const record = appendRunEvent(run, event);
    run.updatedAt = now();
    return enqueueWrite(async () => {
      await store.save(run);
      publishRecord(record);
      emitRaw(event);
    });
  };
  const emitStep = (state: AssistantStepState): Promise<void> =>
    emitAndPersist({ event: 'step', data: stepEventData(run.runId, state) });

  const replaySnapshot = () => {
    emitRaw({ event: 'plan', data: snapshotRunWithoutEvents(run) });
    for (const state of run.steps) {
      emitRaw({ event: 'step', data: stepEventData(run.runId, state) });
    }
    emitRaw(makeSummaryEvent(run));
  };

  // 1. 已是终态 → 只回放当前快照，不重跑工具；等待输入/确认/暂停也不重复执行。
  if (isTerminalRunStatus(run.status)) {
    replaySnapshot();
    return run;
  }
  if (run.status === 'needs_input' || run.status === 'paused' || run.status === 'awaiting_confirmation') {
    replaySnapshot();
    return run;
  }
  if (activeRuns.has(run.runId)) {
    throw new Error('RUN_ALREADY_RUNNING');
  }

  // 2. 登记控制器（先登记再置 running，避免刚置 running 就被取消时找不到执行）。
  const activeEntry: ActiveRunEntry = { controller: new AbortController(), cancelReason: null };
  activeRuns.set(run.runId, activeEntry);

  let timedOut = false;
  const timer = setTimeout(
    () => {
      timedOut = true;
      activeEntry.controller.abort();
    },
    options.maxMs ?? RUN_MAX_MS
  );
  const externalSignal = options.signal;
  const onExternalAbort = () => activeEntry.controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) activeEntry.controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const isAborted = () => activeEntry.controller.signal.aborted;
  const cancelReasonOf = () =>
    activeEntry.cancelReason ?? options.getCancelReason?.() ?? (timedOut ? 'timeout' : 'cancelled');

  try {
    // 读一次最新快照：防止在登记前一刻被 cancel 接口改成终态。
    const fresh = await store.get(run.userId, run.runId).catch(() => null);
    if (fresh && isTerminalRunStatus(fresh.status)) {
      Object.assign(run, snapshotRunWithoutEvents(fresh));
      replaySnapshot();
      return run;
    }

    // 2. run 置 running，发 plan。
    run.status = 'running';
    run.currentStepId = undefined;
    delete run.cancelReason;
    delete run.needsInputSince;
    delete run.pausedAt;
    delete run.pauseReason;
    delete run.errorCategory;
    run.updatedAt = now();
    await persistRun();
    await emitAndPersist({ event: 'plan', data: snapshotRunWithoutEvents(run) });

    const planSteps: AssistantPlanStep[] = run.plan.steps;
    const stateOf = (id: string): AssistantStepState | undefined => run.steps.find((item) => item.stepId === id);

    const markCancelled = async (fromIndex: number, includeRunning: boolean): Promise<void> => {
      let changed = false;
      for (let i = fromIndex; i < planSteps.length; i += 1) {
        const state = stateOf(planSteps[i].id);
        if (!state) continue;
        if (state.status === 'pending' || (includeRunning && state.status === 'running')) {
          state.status = 'cancelled';
          state.reason = 'cancelled';
          state.finishedAt = now();
          await emitStep(state);
          changed = true;
        }
      }
      if (changed) {
        run.updatedAt = now();
        await persistRun();
      }
    };

    const markNeedsInput = async (state: AssistantStepState, error: AssistantStepError): Promise<void> => {
      state.status = 'needs_input';
      state.error = error;
      state.finishedAt = now();
      run.status = 'needs_input';
      run.currentStepId = state.stepId;
      run.needsInputSince = run.needsInputSince ?? now();
      run.errorCategory = 'NEEDS_INPUT';
      run.updatedAt = now();
      await persistRun();
      await emitStep(state);
    };

    // 3. 按顺序串行遍历步骤。
    for (let i = 0; i < planSteps.length; i += 1) {
      if (isAborted()) {
        await markCancelled(i, true);
        break;
      }
      const planStep = planSteps[i];
      const state = stateOf(planStep.id);
      if (!state || state.status !== 'pending') continue;
      run.currentStepId = planStep.id;

      // b. 依赖检查
      const dependencyOk = planStep.dependsOn.every((depId) => stateOf(depId)?.status === 'completed');
      if (!dependencyOk) {
        state.status = 'skipped';
        state.reason = 'dependency_failed';
        state.finishedAt = now();
        run.updatedAt = now();
        await emitStep(state);
        await persistRun();
        continue;
      }

      // c. 解析 $ref
      let resolvedArgs: Record<string, unknown>;
      try {
        resolvedArgs = normalizeWriteArgs(planStep.tool, resolveRefs(planStep.args, run) as Record<string, unknown>);
      } catch {
        state.status = 'skipped';
        state.reason = 'dependency_failed';
        state.finishedAt = now();
        run.updatedAt = now();
        await emitStep(state);
        await persistRun();
        continue;
      }

      // c2. 确认闸门：写档案 / 收藏方案 / 导出文档必须先经教师确认，确认前不执行、不写入
      if (CONFIRM_REQUIRED_TOOLS.has(planStep.tool)) {
        // 先预检信息是否齐：不齐先标 needs_input，补齐后再让老师确认
        const pre = precheckConfirmTool(planStep.tool, resolvedArgs);
        if (pre) {
          await markNeedsInput(state, {
            code: 'NEEDS_INPUT',
            message: pre.message,
            retryable: false,
            missingFields: pre.missingFields
          });
          break;
        }
        if (state.confirmed !== true) {
          state.status = 'awaiting_confirm';
          state.data = { confirm: buildConfirmSummary(planStep, resolvedArgs) };
          if (planStep.tool === 'exportDoc') {
            const confirmPayload = (state.data as { confirm?: { sensitiveFields?: unknown } }).confirm;
            const fields = confirmPayload?.sensitiveFields;
            appendPrivacyAudit({
              action: 'export_preview',
              actorUserId: user.id,
              resourceType: 'run',
              resourceId: run.runId,
              outcome: 'allowed',
              detail: {
                stepId: state.stepId,
                retentionDays: EXPORT_RETENTION_DAYS,
                sensitiveFields: Array.isArray(fields) ? fields.join(',') : ''
              }
            });
          }
          delete state.error;
          run.status = 'awaiting_confirmation';
          run.currentStepId = state.stepId;
          run.errorCategory = 'AWAITING_CONFIRMATION';
          run.updatedAt = now();
          await persistRun();
          await emitStep(state);
          break;
        }
      }

      // d. 置 running（含首次尝试计数与幂等键）
      state.status = 'running';
      state.startedAt = state.startedAt ?? now();
      state.attempts = (state.attempts ?? 0) + 1;
      if (state.attempts > 1) run.retryCount = (run.retryCount ?? 0) + 1;
      delete state.error;
      run.updatedAt = now();
      await persistRun();
      await emitStep(state);

      // e. 调工具：带单步超时 + 有限重试/退避；如遇用户取消立即退出
      let result: AssistantToolResult | null = null;
      while (!isAborted()) {
        const stepController = new AbortController();
        const onRunAbort = () => stepController.abort();
        if (activeEntry.controller.signal.aborted) stepController.abort();
        else activeEntry.controller.signal.addEventListener('abort', onRunAbort, { once: true });
        let stepTimedOut = false;
        const stepTimer = setTimeout(() => {
          stepTimedOut = true;
          stepController.abort();
        }, stepTimeoutMs);

        const toolCtx: AssistantToolContext = {
          userId: user.id,
          runId: run.runId,
          stepId: planStep.id,
          idempotencyKey: state.idempotencyKey,
          signal: stepController.signal,
          llmConfig,
          onStageEvent: (ev: AgentStageEvent) => {
            void emitAndPersist({ event: 'stage', data: { ...ev, stepId: planStep.id } }).catch(() => undefined);
          },
          onModelCall,
          requestId: modelRequestId,
          ...(options.kbSearch ? { kbSearch: options.kbSearch } : {})
        };

        const abortPromise = new Promise<AssistantToolResult>((resolve) => {
          const onAbort = () => {
            resolve({
              ok: false,
              error: {
                code: stepTimedOut ? 'STEP_TIMEOUT' : 'CANCELLED',
                message: stepTimedOut ? '这一步处理超时了，请稍后再试。' : '已取消',
                retryable: stepTimedOut
              }
            });
          };
          if (stepController.signal.aborted) onAbort();
          else stepController.signal.addEventListener('abort', onAbort, { once: true });
        });

        try {
          const toolPromise = Promise.resolve()
            .then(() => toolMap[planStep.tool](resolvedArgs, toolCtx))
            .catch((error) => ({ ok: false, error: toStepError(error) }) as AssistantToolResult);
          result = await Promise.race([toolPromise, abortPromise]);
        } catch (error) {
          result = { ok: false, error: toStepError(error) };
        } finally {
          clearTimeout(stepTimer);
          activeEntry.controller.signal.removeEventListener('abort', onRunAbort);
        }

        if (isAborted()) break;
        if (stepTimedOut) {
          result = {
            ok: false,
            error: {
              code: 'STEP_TIMEOUT',
              message: '这一步处理超时了，请稍后再试。',
              retryable: true
            }
          };
        }
        if (result.ok) break;

        const error: AssistantStepError = result.error ?? {
          code: 'INTERNAL',
          message: '这一步没有完成，请稍后再试。',
          retryable: false
        };
        const canRetry =
          error.retryable === true &&
          error.code !== 'NEEDS_INPUT' &&
          error.code !== 'KB_UNAVAILABLE' &&
          error.code !== 'CANCELLED' &&
          error.code !== 'QUOTA_EXCEEDED' &&
          (state.attempts ?? 1) < maxStepAttempts;
        if (!canRetry) break;

        state.attempts = (state.attempts ?? 1) + 1;
        run.retryCount = (run.retryCount ?? 0) + 1;
        state.error = error;
        run.updatedAt = now();
        await persistRun();
        const continued = await sleepAbortable(retryDelayMs, activeEntry.controller.signal);
        if (!continued) break;
        delete state.error;
        run.updatedAt = now();
        await persistRun();
        await emitStep(state);
      }

      if (isAborted()) {
        state.status = 'cancelled';
        state.reason = 'cancelled';
        state.finishedAt = now();
        run.updatedAt = now();
        await emitStep(state);
        await persistRun();
        await markCancelled(i + 1, false);
        break;
      }

      const finalResult: AssistantToolResult = result ?? {
        ok: false,
        error: { code: 'INTERNAL', message: '这一步没有完成，请稍后再试。', retryable: false }
      };

      // f. 结果处理
      if (finalResult.ok) {
        state.status = 'completed';
        state.outputRef = `step:${planStep.id}`;
        if (finalResult.data) state.data = finalResult.data;
        if (finalResult.artifact) state.artifact = finalResult.artifact;
        delete state.error;
        state.finishedAt = now();
        run.updatedAt = now();
        await emitStep(state);
        await persistRun();
        continue;
      }

      const error: AssistantStepError = finalResult.error ?? {
        code: 'INTERNAL',
        message: '这一步没有完成，请稍后再试。',
        retryable: false
      };

      if (error.code === 'NEEDS_INPUT') {
        await markNeedsInput(state, error);
        break;
      }

      // 知识库不可用：该步骤标记 skipped（reason=kb_unavailable），不当作失败，其他步骤继续
      if (error.code === 'KB_UNAVAILABLE') {
        state.status = 'skipped';
        state.reason = 'kb_unavailable';
        state.error = error;
        state.finishedAt = now();
        run.updatedAt = now();
        await emitStep(state);
        await persistRun();
        continue;
      }

      state.status = 'failed';
      state.error = error;
      state.finishedAt = now();
      run.updatedAt = now();
      await emitStep(state);
      await persistRun();

      if (planStep.critical) {
        let skippedAny = false;
        for (let j = i + 1; j < planSteps.length; j += 1) {
          const rest = stateOf(planSteps[j].id);
          if (rest && rest.status === 'pending') {
            rest.status = 'skipped';
            rest.reason = 'critical_failed';
            rest.finishedAt = now();
            await emitStep(rest);
            skippedAny = true;
          }
        }
        if (skippedAny) {
          run.updatedAt = now();
          await persistRun();
        }
        break;
      }
      // 非关键失败：仅其直接/间接依赖者会被依赖检查跳过，循环继续。
    }

    // 4. 结算 run.status
    if (isAborted()) {
      await markCancelled(0, true);
      run.status = 'cancelled';
      run.cancelReason = cancelReasonOf();
      run.errorCategory = run.cancelReason;
      run.currentStepId = undefined;
    } else {
      const completedCount = run.steps.filter((state) => state.status === 'completed').length;
      const hasFailed = run.steps.some((state) => state.status === 'failed');
      const hasNeedsInput = run.steps.some((state) => state.status === 'needs_input');
      const hasAwaitingConfirm = run.steps.some((state) => state.status === 'awaiting_confirm');
      if (hasAwaitingConfirm) {
        const waiting = run.steps.find((state) => state.status === 'awaiting_confirm');
        run.status = 'awaiting_confirmation';
        run.currentStepId = waiting?.stepId;
        run.errorCategory = 'AWAITING_CONFIRMATION';
      } else if (hasNeedsInput) {
        const waiting = run.steps.find((state) => state.status === 'needs_input');
        run.status = 'needs_input';
        run.currentStepId = waiting?.stepId;
        run.needsInputSince = run.needsInputSince ?? now();
        run.errorCategory = 'NEEDS_INPUT';
      } else if (hasFailed) {
        const firstFailed = run.steps.find((state) => state.status === 'failed');
        run.status = completedCount > 0 ? 'partially_completed' : 'failed';
        run.errorCategory = firstFailed?.error?.code ?? 'INTERNAL';
        run.currentStepId = undefined;
      } else if (
        completedCount === run.plan.steps.length &&
        run.steps.every((state) => state.status === 'completed')
      ) {
        run.status = 'completed';
        run.currentStepId = undefined;
        run.errorCategory = undefined;
        delete run.errorCategory;
      } else {
        const firstSkipped = run.steps.find((state) => state.status === 'skipped');
        run.status = 'partially_completed';
        run.errorCategory = firstSkipped?.error?.code ?? 'PARTIAL';
        run.currentStepId = undefined;
      }
    }
    // 本次执行结束（含等待确认 / 等待输入）：释放租约，由 runner 根据状态决定是否挂 10 分钟暂停计时器。
    run.lease = null;
    run.updatedAt = now();
    await persistRun();

    // 5. 发 summary（持久化后再推送），结束本次执行。
    await emitAndPersist(makeSummaryEvent(run));
    return run;
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
    if (activeRuns.get(run.runId) === activeEntry) activeRuns.delete(run.runId);
  }
}