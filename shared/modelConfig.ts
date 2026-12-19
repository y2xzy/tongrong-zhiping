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

export interface ModelConfigProbeResult extends ModelProbeCapabilities {
  ok: boolean;
  connectivity: 'ok' | 'failed';
  auth: 'ok' | 'failed' | 'unknown';
  model: string;
  latencyMs: number;
  message: string;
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