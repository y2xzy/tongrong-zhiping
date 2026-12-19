import { AgentUnavailableError, ModelOutputError, ModelOutputTruncatedError, QuotaExceededError } from '../shared/agent/errors';

export function mapAgentError(error: unknown): { status: number; code: string; message: string } {
  if (error instanceof QuotaExceededError) {
    return { status: 429, code: 'QUOTA_EXCEEDED', message: error.message };
  }
  if (error instanceof AgentUnavailableError) {
    const timeout = error.code === 'MODEL_TIMEOUT' || error.code === 'UPSTREAM_TIMEOUT';
    return { status: timeout ? 504 : 503, code: error.code, message: error.message };
  }
  if (error instanceof ModelOutputTruncatedError || error instanceof ModelOutputError) {
    return { status: 502, code: error.code, message: error.message };
  }
  return { status: 500, code: 'INTERNAL_ERROR', message: '智能体执行失败，请稍后点「重试一次」。' };
}
