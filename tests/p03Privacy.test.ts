import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { closeServerSafely, removeDirSafely, restoreEnv, snapshotEnv } from './helpers/testEnv';

const envSnapshot = snapshotEnv();
const realFetch = globalThis.fetch.bind(globalThis);

let server: Server;
let baseUrl = '';
let dataDir = '';
let adminCookie = '';
let teacherA = { cookie: '', id: '', username: '' };
let teacherB = { cookie: '', id: '', username: '' };
let appMod: any;
let workspaceStore: typeof import('../server/workspace/store');
let memoryStore: typeof import('../server/memory/store');
let exportTool: typeof import('../server/assistant/tools/exportDoc');
let runStoreMod: typeof import('../server/assistant/runStore');
let tombstonesMod: typeof import('../server/privacy/tombstones');
let backupMod: typeof import('../server/storage/backup');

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
    // SSE / 非 JSON
  }
  const setCookies = res.headers.getSetCookie();
  return { status: res.status, json, text, cookie: (setCookies[0] ?? '').split(';')[0] };
}

async function login(username: string, password: string): Promise<ApiResult> {
  return api('/api/auth/login', { method: 'POST', body: { username, password } });
}

async function createTeacher(username: string, displayName: string): Promise<{ cookie: string; id: string; username: string }> {
  const created = await api('/api/admin/users', {
    method: 'POST',
    cookie: adminCookie,
    body: { username, displayName, role: 'teacher', password: '123456' }
  });
  expect(created.status).toBe(201);
  const logged = await login(username, '123456');
  expect(logged.status).toBe(200);
  return { cookie: logged.cookie, id: created.json.user.id as string, username };
}

function auditText(): string {
  const file = path.join(dataDir, 'audit', 'privacy-audit.jsonl');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

function workspaceFile(userId: string): string {
  return path.join(dataDir, 'workspace', `${userId}.json`);
}

describe('P0-3 儿童敏感数据分级、删除保护与导出审计', () => {
  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-p03-privacy-'));
    process.env.TRZP_DATA_DIR = dataDir;
    process.env.SESSION_SECRET = 'p'.repeat(32);
    process.env.DEEPSEEK_API_KEY = 'server-key';
    process.env.LLM_BASE_URL = 'https://server.example/v1';
    process.env.LLM_MODEL = 'deepseek-chat';
    process.env.ADMIN_INIT_PASSWORD = 'admin123456';
    process.env.NODE_ENV = 'test';
    delete process.env.COOKIE_SECURE;
    delete process.env.TRUST_PROXY;

    vi.resetModules();
    appMod = await import('../server/app');
    workspaceStore = await import('../server/workspace/store');
    memoryStore = await import('../server/memory/store');
    exportTool = await import('../server/assistant/tools/exportDoc');
    runStoreMod = await import('../server/assistant/runStore');
    tombstonesMod = await import('../server/privacy/tombstones');
    backupMod = await import('../server/storage/backup');

    const app = appMod.createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const admin = await login('admin', 'admin123456');
    expect(admin.status).toBe(200);
    adminCookie = admin.cookie;
    teacherA = await createTeacher('p03-teacher-a', 'A老师');
    teacherB = await createTeacher('p03-teacher-b', 'B老师');
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await closeServerSafely(server);
    removeDirSafely(dataDir);
    restoreEnv(envSnapshot);
  });

  it('数据敏感等级与保留期：会话/儿童/观察/档案/记忆/反馈/图片/语音/导出均有明确定义', async () => {
    expect((await api('/api/privacy/policy')).status).toBe(401);
    const res = await api('/api/privacy/policy', { cookie: teacherA.cookie });
    expect(res.status).toBe(200);
    const byType = new Map<string, any>(res.json.policy.entries.map((e: any) => [e.type, e]));
    for (const type of [
      'session',
      'className',
      'childAlias',
      'observationRecord',
      'archive',
      'longTermMemory',
      'feedback',
      'image',
      'voice',
      'exportFile'
    ]) {
      expect(byType.has(type)).toBe(true);
      expect(byType.get(type).level).toBeTruthy();
      expect(typeof byType.get(type).retentionDays).toBe('number');
    }
    expect(byType.get('observationRecord').level).toBe('highly_sensitive');
    expect(byType.get('archive').level).toBe('highly_sensitive');
    expect(byType.get('exportFile').retentionDays).toBe(7);
    expect(byType.get('exportFile').autoPurge).toBe(true);
    expect(byType.get('image').level).toBe('highly_sensitive');
    expect(byType.get('voice').retentionDays).toBe(0);

    const one = await api('/api/privacy/policy/exportFile', { cookie: teacherA.cookie });
    expect(one.status).toBe(200);
    expect(one.json.entry.retentionDays).toBe(7);
    expect((await api('/api/privacy/policy/not_a_type', { cookie: teacherA.cookie })).status).toBe(404);

    expect((await api('/api/admin/privacy/audit', { cookie: teacherA.cookie })).status).toBe(403);
    const audit = await api('/api/admin/privacy/audit', { cookie: adminCookie });
    expect(audit.status).toBe(200);
    expect(Array.isArray(audit.json.items)).toBe(true);
  });

  it('越权访问与删除：B 不能读删 A 的会话/记忆/工作区，越权被审计且不泄露内容', async () => {
    workspaceStore.upsertRecord(teacherA.id, 'sessions', {
      id: 'sess-p03-1',
      title: '林林观察记录',
      childAlias: '林林',
      updatedAt: Date.now(),
      messages: [{ id: 'm1', role: 'user', content: '林林今天在建构区搭了一座桥，联系电话13812345678' }]
    });
    memoryStore.addMemory(teacherA.id, { scope: 'child', childAlias: '林林', content: '林林喜欢在建构区搭桥' });
    memoryStore.addMemory(teacherA.id, {
      scope: 'session',
      sourceSessionId: 'sess-p03-1',
      content: '会话摘要：林林搭桥'
    });

    const bWs = await api('/api/workspace', { cookie: teacherB.cookie });
    expect(bWs.status).toBe(200);
    expect(JSON.stringify(bWs.json)).not.toContain('林林');

    const bDeleteSession = await api('/api/workspace/sessions/sess-p03-1', {
      method: 'DELETE',
      cookie: teacherB.cookie
    });
    expect(bDeleteSession.status).toBe(404);
    expect(bDeleteSession.json.code).toBe('NOT_FOUND');
    expect(bDeleteSession.json.message).not.toContain('林林');

    const aMems = await api('/api/memory', { cookie: teacherA.cookie });
    const sessionMemoryId = aMems.json.memories.find((m: any) => m.scope === 'session')?.id;
    expect(sessionMemoryId).toBeTruthy();
    const bDeleteMemory = await api(`/api/memory/${sessionMemoryId}`, {
      method: 'DELETE',
      cookie: teacherB.cookie
    });
    expect(bDeleteMemory.status).toBe(404);
    expect((await api('/api/memory', { cookie: teacherA.cookie })).json.memories).toHaveLength(2);

    const bForeign = await api('/api/workspace', {
      method: 'PUT',
      cookie: teacherB.cookie,
      body: { userId: teacherA.id, expectedVersion: bWs.json.workspace.version, items: [] }
    });
    expect(bForeign.status).toBe(403);
    expect(bForeign.json.code).toBe('FORBIDDEN_OWNER');

    const bQuery = await api(`/api/workspace?userId=${encodeURIComponent(teacherA.id)}`, {
      cookie: teacherB.cookie
    });
    expect(bQuery.status).toBe(403);
    expect(bQuery.json.code).toBe('FORBIDDEN_OWNER');

    const bDeleteChild = await api('/api/workspace/children/%E6%9E%97%E6%9E%97', {
      method: 'DELETE',
      cookie: teacherB.cookie
    });
    expect(bDeleteChild.status).toBe(200);
    expect(bDeleteChild.json.deleted.sessions).toBe(0);
    expect((await api('/api/workspace', { cookie: teacherA.cookie })).json.workspace.sessions).toHaveLength(1);

    const audit = auditText();
    expect(audit).toContain('"authz_denied"');
    expect(audit).not.toContain('林林今天在建构区搭了一座桥');
    expect(audit).not.toContain('13812345678');
    expect(audit).not.toContain(teacherA.cookie);
  });

  it('会话删除：移除会话与会话记忆/反馈/任务，旧缓存导入与重复写入不能复活', async () => {
    const del = await api('/api/workspace/sessions/sess-p03-1', {
      method: 'DELETE',
      cookie: teacherA.cookie
    });
    expect(del.status).toBe(200);
    expect(del.json.deleted.sessions).toBe(1);
    expect(del.json.deleted.memories).toBe(1);

    const ws = await api('/api/workspace', { cookie: teacherA.cookie });
    expect(ws.json.workspace.sessions).toHaveLength(0);
    const mems = await api('/api/memory', { cookie: teacherA.cookie });
    expect(mems.json.memories.some((m: any) => m.sourceSessionId === 'sess-p03-1')).toBe(false);

    // 旧缓存整表 PUT：墓碑记录被过滤，不复活
    const staleSession = {
      id: 'sess-p03-1',
      title: '林林观察记录',
      updatedAt: Date.now(),
      messages: [{ id: 'm1', role: 'user', content: '旧缓存' }]
    };
    const put = await api('/api/workspace/sessions', {
      method: 'PUT',
      cookie: teacherA.cookie,
      body: { expectedVersion: ws.json.workspace.version, items: [staleSession] }
    });
    expect(put.status).toBe(200);
    expect(put.json.count).toBe(0);
    expect((await api('/api/workspace', { cookie: teacherA.cookie })).json.workspace.sessions).toHaveLength(0);

    // 旧导入同样不复活
    const imp = await api('/api/workspace/import', {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { payload: { sessions: [staleSession] } }
    });
    expect(imp.status).toBe(200);
    expect(imp.json.imported.sessions).toBe(0);

    // 直接 upsert 被墓碑拒绝
    expect(() =>
      workspaceStore.upsertRecord(teacherA.id, 'sessions', {
        id: 'sess-p03-1',
        title: '复活',
        updatedAt: Date.now(),
        messages: []
      })
    ).toThrow('RECORD_TOMBSTONED');
    expect(tombstonesMod.isSessionTombstoned(teacherA.id, 'sess-p03-1')).toBe(true);
    expect(auditText()).toContain('"delete_session"');
  });

  it('孩子/班级删除：档案、记忆、工作区记录、个人知识库和导出都阻止召回', async () => {
    workspaceStore.upsertRecord(teacherA.id, 'archives', {
      id: 'arch-p03-1',
      childAlias: '林林',
      summary: '林林成长档案正文'
    });
    workspaceStore.upsertRecord(teacherA.id, 'savedPlans', {
      id: 'plan-p03-1',
      className: '中一班',
      title: '中一班合作搭建方案'
    });
    workspaceStore.upsertRecord(teacherA.id, 'sessions', {
      id: 'sess-p03-child',
      title: '林林的新会话',
      childAlias: '林林',
      updatedAt: Date.now(),
      messages: [{ id: 'm2', role: 'user', content: '林林档案更新' }]
    });

    const delChild = await api('/api/workspace/children/%E6%9E%97%E6%9E%97', {
      method: 'DELETE',
      cookie: teacherA.cookie
    });
    expect(delChild.status).toBe(200);
    expect(delChild.json.deleted.archives).toBeGreaterThanOrEqual(1);
    expect(delChild.json.deleted.sessions).toBeGreaterThanOrEqual(1);
    const ws = (await api('/api/workspace', { cookie: teacherA.cookie })).json.workspace;
    expect(JSON.stringify(ws)).not.toContain('林林');
    expect((await api('/api/memory', { cookie: teacherA.cookie })).json.memories.some((m: any) => m.childAlias === '林林')).toBe(false);

    // 旧档案缓存与导入不会复活
    const staleArchive = { id: 'arch-p03-1', childAlias: '林林', summary: '旧缓存档案' };
    const put = await api('/api/workspace/archives', {
      method: 'PUT',
      cookie: teacherA.cookie,
      body: { expectedVersion: ws.version, items: [staleArchive] }
    });
    expect(put.status).toBe(200);
    expect(put.json.count).toBe(0);
    expect(() => workspaceStore.upsertRecord(teacherA.id, 'archives', staleArchive)).toThrow('RECORD_TOMBSTONED');

    const delClass = await api('/api/workspace/classes/%E4%B8%AD%E4%B8%80%E7%8F%AD', {
      method: 'DELETE',
      cookie: teacherA.cookie
    });
    expect(delClass.status).toBe(200);
    expect(delClass.json.deleted.savedPlans).toBeGreaterThanOrEqual(1);
    const ws2 = (await api('/api/workspace', { cookie: teacherA.cookie })).json.workspace;
    expect(JSON.stringify(ws2)).not.toContain('中一班');
    expect(auditText()).toContain('"delete_child"');
    expect(auditText()).toContain('"delete_class"');
    expect(auditText()).not.toContain('林林成长档案正文');
  });

  it('长期记忆删除：删除后不再返回，旧 id 不能重新写入', async () => {
    const added = memoryStore.addMemory(teacherA.id, { scope: 'teacher', content: '林林老师偏好建构区观察' });
    const del = await api(`/api/memory/${added.id}`, { method: 'DELETE', cookie: teacherA.cookie });
    expect(del.status).toBe(200);
    const list = await api('/api/memory', { cookie: teacherA.cookie });
    expect(list.json.memories.some((m: any) => m.id === added.id)).toBe(false);
    expect(() =>
      workspaceStore.upsertRecord(teacherA.id, 'memories', { id: added.id, scope: 'teacher', content: '旧缓存复活' })
    ).toThrow('RECORD_TOMBSTONED');
    expect(auditText()).toContain('"delete_memory"');
  });

  it('导出确认信息、下载越权审计、保存期限自动清理', async () => {
    const content = '林林今天在建构区与同伴合作搭桥，能主动邀请同伴一起玩。';
    const result = await exportTool.exportDoc(
      { title: '林林观察导出', content, format: 'md' },
      { userId: teacherA.id, runId: 'run_p03_export', stepId: 'step_1' } as any
    );
    expect(result.ok).toBe(true);
    const data = (result as any).data;
    expect(data.retentionDays).toBe(7);
    expect(Array.isArray(data.sensitiveFields)).toBe(true);
    expect(data.sensitiveFields.length).toBeGreaterThanOrEqual(1);
    expect(data.saveLocation).toContain('服务端临时导出区');
    expect(data.confirmationResult).toContain('已确认');
    const exportId = data.exportId as string;
    expect(exportId).toMatch(/^exp_[0-9a-f]{12}$/);

    const own = await api(`/api/assistant/exports/${exportId}`, { cookie: teacherA.cookie });
    expect(own.status).toBe(200);
    expect(own.text).toContain('林林观察导出');

    const other = await api(`/api/assistant/exports/${exportId}`, { cookie: teacherB.cookie });
    expect(other.status).toBe(404);
    expect(other.text).not.toContain('林林观察导出');
    expect(other.text).not.toContain(content);

    const audit = auditText();
    expect(audit).toContain('"export_generate"');
    expect(audit).toContain('"export_download"');
    expect(audit).toContain('"authz_denied"');
    expect(audit).not.toContain(content);
    expect(audit).not.toContain('sk-');

    const file = exportTool.exportFilePath(teacherA.id, exportId, 'md');
    const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    fs.utimesSync(file, old, old);
    expect(exportTool.purgeExpiredExports()).toBeGreaterThanOrEqual(1);
    expect(fs.existsSync(file)).toBe(false);
    const expired = await api(`/api/assistant/exports/${exportId}`, { cookie: teacherA.cookie });
    expect(expired.status).toBe(404);
  });

  it('反馈脱敏：反馈原文、教师姓名、密钥/Cookie 不落入工作区、管理端、响应和审计日志', async () => {
    workspaceStore.upsertRecord(teacherA.id, 'sessions', {
      id: 'sess-p03-fb',
      title: '林林观察',
      updatedAt: Date.now(),
      messages: [
        {
          id: 'm-fb',
          role: 'user',
          content: '完整聊天原文不应出现在反馈里 phone13812345678 sk-abcdef1234567890'
        }
      ]
    });
    const rawComment =
      '步骤还可以再具体些 Cookie: trzp_session=secretcookie123 姓名：王小美 电话13800001111 sk-feedsecret123456';
    const res = await api('/api/feedback', {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { scope: 'session', sessionId: 'sess-p03-fb', rating: 'down', comment: rawComment }
    });
    expect(res.status).toBe(200);
    for (const secret of ['13800001111', 'sk-feedsecret123456', 'trzp_session=secretcookie123', '完整聊天原文']) {
      expect(res.text).not.toContain(secret);
    }
    expect(res.json.feedback.maskedText).toContain('步骤还可以再具体些');

    const wsFile = fs.existsSync(workspaceFile(teacherA.id)) ? fs.readFileSync(workspaceFile(teacherA.id), 'utf8') : '';
    for (const secret of ['13800001111', 'sk-feedsecret123456', 'trzp_session=secretcookie123', '王小美', 'A老师']) {
      expect(wsFile).not.toContain(secret);
    }
    const mine = await api('/api/feedback/mine', { cookie: teacherA.cookie });
    expect(mine.status).toBe(200);
    for (const secret of ['13800001111', 'sk-feedsecret123456', 'trzp_session=secretcookie123', '王小美']) {
      expect(mine.text).not.toContain(secret);
    }
    const adminList = await api('/api/admin/feedback', { cookie: adminCookie });
    expect(adminList.status).toBe(200);
    for (const secret of ['13800001111', 'sk-feedsecret123456', 'trzp_session=secretcookie123', '王小美', '完整聊天原文']) {
      expect(adminList.text).not.toContain(secret);
    }
    const audit = auditText();
    for (const secret of ['13800001111', 'sk-feedsecret123456', 'trzp_session=secretcookie123', '王小美', '完整聊天原文']) {
      expect(audit).not.toContain(secret);
    }
  });

  it('账号级删除：本人确认删除与管理员彻底删除都清理工作区/任务/导出/账号，且不影响他人', async () => {
    const teacherC = await createTeacher('p03-teacher-c', 'C老师');
    workspaceStore.upsertRecord(teacherC.id, 'sessions', {
      id: 'sess-c-1',
      title: 'C的会话',
      updatedAt: Date.now(),
      messages: [{ id: 'mc', role: 'user', content: 'C老师私有内容' }]
    });
    const now = new Date().toISOString();
    const runId = `run_${randomBytes(6).toString('hex')}`;
    await runStoreMod.runStore.create({
      runId,
      userId: teacherC.id,
      status: 'planned',
      plan: { schemaVersion: 'assistant-plan-v1', intent: 'multi-step', steps: [], missing: [], reply: '' } as any,
      steps: [],
      planVersion: 1,
      retryCount: 0,
      recoveryCount: 0,
      eventSeq: 0,
      events: [],
      createdAt: now,
      updatedAt: now
    });
    const exported = await exportTool.exportDoc(
      { title: 'C的导出', content: 'C老师私有导出内容不少于十个字', format: 'md' },
      { userId: teacherC.id, runId, stepId: 's1' } as any
    );
    expect(exported.ok).toBe(true);
    const cExportId = (exported as any).data.exportId as string;
    const cExportFile = exportTool.exportFilePath(teacherC.id, cExportId, 'md');
    expect(fs.existsSync(cExportFile)).toBe(true);

    const noConfirm = await api('/api/account', { method: 'DELETE', cookie: teacherC.cookie, body: {} });
    expect(noConfirm.status).toBe(400);
    expect(noConfirm.json.code).toBe('CONFIRM_REQUIRED');
    expect((await api('/api/auth/me', { cookie: teacherC.cookie })).status).toBe(200);

    const selfDel = await api('/api/account', {
      method: 'DELETE',
      cookie: teacherC.cookie,
      body: { confirm: 'DELETE' }
    });
    expect(selfDel.status).toBe(200);
    expect(selfDel.json.deleted).toBe(true);
    expect((await api('/api/auth/me', { cookie: teacherC.cookie })).status).toBe(401);
    expect(fs.existsSync(workspaceFile(teacherC.id))).toBe(false);
    expect(fs.existsSync(cExportFile)).toBe(false);
    expect(fs.existsSync(path.join(dataDir, 'runs', teacherC.id, `${runId}.json`))).toBe(false);
    expect(tombstonesMod.isTombstoned('account', teacherC.id, teacherC.id)).toBe(true);
    expect(workspaceStore.getWorkspace(teacherC.id).sessions).toHaveLength(0);
    expect(await runStoreMod.runStore.get(teacherC.id, runId)).toBeNull();
    expect(auditText()).toContain('"delete_account"');

    // 管理员硬删除教师 D 也会彻底清理
    const teacherD = await createTeacher('p03-teacher-d', 'D老师');
    workspaceStore.upsertRecord(teacherD.id, 'sessions', {
      id: 'sess-d-1',
      title: 'D的会话',
      updatedAt: Date.now(),
      messages: []
    });
    const hard = await api(`/api/admin/users/${teacherD.id}?hard=1`, {
      method: 'DELETE',
      cookie: adminCookie,
      body: { confirmUsername: teacherD.username }
    });
    expect(hard.status).toBe(200);
    expect(fs.existsSync(workspaceFile(teacherD.id))).toBe(false);
    expect((await api('/api/auth/me', { cookie: teacherD.cookie })).status).toBe(401);

    // 其他账号（A）数据仍在
    expect(fs.existsSync(workspaceFile(teacherA.id))).toBe(true);
  });

  it('备份恢复：删除后的工作区、墓碑与审计可完整备份恢复，不复活已删数据；非空目录拒绝恢复', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-p03-backup-'));
    const backupDir = path.join(base, 'backup');
    const restoreDir = path.join(base, 'restore');
    let manifest: any;
    try {
      manifest = backupMod.createDataBackup({ dataDir, backupDir });
      expect(manifest.schemaVersion).toBe(1);
      expect(manifest.fileCount).toBeGreaterThan(0);
      expect(fs.existsSync(path.join(backupDir, 'backup-manifest.json'))).toBe(true);

      backupMod.restoreDataBackup({ backupDir, targetDataDir: restoreDir });
      const restoredTombstones = fs.readFileSync(path.join(restoreDir, 'privacy', 'tombstones.json'), 'utf8');
      expect(restoredTombstones).toContain('sess-p03-1');
      expect(restoredTombstones).toContain(teacherA.id);
      const restoredAudit = fs.readFileSync(path.join(restoreDir, 'audit', 'privacy-audit.jsonl'), 'utf8');
      expect(restoredAudit).toContain('delete_session');
      expect(restoredAudit).toContain('delete_account');
      const restoredWs = JSON.parse(fs.readFileSync(path.join(restoreDir, 'workspace', `${teacherA.id}.json`), 'utf8'));
      expect(JSON.stringify(restoredWs.sessions)).not.toContain('sess-p03-1');
      expect(JSON.stringify(restoredWs.sessions)).not.toContain('sess-p03-child');
      expect(JSON.stringify(restoredWs.archives)).not.toContain('林林');
      expect(JSON.stringify(restoredWs.savedPlans)).not.toContain('中一班');

      // 恢复到非空目录应被拒绝
      expect(() => backupMod.restoreDataBackup({ backupDir, targetDataDir: restoreDir })).toThrow();
    } finally {
      removeDirSafely(base);
    }
  });
});