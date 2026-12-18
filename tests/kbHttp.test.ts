import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { writeKbFixture } from './helpers/kbFixture';
import { closeServerSafely, removeDirSafely, restoreEnv, snapshotEnv } from './helpers/testEnv';

const realFetch = globalThis.fetch.bind(globalThis);
const envSnapshot = snapshotEnv();

let server: Server;
let baseUrl = '';
let dataDir = '';
let adminCookie = '';
let teacherCookie = '';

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
    // non-JSON body
  }
  const setCookies = res.headers.getSetCookie();
  return { status: res.status, json, text, cookie: (setCookies[0] ?? '').split(';')[0] };
}

async function login(username: string, password: string): Promise<ApiResult> {
  return api('/api/auth/login', { method: 'POST', body: { username, password } });
}

describe('知识库 HTTP 接口（/api/kb/* 鉴权、权限、契约、限流）', () => {
  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-kb-http-'));
    writeKbFixture(dataDir);
    process.env.TRZP_DATA_DIR = dataDir;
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

    const admin = await login('admin', 'admin123456');
    adminCookie = admin.cookie;
    const created = await api('/api/admin/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { username: 'teacher1', displayName: '张老师', role: 'teacher', password: '123456' }
    });
    expect(created.status).toBe(201);
    const teacher = await login('teacher1', '123456');
    teacherCookie = teacher.cookie;
    expect(teacherCookie).toContain('trzp_session=');
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await closeServerSafely(server);
    removeDirSafely(dataDir);
    restoreEnv(envSnapshot);
  });

  it('未登录访问 /api/kb/* 一律 401 { error: "unauthorized" }（x-user-id 头不顶用）', async () => {
    const checks = [
      await api('/api/kb/search', { method: 'POST', body: { query: '观察记录' } }),
      await api('/api/kb/search', { method: 'POST', body: { query: '观察记录' }, headers: { 'x-user-id': 'admin' } }),
      await api('/api/kb/stats'),
      await api('/api/kb/custom/import', { method: 'POST', body: { fileName: 'a.txt', content: 'x' } }),
      await api('/api/kb/custom/CUSTOM-1', { method: 'DELETE' }),
      await api('/api/kb/stats', { headers: { 'x-user-id': 'admin' } })
    ];
    for (const r of checks) {
      expect(r.status).toBe(401);
      expect(r.json?.error).toBe('unauthorized');
    }
  });

  it('教师登录后 POST /api/kb/search 返回契约结构', async () => {
    const res = await api('/api/kb/search', {
      method: 'POST',
      cookie: teacherCookie,
      body: { query: '轶事记录 观察记录 行为描述' }
    });
    expect(res.status).toBe(200);
    expect(res.json.noEvidence).toBe(false);
    expect(['high', 'low']).toContain(res.json.confidence);
    expect(typeof res.json.rewritten).toBe('string');
    expect(Array.isArray(res.json.hits)).toBe(true);
    expect(res.json.hits.length).toBeGreaterThan(0);
    expect(typeof res.json.took).toBe('number');
    const hit = res.json.hits[0];
    for (const key of [
      'id',
      'docId',
      'docTitle',
      'source',
      'category',
      'ageGroups',
      'domains',
      'title',
      'content',
      'score',
      'matchedTerms',
      'sensitive',
      'year',
      'docNumber'
    ]) {
      expect(hit).toHaveProperty(key);
    }
  });

  it('请求字段按契约生效：categories 硬过滤 / topK 上限 / ageGroup 软加分', async () => {
    const res = await api('/api/kb/search', {
      method: 'POST',
      cookie: teacherCookie,
      body: { query: '融合教育 政策法规', categories: ['policy'], topK: 2 }
    });
    expect(res.status).toBe(200);
    expect(res.json.hits.length).toBeLessThanOrEqual(2);
    expect(res.json.hits.every((h: any) => h.category === 'policy')).toBe(true);

    const huge = await api('/api/kb/search', {
      method: 'POST',
      cookie: teacherCookie,
      body: { query: '融合教育 观察记录 同伴冲突 分离焦虑', topK: 999 }
    });
    expect(huge.status).toBe(200);
    expect(huge.json.hits.length).toBeLessThanOrEqual(10);
  });

  it('非法 query → 400 { error: "invalid_query" }', async () => {
    for (const body of [{}, { query: '' }, { query: '   ' }, { query: 123 }, { query: null }]) {
      const res = await api('/api/kb/search', { method: 'POST', cookie: teacherCookie, body });
      expect(res.status).toBe(400);
      expect(res.json?.error).toBe('invalid_query');
    }
  });

  it('GET /api/kb/stats 登录即可读，字段齐全', async () => {
    const res = await api('/api/kb/stats', { cookie: teacherCookie });
    expect(res.status).toBe(200);
    expect(res.json.builtin).toBe(12);
    expect(res.json.custom).toBe(0);
    expect(res.json.sensitive).toBe(1);
    expect(typeof res.json.policyYearCoverage).toBe('number');
    expect(typeof res.json.terms).toBe('number');
    expect(typeof res.json.memoryMB).toBe('number');
    expect(Number.isNaN(Date.parse(res.json.loadedAt))).toBe(false);
  });

  it('教师不能调管理接口：import / delete 一律 403 { error: "forbidden" }', async () => {
    const imp = await api('/api/kb/custom/import', {
      method: 'POST',
      cookie: teacherCookie,
      body: { fileName: '园本制度.txt', content: '融合教育园本教研制度，每周三下午开展教研活动。' }
    });
    expect(imp.status).toBe(403);
    expect(imp.json?.error).toBe('forbidden');

    const del = await api('/api/kb/custom/CUSTOM-1', { method: 'DELETE', cookie: teacherCookie });
    expect(del.status).toBe(403);
    expect(del.json?.error).toBe('forbidden');
  });

  it('开发者 import → 教师可检索到园本条目 → delete → 再删 404', async () => {
    const content =
      '园本教研制度：每周三下午开展融合教育园本教研，教师轮流分享观察记录案例。\n\n' +
      '融合教育观察记录要客观描述幼儿的行为表现，教研时集体研讨支持策略，形成园本教研案例。';
    const imp = await api('/api/kb/custom/import', {
      method: 'POST',
      cookie: adminCookie,
      body: { fileName: '园本制度.txt', content }
    });
    expect(imp.status).toBe(200);
    expect(imp.json.imported).toBeGreaterThanOrEqual(1);
    expect(imp.json.total).toBe(imp.json.imported);

    const list = JSON.parse(fs.readFileSync(path.join(dataDir, 'kb', 'custom.json'), 'utf8'));
    const entryId = list.entries[0].id as string;

    const found = await api('/api/kb/search', {
      method: 'POST',
      cookie: teacherCookie,
      body: { query: '融合教育 园本教研 观察记录 案例' }
    });
    expect(found.status).toBe(200);
    expect(found.json.hits.some((h: any) => h.category === 'custom' && h.docId.startsWith('CUSTOM-'))).toBe(true);

    const statsAfter = await api('/api/kb/stats', { cookie: teacherCookie });
    expect(statsAfter.json.custom).toBe(imp.json.total);

    const del = await api(`/api/kb/custom/${entryId}`, { method: 'DELETE', cookie: adminCookie });
    expect(del.status).toBe(200);
    expect(del.json.deleted).toBe(true);
    expect(del.json.total).toBe(imp.json.total - 1);

    const delAgain = await api(`/api/kb/custom/${entryId}`, { method: 'DELETE', cookie: adminCookie });
    expect(delAgain.status).toBe(404);
    expect(delAgain.json?.error).toBe('not_found');
  });

  it('sensitive：教师端默认过滤，传 allowSensitive=true 也不放行；开发者可显式放行（非求医句式）', async () => {
    const q = '特殊儿童 评估 量表 治疗';
    const teacherDefault = await api('/api/kb/search', { method: 'POST', cookie: teacherCookie, body: { query: q } });
    expect(teacherDefault.status).toBe(200);
    expect(teacherDefault.json.hits.every((h: any) => h.sensitive === false)).toBe(true);

    const teacherForce = await api('/api/kb/search', {
      method: 'POST',
      cookie: teacherCookie,
      body: { query: q, allowSensitive: true }
    });
    expect(teacherForce.json.hits.every((h: any) => h.sensitive === false)).toBe(true);

    const devAllow = await api('/api/kb/search', {
      method: 'POST',
      cookie: adminCookie,
      body: { query: q, allowSensitive: true }
    });
    expect(devAllow.status).toBe(200);
    expect(devAllow.json.hits.some((h: any) => h.sensitive === true)).toBe(true);

    const devMedical = await api('/api/kb/search', {
      method: 'POST',
      cookie: adminCookie,
      body: { query: '孩子是不是自闭症 量表 治疗', allowSensitive: true }
    });
    expect(devMedical.status).toBe(200);
    expect(devMedical.json.hits.every((h: any) => h.sensitive === false)).toBe(true);
  });

  it('限流：单用户 60 次/分钟，第 61 次 429；其他用户不受影响', async () => {
    const created = await api('/api/admin/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { username: 'rateuser', displayName: '限流测试', role: 'teacher', password: '123456' }
    });
    expect(created.status).toBe(201);
    const rlCookie = (await login('rateuser', '123456')).cookie;

    for (let i = 0; i < 60; i++) {
      const r = await api('/api/kb/search', {
        method: 'POST',
        cookie: rlCookie,
        body: { query: '轶事记录 观察记录' }
      });
      expect(r.status).toBe(200);
    }
    const blocked = await api('/api/kb/search', {
      method: 'POST',
      cookie: rlCookie,
      body: { query: '轶事记录 观察记录' }
    });
    expect(blocked.status).toBe(429);
    expect(blocked.json?.error).toBe('rate_limited');

    // 其他用户不受影响
    const other = await api('/api/kb/search', {
      method: 'POST',
      cookie: teacherCookie,
      body: { query: '轶事记录 观察记录' }
    });
    expect(other.status).toBe(200);
  });
});