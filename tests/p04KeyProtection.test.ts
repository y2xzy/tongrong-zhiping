import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { closeServerSafely, removeDirSafely, restoreEnv, snapshotEnv } from './helpers/testEnv';

/**
 * P0-4 生产密钥保护复核：
 * - 后台 API Key 保存 / 清除 / 重新保存 / 环境变量回退
 * - 服务重启后后台密钥仍可使用（模块重载 + 文件持久化）
 * - SESSION_SECRET 变更 / 缺失 / 恢复 / 轮换时的稳定错误码与回退
 * - 开发者权限撤销（降级 / 停用）后不能继续读取、修改或探查模型配置
 * - 连通性探查使用草稿密钥时不落盘、不改配置、不写审计
 * - 反馈备注与供应商 5xx 响应不回显密钥
 */

const realFetch = globalThis.fetch.bind(globalThis);
const envSnapshot = snapshotEnv();

const ENV_KEY = 'env-p04-key-0001';
const SECRET_A = 'a'.repeat(32);
const SECRET_B = 'b'.repeat(32);
const ADMIN_PASSWORD = 'admin-p04-pass';

let server: Server;
let baseUrl = '';
let dataDir = '';
let adminCookie = '';
let teacherCookie = '';
let dev2Id = '';
let dev2Cookie = '';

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

async function startFreshApp(): Promise<void> {
  vi.resetModules();
  const { createApp } = await import('../server/app');
  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** 模拟服务重启：关闭当前 HTTP 服务、清空模块缓存并重新加载（含模型配置内存状态）。 */
async function restartApp(): Promise<void> {
  await closeServerSafely(server);
  await startFreshApp();
}

function listRelativeFiles(dir: string, base = dir): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listRelativeFiles(full, base));
    else if (entry.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out.sort();
}

function readAllFilesText(dir: string): string {
  return listRelativeFiles(dir)
    .map((rel) => {
      try {
        return fs.readFileSync(path.join(dir, rel), 'utf8');
      } catch {
        return '';
      }
    })
    .join('\n');
}

function modelConfigFilePath(): string {
  return path.join(dataDir, 'model-config.json');
}

function readStoredConfig(): any {
  return JSON.parse(fs.readFileSync(modelConfigFilePath(), 'utf8'));
}

async function stubProviderFetch() {
  const calls: Array<{ url: string; auth: string }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input?.url ?? String(input);
      if (url.startsWith(baseUrl)) return realFetch(input, init);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url, auth: headers.Authorization ?? '' });
      return new Response(
        JSON.stringify({ id: 'chatcmpl-p04', choices: [{ message: { content: 'pong' } }], data: [] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    })
  );
  return calls;
}

describe('P0-4 生产密钥保护复核', () => {
  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-p04-'));
    process.env.TRZP_DATA_DIR = dataDir;
    process.env.SESSION_SECRET = SECRET_A;
    process.env.DEEPSEEK_API_KEY = ENV_KEY;
    process.env.LLM_BASE_URL = 'https://server.example/v1';
    process.env.LLM_MODEL = 'deepseek-chat';
    process.env.ADMIN_INIT_PASSWORD = ADMIN_PASSWORD;
    process.env.NODE_ENV = 'test';
    delete process.env.COOKIE_SECURE;
    delete process.env.TRUST_PROXY;
    delete process.env.KB_REWRITE_DISABLED;

    await startFreshApp();
    const admin = await login('admin', ADMIN_PASSWORD);
    expect(admin.status).toBe(200);
    adminCookie = admin.cookie;

    const createdTeacher = await api('/api/admin/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { username: 'p04-teacher', displayName: '密钥测试老师', role: 'teacher', password: '123456' }
    });
    expect(createdTeacher.status).toBe(201);
    teacherCookie = (await login('p04-teacher', '123456')).cookie;

    const createdDev = await api('/api/admin/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { username: 'p04-dev2', displayName: '第二开发者', role: 'developer', password: 'dev2pass123' }
    });
    expect(createdDev.status).toBe(201);
    dev2Id = createdDev.json.user.id;
    dev2Cookie = (await login('p04-dev2', 'dev2pass123')).cookie;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.env.DEEPSEEK_API_KEY = ENV_KEY;
    process.env.SESSION_SECRET = SECRET_A;
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await closeServerSafely(server);
    removeDirSafely(dataDir);
    restoreEnv(envSnapshot);
  });

  it('后台保存 → 清除回退环境变量 → 重新保存 → 再次清除，全程只落密文、不落明文', async () => {
    const key1 = 'sk-p04-first-000000000001';
    const key2 = 'sk-p04-second-000000000002';
    const key3 = 'sk-p04-third-000000000003';

    // 保存 K1
    const saved1 = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { apiKey: key1 }
    });
    expect(saved1.status).toBe(200);
    expect(saved1.json.config.apiKeySource).toBe('store');
    expect(saved1.json.config.apiKeyStoredState).toBe('ok');
    expect(saved1.json.config.apiKeyConfigured).toBe(true);
    expect(saved1.text).not.toContain(key1);
    const cipher1 = readStoredConfig().apiKeyEncrypted as string;
    expect(cipher1.startsWith('v1:')).toBe(true);
    expect(fs.readFileSync(modelConfigFilePath(), 'utf8')).not.toContain(key1);

    // 环境变量缺失时，后台密钥仍然生效
    delete process.env.DEEPSEEK_API_KEY;
    await restartApp();
    adminCookie = (await login('admin', ADMIN_PASSWORD)).cookie;
    const storeAfterRestart = await import('../server/modelConfig/store');
    expect(storeAfterRestart.getEffectiveLLMConfig().apiKey).toBe(key1);
    expect(storeAfterRestart.getPublicModelConfig().apiKeySource).toBe('store');
    expect(storeAfterRestart.getPublicModelConfig().apiKeyStoredState).toBe('ok');

    // 清除后台密钥：无环境变量兜底 → 未配置
    const clearedNoEnv = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { clearApiKey: true }
    });
    expect(clearedNoEnv.status).toBe(200);
    expect(clearedNoEnv.json.config.apiKeySource).toBe('none');
    expect(clearedNoEnv.json.config.apiKeyStoredState).toBe('none');
    expect(clearedNoEnv.json.config.apiKeyConfigured).toBe(false);
    expect(readStoredConfig().apiKeyEncrypted).toBeNull();
    expect(fs.readFileSync(modelConfigFilePath(), 'utf8')).not.toContain('v1:');
    expect((await import('../server/modelConfig/store')).getEffectiveLLMConfig().apiKey).toBe('');

    // 恢复环境变量 → 回退到环境变量
    process.env.DEEPSEEK_API_KEY = ENV_KEY;
    await restartApp();
    adminCookie = (await login('admin', ADMIN_PASSWORD)).cookie;
    const envState = await api('/api/admin/model-config', { cookie: adminCookie });
    expect(envState.json.config.apiKeySource).toBe('env');
    expect(envState.json.config.apiKeyStoredState).toBe('none');
    expect(envState.json.config.apiKeyConfigured).toBe(true);
    expect(envState.text).not.toContain(ENV_KEY);
    expect((await import('../server/modelConfig/store')).getEffectiveLLMConfig().apiKey).toBe(ENV_KEY);

    // 重新保存 K2：密文与 K1 不同，新请求立即用 K2，旧版本快照仍可查
    const saved2 = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { apiKey: key2 }
    });
    expect(saved2.status).toBe(200);
    expect(saved2.json.config.apiKeySource).toBe('store');
    expect(saved2.json.config.apiKeyStoredState).toBe('ok');
    expect(saved2.text).not.toContain(key2);
    const cipher2 = readStoredConfig().apiKeyEncrypted as string;
    expect(cipher2.startsWith('v1:')).toBe(true);
    expect(cipher2).not.toBe(cipher1);
    expect(fs.readFileSync(modelConfigFilePath(), 'utf8')).not.toContain(key2);
    expect(fs.readFileSync(modelConfigFilePath(), 'utf8')).not.toContain(ENV_KEY);
    expect((await import('../server/modelConfig/store')).getEffectiveLLMConfig().apiKey).toBe(key2);

    // 留空 apiKey 保存其他字段不会清除后台密钥
    const keepKey = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { model: 'deepseek-chat', apiKey: '' }
    });
    expect(keepKey.status).toBe(200);
    expect(keepKey.json.config.apiKeySource).toBe('store');
    expect(keepKey.json.config.apiKeyStoredState).toBe('ok');
    expect((await import('../server/modelConfig/store')).getEffectiveLLMConfig().apiKey).toBe(key2);

    // 保存 K3 后再清除，回到环境变量
    const saved3 = await api('/api/admin/model-config', { method: 'PUT', cookie: adminCookie, body: { apiKey: key3 } });
    expect(saved3.status).toBe(200);
    const clearToEnv = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { clearApiKey: true }
    });
    expect(clearToEnv.status).toBe(200);
    expect(clearToEnv.json.config.apiKeySource).toBe('env');
    expect(clearToEnv.json.config.apiKeyStoredState).toBe('none');
    expect(readStoredConfig().apiKeyEncrypted).toBeNull();
    expect((await import('../server/modelConfig/store')).getEffectiveLLMConfig().apiKey).toBe(ENV_KEY);

    // 磁盘与审计中不出现任何明文
    const allText = readAllFilesText(dataDir);
    for (const secret of [key1, key2, key3, ENV_KEY]) expect(allText).not.toContain(secret);
  });

  it('服务重启后后台密钥仍可解密使用（文件持久化 + 新进程模块状态）', async () => {
    const restartKey = 'sk-p04-restart-00000001';
    const saved = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { apiKey: restartKey }
    });
    expect(saved.status).toBe(200);
    const cipherBefore = readStoredConfig().apiKeyEncrypted as string;
    expect(cipherBefore.startsWith('v1:')).toBe(true);

    // 模拟进程重启：关闭服务、清空模块状态、重新加载
    await restartApp();
    const freshStore = await import('../server/modelConfig/store');
    const effectiveAfterBoot = freshStore.getEffectiveLLMConfig();
    expect(effectiveAfterBoot.apiKey).toBe(restartKey);
    expect(freshStore.getPublicModelConfig().apiKeySource).toBe('store');
    expect(freshStore.getPublicModelConfig().apiKeyStoredState).toBe('ok');
    expect(readStoredConfig().apiKeyEncrypted).toBe(cipherBefore);

    adminCookie = (await login('admin', ADMIN_PASSWORD)).cookie;
    const pub = await api('/api/admin/model-config', { cookie: adminCookie });
    expect(pub.status).toBe(200);
    expect(pub.json.config.apiKeySource).toBe('store');
    expect(pub.json.config.apiKeyStoredState).toBe('ok');
    expect(pub.text).not.toContain(restartKey);

    const calls = await stubProviderFetch();
    const probe = await api('/api/admin/model-config/probe', {
      method: 'POST',
      cookie: adminCookie,
      body: { draft: { model: 'deepseek-chat', baseUrl: 'https://probe-restart.example/v1' } }
    });
    expect(probe.status).toBe(200);
    expect(probe.json.probe.ok).toBe(true);
    expect(calls[0].auth).toBe(`Bearer ${restartKey}`);
    expect(probe.text).not.toContain(restartKey);
    expect(readAllFilesText(dataDir)).not.toContain(restartKey);

    // 服务重启后 /api/auth/me 仍报告模型就绪
    const me = await api('/api/auth/me', { cookie: teacherCookie });
    expect(me.status).toBe(200);
    expect(me.json.user.serverModelReady).toBe(true);
  });

  it('SESSION_SECRET 变更后旧密文无法解密：稳定错误码、回退环境变量、恢复原密钥可解密、轮换需重存', async () => {
    const storedKey = 'sk-p04-rotate-000000001';
    const saved = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { apiKey: storedKey }
    });
    expect(saved.status).toBe(200);
    const cipherA = readStoredConfig().apiKeyEncrypted as string;
    expect(cipherA.startsWith('v1:')).toBe(true);

    // 变更 SESSION_SECRET（有环境变量兜底）
    process.env.SESSION_SECRET = SECRET_B;
    await restartApp();
    const storeB = await import('../server/modelConfig/store');
    expect(storeB.getPublicModelConfig().apiKeySource).toBe('env');
    expect(storeB.getPublicModelConfig().apiKeyStoredState).toBe('decrypt_failed');
    expect(storeB.getPublicModelConfig().apiKeyConfigured).toBe(true);
    expect(storeB.getPublicModelConfig().apiKeyUpdatedAt).toBeTruthy();
    expect(storeB.getEffectiveLLMConfig().apiKey).toBe(ENV_KEY);

    // SESSION_SECRET 变更后旧登录 Cookie 失效（需重新登录）
    const oldCookie = await api('/api/admin/model-config', { cookie: adminCookie });
    expect(oldCookie.status).toBe(401);
    adminCookie = (await login('admin', ADMIN_PASSWORD)).cookie;
    const pubB = await api('/api/admin/model-config', { cookie: adminCookie });
    expect(pubB.json.config.apiKeyStoredState).toBe('decrypt_failed');
    expect(pubB.json.config.apiKeySource).toBe('env');
    expect(pubB.text).not.toContain(storedKey);
    expect(pubB.text).not.toContain(cipherA);

    // 有环境变量时探查按优先级回退环境变量
    const calls = await stubProviderFetch();
    const probeEnv = await api('/api/admin/model-config/probe', {
      method: 'POST',
      cookie: adminCookie,
      body: { draft: { model: 'deepseek-chat' } }
    });
    expect(probeEnv.status).toBe(200);
    expect(probeEnv.json.probe.ok).toBe(true);
    expect(calls[0].auth).toBe(`Bearer ${ENV_KEY}`);
    expect(probeEnv.text).not.toContain(storedKey);
    expect(probeEnv.text).not.toContain(ENV_KEY);
    vi.unstubAllGlobals();

    // 没有环境变量兜底：稳定错误码 API_KEY_DECRYPT_FAILED，且不泄露密文/明文
    delete process.env.DEEPSEEK_API_KEY;
    await restartApp();
    adminCookie = (await login('admin', ADMIN_PASSWORD)).cookie;
    teacherCookie = (await login('p04-teacher', '123456')).cookie;
    const storeNoEnv = await import('../server/modelConfig/store');
    expect(storeNoEnv.getPublicModelConfig().apiKeySource).toBe('none');
    expect(storeNoEnv.getPublicModelConfig().apiKeyStoredState).toBe('decrypt_failed');
    expect(storeNoEnv.getPublicModelConfig().apiKeyConfigured).toBe(false);
    expect(storeNoEnv.getEffectiveLLMConfig().apiKey).toBe('');

    const probeFail = await api('/api/admin/model-config/probe', {
      method: 'POST',
      cookie: adminCookie,
      body: { draft: { model: 'deepseek-chat' } }
    });
    expect(probeFail.status).toBe(200);
    expect(probeFail.json.probe.ok).toBe(false);
    expect(probeFail.json.probe.code).toBe('API_KEY_DECRYPT_FAILED');
    expect(probeFail.json.probe.message).toContain('API_KEY_DECRYPT_FAILED');
    expect(probeFail.json.probe.message).toContain('SESSION_SECRET');
    expect(probeFail.text).not.toContain(storedKey);
    expect(probeFail.text).not.toContain(cipherA);

    const meNotReady = await api('/api/auth/me', { cookie: teacherCookie });
    expect(meNotReady.json.user.serverModelReady).toBe(false);
    const chatNoKey = await api('/api/chat', {
      method: 'POST',
      cookie: teacherCookie,
      body: { request: { message: '你好' } }
    });
    expect(chatNoKey.status).toBe(400);
    expect(chatNoKey.json.code).toBe('NO_API_KEY');

    const auditAfterFail = await api('/api/admin/model-config/audit?limit=100', { cookie: adminCookie });
    expect(auditAfterFail.text).not.toContain(storedKey);
    expect(auditAfterFail.text).not.toContain(cipherA);
    const auditFileText = fs.readFileSync(path.join(dataDir, 'model-config-audit.json'), 'utf8');
    expect(auditFileText).not.toContain(storedKey);
    expect(auditFileText).not.toContain(cipherA);

    // 恢复原 SESSION_SECRET：旧密文可重新解密，不被改写
    process.env.SESSION_SECRET = SECRET_A;
    await restartApp();
    const storeRestored = await import('../server/modelConfig/store');
    expect(storeRestored.getPublicModelConfig().apiKeyStoredState).toBe('ok');
    expect(storeRestored.getPublicModelConfig().apiKeySource).toBe('store');
    expect(storeRestored.getEffectiveLLMConfig().apiKey).toBe(storedKey);
    expect(readStoredConfig().apiKeyEncrypted).toBe(cipherA);

    // 正式轮换：新 SESSION_SECRET 下重新保存同一 API Key，旧密文被新密文覆盖
    process.env.SESSION_SECRET = SECRET_B;
    await restartApp();
    adminCookie = (await login('admin', ADMIN_PASSWORD)).cookie;
    const reSaved = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { apiKey: storedKey }
    });
    expect(reSaved.status).toBe(200);
    expect(reSaved.json.config.apiKeySource).toBe('store');
    expect(reSaved.json.config.apiKeyStoredState).toBe('ok');
    const cipherB = readStoredConfig().apiKeyEncrypted as string;
    expect(cipherB.startsWith('v1:')).toBe(true);
    expect(cipherB).not.toBe(cipherA);
    expect(fs.readFileSync(modelConfigFilePath(), 'utf8')).not.toContain(storedKey);

    // 回退到旧 SESSION_SECRET 无法解开新密文（明确报错而不是假装可用）
    process.env.SESSION_SECRET = SECRET_A;
    await restartApp();
    adminCookie = (await login('admin', ADMIN_PASSWORD)).cookie;
    const storeBackA = await import('../server/modelConfig/store');
    expect(storeBackA.getPublicModelConfig().apiKeyStoredState).toBe('decrypt_failed');
    expect(storeBackA.getPublicModelConfig().apiKeySource).toBe('none');
    const probeBackA = await api('/api/admin/model-config/probe', {
      method: 'POST',
      cookie: adminCookie,
      body: { draft: { model: 'deepseek-chat' } }
    });
    expect(probeBackA.json.probe.code).toBe('API_KEY_DECRYPT_FAILED');

    // 回到新 SESSION_SECRET 即恢复可用
    process.env.SESSION_SECRET = SECRET_B;
    await restartApp();
    const storeBackB = await import('../server/modelConfig/store');
    expect(storeBackB.getPublicModelConfig().apiKeyStoredState).toBe('ok');
    expect(storeBackB.getEffectiveLLMConfig().apiKey).toBe(storedKey);

    // SESSION_SECRET 缺失：保存新密钥返回稳定错误码 SESSION_SECRET_MISSING，不改动原密文
    delete process.env.SESSION_SECRET;
    await restartApp();
    const fileBeforeMissing = fs.readFileSync(modelConfigFilePath(), 'utf8');
    const versionBeforeMissing = JSON.parse(fileBeforeMissing).version;
    const storeMissing = await import('../server/modelConfig/store');
    expect(storeMissing.getPublicModelConfig().apiKeyStoredState).toBe('secret_missing');
    expect(storeMissing.getPublicModelConfig().apiKeySource).toBe('none');

    adminCookie = (await login('admin', ADMIN_PASSWORD)).cookie;
    const newKey = 'sk-p04-never-saved-0001';
    const saveMissing = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { apiKey: newKey }
    });
    expect(saveMissing.status).toBe(400);
    expect(saveMissing.json.code).toBe('SESSION_SECRET_MISSING');
    expect(saveMissing.json.message).toContain('SESSION_SECRET');
    expect(saveMissing.text).not.toContain(newKey);
    expect(fs.readFileSync(modelConfigFilePath(), 'utf8')).toBe(fileBeforeMissing);
    expect(JSON.parse(fs.readFileSync(modelConfigFilePath(), 'utf8')).version).toBe(versionBeforeMissing);

    const probeMissing = await api('/api/admin/model-config/probe', {
      method: 'POST',
      cookie: adminCookie,
      body: { draft: { model: 'deepseek-chat' } }
    });
    expect(probeMissing.status).toBe(200);
    expect(probeMissing.json.probe.ok).toBe(false);
    expect(probeMissing.json.probe.code).toBe('SESSION_SECRET_MISSING');
    expect(probeMissing.json.probe.message).toContain('SESSION_SECRET_MISSING');
    expect(probeMissing.text).not.toContain(storedKey);
    expect(probeMissing.text).not.toContain(cipherB);

    // 清理：恢复 SECRET_B + 环境变量兜底，清除后台密文，再切回 SECRET_A 作为后续用例基线
    process.env.DEEPSEEK_API_KEY = ENV_KEY;
    process.env.SESSION_SECRET = SECRET_B;
    await restartApp();
    adminCookie = (await login('admin', ADMIN_PASSWORD)).cookie;
    const cleared = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { clearApiKey: true }
    });
    expect(cleared.status).toBe(200);
    expect(cleared.json.config.apiKeySource).toBe('env');
    expect(cleared.json.config.apiKeyStoredState).toBe('none');
    expect(readStoredConfig().apiKeyEncrypted).toBeNull();

    process.env.SESSION_SECRET = SECRET_A;
    await restartApp();
    adminCookie = (await login('admin', ADMIN_PASSWORD)).cookie;
    teacherCookie = (await login('p04-teacher', '123456')).cookie;
    dev2Cookie = (await login('p04-dev2', 'dev2pass123')).cookie;
    expect((await import('../server/modelConfig/store')).getEffectiveLLMConfig().apiKey).toBe(ENV_KEY);
  });

  it('连通性探查使用草稿密钥时不落盘、不改配置、不写审计内容', async () => {
    const storedKey = 'sk-p04-stored-0000000001';
    const draftKey = 'sk-p04-draft-000000000002';
    const saved = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { apiKey: storedKey }
    });
    expect(saved.status).toBe(200);
    const configBytesBefore = fs.readFileSync(modelConfigFilePath(), 'utf8');
    const filesBefore = listRelativeFiles(dataDir);
    const auditPath = path.join(dataDir, 'model-config-audit.json');
    const auditBytesBefore = fs.existsSync(auditPath) ? fs.readFileSync(auditPath, 'utf8') : '';

    const calls = await stubProviderFetch();
    const probe = await api('/api/admin/model-config/probe', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        draft: { model: 'deepseek-chat', baseUrl: 'https://probe-draft.example/v1', apiKey: draftKey }
      }
    });
    expect(probe.status).toBe(200);
    expect(probe.json.probe.ok).toBe(true);
    expect(calls[0].url).toBe('https://probe-draft.example/v1/chat/completions');
    expect(calls[0].auth).toBe(`Bearer ${draftKey}`);
    expect(probe.text).not.toContain(draftKey);
    expect(probe.text).not.toContain(storedKey);

    // 配置文件逐字节未变；除审计文件追加外没有新增或改动文件
    expect(fs.readFileSync(modelConfigFilePath(), 'utf8')).toBe(configBytesBefore);
    expect(listRelativeFiles(dataDir)).toEqual(filesBefore);
    const auditBytesAfter = fs.readFileSync(auditPath, 'utf8');
    const entriesBefore = auditBytesBefore ? JSON.parse(auditBytesBefore) : [];
    const entriesAfter = JSON.parse(auditBytesAfter);
    expect(entriesAfter.length).toBe(entriesBefore.length + 1);
    // 追加的探查记录不改动旧审计内容，也不包含草稿密钥/已保存密钥/密文
    expect(entriesAfter.slice(0, entriesBefore.length)).toEqual(entriesBefore);
    const appended = JSON.stringify(entriesAfter[entriesAfter.length - 1]);
    expect(appended.length).toBeGreaterThan(0);
    expect(appended).not.toContain(draftKey);
    expect(appended).not.toContain(storedKey);
    expect(appended).not.toContain('apiKeyEncrypted');
    expect(readAllFilesText(dataDir)).not.toContain(draftKey);
    expect(readAllFilesText(dataDir)).not.toContain(storedKey);

    // 草稿密钥没有被保存，后台仍使用已保存的密钥
    const after = await api('/api/admin/model-config', { cookie: adminCookie });
    expect(after.json.config.apiKeySource).toBe('store');
    expect(after.json.config.apiKeyStoredState).toBe('ok');
    expect((await import('../server/modelConfig/store')).getEffectiveLLMConfig().apiKey).toBe(storedKey);

    // 清理后台密钥，避免影响后续用例
    const cleared = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { clearApiKey: true }
    });
    expect(cleared.status).toBe(200);
  });

  it('开发者权限撤销后不能继续读取、修改或探查模型配置', async () => {
    const freshDevLogin = await login('p04-dev2', 'dev2pass123');
    expect(freshDevLogin.status).toBe(200);
    dev2Cookie = freshDevLogin.cookie;

    // 撤销前：开发者可读、可改、可探查
    const before = await api('/api/admin/model-config', { cookie: dev2Cookie });
    expect(before.status).toBe(200);
    const changed = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: dev2Cookie,
      body: { model: 'deepseek-reasoner' }
    });
    expect(changed.status).toBe(200);
    const versionAfterDevSave = changed.json.config.version;
    const calls = await stubProviderFetch();
    const devProbe = await api('/api/admin/model-config/probe', {
      method: 'POST',
      cookie: dev2Cookie,
      body: { draft: { model: 'deepseek-chat', baseUrl: 'https://probe-dev.example/v1' } }
    });
    expect(devProbe.status).toBe(200);
    expect(devProbe.json.probe.ok).toBe(true);
    // 探查会先发 1 次连通性探测，再对 low/high/max/medium 四档各做一次行为探查，并读取一次 /models 元数据
    expect(calls.filter((c) => c.url.endsWith('/chat/completions')).length).toBe(5);
    expect(calls.filter((c) => c.url.endsWith('/models')).length).toBe(1);
    vi.unstubAllGlobals();

    // 开发者被降级为教师
    const demoted = await api(`/api/admin/users/${dev2Id}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { role: 'teacher' }
    });
    expect(demoted.status).toBe(200);
    expect(demoted.json.user.role).toBe('teacher');

    // 旧 Cookie 立即失效，不能继续读取、修改、探查或看审计
    const oldGet = await api('/api/admin/model-config', { cookie: dev2Cookie });
    expect(oldGet.status).toBe(401);
    const oldPut = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: dev2Cookie,
      body: { model: 'deepseek-chat' }
    });
    expect(oldPut.status).toBe(401);
    const oldProbe = await api('/api/admin/model-config/probe', {
      method: 'POST',
      cookie: dev2Cookie,
      body: { draft: { model: 'deepseek-chat', baseUrl: 'https://probe-dev2.example/v1' } }
    });
    expect(oldProbe.status).toBe(401);
    const oldAudit = await api('/api/admin/model-config/audit', { cookie: dev2Cookie });
    expect(oldAudit.status).toBe(401);
    const configAfterDenied = await api('/api/admin/model-config', { cookie: adminCookie });
    expect(configAfterDenied.json.config.version).toBe(versionAfterDevSave);
    expect(configAfterDenied.json.config.model).toBe('deepseek-reasoner');

    // 重新登录后身份是教师：全部接口 403
    const relogin = await login('p04-dev2', 'dev2pass123');
    expect(relogin.status).toBe(200);
    expect(relogin.json.user.role).toBe('teacher');
    const teacherGet = await api('/api/admin/model-config', { cookie: relogin.cookie });
    expect(teacherGet.status).toBe(403);
    expect(teacherGet.json.code).toBe('FORBIDDEN');
    const teacherPut = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: relogin.cookie,
      body: { model: 'deepseek-chat' }
    });
    expect(teacherPut.status).toBe(403);
    const teacherProbe = await api('/api/admin/model-config/probe', {
      method: 'POST',
      cookie: relogin.cookie,
      body: { draft: { model: 'deepseek-chat' } }
    });
    expect(teacherProbe.status).toBe(403);
    const teacherAudit = await api('/api/admin/model-config/audit', { cookie: relogin.cookie });
    expect(teacherAudit.status).toBe(403);
    const configAfterTeacher = await api('/api/admin/model-config', { cookie: adminCookie });
    expect(configAfterTeacher.json.config.version).toBe(versionAfterDevSave);
    expect(configAfterTeacher.json.config.model).toBe('deepseek-reasoner');

    // 重新提升为开发者后才能再次访问
    const promoted = await api(`/api/admin/users/${dev2Id}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { role: 'developer' }
    });
    expect(promoted.status).toBe(200);
    const devAgain = await login('p04-dev2', 'dev2pass123');
    expect(devAgain.json.user.role).toBe('developer');
    expect((await api('/api/admin/model-config', { cookie: devAgain.cookie })).status).toBe(200);

    // 停用开发者账号：旧 Cookie 立即被拒绝
    const disabled = await api(`/api/admin/users/${dev2Id}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { disabled: true }
    });
    expect(disabled.status).toBe(200);
    const disabledGet = await api('/api/admin/model-config', { cookie: devAgain.cookie });
    expect(disabledGet.status).toBe(401);
    expect(disabledGet.json.code).toBe('ACCOUNT_DISABLED');
    const disabledPut = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: devAgain.cookie,
      body: { model: 'deepseek-chat' }
    });
    expect(disabledPut.status).toBe(401);
    const disabledLogin = await login('p04-dev2', 'dev2pass123');
    expect(disabledLogin.status).toBe(403);
    expect(disabledLogin.json.code).toBe('ACCOUNT_DISABLED');
  });

  it('教师反馈的补充说明与开发者备注不会保存或回传密钥明文', async () => {
    const leakedKey = 'sk-p04-feedback-leak-0001';
    const leakedBearer = 'Bearer p04feedbacktoken0001';
    const submitted = await api('/api/feedback', {
      method: 'POST',
      cookie: teacherCookie,
      body: {
        scope: 'message',
        rating: 'down',
        extraText: `模型报错 ${leakedKey}`,
        comment: `接口返回 ${leakedKey}，请管理员查看 ${leakedBearer}`
      }
    });
    expect(submitted.status).toBe(200);
    expect(submitted.text).not.toContain(leakedKey);
    expect(submitted.text).not.toContain(leakedBearer);
    const feedbackId = submitted.json.feedback.id;
    expect(typeof feedbackId).toBe('string');

    const mine = await api('/api/feedback/mine', { cookie: teacherCookie });
    expect(mine.status).toBe(200);
    expect(mine.text).not.toContain(leakedKey);
    expect(mine.text).not.toContain(leakedBearer);

    const patched = await api(`/api/admin/feedback/${feedbackId}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { status: 'reviewing', note: `备注 ${leakedKey} ${leakedBearer}` }
    });
    expect(patched.status).toBe(200);
    expect(patched.text).not.toContain(leakedKey);
    expect(patched.text).not.toContain(leakedBearer);

    const adminList = await api('/api/admin/feedback', { cookie: adminCookie });
    expect(adminList.status).toBe(200);
    expect(adminList.text).not.toContain(leakedKey);
    expect(adminList.text).not.toContain(leakedBearer);

    const workspaceText = readAllFilesText(dataDir);
    expect(workspaceText).not.toContain(leakedKey);
    expect(workspaceText).not.toContain(leakedBearer);
  });

  it('模型服务返回 5xx 时不透传供应商原始报错正文（防止回显密钥片段）', async () => {
    const { callChatCompletions } = await import('../shared/agent/orchestrator');
    const providerBody = 'invalid api key provided: sk-p04-provider-echo-0001';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(providerBody, { status: 500 }))
    );
    const config = {
      baseUrl: 'https://provider-echo.example/v1',
      model: 'deepseek-chat',
      apiKey: 'sk-p04-provider-echo-0001',
      temperature: 0.3,
      printerBedMm: 200
    };
    let caught: unknown = null;
    try {
      await callChatCompletions(config, [{ role: 'user', content: 'ping' }], 16);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    expect(message).toContain('HTTP 500');
    expect(message).not.toContain('sk-p04-provider-echo-0001');
    expect(message).not.toContain('invalid api key provided');
  });

  it('模型配置页提供解密失败稳定提示与清除入口；构建配置与客户端不写入密钥', () => {
    const root = process.cwd();
    const panel = fs.readFileSync(path.join(root, 'web/src/components/admin/ModelConfigPanel.tsx'), 'utf8');
    expect(panel).toContain('apiKeyStoredState');
    expect(panel).toContain('API_KEY_DECRYPT_FAILED');
    expect(panel).toContain('SESSION_SECRET_MISSING');
    expect(panel).toContain('clearApiKey');

    const client = fs.readFileSync(path.join(root, 'web/src/lib/modelConfigClient.ts'), 'utf8');
    expect(client).not.toContain('localStorage.setItem');

    const vite = fs.readFileSync(path.join(root, 'vite.config.ts'), 'utf8');
    expect(vite).not.toContain('DEEPSEEK_API_KEY');
    expect(vite).not.toContain('SESSION_SECRET');
    expect(vite).not.toContain('process.env');
  });
});
