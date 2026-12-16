import { describe, expect, it } from 'vitest';
import { detectIntent, runChatTurn } from '../shared/agent/chatEngine';
import type { LessonOutput, ObservationOutput, Toy3DOutput } from '../shared/types';

const offlineCfg = {
  mode: 'offline' as const,
  baseUrl: 'http://127.0.0.1:3425/v1',
  model: 'opencode-zen-free/deepseek-v4.1-flash-free',
  apiKey: '',
  temperature: 0.3,
  printerBedMm: 200
};

describe('V3 Multi-turn Chat Engine & Clean Observation Sanitizer', () => {
  it('asks gentle clarification questions when input is ultra-short and ambiguous', async () => {
    const res = await runChatTurn(
      {
        message: '帮帮我',
        history: []
      },
      { llmConfig: offlineCfg }
    );
    expect(res.resolvedModule).toBe('clarify');
    expect(res.artifact).toBeUndefined();
    expect(res.followUps.length).toBeGreaterThanOrEqual(2);
  });

  it('routes lesson plan input, produces artifact, and hands off seamlessly to 3D toy canvas', async () => {
    const lessonTurn = await runChatTurn(
      {
        message:
          '《认识红色和黄色》活动目标：1.认识红色和黄色；2.按颜色分塑料小纽扣。活动过程：讲解色卡10分钟，然后每桌自己抓纽扣分类。',
        history: []
      },
      { llmConfig: offlineCfg }
    );

    expect(lessonTurn.resolvedModule).toBe('lesson-optimizer');
    const lesson = lessonTurn.artifact as LessonOutput;
    expect(lesson.strengths.length).toBeGreaterThan(0);
    expect(lesson.weaknesses.length).toBeGreaterThan(0);

    const action = detectIntent('按这节课出配套3D教具图纸', 'auto', lesson);
    expect(action.kind).toBe('handoff-toy');

    const toyTurn = await runChatTurn(
      {
        message: '按这节课出配套3D教具图纸',
        history: [
          { role: 'user', content: '改教案' },
          { role: 'assistant', content: lessonTurn.replyText }
        ],
        activeArtifact: lesson
      },
      { llmConfig: offlineCfg }
    );

    expect(toyTurn.resolvedModule).toBe('toy-3d-studio');
    const toy = toyTurn.artifact as Toy3DOutput;
    expect(toy.cadResult.safety.passed).toBe(true);
    expect(toy.cadResult.stlText).toContain('solid TongRong_');
  });

  it('strips subjective anxiety and diagnostic guess sentences cleanly out of objectiveFacts', async () => {
    const obsTurn = await runChatTurn(
      {
        message:
          '建构区观察4岁小宇：今天上午小宇一个人在角落里反复把小木块和车轮排成一长排，持续了15分钟。老师叫他名字两次他没有抬头看人。有家长之前偷偷问我他是不是有自闭症，我也好焦虑不知道怎么教。',
        history: []
      },
      { llmConfig: offlineCfg }
    );

    expect(obsTurn.resolvedModule).toBe('observation-tracker');
    const obs = obsTurn.artifact as ObservationOutput;
    expect(obs.ethicsLog.length).toBeGreaterThan(0);
    expect(obs.objectiveFacts.length).toBeGreaterThan(0);
    for (const fact of obs.objectiveFacts) {
      expect(fact).not.toContain('好焦虑');
      expect(fact).not.toContain('偷偷问');
      expect(fact).not.toContain('自闭症');
    }
  });
});
