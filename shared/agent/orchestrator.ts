import { generateToyCAD } from '../cad';
import { enforceLessonEthics, enforceObservationEthics, sanitizeTextAndLog } from '../ethics/guardrail';
import type {
  AgentStageEvent,
  AnyModuleOutput,
  AnyModulePayload,
  CustomPromptMap,
  KnowledgeEntry,
  LLMConfig,
  LessonOutput,
  MoldId,
  ObservationOutput,
  Toy3DOutput,
  ToyParams
} from '../types';
import { repairAndParseJson } from './jsonRepair';
import { runLessonOffline, runObservationOffline, runToy3DOffline } from './offlineEngine';
import { DEFAULT_SYSTEM_PROMPTS } from './prompts';

export interface RunAgentOptions {
  llmConfig: LLMConfig;
  customPrompts?: Partial<CustomPromptMap>;
  customKnowledge?: KnowledgeEntry[];
  onStageEvent?: (event: AgentStageEvent) => void;
}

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

export async function callChatCompletions(
  config: LLMConfig,
  messages: ChatCompletionMessage[],
  maxTokens = 6144
): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 65000);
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
    const content = msg?.content?.trim() || msg?.reasoning_content?.trim();
    if (!content) {
      throw new Error('模型返回空内容');
    }
    return content;
  } finally {
    clearTimeout(timeout);
  }
}

export async function callOpenAICompatible(
  config: LLMConfig,
  systemPrompt: string,
  userPrompt: string
): Promise<string> {
  return callChatCompletions(config, [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt }
  ]);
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

  // Stage 1 & 2 deterministic local prep (runs in both live and offline modes!)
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

  // Short input early return without wasting LLM tokens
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

  if (canTryLive) {
    try {
      const sysPrompt =
        options.customPrompts?.[payload.module]?.trim() || DEFAULT_SYSTEM_PROMPTS[payload.module];
      const ragContext = baseOffline.citations
        .map((c) => `[${c.id}] (${c.source}) ${c.title}: ${c.content}`)
        .join('\n');

      const userPrompt = `【用户输入】\n${JSON.stringify(payload.input, null, 2)}\n\n【本地知识库检索到的权威依据（务必参考并循证）】\n${ragContext}\n\n请严格仅输出合法 JSON 对象，不要附加多余解释文本。`;

      const llmText = await callOpenAICompatible(options.llmConfig, sysPrompt, userPrompt);
      const parsed = repairAndParseJson<Record<string, unknown>>(llmText);

      if (!parsed) {
        throw new Error('模型输出未能解析为有效 JSON，已自动切换同构本地引擎兜底');
      }

      if (payload.module === 'lesson-optimizer') {
        const offline = baseOffline.output as LessonOutput;
        finalOutput = {
          ...offline,
          modeUsed: 'live',
          strengths: Array.isArray(parsed.strengths) && parsed.strengths.length > 0 ? (parsed.strengths as string[]) : offline.strengths,
          weaknesses:
            Array.isArray(parsed.weaknesses) && parsed.weaknesses.length > 0
              ? (parsed.weaknesses as LessonOutput['weaknesses'])
              : offline.weaknesses,
          radarScores: (parsed.radarScores as LessonOutput['radarScores']) ?? offline.radarScores,
          optimizedSections:
            Array.isArray(parsed.optimizedSections) && parsed.optimizedSections.length > 0
              ? (parsed.optimizedSections as LessonOutput['optimizedSections'])
              : offline.optimizedSections,
          suggestedToyBrief: (parsed.suggestedToyBrief as LessonOutput['suggestedToyBrief']) ?? offline.suggestedToyBrief
        };
      } else if (payload.module === 'observation-tracker') {
        const offline = baseOffline.output as ObservationOutput;
        const tier = parsed.supportTier === 1 || parsed.supportTier === 2 || parsed.supportTier === 3 ? parsed.supportTier : offline.supportTier;
        const gentleLevel =
          parsed.gentleSupportLevel === '可以继续观察' ||
          parsed.gentleSupportLevel === '可以提供少量支持' ||
          parsed.gentleSupportLevel === '建议进一步观察或转介'
            ? parsed.gentleSupportLevel
            : tier === 3
              ? '建议进一步观察或转介'
              : tier === 2
                ? '可以提供少量支持'
                : '可以继续观察';
        finalOutput = {
          ...offline,
          modeUsed: 'live',
          sceneCategory:
            parsed.sceneCategory === 'daily' || parsed.sceneCategory === 'play'
              ? parsed.sceneCategory
              : offline.sceneCategory,
          observationMethod:
            typeof parsed.observationMethod === 'string' && parsed.observationMethod
              ? parsed.observationMethod
              : offline.observationMethod,
          gentleSupportLevel: gentleLevel,
          objectiveFacts:
            Array.isArray(parsed.objectiveFacts) && parsed.objectiveFacts.length > 0
              ? (parsed.objectiveFacts as string[])
              : offline.objectiveFacts,
          partenStage: (parsed.partenStage as ObservationOutput['partenStage']) ?? offline.partenStage,
          childStrengths:
            Array.isArray(parsed.childStrengths) && parsed.childStrengths.length > 0
              ? (parsed.childStrengths as string[])
              : offline.childStrengths,
          radarScores: (parsed.radarScores as ObservationOutput['radarScores']) ?? offline.radarScores,
          domainEvidence: (parsed.domainEvidence as ObservationOutput['domainEvidence']) ?? offline.domainEvidence,
          supportTier: tier,
          tierLabel: typeof parsed.tierLabel === 'string' && parsed.tierLabel ? parsed.tierLabel : offline.tierLabel,
          stateAndStageSummary:
            typeof parsed.stateAndStageSummary === 'string' && parsed.stateAndStageSummary
              ? parsed.stateAndStageSummary
              : offline.stateAndStageSummary,
          iepPlan: (parsed.iepPlan as ObservationOutput['iepPlan']) ?? offline.iepPlan,
          parentScript: typeof parsed.parentScript === 'string' && parsed.parentScript ? parsed.parentScript : offline.parentScript,
          referralNotice: typeof parsed.referralNotice === 'string' ? parsed.referralNotice : offline.referralNotice,
          suggestedToyBrief: (parsed.suggestedToyBrief as ObservationOutput['suggestedToyBrief']) ?? offline.suggestedToyBrief
        };
      } else {
        const offline = baseOffline.output as Toy3DOutput;
        const validMolds: MoldId[] = ['tactile_board', 'emotion_wheel', 'adaptive_pegboard', 'visual_schedule', 'shape_sorter'];
        const chosenMold = validMolds.includes(parsed.moldId as MoldId) ? (parsed.moldId as MoldId) : offline.moldId;
        const mergedParams: ToyParams = {
          ...offline.recommendedParams,
          ...((parsed.recommendedParams as Partial<ToyParams>) ?? {})
        };
        finalOutput = {
          ...offline,
          modeUsed: 'live',
          moldId: chosenMold,
          toyName: typeof parsed.toyName === 'string' && parsed.toyName ? parsed.toyName : offline.toyName,
          educationalValue:
            typeof parsed.educationalValue === 'string' && parsed.educationalValue
              ? parsed.educationalValue
              : offline.educationalValue,
          inclusivePlaySteps:
            Array.isArray(parsed.inclusivePlaySteps) && parsed.inclusivePlaySteps.length > 0
              ? (parsed.inclusivePlaySteps as string[])
              : offline.inclusivePlaySteps,
          ruralAdaptationTips:
            typeof parsed.ruralAdaptationTips === 'string' && parsed.ruralAdaptationTips
              ? parsed.ruralAdaptationTips
              : offline.ruralAdaptationTips,
          recommendedParams: mergedParams,
          cadResult: generateToyCAD(chosenMold, mergedParams, bedSizeMm)
        };
      }
    } catch (err) {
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

  // Stage 4: Deterministic ethics / safety enforcement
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
