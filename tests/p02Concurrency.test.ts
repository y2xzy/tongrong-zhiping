import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { AssistantPlan, AssistantPlanStep, AssistantRun } from '../shared/assistant/types';
import { closeServerSafely, removeDirSafely, restoreEnv, snapshotEnv } from './helpers/testEnv';

const envSnapshot = snapshotEnv();
const realFetch = globalThis.fetch.bind(globalThis);

let server: Server;
let baseUrl = '';
let dataDir = '';
let adminCookie = '';
let teacher: { id: string; cookie: string };
let runStore: typeof import('../server/assistant/runStore');

interface ApiResult {
  status: number;
  json: any;
  text: string;
  cookie: string;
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

function assertRunEventsMonotonic(run: AssistantRun): void {
  const seqs = (run.events ?? []).map((e) => e.seq);
  expect(seqs).toEqual(seqs.map((_, i) => i + 1));
  expect(new Set(seqs).size).toBe(seqs.length);
  expect(run.eventSeq).toBe(seqs.length);
}

function assertSseMonotonic(text: string): void {
  const blocks = text.split('\n\n').filter((b) => b.trim());
  const ids: number[] = [];
  for (const block of blocks) {
    let id = '';
    let data = '';
    for (const line of block.split('\n')) {
      if (line.startsWith('id:')) id = line.slice(3).trim();
      if (line.startsWith('data:')) data += line.slice(5).trim();
    }
    if (!id || !data) continue;
    const parsed = JSON.parse(data) as { seq: number };
    expect(Number(id)).toBe(parsed.seq);
    ids.push(parsed.seq);
  }
  expect(ids.length).toBeGreaterThan(0);
  for (let i = 1; i < ids.length; i += 1) {
    expect(ids[i]).toBeGreaterThan(ids[i - 1]);
  }
}

const ARCHIVE_ARGS = {
  childAlias: '并发小禾',
  ageGroup: '4-5',
  playZone: '建构区',
  summary: '小禾今天主动邀请同伴一起搭桥，持续了十分钟。'
};

function archiveStep(overrides: Partial<AssistantPlanStep> = {}): AssistantPlanStep {
  return {
    id: 's1',
    tool: 'saveArchive',
    args: ARCHIVE_ARGS,
    dependsOn: [],
    critical: true,
    reason: '把记录存进成长档案',
    ...overrides
  };
}

async function createDirectRun(steps: AssistantPlanStep[]): Promise<AssistantRun> {
  const runId = `run_${randomBytes(6).toString('hex')}`;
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
    userId: teacher.id,
    status: 'planned',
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
  runId: string,
  predicate: (status: string) => boolean,
  timeoutMs = 5000
): Promise<AssistantRun> {
  const deadline = Date.now() + timeoutMs;
  let last: AssistantRun | null = null;
  while (Date.now() < deadline) {
    const res = await api(`/api/assistant/runs/${runId}`, { cookie: teacher.cookie });
    if (res.status === 200) {
      last = res.json.run as AssistantRun;
      if (predicate(last.status)) return last;
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`等待 run 状态超时，最后状态=${last?.status ?? 'none'}`);
}

describe('P0-2 单实例并发状态转换与幂等', () => {
  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-p02-concurrency-'));
    process.env.TRZP_DATA_DIR = dataDir;
    process.env.SESSION_SECRET = 'c'.repeat(32);
    process.env.DEEPSEEK_API_KEY = 'env-concurrency-key';
    process.env.LLM_BASE_URL = 'https://concurrency.example/v1';
    process.env.LLM_MODEL = 'deepseek-chat';
    process.env.ADMIN_INIT_PASSWORD = 'admin123456';
    process.env.NODE_ENV = 'test';
    delete process.env.COOKIE_SECURE;
    delete process.env.TRUST_PROXY;
    delete process.env.ASSISTANT_INPUT_WAIT_TIMEOUT_MS;

    vi.resetModules();
    const { createApp } = await import('../server/app');
    runStore = await import('../server/assistant/runStore');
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
      body: { username: 'p02-teacher', displayName: '并发测试老师', role: 'teacher', password: '123456' }
    });
    expect(created.status).toBe(201);
    const logged = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'p02-teacher', password: '123456' }
    });
    expect(logged.status).toBe(200);
    const me = await api('/api/auth/me', { cookie: logged.cookie });
    teacher = { id: me.json.user.id, cookie: logged.cookie };
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await closeServerSafely(server);
    removeDirSafely(dataDir);
    restoreEnv(envSnapshot);
  });

  it('同一 run 并发 confirm：只确认一次、同一快照、事件序号不重复；完成后只产生一次档案副作用', async () => {
    const workspace = await import('../server/workspace/store');
    const run = await createDirectRun([archiveStep({ args: { ...ARCHIVE_ARGS, childAlias: '并发确认安安' } })]);
    const first = await api('/api/assistant/run', {
      method: 'POST',
      cookie: teacher.cookie,
      headers: { Accept: 'text/event-stream' },
      body: { runId: run.runId, idempotencyKey: 'p02-confirm-run-1' }
    });
    expect(first.status).toBe(200);
    assertSseMonotonic(first.text);
    let current = await waitForRunStatus(run.runId, (s) => s === 'awaiting_confirmation');
    const awaitingSeq = current.eventSeq;

    const [a, b] = await Promise.all([
      api(`/api/assistant/runs/${run.runId}/confirm`, {
        method: 'POST',
        cookie: teacher.cookie,
        body: { stepId: 's1', decision: 'approve' }
      }),
      api(`/api/assistant/runs/${run.runId}/confirm`, {
        method: 'POST',
        cookie: teacher.cookie,
        body: { stepId: 's1', decision: 'approve' }
      })
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    const snapA = a.json.run as AssistantRun;
    const snapB = b.json.run as AssistantRun;
    expect(snapA.planVersion).toBe(2);
    expect(snapB.planVersion).toBe(2);
    expect(snapA.eventSeq).toBe(awaitingSeq);
    expect(snapB.eventSeq).toBe(awaitingSeq);
    expect(snapA.updatedAt).toBe(snapB.updatedAt);
    expect(snapA.steps[0].confirmedAt).toBe(snapB.steps[0].confirmedAt);
    expect(snapA.steps[0].confirmed).toBe(true);
    expect(snapA.steps[0].status).toBe('pending');

    const stored = (await runStore.get(teacher.id, run.runId))!;
    assertRunEventsMonotonic(stored);

    const next = await api('/api/assistant/run', {
      method: 'POST',
      cookie: teacher.cookie,
      headers: { Accept: 'text/event-stream' },
      body: { runId: run.runId, idempotencyKey: 'p02-confirm-run-2', cursor: awaitingSeq }
    });
    expect(next.status).toBe(200);
    assertSseMonotonic(next.text);
    current = await waitForRunStatus(run.runId, (s) => s === 'completed');
    assertRunEventsMonotonic(current);
    expect(current.steps[0].status).toBe('completed');
    const archives = (workspace.getWorkspace(teacher.id).archives as Array<Record<string, unknown>>).filter(
      (item) => item.childAlias === '并发确认安安'
    );
    expect(archives).toHaveLength(1);
  });

  it('同一 run 并发 resume：第二次返回同一幂等快照，不重复推进 planVersion、不追加事件', async () => {
    const run = await createDirectRun([
      archiveStep({ args: { ...ARCHIVE_ARGS, childAlias: '并发补充小禾', summary: '' } })
    ]);
    const first = await api('/api/assistant/run', {
      method: 'POST',
      cookie: teacher.cookie,
      headers: { Accept: 'text/event-stream' },
      body: { runId: run.runId, idempotencyKey: 'p02-resume-run-1' }
    });
    expect(first.status).toBe(200);
    const waiting = await waitForRunStatus(run.runId, (s) => s === 'needs_input');
    assertRunEventsMonotonic(waiting);
    const needsSeq = waiting.eventSeq;

    const payload = { stepId: 's1', input: '小禾主动邀请同伴一起搭桥，玩了十分钟。' };
    const [a, b] = await Promise.all([
      api(`/api/assistant/runs/${run.runId}/resume`, { method: 'POST', cookie: teacher.cookie, body: payload }),
      api(`/api/assistant/runs/${run.runId}/resume`, { method: 'POST', cookie: teacher.cookie, body: payload })
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.json.run.status).toBe('planned');
    expect(b.json.run.status).toBe('planned');
    expect(a.json.run.planVersion).toBe(2);
    expect(b.json.run.planVersion).toBe(2);
    expect(a.json.run.eventSeq).toBe(needsSeq);
    expect(b.json.run.eventSeq).toBe(needsSeq);
    expect(a.json.run.updatedAt).toBe(b.json.run.updatedAt);
    expect(a.json.run.resumedAt).toBe(b.json.run.resumedAt);
    expect(a.json.run.steps[0].status).toBe('pending');
    assertRunEventsMonotonic((await runStore.get(teacher.id, run.runId))!);

    // 清理：取消该 run，避免影响后续用例
    const cancelled = await api(`/api/assistant/runs/${run.runId}/cancel`, {
      method: 'POST',
      cookie: teacher.cookie
    });
    expect(cancelled.status).toBe(200);
    expect(cancelled.json.run.status).toBe('cancelled');
  });

  it('同一 run 并发 cancel：两次都返回同一终态快照，状态不回退、事件序号不重复或倒退', async () => {
    const run = await createDirectRun([
      { id: 's1', tool: 'queryArchive', args: {}, dependsOn: [], critical: false, reason: '查看档案' }
    ]);
    const [a, b] = await Promise.all([
      api(`/api/assistant/runs/${run.runId}/cancel`, { method: 'POST', cookie: teacher.cookie }),
      api(`/api/assistant/runs/${run.runId}/cancel`, { method: 'POST', cookie: teacher.cookie })
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    const runA = a.json.run as AssistantRun;
    const runB = b.json.run as AssistantRun;
    expect(runA.status).toBe('cancelled');
    expect(runB.status).toBe('cancelled');
    expect(runA.eventSeq).toBe(runB.eventSeq);
    expect(runA.events?.length).toBe(runB.events?.length);
    expect(runA.updatedAt).toBe(runB.updatedAt);
    expect(runA.cancelReason).toBe('user_cancelled');
    expect(runA.cancelReason).toBe(runB.cancelReason);
    assertRunEventsMonotonic(runA);
    assertRunEventsMonotonic((await runStore.get(teacher.id, run.runId))!);
  });
});