/** 分层记忆接口客户端（“系统记得什么”），全部按登录账号隔离。 */

export type MemoryScope = 'teacher' | 'class' | 'child' | 'session';
export type MemoryStatus = 'active' | 'pending_confirmation' | 'disputed' | 'superseded' | 'rejected';
export type MemorySensitivity = 'normal' | 'sensitive' | 'highly_sensitive';
export type MemoryConflictResolution = 'adopt_new' | 'keep_old' | 'keep_both';

export interface MemoryConflictInfo {
  id: string;
  withMemoryId: string;
  reason: 'same_fact_key' | 'similar_content' | 'negation_flip';
  detectedAt: string;
  status: 'pending' | 'resolved';
  resolution?: MemoryConflictResolution | 'cancelled';
  resolvedAt?: string;
}

export interface MemoryRecord {
  id: string;
  memoryId?: string;
  scope: MemoryScope;
  content: string;
  accountId?: string;
  createdAt: string;
  updatedAt: string;
  classId?: string | null;
  classType?: string | null;
  classLabel?: string | null;
  childAlias?: string | null;
  sourceMessageId?: string | null;
  sourceSessionId?: string | null;
  sourceTitle?: string;
  timeRange?: { from: string; to: string };
  confidence?: number;
  status?: MemoryStatus;
  sensitivity?: MemorySensitivity;
  editedByTeacher?: boolean;
  auto?: boolean;
  conflict?: MemoryConflictInfo;
}

export interface MemoryConflictView {
  conflictId: string;
  reason: 'same_fact_key' | 'similar_content' | 'negation_flip';
  detectedAt: string;
  oldMemory: MemoryRecord | null;
  newMemories: MemoryRecord[];
}

export interface MemoryState {
  memories: MemoryRecord[];
  conflicts: MemoryConflictView[];
}

export const MEMORY_SCOPE_LABELS: Record<MemoryScope, string> = {
  teacher: '老师偏好',
  class: '班级记忆',
  child: '同学记忆',
  session: '会话记忆'
};

export const MEMORY_CONFLICT_REASON_LABELS: Record<MemoryConflictView['reason'], string> = {
  similar_content: '和原来记的内容差不多但说法不一样',
  negation_flip: '和原来记的正好相反',
  same_fact_key: '同一件事有了新说法'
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

async function request<T>(url: string, init: RequestInit, fallback: string): Promise<T> {
  let resp: Response;
  try {
    resp = await fetch(url, { credentials: 'include', ...init });
  } catch {
    throw new MemoryApiError('连不上服务，请检查网络后重试。', 0, 'NETWORK');
  }
  return parse<T>(resp, fallback);
}

function toState(data: { memories?: MemoryRecord[]; conflicts?: MemoryConflictView[] }): MemoryState {
  return {
    memories: Array.isArray(data.memories) ? data.memories : [],
    conflicts: Array.isArray(data.conflicts) ? data.conflicts : []
  };
}

/** 读取“系统记得什么”完整状态：记忆列表 + 待确认的新旧冲突。 */
export async function listMemoryState(): Promise<MemoryState> {
  const data = await request<{ memories?: MemoryRecord[]; conflicts?: MemoryConflictView[] }>(
    '/api/memory',
    { method: 'GET' },
    '读取记忆失败。'
  );
  return toState(data);
}

export async function listMemories(): Promise<MemoryRecord[]> {
  const state = await listMemoryState();
  return state.memories;
}

export async function addMemory(input: {
  scope: MemoryScope;
  content: string;
  classId?: string;
  classType?: string;
  classLabel?: string;
  className?: string;
  childAlias?: string;
  sensitivity?: MemorySensitivity;
  factKey?: string;
}): Promise<MemoryRecord[]> {
  const data = await request<{ memories?: MemoryRecord[] }>(
    '/api/memory',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input)
    },
    '保存记忆失败。'
  );
  return data.memories ?? [];
}

export async function updateMemory(id: string, content: string): Promise<MemoryRecord[]> {
  const data = await request<{ memories?: MemoryRecord[] }>(
    `/api/memory/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content })
    },
    '修改记忆失败。'
  );
  return data.memories ?? [];
}

export async function deleteMemory(id: string): Promise<MemoryRecord[]> {
  const data = await request<{ memories?: MemoryRecord[] }>(
    `/api/memory/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
    '删除记忆失败。'
  );
  return data.memories ?? [];
}

export async function clearMemories(): Promise<number> {
  const data = await request<{ removed?: number }>('/api/memory', { method: 'DELETE' }, '清空记忆失败。');
  return data.removed ?? 0;
}

/** 清空某个班级（或班型）名下的班级记忆与绑定到该班级的同学记忆。 */
export async function clearClassMemories(classKey: string): Promise<{ removed: number } & MemoryState> {
  const data = await request<{ removed?: number; memories?: MemoryRecord[]; conflicts?: MemoryConflictView[] }>(
    `/api/memory/class/${encodeURIComponent(classKey)}`,
    { method: 'DELETE' },
    '清空班级记忆失败。'
  );
  return { removed: data.removed ?? 0, ...toState(data) };
}

/** 清空某个孩子化名名下的全部同学记忆。 */
export async function clearChildMemories(childAlias: string): Promise<{ removed: number } & MemoryState> {
  const data = await request<{ removed?: number; memories?: MemoryRecord[]; conflicts?: MemoryConflictView[] }>(
    `/api/memory/child/${encodeURIComponent(childAlias)}`,
    { method: 'DELETE' },
    '清空孩子记忆失败。'
  );
  return { removed: data.removed ?? 0, ...toState(data) };
}

/** 教师确认一条高敏感/待确认记忆。 */
export async function confirmMemory(id: string): Promise<MemoryState> {
  const data = await request<{ memories?: MemoryRecord[]; conflicts?: MemoryConflictView[] }>(
    `/api/memory/${encodeURIComponent(id)}/confirm`,
    { method: 'POST' },
    '确认记忆失败。'
  );
  return toState(data);
}

/** 教师确认新旧事实冲突：用新的 / 保留旧的 / 两条都留。 */
export async function resolveMemoryConflict(
  conflictId: string,
  resolution: MemoryConflictResolution
): Promise<MemoryState> {
  const data = await request<{ memories?: MemoryRecord[]; conflicts?: MemoryConflictView[] }>(
    `/api/memory/conflicts/${encodeURIComponent(conflictId)}/resolve`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resolution })
    },
    '保存冲突确认失败。'
  );
  return toState(data);
}