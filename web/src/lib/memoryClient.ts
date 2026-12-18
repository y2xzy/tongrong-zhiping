/** 分层记忆接口客户端（“系统记得什么”），全部按登录账号隔离。 */

export type MemoryScope = 'teacher' | 'class' | 'child' | 'session';

export interface MemoryRecord {
  id: string;
  scope: MemoryScope;
  content: string;
  createdAt: string;
  updatedAt: string;
  sourceSessionId?: string;
  sourceTitle?: string;
  timeRange?: { from: string; to: string };
  classType?: string | null;
  classLabel?: string | null;
  childAlias?: string | null;
  auto?: boolean;
}

export const MEMORY_SCOPE_LABELS: Record<MemoryScope, string> = {
  teacher: '老师偏好',
  class: '班级记忆',
  child: '同学记忆',
  session: '会话记忆'
};

export class MemoryApiError extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'MemoryApiError';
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
    throw new MemoryApiError(
      typeof data.message === 'string' ? data.message : fallback,
      resp.status,
      typeof data.code === 'string' ? data.code : `HTTP_${resp.status}`
    );
  }
  return data as T;
}

export async function listMemories(): Promise<MemoryRecord[]> {
  let resp: Response;
  try {
    resp = await fetch('/api/memory', { credentials: 'include' });
  } catch {
    throw new MemoryApiError('连不上服务，请检查网络后重试。', 0, 'NETWORK');
  }
  const data = await parse<{ ok: true; memories: MemoryRecord[] }>(resp, '读取记忆失败。');
  return Array.isArray(data.memories) ? data.memories : [];
}

export async function addMemory(input: {
  scope: MemoryScope;
  content: string;
  classType?: string;
  classLabel?: string;
  childAlias?: string;
}): Promise<MemoryRecord[]> {
  let resp: Response;
  try {
    resp = await fetch('/api/memory', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input)
    });
  } catch {
    throw new MemoryApiError('连不上服务，请检查网络后重试。', 0, 'NETWORK');
  }
  const data = await parse<{ ok: true; memories: MemoryRecord[] }>(resp, '保存记忆失败。');
  return data.memories ?? [];
}

export async function updateMemory(id: string, content: string): Promise<MemoryRecord[]> {
  let resp: Response;
  try {
    resp = await fetch(`/api/memory/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content })
    });
  } catch {
    throw new MemoryApiError('连不上服务，请检查网络后重试。', 0, 'NETWORK');
  }
  const data = await parse<{ ok: true; memories: MemoryRecord[] }>(resp, '修改记忆失败。');
  return data.memories ?? [];
}

export async function deleteMemory(id: string): Promise<MemoryRecord[]> {
  let resp: Response;
  try {
    resp = await fetch(`/api/memory/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      credentials: 'include'
    });
  } catch {
    throw new MemoryApiError('连不上服务，请检查网络后重试。', 0, 'NETWORK');
  }
  const data = await parse<{ ok: true; memories: MemoryRecord[] }>(resp, '删除记忆失败。');
  return data.memories ?? [];
}

export async function clearMemories(): Promise<number> {
  let resp: Response;
  try {
    resp = await fetch('/api/memory', { method: 'DELETE', credentials: 'include' });
  } catch {
    throw new MemoryApiError('连不上服务，请检查网络后重试。', 0, 'NETWORK');
  }
  const data = await parse<{ ok: true; removed: number }>(resp, '清空记忆失败。');
  return data.removed ?? 0;
}