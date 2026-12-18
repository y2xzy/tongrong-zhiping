import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildObservationStructuredSummary, getSceneCategory } from '../shared/agent/rules';
import { inferChildAlias, runChatTurn } from '../shared/agent/chatEngine';
import type { LessonOutput, ObservationOutput } from '../shared/types';
import { lessonModelJson, mockModelSequence, observationModelJson } from './helpers/mockModel';

const llmConfig = {
  baseUrl: 'https://model.test/v1',
  model: 'test-model',
  apiKey: 'test-key',
  temperature: 0.3,
  printerBedMm: 200
};

afterEach(() => vi.unstubAllGlobals());

describe('V4 一线反馈回归（纯在线版）', () => {
  it('Bug 1: age-specific scaffolding stays differentiated in deterministic summaries and reaches the model prompt', async () => {
    const base = {
      childAlias: '小宇',
      playZone: '生活过渡环节' as const,
      sceneCategory: 'daily' as const,
      gentleSupportLevel: '可以提供少量支持' as const,
      partenStage: { stageName: '独自游戏', explanation: '仍在旁观' },
      objectiveFacts: ['【情绪与行为调节】换活动时站在原地不动'],
      radarScores: { language: 2, social: 2, emotion: 2, cognition: 3, sensory: 3 },
      iepPlan: {
        arrivalTransition: '入园时蹲下平视问好',
        groupActivity: '给步骤卡',
        zonePlay: '保留一人份材料',
        peerSupport: '同伴示范',
        dailyCare: '提前预告'
      },
      parentScript: '回家多陪他慢慢说。'
    };
    const mid = buildObservationStructuredSummary({ ...base, ageGroup: '4-5' });
    const senior = buildObservationStructuredSummary({ ...base, ageGroup: '5-6' });
    expect(mid.support).toContain('中班');
    expect(senior.support).toContain('大班');
    expect(mid.support).not.toBe(senior.support);

    const fetchMock = mockModelSequence([
      observationModelJson({ ageGroup: '4-5' }),
      observationModelJson({ ageGroup: '5-6' })
    ]);
    await runChatTurn(
      { message: '每天活动切换时经常坐不住，叫名字有时不抬头。', preferredIntent: 'observation-tracker', ageGroupHint: '4-5', history: [] },
      { llmConfig }
    );
    await runChatTurn(
      { message: '每天活动切换时经常坐不住，叫名字有时不抬头。', preferredIntent: 'observation-tracker', ageGroupHint: '5-6', history: [] },
      { llmConfig }
    );
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).messages.at(-1).content).toContain('"ageGroup":"4-5"');
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body)).messages.at(-1).content).toContain('"ageGroup":"5-6"');
  });

  it('Bug 2: extracts real child names instead of overwriting everyone to 小宇', async () => {
    expect(inferChildAlias('观察对象：陈晨 今天入园打招呼不敢直视老师')).toBe('陈晨');
    expect(inferChildAlias('4岁的糖糖在午睡时一直翻来覆去哭')).toBe('糖糖');
    expect(inferChildAlias('浩浩小朋友今天吃饭比昨天安静了')).toBe('浩浩');
    expect(inferChildAlias('今天早上有一个孩子入园时站在门口一直不动')).toBe('该幼儿');

    mockModelSequence([
      observationModelJson({
        parentScript: '陈晨妈妈您好，陈晨今天入园时轻轻点头回应了老师，我们在班里会继续陪他慢慢来。'
      })
    ]);
    const res = await runChatTurn(
      {
        message: '每天早上入园跟陈晨打招呼，他从来不敢直视老师的眼睛，只是低着头偶尔轻轻回应一声。',
        preferredIntent: 'observation-tracker',
        ageGroupHint: '4-5',
        history: []
      },
      { llmConfig }
    );
    const obs = res.artifact as ObservationOutput;
    expect(obs.childAlias).toBe('陈晨');
    expect(obs.parentScript).toContain('陈晨');
  });

  it('Bug 3: daily scenes are classified as daily without forcing Parten game stages', async () => {
    expect(getSceneCategory('入园问好', '早上入园打招呼不敢直视，偶尔点点头回应')).toBe('daily');
    expect(getSceneCategory('进餐', '午餐挑食只吃白米饭，碰到青菜就躲开')).toBe('daily');
    expect(getSceneCategory('建构区', '反复把积木排成一长排')).toBe('play');

    mockModelSequence([
      observationModelJson({
        sceneCategory: undefined,
        partenStage: { stageName: '入园焦虑', explanation: '和老师还不熟，需要时间建立安全感。' }
      })
    ]);
    const res = await runChatTurn(
      {
        message: '早上入园问好时他不敢直视老师，偶尔回应一声就站在门口不动，需要老师蹲下牵手才进班。',
        preferredIntent: 'observation-tracker',
        ageGroupHint: '4-5',
        history: []
      },
      { llmConfig }
    );
    const obs = res.artifact as ObservationOutput;
    expect(obs.sceneCategory).toBe('daily');
    expect(obs.partenStage.stageName).not.toContain('平行游戏');
    expect(obs.partenStage.stageName).not.toContain('独自游戏');
    expect(obs.iepPlan.arrivalTransition).toContain('平视');
  });

  it('Bug 4: refuses to fabricate a lesson without original text and passes needs into an online plan', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const emptyRes = await runChatTurn(
      {
        message: '班里有暴力倾向的小朋友帮我写个教案',
        preferredIntent: 'lesson-optimizer',
        ageGroupHint: '4-5',
        history: []
      },
      { llmConfig }
    );
    const emptyLesson = emptyRes.artifact as LessonOutput;
    expect(emptyLesson.needsMoreInfo).toBeTruthy();
    expect(emptyLesson.optimizedSections.length).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();

    const sections = lessonModelJson().optimizedSections as unknown[];
    const third = {
      title: '三、结束',
      original: '口头表扬最快的同学',
      optimized: '改成一人一份材料，先完成的孩子当小帮手，不排名。',
      scaffolds: ['小帮手角色'],
      ruralMaterials: '旧纸箱收纳盒',
      emergencyTip: '出现推挤时先分开材料再安抚。'
    };
    mockModelSequence([
      lessonModelJson({
        optimizedSections: [...sections, third]
      })
    ]);
    const fullRes = await runChatTurn(
      {
        message:
          '活动名称：中班科学《认识磁铁》\n活动目标：1.发现磁铁能吸铁。活动准备：每桌共用一盒回形针和小磁铁。活动过程：一、老师讲解10分钟；二、每组一起抢着试吸；三、口头表扬最快的同学。',
        preferredIntent: 'lesson-optimizer',
        ageGroupHint: '4-5',
        specialNeedsNote: '班内有情绪冲动、容易推打同伴的幼儿',
        history: []
      },
      { llmConfig }
    );
    const lesson = fullRes.artifact as LessonOutput;
    expect(lesson.needsMoreInfo).toBeUndefined();
    expect(lesson.optimizedSections.length).toBe(3);
    expect(lesson.specialNeedsNote).toContain('情绪冲动');
    expect(JSON.stringify(lesson.optimizedSections)).toContain('一人一份');
  });
});