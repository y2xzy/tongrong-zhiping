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
  CONFIRM_REQUIRED_TOOLS,
  toStepError,
  type AssistantTool,
  type AssistantToolContext,
  type AssistantToolResult
} from './tools';
import type { KbToolSearchOutcome } from './tools/shared';
import { isAgeGroup, isPlayZone } from './tools/shared';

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

/* -------------------------- 总结文案 -------------------------- */

export function translateSkipReason(reason?: string): string {
  if (reason === 'dependency_failed') return '上一步没完成，这一步先跳过';
  if (reason === 'critical_failed') return '前面的关键步骤没完成';
  if (reason === 'cancelled') return '已取消';
  if (reason === 'kb_unavailable') return '知识库暂时用不了，这一步先跳过';
  return '这一步先跳过了';
}

/** 写入/导出工具执行前的参数预检：缺信息先走 needs_input，不要让老师先确认一个还没填全的操作。 */
export function precheckConfirmTool(
  tool: AssistantPlanStep['tool'],
  args: Record<string, unknown>
): { message: string; missingFields: string[] } | null {
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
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
export function buildConfirmSummary(step: AssistantPlanStep, args: Record<string, unknown>): Record<string, unknown> {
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
    return {
      action: '导出文档',
      title: `导出文档《${String(args.title ?? '')}》`,
      lines: [`字数：约 ${String(args.content ?? '').length} 字`]
    };
  }
  return { action: '需要确认', title: step.reason, lines: [] };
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

  const awaitingConfirm = run.steps.find((state) => state.status === 'awaiting_confirm');
  if (awaitingConfirm) {
    return '有一项操作需要您先确认，确认后才会继续；您不点确认，不会写入或导出。';
  }

  const needsInput = run.steps.find((state) => state.status === 'needs_input');
  if (needsInput) {
    const question = needsInput.error?.message || '还需要您再补充一点信息。';
    return `${question}\n补充后请点「继续完成计划」，会接着原来的步骤往下做，不用重新描述全部任务。`;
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
  kbSearch?: (input: { query: string; category?: string; topK?: number }) => Promise<KbToolSearchOutcome>;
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
  const toolMap: Record<AssistantToolName, AssistantTool> = { ...assistantTools, ...(options.tools ?? {}) };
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
    let stopForConfirm = false;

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
      if (stopForNeedsInput || stopForConfirm) break;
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

      // c2. 确认闸门：写档案 / 收藏方案 / 导出文档必须先经教师确认，确认前不执行、不写入
      if (CONFIRM_REQUIRED_TOOLS.has(planStep.tool)) {
        // 先预检信息是否齐：不齐先标 needs_input，补齐后再让老师确认
        const pre = precheckConfirmTool(planStep.tool, resolvedArgs);
        if (pre) {
          state.status = 'needs_input';
          state.error = { code: 'NEEDS_INPUT', message: pre.message, retryable: false, missingFields: pre.missingFields };
          state.finishedAt = now();
          run.updatedAt = now();
          emitStep(state);
          await store.save(run);
          stopForNeedsInput = true;
          break;
        }
        if (state.confirmed !== true) {
          state.status = 'awaiting_confirm';
          state.data = { confirm: buildConfirmSummary(planStep, resolvedArgs) };
          delete state.error;
          run.updatedAt = now();
          emitStep(state);
          await store.save(run);
          stopForConfirm = true;
          break;
        }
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
        onModelCall,
        ...(options.kbSearch ? { kbSearch: options.kbSearch } : {})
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

      // 知识库不可用：该步骤标记 skipped（reason=kb_unavailable），不当作失败，其他步骤继续
      if (error.code === 'KB_UNAVAILABLE') {
        state.status = 'skipped';
        state.reason = 'kb_unavailable';
        state.error = error;
        state.finishedAt = now();
        run.updatedAt = now();
        emitStep(state);
        await store.save(run);
        continue;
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
      const hasAwaitingConfirm = run.steps.some((state) => state.status === 'awaiting_confirm');
      if (hasAwaitingConfirm) {
        run.status = 'awaiting_confirmation';
      } else if (hasFailed || hasNeedsInput) {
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