import { WorkspaceApiError, type ServerWorkspace, type WorkspaceCollectionRoute } from './workspaceClient';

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

/**
 * D2：工作区保存队列（纯逻辑，可注入 put/定时器在 Node 测试）。
 * - 每集合只保留最新一份待保存数据（离线期间多次改动不会丢最新状态）；
 * - 网络断开/5xx 时保留待保存内容并退避重试（1s/2s/4s/8s/15s 循环），不把本地已保存误报成服务器已同步；
 * - 409 冲突交给 onConflict 合并后重试；只有真正 PUT 成功且待保存清空才回到 synced。
 */
export const WORKSPACE_SAVE_RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 15000] as const;

export type WorkspaceSaveSyncState = 'synced' | 'saving' | 'offline' | 'error';

export interface WorkspaceSaveSyncDetail {
  pendingCount: number;
  error?: string;
  retryDelayMs?: number;
}

export function workspaceSaveRetryDelay(attempt: number): number {
  const index = Math.max(0, attempt - 1);
  return WORKSPACE_SAVE_RETRY_DELAYS_MS[Math.min(index, WORKSPACE_SAVE_RETRY_DELAYS_MS.length - 1)];
}

export interface WorkspaceSaveQueueOptions {
  getVersion: () => number;
  setVersion: (version: number) => void;
  put: (
    collection: WorkspaceCollectionRoute,
    items: unknown[],
    expectedVersion: number
  ) => Promise<{ version: number }>;
  onState: (state: WorkspaceSaveSyncState, detail: WorkspaceSaveSyncDetail) => void;
  onConflict?: (collection: WorkspaceCollectionRoute, error: WorkspaceApiError) => Promise<void> | void;
  /** 某个集合真正 PUT 成功后的回调（用于清除离线补偿数据等） */
  onSaved?: (collection: WorkspaceCollectionRoute, items: unknown[]) => void;
  isReady: () => boolean;
  isBlocked: () => boolean;
  /** 测试可注入立即/受控定时器；返回取消函数 */
  schedule?: (fn: () => void, ms: number) => () => void;
}

export class WorkspaceSaveQueue {
  private readonly pending = new Map<WorkspaceCollectionRoute, unknown[]>();
  private running = false;
  private retryAttempt = 0;
  private cancelRetry: (() => void) | null = null;
  private disposed = false;
  private currentRun: Promise<void> | null = null;

  constructor(private readonly options: WorkspaceSaveQueueOptions) {}

  enqueue(collection: WorkspaceCollectionRoute, items: unknown[]): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.pending.set(collection, items);
    this.emit('saving');
    return this.kick();
  }

  /** 网络恢复/页面重新可见时立即重试，不等待退避计时器。 */
  retryNow(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.clearRetryTimer();
    this.retryAttempt = 0;
    return this.kick();
  }

  dispose(): void {
    this.disposed = true;
    this.clearRetryTimer();
    this.pending.clear();
  }

  pendingCount(): number {
    return this.pending.size;
  }

  private emit(state: WorkspaceSaveSyncState, error?: string, retryDelayMs?: number): void {
    if (this.disposed) return;
    const detail: WorkspaceSaveSyncDetail = { pendingCount: this.pending.size };
    if (error) detail.error = error;
    if (retryDelayMs !== undefined) detail.retryDelayMs = retryDelayMs;
    this.options.onState(state, detail);
  }

  private clearRetryTimer(): void {
    if (this.cancelRetry) {
      try {
        this.cancelRetry();
      } catch {
        // ignore
      }
      this.cancelRetry = null;
    }
  }

  private scheduleRetry(state: WorkspaceSaveSyncState, error: string): void {
    if (this.disposed) return;
    this.clearRetryTimer();
    this.retryAttempt += 1;
    const delay = workspaceSaveRetryDelay(this.retryAttempt);
    this.emit(state, error, delay);
    const schedule =
      this.options.schedule ??
      ((fn: () => void, ms: number) => {
        const timer = setTimeout(fn, ms);
        return () => clearTimeout(timer);
      });
    this.cancelRetry = schedule(() => {
      this.cancelRetry = null;
      if (this.disposed) return;
      void this.kick();
    }, delay);
  }

  private kick(): Promise<void> {
    if (this.running && this.currentRun) return this.currentRun;
    this.running = true;
    const loop = this.runLoop().finally(() => {
      this.running = false;
      this.currentRun = null;
    });
    this.currentRun = loop;
    return loop;
  }

  private async runLoop(): Promise<void> {
    while (this.pending.size > 0) {
      if (this.disposed) return;
      if (!this.options.isReady() || this.options.isBlocked()) return;
      const first = this.pending.entries().next().value as [WorkspaceCollectionRoute, unknown[]] | undefined;
      if (!first) break;
      const [collection, items] = first;
      try {
        const res = await this.options.put(collection, items, this.options.getVersion());
        this.options.setVersion(res.version);
        this.retryAttempt = 0;
        this.clearRetryTimer();
        // 保存期间如果同一集合又更新了，保留最新一份继续下一轮
        if (this.pending.get(collection) === items) this.pending.delete(collection);
        this.options.onSaved?.(collection, items);
      } catch (err) {
        const apiError = err instanceof WorkspaceApiError ? err : null;
        if (!apiError) {
          this.scheduleRetry('error', err instanceof Error && err.message ? err.message : '保存工作区失败');
          return;
        }
        if (apiError.code === 'NETWORK') {
          this.scheduleRetry('offline', apiError.message || '当前网络不可用');
          return;
        }
        if (apiError.status === 409 || apiError.code === 'WORKSPACE_CONFLICT') {
          try {
            await this.options.onConflict?.(collection, apiError);
          } catch (conflictErr) {
            // 合并失败（如重新拉取服务端失败）：保留待保存数据，退避后重试
            this.scheduleRetry(
              'error',
              conflictErr instanceof Error && conflictErr.message ? conflictErr.message : '合并服务端更新失败'
            );
            return;
          }
          if (this.options.isBlocked()) {
            this.pending.delete(collection);
            this.emit('error', '其他页面刚刚保存了更新，请重新加载');
            return;
          }
          // 若合并流程没有把该集合重新入队（无可合并的本地新增），说明已处理完这次冲突
          if (this.pending.get(collection) === items) this.pending.delete(collection);
          continue;
        }
        if (apiError.status === 401) {
          // 登录过期由 workspaceClient 触发统一退出；这里不无限重试
          this.pending.clear();
          this.emit('error', apiError.message || '登录已过期');
          return;
        }
        this.scheduleRetry('error', apiError.message || '保存工作区失败');
        return;
      }
    }
    if (this.pending.size === 0) {
      this.retryAttempt = 0;
      this.clearRetryTimer();
      this.emit('synced');
    }
  }
}