import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AssistantPlan, AssistantPlanStep, AssistantRun, AssistantRunEvent } from '../shared/assistant/types';
import { isTerminalRunStatus } from '../shared/assistant/types';
import { INPUT_WAIT_TIMEOUT_MS, STEP_MAX_ATTEMPTS, STEP_TIMEOUT_MS } from '../shared/assistant/limits';
import { runPlan } from '../server/assistant/executor';
import { buildFallbackReplayRecords, normalizeAssistantRun } from '../server/assistant/runEvents';
import { runStore } from '../server/assistant/runStore';
import type { AssistantTool } from '../server/assistant/tools';
import { removeDirSafely, restoreEnv, snapshotEnv } from './helpers/testEnv';

let dataDir = '';
let runCounter = 0;
const envSnapshot = snapshotEnv();

function nextRunId(): string {
  runCounter += 1;
  return `run_${String(runCounter).padStart(12, 'a')}`;
}

function makeStep(
  id: string,
  tool: AssistantPlanStep['tool'],
  args: Record<string, unknown> = {},
  opts: { critical?: boolean; reason?: string } = {}
): AssistantPlanStep {
  return {
    id,
    tool,
    args,
    dependsOn: [],
    critical: opts.critical ?? true,
    reason: opts.reason ?? `完成第${id}步`
  };
}

async function createPlannedRun(steps: AssistantPlanStep[], userId = 'u_persist'): Promise<AssistantRun> {
  const now = new Date().toISOString();
  const runId = nextRunId();
  const plan: AssistantPlan = {
    schemaVersion: 'assistant-plan-v1',
    intent: 'multi-step',
    steps,
    missing: [],
    reply: ''
  };
  const run: AssistantRun = {
    runId,
    userId,
    status: 'planned',
    plan,
    steps: steps.map((step) => ({
      stepId: step.id,
      status: 'pending',
      idempotencyKey: `step:${runId}:${step.id}`,
      attempts: 0
    })),
    createdAt: now,
    updatedAt: now
  };
  await runStore.create(run);
  return run;
}

function makeCollector(): { events: AssistantRunEvent[]; emit: (event: AssistantRunEvent) => void } {
  const events: AssistantRunEvent[] = [];
  return {
    events,
    emit: (event) => events.push(JSON.parse(JSON.stringify(event)) as AssistantRunEvent)
  };
}

beforeAll(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-run-persist-'));
  process.env.TRZP_DATA_DIR = dataDir;
});

afterAll(() => {
  restoreEnv(envSnapshot);
  removeDirSafely(dataDir);
});

describe('P0-1 执行器：步骤超时、有限重试与持久化事件日志', () => {
  it('默认限制：单步 90s 超时、最多 2 次尝试、等待教师输入 10 分钟暂停', () => {
    expect(STEP_TIMEOUT_MS).toBe(90_000);
    expect(STEP_MAX_ATTEMPTS).toBe(2);
    expect(INPUT_WAIT_TIMEOUT_MS).toBe(10 * 60_000);
  });

  it('步骤超时只中止当前步骤并有限重试；第二次成功，不留失败结论', async () => {
    const run = await createPlannedRun([makeStep('s1', 'queryArchive', {}, { reason: '查一查档案' })]);
    let calls = 0;
    const tool: AssistantTool = async () => {
      calls += 1;
      if (calls === 1) {
        // 模拟卡死且不响应 signal 的工具：执行器仍必须按单步超时收口
        return await new Promise(() => undefined);
      }
      return { ok: true, data: { summary: '第二次成功' } };
    };
    const { events, emit } = makeCollector();
    const finalRun = await runPlan({
      run,
      user: { id: 'u_persist' },
      emit,
      tools: { queryArchive: tool },
      stepTimeoutMs: 30,
      retryDelayMs: 5,
      maxStepAttempts: 2
    });

    expect(calls).toBe(2);
    expect(finalRun.status).toBe('completed');
    expect(finalRun.steps[0].status).toBe('completed');
    expect(finalRun.steps[0].attempts).toBe(2);
    expect(finalRun.retryCount).toBeGreaterThanOrEqual(1);
    expect(finalRun.steps[0].idempotencyKey).toBe(`step:${run.runId}:s1`);
    expect(finalRun.lease).toBeNull();
    expect(events[events.length - 1].event).toBe('summary');

    const stored = await runStore.get('u_persist', run.runId);
    expect(stored).not.toBeNull();
    const storedEvents = stored!.events ?? [];
    expect(storedEvents.length).toBeGreaterThan(0);
    expect(storedEvents.map((e) => e.seq)).toEqual(storedEvents.map((_, i) => i + 1));
    expect(stored!.eventSeq).toBe(storedEvents[storedEvents.length - 1].seq);
    // plan 事件快照不嵌套 events 数组
    const planEvent = storedEvents.find((e) => e.event === 'plan');
    expect(planEvent && 'events' in (planEvent.data as Record<string, unknown>)).toBe(false);
    expect(storedEvents[storedEvents.length - 1].event).toBe('summary');
  });

  it('步骤连续超时达到上限 → 明确失败并记录 STEP_TIMEOUT，不伪装成功', async () => {
    const run = await createPlannedRun([makeStep('s1', 'queryArchive', {}, { reason: '整理档案' })]);
    const tool = vi.fn<AssistantTool>(async () => await new Promise(() => undefined));
    const { events, emit } = makeCollector();
    const finalRun = await runPlan({
      run,
      user: { id: 'u_persist' },
      emit,
      tools: { queryArchive: tool },
      stepTimeoutMs: 20,
      retryDelayMs: 5,
      maxStepAttempts: 2
    });

    expect(tool).toHaveBeenCalledTimes(2);
    expect(finalRun.status).toBe('failed');
    expect(finalRun.steps[0].status).toBe('failed');
    expect(finalRun.steps[0].error?.code).toBe('STEP_TIMEOUT');
    expect(finalRun.steps[0].attempts).toBe(2);
    expect(finalRun.errorCategory).toBe('STEP_TIMEOUT');
    const summary = events[events.length - 1];
    expect(summary.event).toBe('summary');
    if (summary.event === 'summary') {
      expect(summary.data.status).toBe('failed');
      expect(summary.data.replyText).toContain('超时');
    }
  });

  it('旧 run 数据兼容：读取时补齐默认字段；无事件日志的旧终态 run 回退生成连续 seq 回放', () => {
    const legacy = {
      runId: 'run_0000000000aa',
      userId: 'u_legacy',
      status: 'completed',
      plan: {
        schemaVersion: 'assistant-plan-v1',
        intent: 'multi-step',
        steps: [
          { id: 's1', tool: 'queryArchive', args: {}, dependsOn: [], critical: true, reason: '查看档案' }
        ],
        missing: [],
        reply: ''
      },
      steps: [{ stepId: 's1', status: 'completed' }],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:05.000Z'
    } as unknown as AssistantRun;
    normalizeAssistantRun(legacy);
    expect(legacy.planVersion).toBe(1);
    expect(legacy.retryCount).toBe(0);
    expect(legacy.recoveryCount).toBe(0);
    expect(legacy.eventSeq).toBe(0);
    expect(legacy.events).toEqual([]);
    expect(legacy.steps[0].idempotencyKey).toBe('step:run_0000000000aa:s1');
    expect(legacy.steps[0].attempts).toBe(0);

    const records = buildFallbackReplayRecords(legacy);
    expect(records.map((r) => r.event)).toEqual(['plan', 'step', 'summary']);
    expect(records.map((r) => r.seq)).toEqual([1, 2, 3]);
    expect((records[0].data as AssistantRun).events).toBeUndefined();
    expect((records[2].data as { status: string }).status).toBe('completed');
  });

  it('终态 run 再次 runPlan 只回放，不调用工具、不追加事件日志', async () => {
    const run = await createPlannedRun([makeStep('s1', 'queryArchive', {}, { reason: '整理档案' })]);
    const tool = vi.fn<AssistantTool>(async () => ({ ok: true, data: { summary: '完成' } }));
    const first = makeCollector();
    const done = await runPlan({
      run,
      user: { id: 'u_persist' },
      emit: first.emit,
      tools: { queryArchive: tool }
    });
    expect(done.status).toBe('completed');
    const storedBefore = await runStore.get('u_persist', run.runId);
    const eventsBefore = (storedBefore?.events ?? []).length;
    const seqBefore = storedBefore?.eventSeq ?? 0;

    const replay = makeCollector();
    const replayed = await runPlan({
      run: storedBefore!,
      user: { id: 'u_persist' },
      emit: replay.emit,
      tools: { queryArchive: tool },
      stepTimeoutMs: 20
    });
    expect(replayed.status).toBe('completed');
    expect(tool).toHaveBeenCalledTimes(1);
    expect(isTerminalRunStatus(replayed.status)).toBe(true);
    const storedAfter = await runStore.get('u_persist', run.runId);
    expect((storedAfter?.events ?? []).length).toBe(eventsBefore);
    expect(storedAfter?.eventSeq).toBe(seqBefore);
    expect(replay.events.map((e) => e.event)).toEqual(['plan', 'step', 'summary']);
  });
});