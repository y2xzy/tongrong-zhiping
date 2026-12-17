import frameworkData from '../data/assessment_framework.json';
import { generateToyCAD, getDefaultMoldParams, MOLD_CATALOG } from '../cad';
import { enforceLessonEthics, enforceObservationEthics, sanitizeTextAndLog } from '../ethics/guardrail';
import { retrieveKnowledge } from '../rag/retriever';
import type {
  AgeGroup,
  DomainKey,
  GentleSupportLevel,
  KnowledgeEntry,
  LessonInput,
  LessonOutput,
  MoldId,
  ObservationInput,
  ObservationOutput,
  PlayZone,
  SceneCategory,
  StructuredSupportBlocks,
  Toy3DInput,
  Toy3DOutput
} from '../types';

interface AgeProfile {
  classLabel: string;
  ageText: string;
  maxListenMinutes: number;
  instructionStepText: string;
  lessonFocusNote: string;
  socialExpectation: string;
  languageExpectation: string;
  radarBias: number;
  parentToneTip: string;
}

const AGE_PROFILES: Record<AgeGroup, AgeProfile> = {
  '3-4': {
    classLabel: '小班（3–4岁）',
    ageText: '3–4 岁小班阶段',
    maxListenMinutes: 3,
    instructionStepText: '每次只给 1 个简短指令（如“拿一块红积木”）配实物示范',
    lessonFocusNote: '小班重在安全感建立、多感官直观触摸和大件防吞咽保护，不要求长时间静坐和完整长句复述。',
    socialExpectation: '以“独自摆弄”向“平行各玩各的”起步为主，老师重在护住安全边界与示范递接',
    languageExpectation: '允许点头、指认大图或 2–3 字短词回应，不强迫当众说整句',
    radarBias: 0.25,
    parentToneTip: '小班孩子刚入园不久，情绪和安全感排第一，咱们先蹲下来接住感受，再慢慢练小短词。'
  },
  '4-5': {
    classLabel: '中班（4–5岁）',
    ageText: '4–5 岁中班阶段',
    maxListenMinutes: 5,
    instructionStepText: '采用“2 步口令 + 视觉步骤卡”（如“先放好积木，再选卡片”）',
    lessonFocusNote: '中班孩子精力更旺、规则意识刚萌芽，重点在“同伴轮流等待”、2 步规则衔接与冲突替代表达。',
    socialExpectation: '处于“平行游戏”向“联合轮流”过渡关键期，适合 2 人一组轻搭档与明确材料归属',
    languageExpectation: '重点引导在需要帮助或起冲突时说出“轮流玩 / 等一下 / 我也要”等请求短句',
    radarBias: 0,
    parentToneTip: '中班正值同伴互动敏感期，家里搭积木或玩桌游时可以多练习“轮流一次”，帮他把着急变成开口说出来。'
  },
  '5-6': {
    classLabel: '大班（5–6岁）',
    ageText: '5–6 岁大班阶段',
    maxListenMinutes: 8,
    instructionStepText: '用“3 步可视化任务单 + 小组小帮手分工”培养自主与规则意识',
    lessonFocusNote: '大班需兼顾幼小衔接的专注耐力、前书写手部稳定及复杂小组合作，但仍需为特需幼儿留出减压与分层出口。',
    socialExpectation: '期望逐步开展“合作分工与协商规则”，对仍停留在旁观/易冲突的孩子需提供清晰情绪降温策略与角色支架',
    languageExpectation: '期望能用完整句表达感受、理由并尝试与同伴商量解决，对表达偏慢幼儿提供句式卡辅助',
    radarBias: -0.35,
    parentToneTip: '大班临近幼小衔接，重点放在帮他学会“生气时先暂停、再用话讲清楚”，家里睡前多聊 5 分钟当天的小事会很有帮助。'
  }
};

const DAILY_ZONES = new Set<PlayZone>([
  '入园问好',
  '进餐',
  '午睡',
  '盥洗如厕',
  '生活过渡环节',
  '集体活动'
]);

export function getSceneCategory(playZone: PlayZone, text: string): SceneCategory {
  if (playZone === '入园问好' || playZone === '进餐' || playZone === '午睡' || playZone === '盥洗如厕') {
    return 'daily';
  }
  if (
    DAILY_ZONES.has(playZone) &&
    !/积木|玩具|区角|建构|过家家|娃娃家|盲摸|游戏/.test(text)
  ) {
    return 'daily';
  }
  if (/入园|晨检|打招呼|直视|眼神|进餐|吃饭|挑食|拒食|午睡|睡觉|起床|洗手|如厕|穿脱/.test(text) &&
      !/建构区|角色区|美工区|游戏活动/.test(text)) {
    return 'daily';
  }
  return 'play';
}

export function detectObservationMethod(text: string): string {
  if (/等级|评分|达标|优良中差|表现较好|需努力|维度/.test(text)) return '等级评定结合日常观察';
  if (/入园|进餐|午睡|洗手|今天|上午|昨天|发现/.test(text) && text.length < 180) {
    return '日常行为随记（轶事记录）';
  }
  if (/事件|前因|后果|时间|持续|分钟/.test(text)) return '轶事与事件取样记录';
  return '一线日常保教观察记录';
}

export function hasSubstantiveLessonContent(rawText: string): boolean {
  const cleaned = rawText.trim();
  if (cleaned.length < 12) return false;
  const hasLessonStructure =
    /活动目标|教学目标|活动准备|教具准备|活动过程|教学过程|导入|热身|环节|第一步|一、|1\./.test(cleaned);
  if (hasLessonStructure) return true;
  // If no explicit structure markers, ensure enough substantive teaching text rather than a short request sentence
  const onlyAskingToFix = /^(?:请|帮我|麻烦)?(?:根据|针对)?.{0,25}(?:写|生成|改|优化|调整).{0,25}(?:教案|活动)$/.test(
    cleaned
  );
  if (onlyAskingToFix) return false;
  return /敲打|敲响|演唱|唱歌|登台|上台|带领幼儿|老师示范|教师示范/.test(cleaned) ||
    (cleaned.length >= 65 && /目标|准备|过程|玩法|规则|幼儿|老师|材料/.test(cleaned));
}

export function inferDomainsFromObservation(text: string, tags: string[]): DomainKey[] {
  const combined = `${text} ${tags.join(' ')}`;
  const domains: DomainKey[] = [];
  if (/说话|开口|语言|词汇|指认|叫名字|呼名|指令|表达|少言|打招呼|直视/.test(combined)) {
    domains.push('language');
  }
  if (/同伴|推人|推了|打人|抢|独自|不合群|合作|轮流|眼神|看人|直视|躲开|站着/.test(combined)) {
    domains.push('social');
  }
  if (/哭|尖叫|脾气|情绪|崩溃|焦虑|捂耳|扔|过渡|排队|午睡|暴力|咬人|发火/.test(combined)) {
    domains.push('emotion');
  }
  if (/坐不住|走神|排列|轮子|积木|颜色|形状|分类|专注|挑食|不动/.test(combined)) {
    domains.push('cognition');
  }
  if (/平衡|摔|抓握|握笔|写数字|戳破纸|撕本|捏|精细|撕纸|感统|听觉敏感|怕大声|铃鼓|敲打|上台|登台|声音|触觉|跑步|挑食|拒食|勺子|穿脱/.test(combined)) {
    domains.push('sensory');
  }
  return domains.length > 0 ? domains : ['social', 'emotion', 'language'];
}

export function inferDomainsFromLesson(text: string, needsFocus: string[]): DomainKey[] {
  const combined = `${text} ${needsFocus.join(' ')}`;
  const domains: DomainKey[] = [];
  if (/说|表达|回答|语言|讲述/.test(combined)) domains.push('language');
  if (/合作|排队|分组|同伴|社交|冲突|暴力|打人|推|抢/.test(combined)) domains.push('social');
  if (/情绪|安静|哭|敏感|哨声|紧张|暴力|冲动|脾气/.test(combined)) domains.push('emotion');
  if (/颜色|形状|科学|分类|坐不住|专注/.test(combined)) domains.push('cognition');
  if (/纽扣|抓握|握笔|写数字|戳破纸|撕本|跳|体育|平衡|触觉|精细|手工|听觉敏感|怕大声|铃鼓|敲打|上台|登台|声音|噪音/.test(combined)) domains.push('sensory');
  return domains.length > 0 ? domains : ['cognition', 'sensory', 'language'];
}

export function chooseMoldByContext(text: string, domains: DomainKey[], preferred?: MoldId): MoldId {
  if (preferred) return preferred;
  const t = text.toLowerCase();
  if (/握笔|握勺|拿笔|撒饭|蜡笔|画笔|铁勺|勺子/.test(t)) return 'grip_helper';
  if (/冷静角|安静角|呼吸|指尖|深呼吸|午睡.*哭|尖叫.*捂耳/.test(t)) return 'calm_maze';
  if (/轮流|等待|抢玩具|双人|推挤|排队抢/.test(t)) return 'turn_token_tray';
  if (/日程|过渡|排队|换活动|广播|流程|崩溃|入园|午睡|进餐/.test(t)) return 'visual_schedule';
  if (/情绪|说不出口|沟通|卡|推人|哭闹|交流|暴力|打人|攻击|抢|直视/.test(t)) return 'emotion_wheel';
  if (/插|抓握|精细|捏|萝卜|撕纸|手部/.test(t)) return 'adaptive_pegboard';
  if (/形状|几何|拼图|嵌/.test(t)) return 'shape_sorter';
  if (/颜色|纽扣|触觉|感官|摸|科学|挑食/.test(t)) return 'tactile_board';

  if (domains.includes('emotion') && domains.includes('language')) return 'emotion_wheel';
  if (domains.includes('sensory')) return 'tactile_board';
  if (domains.includes('cognition')) return 'shape_sorter';
  return 'tactile_board';
}

export const aggressionPattern = /推打|推人|推倒|推了(?:同伴|对方|小朋友)|推开同伴|推同伴|打人|打同伴|咬人|攻击|抢夺|抢玩具|抢材料|抢走|争抢|暴力倾向/;
const soundPattern = /听觉敏感|怕大声|怕吵|捂耳|噪音|哨声|大声|铃鼓|敲打|上台|登台|声音敏感/;
const writingPattern = /握笔|写数字|戳破纸|撕本|书写|拿笔/;

// 只截取连续原文。没有可辨认的环节标题时让老师看到整份原稿。
function lessonExcerpts(text: string) {
  const middle = text.search(/(?:[一二三四五六七八九1-9][、.．]\s*)?(?:活动准备|教学准备|教具准备|活动过程|教学过程|导入|热身|操作环节)[：:\s]/);
  const end = text.search(/(?:[一二三四五六七八九1-9][、.．]\s*)?(?:活动结束|结束评价|结束环节|总结评价|结束|收尾|评价)[：:\s]/);
  return {
    goals: middle > 0 ? text.slice(0, middle).trim() || text : text,
    process: middle >= 0 ? text.slice(middle, end > middle ? end : undefined).trim() || text : text,
    ending: end > middle && end >= 0 ? text.slice(end).trim() : text
  };
}

export function buildLessonStructuredSummary(lesson: Pick<LessonOutput, 'ageGroup' | 'strengths' | 'weaknesses' | 'optimizedSections' | 'specialNeedsNote'>): StructuredSupportBlocks {
  const ageProfile = AGE_PROFILES[lesson.ageGroup] ?? AGE_PROFILES['4-5'];
  const needs = [lesson.specialNeedsNote, ...lesson.optimizedSections.map(section => section.original)].join(' ');
  const hasAggression = aggressionPattern.test(needs);
  const hasLoudSound = soundPattern.test(needs);
  const hasWriting = writingPattern.test(needs);
  const firstWeakness = lesson.weaknesses[0]?.risk ?? '部分环节节奏偏快、缺视觉与安全缓冲';
  const firstMaterial = lesson.optimizedSections[0]?.ruralMaterials ?? '用废旧纸盒剪画大图卡，一人一份分装材料';
  return {
    labels: ['原教案亮点与风险', '班内需要调整的地方', '明天进班先改这 1 件事', '家园同步小建议'],
    behavior: `${lesson.strengths[0] ?? '保留原教案教学主线。'} 但按${ageProfile.classLabel}看，主要风险在：${firstWeakness}`,
    support: hasAggression ? '分好材料，留出安全距离，带孩子练习轮流表达。'
      : hasLoudSound ? '降低音量，允许孩子在座位上用动作参与，免公开登台。'
      : hasWriting ? '先放松手指，缩短握笔时间，用大格纸降低精细动作难度。'
      : '把集中听讲缩短到 ' + ageProfile.maxListenMinutes + ' 分钟内，配合大图卡示范。',
    firstAction: hasAggression ? '课前将操作材料分成一人一份，预留安全距离。'
      : hasLoudSound ? '先用丝巾做无声示范，再让孩子选择轻拍手或轻摇沙锤。'
      : hasWriting ? '准备粗笔和大格纸，先用手指描一条线。'
      : '明天导入前准备随手教具（' + firstMaterial.slice(0, 36) + '），讲完立刻动手体验。',
    parentTip: hasAggression ? '在家轮流玩一件玩具，示范说“下一次轮到我好吗？”'
      : hasLoudSound ? '在家先把音量调低，让孩子自己选挥丝巾、轻拍手或安静看。'
      : hasWriting ? '手累了先放下笔，愿意时再画一小段，不催写数字。'
      : '请孩子用手势或实物演示今天喜欢的环节，给他时间慢慢表达。'
  };
}

export function buildObservationStructuredSummary(
  obs: Pick<
    ObservationOutput,
    | 'childAlias'
    | 'ageGroup'
    | 'playZone'
    | 'sceneCategory'
    | 'gentleSupportLevel'
    | 'partenStage'
    | 'objectiveFacts'
    | 'radarScores'
    | 'iepPlan'
    | 'parentScript'
  >
): StructuredSupportBlocks {
  const ageProfile = AGE_PROFILES[obs.ageGroup] ?? AGE_PROFILES['4-5'];
  const domainNames: Record<DomainKey, string> = {
    language: '语言与沟通',
    social: '社交互动',
    emotion: '情绪与行为调节',
    cognition: '专注力与认知',
    sensory: '感觉统合与动作'
  };
  const weakest = (Object.entries(obs.radarScores) as Array<[DomainKey, number]>)
    .sort((a, b) => a[1] - b[1])
    .slice(0, 2)
    .map(([k]) => domainNames[k]);

  const rawFactText = obs.objectiveFacts.map((f) => f.replace(/^【[^】]+】/, '')).join('；');
  const firstAction =
    obs.sceneCategory === 'daily'
      ? obs.iepPlan.arrivalTransition || obs.iepPlan.dailyCare
      : obs.iepPlan.zonePlay || obs.iepPlan.groupActivity;

  return {
    labels: ['孩子表现', '可能需要的支持', '班级可以先做的一件事', '家园沟通建议'],
    behavior: `${obs.childAlias}（${ageProfile.classLabel}）在「${obs.playZone}」表现出：${rawFactText}。`,
    support: `综合评估：${obs.gentleSupportLevel ?? '可以提供少量支持'}。当前处于「${obs.partenStage.stageName}」，重点需要在${weakest.join('与')}上给予${ageProfile.classLabel}适龄低压力支架。`,
    firstAction,
    parentTip: obs.parentScript
  };
}

export function runLessonOffline(
  input: LessonInput,
  customKnowledge: KnowledgeEntry[] = [],
  fallbackReason?: string
): {
  facts: string[];
  citations: KnowledgeEntry[];
  output: LessonOutput;
} {
  const cleanedText = input.rawText.trim();
  const ageProfile = AGE_PROFILES[input.ageGroup] ?? AGE_PROFILES['4-5'];
  const needsStr = input.needsFocus.join('、');
  const inferredDomains = inferDomainsFromLesson(`${input.title} ${cleanedText}`, input.needsFocus);
  const citations = retrieveKnowledge({
    text: `${input.title} ${cleanedText} ${needsStr}`,
    ageGroup: input.ageGroup,
    domains: inferredDomains,
    customEntries: customKnowledge,
    topK: 5
  });

  if (!hasSubstantiveLessonContent(cleanedText)) {
    const emptyOutput: LessonOutput = {
      module: 'lesson-optimizer',
      modeUsed: 'offline',
      fallbackReason,
      needsMoreInfo: {
        prompt:
          '为了紧扣您的教学安排做实在调整（绝不脱离您的课堂凭空胡编），请先放入您的原教案内容：',
        questions: [
          '1. 请粘贴或上传（Word / 拍照）您原来的教案（至少包含活动目标、准备材料和活动过程）；',
          '2. 顺便写一句班里需要特别照顾的孩子情况（比如：容易推打同伴、坐不住、说话较慢或怕大声）。'
        ]
      },
      lessonTitle: input.title || '待放入原教案',
      ageGroup: input.ageGroup,
      strengths: [],
      weaknesses: [],
      radarScores: {
        goalLayering: 3,
        multiSensory: 3,
        environmentInclusion: 3,
        peerSupport: 3,
        ruralFeasibility: 3
      },
      optimizedSections: [],
      suggestedToyBrief: {
        moldId: 'tactile_board',
        goal: '待放入原教案后自动匹配配套玩教具',
        targetDomains: inferredDomains,
        ageGroup: input.ageGroup,
        constraints: '防误吞≥35mm、PLA低成本'
      },
      ragCitations: citations,
      ethicsLog: [],
      disclaimer: ''
    };
    return {
      facts: ['未检测到完整原教案文本，已温和提示老师先放入原教案'],
      citations,
      output: enforceLessonEthics(emptyOutput)
    };
  }

  const excerpts = lessonExcerpts(cleanedText);
  const combinedInput = [input.title, cleanedText, needsStr].join(' ');
  const hasSmallParts = /纽扣|豆子|珠子|小块|细小/.test(combinedInput);
  const hasLongSit = /10分钟|15分钟|坐好|不许乱动|安静坐/.test(combinedInput);
  const hasLoudSound = soundPattern.test(combinedInput);
  const hasWriting = writingPattern.test(combinedInput);
  const hasStrictTime = /20秒|重排|队尾|最快|冠军/.test(combinedInput);
  const hasAggression = aggressionPattern.test(combinedInput);

  const facts = [
    `已读取原教案《${input.title || '幼儿园教学活动'}》，按【${ageProfile.classLabel}】发展梯度分析`,
    `重点兼顾班内需求：${needsStr || '通用班级融合支持'}（${ageProfile.instructionStepText}）`,
    hasAggression
      ? '识别到班内存在冲动推打/情绪冲突风险，优先插入“一人一份材料 + 座位安全间距 + 冷却信号”防护'
      : hasSmallParts
        ? '发现细小操作材料风险（纽扣/珠粒类），需替换防误吞大件教具'
        : '已排查材料安全性与多感官表征通道'
  ];

  const strengths: string[] = [
    `原教案主线完整，贴近${ageProfile.classLabel}孩子的生活经验，结构清晰、可以保留原有教学骨架直接微调落地。`,
    /操作|游戏|拔|积木|色卡|画|唱/.test(cleanedText)
      ? '原本就设计了动手或游戏体验，这正是融合教育最宝贵的切入点，只需微调规则与材料分份即可全班共享。'
      : '目标明确，不需要推翻重做，只需按本班年龄特点加入视觉提示和温和过渡支架。'
  ];

  const weaknesses: LessonOutput['weaknesses'] = [];
  if (hasAggression) {
    weaknesses.push({
      section: '空间座位与材料分份安全（防冲突重点）',
      risk: '原教案若让幼儿共用一盒材料、排队拥挤或发生抢夺，有情绪冲动/推打倾向的孩子极易因着急或肢体碰擦瞬间动手伤人。',
      affectedNeeds: ['情绪冲动或推打冲突保护']
    });
  }
  if (hasLongSit || /问答|回答|说出/.test(cleanedText)) {
    weaknesses.push({
      section: '集中讲解与回应方式',
      risk: `在${ageProfile.classLabel}下若持续静坐听讲或强制大声口头回答（建议集中听讲不超过 ${ageProfile.maxListenMinutes} 分钟），表达慢或好动坐不住的幼儿极易掉队走神。`,
      affectedNeeds: ['语言表达较慢/少开口', '注意力易分散/坐不住']
    });
  }
  if (hasSmallParts || /剪|撕|跳/.test(cleanedText)) {
    weaknesses.push({
      section: '操作道具大小与难度梯度',
      risk: hasSmallParts
        ? '细小纽扣/珠粒存在低龄及感官探索幼儿误吞隐患，同时精细抓握偏弱的孩子容易反复受挫扔东西。'
        : '活动动作未设低门槛台阶（如统一高难度跳跃或细小撕剪），动作协调较弱的幼儿容易失去信心。',
      affectedNeeds: ['手部精细抓握或大动作较弱']
    });
  }
  if (hasLoudSound) {
    weaknesses.push({
      section: '声音强度与参与方式',
      risk: '突然的强音和要求每个孩子公开登台，都可能让听觉敏感的幼儿难以参与。',
      affectedNeeds: ['听觉敏感或需要低压力参与']
    });
  }
  if (hasWriting) {
    weaknesses.push({ section: '握笔与书写', risk: '长时间握笔或反复描写容易让手部疲劳。', affectedNeeds: ['精细动作支持'] });
  }
  if (hasStrictTime) {
    weaknesses.push({ section: '限时与竞速', risk: '限时催促容易让需要更多时间的孩子受挫。', affectedNeeds: ['节奏调整'] });
  }
  if (weaknesses.length === 0) {
    weaknesses.push({
      section: '多通道提示与班级分层支持',
      risk: `原教案以老师口头推进为主，针对${ageProfile.classLabel}需要额外支持的孩子，缺少“先看图再动手”的视觉提示与同伴小帮手。`,
      affectedNeeds: input.needsFocus.length > 0 ? input.needsFocus : ['通用班级融合需要']
    });
  }

  const targetMold = chooseMoldByContext(
    `${input.title} ${cleanedText} ${needsStr}`,
    inferredDomains
  );
  const moldMeta = MOLD_CATALOG.find((m) => m.moldId === targetMold) ?? MOLD_CATALOG[0];

  const aggressionMaterialsNote = hasAggression
    ? '【关键安全改法】取消全组共抢一盒材料，提前用废纸盘/小塑料碗做到“一人一份、桌面留出伸手距离”；情绪易冲动的孩子安排在老师斜前方靠近安静垫的位置，且身旁安排温和懂事的搭档。'
    : '';

  const ageStepGuidance =
    input.ageGroup === '3-4'
      ? '【小班阶梯调整】导入讲解控制在 3 分钟内，只出示 1 步动作示范；允许孩子点头、举实物或拉老师手指认，不要求站起来大声背诵。'
      : input.ageGroup === '4-5'
        ? '【中班阶梯调整】导入讲解不超过 5 分钟，使用“1 拿材料 → 2 做完放好”2 张手绘步骤卡；用同伴轮流递接培养等待规则。'
        : '【大班阶梯调整】讲解控制在 8 分钟内，引入 3 步小组合作任务单，给注意力弱或语言慢的幼儿安排“材料记录小帮手”角色自然参与。';

  const optimizedSections: LessonOutput['optimizedSections'] = [
    {
      title: `1. 活动目标调整（适配 ${ageProfile.classLabel}）`,
      original: excerpts.goals,
      optimized: `【全班共同目标】紧扣《${input.title || '本节活动'}》原有主题，让普通幼儿与特殊需要幼儿都在安全有序中完成体验。\n【年龄与分层支架】${ageProfile.lessonFocusNote}${hasAggression ? '\n【安全约定前置】活动前用 30 秒看“手放自己腿上 / 要玩指一指”2 张大图卡，明确不动手推人的规则边界。' : ''}`,
      scaffolds: [ageProfile.instructionStepText, '口头表达与动作/指认表达同等肯定'],
      ruralMaterials: '用废旧快递硬纸壳剪出 A5 大图卡，黑笔加红黄涂色手绘规则图示，零采购费。',
      emergencyTip: hasAggression
        ? '开课前先给易冲动幼儿1份专属“手部安全小道具”（如捏捏软布球），双手有事做就不易推碰旁人。'
        : '若幼儿暂不愿开口，老师微笑示范指认动作并多等 3 秒。'
    },
    {
      title: '2. 导入与操作环节（保留原骨架 + 特需防护）',
      original: excerpts.process,
      optimized: [
        ageStepGuidance,
        hasLoudSound && '【降噪与轻音替代】先用丝巾无声示范节拍，再轻拍手或轻摇沙锤，暂停响亮的铃鼓敲打。孩子可在座位上挥丝巾、跟同伴做动作或先旁听，不要求公开登台。',
        hasWriting && '【精细动作】用粗笔在大格纸上轻画短线，先用手指描画，手累就停。',
        hasSmallParts && '【防误吞材料替换】把小塑料纽扣换成大号触觉板或大瓶盖（≥4cm）。',
        !hasSmallParts && !hasLoudSound && !hasWriting && '保留原有玩法，把道具加大加粗便于抓握，动作慢的孩子可先完成基础步骤。',
        aggressionMaterialsNote
      ].filter(Boolean).join('\n'),
      scaffolds: [
        `集中听讲 ≤${ageProfile.maxListenMinutes} 分钟`,
        hasAggression ? '一人一份材料隔离防争抢' : '同伴小帮手自然示范'
      ],
      ruralMaterials: hasLoudSound ? '干净丝巾、软布条、密封轻音沙锤。' : hasWriting ? '粗笔、大格纸。' : hasSmallParts
        ? `可用《${moldMeta.name}》或直径≥4cm 的大瓶盖/大纸杯应急替代。`
        : '用旧布条、大塑料瓶、硬纸板或玩教具小工坊配套的《' + moldMeta.name + '》做大握柄道具。',
      emergencyTip: hasAggression
        ? '发现眼神紧盯同伴、握拳要抢推时，立刻上前温和隔开半步，递上“轮流玩”卡片或带到安静软垫捏软垫宣泄 30 秒，绝不当众大声训斥。'
        : '若出现坐不住离座，轻声请他做“发道具小助手”，动一动再回到座位。'
    },
    {
      title: '3. 规则过渡与结束评价（温和安抚收尾）',
      original: excerpts.ending,
      optimized: '用手势倒计时，提前 1 分钟预告收拾。' + (hasLoudSound ? '允许幼儿在原位挥丝巾回应，肯定每种参与方式。' : '肯定仔细尝试和主动分享。'),
      scaffolds: ['提前 1–2 分钟过渡预告', '教室角落常备 1㎡ 软垫冷静角'],
      ruralMaterials: '矿泉水瓶装少量绿豆做柔和沙锤；旧棉垫加手绘情绪小卡布置冷静角。',
      emergencyTip: hasAggression
        ? '结束收拾若因舍不得玩具发脾气，让他当“最后收好道具的小班长”，用任务感顺势平复情绪。'
        : hasLoudSound
          ? '幼儿觉得声音太响时，先停下敲击并降低音量，允许他在座位上挥丝巾或看图参与。'
          : '活动切换前先用图片或手势预告，给幼儿一点准备时间。'
    }
  ];

  const baseScores = {
    goalLayering: hasLongSit ? 2.4 : 3.2,
    multiSensory: hasSmallParts ? 2.2 : 2.9,
    environmentInclusion: hasAggression || hasLoudSound ? 2.1 : 3.1,
    peerSupport: hasAggression ? 2.2 : /合作|同伴|分组/.test(cleanedText) ? 3.5 : 2.5,
    ruralFeasibility: 4.1
  };
  const clamp = (n: number) => Math.max(1.5, Math.min(4.8, Number((n + ageProfile.radarBias).toFixed(1))));

  const structuredSummary = buildLessonStructuredSummary({
    ageGroup: input.ageGroup, strengths, weaknesses, optimizedSections, specialNeedsNote: needsStr
  });

  const prepChecklist: LessonOutput['prepChecklist'] = [
    {
      id: 'prep-1',
      text: hasAggression
        ? '用小纸盘或塑料碗分好“一人一份”操作材料，课前摆好安全座位间距'
        : `用硬纸箱画 2 张 A5 大步骤图卡，缩短集中听讲到 ${ageProfile.maxListenMinutes} 分钟内`,
      done: false
    },
    {
      id: 'prep-2',
      text: hasSmallParts
        ? `把小塑料纽扣/豆粒换成直径 ≥4cm 大瓶盖或《${moldMeta.name}》防吞材料`
        : `备好农村随手操作物（如大瓶盖、软布条或《${moldMeta.name}》）方便直接抓握`,
      done: false
    },
    {
      id: 'prep-3',
      text: hasLoudSound ? '备好丝巾与轻音沙锤，预留远离声源的座位' : '在教室一角铺好软垫，留出安静休息区',
      done: false
    }
  ];

  const rawOutput: LessonOutput = {
    module: 'lesson-optimizer',
    modeUsed: 'offline',
    fallbackReason,
    lessonTitle: input.title || '乡村普惠园融合优化教案',
    ageGroup: input.ageGroup,
    specialNeedsNote: needsStr || undefined,
    strengths,
    weaknesses,
    radarScores: {
      goalLayering: clamp(baseScores.goalLayering),
      multiSensory: clamp(baseScores.multiSensory),
      environmentInclusion: clamp(baseScores.environmentInclusion),
      peerSupport: clamp(baseScores.peerSupport),
      ruralFeasibility: baseScores.ruralFeasibility
    },
    optimizedSections,
    prepChecklist,
    suggestedToyBrief: {
      moldId: targetMold,
      goal: `配合${ageProfile.classLabel}《${input.title || '本节教案'}》，定制防误吞“${moldMeta.name}”支持融合教学`,
      targetDomains: inferredDomains,
      ageGroup: input.ageGroup,
      constraints: '独立部件≥35mm防吞咽、PLA环保低成本、适配乡村普惠园课堂'
    },
    ragCitations: citations,
    ethicsLog: [],
    disclaimer: '',
    structuredSummary
  };

  return {
    facts,
    citations,
    output: enforceLessonEthics(rawOutput)
  };
}

export function runObservationOffline(
  input: ObservationInput,
  customKnowledge: KnowledgeEntry[] = [],
  fallbackReason?: string
): {
  facts: string[];
  citations: KnowledgeEntry[];
  output: ObservationOutput;
} {
  const cleanedText = input.rawText.trim();
  const ageProfile = AGE_PROFILES[input.ageGroup] ?? AGE_PROFILES['4-5'];
  const sceneCategory = getSceneCategory(input.playZone, cleanedText);
  const observationMethod = detectObservationMethod(cleanedText);
  const domains = inferDomainsFromObservation(cleanedText, input.selectedTags);
  const citations = retrieveKnowledge({
    text: `${cleanedText} ${input.selectedTags.join(' ')} ${input.playZone}`,
    ageGroup: input.ageGroup,
    domains,
    customEntries: customKnowledge,
    topK: 5
  });

  if (cleanedText.length < 15 && input.selectedTags.length === 0) {
    const askOutput: ObservationOutput = {
      module: 'observation-tracker',
      modeUsed: 'offline',
      fallbackReason,
      needsMoreInfo: {
        prompt: '观察记录还不够具体，为了帮您判断准确、不乱猜测，麻烦再补充 2 句日常画面：',
        questions: [
          '1. 在刚刚的【入园/进餐/午睡/游戏】场景里，孩子具体做了什么动作、眼神和表情是什么样的？',
          '2. 老师叫他或同伴靠近时，他是怎么反应的（比如躲开眼神、偶尔回应、站着不动、哭闹还是推人）？'
        ]
      },
      childAlias: input.childAlias.trim() || '该幼儿',
      ageGroup: input.ageGroup,
      playZone: input.playZone,
      sceneCategory,
      observationMethod,
      gentleSupportLevel: '可以继续观察',
      objectiveFacts: [],
      partenStage: { stageName: '待补充观察画面', explanation: '' },
      childStrengths: [],
      radarScores: { language: 3, social: 3, emotion: 3, cognition: 3, sensory: 3 },
      domainEvidence: { language: '', social: '', emotion: '', cognition: '', sensory: '' },
      supportTier: 1,
      tierLabel: '信息待补充',
      stateAndStageSummary: '',
      iepPlan: {
        arrivalTransition: '',
        groupActivity: '',
        zonePlay: '',
        peerSupport: '',
        dailyCare: ''
      },
      parentScript: '',
      referralNotice: '',
      suggestedToyBrief: {
        moldId: 'emotion_wheel',
        goal: '待补充观察详情后定制玩教具',
        targetDomains: domains,
        ageGroup: input.ageGroup,
        constraints: '防误吞≥35mm'
      },
      ragCitations: citations,
      ethicsLog: [],
      disclaimer: ''
    };
    return {
      facts: ['观察内容过短，已温和请老师补充 2 个具体画面'],
      citations,
      output: enforceObservationEthics(askOutput)
    };
  }

  // Stage 1: sanitize diagnostic induction words out of objective facts & filter out subjective anxiety/guess sentences
  const { logs: preLogs } = sanitizeTextAndLog(cleanedText);
  const rawSentences = cleanedText
    .split(/[。！？\r\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 4);

  const diagnosticOrSubjectiveRe =
    /自闭症|孤独症|多动症|ADHD|阿斯伯格|智障|智力障碍|脑瘫|抑郁症|感统失调|发育迟缓症|好焦虑|不知道怎么教|是不是有|偷偷问|确诊|疑似/;

  const cleanObjectiveSentences = rawSentences.filter((s) => !diagnosticOrSubjectiveRe.test(s));

  const objectiveFacts =
    cleanObjectiveSentences.length > 0
      ? cleanObjectiveSentences.slice(0, 4).map((s) => `【${input.playZone}客观记录】${s}`)
      : input.selectedTags.length > 0
        ? [`【${input.playZone}客观观察】幼儿表现出：${input.selectedTags.join('、')}`]
        : [`【${input.playZone}客观记录】已关注幼儿在${input.playZone}中的日常回应、目光接触与情绪状态`];

  const allSignals = `${cleanedText} ${input.selectedTags.join(' ')}`;
  const alias = input.childAlias.trim() || '该幼儿';

  // Differentiated Daily vs Play behavioral analysis
  const hasEyeAvoidance = /不敢直视|不直视|不看人|回避眼神|眼神躲|低着头|很少抬头|看都不看/.test(allSignals);
  const hasRareResponse = /偶尔回应|很少回应|叫(?:他|她)?名字.*(?:不|没)|呼名|不答应|不理/.test(allSignals);
  const hasStandingStill = /站在那|站着不动|发呆|旁观|不动|不参与/.test(allSignals);
  const hasMealIssue = /挑食|拒食|不吃|含饭|吐出来|勺子|进餐|吃饭/.test(allSignals);
  const hasNapIssue = /午睡|不睡|睡觉|失眠|被子|哭闹.*睡/.test(allSignals);
  const hasAggression = aggressionPattern.test(allSignals);
  const hasWriting = writingPattern.test(allSignals);
  const hasSoundSensitivity = soundPattern.test(allSignals);
  const hasWritingPressure = /逼|催|强迫|要求|必须|每天.*写/.test(cleanedText);

  let partenStage = {
    stageName:
      sceneCategory === 'daily'
        ? `${input.playZone}适应与日常回应观察期`
        : '平行游戏阶段（同处一区各自操作）',
    explanation:
      sceneCategory === 'daily'
        ? `在${ageProfile.classLabel}的一日生活${input.playZone}环节里，重点观察孩子的目光接触、环境安全感与常规跟随节奏，不需要拿游戏标准去硬套。`
        : `${ageProfile.classLabel}幼儿能停留在区域内操作自己喜欢的材料；${ageProfile.socialExpectation}。`
  };

  if (sceneCategory === 'daily') {
    if (hasEyeAvoidance || hasRareResponse) {
      partenStage = {
        stageName: `${input.playZone}目光联结与社交回应支持期`,
        explanation: `在${input.playZone}等日常互动中，孩子出现回避眼神直视或呼名仅偶尔回应的信号——这类细微线索往往比游戏时更容易被看见，建议不强迫仰头对视，而是蹲下到同高视线用微笑、轻拍肩膀或视觉卡建立安全回应。`
      };
    } else if (hasMealIssue) {
      partenStage = {
        stageName: '进餐感官接纳与自主进食适应期',
        explanation:
          '部分特需或触觉/味觉较敏感的幼儿对食物气味、质地及集体餐桌噪音很敏感，先允许小份尝试和自主使用加粗防滑勺，比催促吃光更有效。'
      };
    } else if (hasNapIssue) {
      partenStage = {
        stageName: '午睡情绪过渡与感官安抚适应期',
        explanation:
          '午睡脱衣与暗环境切换容易让规则/触觉敏感幼儿产生不安全感，提前出示午睡图片预告、固定小床位置与安抚巾可显著缓解。'
      };
    } else if (hasStandingStill) {
      partenStage = {
        stageName: '集体氛围观察与安全缓冲期',
        explanation:
          '孩子“站着不动”并不代表不想参加，往往是在悄悄观察熟悉环境或不知如何迈出第一步，给一个明确的小道具或小帮手任务就能温和带着融入。'
      };
    }
  } else {
    if (/独自|一个人|角落/.test(allSignals) && !/一起|分工|合作/.test(allSignals)) {
      partenStage = {
        stageName: '独自游戏阶段（沉浸个人操作）',
        explanation: `在${ageProfile.classLabel}中，孩子目前专注沉浸在自己的材料排列中。应尊重其秩序感，先建立师幼安全联结再引入 1 名温和搭档平行共玩。`
      };
    } else if (hasStandingStill || /看|旁边|观望/.test(allSignals)) {
      partenStage = {
        stageName: '旁观向平行游戏过渡阶段',
        explanation:
          '孩子站在一旁观望说明心里有兴趣但不知道怎么开口加入，可以通过赋予“发小积木/拿卡片”的具体小职务帮助他自然入局。'
      };
    }
  }

  // Strengths
  const childStrengths: string[] = [];
  if (/15分钟|很久|整齐|排列|拼图|专注|安静/.test(allSignals)) {
    childStrengths.push('具备良好的专注耐力与秩序感，对感兴趣的事物能安静投入较长时间。');
  }
  if (/偶尔会回应|唱歌|笑|晃身体|图画书|点头/.test(allSignals)) {
    childStrengths.push('在温和低压力的一对一情境下愿意给出回应，具备与老师建立信任联结的基础。');
  }
  if (childStrengths.length === 0) {
    childStrengths.push('在日常场景中发出的行为信号清晰明确，便于老师用可视化提示精准回应他的需求。');
  }
  childStrengths.push(`作为${ageProfile.classLabel}幼儿，孩子对身边熟悉的老师和固定作息规律最容易产生安全感。`);

  // Domain scoring (1-5, lower means higher support need) — clearly modulated by age band!
  const calcScore = (regex: RegExp, base = 3.9): number => {
    const matches = allSignals.match(regex);
    const hitPenalty = matches ? matches.length * 0.65 : 0;
    // Older classes (5-6) have stricter developmental expectations on the exact same difficulty
    const ageAdjusted = base + ageProfile.radarBias - hitPenalty;
    return Math.max(1.5, Math.min(4.8, Number(ageAdjusted.toFixed(1))));
  };

  const radarScores: Record<DomainKey, number> = {
    language: calcScore(/少开口|不说话|拉手|没有说|呼名|叫名字|词|不答应|偶尔回应/g, 3.8),
    social: calcScore(/独自|推了|推人|打人|抢|不看人|没有抬头|不敢直视|不直视|回避眼神|站着不动|不合群/g, 3.8),
    emotion: calcScore(/大哭|哭闹|尖叫|捂耳|扔|崩溃|推开|发脾气|急得|暴力|不睡/g, 3.9),
    cognition: calcScore(/坐不住|走神|反复排列|转轮子|混淆|不动/g, 4.0),
    sensory: calcScore(/捂耳|噪音|喇叭|平衡|摔|握笔用力|戳破纸|撕本|怕大声|抓握无力|捏不住|撕破|敏感|挑食|拒食|含饭/g, 3.9)
  };

  const highRiskHits = (frameworkData.highRiskKeywords as string[]).filter((k) =>
    allSignals.includes(k)
  );
  const lowDomainsCount = Object.values(radarScores).filter((v) => v <= 2.7).length;

  let supportTier: 1 | 2 | 3 = 1;
  if (
    highRiskHits.length >= 2 ||
    lowDomainsCount >= 3 ||
    /自闭症|孤独症|自伤|撞头/.test(allSignals) ||
    (hasEyeAvoidance && hasRareResponse)
  ) {
    supportTier = 3;
  } else if (lowDomainsCount >= 1 || highRiskHits.length === 1 || hasEyeAvoidance || hasAggression) {
    supportTier = 2;
  }

  const gentleSupportLevel: GentleSupportLevel =
    supportTier === 3
      ? '建议进一步观察或转介'
      : supportTier === 2
        ? '可以提供少量支持'
        : '可以继续观察';

  const tierLabels: Record<1 | 2 | 3, string> = {
    1: '可以继续观察 · 日常保教温和引导即可',
    2: '可以提供少量支持 · 班级日常小支架 + 视觉提示卡协助',
    3: '建议进一步观察或转介 · 园内贴身保护 + 温和建议家长做专业发展评估'
  };

  const weakestDomains = (Object.entries(radarScores) as Array<[DomainKey, number]>)
    .sort((a, b) => a[1] - b[1])
    .slice(0, 2)
    .map(([k]) => k);

  const domainNames: Record<DomainKey, string> = {
    language: '语言与沟通',
    social: '社交互动',
    emotion: '情绪与行为调节',
    cognition: '专注力与认知',
    sensory: '感觉统合与动作'
  };

  const stateAndStageSummary =
    sceneCategory === 'daily'
      ? `按【${ageProfile.classLabel}】日常发展参考看，${alias}在「${input.playZone}」处于「${partenStage.stageName}」，主要在${weakestDomains.map((d) => domainNames[d]).join('与')}方面需要关注（当前评估：${gentleSupportLevel}）。${ageProfile.languageExpectation}；现阶段重点通过蹲下平视、降低环境压力与图片提示建立安全回应。`
      : `按【${ageProfile.classLabel}】发展参考看，${alias}在「${input.playZone}」处于「${partenStage.stageName}」，优势聚焦明显，但在${weakestDomains.map((d) => domainNames[d]).join('与')}方面需要支架（当前评估：${gentleSupportLevel}）。${ageProfile.socialExpectation}。`;

  const domainEvidence: Record<DomainKey, string> = {
    language:
      radarScores.language <= 2.8
        ? `${ageProfile.classLabel}阶段呼名回应偏少或需求少用口语表达，建议配合实物/图片并多给 3 秒等待时间。`
        : `能理解符合${ageProfile.classLabel}节奏的日常短指令，熟悉环境中愿意回应。`,
    social:
      radarScores.social <= 2.8
        ? `${sceneCategory === 'daily' ? '日常打招呼或交往中容易回避目光直视、站着观望或用推挡代替沟通' : '游戏时偏爱独自操作或面对同伴拿取缺乏轮流方法'}，需要一对一安全搭桥。`
        : `${ageProfile.socialExpectation}，能在教师提醒下温和关注同伴。`,
    emotion:
      radarScores.emotion <= 2.8
        ? `面对活动切换、高噪音、午睡/排队过渡时情绪起伏较明显，需提前 2 分钟视觉预告。`
        : '日常情绪整体较稳定，偶有紧张时经老师轻拍安抚即可平复。',
    cognition:
      radarScores.cognition <= 2.8
        ? `在${ageProfile.maxListenMinutes}分钟以上的纯口头活动中容易走神，但在熟悉物品操作上有内在秩序感。`
        : `在具体事物观察和日常流程记忆上符合${ageProfile.classLabel}基本节奏。`,
    sensory:
      radarScores.sensory <= 2.8
        ? `存在感官/口味敏感、精细抓握偏弱或对环境声响敏感，需调整道具大小与降低刺激强度。`
        : '感官耐受度与生活动作协调基本平稳。'
  };

  const targetMold = chooseMoldByContext(`${input.playZone} ${allSignals}`, weakestDomains);
  const moldMeta = MOLD_CATALOG.find((m) => m.moldId === targetMold) ?? MOLD_CATALOG[0];

  // Truly age-differentiated & scene-differentiated IEP 5 steps
  const arrivalAction =
    input.playZone === '入园问好' || hasEyeAvoidance
      ? `早上入园时，老师主动蹲到与${alias}视线齐平的高度、保持半步舒适距离微笑打招呼，不强迫“看着老师眼睛说话”；递上贴有他喜欢的图案签到卡或《情绪沟通卡座》，让孩子点一点卡就能顺利完成问好。`
      : `提前 2 分钟摇轻柔沙锤或出示《视觉日程滑块板》预告下一步流程（${ageProfile.instructionStepText}），固定放好他的小椅子标记建立安全感。`;

  const dailyCareAction =
    hasMealIssue
      ? `进餐时把陌生新菜与他平时肯吃的主食分格盛放、先给极少尝试量不逼咽；提供加粗防滑勺，座位安排在老师顺手照看且远离喧闹过道的位置。`
      : hasNapIssue
        ? `午睡前 10 分钟拉半窗帘降噪，用“脱外衣→盖小被”两张流程图片带他过渡，允许携带一条家里熟悉的干净小毛巾安抚入睡。`
        : `在教室角落布置 1㎡ 低刺激“安静垫/呼吸角”（放软枕与情绪卡座），遇广播吵闹或情绪紧绷前兆时随时进去歇 1 分钟。`;

  const iepPlan = {
    arrivalTransition: arrivalAction,
    groupActivity: `在${ageProfile.classLabel}集体活动中，集中讲解不超过 ${ageProfile.maxListenMinutes} 分钟；${ageProfile.languageExpectation}，座位尽量靠近老师斜前方。`,
    zonePlay:
      sceneCategory === 'daily'
        ? `在日常「${input.playZone}」及延伸过渡区中，把《${moldMeta.name}》作为随手沟通/流程提示工具，帮${alias}用手指卡片表达“我想/我不喜欢”，替代沉默发呆或突然哭闹。`
        : `在${input.playZone}投放《${moldMeta.name}》，明确 1 份材料归属边界；老师用轻声旁白陪伴（如“搭得好稳”），不强行拆散他的排列。`,
    peerSupport:
      input.ageGroup === '3-4'
        ? '小班重在平行共处：选 1 位安静温顺的小伙伴坐在旁边各自玩同类大积木，偶尔由老师帮着递接 1 次即可。'
        : input.ageGroup === '4-5'
          ? '中班重在 2 人轮流：选 1 位耐心同伴做搭档，用“我递给你→你说谢谢/指卡片”练 2 步轮流互动。'
          : '大班重在分工融入：请 1 位包容力强的组长邀请他担任“发卡片/摆材料员”，在简单分工中自然和小伙伴合作。',
    dailyCare: dailyCareAction
  };

  const scenePhrase = '今天在' + input.playZone + '时';
  let focus = '参与活动的节奏';
  let atSchool = '提前预告下一步，给孩子留出准备时间';
  let atHome = '开始前先说一声要做什么，让孩子自己选第一步。';
  if (hasWriting) {
    focus = '握笔时的用力和手部疲劳';
    atSchool = '换粗笔和大格纸，先用手指描线，握笔时轻轻画一笔就休息';
    atHome = hasWritingPressure || /写数字/.test(cleanedText)
      ? '先不催写数字，陪孩子用手指在桌上描一描，愿意试一笔就夸他。'
      : '把笔换粗一些，陪孩子轻轻画一小段，手累了就放下笔。';
  } else if (hasMealIssue) {
    focus = '孩子对食物口感的接受程度';
    atSchool = '把新菜和熟悉的主食分开放，先给一小份';
    atHome = '把新食物放在平时爱吃的菜旁边，闻闻、碰碰都可以，不催着吃完。';
  } else if (hasSoundSensitivity) {
    focus = '声音大小对参与的影响';
    atSchool = '降低音量，允许孩子离声源远一些，用动作参与';
    atHome = '先把音量调低，孩子捂耳就暂停，等他愿意了再继续。';
  } else if (hasEyeAvoidance || hasRareResponse) {
    focus = '叫名字后孩子需要多久才能回应';
    atSchool = '走近轻声叫一次名字，等几秒，点头或转身也算回应';
    atHome = '叫一次名字就等一等，孩子有回应就接着聊，不催他看着大人的眼睛。';
  } else if (hasAggression) {
    focus = '和同伴轮流时如何表达需要';
    atSchool = '先稳住现场，再示范说“我也想玩，能轮到我吗？”';
    atHome = '拿一件玩具轮流玩，陪孩子练习说“我也想试试”。';
  } else if (hasNapIssue) {
    focus = '午睡前的过渡';
    atSchool = '拉上半扇窗帘，提前提醒孩子准备午睡';
    atHome = '睡前把灯调暗，和孩子做熟悉的安静小游戏。';
  }
  if (hasWriting || hasSoundSensitivity) iepPlan.zonePlay = atSchool + '。';
  const ageAction = {
    '3-4': '小班孩子点头、指一指就可以，先陪他做一步。',
    '4-5': '中班可以让孩子在两个做法里选一个，再一起试。',
    '5-6': '大班可以请孩子说说哪一步最难，一起商量下次怎么做。'
  }[input.ageGroup];
  const parentScript = alias + '家长您好！' + scenePhrase + '，我特别留意了' + focus + '。在园里我们会' + atSchool + '。回家可以这样试试，' + atHome + ageAction;
  const grandparentScript = '阿公阿婆，今天' + alias + '在' + input.playZone + '时，咱们留意一下' + focus + '。在家' + atHome;

  const structuredSummary: StructuredSupportBlocks = {
    labels: ['孩子表现', '可能需要的支持', '班级可以先做的一件事', '家园沟通建议'],
    behavior: `${alias}（${ageProfile.classLabel}）在「${input.playZone}」表现出：${objectiveFacts.map((f) => f.replace(/^【[^】]+】/, '')).join('；')}。`,
    support: `综合评估：${gentleSupportLevel}。当前处于「${partenStage.stageName}」，重点需要在${weakestDomains.map((d) => domainNames[d]).join('与')}上给予${ageProfile.classLabel}适龄低压力支架。`,
    firstAction:
      sceneCategory === 'daily'
        ? input.playZone === '入园问好' || hasEyeAvoidance
          ? `明早入园先蹲下到与${alias}眼神平齐、柔和微笑打招呼，用图片签到卡代替追问强迫对视。`
          : dailyCareAction
        : iepPlan.zonePlay,
    parentTip: parentScript
  };

  const checklistSteps: ObservationOutput['checklistSteps'] = [
    {
      id: 'chk-1',
      text: structuredSummary.firstAction.slice(0, 56),
      done: false
    },
    {
      id: 'chk-2',
      text: `准备《${moldMeta.name}》或废纸箱/大瓶盖替代卡片放在顺手位置`,
      done: false
    },
    {
      id: 'chk-3',
      text: '离园前挑 1 分钟用柔和家常话跟家长/阿公阿婆同步今天一个小进步',
      done: false
    }
  ];

  const rawOutput: ObservationOutput = {
    module: 'observation-tracker',
    modeUsed: 'offline',
    fallbackReason,
    childAlias: alias,
    ageGroup: input.ageGroup,
    playZone: input.playZone,
    sceneCategory,
    observationMethod,
    gentleSupportLevel,
    objectiveFacts,
    partenStage,
    childStrengths,
    radarScores,
    domainEvidence,
    supportTier,
    tierLabel: tierLabels[supportTier],
    stateAndStageSummary,
    iepPlan,
    parentScript,
    grandparentScript,
    referralNotice:
      supportTier === 3
        ? `观察到${alias}在${ageProfile.classLabel}出现较明显的目光回避、呼名少应或感官情绪紧绷信号。建议园内贴身温暖支持的同时，由园长与班主任在私密共情的氛围下沟通家长，温和建议前往当地妇幼保健院儿童保健科做一次常规发展发育筛查，早支持不焦虑。`
        : '',
    checklistSteps,
    suggestedToyBrief: {
      moldId: targetMold,
      goal: `针对${alias}（${ageProfile.classLabel}）在「${input.playZone}」的观察需求，定制“${moldMeta.name}”辅助日常支持`,
      targetDomains: weakestDomains,
      ageGroup: input.ageGroup,
      constraints: '防误吞≥35mm、边缘圆滑安全、PLA低成本'
    },
    ragCitations: citations,
    ethicsLog: preLogs,
    disclaimer: '',
    structuredSummary
  };

  return {
    facts: objectiveFacts,
    citations,
    output: enforceObservationEthics(rawOutput)
  };
}

export function runToy3DOffline(
  input: Toy3DInput,
  customKnowledge: KnowledgeEntry[] = [],
  bedSizeMm = 200,
  fallbackReason?: string
): {
  facts: string[];
  citations: KnowledgeEntry[];
  output: Toy3DOutput;
} {
  const combined = `${input.sourceTitle} ${input.designGoal} ${input.constraints}`;
  const moldId = chooseMoldByContext(combined, input.targetDomains, input.preferredMoldId);
  const catalogItem = MOLD_CATALOG.find((m) => m.moldId === moldId) ?? MOLD_CATALOG[0];

  const params = getDefaultMoldParams(moldId);
  if (input.ageGroup === '3-4') {
    params.featureSizeMm = Math.max(params.featureSizeMm, 42);
    params.thicknessMm = Math.max(params.thicknessMm, 9);
  } else if (input.ageGroup === '5-6') {
    params.featureCount = Math.min(6, Math.max(params.featureCount, 4));
  }

  const citations = retrieveKnowledge({
    text: `${combined} 玩教具 低成本 材料 安全`,
    ageGroup: input.ageGroup,
    domains: input.targetDomains,
    customEntries: customKnowledge,
    topK: 4
  });

  const cadResult = generateToyCAD(moldId, params, bedSizeMm);
  const { sanitized: cleanValue, logs: l1 } = sanitizeTextAndLog(catalogItem.educationalValue);
  const { sanitized: cleanGoal } = sanitizeTextAndLog(input.designGoal);

  const facts = [
    `需求来源：${input.sourceModule === 'lesson-optimizer' ? '教师教案直接推导' : input.sourceModule === 'observation-tracker' ? '幼儿日常/游戏观察定制' : '玩教具小工坊定制'}（《${input.sourceTitle}》）`,
    `选定模具：${catalogItem.name}（适配 ${AGE_PROFILES[input.ageGroup]?.classLabel ?? input.ageGroup}）`,
    `已完成 GB 6675.2 防吞咽安全校验：${cadResult.safety.passed ? '通过' : '发现超限'}（PLA 成本约 ¥${cadResult.costEstimate.materialCostYuan}）`
  ];

  return {
    facts,
    citations,
    output: {
      module: 'toy-3d-studio',
      modeUsed: 'offline',
      fallbackReason,
      moldId,
      toyName: catalogItem.name,
      ageGroup: input.ageGroup,
      sourceContext: `${input.sourceTitle} — ${cleanGoal}`,
      educationalValue: cleanValue,
      inclusivePlaySteps: catalogItem.inclusivePlaySteps,
      ruralAdaptationTips: catalogItem.ruralAdaptationTips,
      recommendedParams: cadResult.params,
      cadResult,
      ragCitations: citations,
      ethicsLog: l1,
      disclaimer:
        '【3D 玩教具安全提示】导出标准 .STL 图纸与打印说明单后，发给学校机房或打印店线下制作即可（暂不硬件直连打印机）。打印完成后请用细砂纸轻磨边角毛刺，确认光滑无尖锐再投入班级。'
    }
  };
}
