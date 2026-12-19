import type {
  ModelConfigAuditEntry,
  ModelConfigProbeResult,
  ModelConfigPublic,
  ThinkingLevel
} from '@shared/modelConfig';
import type { ModelRuntimeDiagnostics } from '@shared/agent/modelDiagnostics';

/**
 * 开发者后台「模型配置」接口客户端（仅开发者可调用）。
 * API Key 只提交给开发者接口 `/api/admin/model-config`（保存）和 `/api/admin/model-config/probe`（测试连通性），
 * 由服务端用 AES-256-GCM 加密保存，页面不回显，也不写入浏览器 localStorage、日志、审计或反馈。
 * 密钥来源优先级：后台加密密钥 > 服务端环境变量 > 未配置；SESSION_SECRET 丢失或变更会导致已保存密钥无法解密。
 */

export class ModelConfigApiError extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'ModelConfigApiError';
    this.status = status;
    this.code = code;
  }
}

async function parse<T>(resp: Response, fallback: string): Promise<T> {
  let data: Record<string, unknown> = {};
  try {
    data = (await resp.json()) as Record<string, unknown>;
  } catch {
    // ignore
  }
  if (!resp.ok || data.ok === false) {
    throw new ModelConfigApiError(
      typeof data.message === 'string' ? data.message : fallback,
      resp.status,
      typeof data.code === 'string' ? data.code : `HTTP_${resp.status}`
    );
  }
  return data as T;
}

export interface ModelConfigDraft {
  model?: string;
  baseUrl?: string;
  /** 仅当开发者在页面输入了新 API Key 时才携带；只提交给开发者接口，留空不提交，不落 localStorage */
  apiKey?: string;
  /** true 表示清除后台保存的 API Key，回退服务端环境变量（优先级：后台加密密钥 > 服务端环境变量 > 未配置） */
  clearApiKey?: boolean;
  temperature?: number;
  timeoutMs?: number;
  maxTokens?: number;
  thinkingLevel?: ThinkingLevel;
  contextLength?: number;
  sendReasoningEffort?: boolean;
}

export interface ModelConfigBundle {
  config: ModelConfigPublic;
  options: { thinkingLevels: ThinkingLevel[]; contextLengths: number[] };
  diagnostics?: ModelRuntimeDiagnostics;
}

export async function getModelConfig(): Promise<ModelConfigBundle> {
  let resp: Response;
  try {
    resp = await fetch('/api/admin/model-config', { credentials: 'include' });
  } catch {
    throw new ModelConfigApiError('连不上服务，请检查网络后重试。', 0, 'NETWORK');
  }
  const data = await parse<{ ok: true } & ModelConfigBundle>(resp, '模型配置读取失败。');
  return { config: data.config, options: data.options, diagnostics: data.diagnostics };
}

export async function saveModelConfig(draft: ModelConfigDraft): Promise<ModelConfigPublic> {
  let resp: Response;
  try {
    resp = await fetch('/api/admin/model-config', {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(draft)
    });
  } catch {
    throw new ModelConfigApiError('连不上服务，请检查网络后重试。', 0, 'NETWORK');
  }
  const data = await parse<{ ok: true; config: ModelConfigPublic }>(resp, '保存失败，请稍后再试。');
  return data.config;
}

export async function probeModelConfig(draft: ModelConfigDraft): Promise<ModelConfigProbeResult> {
  let resp: Response;
  try {
    resp = await fetch('/api/admin/model-config/probe', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ draft })
    });
  } catch {
    throw new ModelConfigApiError('连不上服务，请检查网络后重试。', 0, 'NETWORK');
  }
  const data = await parse<{ ok: true; probe: ModelConfigProbeResult }>(resp, '探查失败，请稍后再试。');
  return data.probe;
}

export async function getModelConfigAudit(limit = 20): Promise<ModelConfigAuditEntry[]> {
  let resp: Response;
  try {
    resp = await fetch(`/api/admin/model-config/audit?limit=${limit}`, { credentials: 'include' });
  } catch {
    throw new ModelConfigApiError('连不上服务，请检查网络后重试。', 0, 'NETWORK');
  }
  const data = await parse<{ ok: true; entries: ModelConfigAuditEntry[] }>(resp, '审计记录读取失败。');
  return Array.isArray(data.entries) ? data.entries : [];
}
