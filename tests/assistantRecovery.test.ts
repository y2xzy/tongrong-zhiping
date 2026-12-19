import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { AssistantPlan, AssistantPlanStep, AssistantRun, AssistantRunEventRecord } from '../shared/assistant/types';
import { completionPayload, lessonModelJson } from './helpers/mockModel';
import { closeServerSafely, removeDirSafely, restoreEnv, snapshotEnv } from './helpers/testEnv';

const envSnapshot = snapshotEnv();
const realFetch = globalThis.fetch.bind(globalThis);

let server: Server;
let baseUrl = '';
let dataDir = '';
let adminCookie = '';
let teacher: { id: string; cookie: string };
let runStore: typeof import('../server/assistant/runStore');
let runManager: typeof import('../server/assistant/runManager');

interface ApiResult {
  status: number;
  json: any;
  text: string;
  cookie: string;
}

interface ParsedEvent {
  id?: string;
  event: string;
  data: any;
}

async function api(
  route: string,
  opts: { method?: string; body?: unknown; cookie?: string; headers?: Record<string, string> } = {}
): Promise<ApiResult> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.cookie) headers['Cookie'] = opts.cookie;
  const res = await realFetch(`${baseUrl}${route}`, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    // SSE / 非 JSON
  }
  const setCookies = res.headers.getSetCookie();
  return { status: res.status, json, text, cookie: (setCookies[0] ?? '').split(';')[0] };
}

function parseSse(text: string): ParsedEvent[] {
  const events: ParsedEvent[] = [];
  for (const block of text.split('\n\n')) {
    if (!block.trim()) continue;
    let id = '';
    let event = '';
    let data = '';
    for (const line of block.split('\n')) {
      if (line.startsWith('id:')) id = line.slice(3).trim();
      if (line.startsWith('event:')) event = line.slice(6).trim();
      if (line.startsWith('data:')) data += line.slice(5).trim();
    }
    if (!event || !data) continue;
    events.push({ ...(id ? { id } : {}), event, data: JSON.parse(data) });
  }
  return events;
}

function nextRunId(): string {
  return `run_${randomBytes(6).toString('hex')}`;
}

async function createDirectRun(
  steps: AssistantPlanStep[],
  opts: { status?: AssistantRun['status']; userId?: string } = {}
): Promise<AssistantRun> {
  const userId = opts.userId ?? teacher.id;
  const runId = nextRunId();
  const now = new Date().toISOString();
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
    status: opts.status ?? 'planned',
    plan,
    steps: steps.map((step) => ({
      stepId: step.id,
      status: 'pending',
      idempotencyKey: `step:${runId}:${step.id}`,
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
  return run;
}

async function waitForRunStatus(
  cookie: string,
  runId: string,
  predicate: (status: string) => boolean,
  timeoutMs = 5000
): Promise<AssistantRun> {
  const deadline = Date.now() + timeoutMs;
  let last: AssistantRun | null = null;
  while (Date.now() < deadline) {
    const res = await api(`/api/assistant/runs/${runId}`, { cookie });
    if (res.status === 200) {
      last = res.json.run as AssistantRun;
      if (predicate(last.status)) return last;
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`等待 run 状态超时，最后状态=${last?.status ?? 'none'}`);
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

const LESSON_ARGS = {
  title: '建构区活动',
  ageGroup: '4-5',
  rawText: '活动目标：愿意和同伴一起搭积木。活动过程：先示范再分组搭建。'
};

const ARCHIVE_ARGS = {
  childAlias: '台账乐乐',
  ageGroup: '4-5',
  playZone: '建构区',
  summary: '乐乐今天主动邀请同伴一起搭桥，持续了十分钟。'
};

function archiveStep(overrides: Partial<AssistantPlanStep> = {}): AssistantPlanStep {
  return {
    id: 's1',
    tool: 'saveArchive',
    args: ARCHIVE_ARGS,
    dependsOn: [],
    critical: true,
    reason: '把乐乐的记录存进成长档案',
    ...overrides
  };
}

describe('P0-1 长任务持久化、断线恢复、超时暂停与启动恢复', () => {
  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-assistant-recovery-'));
    process.env.TRZP_DATA_DIR = dataDir;
    process.env.SESSION_SECRET = 'x'.repeat(32);
    process.env.DEEPSEEK_API_KEY = 'env-recovery-key';
    process.env.LLM_BASE_URL = 'https://recovery.example/v1';
    process.env.LLM_MODEL = 'deepseek-chat';
    process.env.ADMIN_INIT_PASSWORD = 'admin123456';
    process.env.NODE_ENV = 'test';
    delete process.env.COOKIE_SECURE;
    delete process.env.TRUST_PROXY;
    delete process.env.ASSISTANT_INPUT_WAIT_TIMEOUT_MS;

    vi.resetModules();
    const { createApp } = await import('../server/app');
    runStore = await import('../server/assistant/runStore');
    runManager = await import('../server/assistant/runManager');
    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const admin = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'admin123456' }
    });
    expect(admin.status).toBe(200);
    adminCookie = admin.cookie;

    const created = await api('/api/admin/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { username: 'recovery-teacher', displayName: '恢复测试老师', role: 'teacher', password: '123456' }
    });
    expect(created.status).toBe(201);
    const logged = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'recovery-teacher', password: '123456' }
    });
    expect(logged.status).toBe(200);
    const me = await api('/api/auth/me', { cookie: logged.cookie });
    teacher = { id: me.json.user.id, cookie: logged.cookie };
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.ASSISTANT_INPUT_WAIT_TIMEOUT_MS;
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await closeServerSafely(server);
    removeDirSafely(dataDir);
    restoreEnv(envSnapshot);
  });

  it('刷新/断线：SSE 客户端断开不取消服务端任务；用快照与 seq 游标重连可续传剩余事件直到 summary', async () => {
    const run = await createDirectRun([
      { id: 's1', tool: 'optimizeLesson', args: LESSON_ARGS, dependsOn: [], critical: true, reason: '修改教案' }
    ]);

    let releaseModel!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseModel = resolve;
    });
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let modelCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: any, init?: any) => {
        const url = typeof input === 'string' ? input : input?.url ?? String(input);
        if (url.startsWith(baseUrl)) return realFetch(input, init);
        modelCalls += 1;
        markStarted();
        await gate;
        return completionPayload(JSON.stringify(lessonModelJson()));
      })
    );

    const streamAbort = new AbortController();
    const firstResp = await realFetch(`${baseUrl}/api/assistant/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', Cookie: teacher.cookie },
      body: JSON.stringify({ runId: run.runId, idempotencyKey: 'disconnect-key-1' }),
      signal: streamAbort.signal
    });
    expect(firstResp.status).toBe(200);
    await started;

    // 模拟刷新/断网：直接中断客户端 SSE 连接
    streamAbort.abort();
    await sleep(80);

    const mid = await api(`/api/assistant/runs/${run.runId}`, { cookie: teacher.cookie });
    expect(mid.status).toBe(200);
    expect(mid.json.run.status).toBe('running');
    expect(mid.json.run.cancelReason).toBeUndefined();
    expect(mid.json.run.steps[0].status).toBe('running');
    const cursor = Number(mid.json.run.eventSeq ?? 0);
    expect(cursor).toBeGreaterThan(0);

    // 断线后用游标订阅 GET /events，服务端仍在执行，模型放行后应收到 summary 并自然结束
    const attachPromise = realFetch(
      `${baseUrl}/api/assistant/runs/${run.runId}/events?cursor=${cursor}`,
      { headers: { Accept: 'text/event-stream', Cookie: teacher.cookie } }
    );
    releaseModel();
    const attachResp = await attachPromise;
    expect(attachResp.status).toBe(200);
    const tailText = await attachResp.text();
    const tailEvents = parseSse(tailText);
    expect(tailEvents.length).toBeGreaterThan(0);
    expect(tailEvents.every((e) => e.data.seq > cursor)).toBe(true);
    expect(tailEvents.every((e) => typeof e.id === 'string' && Number(e.id) === e.data.seq)).toBe(true);
    expect(tailEvents[tailEvents.length - 1].event).toBe('summary');
    expect(tailEvents[tailEvents.length - 1].data.status).toBe('completed');

    const finalRun = await waitForRunStatus(teacher.cookie, run.runId, (s) => s === 'completed');
    expect(finalRun.steps[0].status).toBe('completed');
    expect(finalRun.steps[0].artifact?.module).toBe('lesson-optimizer');
    expect(finalRun.lease).toBeNull();
    expect(modelCalls).toBe(1);

    const stored = await runStore.get(teacher.id, run.runId);
    const seqs = (stored?.events ?? []).map((e) => e.seq);
    expect(seqs).toEqual(seqs.map((_, i) => i + 1));
    expect(stored?.eventSeq).toBe(seqs[seqs.length - 1]);
  });

  it('启动恢复：running/过期租约重新排队；已完成步骤与副作用不重复执行；记录恢复原因', async () => {
    const workspace = await import('../server/workspace/store');
    const { stableStepKey } = await import('../server/assistant/tools/queryArchive');

    // A. 上一进程中断：s1 已完成（副作用已写入档案），s2 中断在 running；租约持有者已不存在
    const recoveredRun = await createDirectRun([
      archiveStep({ id: 's1', critical: false, reason: '保存已有档案' }),
      { id: 's2', tool: 'queryArchive', args: {}, dependsOn: [], critical: false, reason: '查看已有档案' }
    ]);
    const archiveId = `arch-${stableStepKey(teacher.id, recoveredRun.runId, 's1')}`;
    const now = new Date().toISOString();
    workspace.upsertRecord(teacher.id, 'archives', {
      id: archiveId,
      childAlias: ARCHIVE_ARGS.childAlias,
      dateLabel: '2026-12-19（建构区）',
      ageGroup: '4-5',
      playZone: '建构区',
      supportTier: 1,
      partenStageName: '待补充',
      radarScores: { language: 0, social: 0, emotion: 0, cognition: 0, sensory: 0 },
      summary: '恢复前已写入的档案，不应被覆盖或重复新增',
      teacherNote: '恢复测试',
      createdAt: '2026-12-19T00:00:00.000Z',
      updatedAt: Date.now()
    });

    const storedA = (await runStore.get(teacher.id, recoveredRun.runId))!;
    storedA.status = 'running';
    storedA.lease = {
      ownerId: '999999-deadproc',
      acquiredAt: now,
      expiresAt: new Date(Date.now() + 60_000).toISOString()
    };
    storedA.steps[0].status = 'completed';
    storedA.steps[0].confirmed = true;
    storedA.steps[0].finishedAt = new Date(Date.now() - 2000).toISOString();
    storedA.eventSeq = 0;
    storedA.events = [];
    storedA.steps[1].status = 'running';
    storedA.steps[1].startedAt = now;
    storedA.steps[1].attempts = 1;
    await runStore.save(storedA);

    // B. 租约已过期（另一实例/旧进程持有）→ reason=lease_expired
    const expiredRun = await createDirectRun([
      { id: 's1', tool: 'queryArchive', args: {}, dependsOn: [], critical: false, reason: '查看已有档案' }
    ]);
    const storedB = (await runStore.get(teacher.id, expiredRun.runId))!;
    storedB.status = 'queued';
    storedB.lease = {
      ownerId: '999999-expired',
      acquiredAt: new Date(Date.now() - 120_000).toISOString(),
      expiresAt: new Date(Date.now() - 60_000).toISOString()
    };
    await runStore.save(storedB);

    const beforeArchiveCount = (workspace.getWorkspace(teacher.id).archives as unknown[]).length;
    const summary = await runManager.recoverUnfinishedRuns();
    expect(summary.recovered).toContain(recoveredRun.runId);
    expect(summary.recovered).toContain(expiredRun.runId);

    await runManager.waitForExecution(recoveredRun.runId, 5000);
    await runManager.waitForExecution(expiredRun.runId, 5000);
    const doneA = await waitForRunStatus(teacher.cookie, recoveredRun.runId, (s) => s === 'completed');
    const doneB = await waitForRunStatus(teacher.cookie, expiredRun.runId, (s) => s === 'completed');

    expect(doneA.recoveryCount).toBe(1);
    expect(doneA.lastRecoveryReason).toBe('server_restart');
    expect(doneA.retryCount).toBeGreaterThanOrEqual(1);
    expect(doneA.recoveryHistory?.[0]).toMatchObject({
      reason: 'server_restart',
      fromStatus: 'running',
      toStatus: 'queued',
      interruptedStepId: 's2'
    });
    expect(doneA.steps[0].status).toBe('completed');
    expect(doneA.steps[0].finishedAt).toBe(storedA.steps[0].finishedAt);
    expect(doneA.steps[1].status).toBe('completed');
    expect(doneA.steps[1].idempotencyKey).toBe(`step:${recoveredRun.runId}:s2`);

    // 已完成步骤 s1 的副作用没有重复执行，也没有覆盖原记录
    const archives = workspace.getWorkspace(teacher.id).archives as Array<Record<string, unknown>>;
    expect(archives.length).toBe(beforeArchiveCount);
    expect(archives.filter((a) => a.id === archiveId)).toHaveLength(1);
    expect(archives.find((a) => a.id === archiveId)?.summary).toBe('恢复前已写入的档案，不应被覆盖或重复新增');

    expect(doneB.recoveryCount).toBe(1);
    expect(doneB.lastRecoveryReason).toBe('lease_expired');
    expect(doneB.steps[0].status).toBe('completed');
    expect(doneB.lease).toBeNull();

    // 已完成任务不会被后续恢复扫描再次执行
    const second = await runManager.recoverUnfinishedRuns();
    expect(second.recovered).not.toContain(recoveredRun.runId);
    expect(workspace.getWorkspace(teacher.id).archives.length).toBe(beforeArchiveCount);
  });

  it('needs_input 等待超过阈值（默认 10 分钟）→ paused；resume 从原步骤继续并完成，不重复副作用', async () => {
    expect(runManager.getInputWaitTimeoutMs()).toBe(10 * 60_000);
    process.env.ASSISTANT_INPUT_WAIT_TIMEOUT_MS = '80';
    const run = await createDirectRun([
      archiveStep({ id: 's1', args: { ...ARCHIVE_ARGS, childAlias: '暂停乐乐', summary: '' } })
    ]);

    const first = await api('/api/assistant/run', {
      method: 'POST',
      cookie: teacher.cookie,
      headers: { Accept: 'text/event-stream' },
      body: { runId: run.runId, idempotencyKey: 'pause-key-1' }
    });
    expect(first.status).toBe(200);
    expect(first.text).toContain('继续完成计划');
    let current = await waitForRunStatus(teacher.cookie, run.runId, (s) => s === 'needs_input');
    expect(current.steps[0].status).toBe('needs_input');
    expect(current.needsInputSince).toBeTruthy();

    await sleep(180);
    current = await waitForRunStatus(teacher.cookie, run.runId, (s) => s === 'paused');
    expect(current.status).toBe('paused');
    expect(current.pauseReason).toBe('input_wait_timeout');
    expect(current.pausedAt).toBeTruthy();
    expect(current.errorCategory).toBe('INPUT_WAIT_TIMEOUT');
    const pausedSummary = [...(current.events ?? [])].reverse().find((e: AssistantRunEventRecord) => e.event === 'summary');
    expect(pausedSummary?.data && (pausedSummary.data as any).status).toBe('paused');
    expect(pausedSummary?.data && String((pausedSummary.data as any).replyText)).toContain('已暂停');

    // 暂停状态直接 POST /run 不启动重复执行，提示先补充
    const pausedRun = await api('/api/assistant/run', {
      method: 'POST',
      cookie: teacher.cookie,
      body: { runId: run.runId, idempotencyKey: 'pause-key-direct' }
    });
    expect(pausedRun.status).toBe(409);
    expect(pausedRun.json.code).toBe('RESUME_REQUIRED');

    const resumed = await api(`/api/assistant/runs/${run.runId}/resume`, {
      method: 'POST',
      cookie: teacher.cookie,
      body: { stepId: 's1', input: '乐乐在建构区主动邀请同伴一起搭桥，玩了十分钟。' }
    });
    expect(resumed.status).toBe(200);
    expect(resumed.json.run.status).toBe('planned');
    expect(resumed.json.run.planVersion).toBeGreaterThanOrEqual(2);
    expect(resumed.json.run.steps[0].status).toBe('pending');
    expect(resumed.json.run.pausedAt).toBeUndefined();
    expect(resumed.json.run.needsInputSince).toBeUndefined();

    const second = await api('/api/assistant/run', {
      method: 'POST',
      cookie: teacher.cookie,
      headers: { Accept: 'text/event-stream' },
      body: { runId: run.runId, idempotencyKey: 'pause-key-2', cursor: resumed.json.run.eventSeq ?? 0 }
    });
    expect(second.status).toBe(200);
    current = await waitForRunStatus(teacher.cookie, run.runId, (s) => s === 'awaiting_confirmation');
    expect(current.steps[0].status).toBe('awaiting_confirm');
    expect(current.steps[0].data?.confirm).toBeTruthy();

    const approve = await api(`/api/assistant/runs/${run.runId}/confirm`, {
      method: 'POST',
      cookie: teacher.cookie,
      body: { stepId: 's1', decision: 'approve' }
    });
    expect(approve.status).toBe(200);
    const third = await api('/api/assistant/run', {
      method: 'POST',
      cookie: teacher.cookie,
      headers: { Accept: 'text/event-stream' },
      body: { runId: run.runId, idempotencyKey: 'pause-key-3', cursor: approve.json.run.eventSeq ?? 0 }
    });
    expect(third.status).toBe(200);
    const completed = await waitForRunStatus(teacher.cookie, run.runId, (s) => s === 'completed');
    expect(completed.steps[0].status).toBe('completed');
    expect(completed.errorCategory).toBeUndefined();

    const workspace = await import('../server/workspace/store');
    const archives = workspace.getWorkspace(teacher.id).archives as Array<Record<string, unknown>>;
    const saved = archives.filter((a) => a.childAlias === '暂停乐乐');
    expect(saved).toHaveLength(1);
    expect(saved[0].summary).toContain('主动邀请同伴一起搭桥');

    // 重复确认 + 终态再次 POST /run 回放：不重复写档案
    const approveAgain = await api(`/api/assistant/runs/${run.runId}/confirm`, {
      method: 'POST',
      cookie: teacher.cookie,
      body: { stepId: 's1', decision: 'approve' }
    });
    expect(approveAgain.status).toBe(200);
    const replay = await api('/api/assistant/run', {
      method: 'POST',
      cookie: teacher.cookie,
      body: { runId: run.runId, idempotencyKey: 'pause-key-4' }
    });
    expect(replay.status).toBe(200);
    const replayEvents = parseSse(replay.text);
    expect(replayEvents[replayEvents.length - 1].event).toBe('summary');
    expect(replayEvents[replayEvents.length - 1].data.status).toBe('completed');
    expect((workspace.getWorkspace(teacher.id).archives as unknown[]).filter((a: any) => a.childAlias === '暂停乐乐')).toHaveLength(1);
  });

  it('并发与重复回调：同一 run 同时两次 POST /run 只执行一次，另一请求 409；同一用户另一 run 409 ANOTHER_RUN_ACTIVE', async () => {
    const run = await createDirectRun([
      { id: 's1', tool: 'optimizeLesson', args: LESSON_ARGS, dependsOn: [], critical: true, reason: '修改教案' }
    ]);
    const otherRun = await createDirectRun([
      { id: 's1', tool: 'queryArchive', args: {}, dependsOn: [], critical: false, reason: '查看档案' }
    ]);

    let releaseModel!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseModel = resolve;
    });
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let modelCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: any, init?: any) => {
        const url = typeof input === 'string' ? input : input?.url ?? String(input);
        if (url.startsWith(baseUrl)) return realFetch(input, init);
        modelCalls += 1;
        markStarted();
        await gate;
        return completionPayload(JSON.stringify(lessonModelJson()));
      })
    );

    const firstPromise = realFetch(`${baseUrl}/api/assistant/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', Cookie: teacher.cookie },
      body: JSON.stringify({ runId: run.runId, idempotencyKey: 'concurrent-a' })
    });
    await started;

    // 并发重复请求同一 run：不启动第二个执行
    const duplicate = await api('/api/assistant/run', {
      method: 'POST',
      cookie: teacher.cookie,
      headers: { Accept: 'text/event-stream' },
      body: { runId: run.runId, idempotencyKey: 'concurrent-b' }
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.json.code).toBe('RUN_ALREADY_RUNNING');

    // 同一用户另一个 run：被“同一用户同时只有一个活跃任务”拦截
    const other = await api('/api/assistant/run', {
      method: 'POST',
      cookie: teacher.cookie,
      headers: { Accept: 'text/event-stream' },
      body: { runId: otherRun.runId, idempotencyKey: 'concurrent-other' }
    });
    expect(other.status).toBe(409);
    expect(other.json.code).toBe('ANOTHER_RUN_ACTIVE');

    releaseModel();
    const firstResp = await firstPromise;
    expect(firstResp.status).toBe(200);
    const firstText = await firstResp.text();
    const events = parseSse(firstText);
    expect(events[events.length - 1].event).toBe('summary');
    expect(events[events.length - 1].data.status).toBe('completed');
    const finalRun = await waitForRunStatus(teacher.cookie, run.runId, (s) => s === 'completed');
    expect(finalRun.steps[0].attempts).toBe(1);
    expect(modelCalls).toBe(1);

    // 重复回调 / 终态再次 POST /run：只回放，不再调用模型，不改变结果
    const replay = await api('/api/assistant/run', {
      method: 'POST',
      cookie: teacher.cookie,
      body: { runId: run.runId, idempotencyKey: 'concurrent-replay' }
    });
    expect(replay.status).toBe(200);
    const replayEvents = parseSse(replay.text);
    expect(replayEvents[replayEvents.length - 1].event).toBe('summary');
    expect(replayEvents[replayEvents.length - 1].data.status).toBe('completed');
    expect(modelCalls).toBe(1);
    const otherStored = await runStore.get(teacher.id, otherRun.runId);
    expect(otherStored?.status).toBe('planned');

    // 清理未开始的其他 run，避免影响后续用例
    const cancelled = await api(`/api/assistant/runs/${otherRun.runId}/cancel`, {
      method: 'POST',
      cookie: teacher.cookie
    });
    expect(cancelled.status).toBe(200);
    expect(cancelled.json.run.status).toBe('cancelled');
  });

  it('幂等与事件序号：重复 confirm / resume / cancel / run 不重复副作用或追加事件，事件 seq 严格递增不重复', async () => {
    const workspace = await import('../server/workspace/store');
    const assertRunEventsMonotonic = (run: AssistantRun): void => {
      const seqs = (run.events ?? []).map((e) => e.seq);
      expect(seqs).toEqual(seqs.map((_, i) => i + 1));
      expect(run.eventSeq).toBe(seqs.length);
      expect(new Set(seqs).size).toBe(seqs.length);
    };
    const assertSseMonotonic = (events: ParsedEvent[]): void => {
      const ids = events.map((e) => Number(e.id));
      expect(ids.length).toBeGreaterThan(0);
      expect(ids.every((id) => Number.isInteger(id) && id > 0)).toBe(true);
      for (let i = 0; i < events.length; i += 1) {
        expect(events[i].id).toBe(String(events[i].data.seq));
        if (i > 0) expect(events[i].data.seq).toBeGreaterThan(events[i - 1].data.seq);
      }
    };

    // A. confirm / run 幂等：确认前后重复 confirm、终态重复 /run 不追加事件、不重复写档案
    const confirmedRun = await createDirectRun([
      archiveStep({ args: { ...ARCHIVE_ARGS, childAlias: '幂等安安' } })
    ]);
    const firstStream = await api('/api/assistant/run', {
      method: 'POST',
      cookie: teacher.cookie,
      headers: { Accept: 'text/event-stream' },
      body: { runId: confirmedRun.runId, idempotencyKey: 'idem-run-1' }
    });
    expect(firstStream.status).toBe(200);
    assertSseMonotonic(parseSse(firstStream.text));
    let current = (await runStore.get(teacher.id, confirmedRun.runId))!;
    expect(current.status).toBe('awaiting_confirmation');
    assertRunEventsMonotonic(current);
    const awaitingSeq = current.eventSeq;
    const awaitingEventCount = current.events?.length ?? 0;

    // 等待确认时重复 /run：409 且不追加事件
    const awaitingRunAgain = await api('/api/assistant/run', {
      method: 'POST',
      cookie: teacher.cookie,
      body: { runId: confirmedRun.runId, idempotencyKey: 'idem-run-awaiting' }
    });
    expect(awaitingRunAgain.status).toBe(409);
    expect(awaitingRunAgain.json.code).toBe('CONFIRMATION_REQUIRED');
    current = (await runStore.get(teacher.id, confirmedRun.runId))!;
    expect(current.eventSeq).toBe(awaitingSeq);
    expect(current.events?.length).toBe(awaitingEventCount);

    const approve1 = await api(`/api/assistant/runs/${confirmedRun.runId}/confirm`, {
      method: 'POST',
      cookie: teacher.cookie,
      body: { stepId: 's1', decision: 'approve' }
    });
    expect(approve1.status).toBe(200);
    const confirmedSnapshot = approve1.json.run as AssistantRun;
    expect(confirmedSnapshot.steps[0].confirmed).toBe(true);
    expect(confirmedSnapshot.steps[0].status).toBe('pending');
    expect(confirmedSnapshot.planVersion).toBe(2);

    // 重复 confirm：返回同一快照，不推进 planVersion、不追加事件
    const approve2 = await api(`/api/assistant/runs/${confirmedRun.runId}/confirm`, {
      method: 'POST',
      cookie: teacher.cookie,
      body: { stepId: 's1', decision: 'approve' }
    });
    expect(approve2.status).toBe(200);
    expect(approve2.json.run.planVersion).toBe(2);
    expect(approve2.json.run.eventSeq).toBe(confirmedSnapshot.eventSeq);
    expect(approve2.json.run.updatedAt).toBe(confirmedSnapshot.updatedAt);
    expect(approve2.json.run.steps[0].confirmedAt).toBe(confirmedSnapshot.steps[0].confirmedAt);
    expect(approve2.json.run.events?.length).toBe(confirmedSnapshot.events?.length);

    const secondStream = await api('/api/assistant/run', {
      method: 'POST',
      cookie: teacher.cookie,
      headers: { Accept: 'text/event-stream' },
      body: { runId: confirmedRun.runId, idempotencyKey: 'idem-run-2', cursor: confirmedSnapshot.eventSeq ?? 0 }
    });
    expect(secondStream.status).toBe(200);
    assertSseMonotonic(parseSse(secondStream.text));
    current = await waitForRunStatus(teacher.cookie, confirmedRun.runId, (s) => s === 'completed');
    assertRunEventsMonotonic(current);
    const completedSeq = current.eventSeq;
    const completedEventCount = current.events?.length ?? 0;
    const archivesAfterComplete = (workspace.getWorkspace(teacher.id).archives as Array<Record<string, unknown>>).filter(
      (a) => a.childAlias === '幂等安安'
    );
    expect(archivesAfterComplete).toHaveLength(1);

    // 终态重复 /run：只回放，事件 seq 不变、不重复调用工具/写档案
    const replay = await api('/api/assistant/run', {
      method: 'POST',
      cookie: teacher.cookie,
      body: { runId: confirmedRun.runId, idempotencyKey: 'idem-run-replay' }
    });
    expect(replay.status).toBe(200);
    const replayEvents = parseSse(replay.text);
    assertSseMonotonic(replayEvents);
    expect(replayEvents).toHaveLength(completedEventCount);
    expect(replayEvents[replayEvents.length - 1].data.status).toBe('completed');
    current = (await runStore.get(teacher.id, confirmedRun.runId))!;
    expect(current.eventSeq).toBe(completedSeq);
    expect(current.events?.length).toBe(completedEventCount);
    assertRunEventsMonotonic(current);
    expect(
      (workspace.getWorkspace(teacher.id).archives as Array<Record<string, unknown>>).filter((a) => a.childAlias === '幂等安安')
    ).toHaveLength(1);

    // 已完成步骤重复 confirm：200 且事件序号不变
    const approveAfterDone = await api(`/api/assistant/runs/${confirmedRun.runId}/confirm`, {
      method: 'POST',
      cookie: teacher.cookie,
      body: { stepId: 's1', decision: 'approve' }
    });
    expect(approveAfterDone.status).toBe(200);
    expect(approveAfterDone.json.run.eventSeq).toBe(completedSeq);

    // B. resume 幂等：首次 resume 后、重新执行前重复提交返回同一快照且不推进 planVersion/事件
    const resumedRun = await createDirectRun([
      archiveStep({ id: 's1', args: { ...ARCHIVE_ARGS, childAlias: '幂等安安', summary: '' } })
    ]);
    const needStream = await api('/api/assistant/run', {
      method: 'POST',
      cookie: teacher.cookie,
      headers: { Accept: 'text/event-stream' },
      body: { runId: resumedRun.runId, idempotencyKey: 'idem-res-1' }
    });
    expect(needStream.status).toBe(200);
    let storedResume = await waitForRunStatus(teacher.cookie, resumedRun.runId, (s) => s === 'needs_input');
    assertRunEventsMonotonic(storedResume);
    const needsSeq = storedResume.eventSeq;

    const resumeAgainWhileWaiting = await api('/api/assistant/run', {
      method: 'POST',
      cookie: teacher.cookie,
      body: { runId: resumedRun.runId, idempotencyKey: 'idem-res-wait' }
    });
    expect(resumeAgainWhileWaiting.status).toBe(409);
    expect(resumeAgainWhileWaiting.json.code).toBe('RESUME_REQUIRED');
    expect((await runStore.get(teacher.id, resumedRun.runId))?.eventSeq).toBe(needsSeq);

    const resume1 = await api(`/api/assistant/runs/${resumedRun.runId}/resume`, {
      method: 'POST',
      cookie: teacher.cookie,
      body: { stepId: 's1', input: '安安今天主动邀请同伴一起搭桥，玩了十分钟。' }
    });
    expect(resume1.status).toBe(200);
    const resumedSnapshot = resume1.json.run as AssistantRun;
    expect(resumedSnapshot.status).toBe('planned');
    expect(resumedSnapshot.planVersion).toBe(2);
    expect(resumedSnapshot.eventSeq).toBe(needsSeq);
    const resume2 = await api(`/api/assistant/runs/${resumedRun.runId}/resume`, {
      method: 'POST',
      cookie: teacher.cookie,
      body: { stepId: 's1', input: '安安今天主动邀请同伴一起搭桥，玩了十分钟。' }
    });
    expect(resume2.status).toBe(200);
    expect(resume2.json.run.planVersion).toBe(2);
    expect(resume2.json.run.eventSeq).toBe(needsSeq);
    expect(resume2.json.run.updatedAt).toBe(resumedSnapshot.updatedAt);
    expect(resume2.json.run.resumedAt).toBe(resumedSnapshot.resumedAt);
    expect(resume2.json.run.steps[0].status).toBe('pending');
    assertRunEventsMonotonic(resume2.json.run as AssistantRun);

    // 继续执行完成，只写一份档案，事件序号始终连续递增
    const aliasCountBeforeResumeRun = (
      workspace.getWorkspace(teacher.id).archives as Array<Record<string, unknown>>
    ).filter((a) => a.childAlias === '幂等安安').length;
    const resumeRunStream = await api('/api/assistant/run', {
      method: 'POST',
      cookie: teacher.cookie,
      headers: { Accept: 'text/event-stream' },
      body: { runId: resumedRun.runId, idempotencyKey: 'idem-res-2', cursor: needsSeq }
    });
    expect(resumeRunStream.status).toBe(200);
    assertSseMonotonic(parseSse(resumeRunStream.text));
    await waitForRunStatus(teacher.cookie, resumedRun.runId, (s) => s === 'awaiting_confirmation');
    const resumeApprove = await api(`/api/assistant/runs/${resumedRun.runId}/confirm`, {
      method: 'POST',
      cookie: teacher.cookie,
      body: { stepId: 's1', decision: 'approve' }
    });
    expect(resumeApprove.status).toBe(200);
    const finishStream = await api('/api/assistant/run', {
      method: 'POST',
      cookie: teacher.cookie,
      headers: { Accept: 'text/event-stream' },
      body: { runId: resumedRun.runId, idempotencyKey: 'idem-res-3' }
    });
    expect(finishStream.status).toBe(200);
    assertSseMonotonic(parseSse(finishStream.text));
    const resumeDone = await waitForRunStatus(teacher.cookie, resumedRun.runId, (s) => s === 'completed');
    assertRunEventsMonotonic(resumeDone);
    expect(
      (workspace.getWorkspace(teacher.id).archives as Array<Record<string, unknown>>).filter((a) => a.childAlias === '幂等安安')
    ).toHaveLength(aliasCountBeforeResumeRun + 1);

    // C. cancel 幂等：重复取消返回同一终态快照，不追加事件
    const cancelRun = await createDirectRun([
      { id: 's1', tool: 'queryArchive', args: {}, dependsOn: [], critical: false, reason: '查看档案' }
    ]);
    const cancel1 = await api(`/api/assistant/runs/${cancelRun.runId}/cancel`, { method: 'POST', cookie: teacher.cookie });
    expect(cancel1.status).toBe(200);
    const cancelledRun = cancel1.json.run as AssistantRun;
    expect(cancelledRun.status).toBe('cancelled');
    assertRunEventsMonotonic(cancelledRun);
    const cancel2 = await api(`/api/assistant/runs/${cancelRun.runId}/cancel`, { method: 'POST', cookie: teacher.cookie });
    expect(cancel2.status).toBe(200);
    expect(cancel2.json.run.status).toBe('cancelled');
    expect(cancel2.json.run.eventSeq).toBe(cancelledRun.eventSeq);
    expect(cancel2.json.run.events?.length).toBe(cancelledRun.events?.length);
    expect(cancel2.json.run.updatedAt).toBe(cancelledRun.updatedAt);
    assertRunEventsMonotonic(cancel2.json.run as AssistantRun);
  });
});