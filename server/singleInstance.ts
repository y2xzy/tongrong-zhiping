import fs from 'node:fs';
import path from 'node:path';
import cluster from 'node:cluster';
import { randomUUID } from 'node:crypto';
import { getDataDir } from './auth/paths';

export const SINGLE_INSTANCE_MODE = 'single_instance' as const;
export const INSTANCE_LOCK_FILE = 'instance.lock';
export const INSTANCE_LOCK_SCHEMA_VERSION = 1;
const STALE_CORRUPT_LOCK_GRACE_MS = 30_000;

export type SingleInstanceErrorCode =
  | 'MULTI_INSTANCE_NOT_SUPPORTED'
  | 'SINGLE_INSTANCE_ALREADY_RUNNING'
  | 'INSTANCE_LOCK_UNREADABLE'
  | 'INSTANCE_LOCK_FAILED';

export class SingleInstanceError extends Error {
  readonly code: SingleInstanceErrorCode;

  constructor(code: SingleInstanceErrorCode, message: string) {
    super(message);
    this.name = 'SingleInstanceError';
    this.code = code;
  }
}

export interface InstanceLockRecord {
  schemaVersion: 1;
  mode: typeof SINGLE_INSTANCE_MODE;
  instanceId: string;
  pid: number;
  startedAt: string;
}

export interface SingleInstanceHandle {
  readonly mode: typeof SINGLE_INSTANCE_MODE;
  readonly instanceId: string;
  readonly pid: number;
  readonly startedAt: string;
  readonly lockPath: string;
  release: () => void;
}

export interface AcquireInstanceLockOptions {
  dataDir?: string;
  instanceId?: string;
  nowMs?: number;
}

let heldInfo: Omit<InstanceLockRecord, 'schemaVersion'> | null = null;
let heldLockPath: string | null = null;

export function getInstanceLockPath(dataDir = getDataDir()): string {
  return path.join(dataDir, INSTANCE_LOCK_FILE);
}

export function getHeldInstanceInfo(): Omit<InstanceLockRecord, 'schemaVersion'> | null {
  return heldInfo ? { ...heldInfo } : null;
}

/** 进程存活探测：仅用于本地单机文件锁，不能作为跨主机锁。 */
export function isLocalProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function parsePositiveInt(value: string | undefined): number | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * 检测常见多实例部署配置。命中时启动必须拒绝（方案 B：当前 JSON 文件存储只支持单实例）。
 * 返回命中的配置名；未命中返回 null。
 */
export function detectMultiInstanceConfig(
  env: NodeJS.ProcessEnv = process.env,
  clusterWorker: boolean = cluster.isWorker
): string | null {
  if (clusterWorker) return 'cluster.isWorker';
  const multiFlag = env.TRZP_MULTI_INSTANCE?.trim().toLowerCase();
  if (multiFlag && multiFlag !== '0' && multiFlag !== 'false' && multiFlag !== 'off') return 'TRZP_MULTI_INSTANCE';
  for (const key of ['TRZP_INSTANCE_COUNT', 'WEB_CONCURRENCY', 'PM2_INSTANCES'] as const) {
    const value = parsePositiveInt(env[key]);
    if (value !== null && value > 1) return key;
  }
  const nodeAppInstance = parsePositiveInt(env.NODE_APP_INSTANCE);
  if (nodeAppInstance !== null && nodeAppInstance > 0) return 'NODE_APP_INSTANCE';
  return null;
}

function readLockRecord(lockPath: string): InstanceLockRecord | null {
  try {
    const raw = fs.readFileSync(lockPath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<InstanceLockRecord> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    if (parsed.schemaVersion !== INSTANCE_LOCK_SCHEMA_VERSION) return null;
    if (parsed.mode !== SINGLE_INSTANCE_MODE) return null;
    if (typeof parsed.instanceId !== 'string' || !parsed.instanceId) return null;
    if (typeof parsed.pid !== 'number' || !Number.isInteger(parsed.pid) || parsed.pid <= 0) return null;
    if (typeof parsed.startedAt !== 'string' || !parsed.startedAt) return null;
    return parsed as InstanceLockRecord;
  } catch {
    return null;
  }
}

function tryUnlink(lockPath: string): void {
  try {
    fs.unlinkSync(lockPath);
  } catch {
    // 竞争下另一个启动者可能已清理；下一轮 wx 会给出明确结果
  }
}

/**
 * 获取单实例独占锁（同步执行，必须在 app.listen 之前完成）：
 * - 多实例配置 → MULTI_INSTANCE_NOT_SUPPORTED；
 * - 存活 PID 持有锁 → SINGLE_INSTANCE_ALREADY_RUNNING；
 * - 持有 PID 已死（异常退出）→ 回收过期锁后重新独占创建；
 * - 每次获取都用 openSync(lockPath, 'wx') 原子创建，不直接覆盖已有锁。
 */
export function acquireSingleInstance(options: AcquireInstanceLockOptions = {}): SingleInstanceHandle {
  const multiReason = detectMultiInstanceConfig();
  if (multiReason) {
    throw new SingleInstanceError(
      'MULTI_INSTANCE_NOT_SUPPORTED',
      '当前版本仅支持单实例部署（JSON 文件存储），检测到多实例配置，已拒绝启动。'
    );
  }

  const dataDir = options.dataDir ?? getDataDir();
  const lockPath = path.join(dataDir, INSTANCE_LOCK_FILE);
  try {
    fs.mkdirSync(dataDir, { recursive: true });
  } catch {
    throw new SingleInstanceError('INSTANCE_LOCK_FAILED', '无法创建数据目录，单实例锁获取失败。');
  }

  const nowMs = options.nowMs ?? Date.now();
  const record: InstanceLockRecord = {
    schemaVersion: INSTANCE_LOCK_SCHEMA_VERSION,
    mode: SINGLE_INSTANCE_MODE,
    instanceId: options.instanceId ?? `inst_${process.pid}_${randomUUID().slice(0, 8)}`,
    pid: process.pid,
    startedAt: new Date(nowMs).toISOString()
  };

  for (let attempt = 0; attempt < 4; attempt += 1) {
    let fd: number | null = null;
    try {
      fd = fs.openSync(lockPath, 'wx', 0o600);
      fs.writeFileSync(fd, JSON.stringify(record));
      try {
        fs.fsyncSync(fd);
      } catch {
        // 某些文件系统不支持 fsync；锁内容已写入，不因此失败
      }
      fs.closeSync(fd);
      fd = null;
      heldInfo = {
        mode: record.mode,
        instanceId: record.instanceId,
        pid: record.pid,
        startedAt: record.startedAt
      };
      heldLockPath = lockPath;
      let released = false;
      return {
        mode: SINGLE_INSTANCE_MODE,
        instanceId: record.instanceId,
        pid: record.pid,
        startedAt: record.startedAt,
        lockPath,
        release: () => {
          if (released) return;
          released = true;
          const current = readLockRecord(lockPath);
          if (current && current.instanceId === record.instanceId) tryUnlink(lockPath);
          if (heldInfo?.instanceId === record.instanceId) heldInfo = null;
          if (heldLockPath === lockPath) heldLockPath = null;
        }
      };
    } catch (error) {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore
        }
        // 刚创建但写入失败：清理自己创建的不完整锁文件
        tryUnlink(lockPath);
      }
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code !== 'EEXIST') {
        throw new SingleInstanceError('INSTANCE_LOCK_FAILED', '单实例锁获取失败，服务未启动。');
      }

      const existing = readLockRecord(lockPath);
      if (existing) {
        if (isLocalProcessAlive(existing.pid)) {
          throw new SingleInstanceError(
            'SINGLE_INSTANCE_ALREADY_RUNNING',
            '检测到另一个童融智评实例正在运行；当前版本仅支持单实例部署，已拒绝启动。'
          );
        }
        // 持有进程已不存在（异常退出/崩溃）：回收过期锁后重试原子独占创建
        tryUnlink(lockPath);
        continue;
      }

      // 损坏/空锁文件：宽限期外视为崩溃残留，宽限期内保守拒绝
      let mtimeMs = 0;
      try {
        mtimeMs = fs.statSync(lockPath).mtimeMs;
      } catch {
        continue; // 文件刚好被删除，重试
      }
      if (nowMs - mtimeMs > STALE_CORRUPT_LOCK_GRACE_MS) {
        tryUnlink(lockPath);
        continue;
      }
      throw new SingleInstanceError('INSTANCE_LOCK_UNREADABLE', '检测到无法识别的实例锁文件，已拒绝启动以避免多实例误用。');
    }
  }

  throw new SingleInstanceError(
    'SINGLE_INSTANCE_ALREADY_RUNNING',
    '检测到另一个童融智评实例正在运行；当前版本仅支持单实例部署，已拒绝启动。'
  );
}

/** 进程兜底：按当前实例记录释放 instance.lock（未拿到句柄时也能清理自己持有的锁）。 */
export function releaseHeldInstanceLock(): void {
  const info = heldInfo;
  const lockPath = heldLockPath;
  if (!info || !lockPath) return;
  const current = readLockRecord(lockPath);
  if (current && current.instanceId === info.instanceId) tryUnlink(lockPath);
  heldInfo = null;
  heldLockPath = null;
}

/** 仅供测试清理本进程残留的持有信息（正常情况下由 handle.release 释放）。 */
export function resetHeldInstanceInfoForTest(): void {
  heldInfo = null;
  heldLockPath = null;
}