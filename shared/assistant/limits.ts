/** 智能助手第一批：多步计划与执行器的固定限制。 */
export const MAX_PLAN_STEPS = 4;
export const PLANNER_TIMEOUT_MS = 25_000;
export const PLANNER_MAX_TOKENS = 1500;
export const RUN_MAX_MS = 5 * 60_000;
/** 单步执行超时（到时间只中止当前步骤，由有限重试/失败收口，不直接取消整个任务） */
export const STEP_TIMEOUT_MS = 90_000;
/** 单步最多尝试次数（含首次）和重试退避 */
export const STEP_MAX_ATTEMPTS = 2;
export const STEP_RETRY_BASE_DELAY_MS = 200;
/** needs_input 等待教师超过 10 分钟进入 paused；测试可通过环境变量覆盖 */
export const INPUT_WAIT_TIMEOUT_MS = 10 * 60_000;
/** 任务租约时长与心跳续约间隔 */
export const RUN_LEASE_TTL_MS = 30_000;
export const RUN_LEASE_HEARTBEAT_MS = 10_000;
export const MAX_MESSAGE_CHARS = 2000;