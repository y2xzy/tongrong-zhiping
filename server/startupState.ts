/**
 * 启动状态（P0-1）：
 * - server/index.ts 通过 startServer() 在开始监听前显式置为 starting；
 * - 启动恢复完成后置为 ready；
 * - 恢复失败时保持稳定错误状态 recovery_failed，健康接口仍可访问，但不允许业务请求把未知状态误判为任务不存在。
 *
 * 默认值为 ready，仅用于直接 createApp() 的单元测试/嵌入式调用；真实服务入口始终先调用 markStartupStarting()。
 */
export type StartupPhase = 'starting' | 'ready' | 'recovery_failed';

export interface StartupState {
  phase: StartupPhase;
  ready: boolean;
  errorCode?: 'STARTUP_RECOVERY_FAILED';
}

let currentState: StartupState = { phase: 'ready', ready: true };

export function getStartupState(): StartupState {
  return { ...currentState };
}

export function markStartupStarting(): void {
  currentState = { phase: 'starting', ready: false };
}

export function markStartupReady(): void {
  currentState = { phase: 'ready', ready: true };
}

export function markStartupRecoveryFailed(): void {
  currentState = { phase: 'recovery_failed', ready: false, errorCode: 'STARTUP_RECOVERY_FAILED' };
}

/** 仅供测试复位模块状态；不影响真实启动流程。 */
export function resetStartupStateForTest(): void {
  currentState = { phase: 'ready', ready: true };
}