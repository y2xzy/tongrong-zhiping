/**
 * 纯云端推理链路的类型化错误。
 * 服务端据此映射 HTTP 状态码，前端据此显示明确的失败气泡。
 */

export type ModelErrorCode =
  | 'MODEL_UNAVAILABLE'
  | 'MODEL_TIMEOUT'
  | 'UPSTREAM_TIMEOUT'
  | 'CLIENT_DISCONNECT'
  | 'NETWORK_ERROR'
  | 'HTTP_401_403'
  | 'HTTP_429'
  | 'HTTP_4XX'
  | 'HTTP_5XX';

export class AgentUnavailableError extends Error {
  readonly code: ModelErrorCode;

  constructor(message: string, code: ModelErrorCode = 'MODEL_UNAVAILABLE') {
    super(message);
    this.name = 'AgentUnavailableError';
    this.code = code;
  }
}

export class ModelOutputError extends Error {
  readonly code = 'MODEL_OUTPUT_INVALID';

  constructor(message: string) {
    super(message);
    this.name = 'ModelOutputError';
  }
}

export const MODEL_OUTPUT_TRUNCATED_MESSAGE =
  '在线模型把输出额度用在了思考上，没有写出结果。请点「重试一次」；如果反复出现，请让开发者在「模型配置」里把思考强度调到省电，或调高最大输出长度。';

export class ModelOutputTruncatedError extends Error {
  readonly code = 'MODEL_OUTPUT_TRUNCATED';

  constructor(message = MODEL_OUTPUT_TRUNCATED_MESSAGE) {
    super(message);
    this.name = 'ModelOutputTruncatedError';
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

export function isAgentFailure(
  error: unknown
): error is AgentUnavailableError | ModelOutputError | ModelOutputTruncatedError {
  return (
    error instanceof AgentUnavailableError ||
    error instanceof ModelOutputError ||
    error instanceof ModelOutputTruncatedError
  );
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
