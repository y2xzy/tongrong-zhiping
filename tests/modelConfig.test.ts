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

describe('模型配置密钥边界：支持后台加密保存，响应只返回脱敏状态（/api/admin/model-config）', () => {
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
    expect(r.json.config.apiKeyConfigured).toBe(true);
    expect(r.json.config.apiKeySource).toBe('env');
    expect(r.json.config.apiKeyUpdatedAt).toBeNull();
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

  it('保存配置：非密钥字段正常保存；API Key 格式校验、加密落盘、脱敏返回且审计不含密钥；可清除改回环境变量', async () => {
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
    expect(saved.json.config.apiKeySource).toBe('env');
    expect(saved.json.config.apiKeyConfigured).toBe(true);
    expect(saved.json.config.source).toBe('store');
    expect(saved.text).not.toContain(ENV_KEY);
    expect(saved.text).not.toContain('****');

    const stored = JSON.parse(fs.readFileSync(path.join(dataDir, 'model-config.json'), 'utf8'));
    expect(stored.version).toBe(1);
    expect(stored.model).toBe('deepseek-reasoner');
    expect('apiKey' in stored).toBe(false);
    expect(stored.apiKeyEncrypted).toBeNull();
    expect(JSON.stringify(stored)).not.toContain('sk-');

    // 非法密钥 → 400，不回显密钥
    for (const badKey of ['short', 'sk has space', 'sk-包含中文-123456']) {
      const rejected = await api('/api/admin/model-config', {
        method: 'PUT',
        cookie: adminCookie,
        body: { apiKey: badKey }
      });
      expect(rejected.status).toBe(400);
      expect(rejected.json.code).toBe('VALIDATION_ERROR');
      expect(rejected.text).not.toContain(badKey);
    }

    // 合法密钥：仅加密保存；响应/文件/审计都不含明文；生效配置改用后台密钥
    const webKey = 'sk-web-secret-abcdef123456';
    const withKey = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { apiKey: webKey }
    });
    expect(withKey.status).toBe(200);
    expect(withKey.json.config.version).toBe(2);
    expect(withKey.json.config.apiKeySource).toBe('store');
    expect(withKey.json.config.apiKeyConfigured).toBe(true);
    expect(withKey.json.config.apiKeyUpdatedAt).toBeTruthy();
    expect(withKey.text).not.toContain(webKey);
    expect(withKey.text).not.toContain('****');
    expect(withKey.json.config.apiKey).toBeUndefined();
    expect(withKey.json.config.apiKeyMasked).toBeUndefined();

    const storedWithKey = JSON.parse(fs.readFileSync(path.join(dataDir, 'model-config.json'), 'utf8'));
    expect('apiKey' in storedWithKey).toBe(false);
    expect(typeof storedWithKey.apiKeyEncrypted).toBe('string');
    expect(storedWithKey.apiKeyEncrypted.startsWith('v1:')).toBe(true);
    expect(storedWithKey.apiKeyEncrypted).not.toContain(webKey);
    const rawFile = fs.readFileSync(path.join(dataDir, 'model-config.json'), 'utf8');
    expect(rawFile).not.toContain(webKey);
    expect(rawFile).not.toContain(ENV_KEY);
    // 文件权限收紧（Windows 上 chmod 语义不同，仅检查内容加密）
    const store = await import('../server/modelConfig/store');
    expect(store.getEffectiveLLMConfig().apiKey).toBe(webKey);
    expect(store.getPublicModelConfig().apiKeySource).toBe('store');
    expect(JSON.stringify(store.getPublicModelConfig())).not.toContain(webKey);
    expect(JSON.stringify(store.getPublicModelConfig())).not.toContain('****');

    const saveEntries = (await api('/api/admin/model-config/audit?limit=20', { cookie: adminCookie })).json.entries.filter(
      (e: any) => e.action === 'save'
    );
    expect(saveEntries[0].changedFields).toContain('apiKey');
    const auditText = (await api('/api/admin/model-config/audit?limit=50', { cookie: adminCookie })).text;
    expect(auditText).not.toContain(webKey);
    expect(auditText).not.toContain(ENV_KEY);

    // 清除后台密钥 → 回退环境变量，再保存一次确保文件不残留密文
    const cleared = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { clearApiKey: true }
    });
    expect(cleared.status).toBe(200);
    expect(cleared.json.config.version).toBe(3);
    expect(cleared.json.config.apiKeySource).toBe('env');
    expect(cleared.json.config.apiKeyConfigured).toBe(true);
    expect(store.getEffectiveLLMConfig().apiKey).toBe(ENV_KEY);
    const storedCleared = JSON.parse(fs.readFileSync(path.join(dataDir, 'model-config.json'), 'utf8'));
    expect(storedCleared.apiKeyEncrypted).toBeNull();
    expect(fs.readFileSync(path.join(dataDir, 'model-config.json'), 'utf8')).not.toContain('v1:');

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
      body: { thinkingLevel: 'medium' }
    });
    expect(invalidThinking.status).toBe(400);
    const invalidContext = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { contextLength: 12345 }
    });
    expect(invalidContext.status).toBe(400);

    const after = await api('/api/admin/model-config', { cookie: adminCookie });
    expect(after.json.config.version).toBe(3);
  });

  it('旧配置文件里残留明文 apiKey 会被忽略；后台没有保存密钥时生效密钥来自环境变量', async () => {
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

  it('密钥变更同样生成新版本快照：已在进行中的请求继续用旧密钥，新请求用新密钥', async () => {
    const store = await import('../server/modelConfig/store');
    const vBefore = store.getPublicModelConfig().version;
    const savedA = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { apiKey: 'sk-snapshot-key-A-123456' }
    });
    expect(savedA.status).toBe(200);
    expect(savedA.json.config.version).toBe(vBefore + 1);
    // 旧版本快照仍持有旧密钥（环境变量）
    expect(store.getEffectiveLLMConfig(vBefore).apiKey).toBe(ENV_KEY);
    expect(store.getEffectiveLLMConfig().apiKey).toBe('sk-snapshot-key-A-123456');

    const savedB = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { apiKey: 'sk-snapshot-key-B-654321' }
    });
    expect(savedB.status).toBe(200);
    expect(savedB.json.config.version).toBe(vBefore + 2);
    expect(savedB.text).not.toContain('sk-snapshot-key-B-654321');
    expect(store.getEffectiveLLMConfig(vBefore + 1).apiKey).toBe('sk-snapshot-key-A-123456');
    expect(store.getEffectiveLLMConfig().apiKey).toBe('sk-snapshot-key-B-654321');

    const cleared = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { clearApiKey: true }
    });
    expect(cleared.status).toBe(200);
    expect(store.getEffectiveLLMConfig().apiKey).toBe(ENV_KEY);
    expect(store.getEffectiveLLMConfig(vBefore + 2).apiKey).toBe('sk-snapshot-key-B-654321');
  });

  it('连通性探查：优先使用待保存的草稿密钥，未填写时用已保存/环境变量；探查不改配置并写 probe 审计', async () => {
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
    // 草稿里的待保存 API Key 用于本次探查请求，但不会落盘、不会回显、不会写审计
    expect(calls[0].auth).toBe('Bearer sk-probe-key-123456');
    expect(calls[0].body.max_tokens).toBe(1);
    expect(JSON.stringify(calls)).not.toContain(ENV_KEY);
    expect(JSON.stringify(calls)).toContain('sk-probe-key-123456');
    // 探查过后配置版本未变、后台未保存该草稿密钥
    expect((await api('/api/admin/model-config', { cookie: adminCookie })).json.config.apiKeySource).toBe('env');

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

    // 非法草稿密钥在探查接口直接 400，不回显密钥
    const invalidKeyProbe = await api('/api/admin/model-config/probe', {
      method: 'POST',
      cookie: adminCookie,
      body: { draft: { apiKey: 'bad key with space' } }
    });
    expect(invalidKeyProbe.status).toBe(400);
    expect(invalidKeyProbe.text).not.toContain('bad key with space');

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

  it('API Key 明文不出现在响应、审计文件、日志和配置文件中；SESSION_SECRET 丢失后旧密文无法解密并按优先级回退', async () => {
    const store = await import('../server/modelConfig/store');
    const savedKey = 'sk-log-audit-secret-987654321';
    const probeKey = 'sk-log-probe-secret-987654321';
    const capturedLogs: string[] = [];
    const capturedStreams: string[] = [];

    const consoleMethods = ['log', 'warn', 'error', 'info', 'debug'] as const;
    const consoleSpies = consoleMethods.map((method) =>
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        capturedLogs.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
      })
    );
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => {
      capturedStreams.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => {
      capturedStreams.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: any) => {
        const url = typeof input === 'string' ? input : input?.url ?? String(input);
        if (url.startsWith(baseUrl)) return realFetch(input);
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: 'pong' } }],
            data: []
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      })
    );

    const originalSessionSecret = process.env.SESSION_SECRET;
    try {
      const saveRes = await api('/api/admin/model-config', {
        method: 'PUT',
        cookie: adminCookie,
        body: { apiKey: savedKey }
      });
      expect(saveRes.status).toBe(200);
      expect(saveRes.json.config.apiKeySource).toBe('store');
      expect(saveRes.json.config.apiKeyConfigured).toBe(true);
      expect(saveRes.text).not.toContain(savedKey);

      const probeRes = await api('/api/admin/model-config/probe', {
        method: 'POST',
        cookie: adminCookie,
        body: { draft: { model: 'deepseek-chat', apiKey: probeKey } }
      });
      expect(probeRes.status).toBe(200);
      expect(probeRes.json.probe.ok).toBe(true);
      expect(probeRes.text).not.toContain(probeKey);
      expect(probeRes.text).not.toContain(savedKey);

      const publicRes = await api('/api/admin/model-config', { cookie: adminCookie });
      const auditRes = await api('/api/admin/model-config/audit?limit=100', { cookie: adminCookie });
      const configFile = fs.readFileSync(path.join(dataDir, 'model-config.json'), 'utf8');
      const auditFile = fs.readFileSync(path.join(dataDir, 'model-config-audit.json'), 'utf8');
      const everything = [saveRes.text, probeRes.text, publicRes.text, auditRes.text, configFile, auditFile].join('\n');
      for (const secret of [savedKey, probeKey, ENV_KEY]) {
        expect(everything).not.toContain(secret);
      }
      // 审计文件只记字段名/结果（changedFields 里可以有字段名 "apiKey"），不存密文或明文键值；配置文件只存密文，不存 apiKey 明文字段值
      expect(auditFile).not.toContain('apiKeyEncrypted');
      expect(auditFile).not.toMatch(/"apiKey"\s*:/);
      expect(configFile).not.toMatch(/"apiKey"\s*:/);
      expect(configFile).toContain('"apiKeyEncrypted": "v1:');

      const logText = [...capturedLogs, ...capturedStreams].join('\n');
      expect(logText).not.toContain(savedKey);
      expect(logText).not.toContain(probeKey);
      expect(logText).not.toContain(ENV_KEY);

      // 模拟 SESSION_SECRET 丢失或变更：旧密文无法解密，按优先级回退到环境变量
      process.env.SESSION_SECRET = 'y'.repeat(32);
      store.resetModelConfigForTests();
      const rotatedWithEnv = store.getPublicModelConfig();
      expect(rotatedWithEnv.apiKeySource).toBe('env');
      expect(rotatedWithEnv.apiKeyConfigured).toBe(true);
      expect(store.getEffectiveLLMConfig().apiKey).toBe(ENV_KEY);

      // 环境变量也没有时变为未配置，但原密文仍在文件中，原 SESSION_SECRET 恢复后可继续解密
      delete process.env.DEEPSEEK_API_KEY;
      store.resetModelConfigForTests();
      expect(store.getPublicModelConfig().apiKeySource).toBe('none');
      expect(store.getPublicModelConfig().apiKeyConfigured).toBe(false);
      expect(store.getEffectiveLLMConfig().apiKey).toBe('');

      process.env.SESSION_SECRET = originalSessionSecret;
      store.resetModelConfigForTests();
      expect(store.getPublicModelConfig().apiKeySource).toBe('store');
      expect(store.getEffectiveLLMConfig().apiKey).toBe(savedKey);
    } finally {
      consoleSpies.forEach((spy) => spy.mockRestore());
      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
      vi.unstubAllGlobals();
      process.env.SESSION_SECRET = originalSessionSecret;
      process.env.DEEPSEEK_API_KEY = ENV_KEY;
      store.resetModelConfigForTests();
      await api('/api/admin/model-config', {
        method: 'PUT',
        cookie: adminCookie,
        body: { clearApiKey: true }
      });
    }
  });

  it('环境变量没配密钥且后台无密钥：探查提示说明优先级与 SESSION_SECRET 风险，/api/auth/me 返回 serverModelReady=false', async () => {
    delete process.env.DEEPSEEK_API_KEY;
    const before = await api('/api/admin/model-config', { cookie: adminCookie });
    expect(before.json.config.apiKeyFromEnv).toBe(false);
    expect(before.json.config.apiKeyConfigured).toBe(false);
    expect(before.json.config.apiKeySource).toBe('none');
    const probe = await api('/api/admin/model-config/probe', {
      method: 'POST',
      cookie: adminCookie,
      body: { draft: { model: 'deepseek-chat' } }
    });
    expect(probe.status).toBe(200);
    expect(probe.json.probe.ok).toBe(false);
    expect(probe.json.probe.message).toContain('API Key');
    expect(probe.json.probe.message).toContain('DEEPSEEK_API_KEY');
    expect(probe.json.probe.message).toContain('后台加密密钥 > 服务端环境变量 > 未配置');
    expect(probe.json.probe.message).toContain('SESSION_SECRET');
    const me = await api('/api/auth/me', { cookie: teacherCookie });
    expect(me.status).toBe(200);
    expect(me.json.user.serverModelReady).toBe(false);

    // 环境变量没有密钥时，后台加密保存的 API Key 也能让服务就绪
    const savedWithKey = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { apiKey: 'sk-offline-web-key-123456' }
    });
    expect(savedWithKey.status).toBe(200);
    expect(savedWithKey.json.config.apiKeySource).toBe('store');
    expect(savedWithKey.text).not.toContain('sk-offline-web-key-123456');
    const meWithStoreKey = await api('/api/auth/me', { cookie: teacherCookie });
    expect(meWithStoreKey.json.user.serverModelReady).toBe(true);
    const clearAgain = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { clearApiKey: true }
    });
    expect(clearAgain.status).toBe(200);
    const meAfter = await api('/api/auth/me', { cookie: teacherCookie });
    expect(meAfter.json.user.serverModelReady).toBe(false);

    process.env.DEEPSEEK_API_KEY = ENV_KEY;
    const meEnv = await api('/api/auth/me', { cookie: teacherCookie });
    expect(meEnv.json.user.serverModelReady).toBe(true);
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
