import { generateToyCAD } from '../cad';
import { enforceLessonEthics, enforceObservationEthics, sanitizeTextAndLog } from '../ethics/guardrail';
import type {
  AgentStageEvent,
  AnyModuleOutput,
  AnyModulePayload,
  CustomPromptMap,
  DomainKey,
  KnowledgeEntry,
  LLMConfig,
  LessonOutput,
  MoldId,
  ObservationOutput,
  Toy3DOutput,
  ToyParams
} from '../types';
import { repairAndParseJson } from './jsonRepair';
import {
  buildLessonStructuredSummary,
  buildObservationStructuredSummary,
  runLessonOffline,
  runObservationOffline,
  runToy3DOffline
} from './offlineEngine';
import { DEFAULT_SYSTEM_PROMPTS } from './prompts';

export interface RunAgentOptions {
  llmConfig: LLMConfig;
  customPrompts?: Partial<CustomPromptMap>;
  customKnowledge?: KnowledgeEntry[];
  onStageEvent?: (event: AgentStageEvent) => void;
  signal?: AbortSignal;
}

const VALID_MOLDS: MoldId[] = [
  'tactile_board',
  'emotion_wheel',
  'adaptive_pegboard',
  'visual_schedule',
  'shape_sorter',
  'grip_helper',
  'calm_maze',
  'turn_token_tray'
];

const STAGE_NAMES: Record<AnyModulePayload['module'], [string, string, string, string]> = {
  'lesson-optimizer': [
    'Stage 1 · 教案结构拆解与特征识别',
    'Stage 2 · 本地《指南》与 UDL 融合策略检索',
    'Stage 3 · 优缺点诊断与分层融合教案生成',
    'Stage 4 · 教育伦理去标签校验与教具推导'
  ],
  'observation-tracker': [
    'Stage 1 · 客观轶事事实与幼儿亮点抽取',
    'Stage 2 · 本地《指南》与 RTI 分级标准检索',
    'Stage 3 · 发展水平、状态阶段与因材施教生成',
    'Stage 4 · 非临床医学诊断合规红线质检'
  ],
  'toy-3d-studio': [
    'Stage 1 · 教案/观察需求与动作特征提取',
    'Stage 2 · 本地融合教具设计规则检索',
    'Stage 3 · 参数化 3D 模具选型与网格生成',
    'Stage 4 · GB 6675.2 防吞咽安全尺寸校验'
  ]
};

export interface ChatCompletionMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface CallChatOptions {
  maxTokens?: number;
  signal?: AbortSignal;
  allowReasoningFallback?: boolean;
}

export async function callChatCompletions(
  config: LLMConfig,
  messages: ChatCompletionMessage[],
  maxTokensOrOptions: number | CallChatOptions = 6144
): Promise<string> {
  const opts: CallChatOptions =
    typeof maxTokensOrOptions === 'number' ? { maxTokens: maxTokensOrOptions } : maxTokensOrOptions;
  const maxTokens = opts.maxTokens ?? 6144;
  const allowReasoningFallback = opts.allowReasoningFallback ?? false;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 65000);
  const onParentAbort = () => controller.abort();
  if (opts.signal) {
    if (opts.signal.aborted) controller.abort();
    else opts.signal.addEventListener('abort', onParentAbort, { once: true });
  }

  try {
    const base = config.baseUrl.replace(/\/+$/, '');
    const resp = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`
      },
      body: JSON.stringify({
        model: config.model || 'deepseek-chat',
        temperature: config.temperature ?? 0.3,
        max_tokens: maxTokens,
        messages
      }),
      signal: controller.signal
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`HTTP ${resp.status}: ${errText.slice(0, 120)}`);
    }

    const data = (await resp.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          reasoning_content?: string | null;
        };
      }>;
    };
    const msg = data?.choices?.[0]?.message;
    const directContent = msg?.content?.trim();
    if (directContent) return directContent;

    if (allowReasoningFallback) {
      const reasoning = msg?.reasoning_content?.trim();
      if (reasoning && /\{[\s\S]*\}/.test(reasoning)) {
        return reasoning;
      }
    }

    throw new Error('模型未返回有效回复正文');
  } catch (error) {
    if (controller.signal.aborted && !opts.signal?.aborted) throw new Error('在线模型请求超时（65 秒）');
    throw error;
  } finally {
    clearTimeout(timeout);
    opts.signal?.removeEventListener('abort', onParentAbort);
  }
}

export async function callOpenAICompatible(
  config: LLMConfig,
  systemPrompt: string,
  userPrompt: string,
  signal?: AbortSignal
): Promise<string> {
  return callChatCompletions(
    config,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt }
    ],
    { maxTokens: 6144, signal, allowReasoningFallback: true }
  );
}

function asNonEmptyString(val: unknown, fallback: string): string {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : fallback;
}

function asStringArray(val: unknown, fallback: string[]): string[] {
  if (!Array.isArray(val)) return fallback;
  const cleaned = val
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean);
  return cleaned.length > 0 ? cleaned : fallback;
}

function asClampedScore(val: unknown, fallback: number): number {
  const num = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(1, Math.min(5, Math.round(num * 10) / 10));
}

function normalizeChecklist(
  rawList: unknown,
  fallback: Array<{ id: string; text: string; done?: boolean }> | undefined,
  prefix: string
): Array<{ id: string; text: string; done?: boolean }> | undefined {
  if (!Array.isArray(rawList) || rawList.length === 0) return fallback;
  const items = rawList
    .map((item, idx) => {
      if (typeof item === 'string' && item.trim()) {
        return { id: `${prefix}-${idx + 1}`, text: item.trim(), done: false };
      }
      if (item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string') {
        const text = (item as { text: string }).text.trim();
        if (!text) return null;
        return {
          id: asNonEmptyString((item as { id?: unknown }).id, `${prefix}-${idx + 1}`),
          text,
          done: Boolean((item as { done?: unknown }).done)
        };
      }
      return null;
    })
    .filter((x): x is { id: string; text: string; done: boolean } => Boolean(x));

  return items.length > 0 ? items.slice(0, 5) : fallback;
}

export function normalizeLessonOutput(
  parsed: Record<string, unknown>,
  offline: LessonOutput,
  rawText?: string
): LessonOutput {
  const strengths = asStringArray(parsed.strengths, offline.strengths);

  let weaknesses = offline.weaknesses;
  if (Array.isArray(parsed.weaknesses) && parsed.weaknesses.length > 0) {
    const mapped = parsed.weaknesses
      .map((w, idx) => {
        if (typeof w === 'string' && w.trim()) {
          return { section: `关注环节 ${idx + 1}`, risk: w.trim(), affectedNeeds: ['班级融合需要'] };
        }
        if (w && typeof w === 'object') {
          const obj = w as Record<string, unknown>;
          const risk = asNonEmptyString(obj.risk, '');
          if (!risk) return null;
          return {
            section: asNonEmptyString(obj.section, `重点环节 ${idx + 1}`),
            risk,
            affectedNeeds: asStringArray(obj.affectedNeeds, ['班级融合支持'])
          };
        }
        return null;
      })
      .filter((x): x is LessonOutput['weaknesses'][number] => Boolean(x));
    if (mapped.length > 0) weaknesses = mapped;
  }

  const rawRadar = (parsed.radarScores as Record<string, unknown> | undefined) ?? {};
  const radarScores: LessonOutput['radarScores'] = {
    goalLayering: asClampedScore(rawRadar.goalLayering, offline.radarScores.goalLayering),
    multiSensory: asClampedScore(rawRadar.multiSensory, offline.radarScores.multiSensory),
    environmentInclusion: asClampedScore(rawRadar.environmentInclusion, offline.radarScores.environmentInclusion),
    peerSupport: asClampedScore(rawRadar.peerSupport, offline.radarScores.peerSupport),
    ruralFeasibility: asClampedScore(rawRadar.ruralFeasibility, offline.radarScores.ruralFeasibility)
  };

  let optimizedSections = offline.optimizedSections;
  if (Array.isArray(parsed.optimizedSections) && parsed.optimizedSections.length > 0) {
    const mappedSections = parsed.optimizedSections
      .map((sec, idx) => {
        if (!sec || typeof sec !== 'object') return null;
        const obj = sec as Record<string, unknown>;
        const fallbackSec = offline.optimizedSections[idx] ?? offline.optimizedSections[0];
        const optimized = asNonEmptyString(obj.optimized, '');
        if (!optimized) return null;
        const quote = asNonEmptyString(obj.original, '');
        return {
          title: asNonEmptyString(obj.title, fallbackSec?.title ?? `环节 ${idx + 1}`),
          original: quote && (!rawText || rawText.includes(quote)) ? quote : fallbackSec?.original || rawText || '',
          optimized,
          scaffolds: asStringArray(obj.scaffolds, fallbackSec?.scaffolds ?? ['视觉步骤卡 + 短口令']),
          ruralMaterials: asNonEmptyString(obj.ruralMaterials, fallbackSec?.ruralMaterials ?? '废旧纸箱、大瓶盖等身边低成本材料'),
          emergencyTip: asNonEmptyString(obj.emergencyTip, fallbackSec?.emergencyTip ?? '先安抚情绪、递出休息卡再温和引导')
        };
      })
      .filter((x): x is LessonOutput['optimizedSections'][number] => Boolean(x));
    if (mappedSections.length > 0) optimizedSections = mappedSections;
  }

  const rawBrief = (parsed.suggestedToyBrief as Record<string, unknown> | undefined) ?? {};
  const briefMold = VALID_MOLDS.includes(rawBrief.moldId as MoldId)
    ? (rawBrief.moldId as MoldId)
    : offline.suggestedToyBrief.moldId;
  const suggestedToyBrief: LessonOutput['suggestedToyBrief'] = {
    moldId: briefMold,
    goal: asNonEmptyString(rawBrief.goal, offline.suggestedToyBrief.goal),
    targetDomains: Array.isArray(rawBrief.targetDomains) && rawBrief.targetDomains.length > 0
      ? (rawBrief.targetDomains as DomainKey[])
      : offline.suggestedToyBrief.targetDomains,
    ageGroup: offline.ageGroup,
    constraints: asNonEmptyString(rawBrief.constraints, offline.suggestedToyBrief.constraints)
  };

  const prepChecklist = normalizeChecklist(parsed.prepChecklist, offline.prepChecklist, 'prep');

  const draft: LessonOutput = {
    ...offline,
    modeUsed: 'live',
    strengths,
    weaknesses,
    radarScores,
    optimizedSections,
    prepChecklist,
    suggestedToyBrief
  };

  // Recompute structuredSummary so chat cards stay 100% consistent with live output
  draft.structuredSummary = buildLessonStructuredSummary(draft);
  return draft;
}

export function normalizeObservationOutput(
  parsed: Record<string, unknown>,
  offline: ObservationOutput
): ObservationOutput {
  const tier =
    parsed.supportTier === 1 || parsed.supportTier === 2 || parsed.supportTier === 3
      ? parsed.supportTier
      : offline.supportTier;
  const gentleSupportLevel =
    parsed.gentleSupportLevel === '可以继续观察' ||
    parsed.gentleSupportLevel === '可以提供少量支持' ||
    parsed.gentleSupportLevel === '建议进一步观察或转介'
      ? parsed.gentleSupportLevel
      : tier === 3
        ? '建议进一步观察或转介'
        : tier === 2
          ? '可以提供少量支持'
          : '可以继续观察';

  const rawParten = (parsed.partenStage as Record<string, unknown> | undefined) ?? {};
  const partenStage = {
    stageName: asNonEmptyString(rawParten.stageName, offline.partenStage.stageName),
    explanation: asNonEmptyString(rawParten.explanation, offline.partenStage.explanation)
  };

  const rawRadar = (parsed.radarScores as Record<string, unknown> | undefined) ?? {};
  const radarScores: Record<DomainKey, number> = {
    language: asClampedScore(rawRadar.language, offline.radarScores.language),
    social: asClampedScore(rawRadar.social, offline.radarScores.social),
    emotion: asClampedScore(rawRadar.emotion, offline.radarScores.emotion),
    cognition: asClampedScore(rawRadar.cognition, offline.radarScores.cognition),
    sensory: asClampedScore(rawRadar.sensory, offline.radarScores.sensory)
  };

  const rawEvidence = (parsed.domainEvidence as Record<string, unknown> | undefined) ?? {};
  const domainEvidence: Record<DomainKey, string> = {
    language: asNonEmptyString(rawEvidence.language, offline.domainEvidence.language),
    social: asNonEmptyString(rawEvidence.social, offline.domainEvidence.social),
    emotion: asNonEmptyString(rawEvidence.emotion, offline.domainEvidence.emotion),
    cognition: asNonEmptyString(rawEvidence.cognition, offline.domainEvidence.cognition),
    sensory: asNonEmptyString(rawEvidence.sensory, offline.domainEvidence.sensory)
  };

  const rawIep = (parsed.iepPlan as Record<string, unknown> | undefined) ?? {};
  const iepPlan = {
    arrivalTransition: asNonEmptyString(rawIep.arrivalTransition, offline.iepPlan.arrivalTransition),
    groupActivity: asNonEmptyString(rawIep.groupActivity, offline.iepPlan.groupActivity),
    zonePlay: asNonEmptyString(rawIep.zonePlay, offline.iepPlan.zonePlay),
    peerSupport: asNonEmptyString(rawIep.peerSupport, offline.iepPlan.peerSupport),
    dailyCare: asNonEmptyString(rawIep.dailyCare, offline.iepPlan.dailyCare)
  };

  const rawBrief = (parsed.suggestedToyBrief as Record<string, unknown> | undefined) ?? {};
  const briefMold = VALID_MOLDS.includes(rawBrief.moldId as MoldId)
    ? (rawBrief.moldId as MoldId)
    : offline.suggestedToyBrief.moldId;

  const draft: ObservationOutput = {
    ...offline,
    modeUsed: 'live',
    sceneCategory:
      parsed.sceneCategory === 'daily' || parsed.sceneCategory === 'play'
        ? parsed.sceneCategory
        : offline.sceneCategory,
    observationMethod: asNonEmptyString(parsed.observationMethod, offline.observationMethod ?? '日常观察'),
    gentleSupportLevel,
    objectiveFacts: asStringArray(parsed.objectiveFacts, offline.objectiveFacts),
    partenStage,
    childStrengths: asStringArray(parsed.childStrengths, offline.childStrengths),
    radarScores,
    domainEvidence,
    supportTier: tier,
    tierLabel: asNonEmptyString(parsed.tierLabel, offline.tierLabel),
    stateAndStageSummary: asNonEmptyString(parsed.stateAndStageSummary, offline.stateAndStageSummary),
    iepPlan,
    parentScript: asNonEmptyString(parsed.parentScript, offline.parentScript),
    grandparentScript: asNonEmptyString(parsed.grandparentScript, offline.grandparentScript ?? offline.parentScript),
    referralNotice: typeof parsed.referralNotice === 'string' ? parsed.referralNotice : offline.referralNotice,
    checklistSteps: normalizeChecklist(parsed.checklistSteps, offline.checklistSteps, 'chk'),
    suggestedToyBrief: {
      moldId: briefMold,
      goal: asNonEmptyString(rawBrief.goal, offline.suggestedToyBrief.goal),
      targetDomains: Array.isArray(rawBrief.targetDomains) && rawBrief.targetDomains.length > 0
        ? (rawBrief.targetDomains as DomainKey[])
        : offline.suggestedToyBrief.targetDomains,
      ageGroup: offline.ageGroup,
      constraints: asNonEmptyString(rawBrief.constraints, offline.suggestedToyBrief.constraints)
    }
  };

  draft.structuredSummary = buildObservationStructuredSummary(draft);
  return draft;
}

export function normalizeToyOutput(
  parsed: Record<string, unknown>,
  offline: Toy3DOutput,
  bedSizeMm: number
): Toy3DOutput {
  const chosenMold = VALID_MOLDS.includes(parsed.moldId as MoldId)
    ? (parsed.moldId as MoldId)
    : offline.moldId;
  const rawParams = (parsed.recommendedParams as Partial<ToyParams> | undefined) ?? {};
  const clampNum = (v: unknown, min: number, max: number, fb: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fb;
  };
  const mergedParams: ToyParams = {
    ...offline.recommendedParams,
    widthMm: clampNum(rawParams.widthMm, 90, bedSizeMm, offline.recommendedParams.widthMm),
    depthMm: clampNum(rawParams.depthMm, 55, bedSizeMm, offline.recommendedParams.depthMm),
    thicknessMm: clampNum(rawParams.thicknessMm, 3, 18, offline.recommendedParams.thicknessMm),
    featureCount: Math.round(clampNum(rawParams.featureCount, 2, 8, offline.recommendedParams.featureCount)),
    featureSizeMm: clampNum(rawParams.featureSizeMm, 35, 70, offline.recommendedParams.featureSizeMm),
    reliefHeightMm: clampNum(rawParams.reliefHeightMm, 3, 55, offline.recommendedParams.reliefHeightMm),
    clearanceMm: clampNum(rawParams.clearanceMm, 0.3, 1.5, offline.recommendedParams.clearanceMm)
  };
  const cadResult = generateToyCAD(chosenMold, mergedParams, bedSizeMm);
  return {
    ...offline,
    modeUsed: 'live',
    moldId: chosenMold,
    toyName: asNonEmptyString(parsed.toyName, offline.toyName),
    educationalValue: asNonEmptyString(parsed.educationalValue, offline.educationalValue),
    inclusivePlaySteps: asStringArray(parsed.inclusivePlaySteps, offline.inclusivePlaySteps),
    ruralAdaptationTips: asNonEmptyString(parsed.ruralAdaptationTips, offline.ruralAdaptationTips),
    recommendedParams: cadResult.params,
    cadResult
  };
}

// 拒绝空对象和与当前任务无关的 JSON，避免整份本地模板被标为在线结果。
function hasModuleContent(module: AnyModulePayload['module'], data: Record<string, unknown>): boolean {
  const hasText = (value: unknown) => typeof value === 'string' && Boolean(value.trim());
  if (module === 'lesson-optimizer') {
    return Array.isArray(data.optimizedSections) && data.optimizedSections.some(section => hasText(section?.optimized));
  }
  if (module === 'observation-tracker') {
    return hasText(data.parentScript) || hasText(data.stateAndStageSummary) ||
      Object.values(data.iepPlan ?? {}).some(hasText);
  }
  return VALID_MOLDS.includes(data.moldId as MoldId) || hasText(data.educationalValue) ||
    (Array.isArray(data.inclusivePlaySteps) && data.inclusivePlaySteps.some(hasText));
}

async function generateStructuredOutput(
  module: AnyModulePayload['module'],
  options: RunAgentOptions,
  system: string,
  prompt: string,
  onRetry: (reason: string) => void
): Promise<Record<string, unknown>> {
  let retryPrompt = prompt;
  for (let attempt = 0; ; attempt++) {
    let parsed: Record<string, unknown> | null = null;
    try {
      const raw = await callOpenAICompatible(options.llmConfig, system, retryPrompt, options.signal);
      parsed = repairAndParseJson(raw);
    } catch (error) {
      if (!(error instanceof SyntaxError) || options.signal?.aborted) throw error;
    }
    if (parsed && hasModuleContent(module, parsed)) return parsed;
    const reason = parsed ? 'JSON 缺少可用的方案内容' : '模型回复无法解析为有效 JSON';
    if (attempt === 1) throw new Error(reason + '（已尝试本地修复并在线重试 1 次）');
    onRetry(reason);
    retryPrompt = prompt + '\n上次' + reason + '。请按系统字段重新输出完整 JSON 对象，检查引号、转义和括号，不附解释。';
  }
}

export async function runAgentModule(
  payload: AnyModulePayload,
  options: RunAgentOptions
): Promise<{ output: AnyModuleOutput; stages: AgentStageEvent[] }> {
  const names = STAGE_NAMES[payload.module];
  const stages: AgentStageEvent[] = [];
  const emit = (ev: AgentStageEvent) => {
    stages.push(ev);
    options.onStageEvent?.(ev);
  };

  const customKnowledge = options.customKnowledge ?? [];
  const bedSizeMm = options.llmConfig.printerBedMm || 200;

  emit({ stage: 1, name: names[0], status: 'running', summary: '正在解析输入文本与客观要素...' });

  let baseOffline:
    | { facts: string[]; citations: KnowledgeEntry[]; output: LessonOutput }
    | { facts: string[]; citations: KnowledgeEntry[]; output: ObservationOutput }
    | { facts: string[]; citations: KnowledgeEntry[]; output: Toy3DOutput };

  if (payload.module === 'lesson-optimizer') {
    baseOffline = runLessonOffline(payload.input, customKnowledge);
  } else if (payload.module === 'observation-tracker') {
    baseOffline = runObservationOffline(payload.input, customKnowledge);
  } else {
    baseOffline = runToy3DOffline(payload.input, customKnowledge, bedSizeMm);
  }

  emit({
    stage: 1,
    name: names[0],
    status: baseOffline.output && 'needsMoreInfo' in baseOffline.output && baseOffline.output.needsMoreInfo ? 'warn' : 'done',
    summary: baseOffline.facts[0] ?? '已完成输入要素抽取',
    detail: baseOffline.facts
  });

  if ('needsMoreInfo' in baseOffline.output && baseOffline.output.needsMoreInfo) {
    emit({
      stage: 2,
      name: names[1],
      status: 'done',
      summary: `已就绪 ${baseOffline.citations.length} 条本地标准，等待补充信息后执行深度生成`
    });
    emit({
      stage: 3,
      name: names[2],
      status: 'warn',
      summary: '输入信息过短，已返回引导追问卡片'
    });
    emit({
      stage: 4,
      name: names[3],
      status: 'done',
      summary: '防幻觉追问校验通过'
    });
    return { output: baseOffline.output, stages };
  }

  emit({
    stage: 2,
    name: names[1],
    status: 'done',
    summary: `本地 Hybrid RAG 精准命中 ${baseOffline.citations.length} 条权威依据`,
    detail: baseOffline.citations.map((c) => `${c.id}: ${c.title}`)
  });

  const canTryLive = options.llmConfig.mode === 'live' && Boolean(options.llmConfig.apiKey?.trim());
  let finalOutput: AnyModuleOutput = baseOffline.output;
  let fallbackNote: string | undefined;

  emit({
    stage: 3,
    name: names[2],
    status: 'running',
    summary: canTryLive
      ? `正在调用 ${options.llmConfig.model || 'DeepSeek'} 结合检索依据生成结构化方案...`
      : '使用同构本地高仿真循证引擎生成结构化方案...'
  });

  if (options.llmConfig.mode === 'live') {
    try {
      if (!canTryLive) throw new Error('在线模式缺少可用的客户端或服务端密钥');
      const sysPrompt =
        options.customPrompts?.[payload.module]?.trim() || DEFAULT_SYSTEM_PROMPTS[payload.module];
      const ragContext = baseOffline.citations
        .map((c) => `[${c.id}] (${c.source}) ${c.title}: ${c.content}`)
        .join('\n');

      // OCR 已提取正文，避免把整张照片的 base64 串当成文本发给模型。
      const inputText = JSON.stringify(payload.input, (key, value) => key === 'photoDataUrl' ? undefined : value);
      const userPrompt = `【用户输入】\n${inputText}\n\n【本地知识库参考，仅采纳与输入相符的情境】\n${ragContext}\n\n请严格仅输出合法 JSON 对象，不要附加多余解释文本。`;

      const parsed = await generateStructuredOutput(payload.module, options, sysPrompt, userPrompt, reason => {
        emit({ stage: 3, name: names[2], status: 'running', summary: reason + '，正在请求模型修复…' });
      });

      if (payload.module === 'lesson-optimizer') {
        finalOutput = normalizeLessonOutput(parsed, baseOffline.output as LessonOutput, payload.input.rawText);
      } else if (payload.module === 'observation-tracker') {
        finalOutput = normalizeObservationOutput(parsed, baseOffline.output as ObservationOutput);
      } else {
        finalOutput = normalizeToyOutput(parsed, baseOffline.output as Toy3DOutput, bedSizeMm);
      }
    } catch (err) {
      if (options.signal?.aborted) {
        throw err;
      }
      fallbackNote = err instanceof Error ? err.message : '在线大模型连接失败，已自动切换同构本地引擎演示';
      finalOutput = {
        ...baseOffline.output,
        modeUsed: 'offline',
        fallbackReason: fallbackNote
      };
    }
  }

  emit({
    stage: 3,
    name: names[2],
    status: fallbackNote ? 'warn' : 'done',
    summary: fallbackNote
      ? `在线推理降级提示：${fallbackNote}`
      : finalOutput.modeUsed === 'live'
        ? `已完成 ${options.llmConfig.model || 'DeepSeek'} 循证方案生成`
        : '已完成同构本地高仿真循证方案生成'
  });

  if (finalOutput.module === 'lesson-optimizer') {
    finalOutput = enforceLessonEthics(finalOutput);
  } else if (finalOutput.module === 'observation-tracker') {
    finalOutput = enforceObservationEthics(finalOutput);
  } else {
    const s1 = sanitizeTextAndLog(finalOutput.educationalValue);
    finalOutput = {
      ...finalOutput,
      educationalValue: s1.sanitized,
      ethicsLog: [...finalOutput.ethicsLog, ...s1.logs]
    };
  }

  const stage4Summary =
    finalOutput.module === 'toy-3d-studio'
      ? finalOutput.cadResult.safety.badgeText
      : finalOutput.ethicsLog.length > 0
        ? `已拦截并改写 ${finalOutput.ethicsLog.length} 处医学诊断或不当用词，合规通过`
        : '教育伦理与非临床诊断合规校验通过（0 违规项）';

  emit({
    stage: 4,
    name: names[3],
    status: 'done',
    summary: stage4Summary,
    detail: finalOutput.ethicsLog
  });

  return { output: finalOutput, stages };
}
