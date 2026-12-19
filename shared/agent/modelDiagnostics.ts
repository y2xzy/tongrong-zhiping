import type { ModelErrorCode } from './errors';

/**
 * 在线模型调用的脱敏诊断日志。
 * 只允许出现以下固定字段；严禁写入提示词、图片内容、响应正文、API Key、Cookie 或账号隐私。
 */
export interface ModelCallLogMeta {
  requestId: string;
  feature: string;
  model: string;
  startedAt: string;
  durationMs: number;
  httpStatus: number | null;
  retryCount: number;
  finalErrorCategory: ModelErrorCode | 'MODEL_OUTPUT_INVALID' | 'MODEL_OUTPUT_TRUNCATED' | 'OK';
  finish_reason: string | null;
  completion_tokens: number | null;
  reasoning_tokens: number | null;
  content_len: number;
  reasoning_effort: string | null;
  max_tokens: number;
  reasoning_effort_rejected?: boolean;
}

export interface ModelRuntimeDiagnostics {
  reasoningEffortRejected: boolean;
  reasoningEffortRejectedAt: string | null;
  reasoningEffortRejectedModel: string | null;
  reasoningEffortRejectedMessage: string | null;
}

let lastReasoningEffortRejection: { at: string; model: string } | null = null;

export function recordReasoningEffortRejected(model: string): void {
  lastReasoningEffortRejection = {
    at: new Date().toISOString(),
    model: String(model || '').slice(0, 80)
  };
}

export function getModelRuntimeDiagnostics(): ModelRuntimeDiagnostics {
  if (!lastReasoningEffortRejection) {
    return {
      reasoningEffortRejected: false,
      reasoningEffortRejectedAt: null,
      reasoningEffortRejectedModel: null,
      reasoningEffortRejectedMessage: null
    };
  }
  return {
    reasoningEffortRejected: true,
    reasoningEffortRejectedAt: lastReasoningEffortRejection.at,
    reasoningEffortRejectedModel: lastReasoningEffortRejection.model,
    reasoningEffortRejectedMessage: '当前模型不接受思考强度参数，建议关闭发送'
  };
}

export function resetModelRuntimeDiagnosticsForTests(): void {
  lastReasoningEffortRejection = null;
}

export function createModelRequestId(): string {
  return `mr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function cleanFeature(value: string | undefined): string {
  const cleaned = (value ?? 'chat').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
  return cleaned || 'chat';
}

function safeNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.round(value)) : null;
}

function safeFinishReason(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
  return cleaned || null;
}

function safeReasoningEffort(value: unknown): string | null {
  return value === 'low' || value === 'high' || value === 'max' ? value : null;
}

export function logModelCall(meta: ModelCallLogMeta): void {
  const safe: ModelCallLogMeta = {
    requestId: String(meta.requestId || '').slice(0, 64),
    feature: cleanFeature(meta.feature),
    model: String(meta.model || '').slice(0, 80),
    startedAt: meta.startedAt,
    durationMs: Math.max(0, Math.round(meta.durationMs)),
    httpStatus: typeof meta.httpStatus === 'number' ? meta.httpStatus : null,
    retryCount: Math.max(0, Math.round(meta.retryCount)),
    finalErrorCategory: meta.finalErrorCategory,
    finish_reason: safeFinishReason(meta.finish_reason),
    completion_tokens: safeNumberOrNull(meta.completion_tokens),
    reasoning_tokens: safeNumberOrNull(meta.reasoning_tokens),
    content_len: Math.max(0, Math.round(Number(meta.content_len) || 0)),
    reasoning_effort: safeReasoningEffort(meta.reasoning_effort),
    max_tokens: Math.max(0, Math.round(Number(meta.max_tokens) || 0))
  };
  if (meta.reasoning_effort_rejected) safe.reasoning_effort_rejected = true;
  // 单行 JSON，字段白名单固定，避免把请求/响应内容或密钥带进日志。
  console.info(`[model-call] ${JSON.stringify(safe)}`);
}
