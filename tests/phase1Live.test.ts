import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AssessmentWizard } from '../web/src/components/chat/AssessmentWizard';
import { resolveLLMConfig } from '../server/llmConfig';
import { AgentUnavailableError, ModelOutputError } from '../shared/agent/errors';
import { runChatTurn } from '../shared/agent/chatEngine';
import cases from '../shared/data/demo_cases.json';
import type { ChatTurnRequest } from '../shared/types';
import { lessonModelJson, mockModelSequence } from './helpers/mockModel';

const request: ChatTurnRequest = {
  message: '小班音乐《小星星》\n活动目标：听辨节奏。\n活动过程：敲打铃鼓，请幼儿轮流登台唱歌。',
  preferredIntent: 'lesson-optimizer',
  ageGroupHint: '3-4',
  specialNeedsNote: '听觉敏感，怕大声',
  history: [],
  photoDataUrl: 'data:image/png;base64,dummy'
};
const server = {
  DEEPSEEK_API_KEY: 'test-server',
  LLM_BASE_URL: 'https://model.invalid/v1',
  LLM_MODEL: 'test-model'
};
const llmConfig = resolveLLMConfig({ apiKey: ' ', baseUrl: 'https://stale.invalid' }, server);
const modelJson = lessonModelJson({
  optimizedSections: [
    {
      title: '一、导入',
      original: '活动过程：敲打铃鼓，请幼儿轮流登台唱歌。',
      optimized: '在线方案：先用丝巾跟拍，再邀请愿意的孩子登台。',
      scaffolds: ['先旁观 30 秒'],
      ruralMaterials: '旧布条丝巾',
      emergencyTip: '孩子捂耳时停下铃鼓。'
    }
  ]
});

afterEach(() => vi.unstubAllGlobals());

describe('生成活动建议与示例数据', () => {
  it('renders the initial lesson wizard with every support tag unchecked', () => {
    const html = renderToStaticMarkup(
      createElement(AssessmentWizard, {
        mode: 'lesson',
        sending: false,
        onCancel: vi.fn(),
        onSubmit: vi.fn()
      })
    );
    expect(html).toMatch(/aria-pressed="false"[^>]*>情绪冲动或容易推打同伴/);
    expect(html.match(/aria-pressed="false"/g)?.length).toBeGreaterThanOrEqual(5);
  });

  it('keeps the color lesson, linked toy and both comparison sessions in 小班', () => {
    const examples = [...cases.lessonPresets, ...cases.toy3dPresets, ...cases.comparisonCases].filter((item) =>
      JSON.stringify(item).includes('认识红色和黄色')
    );
    expect(examples.map((item) => item.ageGroup)).toEqual(['3-4', '3-4', '3-4', '3-4']);
  });

  it('uses the server model, locally repairs JSON and keeps the original source text', async () => {
    const messy = '```json\n' + JSON.stringify(modelJson).slice(0, -1) + ',}\n```';
    const fetchMock = mockModelSequence([messy]);
    const result = await runChatTurn(request, { llmConfig });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe('https://model.invalid/v1/chat/completions');
    expect(options.headers.Authorization).toBe('Bearer test-server');
    expect(JSON.parse(options.body).model).toBe('test-model');
    expect(options.body).not.toContain('base64');
    if (result.artifact?.module !== 'lesson-optimizer') throw Error('未生成教案');
    expect(result.artifact.ageGroup).toBe('3-4');
    const section = result.artifact.optimizedSections[0];
    expect(section.optimized).toContain('在线方案');
    expect(section.original).toBeTruthy();
    expect(request.message).toContain(section.original);
    expect(result.structuredBlocks?.parentTip).not.toMatch(/推人|手推/);
  });

  it('retries unusable output once using the explicit client configuration', async () => {
    const fetchMock = mockModelSequence(['{invalid', modelJson]);
    const config = resolveLLMConfig({ apiKey: 'client', baseUrl: 'https://client.invalid' }, server);
    const result = await runChatTurn(request, { llmConfig: config });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe('https://client.invalid/chat/completions');
    expect(fetchMock.mock.calls[1][1].body).toContain('重新输出');
    expect(result.artifact?.module).toBe('lesson-optimizer');
  });

  it('throws ModelOutputError after two unusable outputs', async () => {
    const fetchMock = mockModelSequence(['没给 JSON', '还是没给 JSON']);
    await expect(runChatTurn(request, { llmConfig })).rejects.toBeInstanceOf(ModelOutputError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('throws AgentUnavailableError on HTTP 429 after one safety retry with a clear warn stage', async () => {
    const fetchMock = mockModelSequence([
      new Response('quota', { status: 429 }),
      new Response('quota', { status: 429 })
    ]);
    const error = await runChatTurn(request, { llmConfig }).catch((e) => e);
    expect(error).toBeInstanceOf(AgentUnavailableError);
    expect(error.message).toContain('429');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('refuses to run without any API key', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      runChatTurn(request, {
        llmConfig: { ...llmConfig, apiKey: '' }
      })
    ).rejects.toBeInstanceOf(AgentUnavailableError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});