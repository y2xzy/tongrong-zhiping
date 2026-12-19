import fs from 'node:fs';
import path from 'node:path';
import { getRunsDir } from '../auth/paths';
import { writeFileAtomic } from '../fs/atomicWrite';
import { normalizeAssistantRun } from './runEvents';
import { isTombstoned } from '../privacy/tombstones';
import type { AssistantRun } from '../../shared/assistant/types';

const RUN_ID_PATTERN = /^run_[0-9a-f]{12}$/;

/** 同一文件（同一 run）的读写走进程内队列，避免并发覆盖。 */
const queues = new Map<string, Promise<unknown>>();

function enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
  const prev = queues.get(key) ?? Promise.resolve();
  const tail = prev.then(task, task);
  const guarded = tail.then(
    () => undefined,
    () => undefined
  );
  queues.set(key, guarded);
  void guarded.finally(() => {
    if (queues.get(key) === guarded) queues.delete(key);
  });
  return tail;
}

function safeSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '_');
}

function userDir(userId: string): string {
  return path.join(getRunsDir(), safeSegment(userId));
}

function runFile(userId: string, runId: string): string {
  return path.join(userDir(userId), `${runId}.json`);
}

function isAssistantRunShape(value: unknown): value is AssistantRun {
  if (!value || typeof value !== 'object') return false;
  const run = value as Partial<AssistantRun>;
  return (
    typeof run.runId === 'string' &&
    typeof run.userId === 'string' &&
    typeof run.status === 'string' &&
    Boolean(run.plan) &&
    typeof run.plan === 'object' &&
    Array.isArray(run.steps)
  );
}

async function writeAtomic(file: string, run: AssistantRun): Promise<void> {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  // 统一走原子写入助手：保留临时文件 + rename 语义，Windows 下 EPERM/EACCES/EBUSY 有限重试并换新临时文件名
  await writeFileAtomic(file, JSON.stringify(run, null, 2), { encoding: 'utf8' });
}

export async function create(run: AssistantRun): Promise<void> {
  if (!RUN_ID_PATTERN.test(run.runId)) throw new Error('INVALID_RUN_ID');
  if (isTombstoned('run', run.runId, run.userId) || isTombstoned('account', run.userId, run.userId)) {
    throw new Error('RUN_TOMBSTONED');
  }
  normalizeAssistantRun(run);
  const file = runFile(run.userId, run.runId);
  await enqueue(file, () => writeAtomic(file, run));
}

export async function get(userId: string, runId: string): Promise<AssistantRun | null> {
  if (!RUN_ID_PATTERN.test(runId)) return null;
  if (isTombstoned('run', runId, userId) || isTombstoned('account', userId, userId)) return null;
  const file = runFile(userId, runId);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const raw = await fs.promises.readFile(file, 'utf-8');
      const parsed: unknown = JSON.parse(raw);
      if (!isAssistantRunShape(parsed)) return null;
      // 不属于当前用户 → 当作不存在（不泄露存在性）。
      if (parsed.userId !== userId || parsed.runId !== runId) return null;
      return normalizeAssistantRun(parsed);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT') return null;
      // Windows 原子替换瞬间读取可能遇到 EPERM/EACCES/EBUSY：有限重试，避免活跃任务在扫描时“消失”
      if ((code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') && attempt < 4) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 15 * (attempt + 1));
        });
        continue;
      }
      return null;
    }
  }
  return null;
}

export async function save(run: AssistantRun): Promise<void> {
  if (!RUN_ID_PATTERN.test(run.runId)) throw new Error('INVALID_RUN_ID');
  if (isTombstoned('run', run.runId, run.userId) || isTombstoned('account', run.userId, run.userId)) {
    throw new Error('RUN_TOMBSTONED');
  }
  normalizeAssistantRun(run);
  run.updatedAt = new Date().toISOString();
  const file = runFile(run.userId, run.runId);
  await enqueue(file, () => writeAtomic(file, run));
}

export async function listByUser(userId: string): Promise<AssistantRun[]> {
  const dir = userDir(userId);
  let names: string[];
  try {
    names = await fs.promises.readdir(dir);
  } catch {
    return [];
  }
  const runs: AssistantRun[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const runId = name.slice(0, -'.json'.length);
    if (!RUN_ID_PATTERN.test(runId)) continue;
    const run = await get(userId, runId);
    if (run) runs.push(run);
  }
  runs.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  return runs;
}

/** 同一用户同一时间只允许一个 running / queued 的 run（可排除指定 runId）。 */
export async function existsActiveByUser(userId: string, excludeRunId?: string): Promise<boolean> {
  const runs = await listByUser(userId);
  return runs.some(
    (run) => (run.status === 'running' || run.status === 'queued') && run.runId !== excludeRunId
  );
}

/** 启动恢复扫描：列出数据目录下所有账号的 run（跳过损坏/不合法文件）。 */
export async function listAllRuns(): Promise<AssistantRun[]> {
  const root = getRunsDir();
  let userDirs: string[];
  try {
    userDirs = await fs.promises.readdir(root);
  } catch {
    return [];
  }
  const all: AssistantRun[] = [];
  for (const dirName of userDirs) {
    const dir = path.join(root, dirName);
    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(dir);
    } catch {
      continue;
    }
    if (!stat.isDirectory()) continue;
    let names: string[];
    try {
      names = await fs.promises.readdir(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const runId = name.slice(0, -'.json'.length);
      if (!RUN_ID_PATTERN.test(runId)) continue;
      const file = path.join(dir, name);
      try {
        const raw = await fs.promises.readFile(file, 'utf-8');
        const parsed: unknown = JSON.parse(raw);
        if (!isAssistantRunShape(parsed)) continue;
        if (parsed.runId !== runId) continue;
        if (path.join(userDir(parsed.userId), `${parsed.runId}.json`) !== file) continue;
        if (isTombstoned('run', parsed.runId, parsed.userId) || isTombstoned('account', parsed.userId, parsed.userId)) {
          continue;
        }
        all.push(normalizeAssistantRun(parsed));
      } catch {
        // 单个损坏文件不影响其他任务恢复
      }
    }
  }
  all.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  return all;
}

/** 跨账号查找某 run 的归属（仅用于越权访问审计，不向请求方泄露）。 */
export async function findRunOwner(runId: string): Promise<string | null> {
  if (!RUN_ID_PATTERN.test(runId)) return null;
  const root = getRunsDir();
  let dirs: string[];
  try {
    dirs = await fs.promises.readdir(root);
  } catch {
    return null;
  }
  for (const dirName of dirs) {
    const file = path.join(root, dirName, `${runId}.json`);
    try {
      const raw = await fs.promises.readFile(file, 'utf-8');
      const parsed: unknown = JSON.parse(raw);
      if (isAssistantRunShape(parsed) && parsed.runId === runId && safeSegment(parsed.userId) === dirName) {
        return parsed.userId;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

export interface AssistantRunStore {
  create(run: AssistantRun): Promise<void>;
  get(userId: string, runId: string): Promise<AssistantRun | null>;
  save(run: AssistantRun): Promise<void>;
  listByUser(userId: string): Promise<AssistantRun[]>;
  listAllRuns(): Promise<AssistantRun[]>;
  existsActiveByUser(userId: string, excludeRunId?: string): Promise<boolean>;
}

export const runStore: AssistantRunStore = {
  create,
  get,
  save,
  listByUser,
  listAllRuns,
  existsActiveByUser
};