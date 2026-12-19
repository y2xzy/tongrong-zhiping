import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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

async function api(route: string, opts: { method?: string; body?: unknown; cookie?: string } = {}): Promise<{ status: number; json: any; cookie: string }> {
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
    // ignore
  }
  const setCookies = res.headers.getSetCookie();
  return { status: res.status, json, cookie: (setCookies[0] ?? '').split(';')[0] };
}

describe('知识库未加载：服务不崩，/api/kb/* 返回 503 kb_not_ready', () => {
  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-kb-none-'));
    process.env.TRZP_DATA_DIR = dataDir; // 空目录：没有 kb/knowledge_base.cleaned.json
    process.env.SESSION_SECRET = 'x'.repeat(32);
    process.env.DEEPSEEK_API_KEY = 'test-key';
    process.env.KB_REWRITE_DISABLED = '1';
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
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await closeServerSafely(server);
    removeDirSafely(dataDir);
    restoreEnv(envSnapshot);
  });

  it('服务本身正常启动（health / auth 可用）', async () => {
    const health = await api('/api/health');
    expect(health.status).toBe(200);
    expect(health.json).toEqual({
      ok: true,
      service: 'tongrong-zhiping',
      mode: 'single_instance',
      status: 'ready',
      ready: true
    });
    const me = await api('/api/auth/me', { cookie: adminCookie });
    expect(me.status).toBe(200);
  });

  it('未登录仍是 401 unauthorized（鉴权先于 kb_not_ready）', async () => {
    const res = await api('/api/kb/search', { method: 'POST', body: { query: '观察记录' } });
    expect(res.status).toBe(401);
    expect(res.json?.error).toBe('unauthorized');
  });

  it('登录后 search / stats / import 都返回 503 { error: "kb_not_ready" }', async () => {
    const search = await api('/api/kb/search', { method: 'POST', cookie: adminCookie, body: { query: '观察记录' } });
    expect(search.status).toBe(503);
    expect(search.json).toEqual({ error: 'kb_not_ready' });

    const stats = await api('/api/kb/stats', { cookie: adminCookie });
    expect(stats.status).toBe(503);
    expect(stats.json).toEqual({ error: 'kb_not_ready' });

    const imp = await api('/api/kb/custom/import', {
      method: 'POST',
      cookie: adminCookie,
      body: { fileName: 'a.txt', content: '一些内容' }
    });
    expect(imp.status).toBe(503);
    expect(imp.json).toEqual({ error: 'kb_not_ready' });
  });
});