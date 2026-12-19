import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { shouldConsiderAssistant } from '../shared/assistant/trigger';
import { validateAssistantPlan } from '../shared/assistant/planSchema';
import type {
  AssistantPlan,
  AssistantPlanStep,
  AssistantRun,
  AssistantRunEvent,
  AssistantToolName
} from '../shared/assistant/types';
import { isTerminalRunStatus } from '../shared/assistant/types';
import { PLANNER_SYSTEM_PROMPT, buildPlannerUserPrompt, planAssistantTurn } from '../server/assistant/planner';
import { buildSummaryReply, cancelActiveRun, isRunActive, resolveRefs, runPlan } from '../server/assistant/executor';
import { runStore } from '../server/assistant/runStore';
import type { AssistantTool } from '../server/assistant/tools';
import { mockModelSequence } from './helpers/mockModel';
import { removeDirSafely, restoreEnv, snapshotEnv } from './helpers/testEnv';

let dataDir = '';
let runCounter = 0;
const envSnapshot = snapshotEnv();

function nextRunId(): string {
  runCounter += 1;
  return `run_${String(runCounter).padStart(12, '0')}`;
}

function makeStep(
  id: string,
  tool: AssistantToolName,
  args: Record<string, unknown> = {},
  opts: { dependsOn?: string[]; critical?: boolean; reason?: string } = {}
): AssistantPlanStep {
  return {
    id,
    tool,
    args,
    dependsOn: opts.dependsOn ?? [],
    critical: opts.critical ?? true,
    reason: opts.reason ?? `完成第${id}步`
  };
}

function makePlan(steps: AssistantPlanStep[], intent: AssistantPlan['intent'] = 'multi-step'): AssistantPlan {
  return { schemaVersion: 'assistant-plan-v1', intent, steps, missing: [], reply: '' };
}

async function createPlannedRun(steps: AssistantPlanStep[], userId = 'u_test'): Promise<AssistantRun> {
  const now = new Date().toISOString();
  const run: AssistantRun = {
    runId: nextRunId(),
    userId,
    status: 'planned',
    plan: makePlan(steps),
    steps: steps.map((step) => ({ stepId: step.id, status: 'pending' })),
    createdAt: now,
    updatedAt: now
  };
  await runStore.create(run);
  return run;
}

function makeCollector(): { events: AssistantRunEvent[]; emit: (event: AssistantRunEvent) => void } {
  const events: AssistantRunEvent[] = [];
  const emit = (event: AssistantRunEvent) => {
    events.push(JSON.parse(JSON.stringify(event)) as AssistantRunEvent);
  };
  return { events, emit };
}

const testConfig = {
  baseUrl: 'https://planner.example/v1',
  model: 'deepseek-chat',
  apiKey: 'planner-test-key',
  temperature: 0.3,
  printerBedMm: 200
};

const validPlanJson = {
  schemaVersion: 'assistant-plan-v1',
  intent: 'multi-step',
  steps: [
    {
      id: 's1',
      tool: 'analyzeObservation',
      args: {
        childAlias: '林林',
        ageGroup: '4-5',
        playZone: '建构区',
        rawText: '林林在建构区独自搭积木，同伴靠近时把积木护在怀里。'
      },
      dependsOn: [],
      critical: true,
      reason: '整理林林这周的观察记录'
    },
    {
      id: 's2',
      tool: 'optimizeLesson',
      args: { title: '建构区活动', ageGroup: '4-5', rawText: '活动目标：愿意和同伴一起搭积木。' },
      dependsOn: [],
      critical: true,
      reason: '修改配套教案'
    }
  ],
  missing: [],
  reply: ''
};

beforeAll(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-assistant-'));
  process.env.TRZP_DATA_DIR = dataDir;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(() => {
  vi.unstubAllGlobals();
  restoreEnv(envSnapshot);
  removeDirSafely(dataDir);
});

describe('B01 多动作触发判断', () => {
  it('单动作、提问、闲聊不进入智能助手', () => {
    expect(shouldConsiderAssistant('帮我看看这份教案')).toBe(false);
    expect(shouldConsiderAssistant('按这节课出教具图纸')).toBe(false);
    expect(shouldConsiderAssistant('孩子老抢玩具，怎么办？')).toBe(false);
    expect(shouldConsiderAssistant('你好')).toBe(false);
    expect(shouldConsiderAssistant('   ')).toBe(false);
  });

  it('含连接词或两个以上动作组时进入智能助手', () => {
    expect(shouldConsiderAssistant('把林林的观察整理一下，再改一下他的教案，然后出配套教具')).toBe(true);
    expect(shouldConsiderAssistant('分析一下乐乐今天的表现，顺便把教案也改了')).toBe(true);
    expect(shouldConsiderAssistant('帮我看看这份观察，再出个教具图纸')).toBe(true);
    expect(shouldConsiderAssistant('把这份教案优化一下并导出 Word')).toBe(true);
  });
});

describe('B02 计划校验', () => {
  const okPlan = (): Record<string, any> => JSON.parse(JSON.stringify(validPlanJson));

  it('合法计划通过校验', () => {
    const result = validateAssistantPlan(okPlan());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.plan.steps).toHaveLength(2);
      expect(result.plan.steps[0].id).toBe('s1');
    }
  });

  const badCases: Array<[string, (plan: Record<string, any>) => void]> = [
    ['未知工具', (p) => { p.steps[0].tool = 'deleteEverything'; }],
    ['超过 4 步', (p) => {
      p.steps = [1, 2, 3, 4, 5].map((n) => ({
        id: `s${n}`, tool: 'analyzeObservation', args: {}, dependsOn: [], critical: true, reason: `第${n}步`
      }));
    }],
    ['id 不是从 s1 开始', (p) => { p.steps[0].id = 's2'; }],
    ['依赖排在后面的步骤', (p) => { p.steps[0].dependsOn = ['s2']; }],
    ['依赖自己', (p) => { p.steps[0].dependsOn = ['s1']; }],
    ['未知 $ref 路径', (p) => { p.steps[1].args = { title: { $ref: 's1.unknown' } }; }],
    ['$ref 指向后面的步骤', (p) => { p.steps[0].args = { extra: { $ref: 's2.artifact' } }; }],
    ['$ref 形状不对', (p) => { p.steps[1].args = { title: { $ref: 's1.artifact', extra: 1 } }; }],
    ['missing 非空但 steps 非空', (p) => { p.missing = [{ field: 'lessonRawText', question: '请发原教案' }]; }],
    ['clarify 没有 missing', (p) => { p.intent = 'clarify'; p.steps = []; p.missing = []; }],
    ['single 却带 steps', (p) => { p.intent = 'single'; }],
    ['multi-step 没有步骤', (p) => { p.steps = []; }],
    ['args 层级超过 4 层', (p) => { p.steps[0].args = { a: { b: { c: { d: { e: 1 } } } } }; }],
    ['reason 超过 60 字', (p) => { p.steps[0].reason = '很'.repeat(61); }],
    ['critical 不是布尔值', (p) => { p.steps[0].critical = 'yes'; }],
    ['schemaVersion 不对', (p) => { p.schemaVersion = 'assistant-plan-v2'; }]
  ];

  for (const [name, mutate] of badCases) {
    it(`非法：${name}`, () => {
      const plan = okPlan();
      mutate(plan);
      const result = validateAssistantPlan(plan);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.length).toBeGreaterThan(0);
    });
  }

  it('clarify 计划合法', () => {
    const plan = okPlan();
    plan.intent = 'clarify';
    plan.steps = [];
    plan.missing = [{ field: 'lessonRawText', question: '请把原来的教案发给我。', requiredForStepId: 's1' }];
    expect(validateAssistantPlan(plan).ok).toBe(true);
  });
});

describe('B03/B04 规划器', () => {
  const input = {
    message: '把林林的观察整理一下，再改一下他的教案，然后出配套教具',
    history: [{ role: 'user' as const, content: '林林这周在建构区总是自己搭积木' }],
    ageGroupHint: '4-5' as const,
    sceneHint: '建构区' as const,
    childAliasHint: '林林'
  };

  it('B03 第一次返回非 JSON，第二次合法：共 2 次规划请求，产出合法计划', async () => {
    const fetchMock = mockModelSequence(['我不知道怎么拆', JSON.stringify(validPlanJson)]);
    const onModelCall = vi.fn();
    const result = await planAssistantTurn(input, { llmConfig: testConfig, onModelCall });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onModelCall).toHaveBeenCalledTimes(2);
    expect(result.kind).toBe('plan');
    if (result.kind === 'plan') {
      expect(result.plan.steps).toHaveLength(2);
      expect(result.plan.steps[1].reason).toBe('修改配套教案');
    }

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://planner.example/v1/chat/completions');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer planner-test-key');
    const body = JSON.parse(String(init.body));
    expect(body.temperature).toBe(0);
    expect(body.max_tokens).toBe(1500);
    expect(body.messages[0].content).toBe(PLANNER_SYSTEM_PROMPT);

    const secondBody = JSON.parse(String((fetchMock.mock.calls[1] as [string, RequestInit])[1].body));
    expect(secondBody.messages[1].content).toContain('上次输出有以下问题：');
    expect(secondBody.messages[1].content).toContain('请重新只输出一个合法 JSON。');
  });

  it('B04 连续两次非法 → 回退单步 single', async () => {
    const fetchMock = mockModelSequence(['不是 JSON', '{"schemaVersion":"wrong"}']);
    const result = await planAssistantTurn(input, { llmConfig: testConfig });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.kind).toBe('single');
  });

  it('intent=single 返回 single', async () => {
    mockModelSequence([JSON.stringify({ schemaVersion: 'assistant-plan-v1', intent: 'single', steps: [], missing: [], reply: '' })]);
    const result = await planAssistantTurn({ message: '帮我看看这份教案' }, { llmConfig: testConfig });
    expect(result.kind).toBe('single');
  });

  it('intent=clarify / missing 非空 返回 clarify', async () => {
    mockModelSequence([
      JSON.stringify({
        schemaVersion: 'assistant-plan-v1',
        intent: 'clarify',
        steps: [],
        missing: [{ field: 'lessonRawText', question: '请把原来的教案粘贴或拍照发给我，我才能在您的原教案上改。', requiredForStepId: 's2' }],
        reply: ''
      })
    ]);
    const result = await planAssistantTurn(input, { llmConfig: testConfig });
    expect(result.kind).toBe('clarify');
    if (result.kind === 'clarify') {
      expect(result.plan.missing[0].question).toContain('原教案');
    }
  });

  it('规划器 userPrompt 只放画布成果摘要，不塞整个 artifact；历史每条截断 300 字', () => {
    const longText = '林林' + '在建构区搭积木'.repeat(200) + 'SECRET_RAW_TAIL';
    const prompt = buildPlannerUserPrompt({
      message: '把观察整理一下，再出个教具',
      history: [{ role: 'assistant', content: '很长的历史'.repeat(100) + 'HISTORY_TAIL' }],
      activeArtifact: {
        module: 'observation-tracker',
        childAlias: '林林',
        ageGroup: '4-5',
        playZone: '建构区',
        partenStage: { stageName: '独自游戏', explanation: '' },
        rawText: longText
      } as any,
      ageGroupHint: '4-5',
      sceneHint: '建构区',
      childAliasHint: '林林'
    });
    expect(prompt).toContain('观察分析成果');
    expect(prompt).toContain('林林');
    expect(prompt).not.toContain('SECRET_RAW_TAIL');
    expect(prompt).not.toContain('HISTORY_TAIL');
    expect(prompt).toContain('班型提示：4-5');
    expect(prompt).toContain('场景提示：建构区');
    expect(prompt).toContain('孩子化名提示：林林');
    // 画布成果摘要不超过 200 字
    const artifactLine = prompt.split('\n').find((line) => line.startsWith('观察分析成果')) ?? '';
    expect(artifactLine.length).toBeLessThanOrEqual(200);
  });
});

describe('执行器 B08-B13', () => {
  const user = { id: 'u_test' };
  const runConfig = { llmConfig: testConfig };

  function toolsFrom(map: Partial<Record<AssistantToolName, AssistantTool>>) {
    return map as Record<AssistantToolName, AssistantTool>;
  }

  it('B08 严格串行执行 s1→s2→s3，SSE 顺序正确，stage 都带 stepId', async () => {
    const run = await createPlannedRun([
      makeStep('s1', 'analyzeObservation', { childAlias: '林林' }),
      makeStep('s2', 'optimizeLesson', { title: '建构区活动' }),
      makeStep('s3', 'generateToy', { sourceTitle: { $ref: 's2.data.title' } }, { dependsOn: ['s2'] })
    ]);
    const order: string[] = [];
    const s2Args: Record<string, unknown>[] = [];
    const tools = toolsFrom({
      analyzeObservation: async (_args, ctx) => {
        order.push('s1');
        ctx.onStageEvent({ stage: 1, name: '阶段一', status: 'running', summary: '正在整理事实' });
        return { ok: true, data: { title: '林林 · 建构区', childAlias: '林林' }, artifact: { module: 'observation-tracker' } as any };
      },
      optimizeLesson: async (args) => {
        order.push('s2');
        s2Args.push(args);
        await Promise.resolve();
        return { ok: true, data: { title: '建构区活动（优化）' }, artifact: { module: 'lesson-optimizer' } as any };
      },
      generateToy: async (args) => {
        order.push(`s3:${String(args.sourceTitle)}`);
        return { ok: true, data: { title: '轮流小火车' }, artifact: { module: 'toy-3d-studio' } as any };
      }
    });

    const { events, emit } = makeCollector();
    const finalRun = await runPlan({ run, user, emit, tools, ...runConfig });

    expect(order).toEqual(['s1', 's2', 's3:建构区活动（优化）']);
    expect(s2Args[0].title).toBe('建构区活动');
    expect(finalRun.status).toBe('completed');
    expect(finalRun.steps.map((s) => s.status)).toEqual(['completed', 'completed', 'completed']);
    expect(finalRun.steps[0].outputRef).toBe('step:s1');
    expect(finalRun.steps[2].artifact).toBeTruthy();

    expect(events[0].event).toBe('plan');
    expect(events[events.length - 1].event).toBe('summary');
    const stepSeq = events.filter((e) => e.event === 'step').map((e) => `${e.data.stepId}:${e.data.status}`);
    expect(stepSeq).toEqual([
      's1:running', 's1:completed',
      's2:running', 's2:completed',
      's3:running', 's3:completed'
    ]);
    const stageEvents = events.filter((e) => e.event === 'stage');
    expect(stageEvents.length).toBeGreaterThan(0);
    for (const ev of stageEvents) {
      if (ev.event === 'stage') expect(ev.data.stepId).toBe('s1');
    }
    const summary = events[events.length - 1];
    if (summary.event === 'summary') {
      expect(summary.data.status).toBe('completed');
      expect(summary.data.replyText).toContain('都处理好了：');
      expect(summary.data.replyText).toContain('完成第s1步');
    }

    const stored = await runStore.get(user.id, run.runId);
    expect(stored?.status).toBe('completed');
  });

  it('B09 关键步骤失败 → 后续 skipped critical_failed，run partially_completed，summary 大白话', async () => {
    const run = await createPlannedRun([
      makeStep('s1', 'analyzeObservation', {}, { reason: '整理林林的观察记录' }),
      makeStep('s2', 'optimizeLesson', {}, { critical: true, reason: '修改配套教案' }),
      makeStep('s3', 'generateToy', {}, { reason: '出配套教具' })
    ]);
    const s3Tool = vi.fn(async () => ({ ok: true }));
    const tools = toolsFrom({
      analyzeObservation: async () => ({ ok: true, data: { title: '观察完成' } }),
      optimizeLesson: async () => ({
        ok: false,
        error: { code: 'MODEL_UNAVAILABLE', message: '在线模型服务暂时不可用，请稍后再试。', retryable: true }
      }),
      generateToy: s3Tool
    });
    const { events, emit } = makeCollector();
    const finalRun = await runPlan({ run, user, emit, tools, ...runConfig });

    expect(finalRun.status).toBe('partially_completed');
    expect(finalRun.steps.map((s) => s.status)).toEqual(['completed', 'failed', 'skipped']);
    expect(finalRun.steps[2].reason).toBe('critical_failed');
    expect(s3Tool).not.toHaveBeenCalled();
    const s3Event = events.find((e) => e.event === 'step' && e.data.stepId === 's3');
    expect(s3Event && s3Event.event === 'step' && s3Event.data.reason).toBe('critical_failed');
    const summary = events[events.length - 1];
    if (summary.event === 'summary') {
      expect(summary.data.replyText).toContain('这次完成了 1 步，2 步没做成');
      expect(summary.data.replyText).toContain('修改配套教案：在线模型服务暂时不可用');
      expect(summary.data.replyText).toContain('出配套教具：前面的关键步骤没完成');
      expect(summary.data.replyText).toContain('后面的步骤因为这一步没成，先跳过了。您可以补充后再发一次。');
    }
  });

  it('B10 非关键步骤失败、s3 无依赖 → s3 继续执行，run partially_completed', async () => {
    const run = await createPlannedRun([
      makeStep('s1', 'analyzeObservation', {}, { reason: '整理观察' }),
      makeStep('s2', 'optimizeLesson', {}, { critical: false, reason: '顺便改教案' }),
      makeStep('s3', 'generateToy', {}, { reason: '出教具' })
    ]);
    const s3Tool = vi.fn(async () => ({ ok: true, data: { title: '玩具' } }));
    const tools = toolsFrom({
      analyzeObservation: async () => ({ ok: true, data: {} }),
      optimizeLesson: async () => ({ ok: false, error: { code: 'MODEL_OUTPUT', message: '模型这次没按格式返回，请重试。', retryable: true } }),
      generateToy: s3Tool
    });
    const { events, emit } = makeCollector();
    const finalRun = await runPlan({ run, user, emit, tools, ...runConfig });

    expect(s3Tool).toHaveBeenCalledTimes(1);
    expect(finalRun.steps.map((s) => s.status)).toEqual(['completed', 'failed', 'completed']);
    expect(finalRun.status).toBe('partially_completed');
    const summary = events[events.length - 1];
    if (summary.event === 'summary') {
      expect(summary.data.replyText).toContain('这次完成了 2 步，1 步没做成');
      expect(summary.data.replyText).not.toContain('后面的步骤因为这一步没成');
    }
  });

  it('B11 s2 失败且 s3 dependsOn s2 → s3 skipped dependency_failed，不调用 s3 工具', async () => {
    const run = await createPlannedRun([
      makeStep('s1', 'analyzeObservation', {}),
      makeStep('s2', 'optimizeLesson', {}, { critical: false }),
      makeStep('s3', 'generateToy', {}, { dependsOn: ['s2'], reason: '出配套教具' })
    ]);
    const s3Tool = vi.fn(async () => ({ ok: true }));
    const tools = toolsFrom({
      analyzeObservation: async () => ({ ok: true, data: {} }),
      optimizeLesson: async () => ({ ok: false, error: { code: 'INTERNAL', message: '这一步没有完成，请稍后再试。', retryable: false } }),
      generateToy: s3Tool
    });
    const { events, emit } = makeCollector();
    const finalRun = await runPlan({ run, user, emit, tools, ...runConfig });

    expect(s3Tool).not.toHaveBeenCalled();
    expect(finalRun.steps.map((s) => s.status)).toEqual(['completed', 'failed', 'skipped']);
    expect(finalRun.steps[2].reason).toBe('dependency_failed');
    expect(finalRun.status).toBe('partially_completed');
    const summary = events[events.length - 1];
    if (summary.event === 'summary') {
      expect(summary.data.replyText).toContain('出配套教具：上一步没完成，这一步先跳过');
    }
  });

  it('B12 $ref 指向失败步骤 / 不存在的字段 → skipped dependency_failed，工具不被调用', async () => {
    const run = await createPlannedRun([
      makeStep('s1', 'analyzeObservation', {}, { critical: false }),
      makeStep('s2', 'optimizeLesson', { title: { $ref: 's1.data.title' } })
    ]);
    const s2Tool = vi.fn(async () => ({ ok: true }));
    const tools = toolsFrom({
      analyzeObservation: async () => ({ ok: false, error: { code: 'INTERNAL', message: '没完成', retryable: false } }),
      optimizeLesson: s2Tool,
      generateToy: async () => ({ ok: true })
    });
    const { emit } = makeCollector();
    const finalRun = await runPlan({ run, user, emit, tools, ...runConfig });
    expect(s2Tool).not.toHaveBeenCalled();
    expect(finalRun.steps[1].status).toBe('skipped');
    expect(finalRun.steps[1].reason).toBe('dependency_failed');

    // 上一步完成了，但引用的字段不存在
    const run2 = await createPlannedRun([
      makeStep('s1', 'analyzeObservation', {}),
      makeStep('s2', 'optimizeLesson', { title: { $ref: 's1.data.notThere' } })
    ]);
    const s2Tool2 = vi.fn(async () => ({ ok: true }));
    const tools2 = toolsFrom({
      analyzeObservation: async () => ({ ok: true, data: { title: '有标题' } }),
      optimizeLesson: s2Tool2,
      generateToy: async () => ({ ok: true })
    });
    const finalRun2 = await runPlan({ run: run2, user, emit, tools: tools2, ...runConfig });
    expect(s2Tool2).not.toHaveBeenCalled();
    expect(finalRun2.steps[1].status).toBe('skipped');
    expect(finalRun2.steps[1].reason).toBe('dependency_failed');

    // 引用解析成功的值能正确传给工具
    const run3 = await createPlannedRun([
      makeStep('s1', 'analyzeObservation', {}),
      makeStep('s2', 'optimizeLesson', {
        title: { $ref: 's1.data.title' },
        artifactRef: { $ref: 's1.artifact' },
        list: [{ $ref: 's1.data.title' }]
      })
    ]);
    let received: Record<string, unknown> = {};
    const tools3 = toolsFrom({
      analyzeObservation: async () => ({ ok: true, data: { title: '林林 · 建构区' }, artifact: { module: 'lesson-optimizer' } as any }),
      optimizeLesson: async (args) => { received = args; return { ok: true, data: {} }; },
      generateToy: async () => ({ ok: true })
    });
    const finalRun3 = await runPlan({ run: run3, user, emit, tools: tools3, ...runConfig });
    expect(finalRun3.status).toBe('completed');
    expect(received.title).toBe('林林 · 建构区');
    expect((received.artifactRef as any).module).toBe('lesson-optimizer');
    expect((received.list as unknown[])[0]).toBe('林林 · 建构区');
  });

  it('resolveRefs 直接单测：未完成步骤的引用抛错', () => {
    const run: AssistantRun = {
      runId: 'run_000000000001',
      userId: 'u_test',
      status: 'running',
      plan: makePlan([makeStep('s1', 'analyzeObservation', {})]),
      steps: [{ stepId: 's1', status: 'failed' }],
      createdAt: '',
      updatedAt: ''
    };
    expect(() => resolveRefs({ a: { $ref: 's1.data.title' } }, run)).toThrow();
    expect(() => resolveRefs({ a: { $ref: 's1.artifact' } }, run)).toThrow();
  });

  it('B13 取消：执行到 s2 时取消 → run cancelled，s3 不执行，再取消幂等', async () => {
    const run = await createPlannedRun([
      makeStep('s1', 'analyzeObservation', {}),
      makeStep('s2', 'optimizeLesson', {}),
      makeStep('s3', 'generateToy', {})
    ]);
    let startedResolve: () => void = () => undefined;
    const s2Started = new Promise<void>((resolve) => { startedResolve = resolve; });
    const s3Tool = vi.fn(async () => ({ ok: true }));
    const tools = toolsFrom({
      analyzeObservation: async () => ({ ok: true, data: {} }),
      optimizeLesson: async (_args, ctx) => {
        startedResolve();
        return await new Promise((_resolve, reject) => {
          ctx.signal.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      },
      generateToy: s3Tool
    });
    const { events, emit } = makeCollector();
    const pending = runPlan({ run, user, emit, tools, ...runConfig });
    await s2Started;
    expect(isRunActive(run.runId)).toBe(true);
    expect(cancelActiveRun(run.runId)).toBe(true);

    const finalRun = await pending;
    expect(finalRun.status).toBe('cancelled');
    expect(finalRun.cancelReason).toBe('user_cancelled');
    expect(finalRun.steps.map((s) => s.status)).toEqual(['completed', 'cancelled', 'cancelled']);
    expect(finalRun.steps[1].reason).toBe('cancelled');
    expect(finalRun.steps[2].reason).toBe('cancelled');
    expect(s3Tool).not.toHaveBeenCalled();
    expect(isRunActive(run.runId)).toBe(false);
    expect(cancelActiveRun(run.runId)).toBe(false);

    const summary = events[events.length - 1];
    if (summary.event === 'summary') {
      expect(summary.data.status).toBe('cancelled');
      expect(summary.data.replyText).toBe('已取消，后面的步骤没有执行。');
    }
    const stored = await runStore.get(user.id, run.runId);
    expect(stored?.status).toBe('cancelled');
    expect(stored?.cancelReason).toBe('user_cancelled');
  });

  it('NEEDS_INPUT：步骤标 needs_input，后续保持 pending，summary 先写追问', async () => {
    const run = await createPlannedRun([
      makeStep('s1', 'analyzeObservation', {}),
      makeStep('s2', 'optimizeLesson', {}, { reason: '修改教案' }),
      makeStep('s3', 'generateToy', {})
    ]);
    const s3Tool = vi.fn(async () => ({ ok: true }));
    const tools = toolsFrom({
      analyzeObservation: async () => ({ ok: true, data: {} }),
      optimizeLesson: async () => ({
        ok: false,
        error: { code: 'NEEDS_INPUT', message: '请把原来的教案内容粘贴或拍照发给我，我才能在您的原教案上改。', retryable: false, missingFields: ['rawText'] }
      }),
      generateToy: s3Tool
    });
    const { events, emit } = makeCollector();
    const finalRun = await runPlan({ run, user, emit, tools, ...runConfig });
    expect(s3Tool).not.toHaveBeenCalled();
    expect(finalRun.steps.map((s) => s.status)).toEqual(['completed', 'needs_input', 'pending']);
    // P0-1：等待教师补充信息的 run 进入 needs_input（不再混作 partially_completed / failed）
    expect(finalRun.status).toBe('needs_input');
    expect(finalRun.currentStepId).toBe('s2');
    expect(finalRun.needsInputSince).toBeTruthy();
    const summary = events[events.length - 1];
    if (summary.event === 'summary') {
      expect(summary.data.replyText).toContain('请把原来的教案内容粘贴或拍照发给我');
      expect(summary.data.replyText).toContain('补充后请点「继续完成计划」，会接着原来的步骤往下做，不用重新描述全部任务。');
    }
  });

  it('终态 run 再次 runPlan：只回放 plan/step/summary，不调用工具', async () => {
    const run = await createPlannedRun([makeStep('s1', 'analyzeObservation', {}, { reason: '整理观察' })]);
    const tool = vi.fn(async () => ({ ok: true, data: { title: '完成' } }));
    const tools = toolsFrom({ analyzeObservation: tool, optimizeLesson: async () => ({ ok: true }), generateToy: async () => ({ ok: true }) });
    const first = makeCollector();
    const done = await runPlan({ run, user, emit: first.emit, tools, ...runConfig });
    expect(done.status).toBe('completed');
    expect(tool).toHaveBeenCalledTimes(1);

    const replay = makeCollector();
    const replayed = await runPlan({ run: done, user, emit: replay.emit, tools, ...runConfig });
    expect(replayed.status).toBe('completed');
    expect(tool).toHaveBeenCalledTimes(1);
    expect(replay.events.map((e) => e.event)).toEqual(['plan', 'step', 'summary']);
    const summary = replay.events[2];
    if (summary.event === 'summary') {
      expect(summary.data.replyText).toBe(buildSummaryReply(done));
    }
  });

  it('run 归属不是当前用户时拒绝执行', async () => {
    const run = await createPlannedRun([makeStep('s1', 'analyzeObservation', {})], 'u_other');
    await expect(
      runPlan({ run, user, emit: () => undefined, tools: {} as any, ...runConfig })
    ).rejects.toThrow('RUN_NOT_FOUND');
  });

  it('isTerminalRunStatus 判定终态', () => {
    expect(isTerminalRunStatus('completed')).toBe(true);
    expect(isTerminalRunStatus('partially_completed')).toBe(true);
    expect(isTerminalRunStatus('failed')).toBe(true);
    expect(isTerminalRunStatus('cancelled')).toBe(true);
    expect(isTerminalRunStatus('planned')).toBe(false);
    expect(isTerminalRunStatus('running')).toBe(false);
  });
});