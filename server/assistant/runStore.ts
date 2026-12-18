import fs from 'node:fs';
import path from 'node:path';
import { getRunsDir } from '../auth/paths';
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
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  await fs.promises.writeFile(tmp, JSON.stringify(run, null, 2), 'utf-8');
  await fs.promises.rename(tmp, file);
}

export async function create(run: AssistantRun): Promise<void> {
  if (!RUN_ID_PATTERN.test(run.runId)) throw new Error('INVALID_RUN_ID');
  const file = runFile(run.userId, run.runId);
  await enqueue(file, () => writeAtomic(file, run));
}

export async function get(userId: string, runId: string): Promise<AssistantRun | null> {
  if (!RUN_ID_PATTERN.test(runId)) return null;
  const file = runFile(userId, runId);
  try {
    const raw = await fs.promises.readFile(file, 'utf-8');
    const parsed: unknown = JSON.parse(raw);
    if (!isAssistantRunShape(parsed)) return null;
    // 不属于当前用户 → 当作不存在（不泄露存在性）。
    if (parsed.userId !== userId || parsed.runId !== runId) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function save(run: AssistantRun): Promise<void> {
  if (!RUN_ID_PATTERN.test(run.runId)) throw new Error('INVALID_RUN_ID');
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

/** 同一用户同一时间只允许一个 running 的 run（可排除指定 runId）。 */
export async function existsActiveByUser(userId: string, excludeRunId?: string): Promise<boolean> {
  const runs = await listByUser(userId);
  return runs.some((run) => run.status === 'running' && run.runId !== excludeRunId);
}

export interface AssistantRunStore {
  create(run: AssistantRun): Promise<void>;
  get(userId: string, runId: string): Promise<AssistantRun | null>;
  save(run: AssistantRun): Promise<void>;
  listByUser(userId: string): Promise<AssistantRun[]>;
  existsActiveByUser(userId: string, excludeRunId?: string): Promise<boolean>;
}

export const runStore: AssistantRunStore = {
  create,
  get,
  save,
  listByUser,
  existsActiveByUser
};