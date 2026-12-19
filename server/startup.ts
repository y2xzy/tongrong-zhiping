import type express from 'express';
import type { Server } from 'node:http';
import { recoverUnfinishedRuns, type RunRecoverySummary } from './assistant/runManager';
import { markStartupReady, markStartupRecoveryFailed, markStartupStarting } from './startupState';
import { releaseHeldInstanceLock } from './singleInstance';
import { redactSensitiveText } from './privacy/audit';
import {
  acquireSingleInstance,
  SINGLE_INSTANCE_MODE,
  type SingleInstanceHandle
} from './singleInstance';

export interface ProcessGuardOptions {
  /** 当前进程持有的单实例锁句柄；不传时会按已持有锁记录释放。 */
  instance?: Pick<SingleInstanceHandle, 'release'> | null;
  logError?: (message: string) => void;
  /** 测试可注入退出实现；默认 process.exit(1)。 */
  exit?: (code: number) => void;
}

/**
 * 进程兜底：注册 unhandledRejection / uncaughtException。
 * 记录脱敏后的错误摘要（不输出堆栈、Cookie、API Key 或密钥），释放 instance.lock 后退出。
 */
export function installProcessGuardHandlers(options: ProcessGuardOptions = {}): () => void {
  const logError = options.logError ?? console.error;
  const exit = options.exit ?? ((code: number) => process.exit(code));
  let handling = false;
  const handle = (kind: 'unhandledRejection' | 'uncaughtException', reason: unknown): void => {
    if (handling) return;
    handling = true;
    const detail =
      reason instanceof Error ? `${reason.name}: ${reason.message}` : String((reason as unknown) ?? 'unknown');
    const safeDetail = redactSensitiveText(detail).replace(/\s+/g, ' ').slice(0, 500);
    logError(
      `[童融智评] 进程捕获到未处理${kind === 'unhandledRejection' ? '的 Promise 拒绝' : '异常'}，已记录脱敏日志并退出：${safeDetail}`
    );
    try {
      options.instance?.release();
      releaseHeldInstanceLock();
    } catch {
      // 释放锁失败不阻断退出
    }
    exit(1);
  };
  const onRejection = (reason: unknown) => handle('unhandledRejection', reason);
  const onException = (error: Error) => handle('uncaughtException', error);
  process.on('unhandledRejection', onRejection);
  process.on('uncaughtException', onException);
  return () => {
    process.removeListener('unhandledRejection', onRejection);
    process.removeListener('uncaughtException', onException);
  };
}

export interface StartServerOptions {
  port: number;
  /** 测试可注入恢复实现；默认扫描所有未完成任务。 */
  recover?: () => Promise<RunRecoverySummary>;
  log?: (message: string) => void;
  logError?: (message: string) => void;
  /** server/index.ts 在 createApp 前预获取的单实例锁；不传时由 startServer 自己获取。 */
  instance?: SingleInstanceHandle;
  /** 仅真实服务入口开启：收到 SIGINT/SIGTERM 时优雅关闭并释放实例锁。 */
  handleSignals?: boolean;
}

export interface StartedServer {
  server: Server;
  instance: SingleInstanceHandle;
  /** 恢复结束（成功返回 summary；失败返回 null，启动状态保持 recovery_failed）。 */
  ready: Promise<RunRecoverySummary | null>;
}

/**
 * 启动顺序（方案 B：单实例）：
 * 1. 获取单实例独占锁（检测多实例配置 / 存活 PID 锁 → 抛 SingleInstanceError，不监听、不恢复、不碰数据）；
 * 2. 置启动状态为 starting（health/ready 报告 starting，助手业务接口返回 503 SERVICE_STARTING）；
 * 3. 监听端口；
 * 4. 恢复完成后才置 ready；恢复失败保持 recovery_failed，不泄露任务正文/儿童信息/密钥；
 * 5. HTTP server 关闭/出错时释放实例锁。
 */
export function startServer(app: express.Express, options: StartServerOptions): StartedServer {
  const instance = options.instance ?? acquireSingleInstance();
  markStartupStarting();
  const recover = options.recover ?? recoverUnfinishedRuns;
  const log = options.log ?? console.log;
  const logError = options.logError ?? console.error;

  log(
    `[童融智评] 运行模式：单实例（${SINGLE_INSTANCE_MODE}），实例 ID：${instance.instanceId}；不支持多进程、多容器或负载均衡多副本`
  );

  let server: Server;
  try {
    server = app.listen(options.port, () => {
      const address = server.address();
      const actualPort =
        address && typeof address === 'object' && typeof address.port === 'number' ? address.port : options.port;
      log(`[童融智评] 服务已启动: http://localhost:${actualPort}（模式：${SINGLE_INSTANCE_MODE}）`);
    });
  } catch (error) {
    instance.release();
    throw error;
  }

  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    instance.release();
  };
  server.once('close', release);
  server.once('error', release);

  if (options.handleSignals) {
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      const onSignal = (): void => {
        try {
          server.close(() => {
            release();
            process.exit(0);
          });
          server.closeIdleConnections?.();
          const timer = setTimeout(() => {
            release();
            process.exit(0);
          }, 2000);
          timer.unref?.();
        } catch {
          release();
          process.exit(0);
        }
      };
      process.once(signal, onSignal);
      server.once('close', () => {
        process.removeListener(signal, onSignal);
      });
    }
  }

  const ready = (async (): Promise<RunRecoverySummary | null> => {
    try {
      const summary = await recover();
      markStartupReady();
      const total = summary.recovered.length + summary.paused.length;
      if (total > 0 || summary.skipped.length > 0) {
        log(
          `[童融智评] 启动恢复完成：恢复 ${summary.recovered.length} 个、暂停 ${summary.paused.length} 个、跳过 ${summary.skipped.length} 个`
        );
      }
      return summary;
    } catch {
      markStartupRecoveryFailed();
      // 只记录稳定错误码，不打印异常 message，避免任务正文、儿童信息或密钥进入日志
      logError('[童融智评] 启动恢复未完成（错误码：STARTUP_RECOVERY_FAILED）');
      return null;
    }
  })();

  return { server, instance, ready };
}