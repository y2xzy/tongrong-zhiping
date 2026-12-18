import { AgentUnavailableError, ModelOutputError, QuotaExceededError } from '../shared/agent/errors';

export function mapAgentError(error: unknown): { status: number; code: string; message: string } {
  if (error instanceof QuotaExceededError) {
    return { status: 429, code: 'QUOTA_EXCEEDED', message: error.message };
  }
  if (error instanceof AgentUnavailableError) {
    return { status: 503, code: error.code, message: error.message };
  }
  if (error instanceof ModelOutputError) {
    return { status: 502, code: error.code, message: error.message };
  }
  return { status: 500, code: 'INTERNAL_ERROR', message: '智能体执行失败，请稍后点「重试一次」。' };
}