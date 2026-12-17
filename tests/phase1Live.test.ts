import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AssessmentWizard } from '../web/src/components/chat/AssessmentWizard';
import { executeChatTurn } from '../web/src/lib/agentClient';
import { resolveLLMConfig } from '../server/llmConfig';
import { runChatTurn } from '../shared/agent/chatEngine';
import { DEFAULT_SYSTEM_PROMPTS } from '../shared/agent/prompts';
import cases from '../shared/data/demo_cases.json';
import type { ChatTurnRequest } from '../shared/types';

const request: ChatTurnRequest = {
  message: '小班音乐《小星星》\n活动目标：听辨节奏。\n活动过程：敲打铃鼓，请幼儿轮流登台唱歌。',
  preferredIntent: 'lesson-optimizer', ageGroupHint: '3-4', specialNeedsNote: '听觉敏感，怕大声',
  history: [], photoDataUrl: 'data:image/png;base64,dummy'
};
const server = { DEEPSEEK_API_KEY: 'test-server', LLM_BASE_URL: 'https://model.invalid/v1', LLM_MODEL: 'test-model' };
const llmConfig = resolveLLMConfig({ mode: 'live', apiKey: ' ', baseUrl: 'https://stale.invalid' }, server);
const valid = '{"optimizedSections":[{"original":"原导入与操作环节片段","optimized":"在线方案：先用丝巾跟拍"}]}';
const completion = (content: string) => Response.json({ choices: [{ message: { content } }] });

afterEach(() => vi.unstubAllGlobals());

describe('生成活动建议与示例数据', () => {
  it('renders the initial lesson wizard with every support tag unchecked', () => {
    const html = renderToStaticMarkup(createElement(AssessmentWizard, {
      mode: 'lesson', sending: false, onCancel: vi.fn(), onSubmit: vi.fn()
    }));
    expect(html).toMatch(/aria-pressed="false"[^>]*>情绪冲动或容易推打同伴/);
    expect(html.match(/aria-pressed="false"/g)?.length).toBeGreaterThanOrEqual(5);
  });

  it('keeps the color lesson, linked toy and both comparison sessions in 小班', () => {
    const examples = [...cases.lessonPresets, ...cases.toy3dPresets, ...cases.comparisonCases]
      .filter(item => JSON.stringify(item).includes('认识红色和黄色'));
    expect(examples.map(item => item.ageGroup)).toEqual(['3-4', '3-4', '3-4', '3-4']);
  });

  it('uses the server model, locally repairs JSON and keeps the original source text', async () => {
    const fetchMock = vi.fn().mockResolvedValue(completion(valid.slice(0, -1) + ',}'));
    vi.stubGlobal('fetch', fetchMock);
    const result = await runChatTurn(request, { llmConfig });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe('https://model.invalid/v1/chat/completions');
    expect(options.headers.Authorization).toBe('Bearer test-server');
    expect(JSON.parse(options.body).model).toBe('test-model');
    expect(options.body).not.toContain('base64');
    expect(result.modeUsed).toBe('live');
    if (result.artifact?.module !== 'lesson-optimizer') throw Error('未生成教案');
    expect(result.artifact.ageGroup).toBe('3-4');
    const section = result.artifact.optimizedSections[0];
    expect(section.optimized).toContain('在线方案');
    expect(section.original).toBeTruthy();
    expect(request.message).toContain(section.original);
    expect(result.structuredBlocks?.parentTip).not.toMatch(/推人|手推/);
  });

  it.each(['{invalid', '{}'])('retries unusable output %s once using the explicit client configuration', async bad => {
    const fetchMock = vi.fn().mockResolvedValueOnce(completion(bad)).mockResolvedValueOnce(completion(valid));
    vi.stubGlobal('fetch', fetchMock);
    const config = resolveLLMConfig({ mode: 'live', apiKey: 'client', baseUrl: 'https://client.invalid' }, server);
    const result = await runChatTurn(request, { llmConfig: config });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe('https://client.invalid/chat/completions');
    expect(fetchMock.mock.calls[1][1].body).toContain('重新输出');
    expect(result.modeUsed).toBe('live');
    expect(result.artifact?.fallbackReason).toBeUndefined();
  });

  it('logs the reason after exhausted retries and on HTTP errors', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(completion('bad')).mockResolvedValueOnce(completion('bad'))
      .mockResolvedValueOnce(new Response('quota', { status: 429 }));
    vi.stubGlobal('fetch', fetchMock);
    const bad = await runChatTurn(request, { llmConfig });
    expect(bad.modeUsed).toBe('offline');
    expect(bad.artifact?.fallbackReason).toMatch(/JSON.*重试/);
    const quota = await runChatTurn(request, { llmConfig });
    expect(quota.artifact?.fallbackReason).toContain('HTTP 429');
    expect(quota.stages.some(s => s.status === 'warn' && s.summary.includes('429'))).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('keeps explicit offline mode and records backend transport failures in browser recovery', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('unavailable', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);
    await runChatTurn(request, { llmConfig: resolveLLMConfig({ mode: 'offline' }, server) });
    expect(fetchMock).not.toHaveBeenCalled();
    const result = await executeChatTurn({ request, llmConfig: { ...llmConfig, apiKey: '' },
      customPrompts: DEFAULT_SYSTEM_PROMPTS, customKnowledge: [], onStageEvent: vi.fn() });
    expect(result.artifact?.fallbackReason).toContain('HTTP 503');
    expect(result.stages[0].status).toBe('warn');
  });
});
