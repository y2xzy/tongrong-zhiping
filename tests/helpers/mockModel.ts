import { vi } from 'vitest';

export function completionPayload(content: string, status = 200): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

/** 把 fetch 替换为按顺序返回预设模型回复的假接口。 */
export function mockModelSequence(
  outputs: Array<Record<string, unknown> | string | Response>
): ReturnType<typeof vi.fn> {
  const queue = outputs.map((item) =>
    item instanceof Response ? item : completionPayload(typeof item === 'string' ? item : JSON.stringify(item))
  );
  const fetchMock = vi.fn(async () => {
    const next = queue.shift();
    if (!next) throw new Error('mock fetch queue exhausted');
    return next;
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

export function mockModelReply(payload: Record<string, unknown> | string | Response): ReturnType<typeof vi.fn> {
  return mockModelSequence([payload]);
}

export function lessonModelJson(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    lessonTitle: '小班科学：认识红色和黄色',
    strengths: ['目标聚焦颜色认知，贴近生活', '材料简单易得，乡村园可复制'],
    weaknesses: [
      {
        section: '活动过程',
        risk: '讲解 10 分钟超出小班注意力时长',
        affectedNeeds: ['注意力易分散']
      }
    ],
    radarScores: {
      goalLayering: 3,
      multiSensory: 2,
      environmentInclusion: 2,
      peerSupport: 2,
      ruralFeasibility: 4
    },
    optimizedSections: [
      {
        title: '一、导入',
        original: '讲解10分钟',
        optimized: '改成 2 分钟实物展示，一人一份大色卡，讲完立刻动手。',
        scaffolds: ['视觉步骤卡', '单步指令'],
        ruralMaterials: '旧纸箱剪成的大色卡',
        emergencyTip: '孩子捂耳时先降低音量，允许旁观 30 秒。'
      },
      {
        title: '二、操作',
        original: '按颜色分塑料小纽扣',
        optimized: '换成直径 ≥42mm 的大瓶盖，一人一小碗，先示范再分组。',
        scaffolds: ['同伴示范', '教师巡回'],
        ruralMaterials: '洗净的大矿泉水瓶盖',
        emergencyTip: '发现小颗粒立即收走。'
      }
    ],
    prepChecklist: [
      { id: 'prep-1', text: '把纸箱色卡和大瓶盖分装成一人一份' },
      { id: 'prep-2', text: '检查所有材料直径不小于 42 毫米' }
    ],
    suggestedToyBrief: {
      moldId: 'tactile_board',
      goal: '颜色配对触觉板',
      targetDomains: ['sensory', 'cognition'],
      ageGroup: '3-4',
      constraints: '独立部件≥35mm，PLA 低成本'
    },
    disclaimer: '本方案为教学建议，不替代医学诊断。',
    ...overrides
  };
}

export function observationModelJson(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    childAlias: '小宇',
    ageGroup: '4-5',
    playZone: '建构区',
    sceneCategory: 'play',
    observationMethod: '轶事记录结合日常观察',
    gentleSupportLevel: '可以提供少量支持',
    objectiveFacts: [
      '【同伴交往】小宇独自把积木排成一长排，持续 15 分钟',
      '【语言沟通】老师叫名字两次没有抬头'
    ],
    developmentInterpretation:
      '小宇能持续 15 分钟专注排列积木，说明他对顺序和空间排列有兴趣；叫名字未回应可能与当时专注操作有关，需要先靠近示范再观察回应。',
    supportNeeds: ['需要成人靠近并用简短动作示范引起注意', '需要保留一人份材料，降低同伴靠近时的紧张'],
    teacherResponse: '老师蹲下与他平视，指着积木说“该收啦”，并递给他收纳筐。',
    supportStrategies: [
      '先保留一人份积木，避免直接收走',
      '用两步视觉步骤卡提示“再搭一块—收进筐”',
      '安排一名温和同伴在旁边平行搭建，不强迫分享'
    ],
    expectedObservableChanges: [
      '老师靠近示范后 10 秒内能抬头或看向老师',
      '收玩具时能在步骤卡提示下把积木放进筐里'
    ],
    reviewAt: '3 天后建构区游戏时复盘，看是否能在提醒后抬头回应并配合收纳',
    supportEffectiveness: { status: '待复盘' },
    partenStage: {
      stageName: '独自游戏',
      explanation: '目前更愿意自己操作材料，同伴靠近时会先护住积木。'
    },
    childStrengths: ['能持续专注排列积木', '对颜色和顺序有自己的想法'],
    radarScores: { language: 2, social: 2, emotion: 3, cognition: 4, sensory: 3 },
    domainEvidence: {
      language: '叫名字两次未抬头',
      social: '独自游戏，同伴靠近会护住材料',
      emotion: '操作时情绪平稳',
      cognition: '能持续排列 15 分钟',
      sensory: '喜欢重复排列的触觉反馈'
    },
    supportTier: 2,
    tierLabel: '二级支持 · 班级内嵌支持',
    stateAndStageSummary: '小宇当前处在独自游戏阶段，先保护专注，再用同伴示范慢慢引入轮流。',
    iepPlan: {
      arrivalTransition: '入园时老师蹲下与孩子平视，用签到卡问好，允许点头回应。',
      groupActivity: '集体活动坐靠近老师的位置，给他一张步骤卡。',
      zonePlay: '建构区先保留他的一人份积木，再邀请一名同伴在旁边平行搭建。',
      peerSupport: '请一名温和的同伴做小老师，示范递积木和说“轮到你”。',
      dailyCare: '过渡环节提前 2 分钟预告，减少突然换活动带来的紧张。'
    },
    parentScript: '小宇妈妈您好，小宇今天在建构区专注搭了 15 分钟，特别棒，我们在班里会慢慢陪他练习和同伴轮流。',
    grandparentScript: '阿婆您好，小宇今天搭积木很专心，回家多夸夸他，让他慢慢来就好。',
    referralNotice: '',
    checklistSteps: [
      { id: 'chk-1', text: '明天入园先蹲下平视问好' },
      { id: 'chk-2', text: '建构区预留一人份积木' }
    ],
    suggestedToyBrief: {
      moldId: 'turn_token_tray',
      goal: '练习轮流等待的桌面托盘',
      targetDomains: ['social'],
      ageGroup: '4-5',
      constraints: '独立部件≥35mm'
    },
    disclaimer: '本记录为教育观察建议，不替代医学诊断。',
    ...overrides
  };
}

export function toyModelJson(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    toyName: '同伴轮流小火车等待盘',
    educationalValue: '在看得见的等待盘上练习“轮到我”的规则，降低争抢。',
    inclusivePlaySteps: ['两人一组，把小车放到各自轨道', '沙漏倒一次换一个人'],
    ruralAdaptationTips: '没有打印机时可用硬纸板和小瓶盖替代。',
    moldId: 'turn_token_tray',
    recommendedParams: {
      widthMm: 180,
      depthMm: 120,
      thicknessMm: 8,
      featureCount: 4,
      featureSizeMm: 40,
      reliefHeightMm: 12,
      clearanceMm: 0.6
    },
    disclaimer: '请线下打印后打磨边角再使用。',
    ...overrides
  };
}