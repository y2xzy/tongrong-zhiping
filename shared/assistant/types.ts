import type { AgentStageEvent, CanvasArtifact } from '../types';

export type AssistantToolName =
  | 'analyzeObservation'
  | 'optimizeLesson'
  | 'generateToy'
  | 'searchKnowledge'
  | 'queryArchive'
  | 'saveArchive'
  | 'savePlan'
  | 'exportDoc';

export type AssistantStepStatus =
  | 'pending'
  | 'running'
  | 'awaiting_confirm'
  | 'completed'
  | 'needs_input'
  | 'skipped'
  | 'failed'
  | 'cancelled';

export type AssistantRunStatus =
  | 'planned'
  | 'queued'
  | 'running'
  | 'awaiting_confirmation'
  | 'needs_input'
  | 'paused'
  | 'completed'
  | 'partially_completed'
  | 'failed'
  | 'cancelled';

export interface AssistantPlanStep {
  id: string; // 's1' | 's2' | ...
  tool: AssistantToolName;
  args: Record<string, unknown>;
  dependsOn: string[];
  critical: boolean;
  reason: string; // 给老师看的一句话
}

export interface AssistantMissingField {
  field: string;
  question: string;
  requiredForStepId?: string;
}

export interface AssistantPlan {
  schemaVersion: 'assistant-plan-v1';
  intent: 'multi-step' | 'single' | 'clarify';
  steps: AssistantPlanStep[]; // 最多 4
  missing: AssistantMissingField[];
  reply: string;
}

export interface AssistantStepError {
  code: string; // NEEDS_INPUT | MODEL_UNAVAILABLE | MODEL_OUTPUT | DEPENDENCY_FAILED | CRITICAL_FAILED | CANCELLED | KB_UNAVAILABLE | INTERNAL ...
  message: string; // 面向老师的大白话
  retryable: boolean;
  missingFields?: string[];
}

export interface AssistantStepState {
  stepId: string;
  status: AssistantStepStatus;
  /** 稳定步骤幂等键：同一 run 的同一 planStep 在任何重试、恢复、重复回调中保持不变 */
  idempotencyKey?: string;
  /** 当前步骤已尝试次数（含首次） */
  attempts?: number;
  reason?: string; // skipped 时为 'dependency_failed' | 'critical_failed' | 'cancelled' | 'kb_unavailable'
  outputRef?: string; // 固定 'step:<stepId>'
  data?: Record<string, unknown>;
  artifact?: CanvasArtifact;
  error?: AssistantStepError;
  /** 需要教师确认的步骤：教师已确认才允许执行写入/导出（写档案、收藏方案、导出） */
  confirmed?: boolean;
  confirmedAt?: string;
  startedAt?: string;
  finishedAt?: string;
}

/** 持久化执行租约：只有租约持有者可以推进该任务；过期后可由启动恢复流程回收。 */
export interface AssistantRunLease {
  ownerId: string;
  acquiredAt: string;
  expiresAt: string;
}

export interface AssistantRunRecoveryEntry {
  at: string;
  reason: string;
  fromStatus: AssistantRunStatus;
  toStatus: AssistantRunStatus;
  /** 被回收时仍处于 running 的步骤（重置为 pending 后重试） */
  interruptedStepId?: string;
}

/** 持久化 SSE 事件记录：seq 从 1 递增，断线重连按 seq 游标回放。 */
export interface AssistantRunEventRecord {
  seq: number;
  event: AssistantRunEvent['event'];
  data: AssistantRunEvent['data'];
  at: string;
}

export interface AssistantRun {
  runId: string; // 'run_' + 12 位十六进制
  userId: string;
  conversationId?: string;
  status: AssistantRunStatus;
  plan: AssistantPlan;
  steps: AssistantStepState[];
  idempotencyKey?: string;
  cancelReason?: string;
  /** 创建计划时所处的班型上下文（计划卡片头部展示 + 规划提示） */
  classContext?: import('../classContext').ClassContext;
  /** 创建计划时使用的模型配置版本；执行时按该版本取快照，保存新配置不影响在途计划 */
  llmConfigVersion?: number;
  /** 计划版本：创建为 1，resume 补充参数等计划修订时递增 */
  planVersion?: number;
  /** 当前正在执行 / 等待输入 / 等待确认的步骤 ID */
  currentStepId?: string;
  /** 持久化执行租约；执行结束后清空 */
  lease?: AssistantRunLease | null;
  /** 累计步骤重试次数（含步骤超时、可重试失败和进程恢复后的重跑次数） */
  retryCount?: number;
  /** 已持久化的最后一个 SSE 事件序号（从 1 开始） */
  eventSeq?: number;
  /** 持久化事件日志（用于断线重连游标回放） */
  events?: AssistantRunEventRecord[];
  /** 等待教师补充信息开始时间（needs_input 超过 10 分钟后进入 paused） */
  needsInputSince?: string;
  pausedAt?: string;
  pauseReason?: string;
  resumedAt?: string;
  /** 错误分类：例如 NEEDS_INPUT / INPUT_WAIT_TIMEOUT / MODEL_UNAVAILABLE / user_cancelled */
  errorCategory?: string;
  /** 启动恢复次数与最近一次恢复原因 */
  recoveryCount?: number;
  lastRecoveryReason?: string;
  recoveryHistory?: AssistantRunRecoveryEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface AssistantStageEvent extends AgentStageEvent {
  stepId: string;
}

/** SSE 事件 data 形状（事件名固定为 plan / step / stage / summary / error）。seq 为传输层附带的事件序号。 */
export type AssistantRunEvent = (
  | { event: 'plan'; data: AssistantRun }
  | {
      event: 'step';
      data: {
        runId: string;
        stepId: string;
        status: AssistantStepStatus;
        reason?: string;
        outputRef?: string;
        error?: AssistantStepError;
        attempts?: number;
      };
    }
  | { event: 'stage'; data: AssistantStageEvent }
  | { event: 'summary'; data: { runId: string; status: AssistantRunStatus; replyText: string } }
  | { event: 'error'; data: { code: string; message: string; retryable: boolean } }
) & { seq?: number };

export const ASSISTANT_TOOL_NAMES: AssistantToolName[] = [
  'analyzeObservation',
  'optimizeLesson',
  'generateToy',
  'searchKnowledge',
  'queryArchive',
  'saveArchive',
  'savePlan',
  'exportDoc'
];

/** 写入或导出类工具：执行前必须先经教师确认 */
export const ASSISTANT_CONFIRM_REQUIRED_TOOLS: AssistantToolName[] = ['saveArchive', 'savePlan', 'exportDoc'];

export function isTerminalRunStatus(status: AssistantRunStatus): boolean {
  return (
    status === 'completed' ||
    status === 'partially_completed' ||
    status === 'failed' ||
    status === 'cancelled'
  );
}