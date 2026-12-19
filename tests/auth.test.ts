import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { DEFAULT_SYSTEM_PROMPTS } from '../shared/agent/prompts';
import { completionPayload, observationModelJson } from './helpers/mockModel';
import { closeServerSafely, removeDirSafely, restoreEnv, snapshotEnv } from './helpers/testEnv';

const realFetch = globalThis.fetch.bind(globalThis);
const envSnapshot = snapshotEnv();

let server: Server;
let baseUrl: string;
let dataDir: string;

interface ApiResult {
  status: number;
  json: any;
  text: string;
  setCookies: string[];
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
    // non-JSON body
  }
  const setCookies = res.headers.getSetCookie();
  return {
    status: res.status,
    json,
    text,
    setCookies,
    cookie: (setCookies[0] ?? '').split(';')[0]
  };
}

async function login(username: string, password: string, sharedDevice = false): Promise<ApiResult> {
  return api('/api/auth/login', {
    method: 'POST',
    body: { username, password, sharedDevice }
  });
}

interface CapturedModelCall {
  url: string;
  auth: string;
  body: any;
}

/** 拦截服务端发往模型服务的请求，本地 API 请求原样转发给真实 fetch。 */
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

describe('登录系统与角色权限', () => {
  let adminCookie = '';
  let teacherCookie = '';
  let teacherId = '';

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-auth-'));
    process.env.TRZP_DATA_DIR = dataDir;
    process.env.SESSION_SECRET = 'x'.repeat(32);
    process.env.DEEPSEEK_API_KEY = 'test-key';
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

  it('A12: /api/health 返回 ok、service、status 与 ready（默认就绪，不含敏感字段）', async () => {
    const res = await api('/api/health');
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      ok: true,
      service: 'tongrong-zhiping',
      mode: 'single_instance',
      status: 'ready',
      ready: true
    });
    expect(Object.keys(res.json).sort()).toEqual(['mode', 'ok', 'ready', 'service', 'status']);
    expect(res.text).not.toContain('hasServerDeepSeekKey');
  });

  it('A1: 未登录调用业务接口全部 401 UNAUTHENTICATED', async () => {
    const checks = [
      await api('/api/chat', { method: 'POST', body: { request: { message: '你好', history: [] } } }),
      await api('/api/run-module', { method: 'POST', body: { payload: {} } }),
      await api('/api/ocr', { method: 'POST', body: { imageDataUrl: 'data:image/png;base64,xx' } }),
      await api('/api/test-llm', { method: 'POST', body: {} }),
      await api('/api/admin/users'),
      await api('/api/auth/me'),
      await api('/api/auth/change-password', { method: 'POST', body: {} })
    ];
    for (const r of checks) {
      expect(r.status).toBe(401);
      expect(r.json?.code).toBe('UNAUTHENTICATED');
    }
  });

  it('A6: 开发者登录成功，Cookie 带 HttpOnly/SameSite=Lax，响应体无 token', async () => {
    const res = await login('admin', 'admin123456');
    expect(res.status).toBe(200);
    expect(res.json.ok).toBe(true);
    expect(res.json.user.role).toBe('developer');
    expect(res.json.user.serverModelReady).toBe(true);

    const setCookie = res.setCookies[0] ?? '';
    expect(setCookie).toContain('trzp_session=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Max-Age=604800');

    // 响应体里不应出现 token / 哈希 / 盐
    expect(res.text).not.toContain('trzp_session');
    expect(res.text).not.toContain('passwordHash');
    expect(res.text).not.toContain('salt');
    expect(res.text).not.toContain('token');
    expect(res.text).not.toContain('pwdVersion');

    adminCookie = res.cookie;
    const me = await api('/api/auth/me', { cookie: adminCookie });
    expect(me.status).toBe(200);
    expect(me.json.user.role).toBe('developer');

    // 公共电脑：会话 Cookie，不写 Max-Age
    const shared = await login('admin', 'admin123456', true);
    expect(shared.status).toBe(200);
    const sharedCookie = shared.setCookies[0] ?? '';
    expect(sharedCookie).toContain('trzp_session=');
    expect(sharedCookie).not.toContain('Max-Age');
    // 同一账号再次登录会让此前设备下线（sessionVersion 递增），后续用例改用这次登录的 Cookie
    adminCookie = shared.cookie;
  });

  it('教师登录：教师 Cookie 为 12 小时；账号不对返回同一句话；缺字段 400', async () => {
    // 先由开发者创建一个教师账号
    const created = await api('/api/admin/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { username: 'Wang', displayName: '王老师', role: 'teacher', password: '123456' }
    });
    expect(created.status).toBe(201);
    expect(created.json.user.username).toBe('wang');
    expect(created.json.user.dailyQuota).toBe(200);
    expect(created.text).not.toContain('passwordHash');
    teacherId = created.json.user.id;

    // 重名
    const dup = await api('/api/admin/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { username: 'wang', displayName: '另一个王老师', role: 'teacher', password: '123456' }
    });
    expect(dup.status).toBe(409);
    expect(dup.json.code).toBe('USERNAME_TAKEN');

    const bad = await login('wang', 'wrong-pass');
    expect(bad.status).toBe(401);
    expect(bad.json.code).toBe('INVALID_CREDENTIALS');
    expect(bad.json.message).toBe('账号或密码不对');

    const noSuchUser = await login('nobody-here', 'whatever');
    expect(noSuchUser.status).toBe(401);
    expect(noSuchUser.json.message).toBe('账号或密码不对');

    const missing = await api('/api/auth/login', { method: 'POST', body: { username: 'wang' } });
    expect(missing.status).toBe(400);
    expect(missing.json.code).toBe('BAD_REQUEST');

    const ok = await login('wang', '123456');
    expect(ok.status).toBe(200);
    expect(ok.json.user.role).toBe('teacher');
    expect(ok.json.user.displayName).toBe('王老师');
    expect(ok.setCookies[0]).toContain('Max-Age=43200');
    teacherCookie = ok.cookie;
  });

  it('A2: 同一账号连错 5 次后第 6 次即使密码正确也 423；另一个账号不受影响', async () => {
    await api('/api/admin/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { username: 'locky', displayName: '锁定测试', role: 'teacher', password: 'right-pass' }
    });
    await api('/api/admin/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { username: 'other1', displayName: '另一个老师', role: 'teacher', password: 'right-pass' }
    });

    for (let i = 0; i < 5; i++) {
      const r = await login('locky', 'bad-pass');
      expect(r.status).toBe(401);
    }
    const locked = await login('locky', 'right-pass');
    expect(locked.status).toBe(423);
    expect(locked.json.code).toBe('ACCOUNT_LOCKED');

    const other = await login('other1', 'right-pass');
    expect(other.status).toBe(200);
  });

  it('A3: 教师访问 /api/admin/users 与 /api/test-llm 返回 403 FORBIDDEN', async () => {
    const list = await api('/api/admin/users', { cookie: teacherCookie });
    expect(list.status).toBe(403);
    expect(list.json.code).toBe('FORBIDDEN');
    const testLlm = await api('/api/test-llm', { method: 'POST', cookie: teacherCookie, body: {} });
    expect(testLlm.status).toBe(403);
    expect(testLlm.json.code).toBe('FORBIDDEN');
  });

  it('A4: 教师请求 /api/chat 时，客户端 llmConfig 被丢弃，实际用服务端地址与密钥', async () => {
    const calls = stubModelFetch(() => '好的，老师，我在听。');
    const res = await api('/api/chat', {
      method: 'POST',
      cookie: teacherCookie,
      headers: { Accept: 'application/json' },
      body: {
        request: { message: '你好', history: [] },
        llmConfig: { apiKey: 'x', baseUrl: 'https://evil.example/v1', model: 'evil-model' }
      }
    });
    expect(res.status).toBe(200);
    expect(res.json.ok).toBe(true);
    expect(calls.length).toBeGreaterThanOrEqual(1);
    for (const c of calls) {
      expect(c.url).toBe('https://server.example/v1/chat/completions');
      expect(c.auth).toBe('Bearer test-key');
      expect(c.body.model).toBe('deepseek-chat');
    }
  });

  it('A5: 教师请求带 customPrompts 时，模型收到的 system prompt 仍是默认提示词', async () => {
    const calls = stubModelFetch(() => observationModelJson());
    const res = await api('/api/run-module', {
      method: 'POST',
      cookie: teacherCookie,
      headers: { Accept: 'application/json' },
      body: {
        payload: {
          module: 'observation-tracker',
          input: {
            childAlias: '小宇',
            ageGroup: '4-5',
            playZone: '建构区',
            rawText: '小宇在建构区独自把积木排成一长排，持续十五分钟，同伴靠近时护住积木。',
            selectedTags: []
          }
        },
        customPrompts: { 'observation-tracker': '这是老师自己改的提示词，不应该被使用' },
        customKnowledge: [{ id: 'x', title: 'x', content: 'x', source: 'x', ageGroup: '4-5', domains: ['social'] }]
      }
    });
    expect(res.status).toBe(200);
    expect(calls.length).toBe(1);
    const systemMsg = calls[0].body.messages.find((m: any) => m.role === 'system');
    expect(systemMsg.content).toBe(DEFAULT_SYSTEM_PROMPTS['observation-tracker']);
    expect(systemMsg.content).not.toContain('老师自己改的提示词');
    // 教师的自定义知识库也不应进入检索上下文
    expect(calls[0].body.messages.some((m: any) => String(m.content).includes('[x] (x)'))).toBe(false);
  });

  it('A7: 改密后旧 Cookie 立即 401，新 Cookie 可访问；旧密码错/新密码弱被拒', async () => {
    const wrongOld = await api('/api/auth/change-password', {
      method: 'POST',
      cookie: teacherCookie,
      body: { oldPassword: 'nope', newPassword: 'newpass1' }
    });
    expect(wrongOld.status).toBe(400);
    expect(wrongOld.json.code).toBe('WRONG_PASSWORD');

    const weak = await api('/api/auth/change-password', {
      method: 'POST',
      cookie: teacherCookie,
      body: { oldPassword: '123456', newPassword: '123' }
    });
    expect(weak.status).toBe(400);
    expect(weak.json.code).toBe('WEAK_PASSWORD');

    const same = await api('/api/auth/change-password', {
      method: 'POST',
      cookie: teacherCookie,
      body: { oldPassword: '123456', newPassword: '123456' }
    });
    expect(same.status).toBe(400);
    expect(same.json.code).toBe('WEAK_PASSWORD');

    const ok = await api('/api/auth/change-password', {
      method: 'POST',
      cookie: teacherCookie,
      body: { oldPassword: '123456', newPassword: 'newpass1' }
    });
    expect(ok.status).toBe(200);
    expect(ok.json.ok).toBe(true);
    const newCookie = ok.cookie;
    expect(newCookie).toContain('trzp_session=');
    expect(newCookie).not.toBe(teacherCookie);

    const oldMe = await api('/api/auth/me', { cookie: teacherCookie });
    expect(oldMe.status).toBe(401);
    const newMe = await api('/api/auth/me', { cookie: newCookie });
    expect(newMe.status).toBe(200);
    expect(newMe.json.user.role).toBe('teacher');
    teacherCookie = newCookie;

    // 旧密码登录失败，新密码可登录
    expect((await login('wang', '123456')).status).toBe(401);
    expect((await login('wang', 'newpass1')).status).toBe(200);
  });

  it('A8: 开发者停用教师后，旧 Cookie 立即 401 ACCOUNT_DISABLED 并清 Cookie', async () => {
    const created = await api('/api/admin/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { username: 'lili', displayName: '李老师', role: 'teacher', password: '123456' }
    });
    expect(created.status).toBe(201);
    const liliCookie = (await login('lili', '123456')).cookie;

    const patched = await api(`/api/admin/users/${created.json.user.id}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { disabled: true }
    });
    expect(patched.status).toBe(200);
    expect(patched.json.user.disabled).toBe(true);

    const me = await api('/api/auth/me', { cookie: liliCookie });
    expect(me.status).toBe(401);
    expect(me.json.code).toBe('ACCOUNT_DISABLED');
    expect(me.setCookies[0] ?? '').toContain('Max-Age=0');

    const relogin = await login('lili', '123456');
    expect(relogin.status).toBe(403);
    expect(relogin.json.code).toBe('ACCOUNT_DISABLED');

    // 恢复启用后可以重新登录
    const enabled = await api(`/api/admin/users/${created.json.user.id}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { disabled: false }
    });
    expect(enabled.status).toBe(200);
    expect((await login('lili', '123456')).status).toBe(200);
  });

  it('A9: 不能停用/改角色/删除自己；至少保留一个可用开发者（守卫函数）', async () => {
    const me = await api('/api/auth/me', { cookie: adminCookie });
    const adminId = me.json.user.id;

    const disableSelf = await api(`/api/admin/users/${adminId}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { disabled: true }
    });
    expect(disableSelf.status).toBe(400);
    expect(disableSelf.json.code).toBe('CANNOT_DISABLE_SELF');

    const changeRole = await api(`/api/admin/users/${adminId}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { role: 'teacher' }
    });
    expect(changeRole.status).toBe(400);
    expect(changeRole.json.code).toBe('CANNOT_CHANGE_OWN_ROLE');

    const deleteSelf = await api(`/api/admin/users/${adminId}`, {
      method: 'DELETE',
      cookie: adminCookie
    });
    expect(deleteSelf.status).toBe(400);
    expect(deleteSelf.json.code).toBe('CANNOT_DELETE_SELF');

    // 另一个开发者可以正常降级/停用另一个开发者，但系统始终保留至少一个可用开发者
    const dev2 = await api('/api/admin/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { username: 'dev2', displayName: '开发者二号', role: 'developer', password: '123456' }
    });
    expect(dev2.status).toBe(201);
    expect(dev2.json.user.dailyQuota).toBe(0);
    const dev2Cookie = (await login('dev2', '123456')).cookie;
    // dev2 尝试把 admin 停用：admin 不再是可用开发者后 dev2 仍可用，允许；再恢复
    const disableAdmin = await api(`/api/admin/users/${adminId}`, {
      method: 'PATCH',
      cookie: dev2Cookie,
      body: { disabled: true }
    });
    expect(disableAdmin.status).toBe(200);
    expect(disableAdmin.json.user.disabled).toBe(true);
    // dev2 是现在唯一可用的开发者 → 不能把自己删掉/停用
    const dev2Id = dev2.json.user.id;
    const selfDisable2 = await api(`/api/admin/users/${dev2Id}`, {
      method: 'PATCH',
      cookie: dev2Cookie,
      body: { disabled: true }
    });
    expect(selfDisable2.json.code).toBe('CANNOT_DISABLE_SELF');
    // 恢复 admin，再恢复常规状态
    const restore = await api(`/api/admin/users/${adminId}`, {
      method: 'PATCH',
      cookie: dev2Cookie,
      body: { disabled: false }
    });
    expect(restore.status).toBe(200);

    // 守卫函数：只剩一个可用开发者且要停用它时，可用于判断 LAST_DEVELOPER
    const { countOtherActiveDevelopers } = await import('../server/auth/userStore');
    const base = {
      passwordHash: 'h',
      salt: 's',
      pwdVersion: 1,
      sessionVersion: 1,
      deletedAt: null,
      dailyQuota: 0,
      createdAt: '',
      lastLoginAt: null
    };
    const onlyDev = { ...base, id: 'u_1', username: 'a', displayName: 'a', role: 'developer' as const, disabled: false };
    const disabledDev = { ...onlyDev, id: 'u_2', username: 'b', disabled: true };
    expect(countOtherActiveDevelopers([onlyDev], 'u_1')).toBe(0);
    expect(countOtherActiveDevelopers([onlyDev, disabledDev], 'u_1')).toBe(0);
    expect(countOtherActiveDevelopers([onlyDev, { ...disabledDev, id: 'u_3', disabled: false }], 'u_1')).toBe(1);
  });

  it('A10: 软删除后登录 403；硬删不传确认 400；确认后记录彻底删除', async () => {
    const created = await api('/api/admin/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { username: 'todelete', displayName: '待删老师', role: 'teacher', password: '123456' }
    });
    expect(created.status).toBe(201);
    const id = created.json.user.id;
    const cCookie = (await login('todelete', '123456')).cookie;

    const soft = await api(`/api/admin/users/${id}`, { method: 'DELETE', cookie: adminCookie });
    expect(soft.status).toBe(200);
    expect(soft.json).toEqual({ ok: true, mode: 'soft' });
    expect((await api('/api/auth/me', { cookie: cCookie })).status).toBe(401);
    const loginAfter = await login('todelete', '123456');
    expect(loginAfter.status).toBe(403);
    expect(loginAfter.json.code).toBe('ACCOUNT_DISABLED');

    const noConfirm = await api(`/api/admin/users/${id}?hard=1`, {
      method: 'DELETE',
      cookie: adminCookie,
      body: {}
    });
    expect(noConfirm.status).toBe(400);
    expect(noConfirm.json.code).toBe('CONFIRM_REQUIRED');

    const wrongConfirm = await api(`/api/admin/users/${id}?hard=1`, {
      method: 'DELETE',
      cookie: adminCookie,
      body: { confirmUsername: 'someoneelse' }
    });
    expect(wrongConfirm.status).toBe(400);
    expect(wrongConfirm.json.code).toBe('CONFIRM_REQUIRED');

    const hard = await api(`/api/admin/users/${id}?hard=1`, {
      method: 'DELETE',
      cookie: adminCookie,
      body: { confirmUsername: 'TODELETE' }
    });
    expect(hard.status).toBe(200);
    expect(hard.json).toEqual({ ok: true, mode: 'hard' });

    const list = await api('/api/admin/users', { cookie: adminCookie });
    expect(list.json.users.some((u: any) => u.id === id)).toBe(false);
    // 硬删后账号名可重新使用
    const recreate = await api('/api/admin/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { username: 'todelete', displayName: '重建老师', role: 'teacher', password: '123456' }
    });
    expect(recreate.status).toBe(201);
  });

  it('A11: 教师每日配额 2 次（含一次在线重试），第 3 次 429 QUOTA_EXCEEDED；开发者不限', async () => {
    const created = await api('/api/admin/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { username: 'quota2', displayName: '配额测试', role: 'teacher', password: '123456', dailyQuota: 2 }
    });
    expect(created.status).toBe(201);
    const quotaCookie = (await login('quota2', '123456')).cookie;

    // 第 1 次模型回复非法 JSON → 在线重试 1 次 → 第 2 次返回合法 JSON（共 2 次模型调用）
    const calls = stubModelFetch((_call, idx) => {
      if (idx === 0) return '这不是合法的 JSON 内容';
      return observationModelJson();
    });
    const first = await api('/api/run-module', {
      method: 'POST',
      cookie: quotaCookie,
      headers: { Accept: 'application/json' },
      body: {
        payload: {
          module: 'observation-tracker',
          input: {
            childAlias: '小宇',
            ageGroup: '4-5',
            playZone: '建构区',
            rawText: '小宇在建构区独自把积木排成一长排，持续十五分钟，同伴靠近时护住积木。',
            selectedTags: []
          }
        }
      }
    });
    expect(first.status).toBe(200);
    expect(calls.length).toBe(2);

    const meAfterFirst = await api('/api/auth/me', { cookie: quotaCookie });
    expect(meAfterFirst.json.user.usedToday).toBe(2);

    // 第 2 次发起模型调用：已超配额 → 429，且不会再发模型请求
    const second = await api('/api/chat', {
      method: 'POST',
      cookie: quotaCookie,
      headers: { Accept: 'application/json' },
      body: { request: { message: '你好', history: [] } }
    });
    expect(second.status).toBe(429);
    expect(second.json.code).toBe('QUOTA_EXCEEDED');
    expect(calls.length).toBe(2);

    // 开发者不限额
    stubModelFetch(() => '好的，老师，我在听。');
    for (let i = 0; i < 3; i++) {
      const r = await api('/api/chat', {
        method: 'POST',
        cookie: adminCookie,
        headers: { Accept: 'application/json' },
        body: { request: { message: '你好', history: [] } }
      });
      expect(r.status).toBe(200);
    }
    const adminMe = await api('/api/auth/me', { cookie: adminCookie });
    expect(adminMe.json.user.usedToday).toBe(3);
  });

  it('A13: 响应与数据文件不泄露敏感字段；管理接口返回列表结构正确', async () => {
    const list = await api('/api/admin/users', { cookie: adminCookie });
    expect(list.status).toBe(200);
    expect(Array.isArray(list.json.users)).toBe(true);
    for (const u of list.json.users) {
      expect(Object.keys(u).sort()).toEqual(
        ['createdAt', 'dailyQuota', 'deletedAt', 'disabled', 'displayName', 'id', 'lastLoginAt', 'role', 'usedToday', 'username'].sort()
      );
    }
    expect(list.text).not.toContain('passwordHash');
    expect(list.text).not.toContain('"salt"');
    expect(list.text).not.toContain('pwdVersion');
    expect(list.text).not.toContain('apiKey');

    // 未知 /api 路径返回 JSON 404，而不是 HTML
    const notFound = await api('/api/not-exist');
    expect(notFound.status).toBe(404);
    expect(notFound.json.code).toBe('NOT_FOUND');

    // 登出：服务端下发清除 Cookie 的指令（无状态签名 token 本身不可吊销，靠浏览器清 Cookie 生效）
    const logout = await api('/api/auth/logout', { method: 'POST', cookie: adminCookie });
    expect(logout.status).toBe(200);
    expect(logout.setCookies[0] ?? '').toContain('Max-Age=0');
    expect(logout.setCookies[0] ?? '').toContain('HttpOnly');
  });
});