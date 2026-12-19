import fs from 'node:fs';
import path from 'node:path';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import {
  DEFAULT_MODEL_TUNING,
  MODEL_CONFIG_LIMITS,
  THINKING_LEVELS,
  CONTEXT_LENGTH_OPTIONS,
  type EffectiveLLMConfig,
  type ModelConfigAuditEntry,
  type ModelConfigProbeResult,
  type ModelConfigPublic,
  type ModelProbeCapabilities,
  type StoredApiKeyState,
  type ThinkingLevel
} from '../../shared/modelConfig';
import type { LLMConfig } from '../../shared/types';
import { resolveLLMConfig } from '../llmConfig';
import { getDataDir, getModelConfigAuditFile, getModelConfigFile } from '../auth/paths';
import { writeFileAtomicSync } from '../fs/atomicWrite';

/**
 * 模型配置服务端化（密钥边界：允许开发者后台填写 API Key，按既定决策仅加密保存在服务端）：
 * - 配置文件：server/data/model-config.json（模型/地址/调优参数 + AES-256-GCM 加密后的 apiKeyEncrypted，绝不落明文）
 * - 审计文件：server/data/model-config-audit.json（只记字段名和探查结果，不记任何密钥内容或片段）
 * - 生效密钥优先级：后台加密密钥 > 服务端环境变量 > 未配置（DEEPSEEK_API_KEY）
 * - 加密密钥由服务端环境变量 SESSION_SECRET 派生；SESSION_SECRET 丢失或变更会导致已保存的 API Key 无法解密，此时按优先级回退（环境变量或未配置），需要重新填写后台密钥
 * - 响应只返回脱敏状态（是否配置/来源/更新时间），不回显密钥、不返回片段
 * - 密钥明文不得出现在响应、审计、日志、反馈、浏览器 localStorage 或 Git 中
 * - 生效规则：每次模型调用开始时取一次快照；保存后新请求立即用新版本，已开始的请求继续用旧版本快照
 */

export interface StoredModelConfig {
  version: number;
  updatedAt: string;
  updatedBy: { id: string; username: string; displayName: string } | null;
  model: string;
  baseUrl: string;
  temperature: number;
  timeoutMs: number;
  maxTokens: number;
  thinkingLevel: ThinkingLevel;
  contextLength: number;
  /** AES-256-GCM 密文（格式 v1:iv.tag.cipher），仅服务端持有；不返回前端、不写审计 */
  apiKeyEncrypted?: string | null;
  apiKeyUpdatedAt?: string | null;
}

export class ModelConfigValidationError extends Error {
  field: string;
  /** 稳定错误码：普通字段校验为 VALIDATION_ERROR；缺少 SESSION_SECRET 时为 SESSION_SECRET_MISSING */
  code: string;
  constructor(field: string, message: string, code = 'VALIDATION_ERROR') {
    super(message);
    this.name = 'ModelConfigValidationError';
    this.field = field;
    this.code = code;
  }
}

let state: StoredModelConfig | null = null;
let loadedDataDir: string | null = null;
const snapshots = new Map<number, EffectiveLLMConfig>();

export function resetModelConfigForTests(): void {
  state = null;
  loadedDataDir = null;
  snapshots.clear();
}

function envBaseline(): StoredModelConfig {
  const base = resolveLLMConfig({});
  return {
    version: 0,
    updatedAt: '',
    updatedBy: null,
    model: base.model,
    baseUrl: base.baseUrl,
    temperature: base.temperature,
    timeoutMs: DEFAULT_MODEL_TUNING.timeoutMs,
    maxTokens: DEFAULT_MODEL_TUNING.maxTokens,
    thinkingLevel: DEFAULT_MODEL_TUNING.thinkingLevel,
    contextLength: DEFAULT_MODEL_TUNING.contextLength
  };
}

const API_KEY_ENC_PREFIX = 'v1:';

function encryptionKey(): Buffer | null {
  const secret = process.env.SESSION_SECRET?.trim();
  if (!secret) return null;
  return createHash('sha256').update(`trzp-model-config:${secret}`).digest();
}

function encryptApiKey(plain: string): string {
  const key = encryptionKey();
  if (!key) {
    throw new ModelConfigValidationError(
      'apiKey',
      '服务端缺少 SESSION_SECRET，暂时不能保存 API Key。SESSION_SECRET 丢失或变更会导致已保存的 API Key 无法解密，请先在服务端环境变量中恢复原值。',
      'SESSION_SECRET_MISSING'
    );
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${API_KEY_ENC_PREFIX}${iv.toString('base64url')}.${tag.toString('base64url')}.${enc.toString('base64url')}`;
}

/**
 * 检查后台密文状态（只返回状态，不回显任何密文/明文）：
 * - none：没有保存密文；
 * - ok：当前 SESSION_SECRET 可解密；
 * - secret_missing：服务端缺少 SESSION_SECRET；
 * - decrypt_failed：SESSION_SECRET 已变更、密文损坏或格式不合法。
 */
function inspectStoredApiKey(enc: unknown): { state: StoredApiKeyState; plain: string | null } {
  if (enc === null || enc === undefined || enc === '') return { state: 'none', plain: null };
  if (typeof enc !== 'string' || !enc.startsWith(API_KEY_ENC_PREFIX)) return { state: 'decrypt_failed', plain: null };
  const key = encryptionKey();
  if (!key) return { state: 'secret_missing', plain: null };
  try {
    const parts = enc.slice(API_KEY_ENC_PREFIX.length).split('.');
    if (parts.length !== 3) return { state: 'decrypt_failed', plain: null };
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const ciphertext = Buffer.from(parts[2], 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    if (!plain) return { state: 'decrypt_failed', plain: null };
    return { state: 'ok', plain };
  } catch {
    return { state: 'decrypt_failed', plain: null };
  }
}

/**
 * 密钥来源优先级：后台加密密钥 > 服务端环境变量 > 未配置；
 * 后台密文无法解密时不会假装能用，storedKeyState 会明确返回 secret_missing / decrypt_failed，由调用方给出稳定错误提示。
 */
function resolveApiKey(cfg: StoredModelConfig): {
  apiKey: string;
  source: 'store' | 'env' | 'none';
  storedKeyState: StoredApiKeyState;
} {
  const inspected = inspectStoredApiKey(cfg.apiKeyEncrypted);
  if (inspected.state === 'ok' && inspected.plain) {
    return { apiKey: inspected.plain, source: 'store', storedKeyState: 'ok' };
  }
  const envKey = process.env.DEEPSEEK_API_KEY?.trim() || '';
  if (envKey) return { apiKey: envKey, source: 'env', storedKeyState: inspected.state };
  return { apiKey: '', source: 'none', storedKeyState: inspected.state };
}

function loadState(): StoredModelConfig {
  const dir = getDataDir();
  if (state && loadedDataDir === dir) return state;
  loadedDataDir = dir;
  snapshots.clear();
  const baseline = envBaseline();
  try {
    const file = getModelConfigFile();
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
      // 兼容旧文件：只读取已知字段；旧版明文 apiKey 一律忽略、绝不使用也不保留
      const apiKeyEncrypted =
        typeof raw.apiKeyEncrypted === 'string' && raw.apiKeyEncrypted.startsWith(API_KEY_ENC_PREFIX)
          ? raw.apiKeyEncrypted
          : null;
      state = {
        version: typeof raw.version === 'number' && raw.version >= 0 ? raw.version : 0,
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
        updatedBy:
          raw.updatedBy && typeof raw.updatedBy === 'object'
            ? (raw.updatedBy as StoredModelConfig['updatedBy'])
            : null,
        model: typeof raw.model === 'string' ? raw.model : baseline.model,
        baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : baseline.baseUrl,
        temperature: typeof raw.temperature === 'number' ? raw.temperature : baseline.temperature,
        timeoutMs: typeof raw.timeoutMs === 'number' ? raw.timeoutMs : baseline.timeoutMs,
        maxTokens: typeof raw.maxTokens === 'number' ? raw.maxTokens : baseline.maxTokens,
        thinkingLevel: (THINKING_LEVELS as readonly string[]).includes(String(raw.thinkingLevel))
          ? (raw.thinkingLevel as ThinkingLevel)
          : baseline.thinkingLevel,
        contextLength: (CONTEXT_LENGTH_OPTIONS as readonly number[]).includes(Number(raw.contextLength))
          ? Number(raw.contextLength)
          : baseline.contextLength,
        apiKeyEncrypted,
        apiKeyUpdatedAt: apiKeyEncrypted && typeof raw.apiKeyUpdatedAt === 'string' ? raw.apiKeyUpdatedAt : null
      };
      snapshots.set(state.version, buildEffective(state));
      return state;
    }
  } catch {
    // 配置损坏时回退环境变量基线，不阻断服务
  }
  state = baseline;
  snapshots.set(0, buildEffective(state));
  return state;
}

function buildEffective(cfg: StoredModelConfig): EffectiveLLMConfig {
  const { apiKey } = resolveApiKey(cfg);
  return {
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    apiKey,
    temperature: cfg.temperature,
    printerBedMm: 200,
    configVersion: cfg.version,
    timeoutMs: cfg.timeoutMs,
    maxTokens: cfg.maxTokens,
    thinkingLevel: cfg.thinkingLevel,
    contextLength: cfg.contextLength
  };
}

function persist(cfg: StoredModelConfig): void {
  const dir = path.dirname(getModelConfigFile());
  fs.mkdirSync(dir, { recursive: true });
  const file = getModelConfigFile();
  // 只落盘已知的非密钥字段（显式重建，杜绝把任何 apiKey 字段带进文件）
  const clean: StoredModelConfig = {
    version: cfg.version,
    updatedAt: cfg.updatedAt,
    updatedBy: cfg.updatedBy,
    model: cfg.model,
    baseUrl: cfg.baseUrl,
    temperature: cfg.temperature,
    timeoutMs: cfg.timeoutMs,
    maxTokens: cfg.maxTokens,
    thinkingLevel: cfg.thinkingLevel,
    contextLength: cfg.contextLength,
    apiKeyEncrypted: cfg.apiKeyEncrypted ?? null,
    apiKeyUpdatedAt: cfg.apiKeyUpdatedAt ?? null
  };
  // 原子写入（含 Windows 瞬时占用重试）；保留 0600 权限
  writeFileAtomicSync(file, JSON.stringify(clean, null, 2), { encoding: 'utf8', mode: 0o600 });
}

function appendAudit(entry: Omit<ModelConfigAuditEntry, 'id'>): void {
  try {
    const file = getModelConfigAuditFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let list: ModelConfigAuditEntry[] = [];
    if (fs.existsSync(file)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
        if (Array.isArray(parsed)) list = parsed as ModelConfigAuditEntry[];
      } catch {
        list = [];
      }
    }
    list.push({ ...entry, id: `mc_${randomBytes(6).toString('hex')}` });
    if (list.length > 200) list = list.slice(-200);
    fs.writeFileSync(file, JSON.stringify(list, null, 2), 'utf8');
  } catch {
    // 审计失败不影响主流程
  }
}

export function getModelConfigAudit(limit = 50): ModelConfigAuditEntry[] {
  try {
    const file = getModelConfigAuditFile();
    if (!fs.existsSync(file)) return [];
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (!Array.isArray(parsed)) return [];
    return (parsed as ModelConfigAuditEntry[]).slice(-limit).reverse();
  } catch {
    return [];
  }
}

export function getPublicModelConfig(): ModelConfigPublic {
  const cfg = loadState();
  const fromStore = fs.existsSync(getModelConfigFile());
  const keyInfo = resolveApiKey(cfg);
  return {
    version: cfg.version,
    updatedAt: cfg.updatedAt || null,
    updatedBy: cfg.updatedBy,
    model: cfg.model,
    baseUrl: cfg.baseUrl,
    apiKeyFromEnv: Boolean(process.env.DEEPSEEK_API_KEY?.trim()),
    apiKeyConfigured: Boolean(keyInfo.apiKey),
    apiKeySource: keyInfo.source,
    apiKeyStoredState: keyInfo.storedKeyState,
    apiKeyUpdatedAt: cfg.apiKeyEncrypted ? cfg.apiKeyUpdatedAt ?? null : null,
    temperature: cfg.temperature,
    timeoutMs: cfg.timeoutMs,
    maxTokens: cfg.maxTokens,
    thinkingLevel: cfg.thinkingLevel,
    contextLength: cfg.contextLength,
    source: fromStore ? 'store' : 'env'
  };
}

/** 规则：保存后新请求立即用新版本；已开始的请求按 version 取旧快照。 */
export function getEffectiveLLMConfig(version?: number): EffectiveLLMConfig {
  const cfg = loadState();
  if (typeof version === 'number') {
    const snap = snapshots.get(version);
    if (snap) return { ...snap };
  }
  return buildEffective(cfg);
}

export function isServerModelReady(): boolean {
  return Boolean(getEffectiveLLMConfig().apiKey);
}

export interface SaveModelConfigInput {
  model?: unknown;
  baseUrl?: unknown;
  /** 填写非空值表示新增/更新后台加密保存的 API Key；留空/省略表示保持不变（环境变量继续兜底） */
  apiKey?: unknown;
  /** true 表示清除后台保存的 API Key，改用服务端环境变量 */
  clearApiKey?: unknown;
  temperature?: unknown;
  timeoutMs?: unknown;
  maxTokens?: unknown;
  thinkingLevel?: unknown;
  contextLength?: unknown;
}

function validateApiKey(v: unknown): string {
  if (typeof v !== 'string') {
    throw new ModelConfigValidationError('apiKey', 'API Key 必须是文本。');
  }
  const key = v.trim();
  if (key.length < 8 || key.length > MODEL_CONFIG_LIMITS.apiKeyMaxLen || !/^[\x21-\x7e]+$/.test(key)) {
    throw new ModelConfigValidationError('apiKey', `API Key 格式不正确（8–${MODEL_CONFIG_LIMITS.apiKeyMaxLen} 位可见字符，不能包含空格或换行）。`);
  }
  return key;
}

function validateString(v: unknown, field: string, label: string, min: number, max: number): string {
  if (typeof v !== 'string' || v.trim().length < min || v.trim().length > max) {
    throw new ModelConfigValidationError(field, `${label}格式不正确（${min}–${max} 个字符）。`);
  }
  return v.trim();
}

function validateNumber(v: unknown, field: string, label: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) {
    throw new ModelConfigValidationError(field, `${label}需要在 ${min}–${max} 之间。`);
  }
  return v;
}

/** 校验并保存配置，版本号 +1，返回新的脱敏配置。apiKey 留空沿用当前密钥；clearApiKey=true 清除后台密钥。 */
export function saveModelConfig(
  input: SaveModelConfigInput,
  actor: { id: string; username: string; displayName: string }
): ModelConfigPublic {
  const current = loadState();
  const next: StoredModelConfig = { ...current };

  if (input.model !== undefined) {
    const model = validateString(input.model, 'model', '模型名称', 1, MODEL_CONFIG_LIMITS.modelMaxLen);
    if (!/^[A-Za-z0-9._:/-]+$/.test(model)) {
      throw new ModelConfigValidationError('model', '模型名称只能包含字母、数字、点、斜杠、横线和下划线。');
    }
    next.model = model;
  }
  if (input.baseUrl !== undefined) {
    const baseUrl = validateString(input.baseUrl, 'baseUrl', '接口地址', 8, MODEL_CONFIG_LIMITS.baseUrlMaxLen).replace(/\/+$/, '');
    let url: URL;
    try {
      url = new URL(baseUrl);
    } catch {
      throw new ModelConfigValidationError('baseUrl', '接口地址必须是合法网址（以 http:// 或 https:// 开头）。');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new ModelConfigValidationError('baseUrl', '接口地址只支持 http 或 https。');
    }
    next.baseUrl = baseUrl;
  }
  // API Key：允许开发者在后台填写，仅加密保存在服务端；留空保持当前密钥不变
  let apiKeyChanged = false;
  if (input.clearApiKey === true) {
    if (next.apiKeyEncrypted) {
      next.apiKeyEncrypted = null;
      next.apiKeyUpdatedAt = null;
      apiKeyChanged = true;
    }
  } else if (input.apiKey !== undefined && input.apiKey !== null && input.apiKey !== '') {
    const plainKey = validateApiKey(input.apiKey);
    const encrypted = encryptApiKey(plainKey);
    next.apiKeyEncrypted = encrypted;
    next.apiKeyUpdatedAt = new Date().toISOString();
    apiKeyChanged = true;
  }
  if (input.temperature !== undefined) {
    next.temperature = validateNumber(input.temperature, 'temperature', '温度', MODEL_CONFIG_LIMITS.temperatureMin, MODEL_CONFIG_LIMITS.temperatureMax);
  }
  if (input.timeoutMs !== undefined) {
    next.timeoutMs = Math.round(validateNumber(input.timeoutMs, 'timeoutMs', '超时时间', MODEL_CONFIG_LIMITS.timeoutMsMin, MODEL_CONFIG_LIMITS.timeoutMsMax));
  }
  if (input.maxTokens !== undefined) {
    next.maxTokens = Math.round(validateNumber(input.maxTokens, 'maxTokens', '最大输出长度', MODEL_CONFIG_LIMITS.maxTokensMin, MODEL_CONFIG_LIMITS.maxTokensMax));
  }
  if (input.thinkingLevel !== undefined) {
    if (typeof input.thinkingLevel !== 'string' || !(THINKING_LEVELS as readonly string[]).includes(input.thinkingLevel)) {
      throw new ModelConfigValidationError('thinkingLevel', '思考强度只能是 low / medium / high。');
    }
    next.thinkingLevel = input.thinkingLevel as ThinkingLevel;
  }
  if (input.contextLength !== undefined) {
    if (typeof input.contextLength !== 'number' || !(CONTEXT_LENGTH_OPTIONS as readonly number[]).includes(input.contextLength)) {
      throw new ModelConfigValidationError('contextLength', `上下文长度只能从 ${CONTEXT_LENGTH_OPTIONS.join(' / ')} 里选。`);
    }
    next.contextLength = input.contextLength;
  }

  const fields: Array<keyof StoredModelConfig> = [
    'model',
    'baseUrl',
    'temperature',
    'timeoutMs',
    'maxTokens',
    'thinkingLevel',
    'contextLength'
  ];
  const changedFields: string[] = fields
    .filter((f) => next[f] !== current[f])
    .map((f) => String(f));
  if (apiKeyChanged) changedFields.push('apiKey');
  if (changedFields.length === 0) {
    return getPublicModelConfig();
  }

  next.version = current.version + 1;
  next.updatedAt = new Date().toISOString();
  next.updatedBy = { id: actor.id, username: actor.username, displayName: actor.displayName };
  persist(next);
  state = next;
  snapshots.set(next.version, buildEffective(next));
  // 只保留最近 20 个版本快照，避免内存无限增长
  if (snapshots.size > 20) {
    const oldest = Array.from(snapshots.keys()).sort((a, b) => a - b)[0];
    snapshots.delete(oldest);
  }
  appendAudit({
    at: next.updatedAt,
    byUserId: actor.id,
    byUsername: actor.username,
    action: 'save',
    version: next.version,
    changedFields
  });
  return getPublicModelConfig();
}

/**
 * 连通性探查：用“草稿值优先、缺省取已保存配置”发起一次最小请求。
 * 探查失败不改动已保存配置；失败结果只记录原因分类，不记录密钥。
 */
export async function probeModelConfig(
  draft: SaveModelConfigInput,
  actor: { id: string; username: string; displayName: string },
  opts?: { fetchImpl?: typeof fetch }
): Promise<ModelConfigProbeResult> {
  const cfg = loadState();
  const model = typeof draft.model === 'string' && draft.model.trim() ? draft.model.trim().slice(0, 100) : cfg.model;
  const baseUrl = (typeof draft.baseUrl === 'string' && draft.baseUrl.trim() ? draft.baseUrl.trim() : cfg.baseUrl).replace(/\/+$/, '');
  // 探查优先使用草稿里待保存的 API Key；没有填写时用后台已保存的密钥，再用环境变量兜底
  let apiKey: string;
  let storedKeyState: StoredApiKeyState = 'none';
  if (typeof draft.apiKey === 'string' && draft.apiKey.trim().length > 0) {
    apiKey = validateApiKey(draft.apiKey);
  } else if (draft.clearApiKey === true) {
    apiKey = process.env.DEEPSEEK_API_KEY?.trim() || '';
    storedKeyState = inspectStoredApiKey(cfg.apiKeyEncrypted).state;
  } else {
    const resolved = resolveApiKey(cfg);
    apiKey = resolved.apiKey;
    storedKeyState = resolved.storedKeyState;
  }
  const timeoutMs = Math.min(
    Math.max(typeof draft.timeoutMs === 'number' && Number.isFinite(draft.timeoutMs) ? draft.timeoutMs : cfg.timeoutMs, 1000),
    20000
  );

  const started = Date.now();
  let result: ModelConfigProbeResult;
  if (!apiKey) {
    if (storedKeyState === 'secret_missing') {
      result = {
        ok: false,
        code: 'SESSION_SECRET_MISSING',
        connectivity: 'failed',
        auth: 'unknown',
        model,
        latencyMs: 0,
        message:
          '服务端缺少 SESSION_SECRET，后台已保存的 API Key 暂时无法解密（错误码：SESSION_SECRET_MISSING）。请先在服务端环境变量恢复原 SESSION_SECRET；如果找不到原值，需要重新在开发者后台填写 API Key。',
        ...unverifiedCapabilities()
      };
    } else if (storedKeyState === 'decrypt_failed') {
      result = {
        ok: false,
        code: 'API_KEY_DECRYPT_FAILED',
        connectivity: 'failed',
        auth: 'unknown',
        model,
        latencyMs: 0,
        message:
          '后台已保存的 API Key 无法解密（错误码：API_KEY_DECRYPT_FAILED）：SESSION_SECRET 已变更或丢失，且服务端环境变量没有可用密钥。请恢复原 SESSION_SECRET，或重新在开发者后台填写 API Key。',
        ...unverifiedCapabilities()
      };
    } else {
      result = {
        ok: false,
        code: 'NO_API_KEY',
        connectivity: 'failed',
        auth: 'unknown',
        model,
        latencyMs: 0,
        message:
          '尚未配置模型密钥（错误码：NO_API_KEY）。密钥来源优先级：后台加密密钥 > 服务端环境变量 > 未配置。请先在开发者后台「模型配置」填写 API Key；后台没有保存时，才会使用服务端环境变量 DEEPSEEK_API_KEY。若 SESSION_SECRET 丢失或变更，后台已保存的密钥将无法解密，需要重新填写。',
        ...unverifiedCapabilities()
      };
    }
  } else {
    const fetchImpl = opts?.fetchImpl ?? fetch;
    try {
      const resp = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1, stream: false }),
        signal: AbortSignal.timeout(timeoutMs)
      });
      const latencyMs = Date.now() - started;
      if (resp.ok) {
        const capabilities = await discoverCapabilities(baseUrl, model, apiKey, fetchImpl, timeoutMs);
        result = {
          ok: true,
          connectivity: 'ok',
          auth: 'ok',
          model,
          latencyMs,
          message: `连接成功（${latencyMs} 毫秒）。${capabilities.note}`,
          ...capabilities
        };
      } else if (resp.status === 401 || resp.status === 403) {
        result = {
          ok: false,
          connectivity: 'ok',
          auth: 'failed',
          model,
          latencyMs,
          message: `密钥无效或没有权限（HTTP ${resp.status}）`,
          ...unverifiedCapabilities()
        };
      } else if (resp.status === 404) {
        result = {
          ok: false,
          connectivity: 'ok',
          auth: 'ok',
          model,
          latencyMs,
          message: `接口地址或模型名称不对（HTTP 404）`,
          ...unverifiedCapabilities()
        };
      } else if (resp.status === 429) {
        result = {
          ok: false,
          connectivity: 'ok',
          auth: 'ok',
          model,
          latencyMs,
          message: '服务可达，但当前触发限流（HTTP 429）',
          ...unverifiedCapabilities()
        };
      } else {
        result = {
          ok: false,
          connectivity: 'failed',
          auth: 'unknown',
          model,
          latencyMs,
          message: `服务返回异常（HTTP ${resp.status}）`,
          ...unverifiedCapabilities()
        };
      }
    } catch (err) {
      const latencyMs = Date.now() - started;
      const name = err instanceof Error ? err.name : '';
      const message = name === 'TimeoutError' || name === 'AbortError' ? '连接超时，请检查网络或接口地址' : '连接失败，请检查接口地址或网络';
      result = {
        ok: false,
        connectivity: 'failed',
        auth: 'unknown',
        model,
        latencyMs,
        message,
        ...unverifiedCapabilities()
      };
    }
  }

  appendAudit({
    at: new Date().toISOString(),
    byUserId: actor.id,
    byUsername: actor.username,
    action: 'probe',
    version: cfg.version,
    changedFields: [],
    probeResult: result
  });
  return result;
}

const UNVERIFIED_CAPABILITIES: ModelProbeCapabilities = {
  supportedThinkingLevels: [],
  supportedContextLengths: [],
  source: 'unverified',
  note: '供应商接口未返回模型能力元数据，无法确认实际支持的思考强度与上下文长度档位（不凭空声称支持范围，当前仅按后台配置档位生效）。'
};

function unverifiedCapabilities(): ModelProbeCapabilities {
  return {
    ...UNVERIFIED_CAPABILITIES,
    supportedThinkingLevels: [...UNVERIFIED_CAPABILITIES.supportedThinkingLevels],
    supportedContextLengths: [...UNVERIFIED_CAPABILITIES.supportedContextLengths]
  };
}

/** 从供应商 /models 元数据中保守读取能力；读不到就返回未确认，不猜测。 */
async function discoverCapabilities(
  baseUrl: string,
  model: string,
  apiKey: string,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<ModelProbeCapabilities> {
  try {
    const resp = await fetchImpl(`${baseUrl}/models`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(Math.min(timeoutMs, 8000))
    });
    if (!resp.ok) return unverifiedCapabilities();
    const json = (await resp.json()) as unknown;
    const root = json && typeof json === 'object' ? (json as Record<string, unknown>) : {};
    const list = Array.isArray(root.data) ? root.data : Array.isArray(json) ? (json as unknown[]) : [];
    const items = list.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
    const meta = items.find((item) => item.id === model) ?? items[0] ?? root;
    if (!meta || typeof meta !== 'object') return unverifiedCapabilities();

    const thinkingRaw =
      meta.supported_thinking_levels ?? meta.thinking_levels ?? meta.reasoning_effort_levels ?? meta.thinkingLevels;
    const rawThinking = Array.isArray(thinkingRaw) ? thinkingRaw : typeof thinkingRaw === 'string' ? [thinkingRaw] : [];
    const supportedThinkingLevels = THINKING_LEVELS.filter((lv) =>
      rawThinking.some((v) => typeof v === 'string' && v.toLowerCase() === lv)
    );

    const contextListRaw =
      meta.supported_context_lengths ?? meta.context_lengths ?? meta.contextLengths ?? meta.context_length_options;
    let supportedContextLengths: number[] = [];
    if (Array.isArray(contextListRaw)) {
      supportedContextLengths = CONTEXT_LENGTH_OPTIONS.filter((len) =>
        contextListRaw.some((v) => Number(v) === len)
      );
    } else {
      const contextNumRaw =
        meta.context_length ?? meta.context_window ?? meta.max_context_length ?? meta.max_model_len ?? meta.contextLength;
      const contextNum = typeof contextNumRaw === 'number' ? contextNumRaw : Number(contextNumRaw);
      if (Number.isFinite(contextNum) && contextNum > 0) {
        // 元数据只给出一个上限时，只列出不超过该上限的后台可选档位
        supportedContextLengths = CONTEXT_LENGTH_OPTIONS.filter((len) => len <= contextNum);
      }
    }

    if (supportedThinkingLevels.length === 0 && supportedContextLengths.length === 0) {
      return unverifiedCapabilities();
    }
    const parts: string[] = [];
    if (supportedThinkingLevels.length > 0) parts.push(`已确认支持 ${supportedThinkingLevels.join(' / ')} 思考强度`);
    if (supportedContextLengths.length > 0) parts.push(`已确认支持 ${supportedContextLengths.map((n) => `${n / 1000}K`).join(' / ')} 上下文`);
    return {
      supportedThinkingLevels,
      supportedContextLengths,
      source: 'provider_metadata',
      note: `${parts.join('；')}（来自供应商模型元数据）。`
    };
  } catch {
    return unverifiedCapabilities();
  }
}

/** 供调用方类型兼容：取一个不含任何密钥的占位 LLMConfig（前端已不再保存密钥）。 */
export function neutralLLMConfig(): LLMConfig {
  return { ...resolveLLMConfig({}), apiKey: '' };
}