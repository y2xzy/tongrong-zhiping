import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentUnavailableError, ModelOutputError } from '../shared/agent/errors';
import { repairAndParseJson } from '../shared/agent/jsonRepair';
import { runAgentModule } from '../shared/agent/orchestrator';
import type { AgentStageEvent, LessonOutput, ObservationOutput, Toy3DOutput } from '../shared/types';
import { completionPayload, lessonModelJson, mockModelReply, mockModelSequence, toyModelJson } from './helpers/mockModel';

const llmConfig = {
  baseUrl: 'https://model.test/v1',
  model: 'test-model',
  apiKey: 'test-key',
  temperature: 0.3,
  printerBedMm: 200
};

afterEach(() => vi.unstubAllGlobals());

describe('4-Stage Agent Orchestrator（纯在线 + 严格校验）', () => {
  it('runs lesson-optimizer 4 stages in order and outputs model-generated content', async () => {
    const fetchMock = mockModelReply(lessonModelJson());
    const events: AgentStageEvent[] = [];
    const { output } = await runAgentModule(
      {
        module: 'lesson-optimizer',
        input: {
          title: '小班科学：认识红色和黄色',
          ageGroup: '3-4',
          needsFocus: ['语言表达较慢/少开口'],
          rawText:
            '活动目标：认识红黄色并大声说出名字。活动准备：小塑料纽扣若干。活动过程：讲解10分钟，然后自己抓纽扣分类。'
        }
      },
      { llmConfig, onStageEvent: (e) => events.push(e) }
    );

    const lesson = output as LessonOutput;
    expect(lesson.module).toBe('lesson-optimizer');
    expect(lesson.strengths.length).toBeGreaterThan(0);
    expect(lesson.weaknesses.length).toBeGreaterThan(0);
    expect(lesson.optimizedSections.length).toBe(2);
    expect(lesson.suggestedToyBrief.moldId).toBeTruthy();
    expect(lesson.structuredSummary?.behavior).toContain('目标聚焦颜色认知');

    const completed = events.filter((e) => e.status === 'done' || e.status === 'warn').map((e) => e.stage);
    expect(completed).toEqual([1, 2, 3, 4]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.messages.at(-1).content).toContain('"ageGroup":"3-4"');
    expect(body.messages.at(-1).content).not.toContain('base64');
  });

  it('tolerates legacy payloads that omit optional focus arrays', async () => {
    mockModelReply(lessonModelJson());
    const { output } = await runAgentModule(
      {
        module: 'lesson-optimizer',
        input: {
          title: '小班科学：认识红色和黄色',
          ageGroup: '3-4',
          rawText: '活动目标：认识红黄色。活动准备：色卡。活动过程：一、导入：看色卡。二、操作：分类。'
        } as never
      },
      { llmConfig }
    );
    expect((output as LessonOutput).module).toBe('lesson-optimizer');
  });

  it('asks follow-up questions on ultra-short observation input without calling the model', async () => {
    const fetchMock = vi.fn(async () => completionPayload('{}'));
    vi.stubGlobal('fetch', fetchMock);
    const { output } = await runAgentModule(
      {
        module: 'observation-tracker',
        input: {
          childAlias: '乐乐',
          ageGroup: '3-4',
          playZone: '建构区',
          selectedTags: [],
          rawText: '今天哭了'
        }
      },
      { llmConfig }
    );

    const obs = output as ObservationOutput;
    expect(obs.needsMoreInfo).toBeTruthy();
    expect(obs.needsMoreInfo?.questions.length).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('generates printable STL and fills missing toy params deterministically', async () => {
    mockModelReply(
      toyModelJson({
        moldId: 'not_a_mold',
        recommendedParams: undefined,
        inclusivePlaySteps: ['轮流放小车', '沙漏结束交换']
      })
    );
    const { output } = await runAgentModule(
      {
        module: 'toy-3d-studio',
        input: {
          sourceModule: 'lesson-optimizer',
          sourceTitle: '小班科学：认识红色和黄色',
          ageGroup: '3-4',
          targetDomains: ['social', 'sensory'],
          designGoal: '练习轮流等待，替代小纽扣，防误吞',
          constraints: '≥35mm，PLA低成本'
        }
      },
      { llmConfig }
    );

    const toy = output as Toy3DOutput;
    expect(toy.moldId).toBe('turn_token_tray');
    expect(toy.recommendedParams.featureSizeMm).toBeGreaterThanOrEqual(42);
    expect(toy.cadResult.safety.passed).toBe(true);
    expect(toy.cadResult.stlText).toContain('solid TongRong_');
  });

  it('safely repairs fenced LLM JSON and returns null on invalid payloads', () => {
    const repaired = repairAndParseJson<{ ok: boolean }>('下面是结果：\n```json\n{"ok": true,}\n```');
    expect(repaired).toEqual({ ok: true });
    expect(repairAndParseJson('没有JSON的纯文本')).toBeNull();
  });

  it('retries incomplete model output once, then throws ModelOutputError', async () => {
    const fetchMock = mockModelSequence([lessonModelJson({ strengths: [] }), lessonModelJson({ strengths: [] })]);
    const run = runAgentModule(
      {
        module: 'lesson-optimizer',
        input: {
          title: '中班美术《颜色配对》',
          ageGroup: '4-5',
          needsFocus: [],
          rawText: '活动目标：认识颜色。活动准备：色卡。活动过程：一、导入；二、分组涂色。'
        }
      },
      { llmConfig }
    );

    await expect(run).rejects.toBeInstanceOf(ModelOutputError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('maps HTTP 429 to AgentUnavailableError after one safety retry and keeps a warn stage', async () => {
    const fetchMock = mockModelSequence([
      new Response('quota exceeded', { status: 429 }),
      new Response('quota exceeded', { status: 429 })
    ]);
    const events: AgentStageEvent[] = [];
    await expect(
      runAgentModule(
        {
          module: 'lesson-optimizer',
          input: {
            title: '中班科学《磁铁》',
            ageGroup: '4-5',
            needsFocus: [],
            rawText: '活动目标：发现磁铁能吸铁。活动准备：回形针。活动过程：一、讲解；二、分组尝试。'
          }
        },
        { llmConfig, onStageEvent: (e) => events.push(e) }
      )
    ).rejects.toBeInstanceOf(AgentUnavailableError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(events.some((e) => e.status === 'warn' && e.summary.includes('429'))).toBe(true);
  });

  it('refuses to call the model without an API key', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      runAgentModule(
        {
          module: 'observation-tracker',
          input: {
            childAlias: '小宇',
            ageGroup: '4-5',
            playZone: '建构区',
            selectedTags: [],
            rawText: '今天上午小宇一个人在建构区把积木排成一长排，持续十五分钟。'
          }
        },
        { llmConfig: { ...llmConfig, apiKey: '' } }
      )
    ).rejects.toBeInstanceOf(AgentUnavailableError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});