import type { LLMConfig } from './types';

/** 开发者后台可调的模型配置（API Key 可按需在后台填写，仅服务端加密保存，任何响应都不下发明文） */
export const THINKING_LEVELS = ['low', 'high', 'max'] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

/** 探查时额外验证旧档位 medium：GLM-5.3 等只接受 low / high / max，用于实测暴露不兼容档位。 */
export const THINKING_PROBE_LEVELS = ['low', 'high', 'max', 'medium'] as const;
export type ThinkingProbeLevel = (typeof THINKING_PROBE_LEVELS)[number];

export interface ThinkingLevelProbeResult {
  level: ThinkingProbeLevel;
  accepted: boolean;
  outcome: 'accepted' | 'rejected' | 'timeout' | 'network_error' | 'error';
  latencyMs: number;
  reasoningTokens: number | null;
  httpStatus: number | null;
}

export const CONTEXT_LENGTH_OPTIONS = [8000, 16000, 32000, 64000] as const;

export const MODEL_CONFIG_LIMITS = {
  baseUrlMaxLen: 300,
  modelMaxLen: 100,
  apiKeyMaxLen: 300,
  temperatureMin: 0,
  temperatureMax: 1.5,
  timeoutMsMin: 5000,
  timeoutMsMax: 180000,
  maxTokensMin: 256,
  maxTokensMax: 16384
} as const;

export const DEFAULT_MODEL_TUNING = {
  timeoutMs: 60000,
  maxTokens: 8192,
  thinkingLevel: 'low' as ThinkingLevel,
  contextLength: 16000,
  sendReasoningEffort: true
};

/** 下发给开发者后台的脱敏配置视图 */
export interface ModelConfigPublic {
  version: number;
  updatedAt: string | null;
  updatedBy: { id: string; username: string; displayName: string } | null;
  model: string;
  baseUrl: string;
  /** 服务端环境变量中是否配置了密钥（只给布尔值，绝不返回密钥内容或片段） */
  apiKeyFromEnv: boolean;
  /** 当前实际生效的密钥是否已配置（后台加密保存优先，环境变量兜底） */
  apiKeyConfigured: boolean;
  /** 当前生效密钥来源：store＝后台加密保存；env＝服务端环境变量；none＝未配置 */
  apiKeySource: 'store' | 'env' | 'none';
  /**
   * 后台密文的可解密状态（不包含任何密钥内容）：
   * none＝后台没有保存密文；ok＝密文可正常解密；
   * secret_missing＝服务端缺少 SESSION_SECRET，密文暂时无法解密；decrypt_failed＝SESSION_SECRET 已变更或密文损坏，密文无法解密。
   */
  apiKeyStoredState: StoredApiKeyState;
  /** 后台保存密钥的最后更新时间（仅状态，不含密钥内容） */
  apiKeyUpdatedAt: string | null;
  temperature: number;
  timeoutMs: number;
  maxTokens: number;
  thinkingLevel: ThinkingLevel;
  contextLength: number;
  /** 是否在模型请求体里发送 reasoning_effort（默认开；不认该参数的供应商可关闭） */
  sendReasoningEffort: boolean;
  /** 非密钥配置来源：store＝后台保存过配置；env＝环境变量默认值 */
  source: 'store' | 'env';
}

export interface ModelConfigAuditEntry {
  id: string;
  at: string;
  byUserId: string;
  byUsername: string;
  action: 'save' | 'probe' | 'migrate';
  version: number;
  changedFields: string[];
  note?: string;
  probeResult?: {
    ok: boolean;
    connectivity: 'ok' | 'failed';
    auth: 'ok' | 'failed' | 'unknown';
    model: string;
    latencyMs: number;
    message: string;
    supportedThinkingLevels?: ThinkingLevel[];
    supportedContextLengths?: number[];
    thinkingProbeResults?: ThinkingLevelProbeResult[];
    capabilitySource?: 'provider_metadata' | 'behavior_probe' | 'unverified';
  };
}

export interface ModelProbeCapabilities {
  /** 行为探查实测 HTTP 接受且属于后台可选档位的思考强度；未实测接受的一律不列 */
  supportedThinkingLevels: ThinkingLevel[];
  /** 供应商元数据明确返回的上下文长度档位；无法确认时为空数组 */
  supportedContextLengths: number[];
  /** low / high / max / medium 四档行为探查的实测结果（只含接受与否、耗时、reasoning_tokens、HTTP 状态） */
  thinkingProbeResults: ThinkingLevelProbeResult[];
  source: 'provider_metadata' | 'behavior_probe' | 'unverified';
  note: string;
}

export type StoredApiKeyState = 'none' | 'ok' | 'secret_missing' | 'decrypt_failed';

/** 探查/保存失败的稳定错误码（不包含供应商原始报文或任何密钥片段） */
export type ModelKeyErrorCode = 'NO_API_KEY' | 'API_KEY_DECRYPT_FAILED' | 'SESSION_SECRET_MISSING';

/**
 * 探查失败时的稳定分类（不包含供应商原始报文或任何密钥片段）：
 * HTTP_3XX＝接口地址回了重定向（出站请求一律不跟随跳转，跳转目标可能指向内网或云元数据地址）。
 */
export type ModelProbeErrorCategory =
  | 'MODEL_TIMEOUT'
  | 'UPSTREAM_TIMEOUT'
  | 'NETWORK_ERROR'
  | 'HTTP_3XX'
  | 'HTTP_401_403'
  | 'HTTP_429'
  | 'HTTP_4XX'
  | 'HTTP_5XX';

export interface ModelConfigProbeResult extends ModelProbeCapabilities {
  ok: boolean;
  connectivity: 'ok' | 'failed';
  auth: 'ok' | 'failed' | 'unknown';
  model: string;
  latencyMs: number;
  message: string;
  /** 稳定错误码：仅在无法发起探查（未配置密钥 / 密文无法解密 / 缺少 SESSION_SECRET）时返回 */
  code?: ModelKeyErrorCode;
  /** 探查失败时的稳定分类（MODEL_TIMEOUT / UPSTREAM_TIMEOUT / NETWORK_ERROR / HTTP_3XX / HTTP_401_403 / HTTP_429 / HTTP_4XX / HTTP_5XX） */
  errorCategory?: ModelProbeErrorCategory;
}

/** 服务端生效配置（LLMConfig 的超集，附带版本与调优参数） */
export interface EffectiveLLMConfig extends LLMConfig {
  configVersion: number;
  timeoutMs: number;
  maxTokens: number;
  thinkingLevel: ThinkingLevel;
  contextLength: number;
  sendReasoningEffort: boolean;
}

export function maskApiKey(apiKey: string): string | null {
  const key = apiKey.trim();
  if (!key) return null;
  if (key.length <= 8) return '****';
  return `${key.slice(0, 3)}****${key.slice(-4)}`;
}

export function thinkingLevelLabel(level: ThinkingLevel): string {
  if (level === 'low') return '省电（更快，推荐日常）';
  if (level === 'high') return '深入（更细）';
  return '最深（最慢，不建议日常）';
}

export function thinkingProbeLevelLabel(level: ThinkingProbeLevel): string {
  if (level === 'medium') return '均衡（旧档位 medium，已停用）';
  return thinkingLevelLabel(level);
}
