import fs from 'node:fs';
import path from 'node:path';
import { getRunsDir, getUsersDir } from '../auth/paths';
import { runStore } from '../assistant/runStore';
import { exportFilePath, exportsDirForUser } from '../assistant/tools/exportDoc';
import { isExecutionActive, requestCancelActiveRun, waitForExecution } from '../assistant/runManager';
import { getPersonalFilePath, removePersonalEntriesMatching } from '../kb/adminStore';
import {
  WORKSPACE_COLLECTIONS,
  getWorkspace,
  listAllRecords,
  mutateWorkspace,
  workspaceFilePath,
  type WorkspaceCollection,
  type WorkspaceRecordBase
} from '../workspace/store';
import { appendPrivacyAudit } from './audit';
import { addTombstones, normalizeAliasKey, type TombstoneKind } from './tombstones';
import type { AssistantRun } from '../../shared/assistant/types';

export interface DeletionActor {
  id: string;
  username?: string;
}

export interface DeletionCounts {
  sessions: number;
  archives: number;
  savedPlans: number;
  memories: number;
  feedbacks: number;
  interactionLogs: number;
  runs: number;
  exports: number;
  personalKbDocs: number;
}

const EXPORT_ID_RE = /exp_[0-9a-f]{12}/g;

function emptyCounts(): DeletionCounts {
  return {
    sessions: 0,
    archives: 0,
    savedPlans: 0,
    memories: 0,
    feedbacks: 0,
    interactionLogs: 0,
    runs: 0,
    exports: 0,
    personalKbDocs: 0
  };
}

function safeUserDir(userId: string): string {
  return userId.replace(/[^A-Za-z0-9_-]/g, '_');
}

function runFilePath(userId: string, runId: string): string {
  return path.join(getRunsDir(), safeUserDir(userId), `${runId}.json`);
}

function recordText(record: unknown): string {
  try {
    return JSON.stringify(record ?? '').toLowerCase();
  } catch {
    return '';
  }
}

function recordId(record: WorkspaceRecordBase): string {
  return typeof record.id === 'string' ? record.id : '';
}

function collectExportIds(run: AssistantRun): string[] {
  const raw = recordText(run);
  const matches = raw.match(EXPORT_ID_RE);
  return matches ? Array.from(new Set(matches)) : [];
}

function removeExportFiles(userId: string, exportIds: Iterable<string>): string[] {
  const removed: string[] = [];
  for (const exportId of exportIds) {
    if (!/^exp_[0-9a-f]{12}$/.test(exportId)) continue;
    let removedOne = false;
    for (const ext of ['md', 'txt'] as const) {
      try {
        const file = exportFilePath(userId, exportId, ext);
        if (fs.existsSync(file)) {
          fs.rmSync(file, { force: true });
          removedOne = true;
          removed.push(exportId);
        }
      } catch {
        // ignore invalid path
      }
    }
    if (!removedOne && !removed.includes(exportId)) {
      // 已被清理的导出也补墓碑，避免旧链接再次命中
      removed.push(exportId);
    }
  }
  return removed;
}

/** 删除包含指定关键字的当前账号导出文件（如删除孩子/班级时清理相关导出）。 */
function removeExportFilesContaining(userId: string, needle: string): string[] {
  const dir = exportsDirForUser(userId);
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const removed: string[] = [];
  const lower = needle.toLowerCase();
  for (const name of names) {
    if (!/^exp_[0-9a-f]{12}\.(md|txt)$/.test(name)) continue;
    const file = path.join(dir, name);
    try {
      const content = fs.readFileSync(file, 'utf8').toLowerCase();
      if (content.includes(lower)) {
        fs.rmSync(file, { force: true });
        removed.push(name.slice(0, -3));
      }
    } catch {
      // ignore unreadable file
    }
  }
  return removed;
}

async function cleanupRuns(
  userId: string,
  predicate: (run: AssistantRun) => boolean,
  tombstoneReason: string
): Promise<{ runs: number; exportIds: string[] }> {
  let runs: AssistantRun[];
  try {
    runs = await runStore.listByUser(userId);
  } catch {
    runs = [];
  }
  const exportIds = new Set<string>();
  const tombstones: Array<{ kind: TombstoneKind; targetId: string; ownerUserId: string; reason?: string }> = [];
  let removed = 0;
  for (const run of runs) {
    if (!predicate(run)) continue;
    if (isExecutionActive(run.runId)) {
      requestCancelActiveRun(run.runId, tombstoneReason);
      await waitForExecution(run.runId, 6000).catch(() => undefined);
    }
    for (const id of collectExportIds(run)) exportIds.add(id);
    tombstones.push({ kind: 'run', targetId: run.runId, ownerUserId: userId, reason: tombstoneReason });
    try {
      fs.rmSync(runFilePath(userId, run.runId), { force: true });
    } catch {
      // 墓碑足以阻止读取与恢复
    }
    removed += 1;
  }
  addTombstones(tombstones);
  return { runs: removed, exportIds: Array.from(exportIds) };
}

function addRemovedRecordTombstones(
  userId: string,
  removed: Array<{ collection: WorkspaceCollection; id: string }>,
  reason: string
): Array<{ kind: TombstoneKind; targetId: string; ownerUserId: string; reason?: string }> {
  const out: Array<{ kind: TombstoneKind; targetId: string; ownerUserId: string; reason?: string }> = [];
  for (const item of removed) {
    if (item.collection === 'sessions') {
      out.push({ kind: 'session', targetId: item.id, ownerUserId: userId, reason });
    }
    if (item.collection === 'memories') {
      out.push({ kind: 'memory', targetId: item.id, ownerUserId: userId, reason });
    }
    if (item.collection === 'feedbacks') {
      out.push({ kind: 'feedback', targetId: item.id, ownerUserId: userId, reason });
    }
    out.push({ kind: 'record', targetId: `${item.collection}:${item.id}`, ownerUserId: userId, reason });
  }
  return out;
}

/** 查找某条工作区记录属于哪个账号（仅服务端内部用于越权审计，不向请求方返回）。 */
export function findWorkspaceRecordOwner(collection: WorkspaceCollection, recordId: string): string | null {
  for (const record of listAllRecords(collection)) {
    if (record.id === recordId && typeof record.ownerUserId === 'string') return record.ownerUserId;
  }
  return null;
}

export interface DeleteSessionResult {
  deleted: DeletionCounts;
  tombstoneCount: number;
}

export async function deleteSessionData(
  userId: string,
  sessionId: string,
  actor: DeletionActor
): Promise<DeleteSessionResult | null> {
  const id = sessionId.trim();
  if (!id) return null;
  const ws = getWorkspace(userId);
  if (!ws.sessions.some((session) => session.id === id)) return null;

  const counts = emptyCounts();
  const removedRecords: Array<{ collection: WorkspaceCollection; id: string }> = [];
  mutateWorkspace(userId, (workspace) => {
    const sessions = workspace.sessions as WorkspaceRecordBase[];
    const nextSessions = sessions.filter((session) => session.id !== id);
    counts.sessions = sessions.length - nextSessions.length;
    for (const session of sessions) {
      if (session.id === id) removedRecords.push({ collection: 'sessions', id });
    }
    workspace.sessions = nextSessions;

    const memories = workspace.memories as WorkspaceRecordBase[];
    const nextMemories = memories.filter((memory) => {
      const match = memory.scope === 'session' && memory.sourceSessionId === id;
      if (match) removedRecords.push({ collection: 'memories', id: recordId(memory) });
      return !match;
    });
    counts.memories = memories.length - nextMemories.length;
    workspace.memories = nextMemories;

    const feedbacks = workspace.feedbacks as WorkspaceRecordBase[];
    const nextFeedbacks = feedbacks.filter((feedback) => {
      const match = feedback.sessionId === id;
      if (match) removedRecords.push({ collection: 'feedbacks', id: recordId(feedback) });
      return !match;
    });
    counts.feedbacks = feedbacks.length - nextFeedbacks.length;
    workspace.feedbacks = nextFeedbacks;
  });

  const tombstones = addRemovedRecordTombstones(userId, removedRecords, 'session_deleted');
  tombstones.push({ kind: 'session', targetId: id, ownerUserId: userId, reason: 'session_deleted' });

  const runResult = await cleanupRuns(userId, (run) => run.conversationId === id, 'session_deleted');
  counts.runs = runResult.runs;
  const exportIds = new Set<string>(runResult.exportIds);
  const removedExports = removeExportFiles(userId, exportIds);
  counts.exports = removedExports.length;
  for (const exportId of exportIds) {
    tombstones.push({ kind: 'export', targetId: exportId, ownerUserId: userId, reason: 'session_deleted' });
  }
  const added = addTombstones(tombstones);
  appendPrivacyAudit({
    action: 'delete_session',
    actorUserId: actor.id,
    actorUsername: actor.username,
    ownerUserId: userId,
    resourceType: 'session',
    resourceId: id,
    outcome: 'allowed',
    detail: { ...counts, tombstones: added }
  });
  return { deleted: counts, tombstoneCount: added };
}

export async function deleteChildData(userId: string, aliasRaw: string, actor: DeletionActor): Promise<DeleteSessionResult> {
  const aliasKey = normalizeAliasKey(aliasRaw);
  const counts = emptyCounts();
  if (!aliasKey) {
    appendPrivacyAudit({
      action: 'delete_child',
      actorUserId: actor.id,
      actorUsername: actor.username,
      ownerUserId: userId,
      resourceType: 'child',
      resourceId: 'empty',
      outcome: 'denied',
      detail: { reason: 'empty_alias' }
    });
    return { deleted: counts, tombstoneCount: 0 };
  }
  const removedRecords: Array<{ collection: WorkspaceCollection; id: string }> = [];
  const removedSessionIds = new Set<string>();

  mutateWorkspace(userId, (workspace) => {
    for (const collection of WORKSPACE_COLLECTIONS) {
      const list = workspace[collection] as WorkspaceRecordBase[];
      const kept: WorkspaceRecordBase[] = [];
      for (const record of list) {
        const text = recordText(record);
        const childField = typeof record.childAlias === 'string' ? normalizeAliasKey(record.childAlias) : '';
        const match = childField === aliasKey || (aliasKey.length > 0 && text.includes(aliasKey));
        if (!match) {
          kept.push(record);
          continue;
        }
        const id = recordId(record);
        removedRecords.push({ collection, id });
        if (collection === 'sessions') removedSessionIds.add(id);
        if (collection === 'archives') counts.archives += 1;
        else if (collection === 'savedPlans') counts.savedPlans += 1;
        else if (collection === 'memories') counts.memories += 1;
        else if (collection === 'feedbacks') counts.feedbacks += 1;
        else if (collection === 'interactionLogs') counts.interactionLogs += 1;
        else if (collection === 'sessions') counts.sessions += 1;
      }
      (workspace[collection] as WorkspaceRecordBase[]) = kept;
    }
  });

  const tombstones = addRemovedRecordTombstones(userId, removedRecords, 'child_deleted');
  if (aliasKey) tombstones.push({ kind: 'child', targetId: aliasKey, ownerUserId: userId, reason: 'child_deleted' });
  for (const sessionId of removedSessionIds) {
    tombstones.push({ kind: 'session', targetId: sessionId, ownerUserId: userId, reason: 'child_deleted' });
  }

  const runResult = await cleanupRuns(
    userId,
    (run) => (run.conversationId ? removedSessionIds.has(run.conversationId) : false) || recordText(run).includes(aliasKey),
    'child_deleted'
  );
  counts.runs = runResult.runs;
  const exportIds = new Set<string>(runResult.exportIds);
  for (const exportId of removeExportFilesContaining(userId, aliasKey)) exportIds.add(exportId);
  const removedExports = removeExportFiles(userId, exportIds);
  counts.exports = removedExports.length;
  for (const exportId of exportIds) {
    tombstones.push({ kind: 'export', targetId: exportId, ownerUserId: userId, reason: 'child_deleted' });
  }
  if (aliasKey) {
    try {
      const kbRemoved = removePersonalEntriesMatching(
        userId,
        (entry) =>
          `${entry.title ?? ''} ${entry.content ?? ''} ${entry.docTitle ?? ''}`.toLowerCase().includes(aliasKey)
      );
      counts.personalKbDocs = kbRemoved.removedDocs;
      for (const docId of kbRemoved.docIds) {
        tombstones.push({ kind: 'kb_personal', targetId: docId, ownerUserId: userId, reason: 'child_deleted' });
      }
    } catch {
      // 个人库不存在时忽略
    }
  }
  const added = addTombstones(tombstones);
  appendPrivacyAudit({
    action: 'delete_child',
    actorUserId: actor.id,
    actorUsername: actor.username,
    ownerUserId: userId,
    resourceType: 'child',
    resourceId: aliasKey ? `*${aliasKey.length}` : 'empty',
    outcome: 'allowed',
    detail: { ...counts, tombstones: added }
  });
  return { deleted: counts, tombstoneCount: added };
}

function matchesClass(record: WorkspaceRecordBase | AssistantRun, key: string): boolean {
  if (!key) return false;
  const rec = record as unknown as Record<string, unknown>;
  const sources: Array<unknown> = [
    rec.classType,
    rec.classLabel,
    rec.className,
    rec.classKey,
    rec.classContext
  ];
  for (const source of sources) {
    if (typeof source === 'string' && normalizeAliasKey(source) === key) return true;
    if (source && typeof source === 'object') {
      const ctx = source as Record<string, unknown>;
      for (const field of ['classType', 'classLabel', 'className', 'classKey']) {
        if (typeof ctx[field] === 'string' && normalizeAliasKey(String(ctx[field])) === key) return true;
      }
    }
  }
  return recordText(record).includes(key);
}

export async function deleteClassData(
  userId: string,
  classKeyRaw: string,
  actor: DeletionActor
): Promise<DeleteSessionResult> {
  const classKey = normalizeAliasKey(classKeyRaw);
  const counts = emptyCounts();
  const removedRecords: Array<{ collection: WorkspaceCollection; id: string }> = [];
  const removedSessionIds = new Set<string>();

  mutateWorkspace(userId, (workspace) => {
    for (const collection of WORKSPACE_COLLECTIONS) {
      const list = workspace[collection] as WorkspaceRecordBase[];
      const kept: WorkspaceRecordBase[] = [];
      for (const record of list) {
        if (!matchesClass(record, classKey)) {
          kept.push(record);
          continue;
        }
        const id = recordId(record);
        removedRecords.push({ collection, id });
        if (collection === 'sessions') {
          removedSessionIds.add(id);
          counts.sessions += 1;
        } else if (collection === 'archives') counts.archives += 1;
        else if (collection === 'savedPlans') counts.savedPlans += 1;
        else if (collection === 'memories') counts.memories += 1;
        else if (collection === 'feedbacks') counts.feedbacks += 1;
        else if (collection === 'interactionLogs') counts.interactionLogs += 1;
      }
      (workspace[collection] as WorkspaceRecordBase[]) = kept;
    }
  });

  const tombstones = addRemovedRecordTombstones(userId, removedRecords, 'class_deleted');
  if (classKey) tombstones.push({ kind: 'class', targetId: classKey, ownerUserId: userId, reason: 'class_deleted' });
  for (const sessionId of removedSessionIds) {
    tombstones.push({ kind: 'session', targetId: sessionId, ownerUserId: userId, reason: 'class_deleted' });
  }

  const runResult = await cleanupRuns(
    userId,
    (run) => (run.conversationId ? removedSessionIds.has(run.conversationId) : false) || matchesClass(run, classKey),
    'class_deleted'
  );
  counts.runs = runResult.runs;
  const exportIds = new Set<string>(runResult.exportIds);
  for (const exportId of removeExportFilesContaining(userId, classKeyRaw)) exportIds.add(exportId);
  const removedExports = removeExportFiles(userId, exportIds);
  counts.exports = removedExports.length;
  for (const exportId of exportIds) {
    tombstones.push({ kind: 'export', targetId: exportId, ownerUserId: userId, reason: 'class_deleted' });
  }
  if (classKey) {
    try {
      const kbRemoved = removePersonalEntriesMatching(
        userId,
        (entry) => `${entry.title ?? ''} ${entry.content ?? ''} ${entry.docTitle ?? ''}`.toLowerCase().includes(classKey)
      );
      counts.personalKbDocs = kbRemoved.removedDocs;
      for (const docId of kbRemoved.docIds) {
        tombstones.push({ kind: 'kb_personal', targetId: docId, ownerUserId: userId, reason: 'class_deleted' });
      }
    } catch {
      // ignore
    }
  }
  const added = addTombstones(tombstones);
  appendPrivacyAudit({
    action: 'delete_class',
    actorUserId: actor.id,
    actorUsername: actor.username,
    ownerUserId: userId,
    resourceType: 'class',
    resourceId: classKey ? `*${classKey.length}` : 'empty',
    outcome: 'allowed',
    detail: { ...counts, tombstones: added }
  });
  return { deleted: counts, tombstoneCount: added };
}

/** 删除/清空长期记忆后写入墓碑，保证旧摘要、旧缓存导入与再次规划不再召回。 */
export function recordMemoryDeletion(userId: string, memoryIds: string[], reason: string): number {
  return addTombstones(
    memoryIds.filter(Boolean).map((id) => ({ kind: 'memory' as const, targetId: id, ownerUserId: userId, reason }))
  );
}

export interface PurgeAccountResult {
  counts: DeletionCounts;
  workspaceRemoved: boolean;
  runsRemoved: number;
  exportsRemoved: number;
  personalKbRemoved: boolean;
}

/**
 * 账号级彻底删除：删除该账号的工作区、助手任务、导出文件、个人知识库与旧版用户目录。
 * 不触碰其他账号数据；不删除全局模型配置/系统提示词/审计文件（审计只含 ID 与动作）。
 */
export async function purgeAccountData(
  userId: string,
  actor: DeletionActor,
  reason = 'account_deleted'
): Promise<PurgeAccountResult> {
  const counts = emptyCounts();
  try {
    const ws = getWorkspace(userId);
    counts.sessions = ws.sessions.length;
    counts.archives = ws.archives.length;
    counts.savedPlans = ws.savedPlans.length;
    counts.memories = ws.memories.length;
    counts.feedbacks = ws.feedbacks.length;
    counts.interactionLogs = ws.interactionLogs.length;
  } catch {
    // ignore read failure; still delete files below
  }

  // 任务清理（若仍在执行先取消），同时收回关联导出；需在账号墓碑写入前扫描，避免 listByUser 把任务全部过滤掉
  const runResult = await cleanupRuns(userId, () => true, reason).catch(() => ({ runs: 0, exportIds: [] as string[] }));
  counts.runs = runResult.runs;
  const exportIds = new Set<string>(runResult.exportIds);
  for (const exportId of removeExportFilesContaining(userId, '')) exportIds.add(exportId);
  for (const exportId of removeExportFiles(userId, exportIds)) {
    counts.exports += 1;
  }

  addTombstones([{ kind: 'account', targetId: userId, ownerUserId: userId, reason }]);

  let workspaceRemoved = false;
  try {
    const file = workspaceFilePath(userId);
    if (fs.existsSync(file)) {
      fs.rmSync(file, { force: true });
      workspaceRemoved = true;
    }
  } catch {
    // ignore
  }

  let exportsRemoved = false;
  try {
    const dir = exportsDirForUser(userId);
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
      exportsRemoved = true;
    }
  } catch {
    // ignore
  }

  let personalKbRemoved = false;
  try {
    const file = getPersonalFilePath(userId);
    if (fs.existsSync(file)) {
      fs.rmSync(file, { force: true });
      personalKbRemoved = true;
    }
  } catch {
    // ignore
  }

  try {
    fs.rmSync(path.join(getUsersDir(), safeUserDir(userId)), { recursive: true, force: true });
  } catch {
    // 旧版本用户目录可能不存在
  }

  // 兜底：若工作区文件因占用未删掉，写入空工作区并保留账号墓碑，读取仍为空
  try {
    if (fs.existsSync(workspaceFilePath(userId))) {
      fs.rmSync(workspaceFilePath(userId), { force: true });
    }
  } catch {
    // ignore
  }

  appendPrivacyAudit({
    action: 'delete_account',
    actorUserId: actor.id,
    actorUsername: actor.username,
    ownerUserId: userId,
    resourceType: 'account',
    resourceId: userId,
    outcome: 'allowed',
    detail: {
      ...counts,
      workspaceRemoved,
      exportsRemoved,
      personalKbRemoved,
      reason
    }
  });

  return {
    counts,
    workspaceRemoved,
    runsRemoved: runResult.runs,
    exportsRemoved: counts.exports,
    personalKbRemoved
  };
}