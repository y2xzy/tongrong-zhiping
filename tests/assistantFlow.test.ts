import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { AssistantRun } from '../shared/assistant/types';
import { completionPayload } from './helpers/mockModel';
import { closeServerSafely, removeDirSafely, restoreEnv, snapshotEnv } from './helpers/testEnv';

const realFetch = globalThis.fetch.bind(globalThis);
const envSnapshot = snapshotEnv();

let server: Server;
let baseUrl = '';
let dataDir = '';
let adminCookie = '';
let teacherA: { id: string; cookie: string; username: string };
let teacherB: { id: string; cookie: string; username: string };
let nextModelOutput: Record<string, unknown> = {};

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

function stubModel(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input?.url ?? String(input);
      if (url.startsWith(baseUrl)) return realFetch(input, init);
      return completionPayload(JSON.stringify(nextModelOutput));
    })
  );
}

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

async function createTeacher(username: string, displayName: string): Promise<{ id: string; cookie: string; username: string }> {
  const created = await api('/api/admin/users', {
    method: 'POST',
    cookie: adminCookie,
    body: { username, displayName, role: 'teacher', password: '123456' }
  });
  expect(created.status).toBe(201);
  const logged = await api('/api/auth/login', { method: 'POST', body: { username, password: '123456' } });
  expect(logged.status).toBe(200);
  const me = await api('/api/auth/me', { cookie: logged.cookie });
  return { id: me.json.user.id, cookie: logged.cookie, username };
}

async function planRun(cookie: string, steps: Array<Record<string, unknown>>, message = '帮我处理一下，然后把结果存下来'): Promise<string> {
  nextModelOutput = planJson(steps);
  const planned = await api('/api/assistant/plan', {
    method: 'POST',
    cookie,
    body: { message, conversationId: 'conv-flow-test', history: [] }
  });
  expect(planned.status).toBe(200);
  expect(planned.json.mode).toBe('plan');
  return planned.json.runId as string;
}

async function runStream(cookie: string, runId: string, key = `k-${Date.now()}-${Math.random()}`): Promise<ApiResult> {
  return api('/api/assistant/run', {
    method: 'POST',
    cookie,
    headers: { Accept: 'text/event-stream' },
    body: { runId, idempotencyKey: key }
  });
}

async function getRun(cookie: string, runId: string): Promise<AssistantRun> {
  const r = await api(`/api/assistant/runs/${runId}`, { cookie });
  expect(r.status).toBe(200);
  return r.json.run as AssistantRun;
}

describe('助手工具全流程（/api/assistant/*）：知识库依据、确认闸门、needs_input 续跑、幂等与隔离', () => {
  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-assistant-flow-'));
    process.env.TRZP_DATA_DIR = dataDir; // 没有 kb 数据文件 → /api/kb/search 返回 503
    process.env.SESSION_SECRET = 'x'.repeat(32);
    process.env.DEEPSEEK_API_KEY = 'env-flow-key-0001';
    process.env.LLM_BASE_URL = 'https://flow.example/v1';
    process.env.LLM_MODEL = 'deepseek-chat';
    process.env.ADMIN_INIT_PASSWORD = 'admin123456';
    process.env.NODE_ENV = 'test';
    delete process.env.COOKIE_SECURE;
    delete process.env.TRUST_PROXY;

    vi.resetModules();
    const { createApp } = await import('../server/app');
    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const admin = await api('/api/auth/login', { method: 'POST', body: { username: 'admin', password: 'admin123456' } });
    expect(admin.status).toBe(200);
    adminCookie = admin.cookie;
    teacherA = await createTeacher('flow-teacher-a', '流程老师A');
    teacherB = await createTeacher('flow-teacher-b', '流程老师B');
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

  it('searchKnowledge（知识库不可用）：未登录 401、登录后 503，计划步骤标记 skipped（reason=kb_unavailable）且其他步骤不受影响', async () => {
    const anonKb = await api('/api/kb/search', { method: 'POST', body: { query: '建构区' } });
    expect(anonKb.status).toBe(401);
    const loggedKb = await api('/api/kb/search', { method: 'POST', cookie: teacherA.cookie, body: { query: '建构区' } });
    expect(loggedKb.status).toBe(503);
    expect(loggedKb.text).toContain('kb_not_ready');

    stubModel();
    const runId = await planRun(
      teacherA.cookie,
      [
        { id: 's1', tool: 'searchKnowledge', args: { query: '建构区 同伴交往' }, dependsOn: [], critical: true, reason: '查一查建构区同伴交往的依据' },
        { id: 's2', tool: 'queryArchive', args: {}, dependsOn: [], critical: false, reason: '看看以前有没有相关档案' }
      ],
      '先帮我查一下建构区同伴交往的依据，然后看看以前有没有相关档案'
    );
    const sse = await runStream(teacherA.cookie, runId);
    expect(sse.status).toBe(200);
    expect(sse.text).toContain('event: summary');
    const run = await getRun(teacherA.cookie, runId);
    expect(run.steps[0].status).toBe('skipped');
    expect(run.steps[0].reason).toBe('kb_unavailable');
    // 其他不依赖知识库的步骤继续完成
    expect(run.steps[1].status).toBe('completed');
    expect(run.status).toBe('partially_completed');
    // 汇总如实说明知识库暂时用不了，不编造依据
    expect(sse.text).toContain('知识库暂时用不了，这一步先跳过');
    expect(JSON.stringify(run)).not.toContain('citations');
  });

  it('确认闸门：写档案/收藏方案/导出文档先 awaiting_confirm，未确认不写入；确认前再次 /run → 409；确认后继续；取消本步及后续', async () => {
    stubModel();
    const runId = await planRun(
      teacherA.cookie,
      [
        { id: 's1', tool: 'savePlan', args: { title: '建构区合作搭建方案', summary: '围绕合作搭建设计的三次小组活动。' }, dependsOn: [], critical: false, reason: '收藏这份班级方案' },
        {
          id: 's2',
          tool: 'saveArchive',
          args: { childAlias: '林林', ageGroup: '4-5', playZone: '建构区', summary: '林林今天主动邀请同伴一起搭桥，持续了十分钟。' },
          dependsOn: [],
          critical: false,
          reason: '把林林的记录存进成长档案'
        },
        { id: 's3', tool: 'exportDoc', args: { title: '林林观察小结', content: '这是一段足够长的观察小结正文，用来验证导出功能。' }, dependsOn: [], critical: false, reason: '导出一份观察小结文档' }
      ],
      '帮我收藏方案，然后把林林的记录存进成长档案，最后导出文档'
    );

    // 第一次执行：停在第一步确认，不写入任何数据
    const first = await runStream(teacherA.cookie, runId, 'flow-key-1');
    expect(first.status).toBe(200);
    let run = await getRun(teacherA.cookie, runId);
    expect(run.status).toBe('awaiting_confirmation');
    expect(run.steps[0].status).toBe('awaiting_confirm');
    expect(run.steps[0].data?.confirm).toBeTruthy();
    expect(run.steps.slice(1).map((s) => s.status)).toEqual(['pending', 'pending']);
    const wsBefore = await api('/api/workspace', { cookie: teacherA.cookie });
    expect(wsBefore.json.workspace.savedPlans).toHaveLength(0);
    expect(wsBefore.json.workspace.archives).toHaveLength(0);

    // 未确认不能绕过继续执行
    const bypass = await runStream(teacherA.cookie, runId, 'flow-key-bypass');
    expect(bypass.status).toBe(409);
    expect(bypass.json.code).toBe('CONFIRMATION_REQUIRED');

    // 确认第一步（重复确认幂等，不产生第二次效果）
    const approve1 = await api(`/api/assistant/runs/${runId}/confirm`, {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { stepId: 's1', decision: 'approve', idempotencyKey: 'c1' }
    });
    expect(approve1.status).toBe(200);
    expect(approve1.json.run.steps[0].confirmed).toBe(true);
    const approve1Again = await api(`/api/assistant/runs/${runId}/confirm`, {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { stepId: 's1', decision: 'approve', idempotencyKey: 'c1' }
    });
    expect(approve1Again.status).toBe(200);

    // 接着执行：s1 完成，停在 s2 确认
    await runStream(teacherA.cookie, runId, 'flow-key-2');
    run = await getRun(teacherA.cookie, runId);
    expect(run.steps[0].status).toBe('completed');
    expect(run.steps[1].status).toBe('awaiting_confirm');
    expect(run.status).toBe('awaiting_confirmation');
    const wsMid = await api('/api/workspace', { cookie: teacherA.cookie });
    expect(wsMid.json.workspace.savedPlans).toHaveLength(1);
    expect(wsMid.json.workspace.savedPlans[0].title).toBe('建构区合作搭建方案');
    expect(wsMid.json.workspace.archives).toHaveLength(0);

    // 其他账号不可见、不可确认
    const otherGet = await api(`/api/assistant/runs/${runId}`, { cookie: teacherB.cookie });
    expect(otherGet.status).toBe(404);
    const otherConfirm = await api(`/api/assistant/runs/${runId}/confirm`, {
      method: 'POST',
      cookie: teacherB.cookie,
      body: { stepId: 's2', decision: 'approve' }
    });
    expect(otherConfirm.status).toBe(404);

    // 确认 s2 → 执行 → 停在 s3
    await api(`/api/assistant/runs/${runId}/confirm`, {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { stepId: 's2', decision: 'approve' }
    });
    await runStream(teacherA.cookie, runId, 'flow-key-3');
    run = await getRun(teacherA.cookie, runId);
    expect(run.steps[1].status).toBe('completed');
    expect(run.steps[2].status).toBe('awaiting_confirm');
    const wsArc = await api('/api/workspace', { cookie: teacherA.cookie });
    expect(wsArc.json.workspace.archives).toHaveLength(1);
    expect(wsArc.json.workspace.archives[0].childAlias).toBe('林林');
    expect(wsArc.json.workspace.archives[0].summary).toContain('主动邀请同伴');

    // 取消 s3：本步与后续取消，run cancelled，不导出
    const cancel3 = await api(`/api/assistant/runs/${runId}/confirm`, {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { stepId: 's3', decision: 'cancel' }
    });
    expect(cancel3.status).toBe(200);
    run = await getRun(teacherA.cookie, runId);
    expect(run.status).toBe('cancelled');
    expect(run.steps[2].status).toBe('cancelled');
    expect(run.steps[2].data?.downloadUrl).toBeUndefined();
    // 重复取消幂等
    const cancelAgain = await api(`/api/assistant/runs/${runId}/confirm`, {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { stepId: 's3', decision: 'cancel' }
    });
    expect(cancelAgain.status).toBe(200);

    // 数据隔离：B 的收藏方案与档案仍为空
    const wsB = await api('/api/workspace', { cookie: teacherB.cookie });
    expect(wsB.json.workspace.savedPlans).toHaveLength(0);
    expect(wsB.json.workspace.archives).toHaveLength(0);
  });

  it('exportDoc：确认后生成可下载文档，仅本人可下载；重复确认/重放不重复生成', async () => {
    stubModel();
    const runId = await planRun(
      teacherA.cookie,
      [
        {
          id: 's1',
          tool: 'exportDoc',
          args: { title: '林林一周观察小结', content: '林林本周在建构区能和同伴合作搭建，遇到分歧时会用语言商量。' },
          dependsOn: [],
          critical: true,
          reason: '导出林林的观察小结文档'
        }
      ],
      '然后再帮我导出林林的观察小结文档'
    );
    await runStream(teacherA.cookie, runId, 'exp-key-1');
    let run = await getRun(teacherA.cookie, runId);
    expect(run.steps[0].status).toBe('awaiting_confirm');
    await api(`/api/assistant/runs/${runId}/confirm`, {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { stepId: 's1', decision: 'approve' }
    });
    await runStream(teacherA.cookie, runId, 'exp-key-2');
    run = await getRun(teacherA.cookie, runId);
    expect(run.status).toBe('completed');
    const url = String(run.steps[0].data?.downloadUrl ?? '');
    expect(url).toMatch(/^\/api\/assistant\/exports\/exp_[0-9a-f]{12}/);

    // 下载：本人 200 且包含标题正文
    const dl = await realFetch(`${baseUrl}${url}`, { headers: { Cookie: teacherA.cookie } });
    expect(dl.status).toBe(200);
    const text = await dl.text();
    expect(text).toContain('林林一周观察小结');
    expect(text).toContain('遇到分歧时会用语言商量');
    // 其他账号 404（按账号目录隔离）
    const dlOther = await realFetch(`${baseUrl}${url}`, { headers: { Cookie: teacherB.cookie } });
    expect(dlOther.status).toBe(404);
    // 未登录 401
    const dlAnon = await realFetch(`${baseUrl}${url}`);
    expect(dlAnon.status).toBe(401);

    // 重复确认/重复执行：仍只有一份导出、状态不变
    const again = await api(`/api/assistant/runs/${runId}/confirm`, {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { stepId: 's1', decision: 'approve' }
    });
    expect(again.status).toBe(200);
    const files = fs.readdirSync(path.join(dataDir, 'exports', teacherA.id));
    expect(files.filter((f) => f.startsWith('exp_') && f.endsWith('.md'))).toHaveLength(1);
  });

  it('needs_input 续跑：缺信息先进 needs_input，补齐后从原步骤继续（输入自动填入唯一缺失项），再走确认闸门完成', async () => {
    stubModel();
    const runId = await planRun(
      teacherA.cookie,
      [
        {
          id: 's1',
          tool: 'saveArchive',
          args: { childAlias: '乐乐', ageGroup: '4-5', playZone: '建构区', summary: '' },
          dependsOn: [],
          critical: true,
          reason: '把乐乐的记录存进成长档案'
        }
      ],
      '帮我把乐乐的记录存进成长档案，然后再看看'
    );
    const sse = await runStream(teacherA.cookie, runId, 'res-key-1');
    expect(sse.text).toContain('继续完成计划');
    let run = await getRun(teacherA.cookie, runId);
    expect(run.steps[0].status).toBe('needs_input');
    expect(run.steps[0].error?.missingFields).toEqual(['summary']);
    expect(run.steps[0].data?.confirm).toBeUndefined();

    // 没填任何内容就续跑 → 400
    const emptyResume = await api(`/api/assistant/runs/${runId}/resume`, {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { stepId: 's1', input: '' }
    });
    expect(emptyResume.status).toBe(400);

    // 补充唯一缺失项 → 原步骤恢复 pending，不重新规划
    const resume = await api(`/api/assistant/runs/${runId}/resume`, {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { stepId: 's1', input: '乐乐今天主动和同伴分享积木，还一起搭了长桥。' }
    });
    expect(resume.status).toBe(200);
    expect(resume.json.run.steps[0].status).toBe('pending');

    await runStream(teacherA.cookie, runId, 'res-key-2');
    run = await getRun(teacherA.cookie, runId);
    expect(run.steps[0].status).toBe('awaiting_confirm');
    expect((run.steps[0].data?.confirm as any)?.lines?.join(' ')).toContain('乐乐');

    await api(`/api/assistant/runs/${runId}/confirm`, {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { stepId: 's1', decision: 'approve' }
    });
    await runStream(teacherA.cookie, runId, 'res-key-3');
    run = await getRun(teacherA.cookie, runId);
    expect(run.status).toBe('completed');
    const ws = await api('/api/workspace', { cookie: teacherA.cookie });
    const lele = ws.json.workspace.archives.find((a: any) => a.childAlias === '乐乐');
    expect(lele).toBeTruthy();
    expect(lele.summary).toBe('乐乐今天主动和同伴分享积木，还一起搭了长桥。');

    // 已完成的计划再续跑 → 409 NOT_NEEDS_INPUT
    const resumeAgain = await api(`/api/assistant/runs/${runId}/resume`, {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { stepId: 's1', input: '随便写点' }
    });
    expect(resumeAgain.status).toBe(409);
    expect(resumeAgain.json.code).toBe('NOT_NEEDS_INPUT');
  });

  it('needs_input 多项缺失：用 answers 分项补齐；只发一段文字无法确定时 400 NEEDS_INPUT_FIELDS', async () => {
    stubModel();
    const runId = await planRun(
      teacherA.cookie,
      [
        {
          id: 's1',
          tool: 'savePlan',
          args: { title: '', summary: '' },
          dependsOn: [],
          critical: true,
          reason: '收藏一份班级方案'
        }
      ],
      '帮我把这个方案收藏起来，然后再给我看看'
    );
    await runStream(teacherA.cookie, runId, 'multi-key-1');
    let run = await getRun(teacherA.cookie, runId);
    expect(run.steps[0].status).toBe('needs_input');
    expect(run.steps[0].error?.missingFields).toEqual(['title', 'summary']);

    const ambiguous = await api(`/api/assistant/runs/${runId}/resume`, {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { stepId: 's1', input: '只发一段话' }
    });
    expect(ambiguous.status).toBe(400);
    expect(ambiguous.json.code).toBe('NEEDS_INPUT_FIELDS');

    const resumed = await api(`/api/assistant/runs/${runId}/resume`, {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { stepId: 's1', answers: { title: '午睡后的安静游戏方案', summary: '用三个安静区角游戏帮助孩子过渡午睡后的情绪。' } }
    });
    expect(resumed.status).toBe(200);
    await runStream(teacherA.cookie, runId, 'multi-key-2');
    run = await getRun(teacherA.cookie, runId);
    expect(run.steps[0].status).toBe('awaiting_confirm');
    await api(`/api/assistant/runs/${runId}/confirm`, {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { stepId: 's1', decision: 'approve' }
    });
    await runStream(teacherA.cookie, runId, 'multi-key-3');
    run = await getRun(teacherA.cookie, runId);
    expect(run.status).toBe('completed');
    const ws = await api('/api/workspace', { cookie: teacherA.cookie });
    expect(ws.json.workspace.savedPlans.some((p: any) => p.title === '午睡后的安静游戏方案')).toBe(true);
  });
});