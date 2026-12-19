import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentUnavailableError } from '../shared/agent/errors';
import { detectIntent, inferChildAlias, runChatTurn } from '../shared/agent/chatEngine';
import { runAgentModule } from '../shared/agent/orchestrator';
import type { LessonOutput, ObservationOutput, Toy3DOutput } from '../shared/types';
import { lessonModelJson, mockModelReply, observationModelJson, toyModelJson } from './helpers/mockModel';

const llmConfig = {
  baseUrl: 'https://model.test/v1',
  model: 'test-model',
  apiKey: 'mock',
  temperature: 0.3,
  printerBedMm: 200
};

async function buildObservation() {
  mockModelReply(observationModelJson({ childAlias: '阿强' }));
  const { output } = await runAgentModule(
    {
      module: 'observation-tracker',
      input: {
        childAlias: '阿强',
        ageGroup: '5-6',
        playZone: '美工区',
        selectedTags: [],
        rawText: '大班阿强在美工区握笔时戳破纸，阿婆要求写数字，他急了会推人。'
      }
    },
    { llmConfig }
  );
  return output as ObservationOutput;
}

async function buildLesson(): Promise<LessonOutput> {
  mockModelReply(lessonModelJson());
  const turn = await runChatTurn(
    {
      message: '中班《认识颜色》活动目标：认识红色和黄色。活动过程：先看色卡，再分纽扣。',
      ageGroupHint: '4-5',
      history: []
    },
    { llmConfig }
  );
  expect(turn.resolvedModule).toBe('lesson-optimizer');
  return turn.artifact as LessonOutput;
}

afterEach(() => vi.unstubAllGlobals());

describe('化名和归档会话保护（纯在线）', () => {
  it('区分教具玩法追问、画布参数修改和配套活动生成', () => {
    mockModelReply(toyModelJson());
    return runAgentModule(
      {
        module: 'toy-3d-studio',
        input: {
          sourceModule: 'standalone',
          sourceTitle: '节奏游戏',
          ageGroup: '3-4',
          targetDomains: ['sensory'],
          designGoal: '安静参与',
          constraints: '低成本'
        }
      },
      { llmConfig }
    ).then(({ output }) => {
      const toy = output as Toy3DOutput;
      expect(detectIntent('这个教具怎么调整玩法？', 'auto', toy).kind).toBe('contextual-follow-up');
      expect(detectIntent('调整尺寸，宽度改成150毫米', 'auto', toy).kind).toBe('refine-artifact');
      expect(detectIntent('生成配套活动方案', 'auto', toy).kind).toBe('handoff-companion-lesson');
    });
  });

  it.each(['叫名字不回头', '老师叫名字不回头', '小班小朋友叫名字不回头', '阿婆叫孩子不回应', '小男孩不回头'])(
    '%s 回退到该幼儿',
    (text) => {
      expect(inferChildAlias(text)).toBe('该幼儿');
    }
  );

  it('优先使用显式化名、标签和明确人名', () => {
    expect(inferChildAlias('观察对象：小明，叫安安', '小林')).toBe('小林');
    expect(inferChildAlias('观察对象：小明，叫安安')).toBe('小明');
    expect(inferChildAlias('这个孩子叫陈晨，老师叫名字不回头')).toBe('陈晨');
    expect(inferChildAlias('大班阿强握笔时戳破纸')).toBe('阿强');
  });

  it('带班追问保留原成果，明确修改继续更新', async () => {
    const obs = await buildObservation();
    const snapshot = structuredClone(obs);
    const questions = [
      '户外抢玩具时现场两句话怎么安抚？',
      '怎么跟阿婆说？',
      '他不肯上台怎么办？',
      '这个教具怎么带孩子玩？'
    ];
    for (const question of questions) {
      expect(detectIntent(question, 'auto', obs).kind).toBe('contextual-follow-up');
      mockModelReply('我陪着你，咱们先等一等，想玩的时候告诉老师。');
      const response = await runChatTurn(
        { message: question, activeArtifact: obs, history: [{ role: 'assistant', content: '上次建议使用粗笔。' }] },
        { llmConfig }
      );
      expect(response.artifact).toBeUndefined();
      expect(response.suggestedTitle).toBeUndefined();
      expect(response.suggestedCategory).toBeUndefined();
      expect(response.replyText.length).toBeGreaterThan(0);
      expect(obs).toEqual(snapshot);
    }

    mockModelReply({ replyText: '已经把阿婆话术改短了。', patch: { grandparentScript: '阿婆您好，阿强今天很努力。' } });
    const update = await runChatTurn(
      { message: '把阿婆话术改成更简短的版本', activeArtifact: obs, history: [] },
      { llmConfig }
    );
    expect(update.artifact).toMatchObject({ childAlias: '阿强' });
    if (update.artifact?.module === 'observation-tracker') {
      expect(update.artifact.grandparentScript).toContain('阿婆您好');
    }
  });

  it('在线追问把成果摘要和当前问题放在最后一条 user 消息', async () => {
    const obs = await buildObservation();
    const fetchMock = mockModelReply('我陪你等一等。');
    const message = '户外抢玩具时现场两句话怎么安抚？';
    const response = await runChatTurn(
      { message, activeArtifact: obs, history: [{ role: 'assistant', content: '上次建议使用粗笔。' }] },
      { llmConfig }
    );
    expect(response.artifact).toBeUndefined();
    const { messages } = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(messages.at(-1).role).toBe('user');
    expect(messages.at(-1).content).toContain('阿强');
    expect(messages.at(-1).content.endsWith(message)).toBe(true);
  });

  it('在线失败抛出类型化错误，不再返回固定口语模板', async () => {
    const obs = await buildObservation();
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('网络中断');
    }));
    await expect(
      runChatTurn({ message: '户外抢玩具时现场两句话怎么安抚？', activeArtifact: obs, history: [] }, { llmConfig })
    ).rejects.toBeInstanceOf(AgentUnavailableError);
  });

  it('教案画布打开时，另一个孩子在中班的观察不被拿去改教案', async () => {
    const lesson = await buildLesson();
    const snapshot = structuredClone(lesson);
    const message = '中班乐乐今天在建构区把积木排成一长排，持续十五分钟，老师叫名字两次没有抬头。';

    expect(detectIntent(message, 'auto', lesson)).toEqual({
      kind: 'run-fresh',
      module: 'observation-tracker'
    });

    mockModelReply(observationModelJson({ childAlias: '乐乐', ageGroup: '4-5' }));
    const turn = await runChatTurn({ message, activeArtifact: lesson, history: [] }, { llmConfig });
    expect(turn.resolvedModule).toBe('observation-tracker');
    expect(turn.artifact?.module).toBe('observation-tracker');
    if (turn.artifact?.module === 'observation-tracker') {
      expect(turn.artifact.childAlias).toBe('乐乐');
    }
    expect(lesson).toEqual(snapshot);
  });

  it('观察画布打开时，提到另一个孩子的补充观察先确认且不调用模型', async () => {
    const obs = await buildObservation();
    const snapshot = structuredClone(obs);
    const message = '再加一条：乐乐今天自己吃完了饭';

    const action = detectIntent(message, 'auto', obs);
    expect(action.kind).toBe('clarify');
    if (action.kind === 'clarify') {
      expect(action.pendingNewTask).toMatchObject({
        module: 'observation-tracker',
        mentionedAlias: '乐乐',
        artifactAlias: '阿强'
      });
    }

    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const turn = await runChatTurn({ message, activeArtifact: obs, history: [] }, { llmConfig });
    expect(turn.resolvedModule).toBe('clarify');
    expect(turn.artifact).toBeUndefined();
    expect(turn.replyText).toContain('乐乐');
    expect(turn.replyText).toContain('阿强');
    expect(turn.replyText).toContain('确认');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(obs).toEqual(snapshot);
  });

  it('教案微调正例：修改动词和对象词同时命中才更新教案画布', async () => {
    const lesson = await buildLesson();
    const message = '请把活动目标改一下，补充一条认识颜色的目标';
    expect(detectIntent(message, 'auto', lesson).kind).toBe('refine-artifact');

    mockModelReply({ replyText: '已经把活动目标改短了。', patch: { optimizedSections: lesson.optimizedSections } });
    const turn = await runChatTurn({ message, activeArtifact: lesson, history: [] }, { llmConfig });
    expect(turn.resolvedModule).toBe('lesson-optimizer');
    expect(turn.artifact?.module).toBe('lesson-optimizer');
  });

  it('观察追问正例：围绕当前孩子的现场怎么引导走追问，不改画布', async () => {
    const obs = await buildObservation();
    const snapshot = structuredClone(obs);
    const message = '阿强在美工区不肯握笔时，现场怎么引导？';
    expect(detectIntent(message, 'auto', obs).kind).toBe('contextual-follow-up');

    mockModelReply('先递给他粗一点的蜡笔，陪他画一小段，不急着纠正。');
    const turn = await runChatTurn({ message, activeArtifact: obs, history: [] }, { llmConfig });
    expect(turn.resolvedModule).toBe('observation-tracker');
    expect(turn.artifact).toBeUndefined();
    expect(turn.replyText).toContain('蜡笔');
    expect(obs).toEqual(snapshot);
  });

  it('闲聊和问候仍走自由问答', async () => {
    expect(detectIntent('你平时喜欢吃什么零食呀', 'auto').kind).toBe('clarify');
    expect(detectIntent('早上好，老师', 'auto').kind).toBe('clarify');

    mockModelReply('老师早上好，吃零食也要记得先照顾好孩子们哦。');
    const turn = await runChatTurn({ message: '早上好，老师', history: [] }, { llmConfig });
    expect(turn.resolvedModule).toBe('clarify');
    expect(turn.artifact).toBeUndefined();
    expect(turn.replyText).toContain('早上好');
  });

  it('敲打、摔倒和发脾气不增加推打标签，自定义需求保留', async () => {
    mockModelReply(lessonModelJson());
    const specialNeedsNote = '听觉敏感，请允许他坐在门边';
    const result = await runChatTurn(
      {
        message: '小班《小星星》敲打铃鼓，摔倒后发脾气。',
        preferredIntent: 'lesson-optimizer',
        specialNeedsNote,
        history: []
      },
      { llmConfig }
    );
    expect(result.artifact?.module).toBe('lesson-optimizer');
    if (result.artifact?.module === 'lesson-optimizer') {
      expect(result.artifact.specialNeedsNote).toContain(specialNeedsNote);
      expect(result.artifact.specialNeedsNote).not.toContain('推打');
    }
  });
});