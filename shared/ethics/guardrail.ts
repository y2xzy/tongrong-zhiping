import frameworkData from '../data/assessment_framework.json';
import type { EthicsLogItem, LessonOutput, ObservationOutput, Toy3DOutput } from '../types';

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

export const FORBIDDEN_DIAGNOSTIC_TERMS: readonly string[] = SORTED_RULES.map((rule) => rule.term);

const AUDIT_OR_REFERENCE_KEYS = new Set(['ethicsLog', 'ragCitations', 'evidence']);
const SEPARATOR_RE = /[\s\u00a0\u1680\u2000-\u200d\u2028\u2029\u202f\u205f\u3000\ufeff·•‧∙⋅・\-—–_]/u;
const NEGATION_RE = /(不是|并非|没有|没被|未被|排除|否认|不能确定|不确定|不一定|未确诊|未诊断)/;
const REPORT_FAMILY_RE = /(家长|父母|爸爸|妈妈|爷爷|奶奶|外公|外婆|姥姥|姥爷|阿公|阿婆|监护人|祖辈|家人)/;
const REPORT_VERB_RE = /(说|反映|表示|称|告知|提到|讲|反馈)/;
const REPORT_HOSPITAL_RE = /(医院|医生|儿保|妇幼|诊所|诊断报告|检查报告|评估报告)/;
const CONFIRMED_RE = /(确诊|诊断)/;
const JUDGMENT_SUFFIX_RE = /(?:患有|患|属于|是|确诊为|诊断为|疑似|确诊|像|有|存在)$/;

interface MatchChar {
  char: string;
  originalIndex: number;
  originalEnd: number;
}

function normalizeChar(raw: string): string {
  let out = raw;
  if (raw >= '\uFF01' && raw <= '\uFF5E') {
    out = String.fromCharCode(raw.charCodeAt(0) - 0xfee0);
  } else if (raw === '\u3000') {
    out = ' ';
  }
  return out.toLowerCase();
}

function normalizeForMatch(text: string): { normalized: string; map: MatchChar[] } {
  const chars: MatchChar[] = [];
  let normalized = '';
  for (let i = 0; i < text.length; ) {
    const codePoint = text.codePointAt(i) ?? 0;
    const raw = String.fromCodePoint(codePoint);
    const next = i + raw.length;
    const lowered = normalizeChar(raw);
    for (const ch of lowered) {
      if (SEPARATOR_RE.test(ch)) continue;
      normalized += ch;
      chars.push({ char: ch, originalIndex: i, originalEnd: next });
    }
    i = next;
  }
  return { normalized, map: chars };
}

interface NormalizedRule {
  rule: TermRule;
  normalizedTerm: string;
  asciiOnly: boolean;
}

const NORMALIZED_RULES: NormalizedRule[] = SORTED_RULES.map((rule) => {
  const normalizedTerm = normalizeForMatch(rule.term).normalized;
  return {
    rule,
    normalizedTerm,
    asciiOnly: /^[a-z0-9]+$/.test(normalizedTerm)
  };
})
  .filter((item) => item.normalizedTerm.length > 0)
  .sort((a, b) => b.normalizedTerm.length - a.normalizedTerm.length);

function isAsciiAlnumRaw(ch: string | undefined): boolean {
  if (!ch) return false;
  const normalized = normalizeChar(ch);
  return /^[a-z0-9]$/.test(normalized);
}

function hasAsciiWordBoundary(text: string, start: number, end: number): boolean {
  return !isAsciiAlnumRaw(text[start - 1]) && !isAsciiAlnumRaw(text[end]);
}

interface DiagnosticMatch {
  start: number;
  end: number;
  rule: TermRule;
}

function findTermMatches(text: string): DiagnosticMatch[] {
  const { normalized, map } = normalizeForMatch(text);
  const matches: DiagnosticMatch[] = [];
  let i = 0;
  while (i < normalized.length) {
    let found: { item: NormalizedRule; length: number } | null = null;
    for (const item of NORMALIZED_RULES) {
      if (!normalized.startsWith(item.normalizedTerm, i)) continue;
      const normEnd = i + item.normalizedTerm.length;
      const startOrig = map[i].originalIndex;
      const endOrig = map[normEnd - 1].originalEnd;
      if (item.asciiOnly && !hasAsciiWordBoundary(text, startOrig, endOrig)) continue;
      found = { item, length: item.normalizedTerm.length };
      break;
    }
    if (found) {
      const normEnd = i + found.length;
      matches.push({
        start: map[i].originalIndex,
        end: map[normEnd - 1].originalEnd,
        rule: found.item.rule
      });
      i = normEnd;
    } else {
      i += 1;
    }
  }
  return matches;
}

export function containsForbiddenDiagnosticTerm(text: string): boolean {
  return findTermMatches(text).length > 0;
}

function makeLog(rule: TermRule, replacement = rule.replacement): EthicsLogItem {
  return {
    original: rule.term,
    replacement,
    reason: '严禁输出临床医学诊断结论或歧视性医疗标签，已转为教育发展观察表述'
  };
}

function isReportedDiagnosisContext(text: string): boolean {
  const normalized = normalizeForMatch(text).normalized;
  if (NEGATION_RE.test(normalized)) return false;
  const hasFamily = REPORT_FAMILY_RE.test(normalized);
  const hasVerb = REPORT_VERB_RE.test(normalized);
  const hasHospital = REPORT_HOSPITAL_RE.test(normalized);
  const hasConfirmed = CONFIRMED_RE.test(normalized);
  if (hasFamily && hasVerb) return true;
  if (hasHospital && hasConfirmed) return true;
  if (/(?:孩子|幼儿|宝宝|该幼儿|该儿童).{0,5}(?:已)?(?:确诊|诊断)/.test(normalized)) return true;
  if (/(?:^|[，,。；;！!？?])(?:已)?(?:确诊|确诊为|诊断为|诊断)/.test(normalized)) return true;
  return false;
}

function buildReportedRewrite(text: string): string {
  const normalized = normalizeForMatch(text).normalized;
  if (REPORT_FAMILY_RE.test(normalized)) {
    return '家长反映孩子已确诊，具体诊断以医院证明为准';
  }
  return '医院已确诊，具体诊断以医院证明为准';
}

function lastClauseBoundary(text: string, index: number): number {
  for (let i = index - 1; i >= 0; i -= 1) {
    if ('。！？!?；;，,\n'.includes(text[i])) return i + 1;
  }
  return 0;
}

function rewriteGenericSegment(
  text: string,
  matches: DiagnosticMatch[]
): { sanitized: string; logs: EthicsLogItem[] } {
  interface Edit {
    start: number;
    end: number;
    replacement: string;
    rule: TermRule;
    replacementLabel?: string;
  }
  const edits: Edit[] = [];
  let previousMatchEnd = 0;
  for (const match of matches) {
    const suffix = text.slice(match.end).match(/^(?:的症状|症状|倾向|症)/);
    const replaceEnd = match.end + (suffix?.[0].length ?? 0);
    const clauseStart = Math.max(lastClauseBoundary(text, match.start), previousMatchEnd);
    const prefix = text.slice(clauseStart, match.start);
    const normalizedPrefix = normalizeForMatch(prefix).normalized;
    if (NEGATION_RE.test(normalizedPrefix)) {
      const supportive = '该幼儿目前不需要贴医学或诊断标签，宜结合日常观察给予支持';
      edits.push({
        start: clauseStart,
        end: replaceEnd,
        replacement: supportive,
        rule: match.rule,
        replacementLabel: supportive
      });
    } else if (JUDGMENT_SUFFIX_RE.test(prefix.trim())) {
      const supportive = `该幼儿目前发展表现为：${match.rule.replacement}`;
      edits.push({
        start: clauseStart,
        end: replaceEnd,
        replacement: supportive,
        rule: match.rule,
        replacementLabel: supportive
      });
    } else {
      edits.push({
        start: match.start,
        end: replaceEnd,
        replacement: match.rule.replacement,
        rule: match.rule
      });
    }
    previousMatchEnd = replaceEnd;
  }

  let sanitized = '';
  let cursor = 0;
  const logs: EthicsLogItem[] = [];
  const logged = new Set<string>();
  for (const edit of edits) {
    if (edit.start < cursor) continue;
    sanitized += text.slice(cursor, edit.start) + edit.replacement;
    cursor = edit.end;
    if (!logged.has(edit.rule.term)) {
      logged.add(edit.rule.term);
      logs.push(makeLog(edit.rule, edit.replacementLabel || edit.rule.replacement));
    }
  }
  sanitized += text.slice(cursor);
  return { sanitized, logs };
}

export function sanitizeTextAndLog(text: string): {
  sanitized: string;
  logs: EthicsLogItem[];
} {
  if (!text) return { sanitized: text, logs: [] };
  const parts = text.split(/([。！？!?；;\n])/);
  const logs: EthicsLogItem[] = [];
  const logged = new Set<string>();
  let sanitized = '';
  const addLogs = (items: EthicsLogItem[]) => {
    for (const item of items) {
      const key = `${item.original}=>${item.replacement}`;
      if (!logged.has(key)) {
        logged.add(key);
        logs.push(item);
      }
    }
  };

  for (let i = 0; i < parts.length; i += 2) {
    const segment = parts[i];
    const delimiter = parts[i + 1] ?? '';
    if (!segment) {
      sanitized += delimiter;
      continue;
    }
    const matches = findTermMatches(segment);
    if (matches.length === 0) {
      sanitized += segment + delimiter;
      continue;
    }
    if (isReportedDiagnosisContext(segment)) {
      const rewritten = buildReportedRewrite(segment);
      for (const match of matches) addLogs([makeLog(match.rule, rewritten)]);
      sanitized += rewritten + delimiter;
    } else {
      const res = rewriteGenericSegment(segment, matches);
      addLogs(res.logs);
      sanitized += res.sanitized + delimiter;
    }
  }

  return { sanitized, logs };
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

/**
 * 递归清洗对象内全部字符串（含嵌套对象与数组），跳过伦理日志、引用依据与证据附件。
 * 用于在现有逐字段清洗之后兜底覆盖所有当前与未来新增字段。
 */
export function sanitizeObjectStringsDeep<T>(value: T): {
  sanitized: T;
  logs: EthicsLogItem[];
} {
  const logs: EthicsLogItem[] = [];
  const visit = (input: unknown): unknown => {
    if (typeof input === 'string') {
      const res = sanitizeTextAndLog(input);
      logs.push(...res.logs);
      return res.sanitized;
    }
    if (Array.isArray(input)) {
      return input.map((item) => visit(item));
    }
    if (input && typeof input === 'object') {
      const source = input as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(source)) {
        if (AUDIT_OR_REFERENCE_KEYS.has(key)) {
          out[key] = val;
        } else {
          out[key] = visit(val);
        }
      }
      return out;
    }
    return input;
  };
  return { sanitized: visit(value) as T, logs };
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

  const perFieldOutput: ObservationOutput = {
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

  const deep = sanitizeObjectStringsDeep(perFieldOutput);
  return {
    ...deep.sanitized,
    ethicsLog: mergeLogs(logs, deep.logs)
  };
}

export function enforceLessonEthics(output: LessonOutput): LessonOutput {
  let logs: EthicsLogItem[] = [...(output.ethicsLog ?? [])];
  const clean = (s: string): string => {
    const res = sanitizeTextAndLog(s);
    logs = mergeLogs(logs, res.logs);
    return res.sanitized;
  };

  const perFieldOutput: LessonOutput = {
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
      '【融合备课伦理提示】教案优化坚持分层参与支持与去标签包容视角，不贴医疗诊断标签，支持教师根据本班实际进一步人工修订。',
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

  const deep = sanitizeObjectStringsDeep(perFieldOutput);
  return {
    ...deep.sanitized,
    ethicsLog: mergeLogs(logs, deep.logs)
  };
}

export function enforceToyEthics(output: Toy3DOutput): Toy3DOutput {
  let logs: EthicsLogItem[] = [...(output.ethicsLog ?? [])];
  const clean = (s: string): string => {
    const res = sanitizeTextAndLog(s);
    logs = mergeLogs(logs, res.logs);
    return res.sanitized;
  };

  const perFieldOutput: Toy3DOutput = {
    ...output,
    toyName: clean(output.toyName),
    sourceContext: clean(output.sourceContext),
    educationalValue: clean(output.educationalValue),
    inclusivePlaySteps: output.inclusivePlaySteps.map(clean),
    ruralAdaptationTips: clean(output.ruralAdaptationTips),
    ethicsLog: logs
  };

  const deep = sanitizeObjectStringsDeep(perFieldOutput);
  return {
    ...deep.sanitized,
    ethicsLog: mergeLogs(logs, deep.logs)
  };
}
