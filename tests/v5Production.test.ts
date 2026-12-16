import { describe, expect, it, vi, afterEach } from 'vitest';
import frameworkData from '../shared/data/assessment_framework.json';
import { repairAndParseJson } from '../shared/agent/jsonRepair';
import { detectIntent, inferAgeGroup, runChatTurn } from '../shared/agent/chatEngine';
import {
  chooseMoldByContext,
  runLessonOffline,
  runObservationOffline
} from '../shared/agent/offlineEngine';
import { normalizeLessonOutput, normalizeObservationOutput } from '../shared/agent/orchestrator';
import { evaluateToySafety, generateToyCAD, getDefaultMoldParams, MOLD_CATALOG } from '../shared/cad';
import { enforceLessonEthics, enforceObservationEthics } from '../shared/ethics/guardrail';
import type { LessonOutput, ObservationOutput, Toy3DOutput } from '../shared/types';

const offlineCfg = {
  mode: 'offline' as const,
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  apiKey: '',
  temperature: 0.3,
  printerBedMm: 200
};

describe('V5 Production Grade Comprehensive Verification Suite', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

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

    // Detachable turn tokens < 35mm must fail GB 6675.2 safety check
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

  it('normalizes malformed live LLM JSON safely and syncs structuredSummary with live fields', () => {
    const baseLesson = runLessonOffline({
      title: '认识热带水果',
      ageGroup: '4-5',
      rawText: '活动目标：1.认识椰子和芒果。活动准备：水果篮。活动过程：1.围坐抢答；2.品尝；3.唱歌。',
      needsFocus: ['情绪冲动或推打冲突保护']
    }).output;

    const normalizedLesson = normalizeLessonOutput(
      {
        strengths: ['用海南热带水果贴近孩子生活，值得保留！'],
        weaknesses: ['围坐抢答容易让怕吵的孩子退缩'],
        radarScores: { goalLayering: 9, multiSensory: 'invalid', environmentInclusion: 4 },
        optimizedSections: [
          { title: '1. 导入调整', optimized: '改为一人一小盒安全水果卡片', ruralMaterials: '椰壳碗' }
        ],
        suggestedToyBrief: { moldId: 'invalid_mold', goal: '视觉配对' }
      },
      baseLesson
    );

    expect(normalizedLesson.modeUsed).toBe('live');
    expect(normalizedLesson.radarScores.goalLayering).toBe(5);
    expect(normalizedLesson.radarScores.multiSensory).toBe(baseLesson.radarScores.multiSensory);
    expect(normalizedLesson.weaknesses[0].section).toContain('关注环节');
    expect(normalizedLesson.suggestedToyBrief.moldId).toBe(baseLesson.suggestedToyBrief.moldId);
    expect(normalizedLesson.structuredSummary?.behavior).toContain('用海南热带水果贴近孩子生活');

    const baseObs = runObservationOffline({
      childAlias: '林林',
      ageGroup: '5-6',
      playZone: '入园问好',
      rawText: '今天入园时林林低头抓着外婆衣角不敢直视老师眼睛，偶尔轻声回应。',
      selectedTags: []
    }).output;

    const normalizedObs = normalizeObservationOutput(
      {
        supportTier: 2,
        parentScript: '林林妈妈您好，林林今天入园特别乖巧，还跟老师轻轻点头啦。',
        grandparentScript: '阿婆您好，林林今天进班可乖了，回家多夸夸他！',
        iepPlan: { arrivalTransition: '老师蹲下和林林平视用签到卡问好。' }
      },
      baseObs
    );

    expect(normalizedObs.modeUsed).toBe('live');
    expect(normalizedObs.structuredSummary?.parentTip).toContain('林林今天入园特别乖巧');
    expect(normalizedObs.structuredSummary?.firstAction).toContain('签到卡问好');
    expect(normalizedObs.grandparentScript).toContain('阿婆您好');
  });

  it('routes polite consultation questions to clarify without misclassifying as observation cards, while keeping polite lesson requests routed', () => {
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

  it('never leaks reasoning_content in clarify live mode and generates varied topic-specific offline replies', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          choices: [{ message: { content: '', reasoning_content: 'INTERNAL CHAIN OF THOUGHT ONLY' } }]
        })
      })
    );

    const liveFallback = await runChatTurn(
      {
        message: '你好，我刚带中班，班里有个孩子平时不太爱说话，该先从哪几个日常环节观察他？',
        history: []
      },
      {
        llmConfig: { ...offlineCfg, mode: 'live', apiKey: 'test-key' }
      }
    );

    expect(liveFallback.resolvedModule).toBe('clarify');
    expect(liveFallback.modeUsed).toBe('offline');
    expect(liveFallback.replyText).not.toContain('INTERNAL CHAIN OF THOUGHT');
    expect(liveFallback.replyText).toContain('早上入园问好');

    const identityReply = await runChatTurn(
      { message: '你是谁', history: [] },
      { llmConfig: offlineCfg }
    );
    const capabilityReply = await runChatTurn(
      { message: '你能做什么', history: [] },
      { llmConfig: offlineCfg }
    );
    expect(identityReply.replyText).not.toBe(capabilityReply.replyText);
  });

  it('preserves toy ageGroup when generating companion activity from 3D workshop', async () => {
    const toyRes = await runChatTurn(
      {
        message: '给大班孩子做一个冷静角指尖呼吸板 3D 玩教具图纸',
        preferredIntent: 'toy-3d-studio',
        ageGroupHint: '5-6',
        history: []
      },
      { llmConfig: offlineCfg }
    );

    const toy = toyRes.artifact as Toy3DOutput;
    expect(toy.moldId).toBe('calm_maze');
    expect(toy.ageGroup).toBe('5-6');

    const companionRes = await runChatTurn(
      {
        message: `生成《${toy.toyName}》配套活动`,
        preferredIntent: 'lesson-optimizer',
        ageGroupHint: '5-6',
        allowCreateCompanionActivity: true,
        activeArtifact: toy,
        history: []
      },
      { llmConfig: offlineCfg }
    );
    const lesson = companionRes.artifact as LessonOutput;
    expect(lesson.ageGroup).toBe('5-6');
    expect(companionRes.replyText).toContain('大班');
  });

  it('sanitizes diagnostic terms across grandparentScript, checklistSteps, and prepChecklist', () => {
    const obs = runObservationOffline({
      childAlias: '浩浩',
      ageGroup: '4-5',
      playZone: '同伴交往',
      rawText: '浩浩在同伴交往中推了同学一下，家长担心是不是多动症。',
      selectedTags: []
    }).output;

    obs.grandparentScript = '阿公您好，孩子不是自闭症，回家慢慢引导。';
    obs.checklistSteps = [{ id: '1', text: '注意疑似多动症孩子的座位距离', done: false }];
    const guardedObs = enforceObservationEthics(obs);

    expect(guardedObs.grandparentScript).not.toContain('自闭症');
    expect(guardedObs.checklistSteps?.[0].text).not.toContain('多动症');

    const lesson = runLessonOffline({
      title: '颜色配对',
      ageGroup: '3-4',
      rawText: '活动目标：认颜色。活动准备：大瓶盖。活动过程：1.看图；2.操作；3.收尾。',
      needsFocus: []
    }).output;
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
