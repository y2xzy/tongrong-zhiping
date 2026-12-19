import type {
  AssistantRun,
  AssistantRunEvent,
  AssistantRunEventRecord,
  AssistantStepState
} from '../../shared/assistant/types';

export function snapshot<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** 稳定步骤幂等键：同一 run 的同一 planStep 在重试、恢复、重复回调中始终一致。 */
export function makeStepIdempotencyKey(runId: string, stepId: string): string {
  return `step:${runId}:${stepId}`;
}

/** 读取旧 run 时做只读兼容归一化；下一次 save 会写回新字段。 */
export function normalizeAssistantRun(run: AssistantRun): AssistantRun {
  if (!run.planVersion || !Number.isFinite(run.planVersion) || run.planVersion < 1) {
    run.planVersion = 1;
  }
  if (typeof run.retryCount !== 'number' || !Number.isFinite(run.retryCount) || run.retryCount < 0) {
    run.retryCount = 0;
  }
  if (typeof run.recoveryCount !== 'number' || !Number.isFinite(run.recoveryCount) || run.recoveryCount < 0) {
    run.recoveryCount = 0;
  }
  if (!Array.isArray(run.events)) run.events = [];
  // 丢弃形状损坏的事件记录，保证序号连续可用
  run.events = run.events.filter(
    (item): item is AssistantRunEventRecord =>
      Boolean(item) &&
      typeof item === 'object' &&
      typeof item.seq === 'number' &&
      Number.isInteger(item.seq) &&
      item.seq > 0 &&
      typeof item.event === 'string' &&
      item.data !== undefined
  );
  run.events.sort((a, b) => a.seq - b.seq);
  const maxEventSeq = run.events.reduce((max, item) => Math.max(max, item.seq), 0);
  run.eventSeq = Math.max(
    typeof run.eventSeq === 'number' && Number.isFinite(run.eventSeq) ? run.eventSeq : 0,
    maxEventSeq
  );
  for (const state of run.steps) {
    if (!state.idempotencyKey) state.idempotencyKey = makeStepIdempotencyKey(run.runId, state.stepId);
    if (typeof state.attempts !== 'number' || !Number.isFinite(state.attempts) || state.attempts < 0) {
      state.attempts = 0;
    }
  }
  if (!run.currentStepId && (run.status === 'running' || run.status === 'needs_input' || run.status === 'awaiting_confirmation' || run.status === 'paused')) {
    const active = run.steps.find(
      (state) =>
        state.status === 'running' ||
        state.status === 'needs_input' ||
        state.status === 'awaiting_confirm'
    );
    if (active) run.currentStepId = active.stepId;
  }
  if (!Array.isArray(run.recoveryHistory)) run.recoveryHistory = [];
  return run;
}

/** plan 事件中的 run 快照不能带 events 数组，避免事件日志嵌套自引用式膨胀。 */
export function snapshotRunWithoutEvents(run: AssistantRun): AssistantRun {
  const copy = snapshot(run);
  delete copy.events;
  return copy;
}

export function appendRunEvent(run: AssistantRun, event: AssistantRunEvent): AssistantRunEventRecord {
  if (!Array.isArray(run.events)) run.events = [];
  if (typeof run.eventSeq !== 'number' || !Number.isFinite(run.eventSeq)) run.eventSeq = 0;
  const maxSeq = run.events.reduce((max, item) => Math.max(max, item.seq), 0);
  const seq = Math.max(run.eventSeq, maxSeq) + 1;
  const rawData = event.event === 'plan' ? snapshotRunWithoutEvents(event.data) : snapshot(event.data);
  const record: AssistantRunEventRecord = {
    seq,
    event: event.event,
    data: rawData as AssistantRunEvent['data'],
    at: new Date().toISOString()
  };
  run.events.push(record);
  run.eventSeq = seq;
  return record;
}

export function translateSkipReason(reason?: string): string {
  if (reason === 'dependency_failed') return '上一步没完成，这一步先跳过';
  if (reason === 'critical_failed') return '前面的关键步骤没完成';
  if (reason === 'cancelled') return '已取消';
  if (reason === 'kb_unavailable') return '知识库暂时用不了，这一步先跳过';
  return '这一步先跳过了';
}

function trimReasonPunct(text: string): string {
  return text.trim().replace(/[。；;，,、\s]+$/u, '');
}

/** 服务端确定性拼接总结，不额外调模型。 */
export function buildSummaryReply(run: AssistantRun): string {
  if (run.status === 'cancelled') {
    return '已取消，后面的步骤没有执行。';
  }

  const awaitingConfirm = run.steps.find((state) => state.status === 'awaiting_confirm');
  if (awaitingConfirm) {
    return '有一项操作需要您先确认，确认后才会继续；您不点确认，不会写入或导出。';
  }

  const needsInput = run.steps.find((state) => state.status === 'needs_input');
  if (needsInput && run.status === 'paused') {
    const question = needsInput.error?.message || '还需要您再补充一点信息。';
    return `${question}\n已暂停：等您补充超过 10 分钟。补充后请点「继续完成计划」，会从原来的步骤继续，不用重新描述全部任务。`;
  }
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

export function makeSummaryEvent(run: AssistantRun): AssistantRunEvent {
  return {
    event: 'summary',
    data: { runId: run.runId, status: run.status, replyText: buildSummaryReply(run) }
  };
}

export function makeStepEventData(runId: string, state: AssistantStepState) {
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

/**
 * 旧数据 / 未进入执行器的终态 run（例如创建计划后直接取消）没有事件日志时，
 * 根据当前快照生成一份确定性的回放事件，保证重连仍能拿到 plan → step → summary。
 */
export function buildFallbackReplayRecords(run: AssistantRun): AssistantRunEventRecord[] {
  const at = run.updatedAt || new Date().toISOString();
  let seq = 0;
  const records: AssistantRunEventRecord[] = [];
  records.push({
    seq: ++seq,
    event: 'plan',
    data: snapshotRunWithoutEvents(run),
    at
  });
  for (const state of run.steps) {
    records.push({
      seq: ++seq,
      event: 'step',
      data: makeStepEventData(run.runId, state) as AssistantRunEvent['data'],
      at
    });
  }
  records.push({
    seq: ++seq,
    event: 'summary',
    data: { runId: run.runId, status: run.status, replyText: buildSummaryReply(run) },
    at
  });
  return records;
}