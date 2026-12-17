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
import {
  aggressionPattern,
  buildLessonStructuredSummary,
  buildObservationStructuredSummary,
  getSceneCategory,
  inferDomainsFromLesson,
  inferDomainsFromObservation
} from './offlineEngine';
import { callChatCompletions, runAgentModule } from './orchestrator';

export interface RunChatTurnOptions {
  llmConfig: LLMConfig;
  customPrompts?: Partial<CustomPromptMap>;
  customKnowledge?: KnowledgeEntry[];
  onStageEvent?: (event: AgentStageEvent) => void;
  signal?: AbortSignal;
}

const NAME_STOPWORDS = new Set([
  '名字', '姓名', '男孩', '女孩', '小朋友', '小男孩', '小女孩', '孩子', '幼儿', '同学', '老师', '家长', '阿公', '阿婆', '大家', '有人', '别人',
  '今天', '上午', '下午', '中午', '早上', '晚上', '入园', '进餐', '午睡', '游戏',
  '活动', '集体', '老师', '教师', '家长', '爸爸', '妈妈', '爷爷', '奶奶', '外婆',
  '外公', '孩子', '幼儿', '宝宝', '同学', '大家', '同伴', '朋友', '小朋', '我们',
  '他们', '这里', '建构', '角色', '美工', '户外', '绘本', '生活', '平时', '有时',
  '经常', '突然', '观察', '记录', '发现', '表现', '情况', '如果', '但是', '因为',
  '小班', '大班', '小组', '小手', '小声', '小孩', '小心', '小伙伴', '叫名字', '叫姓名', '叫他', '叫她', '叫了', '常常', '慢慢', '刚刚', '看看', '听听', '所以', '问好', '吃饭', '说话'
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

  const labelRe = /(?:观察对象|幼儿姓名|孩子姓名|姓名|记录对象|幼儿化名|化名|名字)\s*[：:]\s*([^\s，。、；（）()]{1,5})/;
  const labelMatch = text.match(labelRe);
  if (labelMatch?.[1] && isValidExtractedName(labelMatch[1])) {
    return labelMatch[1].trim();
  }

  const calledNameMatch = text.match(/(?:叫|名字叫|名叫)\s*([\u4e00-\u9fa5]{2,3}?)(?=握笔|写数字|不|没|在|很|总|常|今天|昨天|[，。、\s]|$)/);
  if (calledNameMatch?.[1] && isValidExtractedName(calledNameMatch[1])) return calledNameMatch[1];

  const nickRe = /(?:^|[，。、\s：:跟给对和叫看向把班的岁是])(([\u4e00-\u9fa5])\2|[小阿大][\u4e00-\u9fa5]{1,2}?)(?=小朋友|同学|握笔|写数字|撕本|入园|今天|昨天|听到|[打说问叫哭笑在把没不正很常总又偷拿坐站看吃睡一，。\s]|$)/gm;
  for (const match of text.matchAll(nickRe)) {
    if (isValidExtractedName(match[1])) return match[1];
  }

  const ageNameRe =
    /(?:[3456三四五六]岁半?(?:的)?|[小中大]班(?:的)?)\s*([\u4e00-\u9fa5A-Za-z]{2,3}?)(?=(?:小朋友|同学|宝宝|在|去|从|把|没|不|很|正|又|总|老|常|突然|今|昨|早|午|哭|笑|坐|站|看|吃|睡|打|推|[，。、\s]|$))/;
  const ageMatch = text.match(ageNameRe);
  if (ageMatch?.[1] && isValidExtractedName(ageMatch[1])) {
    return ageMatch[1];
  }

  const suffixRe = /([\u4e00-\u9fa5]{2,3})(?:小朋友|同学|宝宝)/;
  const suffixMatch = text.match(suffixRe);
  if (suffixMatch?.[1] && isValidExtractedName(suffixMatch[1])) {
    return suffixMatch[1];
  }

  const prepNameRe =
    /(?:观察|跟|给|对|看看)\s*([\u4e00-\u9fa5]{2,3}?)(?=(?:打招呼|说话|做评估|在|玩|哭|笑|吃|睡|不|总|一直|今天|[，。、\s]|$))/;
  const prepMatch = text.match(prepNameRe);
  if (prepMatch?.[1] && isValidExtractedName(prepMatch[1])) {
    return prepMatch[1];
  }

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

export function inferAgeGroup(text: string, preferredAge?: AgeGroup): AgeGroup {
  // Explicit age/class mentioned directly inside the user's message takes precedence
  if (/小班|3岁|三岁|3-4|3–4/.test(text)) return '3-4';
  if (/大班|5岁|五岁|6岁|六岁|5-6|5–6/.test(text)) return '5-6';
  if (/中班|4岁|四岁|4-5|4–5/.test(text)) return '4-5';
  return preferredAge ?? '4-5';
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
  if (aggressionPattern.test(combined)) tags.push('情绪冲动或推打冲突保护');
  if (/说话|开口|语言|回答|表达/.test(combined)) tags.push('语言表达较慢/少开口');
  if (/坐不住|走神|10分钟|注意力|好动/.test(combined)) tags.push('注意力易分散/坐不住');
  if (/听觉敏感|怕大声|铃鼓|敲打|哨声|哭|捂耳|敏感|噪音|怕碰/.test(combined)) tags.push('声音或触觉感官敏感');
  if (/纽扣|抓握|握笔|戳破纸|撕本|写数字|跳|撕|捏|平衡/.test(combined)) tags.push('手部精细抓握或大动作较弱');
  if (aggressionPattern.test(combined) || /排队|合作|退缩|冲突/.test(combined)) tags.push('社交互动退缩/易冲突');
  const note = specialNeedsNote?.trim();
  if (note && !tags.includes(note)) tags.push(note);
  return tags;
}

function inferObsTags(text: string): string[] {
  const allByDomain = Object.values(frameworkData.observationQuickTags as Record<string, string[]>).flat();
  const hits = allByDomain.filter((tag) => {
    if (tag.includes('说话') && /说话|开口|不言/.test(text)) return true;
    if (tag.includes('呼名') || tag.includes('抬头')) return /名字|抬头|不理|直视|眼神|回应/.test(text);
    if (tag.includes('推人') && aggressionPattern.test(text)) return true;
    if (tag.includes('排列') && /排|反复|轮子/.test(text)) return true;
    if (tag.includes('噪音') && /听觉敏感|怕大声|噪音|喇叭|捂耳|哨/.test(text)) return true;
    if (tag.includes('排队') && /排队|过渡|换活动/.test(text)) return true;
    if (tag.includes('抓握') && /捏|握|撕|剪|勺子|戳破纸|写数字/.test(text)) return true;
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
  | { kind: 'contextual-follow-up' }
  | { kind: 'refine-artifact' }
  | { kind: 'clarify' };

export function detectIntent(
  message: string,
  preferredIntent: ChatIntent = 'auto',
  activeArtifact?: CanvasArtifact,
  allowCompanionLesson?: boolean
): ResolvedAction {
  const text = message.trim();
  const coreText = text
    .replace(/^(?:你好|您好|老师好|请问|麻烦问下|麻烦|打扰一下|嗨|哈喽)[，,、！!。\s]*/i, '')
    .trim();

  if (activeArtifact && preferredIntent === 'auto' && !allowCompanionLesson) {
    if (/观察对象[：:]|新观察记录|重新评估|重新观察/.test(coreText)) {
      return { kind: 'run-fresh', module: 'observation-tracker' };
    }
    if (/活动目标[：:]|活动过程[：:]|新教案[：:]/.test(coreText)) {
      return { kind: 'run-fresh', module: 'lesson-optimizer' };
    }
    const edit = /改成|改为|修改|调整(?:画布|方案|参数|尺寸|教案)|重写|重新生成|重新做|改画布|改教案|改方案|换成|缩短|简化|加厚/.test(coreText);
    const generate = /(?:生成|设计|制作|帮我出).*(?:活动|教案|方案|教具|图纸)/.test(coreText);
    if (!edit && !generate && /怎么|如何|为什么|能否|可以吗|安抚话术|现场.*句|当场.*说|[？?]$/.test(coreText)) {
      return { kind: 'contextual-follow-up' };
    }
    if (edit && /画布|方案|参数|尺寸|话术|重新生成/.test(coreText)) return { kind: 'refine-artifact' };
  }

  if (
    allowCompanionLesson ||
    (activeArtifact?.module === 'toy-3d-studio' && /配套活动|教案|带班玩|活动方案/.test(coreText || text))
  ) {
    return { kind: 'handoff-companion-lesson' };
  }

  const wantsToyCrossModule =
    Boolean(activeArtifact) &&
    activeArtifact?.module !== 'toy-3d-studio' &&
    /(3d|教具|图纸|打印|stl|配对板|卡座|插柱|日程板|几何嵌板|握柄|呼吸板|迷宫|等待盘)/i.test(coreText || text);

  if (wantsToyCrossModule) {
    return { kind: 'handoff-toy' };
  }

  if (
    activeArtifact &&
    preferredIntent === 'auto' &&
    text.length < 180 &&
    !(/活动目标|活动过程|建构区|美工区|户外感统|生活过渡|入园|进餐|午睡/.test(coreText) && coreText.length > 40)
  ) {
    if (
      /改|换|调整|再|委婉|便宜|农村|乡村|海南|爷爷|奶奶|阿公|阿婆|简化|加|缩短|换成|大班|小班|中班|尺寸|大一点|小一点|安抚|怎么办|为什么|解释/.test(
        coreText || text
      )
    ) {
      return { kind: 'refine-artifact' };
    }
  }

  if (preferredIntent !== 'auto') {
    return { kind: 'run-fresh', module: preferredIntent };
  }

  const body = coreText || text;
  const lessonSignals = /教案|活动目标|活动准备|活动过程|备课|教学设计|科学活动|体育游戏|语言活动|导入|集体教学/.test(
    body
  );
  const toySignals = /3d|stl|教具|图纸|打印|模型|配对板|沟通卡座|插柱|日程板|嵌板|握柄|呼吸板|迷宫|等待盘/i.test(
    body
  );

  // Pure consultation / question without concrete narrative incident should go to free chat Q&A (`clarify`)
  const isConsultationQuestion =
    /[？?]$/.test(body) ||
    /(该从哪|怎么观察|怎么引导|怎么沟通|怎么处理|怎么分辨|要注意什么|先做什么|如何开始|为什么|好不好|可以吗|怎么办)/.test(
      body
    );
  const hasConcreteIncidentNarrative =
    /(今天|昨天|刚才|早上|上午|中午|下午|每天|这几天|持续|分钟|推了|打了|大哭|尖叫|捂住耳朵|排成一长排|不敢直视|不直视|挑食|只吃|撒饭|观察对象|幼儿姓名)/.test(
      body
    );

  if (isConsultationQuestion && !lessonSignals && !toySignals && !hasConcreteIncidentNarrative && body.length < 95) {
    return { kind: 'clarify' };
  }

  const obsSignals = /观察|幼儿|孩子|小朋友|入园|进餐|午睡|直视|眼神|哭|推人|抢玩具|建构区|角色区|美工区|感统|排队|捂耳|家长|自闭|孤独症|多动|说话慢|坐不住/.test(
    body
  );

  const greetingOnly =
    !coreText ||
    /^(你是谁|你叫什么|你能做什么|你会什么|你可以干嘛|怎么用|帮帮我|谢谢|多谢|再见)[？?！!。]*$/.test(body);

  if (greetingOnly || (body.length < 16 && !lessonSignals && !toySignals && !hasConcreteIncidentNarrative)) {
    return { kind: 'clarify' };
  }

  if (lessonSignals && !obsSignals) return { kind: 'run-fresh', module: 'lesson-optimizer' };
  if (toySignals && !lessonSignals && !obsSignals) return { kind: 'run-fresh', module: 'toy-3d-studio' };
  if (obsSignals) return { kind: 'run-fresh', module: 'observation-tracker' };
  if (lessonSignals) return { kind: 'run-fresh', module: 'lesson-optimizer' };

  if (body.length >= 60) return { kind: 'run-fresh', module: 'lesson-optimizer' };
  return { kind: 'clarify' };
}

function buildOfflineConsultReply(msg: string, ageGroup: AgeGroup): string {
  const ageText = ageGroup === '3-4' ? '小班（3–4岁）' : ageGroup === '5-6' ? '大班（5–6岁）' : '中班（4–5岁）';

  if (/^(你好|您好|老师好|嗨|哈喽|早上好|下午好|晚上好)[，,！!。\s]*$/.test(msg)) {
    return '老师您好！辛苦啦，我是「童融教研伙伴」。您可以直接把今天孩子在入园、进餐、午睡或区角里的片断发我，也可以粘贴您的原教案一起调整，或者说说班上正犯愁的小情况。';
  }
  if (/你是谁|你叫什么/.test(msg)) {
    return '我是「童融智评」的融合教研伙伴，专门陪海南乡村普惠幼儿园一线老师一起做好日常带班与融合支持。我不会用晦涩的特教术语考您，只帮您理清观察记录、微调现有教案，以及配制能直接 3D 打印的安全教具图纸。';
  }
  if (/能做什么|会什么|怎么用|干嘛|帮帮我/.test(msg)) {
    return '您可以随时把下面三件一线最费神的事交给我：\n1. 看懂孩子：把入园、进餐、午睡、游戏里的表现打字、拍照或语音发来，帮您拆解行为需要，写出明天进班做法与父母/爷爷奶奶双版本沟通话术；\n2. 改好教案：把您原本的教案贴进来，在保留主线的基础上按小/中/大班差异排查掉队和冲突风险，换成农村随手可见材料；\n3. 出 3D 玩教具图纸：根据这节课直接生成防误吞（≥35mm）的 .STL 模型和打印委托单。';
  }
  if (/说话|开口|沉默|直视|眼神|从哪几个|日常环节|怎么观察/.test(msg)) {
    return `老师好，针对${ageText}不太爱开口或比较腼腆的孩子，不需要专挑游戏时间才能发现线索，建议您先重点留意每天这 4 个日常小瞬间：\n1. 早上入园问好：蹲到和孩子视线一样高打招呼，看他是低头躲开目光、轻声点头，还是过几秒才回应；\n2. 进餐与喝水：需要帮忙打开水杯或挑菜时，他是用话语求助，还是直接拉老师手、急了把勺子推开；\n3. 集体活动切换与排队：听到换活动口令时，能否跟上同伴排队，还是呆站原地或捂耳朵紧张；\n4. 区角自由操作：他自己一个摆玩具能不能专注很久，如果有小伙伴靠近递积木会有什么反应。\n\n您只要记下其中 1 段真实画面（比如“今天早上入园他低头抓着外婆衣角不看我”），点下方「观察记录评估」发给我，我马上帮您生成支持方案。`;
  }
  if (/推|打|抢|暴力|情绪|发脾气|哭/.test(msg)) {
    return `遇到孩子容易着急推人或发脾气时，课堂上最管用的一句话是“先拉距离、一人一份、给卡片”：\n1. 材料提前分装成“一人一小碗/一盘”，别让三四个孩子挤在一起共抢一盒；\n2. 活动前用 30 秒带看两张大图片：“手放膝盖上”和“想要指一指”；\n3. 教室角落铺个旧软垫当安静角，孩子快握拳急眼时，轻声陪他走过去捏软垫或摸呼吸板冷静 1 分钟。\n\n如果您手头有准备上的教案，或者刚发生了一次推人小插曲，直接贴出来，我帮您做针对性修改。`;
  }
  if (/爷爷|奶奶|阿公|阿婆|家长|沟通/.test(msg)) {
    return '跟乡村家长或阿公阿婆沟通，核心是“先讲一件孩子今天做得棒的小事，再给一个回家顺手能做的小动作”，绝不用吓人的专业医疗词。您可以在记录完一次孩子表现后，直接在右侧结果里切换到「爷爷奶奶口头聊」话术，照着聊很自然。';
  }

  return '老师我听着呢！您可以直接把今天遇到的幼儿一段真实日常/游戏表现发我，或贴入一份准备上的原教案，也可以挑下面任意一个示例快速体验：';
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
      : `老师，《${output.lessonTitle}》已经保留了您的原有教学骨架，并按对应班型与班内幼儿需求补充好了支持细节（右侧可对照原文改动、勾选备料单和导出 Word）。下面先为您划出 4 点核心行动：`;
    return {
      replyText,
      followUps: output.needsMoreInfo
        ? ['加载《认识红色和黄色》+ 推打同伴支持示例']
        : [
            `按这节课出「${mold?.name ?? '配套 3D 玩教具'}」图纸`,
            '把材料全换成海南农村零成本随手物品',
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
      : `老师，我已经结合「${output.playZone}」的日常画面帮您梳理完 ${output.childAlias} 的表现（记录方式：${output.observationMethod ?? '日常观察'}），右侧有完整一日五场景做法、父母/祖辈双版沟通话术和成长档案保存按钮：`;
    return {
      replyText,
      followUps: output.needsMoreInfo
        ? ['加载「入园问好不直视（日常）」观察示例', '加载「小宇建构区（游戏）」观察示例']
        : [
            `给${output.childAlias}配一个「${mold?.name ?? '支持教具'}」`,
            '换成跟爷爷奶奶（阿公阿婆）口头聊的版本',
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
  const replyText = `欢迎来到「玩教具小工坊」！教具《${output.toyName}》的 3D 图纸与打印说明已准备好（${safetyNote}，PLA 材料约 ¥${output.cadResult.costEstimate.materialCostYuan}）。您可以直接在右侧点「查看图纸」「下载打印说明」或「生成配套活动」。`;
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
    ageGroup: 'ageGroup' in active && active.ageGroup ? active.ageGroup : req.ageGroupHint ?? '4-5',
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
      summary: '正在结合您的追问调整右侧方案...'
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
                parentScript: active.parentScript,
                grandparentScript: active.grandparentScript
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
结合用户本轮追问与当前右侧成果，严格输出合法 JSON：
{
  "replyText": "2-3句温暖大白话解答，交代帮老师改了哪里或怎么处理",
  "patch": {
    // 仅填写需要更新的字段，如 parentScript / grandparentScript / iepPlan / optimizedSections / ruralAdaptationTips / recommendedParams
  },
  "followUps": ["下一步建议1", "下一步建议2"]
}`;

      const userPrompt = `【当前右侧画布成果】\n${JSON.stringify(compactArtifact)}\n\n【最近对话】\n${req.history
        .slice(-4)
        .map((m) => `${m.role === 'user' ? '老师' : '伙伴'}：${m.content}`)
        .join('\n')}\n\n【老师本轮说】\n${msg}\n\n【循证参考】\n${rag.map((c) => `${c.title}: ${c.content}`).join('\n')}`;

      const raw = await callChatCompletions(
        options.llmConfig,
        [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ],
        { maxTokens: 4096, signal: options.signal, allowReasoningFallback: true }
      );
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
            const draft: LessonOutput = {
              ...active,
              modeUsed: 'live',
              strengths: Array.isArray(p.strengths) && p.strengths.length > 0 ? p.strengths : active.strengths,
              optimizedSections:
                Array.isArray(p.optimizedSections) && p.optimizedSections.length > 0
                  ? p.optimizedSections
                  : active.optimizedSections
            };
            draft.structuredSummary = buildLessonStructuredSummary(draft);
            updated = enforceLessonEthics(draft);
          } else if (active.module === 'observation-tracker') {
            const p = parsed.patch as Partial<ObservationOutput>;
            const draft: ObservationOutput = {
              ...active,
              modeUsed: 'live',
              parentScript: typeof p.parentScript === 'string' && p.parentScript ? p.parentScript : active.parentScript,
              grandparentScript:
                typeof p.grandparentScript === 'string' && p.grandparentScript
                  ? p.grandparentScript
                  : active.grandparentScript,
              iepPlan: p.iepPlan ? { ...active.iepPlan, ...p.iepPlan } : active.iepPlan
            };
            draft.structuredSummary = buildObservationStructuredSummary(draft);
            updated = enforceObservationEthics(draft);
          } else {
            const p = parsed.patch as Partial<Toy3DOutput>;
            const nextParams = p.recommendedParams
              ? { ...active.recommendedParams, ...p.recommendedParams }
              : active.recommendedParams;
            const cleanTip = p.ruralAdaptationTips
              ? sanitizeTextAndLog(p.ruralAdaptationTips).sanitized
              : active.ruralAdaptationTips;
            const cadResult = generateToyCAD(active.moldId, nextParams, options.llmConfig.printerBedMm || 200);
            updated = {
              ...active,
              modeUsed: 'live',
              recommendedParams: cadResult.params,
              ruralAdaptationTips: cleanTip,
              cadResult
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
          modeUsed: 'live',
          structuredBlocks:
            updated.module !== 'toy-3d-studio' ? updated.structuredSummary : undefined
        };
      }
    } catch (err) {
      if (options.signal?.aborted) throw err;
    }
  }

  let updated: CanvasArtifact = active;
  let replyText = '';
  let followUps: string[] = [];

  if (active.module === 'lesson-optimizer') {
    if (/农村|零成本|省钱|身边材料|硬纸盒|瓶盖|海南/.test(msg)) {
      const nextSections = active.optimizedSections.map((sec, idx) => ({
        ...sec,
        ruralMaterials:
          idx === 0
            ? '废旧快递纸箱剪成手掌大色卡，贴上彩纸或大树叶；完全零采购成本。'
            : idx === 1
              ? '打磨光滑的半个椰壳碗、直径≥4cm 大矿泉水瓶盖，或用旧布条扎成大软球替代精细塑料片。'
              : '两个装少量绿豆的酸奶瓶封口就是柔和沙锤，绝不刺耳，全班孩子都能接受。'
      }));
      const draft: LessonOutput = { ...active, optimizedSections: nextSections };
      draft.structuredSummary = buildLessonStructuredSummary(draft);
      updated = enforceLessonEthics(draft);
      replyText =
        '好嘞！我把右侧教案每个环节的材料都换成了海南村里随手能找到的废纸盒、大瓶盖、光滑椰壳碗和自制酸奶瓶沙锤，安全大尺寸、零花费。';
      followUps = ['按这节课出 3D 玩教具图纸', '再把集体讲解时间改短一些'];
    } else if (/短|时间|坐不住|讲解/.test(msg)) {
      const nextSections = active.optimizedSections.map((sec, idx) =>
        idx === 1
          ? {
              ...sec,
              optimized:
                '【超短导入 · 2分钟以内】老师只出示 2 件大实物演示动作，讲完立刻让孩子分小组动起手来。\n' +
                sec.optimized
            }
          : sec
      );
      const draft: LessonOutput = { ...active, optimizedSections: nextSections };
      draft.structuredSummary = buildLessonStructuredSummary(draft);
      updated = enforceLessonEthics(draft);
      replyText =
        '已经帮您把集中讲解压缩到 2 分钟以内了！讲完立刻切入动手操作，坐不住的孩子就不容易分心。';
      followUps = ['按这节课出 3D 玩教具图纸', '把材料换成海南农村随手物品'];
    } else if (/户外|加一个|延伸/.test(msg)) {
      const extSection = {
        title: `${active.optimizedSections.length + 1}. 户外延伸巩固玩法（松弛自然迁移）`,
        original: '教师可根据午后户外活动场地顺势延伸本课主题。',
        optimized:
          '午后散步或户外区角时，请两名小朋友结对找校园里对应颜色/形状的树叶或花瓣放入各自大椰壳碗里，边走边放松巩固，不做计时竞速。',
        scaffolds: ['结对自然互动', '允许指认实物完成任务'],
        ruralMaterials: '校园树叶、安全大椰壳碗、大呼啦圈分界。',
        emergencyTip: '跑动兴奋时先到树荫下围坐喝口水深呼吸再回班。'
      };
      const draft: LessonOutput = {
        ...active,
        optimizedSections: [...active.optimizedSections, extSection]
      };
      draft.structuredSummary = buildLessonStructuredSummary(draft);
      updated = enforceLessonEthics(draft);
      replyText = '已帮您在右侧教案末尾加好一个「户外延伸巩固玩法」，午后带班顺手就能用。';
      followUps = ['按这节课出 3D 玩教具图纸', '把材料换成海南农村随手物品'];
    } else {
      replyText =
        '收到！右侧的融合优化教案已经准备好，您可以直接点击任意一段右上角的「修改文字」按本班实际微调。';
      followUps = ['按这节课出 3D 玩教具图纸', '把材料换成海南农村随手物品'];
    }
  } else if (active.module === 'observation-tracker') {
    if (/爷爷|奶奶|阿公|阿婆|老人/.test(msg)) {
      const gp =
        active.grandparentScript ||
        `阿公/阿婆您好！今天${active.childAlias}在班上挺安静懂事的，在${active.playZone}时也认真看着老师。就是偶尔需要多给一点时间让他慢慢反应、别催太急。咱回家吃饭睡觉时多夸夸他，慢慢陪着聊两句就行！`;
      const draft: ObservationOutput = { ...active, grandparentScript: gp };
      draft.structuredSummary = buildObservationStructuredSummary(draft);
      updated = enforceObservationEthics(draft);
      replyText = `已经为您备好跟家中长辈口头聊的温和家常版本：\n“${gp}”\n右侧家园沟通卡也可随时切回父母微信版。`;
      followUps = [`给${active.childAlias}配个配套 3D 教具`, '明天如果孩子还是抗拒怎么当场处理？'];
    } else if (/委婉|家长|沟通|微信|柔和/.test(msg)) {
      const nextParent = `${active.childAlias}妈妈/爸爸您好！这周在班上看到${active.childAlias}在熟悉环境中安静细心，真是很宝贵的小优点呢！我也留意到在${active.playZone}时，他需要多一点眼神安全感与等待时间才愿意回应。这周我在班上陪他用大图片慢慢练习，咱们不急，您在家也可以顺着他的节奏多陪聊一小会儿、多等他 3 秒钟回应～`;
      const draft: ObservationOutput = { ...active, parentScript: nextParent };
      draft.structuredSummary = buildObservationStructuredSummary(draft);
      updated = enforceObservationEthics(draft);
      replyText =
        '我已经把发给家长的微信话术改成更柔和、先夸优点再聊家园配合的口吻了，右侧点「复制建议」就能直接发！';
      followUps = ['换成跟爷爷奶奶（阿公阿婆）口头聊的版本', `给${active.childAlias}配个配套 3D 教具`];
    } else if (/哭|推人|当场|不配合|怎么办|抗拒/.test(msg)) {
      replyText =
        '当场遇到孩子退缩、抗拒或推人，记住“先稳住、再递卡、不硬拉”三步：\n1. 先蹲到孩子视线平齐的高度轻声安抚，拉开围观同伴留出安静空间；\n2. 递出「休息一下 / 等一下」大图片卡或指尖安静迷宫帮他降温；\n3. 等呼吸平复后再由老师带着完成 1 次极简单的参与动作。';
      followUps = ['把家长微信写得再委婉些', `给${active.childAlias}配个情绪沟通 3D 教具`];
    } else {
      replyText =
        '明白！您可以点选右侧「明天进班照着做」里的 5 个场景标签查看或微调建议，也可以点「存入孩子成长档案」留存追踪。';
      followUps = [`给${active.childAlias}配个配套 3D 教具`, '换成跟爷爷奶奶（阿公阿婆）口头聊的版本'];
    }
  } else {
    if (/大|小班|防吞|厚|加粗/.test(msg)) {
      const nextParams = {
        ...active.recommendedParams,
        widthMm: Math.min(options.llmConfig.printerBedMm || 200, active.recommendedParams.widthMm + 20),
        featureSizeMm: Math.max(42, active.recommendedParams.featureSizeMm + 6),
        thicknessMm: Math.max(9, active.recommendedParams.thicknessMm + 1)
      };
      const cadResult = generateToyCAD(active.moldId, nextParams, options.llmConfig.printerBedMm || 200);
      updated = {
        ...active,
        recommendedParams: cadResult.params,
        cadResult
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
    modeUsed: 'offline',
    structuredBlocks: updated.module !== 'toy-3d-studio' ? updated.structuredSummary : undefined
  };
}

async function runContextualFollowUp(
  req: ChatTurnRequest,
  options: RunChatTurnOptions
): Promise<ChatTurnResponse> {
  const active = req.activeArtifact!;
  const msg = req.message.trim();
  const stages: AgentStageEvent[] = [];
  const rag = retrieveKnowledge({
    text: msg,
    ageGroup: 'ageGroup' in active && active.ageGroup ? active.ageGroup : req.ageGroupHint ?? '4-5',
    customEntries: options.customKnowledge ?? [],
    topK: 3
  });

  const compactArtifact = active.module === 'lesson-optimizer'
    ? { module: active.module, lessonTitle: active.lessonTitle, ageGroup: active.ageGroup, optimizedSections: active.optimizedSections }
    : active.module === 'observation-tracker'
      ? { module: active.module, childAlias: active.childAlias, ageGroup: active.ageGroup, playZone: active.playZone, objectiveFacts: active.objectiveFacts, iepPlan: active.iepPlan, parentScript: active.parentScript }
      : { module: active.module, toyName: active.toyName, inclusivePlaySteps: active.inclusivePlaySteps };

  if (options.llmConfig.mode === 'live' && options.llmConfig.apiKey.trim()) {
    const running: AgentStageEvent = { stage: 1, name: 'Stage 1 · 在线情境追问', status: 'running', summary: '正在结合当前成果与最近对话整理现场回应...' };
    stages.push(running);
    options.onStageEvent?.(running);
    try {
      const history = req.history.slice(-6).map((turn) => ({ role: turn.role, content: turn.content }));
      const answer = await callChatCompletions(options.llmConfig, [
        { role: 'system', content: '你是童融智评的一线融合教育伙伴。只需直接回答老师当前的现场带班追问，给出简短、自然、可当场说出口的话。参考当前成果和最近对话，不要修改或重写成果，不要输出医学诊断。' },
        ...history,
        { role: 'user', content: `【当前成果摘要】\n${JSON.stringify(compactArtifact)}\n【循证参考】\n${rag.map((item) => `${item.title}：${item.content}`).join('\n')}\n【老师当前追问】\n${msg}` }
      ], { maxTokens: 1200, signal: options.signal, allowReasoningFallback: false });
      const done: AgentStageEvent = { ...running, status: 'done', summary: `已结合当前成果与 ${history.length} 条近期对话作答` };
      stages[0] = done;
      options.onStageEvent?.(done);
      return { replyText: sanitizeTextAndLog(answer).sanitized, resolvedModule: active.module, stages, followUps: [], modeUsed: 'live' };
    } catch (error) {
      if (options.signal?.aborted) throw error;
      const failed: AgentStageEvent = { ...running, status: 'warn', summary: `在线追问失败，已切换简短本地回应：${error instanceof Error ? error.message : '未知错误'}` };
      stages[0] = failed;
      options.onStageEvent?.(failed);
    }
  }

  const context = msg + JSON.stringify(compactArtifact);
  let offlineReply = '“我陪着你，咱们先歇一会儿。”“你想先看一看，还是和我一起试一次？”';
  if (/抢玩具|争抢|抢夺/.test(msg)) {
    offlineReply = '“我知道你也想玩，老师陪你等一等。”“我们一起问问他，玩好了可以轮到我吗？”';
  } else if (/阿婆|阿公|爷爷|奶奶/.test(msg) && active.module === 'observation-tracker' && active.grandparentScript) {
    offlineReply = active.grandparentScript;
  } else if (/上台|登台/.test(msg)) {
    offlineReply = '“你可以先坐在这里看，也可以在座位上和我一起做动作。”“想加入时，拉拉我的手就好。”';
  } else if (/教具|玩法|怎么玩/.test(msg) && active.module === 'toy-3d-studio') {
    offlineReply = active.inclusivePlaySteps.slice(0, 2).join(' ');
  } else if (/捂耳|听觉敏感|怕大声|铃鼓/.test(context)) {
    offlineReply = '“声音有点响，我们先到安静的地方。”“你可以坐在我旁边挥丝巾，也可以先看看。”';
  } else if (/握笔|写数字|戳破纸/.test(context)) {
    offlineReply = '“手累了就放下笔，歇一会儿。”“我们先用手指在桌上画一画，好吗？”';
  }
  const done: AgentStageEvent = { stage: stages.length ? 2 : 1, name: '本地情境追问', status: 'done', summary: '已根据现场带班问题生成简短口语回应' };
  stages.push(done);
  options.onStageEvent?.(done);
  return { replyText: offlineReply, resolvedModule: active.module, stages, followUps: [], modeUsed: 'offline' };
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
  const resolvedAge = inferAgeGroup(req.message, req.ageGroupHint);

  if (action.kind === 'clarify') {
    const msg = req.message.trim();
    const isLive = options.llmConfig.mode === 'live' && Boolean(options.llmConfig.apiKey?.trim());
    const stages: AgentStageEvent[] = [];

    if (isLive) {
      const s1Run: AgentStageEvent = {
        stage: 1,
        name: 'Stage 1 · 在线对话理解',
        status: 'running',
        summary: `正在结合《指南》与 ${options.llmConfig.model} 回答您的问题...`
      };
      options.onStageEvent?.(s1Run);

      try {
        const ragTips = retrieveKnowledge({
          text: msg,
          ageGroup: resolvedAge,
          customEntries: options.customKnowledge ?? [],
          topK: 2
        });
        const ageDesc = resolvedAge === '3-4' ? '小班（3–4岁）' : resolvedAge === '5-6' ? '大班（5–6岁）' : '中班（4–5岁）';

        const chatSystemPrompt = `你是“童融智评”——专门陪伴海南乡村普惠性幼儿园一线老师开展学前融合教育的温和教研伙伴（绝不输出医学诊断词，也不是客服机器人）。
【当前老师所在班型参考】${ageDesc}
【本地指南知识参考】
${ragTips.map((k) => `- ${k.title}: ${k.content}`).join('\n')}

【回答要求】
1. 紧扣老师这句真实问题自然、接地气地回复：如果是一句打招呼或问你能做什么，就亲切自我介绍；如果是咨询日常带班/观察疑惑，就直接给出清晰大白话的可操作办法（尽量具体到入园、进餐、午睡、排队或游戏瞬间）。
2. 用清晰分点或短段落，禁用生硬医学标签和复杂排版代码。`;

        const rawReply = await callChatCompletions(
          options.llmConfig,
          [
            { role: 'system', content: chatSystemPrompt },
            ...req.history.slice(-8).map((m) => ({ role: m.role, content: m.content })),
            { role: 'user', content: msg }
          ],
          { maxTokens: 4096, signal: options.signal, allowReasoningFallback: false }
        );

        const cleanReply = sanitizeTextAndLog(rawReply).sanitized;
        const done1: AgentStageEvent = {
          stage: 1,
          name: 'Stage 1 · 在线教研自由对话',
          status: 'done',
          summary: `由 ${options.llmConfig.model} 结合本地幼教指南生成回复`
        };
        stages.push(done1);
        options.onStageEvent?.(done1);

        return {
          replyText: cleanReply,
          resolvedModule: 'clarify',
          stages,
          followUps: [
            '加载「入园问好不直视（日常）」观察示例',
            '加载《认识红色和黄色》+ 推打同伴支持示例',
            '直接看看防误吞 3D 玩教具图纸'
          ],
          modeUsed: 'live'
        };
      } catch (err) {
        if (options.signal?.aborted) throw err;
        const reason = err instanceof Error ? err.message : '在线接口暂不可用';
        const warn1: AgentStageEvent = {
          stage: 1,
          name: 'Stage 1 · 在线对话降级提示',
          status: 'warn',
          summary: `${reason}，已自动切回离线园本知识参考`
        };
        stages.push(warn1);
        options.onStageEvent?.(warn1);
      }
    }

    const offlineReply = buildOfflineConsultReply(msg, resolvedAge);
    if (stages.length === 0) {
      const doneOffline: AgentStageEvent = {
        stage: 1,
        name: 'Stage 1 · 离线园本知识参考',
        status: 'done',
        summary: '已识别您的咨询重点并给出大白话指引'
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
        '加载《认识红色和黄色》+ 推打同伴支持示例',
        '直接看看防误吞 3D 玩教具图纸'
      ],
      modeUsed: 'offline'
    };
  }

  if (action.kind === 'handoff-companion-lesson' && req.activeArtifact?.module === 'toy-3d-studio') {
    const toy = req.activeArtifact;
    const ageGroup = toy.ageGroup ?? req.ageGroupHint ?? '4-5';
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
        onStageEvent: options.onStageEvent,
        signal: options.signal
      }
    );
    return {
      replyText: `已经为您围绕《${toy.toyName}》生成了一节适合${ageGroup === '3-4' ? '小班' : ageGroup === '5-6' ? '大班' : '中班'}的融合配套活动方案（右侧可看完整分步稿、备料清单并导出 Word）：`,
      resolvedModule: 'lesson-optimizer',
      artifact: output,
      stages,
      followUps: ['把材料全换成海南农村零成本随手物品', '导出 Word 带进班里用'],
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
        onStageEvent: options.onStageEvent,
        signal: options.signal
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

  if (action.kind === 'contextual-follow-up' && req.activeArtifact) {
    return runContextualFollowUp(req, options);
  }

  const targetModule = action.kind === 'run-fresh' ? action.module : 'lesson-optimizer';
  const text = req.message.trim();

  if (targetModule === 'lesson-optimizer') {
    const input: LessonInput = {
      title: extractTitle(text, '幼儿园日常集体教学活动'),
      ageGroup: resolvedAge,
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
        onStageEvent: options.onStageEvent,
        signal: options.signal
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
      ageGroup: resolvedAge,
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
        onStageEvent: options.onStageEvent,
        signal: options.signal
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
    ageGroup: resolvedAge,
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
      onStageEvent: options.onStageEvent,
      signal: options.signal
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
