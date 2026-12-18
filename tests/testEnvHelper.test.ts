import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeServerSafely, removeDirSafely, restoreEnv, snapshotEnv } from './helpers/testEnv';

describe('测试环境隔离工具', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('closeServerSafely 对 undefined / null 安全返回（afterAll 在 server 创建失败时可安全收尾）', async () => {
    await expect(closeServerSafely(undefined)).resolves.toBeUndefined();
    await expect(closeServerSafely(null)).resolves.toBeUndefined();
  });

  it('snapshotEnv / restoreEnv 能还原已修改和新增的环境变量；removeDirSafely 对空路径安全', () => {
    const key = 'TRZP_TEST_ENV_SNAPSHOT_KEY';
    delete process.env[key];
    // 用显式 keys 快照，避免影响其他进程级测试配置
    const before = snapshotEnv([key, 'TRZP_DATA_DIR']);
    process.env[key] = 'changed';
    process.env.TRZP_DATA_DIR = 'changed-dir';
    restoreEnv(before);
    expect(process.env[key]).toBeUndefined();
    if (before.TRZP_DATA_DIR === undefined) expect(process.env.TRZP_DATA_DIR).toBeUndefined();
    else expect(process.env.TRZP_DATA_DIR).toBe(before.TRZP_DATA_DIR);
    expect(() => removeDirSafely(undefined)).not.toThrow();
    expect(() => removeDirSafely('')).not.toThrow();
  });
});