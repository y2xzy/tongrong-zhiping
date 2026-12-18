import type { AgentStageEvent, LLMConfig } from '../../shared/types';
import type {
  AssistantPlanStep,
  AssistantRun,
  AssistantRunEvent,
  AssistantStepError,
  AssistantStepState,
  AssistantToolName
} from '../../shared/assistant/types';
import { isTerminalRunStatus } from '../../shared/assistant/types';
import { RUN_MAX_MS } from '../../shared/assistant/limits';
import { resolveLLMConfig } from '../llmConfig';
import { runStore, type AssistantRunStore } from './runStore';
import {
  assistantTools,
  toStepError,
  type AssistantTool,
  type AssistantToolContext,
  type AssistantToolResult
} from './tools';

interface ActiveRunEntry {
  controller: AbortController;
  cancelReason: string | null;
}

/** 正在执行的 run → AbortController，供取消接口中止。 */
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

function snapshot<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function stepEventData(runId: string, state: AssistantStepState) {
  return {
    runId,
    stepId: state.stepId,
    status: state.status,
    ...(state.reason !== undefined ? { reason: state.reason } : {}),
    ...(state.outputRef !== undefined ? { outputRef: state.outputRef } : {}),
    ...(state.error !== undefined ? { error: state.error } : {})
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
  } else if (path === 'citations') {
    const artifact = state.artifact as { ragCitations?: unknown } | undefined;
    value = artifact?.ragCitations;
  } else if (path === 'data') {
    value = state.data;
  } else if (path.startsWith('data.')) {
    const key = path.slice('data.'.length);
    value = state.data ? state.data[key] : undefined;
  } else {
    throw new UnresolvedRefError(ref);
  }
  if (isEmptyValue(value)) throw new UnresolvedRefError(ref);
  return value;
}

/** 解析参数里所有 { "$ref": "..." }；解析失败抛 UnresolvedRefError。 */
export function resolveRefs(value: unknown, run: AssistantRun): unknown {
  if (Array.isArray(value)) return value.map((item) => resolveRefs(item, run));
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

/* -------------------------- 总结文案 -------------------------- */

export function translateSkipReason(reason?: string): string {
  if (reason === 'dependency_failed') return '上一步没完成，这一步先跳过';
  if (reason === 'critical_failed') return '前面的关键步骤没完成';
  if (reason === 'cancelled') return '已取消';
  return '这一步先跳过了';
}

/** 服务端确定性拼接总结，不额外调模型。 */
/** 去掉步骤说明末尾的标点，避免拼接摘要时出现「。；」「。。」。 */
function trimReasonPunct(text: string): string {
  return text.trim().replace(/[。；;，,、\s]+$/u, '');
}

export function buildSummaryReply(run: AssistantRun): string {
  if (run.status === 'cancelled') {
    return '已取消，后面的步骤没有执行。';
  }

  const needsInput = run.steps.find((state) => state.status === 'needs_input');
  if (needsInput) {
    const question = needsInput.error?.message || '还需要您再补充一点信息。';
    return `${question}\n补充后请再发一次这句话。`;
  }

  const reasonsById = new Map(run.plan.steps.map((step) => [step.id, step.reason] as const));
  const completedCount = run.steps.filter((state) => state.status === 'completed').length;
  const notDone = run.steps.filter((state) => state.status === 'failed' || state.status === 'skipped');

  if (notDone.length === 0 && completedCount === run.plan.steps.length) {
    const reasons = run.plan.steps.map((step) => trimReasonPunct(step.reason)).join('；');
    return `都处理好了：${reasons}。结果已经放在上面的步骤里，点「打开画布」就能看。`;
  }

  if (notDone.length === 0) {
    return `这次完成了 ${completedCount} 步。`;
  }

  const details = notDone
    .map((state) => {
      const label = trimReasonPunct(reasonsById.get(state.stepId) ?? '这一步');
      const why = state.status === 'failed' ? state.error?.message || '没有完成' : translateSkipReason(state.reason);
      return `${label}：${why}`;
    })
    .join('；');
  const hasCriticalSkipped = run.steps.some(
    (state) => state.status === 'skipped' && state.reason === 'critical_failed'
  );
  let text = `这次完成了 ${completedCount} 步，${notDone.length} 步没做成：${details}。`;
  if (hasCriticalSkipped) {
    text += '后面的步骤因为这一步没成，先跳过了。您可以补充后再发一次。';
  }
  return text;
}

/* -------------------------- 执行器 -------------------------- */

export interface RunPlanOptions {
  run: AssistantRun;
  user: { id: string };
  signal?: AbortSignal;
  emit: (event: AssistantRunEvent) => void;
  tools?: Partial<Record<AssistantToolName, AssistantTool>>;
  llmConfig?: LLMConfig;
  onModelCall?: () => void;
  store?: AssistantRunStore;
  /** 仅测试用：缩短总超时。 */
  maxMs?: number;
}

function copyRun(target: AssistantRun, source: AssistantRun): void {
  target.conversationId = source.conversationId;
  target.status = source.status;
  target.plan = source.plan;
  target.steps = source.steps;
  target.idempotencyKey = source.idempotencyKey;
  target.cancelReason = source.cancelReason;
  target.createdAt = source.createdAt;
  target.updatedAt = source.updatedAt;
}

export async function runPlan(options: RunPlanOptions): Promise<AssistantRun> {
  const { run, user, emit } = options;
  if (run.userId !== user.id) throw new Error('RUN_NOT_FOUND');

  const store = options.store ?? runStore;
  const toolMap: Record<AssistantToolName, AssistantTool> = {
    analyzeObservation: options.tools?.analyzeObservation ?? assistantTools.analyzeObservation,
    optimizeLesson: options.tools?.optimizeLesson ?? assistantTools.optimizeLesson,
    generateToy: options.tools?.generateToy ?? assistantTools.generateToy
  };
  const llmConfig = options.llmConfig ?? resolveLLMConfig({});
  const onModelCall = options.onModelCall ?? (() => undefined);
  const now = () => new Date().toISOString();
  const emitSafe = (event: AssistantRunEvent) => {
    try {
      emit(event);
    } catch {
      // 客户端断开时忽略写流失败
    }
  };
  const emitStep = (state: AssistantStepState) => {
    emitSafe({ event: 'step', data: stepEventData(run.runId, state) });
  };
  const replayTerminal = () => {
    emitSafe({ event: 'plan', data: snapshot(run) });
    for (const state of run.steps) emitStep(state);
    emitSafe({
      event: 'summary',
      data: { runId: run.runId, status: run.status, replyText: buildSummaryReply(run) }
    });
  };

  // 1. 校验归属与状态：已是终态 → 只回放快照，不重跑工具。
  if (isTerminalRunStatus(run.status)) {
    replayTerminal();
    return run;
  }

  // 3. 登记控制器（先登记再置 running，避免刚置 running 就被取消时找不到执行）。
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
  const cancelReasonOf = () => activeEntry.cancelReason ?? (timedOut ? 'timeout' : 'client_aborted');

  try {
    // 读一次最新快照：防止在登记前一刻被 cancel 接口改成终态。
    const fresh = await store.get(run.userId, run.runId).catch(() => null);
    if (fresh && isTerminalRunStatus(fresh.status)) {
      copyRun(run, fresh);
      replayTerminal();
      return run;
    }

    // 2. run 置 running，发 plan。
    run.status = 'running';
    run.updatedAt = now();
    await store.save(run);
    emitSafe({ event: 'plan', data: snapshot(run) });

    const planSteps: AssistantPlanStep[] = run.plan.steps;
    const stateOf = (id: string): AssistantStepState | undefined => run.steps.find((item) => item.stepId === id);
    let stopForNeedsInput = false;

    const markCancelled = async (fromIndex: number, includeRunning: boolean): Promise<void> => {
      let changed = false;
      for (let i = fromIndex; i < planSteps.length; i += 1) {
        const state = stateOf(planSteps[i].id);
        if (!state) continue;
        if (state.status === 'pending' || (includeRunning && state.status === 'running')) {
          state.status = 'cancelled';
          state.reason = 'cancelled';
          state.finishedAt = now();
          emitStep(state);
          changed = true;
        }
      }
      if (changed) {
        run.updatedAt = now();
        await store.save(run);
      }
    };

    // 4. 按顺序串行遍历步骤。
    for (let i = 0; i < planSteps.length; i += 1) {
      if (stopForNeedsInput) break;
      const planStep = planSteps[i];
      const state = stateOf(planStep.id);
      if (!state || state.status !== 'pending') continue;

      if (isAborted()) {
        await markCancelled(i, true);
        break;
      }

      // b. 依赖检查
      const dependencyOk = planStep.dependsOn.every((depId) => stateOf(depId)?.status === 'completed');
      if (!dependencyOk) {
        state.status = 'skipped';
        state.reason = 'dependency_failed';
        state.finishedAt = now();
        run.updatedAt = now();
        emitStep(state);
        await store.save(run);
        continue;
      }

      // c. 解析 $ref
      let resolvedArgs: Record<string, unknown>;
      try {
        resolvedArgs = resolveRefs(planStep.args, run) as Record<string, unknown>;
      } catch {
        state.status = 'skipped';
        state.reason = 'dependency_failed';
        state.finishedAt = now();
        run.updatedAt = now();
        emitStep(state);
        await store.save(run);
        continue;
      }

      // d. 置 running
      state.status = 'running';
      state.startedAt = now();
      delete state.error;
      run.updatedAt = now();
      emitStep(state);
      await store.save(run);

      // e. 调工具
      const toolCtx: AssistantToolContext = {
        userId: user.id,
        runId: run.runId,
        stepId: planStep.id,
        signal: activeEntry.controller.signal,
        llmConfig,
        onStageEvent: (ev: AgentStageEvent) => emitSafe({ event: 'stage', data: { ...ev, stepId: planStep.id } }),
        onModelCall
      };
      let result: AssistantToolResult;
      try {
        result = await toolMap[planStep.tool](resolvedArgs, toolCtx);
      } catch (error) {
        result = { ok: false, error: toStepError(error) };
      }

      if (isAborted()) {
        state.status = 'cancelled';
        state.reason = 'cancelled';
        state.finishedAt = now();
        run.updatedAt = now();
        emitStep(state);
        await store.save(run);
        await markCancelled(i + 1, false);
        break;
      }

      // f. 结果处理
      if (result.ok) {
        state.status = 'completed';
        state.outputRef = `step:${planStep.id}`;
        if (result.data) state.data = result.data;
        if (result.artifact) state.artifact = result.artifact;
        delete state.error;
        state.finishedAt = now();
        run.updatedAt = now();
        emitStep(state);
        await store.save(run);
        continue;
      }

      const error: AssistantStepError = result.error ?? {
        code: 'INTERNAL',
        message: '这一步没有完成，请稍后再试。',
        retryable: false
      };

      if (error.code === 'NEEDS_INPUT') {
        state.status = 'needs_input';
        state.error = error;
        state.finishedAt = now();
        run.updatedAt = now();
        emitStep(state);
        await store.save(run);
        stopForNeedsInput = true;
        break;
      }

      state.status = 'failed';
      state.error = error;
      state.finishedAt = now();
      run.updatedAt = now();
      emitStep(state);
      await store.save(run);

      if (planStep.critical) {
        let skippedAny = false;
        for (let j = i + 1; j < planSteps.length; j += 1) {
          const rest = stateOf(planSteps[j].id);
          if (rest && rest.status === 'pending') {
            rest.status = 'skipped';
            rest.reason = 'critical_failed';
            rest.finishedAt = now();
            emitStep(rest);
            skippedAny = true;
          }
        }
        if (skippedAny) {
          run.updatedAt = now();
          await store.save(run);
        }
        break;
      }
      // 非关键失败：仅其直接/间接依赖者会被依赖检查跳过，循环继续。
    }

    // 5. 结算 run.status
    if (isAborted()) {
      await markCancelled(0, true);
      run.status = 'cancelled';
      run.cancelReason = cancelReasonOf();
    } else {
      const completedCount = run.steps.filter((state) => state.status === 'completed').length;
      const hasFailed = run.steps.some((state) => state.status === 'failed');
      const hasNeedsInput = run.steps.some((state) => state.status === 'needs_input');
      if (hasFailed || hasNeedsInput) {
        run.status = completedCount > 0 ? 'partially_completed' : 'failed';
      } else {
        run.status = run.steps.every((state) => state.status === 'completed') ? 'completed' : 'partially_completed';
      }
    }
    run.updatedAt = now();
    await store.save(run);

    // 7. 发 summary，结束。
    emitSafe({
      event: 'summary',
      data: { runId: run.runId, status: run.status, replyText: buildSummaryReply(run) }
    });
    return run;
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
    if (activeRuns.get(run.runId) === activeEntry) activeRuns.delete(run.runId);
  }
}