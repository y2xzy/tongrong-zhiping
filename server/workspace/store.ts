import fs from 'node:fs';
import path from 'node:path';
import { getWorkspaceDir } from '../auth/paths';
import { writeFileAtomicSync } from '../fs/atomicWrite';
import { isRecordTombstoned, isTombstoned } from '../privacy/tombstones';

/**
 * 服务端账号工作区：每个账号一个 JSON 文件（server/data/workspace/<userId>.json）。
 * 所有记录都带 ownerUserId；接口层只允许读写当前登录账号自己的文件。
 */

export const WORKSPACE_COLLECTIONS = ['sessions', 'archives', 'savedPlans', 'interactionLogs', 'feedbacks', 'memories'] as const;
export type WorkspaceCollection = (typeof WORKSPACE_COLLECTIONS)[number];

/** 客户端可通过工作区接口整表写入/导入的集合；memories 与 feedbacks 只能走 /api/memory 与 /api/feedback。 */
export const CLIENT_WRITABLE_COLLECTIONS = ['sessions', 'archives', 'savedPlans', 'interactionLogs'] as const;
export type ClientWritableCollection = (typeof CLIENT_WRITABLE_COLLECTIONS)[number];

/** 仅服务端内部/专用接口可写的集合，客户端工作区写接口遇到时返回 403。 */
export const SERVER_ONLY_COLLECTIONS = ['feedbacks', 'memories'] as const;

/** 前端 API 用的集合路由名 ↔ 存储字段名（仅客户端可写集合） */
export const COLLECTION_ROUTES: Record<string, ClientWritableCollection> = {
  sessions: 'sessions',
  archives: 'archives',
  'saved-plans': 'savedPlans',
  'interaction-logs': 'interactionLogs'
};

/** 每个集合的容量上限（防止单账号把磁盘写爆） */
export const COLLECTION_LIMITS: Record<WorkspaceCollection, number> = {
  sessions: 200,
  archives: 300,
  savedPlans: 300,
  interactionLogs: 500,
  feedbacks: 300,
  memories: 500
};

export const MAX_COLLECTION_BYTES = 4 * 1024 * 1024; // 单次 PUT 最大 4MB

export interface WorkspaceRecordBase {
  id: string;
  ownerUserId?: string;
  updatedAt?: number | string;
  createdAt?: string;
  [key: string]: unknown;
}

export interface WorkspaceData {
  ownerUserId: string;
  version: number;
  updatedAt: string;
  sessions: WorkspaceRecordBase[];
  archives: WorkspaceRecordBase[];
  savedPlans: WorkspaceRecordBase[];
  interactionLogs: WorkspaceRecordBase[];
  feedbacks: WorkspaceRecordBase[];
  memories: WorkspaceRecordBase[];
}

/** 乐观锁冲突：客户端携带的 version 落后于服务端版本，拒绝覆盖。 */
export class WorkspaceConflictError extends Error {
  current: WorkspaceData;
  constructor(current: WorkspaceData) {
    super('WORKSPACE_CONFLICT');
    this.name = 'WorkspaceConflictError';
    this.current = current;
  }
}

function isValidUserId(userId: string): boolean {
  return /^[A-Za-z0-9_-]{2,80}$/.test(userId);
}

export function workspaceFilePath(userId: string): string {
  if (!isValidUserId(userId)) throw new Error('INVALID_USER_ID');
  return path.join(getWorkspaceDir(), `${userId}.json`);
}

function emptyWorkspace(userId: string): WorkspaceData {
  return {
    ownerUserId: userId,
    version: 1,
    updatedAt: new Date().toISOString(),
    sessions: [],
    archives: [],
    savedPlans: [],
    interactionLogs: [],
    feedbacks: [],
    memories: []
  };
}

function normalizeVersion(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 1;
}

function normalizeRecord(raw: unknown, ownerUserId: string): WorkspaceRecordBase | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.id !== 'string' || !rec.id.trim()) return null;
  // 强制覆盖归属字段，忽略客户端伪造的 ownerUserId / userId
  return { ...rec, id: rec.id.slice(0, 120), ownerUserId };
}

function normalizeList(
  raw: unknown,
  ownerUserId: string,
  limit: number,
  collection?: WorkspaceCollection
): WorkspaceRecordBase[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: WorkspaceRecordBase[] = [];
  for (const item of raw) {
    const rec = normalizeRecord(item, ownerUserId);
    if (!rec || seen.has(rec.id)) continue;
    // 已删除的记录（墓碑）不允许被旧缓存/旧导入重新写回
    if (collection && isRecordTombstoned(ownerUserId, collection, rec.id)) continue;
    seen.add(rec.id);
    out.push(rec);
    if (out.length >= limit) break;
  }
  return out;
}

function sanitizeWorkspace(raw: unknown, userId: string): WorkspaceData {
  const base = emptyWorkspace(userId);
  if (!raw || typeof raw !== 'object') return base;
  const src = raw as Record<string, unknown>;
  for (const key of WORKSPACE_COLLECTIONS) {
    (base[key] as WorkspaceRecordBase[]) = normalizeList(src[key], userId, COLLECTION_LIMITS[key], key);
  }
  base.updatedAt = typeof src.updatedAt === 'string' ? src.updatedAt : base.updatedAt;
  // 旧文件没有 version 字段 → 从 1 开始；之后每次写入 +1
  base.version = normalizeVersion(src.version);
  return base;
}

function readFileRaw(userId: string): WorkspaceData | null {
  try {
    const file = workspaceFilePath(userId);
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    // 文件里的 ownerUserId 与请求账号不一致 → 视为损坏，拒绝复用
    if (parsed && typeof parsed === 'object' && (parsed as { ownerUserId?: unknown }).ownerUserId !== userId) {
      return null;
    }
    return sanitizeWorkspace(parsed, userId);
  } catch {
    return null;
  }
}

function writeFileAtomic(userId: string, data: WorkspaceData): void {
  const dir = getWorkspaceDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = workspaceFilePath(userId);
  // 保留临时文件 + rename 原子替换；Windows 下由 writeFileAtomicSync 对 EPERM/EACCES/EBUSY 做有限重试
  writeFileAtomicSync(file, JSON.stringify(data, null, 2), { encoding: 'utf8' });
}

export function getWorkspace(userId: string): WorkspaceData {
  if (isTombstoned('account', userId, userId)) return emptyWorkspace(userId);
  const existing = readFileRaw(userId);
  if (existing) return existing;
  const fresh = emptyWorkspace(userId);
  // 首次访问即落盘，便于开发者后台统计与迁移
  try {
    writeFileAtomic(userId, fresh);
  } catch {
    // 磁盘异常时仍返回空工作区，不阻断登录
  }
  return fresh;
}

/**
 * 替换某个集合（整表覆盖，带乐观锁）：必须携带客户端读取到的 version。
 * - 缺 version → 抛 VERSION_REQUIRED
 * - version 与当前不一致 → 抛 WorkspaceConflictError（不写入，由路由返回 409）
 * - 成功 → version + 1，返回 { count, version, updatedAt }
 */
export function replaceCollection(
  userId: string,
  collection: WorkspaceCollection,
  itemsRaw: unknown,
  expectedVersionRaw: unknown
): { count: number; version: number; updatedAt: string } {
  if (isTombstoned('account', userId, userId)) throw new Error('ACCOUNT_TOMBSTONED');
  if (typeof expectedVersionRaw !== 'number' || !Number.isFinite(expectedVersionRaw) || expectedVersionRaw < 1) {
    throw new Error('VERSION_REQUIRED');
  }
  const expectedVersion = Math.floor(expectedVersionRaw);
  if (!Array.isArray(itemsRaw)) throw new Error('INVALID_ITEMS');
  const bytes = Buffer.byteLength(JSON.stringify(itemsRaw), 'utf8');
  if (bytes > MAX_COLLECTION_BYTES) throw new Error('PAYLOAD_TOO_LARGE');
  const current = getWorkspace(userId);
  if (current.version !== expectedVersion) throw new WorkspaceConflictError(current);
  const normalized = normalizeList(itemsRaw, userId, COLLECTION_LIMITS[collection], collection);
  if (normalized.length < itemsRaw.length) {
    // 超限或重复 id 时明确报错，避免静默丢数据
    if (normalized.length >= COLLECTION_LIMITS[collection]) throw new Error('TOO_MANY_ITEMS');
  }
  (current[collection] as WorkspaceRecordBase[]) = normalized;
  current.version += 1;
  current.updatedAt = new Date().toISOString();
  writeFileAtomic(userId, current);
  return { count: normalized.length, version: current.version, updatedAt: current.updatedAt };
}

/**
 * 服务端内部追加/更新单条记录（助手写档案/方案、反馈、记忆）。
 * 默认递增 version；memories / feedbacks 这两个集合不走客户端整表 PUT，可不递增，
 * 避免教师端正常保存会话时因为系统记录一条记忆/反馈而收到无意义的 409。
 */
export function upsertRecord(
  userId: string,
  collection: WorkspaceCollection,
  record: WorkspaceRecordBase,
  opts: { bumpVersion?: boolean } = {}
): { record: WorkspaceRecordBase; version: number; created: boolean } {
  if (isTombstoned('account', userId, userId)) throw new Error('ACCOUNT_TOMBSTONED');
  const bump = opts.bumpVersion !== false;
  const normalized = normalizeRecord(record, userId);
  if (!normalized) throw new Error('INVALID_ITEMS');
  if (isRecordTombstoned(userId, collection, normalized.id)) throw new Error('RECORD_TOMBSTONED');
  const current = getWorkspace(userId);
  const list = current[collection] as WorkspaceRecordBase[];
  const idx = list.findIndex((r) => r.id === normalized.id);
  if (idx >= 0) {
    list[idx] = { ...list[idx], ...normalized };
    if (bump) current.version += 1;
    current.updatedAt = new Date().toISOString();
    writeFileAtomic(userId, current);
    return { record: list[idx], version: current.version, created: false };
  }
  if (list.length >= COLLECTION_LIMITS[collection]) throw new Error('TOO_MANY_ITEMS');
  list.unshift(normalized);
  if (bump) current.version += 1;
  current.updatedAt = new Date().toISOString();
  writeFileAtomic(userId, current);
  return { record: normalized, version: current.version, created: true };
}

export function deleteRecord(
  userId: string,
  collection: WorkspaceCollection,
  recordId: string,
  opts: { bumpVersion?: boolean } = {}
): { removed: boolean; version: number } {
  const bump = opts.bumpVersion !== false;
  const current = getWorkspace(userId);
  const list = current[collection] as WorkspaceRecordBase[];
  const next = list.filter((r) => r.id !== recordId);
  if (next.length === list.length) return { removed: false, version: current.version };
  (current[collection] as WorkspaceRecordBase[]) = next;
  if (bump) current.version += 1;
  current.updatedAt = new Date().toISOString();
  writeFileAtomic(userId, current);
  return { removed: true, version: current.version };
}

/** 清空某个集合（如“全部清空记忆”），返回清掉条数与新版本。 */
export function clearCollection(
  userId: string,
  collection: WorkspaceCollection,
  opts: { bumpVersion?: boolean } = {}
): { removed: number; version: number } {
  const bump = opts.bumpVersion !== false;
  const current = getWorkspace(userId);
  const list = current[collection] as WorkspaceRecordBase[];
  if (list.length === 0) return { removed: 0, version: current.version };
  const removed = list.length;
  (current[collection] as WorkspaceRecordBase[]) = [];
  if (bump) current.version += 1;
  current.updatedAt = new Date().toISOString();
  writeFileAtomic(userId, current);
  return { removed, version: current.version };
}

/**
 * 服务端内部一次性修改工作区（删除会话/孩子/班级等需要同时改多个集合）。
 * 由调用方在 mutator 内直接修改传入对象；成功后递增 version 并原子写盘。
 */
export function mutateWorkspace<T>(userId: string, mutator: (workspace: WorkspaceData) => T): T {
  const current = getWorkspace(userId);
  const result = mutator(current);
  current.version += 1;
  current.updatedAt = new Date().toISOString();
  writeFileAtomic(userId, current);
  return result;
}

/** 开发者后台用：列出所有账号某个集合的记录（附带 ownerUserId），只读。 */
export function listAllRecords(collection: WorkspaceCollection): Array<WorkspaceRecordBase & { ownerUserId: string }> {
  const dir = getWorkspaceDir();
  if (!fs.existsSync(dir)) return [];
  const out: Array<WorkspaceRecordBase & { ownerUserId: string }> = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    const userId = name.slice(0, -5);
    const ws = readFileRaw(userId);
    if (!ws) continue;
    for (const rec of ws[collection] as WorkspaceRecordBase[]) out.push({ ...rec, ownerUserId: userId });
  }
  return out;
}

/** 合并导入（旧本地数据一次性迁移）：同 id 以已有记录为准，只补充缺失记录。 */
export function mergeImport(
  userId: string,
  payload: Partial<Record<WorkspaceCollection, unknown>>
): { imported: Record<WorkspaceCollection, number>; workspace: WorkspaceData } {
  if (isTombstoned('account', userId, userId)) throw new Error('ACCOUNT_TOMBSTONED');
  const current = getWorkspace(userId);
  const imported = {
    sessions: 0,
    archives: 0,
    savedPlans: 0,
    interactionLogs: 0,
    feedbacks: 0,
    memories: 0
  } as Record<WorkspaceCollection, number>;
  for (const key of WORKSPACE_COLLECTIONS) {
    const incoming = normalizeList(payload?.[key], userId, COLLECTION_LIMITS[key], key);
    if (incoming.length === 0) continue;
    const existing = current[key] as WorkspaceRecordBase[];
    const ids = new Set(existing.map((r) => r.id));
    let added = 0;
    for (const rec of incoming) {
      if (ids.has(rec.id)) continue;
      if (existing.length >= COLLECTION_LIMITS[key]) break;
      ids.add(rec.id);
      existing.push(rec);
      added += 1;
    }
    imported[key] = added;
  }
  current.version += 1;
  current.updatedAt = new Date().toISOString();
  writeFileAtomic(userId, current);
  return { imported, workspace: current };
}

/** 开发者后台用：只返回各账号数量与时间，不泄露内容。 */
export function summarizeAllWorkspaces(): Array<{
  userId: string;
  updatedAt: string;
  counts: Record<WorkspaceCollection, number>;
}> {
  const dir = getWorkspaceDir();
  if (!fs.existsSync(dir)) return [];
  const out: Array<{ userId: string; updatedAt: string; counts: Record<WorkspaceCollection, number> }> = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    const userId = name.slice(0, -5);
    const ws = readFileRaw(userId);
    if (!ws) continue;
    out.push({
      userId,
      updatedAt: ws.updatedAt,
      counts: {
        sessions: ws.sessions.length,
        archives: ws.archives.length,
        savedPlans: ws.savedPlans.length,
        interactionLogs: ws.interactionLogs.length,
        feedbacks: ws.feedbacks.length,
        memories: ws.memories.length
      }
    });
  }
  return out;
}