import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import http from 'node:http';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { closeServerSafely, removeDirSafely, restoreEnv, snapshotEnv, SERVER_TEST_ENV_KEYS } from './helpers/testEnv';
import { completionPayload, observationModelJson } from './helpers/mockModel';
import type { AssistantPlanStep, AssistantRun } from '../shared/assistant/types';

const execFileAsync = promisify(execFile);
const realFetch = globalThis.fetch.bind(globalThis);
const envSnapshot = snapshotEnv([...SERVER_TEST_ENV_KEYS, 'CSP_ENABLED']);

let server: Server;
let baseUrl = '';
let dataDir = '';
let adminCookie = '';
let wsTeacher = { cookie: '', id: '' };
let logoutTeacher = { cookie: '', id: '' };
let limitTeacher = { cookie: '', id: '' };
let assistantTeacher = { cookie: '', id: '' };
let runStore: typeof import('../server/assistant/runStore');
let runManager: typeof import('../server/assistant/runManager');
let workspaceStore: typeof import('../server/workspace/store');
let tombstones: typeof import('../server/privacy/tombstones');
let kbAdminStore: typeof import('../server/kb/adminStore');
let modelConfigStore: typeof import('../server/modelConfig/store');

interface ApiResult {
  status: number;
  json: any;
  text: string;
  cookie: string;
  headers: Headers;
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
  return { status: res.status, json, text, cookie: (setCookies[0] ?? '').split(';')[0], headers: res.headers };
}

async function login(username: string, password: string, headers: Record<string, string> = {}): Promise<ApiResult> {
  return api('/api/auth/login', { method: 'POST', body: { username, password }, headers });
}

/**
 * 用原生 http 发请求，便于精确控制 Host / Origin 头（模拟 Vite 代理 changeOrigin 改写 Host 的开发场景）。
 * 账号使用不存在的用户名，避免占用其他用例的登录失败计数。
 */
async function rawLogin(headers: Record<string, string>): Promise<{ status: number; json: any; text: string }> {
  const port = Number(new URL(baseUrl).port);
  const body = JSON.stringify({ username: 'sec-csrf-dev-probe', password: 'wrong-password' });
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: '/api/auth/login',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(body)),
          ...headers
        }
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          text += chunk;
        });
        res.on('end', () => {
          let json: any = null;
          try {
            json = JSON.parse(text);
          } catch {
            // 非 JSON 响应
          }
          resolve({ status: res.statusCode ?? 0, json, text });
        });
      }
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function createTeacher(username: string, displayName: string): Promise<{ cookie: string; id: string }> {
  const created = await api('/api/admin/users', {
    method: 'POST',
    cookie: adminCookie,
    body: { username, displayName, role: 'teacher', password: '123456' }
  });
  expect(created.status).toBe(201);
  const logged = await login(username, '123456');
  expect(logged.status).toBe(200);
  return { cookie: logged.cookie, id: created.json.user.id as string };
}

function nextRunId(): string {
  return `run_${randomBytes(6).toString('hex')}`;
}

const RUN_STEP: AssistantPlanStep = {
  id: 's1',
  tool: 'analyzeObservation',
  args: {
    childAlias: '安全测试孩子',
    ageGroup: '4-5',
    playZone: '建构区',
    rawText: '孩子在建构区独自搭积木十分钟，同伴靠近时护住积木。'
  },
  dependsOn: [],
  critical: true,
  reason: '观察测试'
};

async function createPlannedRun(userId: string, step: AssistantPlanStep = RUN_STEP): Promise<AssistantRun> {
  const runId = nextRunId();
  const now = new Date().toISOString();
  const run: AssistantRun = {
    runId,
    userId,
    status: 'planned',
    plan: {
      schemaVersion: 'assistant-plan-v1',
      intent: 'multi-step',
      steps: [step],
      missing: [],
      reply: ''
    },
    steps: [
      {
        stepId: step.id,
        status: 'pending',
        idempotencyKey: `step:${runId}:${step.id}`,
        attempts: 0
      }
    ],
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

function runFilePath(userId: string, runId: string): string {
  return path.join(dataDir, 'runs', userId, `${runId}.json`);
}

function makePdfBomb(): Buffer {
  // 20MB 重复内容经 deflate 压缩后只有十几 KB，解压膨胀远超 16MB 单流上限
  const raw = Buffer.alloc(20 * 1024 * 1024, 0x41);
  const deflated = zlib.deflateSync(raw);
  const head = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length ' + deflated.length + ' /Filter /FlateDecode >>\nstream\n', 'latin1');
  const tail = Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1');
  return Buffer.concat([head, deflated, tail]);
}

function makeDocxBomb(opts: { declaredUncompressed?: number; entryCount?: number } = {}): Buffer {
  const declaredUncompressed = opts.declaredUncompressed ?? 70 * 1024 * 1024;
  const entryCount = opts.entryCount ?? 1;
  const name = Buffer.from('word/document.xml');
  const payload = Buffer.alloc(64, 0x41);
  const pieces: Buffer[] = [];

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(payload.length, 18);
  local.writeUInt32LE(declaredUncompressed, 22);
  local.writeUInt16LE(name.length, 26);
  local.writeUInt16LE(0, 28);
  pieces.push(local, name, payload);

  const centralOffset = local.length + name.length + payload.length;
  const centralEntries: Buffer[] = [];
  for (let i = 0; i < entryCount; i += 1) {
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt32LE(payload.length, 20);
    c.writeUInt32LE(declaredUncompressed, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(0, 42);
    centralEntries.push(c, name);
  }
  const central = Buffer.concat(centralEntries);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entryCount, 8);
  eocd.writeUInt16LE(entryCount, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(centralOffset, 16);
  pieces.push(central, eocd);
  return Buffer.concat(pieces);
}

describe('上线安全包（访问控制 / 稳定性 / 工程基线）', () => {
  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-security-'));
    process.env.TRZP_DATA_DIR = dataDir;
    process.env.SESSION_SECRET = 's'.repeat(40);
    process.env.DEEPSEEK_API_KEY = 'server-key';
    process.env.LLM_BASE_URL = 'https://server.example/v1';
    process.env.LLM_MODEL = 'deepseek-chat';
    process.env.ADMIN_INIT_PASSWORD = 'admin123456';
    process.env.NODE_ENV = 'test';
    delete process.env.COOKIE_SECURE;
    delete process.env.TRUST_PROXY;
    delete process.env.CSP_ENABLED;

    vi.resetModules();
    const { createApp } = await import('../server/app');
    runStore = await import('../server/assistant/runStore');
    runManager = await import('../server/assistant/runManager');
    workspaceStore = await import('../server/workspace/store');
    tombstones = await import('../server/privacy/tombstones');
    kbAdminStore = await import('../server/kb/adminStore');
    modelConfigStore = await import('../server/modelConfig/store');

    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const admin = await login('admin', 'admin123456');
    expect(admin.status).toBe(200);
    adminCookie = admin.cookie;
    wsTeacher = await createTeacher('sec-ws', '工作区老师');
    logoutTeacher = await createTeacher('sec-logout', '登出老师');
    limitTeacher = await createTeacher('sec-limit', '改密限流老师');
    assistantTeacher = await createTeacher('sec-assistant', '助手老师');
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

  /* ------------------------------ 1. 访问控制 ------------------------------ */

  it('工作区写接口旁路：PUT memories/feedbacks 与 import memories/feedbacks 均 403', async () => {
    const ws = await api('/api/workspace', { cookie: wsTeacher.cookie });
    expect(ws.status).toBe(200);
    const version = ws.json.workspace.version;
    for (const collection of ['memories', 'feedbacks']) {
      const put = await api(`/api/workspace/${collection}`, {
        method: 'PUT',
        cookie: wsTeacher.cookie,
        body: { items: [{ id: 'x1', content: '伪造写入' }], version }
      });
      expect(put.status).toBe(403);
      expect(put.json.code).toBe('CLIENT_WRITE_FORBIDDEN');
    }
    const impMem = await api('/api/workspace/import', {
      method: 'POST',
      cookie: wsTeacher.cookie,
      body: { memories: [{ id: 'm-evil' }] }
    });
    expect(impMem.status).toBe(403);
    expect(impMem.json.code).toBe('CLIENT_WRITE_FORBIDDEN');
    const impFb = await api('/api/workspace/import', {
      method: 'POST',
      cookie: wsTeacher.cookie,
      body: { feedbacks: [{ id: 'f-evil' }] }
    });
    expect(impFb.status).toBe(403);
    expect(impFb.json.code).toBe('CLIENT_WRITE_FORBIDDEN');
    // 正常可写集合仍可导入
    const ok = await api('/api/workspace/import', {
      method: 'POST',
      cookie: wsTeacher.cookie,
      body: { sessions: [{ id: 's-ok', title: '正常导入' }] }
    });
    expect(ok.status).toBe(200);
    expect(ok.json.imported.sessions).toBe(1);
  });

  it('CSRF 来源校验：Origin 不一致 403，Sec-Fetch-Site cross-site 403，无来源与同源放行', async () => {
    const badOrigin = await login('sec-logout', 'wrong-password', { Origin: 'https://evil.example' });
    expect(badOrigin.status).toBe(403);
    expect(badOrigin.json.code).toBe('CSRF_ORIGIN_MISMATCH');

    const crossSite = await login('sec-logout', 'wrong-password', { 'Sec-Fetch-Site': 'cross-site' });
    expect(crossSite.status).toBe(403);
    expect(crossSite.json.code).toBe('CSRF_CROSS_SITE');

    const sameOrigin = await login('sec-logout', 'wrong-password', { Origin: baseUrl });
    expect(sameOrigin.status).toBe(401);
    expect(sameOrigin.json.code).toBe('INVALID_CREDENTIALS');

    const noOrigin = await login('sec-logout', 'wrong-password');
    expect(noOrigin.status).toBe(401);
    expect(noOrigin.json.code).toBe('INVALID_CREDENTIALS');
  });

  it('CSRF 开发模式：Vite 代理改写 Host 后，5173 来源 + 回环 Host 放行；公网 Host 仍 403；production 行为不变', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'development';

      // 复现 npm run dev：浏览器访问 5173，Vite 代理 changeOrigin 把 Host 改成 localhost:3001，Origin 仍是 5173
      const devOk = await rawLogin({ Host: 'localhost:3001', Origin: 'http://localhost:5173' });
      expect(devOk.status).toBe(401);
      expect(devOk.json.code).toBe('INVALID_CREDENTIALS');

      const devOkIp = await rawLogin({ Host: '127.0.0.1:3001', Origin: 'http://127.0.0.1:5173' });
      expect(devOkIp.status).toBe(401);
      expect(devOkIp.json.code).toBe('INVALID_CREDENTIALS');

      const devOkV6 = await rawLogin({ Host: '[::1]:3001', Origin: 'http://localhost:5173' });
      expect(devOkV6.status).toBe(401);
      expect(devOkV6.json.code).toBe('INVALID_CREDENTIALS');

      // Host 是公网地址时，别的站点来源仍然 403
      const publicHostOtherSite = await rawLogin({ Host: 'app.example.com', Origin: 'https://evil.example' });
      expect(publicHostOtherSite.status).toBe(403);
      expect(publicHostOtherSite.json.code).toBe('CSRF_ORIGIN_MISMATCH');

      // 开发来源名单只在 Host 为回环地址时放行
      const publicHostDevOrigin = await rawLogin({ Host: 'app.example.com', Origin: 'http://localhost:5173' });
      expect(publicHostDevOrigin.status).toBe(403);
      expect(publicHostDevOrigin.json.code).toBe('CSRF_ORIGIN_MISMATCH');

      // production：同一对请求头仍然 403
      process.env.NODE_ENV = 'production';
      const prod = await rawLogin({ Host: 'localhost:3001', Origin: 'http://localhost:5173' });
      expect(prod.status).toBe(403);
      expect(prod.json.code).toBe('CSRF_ORIGIN_MISMATCH');

      const prodEvil = await rawLogin({ Host: 'localhost:3001', Origin: 'https://evil.example' });
      expect(prodEvil.status).toBe(403);
      expect(prodEvil.json.code).toBe('CSRF_ORIGIN_MISMATCH');
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }
  });

  it('登出吊销：登出后旧 Cookie 401；同账号再次登录使此前所有设备 Cookie 失效；改密失败限流', async () => {
    const loginA = await login('sec-logout', '123456');
    expect(loginA.status).toBe(200);
    const cookieA = loginA.cookie;
    expect((await api('/api/auth/me', { cookie: cookieA })).status).toBe(200);

    const loginB = await login('sec-logout', '123456');
    expect(loginB.status).toBe(200);
    const cookieB = loginB.cookie;
    expect((await api('/api/auth/me', { cookie: cookieA })).status).toBe(401);
    expect((await api('/api/auth/me', { cookie: cookieB })).status).toBe(200);

    const out = await api('/api/auth/logout', { method: 'POST', cookie: cookieB, body: {} });
    expect(out.status).toBe(200);
    expect((await api('/api/auth/me', { cookie: cookieB })).status).toBe(401);
    logoutTeacher.cookie = cookieB;

    // 改密接口失败限流：同一账号原密码错 5 次后锁定 423
    for (let i = 0; i < 5; i += 1) {
      const wrong = await api('/api/auth/change-password', {
        method: 'POST',
        cookie: limitTeacher.cookie,
        body: { oldPassword: `wrong-${i}`, newPassword: 'newpass1' }
      });
      expect(wrong.status).toBe(400);
      expect(wrong.json.code).toBe('WRONG_PASSWORD');
    }
    const locked = await api('/api/auth/change-password', {
      method: 'POST',
      cookie: limitTeacher.cookie,
      body: { oldPassword: '123456', newPassword: 'newpass1' }
    });
    expect(locked.status).toBe(423);
    expect(locked.json.code).toBe('ACCOUNT_LOCKED');
  });

  it('模型配置：内网与云元数据地址在任何环境都拒绝；回环地址在 production 拒绝', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const alwaysForbidden = [
      'http://10.0.0.5/v1',
      'http://172.16.0.1/v1',
      'http://192.168.1.10/v1',
      'http://169.254.169.254/latest/meta-data',
      'http://100.100.100.200/latest/meta-data',
      'http://[fc00::1]/v1',
      'http://[fe80::1]/v1',
      'http://[::ffff:127.0.0.1]/v1',
      'http://[::ffff:100.100.100.200]/v1',
      'http://metadata.google.internal/v1'
    ];
    const loopbackForbidden = ['http://127.0.0.1:3001/v1', 'http://localhost:3001/v1', 'http://[::1]:3001/v1'];
    const fetchSpy = vi.fn(async () => {
      throw new Error('SHOULD_NOT_CALL_FETCH');
    });
    vi.stubGlobal('fetch', fetchSpy);

    try {
      for (const baseUrlValue of alwaysForbidden) {
        const saved = await api('/api/admin/model-config', {
          method: 'PUT',
          cookie: adminCookie,
          body: { baseUrl: baseUrlValue }
        });
        expect(saved.status, baseUrlValue).toBe(400);
        expect(saved.json.code, baseUrlValue).toBe('BASE_URL_FORBIDDEN');
      }

      // production：回环地址与内网、元数据一样一律拒绝
      process.env.NODE_ENV = 'production';
      for (const baseUrlValue of loopbackForbidden) {
        const saved = await api('/api/admin/model-config', {
          method: 'PUT',
          cookie: adminCookie,
          body: { baseUrl: baseUrlValue }
        });
        expect(saved.status, baseUrlValue).toBe(400);
        expect(saved.json.code, baseUrlValue).toBe('BASE_URL_FORBIDDEN');
      }

      for (const baseUrlValue of [
        'http://127.0.0.1:3001/v1',
        'http://169.254.169.254/v1',
        'http://100.100.100.200/latest/meta-data',
        'http://[::1]/v1'
      ]) {
        const probe = await api('/api/admin/model-config/probe', {
          method: 'POST',
          cookie: adminCookie,
          body: { draft: { baseUrl: baseUrlValue, model: 'deepseek-chat' } }
        });
        expect(probe.status, baseUrlValue).toBe(400);
        expect(probe.json.code, baseUrlValue).toBe('BASE_URL_FORBIDDEN');
      }
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      vi.unstubAllGlobals();
    }

    // 正常公网地址仍允许保存
    const ok = await api('/api/admin/model-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: { baseUrl: 'https://api.new-provider.example/v1/' }
    });
    expect(ok.status).toBe(200);
    expect(ok.json.config.baseUrl).toBe('https://api.new-provider.example/v1');
  });

  it('模型配置：非 production 允许 http 回环地址（本机模型），内网与元数据仍拒；production 仍拒回环', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'development';

      // 保存：本机 Ollama / LM Studio / 转发服务可以配置
      for (const baseUrlValue of ['http://127.0.0.1:11434/v1', 'http://localhost:1234/v1', 'http://[::1]:1234/v1']) {
        const saved = await api('/api/admin/model-config', {
          method: 'PUT',
          cookie: adminCookie,
          body: { baseUrl: baseUrlValue }
        });
        expect(saved.status, baseUrlValue).toBe(200);
        expect(saved.json.config.baseUrl, baseUrlValue).toBe(baseUrlValue);
      }

      // 探查走同一个判断：不再被 400 拦下，真实发起探测请求
      const probeFetch = vi.fn(async (_input: unknown, _init?: unknown) => completionPayload('1'));
      vi.stubGlobal('fetch', probeFetch);
      const probe = await api('/api/admin/model-config/probe', {
        method: 'POST',
        cookie: adminCookie,
        body: { draft: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'deepseek-chat' } }
      });
      expect(probe.status).toBe(200);
      expect(probe.json.probe.ok).toBe(true);
      expect(probeFetch).toHaveBeenCalled();
      expect(String(probeFetch.mock.calls[0][0])).toBe('http://127.0.0.1:11434/v1/chat/completions');
      vi.unstubAllGlobals();

      // 内网网段与云元数据地址在任何环境都继续拒绝（保存与探查同一判断）
      const neverFetch = vi.fn(async () => {
        throw new Error('SHOULD_NOT_CALL_FETCH');
      });
      vi.stubGlobal('fetch', neverFetch);
      for (const baseUrlValue of ['http://192.168.1.10:8080/v1', 'http://169.254.169.254']) {
        const saved = await api('/api/admin/model-config', {
          method: 'PUT',
          cookie: adminCookie,
          body: { baseUrl: baseUrlValue }
        });
        expect(saved.status, baseUrlValue).toBe(400);
        expect(saved.json.code, baseUrlValue).toBe('BASE_URL_FORBIDDEN');

        const probeRejected = await api('/api/admin/model-config/probe', {
          method: 'POST',
          cookie: adminCookie,
          body: { draft: { baseUrl: baseUrlValue, model: 'deepseek-chat' } }
        });
        expect(probeRejected.status, baseUrlValue).toBe(400);
        expect(probeRejected.json.code, baseUrlValue).toBe('BASE_URL_FORBIDDEN');
      }
      expect(neverFetch).not.toHaveBeenCalled();
      vi.unstubAllGlobals();

      // 只放行 http 回环：https 回环仍拒绝
      const httpsLoopback = await api('/api/admin/model-config', {
        method: 'PUT',
        cookie: adminCookie,
        body: { baseUrl: 'https://127.0.0.1:11434/v1' }
      });
      expect(httpsLoopback.status).toBe(400);
      expect(httpsLoopback.json.code).toBe('BASE_URL_FORBIDDEN');

      // production：回环地址仍然被拒
      process.env.NODE_ENV = 'production';
      const prodSave = await api('/api/admin/model-config', {
        method: 'PUT',
        cookie: adminCookie,
        body: { baseUrl: 'http://127.0.0.1:11434/v1' }
      });
      expect(prodSave.status).toBe(400);
      expect(prodSave.json.code).toBe('BASE_URL_FORBIDDEN');

      const prodProbe = await api('/api/admin/model-config/probe', {
        method: 'POST',
        cookie: adminCookie,
        body: { draft: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'deepseek-chat' } }
      });
      expect(prodProbe.status).toBe(400);
      expect(prodProbe.json.code).toBe('BASE_URL_FORBIDDEN');
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      vi.unstubAllGlobals();
      // 复位为公网地址，避免影响后续用例的模型调用
      await api('/api/admin/model-config', {
        method: 'PUT',
        cookie: adminCookie,
        body: { baseUrl: 'https://api.new-provider.example/v1' }
      });
    }
  });

  it('模型接口地址白名单：100.64.0.0/10（阿里云元数据 100.100.100.200）在开发与生产都拒绝，边界值正确', () => {
    const dev = { NODE_ENV: 'development' } as NodeJS.ProcessEnv;
    const prod = { NODE_ENV: 'production' } as NodeJS.ProcessEnv;
    for (const env of [dev, prod]) {
      expect(modelConfigStore.isForbiddenModelBaseUrlHost('100.100.100.200', { protocol: 'http:', env })).toBe(true);
      expect(modelConfigStore.isForbiddenModelBaseUrlHost('100.100.100.200', { protocol: 'https:', env })).toBe(true);
      expect(modelConfigStore.isForbiddenModelBaseUrlHost('100.100.100.200', { env })).toBe(true);
      // 网段边界：100.64.0.0 – 100.127.255.255 属于 100.64.0.0/10
      expect(modelConfigStore.isForbiddenModelBaseUrlHost('100.64.0.0', { env })).toBe(true);
      expect(modelConfigStore.isForbiddenModelBaseUrlHost('100.127.255.255', { env })).toBe(true);
      expect(modelConfigStore.isForbiddenModelBaseUrlHost('100.128.0.1', { env })).toBe(false);
      expect(modelConfigStore.isForbiddenModelBaseUrlHost('100.63.255.255', { env })).toBe(false);
      // IPv4-mapped IPv6 同样按 IPv4 规则判断
      expect(modelConfigStore.isForbiddenModelBaseUrlHost('::ffff:100.100.100.200', { env })).toBe(true);
    }
  });

  it('模型配置：旧 SHA-256 密文加载后自动用 HKDF 新密钥迁移重新加密并写审计', async () => {
    const migrationDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-sec-mig-'));
    const prevDataDir = process.env.TRZP_DATA_DIR;
    const prevSecret = process.env.SESSION_SECRET;
    const secret = 'm'.repeat(40);
    const plainKey = 'sk-legacy-migration-1234567890';
    try {
      process.env.TRZP_DATA_DIR = migrationDir;
      process.env.SESSION_SECRET = secret;
      modelConfigStore.resetModelConfigForTests();

      const legacyKey = createHash('sha256').update(`trzp-model-config:${secret}`).digest();
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', legacyKey, iv);
      const encrypted = Buffer.concat([cipher.update(plainKey, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      const legacyCiphertext = `v1:${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;

      const configPath = path.join(migrationDir, 'model-config.json');
      fs.writeFileSync(
        configPath,
        JSON.stringify(
          {
            version: 2,
            updatedAt: new Date().toISOString(),
            model: 'deepseek-chat',
            baseUrl: 'https://api.example/v1',
            temperature: 0.4,
            timeoutMs: 60000,
            maxTokens: 4096,
            thinkingLevel: 'low',
            contextLength: 64000,
            apiKeyEncrypted: legacyCiphertext
          },
          null,
          2
        ),
        'utf8'
      );

      const effective = modelConfigStore.getEffectiveLLMConfig();
      expect(effective.apiKey).toBe(plainKey);
      expect(modelConfigStore.getPublicModelConfig().apiKeySource).toBe('store');

      const storedAfter = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(storedAfter.apiKeyEncrypted).not.toBe(legacyCiphertext);
      expect(storedAfter.apiKeyEncrypted.startsWith('v1:')).toBe(true);
      expect(storedAfter.version).toBe(3);
      expect(storedAfter.apiKeyEncrypted).not.toContain(plainKey);

      const auditFile = path.join(migrationDir, 'model-config-audit.json');
      const audit = fs.readFileSync(auditFile, 'utf8');
      expect(audit).toContain('migrate');
      expect(audit).toContain('apiKey');
      expect(audit).not.toContain(plainKey);

      // 重启/重置后只按 HKDF 新密钥解密仍可读到明文（迁移后的密文有效）
      modelConfigStore.resetModelConfigForTests();
      expect(modelConfigStore.getEffectiveLLMConfig().apiKey).toBe(plainKey);
    } finally {
      process.env.TRZP_DATA_DIR = prevDataDir;
      process.env.SESSION_SECRET = prevSecret;
      modelConfigStore.resetModelConfigForTests();
      removeDirSafely(migrationDir);
    }
  });

  it('上传解析：100 倍膨胀 PDF 和 docx 样本被拒；后缀与魔数不符被拒；条目过多被拒', async () => {
    const pdfBomb = makePdfBomb();
    await expect(kbAdminStore.parseUploadedBuffer('bomb.pdf', pdfBomb)).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });

    const docxBomb = makeDocxBomb({ declaredUncompressed: 70 * 1024 * 1024 });
    await expect(kbAdminStore.parseUploadedBuffer('bomb.docx', docxBomb)).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });

    const tooManyEntries = makeDocxBomb({ declaredUncompressed: 10, entryCount: 2001 });
    await expect(kbAdminStore.parseUploadedBuffer('many.docx', tooManyEntries)).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });

    await expect(kbAdminStore.parseUploadedBuffer('fake.pdf', Buffer.from('not a pdf'))).rejects.toMatchObject({
      code: 'UNSUPPORTED_FILE'
    });
    await expect(kbAdminStore.parseUploadedBuffer('fake.docx', Buffer.from('not a zip'))).rejects.toMatchObject({
      code: 'UNSUPPORTED_FILE'
    });
  });

  /* ------------------------------- 2. 稳定性 ------------------------------- */

  it('墓碑缓存：写入 1000 条墓碑后读取工作区不再逐条读盘', async () => {
    tombstones.resetTombstonesForTests();
    const ws = workspaceStore.getWorkspace(wsTeacher.id);
    const items = Array.from({ length: 30 }, (_, i) => ({ id: `cache-sess-${i}`, title: `会话 ${i}` }));
    workspaceStore.replaceCollection(wsTeacher.id, 'sessions', items, ws.version);

    const added = tombstones.addTombstones(
      Array.from({ length: 1000 }, (_, i) => ({
        kind: 'memory' as const,
        targetId: `tomb-mem-${i}`,
        ownerUserId: wsTeacher.id
      }))
    );
    expect(added).toBe(1000);

    const originalRead = fs.readFileSync.bind(fs);
    const readPaths: string[] = [];
    const spy = vi.spyOn(fs, 'readFileSync').mockImplementation(((file: any, ...args: any[]) => {
      readPaths.push(String(file));
      return (originalRead as any)(file, ...args);
    }) as typeof fs.readFileSync);
    try {
      workspaceStore.getWorkspace(wsTeacher.id);
      workspaceStore.getWorkspace(wsTeacher.id);
    } finally {
      spy.mockRestore();
    }
    expect(readPaths.filter((p) => p.includes('tombstones.json'))).toHaveLength(0);
    expect(readPaths.length).toBeLessThanOrEqual(2);
    expect(tombstones.isTombstoned('memory', 'tomb-mem-999', wsTeacher.id)).toBe(true);
  });

  it('助手计划：plan 事件不含 events 自引用；连续取消 20 次后 run 文件大小保持稳定', async () => {
    const run = await createPlannedRun(assistantTeacher.id);
    const first = await api(`/api/assistant/runs/${run.runId}/cancel`, {
      method: 'POST',
      cookie: assistantTeacher.cookie,
      body: {}
    });
    expect(first.status).toBe(200);
    expect(first.json.run.status).toBe('cancelled');
    const file = runFilePath(assistantTeacher.id, run.runId);
    const sizeAfterFirst = fs.statSync(file).size;
    const firstRunJson = JSON.parse(fs.readFileSync(file, 'utf8'));
    const planEvent = firstRunJson.events.find((e: any) => e.event === 'plan');
    expect(planEvent).toBeTruthy();
    expect(planEvent.data.events).toBeUndefined();

    for (let i = 0; i < 19; i += 1) {
      const again = await api(`/api/assistant/runs/${run.runId}/cancel`, {
        method: 'POST',
        cookie: assistantTeacher.cookie,
        body: {}
      });
      expect(again.status).toBe(200);
    }
    const sizeAfter20 = fs.statSync(file).size;
    expect(sizeAfter20).toBe(sizeAfterFirst);
    const afterJson = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(afterJson.events.every((e: any) => e.data?.events === undefined)).toBe(true);
  });

  it('助手任务：同一账号并发 /run 只有一个成功，另一个 409 ANOTHER_RUN_ACTIVE', async () => {
    const [runA, runB] = await Promise.all([
      createPlannedRun(assistantTeacher.id),
      createPlannedRun(assistantTeacher.id)
    ]);
    const modelCalls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: any, init?: any) => {
        const url = typeof input === 'string' ? input : input?.url ?? String(input);
        if (url.startsWith(baseUrl)) return realFetch(input, init);
        modelCalls.push(url);
        await new Promise((resolve) => setTimeout(resolve, 60));
        return completionPayload(JSON.stringify(observationModelJson()));
      })
    );
    const send = (runId: string, key: string) =>
      api('/api/assistant/run', {
        method: 'POST',
        cookie: assistantTeacher.cookie,
        headers: { Accept: 'text/event-stream' },
        body: { runId, idempotencyKey: key }
      });
    const [resA, resB] = await Promise.all([send(runA.runId, 'sec-key-a'), send(runB.runId, 'sec-key-b')]);
    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
    const failed = resA.status === 409 ? resA : resB;
    expect(failed.json.code).toBe('ANOTHER_RUN_ACTIVE');
  });

  it('助手任务：启动恢复超过最大次数（3 次）后标记失败并停止重跑', async () => {
    const run = await createPlannedRun(assistantTeacher.id);
    const stored = (await runStore.get(assistantTeacher.id, run.runId))!;
    stored.status = 'queued';
    stored.recoveryCount = 3;
    stored.lease = null;
    await runStore.save(stored);

    const summary = await runManager.recoverUnfinishedRuns();
    expect(summary.skipped).toContain(run.runId);
    expect(summary.recovered).not.toContain(run.runId);
    const after = (await runStore.get(assistantTeacher.id, run.runId))!;
    expect(after.status).toBe('failed');
    expect(after.errorCategory).toBe('RECOVERY_LIMIT_EXCEEDED');
  });

  it('流式响应：/api/chat 与 /api/run-module 的 SSE 返回 X-Accel-Buffering: no；请求带 X-Request-Id 与安全响应头', async () => {
    const health = await realFetch(`${baseUrl}/api/health`, { headers: { 'X-Request-Id': 'req-test-123456' } });
    expect(health.headers.get('x-request-id')).toBe('req-test-123456');
    expect(health.headers.get('x-content-type-options')).toBe('nosniff');
    expect(health.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect(health.headers.get('referrer-policy')).toBeTruthy();
    expect(health.headers.get('content-security-policy')).toBeNull();

    const health2 = await realFetch(`${baseUrl}/api/health`);
    expect(health2.headers.get('x-request-id')).toMatch(/^req_/);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: any, init?: any) => {
        const url = typeof input === 'string' ? input : input?.url ?? String(input);
        if (url.startsWith(baseUrl)) return realFetch(input, init);
        await new Promise((resolve) => setTimeout(resolve, 20));
        if (url.includes('/chat/completions')) {
          const body = init?.body ? JSON.parse(String(init.body)) : {};
          const system = body.messages?.find((m: any) => m.role === 'system')?.content ?? '';
          if (String(system).includes('assistant-plan')) return completionPayload('{}');
          return completionPayload(JSON.stringify(observationModelJson()));
        }
        return completionPayload('好的');
      })
    );

    const chat = await api('/api/chat', {
      method: 'POST',
      cookie: wsTeacher.cookie,
      headers: { Accept: 'text/event-stream' },
      body: { request: { message: '你好', history: [] }, stream: true }
    });
    expect(chat.status).toBe(200);
    expect(chat.headers.get('x-accel-buffering')).toBe('no');
    expect(chat.headers.get('content-type')).toContain('text/event-stream');
    expect(chat.text).toContain('event: result');

    const runModule = await api('/api/run-module', {
      method: 'POST',
      cookie: wsTeacher.cookie,
      headers: { Accept: 'text/event-stream' },
      body: {
        payload: {
          module: 'observation-tracker',
          input: {
            childAlias: '小宇',
            ageGroup: '4-5',
            playZone: '建构区',
            rawText: '小宇在建构区独自把积木排成一长排，持续十五分钟。',
            selectedTags: []
          }
        },
        stream: true
      }
    });
    expect(runModule.status).toBe(200);
    expect(runModule.headers.get('x-accel-buffering')).toBe('no');
    expect(runModule.headers.get('content-type')).toContain('text/event-stream');
    expect(runModule.text).toContain('event: result');
  });

  it('进程兜底：真实子进程未捕获异常输出脱敏日志、释放 instance.lock 并以 1 退出', async () => {
    const lockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-sec-guard-'));
    const secretFragment = 'sk-child-secret-1234567890';
    const script = `
import { pathToFileURL } from 'node:url';
const single = await import(pathToFileURL(process.cwd() + '/server/singleInstance.ts').href);
const startup = await import(pathToFileURL(process.cwd() + '/server/startup.ts').href);
const handle = single.acquireSingleInstance();
startup.installProcessGuardHandlers({ instance: handle });
setTimeout(() => { throw new Error('boom ${secretFragment}'); }, 30);
setInterval(() => {}, 1000);
`;
    try {
      let stderr = '';
      let exitCode: number | null = null;
      try {
        await execFileAsync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
          cwd: process.cwd(),
          env: { ...process.env, TRZP_DATA_DIR: lockDir, NODE_ENV: 'test' },
          timeout: 20000
        });
      } catch (error: any) {
        exitCode = typeof error.code === 'number' ? error.code : null;
        stderr = String(error.stderr ?? '');
      }
      expect(exitCode).toBe(1);
      expect(stderr).toContain('进程捕获到未处理异常');
      expect(stderr).toContain('sk-****');
      expect(stderr).not.toContain(secretFragment);
      expect(fs.existsSync(path.join(lockDir, 'instance.lock'))).toBe(false);
    } finally {
      removeDirSafely(lockDir);
    }
  });
});