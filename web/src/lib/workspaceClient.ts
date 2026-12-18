import type {
  ChatSession,
  ChildArchiveRecord,
  InteractionLogEntry,
  SavedClassPlan
} from '@shared/types';

/** 服务端账号工作区客户端：所有请求只带登录 Cookie，不传 userId（服务端按登录态判断归属）。 */

export interface ServerWorkspace {
  ownerUserId: string;
  /** 服务端乐观锁版本号：每次写入 +1；PUT 必须带上读取到的 version */
  version: number;
  updatedAt: string;
  sessions: ChatSession[];
  archives: ChildArchiveRecord[];
  savedPlans: SavedClassPlan[];
  interactionLogs: InteractionLogEntry[];
  feedbacks: Array<Record<string, unknown>>;
  memories: Array<Record<string, unknown>>;
}

export function normalizeWorkspace(ws: Partial<ServerWorkspace> | null | undefined): ServerWorkspace {
  const raw = ws ?? {};
  const version =
    typeof raw.version === 'number' && Number.isFinite(raw.version) && raw.version >= 1 ? Math.floor(raw.version) : 1;
  return {
    ownerUserId: String(raw.ownerUserId ?? ''),
    version,
    updatedAt: String(raw.updatedAt ?? ''),
    sessions: Array.isArray(raw.sessions) ? raw.sessions : [],
    archives: Array.isArray(raw.archives) ? raw.archives : [],
    savedPlans: Array.isArray(raw.savedPlans) ? raw.savedPlans : [],
    interactionLogs: Array.isArray(raw.interactionLogs) ? raw.interactionLogs : [],
    feedbacks: Array.isArray(raw.feedbacks) ? raw.feedbacks : [],
    memories: Array.isArray(raw.memories) ? raw.memories : []
  };
}

export class WorkspaceApiError extends Error {
  status: number;
  code: string;
  /** 409 WORKSPACE_CONFLICT 时携带服务端最新工作区，供前端合并 */
  serverWorkspace?: ServerWorkspace;
  constructor(message: string, status: number, code: string, serverWorkspace?: ServerWorkspace) {
    super(message);
    this.name = 'WorkspaceApiError';
    this.status = status;
    this.code = code;
    if (serverWorkspace) this.serverWorkspace = serverWorkspace;
  }
}

async function parseError(resp: Response, fallback: string): Promise<WorkspaceApiError> {
  try {
    const data = (await resp.json()) as { message?: string; code?: string; workspace?: Partial<ServerWorkspace> };
    return new WorkspaceApiError(
      data?.message || fallback,
      resp.status,
      data?.code || `HTTP_${resp.status}`,
      data?.workspace ? normalizeWorkspace(data.workspace) : undefined
    );
  } catch {
    return new WorkspaceApiError(fallback, resp.status, `HTTP_${resp.status}`);
  }
}

function notifyUnauthorized(): void {
  try {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('trzp:unauthorized'));
  } catch {
    // ignore
  }
}

async function requestJson<T>(url: string, init: RequestInit, fallback: string): Promise<T> {
  let resp: Response;
  try {
    resp = await fetch(url, { credentials: 'include', ...init });
  } catch {
    throw new WorkspaceApiError('连不上云端工作台服务，请检查网络后重试。', 0, 'NETWORK');
  }
  if (resp.status === 401) {
    notifyUnauthorized();
    throw await parseError(resp, '登录已过期，请重新登录');
  }
  if (!resp.ok) throw await parseError(resp, fallback);
  const data = (await resp.json()) as T & { ok?: boolean; message?: string };
  if (data && data.ok === false) throw new WorkspaceApiError(data.message || fallback, resp.status, 'NOT_OK');
  return data;
}

export async function fetchWorkspace(): Promise<ServerWorkspace> {
  const data = await requestJson<{ ok: true; workspace: Partial<ServerWorkspace> }>(
    '/api/workspace',
    { method: 'GET' },
    '工作区数据读取失败，请稍后再试。'
  );
  return normalizeWorkspace(data.workspace);
}

export type WorkspaceCollectionRoute = 'sessions' | 'archives' | 'saved-plans' | 'interaction-logs';

/**
 * 按 id 合并两个集合：服务端已有同 id 记录时以服务端为准（不覆盖另一标签页的更新），
 * 本地新增（服务端没有的 id）追加保留。用于 409 冲突后尽量不丢老师刚写的内容。
 */
export function mergeCollectionById<T extends { id?: unknown }>(
  serverItems: T[],
  localItems: T[]
): { merged: T[]; localOnlyCount: number } {
  const serverList: T[] = [];
  const known = new Set<string>();
  for (const item of serverItems) {
    const id = typeof item?.id === 'string' ? item.id : '';
    if (!id || known.has(id)) continue;
    known.add(id);
    serverList.push(item);
  }
  const localOnly: T[] = [];
  for (const item of localItems) {
    const id = typeof item?.id === 'string' ? item.id : '';
    if (!id || known.has(id)) continue;
    known.add(id);
    localOnly.push(item);
  }
  return { merged: [...localOnly, ...serverList], localOnlyCount: localOnly.length };
}

export async function putWorkspaceCollection(
  collection: WorkspaceCollectionRoute,
  items: unknown[],
  version: number,
  opts?: { keepalive?: boolean }
): Promise<{ count: number; version: number; updatedAt: string }> {
  let resp: Response;
  try {
    resp = await fetch(`/api/workspace/${collection}`, {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items, version }),
      keepalive: opts?.keepalive === true
    });
  } catch {
    throw new WorkspaceApiError('连不上云端工作台服务，请检查网络后重试。', 0, 'NETWORK');
  }
  if (resp.status === 401) {
    notifyUnauthorized();
    throw await parseError(resp, '登录已过期，请重新登录');
  }
  if (resp.status === 409) {
    const err = await parseError(resp, '其他页面刚刚保存了更新，请重新加载。');
    if (err.code === 'FORBIDDEN_OWNER') {
      throw new WorkspaceApiError(err.message, 403, 'FORBIDDEN_OWNER');
    }
    throw new WorkspaceApiError(err.message, 409, err.code === 'HTTP_409' ? 'WORKSPACE_CONFLICT' : err.code, err.serverWorkspace);
  }
  if (!resp.ok) throw await parseError(resp, '保存到云端没有成功，请检查网络。');
  const data = (await resp.json()) as { ok?: boolean; count?: number; version?: number; updatedAt?: string; message?: string };
  if (!data || data.ok === false) {
    throw new WorkspaceApiError(data?.message || '保存到云端没有成功，请检查网络。', resp.status, 'NOT_OK');
  }
  return {
    count: typeof data.count === 'number' ? data.count : items.length,
    version: typeof data.version === 'number' ? data.version : version + 1,
    updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : new Date().toISOString()
  };
}

export interface LegacyImportRequest {
  sessions?: ChatSession[];
  archives?: ChildArchiveRecord[];
  savedPlans?: SavedClassPlan[];
  interactionLogs?: InteractionLogEntry[];
}

export async function importLegacyWorkspace(payload: LegacyImportRequest): Promise<{
  imported: Record<string, number>;
  workspace: ServerWorkspace;
}> {
  const data = await requestJson<{
    ok: true;
    imported: Record<string, number>;
    workspace: Partial<ServerWorkspace>;
  }>(
    '/api/workspace/import',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    '导入没有成功，请稍后再试。'
  );
  return { imported: data.imported ?? {}, workspace: normalizeWorkspace(data.workspace) };
}