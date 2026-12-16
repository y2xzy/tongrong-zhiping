import frameworkData from '../data/assessment_framework.json';
import type { EthicsLogItem, LessonOutput, ObservationOutput } from '../types';

export const STANDARD_NON_CLINICAL_DISCLAIMER =
  '【教育伦理与非诊断声明】本报告基于《3-6岁儿童学习与发展指南》及学前融合教育观察框架生成，仅用于幼儿园日常保教支持与教学调整参考，不构成任何临床医学诊断。如幼儿出现持续多维发展迟缓或安全风险，请温和建议家长前往妇幼保健院或专业儿童发育机构进一步评估。';

export const DEFAULT_TIER3_REFERRAL_GUIDANCE =
  '建议由班主任与园长在私密、共情的氛围下与家长沟通近期客观游戏观察记录，避免贴标签；建议家长带幼儿前往县/市级妇幼保健院儿童保健科或正规儿童发育评估中心进行一次专业发展筛查，同时园内继续做好日常情绪安抚与一对一同伴支持。';

interface TermRule {
  term: string;
  replacement: string;
}

const SORTED_RULES: TermRule[] = [...(frameworkData.forbiddenDiagnosticTerms as TermRule[])].sort(
  (a, b) => b.term.length - a.term.length
);

export function sanitizeTextAndLog(text: string): {
  sanitized: string;
  logs: EthicsLogItem[];
} {
  let result = text;
  const logs: EthicsLogItem[] = [];

  for (const rule of SORTED_RULES) {
    if (result.includes(rule.term)) {
      result = result.split(rule.term).join(rule.replacement);
      logs.push({
        original: rule.term,
        replacement: rule.replacement,
        reason: '严禁输出临床医学诊断结论或歧视性医疗标签，已转为教育发展观察表述'
      });
    }
  }

  return { sanitized: result, logs };
}

function clampScore(v: number): number {
  if (!Number.isFinite(v)) return 3;
  return Math.max(1, Math.min(5, Math.round(v * 10) / 10));
}

function mergeLogs(base: EthicsLogItem[], extra: EthicsLogItem[]): EthicsLogItem[] {
  const seen = new Set(base.map((l) => `${l.original}=>${l.replacement}`));
  const merged = [...base];
  for (const item of extra) {
    const key = `${item.original}=>${item.replacement}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(item);
    }
  }
  return merged;
}

export function enforceObservationEthics(output: ObservationOutput): ObservationOutput {
  let logs: EthicsLogItem[] = [...(output.ethicsLog ?? [])];

  const clean = (s: string): string => {
    const res = sanitizeTextAndLog(s);
    logs = mergeLogs(logs, res.logs);
    return res.sanitized;
  };

  const sanitizedFacts = output.objectiveFacts.map(clean);
  const sanitizedStrengths = output.childStrengths.map(clean);
  const sanitizedSummary = clean(output.stateAndStageSummary);
  const sanitizedParentScript = clean(output.parentScript);
  const sanitizedGrandparentScript = output.grandparentScript ? clean(output.grandparentScript) : undefined;
  let sanitizedReferral = clean(output.referralNotice || '');
  const sanitizedChecklist = output.checklistSteps?.map((step) => ({
    ...step,
    text: clean(step.text)
  }));

  const sanitizedEvidence = {
    language: clean(output.domainEvidence.language),
    social: clean(output.domainEvidence.social),
    emotion: clean(output.domainEvidence.emotion),
    cognition: clean(output.domainEvidence.cognition),
    sensory: clean(output.domainEvidence.sensory)
  };

  const sanitizedIep = {
    arrivalTransition: clean(output.iepPlan.arrivalTransition),
    groupActivity: clean(output.iepPlan.groupActivity),
    zonePlay: clean(output.iepPlan.zonePlay),
    peerSupport: clean(output.iepPlan.peerSupport),
    dailyCare: clean(output.iepPlan.dailyCare)
  };

  const sanitizedParten = {
    stageName: clean(output.partenStage.stageName),
    explanation: clean(output.partenStage.explanation)
  };

  if (output.supportTier === 3 && sanitizedReferral.trim().length < 20) {
    sanitizedReferral = DEFAULT_TIER3_REFERRAL_GUIDANCE;
    logs.push({
      original: '缺失三级支持转介说明',
      replacement: '已补全温和家长沟通与专业发育评估机构转介指引',
      reason: '三级高风险融合支持必须包含非恐吓性家长沟通与转介提示'
    });
  } else if (!sanitizedReferral.trim()) {
    sanitizedReferral =
      '当前以幼儿园日常融合支持与家园协同观察为主；若持续6-8周改善不明显，可沟通家长自愿赴妇幼保健院做一次常规发育指导。';
  }

  const cleanStructured = output.structuredSummary
    ? {
        ...output.structuredSummary,
        behavior: clean(output.structuredSummary.behavior),
        support: clean(output.structuredSummary.support),
        firstAction: clean(output.structuredSummary.firstAction),
        parentTip: clean(output.structuredSummary.parentTip)
      }
    : undefined;

  return {
    ...output,
    objectiveFacts: sanitizedFacts,
    partenStage: sanitizedParten,
    childStrengths: sanitizedStrengths,
    radarScores: {
      language: clampScore(output.radarScores.language),
      social: clampScore(output.radarScores.social),
      emotion: clampScore(output.radarScores.emotion),
      cognition: clampScore(output.radarScores.cognition),
      sensory: clampScore(output.radarScores.sensory)
    },
    domainEvidence: sanitizedEvidence,
    stateAndStageSummary: sanitizedSummary,
    iepPlan: sanitizedIep,
    parentScript: sanitizedParentScript,
    grandparentScript: sanitizedGrandparentScript,
    referralNotice: sanitizedReferral,
    checklistSteps: sanitizedChecklist,
    ethicsLog: logs,
    disclaimer: STANDARD_NON_CLINICAL_DISCLAIMER,
    structuredSummary: cleanStructured
  };
}

export function enforceLessonEthics(output: LessonOutput): LessonOutput {
  let logs: EthicsLogItem[] = [...(output.ethicsLog ?? [])];
  const clean = (s: string): string => {
    const res = sanitizeTextAndLog(s);
    logs = mergeLogs(logs, res.logs);
    return res.sanitized;
  };

  return {
    ...output,
    strengths: output.strengths.map(clean),
    weaknesses: output.weaknesses.map((w) => ({
      ...w,
      section: clean(w.section),
      risk: clean(w.risk),
      affectedNeeds: w.affectedNeeds.map(clean)
    })),
    radarScores: {
      goalLayering: clampScore(output.radarScores.goalLayering),
      multiSensory: clampScore(output.radarScores.multiSensory),
      environmentInclusion: clampScore(output.radarScores.environmentInclusion),
      peerSupport: clampScore(output.radarScores.peerSupport),
      ruralFeasibility: clampScore(output.radarScores.ruralFeasibility)
    },
    optimizedSections: output.optimizedSections.map((sec) => ({
      ...sec,
      title: clean(sec.title),
      original: clean(sec.original),
      optimized: clean(sec.optimized),
      scaffolds: sec.scaffolds.map(clean),
      ruralMaterials: clean(sec.ruralMaterials),
      emergencyTip: clean(sec.emergencyTip)
    })),
    ethicsLog: logs,
    disclaimer:
      '【融合备课伦理提示】教案优化坚持通用学习设计（UDL）与去标签包容视角，不贴医疗诊断标签，支持教师根据本班实际进一步人工修订。',
    prepChecklist: output.prepChecklist?.map((step) => ({
      ...step,
      text: clean(step.text)
    })),
    structuredSummary: output.structuredSummary
      ? {
          ...output.structuredSummary,
          behavior: clean(output.structuredSummary.behavior),
          support: clean(output.structuredSummary.support),
          firstAction: clean(output.structuredSummary.firstAction),
          parentTip: clean(output.structuredSummary.parentTip)
        }
      : undefined
  };
}
