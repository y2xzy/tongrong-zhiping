import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { RunRecoverySummary } from '../server/assistant/runManager';
import { closeServerSafely, removeDirSafely, restoreEnv, snapshotEnv } from './helpers/testEnv';

const envSnapshot = snapshotEnv();
const realFetch = globalThis.fetch.bind(globalThis);

let server: Server | undefined;
let baseUrl = '';
let dataDir = '';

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
  const headersAny = res.headers as unknown as { getSetCookie?: () => string[] };
  const setCookies = typeof headersAny.getSetCookie === 'function' ? headersAny.getSetCookie() : [];
  return { status: res.status, json, text, cookie: (setCookies[0] ?? '').split(';')[0] };
}

async function waitListening(target: Server): Promise<void> {
  if (target.listening) return;
  await new Promise<void>((resolve, reject) => {
    target.once('listening', () => resolve());
    target.once('error', (err) => reject(err));
  });
}

async function loginAdmin(): Promise<string> {
  const admin = await api('/api/auth/login', {
    method: 'POST',
    body: { username: 'admin', password: 'admin123456' }
  });
  expect(admin.status).toBe(200);
  return admin.cookie;
}

describe('P0-1 启动状态与恢复就绪边界', () => {
  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-startup-recovery-'));
    process.env.TRZP_DATA_DIR = dataDir;
    process.env.SESSION_SECRET = 's'.repeat(32);
    process.env.DEEPSEEK_API_KEY = 'env-startup-secret-key-should-not-leak';
    process.env.LLM_BASE_URL = 'https://startup.example/v1';
    process.env.LLM_MODEL = 'deepseek-chat';
    process.env.ADMIN_INIT_PASSWORD = 'admin123456';
    process.env.NODE_ENV = 'test';
    delete process.env.COOKIE_SECURE;
    delete process.env.TRUST_PROXY;
    vi.resetModules();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    if (server) {
      await closeServerSafely(server);
      server = undefined;
    }
    baseUrl = '';
    if (dataDir) removeDirSafely(dataDir);
    restoreEnv(envSnapshot);
  });

  it('恢复完成前 ready 不是 true、助手请求返回 SERVICE_STARTING；恢复完成后 ready 变为 true 且恢复正常语义', async () => {
    const { createApp } = await import('../server/app');
    const { startServer } = await import('../server/startup');
    const app = createApp();

    let releaseRecovery!: () => void;
    const pendingRecovery = new Promise<RunRecoverySummary>((resolve) => {
      releaseRecovery = () => resolve({ recovered: [], paused: [], skipped: [] });
    });
    const started = startServer(app, {
      port: 0,
      recover: () => pendingRecovery,
      log: () => undefined,
      logError: () => undefined
    });
    server = started.server;
    await waitListening(server);
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    // 恢复尚未完成：ready 状态不是 true
    const healthStarting = await api('/api/health');
    expect(healthStarting.status).toBe(200);
    expect(healthStarting.json).toMatchObject({
      ok: true,
      service: 'tongrong-zhiping',
      mode: 'single_instance',
      status: 'starting',
      ready: false
    });
    const readyStarting = await api('/api/ready');
    expect(readyStarting.status).toBe(503);
    expect(readyStarting.json).toMatchObject({
      ok: false,
      mode: 'single_instance',
      status: 'starting',
      ready: false,
      code: 'SERVICE_STARTING'
    });

    // 启动期间登录/建号可用，但助手业务请求不能被误判成 RUN_NOT_FOUND
    const adminCookie = await loginAdmin();
    const created = await api('/api/admin/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { username: 'startup-teacher', displayName: '启动测试老师', role: 'teacher', password: '123456' }
    });
    expect(created.status).toBe(201);
    const logged = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'startup-teacher', password: '123456' }
    });
    expect(logged.status).toBe(200);
    const during = await api('/api/assistant/runs/run_000000000001', { cookie: logged.cookie });
    expect(during.status).toBe(503);
    expect(during.json.code).toBe('SERVICE_STARTING');
    expect(during.json.status).toBe('starting');
    expect(during.text).not.toContain('RUN_NOT_FOUND');

    // 恢复完成后 ready 变为 true
    releaseRecovery();
    const summary = await started.ready;
    expect(summary).toEqual({ recovered: [], paused: [], skipped: [] });
    const healthReady = await api('/api/health');
    expect(healthReady.status).toBe(200);
    expect(healthReady.json).toEqual({
      ok: true,
      service: 'tongrong-zhiping',
      mode: 'single_instance',
      status: 'ready',
      ready: true
    });
    const readyReady = await api('/api/ready');
    expect(readyReady.status).toBe(200);
    expect(readyReady.json).toEqual({
      ok: true,
      service: 'tongrong-zhiping',
      mode: 'single_instance',
      status: 'ready',
      ready: true
    });

    // 恢复完成后助手恢复正常语义：不存在任务才返回 RUN_NOT_FOUND
    const after = await api('/api/assistant/runs/run_000000000001', { cookie: logged.cookie });
    expect(after.status).toBe(404);
    expect(after.json.code).toBe('RUN_NOT_FOUND');
  }, 15_000);

  it('恢复失败时返回稳定错误状态并保留健康接口，日志与响应不泄露任务正文、儿童信息或 API Key', async () => {
    const { createApp } = await import('../server/app');
    const { startServer } = await import('../server/startup');
    const app = createApp();

    const errorLogs: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errorLogs.push(args.map((item) => String(item)).join(' '));
    });

    const started = startServer(app, {
      port: 0,
      recover: async () => {
        throw new Error('任务正文：乐乐今天在建构区搭桥；儿童化名：小秘密；API_KEY=sk-live-should-not-leak');
      },
      log: () => undefined
    });
    server = started.server;
    await waitListening(server);
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const summary = await started.ready;
    expect(summary).toBeNull();

    const health = await api('/api/health');
    expect(health.status).toBe(200);
    expect(health.json).toEqual({
      ok: true,
      service: 'tongrong-zhiping',
      mode: 'single_instance',
      status: 'recovery_failed',
      ready: false,
      error: 'STARTUP_RECOVERY_FAILED'
    });
    expect(health.text).not.toMatch(/乐乐|小秘密|sk-live|任务正文/);

    const ready = await api('/api/ready');
    expect(ready.status).toBe(503);
    expect(ready.json).toMatchObject({
      ok: false,
      mode: 'single_instance',
      status: 'recovery_failed',
      ready: false,
      error: 'STARTUP_RECOVERY_FAILED'
    });
    expect(ready.text).not.toMatch(/乐乐|小秘密|sk-live|任务正文/);

    const adminCookie = await loginAdmin();
    const assistant = await api('/api/assistant/runs/run_000000000001', { cookie: adminCookie });
    expect(assistant.status).toBe(503);
    expect(assistant.json.code).toBe('STARTUP_RECOVERY_FAILED');
    expect(assistant.json.status).toBe('recovery_failed');
    expect(assistant.text).not.toMatch(/乐乐|小秘密|sk-live|任务正文/);

    const allLogs = errorLogs.join('\n');
    expect(allLogs).toContain('STARTUP_RECOVERY_FAILED');
    expect(allLogs).not.toMatch(/乐乐|小秘密|sk-live|任务正文/);
  }, 15_000);
});