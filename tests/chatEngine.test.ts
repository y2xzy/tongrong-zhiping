import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentUnavailableError } from '../shared/agent/errors';
import { detectIntent, runChatTurn } from '../shared/agent/chatEngine';
import { runAgentModule } from '../shared/agent/orchestrator';
import type { LessonOutput, ObservationOutput, Toy3DOutput } from '../shared/types';
import { lessonModelJson, mockModelReply, observationModelJson, toyModelJson } from './helpers/mockModel';

const llmConfig = {
  baseUrl: 'https://model.test/v1',
  model: 'test-model',
  apiKey: 'test-key',
  temperature: 0.3,
  printerBedMm: 200
};

afterEach(() => vi.unstubAllGlobals());

async function buildObservation(): Promise<ObservationOutput> {
  mockModelReply(observationModelJson());
  const { output } = await runAgentModule(
    {
      module: 'observation-tracker',
      input: {
        childAlias: '小宇',
        ageGroup: '4-5',
        playZone: '建构区',
        selectedTags: [],
        rawText: '今天上午小宇一个人在建构区把积木排成一长排，持续十五分钟，老师叫名字两次没有抬头。'
      }
    },
    { llmConfig }
  );
  return output as ObservationOutput;
}

describe('多轮对话与在线推理', () => {
  it('answers a greeting through the online model with no artifact', async () => {
    mockModelReply('老师您好，我是童融智评，今天想先陪您看哪一段孩子的日常？');
    const res = await runChatTurn({ message: '你好', history: [] }, { llmConfig });
    expect(res.resolvedModule).toBe('clarify');
    expect(res.artifact).toBeUndefined();
    expect(res.replyText).toContain('童融智评');
    // 第三批：不再塞固定 follow-up 示例按钮；回复建议由模型/结构化结果驱动
    expect(res.followUps).toEqual([]);
  });

  it('routes lesson input, builds a model artifact, then hands off to 3D toy', async () => {
    mockModelReply(lessonModelJson());
    const lessonTurn = await runChatTurn(
      {
        message:
          '《认识红色和黄色》活动目标：1.认识红色和黄色；2.按颜色分塑料小纽扣。活动过程：讲解色卡10分钟，然后每桌自己抓纽扣分类。',
        history: [],
        ageGroupHint: '3-4'
      },
      { llmConfig }
    );

    expect(lessonTurn.resolvedModule).toBe('lesson-optimizer');
    const lesson = lessonTurn.artifact as LessonOutput;
    expect(lesson.strengths.length).toBeGreaterThan(0);
    expect(detectIntent('按这节课出配套3D教具图纸', 'auto', lesson).kind).toBe('handoff-toy');

    mockModelReply(toyModelJson());
    const toyTurn = await runChatTurn(
      {
        message: '按这节课出配套3D教具图纸',
        history: [],
        activeArtifact: lesson
      },
      { llmConfig }
    );
    expect(toyTurn.resolvedModule).toBe('toy-3d-studio');
    const toy = toyTurn.artifact as Toy3DOutput;
    expect(toy.cadResult.safety.passed).toBe(true);
    expect(toy.cadResult.stlText).toContain('solid TongRong_');
  });

  it('strips diagnostic wording from model objectiveFacts and keeps a compliance log', async () => {
    mockModelReply(
      observationModelJson({
        objectiveFacts: [
          '【同伴交往】小宇独自排列积木 15 分钟',
          '【语言沟通】家长怀疑孩子有自闭症，老师很焦虑'
        ]
      })
    );
    const obsTurn = await runChatTurn(
      {
        message:
          '建构区观察4岁小宇：今天上午小宇一个人在角落里反复把小木块和车轮排成一长排，持续了15分钟。老师叫他名字两次他没有抬头看人。',
        preferredIntent: 'observation-tracker',
        ageGroupHint: '4-5',
        history: []
      },
      { llmConfig }
    );

    expect(obsTurn.resolvedModule).toBe('observation-tracker');
    const obs = obsTurn.artifact as ObservationOutput;
    expect(obs.objectiveFacts.length).toBeGreaterThan(0);
    expect(obs.ethicsLog.length).toBeGreaterThan(0);
    for (const fact of obs.objectiveFacts) {
      expect(fact).not.toContain('自闭症');
    }
  });

  it('routes an observation artifact asking for an activity to lesson-optimizer and asks for the original plan', async () => {
    const obs = await buildObservation();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const follow = await runChatTurn(
      {
        message: '生成一节适配他的班级融合小活动',
        history: [],
        ageGroupHint: '4-5',
        activeArtifact: obs
      },
      { llmConfig }
    );

    expect(follow.resolvedModule).toBe('lesson-optimizer');
    const lesson = follow.artifact as LessonOutput;
    expect(lesson.needsMoreInfo).toBeTruthy();
    expect(lesson.needsMoreInfo?.prompt).toContain('原教案');
    expect(follow.replyText).toContain('原教案');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('完整教案里出现幼儿、孩子、家长时仍优先走教案优化', () => {
    const lessonText =
      '《认识红色和黄色》活动目标：1.幼儿愿意参与颜色分类；2.孩子能按颜色配对；3.家长了解配合方式。活动准备：色卡、塑料纽扣。活动过程：先看色卡导入，再分组抓纽扣分类。活动延伸：回家和家长找一找红色和黄色的物品。';

    expect(detectIntent(lessonText, 'auto')).toEqual({ kind: 'run-fresh', module: 'lesson-optimizer' });
  });

  it('咨询说明类提问没有具体行为叙述时走自由问答，不做观察评估', async () => {
    const message = '请用三句话说明教师观察幼儿游戏时应记录哪些客观事实。';
    expect(detectIntent(message, 'auto')).toEqual({ kind: 'clarify' });
    expect(detectIntent('什么是观察评估？', 'auto')).toEqual({ kind: 'clarify' });

    mockModelReply('记录客观事实时，第一写孩子拿了什么材料；第二写孩子具体做了什么；第三如实记录孩子说了什么，不加猜测。');
    const res = await runChatTurn({ message, history: [] }, { llmConfig });
    expect(res.resolvedModule).toBe('clarify');
    expect(res.artifact).toBeUndefined();
    expect(res.replyText).toContain('客观事实');
  });

  it('throws a typed error when the online model is unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('network down');
    }));
    await expect(runChatTurn({ message: '你是谁', history: [] }, { llmConfig })).rejects.toBeInstanceOf(
      AgentUnavailableError
    );
  });
});