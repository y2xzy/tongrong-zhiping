import type { ServerWorkspace } from './workspaceClient';

/**
 * 工作区加载重试（纯逻辑，可在 Node 测试里直接调用）：
 * - 首次请求失败后自动重试 3 次：间隔 1 秒、3 秒、8 秒
 * - 重试期间对外报告“正在重新连接”（调用方展示“历史记录尚未加载”占位，不展示空数据）
 * - 3 次重试仍失败 → unavailable，由调用方展示“重新连接”按钮，且绝不回写空数据
 */

export const WORKSPACE_RETRY_DELAYS_MS = [1000, 3000, 8000] as const;

export type WorkspaceLoadPhase = 'loading' | 'retrying' | 'ready' | 'unavailable' | 'cancelled';

export interface WorkspaceLoadState {
  phase: WorkspaceLoadPhase;
  /** 已失败的次数（0 表示还没失败过） */
  attempt: number;
  /** 下一次重试前要等多久（仅 retrying 时有值） */
  nextDelayMs?: number;
  message?: string;
}

export type WorkspaceLoadResult =
  | { status: 'ready'; workspace: ServerWorkspace }
  | { status: 'unavailable'; message: string }
  | { status: 'cancelled' };

export interface LoadWorkspaceWithRetryOptions {
  fetchOnce: () => Promise<ServerWorkspace>;
  onState?: (state: WorkspaceLoadState) => void;
  /** 可注入的等待函数（测试时立即返回）；默认 setTimeout */
  sleep?: (ms: number) => Promise<void>;
  /** 账号已切换/组件已卸载时返回 true，立刻停止且不再更新状态 */
  isCancelled?: () => boolean;
  retryDelaysMs?: readonly number[];
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function loadWorkspaceWithRetry(
  options: LoadWorkspaceWithRetryOptions
): Promise<WorkspaceLoadResult> {
  const delays = options.retryDelaysMs ?? WORKSPACE_RETRY_DELAYS_MS;
  const sleep = options.sleep ?? defaultSleep;
  const cancelled = () => Boolean(options.isCancelled?.());
  const emit = (state: WorkspaceLoadState) => {
    if (!cancelled()) options.onState?.(state);
  };

  let lastMessage = '读取云端工作区失败。';
  emit({ phase: 'loading', attempt: 0 });

  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    if (cancelled()) return { status: 'cancelled' };
    try {
      const workspace = await options.fetchOnce();
      if (cancelled()) return { status: 'cancelled' };
      emit({ phase: 'ready', attempt });
      return { status: 'ready', workspace };
    } catch (err) {
      lastMessage = err instanceof Error && err.message ? err.message : lastMessage;
      const failedCount = attempt + 1;
      if (cancelled()) return { status: 'cancelled' };
      if (attempt >= delays.length) break;
      const nextDelayMs = delays[attempt];
      emit({ phase: 'retrying', attempt: failedCount, nextDelayMs, message: lastMessage });
      await sleep(nextDelayMs);
      if (cancelled()) return { status: 'cancelled' };
    }
  }
  if (cancelled()) return { status: 'cancelled' };
  emit({ phase: 'unavailable', attempt: delays.length + 1, message: lastMessage });
  return { status: 'unavailable', message: lastMessage };
}