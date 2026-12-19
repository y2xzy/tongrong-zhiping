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

async function createTeacher(username: string, displayName: string): Promise<{ cookie: string; id: string }> {
  const created = await api('/api/admin/users', {
    method: 'POST',
    cookie: adminCookie,
    body: { username, displayName, role: 'teacher', password: '123456' }
  });
  expect(created.status).toBe(201);
  const logged = await api('/api/auth/login', { method: 'POST', body: { username, password: '123456' } });
  expect(logged.status).toBe(200);
  return { cookie: logged.cookie, id: created.json.user.id };
}

const CLEAN_TEXT =
  '在积木建构区，教师通过同伴示范和轮流等待的提示卡，帮助幼儿学习等待与轮流。活动分三步：先示范，再结对练习，最后集体分享。';

describe('开发者知识库管理 + 教师个人库（/api/kb/admin/*、/api/kb/personal）', () => {
  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-kb-admin-'));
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

    const admin = await api('/api/auth/login', { method: 'POST', body: { username: 'admin', password: 'admin123456' } });
    expect(admin.status).toBe(200);
    adminCookie = admin.cookie;
    teacherA = await createTeacher('kb-admin-a', '知识库A老师');
    teacherB = await createTeacher('kb-admin-b', '知识库B老师');
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await closeServerSafely(server);
    removeDirSafely(dataDir);
    restoreEnv(envSnapshot);
  });

  it('权限：未登录 401；教师访问管理接口 403；开发者可读分类', async () => {
    const anonPending = await api('/api/kb/admin/pending');
    expect(anonPending.status).toBe(401);

    const teacherChecks = [
      await api('/api/kb/admin/categories', { cookie: teacherA.cookie }),
      await api('/api/kb/admin/pending', { cookie: teacherA.cookie }),
      await api('/api/kb/admin/upload', { method: 'POST', cookie: teacherA.cookie, body: { fileName: 'a.txt', text: CLEAN_TEXT } }),
      await api('/api/kb/admin/entries', { cookie: teacherA.cookie }),
      await api('/api/kb/admin/audit', { cookie: teacherA.cookie })
    ];
    for (const r of teacherChecks) {
      expect(r.status).toBe(403);
      expect(r.json?.error).toBe('forbidden');
    }

    const cats = await api('/api/kb/admin/categories', { cookie: adminCookie });
    expect(cats.status).toBe(200);
    expect(cats.json.ok).toBe(true);
    expect(cats.json.categories.map((c: any) => c.key)).toEqual([
      'policy',
      'guide',
      'observation',
      'curriculum',
      'family',
      'school',
      'personal'
    ]);
  });

  it('上传 txt：解析→脱敏→分类建议→敏感标记→待处理区；手机号/身份证不出现在预览与摘要里', async () => {
    const text =
      '观察评估记录：带班老师张某某（电话 13800138000，身份证 460100199001011234）在建构区记录幼儿的同伴交往与轮流行为。' +
      '\n观察要点：先描述客观行为，再分析发展水平。';
    const r = await api('/api/kb/admin/upload', {
      method: 'POST',
      cookie: adminCookie,
      body: { fileName: '观察评估样例.txt', text }
    });
    expect(r.status).toBe(200);
    expect(r.json.ok).toBe(true);
    const item = r.json.item;
    expect(item.status).toBe('pending_review');
    expect(item.fileType).toBe('TXT');
    expect(item.flags.personalInfo.length).toBeGreaterThanOrEqual(2);
    expect(item.previewText).not.toContain('13800138000');
    expect(item.previewText).not.toContain('460100199001011234');
    expect(item.summary).not.toContain('13800138000');
    expect(item.summary).toContain('[已脱敏');

    const list = await api('/api/kb/admin/pending?status=pending_review', { cookie: adminCookie });
    expect(list.status).toBe(200);
    expect(list.json.counts.pending_review).toBeGreaterThanOrEqual(1);
    expect(list.json.items.some((x: any) => x.id === item.id)).toBe(true);
    // 列表不返回完整正文
    const listed = list.json.items.find((x: any) => x.id === item.id);
    expect(listed.fullText).toBeUndefined();
    expect(listed.hasFullText).toBe(true);

    const detail = await api(`/api/kb/admin/pending/${item.id}`, { cookie: adminCookie });
    expect(detail.status).toBe(200);
    expect(detail.json.item.fullText).toContain('[已脱敏');
    expect(detail.json.item.fullText).not.toContain('13800138000');
  });

  it('人工确认入库：带隐私标记未勾选确认 → 409 NEEDS_ACK；勾选后入库，共享库可查、可删', async () => {
    const upload = await api('/api/kb/admin/upload', {
      method: 'POST',
      cookie: adminCookie,
      body: { fileName: '家园沟通样例.txt', text: '家园沟通记录：请家长在家多鼓励孩子自己穿鞋（联系电话：13900139000）。' }
    });
    const item = upload.json.item;
    expect(item.status).toBe('pending_review');
    expect(item.flags.personalInfo.length).toBeGreaterThanOrEqual(1);

    const noAck = await api(`/api/kb/admin/pending/${item.id}/confirm`, {
      method: 'POST',
      cookie: adminCookie,
      body: { category: 'family' }
    });
    expect(noAck.status).toBe(409);
    expect(noAck.json.code).toBe('NEEDS_ACK');

    const badCategory = await api(`/api/kb/admin/pending/${item.id}/confirm`, {
      method: 'POST',
      cookie: adminCookie,
      body: { category: 'personal', acknowledgeFlags: true }
    });
    expect(badCategory.status).toBe(400);
    expect(badCategory.json.code).toBe('BAD_CATEGORY');

    const ok = await api(`/api/kb/admin/pending/${item.id}/confirm`, {
      method: 'POST',
      cookie: adminCookie,
      body: { category: 'family', title: '家园沟通样例（已核）', acknowledgeFlags: true }
    });
    expect(ok.status).toBe(200);
    expect(ok.json.ok).toBe(true);
    expect(ok.json.docId.startsWith('IMPORT-')).toBe(true);
    expect(ok.json.chunks).toBeGreaterThanOrEqual(1);
    expect(ok.json.item.status).toBe('approved');

    const again = await api(`/api/kb/admin/pending/${item.id}/confirm`, {
      method: 'POST',
      cookie: adminCookie,
      body: { category: 'family', acknowledgeFlags: true }
    });
    expect(again.status).toBe(409);
    expect(again.json.code).toBe('ALREADY_REVIEWED');

    // 共享库按分类分页可查
    const entries = await api('/api/kb/admin/entries?category=family&page=1&pageSize=10', { cookie: adminCookie });
    expect(entries.status).toBe(200);
    expect(entries.json.total).toBeGreaterThanOrEqual(1);
    expect(entries.json.items.some((x: any) => x.docId === ok.json.docId || x.id === ok.json.docId)).toBe(true);
    expect(entries.json.items.some((x: any) => x.removable === true)).toBe(true);

    // 重复检测：同样内容再上传 → duplicateOf 指向已入库条目
    const dup = await api('/api/kb/admin/upload', {
      method: 'POST',
      cookie: adminCookie,
      body: { fileName: '家园沟通样例-副本.txt', text: '家园沟通记录：请家长在家多鼓励孩子自己穿鞋（联系电话：13900139000）。' }
    });
    expect(dup.status).toBe(200);
    expect(dup.json.item.flags.duplicateOf).toBeTruthy();
    expect(dup.json.item.flags.duplicateOf.scope).toBe('shared');

    // 删除刚入库的条目
    const del = await api(`/api/kb/admin/entries/${encodeURIComponent(ok.json.docId)}`, {
      method: 'DELETE',
      cookie: adminCookie
    });
    expect(del.status).toBe(200);
    expect(del.json.removed).toBeGreaterThanOrEqual(1);
    const afterDel = await api('/api/kb/admin/entries?category=family&page=1&pageSize=50', { cookie: adminCookie });
    expect(afterDel.json.items.some((x: any) => x.docId === ok.json.docId || x.id === ok.json.docId)).toBe(false);
  });

  it('未确认的上传内容阻断索引：待处理区检索不到，开发者确认入库后才能被检索到', async () => {
    const upload = await api('/api/kb/admin/upload', {
      method: 'POST',
      cookie: adminCookie,
      body: { fileName: '轮流卡观察样例.txt', text: '观察记录：在建构区使用彩虹桥轮流卡，帮助幼儿学习等待与轮流，减少争抢。' }
    });
    expect(upload.status).toBe(200);
    const item = upload.json.item;
    expect(item.status).toBe('pending_review');

    const query = { query: '观察 建构区 彩虹桥轮流卡' };
    const before = await api('/api/kb/search', { method: 'POST', cookie: teacherA.cookie, body: query });
    expect(before.status).toBe(200);
    expect(before.json.hits.some((h: any) => JSON.stringify(h).includes('彩虹桥轮流卡'))).toBe(false);

    const rejected = await api(`/api/kb/admin/pending/${item.id}/reject`, {
      method: 'POST',
      cookie: adminCookie,
      body: { reason: '测试驳回' }
    });
    expect(rejected.status).toBe(200);
    const afterReject = await api('/api/kb/search', { method: 'POST', cookie: teacherA.cookie, body: query });
    expect(afterReject.json.hits.some((h: any) => JSON.stringify(h).includes('彩虹桥轮流卡'))).toBe(false);

    const upload2 = await api('/api/kb/admin/upload', {
      method: 'POST',
      cookie: adminCookie,
      body: { fileName: '轮流卡观察样例2.txt', text: '观察记录：在建构区使用彩虹桥轮流卡，帮助幼儿学习等待与轮流，减少争抢。' }
    });
    const item2 = upload2.json.item;
    const confirmed = await api(`/api/kb/admin/pending/${item2.id}/confirm`, {
      method: 'POST',
      cookie: adminCookie,
      body: { category: 'observation', title: '轮流卡观察样例（已核）', acknowledgeFlags: true }
    });
    expect(confirmed.status).toBe(200);
    expect(confirmed.json.item.status).toBe('approved');

    const after = await api('/api/kb/search', { method: 'POST', cookie: teacherA.cookie, body: query });
    expect(after.status).toBe(200);
    expect(after.json.hits.some((h: any) => JSON.stringify(h).includes('彩虹桥轮流卡'))).toBe(true);

    // 清理：删除刚确认入库的条目，不影响后续用例
    const del = await api(`/api/kb/admin/entries/${encodeURIComponent(confirmed.json.docId)}`, {
      method: 'DELETE',
      cookie: adminCookie
    });
    expect(del.status).toBe(200);
    const afterDel = await api('/api/kb/search', { method: 'POST', cookie: teacherA.cookie, body: query });
    expect(afterDel.json.hits.some((h: any) => JSON.stringify(h).includes('彩虹桥轮流卡'))).toBe(false);
  });

  it('无法解析的文件进 needs_attention，不能确认入库；可驳回', async () => {
    const fakePdf = Buffer.from('%PDF-1.4\nnot a real pdf garbage').toString('base64');
    const r = await api('/api/kb/admin/upload', {
      method: 'POST',
      cookie: adminCookie,
      body: { fileName: '扫描版指南.pdf', contentBase64: fakePdf }
    });
    expect(r.status).toBe(200);
    expect(r.json.item.status).toBe('needs_attention');
    const itemId = r.json.item.id;

    const confirm = await api(`/api/kb/admin/pending/${itemId}/confirm`, {
      method: 'POST',
      cookie: adminCookie,
      body: { category: 'policy', acknowledgeFlags: true }
    });
    expect(confirm.status).toBe(400);
    expect(confirm.json.code).toBe('UNPARSABLE');

    const reject = await api(`/api/kb/admin/pending/${itemId}/reject`, {
      method: 'POST',
      cookie: adminCookie,
      body: { reason: '扫描件无法提取文字' }
    });
    expect(reject.status).toBe(200);
    expect(reject.json.item.status).toBe('rejected');

    const unsupported = await api('/api/kb/admin/upload', {
      method: 'POST',
      cookie: adminCookie,
      body: { fileName: '病毒.exe', text: CLEAN_TEXT }
    });
    expect(unsupported.status).toBe(400);
    expect(unsupported.json.code).toBe('UNSUPPORTED_FILE');
  });

  it('审核动作写入知识库审计日志（不含正文与密钥）', async () => {
    const audit = await api('/api/kb/admin/audit?limit=30', { cookie: adminCookie });
    expect(audit.status).toBe(200);
    const actions = audit.json.entries.map((e: any) => e.action);
    expect(actions).toContain('upload');
    expect(actions).toContain('confirm');
    expect(actions).toContain('delete');
    expect(actions).toContain('reject');
    expect(audit.text).not.toContain('13900139000');
  });

  it('教师个人库按账号隔离：A 新增后只有 A 看得到；B 删不掉 A 的条目；A 删除后清空', async () => {
    const add = await api('/api/kb/personal', {
      method: 'POST',
      cookie: teacherA.cookie,
      body: {
        title: '我们班的排队小妙招',
        content: '排队时给每个孩子一个小脚印贴纸，同时用儿歌提示“小脚踩线、小手背后”，两周后等待行为明显改善。'
      }
    });
    expect(add.status).toBe(200);
    expect(add.json.ok).toBe(true);
    expect(add.json.items).toHaveLength(1);
    const entryId = add.json.items[0].entryId as string;
    expect(entryId.startsWith('PERSONAL-')).toBe(true);
    expect(add.json.items[0].title).toBe('我们班的排队小妙招');

    const listA = await api('/api/kb/personal', { cookie: teacherA.cookie });
    expect(listA.json.items).toHaveLength(1);

    const listB = await api('/api/kb/personal', { cookie: teacherB.cookie });
    expect(listB.status).toBe(200);
    expect(listB.json.items).toEqual([]);
    expect(listB.text).not.toContain('排队小妙招');

    // B 尝试删除 A 的条目 → 删不掉（404 NOT_FOUND），A 的数据不受影响
    const crossDelete = await api(`/api/kb/personal/${encodeURIComponent(entryId)}`, {
      method: 'DELETE',
      cookie: teacherB.cookie
    });
    expect(crossDelete.status).toBe(404);
    expect(crossDelete.json.code).toBe('NOT_FOUND');
    const stillA = await api('/api/kb/personal', { cookie: teacherA.cookie });
    expect(stillA.json.items).toHaveLength(1);

    // 个人库正文里的手机号也会被脱敏
    const addWithPhone = await api('/api/kb/personal', {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { title: '家长联系备忘', content: '小明的奶奶电话是 13700137000，下周约她来园聊一聊进餐习惯。' }
    });
    expect(addWithPhone.status).toBe(200);
    const snippets = addWithPhone.json.items.map((i: any) => i.snippet).join('\n');
    expect(snippets).not.toContain('13700137000');

    // 参数校验
    const tooShort = await api('/api/kb/personal', {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { title: '太短', content: '短' }
    });
    expect(tooShort.status).toBe(400);

    const del = await api(`/api/kb/personal/${encodeURIComponent(entryId)}`, {
      method: 'DELETE',
      cookie: teacherA.cookie
    });
    expect(del.status).toBe(200);
    expect(del.json.removed).toBeGreaterThanOrEqual(1);
    const afterDel = await api('/api/kb/personal', { cookie: teacherA.cookie });
    expect(afterDel.json.items.some((i: any) => i.entryId === entryId)).toBe(false);
  });
});