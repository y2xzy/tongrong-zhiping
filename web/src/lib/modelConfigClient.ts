import type {
  ModelConfigAuditEntry,
  ModelConfigProbeResult,
  ModelConfigPublic,
  ThinkingLevel
} from '@shared/modelConfig';

/** 开发者后台「模型配置」接口客户端（仅开发者可调用；响应里永远没有密钥明文）。 */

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
  temperature?: number;
  timeoutMs?: number;
  maxTokens?: number;
  thinkingLevel?: ThinkingLevel;
  contextLength?: number;
}

export interface ModelConfigBundle {
  config: ModelConfigPublic;
  options: { thinkingLevels: ThinkingLevel[]; contextLengths: number[] };
}

export async function getModelConfig(): Promise<ModelConfigBundle> {
  let resp: Response;
  try {
    resp = await fetch('/api/admin/model-config', { credentials: 'include' });
  } catch {
    throw new ModelConfigApiError('连不上服务，请检查网络后重试。', 0, 'NETWORK');
  }
  const data = await parse<{ ok: true } & ModelConfigBundle>(resp, '模型配置读取失败。');
  return { config: data.config, options: data.options };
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