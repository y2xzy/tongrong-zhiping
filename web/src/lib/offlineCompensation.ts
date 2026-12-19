import type { ChatMessage, ChatSession } from '@shared/types';

/**
 * D2 离线补偿队列（短期、按账号 + sessionId 隔离、localStorage）。
 * 仅保存含助手计划消息（assistant.runId）的会话快照；计划消息的幂等键固定为 `assistant-plan:<runId>`。
 * 页面重新加载后与服务器工作区按消息 id / runId 去重合并，重新 PUT 成功后才清除本地补偿数据。
 */
const STORAGE_PREFIX = 'trzp_offline_comp_v1:';

export interface OfflineCompensationEntry {
  sessionId: string;
  updatedAt: number;
  /** 稳定幂等键：assistant-plan:<runId>，每个 run 一条 */
  idempotencyKeys: string[];
  session: ChatSession;
}

interface OfflineCompensationEnvelope {
  version: 1;
  entries: Record<string, OfflineCompensationEntry>;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {
    // ignore
  }
  return null;
}

export function offlineCompensationStorageKey(accountId: string): string {
  return `${STORAGE_PREFIX}${accountId}`;
}

export function assistantPlanIdempotencyKey(runId: string): string {
  return `assistant-plan:${runId}`;
}

function readEnvelope(accountId: string, storage = defaultStorage()): OfflineCompensationEnvelope {
  if (!accountId || !storage) return { version: 1, entries: {} };
  try {
    const raw = storage.getItem(offlineCompensationStorageKey(accountId));
    if (!raw) return { version: 1, entries: {} };
    const parsed = JSON.parse(raw) as Partial<OfflineCompensationEnvelope>;
    const entries: Record<string, OfflineCompensationEntry> = {};
    if (parsed && parsed.entries && typeof parsed.entries === 'object') {
      for (const [sessionId, item] of Object.entries(parsed.entries)) {
        if (!item || typeof item !== 'object') continue;
        const candidate = item as OfflineCompensationEntry;
        if (!candidate.session || candidate.sessionId !== sessionId) continue;
        entries[sessionId] = candidate;
      }
    }
    return { version: 1, entries };
  } catch {
    return { version: 1, entries: {} };
  }
}

function writeEnvelope(accountId: string, envelope: OfflineCompensationEnvelope, storage = defaultStorage()): void {
  if (!accountId || !storage) return;
  try {
    const key = offlineCompensationStorageKey(accountId);
    if (Object.keys(envelope.entries).length === 0) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(envelope));
  } catch {
    // localStorage 不可用/已满时忽略，不阻塞主流程
  }
}

/** 去掉图片和重物（画布 artifact），补偿只保存恢复计划卡与摘要所需的最小会话内容。 */
function sanitizeSessionForCompensation(session: ChatSession): ChatSession {
  return {
    ...session,
    activeArtifact: undefined,
    messages: session.messages.map((msg) => ({
      ...msg,
      photoDataUrl: undefined,
      attachmentName: undefined,
      artifact: undefined
    }))
  };
}

export function sessionAssistantPlanKeys(session: ChatSession): string[] {
  const keys = new Set<string>();
  for (const msg of session.messages) {
    const runId = msg.assistant?.runId;
    if (runId) keys.add(assistantPlanIdempotencyKey(runId));
  }
  return Array.from(keys);
}

export function readOfflineCompensation(accountId: string, storage = defaultStorage()): OfflineCompensationEntry[] {
  return Object.values(readEnvelope(accountId, storage).entries).sort((a, b) => a.updatedAt - b.updatedAt);
}

/**
 * 把当前含助手计划消息的会话写入补偿区；同时清理已不存在/不再含计划消息的旧条目。
 * 每次会话变化（含任务状态/最终摘要更新）都会刷新同一 sessionId 条目，覆盖为最新快照。
 */
export function syncOfflineCompensation(
  accountId: string,
  sessions: ChatSession[],
  storage = defaultStorage()
): number {
  if (!accountId || !storage) return 0;
  const envelope = readEnvelope(accountId, storage);
  const nextEntries: Record<string, OfflineCompensationEntry> = {};
  let count = 0;
  for (const session of sessions) {
    if (!session || typeof session.id !== 'string') continue;
    const keys = sessionAssistantPlanKeys(session);
    if (keys.length === 0) continue;
    const previous = envelope.entries[session.id];
    const updatedAt = Math.max(Number(session.updatedAt || 0), previous?.updatedAt || 0);
    nextEntries[session.id] = {
      sessionId: session.id,
      updatedAt,
      idempotencyKeys: keys,
      session: sanitizeSessionForCompensation({ ...session, updatedAt })
    };
    count += 1;
  }
  writeEnvelope(accountId, { version: 1, entries: nextEntries }, storage);
  return count;
}

/** 服务端保存成功后清除对应会话的补偿条目；仅当服务端保存的快照不旧于本地补偿时才清除。 */
export function clearOfflineCompensationForSessions(
  accountId: string,
  savedSessions: Array<Pick<ChatSession, 'id' | 'updatedAt'>>,
  storage = defaultStorage()
): void {
  if (!accountId || !storage) return;
  const envelope = readEnvelope(accountId, storage);
  let changed = false;
  for (const saved of savedSessions) {
    if (!saved || typeof saved.id !== 'string') continue;
    const entry = envelope.entries[saved.id];
    if (!entry) continue;
    const savedUpdatedAt = Number(saved.updatedAt || 0);
    if (entry.updatedAt <= savedUpdatedAt) {
      delete envelope.entries[saved.id];
      changed = true;
    }
  }
  if (changed) writeEnvelope(accountId, envelope, storage);
}

function statusRank(status: string | undefined): number {
  switch (status) {
    case 'completed':
    case 'partially_completed':
    case 'failed':
    case 'cancelled':
      return 3;
    case 'awaiting_confirmation':
    case 'needs_input':
    case 'paused':
      return 2;
    case 'running':
    case 'queued':
    case 'planned':
      return 1;
    default:
      return 0;
  }
}

function mergeSameMessage(serverMsg: ChatMessage, pendingMsg: ChatMessage): ChatMessage {
  const serverRank = statusRank(serverMsg.assistant?.status);
  const pendingRank = statusRank(pendingMsg.assistant?.status);
  // 服务端已是终态而本地补偿还是旧的非终态时，以服务端为准，避免回退进度
  if (serverRank > pendingRank) return serverMsg;
  const usePending = pendingRank > serverRank || Boolean(pendingMsg.content?.trim()) || pendingMsg.assistant?.replyText !== undefined;
  if (!usePending) return serverMsg;
  return {
    ...serverMsg,
    ...pendingMsg,
    content: pendingMsg.content?.trim() ? pendingMsg.content : serverMsg.content,
    assistant: pendingMsg.assistant
      ? { ...serverMsg.assistant, ...pendingMsg.assistant }
      : serverMsg.assistant
  };
}

function mergeSessionMessages(serverMessages: ChatMessage[], pendingMessages: ChatMessage[]): ChatMessage[] {
  const result: ChatMessage[] = serverMessages.map((m) => ({ ...m }));
  const indexById = new Map<string, number>();
  const indexByRunId = new Map<string, number>();
  result.forEach((m, idx) => {
    if (m.id) indexById.set(m.id, idx);
    if (m.assistant?.runId) indexByRunId.set(m.assistant.runId, idx);
  });
  for (const pendingMsg of pendingMessages) {
    const runId = pendingMsg.assistant?.runId;
    const existingIndex =
      (pendingMsg.id ? indexById.get(pendingMsg.id) : undefined) ??
      (runId ? indexByRunId.get(runId) : undefined);
    if (existingIndex !== undefined) {
      result[existingIndex] = mergeSameMessage(result[existingIndex], pendingMsg);
      if (result[existingIndex].id) indexById.set(result[existingIndex].id, existingIndex);
      if (result[existingIndex].assistant?.runId) indexByRunId.set(result[existingIndex].assistant!.runId, existingIndex);
    } else {
      const nextIdx = result.length;
      result.push(pendingMsg);
      if (pendingMsg.id) indexById.set(pendingMsg.id, nextIdx);
      if (runId) indexByRunId.set(runId, nextIdx);
    }
  }
  return result;
}

export interface RestoredOfflineCompensation {
  sessions: ChatSession[];
  restoredCount: number;
  idempotencyKeys: string[];
}

/**
 * 将本地补偿合并进服务端工作区会话：
 * - 按 sessionId 对齐；消息按 id 与 assistant.runId 双重去重，同一 run 只保留一条计划消息；
 * - 只恢复会话消息/摘要/标题，不覆盖服务端已挂载画布与其它账号数据。
 */
export function mergeOfflineCompensationIntoSessions(
  accountId: string,
  serverSessions: ChatSession[],
  storage = defaultStorage()
): RestoredOfflineCompensation {
  const entries = readOfflineCompensation(accountId, storage);
  if (entries.length === 0) return { sessions: serverSessions, restoredCount: 0, idempotencyKeys: [] };
  const keys = new Set<string>();
  const sessions = serverSessions.map((s) => ({ ...s }));
  let restoredCount = 0;
  for (const entry of entries) {
    const pending = entry.session;
    if (!pending || !pending.id) continue;
    for (const key of entry.idempotencyKeys ?? []) keys.add(key);
    const idx = sessions.findIndex((s) => s.id === entry.sessionId);
    if (idx < 0) {
      sessions.push(pending);
      restoredCount += 1;
      continue;
    }
    const server = sessions[idx];
    sessions[idx] = {
      ...server,
      title: server.kind === 'assistant' ? server.title : server.title && server.title !== '新对话' ? server.title : pending.title,
      ...(server.childAlias ? {} : pending.childAlias ? { childAlias: pending.childAlias } : {}),
      messages: mergeSessionMessages(server.messages, pending.messages),
      updatedAt: Math.max(Number(server.updatedAt || 0), Number(pending.updatedAt || 0))
    };
    restoredCount += 1;
  }
  return { sessions, restoredCount, idempotencyKeys: Array.from(keys) };
}