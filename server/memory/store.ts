import crypto from 'node:crypto';
import {
  COLLECTION_LIMITS,
  clearCollection,
  deleteRecord,
  getWorkspace,
  upsertRecord
} from '../workspace/store';
import type { ClassContext } from '../../shared/classContext';
import { CLASS_TYPE_LABELS, CLASS_TYPE_OPTIONS } from '../../shared/classContext';
import {
  addTombstones,
  isRecordTombstoned,
  isSessionTombstoned,
  isTombstoned,
  normalizeAliasKey
} from '../privacy/tombstones';
import { appendPrivacyAudit } from '../privacy/audit';

/**
 * P1-4 分层记忆（全部按账号隔离，存服务端工作区 memories 集合）：
 * - teacher：教师长期偏好/做法（不绑定班级或孩子）
 * - class：班级记忆（绑定 classId）
 * - child：同学记忆（绑定 childAlias 化名，有班级上下文时同时绑定 classId）
 * - session：当前/历史会话记忆（近期保留较完整内容，历史会话只留带来源和时间范围的摘要）
 *
 * 归属规则：
 * - 账号归属只认服务端登录态 userId（accountId 强制等于 userId，拒绝读写其他账号的记忆）
 * - 班级归属：classId 由已确认的 classContext 推导（middle / small / large / none / other:<班名>）；
 *   召回时只有 classId 完全一致的班级记忆才会注入
 * - 孩子归属：childAlias 按规范化化名比较；带有 classId 的孩子记忆还要求当前班级一致，
 *   避免同一个化名在不同班级被当成同一个孩子（旧数据没有 classId 时保持仅按化名兼容召回）
 * - 会话归属：sourceSessionId 必须与当前会话一致
 *
 * 红线：
 * - 教师说“不要记住 / 别记下来 / 忘掉这”时，不写入任何长期记忆，也不写入本轮会话摘要
 * - 儿童健康、行为和家庭信息标记为高敏感，自动提取后必须经教师确认才会被召回
 * - 新旧事实冲突时不静默覆盖：旧记忆标记为 disputed，新记忆标记为 pending_confirmation，
 *   等待教师确认（用新的 / 保留旧的 / 两条都留）
 * - 删除（单条、班级清空、孩子清空、全部清空）写入墓碑：旧缓存/旧导入/会话摘要再次生成都不能复活
 */

export type MemoryScope = 'teacher' | 'class' | 'child' | 'session';
export type MemoryStatus = 'active' | 'pending_confirmation' | 'disputed' | 'superseded' | 'rejected';
export type MemorySensitivity = 'normal' | 'sensitive' | 'highly_sensitive';
export type MemoryConflictReason = 'same_fact_key' | 'similar_content' | 'negation_flip';
export type MemoryConflictResolution = 'adopt_new' | 'keep_old' | 'keep_both' | 'cancelled';
export type MemorySourceType = 'manual' | 'remember_command' | 'session_summary' | 'legacy';

export const MEMORY_SCOPES: MemoryScope[] = ['teacher', 'class', 'child', 'session'];
export const MEMORY_STATUSES: MemoryStatus[] = ['active', 'pending_confirmation', 'disputed', 'superseded', 'rejected'];
export const MEMORY_SENSITIVITIES: MemorySensitivity[] = ['normal', 'sensitive', 'highly_sensitive'];

export interface MemoryConflictInfo {
  id: string;
  withMemoryId: string;
  reason: MemoryConflictReason;
  detectedAt: string;
  status: 'pending' | 'resolved';
  resolution?: MemoryConflictResolution;
  resolvedAt?: string;
}

export interface MemoryRecord {
  id: string;
  /** 与 id 同值：P1-4 要求的记忆主键字段名 */
  memoryId: string;
  scope: MemoryScope;
  content: string;
  /** 归属账号，恒等于当前登录账号 userId */
  accountId: string;
  createdAt: string;
  updatedAt: string;
  /** 班级归属键：middle / small / large / none / other:<班名> / label:<班名>，未绑定为 null */
  classId: string | null;
  classType: string | null;
  classLabel: string | null;
  childAlias: string | null;
  /** 来源消息 ID（服务端按会话+原文哈希生成，不含原文） */
  sourceMessageId: string | null;
  sourceSessionId: string | null;
  sourceTitle?: string;
  timeRange?: { from: string; to: string };
  /** 0–1 置信度：手动 1，明确“记住：”0.85，会话摘要 0.6 */
  confidence: number;
  status: MemoryStatus;
  sensitivity: MemorySensitivity;
  sourceType: MemorySourceType;
  /** 同主题键（可选，用于确定性冲突判断） */
  factKey?: string;
  /** 服务端自动归纳（会话记忆）标记 */
  auto?: boolean;
  editedByTeacher?: boolean;
  /** 高敏感记忆经教师确认的时间 */
  confirmedAt?: string;
  conflict?: MemoryConflictInfo;
  supersededBy?: string;
}

export interface MemoryConflictView {
  conflictId: string;
  reason: MemoryConflictReason;
  detectedAt: string;
  oldMemory: MemoryRecord | null;
  newMemories: MemoryRecord[];
}

export interface MemoryActor {
  id: string;
  username?: string;
}

const MAX_CONTENT_CHARS = 300;
const MAX_CONTEXT_CHARS = 600;
const MAX_SESSION_MEMORY_CHARS = 400;
const MAX_CHILD_ALIAS_CHARS = 20;
const CONFLICT_SIMILARITY_THRESHOLD = 0.5;
const NEGATION_FLIP_SIMILARITY_THRESHOLD = 0.8;

const SENSITIVITY_RANK: Record<MemorySensitivity, number> = {
  normal: 1,
  sensitive: 2,
  highly_sensitive: 3
};

const CLASS_TYPE_SET = new Set<string>(CLASS_TYPE_OPTIONS);

export class MemoryError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'MemoryError';
    this.code = code;
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

function isMemoryScope(value: unknown): value is MemoryScope {
  return typeof value === 'string' && (MEMORY_SCOPES as string[]).includes(value);
}

function isMemoryStatus(value: unknown): value is MemoryStatus {
  return typeof value === 'string' && (MEMORY_STATUSES as string[]).includes(value);
}

function isMemorySensitivity(value: unknown): value is MemorySensitivity {
  return typeof value === 'string' && (MEMORY_SENSITIVITIES as string[]).includes(value);
}

function isConflictReason(value: unknown): value is MemoryConflictReason {
  return value === 'same_fact_key' || value === 'similar_content' || value === 'negation_flip';
}

function isConflictResolution(value: unknown): value is MemoryConflictResolution {
  return value === 'adopt_new' || value === 'keep_old' || value === 'keep_both' || value === 'cancelled';
}

function isSourceType(value: unknown): value is MemorySourceType {
  return value === 'manual' || value === 'remember_command' || value === 'session_summary' || value === 'legacy';
}

function maxSensitivity(a: MemorySensitivity, b: MemorySensitivity): MemorySensitivity {
  return SENSITIVITY_RANK[a] >= SENSITIVITY_RANK[b] ? a : b;
}

/* ---------------------------- 敏感等级识别 ---------------------------- */

/** 儿童健康 / 医疗信息 */
const CHILD_HEALTH_RE =
  /过敏|哮喘|癫痫|心脏病|用药|服药|吃药|药物|疾病|确诊|诊断|发育迟缓|孤独症|自闭症|多动症|听力障碍|视力障碍|手术|住院|发热|发烧|高烧|低烧|呕吐|腹泻|抽搐|惊厥|遗尿|尿床|便秘|营养不良|体检|病历|医院|输液|抗生素|激素/;

/** 家庭信息（结构、经济、联系方式、监护） */
const FAMILY_INFO_RE =
  /离异|离婚|单亲|留守|孤儿|低保|贫困|建档立卡|家暴|家庭暴力|虐待|酗酒|赌博|服刑|监护人|家长电话|家长手机|联系电话|手机号|家庭住址|住址|家庭经济|领养|收养|重组家庭|父母分居|父母不在|没人接送/;

/** 高风险行为（攻击、自伤、走失） */
const SERIOUS_BEHAVIOR_RE =
  /(?:打|推|咬|抓|踢|掐|撞|挠)(?:了|过|伤)?(?:人|自己|同伴|老师|小朋友|同学)|攻击行为|自伤|自残|撞头|走失|逃跑|离家出走|拿刀|危险行为/;

/** 一般儿童行为与表现（兴趣、情绪、同伴交往、生活常规） */
const CHILD_BEHAVIOR_RE =
  /行为|情绪|哭|发脾气|尖叫|抢玩具|抢夺|同伴|交往|社交|专注|注意力|兴趣|喜好|害怕|胆小|内向|外向|活泼|午睡|吃饭|挑食|如厕|尿裤|穿衣|语言|说话|表达|搭建|绘画|画画|音乐|运动|游戏/;

const CHILD_CONTEXT_RE = /孩子|幼儿|儿童|小朋友|同学|男孩|女孩/;

/**
 * 记忆敏感等级：
 * - highly_sensitive：儿童健康/医疗、家庭信息、高风险行为（自动提取后必须教师确认才会召回）
 * - sensitive：一般儿童行为与表现、会话摘要，以及任何孩子/班级相关记忆
 * - normal：教师偏好、通用教学做法
 */
export function classifyMemorySensitivity(
  scope: MemoryScope,
  content: string,
  childAlias?: string | null
): MemorySensitivity {
  const alias = (childAlias ?? '').trim();
  const text = alias && !content.includes(alias) ? `${content} ${alias}` : content;
  if (CHILD_HEALTH_RE.test(text) || FAMILY_INFO_RE.test(text) || SERIOUS_BEHAVIOR_RE.test(text)) {
    return 'highly_sensitive';
  }
  if (scope === 'child' || scope === 'session' || CHILD_CONTEXT_RE.test(text) || CHILD_BEHAVIOR_RE.test(text)) {
    return 'sensitive';
  }
  return 'normal';
}

/* ---------------------------- 班级 / 孩子归属键 ---------------------------- */

/** 从已确认的班型上下文推导稳定 classId；未确认或缺少班型时返回 null。 */
export function classIdFromContext(ctx: ClassContext | null | undefined): string | null {
  if (!ctx || ctx.status !== 'confirmed' || !ctx.classType) return null;
  return classIdFromClassFields({ classType: ctx.classType, className: ctx.className });
}

function classLabelFromContext(ctx: ClassContext): string | null {
  if (!ctx.classType) return null;
  if (ctx.classType === 'other' && ctx.className) return `其他班（${ctx.className}）`;
  return CLASS_TYPE_LABELS[ctx.classType];
}

/** 规范化外部传入的 classId：合法值原样保留，其余统一归为 label:<规范化名称>。 */
export function normalizeClassId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value) return null;
  if (CLASS_TYPE_SET.has(value)) return value;
  if (value.startsWith('other:')) {
    const name = normalizeAliasKey(value.slice(6));
    return name ? `other:${name}` : 'other';
  }
  if (value.startsWith('label:')) {
    const label = normalizeAliasKey(value.slice(6));
    return label ? `label:${label}` : null;
  }
  return `label:${normalizeAliasKey(value)}`;
}

function classIdFromClassFields(input: {
  classType?: unknown;
  className?: unknown;
  classLabel?: unknown;
}): string | null {
  const classType = typeof input.classType === 'string' && CLASS_TYPE_SET.has(input.classType) ? input.classType : null;
  const className = typeof input.className === 'string' ? input.className.trim() : '';
  const classLabel = typeof input.classLabel === 'string' ? input.classLabel.trim() : '';
  if (classType === 'other') {
    let name = className;
    if (!name && classLabel && classLabel !== CLASS_TYPE_LABELS.other) {
      name = classLabel.replace(/^其他班[（(]/, '').replace(/[）)]$/, '').trim();
    }
    return name ? `other:${normalizeAliasKey(name)}` : 'other';
  }
  if (classType) return classType;
  if (classLabel) return `label:${normalizeAliasKey(classLabel)}`;
  return null;
}

/* ---------------------------- 新旧事实冲突识别 ---------------------------- */

/** 去掉标点和语气/程度填充词，得到用于比较的骨架文本（只用于判断是否同一事实，不用于展示）。 */
function compareSkeleton(text: string): string {
  let s = String(text ?? '').toLowerCase();
  s = s.replace(/[\s\p{P}\p{S}]+/gu, '');
  for (const filler of [
    '非常',
    '比较',
    '特别',
    '有点',
    '稍微',
    '现在',
    '目前',
    '最近',
    '已经',
    '一直',
    '总是',
    '本来',
    '其实',
    '真的',
    '很',
    '挺',
    '太',
    '更',
    '了',
    '的',
    '呢',
    '吧',
    '啊',
    '呀',
    '嘛'
  ]) {
    s = s.split(filler).join('');
  }
  return s;
}

const NEGATION_RE = /没有|不|没|别|未|无/g;

function stripNegation(skeleton: string): string {
  return skeleton.replace(NEGATION_RE, '');
}

function bigramCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  if (text.length === 1) {
    counts.set(text, 1);
    return counts;
  }
  for (let i = 0; i < text.length - 1; i += 1) {
    const gram = text.slice(i, i + 2);
    counts.set(gram, (counts.get(gram) ?? 0) + 1);
  }
  return counts;
}

/** 字符二元组 Dice 相似度（0–1） */
function bigramDice(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const ca = bigramCounts(a);
  const cb = bigramCounts(b);
  let overlap = 0;
  for (const [gram, count] of ca) {
    const other = cb.get(gram) ?? 0;
    if (other > 0) overlap += Math.min(count, other);
  }
  const total = [...ca.values()].reduce((sum, n) => sum + n, 0) + [...cb.values()].reduce((sum, n) => sum + n, 0);
  return total === 0 ? 0 : (2 * overlap) / total;
}

/** 骨架完全相同（忽略语气/程度词）即视为同一条事实，用于去重。 */
export function isSameFactContent(a: string, b: string): boolean {
  const sa = compareSkeleton(a);
  const sb = compareSkeleton(b);
  return sa.length >= 2 && sa === sb;
}

/**
 * 判断新旧事实是否冲突：
 * - 同一 factKey 且内容不同 → same_fact_key
 * - 否定方向相反但去掉否定词后几乎一致 → negation_flip（例如“很感兴趣”→“不感兴趣了”）
 * - 骨架文本 Dice 相似度 ≥ 0.5 → similar_content
 */
export function detectFactConflict(
  oldContent: string,
  newContent: string,
  oldFactKey?: string | null,
  newFactKey?: string | null
): MemoryConflictReason | null {
  const sa = compareSkeleton(oldContent);
  const sb = compareSkeleton(newContent);
  if (!sa || !sb) return null;
  if (sa === sb) return null; // 同一条事实，交给去重
  if (oldFactKey && newFactKey && normalizeAliasKey(oldFactKey) === normalizeAliasKey(newFactKey)) {
    return 'same_fact_key';
  }
  if (sa.length < 2 || sb.length < 2) return null;
  const negA = stripNegation(sa);
  const negB = stripNegation(sb);
  const hasNegA = negA !== sa;
  const hasNegB = negB !== sb;
  if (hasNegA !== hasNegB && (negA === negB || bigramDice(negA, negB) >= NEGATION_FLIP_SIMILARITY_THRESHOLD)) {
    return 'negation_flip';
  }
  if (bigramDice(sa, sb) >= CONFLICT_SIMILARITY_THRESHOLD) return 'similar_content';
  return null;
}

/* ---------------------------- 旧记录兼容与归一化 ---------------------------- */

function normalizeConflictInfo(raw: unknown): MemoryConflictInfo | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' ? r.id.trim() : '';
  const withMemoryId = typeof r.withMemoryId === 'string' ? r.withMemoryId.trim() : '';
  if (!id || !withMemoryId) return undefined;
  const reason = isConflictReason(r.reason) ? r.reason : 'similar_content';
  const detectedAt = typeof r.detectedAt === 'string' && r.detectedAt ? r.detectedAt : '';
  const status = r.status === 'resolved' ? 'resolved' : 'pending';
  const resolution = isConflictResolution(r.resolution) ? r.resolution : undefined;
  const resolvedAt = typeof r.resolvedAt === 'string' && r.resolvedAt ? r.resolvedAt : undefined;
  return {
    id,
    withMemoryId,
    reason,
    detectedAt,
    status,
    ...(resolution ? { resolution } : {}),
    ...(resolvedAt ? { resolvedAt } : {})
  };
}

function normalizeTimeRange(raw: unknown): { from: string; to: string } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.from !== 'string' || !r.from || typeof r.to !== 'string' || !r.to) return null;
  return { from: r.from, to: r.to };
}

function defaultConfidenceFor(sourceType: MemorySourceType, scope: MemoryScope): number {
  if (sourceType === 'session_summary') return 0.6;
  if (sourceType === 'legacy') return 0.7;
  if (sourceType === 'remember_command') return 0.85;
  if (scope === 'session') return 0.6;
  return 1;
}

/** 把磁盘上的新旧记录统一成完整结构（只读归一化，不改写原始文件）。 */
function normalizeMemoryRecord(raw: unknown, userId: string): MemoryRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const id =
    typeof r.id === 'string' && r.id.trim()
      ? r.id.slice(0, 120)
      : typeof r.memoryId === 'string' && r.memoryId.trim()
        ? r.memoryId.slice(0, 120)
        : '';
  if (!id) return null;
  // 账号归属防御：记录显式标注了别的账号 → 丢弃，绝不召回
  if (typeof r.accountId === 'string' && r.accountId && r.accountId !== userId) return null;
  if (typeof r.ownerUserId === 'string' && r.ownerUserId && r.ownerUserId !== userId) return null;
  if (!isMemoryScope(r.scope)) return null;
  const scope = r.scope;
  const content = typeof r.content === 'string' ? r.content.replace(/\s+/g, ' ').trim().slice(0, MAX_CONTENT_CHARS) : '';
  if (content.length < 1) return null;

  const childAlias =
    (scope === 'child' || scope === 'class' || scope === 'teacher') &&
    typeof r.childAlias === 'string' &&
    r.childAlias.trim()
      ? r.childAlias.trim().slice(0, MAX_CHILD_ALIAS_CHARS)
      : null;
  const classType =
    (scope === 'class' || scope === 'child') && typeof r.classType === 'string' && CLASS_TYPE_SET.has(r.classType)
      ? r.classType
      : null;
  const classLabel =
    (scope === 'class' || scope === 'child') && typeof r.classLabel === 'string' && r.classLabel.trim()
      ? r.classLabel.trim().slice(0, 40)
      : null;
  let classId: string | null = null;
  if (scope === 'class' || scope === 'child') {
    classId = normalizeClassId(r.classId);
    if (!classId) classId = classIdFromClassFields({ classType, classLabel, className: r.className });
  }

  const createdAt =
    typeof r.createdAt === 'string' && r.createdAt
      ? r.createdAt
      : typeof r.updatedAt === 'string' && r.updatedAt
        ? r.updatedAt
        : new Date(0).toISOString();
  const updatedAt = typeof r.updatedAt === 'string' && r.updatedAt ? r.updatedAt : createdAt;

  const sourceSessionId =
    typeof r.sourceSessionId === 'string' && r.sourceSessionId.trim() ? r.sourceSessionId.trim().slice(0, 80) : null;
  const sourceMessageId =
    typeof r.sourceMessageId === 'string' && r.sourceMessageId.trim() ? r.sourceMessageId.trim().slice(0, 80) : null;
  const sourceTitle =
    typeof r.sourceTitle === 'string' && r.sourceTitle.trim() ? r.sourceTitle.trim().slice(0, 60) : undefined;
  const timeRange = normalizeTimeRange(r.timeRange) ?? { from: createdAt, to: updatedAt };

  const sourceType: MemorySourceType = isSourceType(r.sourceType)
    ? r.sourceType
    : scope === 'session' && r.auto === true
      ? 'session_summary'
      : 'legacy';

  const rawConfidence = typeof r.confidence === 'number' && Number.isFinite(r.confidence) ? r.confidence : null;
  const confidence =
    rawConfidence === null
      ? defaultConfidenceFor(sourceType, scope)
      : Math.min(1, Math.max(0, Math.round(rawConfidence * 100) / 100));

  const autoSensitivity = classifyMemorySensitivity(scope, content, childAlias);
  const storedSensitivity = isMemorySensitivity(r.sensitivity) ? r.sensitivity : autoSensitivity;
  // 敏感等级只升不降：内容命中健康/家庭/高风险行为关键词时，任何旧记录或客户端标记都不能把它降级
  const sensitivity = maxSensitivity(autoSensitivity, storedSensitivity);

  const editedByTeacher = r.editedByTeacher === true;
  const confirmedAt = typeof r.confirmedAt === 'string' && r.confirmedAt ? r.confirmedAt : undefined;
  let status: MemoryStatus = isMemoryStatus(r.status) ? r.status : 'active';
  if (sensitivity === 'highly_sensitive' && status === 'active' && !confirmedAt && !editedByTeacher) {
    status = 'pending_confirmation';
  }

  const conflict = normalizeConflictInfo(r.conflict);
  const factKey =
    typeof r.factKey === 'string' && r.factKey.trim() ? normalizeAliasKey(r.factKey).slice(0, 60) : undefined;
  const supersededBy = typeof r.supersededBy === 'string' && r.supersededBy ? r.supersededBy : undefined;

  return {
    id,
    memoryId: id,
    scope,
    content,
    accountId: userId,
    createdAt,
    updatedAt,
    classId,
    classType,
    classLabel,
    childAlias,
    sourceMessageId,
    sourceSessionId,
    ...(sourceTitle ? { sourceTitle } : {}),
    timeRange,
    confidence,
    status,
    sensitivity,
    sourceType,
    ...(factKey ? { factKey } : {}),
    ...(r.auto === true ? { auto: true } : {}),
    ...(editedByTeacher ? { editedByTeacher: true } : {}),
    ...(confirmedAt ? { confirmedAt } : {}),
    ...(conflict ? { conflict } : {}),
    ...(supersededBy ? { supersededBy } : {})
  };
}

function listRaw(userId: string): MemoryRecord[] {
  const ws = getWorkspace(userId);
  const rawList = Array.isArray(ws.memories) ? (ws.memories as unknown[]) : [];
  const out: MemoryRecord[] = [];
  for (const raw of rawList) {
    const rec = normalizeMemoryRecord(raw, userId);
    if (!rec) continue;
    if (isRecordTombstoned(userId, 'memories', rec.id)) continue;
    out.push(rec);
  }
  return out;
}

function sortByUpdatedDesc(list: MemoryRecord[]): MemoryRecord[] {
  return list.slice().sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
}

/** 默认列表不包含已被取代/已拒绝的历史记录；需要审计或复查时传 includeInactive。 */
export function listMemories(userId: string, opts: { includeInactive?: boolean } = {}): MemoryRecord[] {
  const all = listRaw(userId);
  const visible = opts.includeInactive
    ? all
    : all.filter((m) => m.status !== 'superseded' && m.status !== 'rejected');
  return sortByUpdatedDesc(visible);
}

/** 当前账号所有待教师确认的冲突组（旧记忆 disputed + 新记忆 pending_confirmation）。 */
export function listPendingConflicts(userId: string): MemoryConflictView[] {
  const pending = listRaw(userId).filter((m) => m.conflict && m.conflict.status === 'pending');
  const groups = new Map<string, MemoryRecord[]>();
  for (const m of pending) {
    const conflictId = m.conflict!.id;
    const list = groups.get(conflictId) ?? [];
    list.push(m);
    groups.set(conflictId, list);
  }
  const views: MemoryConflictView[] = [];
  for (const [conflictId, list] of groups) {
    const sorted = sortByUpdatedDesc(list);
    const firstConflict = sorted[0]?.conflict;
    views.push({
      conflictId,
      reason: firstConflict?.reason ?? 'similar_content',
      detectedAt: firstConflict?.detectedAt ?? '',
      oldMemory: sorted.find((m) => m.status === 'disputed') ?? null,
      newMemories: sorted.filter((m) => m.status === 'pending_confirmation')
    });
  }
  return views;
}

/* ---------------------------- 写入与更新 ---------------------------- */

export interface AddMemoryInput {
  scope?: unknown;
  content?: unknown;
  classId?: unknown;
  classType?: unknown;
  classLabel?: unknown;
  className?: unknown;
  childAlias?: unknown;
  sourceSessionId?: unknown;
  sourceMessageId?: unknown;
  sourceTitle?: unknown;
  timeRange?: unknown;
  sensitivity?: unknown;
  confidence?: unknown;
  factKey?: unknown;
  /** 教师已明确确认（用于高敏感记忆直接生效） */
  confirm?: unknown;
  confirmed?: unknown;
  auto?: unknown;
  sourceType?: unknown;
}

interface SanitizedMemoryInput {
  scope: MemoryScope;
  content: string;
  classId: string | null;
  classType: string | null;
  classLabel: string | null;
  childAlias: string | null;
  sourceSessionId: string | null;
  sourceMessageId: string | null;
  sourceTitle: string | null;
  timeRange: { from: string; to: string } | null;
  sensitivity: MemorySensitivity | null;
  confidence: number | null;
  factKey: string | null;
  confirmed: boolean;
  auto: boolean;
  sourceType: MemorySourceType;
}

function sanitizeInput(input: AddMemoryInput): SanitizedMemoryInput {
  if (!isMemoryScope(input.scope)) throw new MemoryError('INVALID_SCOPE', '记忆范围不对。');
  const scope = input.scope;
  const content =
    typeof input.content === 'string' ? input.content.replace(/\s+/g, ' ').trim().slice(0, MAX_CONTENT_CHARS) : '';
  if (content.length < 2) throw new MemoryError('INVALID_CONTENT', '请填写要记住的内容（2–300 字）。');

  const classType =
    (scope === 'class' || scope === 'child') &&
    typeof input.classType === 'string' &&
    CLASS_TYPE_SET.has(input.classType)
      ? input.classType
      : null;
  const classLabel =
    (scope === 'class' || scope === 'child') && typeof input.classLabel === 'string' && input.classLabel.trim()
      ? input.classLabel.trim().slice(0, 40)
      : null;
  const className = typeof input.className === 'string' && input.className.trim() ? input.className.trim().slice(0, 30) : '';
  let classId: string | null = null;
  if (scope === 'class' || scope === 'child') {
    classId =
      normalizeClassId(input.classId) ??
      classIdFromClassFields({ classType, className: className || undefined, classLabel });
  }
  const childAlias =
    (scope === 'child' || scope === 'class') && typeof input.childAlias === 'string' && input.childAlias.trim()
      ? input.childAlias.trim().slice(0, MAX_CHILD_ALIAS_CHARS)
      : null;
  if (scope === 'child' && !childAlias) {
    throw new MemoryError('INVALID_CHILD_ALIAS', '同学记忆需要填写孩子化名（只写化名，不写真实姓名）。');
  }

  const sourceSessionId =
    typeof input.sourceSessionId === 'string' && input.sourceSessionId.trim()
      ? input.sourceSessionId.trim().slice(0, 80)
      : null;
  const sourceMessageId =
    typeof input.sourceMessageId === 'string' && input.sourceMessageId.trim()
      ? input.sourceMessageId.trim().slice(0, 80)
      : null;
  const sourceTitle =
    typeof input.sourceTitle === 'string' && input.sourceTitle.trim() ? input.sourceTitle.trim().slice(0, 60) : null;
  const timeRange = normalizeTimeRange(input.timeRange);
  const sensitivity = isMemorySensitivity(input.sensitivity) ? input.sensitivity : null;
  const confidence =
    typeof input.confidence === 'number' && Number.isFinite(input.confidence)
      ? Math.min(1, Math.max(0, Math.round(input.confidence * 100) / 100))
      : null;
  const factKey =
    typeof input.factKey === 'string' && input.factKey.trim() ? normalizeAliasKey(input.factKey).slice(0, 60) : null;
  const confirmed = input.confirm === true || input.confirmed === true;
  const auto = input.auto === true;
  const sourceType: MemorySourceType = isSourceType(input.sourceType)
    ? input.sourceType
    : auto
      ? 'session_summary'
      : 'manual';

  return {
    scope,
    content,
    classId: scope === 'class' || scope === 'child' ? classId : null,
    classType: scope === 'class' || scope === 'child' ? classType : null,
    classLabel: scope === 'class' || scope === 'child' ? classLabel : null,
    childAlias: scope === 'child' ? childAlias : null,
    sourceSessionId,
    sourceMessageId,
    sourceTitle,
    timeRange,
    sensitivity,
    confidence,
    factKey,
    confirmed,
    auto,
    sourceType
  };
}

function assertBindingNotDeleted(userId: string, clean: SanitizedMemoryInput): void {
  if (clean.scope === 'class' && clean.classId) {
    const keys = [
      clean.classId,
      ...(clean.classId.startsWith('other:') ? [clean.classId.slice(6)] : []),
      ...(clean.classType ? [clean.classType] : []),
      ...(clean.classLabel ? [clean.classLabel] : [])
    ];
    if (keys.some((key) => key && isTombstoned('class', key, userId))) {
      throw new MemoryError('CLASS_DELETED', '这个班级已删除，不能再写入该班级的记忆。');
    }
  }
  if (clean.childAlias && isTombstoned('child', normalizeAliasKey(clean.childAlias), userId)) {
    throw new MemoryError('CHILD_DELETED', '这个孩子已删除，不能再写入该孩子的记忆。');
  }
  if (clean.sourceSessionId && isSessionTombstoned(userId, clean.sourceSessionId)) {
    throw new MemoryError('SESSION_DELETED', '这个会话已删除，不能再写入该会话的记忆。');
  }
}

function sameConflictBinding(cand: MemoryRecord, clean: SanitizedMemoryInput): boolean {
  if (cand.scope !== clean.scope) return false;
  if (clean.scope === 'teacher') return true;
  if (clean.scope === 'class') return (cand.classId ?? '') === (clean.classId ?? '');
  if (clean.scope === 'child') {
    if (normalizeAliasKey(cand.childAlias ?? '') !== normalizeAliasKey(clean.childAlias ?? '')) return false;
    // 同一化名：同班级，或一方是旧的未绑定班级记录，视为同一孩子；明确属于不同班级则视为不同孩子
    if (cand.classId === clean.classId) return true;
    return cand.classId === null || clean.classId === null;
  }
  return false;
}

function upsertMemory(userId: string, record: MemoryRecord): void {
  upsertRecord(userId, 'memories', record as unknown as { id: string }, { bumpVersion: false });
}

export function addMemory(userId: string, input: AddMemoryInput): MemoryRecord {
  const clean = sanitizeInput(input);
  const autoSensitivity = classifyMemorySensitivity(clean.scope, clean.content, clean.childAlias);
  const sensitivity = clean.sensitivity ? maxSensitivity(autoSensitivity, clean.sensitivity) : autoSensitivity;
  assertBindingNotDeleted(userId, clean);

  const existingAll = listRaw(userId);
  if (existingAll.length >= COLLECTION_LIMITS.memories) {
    throw new MemoryError('MEMORY_LIMIT', '记忆条数已达上限，请先清理不需要的记忆。');
  }
  const now = nowIso();
  const confidence = clean.confidence ?? defaultConfidenceFor(clean.sourceType, clean.scope);

  // 1) 同范围、同归属下的同一事实去重：不新增记录，只刷新来源与时间
  if (clean.scope !== 'session') {
    const duplicate = existingAll.find(
      (m) =>
        m.scope === clean.scope &&
        (m.status === 'active' || m.status === 'pending_confirmation' || m.status === 'disputed') &&
        sameConflictBinding(m, clean) &&
        isSameFactContent(m.content, clean.content)
    );
    if (duplicate) {
      const merged: MemoryRecord = {
        ...duplicate,
        updatedAt: now,
        confidence: Math.max(duplicate.confidence, confidence),
        sensitivity: maxSensitivity(duplicate.sensitivity, sensitivity),
        ...(duplicate.sourceSessionId || !clean.sourceSessionId ? {} : { sourceSessionId: clean.sourceSessionId }),
        ...(duplicate.sourceMessageId || !clean.sourceMessageId ? {} : { sourceMessageId: clean.sourceMessageId }),
        ...(duplicate.factKey || !clean.factKey ? {} : { factKey: clean.factKey }),
        timeRange: { from: duplicate.timeRange?.from ?? duplicate.createdAt, to: now }
      };
      upsertMemory(userId, merged);
      return merged;
    }
  }

  // 2) 冲突检测：只和同范围、同归属的生效中/待确认旧记忆比较，不静默覆盖
  let conflictWith: MemoryRecord | null = null;
  let conflictReason: MemoryConflictReason | null = null;
  if (clean.scope !== 'session') {
    for (const cand of existingAll) {
      if (cand.scope !== clean.scope) continue;
      if (cand.status !== 'active' && cand.status !== 'disputed') continue;
      if (!sameConflictBinding(cand, clean)) continue;
      const reason = detectFactConflict(cand.content, clean.content, cand.factKey, clean.factKey);
      if (reason) {
        conflictWith = cand;
        conflictReason = reason;
        break;
      }
    }
  }

  const id = `mem_${crypto.randomBytes(6).toString('hex')}`;
  const base: MemoryRecord = {
    id,
    memoryId: id,
    scope: clean.scope,
    content: clean.content,
    accountId: userId,
    createdAt: now,
    updatedAt: now,
    classId: clean.classId,
    classType: clean.classType,
    classLabel: clean.classLabel,
    childAlias: clean.childAlias,
    sourceMessageId: clean.sourceMessageId,
    sourceSessionId: clean.sourceSessionId,
    ...(clean.sourceTitle ? { sourceTitle: clean.sourceTitle } : {}),
    timeRange: clean.timeRange ?? { from: now, to: now },
    confidence,
    status: 'active',
    sensitivity,
    sourceType: clean.sourceType,
    ...(clean.factKey ? { factKey: clean.factKey } : {}),
    ...(clean.auto ? { auto: true } : {})
  };

  if (conflictWith && conflictReason) {
    const conflictId =
      conflictWith.status === 'disputed' && conflictWith.conflict?.status === 'pending'
        ? conflictWith.conflict.id
        : `conf_${crypto.randomBytes(5).toString('hex')}`;
    const newRecord: MemoryRecord = {
      ...base,
      status: 'pending_confirmation',
      conflict: {
        id: conflictId,
        withMemoryId: conflictWith.id,
        reason: conflictReason,
        detectedAt: now,
        status: 'pending'
      }
    };
    const oldRecord: MemoryRecord = {
      ...conflictWith,
      status: 'disputed',
      updatedAt: now,
      timeRange: { from: conflictWith.timeRange?.from ?? conflictWith.createdAt, to: now },
      conflict: {
        id: conflictId,
        withMemoryId: id,
        reason: conflictReason,
        detectedAt: now,
        status: 'pending'
      }
    };
    try {
      upsertMemory(userId, oldRecord);
      upsertMemory(userId, newRecord);
    } catch (error) {
      try {
        upsertMemory(userId, conflictWith);
      } catch {
        // 回滚失败不掩盖原始错误
      }
      throw error;
    }
    return newRecord;
  }

  // 3) 高敏感记忆：自动提取后先挂起，等教师确认；教师明确确认（confirm: true）才直接生效
  let status: MemoryStatus = 'active';
  let confirmedAt: string | undefined;
  if (sensitivity === 'highly_sensitive' && !clean.confirmed) {
    status = 'pending_confirmation';
  } else if (clean.confirmed) {
    confirmedAt = now;
  }
  const record: MemoryRecord = {
    ...base,
    status,
    ...(confirmedAt ? { confirmedAt } : {})
  };
  upsertMemory(userId, record);
  return record;
}

function auditMemoryAction(
  action: 'update_memory' | 'delete_memory' | 'clear_memories' | 'confirm_memory' | 'resolve_memory_conflict',
  userId: string,
  actor: MemoryActor | undefined,
  entry: { resourceType?: string; resourceId?: string; detail?: Record<string, string | number | boolean> }
): void {
  appendPrivacyAudit({
    action,
    actorUserId: actor?.id ?? userId,
    ...(actor?.username ? { actorUsername: actor.username } : {}),
    ownerUserId: userId,
    ...(entry.resourceType ? { resourceType: entry.resourceType } : {}),
    ...(entry.resourceId ? { resourceId: entry.resourceId } : {}),
    outcome: 'allowed',
    ...(entry.detail ? { detail: entry.detail } : {})
  });
}

export function updateMemory(
  userId: string,
  id: string,
  patch: { content?: unknown; sensitivity?: unknown },
  actor?: MemoryActor
): MemoryRecord {
  const existing = listRaw(userId).find((m) => m.id === id);
  if (!existing || existing.status === 'superseded' || existing.status === 'rejected') {
    throw new MemoryError('NOT_FOUND', '找不到这条记忆。');
  }
  if (existing.conflict?.status === 'pending') {
    throw new MemoryError('CONFLICT_PENDING', '这条记忆正在等待冲突确认，请先确认保留哪一条。');
  }
  const content =
    patch.content !== undefined
      ? typeof patch.content === 'string'
        ? patch.content.replace(/\s+/g, ' ').trim().slice(0, MAX_CONTENT_CHARS)
        : ''
      : existing.content;
  if (content.length < 2) throw new MemoryError('INVALID_CONTENT', '记忆内容不能为空（至少 2 个字）。');
  const autoSensitivity = classifyMemorySensitivity(existing.scope, content, existing.childAlias);
  const sensitivity = isMemorySensitivity(patch.sensitivity)
    ? maxSensitivity(autoSensitivity, patch.sensitivity)
    : autoSensitivity;
  const now = nowIso();
  const next: MemoryRecord = {
    ...existing,
    content,
    sensitivity,
    status: 'active',
    confidence: 1,
    editedByTeacher: true,
    confirmedAt: now,
    updatedAt: now,
    timeRange: { from: existing.timeRange?.from ?? existing.createdAt, to: now }
  };
  upsertMemory(userId, next);
  auditMemoryAction('update_memory', userId, actor, {
    resourceType: 'memory',
    resourceId: id,
    detail: { scope: existing.scope, sensitivity }
  });
  return next;
}

/** 教师确认一条待确认记忆（高敏感自动提取，或内容确认）。 */
export function confirmMemory(userId: string, id: string, actor?: MemoryActor): MemoryRecord {
  const existing = listRaw(userId).find((m) => m.id === id);
  if (!existing || existing.status === 'superseded' || existing.status === 'rejected') {
    throw new MemoryError('NOT_FOUND', '找不到这条记忆。');
  }
  if (existing.conflict?.status === 'pending') {
    throw new MemoryError('CONFLICT_PENDING', '这条记忆正在等待冲突确认，请先选择保留哪一条。');
  }
  if (existing.status === 'active') return existing;
  if (existing.status !== 'pending_confirmation') {
    throw new MemoryError('INVALID_STATUS', '这条记忆当前不需要确认。');
  }
  const now = nowIso();
  const next: MemoryRecord = {
    ...existing,
    status: 'active',
    confirmedAt: now,
    updatedAt: now,
    timeRange: { from: existing.timeRange?.from ?? existing.createdAt, to: now }
  };
  upsertMemory(userId, next);
  auditMemoryAction('confirm_memory', userId, actor, {
    resourceType: 'memory',
    resourceId: id,
    detail: { scope: existing.scope, sensitivity: existing.sensitivity }
  });
  return next;
}

/** 教师确认冲突：用新的 / 保留旧的 / 两条都留。 */
export function resolveMemoryConflict(
  userId: string,
  conflictId: string,
  resolutionRaw: unknown,
  actor?: MemoryActor
): MemoryRecord[] {
  if (!isConflictResolution(resolutionRaw) || resolutionRaw === 'cancelled') {
    throw new MemoryError('INVALID_RESOLUTION', '请选择：用新的、保留旧的、或两条都留。');
  }
  const resolution = resolutionRaw;
  const id = String(conflictId ?? '').trim();
  if (!id) throw new MemoryError('NOT_FOUND', '找不到这个待确认的冲突。');
  const group = listRaw(userId).filter((m) => m.conflict?.id === id && m.conflict.status === 'pending');
  if (group.length === 0) throw new MemoryError('NOT_FOUND', '找不到这个待确认的冲突。');
  const now = nowIso();
  const newOnes = group.filter((m) => m.status === 'pending_confirmation');
  const newestNew = newOnes[0] ?? null;
  const updated: MemoryRecord[] = [];
  for (const m of group) {
    let status: MemoryStatus = m.status;
    let supersededBy = m.supersededBy;
    let confirmedAt = m.confirmedAt;
    if (m.status === 'pending_confirmation') {
      if (resolution === 'adopt_new' || resolution === 'keep_both') {
        status = 'active';
        confirmedAt = now;
      } else {
        status = 'rejected';
      }
    } else if (m.status === 'disputed') {
      if (resolution === 'adopt_new') {
        status = 'superseded';
        supersededBy = newestNew?.id;
      } else {
        status = 'active';
      }
    }
    const next: MemoryRecord = {
      ...m,
      status,
      ...(supersededBy ? { supersededBy } : {}),
      ...(confirmedAt ? { confirmedAt } : {}),
      updatedAt: now,
      timeRange: { from: m.timeRange?.from ?? m.createdAt, to: now },
      conflict: m.conflict ? { ...m.conflict, status: 'resolved', resolution, resolvedAt: now } : m.conflict
    };
    upsertMemory(userId, next);
    updated.push(next);
  }
  auditMemoryAction('resolve_memory_conflict', userId, actor, {
    resourceType: 'memory_conflict',
    resourceId: id,
    detail: { resolution, affected: updated.length }
  });
  return updated;
}

type MemoryTombstoneInput = { kind: 'memory' | 'record'; targetId: string; ownerUserId: string; reason: string };

function memoryTombstoneEntries(userId: string, ids: string[], reason: string): MemoryTombstoneInput[] {
  const entries: MemoryTombstoneInput[] = [];
  for (const id of ids) {
    entries.push({ kind: 'memory', targetId: id, ownerUserId: userId, reason });
    entries.push({ kind: 'record', targetId: `memories:${id}`, ownerUserId: userId, reason });
  }
  return entries;
}

function tombstoneMemory(userId: string, id: string, reason: string): void {
  addTombstones(memoryTombstoneEntries(userId, [id], reason));
}

/** 删除单条记忆：被删记录参与中的待确认冲突自动取消（旧记忆恢复生效 / 待确认新记忆作废）。 */
export function deleteMemory(userId: string, id: string, actor?: MemoryActor): boolean {
  const existing = listRaw(userId).find((m) => m.id === id);
  const removed = deleteRecord(userId, 'memories', id, { bumpVersion: false }).removed;
  if (!removed) return false;
  tombstoneMemory(userId, id, 'memory_deleted');
  if (existing?.conflict && existing.conflict.status === 'pending') {
    const conflictId = existing.conflict.id;
    const now = nowIso();
    const others = listRaw(userId).filter(
      (m) => m.id !== id && m.conflict?.id === conflictId && m.conflict.status === 'pending'
    );
    for (const other of others) {
      const nextStatus: MemoryStatus =
        other.status === 'disputed' ? 'active' : other.status === 'pending_confirmation' ? 'rejected' : other.status;
      upsertMemory(userId, {
        ...other,
        status: nextStatus,
        updatedAt: now,
        conflict: { ...other.conflict!, status: 'resolved', resolution: 'cancelled', resolvedAt: now }
      });
    }
  }
  auditMemoryAction('delete_memory', userId, actor, {
    resourceType: 'memory',
    resourceId: id,
    detail: { scope: existing?.scope ?? 'unknown' }
  });
  return true;
}

export function clearMemories(userId: string, actor?: MemoryActor): number {
  const ids = listRaw(userId).map((m) => m.id);
  const result = clearCollection(userId, 'memories', { bumpVersion: false });
  if (ids.length > 0) addTombstones(memoryTombstoneEntries(userId, ids, 'memories_cleared'));
  auditMemoryAction('clear_memories', userId, actor, {
    resourceType: 'memory',
    detail: { scope: 'all', removed: result.removed }
  });
  return result.removed;
}

function matchesClassKey(m: MemoryRecord, classKeyRaw: string): boolean {
  const key = normalizeAliasKey(classKeyRaw);
  if (!key) return false;
  if (m.scope !== 'class' && m.scope !== 'child') return false;
  const candidates: string[] = [];
  for (const value of [m.classId, m.classType, m.classLabel]) {
    if (typeof value === 'string' && value.trim()) candidates.push(normalizeAliasKey(value));
  }
  if (m.classId?.startsWith('other:')) candidates.push(normalizeAliasKey(m.classId.slice(6)));
  if (m.classLabel) {
    const cleaned = m.classLabel.replace(/^其他班[（(]/, '').replace(/[）)]$/, '');
    if (cleaned.trim()) candidates.push(normalizeAliasKey(cleaned));
  }
  return candidates.includes(key);
}

/** 班级清空：删除该班级名下的班级记忆，以及绑定到该班级的同学记忆。 */
export function clearMemoriesByClass(userId: string, classKeyRaw: string, actor?: MemoryActor): number {
  const key = String(classKeyRaw ?? '').trim();
  if (!key) throw new MemoryError('INVALID_CLASS', '请指定要清空的班级。');
  const targets = listRaw(userId).filter((m) => matchesClassKey(m, key));
  let removed = 0;
  const clearedIds: string[] = [];
  for (const target of targets) {
    const res = deleteRecord(userId, 'memories', target.id, { bumpVersion: false });
    if (res.removed) {
      clearedIds.push(target.id);
      removed += 1;
    }
  }
  if (clearedIds.length > 0) addTombstones(memoryTombstoneEntries(userId, clearedIds, 'class_memories_cleared'));
  auditMemoryAction('clear_memories', userId, actor, {
    resourceType: 'class',
    resourceId: `*${normalizeAliasKey(key).length}`,
    detail: { scope: 'class', removed }
  });
  return removed;
}

/** 孩子清空：删除该化名名下所有同学记忆。 */
export function clearMemoriesByChild(userId: string, aliasRaw: string, actor?: MemoryActor): number {
  const key = normalizeAliasKey(String(aliasRaw ?? ''));
  if (!key) throw new MemoryError('INVALID_CHILD', '请指定要清空的孩子化名。');
  const targets = listRaw(userId).filter(
    (m) => m.scope === 'child' && normalizeAliasKey(m.childAlias ?? '') === key
  );
  let removed = 0;
  const clearedIds: string[] = [];
  for (const target of targets) {
    const res = deleteRecord(userId, 'memories', target.id, { bumpVersion: false });
    if (res.removed) {
      clearedIds.push(target.id);
      removed += 1;
    }
  }
  if (clearedIds.length > 0) addTombstones(memoryTombstoneEntries(userId, clearedIds, 'child_memories_cleared'));
  auditMemoryAction('clear_memories', userId, actor, {
    resourceType: 'child',
    resourceId: `*${key.length}`,
    detail: { scope: 'child', removed }
  });
  return removed;
}

/* --------------------------- 自动捕获与注入 --------------------------- */

const DO_NOT_REMEMBER_RE = new RegExp(
  [
    '不要记住',
    '不要记下来',
    '不要记下',
    '不要记录',
    '不要写进记忆',
    '不要写入记忆',
    '不要保存到记忆',
    '不要存进记忆',
    '不要记(?!者)',
    '不用记住',
    '不用记下',
    '不用记录',
    '不用记(?!者)',
    '不需要记住',
    '不需要记',
    '(?<!特)别记住',
    '(?<!特)别记下来',
    '(?<!特)别记下',
    '(?<!特)别记录',
    '(?<!特)别写进记忆',
    '(?<!特)别写入记忆',
    '(?<!特)别记(?!者|得|录)',
    '忘掉这',
    '忘记这',
    '忘掉刚才',
    '忘记刚才'
  ].join('|')
);
const REMEMBER_CMD_RE = /(?:请|帮我|你)?记住[：:，,\s]*([^\n]{2,200})/;

export function saysDoNotRemember(text: string): boolean {
  return DO_NOT_REMEMBER_RE.test(text || '');
}

/** 来源消息 ID：只保存不可逆哈希，不保存原文，也不含儿童信息。 */
export function makeSourceMessageId(sessionId: string | null | undefined, text: string): string {
  return `msg_${crypto.createHash('sha1').update(`${sessionId ?? ''}|${text ?? ''}`).digest('hex').slice(0, 12)}`;
}

/** 从教师一句话里识别“记住：xxx”，写入长期记忆（教师/班级/同学）。说“不要记住”时一律不写。 */
export function captureMemoryFromMessage(
  userId: string,
  text: string,
  opts: {
    sessionId?: string;
    classContext?: ClassContext;
    childAlias?: string;
    sourceMessageId?: string;
    sourceTitle?: string;
  } = {}
): MemoryRecord | null {
  const t = (text || '').trim();
  if (!t || saysDoNotRemember(t)) return null;
  const m = REMEMBER_CMD_RE.exec(t);
  if (!m) return null;
  // 只取“记住：”后面那件事本身；如果老师接着说了“然后帮我看看档案”等下一件事，切掉不并入记忆
  const raw = m[1]
    .split(/[，,]\s*(?=(?:然后|接着|顺便|并且|再帮我|再帮我|再帮|再改|再出|再生成))/)[0]
    .replace(/[，,。；;！!？?\s]+$/g, '')
    .trim();
  if (raw.length < 2) return null;

  const cc = opts.classContext;
  const confirmedCtx = cc && cc.status === 'confirmed' && cc.classType ? cc : null;
  const childAlias = (opts.childAlias || '').trim() || null;
  const hasClassWord = /(我们班|班级|班里|班上|本班|小班|中班|大班)/.test(raw);

  // 孩子归属优先：只要内容明确指向当前孩子（含化名），即使同时提到“我们班”，也算同学记忆并绑定班级，
  // 避免“我们班林林对花生过敏”被归到班级记忆后在全班任务里被召回。
  let scope: MemoryScope = 'teacher';
  if (childAlias && raw.includes(childAlias)) scope = 'child';
  else if (hasClassWord) scope = 'class';

  const classId = scope === 'class' || scope === 'child' ? classIdFromContext(confirmedCtx) : null;
  const classType = scope === 'class' || scope === 'child' ? (confirmedCtx?.classType ?? null) : null;
  const classLabel =
    scope === 'class'
      ? confirmedCtx
        ? classLabelFromContext(confirmedCtx)
        : raw.slice(0, 12)
      : scope === 'child' && confirmedCtx
        ? classLabelFromContext(confirmedCtx)
        : null;

  try {
    return addMemory(userId, {
      scope,
      content: raw,
      classId,
      classType,
      classLabel,
      childAlias: scope === 'child' ? childAlias : null,
      sourceSessionId: opts.sessionId ?? null,
      sourceMessageId: opts.sourceMessageId ?? makeSourceMessageId(opts.sessionId, t),
      sourceTitle: opts.sourceTitle ?? null,
      confidence: 0.85,
      sourceType: 'remember_command'
    });
  } catch (error) {
    if (error instanceof MemoryError) return null;
    throw error;
  }
}

/**
 * 会话记忆（自动摘要，单会话只保留一条，内容长度有硬上限，不会随会话变长无限增长）：
 * - 近期会话（≤12 条消息）保留最近 6 轮较完整内容
 * - 历史会话（更长）只生成带来源、数量和起止时间的摘要
 * - 本轮或历史里出现“不要记住 / 别记下来”的发言不入摘要（连同紧随其后的助手回复）
 * - 会话已删除或该会话记忆被删除/墓碑标记时不再生成
 */
export function rememberSessionContext(
  userId: string,
  input: {
    sessionId?: string;
    sessionTitle?: string;
    sessionUpdatedAt?: number;
    history: Array<{ role: 'user' | 'assistant'; content: string }>;
    message?: string;
    sourceMessageId?: string;
  }
): MemoryRecord | null {
  const sessionId = (input.sessionId || '').trim();
  if (!sessionId) return null;
  // 教师本轮明确说“不要记住”：不更新、不写入本轮会话摘要
  if (input.message && saysDoNotRemember(input.message)) return null;

  const rawTurns = [
    ...(input.history ?? []).map((h) => ({ role: h.role, content: String(h.content ?? '').trim() })),
    ...(input.message ? [{ role: 'user' as const, content: input.message.trim() }] : [])
  ].filter((t) => t.content);

  const turns: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  let skipNextAssistant = false;
  for (const turn of rawTurns) {
    if (turn.role === 'user' && saysDoNotRemember(turn.content)) {
      skipNextAssistant = true;
      continue;
    }
    if (turn.role === 'assistant' && skipNextAssistant) {
      skipNextAssistant = false;
      continue;
    }
    skipNextAssistant = false;
    turns.push(turn);
  }
  if (turns.length === 0) return null;

  const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n)}…`);
  const now = nowIso();
  const from = input.sessionUpdatedAt ? new Date(input.sessionUpdatedAt).toISOString() : now;
  const recent = turns.length <= 12;
  let content: string;
  if (recent) {
    const tail = turns.slice(-6).map((t) => `${t.role === 'user' ? '老师' : '助手'}：${clip(t.content, 70)}`);
    content = `近期会话（${turns.length} 条）：${tail.join('；')}`;
  } else {
    const first = turns[0];
    const last = turns[turns.length - 1];
    content = `历史会话摘要（共 ${turns.length} 条，${from.slice(0, 10)} 至 ${now.slice(0, 10)}）：开头“${clip(first.content, 40)}”，最近“${clip(last.content, 40)}”`;
  }
  content = content.length <= MAX_SESSION_MEMORY_CHARS ? content : `${content.slice(0, MAX_SESSION_MEMORY_CHARS - 1)}…`;

  const id = `mem_session_${crypto.createHash('sha1').update(`${userId}:${sessionId}`).digest('hex').slice(0, 10)}`;
  // 会话已删除或该会话记忆已被清除/墓碑标记：旧摘要不得通过再次规划或缓存导入复活
  if (isSessionTombstoned(userId, sessionId) || isRecordTombstoned(userId, 'memories', id)) return null;
  const existing = listRaw(userId).find((m) => m.id === id);

  const autoSensitivity = classifyMemorySensitivity('session', content, null);
  const sensitivity = existing ? maxSensitivity(existing.sensitivity, autoSensitivity) : autoSensitivity;
  // 高敏感会话摘要先挂起等确认；普通/敏感摘要立即生效（只在当前会话内召回）
  const status: MemoryStatus = sensitivity === 'highly_sensitive' ? 'pending_confirmation' : 'active';
  const lastTurn = turns[turns.length - 1];
  const record: MemoryRecord = {
    id,
    memoryId: id,
    scope: 'session',
    content,
    accountId: userId,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    classId: null,
    classType: null,
    classLabel: null,
    childAlias: null,
    sourceMessageId: input.sourceMessageId ?? makeSourceMessageId(sessionId, lastTurn?.content ?? ''),
    sourceSessionId: sessionId,
    ...(input.sessionTitle
      ? { sourceTitle: input.sessionTitle.slice(0, 60) }
      : existing?.sourceTitle
        ? { sourceTitle: existing.sourceTitle }
        : {}),
    timeRange: { from: existing?.timeRange?.from ?? from, to: now },
    confidence: 0.6,
    status,
    sensitivity,
    ...(status === 'active' && existing?.confirmedAt ? { confirmedAt: existing.confirmedAt } : {}),
    auto: true,
    sourceType: 'session_summary'
  };
  try {
    upsertRecord(userId, 'memories', record as unknown as { id: string }, { bumpVersion: false });
  } catch (error) {
    if (error instanceof Error && error.message === 'RECORD_TOMBSTONED') return null;
    throw error;
  }
  return record;
}

/**
 * 规划器注入：只取与当前账号/班级/孩子/会话相关、且处于 active 状态的记忆，总长度 ≤600 字。
 * - teacher：只注入非高敏感的教师偏好
 * - class：只有当前会话班型已确认且 classId 完全一致时才注入
 * - child：化名一致；带 classId 的孩子记忆还要求当前 classId 一致（旧数据无 classId 时按化名兼容）
 * - session：只注入当前会话自己的摘要
 */
export function buildMemoryContext(
  userId: string,
  opts: { sessionId?: string; classContext?: ClassContext; childAlias?: string } = {}
): string {
  const all = sortByUpdatedDesc(listRaw(userId).filter((m) => m.status === 'active'));
  if (all.length === 0) return '';
  const currentClassId = classIdFromContext(opts.classContext);
  const childKey = normalizeAliasKey(opts.childAlias || '');

  const pick = (
    scope: MemoryScope,
    limit: number,
    predicate?: (m: MemoryRecord) => boolean
  ): MemoryRecord[] =>
    all
      .filter((m) => m.scope === scope && (!predicate || predicate(m)))
      .slice(0, limit);

  const teacher = pick('teacher', 4, (m) => m.sensitivity !== 'highly_sensitive');
  const klass = currentClassId ? pick('class', 3, (m) => m.classId === currentClassId) : [];
  const child = childKey
    ? pick('child', 3, (m) => {
        if (normalizeAliasKey(m.childAlias ?? '') !== childKey) return false;
        // 明确绑定了班级的孩子记忆：必须当前班级一致才召回（当前班级未知时不召回，避免同化名串班）
        if (m.classId) return currentClassId !== null && m.classId === currentClassId;
        // 旧数据没有 classId：按化名兼容召回
        return true;
      })
    : [];
  const session = opts.sessionId
    ? pick('session', 1, (m) => m.sourceSessionId === opts.sessionId)
    : [];

  const lines: string[] = [];
  const label: Record<MemoryScope, string> = {
    teacher: '老师偏好',
    class: '班级记忆',
    child: '同学记忆',
    session: '当前会话记忆'
  };
  for (const group of [teacher, klass, child, session]) {
    for (const m of group) {
      const line = `- [${label[m.scope]}] ${m.content}`;
      lines.push(line);
    }
  }
  if (lines.length === 0) return '';
  let text = '';
  for (const line of lines) {
    if ((text + line).length > MAX_CONTEXT_CHARS) break;
    text += `${line}\n`;
  }
  return text.trim();
}