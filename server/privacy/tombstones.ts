import fs from 'node:fs';
import path from 'node:path';
import { getDataDir } from '../auth/paths';
import { writeFileAtomicSync } from '../fs/atomicWrite';

/**
 * P0-3 删除墓碑：记录已删除对象，防止旧浏览器缓存/旧导入/旧摘要重新把数据写回或召回。
 * 文件：<dataDir>/privacy/tombstones.json（单实例 JSON 存储）。
 * 墓碑只保存类型、目标 ID、所属账号与时间，不保存被删除的正文、化名或任何密钥。
 */

export type TombstoneKind =
  | 'session'
  | 'child'
  | 'class'
  | 'memory'
  | 'record'
  | 'run'
  | 'export'
  | 'feedback'
  | 'kb_personal'
  | 'account';

export interface TombstoneEntry {
  kind: TombstoneKind;
  /** session id / memory id / `${collection}:${recordId}` / runId / exportId / userId / normalized child/class key */
  targetId: string;
  ownerUserId: string;
  createdAt: string;
  reason?: string;
}

interface TombstoneFile {
  schemaVersion: 1;
  items: TombstoneEntry[];
}

const MAX_TOMBSTONES = 5000;

function tombstoneFilePath(dataDir = getDataDir()): string {
  return path.join(dataDir, 'privacy', 'tombstones.json');
}

// 每个数据目录一份内存缓存：首次读取后常驻，写入时同步更新并单次落盘，避免工作区加载逐条读盘
const tombstoneCache = new Map<string, TombstoneEntry[]>();

function cacheKey(dataDir: string): string {
  return path.resolve(tombstoneFilePath(dataDir));
}

export function resetTombstonesForTests(dataDir = getDataDir()): void {
  tombstoneCache.delete(cacheKey(dataDir));
  const file = tombstoneFilePath(dataDir);
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // ignore
  }
}

function readTombstonesFromDisk(dataDir = getDataDir()): TombstoneEntry[] {
  try {
    const file = tombstoneFilePath(dataDir);
    if (!fs.existsSync(file)) return [];
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<TombstoneFile> | null;
    if (!parsed || !Array.isArray(parsed.items)) return [];
    return parsed.items.filter(
      (item): item is TombstoneEntry =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof item.kind === 'string' &&
        typeof item.targetId === 'string' &&
        typeof item.ownerUserId === 'string'
    );
  } catch {
    return [];
  }
}

function readTombstones(dataDir = getDataDir()): TombstoneEntry[] {
  const key = cacheKey(dataDir);
  const cached = tombstoneCache.get(key);
  if (cached) return cached;
  const loaded = readTombstonesFromDisk(dataDir);
  tombstoneCache.set(key, loaded);
  return loaded;
}

function writeTombstones(items: TombstoneEntry[], dataDir = getDataDir()): void {
  const file = tombstoneFilePath(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const trimmed = items.length > MAX_TOMBSTONES ? items.slice(items.length - MAX_TOMBSTONES) : items;
  const payload: TombstoneFile = { schemaVersion: 1, items: trimmed };
  writeFileAtomicSync(file, JSON.stringify(payload, null, 2), { encoding: 'utf8' });
  // 写盘成功后才更新内存缓存，保持内存与磁盘一致
  tombstoneCache.set(cacheKey(dataDir), trimmed);
}

export function normalizeAliasKey(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase();
}

export function addTombstones(
  entries: Array<{ kind: TombstoneKind; targetId: string; ownerUserId: string; reason?: string }>
): number {
  if (entries.length === 0) return 0;
  const existing = [...readTombstones()];
  const seen = new Set(existing.map((e) => `${e.kind}:${e.ownerUserId}:${e.targetId}`));
  const now = new Date().toISOString();
  let added = 0;
  for (const raw of entries) {
    const normalized =
      raw.kind === 'child' || raw.kind === 'class' ? normalizeAliasKey(String(raw.targetId ?? '')) : String(raw.targetId ?? '').trim();
    const targetId = normalized;
    if (!targetId || !raw.ownerUserId) continue;
    const key = `${raw.kind}:${raw.ownerUserId}:${targetId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    existing.push({
      kind: raw.kind,
      targetId,
      ownerUserId: raw.ownerUserId,
      createdAt: now,
      ...(raw.reason ? { reason: raw.reason } : {})
    });
    added += 1;
  }
  if (added > 0) writeTombstones(existing);
  return added;
}

export function addRecordTombstone(ownerUserId: string, collection: string, recordId: string, reason?: string): boolean {
  return (
    addTombstones([{ kind: 'record', targetId: `${collection}:${recordId}`, ownerUserId, ...(reason ? { reason } : {}) }]) > 0
  );
}

export function isTombstoned(kind: TombstoneKind, targetId: string, ownerUserId: string): boolean {
  const id = kind === 'child' || kind === 'class' ? normalizeAliasKey(targetId) : targetId.trim();
  if (!id) return false;
  return readTombstones().some((item) => item.kind === kind && item.ownerUserId === ownerUserId && item.targetId === id);
}

export function isSessionTombstoned(ownerUserId: string, sessionId: string): boolean {
  return isTombstoned('session', sessionId, ownerUserId);
}

export function isRecordTombstoned(ownerUserId: string, collection: string, recordId: string): boolean {
  const composite = `${collection}:${recordId}`;
  if (collection === 'sessions' && isSessionTombstoned(ownerUserId, recordId)) return true;
  if (collection === 'memories' && isTombstoned('memory', recordId, ownerUserId)) return true;
  if (collection === 'feedbacks' && isTombstoned('feedback', recordId, ownerUserId)) return true;
  return isTombstoned('record', composite, ownerUserId);
}

export function listTombstones(ownerUserId?: string): TombstoneEntry[] {
  const all = readTombstones();
  return ownerUserId ? all.filter((item) => item.ownerUserId === ownerUserId) : all;
}