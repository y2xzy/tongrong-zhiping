import { afterEach, describe, expect, it, vi } from 'vitest';
import frameworkData from '../shared/data/assessment_framework.json';
import { repairAndParseJson } from '../shared/agent/jsonRepair';
import { detectIntent, inferAgeGroup, runChatTurn } from '../shared/agent/chatEngine';
import {
  buildLessonOutputFromModel,
  buildObservationOutputFromModel
} from '../shared/agent/orchestrator';
import { chooseMoldByContext } from '../shared/agent/rules';
import { ModelOutputError } from '../shared/agent/errors';
import { evaluateToySafety, generateToyCAD, getDefaultMoldParams, MOLD_CATALOG } from '../shared/cad';
import { enforceLessonEthics, enforceObservationEthics } from '../shared/ethics/guardrail';
import type { LessonOutput, ObservationOutput, Toy3DOutput } from '../shared/types';
import { lessonModelJson, mockModelSequence, observationModelJson, toyModelJson } from './helpers/mockModel';

const llmConfig = {
  baseUrl: 'https://model.test/v1',
  model: 'test-model',
  apiKey: 'test-key',
  temperature: 0.3,
  printerBedMm: 200
};

const lessonInput = {
  title: '认识热带水果',
  ageGroup: '4-5' as const,
  rawText: '活动目标：1.认识椰子和芒果。活动准备：水果篮。活动过程：1.围坐抢答；2.品尝；3.唱歌。',
  needsFocus: ['情绪冲动或推打冲突保护']
};

const obsInput = {
  childAlias: '林林',
  ageGroup: '5-6' as const,
  playZone: '入园问好' as const,
  rawText: '今天入园时林林低头抓着外婆衣角不敢直视老师眼睛，偶尔轻声回应。',
  selectedTags: []
};

afterEach(() => vi.unstubAllGlobals());

describe('V5 生产级综合校验（纯在线版）', () => {
  it('has expanded knowledge base to >= 30 rural Hainan entries and keeps 8 CAD molds compliant', () => {
    expect(frameworkData.knowledgeEntries.length).toBeGreaterThanOrEqual(30);
    expect(MOLD_CATALOG.length).toBe(8);

    const newMolds = ['grip_helper', 'calm_maze', 'turn_token_tray'] as const;
    for (const id of newMolds) {
      const cad = generateToyCAD(id, getDefaultMoldParams(id), 200);
      expect(cad.safety.passed).toBe(true);
      expect(cad.mesh.triangleCount).toBeGreaterThan(20);
      expect(cad.stlText).toContain(`solid TongRong_${id}`);
      expect(cad.blueprintSvg).toContain('<svg');
    }

    const unsafeTray = evaluateToySafety(
      'turn_token_tray',
      { ...getDefaultMoldParams('turn_token_tray'), featureSizeMm: 24 },
      200
    );
    expect(unsafeTray.passed).toBe(false);
  });

  it('repairs messy LLM JSON outputs with prose, trailing commas, and unescaped newlines', () => {
    const raw = `好的老师，以下是推理思考：{思考草稿不是目标}
\`\`\`json
{
  "strengths": ["原教案结构完整",],
  "note": "第一行
第二行",
}
\`\`\``;
    const parsed = repairAndParseJson<{ strengths: string[]; note: string }>(raw);
    expect(parsed).not.toBeNull();
    expect(parsed?.strengths[0]).toBe('原教案结构完整');
    expect(parsed?.note).toContain('第一行\n第二行');
  });

  it('clamps out-of-range scores and syncs structuredSummary with model fields', () => {
    const lesson = buildLessonOutputFromModel(
      lessonModelJson({
        radarScores: { goalLayering: 9, multiSensory: 2.5, environmentInclusion: 4, peerSupport: 3, ruralFeasibility: 4 }
      }),
      lessonInput,
      []
    );
    expect(lesson.radarScores.goalLayering).toBe(5);
    expect(lesson.radarScores.multiSensory).toBe(2.5);
    expect(lesson.structuredSummary?.behavior).toContain('目标聚焦颜色认知');

    const obs = buildObservationOutputFromModel(
      observationModelJson({
        parentScript: '林林妈妈您好，林林今天入园特别乖巧，还跟老师轻轻点头啦。',
        iepPlan: { ...(observationModelJson().iepPlan as Record<string, string>), arrivalTransition: '老师蹲下和林林平视用签到卡问好。' }
      }),
      obsInput,
      []
    );
    expect(obs.structuredSummary?.parentTip).toContain('林林今天入园特别乖巧');
    expect(obs.structuredSummary?.firstAction).toContain('建构区');
  });

  it('rejects incomplete or malformed model fields instead of padding them', () => {
    expect(() =>
      buildLessonOutputFromModel(lessonModelJson({ radarScores: { goalLayering: 'invalid' } }), lessonInput, [])
    ).toThrow(ModelOutputError);
    expect(() => buildLessonOutputFromModel(lessonModelJson({ prepChecklist: [] }), lessonInput, [])).toThrow(
      ModelOutputError
    );
    expect(() => buildObservationOutputFromModel(observationModelJson({ domainEvidence: undefined }), obsInput, [])).toThrow(
      ModelOutputError
    );
  });

  it('routes polite consultation questions to clarify while keeping polite lesson requests routed', () => {
    expect(
      detectIntent('您好，我刚带中班，班里有个孩子平时不太爱说话，我该先从哪几个日常环节观察他？').kind
    ).toBe('clarify');

    expect(
      detectIntent('老师您好，请帮我看看这份《小班科学活动：认识红黄》教案怎么调整活动目标和活动过程')
        .kind
    ).toBe('run-fresh');
  });

  it('gives explicit age keywords in message body priority over fallback selector', () => {
    expect(inferAgeGroup('我们小班孩子吃饭总撒饭怎么办', '5-6')).toBe('3-4');
    expect(inferAgeGroup('大班户外活动怎么安排', '3-4')).toBe('5-6');
    expect(inferAgeGroup('今天孩子入园时一直站在门口不看人', '5-6')).toBe('5-6');
  });

  it('never leaks reasoning_content when normal content exists', async () => {
    mockModelSequence([
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: '老师您好，先看早上入园问好和区角游戏两段就够了。',
                reasoning_content: 'INTERNAL CHAIN OF THOUGHT ONLY'
              }
            }
          ]
        }),
        { headers: { 'Content-Type': 'application/json' } }
      )
    ]);

    const result = await runChatTurn(
      {
        message: '你好，我刚带中班，班里有个孩子平时不太爱说话，该先从哪几个日常环节观察他？',
        history: []
      },
      { llmConfig }
    );

    expect(result.resolvedModule).toBe('clarify');
    expect(result.replyText).not.toContain('INTERNAL CHAIN OF THOUGHT');
    expect(result.replyText).toContain('入园问好');
  });

  it('preserves toy ageGroup when generating a companion activity from the 3D workshop', async () => {
    mockModelSequence([toyModelJson({ ageGroup: '5-6' })]);
    const toyRes = await runChatTurn(
      {
        message: '给大班孩子做一个冷静角指尖呼吸板 3D 玩教具图纸',
        preferredIntent: 'toy-3d-studio',
        ageGroupHint: '5-6',
        history: []
      },
      { llmConfig }
    );

    const toy = toyRes.artifact as Toy3DOutput;
    expect(toy.ageGroup).toBe('5-6');

    mockModelSequence([lessonModelJson({ ageGroup: '5-6' })]);
    const companionRes = await runChatTurn(
      {
        message: `生成《${toy.toyName}》配套活动`,
        preferredIntent: 'lesson-optimizer',
        ageGroupHint: '5-6',
        allowCreateCompanionActivity: true,
        activeArtifact: toy,
        history: []
      },
      { llmConfig }
    );
    const lesson = companionRes.artifact as LessonOutput;
    expect(lesson.ageGroup).toBe('5-6');
    expect(companionRes.replyText).toContain('大班');
  });

  it('sanitizes diagnostic terms across scripts, checklistSteps, and prepChecklist', () => {
    const obs = buildObservationOutputFromModel(
      observationModelJson({
        grandparentScript: '阿公您好，孩子不是自闭症，回家慢慢引导。',
        checklistSteps: [{ id: '1', text: '注意疑似多动症孩子的座位距离', done: false }]
      }),
      { ...obsInput, childAlias: '浩浩', playZone: '同伴交往' },
      []
    );
    obs.grandparentScript = '阿公您好，孩子不是自闭症，回家慢慢引导。';
    obs.checklistSteps = [{ id: '1', text: '注意疑似多动症孩子的座位距离', done: false }];
    const guardedObs = enforceObservationEthics(obs);
    expect(guardedObs.grandparentScript).not.toContain('自闭症');
    expect(guardedObs.checklistSteps?.[0].text).not.toContain('多动症');

    const lesson = buildLessonOutputFromModel(
      lessonModelJson({ prepChecklist: [{ id: 'p1', text: '给自闭症幼儿单独分小碗', done: false }] }),
      { title: '颜色配对', ageGroup: '3-4', rawText: '活动目标：认颜色。活动准备：大瓶盖。活动过程：1.看图；2.操作；3.收尾。', needsFocus: [] },
      []
    );
    lesson.prepChecklist = [{ id: 'p1', text: '给自闭症幼儿单独分小碗', done: false }];
    const guardedLesson = enforceLessonEthics(lesson);
    expect(guardedLesson.prepChecklist?.[0].text).not.toContain('自闭症');
  });

  it('selects new molds accurately for eating grip, calm maze, and turn taking', () => {
    expect(chooseMoldByContext('午餐用勺撒饭握不住勺子', ['sensory'])).toBe('grip_helper');
    expect(chooseMoldByContext('在冷静角深呼吸安抚', ['emotion'])).toBe('calm_maze');
    expect(chooseMoldByContext('积木区总抢玩具不会轮流等待', ['social'])).toBe('turn_token_tray');
  });
});