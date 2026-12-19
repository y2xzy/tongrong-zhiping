import fs from 'node:fs';
import path from 'node:path';

/**
 * Windows 友好的原子文件写入：
 * - 始终先写临时文件，再用 rename 原子替换目标文件，绝不直接覆盖目标文件；
 * - 仅对 Windows 常见的 EPERM / EACCES / EBUSY 做有限次重试与退避；
 * - 每次重试都生成明确的新临时文件名（不复用旧临时文件），并尽力清理失败残留的临时文件；
 * - 超过重试上限后抛出 AtomicWriteError（保留原始错误作为 cause），不吞掉异常。
 */

export const ATOMIC_WRITE_MAX_ATTEMPTS = 5;
export const ATOMIC_WRITE_RETRY_DELAYS_MS: readonly number[] = [15, 30, 60, 120];

const RETRYABLE_WINDOWS_FS_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

export function getFsErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('code' in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

/** EPERM / EACCES / EBUSY 视为可重试的瞬时文件占用/权限错误（Windows 杀毒、索引、并发 rename 常见）。 */
export function isRetryableWindowsFsError(error: unknown): boolean {
  const code = getFsErrorCode(error);
  return Boolean(code && RETRYABLE_WINDOWS_FS_CODES.has(code));
}

export class AtomicWriteError extends Error {
  readonly code = 'ATOMIC_WRITE_FAILED';
  readonly filePath: string;
  readonly attempts: number;
  readonly originalCode: string | null;

  constructor(filePath: string, attempts: number, cause: unknown) {
    const originalCode = getFsErrorCode(cause) ?? null;
    super(
      `原子写入失败：${path.basename(filePath)} 已尝试 ${attempts} 次${originalCode ? `（${originalCode}）` : ''}，目标文件未被直接覆盖。`,
      { cause }
    );
    this.name = 'AtomicWriteError';
    this.filePath = filePath;
    this.attempts = attempts;
    this.originalCode = originalCode;
  }
}

interface WriteOptions {
  encoding: BufferEncoding;
  mode?: number;
}

export interface AtomicWriteHooks {
  writeFileSync?: (file: string, data: string | Buffer, options: WriteOptions) => void;
  renameSync?: (oldPath: string, newPath: string) => void;
  unlinkSync?: (file: string) => void;
  sleepSync?: (ms: number) => void;
  writeFile?: (file: string, data: string | Buffer, options: WriteOptions) => Promise<void>;
  rename?: (oldPath: string, newPath: string) => Promise<void>;
  unlink?: (file: string) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
}

export interface AtomicWriteOptions {
  encoding?: BufferEncoding;
  mode?: number;
  /** 总尝试次数（含首次），默认 ATOMIC_WRITE_MAX_ATTEMPTS */
  maxAttempts?: number;
  /** 重试退避毫秒数，默认 ATOMIC_WRITE_RETRY_DELAYS_MS */
  retryDelaysMs?: readonly number[];
  /** 仅测试用：注入文件操作以模拟 Windows EPERM/EACCES/EBUSY 与观察临时文件名/退避 */
  hooks?: AtomicWriteHooks;
}

let tempSequence = 0;

/** 每次调用都生成唯一的临时文件名（含尝试序号），确保重试时不复用旧临时文件。 */
export function makeAtomicTempPath(filePath: string, attempt: number): string {
  const nonce = `${process.pid}.${Date.now()}.${tempSequence++}.${Math.random().toString(36).slice(2, 8)}`;
  return `${filePath}.${nonce}.attempt${attempt}.tmp`;
}

function normalizeMaxAttempts(value: number | undefined): number {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 20) return value;
  return ATOMIC_WRITE_MAX_ATTEMPTS;
}

function delayForAttempt(delays: readonly number[] | undefined, attempt: number): number {
  const list = delays && delays.length > 0 ? delays : ATOMIC_WRITE_RETRY_DELAYS_MS;
  const value = list[Math.min(attempt - 1, list.length - 1)];
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function buildWriteOptions(options: AtomicWriteOptions): WriteOptions {
  return options.mode === undefined
    ? { encoding: options.encoding ?? 'utf8' }
    : { encoding: options.encoding ?? 'utf8', mode: options.mode };
}

function defaultSleepSync(ms: number): void {
  const waitArray = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(waitArray, 0, 0, ms);
}

const defaultHooks: Required<AtomicWriteHooks> = {
  writeFileSync: (file, data, options) => {
    fs.writeFileSync(file, data, options);
  },
  renameSync: (oldPath, newPath) => {
    fs.renameSync(oldPath, newPath);
  },
  unlinkSync: (file) => {
    fs.unlinkSync(file);
  },
  sleepSync: defaultSleepSync,
  writeFile: (file, data, options) => fs.promises.writeFile(file, data, options),
  rename: (oldPath, newPath) => fs.promises.rename(oldPath, newPath),
  unlink: (file) => fs.promises.unlink(file),
  sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms))
};

/** 同步原子写入：写临时文件 → rename 原子替换；遇到 EPERM/EACCES/EBUSY 有限重试。 */
export function writeFileAtomicSync(filePath: string, data: string | Buffer, options: AtomicWriteOptions = {}): void {
  const hooks = options.hooks ?? {};
  const writeFileSync = hooks.writeFileSync ?? defaultHooks.writeFileSync;
  const renameSync = hooks.renameSync ?? defaultHooks.renameSync;
  const unlinkSync = hooks.unlinkSync ?? defaultHooks.unlinkSync;
  const sleepSync = hooks.sleepSync ?? defaultHooks.sleepSync;
  const writeOptions = buildWriteOptions(options);
  const maxAttempts = normalizeMaxAttempts(options.maxAttempts);

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const tmpPath = makeAtomicTempPath(filePath, attempt);
    try {
      writeFileSync(tmpPath, data, writeOptions);
      renameSync(tmpPath, filePath);
      return;
    } catch (error) {
      lastError = error;
      // 尽力清理本次失败留下的临时文件；清理失败不影响原始错误，也不复用该临时文件名
      try {
        unlinkSync(tmpPath);
      } catch {
        // ignore cleanup error
      }
      if (!isRetryableWindowsFsError(error) || attempt >= maxAttempts) {
        throw new AtomicWriteError(filePath, attempt, error);
      }
      const delay = delayForAttempt(options.retryDelaysMs, attempt);
      if (delay > 0) sleepSync(delay);
    }
  }
  throw new AtomicWriteError(filePath, maxAttempts, lastError);
}

/** 异步原子写入：语义与同步版本一致，供 runStore 等异步持久化调用。 */
export async function writeFileAtomic(
  filePath: string,
  data: string | Buffer,
  options: AtomicWriteOptions = {}
): Promise<void> {
  const hooks = options.hooks ?? {};
  const writeFile = hooks.writeFile ?? defaultHooks.writeFile;
  const rename = hooks.rename ?? defaultHooks.rename;
  const unlink = hooks.unlink ?? defaultHooks.unlink;
  const sleep = hooks.sleep ?? defaultHooks.sleep;
  const writeOptions = buildWriteOptions(options);
  const maxAttempts = normalizeMaxAttempts(options.maxAttempts);

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const tmpPath = makeAtomicTempPath(filePath, attempt);
    try {
      await writeFile(tmpPath, data, writeOptions);
      await rename(tmpPath, filePath);
      return;
    } catch (error) {
      lastError = error;
      try {
        await unlink(tmpPath);
      } catch {
        // ignore cleanup error
      }
      if (!isRetryableWindowsFsError(error) || attempt >= maxAttempts) {
        throw new AtomicWriteError(filePath, attempt, error);
      }
      const delay = delayForAttempt(options.retryDelaysMs, attempt);
      if (delay > 0) await sleep(delay);
    }
  }
  throw new AtomicWriteError(filePath, maxAttempts, lastError);
}