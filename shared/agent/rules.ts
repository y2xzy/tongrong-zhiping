import type {
  AgeGroup,
  DomainKey,
  LessonOutput,
  MoldId,
  ObservationOutput,
  PlayZone,
  SceneCategory,
  StructuredSupportBlocks
} from '../types';
import { AGE_PROFILES, aggressionPattern, soundPattern, writingPattern } from './ageProfiles';

const DAILY_ZONES = new Set<PlayZone>([
  '入园问好',
  '进餐',
  '午睡',
  '盥洗如厕',
  '生活过渡环节',
  '活动转换',
  '集体活动'
]);

export function getSceneCategory(playZone: PlayZone, text: string): SceneCategory {
  if (playZone === '入园问好' || playZone === '进餐' || playZone === '午睡' || playZone === '盥洗如厕' || playZone === '活动转换') {
    return 'daily';
  }
  if (
    DAILY_ZONES.has(playZone) &&
    !/积木|玩具|区角|建构|过家家|娃娃家|盲摸|游戏/.test(text)
  ) {
    return 'daily';
  }
  if (/入园|晨检|打招呼|直视|眼神|进餐|吃饭|挑食|拒食|午睡|睡觉|起床|洗手|如厕|穿脱|换活动|排队过渡/.test(text) &&
      !/建构区|角色区|美工区|游戏活动/.test(text)) {
    return 'daily';
  }
  return 'play';
}

/** 场景展示名：教师自定义场景优先，但不回写进 playZone 枚举。 */
export function observationSceneLabel(obs: { playZone?: PlayZone | string; customScene?: string }): string {
  const custom = typeof obs.customScene === 'string' ? obs.customScene.trim() : '';
  return custom || String(obs.playZone ?? '未填写');
}

export function detectObservationMethod(text: string): string {
  if (/等级|评分|达标|优良中差|表现较好|需努力|维度/.test(text)) return '等级评定结合日常观察';
  if (/入园|进餐|午睡|洗手|今天|上午|昨天|发现/.test(text) && text.length < 180) {
    return '日常行为随记（轶事记录）';
  }
  if (/事件|前因|后果|时间|持续|分钟/.test(text)) return '轶事与事件取样记录';
  return '一线日常保教观察记录';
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

export function inferDomainsFromLesson(text: string, needsFocus: string[] = []): DomainKey[] {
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

export function buildLessonStructuredSummary(
  lesson: Pick<LessonOutput, 'ageGroup' | 'strengths' | 'weaknesses' | 'optimizedSections' | 'specialNeedsNote'>
): StructuredSupportBlocks {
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
    | 'customScene'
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

  const sceneName = observationSceneLabel(obs);
  return {
    labels: ['孩子表现', '可能需要的支持', '班级可以先做的一件事', '家园沟通建议'],
    behavior: `${obs.childAlias}（${ageProfile.classLabel}）在「${sceneName}」表现出：${rawFactText}。`,
    support: `综合评估：${obs.gentleSupportLevel ?? '可以提供少量支持'}。当前处于「${obs.partenStage.stageName}」，重点需要在${weakest.join('与')}上给予${ageProfile.classLabel}适龄低压力支架。`,
    firstAction,
    parentTip: obs.parentScript
  };
}

export function ageGroupLabel(ageGroup: AgeGroup | undefined): string {
  return (ageGroup && AGE_PROFILES[ageGroup]?.classLabel) ?? AGE_PROFILES['4-5'].classLabel;
}

/** 短班型名：托班 / 小班 / 中班 / 大班 */
export function ageGroupShortLabel(ageGroup: AgeGroup | undefined): string {
  if (ageGroup === '2-3') return '托班';
  if (ageGroup === '3-4') return '小班';
  if (ageGroup === '5-6') return '大班';
  return '中班';
}