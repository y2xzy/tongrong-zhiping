import crypto from 'node:crypto';
import {
  clearCollection,
  deleteRecord,
  getWorkspace,
  upsertRecord
} from '../workspace/store';
import type { ClassContext } from '../../shared/classContext';
import { CLASS_TYPE_LABELS } from '../../shared/classContext';

/**
 * 分层记忆（全部按账号隔离，存服务端工作区 memories 集合）：
 * - teacher：教师长期偏好/做法
 * - class：班级记忆（绑定 classType / classLabel）
 * - child：同学记忆（绑定 childAlias 化名）
 * - session：当前/历史会话记忆（近期保留较完整内容，历史会话只留带来源和时间范围的摘要）
 * 红线：教师说“不要记住 / 别记下来”时，不写入任何长期记忆（teacher/class/child）。
 */

export type MemoryScope = 'teacher' | 'class' | 'child' | 'session';

export const MEMORY_SCOPES: MemoryScope[] = ['teacher', 'class', 'child', 'session'];

export interface MemoryRecord {
  id: string;
  scope: MemoryScope;
  content: string;
  createdAt: string;
  updatedAt: string;
  sourceSessionId?: string;
  /** session 记忆的来源标题与时间范围 */
  sourceTitle?: string;
  timeRange?: { from: string; to: string };
  classType?: string | null;
  classLabel?: string | null;
  childAlias?: string | null;
  /** 服务端自动归纳（会话记忆）标记，便于界面区分 */
  auto?: boolean;
}

const MAX_CONTENT_CHARS = 300;
const MAX_CONTEXT_CHARS = 600;
const MAX_SESSION_MEMORY_CHARS = 400;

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

function listRaw(userId: string): MemoryRecord[] {
  const ws = getWorkspace(userId);
  return (ws.memories as unknown as MemoryRecord[]).filter(
    (m) => m && typeof m.id === 'string' && typeof m.content === 'string'
  );
}

export function listMemories(userId: string): MemoryRecord[] {
  return listRaw(userId).slice().sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
}

export interface AddMemoryInput {
  scope?: unknown;
  content?: unknown;
  classType?: unknown;
  classLabel?: unknown;
  childAlias?: unknown;
  sourceSessionId?: unknown;
  sourceTitle?: unknown;
  timeRange?: unknown;
  auto?: boolean;
}

function sanitizeInput(input: AddMemoryInput): {
  scope: MemoryScope;
  content: string;
  classType: string | null;
  classLabel: string | null;
  childAlias: string | null;
} {
  const scope = MEMORY_SCOPES.includes(input.scope as MemoryScope) ? (input.scope as MemoryScope) : null;
  if (!scope) throw new MemoryError('INVALID_SCOPE', '记忆范围不对。');
  const content = typeof input.content === 'string' ? input.content.replace(/\s+/g, ' ').trim().slice(0, MAX_CONTENT_CHARS) : '';
  if (content.length < 2) throw new MemoryError('INVALID_CONTENT', '请填写要记住的内容（2–300 字）。');
  const classType = typeof input.classType === 'string' && input.classType ? input.classType.slice(0, 20) : null;
  const classLabel = typeof input.classLabel === 'string' && input.classLabel.trim() ? input.classLabel.trim().slice(0, 30) : null;
  const childAlias = typeof input.childAlias === 'string' && input.childAlias.trim() ? input.childAlias.trim().slice(0, 20) : null;
  return { scope, content, classType, classLabel, childAlias };
}

export function addMemory(userId: string, input: AddMemoryInput): MemoryRecord {
  const clean = sanitizeInput(input);
  const now = nowIso();
  const record: MemoryRecord = {
    id: `mem_${crypto.randomBytes(6).toString('hex')}`,
    scope: clean.scope,
    content: clean.content,
    createdAt: now,
    updatedAt: now,
    ...(typeof input.sourceSessionId === 'string' && input.sourceSessionId ? { sourceSessionId: input.sourceSessionId.slice(0, 80) } : {}),
    ...(typeof input.sourceTitle === 'string' && input.sourceTitle ? { sourceTitle: input.sourceTitle.slice(0, 60) } : {}),
    ...(input.timeRange && typeof input.timeRange === 'object' ? { timeRange: input.timeRange as { from: string; to: string } } : {}),
    ...(clean.classType ? { classType: clean.classType } : {}),
    ...(clean.classLabel ? { classLabel: clean.classLabel } : {}),
    ...(clean.childAlias ? { childAlias: clean.childAlias } : {}),
    ...(input.auto === true ? { auto: true } : {})
  };
  upsertRecord(userId, 'memories', record as unknown as { id: string }, { bumpVersion: false });
  return record;
}

export function updateMemory(userId: string, id: string, patch: { content?: unknown }): MemoryRecord {
  const existing = listRaw(userId).find((m) => m.id === id);
  if (!existing) throw new MemoryError('NOT_FOUND', '找不到这条记忆。');
  const content =
    patch.content !== undefined
      ? typeof patch.content === 'string'
        ? patch.content.replace(/\s+/g, ' ').trim().slice(0, MAX_CONTENT_CHARS)
        : ''
      : existing.content;
  if (content.length < 2) throw new MemoryError('INVALID_CONTENT', '记忆内容不能为空（至少 2 个字）。');
  const next: MemoryRecord = { ...existing, content, updatedAt: nowIso() };
  upsertRecord(userId, 'memories', next as unknown as { id: string }, { bumpVersion: false });
  return next;
}

export function deleteMemory(userId: string, id: string): boolean {
  return deleteRecord(userId, 'memories', id, { bumpVersion: false }).removed;
}

export function clearMemories(userId: string): number {
  return clearCollection(userId, 'memories', { bumpVersion: false }).removed;
}

/* --------------------------- 自动捕获与注入 --------------------------- */

const DO_NOT_REMEMBER_RE = /(不要记住|别记住|不要记下来|别记下来|不要记录|别记录|别写进记忆|不要写进记忆|忘掉|忘记这)/;
const REMEMBER_CMD_RE = /(?:请|帮我|你)?记住[：:，,\s]*([^\n]{2,200})/;

export function saysDoNotRemember(text: string): boolean {
  return DO_NOT_REMEMBER_RE.test(text || '');
}

/** 从教师一句话里识别“记住：xxx”，写入长期记忆（教师/班级/同学）。说“不要记住”时一律不写。 */
export function captureMemoryFromMessage(
  userId: string,
  text: string,
  opts: { sessionId?: string; classContext?: ClassContext; childAlias?: string } = {}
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

  let scope: MemoryScope = 'teacher';
  if (/(我们班|班级|班里|班上|本班|小班|中班|大班)/.test(raw)) scope = 'class';
  else if (opts.childAlias && raw.includes(opts.childAlias)) scope = 'child';

  const cc = opts.classContext;
  const classType = scope === 'class' && cc?.classType ? cc.classType : null;
  const classLabel = scope === 'class' ? (cc?.classType ? CLASS_TYPE_LABELS[cc.classType] : raw.slice(0, 12)) : null;
  return addMemory(userId, {
    scope,
    content: raw,
    classType,
    classLabel,
    childAlias: scope === 'child' ? (opts.childAlias ?? null) : null,
    sourceSessionId: opts.sessionId ?? null
  });
}

/**
 * 会话记忆：
 * - 近期会话（≤12 条消息）保留最近 6 轮较完整内容
 * - 历史会话（更长）只生成带来源和时间范围的摘要
 * 同一会话只保留一条（按 sourceSessionId 覆盖更新）。
 */
export function rememberSessionContext(
  userId: string,
  input: {
    sessionId?: string;
    sessionTitle?: string;
    sessionUpdatedAt?: number;
    history: Array<{ role: 'user' | 'assistant'; content: string }>;
    message?: string;
  }
): MemoryRecord | null {
  const sessionId = (input.sessionId || '').trim();
  if (!sessionId) return null;
  const turns = [
    ...(input.history ?? []).map((h) => ({ role: h.role, content: String(h.content ?? '').trim() })),
    ...(input.message ? [{ role: 'user' as const, content: input.message.trim() }] : [])
  ].filter((t) => t.content);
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
  content = clip(content, MAX_SESSION_MEMORY_CHARS);

  const id = `mem_session_${crypto.createHash('sha1').update(`${userId}:${sessionId}`).digest('hex').slice(0, 10)}`;
  const existing = listRaw(userId).find((m) => m.id === id);
  const record: MemoryRecord = {
    id,
    scope: 'session',
    content,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    sourceSessionId: sessionId,
    ...(input.sessionTitle ? { sourceTitle: input.sessionTitle.slice(0, 60) } : {}),
    timeRange: { from: existing?.timeRange?.from ?? from, to: now },
    auto: true
  };
  upsertRecord(userId, 'memories', record as unknown as { id: string }, { bumpVersion: false });
  return record;
}

/** 规划器注入：只取与当前账号/班级/同学/会话相关的记忆，总长度 ≤600 字。 */
export function buildMemoryContext(
  userId: string,
  opts: { sessionId?: string; classContext?: ClassContext; childAlias?: string } = {}
): string {
  const all = listMemories(userId);
  if (all.length === 0) return '';
  const cc = opts.classContext;
  const classType = cc && cc.status === 'confirmed' ? cc.classType : null;
  const childAlias = (opts.childAlias || '').trim();

  const pick = (scope: MemoryScope, limit: number, predicate?: (m: MemoryRecord) => boolean): MemoryRecord[] =>
    all
      .filter((m) => m.scope === scope && (!predicate || predicate(m)))
      .slice(0, limit);

  const teacher = pick('teacher', 4);
  const klass = classType
    ? pick('class', 3, (m) => m.classType === classType || Boolean(cc?.className && m.classLabel === cc.className))
    : [];
  const child = childAlias ? pick('child', 3, (m) => m.childAlias === childAlias) : [];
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