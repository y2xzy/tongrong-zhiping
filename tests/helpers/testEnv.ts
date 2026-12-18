import fs from 'node:fs';
import type { Server } from 'node:http';

/**
 * 测试环境隔离工具：
 * - 保存 / 恢复进程级环境变量，避免测试之间互相污染；
 * - 安全关闭随机端口测试服务（server 未创建或未监听时不做任何事）；
 * - 安全清理临时目录。
 *
 * 注意：环境变量快照必须在模块顶层（任何 beforeAll 修改 process.env 之前）调用。
 */
export const SERVER_TEST_ENV_KEYS = [
  'TRZP_DATA_DIR',
  'SESSION_SECRET',
  'DEEPSEEK_API_KEY',
  'LLM_BASE_URL',
  'LLM_MODEL',
  'ADMIN_INIT_PASSWORD',
  'NODE_ENV',
  'COOKIE_SECURE',
  'TRUST_PROXY',
  'KB_REWRITE_DISABLED'
] as const;

export type EnvSnapshot = Record<string, string | undefined>;

export function snapshotEnv(keys: readonly string[] = SERVER_TEST_ENV_KEYS): EnvSnapshot {
  const out: EnvSnapshot = {};
  for (const key of keys) out[key] = process.env[key];
  return out;
}

export function restoreEnv(snapshot: EnvSnapshot): void {
  for (const [key, value] of Object.entries(snapshot)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

/** 先停止接收新连接并关闭空闲连接；即使 server 是 undefined / 未监听也安全。 */
export async function closeServerSafely(server: Server | undefined | null): Promise<void> {
  if (!server || !server.listening) return;
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      resolve();
    };
    try {
      server.close(() => finish());
      server.closeIdleConnections?.();
      // 兜底：极端情况下残留长连接，不让 afterAll 永远挂住
      const timer = setTimeout(() => {
        server.closeAllConnections?.();
        finish();
      }, 2000);
      timer.unref?.();
    } catch {
      finish();
    }
  });
}

export function removeDirSafely(dir: string | undefined | null): void {
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // 清理失败不覆盖测试主结果
  }
}