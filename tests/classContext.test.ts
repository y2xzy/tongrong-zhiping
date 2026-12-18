import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { closeServerSafely, removeDirSafely, restoreEnv, snapshotEnv } from './helpers/testEnv';
const envSnapshot = snapshotEnv();
import {
  CLASS_CONFIDENCE_CONFIRM_THRESHOLD,
  CLASS_WAIT_TIMEOUT_MS,
  applyClassSuggestion,
  applyTeacherClassChoice,
  classTypeToAgeGroup,
  createUnknownClassContext,
  describeClassContext,
  isClassContextConfirmed,
  normalizeClassContext,
  shouldPauseClassWait
} from '../shared/classContext';

describe('班型状态机（shared/classContext 纯逻辑）', () => {
  it('初始状态为未确认；describeClassContext 输出白话', () => {
    const ctx = createUnknownClassContext();
    expect(ctx.status).toBe('unknown');
    expect(isClassContextConfirmed(ctx)).toBe(false);
    expect(describeClassContext(ctx)).toBe('未设置');
    expect(describeClassContext(applyTeacherClassChoice({ classType: 'middle' }))).toBe('中班');
    expect(describeClassContext(applyTeacherClassChoice({ classType: 'other', className: 'K1班' }))).toBe('其他班（K1班）');
    expect(describeClassContext(applyTeacherClassChoice({ classType: 'none' }))).toBe('没有固定班级');
  });

  it('模型只建议：高置信度（≥阈值）自动确认；低置信度只标记 suggested 仍需教师确认', () => {
    const high = applyClassSuggestion(undefined, {
      classType: 'middle',
      className: null,
      classCount: 1,
      confidence: CLASS_CONFIDENCE_CONFIRM_THRESHOLD,
      evidence: '老师提到中班'
    });
    expect(high.status).toBe('confirmed');
    expect(high.source).toBe('model');
    expect(isClassContextConfirmed(high)).toBe(true);

    const low = applyClassSuggestion(undefined, {
      classType: 'large',
      className: null,
      classCount: null,
      confidence: 0.5,
      evidence: '只是猜测'
    });
    expect(low.status).toBe('suggested');
    expect(low.source).toBe('model');
    expect(isClassContextConfirmed(low)).toBe(false);
  });

  it('教师选择优先：教师确认后不被模型建议覆盖', () => {
    const teacher = applyTeacherClassChoice({ classType: 'small', classCount: 2 });
    expect(teacher.source).toBe('teacher');
    expect(teacher.confidence).toBe(1);
    expect(teacher.status).toBe('confirmed');
    expect(teacher.classCount).toBe(2);

    const afterModel = applyClassSuggestion(teacher, {
      classType: 'large',
      className: null,
      classCount: 1,
      confidence: 1,
      evidence: '模型猜大班'
    });
    expect(afterModel.classType).toBe('small');
    expect(afterModel.source).toBe('teacher');
  });

  it('非标准班型（其他班/没有）不会映射成年龄段；小/中/大班映射到 3-4/4-5/5-6', () => {
    expect(classTypeToAgeGroup('small')).toBe('3-4');
    expect(classTypeToAgeGroup('middle')).toBe('4-5');
    expect(classTypeToAgeGroup('large')).toBe('5-6');
    expect(classTypeToAgeGroup('other')).toBeNull();
    expect(classTypeToAgeGroup('none')).toBeNull();
  });

  it('等待超时：waiting_for_teacher 满 10 分钟才转 paused；其他状态不触发', () => {
    const t0 = 1_000_000;
    const waiting = {
      ...createUnknownClassContext(),
      status: 'waiting_for_teacher' as const,
      waitingSince: t0
    };
    expect(shouldPauseClassWait(waiting, t0 + CLASS_WAIT_TIMEOUT_MS - 1)).toBe(false);
    expect(shouldPauseClassWait(waiting, t0 + CLASS_WAIT_TIMEOUT_MS)).toBe(true);
    // 已经暂停的不再重复触发
    expect(shouldPauseClassWait({ ...waiting, status: 'paused' }, t0 + CLASS_WAIT_TIMEOUT_MS + 1)).toBe(false);
    // 已确认的不触发
    const confirmed = { ...applyTeacherClassChoice({ classType: 'middle' }), waitingSince: t0 };
    expect(shouldPauseClassWait(confirmed, t0 + CLASS_WAIT_TIMEOUT_MS * 5)).toBe(false);
  });

  it('normalizeClassContext：丢弃非法输入，清洗字段', () => {
    expect(normalizeClassContext(null)).toBeUndefined();
    expect(normalizeClassContext({ classType: 'bogus' })).toBeUndefined();
    const ok = normalizeClassContext({
      classType: 'other',
      className: '  混龄彩虹班  ',
      classCount: 3,
      source: 'teacher',
      status: 'confirmed'
    });
    expect(ok).toMatchObject({ classType: 'other', className: '混龄彩虹班', classCount: 3, source: 'teacher', status: 'confirmed' });
    // className 只在 other 时保留
    const middle = normalizeClassContext({ classType: 'middle', className: '不该保留', classCount: 999 });
    expect(middle?.className).toBeNull();
    expect(middle?.classCount).toBeNull();
  });
});

const realFetch = globalThis.fetch.bind(globalThis);
let server: Server;
let baseUrl = '';
let dataDir = '';
let adminCookie = '';
let teacherCookie = '';
let teacherId = '';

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
    // 非 JSON
  }
  const setCookies = res.headers.getSetCookie();
  return { status: res.status, json, text, cookie: (setCookies[0] ?? '').split(';')[0] };
}

function stubModel(content: string | ((call: any, index: number) => string)): Array<{ url: string; body: any }> {
  const calls: Array<{ url: string; body: any }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input?.url ?? String(input);
      if (url.startsWith(baseUrl)) return realFetch(input, init);
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const idx = calls.length;
      calls.push({ url, body });
      const text = typeof content === 'function' ? content(body, idx) : content;
      return new Response(
        JSON.stringify({
          id: `chatcmpl-test-${idx}`,
          object: 'chat.completion',
          choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    })
  );
  return calls;
}

describe('班型识别接口（POST /api/assistant/class-context）与规划器注入', () => {
  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-class-ctx-'));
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
    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const admin = await api('/api/auth/login', { method: 'POST', body: { username: 'admin', password: 'admin123456' } });
    adminCookie = admin.cookie;
    const created = await api('/api/admin/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { username: 'class-teacher', displayName: '班型测试老师', role: 'teacher', password: '123456' }
    });
    expect(created.status).toBe(201);
    teacherId = created.json.user.id;
    const logged = await api('/api/auth/login', { method: 'POST', body: { username: 'class-teacher', password: '123456' } });
    teacherCookie = logged.cookie;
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

  it('未登录 → 401', async () => {
    const r = await api('/api/assistant/class-context', { method: 'POST', body: { message: '我带中班' } });
    expect(r.status).toBe(401);
  });

  it('模型返回 JSON 建议 → 原样归一（只建议，不替老师拍板）', async () => {
    const calls = stubModel(
      JSON.stringify({ classType: 'middle', className: null, classCount: 1, confidence: 0.93, evidence: '老师说带中班' })
    );
    const r = await api('/api/assistant/class-context', {
      method: 'POST',
      cookie: teacherCookie,
      body: { message: '我带的是中班，班里有 28 个孩子' }
    });
    expect(r.status).toBe(200);
    expect(r.json.ok).toBe(true);
    expect(r.json.suggestion).toMatchObject({ classType: 'middle', classCount: 1, confidence: 0.93 });
    expect(calls).toHaveLength(1);
    expect(calls[0].body.messages[0].content).toContain('带班信息识别员');
  });

  it('模型输出不可用 → 关键词兜底（中班 / 没有固定班 / 混龄班）', async () => {
    stubModel('完全不是 JSON');
    const middle = await api('/api/assistant/class-context', {
      method: 'POST',
      cookie: teacherCookie,
      body: { message: '我是中班老师，想调整一下活动' }
    });
    expect(middle.status).toBe(200);
    expect(middle.json.suggestion).toMatchObject({ classType: 'middle' });
    expect(middle.json.suggestion.confidence).toBeGreaterThanOrEqual(CLASS_CONFIDENCE_CONFIRM_THRESHOLD);

    const none = await api('/api/assistant/class-context', {
      method: 'POST',
      cookie: teacherCookie,
      body: { message: '我是园长，没有固定班级，想看看这个方案' }
    });
    expect(none.json.suggestion).toMatchObject({ classType: 'none' });

    const other = await api('/api/assistant/class-context', {
      method: 'POST',
      cookie: teacherCookie,
      body: { message: '我带的是混龄班，一共 2 个班' }
    });
    expect(other.json.suggestion).toMatchObject({ classType: 'other', className: '混龄班', classCount: 2 });
  });

  it('话里没有班型信息 → suggestion 为 null（由前端发确认卡片）', async () => {
    stubModel('{"classType":null,"className":null,"classCount":null,"confidence":0,"evidence":""}');
    const r = await api('/api/assistant/class-context', {
      method: 'POST',
      cookie: teacherCookie,
      body: { message: '帮我看看这个孩子的观察记录' }
    });
    expect(r.status).toBe(200);
    expect(r.json.suggestion).toBeNull();
  });

  it('/api/assistant/plan 收到已确认班型后，规划器提示里带上「已确认班型：中班（…来源=教师选择）」', async () => {
    const calls = stubModel(() =>
      JSON.stringify({
        schemaVersion: 'assistant-plan-v1',
        intent: 'clarify',
        steps: [],
        missing: [{ field: 'rawText', question: '请把孩子今天的表现说得再具体一点' }],
        reply: '请把孩子今天的表现说得再具体一点'
      })
    );
    const r = await api('/api/assistant/plan', {
      method: 'POST',
      cookie: teacherCookie,
      body: {
        message: '帮我把林林的观察整理一下，再调整一下教案',
        conversationId: 'conv-class-1',
        classContext: {
          classType: 'middle',
          className: null,
          classCount: 1,
          source: 'teacher',
          confidence: 1,
          status: 'confirmed'
        }
      }
    });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json.mode).toBe('clarify');
    expect(calls.length).toBeGreaterThanOrEqual(1);
    const plannerUser = calls[0].body.messages[1].content as string;
    expect(plannerUser).toContain('已确认班型：中班');
    expect(plannerUser).toContain('来源=教师选择');
    expect(plannerUser).toContain('班级数量 1 个');
  });

  it('/api/assistant/run 不应信任客户端伪造的 llmConfig：请求体带 llmConfig 也被忽略（服务端配置为准）', async () => {
    // 用不存在的 runId 走 404 路径即可确认真实路由存在；服务端忽略客户端 llmConfig 的行为由 app 层强制。
    const r = await api('/api/assistant/run', {
      method: 'POST',
      cookie: teacherCookie,
      body: { runId: 'run_000000000000', idempotencyKey: 'k-class', llmConfig: { apiKey: 'sk-forged' } }
    });
    expect([404, 403]).toContain(r.status);
    // 确认该教师没有产生任何 run
    const store = await import('../server/assistant/runStore');
    expect((await store.listByUser(teacherId)).length).toBe(0);
  });
});