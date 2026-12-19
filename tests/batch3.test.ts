import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { closeServerSafely, removeDirSafely, restoreEnv, snapshotEnv } from './helpers/testEnv';
import { taskNeedsClassType } from '../shared/classContext';
import { isAssistantWorkspaceSession, isVisibleChatSession } from '../shared/session';
import { DEFAULT_SYSTEM_PROMPTS } from '../shared/agent/prompts';

const envSnapshot = snapshotEnv();
const realFetch = globalThis.fetch.bind(globalThis);

describe('第三批纯逻辑：班型按需追问、助手工作区不进聊天列表、提示词去地域限定', () => {
  it('普通短消息/问候不追问班型；观察、教案、玩教具等任务才需要班型', () => {
    expect(taskNeedsClassType({ text: '111' })).toBe(false);
    expect(taskNeedsClassType({ text: '你好' })).toBe(false);
    expect(taskNeedsClassType({ text: '谢谢' })).toBe(false);
    expect(taskNeedsClassType({ text: '在吗？' })).toBe(false);
    expect(taskNeedsClassType({ text: '保教工作中家园沟通有哪些基本原则？' })).toBe(false);
    expect(taskNeedsClassType({ text: '帮我观察记录一下这个孩子今天入园的表现' })).toBe(true);
    expect(taskNeedsClassType({ text: '我班原教案不太好用，帮我调整活动环节' })).toBe(true);
    expect(taskNeedsClassType({ text: '给我出一个小班防误吞 3D 玩教具图纸' })).toBe(true);
    expect(taskNeedsClassType({ text: '111', forceAssistant: true })).toBe(false);
    expect(taskNeedsClassType({ text: '帮我准备跟祖辈家长沟通的话术' })).toBe(true);
  });

  it('融合教研助手是独立工作区：不进聊天会话列表，历史伪会话也被隐藏', () => {
    expect(isVisibleChatSession({ kind: 'chat', title: '新教研记录' })).toBe(true);
    expect(isVisibleChatSession({ kind: 'assistant', title: '融合教研助手' })).toBe(false);
    expect(isVisibleChatSession({ title: '融合教研助手' })).toBe(false);
    expect(isAssistantWorkspaceSession({ kind: 'assistant', title: '任意标题' })).toBe(true);
    expect(isAssistantWorkspaceSession({ kind: 'chat', title: '融合教研助手' })).toBe(true);
  });

  it('默认系统提示词不再把产品限定为海南，使用“乡村普惠幼儿园”通用表述', () => {
    for (const text of Object.values(DEFAULT_SYSTEM_PROMPTS)) {
      expect(text).not.toContain('海南');
      expect(text).not.toContain('椰壳');
    }
    expect(DEFAULT_SYSTEM_PROMPTS['lesson-optimizer']).toContain('乡村普惠幼儿园');
    expect(DEFAULT_SYSTEM_PROMPTS['observation-tracker']).toContain('绝非临床医学诊断');
    expect(DEFAULT_SYSTEM_PROMPTS['toy-3d-studio']).toContain('35mm');
  });

  it('前端已删除评委入口/佐证/二维码/全局班型选择器，依赖中也移除 qrcode', () => {
    const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
    const app = read('web/src/App.tsx');
    const sidebar = read('web/src/components/chat/SidebarRail.tsx');
    const workspace = read('web/src/components/chat/ChatWorkspace.tsx');
    const settings = read('web/src/components/common/SettingsModal.tsx');
    const pkg = read('package.json');
    expect(app + sidebar).not.toContain('教研后台与评委佐证');
    expect(app).not.toContain('JudgeStudioView');
    expect(workspace).not.toContain('当前带班年龄段');
    expect(workspace).not.toContain('onChangeDefaultAgeGroup');
    expect(workspace).toContain('融合教研助手');
    expect(settings).not.toContain('qrcode');
    expect(settings).not.toContain('二维码');
    expect(pkg).not.toContain('"qrcode"');
    expect(pkg).not.toContain('@types/qrcode');
  });

  it('模型配置页已按决策开放网页录入 API Key（加密保存、不回显、不写 localStorage、无待决策提示）', () => {
    const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
    const panel = read('web/src/components/admin/ModelConfigPanel.tsx');
    const client = read('web/src/lib/modelConfigClient.ts');
    expect(panel).not.toContain('安全边界待决策');
    expect(panel).not.toContain('不开放网页录入');
    expect(panel).toContain('type="password"');
    expect(panel).toContain('clearApiKey');
    expect(panel).toContain('apiKeySource');
    expect(panel).not.toContain('localStorage.setItem');
    expect(client).toContain('apiKey?: string');
    expect(client).toContain('clearApiKey?: boolean');
    // 教师端视图不包含模型密钥输入
    const app = read('web/src/App.tsx');
    const admin = read('web/src/components/admin/AdminUsersView.tsx');
    expect(app + admin).not.toContain('model-api-key');
  });
});

describe('系统提示词服务端管理接口（/api/admin/system-prompts，仅开发者）', () => {
  let server: Server;
  let baseUrl = '';
  let dataDir = '';
  let adminCookie = '';
  let teacherCookie = '';

  async function api(route: string, opts: { method?: string; body?: unknown; cookie?: string } = {}) {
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
    return { status: res.status, json, text, cookie: (res.headers.getSetCookie()[0] ?? '').split(';')[0] };
  }

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-system-prompts-'));
    process.env.TRZP_DATA_DIR = dataDir;
    process.env.SESSION_SECRET = 'x'.repeat(32);
    delete process.env.DEEPSEEK_API_KEY;
    process.env.ADMIN_INIT_PASSWORD = 'admin123456';
    process.env.NODE_ENV = 'test';
    delete process.env.COOKIE_SECURE;
    delete process.env.TRUST_PROXY;

    vi.resetModules();
    const store = await import('../server/systemPrompts/store');
    store.resetSystemPromptsForTests();
    const { createApp } = await import('../server/app');
    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const admin = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'admin123456' }
    });
    adminCookie = admin.cookie;
    await api('/api/admin/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { username: 'sp-teacher', displayName: '提示词测试老师', role: 'teacher', password: '123456' }
    });
    const logged = await api('/api/auth/login', { method: 'POST', body: { username: 'sp-teacher', password: '123456' } });
    teacherCookie = logged.cookie;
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

  it('权限：未登录 401；教师不能查看/编辑/测试；只有开发者可管理', async () => {
    expect((await api('/api/admin/system-prompts')).status).toBe(401);
    expect((await api('/api/admin/system-prompts', { cookie: teacherCookie })).status).toBe(403);
    expect(
      (
        await api('/api/admin/system-prompts', {
          method: 'PUT',
          cookie: teacherCookie,
          body: { prompts: { 'observation-tracker': DEFAULT_SYSTEM_PROMPTS['observation-tracker'] } }
        })
      ).status
    ).toBe(403);
    expect(
      (await api('/api/admin/system-prompts/test', { method: 'POST', cookie: teacherCookie, body: {} })).status
    ).toBe(403);
  });

  it('开发者可查看默认提示词（无海南限定）、保存版本递增、重启/再次读取生效并校验非法内容', async () => {
    const initial = await api('/api/admin/system-prompts', { cookie: adminCookie });
    expect(initial.status).toBe(200);
    expect(initial.json.version).toBe(0);
    expect(JSON.stringify(initial.json.prompts)).not.toContain('海南');
    expect(JSON.stringify(initial.json.prompts)).not.toContain('椰壳');

    const nextObservation = `${DEFAULT_SYSTEM_PROMPTS['observation-tracker']}\n补充：先复述老师提供的客观事实，再给建议。`;
    const saved = await api('/api/admin/system-prompts', {
      method: 'PUT',
      cookie: adminCookie,
      body: { prompts: { 'observation-tracker': nextObservation } }
    });
    expect(saved.status).toBe(200);
    expect(saved.json.version).toBe(1);
    expect(saved.json.prompts['observation-tracker']).toContain('先复述老师提供的客观事实');
    expect(saved.json.updatedBy.username).toBe('admin');

    const fetched = await api('/api/admin/system-prompts', { cookie: adminCookie });
    expect(fetched.json.version).toBe(1);
    expect(fetched.json.prompts['observation-tracker']).toContain('先复述老师提供的客观事实');

    const noop = await api('/api/admin/system-prompts', {
      method: 'PUT',
      cookie: adminCookie,
      body: { prompts: { 'observation-tracker': nextObservation } }
    });
    expect(noop.json.version).toBe(1);

    // 测试数据：验证含地域限定的提示词会被 400 拒绝；不代表产品文案
    const withHainan = await api('/api/admin/system-prompts', {
      method: 'PUT',
      cookie: adminCookie,
      body: { prompts: { 'toy-3d-studio': `${DEFAULT_SYSTEM_PROMPTS['toy-3d-studio']}\n本产品只服务海南乡村幼儿园。` } }
    });
    expect(withHainan.status).toBe(400);
    expect(withHainan.json.message).toContain('乡村普惠幼儿园');

    const tooShort = await api('/api/admin/system-prompts', {
      method: 'PUT',
      cookie: adminCookie,
      body: { prompts: { 'toy-3d-studio': '太短' } }
    });
    expect(tooShort.status).toBe(400);

    const unknownKey = await api('/api/admin/system-prompts', {
      method: 'PUT',
      cookie: adminCookie,
      body: { prompts: { 'other-module': 'x'.repeat(100) } }
    });
    expect(unknownKey.status).toBe(400);
  });

  it('提示词测试接口：非法内容 400；合法内容在服务端无密钥时如实返回不可测试原因且不泄露任何密钥', async () => {
    // 测试数据：故意注入地域限定词，只用于验证提示词校验会拒绝“海南”等地域限定，不代表产品文案
    const invalid = await api('/api/admin/system-prompts/test', {
      method: 'POST',
      cookie: adminCookie,
      body: { prompts: { 'lesson-optimizer': `${DEFAULT_SYSTEM_PROMPTS['lesson-optimizer']}\n海南专属。` } }
    });
    expect(invalid.status).toBe(400);

    process.env.DEEPSEEK_API_KEY = 'sk-super-secret-probe';
    // 即使环境里有密钥，本测试临时删除，验证如实返回无法发起测试
    delete process.env.DEEPSEEK_API_KEY;
    const tested = await api('/api/admin/system-prompts/test', {
      method: 'POST',
      cookie: adminCookie,
      body: { prompts: DEFAULT_SYSTEM_PROMPTS, key: 'observation-tracker' }
    });
    expect(tested.status).toBe(200);
    expect(tested.json.ok).toBe(true);
    expect(tested.json.test.ok).toBe(false);
    expect(tested.json.test.message).toContain('DEEPSEEK_API_KEY');
    expect(tested.json.test.message).toContain('后台加密密钥 > 服务端环境变量 > 未配置');
    expect(tested.json.test.message).toContain('SESSION_SECRET');
    expect(tested.text).not.toContain('sk-super-secret-probe');
  });

  it('测试系统提示词的请求不跟随重定向：303 指向内网地址时零请求，返回 ok=false 且文案含“重定向”', async () => {
    const hitsA: string[] = [];
    const hitsB: string[] = [];

    // 服务 B：模拟内网/云元数据地址
    const serverB = http.createServer((req, res) => {
      hitsB.push(`${req.method} ${req.url}`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: '收到' } }] }));
    });
    await new Promise<void>((resolve) => serverB.listen(0, '127.0.0.1', () => resolve()));
    const portB = (serverB.address() as AddressInfo).port;

    // 服务 A：接口地址，对 /chat/completions 回 303，Location 指向服务 B
    const serverA = http.createServer((req, res) => {
      hitsA.push(`${req.method} ${req.url}`);
      res.writeHead(303, { Location: `http://127.0.0.1:${portB}/internal${req.url}` });
      res.end();
    });
    await new Promise<void>((resolve) => serverA.listen(0, '127.0.0.1', () => resolve()));
    const portA = (serverA.address() as AddressInfo).port;

    try {
      const saved = await api('/api/admin/model-config', {
        method: 'PUT',
        cookie: adminCookie,
        body: { baseUrl: `http://127.0.0.1:${portA}/v1`, apiKey: 'sk-system-prompt-probe-123456' }
      });
      expect(saved.status).toBe(200);

      const tested = await api('/api/admin/system-prompts/test', {
        method: 'POST',
        cookie: adminCookie,
        body: { prompts: DEFAULT_SYSTEM_PROMPTS, key: 'observation-tracker' }
      });
      expect(tested.status).toBe(200);
      expect(tested.json.ok).toBe(false);
      expect(tested.json.test.ok).toBe(false);
      expect(tested.json.message).toContain('重定向');
      expect(tested.json.test.message).toContain('重定向');
      expect(tested.text).not.toContain('sk-system-prompt-probe-123456');
      // 只发了那一次请求；跳转目标一个请求都没收到
      expect(hitsA).toEqual(['POST /v1/chat/completions']);
      expect(hitsB).toEqual([]);
    } finally {
      // 复位为公网地址并清掉本次写入的后台密钥，避免影响后续用例
      await api('/api/admin/model-config', {
        method: 'PUT',
        cookie: adminCookie,
        body: { baseUrl: 'https://api.new-provider.example/v1', clearApiKey: true }
      });
      serverA.closeAllConnections();
      serverB.closeAllConnections();
      await new Promise<void>((resolve) => serverA.close(() => resolve()));
      await new Promise<void>((resolve) => serverB.close(() => resolve()));
    }
  });
});

describe('模型连通性探查能力发现：只报供应商元数据确认的能力，不凭空声称档位', () => {
  const actor = { id: 'u1', username: 'admin', displayName: '管理员' };
  const probeDataDirs: string[] = [];

  afterEach(() => {
    delete process.env.DEEPSEEK_API_KEY;
    vi.resetModules();
  });

  afterAll(() => {
    for (const dir of probeDataDirs.splice(0)) removeDirSafely(dir);
  });

  async function loadStore() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-probe-cap-'));
    probeDataDirs.push(dir);
    process.env.TRZP_DATA_DIR = dir;
    const store = await import('../server/modelConfig/store');
    store.resetModelConfigForTests();
    return store;
  }

  it('行为实测判定思考强度档位：/models 元数据只作上下文与参考，不把元数据档位当作已支持', async () => {
    process.env.DEEPSEEK_API_KEY = 'sk-probe-secret';
    const store = await loadStore();
    const fetchImpl = vi.fn(async (url: any, init?: any) => {
      if (String(url).endsWith('/models')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'deepseek-chat',
                supported_thinking_levels: ['low', 'high', 'ultra'],
                context_length: 32000
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (!body.reasoning_effort) {
        return new Response(JSON.stringify({ choices: [{ message: { content: 'pong' } }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (body.reasoning_effort === 'low') {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: '1' }, finish_reason: 'stop' }],
            usage: { completion_tokens: 2, completion_tokens_details: { reasoning_tokens: 0 } }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ error: { message: 'invalid reasoning_effort' } }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }) as unknown as typeof fetch;

    const result = await store.probeModelConfig({ model: 'deepseek-chat' }, actor, { fetchImpl });
    expect(result.ok).toBe(true);
    expect(result.source).toBe('behavior_probe');
    expect(result.supportedThinkingLevels).toEqual(['low']);
    expect(result.supportedContextLengths).toEqual([8000, 16000, 32000]);
    expect(result.thinkingProbeResults.map((p) => p.level)).toEqual(['low', 'high', 'max', 'medium']);
    expect(result.thinkingProbeResults.map((p) => p.accepted)).toEqual([true, false, false, false]);
    const highProbe = result.thinkingProbeResults.find((p) => p.level === 'high');
    expect(highProbe?.outcome).toBe('rejected');
    expect(highProbe?.httpStatus).toBe(400);
    expect(typeof result.thinkingProbeResults[0].latencyMs).toBe('number');
    expect(result.note).toContain('行为实测已接受思考强度：low');
    expect(result.note).toContain('元数据已确认上下文档位');
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('sk-probe-secret');
    expect(serialized).not.toContain('只回复一个数字');
  });

  it('供应商未返回能力元数据时，仍按行为实测判定档位，元数据上下文为空', async () => {
    process.env.DEEPSEEK_API_KEY = 'sk-probe-secret';
    const store = await loadStore();
    const fetchImpl = vi.fn(async (url: any, init?: any) => {
      if (String(url).endsWith('/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'deepseek-chat' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (!body.reasoning_effort) {
        return new Response(JSON.stringify({ choices: [{ message: { content: 'pong' } }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (body.reasoning_effort === 'low') {
        return new Response(JSON.stringify({ choices: [{ message: { content: '1' } }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response('unsupported reasoning_effort', { status: 400 });
    }) as unknown as typeof fetch;

    const result = await store.probeModelConfig({ model: 'deepseek-chat' }, actor, { fetchImpl });
    expect(result.ok).toBe(true);
    expect(result.source).toBe('behavior_probe');
    expect(result.supportedThinkingLevels).toEqual(['low']);
    expect(result.supportedContextLengths).toEqual([]);
    expect(result.note).toContain('元数据未返回');
    expect(result.note).toContain('high 未通过实测');
  });
  it('探查优先使用草稿里待保存的 API Key，未填写时回退已保存密钥或服务端环境变量，且不泄露', async () => {
    process.env.DEEPSEEK_API_KEY = 'sk-env-only';
    process.env.SESSION_SECRET = 'x'.repeat(32);
    const store = await loadStore();
    const seenAuth: string[] = [];
    const fetchImpl = vi.fn(async (url: any, init?: any) => {
      seenAuth.push(String(init?.headers?.Authorization ?? ''));
      if (String(url).endsWith('/models')) {
        return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: 'pong' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }) as unknown as typeof fetch;

    // 草稿里填了待保存的新密钥：本次探查优先使用它，但不落盘、不进入响应或审计
    const draftKey = 'sk-draft-probe-key-123456';
    const result = await store.probeModelConfig(
      { model: 'deepseek-chat', apiKey: draftKey },
      actor,
      { fetchImpl }
    );
    expect(result.ok).toBe(true);
    expect(seenAuth.length).toBeGreaterThan(0);
    expect(seenAuth.every((h) => h === `Bearer ${draftKey}`)).toBe(true);
    expect(JSON.stringify(result)).not.toContain(draftKey);
    expect(JSON.stringify(result)).not.toContain('sk-env-only');

    // 未填写草稿密钥：回退服务端环境变量
    seenAuth.length = 0;
    const envResult = await store.probeModelConfig({ model: 'deepseek-chat' }, actor, { fetchImpl });
    expect(envResult.ok).toBe(true);
    expect(seenAuth.length).toBeGreaterThan(0);
    expect(seenAuth.every((h) => h === 'Bearer sk-env-only')).toBe(true);

    // 后台已保存密钥：优先于环境变量
    await store.saveModelConfig({ apiKey: 'sk-stored-probe-key-654321' }, actor);
    seenAuth.length = 0;
    const storedResult = await store.probeModelConfig({ model: 'deepseek-chat' }, actor, { fetchImpl });
    expect(storedResult.ok).toBe(true);
    expect(seenAuth.length).toBeGreaterThan(0);
    expect(seenAuth.every((h) => h === 'Bearer sk-stored-probe-key-654321')).toBe(true);
    const audit = store.getModelConfigAudit(20);
    expect(JSON.stringify(audit)).not.toContain('sk-stored-probe-key-654321');
    expect(JSON.stringify(audit)).not.toContain(draftKey);
    await store.saveModelConfig({ clearApiKey: true }, actor);
  });

  it('探查出站请求不跟随重定向：303 指向内网地址时零请求，ok=false 且 errorCategory 为 HTTP_3XX', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'test';
    const store = await loadStore();
    const hitsA: string[] = [];
    const hitsB: string[] = [];

    // 服务 B：模拟内网/云元数据地址
    const serverB = http.createServer((req, res) => {
      hitsB.push(`${req.method} ${req.url}`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'pong' } }] }));
    });
    await new Promise<void>((resolve) => serverB.listen(0, '127.0.0.1', () => resolve()));
    const portB = (serverB.address() as AddressInfo).port;

    // 服务 A：接口地址，对任何请求回 303，Location 指向服务 B
    const serverA = http.createServer((req, res) => {
      hitsA.push(`${req.method} ${req.url}`);
      res.writeHead(303, { Location: `http://127.0.0.1:${portB}/internal${req.url}` });
      res.end();
    });
    await new Promise<void>((resolve) => serverA.listen(0, '127.0.0.1', () => resolve()));
    const portA = (serverA.address() as AddressInfo).port;

    try {
      const result = await store.probeModelConfig(
        {
          model: 'deepseek-chat',
          baseUrl: `http://127.0.0.1:${portA}/v1`,
          apiKey: 'sk-probe-redirect-123456'
        },
        actor
      );
      expect(result.ok).toBe(false);
      expect(result.errorCategory).toBe('HTTP_3XX');
      expect(result.message).toContain('HTTP_3XX');
      expect(result.message).toContain('重定向');
      expect(JSON.stringify(result)).not.toContain('sk-probe-redirect-123456');
      // 遇到 3xx 立即停止：只发了连通性那一次请求，没有 /models 与思考档位探查
      expect(hitsA).toEqual(['POST /v1/chat/completions']);
      // 跳转目标一个请求都没收到
      expect(hitsB).toEqual([]);
    } finally {
      serverA.closeAllConnections();
      serverB.closeAllConnections();
      await new Promise<void>((resolve) => serverA.close(() => resolve()));
      await new Promise<void>((resolve) => serverB.close(() => resolve()));
      process.env.NODE_ENV = prevNodeEnv;
    }
  });

  it('后续探查（/models 与思考档位）遇到 3xx 同样立即停止并报 HTTP_3XX，跳转目标零请求', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'test';

    async function runScenario(
      decide: (url: string, body: string) => 'ok' | 'redirect'
    ): Promise<{ hitsA: string[]; hitsB: string[]; result: any }> {
      const store = await loadStore();
      const hitsA: string[] = [];
      const hitsB: string[] = [];

      const serverB = http.createServer((req, res) => {
        hitsB.push(`${req.method} ${req.url}`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: 'pong' } }] }));
      });
      await new Promise<void>((resolve) => serverB.listen(0, '127.0.0.1', () => resolve()));
      const portB = (serverB.address() as AddressInfo).port;

      const serverA = http.createServer((req, res) => {
        hitsA.push(`${req.method} ${req.url}`);
        let body = '';
        req.on('data', (chunk) => {
          body += String(chunk);
        });
        req.on('end', () => {
          if (decide(req.url ?? '', body) === 'redirect') {
            res.writeHead(303, { Location: `http://127.0.0.1:${portB}/internal${req.url}` });
            res.end();
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [{ id: 'deepseek-chat' }], choices: [{ message: { content: 'pong' } }] }));
        });
      });
      await new Promise<void>((resolve) => serverA.listen(0, '127.0.0.1', () => resolve()));
      const portA = (serverA.address() as AddressInfo).port;

      try {
        const result = await store.probeModelConfig(
          { model: 'deepseek-chat', baseUrl: `http://127.0.0.1:${portA}/v1`, apiKey: 'sk-probe-redirect-123456' },
          actor
        );
        return { hitsA, hitsB, result };
      } finally {
        serverA.closeAllConnections();
        serverB.closeAllConnections();
        await new Promise<void>((resolve) => serverA.close(() => resolve()));
        await new Promise<void>((resolve) => serverB.close(() => resolve()));
      }
    }

    try {
      // 场景一：连通性正常，/models 回 303 —— 不再继续思考档位探查
      const modelsRedirect = await runScenario((url) => (url.endsWith('/models') ? 'redirect' : 'ok'));
      expect(modelsRedirect.result.ok).toBe(false);
      expect(modelsRedirect.result.errorCategory).toBe('HTTP_3XX');
      expect(modelsRedirect.hitsA).toEqual(['POST /v1/chat/completions', 'GET /v1/models']);
      expect(modelsRedirect.hitsB).toEqual([]);

      // 场景二：连通性与 /models 正常，第一个思考档位探查回 303 —— 不再继续剩余档位
      const thinkingRedirect = await runScenario((_url, body) =>
        body.includes('reasoning_effort') ? 'redirect' : 'ok'
      );
      expect(thinkingRedirect.result.ok).toBe(false);
      expect(thinkingRedirect.result.errorCategory).toBe('HTTP_3XX');
      expect(thinkingRedirect.hitsA).toEqual([
        'POST /v1/chat/completions',
        'GET /v1/models',
        'POST /v1/chat/completions'
      ]);
      expect(thinkingRedirect.hitsB).toEqual([]);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }
  });
});
