import type { LLMConfig } from './types';

/** 开发者后台可调的模型配置（API Key 可按需在后台填写，仅服务端加密保存，任何响应都不下发明文） */
export const THINKING_LEVELS = ['low', 'medium', 'high'] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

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
  maxTokens: 4096,
  thinkingLevel: 'medium' as ThinkingLevel,
  contextLength: 16000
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
   * none＝后台没有保存密文；ok＝密文可用当前 SESSION_SECRET 正常解密；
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
  /** 非密钥配置来源：store＝后台保存过配置；env＝环境变量默认值 */
  source: 'store' | 'env';
}

export interface ModelConfigAuditEntry {
  id: string;
  at: string;
  byUserId: string;
  byUsername: string;
  action: 'save' | 'probe';
  version: number;
  changedFields: string[];
  probeResult?: {
    ok: boolean;
    connectivity: 'ok' | 'failed';
    auth: 'ok' | 'failed' | 'unknown';
    model: string;
    latencyMs: number;
    message: string;
    supportedThinkingLevels?: ThinkingLevel[];
    supportedContextLengths?: number[];
    capabilitySource?: 'provider_metadata' | 'unverified';
  };
}

export interface ModelProbeCapabilities {
  /** 供应商元数据明确返回、且属于后台可选档位的思考强度；无法确认时为空数组，绝不凭空声称 */
  supportedThinkingLevels: ThinkingLevel[];
  /** 供应商元数据明确返回的上下文长度档位；无法确认时为空数组 */
  supportedContextLengths: number[];
  source: 'provider_metadata' | 'unverified';
  note: string;
}

export type StoredApiKeyState = 'none' | 'ok' | 'secret_missing' | 'decrypt_failed';

/** 探查/保存失败的稳定错误码（不包含供应商原始报文或任何密钥片段） */
export type ModelKeyErrorCode = 'NO_API_KEY' | 'API_KEY_DECRYPT_FAILED' | 'SESSION_SECRET_MISSING';

export interface ModelConfigProbeResult extends ModelProbeCapabilities {
  ok: boolean;
  connectivity: 'ok' | 'failed';
  auth: 'ok' | 'failed' | 'unknown';
  model: string;
  latencyMs: number;
  message: string;
  /** 稳定错误码：仅在无法发起探查（未配置密钥 / 密文无法解密 / 缺少 SESSION_SECRET）时返回 */
  code?: ModelKeyErrorCode;
}

/** 服务端生效配置（LLMConfig 的超集，附带版本与调优参数） */
export interface EffectiveLLMConfig extends LLMConfig {
  configVersion: number;
  timeoutMs: number;
  maxTokens: number;
  thinkingLevel: ThinkingLevel;
  contextLength: number;
}

export function maskApiKey(apiKey: string): string | null {
  const key = apiKey.trim();
  if (!key) return null;
  if (key.length <= 8) return '****';
  return `${key.slice(0, 3)}****${key.slice(-4)}`;
}

export function thinkingLevelLabel(level: ThinkingLevel): string {
  if (level === 'low') return '省电（更快）';
  if (level === 'high') return '深入（更细）';
  return '均衡（推荐）';
}