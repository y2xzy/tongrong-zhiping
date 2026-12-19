import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_MAX_TOKENS,
  buildObservationOutputFromModel,
  callChatCompletions,
  callOpenAICompatible,
  runAgentModule
} from '../shared/agent/orchestrator';
import { runChatTurn } from '../shared/agent/chatEngine';
import { observationModelJson } from './helpers/mockModel';
import {
  MODEL_OUTPUT_TRUNCATED_MESSAGE,
  ModelOutputTruncatedError
} from '../shared/agent/errors';
import {
  getModelRuntimeDiagnostics,
  resetModelRuntimeDiagnosticsForTests
} from '../shared/agent/modelDiagnostics';
import { inferClassContext } from '../server/assistant/classInfer';
import { planAssistantTurn } from '../server/assistant/planner';
import { QueryRewriter } from '../server/kb/rewriter';
import type { LLMConfig } from '../shared/types';
import { removeDirSafely, restoreEnv, snapshotEnv } from './helpers/testEnv';

const ROOT = path.resolve(__dirname, '..');
const envSnapshot = snapshotEnv();

const BASE_CONFIG: LLMConfig = {
  baseUrl: 'https://model.test/v1',
  model: 'GLM-5.3-Flash',
  apiKey: 'sk-unit-secret-value-never-log',
  temperature: 0.3,
  printerBedMm: 200
};

function jsonResponse(content: string, extra: Record<string, unknown> = {}, status = 200): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content }, finish_reason: 'stop', ...(extra.choice ?? {}) }],
      ...(extra.usage ? { usage: extra.usage } : {})
    }),
    { status, headers: { 'Content-Type': 'application/json' } }
  );
}

function truncatedResponse(): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: '', reasoning_content: '内部思考内容不能写进日志' }, finish_reason: 'length' }],
      usage: { completion_tokens: 6144, completion_tokens_details: { reasoning_tokens: 6144 } }
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

function requestBody(fetchMock: ReturnType<typeof vi.fn>, index = 0): Record<string, any> {
  return JSON.parse(String(fetchMock.mock.calls[index][1]?.body ?? '{}'));
}

function modelLogLines(infoSpy: ReturnType<typeof vi.spyOn>): string[] {
  return infoSpy.mock.calls
    .map((args) => String(args[0]))
    .filter((line) => line.startsWith('[model-call]'));
}

const tempDirs: string[] = [];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  restoreEnv(envSnapshot);
  for (const dir of tempDirs.splice(0)) removeDirSafely(dir);
});

beforeEach(() => {
  resetModelRuntimeDiagnosticsForTests();
});

describe('思考强度进入请求体与发送开关', () => {
  it('请求体携带配置的 thinkingLevel，允许按次覆盖，默认档位为 low', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse('第一次'))
      .mockResolvedValueOnce(jsonResponse('第二次'))
      .mockResolvedValueOnce(jsonResponse('第三次'));
    vi.stubGlobal('fetch', fetchMock);

    await callChatCompletions({ ...BASE_CONFIG, thinkingLevel: 'high' }, [{ role: 'user', content: 'hi' }]);
    expect(requestBody(fetchMock, 0).reasoning_effort).toBe('high');

    await callChatCompletions(
      { ...BASE_CONFIG, thinkingLevel: 'high' },
      [{ role: 'user', content: 'hi' }],
      { reasoningEffort: 'max', maxTokens: 256 }
    );
    expect(requestBody(fetchMock, 1).reasoning_effort).toBe('max');

    await callChatCompletions({ ...BASE_CONFIG }, [{ role: 'user', content: 'hi' }]);
    expect(requestBody(fetchMock, 2).reasoning_effort).toBe('low');
  });

  it('sendReasoningEffort 关闭时不发送 reasoning_effort', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse('ok'));
    vi.stubGlobal('fetch', fetchMock);

    await callChatCompletions(
      { ...BASE_CONFIG, thinkingLevel: 'high', sendReasoningEffort: false },
      [{ role: 'user', content: 'hi' }]
    );
    const body = requestBody(fetchMock);
    expect('reasoning_effort' in body).toBe(false);
    expect(body.max_tokens).toBe(DEFAULT_MAX_TOKENS);
  });
});

describe('输出上限 maxTokens 使用配置值', () => {
  it('callOpenAICompatible 使用配置 maxTokens，缺省为 8192', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse('一'))
      .mockResolvedValueOnce(jsonResponse('二'));
    vi.stubGlobal('fetch', fetchMock);

    expect(DEFAULT_MAX_TOKENS).toBe(8192);

    await callOpenAICompatible({ ...BASE_CONFIG, maxTokens: 2048 } as LLMConfig, 'system', 'user');
    expect(requestBody(fetchMock, 0).max_tokens).toBe(2048);

    await callOpenAICompatible(BASE_CONFIG, 'system', 'user');
    expect(requestBody(fetchMock, 1).max_tokens).toBe(8192);
  });

  it('小额度调用的显式 maxTokens 覆盖后台配置', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse('ok'));
    vi.stubGlobal('fetch', fetchMock);

    await callChatCompletions(
      { ...BASE_CONFIG, maxTokens: 4096, thinkingLevel: 'max' },
      [{ role: 'user', content: 'hi' }],
      { maxTokens: 160, reasoningEffort: 'low' }
    );
    const body = requestBody(fetchMock);
    expect(body.max_tokens).toBe(160);
    expect(body.reasoning_effort).toBe('low');
  });
});

describe('reasoning_effort 被 HTTP 400 拒绝时去掉参数重试一次', () => {
  it('仅重试一次，第二次不再携带 reasoning_effort，并记录 reasoning_effort_rejected 与开发者提示', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('invalid reasoning_effort', { status: 400 }))
      .mockResolvedValueOnce(jsonResponse('重试成功'));
    vi.stubGlobal('fetch', fetchMock);
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    const result = await callChatCompletions(
      { ...BASE_CONFIG, thinkingLevel: 'high', maxTokens: 1024 },
      [{ role: 'user', content: '这是一段绝不能被写进日志的观察原文' }],
      { requestId: 'req_reasoning_400', feature: 'observation' }
    );

    expect(result).toBe('重试成功');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(requestBody(fetchMock, 0).reasoning_effort).toBe('high');
    expect('reasoning_effort' in requestBody(fetchMock, 1)).toBe(false);

    const lines = modelLogLines(infoSpy);
    expect(lines).toHaveLength(1);
    const meta = JSON.parse(lines[0].replace('[model-call] ', ''));
    expect(meta).toMatchObject({
      requestId: 'req_reasoning_400',
      feature: 'observation',
      retryCount: 1,
      finalErrorCategory: 'OK',
      reasoning_effort_rejected: true
    });
    expect(lines[0]).not.toContain('sk-unit-secret');
    expect(lines[0]).not.toContain('观察原文');
    expect(lines[0]).not.toContain('重试成功');

    const diagnostics = getModelRuntimeDiagnostics();
    expect(diagnostics.reasoningEffortRejected).toBe(true);
    expect(diagnostics.reasoningEffortRejectedModel).toBe('GLM-5.3-Flash');
    expect(diagnostics.reasoningEffortRejectedMessage).toContain('当前模型不接受思考强度参数，建议关闭发送');
  });

  it('去掉参数后仍返回 400 时只请求两次，不再循环重试', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('still bad', { status: 400 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);

    const error = await callChatCompletions({ ...BASE_CONFIG, thinkingLevel: 'high' }, [
      { role: 'user', content: 'hi' }
    ]).catch((e) => e);

    expect(error.code).toBe('HTTP_4XX');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect('reasoning_effort' in requestBody(fetchMock, 1)).toBe(false);
  });
});

describe('finish_reason=length 时无论正文是否为空都返回独立截断错误', () => {
  it('抛出 MODEL_OUTPUT_TRUNCATED，只调用模型一次，并记录截断诊断字段', async () => {
    const fetchMock = vi.fn().mockResolvedValue(truncatedResponse());
    vi.stubGlobal('fetch', fetchMock);
    const onModelCall = vi.fn();
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    const error = await callChatCompletions(
      { ...BASE_CONFIG, thinkingLevel: 'max', maxTokens: 6144 },
      [{ role: 'user', content: '观察原文-不进入日志' }],
      { onModelCall, requestId: 'req_truncated', feature: 'observation' }
    ).catch((e) => e);

    expect(error).toBeInstanceOf(ModelOutputTruncatedError);
    expect(error.code).toBe('MODEL_OUTPUT_TRUNCATED');
    expect(error.message).toBe(MODEL_OUTPUT_TRUNCATED_MESSAGE);
    expect(error.message).toContain('在线模型把输出额度用在了思考上，没有写出结果');
    expect(error.message).toContain('把思考强度调到省电');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onModelCall).toHaveBeenCalledTimes(1);

    const lines = modelLogLines(infoSpy);
    expect(lines).toHaveLength(1);
    const meta = JSON.parse(lines[0].replace('[model-call] ', ''));
    expect(meta).toMatchObject({
      requestId: 'req_truncated',
      feature: 'observation',
      httpStatus: 200,
      retryCount: 0,
      finalErrorCategory: 'MODEL_OUTPUT_TRUNCATED',
      finish_reason: 'length',
      completion_tokens: 6144,
      reasoning_tokens: 6144,
      content_len: 0,
      reasoning_effort: 'max',
      max_tokens: 6144
    });
    expect(lines[0]).not.toContain('sk-unit-secret');
    expect(lines[0]).not.toContain('观察原文');
    expect(lines[0]).not.toContain('内部思考内容');
  });

  it('正文非空但 finish_reason=length（半截 JSON）时 generateModuleOutput 仍只调用一次模型并返回 MODEL_OUTPUT_TRUNCATED', async () => {
    const partial = '{"module":"observation-tracker","objectiveFacts":["半截内容但没有写完';
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: partial }, finish_reason: 'length' }],
          usage: { completion_tokens: 8192, completion_tokens_details: { reasoning_tokens: 5827 } }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    vi.stubGlobal('fetch', fetchMock);
    const onModelCall = vi.fn();
    const events: Array<{ summary: string }> = [];
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    const run = runAgentModule(
      {
        module: 'observation-tracker',
        input: {
          childAlias: '乐乐',
          ageGroup: '3-4',
          playZone: '建构区',
          selectedTags: [],
          rawText: '今天上午乐乐一个人在建构区把积木排成一长排，持续十五分钟，并邀请同伴把小汽车从桥上推过去。'
        }
      },
      {
        llmConfig: { ...BASE_CONFIG, thinkingLevel: 'max', maxTokens: 8192 },
        onModelCall,
        onStageEvent: (event) => events.push({ summary: event.summary }),
        requestId: 'req_partial_truncated'
      }
    );

    const error = await run.catch((e) => e);
    expect(error).toBeInstanceOf(ModelOutputTruncatedError);
    expect(error.code).toBe('MODEL_OUTPUT_TRUNCATED');
    expect(error.message).toBe(MODEL_OUTPUT_TRUNCATED_MESSAGE);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onModelCall).toHaveBeenCalledTimes(1);
    expect(events.some((e) => e.summary.includes('正在请求模型修复'))).toBe(false);

    const lines = modelLogLines(infoSpy);
    expect(lines).toHaveLength(1);
    const meta = JSON.parse(lines[0].replace('[model-call] ', ''));
    expect(meta).toMatchObject({
      requestId: 'req_partial_truncated',
      feature: 'observation-tracker',
      retryCount: 0,
      finalErrorCategory: 'MODEL_OUTPUT_TRUNCATED',
      finish_reason: 'length',
      content_len: partial.length,
      reasoning_effort: 'max',
      max_tokens: 8192
    });
    expect(lines[0]).not.toContain('sk-unit-secret');
    expect(lines[0]).not.toContain('半截内容');
  });

  it('finish_reason=stop 与 finish_reason 缺失均按正常返回，缺失时按 stop 记录', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse('{"ok":1}'))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":2}' } }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      );
    vi.stubGlobal('fetch', fetchMock);
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    await expect(
      callChatCompletions(BASE_CONFIG, [{ role: 'user', content: 'hi' }])
    ).resolves.toBe('{"ok":1}');
    await expect(
      callChatCompletions(BASE_CONFIG, [{ role: 'user', content: 'hi' }])
    ).resolves.toBe('{"ok":2}');

    const lines = modelLogLines(infoSpy);
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0].replace('[model-call] ', ''))).toMatchObject({
      finish_reason: 'stop',
      finalErrorCategory: 'OK',
      retryCount: 0
    });
    expect(JSON.parse(lines[1].replace('[model-call] ', ''))).toMatchObject({
      finish_reason: 'stop',
      finalErrorCategory: 'OK',
      retryCount: 0
    });
  });

  it('画布微调在正文为空且 reasoning_content 含 JSON 对象时不得把思考内容当结果', async () => {
    const activeArtifact = buildObservationOutputFromModel(
      observationModelJson({ childAlias: '小禾', parentScript: '家长您好，我们一起观察小禾的进步。' }),
      {
        childAlias: '小禾',
        ageGroup: '2-3',
        playZone: '游戏活动',
        rawText: '种植角活动时，小禾蹲在花盆边摸泥土，抬头看老师并指着刚冒出的芽说话。',
        selectedTags: []
      },
      []
    );
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: '',
                reasoning_content: '{"replyText":"思考里的伪结果","patch":{"parentScript":"伪补丁"}}'
              },
              finish_reason: 'stop'
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    vi.stubGlobal('fetch', fetchMock);
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    const error = await runChatTurn(
      { message: '把家长话术改得更温和一点', history: [], activeArtifact },
      { llmConfig: { ...BASE_CONFIG, thinkingLevel: 'high' }, requestId: 'req_refine_reasoning' }
    ).catch((e) => e);

    expect(error).toMatchObject({ code: 'MODEL_OUTPUT_INVALID' });
    expect(String(error.message)).not.toContain('思考里的伪结果');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const lines = modelLogLines(infoSpy);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0].replace('[model-call] ', ''))).toMatchObject({
      feature: 'chat-refine',
      finalErrorCategory: 'MODEL_OUTPUT_INVALID',
      retryCount: 0,
      content_len: 0
    });
  });
  it('generateModuleOutput 遇截断不再用相同参数重试（runAgentModule 只请求一次）', async () => {
    const fetchMock = vi.fn().mockResolvedValue(truncatedResponse());
    vi.stubGlobal('fetch', fetchMock);
    const onModelCall = vi.fn();
    const events: Array<{ summary: string }> = [];
    vi.spyOn(console, 'info').mockImplementation(() => undefined);

    const run = runAgentModule(
      {
        module: 'observation-tracker',
        input: {
          childAlias: '乐乐',
          ageGroup: '3-4',
          playZone: '建构区',
          selectedTags: [],
          rawText: '今天上午乐乐一个人在建构区把积木排成一长排，持续十五分钟，并邀请同伴把小汽车从桥上推过去。'
        }
      },
      {
        llmConfig: { ...BASE_CONFIG, thinkingLevel: 'low' },
        onModelCall,
        onStageEvent: (event) => events.push({ summary: event.summary })
      }
    );

    await expect(run).rejects.toBeInstanceOf(ModelOutputTruncatedError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onModelCall).toHaveBeenCalledTimes(1);
    expect(requestBody(fetchMock, 0).reasoning_effort).toBe('low');
    expect(events.some((e) => e.summary.includes('正在请求模型修复'))).toBe(false);
  });
});

describe('存量 medium 配置迁移为 low 并写审计', () => {
  it('加载旧配置后生效值为 low，版本 +1 并生成 migrate 审计记录', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-thinking-migrate-'));
    tempDirs.push(dir);
    process.env.TRZP_DATA_DIR = dir;
    process.env.SESSION_SECRET = 'x'.repeat(32);
    delete process.env.DEEPSEEK_API_KEY;
    fs.writeFileSync(
      path.join(dir, 'model-config.json'),
      JSON.stringify({
        version: 3,
        updatedAt: '2026-12-18T00:00:00.000Z',
        updatedBy: { id: 'u_admin', username: 'admin', displayName: '管理员' },
        model: 'GLM-5.3-Flash',
        baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
        temperature: 0.3,
        timeoutMs: 60000,
        maxTokens: 8192,
        thinkingLevel: 'medium',
        contextLength: 16000
      }),
      'utf8'
    );

    vi.resetModules();
    const store = await import('../server/modelConfig/store');
    store.resetModelConfigForTests();

    const effective = store.getEffectiveLLMConfig();
    expect(effective.thinkingLevel).toBe('low');
    expect(effective.sendReasoningEffort).toBe(true);
    expect(effective.maxTokens).toBe(8192);

    const stored = JSON.parse(fs.readFileSync(path.join(dir, 'model-config.json'), 'utf8'));
    expect(stored.version).toBe(4);
    expect(stored.thinkingLevel).toBe('low');
    expect(stored.sendReasoningEffort).toBe(true);
    expect(stored.updatedBy.username).toBe('system');

    const audit = store.getModelConfigAudit(10);
    expect(audit[0]).toMatchObject({
      action: 'migrate',
      version: 4,
      byUsername: 'system',
      changedFields: ['thinkingLevel']
    });
    expect(audit[0].note).toContain('medium');
    expect(audit[0].note).toContain('low');
  });
});

describe('小额度调用固定使用 low', () => {
  it('班型推断、规划器、知识库改写器在配置为 high 时仍显式发送 low', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const target = String(url);
      if (target.includes('/kb.test/')) {
        return jsonResponse('{"terms":["融合教育"]}');
      }
      if (target.includes('/planner.test/')) {
        return jsonResponse(
          JSON.stringify({ schemaVersion: 'assistant-plan-v1', intent: 'single', steps: [], missing: [], reply: '' })
        );
      }
      return jsonResponse('{"classType":"small","className":null,"classCount":1,"confidence":0.9,"evidence":"小班"}');
    });
    vi.stubGlobal('fetch', fetchMock);

    await inferClassContext(
      { message: '我带小班' },
      { llmConfig: { ...BASE_CONFIG, baseUrl: 'https://class.test/v1', thinkingLevel: 'high' } }
    );
    const classBody = requestBody(fetchMock, 0);
    expect(classBody.reasoning_effort).toBe('low');
    expect(classBody.max_tokens).toBe(200);

    await planAssistantTurn(
      { message: '帮我看看这份教案' },
      { llmConfig: { ...BASE_CONFIG, baseUrl: 'https://planner.test/v1', thinkingLevel: 'high' } }
    );
    const plannerBody = requestBody(fetchMock, 1);
    expect(plannerBody.reasoning_effort).toBe('low');
    expect(plannerBody.max_tokens).toBe(1500);

    const fetchImpl = vi.fn(async () =>
      jsonResponse('{"terms":["融合教育"]}')
    ) as unknown as typeof fetch;
    const rewriter = new QueryRewriter({
      enabled: true,
      apiKey: 'sk-rewrite-test',
      baseUrl: 'https://kb.test/v1',
      fetchImpl
    });
    await rewriter.rewrite('怎么帮助孩子参与游戏');
    const rewriteBody = JSON.parse(String((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1]?.body));
    expect(rewriteBody.reasoning_effort).toBe('low');
    expect(rewriteBody.max_tokens).toBe(160);
  });

  it('聊天追问、澄清、模型测试接口的调用点均显式写死 low', () => {
    const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
    const chatEngine = read('shared/agent/chatEngine.ts');
    expect(chatEngine).toContain("maxTokens: 1200, reasoningEffort: 'low'");
    expect(chatEngine).toContain("maxTokens: 4096, reasoningEffort: 'low'");
    const app = read('server/app.ts');
    expect(app).toContain("maxTokens: 512,\n          reasoningEffort: 'low'");
    const planner = read('server/assistant/planner.ts');
    expect(planner).toContain("reasoningEffort: 'low'");
    const classInfer = read('server/assistant/classInfer.ts');
    expect(classInfer).toContain("reasoningEffort: 'low'");
    const rewriter = read('server/kb/rewriter.ts');
    expect(rewriter).toContain("reasoning_effort: 'low'");
  });
});

describe('行为探查实测四档并对保存进行拒绝', () => {
  async function loadStoreWithDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-thinking-probe-'));
    tempDirs.push(dir);
    process.env.TRZP_DATA_DIR = dir;
    process.env.SESSION_SECRET = 'x'.repeat(32);
    process.env.DEEPSEEK_API_KEY = 'sk-probe-secret-never-log';
    vi.resetModules();
    const store = await import('../server/modelConfig/store');
    store.resetModelConfigForTests();
    return { store, dir };
  }

  it('分别携带 low/high/max/medium 探查，记录接受/拒绝与耗时，只把实测接受档位列为支持', async () => {
    const { store, dir } = await loadStoreWithDir();
    const chatBodies: Array<Record<string, any>> = [];
    const fetchImpl = vi.fn(async (url: any, init?: any) => {
      if (String(url).endsWith('/models')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'GLM-5.3-Flash',
                supported_thinking_levels: ['medium', 'high'],
                context_length: 16000
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      const body = JSON.parse(String(init?.body ?? '{}'));
      chatBodies.push(body);
      if (!body.reasoning_effort) {
        return jsonResponse('pong');
      }
      if (body.reasoning_effort === 'medium') {
        return new Response(JSON.stringify({ error: { message: 'invalid reasoning_effort' } }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '1' }, finish_reason: 'stop' }],
          usage: {
            completion_tokens: 2,
            completion_tokens_details: { reasoning_tokens: body.reasoning_effort === 'high' ? 5 : 0 }
          }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as unknown as typeof fetch;

    const actor = { id: 'u1', username: 'admin', displayName: '管理员' };
    const result = await store.probeModelConfig(
      { model: 'GLM-5.3-Flash', baseUrl: 'https://probe.example/v1' },
      actor,
      { fetchImpl }
    );

    expect(result.ok).toBe(true);
    expect(result.source).toBe('behavior_probe');
    expect(result.supportedThinkingLevels).toEqual(['low', 'high', 'max']);
    expect(result.supportedContextLengths).toEqual([8000, 16000]);
    expect(result.thinkingProbeResults.map((p) => p.level)).toEqual(['low', 'high', 'max', 'medium']);
    expect(result.thinkingProbeResults.map((p) => p.accepted)).toEqual([true, true, true, false]);
    const mediumProbe = result.thinkingProbeResults.find((p) => p.level === 'medium');
    expect(mediumProbe).toMatchObject({ accepted: false, outcome: 'rejected', httpStatus: 400 });
    const highProbe = result.thinkingProbeResults.find((p) => p.level === 'high');
    expect(highProbe).toMatchObject({ accepted: true, outcome: 'accepted', reasoningTokens: 5, httpStatus: 200 });
    expect(typeof highProbe?.latencyMs).toBe('number');

    // 1 次 ping + 4 档行为探查，行为探查使用固定极短问题和 16 token 额度
    expect(chatBodies).toHaveLength(5);
    expect('reasoning_effort' in chatBodies[0]).toBe(false);
    const probeBodies = chatBodies.slice(1);
    expect(probeBodies.map((b) => b.reasoning_effort)).toEqual(['low', 'high', 'max', 'medium']);
    for (const body of probeBodies) {
      expect(body.max_tokens).toBe(16);
      expect(body.temperature).toBe(0);
      expect(body.messages[0].content).toBe('只回复一个数字：1');
    }

    // 探查结果与审计不记录密钥和探查问题正文
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('sk-probe-secret');
    expect(serialized).not.toContain('只回复一个数字');
    const auditText = fs.readFileSync(path.join(dir, 'model-config-audit.json'), 'utf8');
    expect(auditText).not.toContain('sk-probe-secret');
    expect(auditText).not.toContain('只回复一个数字');
    expect(auditText).toContain('thinkingProbeResults');
  });

  it('保存时拒绝实测不接受的档位并说明原因；关闭发送参数或换成实测支持档位可保存', async () => {
    const { store } = await loadStoreWithDir();
    const fetchImpl = vi.fn(async (url: any, init?: any) => {
      if (String(url).endsWith('/models')) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (!body.reasoning_effort || body.reasoning_effort === 'low') {
        return jsonResponse('1');
      }
      return new Response('unsupported reasoning_effort', { status: 400 });
    }) as unknown as typeof fetch;

    const actor = { id: 'u1', username: 'admin', displayName: '管理员' };
    const probe = await store.probeModelConfig(
      { model: 'GLM-5.3-Flash', baseUrl: 'https://probe-only-low.example/v1' },
      actor,
      { fetchImpl }
    );
    expect(probe.supportedThinkingLevels).toEqual(['low']);
    expect(probe.thinkingProbeResults.find((p) => p.level === 'high')).toMatchObject({
      accepted: false,
      outcome: 'rejected',
      httpStatus: 400
    });

    let rejected: unknown = null;
    try {
      store.saveModelConfig(
        { model: 'GLM-5.3-Flash', baseUrl: 'https://probe-only-low.example/v1', thinkingLevel: 'high' },
        actor
      );
    } catch (e) {
      rejected = e;
    }
    expect(rejected).toBeInstanceOf(store.ModelConfigValidationError);
    expect((rejected as InstanceType<typeof store.ModelConfigValidationError>).field).toBe('thinkingLevel');
    expect((rejected as Error).message).toContain('该模型实测不接受思考强度 high（HTTP 400）');
    expect((rejected as Error).message).toContain('请选择实测支持的档位，或关闭“发送思考强度参数”');

    const savedLow = store.saveModelConfig(
      { model: 'GLM-5.3-Flash', baseUrl: 'https://probe-only-low.example/v1', thinkingLevel: 'low' },
      actor
    );
    expect(savedLow.thinkingLevel).toBe('low');
    expect(savedLow.sendReasoningEffort).toBe(true);

    // 关闭发送后档位不进入请求，不被实测拦截
    const savedDisabled = store.saveModelConfig(
      { thinkingLevel: 'high', sendReasoningEffort: false },
      actor
    );
    expect(savedDisabled.thinkingLevel).toBe('high');
    expect(savedDisabled.sendReasoningEffort).toBe(false);
  });
});
