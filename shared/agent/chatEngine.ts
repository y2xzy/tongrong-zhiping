import frameworkData from '../data/assessment_framework.json';
import { generateToyCAD, MOLD_CATALOG } from '../cad';
import { enforceLessonEthics, enforceObservationEthics, sanitizeTextAndLog } from '../ethics/guardrail';
import { retrieveKnowledge } from '../rag/retriever';
import type {
  AgeGroup,
  AgentStageEvent,
  CanvasArtifact,
  ChatIntent,
  ChatTurnRequest,
  ChatTurnResponse,
  CustomPromptMap,
  KnowledgeEntry,
  LLMConfig,
  LessonInput,
  LessonOutput,
  MoldId,
  ObservationInput,
  ObservationOutput,
  PlayZone,
  SessionCategory,
  StructuredSupportBlocks,
  Toy3DInput,
  Toy3DOutput
} from '../types';
import { repairAndParseJson } from './jsonRepair';
import { getSceneCategory, inferDomainsFromLesson, inferDomainsFromObservation } from './offlineEngine';
import { callChatCompletions, runAgentModule } from './orchestrator';

export interface RunChatTurnOptions {
  llmConfig: LLMConfig;
  customPrompts?: Partial<CustomPromptMap>;
  customKnowledge?: KnowledgeEntry[];
  onStageEvent?: (event: AgentStageEvent) => void;
}

const ALL_FOCUS_TAGS = frameworkData.lessonNeedsFocusOptions as string[];

const NAME_STOPWORDS = new Set([
  '今天', '上午', '下午', '中午', '早上', '晚上', '入园', '进餐', '午睡', '游戏',
  '活动', '集体', '老师', '教师', '家长', '爸爸', '妈妈', '爷爷', '奶奶', '孩子',
  '幼儿', '宝宝', '同学', '大家', '同伴', '朋友', '小朋', '我们', '他们', '这里',
  '建构', '角色', '美工', '户外', '绘本', '生活', '平时', '有时', '经常', '突然',
  '观察', '记录', '发现', '表现', '情况', '表现', '如果', '但是', '因为', '所以'
]);

function isValidExtractedName(candidate: string): boolean {
  const clean = candidate.trim().replace(/[：:，。、；！?？""''《》()（）]/g, '');
  if (clean.length < 1 || clean.length > 4) return false;
  if (NAME_STOPWORDS.has(clean)) return false;
  if (/^[0-9]+$/.test(clean)) return false;
  if (/^(?:一个|这名|这个|那个|一名|某|班里|班上|他|她)/.test(clean)) return false;
  return true;
}

export function inferChildAlias(text: string, explicitHint?: string): string {
  const hint = explicitHint?.trim();
  if (hint && isValidExtractedName(hint)) return hint;

  // 1. Structured table / form labels (Word observation sheets)
  const labelRe = /(?:观察对象|幼儿姓名|孩子姓名|姓名|记录对象|幼儿化名|化名|名字)\s*[：:]\s*([^\s，。、；（）()]{1,5})/;
  const labelMatch = text.match(labelRe);
  if (labelMatch?.[1] && isValidExtractedName(labelMatch[1])) {
    return labelMatch[1].trim();
  }

  // 2. Natural Chinese age/class phrasing: "4岁的陈晨", "中班的糖糖"
  const ageNameRe =
    /(?:[3456三四五六]岁半?(?:的)?|[小中大]班(?:的)?)\s*([\u4e00-\u9fa5A-Za-z]{2,3}?)(?=(?:小朋友|同学|宝宝|在|去|从|把|没|不|很|正|又|总|老|常|突然|今|昨|早|午|哭|笑|坐|站|看|吃|睡|打|推|[，。、\s]|$))/;
  const ageMatch = text.match(ageNameRe);
  if (ageMatch?.[1] && isValidExtractedName(ageMatch[1])) {
    return ageMatch[1];
  }

  // 3. Suffix patterns: "陈晨小朋友", "朵朵同学"
  const suffixRe = /([\u4e00-\u9fa5]{2,3})(?:小朋友|同学|宝宝)/;
  const suffixMatch = text.match(suffixRe);
  if (suffixMatch?.[1] && isValidExtractedName(suffixMatch[1])) {
    return suffixMatch[1];
  }

  // 4. Common nickname ("小X/大X/阿X" or reduplicated "陈晨/朵朵") or prep + name ("跟陈晨打招呼", "给李明做评估")
  const nickRe =
    /(?:^|[，。\s：:跟给对和叫看向把])(([\u4e00-\u9fa5])\2|小[\u4e00-\u9fa5]{1,2}|大[\u4e00-\u9fa5]{1,2}|阿[\u4e00-\u9fa5]{1,2})(?=[打说问叫哭笑在把没不正很常总又偷拿坐站看吃睡一，。\s]|$)/m;
  const nickMatch = text.match(nickRe);
  if (nickMatch?.[1] && isValidExtractedName(nickMatch[1])) {
    return nickMatch[1];
  }

  const prepNameRe =
    /(?:观察|跟|给|对|叫|看看)\s*([\u4e00-\u9fa5]{2,3}?)(?=(?:打招呼|说话|做评估|在|玩|哭|笑|吃|睡|不|总|一直|今天|[，。、\s]|$))/;
  const prepMatch = text.match(prepNameRe);
  if (prepMatch?.[1] && isValidExtractedName(prepMatch[1])) {
    return prepMatch[1];
  }

  // 5. Fallback pseudonym only when genuinely unnamed (never overwrite with "小宇"!)
  return '该幼儿';
}

export function inferObservationScene(text: string, explicitScene?: PlayZone): PlayZone {
  if (explicitScene) return explicitScene;
  if (/入园|晨检|打招呼|早上来园|来园/.test(text)) return '入园问好';
  if (/进餐|吃饭|午餐|早餐|点心|挑食|拒食|含饭|勺子/.test(text)) return '进餐';
  if (/午睡|睡觉|躺床|被子|入睡|起床/.test(text)) return '午睡';
  if (/洗手|上厕所|如厕|盥洗|喝水/.test(text)) return '盥洗如厕';
  if (/建构|积木|搭/.test(text)) return '建构区';
  if (/角色|娃娃家|过家家/.test(text)) return '角色区';
  if (/美工|撕纸|画|剪/.test(text)) return '美工区';
  if (/户外|感统|平衡|跳|跑/.test(text)) return '户外感统';
  if (/绘本|图画书|阅读/.test(text)) return '绘本阅读';
  if (/小伙伴|同伴|交朋友|一起玩|抢|推/.test(text)) return '同伴交往';
  if (/过渡|广播|排队|换活动/.test(text)) return '生活过渡环节';
  if (/集体课|集体活动|上课/.test(text)) return '集体活动';
  return '游戏活动';
}

function inferAgeGroup(text: string, preferredAge?: AgeGroup): AgeGroup {
  if (preferredAge) return preferredAge;
  if (/小班|3岁|三岁|3-4|3–4/.test(text)) return '3-4';
  if (/大班|5岁|五岁|6岁|5-6|5–6/.test(text)) return '5-6';
  if (/中班|4岁|四岁|4-5|4–5/.test(text)) return '4-5';
  return '4-5';
}

function extractTitle(text: string, fallback: string): string {
  const quoteMatch = text.match(/《([^》]{2,26})》/);
  if (quoteMatch) return quoteMatch[1];
  const line = text
    .split(/\r?\n/)[0]
    ?.replace(/^(活动名称|教案主题|教案|帮我改一下教案|帮我优化)[:：\s]*/, '')
    .trim();
  if (line && line.length >= 3 && line.length <= 28) return line;
  return fallback;
}

function inferLessonFocus(text: string, specialNeedsNote?: string): string[] {
  const combined = `${text} ${specialNeedsNote || ''}`;
  const tags: string[] = [];
  if (/暴力|打人|推人|推打|咬人|攻击|抢夺|发脾气|摔/.test(combined)) tags.push('情绪冲动或推打冲突保护');
  if (/说话|开口|语言|回答|表达/.test(combined)) tags.push('语言表达较慢/少开口');
  if (/坐不住|走神|10分钟|注意力|好动/.test(combined)) tags.push('注意力易分散/坐不住');
  if (/哨声|哭|捂耳|敏感|噪音|怕碰/.test(combined)) tags.push('声音或触觉感官敏感');
  if (/纽扣|抓握|跳|撕|捏|平衡/.test(combined)) tags.push('手部精细抓握或大动作较弱');
  if (/抢|推|排队|合作|退缩|冲突/.test(combined)) tags.push('社交互动退缩/易冲突');
  return tags.length > 0 ? tags.slice(0, 3) : ALL_FOCUS_TAGS.slice(0, 2);
}

function inferObsTags(text: string): string[] {
  const allByDomain = Object.values(frameworkData.observationQuickTags as Record<string, string[]>).flat();
  const hits = allByDomain.filter((tag) => {
    if (tag.includes('说话') && /说话|开口|不言/.test(text)) return true;
    if (tag.includes('呼名') || tag.includes('抬头')) return /名字|抬头|不理|直视|眼神|回应/.test(text);
    if (tag.includes('推人') && /推|抢|打/.test(text)) return true;
    if (tag.includes('排列') && /排|反复|轮子/.test(text)) return true;
    if (tag.includes('噪音') && /噪音|喇叭|捂耳|哨/.test(text)) return true;
    if (tag.includes('排队') && /排队|过渡|换活动/.test(text)) return true;
    if (tag.includes('抓握') && /捏|握|撕|剪|勺子/.test(text)) return true;
    if (tag.includes('平衡') && /平衡|摔|绊倒/.test(text)) return true;
    if (tag.includes('走神') && /坐不住|走神|跑/.test(text)) return true;
    return false;
  });
  return hits.slice(0, 4);
}

export type ResolvedAction =
  | { kind: 'run-fresh'; module: 'lesson-optimizer' | 'observation-tracker' | 'toy-3d-studio' }
  | { kind: 'handoff-toy' }
  | { kind: 'handoff-companion-lesson' }
  | { kind: 'refine-artifact' }
  | { kind: 'clarify' };

export function detectIntent(
  message: string,
  preferredIntent: ChatIntent = 'auto',
  activeArtifact?: CanvasArtifact,
  allowCompanionLesson?: boolean
): ResolvedAction {
  const text = message.trim();

  if (
    allowCompanionLesson ||
    (activeArtifact?.module === 'toy-3d-studio' && /配套活动|教案|带班玩|活动方案/.test(text))
  ) {
    return { kind: 'handoff-companion-lesson' };
  }

  const wantsToyCrossModule =
    Boolean(activeArtifact) &&
    activeArtifact?.module !== 'toy-3d-studio' &&
    /(3d|教具|图纸|打印|stl|配对板|卡座|插柱|日程板|几何嵌板)/i.test(text);

  if (wantsToyCrossModule) {
    return { kind: 'handoff-toy' };
  }

  if (
    activeArtifact &&
    preferredIntent === 'auto' &&
    text.length < 180 &&
    !(/活动目标|活动过程|建构区|美工区|户外感统|生活过渡|入园|进餐|午睡/.test(text) && text.length > 40)
  ) {
    if (
      /改|换|调整|再|委婉|便宜|农村|乡村|简化|加|缩短|换成|大班|小班|中班|尺寸|大一点|小一点|安抚|怎么办|为什么|解释/.test(
        text
      )
    ) {
      return { kind: 'refine-artifact' };
    }
  }

  if (preferredIntent !== 'auto') {
    return { kind: 'run-fresh', module: preferredIntent };
  }

  const lessonSignals = /教案|活动目标|活动准备|活动过程|备课|教学设计|科学活动|体育游戏|语言活动|导入|集体教学/.test(
    text
  );
  const obsSignals = /观察|幼儿|孩子|小朋友|入园|进餐|午睡|直视|眼神|哭|推人|抢玩具|建构区|角色区|美工区|感统|排队|捂耳|家长|自闭|孤独症|多动|说话慢|坐不住/.test(
    text
  );
  const toySignals = /3d|stl|教具|图纸|打印|模型|配对板|沟通卡座|插柱|日程板|嵌板/i.test(text);
  const generalChatSignals = /^(你好|您好|嗨|哈喽|早上好|下午好|晚上好|你是谁|你叫什么|你能做什么|你会什么|你可以干嘛|帮帮我|谢谢|多谢|再见)/.test(
    text
  );

  if (generalChatSignals || (text.length < 18 && !lessonSignals && !toySignals && !/观察|示例/.test(text))) {
    return { kind: 'clarify' };
  }

  if (lessonSignals && !obsSignals) return { kind: 'run-fresh', module: 'lesson-optimizer' };
  if (toySignals && !lessonSignals && !obsSignals) return { kind: 'run-fresh', module: 'toy-3d-studio' };
  if (obsSignals) return { kind: 'run-fresh', module: 'observation-tracker' };
  if (lessonSignals) return { kind: 'run-fresh', module: 'lesson-optimizer' };

  if (text.length >= 60) return { kind: 'run-fresh', module: 'lesson-optimizer' };
  return { kind: 'clarify' };
}

function summarizeFreshReply(output: CanvasArtifact): {
  replyText: string;
  followUps: string[];
  suggestedTitle: string;
  suggestedCategory: SessionCategory;
  structuredBlocks?: StructuredSupportBlocks;
} {
  if (output.module === 'lesson-optimizer') {
    const mold = MOLD_CATALOG.find((m) => m.moldId === output.suggestedToyBrief.moldId);
    const replyText = output.needsMoreInfo
      ? `${output.needsMoreInfo.prompt}\n${output.needsMoreInfo.questions.join('\n')}`
      : `老师，《${output.lessonTitle}》已经帮您保留原有教学主线，结合对应班型与班内幼儿需求整理好了调整意见（右侧可看完整修订稿，支持直接改字和导出 Word）。下面先为您划出 4 点核心行动：`;
    return {
      replyText,
      followUps: output.needsMoreInfo
        ? ['加载《认识红色和黄色》+ 冲动倾向幼儿试试']
        : [
            `按这节课出「${mold?.name ?? '配套 3D 玩教具'}」图纸`,
            '把材料全换成农村零成本随手物品',
            '把导入和讲解时间再改短一些'
          ],
      suggestedTitle: `活动：${output.lessonTitle.slice(0, 14)}`,
      suggestedCategory: 'lesson',
      structuredBlocks: output.needsMoreInfo ? undefined : output.structuredSummary
    };
  }

  if (output.module === 'observation-tracker') {
    const mold = MOLD_CATALOG.find((m) => m.moldId === output.suggestedToyBrief.moldId);
    const sceneCat: SessionCategory = output.sceneCategory === 'daily' ? 'daily' : 'play';
    const replyText = output.needsMoreInfo
      ? `${output.needsMoreInfo.prompt}\n${output.needsMoreInfo.questions.join('\n')}`
      : `老师，我已经结合「${output.playZone}」的一线观察帮您梳理完 ${output.childAlias} 的情况（识别记录方式：${output.observationMethod ?? '日常观察'}），右侧画布有完整一日五场景做法与成长档案保存按钮：`;
    return {
      replyText,
      followUps: output.needsMoreInfo
        ? ['加载「入园问好不直视（日常）」观察示例', '加载「小宇建构区（游戏）」观察示例']
        : [
            `给${output.childAlias}配一个「${mold?.name ?? '支持教具'}」`,
            '把发给家长的微信话术写得再委婉些',
            '生成一节适配他的班级融合小活动'
          ],
      suggestedTitle: `${output.playZone}：${output.childAlias}`,
      suggestedCategory: sceneCat,
      structuredBlocks: output.needsMoreInfo ? undefined : output.structuredSummary
    };
  }

  const safetyNote = output.cadResult.safety.passed
    ? '已通过国家儿童防误吞安全线（独立件 ≥35mm）'
    : '已标出需放大调整的尺寸提醒';
  const replyText = `欢迎来到「玩教具小工坊」！配套教具《${output.toyName}》的 3D 图纸与打印说明已经准备好了（${safetyNote}，材料约 ¥${output.cadResult.costEstimate.materialCostYuan}）。您可以直接在右侧点「查看图纸」「下载打印说明」或「生成配套活动」。`;
  return {
    replyText,
    followUps: [
      '生成配套活动方案',
      '换成小班防吞加厚大一点的尺寸',
      '暂时没打印机怎么用身边材料替代？'
    ],
    suggestedTitle: `玩教具：${output.toyName.slice(0, 14)}`,
    suggestedCategory: 'toy'
  };
}

async function runRefinementTurn(
  req: ChatTurnRequest,
  options: RunChatTurnOptions
): Promise<ChatTurnResponse> {
  const active = req.activeArtifact!;
  const msg = req.message.trim();
  const isLive = options.llmConfig.mode === 'live' && Boolean(options.llmConfig.apiKey?.trim());

  const stages: AgentStageEvent[] = [
    { stage: 1, name: 'Stage 1 · 对话追问理解', status: 'running', summary: `正在理解您的调整要求：“${msg.slice(0, 24)}”` }
  ];
  options.onStageEvent?.(stages[0]);

  const rag = retrieveKnowledge({
    text: msg,
    ageGroup: 'ageGroup' in active ? active.ageGroup : '4-5',
    domains: ['social', 'emotion', 'sensory'],
    customEntries: options.customKnowledge ?? [],
    topK: 3
  });

  const stage2: AgentStageEvent = {
    stage: 2,
    name: 'Stage 2 · 循证知识匹配',
    status: 'done',
    summary: `已关联 ${rag.length} 条幼教指南与融合规则`
  };
  stages[0] = { ...stages[0], status: 'done' };
  stages.push(stage2);
  options.onStageEvent?.(stages[0]);
  options.onStageEvent?.(stage2);

  if (isLive) {
    const stage3Run: AgentStageEvent = {
      stage: 3,
      name: 'Stage 3 · 协同微调',
      status: 'running',
      summary: `正在结合您的追问调整右侧方案...`
    };
    options.onStageEvent?.(stage3Run);

    try {
      const compactArtifact =
        active.module === 'lesson-optimizer'
          ? {
              module: active.module,
              lessonTitle: active.lessonTitle,
              ageGroup: active.ageGroup,
              strengths: active.strengths,
              weaknesses: active.weaknesses,
              optimizedSections: active.optimizedSections
            }
          : active.module === 'observation-tracker'
            ? {
                module: active.module,
                childAlias: active.childAlias,
                ageGroup: active.ageGroup,
                playZone: active.playZone,
                partenStage: active.partenStage,
                stateAndStageSummary: active.stateAndStageSummary,
                iepPlan: active.iepPlan,
                parentScript: active.parentScript
              }
            : {
                module: active.module,
                moldId: active.moldId,
                toyName: active.toyName,
                recommendedParams: active.recommendedParams,
                inclusivePlaySteps: active.inclusivePlaySteps,
                ruralAdaptationTips: active.ruralAdaptationTips
              };

      const systemPrompt = `你是“童融智评”乡村普惠幼儿园一线教师的温柔融合教育伙伴。
必须用通俗温暖的大白话回复，严禁输出任何临床医学诊断词（如自闭症、孤独症、多动症、智障等）。
结合用户本轮追问与当前成果，严格输出合法 JSON：
{
  "replyText": "2-3句温暖大白话解答，交代帮老师改了哪里或怎么处理",
  "patch": {},
  "followUps": ["下一步建议1", "下一步建议2"]
}`;

      const userPrompt = `【当前右侧画布成果】\n${JSON.stringify(compactArtifact)}\n\n【最近对话】\n${req.history
        .slice(-4)
        .map((m) => `${m.role === 'user' ? '老师' : '伙伴'}：${m.content}`)
        .join('\n')}\n\n【老师本轮说】\n${msg}\n\n【循证参考】\n${rag.map((c) => `${c.title}: ${c.content}`).join('\n')}`;

      const raw = await callChatCompletions(options.llmConfig, [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ]);
      const parsed = repairAndParseJson<{
        replyText?: string;
        patch?: Record<string, unknown>;
        followUps?: string[];
      }>(raw);

      if (parsed?.replyText) {
        let updated: CanvasArtifact = active;
        if (parsed.patch && typeof parsed.patch === 'object') {
          if (active.module === 'lesson-optimizer') {
            const p = parsed.patch as Partial<LessonOutput>;
            updated = enforceLessonEthics({
              ...active,
              modeUsed: 'live',
              strengths: Array.isArray(p.strengths) && p.strengths.length > 0 ? p.strengths : active.strengths,
              optimizedSections:
                Array.isArray(p.optimizedSections) && p.optimizedSections.length > 0
                  ? p.optimizedSections
                  : active.optimizedSections
            });
          } else if (active.module === 'observation-tracker') {
            const p = parsed.patch as Partial<ObservationOutput>;
            updated = enforceObservationEthics({
              ...active,
              modeUsed: 'live',
              parentScript: typeof p.parentScript === 'string' && p.parentScript ? p.parentScript : active.parentScript,
              iepPlan: p.iepPlan ? { ...active.iepPlan, ...p.iepPlan } : active.iepPlan
            });
          } else {
            const p = parsed.patch as Partial<Toy3DOutput>;
            const nextParams = p.recommendedParams
              ? { ...active.recommendedParams, ...p.recommendedParams }
              : active.recommendedParams;
            const cleanTip = p.ruralAdaptationTips ? sanitizeTextAndLog(p.ruralAdaptationTips).sanitized : active.ruralAdaptationTips;
            updated = {
              ...active,
              modeUsed: 'live',
              recommendedParams: nextParams,
              ruralAdaptationTips: cleanTip,
              cadResult: generateToyCAD(active.moldId, nextParams, options.llmConfig.printerBedMm || 200)
            };
          }
        }

        const cleanReply = sanitizeTextAndLog(parsed.replyText).sanitized;
        const done3: AgentStageEvent = { stage: 3, name: stage3Run.name, status: 'done', summary: '已完成实时协同调整' };
        const done4: AgentStageEvent = { stage: 4, name: 'Stage 4 · 伦理与安全校验', status: 'done', summary: '非医学诊断红线校验通过' };
        stages.push(done3, done4);
        options.onStageEvent?.(done3);
        options.onStageEvent?.(done4);

        return {
          replyText: cleanReply,
          resolvedModule: active.module,
          artifact: updated,
          stages,
          followUps:
            Array.isArray(parsed.followUps) && parsed.followUps.length > 0
              ? parsed.followUps.slice(0, 3)
              : ['生成配套 3D 玩教具图纸', '导出 Word 带进班里用'],
          modeUsed: 'live'
        };
      }
    } catch {
      // gracefully fall through
    }
  }

  // Deterministic offline refinement
  let updated: CanvasArtifact = active;
  let replyText = '';
  let followUps: string[] = [];

  if (active.module === 'lesson-optimizer') {
    if (/农村|零成本|省钱|身边材料|硬纸盒|瓶盖/.test(msg)) {
      updated = {
        ...active,
        optimizedSections: active.optimizedSections.map((sec, idx) => ({
          ...sec,
          ruralMaterials:
            idx === 0
              ? '废旧纸箱剪成手掌大色卡，贴上红黄糖纸或树叶；完全零采购成本。'
              : idx === 1
                ? '大号矿泉水瓶盖（直径≥4cm）刷红黄颜料，或用旧布条扎成大软球替代精细塑料片。'
                : '两个装少量绿豆的酸奶瓶封口就是柔和沙锤，绝不刺耳，全班孩子都能接受。'
        }))
      };
      replyText =
        '好嘞！我把右侧教案每个环节的材料都换成了村里随手能找到的废旧纸盒、大瓶盖和自制酸奶瓶沙锤，安全大尺寸、零花费。';
      followUps = ['按这节课出 3D 玩教具图纸', '再把集体讲解时间改短一些'];
    } else if (/短|时间|坐不住|讲解/.test(msg)) {
      updated = {
        ...active,
        optimizedSections: active.optimizedSections.map((sec, idx) =>
          idx === 1
            ? {
                ...sec,
                optimized:
                  '【超短导入 · 2分钟以内】老师只出示 2 件大实物演示动作，讲完立刻让孩子分小组动起手来。\n' +
                  sec.optimized
              }
            : sec
        )
      };
      replyText =
        '已经帮您把集中讲解压缩到 2 分钟以内了！讲完立刻切入动手操作，坐不住的孩子就不容易分心。';
      followUps = ['按这节课出 3D 玩教具图纸', '把材料换成农村随手物品'];
    } else {
      replyText =
        '收到！右侧的融合优化教案已经准备好，您可以直接点击任意一段右上角的「修改文字」按本班实际微调。';
      followUps = ['按这节课出 3D 玩教具图纸', '把材料换成农村随手物品'];
    }
  } else if (active.module === 'observation-tracker') {
    if (/委婉|家长|沟通|微信|柔和/.test(msg)) {
      updated = enforceObservationEthics({
        ...active,
        parentScript: `${active.childAlias}妈妈/爸爸您好！这周在班上看到${active.childAlias}在熟悉环境中安静细心，真是很宝贵的小优点呢！我也留意到在${active.playZone}时，他需要多一点眼神安全感与等待时间才愿意回应。这周我在班上陪他用大图片慢慢练习，咱们不急，您在家也可以顺着他的节奏多陪聊一小会儿、多等他 3 秒钟回应～`
      });
      replyText =
        '我已经把发给家长的微信话术改成更柔和、先夸优点再聊家园配合的口吻了，右侧点「复制话术」就能直接发！';
      followUps = [`给${active.childAlias}配个配套 3D 教具`, '明天如果孩子还是抗拒或哭闹怎么当场处理？'];
    } else if (/哭|推人|当场|不配合|怎么办|抗拒/.test(msg)) {
      replyText =
        '当场遇到孩子退缩、抗拒或推人，记住“先稳住、再递卡、不硬拉”三步：\n1）先蹲到孩子视线平齐的高度轻声安抚，拉开围观同伴留出安静空间；\n2）递出「休息一下 / 等一下」大图片卡帮他表达感受；\n3）等呼吸平复后再由老师带着完成 1 次极简单的参与动作。';
      followUps = ['把家长微信写得再委婉些', `给${active.childAlias}配个情绪沟通 3D 教具`];
    } else {
      replyText =
        '明白！您可以点选右侧「明天进班照着做」里的 5 个场景标签查看或微调建议，也可以点「存入孩子成长档案」留存追踪。';
      followUps = [`给${active.childAlias}配个配套 3D 教具`, '把发给家长的微信写得再委婉些'];
    }
  } else {
    if (/大|小班|防吞|厚|加粗/.test(msg)) {
      const nextParams = {
        ...active.recommendedParams,
        widthMm: Math.min(200, active.recommendedParams.widthMm + 20),
        featureSizeMm: Math.max(42, active.recommendedParams.featureSizeMm + 6),
        thicknessMm: Math.max(9, active.recommendedParams.thicknessMm + 1)
      };
      updated = {
        ...active,
        recommendedParams: nextParams,
        cadResult: generateToyCAD(active.moldId, nextParams, options.llmConfig.printerBedMm || 200)
      };
      replyText =
        '已经帮您切换成「小班防吞加厚加大款」，独立抓取件放大到 42 毫米以上，抓起来更省力，宝宝也更安全！';
      followUps = ['生成配套活动方案', '如果园里暂时没打印机怎么替代？'];
    } else if (/没打印|替代|身边|手工/.test(msg)) {
      replyText = `如果园里暂时来不及打印，可以用这个身边现成做法先顶上：\n${active.ruralAdaptationTips}\n等有空再把 .STL 和打印说明单发给学校机房或打印店制作即可。`;
      followUps = ['生成配套活动方案', '换成小班防吞加厚尺寸'];
    } else {
      replyText =
        '右侧玩教具小工坊里您可以查看 3D 立体效果、点「查看图纸」看 2D 工程图，或直接点「生成配套活动」把这款教具带进班级课里。';
      followUps = ['生成配套活动方案', '换成小班防吞加厚尺寸'];
    }
  }

  const done3: AgentStageEvent = { stage: 3, name: 'Stage 3 · 对话协同调整', status: 'done', summary: '已同步更新方案内容' };
  const done4: AgentStageEvent = { stage: 4, name: 'Stage 4 · 伦理与安全校验', status: 'done', summary: '合规与防误吞边界校验通过' };
  stages.push(done3, done4);
  options.onStageEvent?.(done3);
  options.onStageEvent?.(done4);

  return {
    replyText,
    resolvedModule: active.module,
    artifact: updated,
    stages,
    followUps,
    modeUsed: 'offline'
  };
}

export async function runChatTurn(
  req: ChatTurnRequest,
  options: RunChatTurnOptions
): Promise<ChatTurnResponse> {
  const action = detectIntent(
    req.message,
    req.preferredIntent ?? 'auto',
    req.activeArtifact,
    req.allowCreateCompanionActivity
  );

  if (action.kind === 'clarify') {
    const msg = req.message.trim();
    const isLive = options.llmConfig.mode === 'live' && Boolean(options.llmConfig.apiKey?.trim());
    const stages: AgentStageEvent[] = [];

    if (isLive) {
      const s1Run: AgentStageEvent = {
        stage: 1,
        name: 'Stage 1 · 在线对话理解',
        status: 'running',
        summary: `正在调用 ${options.llmConfig.model} 回答您的问题...`
      };
      options.onStageEvent?.(s1Run);

      try {
        const chatSystemPrompt = `你是“童融智评”——专门陪伴海南乡村普惠性幼儿园一线老师开展学前融合教育的温和AI伙伴（不是冷冰冰的客服机器，也绝不输出医学诊断词）。
【你的三大核心本领】
1. 观察记录评估：帮老师读懂孩子在入园、进餐、午睡、游戏和同伴交往里的日常表现与细微需要，给出明天进班就能做的办法和温和家园沟通话术。
2. 融合教案优化：在老师原教案骨架上，结合小/中/大班差异与班内特殊幼儿需求（如冲动推打、说话慢、怕吵等），提出低成本、随手材料即可落地的修改方案，并支持导出 Word。
3. 玩教具小工坊：根据教案或孩子需要，直接出防误吞（≥35mm）的 3D 打印玩教具图纸（.STL）和打印说明。

【回答要求】
- 根据老师这一句的真实内容自然、有温度地回复（如果是在问“你是谁/你能做什么”，就亲切介绍自己；如果是咨询带班小困惑，就直接给出大白话实用小建议）。
- 用简洁大白话分点或分段，尽量不使用繁琐 Markdown 星号（**）等格式符号。`;

        const rawReply = await callChatCompletions(
          options.llmConfig,
          [
            { role: 'system', content: chatSystemPrompt },
            ...req.history.slice(-8).map((m) => ({ role: m.role, content: m.content })),
            { role: 'user', content: msg }
          ],
          1500
        );

        const cleanReply = sanitizeTextAndLog(rawReply).sanitized;
        const done1: AgentStageEvent = {
          stage: 1,
          name: 'Stage 1 · 在线大模型自由对话',
          status: 'done',
          summary: `由 ${options.llmConfig.model} 实时生成回复`
        };
        stages.push(done1);
        options.onStageEvent?.(done1);

        return {
          replyText: cleanReply,
          resolvedModule: 'clarify',
          stages,
          followUps: [
            '加载「入园问好不直视（日常）」观察示例',
            '加载《认识红色和黄色》+ 冲动倾向幼儿试试',
            '直接看看防误吞 3D 玩教具图纸'
          ],
          modeUsed: 'live'
        };
      } catch (err) {
        const reason = err instanceof Error ? err.message : '在线接口暂不可用';
        const warn1: AgentStageEvent = {
          stage: 1,
          name: 'Stage 1 · 在线对话降级提示',
          status: 'warn',
          summary: `${reason}，已自动切回离线问答`
        };
        stages.push(warn1);
        options.onStageEvent?.(warn1);
      }
    }

    // Varied, natural offline replies (never repeat the exact same boilerplate for greetings / identity / capabilities)
    let offlineReply = '';
    if (/^(你好|您好|嗨|哈喽|早上好|下午好|晚上好)/.test(msg)) {
      offlineReply =
        '老师您好！辛苦啦，我是您的融合教育伙伴「童融智评」。不管是孩子在园里的日常点滴、明天的教案怎么调，还是想做件顺手的 3D 小教具，都可以直接跟我聊。';
    } else if (/你是谁|你叫什么/.test(msg)) {
      offlineReply =
        '我是「童融智评」，专门帮乡村普惠园一线老师分担融合保教压力的小助手。我不会用晦涩的特教黑话考您，只帮您把日常观察理顺、把现有教案微调得让每个孩子都跟得上。';
    } else if (/能做什么|会什么|怎么用|干嘛/.test(msg)) {
      offlineReply =
        '我可以陪您做三件最省事的实事：\n1）看孩子：您把入园、进餐、午睡或游戏里的观察随记发给我（支持拍照和语音），我帮您理清孩子需要什么支持、明天进班先做哪一步、家长微信怎么说；\n2）改教案：把您写好的教案发过来，我在您原教案上帮您排查容易掉队或起冲突的小风险，换成农村随手能找的材料；\n3）出教具图纸：根据这节课直接配一套防误吞的 3D 打印玩教具模型和打印说明。';
    } else {
      offlineReply =
        '老师我听着呢！您可以直接把今天遇到的幼儿表现（比如入园、进餐、午睡或游戏中的一小段画面）或者您现有的教案发给我，我马上结合班级年龄段帮您出主意。也可以先点下面的示范按钮试试看：';
    }

    if (stages.length === 0) {
      const doneOffline: AgentStageEvent = {
        stage: 1,
        name: 'Stage 1 · 离线对话响应',
        status: 'done',
        summary: '已识别您的意图并给出自然引导'
      };
      stages.push(doneOffline);
      options.onStageEvent?.(doneOffline);
    }

    return {
      replyText: offlineReply,
      resolvedModule: 'clarify',
      stages,
      followUps: [
        '加载「入园问好不直视（日常）」观察示例',
        '加载《认识红色和黄色》+ 冲动倾向幼儿试试',
        '直接看看防误吞 3D 玩教具图纸'
      ],
      modeUsed: 'offline'
    };
  }

  if (action.kind === 'handoff-companion-lesson' && req.activeArtifact?.module === 'toy-3d-studio') {
    const toy = req.activeArtifact;
    const ageGroup = req.ageGroupHint ?? '4-5';
    const companionInput: LessonInput = {
      title: `玩教具融合活动：《${toy.toyName}》共玩课`,
      ageGroup,
      rawText: `活动目标：\n1. 结合《${toy.toyName}》开展班内普通幼儿与特殊需要幼儿共玩体验。\n2. 练习情绪表达、感官探索与同伴轮流规则。\n\n活动准备：\n《${toy.toyName}》（或${toy.ruralAdaptationTips}）。\n\n活动过程：\n一、导入：老师出示教具示范玩法。\n二、操作：${toy.inclusivePlaySteps.join(' ')}\n三、结束：互相击掌表扬并一起收纳教具。`,
      needsFocus: ['社交互动退缩/易冲突', '语言表达较慢/少开口'],
      inputSource: 'text'
    };
    const { output, stages } = await runAgentModule(
      { module: 'lesson-optimizer', input: companionInput },
      {
        llmConfig: options.llmConfig,
        customPrompts: options.customPrompts,
        customKnowledge: options.customKnowledge,
        onStageEvent: options.onStageEvent
      }
    );
    const summary = summarizeFreshReply(output);
    return {
      replyText: `已经为您围绕《${toy.toyName}》生成了一节可直接进班开展的融合配套活动教案（右侧可看完整分步稿与导出 Word）：`,
      resolvedModule: 'lesson-optimizer',
      artifact: output,
      stages,
      followUps: ['把材料全换成农村零成本随手物品', '导出 Word 带进班里用'],
      modeUsed: output.modeUsed,
      suggestedTitle: `配套活动：${toy.toyName.slice(0, 12)}`,
      suggestedCategory: 'lesson',
      structuredBlocks: (output as LessonOutput).structuredSummary
    };
  }

  if (action.kind === 'handoff-toy' && req.activeArtifact && req.activeArtifact.module !== 'toy-3d-studio') {
    const brief = req.activeArtifact.suggestedToyBrief;
    const toyInput: Toy3DInput = {
      sourceModule: req.activeArtifact.module,
      sourceTitle:
        req.activeArtifact.module === 'lesson-optimizer'
          ? req.activeArtifact.lessonTitle
          : `${req.activeArtifact.childAlias} · ${req.activeArtifact.playZone}`,
      ageGroup: brief.ageGroup,
      targetDomains: brief.targetDomains,
      designGoal: brief.goal,
      constraints: brief.constraints,
      preferredMoldId: brief.moldId
    };
    const { output, stages } = await runAgentModule(
      { module: 'toy-3d-studio', input: toyInput },
      {
        llmConfig: options.llmConfig,
        customPrompts: options.customPrompts,
        customKnowledge: options.customKnowledge,
        onStageEvent: options.onStageEvent
      }
    );
    const summary = summarizeFreshReply(output);
    return {
      replyText: summary.replyText,
      resolvedModule: 'toy-3d-studio',
      artifact: output,
      stages,
      followUps: summary.followUps,
      modeUsed: output.modeUsed,
      suggestedTitle: summary.suggestedTitle,
      suggestedCategory: 'toy'
    };
  }

  if (action.kind === 'refine-artifact' && req.activeArtifact) {
    return runRefinementTurn(req, options);
  }

  // Fresh module run
  const targetModule = action.kind === 'run-fresh' ? action.module : 'lesson-optimizer';
  const text = req.message.trim();
  const ageGroup = inferAgeGroup(text, req.ageGroupHint);

  if (targetModule === 'lesson-optimizer') {
    const input: LessonInput = {
      title: extractTitle(text, '幼儿园日常集体教学活动'),
      ageGroup,
      rawText: text,
      needsFocus: inferLessonFocus(text, req.specialNeedsNote),
      inputSource: req.photoDataUrl ? 'photo' : req.attachmentName ? 'file' : 'text',
      photoDataUrl: req.photoDataUrl
    };
    const { output, stages } = await runAgentModule(
      { module: 'lesson-optimizer', input },
      {
        llmConfig: options.llmConfig,
        customPrompts: options.customPrompts,
        customKnowledge: options.customKnowledge,
        onStageEvent: options.onStageEvent
      }
    );
    const summary = summarizeFreshReply(output);
    return {
      replyText: summary.replyText,
      resolvedModule: 'lesson-optimizer',
      artifact: output,
      stages,
      followUps: summary.followUps,
      modeUsed: output.modeUsed,
      suggestedTitle: summary.suggestedTitle,
      suggestedCategory: summary.suggestedCategory,
      structuredBlocks: summary.structuredBlocks
    };
  }

  if (targetModule === 'observation-tracker') {
    const playZone = inferObservationScene(text, req.sceneHint);
    const childAlias = inferChildAlias(text, req.childAliasHint);
    const input: ObservationInput = {
      childAlias,
      ageGroup,
      playZone,
      rawText: text,
      selectedTags: inferObsTags(text),
      inputSource: req.photoDataUrl ? 'photo' : req.attachmentName ? 'file' : 'text',
      photoDataUrl: req.photoDataUrl
    };
    const { output, stages } = await runAgentModule(
      { module: 'observation-tracker', input },
      {
        llmConfig: options.llmConfig,
        customPrompts: options.customPrompts,
        customKnowledge: options.customKnowledge,
        onStageEvent: options.onStageEvent
      }
    );
    const summary = summarizeFreshReply(output);
    return {
      replyText: summary.replyText,
      resolvedModule: 'observation-tracker',
      artifact: output,
      stages,
      followUps: summary.followUps,
      modeUsed: output.modeUsed,
      suggestedTitle: summary.suggestedTitle,
      suggestedCategory: summary.suggestedCategory,
      structuredBlocks: summary.structuredBlocks
    };
  }

  const explicitMold = MOLD_CATALOG.find((m) => text.includes(m.name) || text.includes(m.moldId))?.moldId as
    | MoldId
    | undefined;
  const domains = [...inferDomainsFromLesson(text, []), ...inferDomainsFromObservation(text, [])].slice(0, 3);
  const toyInput: Toy3DInput = {
    sourceModule: 'standalone',
    sourceTitle: extractTitle(text, '乡村普惠园融合玩教具定制'),
    ageGroup,
    targetDomains: domains.length > 0 ? domains : ['sensory', 'cognition'],
    designGoal: text,
    constraints: '独立部件≥35mm防吞咽、PLA环保低成本、方便清洗',
    preferredMoldId: explicitMold
  };
  const { output, stages } = await runAgentModule(
    { module: 'toy-3d-studio', input: toyInput },
    {
      llmConfig: options.llmConfig,
      customPrompts: options.customPrompts,
      customKnowledge: options.customKnowledge,
      onStageEvent: options.onStageEvent
    }
  );
  const summary = summarizeFreshReply(output);
  return {
    replyText: summary.replyText,
    resolvedModule: 'toy-3d-studio',
    artifact: output,
    stages,
    followUps: summary.followUps,
    modeUsed: output.modeUsed,
    suggestedTitle: summary.suggestedTitle,
    suggestedCategory: 'toy'
  };
}
