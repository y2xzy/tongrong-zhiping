import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { closeServerSafely, removeDirSafely, restoreEnv, snapshotEnv } from './helpers/testEnv';

const envSnapshot = snapshotEnv();
import { DEFAULT_SYSTEM_PROMPTS } from '../shared/agent/prompts';
import { PLANNER_SYSTEM_PROMPT } from '../server/assistant/planner';
import type { AssistantRun } from '../shared/assistant/types';
import { completionPayload, lessonModelJson, observationModelJson } from './helpers/mockModel';

const realFetch = globalThis.fetch.bind(globalThis);

let server: Server;
let baseUrl: string;
let dataDir: string;
let runStore: typeof import('../server/assistant/runStore');

interface ApiResult {
  status: number;
  json: any;
  text: string;
  setCookies: string[];
  cookie: string;
}

interface ParsedEvent {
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
    // 非 JSON（例如 SSE）
  }
  const setCookies = res.headers.getSetCookie();
  return { status: res.status, json, text, setCookies, cookie: (setCookies[0] ?? '').split(';')[0] };
}

async function login(username: string, password: string): Promise<ApiResult> {
  return api('/api/auth/login', { method: 'POST', body: { username, password } });
}

function parseSse(text: string): ParsedEvent[] {
  const events: ParsedEvent[] = [];
  for (const block of text.split('\n\n')) {
    if (!block.trim()) continue;
    let event = '';
    let data = '';
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      if (line.startsWith('data:')) data += line.slice(5).trim();
    }
    if (!event || !data) continue;
    events.push({ event, data: JSON.parse(data) });
  }
  return events;
}

interface CapturedModelCall {
  url: string;
  auth: string;
  body: any;
}

function stubModelFetch(
  responder: (call: CapturedModelCall, index: number) => Response | string | Record<string, unknown>
): CapturedModelCall[] {
  const calls: CapturedModelCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input?.url ?? String(input);
      if (url.startsWith(baseUrl)) {
        return realFetch(input, init);
      }
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const call: CapturedModelCall = {
        url,
        auth: headers.Authorization ?? headers.authorization ?? '',
        body: init?.body ? JSON.parse(String(init.body)) : {}
      };
      const idx = calls.length;
      calls.push(call);
      const out = responder(call, idx);
      if (typeof out === 'string') return completionPayload(out);
      if (out instanceof Response) return out;
      return completionPayload(JSON.stringify(out));
    })
  );
  return calls;
}

function planJson(steps: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 'assistant-plan-v1',
    intent: 'multi-step',
    steps,
    missing: [],
    reply: '',
    ...extra
  };
}

const OBS_ARGS = {
  childAlias: '林林',
  ageGroup: '4-5',
  playZone: '建构区',
  rawText: '林林在建构区独自搭积木十五分钟，同伴靠近时把积木护在怀里。'
};

const LESSON_ARGS = {
  title: '建构区活动',
  ageGroup: '4-5',
  rawText: '活动目标：愿意和同伴一起搭积木。活动过程：先示范再分组搭建。'
};

const TWO_STEP_PLAN = planJson([
  {
    id: 's1',
    tool: 'analyzeObservation',
    args: OBS_ARGS,
    dependsOn: [],
    critical: true,
    reason: '整理林林的观察记录'
  },
  {
    id: 's2',
    tool: 'optimizeLesson',
    args: LESSON_ARGS,
    dependsOn: [],
    critical: true,
    reason: '修改配套教案'
  }
]);

const MULTI_MESSAGE = '把林林的观察整理一下，再改一下他的教案，然后出配套教具';

let adminCookie = '';
let teacherA = { cookie: '', id: '' };
let teacherB = { cookie: '', id: '' };
let teacherLow = { cookie: '', id: '' };

async function createTeacher(username: string, displayName: string, dailyQuota?: number): Promise<{ cookie: string; id: string }> {
  const created = await api('/api/admin/users', {
    method: 'POST',
    cookie: adminCookie,
    body: {
      username,
      displayName,
      role: 'teacher',
      password: '123456',
      ...(dailyQuota !== undefined ? { dailyQuota } : {})
    }
  });
  expect(created.status).toBe(201);
  const id = created.json.user.id as string;
  const logged = await login(username, '123456');
  expect(logged.status).toBe(200);
  return { cookie: logged.cookie, id };
}

async function runSse(runId: string, cookie: string, idempotencyKey: string, extraBody: Record<string, unknown> = {}) {
  const res = await api('/api/assistant/run', {
    method: 'POST',
    cookie,
    headers: { Accept: 'text/event-stream' },
    body: { runId, idempotencyKey, ...extraBody }
  });
  return { status: res.status, json: res.json, text: res.text, events: parseSse(res.text) };
}

async function listRuns(userId: string): Promise<AssistantRun[]> {
  return runStore.listByUser(userId);
}

describe('智能助手接口（/api/assistant/*）', () => {
  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-assistant-api-'));
    process.env.TRZP_DATA_DIR = dataDir;
    process.env.SESSION_SECRET = 'x'.repeat(32);
    process.env.DEEPSEEK_API_KEY = 'server-key';
    process.env.LLM_BASE_URL = 'https://server.example/v1';
    process.env.LLM_MODEL = 'deepseek-chat';
    process.env.ADMIN_INIT_PASSWORD = 'admin123456';
    process.env.NODE_ENV = 'test';
    delete process.env.COOKIE_SECURE;
    delete process.env.TRUST_PROXY;

    vi.resetModules();
    const { createApp } = await import('../server/app');
    runStore = await import('../server/assistant/runStore');
    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const admin = await login('admin', 'admin123456');
    expect(admin.status).toBe(200);
    adminCookie = admin.cookie;

    teacherA = await createTeacher('teacher-a', '林老师');
    teacherB = await createTeacher('teacher-b', '陈老师');
    teacherLow = await createTeacher('teacher-low', '小额度老师', 1);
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

  it('B17 未登录调用 4 个助手接口全部 401 UNAUTHENTICATED', async () => {
    const checks = [
      await api('/api/assistant/plan', { method: 'POST', body: { message: MULTI_MESSAGE } }),
      await api('/api/assistant/run', { method: 'POST', body: { runId: 'run_000000000001', idempotencyKey: 'k' } }),
      await api('/api/assistant/runs/run_000000000001'),
      await api('/api/assistant/runs/run_000000000001/cancel', { method: 'POST', body: {} })
    ];
    for (const r of checks) {
      expect(r.status).toBe(401);
      expect(r.json?.code).toBe('UNAUTHENTICATED');
    }
  });

  it('B05 单动作请求后端直接走单步：不调规划器、不创建 run', async () => {
    const calls = stubModelFetch(() => {
      throw new Error('单动作请求不应调用规划器或模型（内容不足会先追问）');
    });
    const before = (await listRuns(teacherA.id)).length;
    const res = await api('/api/assistant/plan', {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { message: '帮我看看这份教案' }
    });
    expect(res.status).toBe(200);
    expect(res.json.ok).toBe(true);
    expect(res.json.mode).toBe('single');
    expect(typeof res.json.chat.replyText).toBe('string');
    expect(calls.length).toBe(0);
    expect((await listRuns(teacherA.id)).length).toBe(before);
  });

  it('B06 规划器返回 single 意图 → 返回 mode:single + ChatTurnResponse 兼容结构', async () => {
    const calls = stubModelFetch((_call, index) => {
      if (index === 0) {
        return { schemaVersion: 'assistant-plan-v1', intent: 'single', steps: [], missing: [], reply: '' };
      }
      throw new Error('unexpected extra model call');
    });
    const res = await api('/api/assistant/plan', {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { message: '帮我看看这份教案，顺便告诉我怎么改' }
    });
    expect(res.status).toBe(200);
    expect(res.json.ok).toBe(true);
    expect(res.json.mode).toBe('single');
    expect(typeof res.json.chat.replyText).toBe('string');
    expect(Array.isArray(res.json.chat.stages)).toBe(true);
    expect(Array.isArray(res.json.chat.followUps)).toBe(true);
    expect(calls.length).toBe(1);
    expect(calls[0].body.messages[0].content).toBe(PLANNER_SYSTEM_PROMPT);
  });

  it('B04 规划器连续两次非法 → 回退单步：2 次规划 + 1 次单步模型，不创建 run', async () => {
    const calls = stubModelFetch((_call, index) => {
      if (index === 0) return '这不是 JSON';
      if (index === 1) return '{"schemaVersion":"wrong"}';
      return observationModelJson();
    });
    const before = (await listRuns(teacherA.id)).length;
    const res = await api('/api/assistant/plan', {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { message: MULTI_MESSAGE }
    });
    expect(res.status).toBe(200);
    expect(res.json.ok).toBe(true);
    expect(res.json.mode).toBe('single');
    expect(res.json.chat.resolvedModule).toBe('observation-tracker');
    expect(calls.length).toBe(3);
    expect(calls[0].body.messages[0].content).toBe(PLANNER_SYSTEM_PROMPT);
    expect(calls[1].body.messages[1].content).toContain('上次输出有以下问题：');
    expect((await listRuns(teacherA.id)).length).toBe(before);
  });

  it('B07 缺原教案 → 规划器返回 clarify：无 run，返回要追问的话', async () => {
    const calls = stubModelFetch(() => ({
      schemaVersion: 'assistant-plan-v1',
      intent: 'clarify',
      steps: [],
      missing: [
        {
          field: 'lessonRawText',
          question: '请把原来的教案粘贴或拍照发给我，我才能在您的原教案上改。',
          requiredForStepId: 's2'
        }
      ],
      reply: ''
    }));
    const before = (await listRuns(teacherA.id)).length;
    const res = await api('/api/assistant/plan', {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { message: '林林在建构区总是自己搭积木，根据这个观察帮他改一下教案再出个教具' }
    });
    expect(res.status).toBe(200);
    expect(res.json.ok).toBe(true);
    expect(res.json.mode).toBe('clarify');
    expect(res.json.reply).toContain('原教案');
    expect(res.json.missing[0].field).toBe('lessonRawText');
    expect(calls.length).toBe(1);
    expect((await listRuns(teacherA.id)).length).toBe(before);
  });

  it('B07-b 工具返回 needs_input：步骤标 needs_input，不生成教案、不调用工具模型', async () => {
    const calls = stubModelFetch((_call, index) => {
      if (index === 0) {
        return planJson([
          {
            id: 's1',
            tool: 'optimizeLesson',
            args: { title: '建构区活动', ageGroup: '4-5', rawText: '帮我改一下教案', needsFocus: [] },
            dependsOn: [],
            critical: true,
            reason: '修改教案'
          }
        ]);
      }
      throw new Error('needs_input 时不应再调模型');
    });
    const planRes = await api('/api/assistant/plan', {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { message: MULTI_MESSAGE }
    });
    expect(planRes.status).toBe(200);
    expect(planRes.json.mode).toBe('plan');
    const runId = planRes.json.runId as string;

    const sse = await runSse(runId, teacherA.cookie, 'key-needs-input');
    expect(sse.status).toBe(200);
    const runGet = await api(`/api/assistant/runs/${runId}`, { cookie: teacherA.cookie });
    expect(runGet.status).toBe(200);
    expect(runGet.json.run.status).toBe('needs_input');
    expect(runGet.json.run.currentStepId).toBe('s1');
    expect(runGet.json.run.needsInputSince).toBeTruthy();
    expect(runGet.json.run.errorCategory).toBe('NEEDS_INPUT');
    expect(runGet.json.run.steps[0].status).toBe('needs_input');
    expect(runGet.json.run.steps[0].error.code).toBe('NEEDS_INPUT');
    expect(runGet.json.run.steps[0].idempotencyKey).toBe(`step:${runId}:s1`);
    expect(runGet.json.run.steps[0].attempts).toBe(1);
    expect(runGet.json.run.steps[0].artifact).toBeUndefined();
    // 事件日志带递增序号，summary 为 paused-less 的 needs_input
    expect(runGet.json.run.events.length).toBeGreaterThan(0);
    expect(runGet.json.run.events.map((e: any) => e.seq)).toEqual(
      runGet.json.run.events.map((_: unknown, i: number) => i + 1)
    );
    expect(runGet.json.run.eventSeq).toBe(runGet.json.run.events.length);
    const summary = sse.events.find((e) => e.event === 'summary');
    expect(summary?.data.replyText).toContain('请把原来的教案内容粘贴或拍照发给我');
    expect(summary?.data.replyText).toContain('补充后请点「继续完成计划」，会接着原来的步骤往下做，不用重新描述全部任务。');
    expect(calls.length).toBe(1);
  });

  let completedRunId = '';

  it('B08+B18 多步计划完整执行：SSE 顺序正确、产物落盘、忽略客户端 llmConfig/userId', async () => {
    const calls = stubModelFetch((_call, index) => {
      if (index === 0) return TWO_STEP_PLAN;
      if (index === 1) return observationModelJson();
      if (index === 2) return lessonModelJson();
      throw new Error('unexpected extra model call');
    });

    const planRes = await api('/api/assistant/plan', {
      method: 'POST',
      cookie: teacherA.cookie,
      body: {
        message: MULTI_MESSAGE,
        conversationId: 'chat-1',
        history: [{ role: 'user', content: '林林这周在建构区总是自己搭积木' }],
        ageGroupHint: '4-5',
        sceneHint: '建构区',
        childAliasHint: '林林',
        // 客户端塞进来的开发配置和身份字段必须被忽略
        userId: 'u_hacker',
        llmConfig: { apiKey: 'client-key', baseUrl: 'https://evil.example/v1', model: 'evil-model' },
        apiKey: 'client-key',
        baseUrl: 'https://evil.example/v1',
        model: 'evil-model'
      }
    });
    expect(planRes.status).toBe(200);
    expect(planRes.json.ok).toBe(true);
    expect(planRes.json.mode).toBe('plan');
    const runId = planRes.json.runId as string;
    expect(runId).toMatch(/^run_[0-9a-f]{12}$/);
    expect(planRes.json.run.userId).toBe(teacherA.id);
    expect(planRes.json.run.status).toBe('planned');
    expect(planRes.json.plan.steps).toHaveLength(2);

    // 规划器用的是服务端 baseUrl / key / model
    expect(calls.length).toBe(1);
    expect(calls[0].url).toBe('https://server.example/v1/chat/completions');
    expect(calls[0].auth).toBe('Bearer server-key');
    expect(calls[0].body.model).toBe('deepseek-chat');
    expect(calls[0].body.messages[0].content).toBe(PLANNER_SYSTEM_PROMPT);
    expect(calls[0].body.messages[1].content).toContain('老师本轮消息');

    const sse = await runSse(runId, teacherA.cookie, 'key-happy', {
      llmConfig: { apiKey: 'client-key', baseUrl: 'https://evil.example/v1', model: 'evil-model' },
      userId: 'u_hacker'
    });
    expect(sse.status).toBe(200);
    expect(sse.text).toContain('event: plan');
    expect(sse.text).toContain('event: step');
    expect(sse.text).toContain('event: stage');
    expect(sse.text).toContain('event: summary');

    const kinds = sse.events.map((e) => e.event);
    expect(kinds[0]).toBe('plan');
    expect(kinds[kinds.length - 1]).toBe('summary');
    const stepSeq = sse.events
      .filter((e) => e.event === 'step')
      .map((e) => `${e.data.stepId}:${e.data.status}`);
    expect(stepSeq).toEqual([
      's1:running', 's1:completed',
      's2:running', 's2:completed'
    ]);
    const stageEvents = sse.events.filter((e) => e.event === 'stage');
    expect(stageEvents.length).toBeGreaterThan(0);
    for (const ev of stageEvents) {
      expect(['s1', 's2']).toContain(ev.data.stepId);
    }

    const summary = sse.events[sse.events.length - 1];
    expect(summary.data.status).toBe('completed');
    expect(summary.data.replyText).toContain('都处理好了：');
    expect(summary.data.replyText).toContain('点「打开画布」就能看');

    // 工具的模型调用也全部走服务端配置
    expect(calls.length).toBe(3);
    for (const call of calls) {
      expect(call.url).toBe('https://server.example/v1/chat/completions');
      expect(call.auth).toBe('Bearer server-key');
      expect(call.body.model).toBe('deepseek-chat');
    }
    expect(calls[1].body.messages[0].content).toBe(DEFAULT_SYSTEM_PROMPTS['observation-tracker']);
    expect(calls[2].body.messages[0].content).toBe(DEFAULT_SYSTEM_PROMPTS['lesson-optimizer']);

    const runGet = await api(`/api/assistant/runs/${runId}`, { cookie: teacherA.cookie });
    expect(runGet.status).toBe(200);
    expect(runGet.json.run.status).toBe('completed');
    expect(runGet.json.run.steps[0].artifact?.module).toBe('observation-tracker');
    expect(runGet.json.run.steps[1].artifact?.module).toBe('lesson-optimizer');
    expect(runGet.json.run.steps[0].outputRef).toBe('step:s1');
    expect(Array.isArray(runGet.json.run.steps[0].artifact.ethicsLog)).toBe(true);
    completedRunId = runId;
  });

  it('B14 跨用户读取 run → 404 RUN_NOT_FOUND（不泄露存在性）', async () => {
    expect(completedRunId).toBeTruthy();
    const res = await api(`/api/assistant/runs/${completedRunId}`, { cookie: teacherB.cookie });
    expect(res.status).toBe(404);
    expect(res.json.code).toBe('RUN_NOT_FOUND');
    const cancel = await api(`/api/assistant/runs/${completedRunId}/cancel`, {
      method: 'POST',
      cookie: teacherB.cookie
    });
    expect(cancel.status).toBe(404);
    expect(cancel.json.code).toBe('RUN_NOT_FOUND');
  });

  it('B16 已终态 run 再次 POST /run → 回放持久化事件日志（含 seq），plan→step→summary 且不再调用工具', async () => {
    expect(completedRunId).toBeTruthy();
    const calls = stubModelFetch(() => {
      throw new Error('终态回放不应再调用模型');
    });
    const sse = await runSse(completedRunId, teacherA.cookie, 'key-replay');
    expect(sse.status).toBe(200);
    expect(calls.length).toBe(0);
    const kinds = sse.events.map((e) => e.event);
    expect(kinds[0]).toBe('plan');
    expect(kinds[kinds.length - 1]).toBe('summary');
    // 事件日志完整记录每步 running/completed 两个事件（2 步 × 2 = 4 条 step）
    expect(kinds.filter((k) => k === 'step').length).toBe(4);
    expect(
      sse.events
        .filter((e) => e.event === 'step')
        .map((e) => `${e.data.stepId}:${e.data.status}`)
    ).toEqual(['s1:running', 's1:completed', 's2:running', 's2:completed']);
    // 事件日志附带递增 seq（data.seq），供断线重连游标使用
    const seqs = sse.events.map((e) => e.data.seq);
    expect(seqs.every((n: unknown) => typeof n === 'number' && (n as number) > 0)).toBe(true);
    expect([...seqs].sort((a: number, b: number) => a - b)).toEqual(seqs);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(sse.text).toContain('id: 1');
    // plan 事件是执行开始时的快照
    expect(sse.events[0].data.status).toBe('running');
    const summary = sse.events[sse.events.length - 1];
    expect(summary.data.status).toBe('completed');
    expect(summary.data.replyText).toContain('都处理好了：');

    // 使用游标回放：只返回 seq 大于游标的事件
    const midCursor = seqs[Math.floor(seqs.length / 2)];
    const tail = await api(`/api/assistant/runs/${completedRunId}/events?cursor=${midCursor}`, {
      cookie: teacherA.cookie,
      headers: { Accept: 'text/event-stream' }
    });
    expect(tail.status).toBe(200);
    const tailEvents = parseSse(tail.text);
    expect(tailEvents.length).toBeGreaterThan(0);
    expect(tailEvents.every((e) => e.data.seq > midCursor)).toBe(true);
    expect(tailEvents[tailEvents.length - 1].event).toBe('summary');
    expect(calls.length).toBe(0);
  });

  it('B15 同一用户已有 running run 时再 POST /run 另一个 → 409 ANOTHER_RUN_ACTIVE', async () => {
    const now = new Date().toISOString();
    const runningRunId = 'run_aaaaaaaaaaaa';
    await runStore.create({
      runId: runningRunId,
      userId: teacherB.id,
      status: 'running',
      plan: {
        schemaVersion: 'assistant-plan-v1',
        intent: 'multi-step',
        steps: [
          { id: 's1', tool: 'analyzeObservation', args: OBS_ARGS, dependsOn: [], critical: true, reason: '先整理观察' }
        ],
        missing: [],
        reply: ''
      },
      steps: [{ stepId: 's1', status: 'running' }],
      createdAt: now,
      updatedAt: now
    });
    try {
      stubModelFetch(() => TWO_STEP_PLAN);
      const planRes = await api('/api/assistant/plan', {
        method: 'POST',
        cookie: teacherB.cookie,
        body: { message: MULTI_MESSAGE }
      });
      expect(planRes.status).toBe(200);
      expect(planRes.json.mode).toBe('plan');
      const res = await api('/api/assistant/run', {
        method: 'POST',
        cookie: teacherB.cookie,
        body: { runId: planRes.json.runId, idempotencyKey: 'key-another' }
      });
      expect(res.status).toBe(409);
      expect(res.json.code).toBe('ANOTHER_RUN_ACTIVE');
      expect(res.json.message).toContain('上一个计划还没做完');
    } finally {
      const stored = await runStore.get(teacherB.id, runningRunId);
      if (stored) {
        stored.status = 'cancelled';
        await runStore.save(stored);
      }
    }
  });

  it('取消未开始的计划：返回 cancelled，再取消幂等；再次 /run 只回放取消状态', async () => {
    const calls = stubModelFetch(() => TWO_STEP_PLAN);
    const planRes = await api('/api/assistant/plan', {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { message: MULTI_MESSAGE }
    });
    expect(planRes.json.mode).toBe('plan');
    const runId = planRes.json.runId as string;

    const cancel1 = await api(`/api/assistant/runs/${runId}/cancel`, { method: 'POST', cookie: teacherA.cookie });
    expect(cancel1.status).toBe(200);
    expect(cancel1.json.ok).toBe(true);
    expect(cancel1.json.run.status).toBe('cancelled');
    expect(cancel1.json.run.cancelReason).toBe('user_cancelled');
    expect(cancel1.json.run.steps.map((s: any) => s.status)).toEqual(['cancelled', 'cancelled']);
    expect(cancel1.json.run.steps.map((s: any) => s.reason)).toEqual(['cancelled', 'cancelled']);

    const cancel2 = await api(`/api/assistant/runs/${runId}/cancel`, { method: 'POST', cookie: teacherA.cookie });
    expect(cancel2.status).toBe(200);
    expect(cancel2.json.run.status).toBe('cancelled');

    const sse = await runSse(runId, teacherA.cookie, 'key-cancelled');
    expect(sse.status).toBe(200);
    expect(calls.length).toBe(1); // 只有规划器调用，没有任何工具执行
    const summary = sse.events[sse.events.length - 1];
    expect(summary.event).toBe('summary');
    expect(summary.data.status).toBe('cancelled');
    expect(summary.data.replyText).toBe('已取消，后面的步骤没有执行。');
    const stepStatuses = sse.events.filter((e) => e.event === 'step').map((e) => e.data.status);
    expect(stepStatuses).toEqual(['cancelled', 'cancelled']);
  });

  it('B19 配额：教师 dailyQuota=1，规划器用掉 1 次后工具再调模型 → 步骤失败为 QUOTA_EXCEEDED，run 失败但不崩', async () => {
    const calls = stubModelFetch((_call, index) => {
      if (index === 0) {
        return planJson([
          {
            id: 's1',
            tool: 'analyzeObservation',
            args: OBS_ARGS,
            dependsOn: [],
            critical: true,
            reason: '整理林林的观察记录'
          }
        ]);
      }
      throw new Error('配额用完后不应再发起模型请求');
    });

    const planRes = await api('/api/assistant/plan', {
      method: 'POST',
      cookie: teacherLow.cookie,
      body: { message: MULTI_MESSAGE }
    });
    expect(planRes.status).toBe(200);
    expect(planRes.json.mode).toBe('plan');
    const runId = planRes.json.runId as string;

    const sse = await runSse(runId, teacherLow.cookie, 'key-quota');
    expect(sse.status).toBe(200);
    expect(calls.length).toBe(1); // 只有规划器那 1 次

    const failedStep = sse.events.find((e) => e.event === 'step' && e.data.status === 'failed');
    expect(failedStep?.data.error?.code).toBe('QUOTA_EXCEEDED');
    expect(failedStep?.data.error?.message).toBe('今天用得太多了，明天再来。');
    const summary = sse.events[sse.events.length - 1];
    expect(summary.event).toBe('summary');
    expect(summary.data.status).toBe('failed');
    expect(summary.data.replyText).toContain('今天用得太多了，明天再来。');

    const runGet = await api(`/api/assistant/runs/${runId}`, { cookie: teacherLow.cookie });
    expect(runGet.status).toBe(200);
    expect(runGet.json.run.status).toBe('failed');
    expect(runGet.json.run.steps[0].status).toBe('failed');
    expect(runGet.json.run.steps[0].error.code).toBe('QUOTA_EXCEEDED');

    // 再发一次 /plan 直接被配额拦截（429）
    const again = await api('/api/assistant/plan', {
      method: 'POST',
      cookie: teacherLow.cookie,
      body: { message: '把林林的观察整理一下，再改一下他的教案' }
    });
    expect(again.status).toBe(429);
    expect(again.json.code).toBe('QUOTA_EXCEEDED');
    expect(again.json.message).toBe('今天用得太多了，明天再来。');
  });

  it('参数校验：空消息 400；不存在的 runId / 非法 runId 一律 404', async () => {
    const empty = await api('/api/assistant/plan', { method: 'POST', cookie: teacherA.cookie, body: { message: '   ' } });
    expect(empty.status).toBe(400);
    expect(empty.json.code).toBe('BAD_REQUEST');

    const tooLong = await api('/api/assistant/plan', {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { message: '好'.repeat(2001) }
    });
    expect(tooLong.status).toBe(400);
    expect(tooLong.json.code).toBe('BAD_REQUEST');

    const missing = await api('/api/assistant/runs/run_ffffffffffff', { cookie: teacherA.cookie });
    expect(missing.status).toBe(404);
    expect(missing.json.code).toBe('RUN_NOT_FOUND');

    const badId = await api('/api/assistant/runs/..%2F..%2Fusers', { cookie: teacherA.cookie });
    expect(badId.status).toBe(404);
    expect(badId.json.code).toBe('RUN_NOT_FOUND');

    const badRunBody = await api('/api/assistant/run', {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { runId: 'run_ffffffffffff', idempotencyKey: 'k' }
    });
    // 没有 Accept: text/event-stream 但接口本身以 JSON 404 返回前不会写 SSE
    expect(badRunBody.status).toBe(404);
    expect(badRunBody.json.code).toBe('RUN_NOT_FOUND');
  });
});