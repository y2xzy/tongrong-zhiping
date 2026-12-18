import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { closeServerSafely, removeDirSafely, restoreEnv, snapshotEnv } from './helpers/testEnv';

const realFetch = globalThis.fetch.bind(globalThis);
const envSnapshot = snapshotEnv();

let server: Server;
let baseUrl = '';
let dataDir = '';
let adminCookie = '';
let teacherCookie = '';
const ENV_KEY = 'env-server-key-0001';

interface ApiResult {
  status: number;
  json: any;
  text: string;
  cookie: string;
}

async function api(
  route: string,
  opts: { method?: string; body?: unknown; cookie?: string } = {}
): Promise<ApiResult> {
  const headers: Record<string, string> = {};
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

async function login(username: string, password: string): Promise<ApiResult> {
  return api('/api/auth/login', { method: 'POST', body: { username, password } });
}

describe('模型配置密钥边界：密钥只从服务端环境变量读取（/api/admin/model-config）', () => {
  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-model-config-'));
    process.env.TRZP_DATA_DIR = dataDir;
    process.env.SESSION_SECRET = 'x'.repeat(32);
    process.env.DEEPSEEK_API_KEY = ENV_KEY;
    process.env.LLM_BASE_URL = 'https://server.example/v1';
    process.env.LLM_MODEL = 'deepseek-chat';
    process.env.ADMIN_INIT_PASSWORD = 'admin123456';
    process.env.NODE_ENV = 'test';
    delete process.env.COOKIE_SECURE;
    delete process.env.TRUST_PROXY;

    vi.resetModules();
    const modelConfigStore = await import('../server/modelConfig/store');
    modelConfigStore.resetModelConfigForTests();
    const { createApp } = await import('../server/app');
    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const admin = await login('admin', 'admin123456');
    expect(admin.status).toBe(200);
    adminCookie = admin.cookie;

    const created = await api('/api/admin/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { username: 'mc-teacher', displayName: '配置测试老师', role: 'teacher', password: '123456' }
    });
    expect(created.status).toBe(201);
    const logged = await login('mc-teacher', '123456');
    teacherCookie = logged.cookie;
  });

  afterEach(() => {
    process.env.DEEPSEEK_API_KEY = ENV_KEY;
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await closeServerSafely(server);
    removeDirSafely(dataDir);
    restoreEnv(envSnapshot);
  });

  it('权限：未登录 401；教师 403；只有开发者能读配置', async () => {
    const anon = await api('/api/admin/model-config');
    expect(anon.status).toBe(401);
    const teacher = await api('/api/admin/model-config', { cookie: teacherCookie });
    expect(teacher.status).toBe(403);
    const teacherPut = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: teacherCookie,
      body: { model: 'x' }
    });
    expect(teacherPut.status).toBe(403);
    const teacherProbe = await api('/api/admin/model-config/probe', {
      method: 'POST',
      cookie: teacherCookie,
      body: { model: 'deepseek-chat' }
    });
    expect(teacherProbe.status).toBe(403);
    const teacherAudit = await api('/api/admin/model-config/audit', { cookie: teacherCookie });
    expect(teacherAudit.status).toBe(403);
  });

  it('读取与保存的响应/审计/前端都不出现密钥（明文、掩码片段都不出现）', async () => {
    const r = await api('/api/admin/model-config', { cookie: adminCookie });
    expect(r.status).toBe(200);
    expect(r.json.ok).toBe(true);
    expect(r.json.config.apiKeyFromEnv).toBe(true);
    expect(r.json.config.source).toBe('env');
    expect(r.json.config.version).toBe(0);
    expect(r.text).not.toContain(ENV_KEY);
    // 不再返回任何密钥字段（包括旧版的 apiKeySet / apiKeyMasked）
    expect(r.json.config.apiKey).toBeUndefined();
    expect(r.json.config.apiKeySet).toBeUndefined();
    expect(r.json.config.apiKeyMasked).toBeUndefined();
    expect(r.text).not.toContain('apiKeyMasked');
    expect(r.text).not.toContain('****');
    expect(Array.isArray(r.json.options.thinkingLevels)).toBe(true);
    expect(r.json.options.contextLengths).toEqual([8000, 16000, 32000, 64000]);
  });

  it('保存配置：只保存模型/地址/调优参数，版本 +1，文件与审计都不含密钥；后台传 apiKey 一律 400', async () => {
    const saved = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        model: 'deepseek-reasoner',
        baseUrl: 'https://api.new-provider.example/v1/',
        apiKey: '',
        temperature: 0.2,
        timeoutMs: 45000,
        maxTokens: 2048,
        thinkingLevel: 'high',
        contextLength: 32000
      }
    });
    expect(saved.status).toBe(200);
    expect(saved.json.ok).toBe(true);
    expect(saved.json.config.version).toBe(1);
    expect(saved.json.config.model).toBe('deepseek-reasoner');
    expect(saved.json.config.baseUrl).toBe('https://api.new-provider.example/v1');
    expect(saved.json.config.apiKeyFromEnv).toBe(true);
    expect(saved.json.config.source).toBe('store');
    expect(saved.text).not.toContain(ENV_KEY);
    expect(saved.text).not.toContain('****');

    const stored = JSON.parse(fs.readFileSync(path.join(dataDir, 'model-config.json'), 'utf8'));
    expect(stored.version).toBe(1);
    expect(stored.model).toBe('deepseek-reasoner');
    expect('apiKey' in stored).toBe(false);
    expect(JSON.stringify(stored)).not.toContain('sk-');

    // 试图通过后台录入或修改密钥 → 400，且不改变版本
    for (const attempt of ['sk-new-secret-abcdef123456', 'sk has space']) {
      const rejected = await api('/api/admin/model-config', {
        method: 'PUT',
        cookie: adminCookie,
        body: { apiKey: attempt }
      });
      expect(rejected.status).toBe(400);
      expect(rejected.json.code).toBe('VALIDATION_ERROR');
      expect(rejected.text).not.toContain(attempt);
    }

    const audit = await api('/api/admin/model-config/audit?limit=10', { cookie: adminCookie });
    expect(audit.status).toBe(200);
    const saveEntries = audit.json.entries.filter((e: any) => e.action === 'save');
    expect(saveEntries.length).toBeGreaterThanOrEqual(1);
    expect(saveEntries[0].changedFields).toContain('model');
    expect('apiKeyChanged' in saveEntries[0]).toBe(false);
    expect(audit.text).not.toContain(ENV_KEY);
    expect(audit.text).not.toContain('sk-new-secret-abcdef123456');

    const invalidTemp = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { temperature: 9 }
    });
    expect(invalidTemp.status).toBe(400);
    expect(invalidTemp.json.code).toBe('VALIDATION_ERROR');
    const invalidUrl = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { baseUrl: 'ftp://bad.example' }
    });
    expect(invalidUrl.status).toBe(400);
    const invalidThinking = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { thinkingLevel: 'max' }
    });
    expect(invalidThinking.status).toBe(400);
    const invalidContext = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { contextLength: 12345 }
    });
    expect(invalidContext.status).toBe(400);

    const after = await api('/api/admin/model-config', { cookie: adminCookie });
    expect(after.json.config.version).toBe(1);
  });

  it('旧配置文件里残留 apiKey 也会被忽略：生效密钥仍然只来自环境变量', async () => {
    const configFile = path.join(dataDir, 'model-config.json');
    const stored = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    // 模拟旧版本留下的 apiKey 字段
    fs.writeFileSync(configFile, JSON.stringify({ ...stored, apiKey: 'sk-stale-file-key-999999' }), 'utf8');
    const store = await import('../server/modelConfig/store');
    store.resetModelConfigForTests();
    const eff = store.getEffectiveLLMConfig();
    expect(eff.apiKey).toBe(ENV_KEY);
    expect(eff.apiKey).not.toBe('sk-stale-file-key-999999');
    const pub = store.getPublicModelConfig();
    expect(JSON.stringify(pub)).not.toContain('sk-stale-file-key-999999');
    expect(JSON.stringify(pub)).not.toContain('****');
    // 再保存一次，新文件不再带 apiKey
    const savedAgain = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { model: 'deepseek-chat' }
    });
    expect(savedAgain.status).toBe(200);
    const rewritten = fs.readFileSync(configFile, 'utf8');
    expect(rewritten).not.toContain('sk-stale-file-key-999999');
    expect('apiKey' in JSON.parse(rewritten)).toBe(false);
  });

  it('版本快照：新请求立刻用新版本，已在进行中的请求按旧 version 继续用旧配置', async () => {
    const store = await import('../server/modelConfig/store');
    const before = store.getPublicModelConfig();
    const vBefore = before.version;
    const savedNext = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { model: 'deepseek-reasoner', thinkingLevel: 'high', contextLength: 32000 }
    });
    expect(savedNext.status).toBe(200);
    expect(savedNext.json.config.version).toBe(vBefore + 1);
    const prevSnapshot = store.getEffectiveLLMConfig(vBefore);
    const savedAfter = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { model: 'deepseek-chat', thinkingLevel: 'low', contextLength: 64000 }
    });
    expect(savedAfter.status).toBe(200);
    expect(savedAfter.json.config.version).toBe(vBefore + 2);

    const latest = store.getEffectiveLLMConfig();
    expect(latest.model).toBe('deepseek-chat');
    expect(latest.thinkingLevel).toBe('low');
    expect(latest.contextLength).toBe(64000);
    expect(latest.configVersion).toBe(vBefore + 2);
    expect(latest.apiKey).toBe(ENV_KEY);

    const inFlight = store.getEffectiveLLMConfig(vBefore);
    expect(inFlight.model).toBe('deepseek-chat'); // vBefore 是第一次保存前（当时是 deepseek-chat? 见下断言前值）
    // 用明确的 vBefore+1 快照断言旧配置
    const midSnapshot = store.getEffectiveLLMConfig(vBefore + 1);
    expect(midSnapshot.model).toBe('deepseek-reasoner');
    expect(midSnapshot.thinkingLevel).toBe('high');
    expect(midSnapshot.configVersion).toBe(vBefore + 1);
    void prevSnapshot;
  });

  it('连通性探查：始终使用环境变量密钥（请求体里的 apiKey 被忽略），探查不改配置并写 probe 审计', async () => {
    const before = await api('/api/admin/model-config', { cookie: adminCookie });
    const versionBefore = before.json.config.version;

    const calls: Array<{ url: string; auth: string; body: any }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: any, init?: any) => {
        const url = typeof input === 'string' ? input : input?.url ?? String(input);
        if (url.startsWith(baseUrl)) return realFetch(input, init);
        const headers = (init?.headers ?? {}) as Record<string, string>;
        calls.push({ url, auth: headers.Authorization ?? '', body: init?.body ? JSON.parse(String(init.body)) : {} });
        return new Response(JSON.stringify({ id: 'chatcmpl-probe', choices: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      })
    );
    const okProbe = await api('/api/admin/model-config/probe', {
      method: 'POST',
      cookie: adminCookie,
      body: { draft: { model: 'deepseek-chat', baseUrl: 'https://probe.example/v1', apiKey: 'sk-probe-key-123456' } }
    });
    expect(okProbe.status).toBe(200);
    expect(okProbe.json.probe.ok).toBe(true);
    expect(okProbe.text).not.toContain('sk-probe-key-123456');
    expect(okProbe.text).not.toContain(ENV_KEY);
    expect(calls[0].url).toBe('https://probe.example/v1/chat/completions');
    // 请求体里的 apiKey 不被采用，只发环境变量里的密钥
    expect(calls[0].auth).toBe(`Bearer ${ENV_KEY}`);
    expect(calls[0].body.max_tokens).toBe(1);
    expect(JSON.stringify(calls)).not.toContain('sk-probe-key-123456');

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: any, init?: any) => {
        const url = typeof input === 'string' ? input : input?.url ?? String(input);
        if (url.startsWith(baseUrl)) return realFetch(input, init);
        return new Response(JSON.stringify({ error: { message: 'invalid api key' } }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' }
        });
      })
    );
    const badAuth = await api('/api/admin/model-config/probe', {
      method: 'POST',
      cookie: adminCookie,
      body: { draft: { apiKey: 'sk-wrong-key-000000' } }
    });
    expect(badAuth.status).toBe(200);
    expect(badAuth.json.probe.ok).toBe(false);
    expect(badAuth.json.probe.auth).toBe('failed');

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: any, init?: any) => {
        const url = typeof input === 'string' ? input : input?.url ?? String(input);
        if (url.startsWith(baseUrl)) return realFetch(input, init);
        throw new TypeError('network down');
      })
    );
    const netFail = await api('/api/admin/model-config/probe', {
      method: 'POST',
      cookie: adminCookie,
      body: { draft: { model: 'deepseek-chat' } }
    });
    expect(netFail.status).toBe(200);
    expect(netFail.json.probe.ok).toBe(false);
    expect(netFail.json.probe.connectivity).toBe('failed');

    const after = await api('/api/admin/model-config', { cookie: adminCookie });
    expect(after.json.config.version).toBe(versionBefore);

    const audit = await api('/api/admin/model-config/audit?limit=30', { cookie: adminCookie });
    const probes = audit.json.entries.filter((e: any) => e.action === 'probe');
    expect(probes.length).toBeGreaterThanOrEqual(3);
    expect(audit.text).not.toContain('sk-probe-key-123456');
    expect(audit.text).not.toContain('sk-wrong-key-000000');
    expect(audit.text).not.toContain(ENV_KEY);
  });

  it('环境变量没配密钥：探查提示去配置环境变量，/api/auth/me 返回 serverModelReady=false', async () => {
    delete process.env.DEEPSEEK_API_KEY;
    const before = await api('/api/admin/model-config', { cookie: adminCookie });
    expect(before.json.config.apiKeyFromEnv).toBe(false);
    const probe = await api('/api/admin/model-config/probe', {
      method: 'POST',
      cookie: adminCookie,
      body: { draft: { model: 'deepseek-chat' } }
    });
    expect(probe.status).toBe(200);
    expect(probe.json.probe.ok).toBe(false);
    expect(probe.json.probe.message).toContain('DEEPSEEK_API_KEY');
    const me = await api('/api/auth/me', { cookie: teacherCookie });
    expect(me.status).toBe(200);
    expect(me.json.user.serverModelReady).toBe(false);
    process.env.DEEPSEEK_API_KEY = ENV_KEY;
    const meAfter = await api('/api/auth/me', { cookie: teacherCookie });
    expect(meAfter.json.user.serverModelReady).toBe(true);
  });

  it('切换 TRZP_DATA_DIR 时内存状态随目录切换，不把上一目录的配置带过去', async () => {
    const store = await import('../server/modelConfig/store');
    const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-mc-switch-a-'));
    const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-mc-switch-b-'));
    const prevDir = process.env.TRZP_DATA_DIR;
    try {
      process.env.TRZP_DATA_DIR = dirA;
      store.resetModelConfigForTests();
      const saved = store.saveModelConfig(
        { model: 'deepseek-reasoner' },
        { id: 'u_switch', username: 'admin', displayName: '管理员' }
      );
      expect(saved.version).toBe(1);
      expect(saved.model).toBe('deepseek-reasoner');

      process.env.TRZP_DATA_DIR = dirB;
      const pubB = store.getPublicModelConfig();
      expect(pubB.version).toBe(0);
      expect(pubB.model).not.toBe('deepseek-reasoner');
      expect(fs.existsSync(path.join(dirB, 'model-config.json'))).toBe(false);

      process.env.TRZP_DATA_DIR = dirA;
      const pubA = store.getPublicModelConfig();
      expect(pubA.version).toBe(1);
      expect(pubA.model).toBe('deepseek-reasoner');
    } finally {
      if (prevDir === undefined) delete process.env.TRZP_DATA_DIR;
      else process.env.TRZP_DATA_DIR = prevDir;
      store.resetModelConfigForTests();
      fs.rmSync(dirA, { recursive: true, force: true });
      fs.rmSync(dirB, { recursive: true, force: true });
    }
  });
});