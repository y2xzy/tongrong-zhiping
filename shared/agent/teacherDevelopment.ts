import type {
  DomainKey,
  ObservationOutput,
  SupportEffectivenessStatus
} from '../types';
import { observationSceneLabel } from './rules';

export const SUPPORT_EFFECTIVENESS_STATUSES: SupportEffectivenessStatus[] = [
  '待复盘',
  '有效',
  '部分有效',
  '未见变化',
  '需要调整'
];

const DOMAIN_LABELS: Record<DomainKey, string> = {
  language: '语言与沟通',
  social: '社交互动',
  emotion: '情绪与行为调节',
  cognition: '专注力与认知',
  sensory: '感觉统合与动作'
};
const DOMAIN_KEYS: DomainKey[] = ['language', 'social', 'emotion', 'cognition', 'sensory'];

export interface TeacherDevelopmentAnalytics {
  generatedAt: string;
  period: { from: string | null; to: string | null };
  recordCount: number;
  sceneCoverage: {
    totalSceneTypes: number;
    distinctScenes: string[];
    distribution: Array<{ scene: string; count: number }>;
  };
  objectiveDescription: {
    total: number;
    describedCount: number;
    rate: number;
    averageFacts: number;
  };
  supportStrategyDistribution: Array<{ strategy: string; count: number }>;
  reviewCompletion: {
    reviewedCount: number;
    total: number;
    rate: number;
  };
  supportResultDistribution: Array<{ status: SupportEffectivenessStatus; count: number }>;
  frequentDevelopmentDomains: Array<{ domain: DomainKey; label: string; count: number }>;
  /** 只给下一步练习建议，不生成等级、分数或对教师的评价 */
  nextPracticeSuggestions: string[];
}

export interface ObservationArchiveLike {
  createdAt?: unknown;
  updatedAt?: unknown;
  dateLabel?: unknown;
  fullOutput?: unknown;
  module?: unknown;
}

export interface TeacherDevelopmentOptions {
  from?: string | null;
  to?: string | null;
  now?: Date;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isValidDateKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** 解析并校验 YYYY-MM-DD 时间范围；非法或起止颠倒时返回错误。 */
export function parseDevelopmentRange(
  fromRaw?: string | null,
  toRaw?: string | null
): { ok: true; from: string | null; to: string | null } | { ok: false; message: string } {
  const from = fromRaw?.trim() || null;
  const to = toRaw?.trim() || null;
  if (from && !isValidDateKey(from)) return { ok: false, message: '开始日期格式应为 YYYY-MM-DD。' };
  if (to && !isValidDateKey(to)) return { ok: false, message: '结束日期格式应为 YYYY-MM-DD。' };
  if (from && to && from > to) return { ok: false, message: '开始日期不能晚于结束日期。' };
  if (from && to) {
    const days = (Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / 86400000;
    if (days > 366 * 3) return { ok: false, message: '时间范围一次最多查 3 年，请缩小范围。' };
  }
  return { ok: true, from, to };
}

/** 从记录里取本地日期键（YYYY-MM-DD）：优先 createdAt，其次 dateLabel / updatedAt。 */
export function observationRecordDateKey(record: ObservationArchiveLike): string | null {
  const candidates: unknown[] = [record.createdAt, record.dateLabel, record.updatedAt];
  for (const raw of candidates) {
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (isValidDateKey(trimmed.slice(0, 10))) return trimmed.slice(0, 10);
      const parsed = new Date(trimmed);
      if (!Number.isNaN(parsed.getTime())) {
        // 带时区的 ISO 时间按本地日期归档
        const y = parsed.getFullYear();
        const m = String(parsed.getMonth() + 1).padStart(2, '0');
        const d = String(parsed.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
      }
    } else if (typeof raw === 'number' && Number.isFinite(raw)) {
      const parsed = new Date(raw);
      if (!Number.isNaN(parsed.getTime())) {
        const y = parsed.getFullYear();
        const m = String(parsed.getMonth() + 1).padStart(2, '0');
        const d = String(parsed.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
      }
    }
  }
  return null;
}

function asObservation(record: ObservationArchiveLike): ObservationOutput | null {
  if (record.module === 'observation-tracker') {
    return record as unknown as ObservationOutput;
  }
  if (isRecord(record.fullOutput) && record.fullOutput.module === 'observation-tracker') {
    return record.fullOutput as unknown as ObservationOutput;
  }
  return null;
}

function rate(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Math.round((numerator / denominator) * 1000) / 1000;
}

function distributionTop(
  values: string[],
  limit = 8
): Array<{ value: string; count: number }> {
  const counts = new Map<string, number>();
  for (const raw of values) {
    const value = raw.trim().replace(/\s+/g, ' ').slice(0, 80);
    if (!value) continue;
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, 'zh-CN'))
    .slice(0, limit);
}

/**
 * 按当前账号已保存的观察记录聚合教师专业发展情况（纯函数）。
 * 不做任何等级/分数评定，只统计客观可核查的记录事实并给出下一步练习建议。
 */
export function buildTeacherDevelopmentAnalytics(
  records: ObservationArchiveLike[],
  options: TeacherDevelopmentOptions = {}
): TeacherDevelopmentAnalytics {
  const now = options.now ?? new Date();
  const from = options.from?.trim() || null;
  const to = options.to?.trim() || null;

  const observations: ObservationOutput[] = [];
  for (const record of records) {
    const obs = asObservation(record);
    if (!obs) continue;
    const dateKey = observationRecordDateKey(record);
    if (from && (!dateKey || dateKey < from)) continue;
    if (to && (!dateKey || dateKey > to)) continue;
    observations.push(obs);
  }

  const total = observations.length;
  const scenes = observations.map((obs) => observationSceneLabel(obs));
  const sceneDist = distributionTop(scenes, 20);
  const distinctScenes = sceneDist.map((item) => item.value);

  let describedCount = 0;
  let factTotal = 0;
  const strategyValues: string[] = [];
  let reviewedCount = 0;
  const statusCounts = new Map<SupportEffectivenessStatus, number>(
    SUPPORT_EFFECTIVENESS_STATUSES.map((status) => [status, 0])
  );
  const domainCounts = new Map<DomainKey, number>(DOMAIN_KEYS.map((key) => [key, 0]));

  for (const obs of observations) {
    const facts = Array.isArray(obs.objectiveFacts)
      ? obs.objectiveFacts.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : [];
    if (facts.length > 0) describedCount += 1;
    factTotal += facts.length;

    if (Array.isArray(obs.supportStrategies)) {
      for (const strategy of obs.supportStrategies) {
        if (typeof strategy === 'string' && strategy.trim()) strategyValues.push(strategy);
      }
    }

    const status = obs.supportEffectiveness?.status;
    const normalizedStatus: SupportEffectivenessStatus =
      status && SUPPORT_EFFECTIVENESS_STATUSES.includes(status) ? status : '待复盘';
    statusCounts.set(normalizedStatus, (statusCounts.get(normalizedStatus) ?? 0) + 1);
    if (normalizedStatus !== '待复盘') reviewedCount += 1;

    const scores = (obs.radarScores ?? {}) as Partial<Record<DomainKey, number>>;
    const highDomains = DOMAIN_KEYS.filter((key) => {
      const score = scores[key];
      return typeof score === 'number' && Number.isFinite(score) && score >= 4;
    });
    if (highDomains.length > 0) {
      for (const key of highDomains) domainCounts.set(key, (domainCounts.get(key) ?? 0) + 1);
    } else {
      let best: DomainKey | null = null;
      let bestScore = -Infinity;
      for (const key of DOMAIN_KEYS) {
        const score = scores[key];
        if (typeof score === 'number' && Number.isFinite(score) && score > bestScore) {
          best = key;
          bestScore = score;
        }
      }
      if (best) domainCounts.set(best, (domainCounts.get(best) ?? 0) + 1);
    }
  }

  const reviewRate = rate(reviewedCount, total);
  const objectiveRate = rate(describedCount, total);
  const needAdjustCount = statusCounts.get('需要调整') ?? 0;

  const suggestions: string[] = [];
  if (total === 0) {
    suggestions.push('这个时间范围内还没有观察记录。先在平常的一日生活里记下 1 条孩子具体做了什么，不用写长。');
  } else {
    if (objectiveRate < 0.8) {
      suggestions.push('下次写观察记录时，先写看见的动作、时间和材料（例如“搭了 15 分钟积木”），少写“内向、调皮”这类评价词。');
    }
    if (distinctScenes.length < 3) {
      suggestions.push('接下来试着换到进餐、盥洗如厕、活动转换等不同场景各观察一次，看看支持策略在别处是否也有用。');
    }
    if (reviewRate < 0.5) {
      suggestions.push('给已经写下支持策略的记录定一个具体复盘时间，到期回看“有效 / 部分有效 / 未见变化 / 需要调整”。');
    }
    if (total > 0 && needAdjustCount / total >= 0.3) {
      suggestions.push('“需要调整”的记录较多时，下一次只改一个小动作（如缩短等待、换大件材料），再看孩子的变化。');
    }
    if (suggestions.length === 0) {
      suggestions.push('保持现在的记录节奏，继续把支持策略、预期可观察变化和复盘证据连成一条线。');
    }
  }

  const freqDomains = [...domainCounts.entries()]
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([domain, count]) => ({ domain, label: DOMAIN_LABELS[domain], count }));

  return {
    generatedAt: now.toISOString(),
    period: { from, to },
    recordCount: total,
    sceneCoverage: {
      totalSceneTypes: distinctScenes.length,
      distinctScenes,
      distribution: sceneDist.map((item) => ({ scene: item.value, count: item.count }))
    },
    objectiveDescription: {
      total,
      describedCount,
      rate: objectiveRate,
      averageFacts: total > 0 ? Math.round((factTotal / total) * 10) / 10 : 0
    },
    supportStrategyDistribution: distributionTop(strategyValues, 8).map((item) => ({
      strategy: item.value,
      count: item.count
    })),
    reviewCompletion: { reviewedCount, total, rate: reviewRate },
    supportResultDistribution: SUPPORT_EFFECTIVENESS_STATUSES.map((status) => ({
      status,
      count: statusCounts.get(status) ?? 0
    })),
    frequentDevelopmentDomains: freqDomains,
    nextPracticeSuggestions: suggestions
  };
}