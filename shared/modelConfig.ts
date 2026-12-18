import type { LLMConfig } from './types';

/** 开发者后台可调的模型配置（密钥只从服务端环境变量读取，任何响应都不下发给前端）。 */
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
  /** 密钥是否已由服务端环境变量提供（只给布尔值，绝不返回密钥内容或片段） */
  apiKeyFromEnv: boolean;
  temperature: number;
  timeoutMs: number;
  maxTokens: number;
  thinkingLevel: ThinkingLevel;
  contextLength: number;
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
  };
}

export interface ModelConfigProbeResult {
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