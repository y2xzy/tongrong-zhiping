import { randomUUID } from 'node:crypto';
import type { AssistantRun, AssistantRunEventRecord, AssistantRunStatus } from '../../shared/assistant/types';
import { INPUT_WAIT_TIMEOUT_MS, RUN_LEASE_HEARTBEAT_MS, RUN_LEASE_TTL_MS } from '../../shared/assistant/limits';
import { toTeacherFacingMessage } from '../../shared/agent/errors';
import type { AuthUser } from '../auth/middleware';
import { readUsersSync } from '../auth/userStore';
import { makeOnModelCall } from '../auth/quota';
import { getEffectiveLLMConfig } from '../modelConfig/store';
import { cancelActiveRun, runPlan } from './executor';
import { makeKbSearchForUser } from './kbBridge';
import {
  appendRunEvent,
  makeSummaryEvent,
  snapshot,
  snapshotRunWithoutEvents
} from './runEvents';
import { runStore } from './runStore';

/**
 * 长任务运行管理（P0-1）：
 * - 任务状态与事件日志持久化在 run 文件（runStore），内存只保存当前进程的活跃执行句柄与订阅者，不是任务状态来源；
 * - 执行与 SSE 连接解耦：客户端断开只移除订阅，不 abort 服务端执行；
 * - 同一 run 的状态变更（启动/确认/续跑/取消/暂停/恢复扫描）通过进程内 per-run 锁串行；
 * - 启动恢复只重跑未完成/被中断的步骤，已完成步骤及其副作用不会重复执行。
 */

export interface RunRecoverySummary {
  recovered: string[];
  paused: string[];
  skipped: string[];
}

interface ActiveExecution {
  runId: string;
  userId: string;
  cancelReason: string | null;
  promise: Promise<void>;
}

const instanceId = `${process.pid}-${randomUUID().slice(0, 8)}`;
/** 一个 run 最多自动恢复 3 次；超过后标记失败，停止重跑 */
export const MAX_RUN_RECOVERIES = 3;
const activeExecutions = new Map<string, ActiveExecution>();
const subscribers = new Map<string, Set<(record: AssistantRunEventRecord) => void>>();
const inputTimers = new Map<string, NodeJS.Timeout>();

const locks = new Map<string, Promise<unknown>>();

/** 同一 run 的进程内串行锁（不跨进程；跨实例互斥由租约边界标记为未完成事项）。 */
export function withRunLock<T>(runId: string, task: () => Promise<T>): Promise<T> {
  const prev = locks.get(runId) ?? Promise.resolve();
  const tail = prev.then(task, task);
  const guarded = tail.then(
    () => undefined,
    () => undefined
  );
  locks.set(runId, guarded);
  void guarded.finally(() => {
    if (locks.get(runId) === guarded) locks.delete(runId);
  });
  return tail;
}

export function getRunManagerInstanceId(): string {
  return instanceId;
}

function positiveEnvMs(name: string, fallback: number): number {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

export function getInputWaitTimeoutMs(): number {
  return positiveEnvMs('ASSISTANT_INPUT_WAIT_TIMEOUT_MS', INPUT_WAIT_TIMEOUT_MS);
}

function leaseTtlMs(): number {
  return positiveEnvMs('ASSISTANT_RUN_LEASE_TTL_MS', RUN_LEASE_TTL_MS);
}

function heartbeatIntervalMs(ttl: number): number {
  return Math.max(20, Math.min(positiveEnvMs('ASSISTANT_RUN_LEASE_HEARTBEAT_MS', RUN_LEASE_HEARTBEAT_MS), Math.floor(ttl / 2)));
}

export function makeRunLease(nowMs = Date.now()) {
  return {
    ownerId: instanceId,
    acquiredAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + leaseTtlMs()).toISOString()
  };
}

export function resolveAuthUser(userId: string): AuthUser | null {
  const record = readUsersSync().find((item) => item.id === userId);
  if (!record || record.deletedAt || record.disabled) return null;
  return {
    id: record.id,
    username: record.username,
    displayName: record.displayName,
    role: record.role,
    dailyQuota: record.dailyQuota
  };
}

/* -------------------------- 订阅（SSE 连接与执行解耦） -------------------------- */

export function subscribeRunEvents(
  runId: string,
  listener: (record: AssistantRunEventRecord) => void
): () => void {
  let set = subscribers.get(runId);
  if (!set) {
    set = new Set();
    subscribers.set(runId, set);
  }
  set.add(listener);
  return () => {
    const current = subscribers.get(runId);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) subscribers.delete(runId);
  };
}

export function publishRunEvent(runId: string, record: AssistantRunEventRecord): void {
  const set = subscribers.get(runId);
  if (!set) return;
  for (const listener of [...set]) {
    try {
      listener(record);
    } catch {
      // 单个订阅者异常不影响其他订阅者和后台任务
    }
  }
}

export function isExecutionActive(runId: string): boolean {
  return activeExecutions.has(runId);
}

/** 当前进程里该账号是否有活跃执行（配合 persisted 状态，避免文件扫描瞬时抖动漏判“已有任务在跑”）。 */
export function hasActiveExecutionForUser(userId: string, excludeRunId?: string): boolean {
  for (const entry of activeExecutions.values()) {
    if (entry.userId === userId && entry.runId !== excludeRunId) return true;
  }
  return false;
}

export function getActiveExecutionCount(): number {
  return activeExecutions.size;
}

export async function waitForExecution(runId: string, timeoutMs = 8000): Promise<void> {
  const entry = activeExecutions.get(runId);
  if (!entry) return;
  let timer: NodeJS.Timeout | null = null;
  try {
    await Promise.race([
      entry.promise.catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/* -------------------------- 输入超时暂停 -------------------------- */

export function clearInputPauseTimer(runId: string): void {
  const timer = inputTimers.get(runId);
  if (timer) {
    clearTimeout(timer);
    inputTimers.delete(runId);
  }
}

function scheduleInputPause(run: AssistantRun): void {
  clearInputPauseTimer(run.runId);
  if (run.status !== 'needs_input') return;
  const sinceMs = Date.parse(run.needsInputSince ?? run.updatedAt ?? run.createdAt);
  const base = Number.isFinite(sinceMs) ? sinceMs : Date.now();
  const delay = Math.max(0, base + getInputWaitTimeoutMs() - Date.now());
  const timer = setTimeout(() => {
    inputTimers.delete(run.runId);
    void withRunLock(run.runId, async () => {
      const fresh = await runStore.get(run.userId, run.runId);
      if (!fresh || fresh.status !== 'needs_input') return;
      await pauseInputRunIfExpiredLocked(fresh);
    }).catch(() => undefined);
  }, delay);
  timer.unref?.();
  inputTimers.set(run.runId, timer);
}

async function pauseInputRunIfExpiredLocked(run: AssistantRun): Promise<boolean> {
  if (run.status !== 'needs_input') return false;
  const sinceMs = Date.parse(run.needsInputSince ?? run.updatedAt ?? run.createdAt);
  if (Number.isFinite(sinceMs) && Date.now() - sinceMs < getInputWaitTimeoutMs()) return false;
  run.needsInputSince = Number.isFinite(sinceMs) ? new Date(sinceMs).toISOString() : run.needsInputSince ?? run.updatedAt;
  run.status = 'paused';
  run.pausedAt = new Date().toISOString();
  run.pauseReason = 'input_wait_timeout';
  run.errorCategory = 'INPUT_WAIT_TIMEOUT';
  run.lease = null;
  run.updatedAt = new Date().toISOString();
  const record = appendRunEvent(run, makeSummaryEvent(run));
  await runStore.save(run);
  publishRunEvent(run.runId, record);
  clearInputPauseTimer(run.runId);
  return true;
}

/** 查询/打开任务前调用：若等待教师输入已超过 10 分钟且定时器尚未触发，立即落盘 paused。 */
export async function pauseExpiredInputRun(userId: string, runId: string): Promise<AssistantRun | null> {
  return withRunLock(runId, async () => {
    const run = await runStore.get(userId, runId);
    if (!run) return null;
    if (run.status !== 'needs_input') return run;
    await pauseInputRunIfExpiredLocked(run);
    return run;
  });
}

/* -------------------------- 执行启动 -------------------------- */

export interface LaunchOptions {
  stepTimeoutMs?: number;
  retryDelayMs?: number;
  maxStepAttempts?: number;
}

/**
 * 启动后台执行。调用方必须已持有该 run 的 withRunLock，并已把 run 置为 queued、写入租约并 save。
 * 执行器会自行把状态推进为 running；这里返回后执行在后台继续，SSE 连接断开不会取消它。
 */
export function launchRunExecution(user: AuthUser, run: AssistantRun, launchOptions: LaunchOptions = {}): void {
  if (activeExecutions.has(run.runId)) return;

  const entry: ActiveExecution = {
    runId: run.runId,
    userId: run.userId,
    cancelReason: null,
    promise: Promise.resolve()
  };
  activeExecutions.set(run.runId, entry);
  const runId = run.runId;
  const ownerId = run.lease?.ownerId ?? instanceId;

  const ttl = leaseTtlMs();
  const heartbeat = setInterval(() => {
    if (activeExecutions.get(runId) !== entry) return;
    if (!run.lease || run.lease.ownerId !== ownerId || run.lease.ownerId.startsWith('done-')) return;
    // 续约纳入同一 run 的进程内锁，避免与取消/确认/恢复等状态变更并发覆盖
    void withRunLock(runId, async () => {
      if (activeExecutions.get(runId) !== entry) return;
      if (!run.lease || run.lease.ownerId !== ownerId || run.lease.ownerId.startsWith('done-')) return;
      const fresh = (await runStore.get(run.userId, runId).catch(() => null)) ?? run;
      if (fresh.status !== 'running' && fresh.status !== 'queued') return;
      if (!fresh.lease || fresh.lease.ownerId !== ownerId) return;
      const nextExpiresAt = new Date(Date.now() + ttl).toISOString();
      fresh.lease.expiresAt = nextExpiresAt;
      run.lease.expiresAt = nextExpiresAt;
      await runStore.save(fresh);
    }).catch(() => undefined);
  }, heartbeatIntervalMs(ttl));
  heartbeat.unref?.();

  entry.promise = (async () => {
    try {
      await runPlan({
        run,
        user: { id: user.id },
        emit: () => undefined,
        onEventRecord: (record) => publishRunEvent(runId, record),
        getCancelReason: () => entry.cancelReason,
        llmConfig: getEffectiveLLMConfig(run.llmConfigVersion),
        onModelCall: makeOnModelCall(user),
        kbSearch: makeKbSearchForUser(run.userId),
        store: runStore,
        ...(launchOptions.stepTimeoutMs !== undefined ? { stepTimeoutMs: launchOptions.stepTimeoutMs } : {}),
        ...(launchOptions.retryDelayMs !== undefined ? { retryDelayMs: launchOptions.retryDelayMs } : {}),
        ...(launchOptions.maxStepAttempts !== undefined ? { maxStepAttempts: launchOptions.maxStepAttempts } : {})
      });
    } catch (error) {
      await markExecutionFatal(run, error).catch(() => undefined);
    } finally {
      clearInterval(heartbeat);
      if (activeExecutions.get(runId) === entry) activeExecutions.delete(runId);
      // 执行段结束（含 needs_input / awaiting_confirmation）：若在等待教师输入，挂 10 分钟暂停计时器
      try {
        const fresh = await runStore.get(run.userId, run.runId);
        if (fresh) scheduleInputPause(fresh);
      } catch {
        scheduleInputPause(run);
      }
    }
  })();
}

async function markExecutionFatal(run: AssistantRun, error: unknown): Promise<void> {
  const fresh = (await runStore.get(run.userId, run.runId).catch(() => null)) ?? run;
  if (fresh.status !== 'running' && fresh.status !== 'queued') return;
  const code = (error as { name?: string } | null)?.name === 'QuotaExceededError' ? 'QUOTA_EXCEEDED' : 'INTERNAL';
  fresh.status = 'failed';
  fresh.lease = null;
  fresh.currentStepId = undefined;
  fresh.errorCategory = code;
  const running = fresh.steps.find((state) => state.status === 'running');
  if (running) {
    running.status = 'failed';
    running.error = { code, message: toTeacherFacingMessage(error), retryable: false };
    running.finishedAt = new Date().toISOString();
  }
  fresh.updatedAt = new Date().toISOString();
  const errorRecord = appendRunEvent(fresh, {
    event: 'error',
    data: { code, message: toTeacherFacingMessage(error), retryable: false }
  });
  await runStore.save(fresh);
  publishRunEvent(fresh.runId, errorRecord);
  const summaryRecord = appendRunEvent(fresh, makeSummaryEvent(fresh));
  await runStore.save(fresh);
  publishRunEvent(fresh.runId, summaryRecord);
}

/**
 * 在 withRunLock 内调用：给 run 设置 queued 状态与租约、落盘，然后启动后台执行。
 */
export async function enqueueAndLaunchRunLocked(
  user: AuthUser,
  run: AssistantRun,
  launchOptions: LaunchOptions = {}
): Promise<void> {
  if (activeExecutions.has(run.runId)) throw Object.assign(new Error('RUN_ALREADY_RUNNING'), { code: 'RUN_ALREADY_RUNNING' });
  clearInputPauseTimer(run.runId);
  run.status = 'queued';
  run.lease = makeRunLease();
  delete run.cancelReason;
  run.updatedAt = new Date().toISOString();
  await runStore.save(run);
  launchRunExecution(user, run, launchOptions);
}

/** 取消当前进程内正在执行的 run；由执行器收口并写入终态。 */
export function requestCancelActiveRun(runId: string, reason = 'user_cancelled'): boolean {
  const entry = activeExecutions.get(runId);
  if (!entry) return false;
  entry.cancelReason = reason;
  return cancelActiveRun(runId, reason);
}

/* -------------------------- 启动恢复 -------------------------- */

function isLeaseOwnerAlive(ownerId: string): boolean {
  if (ownerId === instanceId) return false; // 同一实例但不在 activeExecutions → 该执行已不在运行
  const match = /^(\d+)-/.exec(ownerId);
  if (!match) return false;
  const pid = Number(match[1]);
  if (!Number.isFinite(pid) || pid <= 0) return false;
  if (pid === process.pid) return false; // 同进程不同实例 ID（重启模拟/旧实例）视为已死
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function recoveryDecision(run: AssistantRun): { recover: boolean; reason: string } {
  const lease = run.lease;
  if (!lease) return { recover: true, reason: 'server_restart' };
  const expiresMs = Date.parse(lease.expiresAt);
  const expired = !Number.isFinite(expiresMs) || expiresMs <= Date.now();
  if (lease.ownerId !== instanceId && isLeaseOwnerAlive(lease.ownerId) && !expired) {
    // 另一个仍存活的实例持有未过期租约：不抢占（多实例强互斥仍为未完成事项，这里只做安全跳过）
    return { recover: false, reason: 'lease_active_elsewhere' };
  }
  return { recover: true, reason: expired ? 'lease_expired' : 'server_restart' };
}

async function markRunFailedLocked(run: AssistantRun, code: string, message: string): Promise<void> {
  run.status = 'failed';
  run.lease = null;
  run.currentStepId = undefined;
  run.errorCategory = code;
  run.updatedAt = new Date().toISOString();
  const errorRecord = appendRunEvent(run, {
    event: 'error',
    data: { code, message, retryable: false }
  });
  await runStore.save(run);
  publishRunEvent(run.runId, errorRecord);
  const summaryRecord = appendRunEvent(run, makeSummaryEvent(run));
  await runStore.save(run);
  publishRunEvent(run.runId, summaryRecord);
}

/**
 * 服务启动时扫描所有账号的未完成任务：
 * - running / queued：回收过期或所属进程已不在的租约，把中断步骤重置为 pending，记录恢复原因，重新排队执行；
 * - 仍存活实例持有未过期租约：跳过，不抢占；
 * - needs_input 已超过 10 分钟：转为 paused；
 * - 已完成步骤保留 completed 与产物，不重复执行副作用。
 */
export async function recoverUnfinishedRuns(): Promise<RunRecoverySummary> {
  const summary: RunRecoverySummary = { recovered: [], paused: [], skipped: [] };
  const all = await runStore.listAllRuns();
  for (const listed of all) {
    await withRunLock(listed.runId, async () => {
      if (activeExecutions.has(listed.runId)) return;
      const run = (await runStore.get(listed.userId, listed.runId)) ?? listed;

      if (run.status === 'needs_input') {
        if (await pauseInputRunIfExpiredLocked(run)) summary.paused.push(run.runId);
        else scheduleInputPause(run);
        return;
      }
      if (run.status !== 'running' && run.status !== 'queued') return;

      const decision = recoveryDecision(run);
      if (!decision.recover) {
        summary.skipped.push(run.runId);
        return;
      }

      const user = resolveAuthUser(run.userId);
      if (!user) {
        await markRunFailedLocked(run, 'ACCOUNT_UNAVAILABLE', '这个任务所属的账号已停用或不存在，任务没有继续执行。');
        summary.skipped.push(run.runId);
        return;
      }

      const fromStatus: AssistantRunStatus = run.status;
      const currentRecoveryCount = run.recoveryCount ?? 0;
      if (currentRecoveryCount >= MAX_RUN_RECOVERIES) {
        // 恢复次数用尽：不再重跑，直接标记失败，避免反复崩溃/重启造成无限恢复循环
        await markRunFailedLocked(
          run,
          'RECOVERY_LIMIT_EXCEEDED',
          `这个任务已自动恢复 ${MAX_RUN_RECOVERIES} 次仍未完成，为避免反复重试已停止，请重新发起。`
        );
        summary.skipped.push(run.runId);
        return;
      }
      const interrupted = run.steps.find((state) => state.status === 'running');
      if (interrupted) {
        interrupted.status = 'pending';
        delete interrupted.error;
        delete interrupted.finishedAt;
      }
      run.status = 'queued';
      run.lease = null;
      run.retryCount = (run.retryCount ?? 0) + 1;
      run.recoveryCount = currentRecoveryCount + 1;
      run.lastRecoveryReason = decision.reason;
      if (!Array.isArray(run.recoveryHistory)) run.recoveryHistory = [];
      run.recoveryHistory.push({
        at: new Date().toISOString(),
        reason: decision.reason,
        fromStatus,
        toStatus: 'queued',
        ...(interrupted ? { interruptedStepId: interrupted.stepId } : {})
      });
      run.updatedAt = new Date().toISOString();
      await runStore.save(run);
      await enqueueAndLaunchRunLocked(user, run);
      summary.recovered.push(run.runId);
    });
  }
  return summary;
}

/** 仅测试/诊断用：读取 run 的对外快照（不含内部锁与订阅）。 */
export function snapshotRunForResponse(run: AssistantRun): AssistantRun {
  return snapshotRunWithoutEvents(run) as AssistantRun;
}