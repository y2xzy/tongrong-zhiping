import { enforceLessonEthics, enforceObservationEthics } from '../ethics/guardrail';
import type {
  DomainKey,
  KnowledgeEntry,
  LessonInput,
  LessonOutput,
  ObservationInput,
  ObservationOutput
} from '../types';
import { detectObservationMethod, getSceneCategory } from './rules';

export const MIN_OBSERVATION_LENGTH = 15;

/**
 * 教案输入门禁：没有可辨认的原教案正文时，绝不允许模型凭空生成一份教案。
 */
export function hasSubstantiveLessonContent(rawText: string): boolean {
  const cleaned = rawText.trim();
  if (cleaned.length < 12) return false;
  const hasLessonStructure =
    /活动目标|教学目标|活动准备|教具准备|活动过程|教学过程|导入|热身|环节|第一步|一、|1\./.test(cleaned);
  if (hasLessonStructure) return true;
  // 没有明确结构标记时，必须存在足够实质的教学描述，而不是一句“帮我改教案”的请求。
  const onlyAskingToFix = /^(?:请|帮我|麻烦)?(?:根据|针对)?.{0,25}(?:写|生成|改|优化|调整).{0,25}(?:教案|活动)$/.test(
    cleaned
  );
  if (onlyAskingToFix) return false;
  return /敲打|敲响|演唱|唱歌|登台|上台|带领幼儿|老师示范|教师示范/.test(cleaned) ||
    (cleaned.length >= 65 && /目标|准备|过程|玩法|规则|幼儿|老师|材料/.test(cleaned));
}

/**
 * 观察输入门禁：正文过短且没有任何已勾选标签时，先追问补充，不做无依据推断。
 */
export function hasSubstantiveObservationContent(rawText: string, selectedTags: string[] = []): boolean {
  return rawText.trim().length >= MIN_OBSERVATION_LENGTH || selectedTags.length > 0;
}

export function buildLessonNeedsMoreInfo(
  input: LessonInput,
  citations: KnowledgeEntry[],
  inferredDomains: DomainKey[]
): LessonOutput {
  return enforceLessonEthics({
    module: 'lesson-optimizer',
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
  });
}

export function buildObservationNeedsMoreInfo(
  input: ObservationInput,
  citations: KnowledgeEntry[],
  domains: DomainKey[]
): ObservationOutput {
  const cleanedText = input.rawText.trim();
  return enforceObservationEthics({
    module: 'observation-tracker',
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
    ...(input.customScene?.trim() ? { customScene: input.customScene.trim().slice(0, 40) } : {}),
    sceneCategory: getSceneCategory(input.playZone, cleanedText),
    observationMethod: detectObservationMethod(cleanedText),
    gentleSupportLevel: '可以继续观察',
    objectiveFacts: [],
    developmentInterpretation: '',
    supportNeeds: [],
    teacherResponse: '',
    supportStrategies: [],
    expectedObservableChanges: [],
    reviewAt: '',
    supportEffectiveness: { status: '待复盘' },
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
  });
}