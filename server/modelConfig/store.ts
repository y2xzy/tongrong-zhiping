import fs from 'node:fs';
import path from 'node:path';
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import {
  DEFAULT_MODEL_TUNING,
  MODEL_CONFIG_LIMITS,
  THINKING_LEVELS,
  THINKING_PROBE_LEVELS,
  CONTEXT_LENGTH_OPTIONS,
  type EffectiveLLMConfig,
  type ModelConfigAuditEntry,
  type ModelConfigProbeResult,
  type ModelConfigPublic,
  type ModelProbeCapabilities,
  type StoredApiKeyState,
  type ThinkingLevel,
  type ThinkingLevelProbeResult,
  type ThinkingProbeLevel
} from '../../shared/modelConfig';
import type { LLMConfig } from '../../shared/types';
import { REDIRECT_ERROR_MESSAGE } from '../../shared/agent/errors';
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
  sendReasoningEffort: boolean;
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
let lastProbeCapabilities: {
  model: string;
  baseUrl: string;
  supportedThinkingLevels: ThinkingLevel[];
  thinkingProbeResults: ThinkingLevelProbeResult[];
} | null = null;

export function resetModelConfigForTests(): void {
  state = null;
  loadedDataDir = null;
  snapshots.clear();
  lastProbeCapabilities = null;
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
    contextLength: DEFAULT_MODEL_TUNING.contextLength,
    sendReasoningEffort: DEFAULT_MODEL_TUNING.sendReasoningEffort
  };
}

const API_KEY_ENC_PREFIX = 'v1:';
const API_KEY_AUTH_TAG_LENGTH = 16;
const API_KEY_HKDF_SALT = Buffer.from('trzp-model-config:api-key:salt:v2', 'utf8');
const API_KEY_HKDF_INFO = Buffer.from('trzp-model-config:api-key:hkdf-sha256:v2', 'utf8');
const LEGACY_THINKING_LEVEL = 'medium';

/** 新方式：HKDF-SHA256 从 SESSION_SECRET 派生独立的 AES-256-GCM 密钥（与旧版 SHA-256 直接派生隔离）。 */
function encryptionKey(): Buffer | null {
  const secret = process.env.SESSION_SECRET?.trim();
  if (!secret) return null;
  const derived = hkdfSync('sha256', Buffer.from(secret, 'utf8'), API_KEY_HKDF_SALT, API_KEY_HKDF_INFO, 32);
  return Buffer.from(derived);
}

/** 旧方式：仅用于读取历史密文并自动迁移，新写入一律使用 HKDF 派生密钥。 */
function legacyEncryptionKey(): Buffer | null {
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
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: API_KEY_AUTH_TAG_LENGTH });
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${API_KEY_ENC_PREFIX}${iv.toString('base64url')}.${tag.toString('base64url')}.${enc.toString('base64url')}`;
}

function decryptApiKeyWithKey(enc: string, key: Buffer): string | null {
  try {
    const parts = enc.slice(API_KEY_ENC_PREFIX.length).split('.');
    if (parts.length !== 3) return null;
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const ciphertext = Buffer.from(parts[2], 'base64url');
    if (iv.length !== 12 || tag.length !== API_KEY_AUTH_TAG_LENGTH) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: API_KEY_AUTH_TAG_LENGTH });
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    return plain || null;
  } catch {
    return null;
  }
}

/**
 * 检查后台密文状态（只返回状态，不回显任何密文/明文）：
 * - none：没有保存密文；
 * - ok：当前 SESSION_SECRET 可解密；
 * - secret_missing：服务端缺少 SESSION_SECRET；
 * - decrypt_failed：SESSION_SECRET 已变更、密文损坏或格式不合法。
 * 先用 HKDF 新密钥解密；失败再用旧方式解密一次，命中时标记 needsMigration 供加载时重新加密保存。
 */
function inspectStoredApiKey(enc: unknown): { state: StoredApiKeyState; plain: string | null; needsMigration: boolean } {
  if (enc === null || enc === undefined || enc === '') return { state: 'none', plain: null, needsMigration: false };
  if (typeof enc !== 'string' || !enc.startsWith(API_KEY_ENC_PREFIX)) {
    return { state: 'decrypt_failed', plain: null, needsMigration: false };
  }
  const key = encryptionKey();
  if (!key) return { state: 'secret_missing', plain: null, needsMigration: false };
  const withNewKey = decryptApiKeyWithKey(enc, key);
  if (withNewKey) return { state: 'ok', plain: withNewKey, needsMigration: false };
  const legacyKey = legacyEncryptionKey();
  if (legacyKey) {
    const withLegacyKey = decryptApiKeyWithKey(enc, legacyKey);
    if (withLegacyKey) return { state: 'ok', plain: withLegacyKey, needsMigration: true };
  }
  return { state: 'decrypt_failed', plain: null, needsMigration: false };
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
  lastProbeCapabilities = null;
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
      const legacyMedium = raw.thinkingLevel === LEGACY_THINKING_LEVEL;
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
        thinkingLevel: legacyMedium
          ? 'low'
          : (THINKING_LEVELS as readonly string[]).includes(String(raw.thinkingLevel))
            ? (raw.thinkingLevel as ThinkingLevel)
            : baseline.thinkingLevel,
        contextLength: (CONTEXT_LENGTH_OPTIONS as readonly number[]).includes(Number(raw.contextLength))
          ? Number(raw.contextLength)
          : baseline.contextLength,
        sendReasoningEffort: typeof raw.sendReasoningEffort === 'boolean' ? raw.sendReasoningEffort : baseline.sendReasoningEffort,
        apiKeyEncrypted,
        apiKeyUpdatedAt: apiKeyEncrypted && typeof raw.apiKeyUpdatedAt === 'string' ? raw.apiKeyUpdatedAt : null
      };
      let keyNeedsMigration = false;
      let migratedPlain: string | null = null;
      if (state.apiKeyEncrypted) {
        const inspected = inspectStoredApiKey(state.apiKeyEncrypted);
        if (inspected.needsMigration && inspected.plain) {
          keyNeedsMigration = true;
          migratedPlain = inspected.plain;
        }
      }
      if (legacyMedium || keyNeedsMigration) {
        const migratedAt = new Date().toISOString();
        const previousVersion = state.version;
        state.version = previousVersion + 1;
        state.updatedAt = migratedAt;
        state.updatedBy = { id: 'system', username: 'system', displayName: '系统迁移' };
        const changedFields: string[] = [];
        const notes: string[] = [];
        if (legacyMedium) {
          changedFields.push('thinkingLevel');
          notes.push(`存量思考强度 ${LEGACY_THINKING_LEVEL} 已自动迁移为 low（当前可选档位为 ${THINKING_LEVELS.join(' / ')}）`);
        }
        if (keyNeedsMigration && migratedPlain) {
          // 旧密文能用旧方式解开：立即用 HKDF 新密钥重新加密保存，之后只按新方式解密
          state.apiKeyEncrypted = encryptApiKey(migratedPlain);
          changedFields.push('apiKey');
          notes.push('存量 API Key 密文已自动迁移为 HKDF-SHA256 派生密钥（authTagLength=16）');
        }
        try {
          persist(state);
        } catch {
          // 即使磁盘暂时不可写，本次运行仍使用迁移后的配置，不阻断服务
        }
        appendAudit({
          at: migratedAt,
          byUserId: 'system',
          byUsername: 'system',
          action: 'migrate',
          version: state.version,
          changedFields,
          note: notes.join('；')
        });
      }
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
    contextLength: cfg.contextLength,
    sendReasoningEffort: cfg.sendReasoningEffort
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
    sendReasoningEffort: cfg.sendReasoningEffort,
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
    sendReasoningEffort: cfg.sendReasoningEffort,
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
  sendReasoningEffort?: unknown;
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

function parseIPv6Groups(rawHost: string): number[] | null {
  let host = rawHost.toLowerCase().split('%')[0] ?? '';
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  const lastColon = host.lastIndexOf(':');
  if (lastColon >= 0) {
    const tail = host.slice(lastColon + 1);
    if (tail.includes('.')) {
      if (isIP(tail) !== 4) return null;
      const p = tail.split('.').map((n) => Number(n));
      const hi = ((p[0] ?? 0) << 8) | (p[1] ?? 0);
      const lo = ((p[2] ?? 0) << 8) | (p[3] ?? 0);
      host = `${host.slice(0, lastColon + 1)}${hi.toString(16)}:${lo.toString(16)}`;
    }
  }
  const halves = host.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 && head.length !== 8) return null;
  const fill = 8 - head.length - tail.length;
  if (fill < 0) return null;
  const all = [...head, ...Array<string>(fill).fill('0'), ...tail];
  if (all.length !== 8) return null;
  const out: number[] = [];
  for (const part of all) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    out.push(parseInt(part, 16));
  }
  return out;
}

function isForbiddenIpv4(host: string): boolean {
  const parts = host.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    // 100.64.0.0/10（运营商级 NAT / 共享地址段）：阿里云 ECS 元数据地址 100.100.100.200 就在这个网段里
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
}

function isForbiddenIpv6(rawHost: string): boolean {
  const g = parseIPv6Groups(rawHost);
  if (!g) return true;
  const allZeroPrefix = (count: number) => g.slice(0, count).every((n) => n === 0);
  // ::（未指定地址）/ ::1（回环）
  if (allZeroPrefix(8)) return true;
  if (allZeroPrefix(7) && g[7] === 1) return true;
  // IPv4-mapped（::ffff:a.b.c.d）与 IPv4-compatible（::a.b.c.d）
  if (allZeroPrefix(5) && g[5] === 0xffff) {
    return isForbiddenIpv4(`${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`);
  }
  if (allZeroPrefix(6)) {
    return isForbiddenIpv4(`${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`);
  }
  // fc00::/7（唯一本地地址）与 fe80::/10（链路本地地址）
  if ((g[0] & 0xfe00) === 0xfc00) return true;
  if ((g[0] & 0xffc0) === 0xfe80) return true;
  return false;
}

/** 非 production 下允许的 http 回环主机（本机 Ollama / LM Studio / 转发服务）；仅限这三个精确值。 */
const DEV_ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

/**
 * 判断模型接口地址主机是否被禁（保存与探查共用同一判断）。
 * - production：回环、内网、链路本地与云元数据地址一律拒绝（行为不变）；
 * - 非 production：仅放行 http 的回环地址（127.0.0.1 / localhost / [::1]）；
 *   内网网段（10/8、100.64/10、172.16/12、192.168/16、169.254/16、fc00::/7、fe80::/10）与 metadata.google.internal 在任何环境都继续拒绝。
 * env 可注入，便于测试。
 */
export function isForbiddenModelBaseUrlHost(
  rawHostname: string,
  opts: { protocol?: string; env?: NodeJS.ProcessEnv } = {}
): boolean {
  const env = opts.env ?? process.env;
  let host = rawHostname.trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (!host) return true;
  if (DEV_ALLOWED_LOOPBACK_HOSTS.has(host)) {
    return !(env.NODE_ENV !== 'production' && opts.protocol === 'http:');
  }
  if (host.endsWith('.localhost')) return true;
  if (host === 'metadata.google.internal') return true;
  const ipVersion = isIP(host);
  if (ipVersion === 4) return isForbiddenIpv4(host);
  if (ipVersion === 6) return isForbiddenIpv6(host);
  return false;
}

function validateBaseUrlValue(raw: string): string {
  const baseUrl = raw.trim().replace(/\/+$/, '');
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new ModelConfigValidationError('baseUrl', '接口地址必须是合法网址（以 http:// 或 https:// 开头）。');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ModelConfigValidationError('baseUrl', '接口地址只支持 http 或 https。');
  }
  if (isForbiddenModelBaseUrlHost(url.hostname, { protocol: url.protocol })) {
    throw new ModelConfigValidationError(
      'baseUrl',
      '接口地址不能指向本机、内网或云元数据网段（127/8、10/8、100.64/10、172.16/12、192.168/16、169.254/16、::1、fc00::/7、fe80::/10）。',
      'BASE_URL_FORBIDDEN'
    );
  }
  return baseUrl;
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
    const baseUrl = validateString(input.baseUrl, 'baseUrl', '接口地址', 8, MODEL_CONFIG_LIMITS.baseUrlMaxLen);
    next.baseUrl = validateBaseUrlValue(baseUrl);
  }
  // 即使本次未修改 baseUrl，也在保存前复核现有地址，避免历史遗留的内网/回环地址被继续保存
  next.baseUrl = validateBaseUrlValue(next.baseUrl);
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
      throw new ModelConfigValidationError('thinkingLevel', `思考强度只能是 ${THINKING_LEVELS.join(' / ')}。`);
    }
    next.thinkingLevel = input.thinkingLevel as ThinkingLevel;
  }
  if (input.contextLength !== undefined) {
    if (typeof input.contextLength !== 'number' || !(CONTEXT_LENGTH_OPTIONS as readonly number[]).includes(input.contextLength)) {
      throw new ModelConfigValidationError('contextLength', `上下文长度只能从 ${CONTEXT_LENGTH_OPTIONS.join(' / ')} 里选。`);
    }
    next.contextLength = input.contextLength;
  }
  if (input.sendReasoningEffort !== undefined) {
    if (typeof input.sendReasoningEffort !== 'boolean') {
      throw new ModelConfigValidationError('sendReasoningEffort', '是否发送思考强度参数必须是布尔值。');
    }
    next.sendReasoningEffort = input.sendReasoningEffort;
  }

  // 保存时拒绝已实测不被模型接受的思考强度档位（关闭发送参数时档位不进入请求，不拦截）
  if (
    next.sendReasoningEffort &&
    lastProbeCapabilities &&
    lastProbeCapabilities.baseUrl === next.baseUrl &&
    lastProbeCapabilities.model === next.model
  ) {
    const probeEntry = lastProbeCapabilities.thinkingProbeResults.find((p) => p.level === next.thinkingLevel);
    if (!probeEntry || !probeEntry.accepted) {
      const detail = probeEntry?.httpStatus
        ? `HTTP ${probeEntry.httpStatus}`
        : probeEntry?.outcome === 'timeout'
          ? '请求超时'
          : '未通过实测';
      throw new ModelConfigValidationError(
        'thinkingLevel',
        `该模型实测不接受思考强度 ${next.thinkingLevel}（${detail}），请选择实测支持的档位，或关闭“发送思考强度参数”。`
      );
    }
  }

  const fields: Array<keyof StoredModelConfig> = [
    'model',
    'baseUrl',
    'temperature',
    'timeoutMs',
    'maxTokens',
    'thinkingLevel',
    'contextLength',
    'sendReasoningEffort'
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

const PROBE_QUESTION = '只回复一个数字：1';
const PROBE_MAX_TOKENS = 16;

function reasoningTokensFromUsage(json: unknown): number | null {
  if (!json || typeof json !== 'object') return null;
  const usage = (json as Record<string, unknown>).usage;
  if (!usage || typeof usage !== 'object') return null;
  const u = usage as Record<string, unknown>;
  const details = u.completion_tokens_details;
  if (details && typeof details === 'object') {
    const rt = (details as Record<string, unknown>).reasoning_tokens;
    if (typeof rt === 'number' && Number.isFinite(rt)) return Math.max(0, Math.round(rt));
  }
  if (typeof u.reasoning_tokens === 'number' && Number.isFinite(u.reasoning_tokens)) {
    return Math.max(0, Math.round(u.reasoning_tokens));
  }
  return null;
}

/**
 * 出站探查一律不跟随重定向：返回 true 表示收到 3xx，调用方应立即停止后续探查并按失败处理。
 * （接口地址白名单只校验开发者填写的地址，跳转目标可能指向内网或云元数据地址。）
 */
function isRedirectStatus(status: number): boolean {
  return status >= 300 && status < 400;
}

/** 行为探查：用固定极短问题分别携带 low / high / max / medium 各发一次小额度请求，只记录元数据。 */
async function probeThinkingLevels(
  baseUrl: string,
  model: string,
  apiKey: string,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<{ results: ThinkingLevelProbeResult[]; redirectStatus: number | null }> {
  const results: ThinkingLevelProbeResult[] = [];
  let redirectStatus: number | null = null;
  for (const level of THINKING_PROBE_LEVELS) {
    const started = Date.now();
    try {
      const resp = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: PROBE_QUESTION }],
          max_tokens: PROBE_MAX_TOKENS,
          temperature: 0,
          reasoning_effort: level,
          stream: false
        }),
        // 不跟随重定向：白名单只校验填写的接口地址，跳转目标可能指向内网或云元数据地址
        redirect: 'manual',
        signal: AbortSignal.timeout(Math.min(timeoutMs, 12000))
      });
      const latencyMs = Date.now() - started;
      if (isRedirectStatus(resp.status)) {
        // 3xx 一律当失败并立即停止后续档位探查：不跟随、不读取跳转目标返回的正文
        results.push({
          level: level as ThinkingProbeLevel,
          accepted: false,
          outcome: 'error',
          latencyMs,
          reasoningTokens: null,
          httpStatus: resp.status
        });
        redirectStatus = resp.status;
        break;
      }
      if (resp.ok) {
        let reasoningTokens: number | null = null;
        try {
          reasoningTokens = reasoningTokensFromUsage(await resp.json());
        } catch {
          // 响应体兼容性不影响“HTTP 接受”的判定
        }
        results.push({
          level: level as ThinkingProbeLevel,
          accepted: true,
          outcome: 'accepted',
          latencyMs,
          reasoningTokens,
          httpStatus: resp.status
        });
      } else {
        try {
          await resp.text();
        } catch {
          // ignore body drain error
        }
        const timeoutish = resp.status === 408 || resp.status === 504;
        results.push({
          level: level as ThinkingProbeLevel,
          accepted: false,
          outcome: timeoutish ? 'timeout' : resp.status >= 400 && resp.status < 500 ? 'rejected' : 'error',
          latencyMs,
          reasoningTokens: null,
          httpStatus: resp.status
        });
      }
    } catch (err) {
      const latencyMs = Date.now() - started;
      const name = err instanceof Error ? err.name : '';
      const isTimeout = name === 'TimeoutError' || name === 'AbortError';
      results.push({
        level: level as ThinkingProbeLevel,
        accepted: false,
        outcome: isTimeout ? 'timeout' : 'network_error',
        latencyMs,
        reasoningTokens: null,
        httpStatus: null
      });
    }
  }
  return { results, redirectStatus };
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
  const rawBaseUrl = typeof draft.baseUrl === 'string' && draft.baseUrl.trim() ? draft.baseUrl.trim() : cfg.baseUrl;
  // 探查同样禁止回环、内网与云元数据地址，避免把已保存或草稿中的危险地址当探测目标
  const baseUrl = validateBaseUrlValue(rawBaseUrl);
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
        // 不跟随重定向：白名单只校验填写的接口地址，跳转目标可能指向内网或云元数据地址
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs)
      });
      const latencyMs = Date.now() - started;
      if (isRedirectStatus(resp.status)) {
        // 3xx 一律当失败：立即停止，不再做 /models 元数据与思考档位探查
        result = {
          ok: false,
          connectivity: 'ok',
          auth: 'unknown',
          model,
          latencyMs,
          errorCategory: 'HTTP_3XX',
          message: `${REDIRECT_ERROR_MESSAGE}（HTTP ${resp.status}）`,
          ...unverifiedCapabilities()
        };
      } else if (resp.ok) {
        const { capabilities, redirectStatus } = await discoverCapabilities(baseUrl, model, apiKey, fetchImpl, timeoutMs);
        if (redirectStatus !== null) {
          // 后续探查（/models 或思考档位）遇到 3xx：同样停止并按失败处理，不显示“连接成功”
          result = {
            ok: false,
            connectivity: 'ok',
            auth: 'unknown',
            model,
            latencyMs,
            errorCategory: 'HTTP_3XX',
            message: `${REDIRECT_ERROR_MESSAGE}（HTTP ${redirectStatus}）`,
            ...unverifiedCapabilities()
          };
        } else {
          result = {
            ok: true,
            connectivity: 'ok',
            auth: 'ok',
            model,
            latencyMs,
            message: `连接成功（${latencyMs} 毫秒）。${capabilities.note}`,
            ...capabilities
          };
        }
      } else if (resp.status === 401 || resp.status === 403) {
        result = {
          ok: false,
          connectivity: 'ok',
          auth: 'failed',
          model,
          latencyMs,
          errorCategory: 'HTTP_401_403',
          message: `密钥无效或没有权限（HTTP ${resp.status}，错误分类：HTTP_401_403）`,
          ...unverifiedCapabilities()
        };
      } else if (resp.status === 404) {
        result = {
          ok: false,
          connectivity: 'ok',
          auth: 'ok',
          model,
          latencyMs,
          errorCategory: 'HTTP_4XX',
          message: `接口地址或模型名称不对（HTTP 404，错误分类：HTTP_4XX）`,
          ...unverifiedCapabilities()
        };
      } else if (resp.status === 429) {
        result = {
          ok: false,
          connectivity: 'ok',
          auth: 'ok',
          model,
          latencyMs,
          errorCategory: 'HTTP_429',
          message: '服务可达，但当前触发限流（HTTP 429，错误分类：HTTP_429）',
          ...unverifiedCapabilities()
        };
      } else if (resp.status === 408 || resp.status === 504) {
        result = {
          ok: false,
          connectivity: 'failed',
          auth: 'unknown',
          model,
          latencyMs,
          errorCategory: 'UPSTREAM_TIMEOUT',
          message: `上游服务超时（HTTP ${resp.status}，错误分类：UPSTREAM_TIMEOUT）`,
          ...unverifiedCapabilities()
        };
      } else {
        result = {
          ok: false,
          connectivity: 'failed',
          auth: 'unknown',
          model,
          latencyMs,
          errorCategory: resp.status >= 500 ? 'HTTP_5XX' : 'HTTP_4XX',
          message: `服务返回异常（HTTP ${resp.status}，错误分类：${resp.status >= 500 ? 'HTTP_5XX' : 'HTTP_4XX'}）`,
          ...unverifiedCapabilities()
        };
      }
    } catch (err) {
      const latencyMs = Date.now() - started;
      const name = err instanceof Error ? err.name : '';
      const isTimeout = name === 'TimeoutError' || name === 'AbortError';
      const message = isTimeout
        ? '连接超时（MODEL_TIMEOUT），请检查网络、代理或接口地址'
        : '连接失败（NETWORK_ERROR），请检查网络、DNS、防火墙或接口地址';
      result = {
        ok: false,
        connectivity: 'failed',
        auth: 'unknown',
        model,
        latencyMs,
        errorCategory: isTimeout ? 'MODEL_TIMEOUT' : 'NETWORK_ERROR',
        message,
        ...unverifiedCapabilities()
      };
    }
  }

  if (result.ok) {
    lastProbeCapabilities = {
      model,
      baseUrl,
      supportedThinkingLevels: [...result.supportedThinkingLevels],
      thinkingProbeResults: result.thinkingProbeResults.map((p) => ({ ...p }))
    };
  }
  appendAudit({
    at: new Date().toISOString(),
    byUserId: actor.id,
    byUsername: actor.username,
    action: 'probe',
    version: cfg.version,
    changedFields: [],
    probeResult: {
      ok: result.ok,
      connectivity: result.connectivity,
      auth: result.auth,
      model: result.model,
      latencyMs: result.latencyMs,
      message: result.message,
      supportedThinkingLevels: [...result.supportedThinkingLevels],
      supportedContextLengths: [...result.supportedContextLengths],
      thinkingProbeResults: result.thinkingProbeResults.map((p) => ({ ...p })),
      capabilitySource: result.source
    }
  });
  return result;
}

const UNVERIFIED_CAPABILITIES: ModelProbeCapabilities = {
  supportedThinkingLevels: [],
  supportedContextLengths: [],
  thinkingProbeResults: [],
  source: 'unverified',
  note: '供应商接口未返回模型能力元数据，无法确认实际支持的思考强度与上下文长度档位（不凭空声称支持范围，当前仅按后台配置档位生效）。'
};

function unverifiedCapabilities(): ModelProbeCapabilities {
  return {
    ...UNVERIFIED_CAPABILITIES,
    supportedThinkingLevels: [...UNVERIFIED_CAPABILITIES.supportedThinkingLevels],
    supportedContextLengths: [...UNVERIFIED_CAPABILITIES.supportedContextLengths],
    thinkingProbeResults: []
  };
}

type ModelMetadata = {
  metadataThinkingLevels: string[];
  supportedContextLengths: number[];
  /** 非 null 表示接口地址回了 3xx：调用方应立即停止后续探查 */
  redirectStatus: number | null;
};

/** 保留 /models 元数据读取：用于上下文长度等供应商公开能力；失败不阻断行为探查。 */
async function readModelMetadata(
  baseUrl: string,
  model: string,
  apiKey: string,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<ModelMetadata> {
  const empty: ModelMetadata = { metadataThinkingLevels: [], supportedContextLengths: [], redirectStatus: null };
  try {
    const resp = await fetchImpl(`${baseUrl}/models`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}` },
      // 不跟随重定向：白名单只校验填写的接口地址，跳转目标可能指向内网或云元数据地址
      redirect: 'manual',
      signal: AbortSignal.timeout(Math.min(timeoutMs, 8000))
    });
    if (isRedirectStatus(resp.status)) return { ...empty, redirectStatus: resp.status };
    if (!resp.ok) return empty;
    const json = (await resp.json()) as unknown;
    const root = json && typeof json === 'object' ? (json as Record<string, unknown>) : {};
    const list = Array.isArray(root.data) ? root.data : Array.isArray(json) ? (json as unknown[]) : [];
    const items = list.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
    const meta = items.find((item) => item.id === model) ?? items[0] ?? root;
    if (!meta || typeof meta !== 'object') return empty;

    const thinkingRaw =
      meta.supported_thinking_levels ?? meta.thinking_levels ?? meta.reasoning_effort_levels ?? meta.thinkingLevels;
    const rawThinking = Array.isArray(thinkingRaw) ? thinkingRaw : typeof thinkingRaw === 'string' ? [thinkingRaw] : [];
    const metadataThinkingLevels = rawThinking
      .filter((v): v is string => typeof v === 'string')
      .map((v) => v.toLowerCase());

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
        supportedContextLengths = CONTEXT_LENGTH_OPTIONS.filter((len) => len <= contextNum);
      }
    }
    return { metadataThinkingLevels, supportedContextLengths, redirectStatus: null };
  } catch {
    return empty;
  }
}

/** 实测能力：/models 元数据 + 四档 reasoning_effort 行为探查；只有实测被接受的档位才列为支持。 */
async function discoverCapabilities(
  baseUrl: string,
  model: string,
  apiKey: string,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<{ capabilities: ModelProbeCapabilities; redirectStatus: number | null }> {
  const metadata = await readModelMetadata(baseUrl, model, apiKey, fetchImpl, timeoutMs);
  if (metadata.redirectStatus !== null) {
    // /models 回了 3xx：立即停止，不再做思考档位探查
    return { capabilities: unverifiedCapabilities(), redirectStatus: metadata.redirectStatus };
  }
  const thinking = await probeThinkingLevels(baseUrl, model, apiKey, fetchImpl, timeoutMs);
  if (thinking.redirectStatus !== null) {
    // 档位探查回了 3xx：立即停止，不再继续剩余档位
    return { capabilities: unverifiedCapabilities(), redirectStatus: thinking.redirectStatus };
  }
  const thinkingProbeResults = thinking.results;
  const supportedThinkingLevels = THINKING_LEVELS.filter((lv) =>
    thinkingProbeResults.some((p) => p.level === lv && p.accepted)
  );
  const rejectedLevels = thinkingProbeResults.filter((p) => !p.accepted).map((p) => p.level);
  const gotHttpResponse = thinkingProbeResults.some((p) => p.httpStatus !== null);

  const parts: string[] = [];
  if (supportedThinkingLevels.length > 0) {
    parts.push(`行为实测已接受思考强度：${supportedThinkingLevels.join(' / ')}`);
  } else {
    parts.push('行为实测未发现被接受的思考强度档位');
  }
  for (const lv of rejectedLevels) {
    const entry = thinkingProbeResults.find((p) => p.level === lv);
    const detail = entry?.httpStatus ? `HTTP ${entry.httpStatus}` : entry?.outcome === 'timeout' ? '超时' : '网络错误';
    parts.push(`${lv} 未通过实测（${detail}）`);
  }
  if (metadata.supportedContextLengths.length > 0) {
    parts.push(`元数据已确认上下文档位：${metadata.supportedContextLengths.map((n) => `${n / 1000}K`).join(' / ')}`);
  }
  if (metadata.metadataThinkingLevels.length > 0) {
    parts.push(`元数据列出的思考档位：${metadata.metadataThinkingLevels.join(' / ')}（仅作参考，以行为实测为准）`);
  }
  if (metadata.supportedContextLengths.length === 0) {
    parts.push('元数据未返回可确认的上下文长度档位');
  }
  return {
    capabilities: {
      supportedThinkingLevels,
      supportedContextLengths: metadata.supportedContextLengths,
      thinkingProbeResults,
      source: gotHttpResponse ? 'behavior_probe' : 'unverified',
      note: `${parts.join('；')}。`
    },
    redirectStatus: null
  };
}

/** 供调用方类型兼容：取一个不含任何密钥的占位 LLMConfig（前端已不再保存密钥）。 */
export function neutralLLMConfig(): LLMConfig {
  return { ...resolveLLMConfig({}), apiKey: '' };
}
