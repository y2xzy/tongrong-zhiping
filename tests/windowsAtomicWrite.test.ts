import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ATOMIC_WRITE_MAX_ATTEMPTS,
  AtomicWriteError,
  isRetryableWindowsFsError,
  writeFileAtomic,
  writeFileAtomicSync
} from '../server/fs/atomicWrite';
import { runStore } from '../server/assistant/runStore';
import { saveCustomCorpus } from '../server/kb/loader';
import { removeDirSafely, restoreEnv, snapshotEnv } from './helpers/testEnv';
import type { AssistantRun } from '../shared/assistant/types';

const ROOT = process.cwd();
const envSnapshot = snapshotEnv();

function fsError(code: string): NodeJS.ErrnoException {
  const err = new Error(`simulated ${code}`) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Windows 原子写入助手（EPERM/EACCES/EBUSY 有限重试）', () => {
  it('识别 Windows 瞬时文件错误码；非瞬时错误不重试', () => {
    expect(isRetryableWindowsFsError(fsError('EPERM'))).toBe(true);
    expect(isRetryableWindowsFsError(fsError('EACCES'))).toBe(true);
    expect(isRetryableWindowsFsError(fsError('EBUSY'))).toBe(true);
    expect(isRetryableWindowsFsError(fsError('ENOENT'))).toBe(false);
    expect(isRetryableWindowsFsError(new Error('plain'))).toBe(false);
  });

  it('同步写入遇 EPERM → EACCES → EBUSY 时逐次换新临时文件并退避，最后 rename 成功', () => {
    const target = '/virtual/data/target.json';
    const files = new Map<string, string>([[target, 'OLD_CONTENT']]);
    const written: string[] = [];
    const renamedFrom: string[] = [];
    const sleeps: number[] = [];
    const codes = ['EPERM', 'EACCES', 'EBUSY'];
    let renameCalls = 0;

    writeFileAtomicSync(target, 'NEW_CONTENT', {
      retryDelaysMs: [1, 2, 3, 4],
      hooks: {
        writeFileSync: (file, data) => {
          written.push(file);
          files.set(file, String(data));
        },
        renameSync: (from, to) => {
          renamedFrom.push(from);
          const code = codes[renameCalls];
          renameCalls += 1;
          if (code) throw fsError(code);
          files.set(to, files.get(from) ?? '');
          files.delete(from);
        },
        unlinkSync: (file) => {
          files.delete(file);
        },
        sleepSync: (ms) => {
          sleeps.push(ms);
        }
      }
    });

    expect(written).toHaveLength(4);
    expect(new Set(written).size).toBe(4);
    expect(written.every((file) => file !== target && file.startsWith(`${target}.`))).toBe(true);
    expect(written[0]).toContain('.attempt1.tmp');
    expect(written[1]).toContain('.attempt2.tmp');
    expect(written[2]).toContain('.attempt3.tmp');
    expect(written[3]).toContain('.attempt4.tmp');
    expect(renamedFrom).toEqual(written);
    expect(sleeps).toEqual([1, 2, 3]);
    expect(files.get(target)).toBe('NEW_CONTENT');
    expect([...files.keys()]).toEqual([target]);
  });

  it('重试达到上限后抛出明确 AtomicWriteError，不直接覆盖目标文件且不残留临时文件', () => {
    const target = '/virtual/data/target.json';
    const files = new Map<string, string>([[target, 'OLD_CONTENT']]);
    const written: string[] = [];
    const sleeps: number[] = [];

    let caught: unknown;
    try {
      writeFileAtomicSync(target, 'NEW_CONTENT', {
        maxAttempts: 3,
        retryDelaysMs: [5, 10],
        hooks: {
          writeFileSync: (file, data) => {
            written.push(file);
            files.set(file, String(data));
          },
          renameSync: () => {
            throw fsError('EBUSY');
          },
          unlinkSync: (file) => {
            files.delete(file);
          },
          sleepSync: (ms) => {
            sleeps.push(ms);
          }
        }
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(AtomicWriteError);
    const err = caught as AtomicWriteError;
    expect(err.code).toBe('ATOMIC_WRITE_FAILED');
    expect(err.attempts).toBe(3);
    expect(err.originalCode).toBe('EBUSY');
    expect(err.message).toContain('3 次');
    expect((err.cause as NodeJS.ErrnoException).code).toBe('EBUSY');
    expect(written).toHaveLength(3);
    expect(new Set(written).size).toBe(3);
    expect(sleeps).toEqual([5, 10]);
    // 目标文件仍是旧内容（从未直接写目标文件），临时文件已清理
    expect(files.get(target)).toBe('OLD_CONTENT');
    expect([...files.keys()]).toEqual([target]);
  });

  it('非瞬时错误（如 ENOENT）只尝试一次并抛出明确错误，不吞异常', () => {
    const target = '/virtual/data/target.json';
    let writeCalls = 0;
    let caught: unknown;
    try {
      writeFileAtomicSync(target, 'X', {
        hooks: {
          writeFileSync: () => {
            writeCalls += 1;
            throw fsError('ENOENT');
          },
          renameSync: () => {
            throw new Error('rename should not be called');
          },
          unlinkSync: () => undefined,
          sleepSync: () => undefined
        }
      });
    } catch (error) {
      caught = error;
    }
    expect(writeCalls).toBe(1);
    expect(caught).toBeInstanceOf(AtomicWriteError);
    expect((caught as AtomicWriteError).attempts).toBe(1);
    expect((caught as AtomicWriteError).originalCode).toBe('ENOENT');
  });

  it('异步写入遇 EPERM 重试成功后落盘；达到上限抛错并保留原目标内容', async () => {
    const target = '/virtual/data/run.json';
    const files = new Map<string, string>([[target, 'OLD']]);
    const written: string[] = [];
    const sleeps: number[] = [];
    let renameCalls = 0;

    await writeFileAtomic(target, 'NEW', {
      retryDelaysMs: [2, 4, 8],
      hooks: {
        writeFile: async (file, data) => {
          written.push(file);
          files.set(file, String(data));
        },
        rename: async (from, to) => {
          renameCalls += 1;
          if (renameCalls <= 2) throw fsError('EPERM');
          files.set(to, files.get(from) ?? '');
          files.delete(from);
        },
        unlink: async (file) => {
          files.delete(file);
        },
        sleep: async (ms) => {
          sleeps.push(ms);
        }
      }
    });
    expect(written).toHaveLength(3);
    expect(new Set(written).size).toBe(3);
    expect(sleeps).toEqual([2, 4]);
    expect(files.get(target)).toBe('NEW');
    expect([...files.keys()]).toEqual([target]);

    const files2 = new Map<string, string>([[target, 'KEEP_ME']]);
    const written2: string[] = [];
    let caught: unknown;
    try {
      await writeFileAtomic(target, 'BAD', {
        maxAttempts: 2,
        retryDelaysMs: [1],
        hooks: {
          writeFile: async (file, data) => {
            written2.push(file);
            files2.set(file, String(data));
          },
          rename: async () => {
            throw fsError('EACCES');
          },
          unlink: async (file) => {
            files2.delete(file);
          },
          sleep: async () => undefined
        }
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AtomicWriteError);
    expect((caught as AtomicWriteError).attempts).toBe(2);
    expect((caught as AtomicWriteError).originalCode).toBe('EACCES');
    expect(written2).toHaveLength(2);
    expect(new Set(written2).size).toBe(2);
    expect(files2.get(target)).toBe('KEEP_ME');
    expect([...files2.keys()]).toEqual([target]);
  });

  it('默认重试上限为 5 次，全部原子写入点统一走助手且无直接 rename', () => {
    expect(ATOMIC_WRITE_MAX_ATTEMPTS).toBe(5);
    const files = [
      'server/assistant/runStore.ts',
      'server/workspace/store.ts',
      'server/kb/loader.ts',
      'server/auth/userStore.ts',
      'server/modelConfig/store.ts',
      'server/kb/adminStore.ts',
      'server/auth/usageStore.ts',
      'server/systemPrompts/store.ts',
      'server/assistant/tools/exportDoc.ts'
    ];
    for (const rel of files) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      expect(src, `${rel} 应使用原子写入助手`).toMatch(/writeFileAtomic(Sync)?\(/);
      expect(src, `${rel} 不应直接调用 rename 覆盖目标`).not.toMatch(/fs\.renameSync\(|fs\.promises\.rename\(/);
    }
  });
});

describe('真实文件集成：Windows rename 瞬时失败后重试落盘', () => {
  let dir = '';

  afterEach(() => {
    vi.restoreAllMocks();
    removeDirSafely(dir);
    dir = '';
    restoreEnv(envSnapshot);
  });

  it('runStore 异步写入首次 rename 抛 EPERM 后换新临时文件重试成功，不残留 .tmp', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-atomic-run-'));
    process.env.TRZP_DATA_DIR = dir;

    const realRename = fs.promises.rename.bind(fs.promises);
    const fromPaths: string[] = [];
    const spy = vi.spyOn(fs.promises, 'rename').mockImplementation(async (oldPath: any, newPath: any) => {
      fromPaths.push(String(oldPath));
      if (fromPaths.length === 1) throw fsError('EPERM');
      await realRename(oldPath, newPath);
    });

    const runId = 'run_abcdef123456';
    const run = {
      runId,
      userId: 'u_atomic',
      status: 'running',
      plan: { schemaVersion: 'assistant-plan-v1', intent: 'single', steps: [], missing: [], reply: '' },
      steps: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    } as unknown as AssistantRun;

    await runStore.create(run);

    expect(spy).toHaveBeenCalledTimes(2);
    expect(fromPaths).toHaveLength(2);
    expect(fromPaths[0]).not.toBe(fromPaths[1]);
    expect(fromPaths[0]).toContain('.attempt1.tmp');
    expect(fromPaths[1]).toContain('.attempt2.tmp');
    const loaded = await runStore.get('u_atomic', runId);
    expect(loaded?.runId).toBe(runId);
    const runDir = path.join(dir, 'runs', 'u_atomic');
    expect(fs.readdirSync(runDir)).toEqual([`${runId}.json`]);
  });

  it('saveCustomCorpus 同步写入首次 rename 抛 EBUSY 后换新临时文件重试成功，不残留 .tmp', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-atomic-kb-'));
    process.env.TRZP_DATA_DIR = dir;

    const realRenameSync = fs.renameSync.bind(fs);
    const fromPaths: string[] = [];
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((oldPath: any, newPath: any) => {
      fromPaths.push(String(oldPath));
      if (fromPaths.length === 1) throw fsError('EBUSY');
      realRenameSync(oldPath, newPath);
    });

    saveCustomCorpus(dir, []);

    expect(spy).toHaveBeenCalledTimes(2);
    expect(fromPaths).toHaveLength(2);
    expect(fromPaths[0]).not.toBe(fromPaths[1]);
    const customFile = path.join(dir, 'custom.json');
    expect(fs.existsSync(customFile)).toBe(true);
    expect(JSON.parse(fs.readFileSync(customFile, 'utf8'))).toEqual({ entries: [] });
    expect(fs.readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });
});