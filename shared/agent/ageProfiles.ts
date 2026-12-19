import type { AgeGroup } from '../types';

export interface AgeProfile {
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

// 各年龄段的发展梯度参数：只提供“确定性参照”，不生成任何方案文案。
export const AGE_PROFILES: Record<AgeGroup, AgeProfile> = {
  '2-3': {
    classLabel: '托班（2–3岁）',
    ageText: '2–3 岁托班阶段（默认按 2–3 岁处理，可在班级设置中后续调整）',
    maxListenMinutes: 2,
    instructionStepText: '每次只给 1 个动作词配实物/手势示范（如“拿”“放”），成人先做一遍再邀请模仿',
    lessonFocusNote: '托班重在依恋安全感、生活照料衔接、感官探索与大件防吞咽保护，不要求排队等待、轮流规则或长时间静坐。',
    socialExpectation: '以自我中心和平行摆弄为主，同伴靠近需要成人看护，不期望主动分享或轮流',
    languageExpectation: '允许指认、点头、手势或 1–2 字单词回应，不强迫开口说短句',
    radarBias: 0.4,
    parentToneTip: '托班孩子才两岁多，先吃好睡好、有安全感最重要，回家多抱抱、多用短词慢慢说，不着急练规矩。'
  },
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

// 仅作为“风险特征识别”的确定性词表，不产出任何方案内容。
export const aggressionPattern =
  /推打|推人|推倒|推了(?:同伴|对方|小朋友)|推开同伴|推同伴|打人|打同伴|咬人|攻击|抢夺|抢玩具|抢材料|抢走|争抢|暴力倾向/;
export const soundPattern = /听觉敏感|怕大声|怕吵|捂耳|噪音|哨声|大声|铃鼓|敲打|上台|登台|声音敏感/;
export const writingPattern = /握笔|写数字|戳破纸|撕本|书写|拿笔/;