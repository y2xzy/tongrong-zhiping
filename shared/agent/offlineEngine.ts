import frameworkData from '../data/assessment_framework.json';
import { generateToyCAD, getDefaultMoldParams, MOLD_CATALOG } from '../cad';
import { enforceLessonEthics, enforceObservationEthics, sanitizeTextAndLog } from '../ethics/guardrail';
import { retrieveKnowledge } from '../rag/retriever';
import type {
  AgeGroup,
  DomainKey,
  KnowledgeEntry,
  LessonInput,
  LessonOutput,
  MoldId,
  ObservationInput,
  ObservationOutput,
  Toy3DInput,
  Toy3DOutput
} from '../types';

export function inferDomainsFromObservation(text: string, tags: string[]): DomainKey[] {
  const combined = `${text} ${tags.join(' ')}`;
  const domains: DomainKey[] = [];
  if (/说话|开口|语言|词汇|指认|叫名字|指令|表达|少言/.test(combined)) domains.push('language');
  if (/同伴|推人|推了|抢|独自|不合群|合作|轮流|眼神|看人/.test(combined)) domains.push('social');
  if (/哭|尖叫|脾气|情绪|崩溃|焦虑|捂耳|扔|过渡|排队/.test(combined)) domains.push('emotion');
  if (/坐不住|走神|排列|轮子|积木|颜色|形状|分类|专注/.test(combined)) domains.push('cognition');
  if (/平衡|摔|抓握|捏|精细|撕纸|感统|声音|触觉|跑步/.test(combined)) domains.push('sensory');
  return domains.length > 0 ? domains : ['social', 'emotion', 'language'];
}

export function inferDomainsFromLesson(text: string, needsFocus: string[]): DomainKey[] {
  const combined = `${text} ${needsFocus.join(' ')}`;
  const domains: DomainKey[] = [];
  if (/说|表达|回答|语言|讲述/.test(combined)) domains.push('language');
  if (/合作|排队|分组|同伴|社交|冲突/.test(combined)) domains.push('social');
  if (/情绪|安静|哭|敏感|哨声|紧张/.test(combined)) domains.push('emotion');
  if (/颜色|形状|科学|分类|坐不住|专注/.test(combined)) domains.push('cognition');
  if (/纽扣|抓握|跳|体育|平衡|触觉|精细|手工/.test(combined)) domains.push('sensory');
  return domains.length > 0 ? domains : ['cognition', 'sensory', 'language'];
}

export function chooseMoldByContext(text: string, domains: DomainKey[], preferred?: MoldId): MoldId {
  if (preferred) return preferred;
  const t = text.toLowerCase();
  if (/日程|过渡|排队|换活动|广播|流程|崩溃/.test(t)) return 'visual_schedule';
  if (/情绪|说不出口|沟通|卡|推人|哭闹|交流/.test(t)) return 'emotion_wheel';
  if (/插|抓握|精细|捏|萝卜|撕纸|手部/.test(t)) return 'adaptive_pegboard';
  if (/形状|几何|拼图|嵌/.test(t)) return 'shape_sorter';
  if (/颜色|纽扣|触觉|感官|摸|科学/.test(t)) return 'tactile_board';

  if (domains.includes('emotion') && domains.includes('language')) return 'emotion_wheel';
  if (domains.includes('sensory')) return 'tactile_board';
  if (domains.includes('cognition')) return 'shape_sorter';
  return 'tactile_board';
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
  const inferredDomains = inferDomainsFromLesson(`${input.title} ${cleanedText}`, input.needsFocus);
  const citations = retrieveKnowledge({
    text: `${input.title} ${cleanedText} ${input.needsFocus.join(' ')}`,
    ageGroup: input.ageGroup,
    domains: inferredDomains,
    customEntries: customKnowledge,
    topK: 5
  });

  if (cleanedText.length < 25) {
    const emptyOutput: LessonOutput = {
      module: 'lesson-optimizer',
      modeUsed: 'offline',
      fallbackReason,
      needsMoreInfo: {
        prompt: '原教案内容过短（不足 25 字），为避免脱离课堂实际空泛改写，请补充以下 2 项教案关键信息：',
        questions: [
          '1. 这节课的活动目标和准备给幼儿操作的材料是什么？',
          '2. 集体导入、小组操作和结束环节分别打算怎么组织？'
        ]
      },
      lessonTitle: input.title || '未命名教案',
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
        goal: '待补充教案详情后自动匹配教具方案',
        targetDomains: inferredDomains,
        ageGroup: input.ageGroup,
        constraints: '防误吞≥35mm、PLA低成本'
      },
      ragCitations: citations,
      ethicsLog: [],
      disclaimer: ''
    };
    return {
      facts: ['教案文本过短，触发引导追问'],
      citations,
      output: enforceLessonEthics(emptyOutput)
    };
  }

  const lines = cleanedText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const hasSmallParts = /纽扣|豆子|珠子|小块|细小/.test(cleanedText);
  const hasLongSit = /10分钟|15分钟|坐好|不许乱动|安静坐/.test(cleanedText);
  const hasLoudSound = /哨声|大声|冠军|最快|大声回答/.test(cleanedText);
  const hasStrictTime = /20秒|重排|队尾|必须/.test(cleanedText);

  const facts = [
    `识别教案主题：《${input.title || '幼儿园集体教学活动'}》（适用 ${input.ageGroup} 岁）`,
    `提取文本共 ${lines.length} 个自然段，重点关注需求：${input.needsFocus.join('、') || '通用班级融合支持'}`,
    hasSmallParts ? '发现细小操作材料风险（纽扣/珠粒类），需替换防误吞教具' : '已排查材料安全性与多感官表征通道',
    hasLongSit || hasLoudSound ? '发现集体静坐要求或高噪音/公开竞速压力环节' : '已识别活动流程节奏与同伴交互结构'
  ];

  const strengths: string[] = [
    '活动主题贴近乡村幼儿日常生活经验，目标聚焦清晰、环节衔接自然流畅。',
    /操作|游戏|拔|积木|色卡/.test(cleanedText)
      ? '设置了具体操作或游戏体验环节，具备良好的实物教学基础，非常适合改造成多感官融合活动。'
      : '教学流程主线完整，只需微调支架即可兼容班内特殊需要儿童，无需推翻重来。'
  ];

  const weaknesses: LessonOutput['weaknesses'] = [];
  if (hasLongSit || /问答|回答|说出/.test(cleanedText)) {
    weaknesses.push({
      section: '活动目标与导入环节',
      risk: '要求“安静坐好10分钟”或“全班大声口头回答”单一通道输出，语言表达慢或注意力易分散的幼儿容易听不懂、坐不住而提前掉队。',
      affectedNeeds: ['语言表达较慢/少开口', '注意力易分散/坐不住']
    });
  }
  if (hasSmallParts || /剪|撕|跳/.test(cleanedText)) {
    weaknesses.push({
      section: '材料准备与操作环节',
      risk: hasSmallParts
        ? '小纽扣/细小零件不仅让手指抓握弱的幼儿频繁受挫，对习惯放嘴里探索的低龄或特殊需要幼儿更存在误吞安全隐患。'
        : '操作道具与动作难度未做分层（如统一高障跳跃或细小撕贴），动作发展偏慢幼儿易反复失败。',
      affectedNeeds: ['手部精细抓握或大动作较弱']
    });
  }
  if (hasLoudSound || hasStrictTime) {
    weaknesses.push({
      section: '规则节奏与结束评价',
      risk: '突然大声吹哨或公开淘汰重排/唯“最快冠军”评价，易诱发声音敏感幼儿捂耳哭闹，并打击社交退缩幼儿参与信心。',
      affectedNeeds: ['声音或触觉感官敏感', '社交互动退缩/易冲突']
    });
  }
  if (weaknesses.length === 0) {
    weaknesses.push({
      section: '课堂视觉支架与同伴互助',
      risk: '原教案偏重教师口头指令，缺少“视觉步骤提示卡”和“同伴游戏小帮手”设计，部分需要多通道提示的幼儿可能跟不上切换节奏。',
      affectedNeeds: input.needsFocus.length > 0 ? input.needsFocus : ['通用班级融合需要']
    });
  }

  const optimizedSections: LessonOutput['optimizedSections'] = [
    {
      title: '1. 活动目标（分层融合改造）',
      original: lines.slice(0, 3).join('\n') || '原定单一集体教学目标',
      optimized: `【全班共同目标】在游戏操作中参与“${input.title || '本节活动'}”，感受合作乐趣。\n【融合分层支架（ELOs）】允许语言表达较慢的幼儿通过指认大图卡、举起实物或完成1次同伴递接来展示理解，不强制当众大声复述。`,
      scaffolds: ['目标双轨制：口头表达与动作/指认表达同等认可', '提前告知今日2个核心步骤图卡'],
      ruralMaterials: '用废旧快递硬纸盒剪出 A5 大色卡/流程卡，水彩笔手绘即可，零额外花费。',
      emergencyTip: '若幼儿暂不愿开口，教师微笑点头示范指认动作，给予3秒等待时间。'
    },
    {
      title: '2. 活动导入与操作材料（多感官与安全调整）',
      original: lines.slice(3, 6).join('\n') || '原定统一讲授与常规材料准备',
      optimized: hasSmallParts
        ? '【讲解瘦身】将集中讲解缩至 3 分钟以内，每讲 1 句话同步出示大实物与手势。\n【防误吞材料升级】用“3D打印多纹理触觉配对板（≥40mm大模块）”或大号彩色积木替代小塑料纽扣，做到手眼触觉同步感知。'
        : '【讲解瘦身】采用“2分钟短口令+实物示范”，为好动幼儿安排靠近教师且背对门窗干扰的安心座位。\n【操作降门槛】为精细/大动作较弱幼儿提供加粗握柄道具或低矮跨步垫，两人一组开展同伴互助（Peer Buddy）。',
      scaffolds: ['缩短单次静坐至 3-5 分钟', '同伴小帮手（Peer Buddy）自然示范', '低成本视觉提示卡'],
      ruralMaterials: hasSmallParts
        ? '推荐使用本平台模块三生成的《多纹理触觉感知配对板》（PLA成本约¥6.8），临时可用大纸杯/瓶盖（直径≥4cm）应急替代。'
        : '用旧布条、塑料大瓶或模块三生成的《大握柄精细插柱盘/视觉日程板》替代精细小道具。',
      emergencyTip: '若出现烦躁离座，教师轻手势邀请担任“材料发放小管家”，合法动起来后再回位。'
    },
    {
      title: '3. 规则节奏与结束评价（去竞速与温和安抚）',
      original: lines.slice(6).join('\n') || '原定统一竞速与口头评比结束环节',
      optimized:
        '【温和信号】用轻柔摇铃或举手视觉倒计时（3-2-1）替代刺耳口哨，提前预告切换。\n【包容评价】取消“淘汰排最后/唯一最快冠军”，改为肯定“仔细观察奖、乐意帮伙伴奖、坚持尝试奖”，让每位孩子都能带着成功感结束。',
      scaffolds: ['摇铃+手势过渡预告（提前2分钟）', '教室一角预留软垫呼吸角'],
      ruralMaterials: '用两个装豆子的小矿泉水瓶自制温和沙锤替代刺耳口哨。',
      emergencyTip: '遇到声音敏感幼儿捂耳哭闹时，先带离高分贝区到安静角抱一抱，递上情绪卡片确认“太吵了，我们休息1分钟”。'
    }
  ];

  const targetMold = chooseMoldByContext(`${input.title} ${cleanedText}`, inferredDomains);
  const moldMeta = MOLD_CATALOG.find((m) => m.moldId === targetMold) ?? MOLD_CATALOG[0];

  const rawOutput: LessonOutput = {
    module: 'lesson-optimizer',
    modeUsed: 'offline',
    fallbackReason,
    lessonTitle: input.title || '乡村普惠园融合优化教案',
    ageGroup: input.ageGroup,
    strengths,
    weaknesses,
    radarScores: {
      goalLayering: hasLongSit ? 2.4 : 3.2,
      multiSensory: hasSmallParts ? 2.2 : 2.9,
      environmentInclusion: hasLoudSound ? 2.1 : 3.1,
      peerSupport: /合作|同伴|分组/.test(cleanedText) ? 3.5 : 2.3,
      ruralFeasibility: 4.1
    },
    optimizedSections,
    suggestedToyBrief: {
      moldId: targetMold,
      goal: `配合《${input.title || '本节教案'}》优化需求，定制防误吞低成本“${moldMeta.name}”替代高风险或单一通道材料`,
      targetDomains: inferredDomains,
      ageGroup: input.ageGroup,
      constraints: '独立部件≥35mm防吞咽、PLA环保材料低成本、适配乡村普惠园课堂'
    },
    ragCitations: citations,
    ethicsLog: [],
    disclaimer: ''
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
        prompt: '观察记录过短且未选择行为标签，为保证客观评估不瞎编，请补充 2 个具体画面细节：',
        questions: [
          '1. 在刚刚的游戏中，孩子具体做了什么动作或说了什么话（持续大约几分钟）？',
          '2. 遇到同伴或老师互动时，他是怎么回应的（有没有躲开、哭闹、推人或微笑配合）？'
        ]
      },
      childAlias: input.childAlias || '幼儿甲',
      ageGroup: input.ageGroup,
      playZone: input.playZone,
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
      facts: ['观察内容过短，触发引导追问'],
      citations,
      output: enforceObservationEthics(askOutput)
    };
  }

  // Stage 1: sanitize diagnostic induction words out of objective facts & filter out subjective anxiety/guess sentences
  const { sanitized: _cleanRaw, logs: preLogs } = sanitizeTextAndLog(cleanedText);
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
        ? [`【${input.playZone}客观行为观察】幼儿表现出：${input.selectedTags.join('、')}`]
        : [`【${input.playZone}客观记录】已关注幼儿在游戏中的行为表现与同伴互动状态`];

  const allSignals = `${cleanedText} ${input.selectedTags.join(' ')}`;

  // Parten stage inference
  let partenStage = {
    stageName: '平行游戏阶段（同处一区各自操作）',
    explanation:
      '幼儿能安静停留在游戏区域操作自己的材料，但尚未发展出稳定借还玩具与口语分工协作，适合通过“一人递、一人接”轻度搭档向上引导至联合游戏。'
  };
  if (/独自|一个人|角落/.test(allSignals) && !/一起|分工|合作/.test(allSignals)) {
    partenStage = {
      stageName: '独自游戏阶段（沉浸个人操作）',
      explanation:
        '幼儿目前专注沉浸于自己的物品排列或操作中，对周围同伴与呼名回应较少；应尊重其秩序感，先建立“师幼安全联结”再温和引入一名友好同伴平行共玩。'
    };
  } else if (/看|旁边|观望/.test(allSignals)) {
    partenStage = {
      stageName: '旁观向平行游戏过渡阶段',
      explanation:
        '幼儿对周围游戏有兴趣但缺乏加入方法，可以通过赋予“发小道具”的具体角色帮助其自然迈入游戏。'
    };
  }

  // Strengths (Learning Stories perspective)
  const childStrengths: string[] = [];
  if (/15分钟|很久|整齐|排列|拼图|专注/.test(allSignals)) {
    childStrengths.push('具备出色的局部专注力与视觉秩序感（能在喜欢的材料上持续投入较长时间）。');
  }
  if (/唱歌|笑|晃身体|图画书/.test(allSignals)) {
    childStrengths.push('在低压力、有音乐或视觉图文支撑的情境下表现出良好的愉悦感与接纳度。');
  }
  if (childStrengths.length === 0) {
    childStrengths.push('对具体可触摸的实物操作充满好奇，愿意留在班级环境中探索自己感兴趣的事物。');
  }
  childStrengths.push('行为信号非常清晰，方便教师通过视觉提示与具象教具快速建立沟通桥梁。');

  // Domain scoring (1-5, lower means higher support need)
  const calcScore = (regex: RegExp, base = 3.9): number => {
    const matches = allSignals.match(regex);
    if (!matches) return base;
    return Math.max(1.8, Number((base - matches.length * 0.65).toFixed(1)));
  };

  const radarScores: Record<DomainKey, number> = {
    language: calcScore(/少开口|不说话|拉手|没有说|呼名|叫名字|词|不答应/g, 3.8),
    social: calcScore(/独自|推了|推人|抢|不看人|没有抬头|不合群/g, 3.8),
    emotion: calcScore(/大哭|哭闹|尖叫|捂耳|扔|崩溃|推开|发脾气|急得/g, 3.9),
    cognition: calcScore(/坐不住|走神|反复排列|转轮子|混淆/g, 4.0),
    sensory: calcScore(/捂耳|噪音|喇叭|平衡|摔|抓握无力|捏不住|撕破|敏感/g, 3.9)
  };

  const highRiskHits = (frameworkData.highRiskKeywords as string[]).filter((k) =>
    allSignals.includes(k)
  );
  const lowDomainsCount = Object.values(radarScores).filter((v) => v <= 2.7).length;

  let supportTier: 1 | 2 | 3 = 1;
  if (highRiskHits.length >= 2 || lowDomainsCount >= 3 || /自闭症|孤独症|自伤|撞头/.test(allSignals)) {
    supportTier = 3;
  } else if (lowDomainsCount >= 1 || highRiskHits.length === 1) {
    supportTier = 2;
  }

  const tierLabels: Record<1 | 2 | 3, string> = {
    1: '一级 · 日常观察与常规积极引导',
    2: '二级 · 班级重点融合支持（实施因材施教 IEP + 教具辅助）',
    3: '三级 · 高风险重点关注（班级贴身支持 + 温和建议家长专业评估转介）'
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

  const alias = input.childAlias.trim() || '小宇';
  const stateAndStageSummary = `当前（${input.ageGroup} 岁）处于“${partenStage.stageName}”，整体发展呈现“优势聚焦明显、但在${weakestDomains.map((d) => domainNames[d]).join('与')}方面需要即时支架支持”的状态；现阶段应坚持“先稳定情绪与视觉安全感，再用低门槛道具搭桥互动”的因材施教策略。`;

  const domainEvidence: Record<DomainKey, string> = {
    language:
      radarScores.language <= 2.8
        ? '在需求表达与回应他人呼名时较少使用口语，冲突时易用动作替代语言。'
        : '能理解日常简短指令，在熟悉场景下有基本语言互动意愿。',
    social:
      radarScores.social <= 2.8
        ? '游戏时偏爱独自操作或平行共处，面对同伴拿取物品时缺乏轮流协商方法。'
        : '能在教师提醒下与同伴共处一区，开始出现眼神或动作关注。',
    emotion:
      radarScores.emotion <= 2.8
        ? '面对活动突然切换、高噪音或玩具被打扰时情绪波动大，需要提前预告与安静缓冲。'
        : '情绪整体较稳定，偶有受挫时经老师安抚可快速平复。',
    cognition:
      radarScores.cognition <= 2.8
        ? '在长时间纯口头集体课易走神，但对具体排列或感兴趣事物有一定探索动力。'
        : '在具体操作材料上具备良好的观察与排序能力，可顺势扩展认知广度。',
    sensory:
      radarScores.sensory <= 2.8
        ? '存在听觉/触觉敏感或手部精细抓握、平衡协调偏弱表现，需降噪与大握柄支持。'
        : '感官耐受度与大/小肌肉动作协调基本符合当前年龄段常见节奏。'
  };

  const targetMold = chooseMoldByContext(allSignals, weakestDomains);
  const moldMeta = MOLD_CATALOG.find((m) => m.moldId === targetMold) ?? MOLD_CATALOG[0];

  const iepPlan = {
    arrivalTransition:
      '提前2分钟摇温和沙锤或出示《视觉日程滑块板》预告“接下来要洗手/进区角”，避免突然打断引发情绪崩溃；把固定小椅子贴上孩子喜欢的专属标记。',
    groupActivity:
      '集体教学缩短纯听讲时间至 3–5 分钟，把幼儿座位安排在老师斜前方、远离门窗噪音源；允许用手势或指认图卡替代大声口头抢答。',
    zonePlay:
      `在${input.playZone}投放入选的《${moldMeta.name}》，并明确1份材料归属边界；老师先做“旁白式”轻声陪伴（如“小手放得好稳”），不强行拆散其原有排列。`,
    peerSupport:
      '挑选1名温和耐心的小伙伴做“游戏搭档”，练习“我递给你1块+手指‘一起玩’卡片”的2步微互动，成功即给温和击掌鼓励。',
    dailyCare:
      '在教室角落布置1㎡低刺激“安静垫/呼吸角”（放1个软枕与情绪卡座），遇广播噪音或冲突前兆时第一时间引导进去休息减压。'
  };

  const parentScript = `${alias}妈妈/爸爸您好！今天在${input.playZone}我特别注意到，${alias}其实非常细心专注，自己能安安静静投入很久，这是很棒的学习品质！不过咱们也观察到，当环境突然变吵或者有小伙伴想一起玩时，${alias}还不太知道怎么用话语表达“等一下/帮帮我”，一着急就容易哭或推手。这两周在园里我会用视觉提示卡和大握柄小教具帮他慢慢练习表达；您在家里陪玩时也可以先示范“我要玩/等一下”两个短词并多等他3秒钟，咱们家园一起帮${alias}更自信地融入小集体！`;

  const rawOutput: ObservationOutput = {
    module: 'observation-tracker',
    modeUsed: 'offline',
    fallbackReason,
    childAlias: alias,
    ageGroup: input.ageGroup,
    playZone: input.playZone,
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
    referralNotice:
      supportTier === 3
        ? '鉴于当前观察中出现多维度支持需求或呼名回应/感官情绪高频信号，建议在园所实施班级贴身融合保护的同时，由园长与家长温和沟通，建议赴当地妇幼保健院儿童保健科或正规儿童发育中心做一次专业发展筛查，做到早支持、不焦虑。'
        : '',
    suggestedToyBrief: {
      moldId: targetMold,
      goal: `针对${alias}当前${weakestDomains.map((d) => domainNames[d]).join('、')}偏弱特征，定制“${moldMeta.name}”巩固因材施教策略`,
      targetDomains: weakestDomains,
      ageGroup: input.ageGroup,
      constraints: '防误吞≥35mm、边缘圆滑安全、PLA低成本'
    },
    ragCitations: citations,
    ethicsLog: preLogs,
    disclaimer: ''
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
    // Slightly larger grip safety margin for youngest group
    params.featureSizeMm = Math.max(params.featureSizeMm, 40);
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
    `需求来源：${input.sourceModule === 'lesson-optimizer' ? '模块一教师教案直接推导' : input.sourceModule === 'observation-tracker' ? '模块二游戏观察薄弱维度定制' : '教师独立定制'}（《${input.sourceTitle}》）`,
    `自动选型模具：${catalogItem.name}（${moldId}），适用 ${input.ageGroup} 岁`,
    `已完成 GB 6675.2 防吞咽校验：${cadResult.safety.passed ? '通过' : '发现超限'}（预估 PLA 耗材 ${cadResult.costEstimate.weightGrams}g / ¥${cadResult.costEstimate.materialCostYuan}）`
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
      sourceContext: `${input.sourceTitle} — ${cleanGoal}`,
      educationalValue: cleanValue,
      inclusivePlaySteps: catalogItem.inclusivePlaySteps,
      ruralAdaptationTips: catalogItem.ruralAdaptationTips,
      recommendedParams: params,
      cadResult,
      ragCitations: citations,
      ethicsLog: l1,
      disclaimer:
        '【3D 工程与幼教安全提示】当前阶段直接导出标准 .STL 与 2D 工程三视图供线下 3D 打印机成型（暂不硬件直连打印机）。打印完成后请用砂纸轻磨边缘毛刺，并确认无松动脱落风险后投入班级使用。'
    }
  };
}
