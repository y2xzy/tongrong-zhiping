import type { CustomPromptMap } from '@shared/types';

export interface SystemPromptsBundle {
  version: number;
  updatedAt: string;
  updatedBy: { id: string; username: string; displayName: string } | null;
  prompts: CustomPromptMap;
}

export interface SystemPromptTestResult {
  ok: boolean;
  model: string;
  latencyMs: number;
  message: string;
}

export class SystemPromptsApiError extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'SystemPromptsApiError';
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
    throw new SystemPromptsApiError(
      typeof data.message === 'string' ? data.message : fallback,
      resp.status,
      typeof data.code === 'string' ? data.code : `HTTP_${resp.status}`
    );
  }
  return data as T;
}

export async function getSystemPrompts(): Promise<SystemPromptsBundle> {
  let resp: Response;
  try {
    resp = await fetch('/api/admin/system-prompts', { credentials: 'include' });
  } catch {
    throw new SystemPromptsApiError('连不上服务，请检查网络后重试。', 0, 'NETWORK');
  }
  const data = await parse<{ ok: true } & SystemPromptsBundle>(resp, '系统提示词读取失败。');
  return { version: data.version, updatedAt: data.updatedAt, updatedBy: data.updatedBy, prompts: data.prompts };
}

export async function saveSystemPrompts(prompts: CustomPromptMap): Promise<SystemPromptsBundle> {
  let resp: Response;
  try {
    resp = await fetch('/api/admin/system-prompts', {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompts })
    });
  } catch {
    throw new SystemPromptsApiError('连不上服务，请检查网络后重试。', 0, 'NETWORK');
  }
  const data = await parse<{ ok: true } & SystemPromptsBundle>(resp, '保存系统提示词失败，请稍后再试。');
  return { version: data.version, updatedAt: data.updatedAt, updatedBy: data.updatedBy, prompts: data.prompts };
}

export async function testSystemPrompt(
  prompts: CustomPromptMap,
  key: keyof CustomPromptMap
): Promise<SystemPromptTestResult> {
  let resp: Response;
  try {
    resp = await fetch('/api/admin/system-prompts/test', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompts, key })
    });
  } catch {
    throw new SystemPromptsApiError('连不上服务，请检查网络后重试。', 0, 'NETWORK');
  }
  const data = await parse<{ ok: true; test: SystemPromptTestResult }>(resp, '测试系统提示词失败，请稍后再试。');
  return data.test;
}