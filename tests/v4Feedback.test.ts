import { describe, expect, it } from 'vitest';
import { inferChildAlias, inferObservationScene, runChatTurn } from '../shared/agent/chatEngine';
import type { LessonOutput, ObservationOutput } from '../shared/types';

const offlineCfg = {
  mode: 'offline' as const,
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  apiKey: '',
  temperature: 0.3,
  printerBedMm: 200
};

describe('V4 Teammate Feedback Regression Fixes', () => {
  it('Bug 1: produces clearly differentiated outputs for 中班 (4-5) vs 大班 (5-6) with identical prompt', async () => {
    const sharedPrompt =
      '每天活动切换时经常坐不住、不愿和小伙伴一起说话，叫名字有时不抬头。';

    const midRes = await runChatTurn(
      {
        message: sharedPrompt,
        preferredIntent: 'observation-tracker',
        ageGroupHint: '4-5',
        history: []
      },
      { llmConfig: offlineCfg }
    );

    const seniorRes = await runChatTurn(
      {
        message: sharedPrompt,
        preferredIntent: 'observation-tracker',
        ageGroupHint: '5-6',
        history: []
      },
      { llmConfig: offlineCfg }
    );

    const midObs = midRes.artifact as ObservationOutput;
    const seniorObs = seniorRes.artifact as ObservationOutput;

    expect(midObs.ageGroup).toBe('4-5');
    expect(seniorObs.ageGroup).toBe('5-6');
    expect(midObs.stateAndStageSummary).not.toBe(seniorObs.stateAndStageSummary);
    expect(midObs.iepPlan.peerSupport).not.toBe(seniorObs.iepPlan.peerSupport);
    expect(midObs.radarScores.social).not.toBe(seniorObs.radarScores.social);
    expect(midObs.parentScript).not.toBe(seniorObs.parentScript);
  });

  it('Bug 2: extracts real child names instead of overwriting everyone to 小宇, and falls back to 该幼儿 when unnamed', async () => {
    expect(inferChildAlias('观察对象：陈晨 今天入园打招呼不敢直视老师')).toBe('陈晨');
    expect(inferChildAlias('4岁的糖糖在午睡时一直翻来覆去哭')).toBe('糖糖');
    expect(inferChildAlias('浩浩小朋友今天吃饭比昨天安静了')).toBe('浩浩');
    expect(inferChildAlias('今天早上有一个孩子入园时站在门口一直不动')).toBe('该幼儿');

    const res = await runChatTurn(
      {
        message:
          '每天早上入园跟陈晨打招呼，他从来不敢直视老师的眼睛，只是低着头偶尔轻轻回应一声。',
        preferredIntent: 'observation-tracker',
        ageGroupHint: '4-5',
        history: []
      },
      { llmConfig: offlineCfg }
    );

    const obs = res.artifact as ObservationOutput;
    expect(obs.childAlias).toBe('陈晨');
    expect(obs.parentScript).toContain('陈晨');
    expect(obs.parentScript).not.toContain('小宇');
  });

  it('Bug 3: classifies daily behavior records (入园问好/进餐/午睡) as daily without forcing Parten game terminology', async () => {
    expect(inferObservationScene('早上入园打招呼不敢直视，偶尔点点头回应')).toBe('入园问好');
    expect(inferObservationScene('午餐挑食只吃白米饭，碰到青菜就躲开')).toBe('进餐');

    const res = await runChatTurn(
      {
        message:
          '早上入园问好时他不敢直视老师，偶尔回应一声就站在门口不动，需要老师蹲下牵手才进班。',
        preferredIntent: 'observation-tracker',
        ageGroupHint: '4-5',
        history: []
      },
      { llmConfig: offlineCfg }
    );

    const obs = res.artifact as ObservationOutput;
    expect(obs.sceneCategory).toBe('daily');
    expect(obs.partenStage.stageName).not.toContain('平行游戏');
    expect(obs.partenStage.stageName).not.toContain('独自游戏');
    expect(obs.iepPlan.arrivalTransition).toContain('视线');
  });

  it('Bug 4: refuses to fabricate lesson plan without original text, and adapts around original plan + aggression needs', async () => {
    const emptyRes = await runChatTurn(
      {
        message: '班里有暴力倾向的小朋友帮我写个教案',
        preferredIntent: 'lesson-optimizer',
        ageGroupHint: '4-5',
        history: []
      },
      { llmConfig: offlineCfg }
    );

    const emptyLesson = emptyRes.artifact as LessonOutput;
    expect(emptyLesson.needsMoreInfo).toBeTruthy();
    expect(emptyLesson.optimizedSections.length).toBe(0);

    const fullRes = await runChatTurn(
      {
        message:
          '活动名称：中班科学《认识磁铁》\n活动目标：1.发现磁铁能吸铁。活动准备：每桌共用一盒回形针和小磁铁。活动过程：一、老师讲解10分钟；二、每组一起抢着试吸；三、口头表扬最快的同学。',
        preferredIntent: 'lesson-optimizer',
        ageGroupHint: '4-5',
        specialNeedsNote: '班内有情绪冲动、容易推打同伴（暴力倾向）的幼儿',
        history: []
      },
      { llmConfig: offlineCfg }
    );

    const lesson = fullRes.artifact as LessonOutput;
    expect(lesson.needsMoreInfo).toBeUndefined();
    expect(lesson.optimizedSections.length).toBe(3);
    const fullText = JSON.stringify(lesson.optimizedSections);
    expect(fullText).toContain('一人一份');
  });
});
