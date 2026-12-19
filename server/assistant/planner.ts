import type {
  AgeGroup,
  CanvasArtifact,
  LLMConfig,
  PlayZone
} from '../../shared/types';
import type { AssistantPlan } from '../../shared/assistant/types';
import { CLASS_TYPE_LABELS, classContextToAgeGroup, describeClassContext, type ClassContext } from '../../shared/classContext';
import { PLANNER_MAX_TOKENS, PLANNER_TIMEOUT_MS } from '../../shared/assistant/limits';
import { validateAssistantPlan } from '../../shared/assistant/planSchema';
import { repairAndParseJson } from '../../shared/agent/jsonRepair';
import { callChatCompletions } from '../../shared/agent/orchestrator';

export const PLANNER_SYSTEM_PROMPT = `你是“童融智评”教研总控的计划员。老师一句话里如果包含多个可执行的动作，你要把它拆成最多 4 步的计划，按顺序交给执行器；如果只有一个动作、只是提问或闲聊，就交给单步流程。

【可用工具】
1. analyzeObservation — 分析幼儿观察记录。
   args: { childAlias: string, ageGroup: '2-3'|'3-4'|'4-5'|'5-6', playZone: string, rawText: string, selectedTags?: string[] }
   必须知道：孩子化名、班型、发生场景、观察原文（至少 15 字的具体表现）。缺任何一项就放进 missing，不能编造。
2. optimizeLesson — 评估并优化一份老师已有的教案。
   args: { title: string, ageGroup: '2-3'|'3-4'|'4-5'|'5-6', rawText: string, needsFocus?: string[] }
   rawText 必须是老师的原教案正文。老师没有给原教案就放进 missing，绝不凭空编一份教案。
3. generateToy — 生成 3D 玩教具方案与图纸。
   args: { sourceModule: 'lesson-optimizer'|'observation-tracker'|'standalone', sourceTitle: string, ageGroup: '2-3'|'3-4'|'4-5'|'5-6', targetDomains: ('language'|'social'|'emotion'|'cognition'|'sensory')[], designGoal: string, constraints?: string }
   targetDomains 至少 1 项。
4. searchKnowledge — 查知识库（政策法规、评估观察、课程与活动、理论、案例）找依据。
   args: { query: string, category?: 'policy'|'observation'|'curriculum'|'theory'|'case', topK?: number }
   老师问“指南/依据/知识库怎么说/为什么/怎么办”且同时还有其他动作时使用。只能查知识库，返回有没有依据。
5. queryArchive — 查询当前账号里已保存的成长档案。
   args: { childAlias?: string, limit?: number }
   只读查询，不需要确认。
6. saveArchive — 把一段观察或成果存进成长档案（需要教师先确认才会写入）。
   args: { childAlias: string, ageGroup: '2-3'|'3-4'|'4-5'|'5-6', playZone: string, summary: string }
   缺孩子化名/班型/场景/摘要时放进 missing。
7. savePlan — 收藏一份班级方案（需要教师先确认才会写入）。
   args: { title: string, summary: string, category?: 'daily'|'play'|'lesson'|'toy' }
   缺标题或摘要时放进 missing。
8. exportDoc — 把内容导出成可下载的文档（需要教师先确认才会导出）。
   args: { title: string, content: string, format?: 'md' }
   缺标题或正文时放进 missing。

【playZone 只能从这些值里选】入园问好、进餐、午睡、盥洗如厕、游戏活动、同伴交往、集体活动、活动转换、户外、生活过渡环节、建构区、角色区、美工区、户外感统、绘本阅读。如果老师说的是自定义场景（如“种植角”“木工坊”），不要硬塞进以上枚举，可在 playZone 填最接近的一项，并在参数里另加 customScene 保存老师原词。

【跨步骤引用】下游步骤要用上一步的结果时，把对应参数值写成引用对象：
  {"$ref":"s1.artifact"}          上一步已生成的画布成果
  {"$ref":"s1.data.title"}        上一步给出的一句话标题
  {"$ref":"s1.data.childAlias"}   上一步用的孩子化名
  {"$ref":"s1.data.ageGroup"}     上一步用的班型
能直接写清楚就直接写，只在确实依赖上一步结果时用引用。

【只输出下面这一个 JSON，不要解释，不要 Markdown 代码块】
{
  "schemaVersion": "assistant-plan-v1",
  "intent": "multi-step" | "single" | "clarify",
  "steps": [
    { "id": "s1", "tool": "工具名", "args": { }, "dependsOn": [], "critical": true, "reason": "给老师看的一句大白话" }
  ],
  "missing": [
    { "field": "lessonRawText", "question": "请把原来的教案粘贴或拍照发给我，我才能在您的原教案上改。", "requiredForStepId": "s2" }
  ],
  "reply": ""
}

【规则】
1. 最多 4 步，id 依次是 s1、s2、s3、s4；dependsOn 只能引用排在前面的步骤 id。
2. 只有一个动作、纯提问、打招呼、闲聊、查资料 → intent 填 "single"，steps 为空数组。
3. 缺少必要信息（原教案正文、孩子化名、班型、观察原文）→ intent 填 "clarify"，steps 必须为空数组，把要问的话写进 missing；每个问题一句话、说人话。能猜到的上下文（历史消息、当前画布成果、提示的班型/化名）要用上，不要重复问老师已经说过的信息。
4. 老师要求“存进成长档案 / 收藏方案 / 导出文档”时，用 saveArchive / savePlan / exportDoc 排进计划（执行前会先请老师确认，确认后才写入或导出）；老师只是问“查一下档案里有没有”时用 queryArchive，不要写 missing。
5. 老师只有观察原文、没提原教案，却要求“改教案 / 优化教案 / 出配套活动” → 必须把原教案正文放进 missing，不能拿观察原文当教案。
6. reason 用老师看得懂的大白话，不要出现工具名、参数名、prompt、JSON 这些词。
7. critical：这一步是不是老师这次要求的主目标。核心成果步骤填 true，辅助步骤填 false。
8. 老师明确说“不要记住 / 别记下来”时，不要把这个偏好转成任何步骤；规划器本身不保存长期记忆。`;

export interface PlanAssistantTurnInput {
  message: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  activeArtifact?: CanvasArtifact | null;
  ageGroupHint?: AgeGroup;
  sceneHint?: PlayZone;
  customScene?: string;
  childAliasHint?: string;
  /** 已由教师确认（或模型高置信度判定）的班型上下文 */
  classContext?: ClassContext;
  /** 与本轮相关的长期记忆摘要（已按账号/班级/同学/会话筛选并限长） */
  memoryContext?: string;
}

export interface PlanAssistantTurnOptions {
  llmConfig: LLMConfig;
  signal?: AbortSignal;
  onModelCall?: () => void;
  requestId?: string;
}

export type PlanAssistantTurnResult =
  | { kind: 'plan'; plan: AssistantPlan }
  | { kind: 'clarify'; plan: AssistantPlan }
  | { kind: 'single' };

function truncate(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max)}…`;
}

/** 只给规划器类型 + 标题摘要（≤200 字），绝不塞整个 artifact JSON。 */
function summarizeActiveArtifact(artifact: CanvasArtifact | null | undefined): string {
  if (!artifact) return '无';
  let summary: string;
  if (artifact.module === 'lesson-optimizer') {
    summary = `教案优化成果；标题=${artifact.lessonTitle}；班型=${artifact.ageGroup}；已微调环节数=${artifact.optimizedSections.length}`;
  } else if (artifact.module === 'observation-tracker') {
    summary = `观察分析成果；孩子化名=${artifact.childAlias}；班型=${artifact.ageGroup}；场景=${artifact.playZone}；当前阶段=${artifact.partenStage.stageName}`;
  } else {
    const age = artifact.ageGroup ? `；班型=${artifact.ageGroup}` : '';
    summary = `3D 玩教具成果；名称=${artifact.toyName}；模具=${artifact.moldId}${age}`;
  }
  return truncate(summary, 200);
}

export function buildPlannerUserPrompt(input: PlanAssistantTurnInput): string {
  const lines: string[] = [];
  lines.push('【老师本轮消息】');
  lines.push(truncate(input.message, 2000));
  lines.push('');

  const history = (input.history ?? []).slice(-6);
  if (history.length > 0) {
    lines.push('【最近对话】');
    for (const turn of history) {
      const speaker = turn.role === 'user' ? '老师' : '助手';
      const content = truncate(turn.content ?? '', 300);
      if (content) lines.push(`${speaker}：${content}`);
    }
    lines.push('');
  }

  lines.push('【当前画布成果】');
  lines.push(summarizeActiveArtifact(input.activeArtifact));
  lines.push('');

  const hints: string[] = [];
  const nonStandardClass =
    input.classContext?.status === 'confirmed' &&
    (input.classContext.classType === 'other' || input.classContext.classType === 'none');
  const confirmedAge = classContextToAgeGroup(input.classContext);
  // 有当前会话已确认的 classContext 时只认它，不再叠加客户端旧的 ageGroupHint；无 classContext 时才兼容旧单轮提示
  if (input.ageGroupHint && !nonStandardClass && !confirmedAge) hints.push(`班型提示：${input.ageGroupHint}`);
  if (input.classContext?.classType && input.classContext.status === 'confirmed') {
    const cc = input.classContext;
    const label = describeClassContext(cc);
    const age = cc.classType === 'other' || cc.classType === 'none' ? '' : `（对应年龄段 ${confirmedAge ?? '按班型对应'}）`;
    const count = cc.classCount ? `；班级数量 ${cc.classCount} 个` : '';
    const kind = cc.classType === 'other' || cc.classType === 'none' ? '；不属于标准小/中/大班，不要硬套小中大班的年龄和做法' : '';
    hints.push(`已确认班型：${label}${age}${count}；来源=${cc.source === 'teacher' ? '教师选择' : '系统识别'}${kind}`);
  } else if (input.classContext?.classType) {
    hints.push(`待确认班型建议：${CLASS_TYPE_LABELS[input.classContext.classType]}；老师尚未确认，缺班型时请放进 missing 询问`);
  }
  if (input.customScene?.trim()) {
    hints.push(`自定义场景：${input.customScene.trim().slice(0, 30)}${input.sceneHint ? `（可参考的枚举：${input.sceneHint}，但不要改掉自定义场景原词）` : ''}`);
  } else if (input.sceneHint) hints.push(`场景提示：${input.sceneHint}`);
  if (input.childAliasHint?.trim()) hints.push(`孩子化名提示：${input.childAliasHint.trim()}`);
  if (hints.length > 0) {
    lines.push('【提示信息】');
    lines.push(...hints);
  }
  const memory = (input.memoryContext ?? '').trim();
  if (memory) {
    lines.push('');
    lines.push('【相关长期记忆（只作参考，不要逐条复述）】');
    lines.push(truncate(memory, 600));
  }
  return lines.join('\n');
}

export async function planAssistantTurn(
  input: PlanAssistantTurnInput,
  options: PlanAssistantTurnOptions
): Promise<PlanAssistantTurnResult> {
  const config: LLMConfig = { ...options.llmConfig, temperature: 0 };
  const baseUserPrompt = buildPlannerUserPrompt(input);
  let lastErrors: string[] = [];

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const userPrompt =
      attempt === 0
        ? baseUserPrompt
        : `${baseUserPrompt}\n\n上次输出有以下问题：${lastErrors.join('；')}。请重新只输出一个合法 JSON。`;

    const raw = await callChatCompletions(
      config,
      [
        { role: 'system', content: PLANNER_SYSTEM_PROMPT },
        { role: 'user', content: userPrompt }
      ],
      {
        maxTokens: PLANNER_MAX_TOKENS,
        reasoningEffort: 'low',
        timeoutMs: PLANNER_TIMEOUT_MS,
        signal: options.signal,
        allowReasoningFallback: true,
        onModelCall: options.onModelCall,
        requestId: options.requestId,
        feature: 'assistant-plan'
      }
    );

    const parsed = repairAndParseJson<unknown>(raw);
    if (parsed === null) {
      lastErrors = ['输出不是合法的 JSON 对象'];
      continue;
    }
    const validated = validateAssistantPlan(parsed);
    if (!validated.ok) {
      lastErrors = validated.errors;
      continue;
    }

    const plan = validated.plan;
    if (plan.intent === 'single') return { kind: 'single' };
    if (plan.intent === 'clarify' || plan.missing.length > 0) return { kind: 'clarify', plan };
    return { kind: 'plan', plan };
  }

  // 连续两次不合法：不展示半截计划，交回现有单步流程。
  return { kind: 'single' };
}
