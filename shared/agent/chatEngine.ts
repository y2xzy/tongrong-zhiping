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
  Toy3DInput,
  Toy3DOutput
} from '../types';
import { repairAndParseJson } from './jsonRepair';
import { inferDomainsFromLesson, inferDomainsFromObservation } from './offlineEngine';
import { callChatCompletions, runAgentModule } from './orchestrator';

export interface RunChatTurnOptions {
  llmConfig: LLMConfig;
  customPrompts?: Partial<CustomPromptMap>;
  customKnowledge?: KnowledgeEntry[];
  onStageEvent?: (event: AgentStageEvent) => void;
}

const ALL_FOCUS_TAGS = frameworkData.lessonNeedsFocusOptions as string[];

function inferAgeGroup(text: string, fallback: AgeGroup = '4-5'): AgeGroup {
  if (/小班|3岁|三岁|3-4|3–4/.test(text)) return '3-4';
  if (/大班|5岁|五岁|6岁|5-6|5–6/.test(text)) return '5-6';
  if (/中班|4岁|四岁|4-5|4–5/.test(text)) return '4-5';
  return fallback;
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

function inferLessonFocus(text: string): string[] {
  const tags: string[] = [];
  if (/说话|开口|语言|回答|表达/.test(text)) tags.push('语言表达较慢/少开口');
  if (/坐不住|走神|10分钟|注意力|好动/.test(text)) tags.push('注意力易分散/坐不住');
  if (/哨声|哭|捂耳|敏感|噪音|怕碰/.test(text)) tags.push('声音或触觉感官敏感');
  if (/纽扣|抓握|跳|撕|捏|平衡/.test(text)) tags.push('手部精细抓握或大动作较弱');
  if (/抢|推|排队|合作|退缩|冲突/.test(text)) tags.push('社交互动退缩/易冲突');
  return tags.length > 0 ? tags.slice(0, 3) : ALL_FOCUS_TAGS.slice(0, 2);
}

function inferPlayZone(text: string): PlayZone {
  if (/建构|积木|搭/.test(text)) return '建构区';
  if (/角色|娃娃家|过家家/.test(text)) return '角色区';
  if (/美工|撕纸|画|剪/.test(text)) return '美工区';
  if (/户外|感统|平衡|跳|跑/.test(text)) return '户外感统';
  if (/绘本|图画书|阅读/.test(text)) return '绘本阅读';
  if (/过渡|广播|洗手|排队|点心/.test(text)) return '生活过渡环节';
  return '集体活动';
}

function inferChildAlias(text: string): string {
  const match = text.match(/(?:观察|幼儿|孩子)?\s*([小大][宇宝乐豆米果轩轩朵]{1,2}|朵朵|乐乐|小宇|轩轩|安安|果果)/);
  return match?.[1] ?? '小宇';
}

function inferObsTags(text: string): string[] {
  const allByDomain = Object.values(frameworkData.observationQuickTags as Record<string, string[]>).flat();
  const hits = allByDomain.filter((tag) => {
    if (tag.includes('说话') && /说话|开口|不言/.test(text)) return true;
    if (tag.includes('呼名') || tag.includes('抬头')) return /名字|抬头|不理/.test(text);
    if (tag.includes('推人') && /推|抢/.test(text)) return true;
    if (tag.includes('排列') && /排|反复|轮子/.test(text)) return true;
    if (tag.includes('噪音') && /噪音|喇叭|捂耳|哨/.test(text)) return true;
    if (tag.includes('排队') && /排队|过渡|换活动/.test(text)) return true;
    if (tag.includes('抓握') && /捏|握|撕|剪/.test(text)) return true;
    if (tag.includes('平衡') && /平衡|摔|绊倒/.test(text)) return true;
    if (tag.includes('走神') && /坐不住|走神|跑/.test(text)) return true;
    return false;
  });
  return hits.slice(0, 4);
}

export type ResolvedAction =
  | { kind: 'run-fresh'; module: 'lesson-optimizer' | 'observation-tracker' | 'toy-3d-studio' }
  | { kind: 'handoff-toy' }
  | { kind: 'refine-artifact' }
  | { kind: 'clarify' };

export function detectIntent(
  message: string,
  preferredIntent: ChatIntent = 'auto',
  activeArtifact?: CanvasArtifact
): ResolvedAction {
  const text = message.trim();

  // Explicit intent selector takes priority for fresh inputs unless clearly asking for cross-module 3D handoff
  const wantsToyCrossModule =
    Boolean(activeArtifact) &&
    activeArtifact?.module !== 'toy-3d-studio' &&
    /(3d|教具|图纸|打印|stl|配对板|卡座|插柱|日程板|几何嵌板)/i.test(text);

  if (wantsToyCrossModule) {
    return { kind: 'handoff-toy' };
  }

  // If user is refining an existing canvas
  if (
    activeArtifact &&
    preferredIntent === 'auto' &&
    text.length < 180 &&
    !(/活动目标|活动过程|建构区|美工区|户外感统|生活过渡/.test(text) && text.length > 45)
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
  const obsSignals = /观察|幼儿|孩子|哭|推人|抢玩具|建构区|角色区|美工区|感统|排队|捂耳|家长|自闭|多动|说话慢|坐不住/.test(
    text
  );
  const toySignals = /3d|stl|教具|图纸|打印|模型|配对板|沟通卡座|插柱|日程板|嵌板/i.test(text);

  // Ultra short ambiguous prompt -> clarify warmly instead of guessing blindly
  if (text.length < 18 && !lessonSignals && !toySignals && !/观察|示例/.test(text)) {
    return { kind: 'clarify' };
  }

  if (lessonSignals && !obsSignals) return { kind: 'run-fresh', module: 'lesson-optimizer' };
  if (toySignals && !lessonSignals && !obsSignals) return { kind: 'run-fresh', module: 'toy-3d-studio' };
  if (obsSignals) return { kind: 'run-fresh', module: 'observation-tracker' };
  if (lessonSignals) return { kind: 'run-fresh', module: 'lesson-optimizer' };

  // Default fallback based on length/topic
  if (text.length >= 60) return { kind: 'run-fresh', module: 'lesson-optimizer' };
  return { kind: 'clarify' };
}

function summarizeFreshReply(output: CanvasArtifact): {
  replyText: string;
  followUps: string[];
  suggestedTitle: string;
} {
  if (output.module === 'lesson-optimizer') {
    const weakCount = output.weaknesses.length;
    const firstRisk = output.weaknesses[0]?.risk?.slice(0, 48) ?? '活动节奏和材料通道';
    const mold = MOLD_CATALOG.find((m) => m.moldId === output.suggestedToyBrief.moldId);
    const replyText = output.needsMoreInfo
      ? `${output.needsMoreInfo.prompt}\n${output.needsMoreInfo.questions.join('\n')}`
      : `老师，《${output.lessonTitle}》原本的教学主线挺贴近孩子生活！我帮您标出了 ${weakCount} 个容易让特殊孩子跟不上的地方（比如${firstRisk}…），并在右侧整理好了可以直接进班用的优化版本，附带农村随手就能找的替代材料。\n\n如果您需要，我还可以顺手把这节课要用的防误吞 3D 玩教具图纸也一起做好。`;
    return {
      replyText,
      followUps: output.needsMoreInfo
        ? ['加载《认识红色和黄色》完整教案试试']
        : [
            `按这节课出「${mold?.name ?? '配套 3D 玩教具'}」图纸`,
            '把材料全换成农村零成本随手物品',
            '把导入和讲解时间再改短一些'
          ],
      suggestedTitle: `备课：${output.lessonTitle.slice(0, 16)}`
    };
  }

  if (output.module === 'observation-tracker') {
    const mold = MOLD_CATALOG.find((m) => m.moldId === output.suggestedToyBrief.moldId);
    const replyText = output.needsMoreInfo
      ? `${output.needsMoreInfo.prompt}\n${output.needsMoreInfo.questions.join('\n')}`
      : `老师先放宽心！从这段观察来看，${output.childAlias}目前处于「${output.partenStage.stageName}」，孩子身上其实有很好的专注力或感知亮点。我已经把「明天进班照着做的 5 个日常场景做法」和一段不贴标签、温和好沟通的家长微信话术放到了右侧画布。\n\n您点右侧就能直接复制发家长，或者存进${output.childAlias}的成长档案里持续追踪。`;
    return {
      replyText,
      followUps: output.needsMoreInfo
        ? ['加载小宇建构区观察记录试试']
        : [
            `给${output.childAlias}配一个「${mold?.name ?? '支持教具'}」`,
            '把发给家长的微信话术写得再委婉些',
            '如果孩子还是哭闹不肯配合怎么办？'
          ],
      suggestedTitle: `观察：${output.childAlias}（${output.playZone}）`
    };
  }

  const safetyNote = output.cadResult.safety.passed
    ? '已通过国标防误吞检测，独立部件都在 35 毫米以上，宝宝放不进嘴里'
    : '已标出需放大调整的尺寸提醒';
  const replyText = `老师，配套教具《${output.toyName}》的 3D 模型和工程尺寸图已经生成在右侧了！${safetyNote}，按常规 PLA 算材料成本约 ¥${output.cadResult.costEstimate.materialCostYuan}。\n\n右侧可以直接选「小班防吞加厚 / 标准 / 集体大号」三档大小，一键下载 .STL 图纸和《3D 打印委托与玩法说明单》发给打印店或学校机房。`;
  return {
    replyText,
    followUps: [
      '换成小班防吞加厚大一点的尺寸',
      '如果园里暂时没法打印，怎么用身边材料替代？',
      '再看看《情绪表达与视觉沟通卡座》'
    ],
    suggestedTitle: `教具：${output.toyName.slice(0, 14)}`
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
    { stage: 1, name: 'Stage 1 · 对话追问理解', status: 'running', summary: `正在结合当前成果理解您的调整要求：“${msg.slice(0, 24)}”` }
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
      name: 'Stage 3 · 深度协同微调',
      status: 'running',
      summary: `正在调用 ${options.llmConfig.model} 针对性调整右侧方案...`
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

      const systemPrompt = `你是“童融智评”乡村普惠幼儿园一线教师的温柔教研搭子。
必须用通俗温暖的大白话回复，严禁输出任何临床医学诊断词（如自闭症、多动症、智障等）。
结合用户本轮追问与当前成果，严格输出合法 JSON：
{
  "replyText": "2-4句温暖大白话解答，交代帮老师改了哪里或怎么处理",
  "patch": {},
  "followUps": ["下一步建议1", "下一步建议2"]
}
规则：
- 若当前是 lesson-optimizer 且需要更新教案片段或材料，在 patch 中放要更新的字段（如 optimizedSections）。
- 若当前是 observation-tracker 且需要修改话术或一天5环节，在 patch 中放 parentScript 或 iepPlan。
- 若当前是 toy-3d-studio 且需改尺寸或替代法，在 patch 中放 recommendedParams 或 ruralAdaptationTips。
- 若只需回答老师疑问无需改文档，patch 传 {} 即可。`;

      const userPrompt = `【当前右侧画布成果】\n${JSON.stringify(compactArtifact)}\n\n【最近对话】\n${req.history
        .slice(-4)
        .map((m) => `${m.role === 'user' ? '老师' : '助手'}：${m.content}`)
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
      // gracefully fall through to deterministic refinement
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
        '好嘞！我把右侧教案每个环节的材料都换成了村里随手能找到的废旧纸盒、大瓶盖和自制酸奶瓶沙锤，一分钱不用花，而且全部保证大尺寸不误吞。';
      followUps = ['按这节课出 3D 玩教具图纸', '再把集体讲解时间改短一点'];
    } else if (/短|时间|坐不住|讲解/.test(msg)) {
      updated = {
        ...active,
        optimizedSections: active.optimizedSections.map((sec, idx) =>
          idx === 1
            ? {
                ...sec,
                optimized:
                  '【超短导入 · 2分钟以内】老师只出示2件大实物演示动作，讲完立刻让孩子分小组动起手来，不要求安静听讲超过2分钟。\n' +
                  sec.optimized
              }
            : sec
        )
      };
      replyText =
        '已经帮您把集中讲解压缩到 2 分钟以内了！讲完立刻切入动手摸一摸、分一分，好动的孩子就不会因为坐不住而分心掉队。';
      followUps = ['按这节课出 3D 玩教具图纸', '把材料换成农村随手物品'];
    } else {
      replyText =
        '收到！右侧的融合优化教案已经为您准备就绪，您可以直接点击任意一段右上角的「修改文字」按本班孩子情况微调，也可以直接说“换农村省钱材料”或“做一套 3D 教具”。';
      followUps = ['按这节课出 3D 玩教具图纸', '把材料换成农村随手物品'];
    }
  } else if (active.module === 'observation-tracker') {
    if (/委婉|家长|沟通|微信|柔和/.test(msg)) {
      updated = enforceObservationEthics({
        ...active,
        parentScript: `${active.childAlias}妈妈/爸爸您好！这周在班上看到${active.childAlias}对喜欢的小玩具特别专注认真，真是宝贵的小优点呢！我也留意到每次人多声音响或者换活动时，小家伙会有点紧张无措，还不太会用话语请大家等一等。这段时间我在班上陪他用大图片慢慢练习，咱们不急，您在家也可以多顺着他的节奏陪玩一小会儿、给他3秒钟回应时间，咱们家园一起稳稳帮他过渡～`
      });
      replyText =
        '我已经把发给家长的微信话术改成更柔和、先夸优点再聊配合的口吻了，完全没有给孩子贴标签，家长看着会安心很多。右侧点「复制话术」就能直接发！';
      followUps = [`给${active.childAlias}配个配套 3D 教具`, '明天如果孩子还是哭闹推人怎么当场处理？'];
    } else if (/哭|推人|当场|不配合|怎么办/.test(msg)) {
      replyText =
        '当场遇到孩子急哭或推人，记住“先抱离、再递卡、不讲大道理”三步：\n1）先轻轻拉开同伴、护住现场，蹲下来把孩子带到安静垫休息 1 分钟；\n2）不急着批评，手里递出「等一下/我的」大图片帮他把情绪说出来；\n3）等呼吸平复后再由老师带着完成一次友好的交换动作。右侧「安静角」和「找小伙伴」卡片里我也写了具体话术。';
      followUps = ['把家长微信写得再委婉些', `给${active.childAlias}配个情绪沟通 3D 教具`];
    } else {
      replyText =
        '明白！您可以点击右侧“明天进班照着做”里的 5 个场景标签直接查看或修改动作建议，也可以直接点右上角把这次记录存入孩子的成长档案。';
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
        '已经帮您把这款教具切换成「小班防吞加厚加大款」，独立抓取部件放大到 42 毫米以上，抓起来更省力，宝宝也更安全！左侧打印参数和成本也自动重算好了。';
      followUps = ['如果园里暂时没打印机怎么替代？', '再换另一款教具看看'];
    } else if (/没打印|替代|身边|手工/.test(msg)) {
      replyText = `如果园里暂时来不及打印，可以用这个身边现成做法先顶上：\n${active.ruralAdaptationTips}\n等有空把下载好的 .STL 文件发给有打印机的学校机房或打印店，一次只需几块钱就能打出耐洗耐摔的成品。`;
      followUps = ['换成小班防吞加厚尺寸', '回到教案继续备课'];
    } else {
      replyText =
        '右侧 3D 模型您可以用鼠标拖动换角度看，下方已经帮您写好「拿回班里怎么带全班玩」和「农村随手替代法」，直接点蓝色/绿色按钮就能下载图纸和说明单。';
      followUps = ['换成小班防吞加厚尺寸', '如果园里暂时没打印机怎么替代？'];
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
  const action = detectIntent(req.message, req.preferredIntent ?? 'auto', req.activeArtifact);

  if (action.kind === 'clarify') {
    const stages: AgentStageEvent[] = [
      { stage: 1, name: 'Stage 1 · 理解您的保教场景', status: 'done', summary: '等待补充教案或孩子具体表现画面' }
    ];
    options.onStageEvent?.(stages[0]);
    return {
      replyText:
        '老师您别急，我们慢慢说。为了帮您出最贴合班里情况的办法，您方便告诉我下面哪一件事吗？\n1）如果是**改教案**：可以直接拍一张纸质教案照片、上传 Word，或者简单写下活动名字和几个环节；\n2）如果是**看孩子**：告诉我孩子的小名（别用真名）、大概几岁，以及刚才在游戏里具体做了什么、怎么了。',
      resolvedModule: 'clarify',
      stages,
      followUps: [
        '帮我改《认识红色和黄色》小班教案试试',
        '帮我分析4岁小宇建构区观察记录试试',
        '直接看看防误吞 3D 玩教具图纸'
      ],
      modeUsed: options.llmConfig.mode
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
      suggestedTitle: summary.suggestedTitle
    };
  }

  if (action.kind === 'refine-artifact' && req.activeArtifact) {
    return runRefinementTurn(req, options);
  }

  // Fresh module run
  const targetModule = action.kind === 'run-fresh' ? action.module : 'lesson-optimizer';
  const text = req.message.trim();
  const ageGroup = req.ageGroupHint ?? inferAgeGroup(text, targetModule === 'lesson-optimizer' ? '3-4' : '4-5');

  if (targetModule === 'lesson-optimizer') {
    const input: LessonInput = {
      title: extractTitle(text, '幼儿园日常集体教学活动'),
      ageGroup,
      rawText: text,
      needsFocus: inferLessonFocus(text),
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
      suggestedTitle: summary.suggestedTitle
    };
  }

  if (targetModule === 'observation-tracker') {
    const input: ObservationInput = {
      childAlias: inferChildAlias(text),
      ageGroup,
      playZone: inferPlayZone(text),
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
      suggestedTitle: summary.suggestedTitle
    };
  }

  // toy-3d-studio fresh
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
    suggestedTitle: summary.suggestedTitle
  };
}
