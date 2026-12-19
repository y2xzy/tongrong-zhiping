import { afterEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { closeServerSafely, removeDirSafely, restoreEnv, snapshotEnv } from './helpers/testEnv';

describe('测试环境隔离工具', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('closeServerSafely 对 undefined / null 安全返回（afterAll 在 server 创建失败时可安全收尾）', async () => {
    await expect(closeServerSafely(undefined)).resolves.toBeUndefined();
    await expect(closeServerSafely(null)).resolves.toBeUndefined();
  });

  it('app.listen(0) 随机端口启动后 closeServerSafely 等待关闭、释放端口并可重新绑定（端口生命周期回归）', async () => {
    const server = http.createServer((_req, res) => {
      res.end('ok');
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve());
      });
      const address = server.address() as AddressInfo;
      expect(address.port).toBeGreaterThan(0);
      expect(server.listening).toBe(true);

      const resp = await fetch(`http://127.0.0.1:${address.port}/`);
      expect(await resp.text()).toBe('ok');

      await closeServerSafely(server);
      expect(server.listening).toBe(false);

      // 关闭完成后同一端口应能立即重新监听（无残留连接/残留监听）
      await new Promise<void>((resolve, reject) => {
        const probe = http.createServer();
        probe.once('error', reject);
        probe.listen(address.port, '127.0.0.1', () => {
          probe.close(() => resolve());
        });
      });
    } finally {
      await closeServerSafely(server);
    }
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