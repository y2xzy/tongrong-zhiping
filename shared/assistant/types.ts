import type { AgentStageEvent, CanvasArtifact } from '../types';

export type AssistantToolName = 'analyzeObservation' | 'optimizeLesson' | 'generateToy';

export type AssistantStepStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'needs_input'
  | 'skipped'
  | 'failed'
  | 'cancelled';

export type AssistantRunStatus =
  | 'planned'
  | 'running'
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
  code: string; // NEEDS_INPUT | MODEL_UNAVAILABLE | MODEL_OUTPUT | DEPENDENCY_FAILED | CRITICAL_FAILED | CANCELLED | INTERNAL ...
  message: string; // 面向老师的大白话
  retryable: boolean;
  missingFields?: string[];
}

export interface AssistantStepState {
  stepId: string;
  status: AssistantStepStatus;
  reason?: string; // skipped 时为 'dependency_failed' | 'critical_failed' | 'cancelled'
  outputRef?: string; // 固定 'step:<stepId>'
  data?: Record<string, unknown>;
  artifact?: CanvasArtifact;
  error?: AssistantStepError;
  startedAt?: string;
  finishedAt?: string;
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
  createdAt: string;
  updatedAt: string;
}

export interface AssistantStageEvent extends AgentStageEvent {
  stepId: string;
}

/** SSE 事件 data 形状（事件名固定为 plan / step / stage / summary / error）。 */
export type AssistantRunEvent =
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
      };
    }
  | { event: 'stage'; data: AssistantStageEvent }
  | { event: 'summary'; data: { runId: string; status: AssistantRunStatus; replyText: string } }
  | { event: 'error'; data: { code: string; message: string; retryable: boolean } };

export const ASSISTANT_TOOL_NAMES: AssistantToolName[] = ['analyzeObservation', 'optimizeLesson', 'generateToy'];

export function isTerminalRunStatus(status: AssistantRunStatus): boolean {
  return (
    status === 'completed' ||
    status === 'partially_completed' ||
    status === 'failed' ||
    status === 'cancelled'
  );
}