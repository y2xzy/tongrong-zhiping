/**
 * 纯云端推理链路的类型化错误。
 * 服务端据此映射 HTTP 状态码，前端据此显示明确的失败气泡。
 */

export class AgentUnavailableError extends Error {
  readonly code = 'MODEL_UNAVAILABLE';

  constructor(message: string) {
    super(message);
    this.name = 'AgentUnavailableError';
  }
}

export class ModelOutputError extends Error {
  readonly code = 'MODEL_OUTPUT_INVALID';

  constructor(message: string) {
    super(message);
    this.name = 'ModelOutputError';
  }
}

export class QuotaExceededError extends Error {
  readonly code = 'QUOTA_EXCEEDED';

  constructor(message = '今天用得太多了，明天再来。') {
    super(message);
    this.name = 'QuotaExceededError';
  }
}

export const NO_API_KEY_MESSAGE =
  '还没有配置在线模型密钥。请先让管理员在开发者后台「模型配置」填写 API Key；后台没有保存时，才会使用服务端环境变量（密钥优先级：后台加密密钥 > 服务端环境变量 > 未配置）。';

export const TIMEOUT_MESSAGE = '在线模型响应超时了，请检查网络后点「重试一次」。';

export function isAgentFailure(error: unknown): error is AgentUnavailableError | ModelOutputError {
  return error instanceof AgentUnavailableError || error instanceof ModelOutputError;
}

/** 面向老师的大白话错误文案；未知异常也不暴露底层堆栈。 */
export function toTeacherFacingMessage(error: unknown): string {
  if (error instanceof QuotaExceededError) return error.message;
  if (isAgentFailure(error)) return error.message;
  if (error instanceof Error && /abort/i.test(error.name)) {
    return '本次生成已停止。';
  }
  return '在线模型这次没能完成，请稍后点「重试一次」。';
}