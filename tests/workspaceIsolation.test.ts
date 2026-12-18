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
let teacherA = { cookie: '', id: '' };
let teacherB = { cookie: '', id: '' };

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

async function login(username: string, password: string): Promise<ApiResult> {
  return api('/api/auth/login', { method: 'POST', body: { username, password } });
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

const sessionA = {
  id: 'sess-a-1',
  title: 'A老师的教研记录',
  updatedAt: 1766000000000,
  messages: [{ id: 'm1', role: 'user', content: '帮我看看林林的观察记录', createdAt: 1766000000000 }]
};
const archiveA = {
  id: 'arch-a-1',
  childAlias: '林林',
  dateLabel: '2026-12-18（建构区）',
  ageGroup: '4-5',
  playZone: '建构区',
  supportTier: 'Tier1',
  partenStageName: '共同注意',
  radarScores: { a: 1 },
  summary: 'A老师班上的孩子'
};

describe('账号数据隔离与服务端工作区（/api/workspace）', () => {
  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-workspace-'));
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

    const admin = await login('admin', 'admin123456');
    expect(admin.status).toBe(200);
    adminCookie = admin.cookie;
    teacherA = await createTeacher('ws-teacher-a', 'A老师');
    teacherB = await createTeacher('ws-teacher-b', 'B老师');
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await closeServerSafely(server);
    removeDirSafely(dataDir);
    restoreEnv(envSnapshot);
  });

  it('未登录访问 /api/workspace → 401', async () => {
    const r = await api('/api/workspace');
    expect(r.status).toBe(401);
  });

  it('初始工作区为空；A 保存后只有 A 能读到，B 的工作区仍为空', async () => {
    const initA = await api('/api/workspace', { cookie: teacherA.cookie });
    expect(initA.status).toBe(200);
    expect(initA.json.ok).toBe(true);
    expect(initA.json.workspace.ownerUserId).toBe(teacherA.id);
    expect(initA.json.workspace.sessions).toEqual([]);
    expect(typeof initA.json.workspace.version).toBe('number');

    const put = await api('/api/workspace/sessions', {
      method: 'PUT',
      cookie: teacherA.cookie,
      body: { items: [sessionA], version: initA.json.workspace.version }
    });
    expect(put.status).toBe(200);
    expect(put.json.count).toBe(1);
    expect(put.json.version).toBe(initA.json.workspace.version + 1);

    const putArch = await api('/api/workspace/archives', {
      method: 'PUT',
      cookie: teacherA.cookie,
      body: { items: [archiveA], version: put.json.version }
    });
    expect(putArch.status).toBe(200);
    expect(putArch.json.version).toBe(put.json.version + 1);

    const gotA = await api('/api/workspace', { cookie: teacherA.cookie });
    expect(gotA.json.workspace.sessions).toHaveLength(1);
    expect(gotA.json.workspace.sessions[0].title).toBe('A老师的教研记录');
    expect(gotA.json.workspace.archives).toHaveLength(1);

    const gotB = await api('/api/workspace', { cookie: teacherB.cookie });
    expect(gotB.status).toBe(200);
    expect(gotB.json.workspace.ownerUserId).toBe(teacherB.id);
    expect(gotB.json.workspace.sessions).toEqual([]);
    expect(gotB.json.workspace.archives).toEqual([]);
    expect(gotB.text).not.toContain('A老师的教研记录');
  });

  it('请求体伪造他人 userId / ownerUserId → 403 FORBIDDEN_OWNER，且不写入对方账号', async () => {
    const forged = await api('/api/workspace/sessions', {
      method: 'PUT',
      cookie: teacherB.cookie,
      body: { userId: teacherA.id, items: [{ id: 'evil', title: '越权写入', updatedAt: 1, messages: [] }] }
    });
    expect(forged.status).toBe(403);
    expect(forged.json.code).toBe('FORBIDDEN_OWNER');

    const forgedOwner = await api('/api/workspace/saved-plans', {
      method: 'PUT',
      cookie: teacherB.cookie,
      body: { ownerUserId: teacherA.id, items: [{ id: 'p-evil', title: '越权' }] }
    });
    expect(forgedOwner.status).toBe(403);

    const gotA = await api('/api/workspace', { cookie: teacherA.cookie });
    expect(gotA.json.workspace.sessions.map((s: any) => s.id)).toEqual(['sess-a-1']);
    expect(gotA.json.workspace.savedPlans).toEqual([]);

    const gotB = await api('/api/workspace', { cookie: teacherB.cookie });
    expect(gotB.json.workspace.sessions).toEqual([]);
  });

  it('工作区文件按账号分开存放在 server/data/workspace/<userId>.json，ownerUserId 由服务端强制写入', async () => {
    const fileA = path.join(dataDir, 'workspace', `${teacherA.id}.json`);
    const fileB = path.join(dataDir, 'workspace', `${teacherB.id}.json`);
    expect(fs.existsSync(fileA)).toBe(true);
    const rawA = JSON.parse(fs.readFileSync(fileA, 'utf8'));
    expect(rawA.ownerUserId).toBe(teacherA.id);
    // B 没有成功写入过：文件不存在或仍是空工作区
    if (fs.existsSync(fileB)) {
      expect(JSON.parse(fs.readFileSync(fileB, 'utf8')).sessions).toEqual([]);
    } else {
      expect(fs.existsSync(path.join(dataDir, 'workspace'))).toBe(true);
    }
  });

  it('未知集合 → 404 UNKNOWN_COLLECTION；items 非法 → 400 BAD_REQUEST', async () => {
    const unknown = await api('/api/workspace/not-a-collection', {
      method: 'PUT',
      cookie: teacherA.cookie,
      body: { items: [] }
    });
    expect(unknown.status).toBe(404);
    expect(unknown.json.code).toBe('UNKNOWN_COLLECTION');

    const latestA = await api('/api/workspace', { cookie: teacherA.cookie });
    const bad = await api('/api/workspace/sessions', {
      method: 'PUT',
      cookie: teacherA.cookie,
      body: { items: 'not-an-array', version: latestA.json.workspace.version }
    });
    expect(bad.status).toBe(400);
    expect(bad.json.code).toBe('BAD_REQUEST');

    // 缺少 version → 400 VERSION_REQUIRED（禁止不带版本号直接覆盖）
    const noVersion = await api('/api/workspace/sessions', {
      method: 'PUT',
      cookie: teacherA.cookie,
      body: { items: [{ id: 'no-ver', title: '无版本号', updatedAt: 1, messages: [] }] }
    });
    expect(noVersion.status).toBe(400);
    expect(noVersion.json.code).toBe('VERSION_REQUIRED');
  });

  it('两个标签页并发写：旧 version 的 PUT → 409 WORKSPACE_CONFLICT 且不覆盖；重新读取后用新 version 重试成功', async () => {
    // 两个标签页同时读到同一版本
    const tabA = await api('/api/workspace', { cookie: teacherA.cookie });
    const tabB = await api('/api/workspace', { cookie: teacherA.cookie });
    expect(tabA.json.workspace.version).toBe(tabB.json.workspace.version);
    const baseVersion = tabA.json.workspace.version;

    // 标签页 A 先保存成功：往 archives 里新增一条
    const archiveNew = { id: 'arch-tab-a', childAlias: '朵朵', dateLabel: '2026-12-19', summary: '标签页A新增' };
    const putA = await api('/api/workspace/archives', {
      method: 'PUT',
      cookie: teacherA.cookie,
      body: { items: [...tabA.json.workspace.archives, archiveNew], version: baseVersion }
    });
    expect(putA.status).toBe(200);
    expect(putA.json.version).toBe(baseVersion + 1);

    // 标签页 B 仍用旧版本保存 → 409，返回服务端最新工作区，不写入
    const putB = await api('/api/workspace/archives', {
      method: 'PUT',
      cookie: teacherA.cookie,
      body: { items: tabB.json.workspace.archives, version: baseVersion }
    });
    expect(putB.status).toBe(409);
    expect(putB.json.code).toBe('WORKSPACE_CONFLICT');
    expect(putB.json.version).toBe(baseVersion + 1);
    expect(putB.json.workspace.archives.map((a: any) => a.id)).toEqual(['arch-a-1', 'arch-tab-a']);

    // 服务端数据没有被 B 的旧快照覆盖
    const afterConflict = await api('/api/workspace', { cookie: teacherA.cookie });
    expect(afterConflict.json.workspace.version).toBe(baseVersion + 1);
    expect(afterConflict.json.workspace.archives.map((a: any) => a.id)).toEqual(['arch-a-1', 'arch-tab-a']);

    // B 用 409 返回的最新版本合并后重试成功
    const bMerged = [
      ...putB.json.workspace.archives,
      { id: 'arch-tab-b', childAlias: '乐乐', dateLabel: '2026-12-19', summary: '标签页B新增' }
    ];
    const retryB = await api('/api/workspace/archives', {
      method: 'PUT',
      cookie: teacherA.cookie,
      body: { items: bMerged, version: putB.json.version }
    });
    expect(retryB.status).toBe(200);
    expect(retryB.json.version).toBe(baseVersion + 2);
    const finalWs = await api('/api/workspace', { cookie: teacherA.cookie });
    expect(finalWs.json.workspace.archives.map((a: any) => a.id)).toEqual(['arch-a-1', 'arch-tab-a', 'arch-tab-b']);
  });

  it('旧数据一次性导入：只导入到当前账号；同 id 重复导入不覆盖已有记录', async () => {
    const legacySession = {
      id: 'legacy-s-1',
      title: '旧版本地记录',
      updatedAt: 1700000000000,
      messages: [{ id: 'lm1', role: 'user', content: '旧版本地消息', createdAt: 1700000000000 }]
    };
    const first = await api('/api/workspace/import', {
      method: 'POST',
      cookie: teacherB.cookie,
      body: { sessions: [legacySession], archives: [archiveA] }
    });
    expect(first.status).toBe(200);
    expect(first.json.ok).toBe(true);
    expect(first.json.workspace.sessions).toHaveLength(1);
    expect(first.json.workspace.archives).toHaveLength(1);

    const second = await api('/api/workspace/import', {
      method: 'POST',
      cookie: teacherB.cookie,
      body: { sessions: [{ ...legacySession, title: '被篡改的标题' }] }
    });
    expect(second.status).toBe(200);
    expect(second.json.workspace.sessions).toHaveLength(1);
    expect(second.json.workspace.sessions[0].title).toBe('旧版本地记录');

    const forgedImport = await api('/api/workspace/import', {
      method: 'POST',
      cookie: teacherB.cookie,
      body: { userId: teacherA.id, sessions: [legacySession] }
    });
    expect(forgedImport.status).toBe(403);
    expect(forgedImport.json.code).toBe('FORBIDDEN_OWNER');

    // A 的账号不受影响
    const gotA = await api('/api/workspace', { cookie: teacherA.cookie });
    expect(gotA.json.workspace.sessions.map((s: any) => s.id)).toEqual(['sess-a-1']);
  });

  it('开发者只读汇总 /api/admin/workspace/summary：教师 403，开发者可用且不含正文', async () => {
    const teacherTry = await api('/api/admin/workspace/summary', { cookie: teacherA.cookie });
    expect(teacherTry.status).toBe(403);

    const dev = await api('/api/admin/workspace/summary', { cookie: adminCookie });
    expect(dev.status).toBe(200);
    expect(dev.json.ok).toBe(true);
    const summaryA = dev.json.summaries.find((s: any) => s.userId === teacherA.id || s.ownerUserId === teacherA.id);
    expect(summaryA).toBeTruthy();
    expect(dev.text).not.toContain('林林在建构区');
    expect(dev.text).not.toContain('旧版本地消息');

    const auditFile = path.join(dataDir, 'audit', 'workspace-audit.jsonl');
    expect(fs.existsSync(auditFile)).toBe(true);
    expect(fs.readFileSync(auditFile, 'utf8')).toContain('workspace_summary_view');
  });
});