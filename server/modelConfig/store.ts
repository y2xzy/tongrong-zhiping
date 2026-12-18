import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  DEFAULT_MODEL_TUNING,
  MODEL_CONFIG_LIMITS,
  THINKING_LEVELS,
  CONTEXT_LENGTH_OPTIONS,
  type EffectiveLLMConfig,
  type ModelConfigAuditEntry,
  type ModelConfigProbeResult,
  type ModelConfigPublic,
  type ThinkingLevel
} from '../../shared/modelConfig';
import type { LLMConfig } from '../../shared/types';
import { resolveLLMConfig } from '../llmConfig';
import { getDataDir, getModelConfigAuditFile, getModelConfigFile } from '../auth/paths';

/**
 * 模型配置服务端化（密钥边界：只从服务端环境变量 DEEPSEEK_API_KEY 读取）：
 * - 配置文件：server/data/model-config.json（只存模型名/地址/调优参数，不存密钥）
 * - 审计文件：server/data/model-config-audit.json（只记字段名，不记密钥）
 * - 探查与模型调用一律使用环境变量中的密钥；后台不能录入或覆盖密钥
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
}

export class ModelConfigValidationError extends Error {
  field: string;
  constructor(field: string, message: string) {
    super(message);
    this.name = 'ModelConfigValidationError';
    this.field = field;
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

function loadState(): StoredModelConfig {
  const dir = getDataDir();
  if (state && loadedDataDir === dir) return state;
  loadedDataDir = dir;
  snapshots.clear();
  const baseline = envBaseline();
  try {
    const file = getModelConfigFile();
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<StoredModelConfig>;
      // 兼容旧文件：即使旧配置里存过 apiKey，也一律忽略（密钥只从环境变量读取）
      state = {
        ...baseline,
        ...raw,
        version: typeof raw.version === 'number' && raw.version >= 0 ? raw.version : 0,
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
        updatedBy: raw.updatedBy && typeof raw.updatedBy === 'object' ? raw.updatedBy : null
      };
      // 旧文件可能带 apiKey 字段：读入后立刻丢弃，内存里也不保留
      delete (state as unknown as Record<string, unknown>).apiKey;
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
  const env = process.env;
  // 密钥边界：永远只读服务端环境变量，不读配置文件、不读请求体
  const apiKey = env.DEEPSEEK_API_KEY?.trim() || '';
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
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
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
    contextLength: cfg.contextLength
  };
  fs.writeFileSync(tmp, JSON.stringify(clean, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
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
  return {
    version: cfg.version,
    updatedAt: cfg.updatedAt || null,
    updatedBy: cfg.updatedBy,
    model: cfg.model,
    baseUrl: cfg.baseUrl,
    apiKeyFromEnv: Boolean(process.env.DEEPSEEK_API_KEY?.trim()),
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
  apiKey?: unknown;
  temperature?: unknown;
  timeoutMs?: unknown;
  maxTokens?: unknown;
  thinkingLevel?: unknown;
  contextLength?: unknown;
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

/** 校验并保存配置，版本号 +1，返回新的脱敏配置。apiKey 传空字符串表示沿用原密钥。 */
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
  // 密钥边界：不接受后台录入或覆盖密钥
  if (input.apiKey !== undefined && input.apiKey !== null && input.apiKey !== '') {
    throw new ModelConfigValidationError('apiKey', '模型密钥只从服务端环境变量读取，后台不能填写或修改密钥。');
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
  const changedFields = fields.filter((f) => next[f] !== current[f]);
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
    changedFields: changedFields.map((f) => String(f))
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
  // 探查也只使用服务端环境变量中的密钥（忽略请求体里的任何 apiKey）
  const apiKey = process.env.DEEPSEEK_API_KEY?.trim() || '';
  const timeoutMs = Math.min(
    Math.max(typeof draft.timeoutMs === 'number' && Number.isFinite(draft.timeoutMs) ? draft.timeoutMs : cfg.timeoutMs, 1000),
    20000
  );

  const started = Date.now();
  let result: ModelConfigProbeResult;
  if (!apiKey) {
    result = { ok: false, connectivity: 'failed', auth: 'unknown', model, latencyMs: 0, message: '服务端尚未配置模型密钥（环境变量 DEEPSEEK_API_KEY）。' };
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
        result = { ok: true, connectivity: 'ok', auth: 'ok', model, latencyMs, message: `连接成功（${latencyMs} 毫秒）` };
      } else if (resp.status === 401 || resp.status === 403) {
        result = { ok: false, connectivity: 'ok', auth: 'failed', model, latencyMs, message: `密钥无效或没有权限（HTTP ${resp.status}）` };
      } else if (resp.status === 404) {
        result = { ok: false, connectivity: 'ok', auth: 'ok', model, latencyMs, message: `接口地址或模型名称不对（HTTP 404）` };
      } else if (resp.status === 429) {
        result = { ok: false, connectivity: 'ok', auth: 'ok', model, latencyMs, message: '服务可达，但当前触发限流（HTTP 429）' };
      } else {
        result = { ok: false, connectivity: 'failed', auth: 'unknown', model, latencyMs, message: `服务返回异常（HTTP ${resp.status}）` };
      }
    } catch (err) {
      const latencyMs = Date.now() - started;
      const name = err instanceof Error ? err.name : '';
      const message = name === 'TimeoutError' || name === 'AbortError' ? '连接超时，请检查网络或接口地址' : '连接失败，请检查接口地址或网络';
      result = { ok: false, connectivity: 'failed', auth: 'unknown', model, latencyMs, message };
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

/** 供调用方类型兼容：取一个不含任何密钥的占位 LLMConfig（前端已不再保存密钥）。 */
export function neutralLLMConfig(): LLMConfig {
  return { ...resolveLLMConfig({}), apiKey: '' };
}