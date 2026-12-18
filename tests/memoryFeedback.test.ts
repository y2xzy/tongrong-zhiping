import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { completionPayload } from './helpers/mockModel';
import {
  addMemory,
  buildMemoryContext,
  captureMemoryFromMessage,
  deleteMemory,
  listMemories,
  rememberSessionContext,
  saysDoNotRemember
} from '../server/memory/store';
import { maskFeedbackText } from '../server/feedback/router';
import type { ClassContext } from '../shared/classContext';
import { closeServerSafely, removeDirSafely, restoreEnv, snapshotEnv } from './helpers/testEnv';

const realFetch = globalThis.fetch.bind(globalThis);
const envSnapshot = snapshotEnv();

let server: Server;
let baseUrl = '';
let dataDir = '';
let adminCookie = '';
let teacherA: { id: string; cookie: string; username: string };
let teacherB: { id: string; cookie: string; username: string };

function classCtx(classType: 'small' | 'middle' | 'large'): ClassContext {
  return {
    classType,
    className: null,
    classCount: null,
    source: 'teacher',
    confidence: 1,
    status: 'confirmed',
    evidence: null,
    waitingSince: null
  };
}

interface ApiResult {
  status: number;
  json: any;
  text: string;
  cookie: string;
}

async function api(route: string, opts: { method?: string; body?: unknown; cookie?: string } = {}): Promise<ApiResult> {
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

async function createTeacher(username: string, displayName: string): Promise<{ id: string; cookie: string; username: string }> {
  const created = await api('/api/admin/users', {
    method: 'POST',
    cookie: adminCookie,
    body: { username, displayName, role: 'teacher', password: '123456' }
  });
  expect(created.status).toBe(201);
  const logged = await api('/api/auth/login', { method: 'POST', body: { username, password: '123456' } });
  expect(logged.status).toBe(200);
  return { id: created.json.user.id, cookie: logged.cookie, username };
}

function stubPlannerCapture(): string[] {
  const prompts: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input?.url ?? String(input);
      if (url.startsWith(baseUrl)) return realFetch(input, init);
      try {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        const joined = (body.messages ?? []).map((m: any) => String(m.content ?? '')).join('\n');
        prompts.push(joined);
      } catch {
        prompts.push('');
      }
      return completionPayload(
        JSON.stringify({
          schemaVersion: 'assistant-plan-v1',
          intent: 'multi-step',
          steps: [{ id: 's1', tool: 'queryArchive', args: {}, dependsOn: [], critical: false, reason: '看看档案' }],
          missing: [],
          reply: ''
        })
      );
    })
  );
  return prompts;
}

describe('分层记忆纯逻辑（不写长期记忆红线、作用域、注入过滤、长度上限）', () => {
  const uid = 'u-mem-pure';
  let savedDir: string | undefined;
  let tempDir = '';

  beforeAll(() => {
    savedDir = process.env.TRZP_DATA_DIR;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-mem-pure-'));
    process.env.TRZP_DATA_DIR = tempDir;
  });
  afterAll(() => {
    if (savedDir === undefined) delete process.env.TRZP_DATA_DIR;
    else process.env.TRZP_DATA_DIR = savedDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('“不要记住 / 别记下来 / 忘掉这”一律不写入长期记忆；普通发言也不写', () => {
    expect(saysDoNotRemember('不要记住：林林今天推了人')).toBe(true);
    expect(captureMemoryFromMessage(uid, '不要记住：林林今天推了人')).toBeNull();
    expect(captureMemoryFromMessage(uid, '别记下来，我们班孩子午睡很难')).toBeNull();
    expect(captureMemoryFromMessage(uid, '忘掉这件事：小班孩子爱哭')).toBeNull();
    expect(captureMemoryFromMessage(uid, '今天建构区孩子们玩得很开心')).toBeNull();
    expect(listMemories(uid)).toHaveLength(0);
  });

  it('“记住：”按内容自动归到 教师/班级/同学 范围，并绑定班型或化名', () => {
    const teacherMem = captureMemoryFromMessage('u-mem-scope', '记住：请用更短的白话句子回答');
    expect(teacherMem?.scope).toBe('teacher');
    const classMem = captureMemoryFromMessage('u-mem-scope', '记住：我们班午睡后先做安静游戏', { classContext: classCtx('middle') });
    expect(classMem?.scope).toBe('class');
    expect(classMem?.classType).toBe('middle');
    const childMem = captureMemoryFromMessage('u-mem-scope', '记住：林林对搭建很感兴趣', { childAlias: '林林' });
    expect(childMem?.scope).toBe('child');
    expect(childMem?.childAlias).toBe('林林');
  });

  it('规划器注入只带相关记忆：中班不带小班记忆、不带别的孩子记忆、无班级上下文时不带班级记忆、删除后不再带', () => {
    const u = 'u-mem-inject';
    addMemory(u, { scope: 'teacher', content: '老师喜欢先给结论再给步骤' });
    addMemory(u, { scope: 'class', content: '中班午睡后先做安静游戏', classType: 'middle' });
    addMemory(u, { scope: 'class', content: '小班入园容易哭', classType: 'small' });
    const child = addMemory(u, { scope: 'child', content: '林林对搭建很感兴趣', childAlias: '林林' });
    addMemory(u, { scope: 'child', content: '乐乐吃饭很慢', childAlias: '乐乐' });
    addMemory(u, { scope: 'session', content: '当前会话在聊建构区', sourceSessionId: 'conv-inject' });

    const mid = buildMemoryContext(u, { sessionId: 'conv-inject', classContext: classCtx('middle'), childAlias: '林林' });
    expect(mid).toContain('老师喜欢先给结论再给步骤');
    expect(mid).toContain('中班午睡后先做安静游戏');
    expect(mid).toContain('林林对搭建很感兴趣');
    expect(mid).toContain('当前会话在聊建构区');
    expect(mid).not.toContain('小班入园容易哭');
    expect(mid).not.toContain('乐乐吃饭很慢');

    const unknownClass = buildMemoryContext(u, { sessionId: 'other-conv' });
    expect(unknownClass).toContain('老师喜欢先给结论再给步骤');
    expect(unknownClass).not.toContain('中班午睡后先做安静游戏');
    expect(unknownClass).not.toContain('林林对搭建很感兴趣');
    expect(unknownClass).not.toContain('当前会话在聊建构区');

    // 删除后不再注入
    expect(child).toBeTruthy();
    expect(deleteMemory(u, child!.id)).toBe(true);
    const afterDelete = buildMemoryContext(u, { classContext: classCtx('middle'), childAlias: '林林' });
    expect(afterDelete).not.toContain('林林对搭建很感兴趣');
  });

  it('上下文总长度 ≤600 字；会话记忆近期保留最近几轮、超长只留带来源与时间范围的摘要，同会话只保留一条', () => {
    const u = 'u-mem-session';
    for (let i = 0; i < 8; i += 1) addMemory(u, { scope: 'teacher', content: `教师偏好第${i}条：${'尽量简短'.repeat(8)}` });
    const ctx = buildMemoryContext(u, {});
    expect(ctx.length).toBeLessThanOrEqual(600);

    const recent = rememberSessionContext(u, {
      sessionId: 'sess-recent',
      sessionTitle: '建构区观察',
      history: [{ role: 'user', content: '帮我看看林林' }],
      message: '然后整理成一段话'
    });
    expect(recent?.scope).toBe('session');
    expect(recent?.auto).toBe(true);
    expect(recent?.sourceSessionId).toBe('sess-recent');
    expect(recent?.timeRange?.from).toBeTruthy();
    expect(recent?.content).toContain('近期会话（2 条）');
    // 同会话再次更新仍只有一条
    rememberSessionContext(u, { sessionId: 'sess-recent', history: [{ role: 'user', content: '新的追问' }], message: '再看档案' });
    expect(listMemories(u).filter((m) => m.scope === 'session' && m.sourceSessionId === 'sess-recent')).toHaveLength(1);

    const longHistory = Array.from({ length: 14 }, (_, i) => ({
      role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `第${i + 1}句：孩子在建构区合作搭建小桥，教师记录观察。`
    }));
    const summary = rememberSessionContext(u, {
      sessionId: 'sess-long',
      sessionTitle: '早期案例',
      sessionUpdatedAt: Date.parse('2026-11-01T08:00:00Z'),
      history: longHistory
    });
    expect(summary?.content).toContain('历史会话摘要（共 14 条');
    expect(summary?.content).toContain('2026-11-01 至');
    expect(summary?.content.length).toBeLessThanOrEqual(400);
    expect(summary?.content).toContain('开头');
    expect(summary?.sourceTitle).toBe('早期案例');
  });
});

describe('反馈脱敏纯逻辑', () => {
  it('手机号、密钥、Bearer 令牌被遮掉并记录命中类别', () => {
    const masked = maskFeedbackText('家长电话 13812345678，密钥 sk-abcdef1234567890，请求头 Bearer abcdefghijklmnop');
    expect(masked.maskedText).not.toContain('13812345678');
    expect(masked.maskedText).not.toContain('sk-abcdef1234567890');
    expect(masked.maskedText).not.toContain('abcdefghijklmnop');
    expect(masked.maskedCount).toBeGreaterThanOrEqual(3);
    expect(masked.hitKinds.length).toBeGreaterThan(0);
  });
});

describe('记忆与反馈接口（/api/memory、/api/assistant/plan 记忆注入、/api/feedback、/api/admin/feedback）', () => {
  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-memfb-'));
    process.env.TRZP_DATA_DIR = dataDir;
    process.env.SESSION_SECRET = 'y'.repeat(32);
    process.env.DEEPSEEK_API_KEY = 'env-memfb-key-0001';
    process.env.LLM_BASE_URL = 'https://memfb.example/v1';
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
    const admin = await api('/api/auth/login', { method: 'POST', body: { username: 'admin', password: 'admin123456' } });
    expect(admin.status).toBe(200);
    adminCookie = admin.cookie;
    teacherA = await createTeacher('memfb-teacher-a', '记忆老师A');
    teacherB = await createTeacher('memfb-teacher-b', '记忆老师B');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await closeServerSafely(server);
    removeDirSafely(dataDir);
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    restoreEnv(envSnapshot);
  });

  it('“系统记得什么”接口：增删改查全部按登录账号隔离，未登录 401', async () => {
    const anon = await api('/api/memory');
    expect(anon.status).toBe(401);
    const added = await api('/api/memory', {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { scope: 'teacher', content: '回答时先说结论，再给两步做法' }
    });
    expect(added.status).toBe(200);
    const memId = added.json.memory.id as string;
    expect(added.json.memories).toHaveLength(1);

    // B 看不到、改不了、删不掉 A 的记忆
    const listB = await api('/api/memory', { cookie: teacherB.cookie });
    expect(listB.json.memories).toHaveLength(0);
    const patchB = await api(`/api/memory/${memId}`, { method: 'PATCH', cookie: teacherB.cookie, body: { content: '被篡改' } });
    expect(patchB.status).toBe(404);
    const delB = await api(`/api/memory/${memId}`, { method: 'DELETE', cookie: teacherB.cookie });
    expect(delB.status).toBe(404);

    // 校验：范围不对 / 内容过短 → 400
    const badScope = await api('/api/memory', { method: 'POST', cookie: teacherA.cookie, body: { scope: 'global', content: '越权记忆' } });
    expect(badScope.status).toBe(400);
    const badContent = await api('/api/memory', { method: 'POST', cookie: teacherA.cookie, body: { scope: 'teacher', content: 'a' } });
    expect(badContent.status).toBe(400);

    const patched = await api(`/api/memory/${memId}`, {
      method: 'PATCH',
      cookie: teacherA.cookie,
      body: { content: '回答时先用一句话说结论，再给两步具体做法' }
    });
    expect(patched.status).toBe(200);
    expect(patched.json.memory.content).toContain('先用一句话说结论');

    await api('/api/memory', { method: 'POST', cookie: teacherA.cookie, body: { scope: 'class', content: '中班午睡后先做安静游戏', classType: 'middle' } });
    const cleared = await api('/api/memory', { method: 'DELETE', cookie: teacherA.cookie });
    expect(cleared.status).toBe(200);
    expect(cleared.json.removed).toBe(2);
    expect((await api('/api/memory', { cookie: teacherA.cookie })).json.memories).toHaveLength(0);
  });

  it('规划器记忆注入：“记住：”自动写入对应范围并注入相关请求；跨班不注入；“不要记住”不写入也不注入；B 不受 A 记忆影响', async () => {
    const prompts = stubPlannerCapture();
    const plan = (cookie: string, message: string, extra: Record<string, unknown> = {}) =>
      api('/api/assistant/plan', {
        method: 'POST',
        cookie,
        body: { message, conversationId: 'conv-mem-1', history: [], ...extra }
      });

    const r1 = await plan(teacherA.cookie, '记住：我们班午睡后先做安静游戏，然后帮我看看档案', {
      classContext: classCtx('middle')
    });
    expect(r1.status).toBe(200);
    expect(prompts[prompts.length - 1]).toContain('午睡后先做安静游戏');
    let memA = (await api('/api/memory', { cookie: teacherA.cookie })).json.memories;
    expect(memA.some((m: any) => m.scope === 'class' && m.classType === 'middle')).toBe(true);
    const longAfterFirst = memA.filter((m: any) => m.scope !== 'session').length;
    expect(longAfterFirst).toBe(1);

    const r2 = await plan(teacherA.cookie, '记住：小班孩子入园容易哭，然后帮我看看档案', {
      classContext: classCtx('small'),
      conversationId: 'conv-mem-2'
    });
    expect(r2.status).toBe(200);
    expect(prompts[prompts.length - 1]).toContain('小班孩子入园容易哭');

    const r3 = await plan(teacherA.cookie, '不要记住：林林今天推了人，然后帮我看看档案', {
      classContext: classCtx('middle'),
      childAliasHint: '林林',
      conversationId: 'conv-mem-3'
    });
    expect(r3.status).toBe(200);
    memA = (await api('/api/memory', { cookie: teacherA.cookie })).json.memories;
    // 不要记住：不新增长期记忆（session 记忆每条会话 1 条，不算长期）
    const longTerm = memA.filter((m: any) => m.scope !== 'session');
    // 此时应有：中班班级记忆 + 小班班级记忆（两条长期记忆）；“不要记住”没有新增
    expect(longTerm).toHaveLength(longAfterFirst + 1);
    expect(longTerm.some((m: any) => String(m.content).includes('推了人'))).toBe(false);
    // 长期记忆区块里没有“推了人”：没有写入同学/教师记忆，班级记忆内容也不夹带这句话
    const prompt3 = prompts[prompts.length - 1];
    expect(prompt3).not.toContain('[同学记忆]');
    expect(prompt3).not.toContain('[老师偏好]');
    expect(prompt3).toContain('我们班午睡后先做安静游戏');
    expect(prompt3).not.toMatch(/- \[班级记忆\] 我们班午睡后先做安静游戏，然后|[^\n]*推了人[^\n]*\n?.*\[同学记忆\]/);

    const r4 = await plan(teacherA.cookie, '记住：林林对搭建很感兴趣，然后帮我看看档案', {
      classContext: classCtx('middle'),
      childAliasHint: '林林',
      conversationId: 'conv-mem-4'
    });
    expect(r4.status).toBe(200);
    const prompt4 = prompts[prompts.length - 1];
    expect(prompt4).toContain('林林对搭建很感兴趣');
    expect(prompt4).toContain('午睡后先做安静游戏');
    expect(prompt4).not.toContain('小班孩子入园容易哭');

    // 换一个会话且不提林林：不带同学记忆
    const r5 = await plan(teacherA.cookie, '帮我看看档案，然后说说下一步怎么做', {
      classContext: classCtx('middle'),
      conversationId: 'conv-mem-5'
    });
    expect(r5.status).toBe(200);
    expect(prompts[prompts.length - 1]).toContain('午睡后先做安静游戏');
    expect(prompts[prompts.length - 1]).not.toContain('林林对搭建很感兴趣');

    // B 账号完全看不到 A 的记忆
    const bPlan = await plan(teacherB.cookie, '帮我看看档案，然后说说下一步怎么做', {
      classContext: classCtx('middle'),
      conversationId: 'conv-mem-b'
    });
    expect(bPlan.status).toBe(200);
    expect(prompts[prompts.length - 1]).not.toContain('午睡后先做安静游戏');
    expect(prompts[prompts.length - 1]).not.toContain('林林对搭建很感兴趣');
  });

  it('教师反馈：三范围脱敏预览、提交由服务端重新取原文并脱敏、开发者筛选/备注/改状态、越权拦截', async () => {
    // A 写入带敏感信息的聊天记录
    const ws0 = await api('/api/workspace', { cookie: teacherA.cookie });
    const put = await api('/api/workspace/sessions', {
      method: 'PUT',
      cookie: teacherA.cookie,
      body: {
        version: ws0.json.workspace.version,
        items: [
          {
            id: 'sess-fb-1',
            title: '建构区观察会话',
            updatedAt: Date.now(),
            messages: [
              { id: 'm-user', role: 'user', content: '林林妈妈电话13812345678，请帮我看看林林在建构区的表现。', createdAt: 1 },
              {
                id: 'm-assistant',
                role: 'assistant',
                content: '林林在建构区能和同伴合作搭建小桥；调试信息 sk-abcdef1234567890 不应外传。',
                artifact: { moldId: 'bridge', toyName: '合作搭建小桥', childAlias: '林林', ageGroup: '4-5' },
                createdAt: 2
              }
            ]
          }
        ]
      }
    });
    expect(put.status).toBe(200);

    // 1) message 范围预览：手机号脱敏
    const prevMsg = await api('/api/feedback/preview', {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { scope: 'message', sessionId: 'sess-fb-1', messageId: 'm-user' }
    });
    expect(prevMsg.status).toBe(200);
    expect(prevMsg.json.preview.maskedText).not.toContain('13812345678');
    expect(prevMsg.json.preview.maskedText).toContain('请帮我看看林林在建构区的表现');
    expect(prevMsg.json.preview.maskedCount).toBeGreaterThanOrEqual(1);
    expect(prevMsg.json.preview.hitKinds.length).toBeGreaterThanOrEqual(1);

    // 2) artifact 范围预览：显示成果摘要，密钥被遮
    const prevArt = await api('/api/feedback/preview', {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { scope: 'artifact', sessionId: 'sess-fb-1', messageId: 'm-assistant' }
    });
    expect(prevArt.status).toBe(200);
    expect(prevArt.json.preview.maskedText).toContain('玩教具：合作搭建小桥');
    expect(prevArt.json.preview.maskedText).not.toContain('sk-abcdef1234567890');
    expect(prevArt.json.preview.maskedText).not.toContain('调试信息');
    // 只包含画布成果本身，不夹带消息里无关的调试内容
    expect(prevArt.json.preview.maskedText).toBe('玩教具：合作搭建小桥\n孩子：林林\n{"moldId":"bridge","toyName":"合作搭建小桥","childAlias":"林林","ageGroup":"4-5"}');

    // 3) session 范围预览：包含双方发言且全部脱敏
    const prevSess = await api('/api/feedback/preview', {
      method: 'POST',
      cookie: teacherA.cookie,
      body: { scope: 'session', sessionId: 'sess-fb-1' }
    });
    expect(prevSess.status).toBe(200);
    expect(prevSess.json.preview.maskedText).not.toContain('13812345678');
    expect(prevSess.json.preview.maskedText).not.toContain('sk-abcdef1234567890');
    expect(prevSess.json.preview.maskedText).toContain('老师：');
    expect(prevSess.json.preview.maskedText).toContain('助手：');

    // 4) B 不能预览/反馈 A 的会话
    const bPrev = await api('/api/feedback/preview', {
      method: 'POST',
      cookie: teacherB.cookie,
      body: { scope: 'message', sessionId: 'sess-fb-1', messageId: 'm-user' }
    });
    expect(bPrev.status).toBe(404);
    const bSubmit = await api('/api/feedback', {
      method: 'POST',
      cookie: teacherB.cookie,
      body: { scope: 'message', sessionId: 'sess-fb-1', messageId: 'm-user', rating: 'down' }
    });
    expect(bSubmit.status).toBe(404);

    // 5) 提交反馈：客户端即使夹带未脱敏备注，也会合并后再脱敏
    const submitted = await api('/api/feedback', {
      method: 'POST',
      cookie: teacherA.cookie,
      body: {
        scope: 'artifact',
        sessionId: 'sess-fb-1',
        messageId: 'm-assistant',
        rating: 'down',
        comment: '步骤还可以再具体些，我的备份电话13800001111。'
      }
    });
    expect(submitted.status).toBe(200);
    const fbId = submitted.json.feedback.id as string;
    expect(submitted.json.feedback.maskedText).not.toContain('13800001111');
    expect(submitted.json.feedback.maskedText).not.toContain('13812345678');
    expect(submitted.json.feedback.maskedText).toContain('步骤还可以再具体些');
    expect(submitted.json.feedback.maskedCount).toBeGreaterThanOrEqual(1);
    expect(submitted.json.feedback.hitKinds.length).toBeGreaterThanOrEqual(1);

    const mine = await api('/api/feedback/mine', { cookie: teacherA.cookie });
    expect(mine.status).toBe(200);
    expect(mine.json.items).toHaveLength(1);
    expect(mine.json.items[0].id).toBe(fbId);
    expect(mine.json.items[0].maskedText).not.toContain('13800001111');
    expect((await api('/api/feedback/mine', { cookie: teacherB.cookie })).json.items).toHaveLength(0);

    // 6) 开发者后台：教师 403；开发者可筛选、搜索、改状态、写备注
    const teacherAdmin = await api('/api/admin/feedback', { cookie: teacherA.cookie });
    expect(teacherAdmin.status).toBe(403);
    const anonAdmin = await api('/api/admin/feedback');
    expect(anonAdmin.status).toBe(401);

    const listAll = await api('/api/admin/feedback', { cookie: adminCookie });
    expect(listAll.status).toBe(200);
    expect(listAll.json.counts.all).toBe(1);
    expect(listAll.json.counts.pending).toBe(1);
    const item = listAll.json.items.find((x: any) => x.id === fbId);
    expect(item.ownerUsername).toBe(teacherA.username);
    expect(item.scope).toBe('artifact');
    expect(item.status).toBe('pending');
    expect(item.maskedText).not.toContain('13800001111');
    expect(listAll.json.statusLabels).toMatchObject({ pending: '待处理', resolved: '已处理' });

    const badPatch = await api(`/api/admin/feedback/${fbId}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { status: 'done' }
    });
    expect(badPatch.status).toBe(400);

    const patched = await api(`/api/admin/feedback/${fbId}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { status: 'reviewing', note: '已了解，正在补充更具体的操作步骤。' }
    });
    expect(patched.status).toBe(200);
    expect(patched.json.item.status).toBe('reviewing');
    expect(patched.json.item.devNote).toContain('正在补充');
    expect(patched.json.item.handledBy.username).toBe('admin');

    const filterReviewing = await api('/api/admin/feedback?status=reviewing', { cookie: adminCookie });
    expect(filterReviewing.json.items).toHaveLength(1);
    expect(filterReviewing.json.counts.reviewing).toBe(1);
    expect(filterReviewing.json.counts.pending).toBe(0);
    const filterResolved = await api('/api/admin/feedback?status=resolved', { cookie: adminCookie });
    expect(filterResolved.json.items).toHaveLength(0);
    const search = await api(`/api/admin/feedback?q=${encodeURIComponent(teacherA.username)}`, { cookie: adminCookie });
    expect(search.json.items).toHaveLength(1);
    const searchNone = await api('/api/admin/feedback?q=不存在的关键词xyz', { cookie: adminCookie });
    expect(searchNone.json.items).toHaveLength(0);

    // 7) 处理结果同步回教师自己的工作区数据
    const mineAfter = await api('/api/feedback/mine', { cookie: teacherA.cookie });
    expect(mineAfter.json.items[0].status).toBe('reviewing');
    expect(mineAfter.json.items[0].devNote).toContain('正在补充');
  });
});