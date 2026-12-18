/** 知识库管理（开发者后台）与教师个人库 的接口客户端。 */

export type ManagementCategoryKey = 'policy' | 'guide' | 'observation' | 'curriculum' | 'family' | 'school' | 'personal';

export interface ManagementCategoryMeta {
  key: ManagementCategoryKey;
  label: string;
  kbCategory: string | null;
}

export interface PendingFlags {
  personalInfo: Array<{ rule: string; label: string; count: number; sample: string }>;
  sensitiveTerms: string[];
  duplicateOf: { scope: 'shared' | 'pending'; id: string; title: string } | null;
  copyrightNotice: string | null;
}

export interface KbPendingItem {
  id: string;
  createdAt: string;
  createdBy: { id: string; username: string; displayName: string };
  fileName: string;
  fileType: string;
  title: string;
  status: 'pending_review' | 'needs_attention' | 'approved' | 'rejected';
  categorySuggestion: ManagementCategoryKey | null;
  categoryConfidence: number;
  categoryReasons: string[];
  categoryFinal?: ManagementCategoryKey | null;
  summary: string;
  previewText: string;
  fullText?: string;
  charCount: number;
  flags: PendingFlags;
  needsAttentionReason?: string | null;
  reviewedBy?: { id: string; username: string; displayName: string } | null;
  reviewedAt?: string | null;
  rejectReason?: string | null;
  approvedDocId?: string | null;
  hasFullText?: boolean;
}

export interface SharedEntryRow {
  entryId: string;
  docId: string;
  title: string;
  docTitle: string;
  category: string;
  categoryLabel: string;
  source: 'builtin' | 'custom' | 'approved';
  sourceLabel: string;
  snippet: string;
  sensitive: boolean;
  removable: boolean;
  year: number | null;
}

export interface PersonalEntryRow {
  entryId: string;
  docId: string;
  title: string;
  snippet: string;
  charCount: number;
  createdAt: string;
  sensitive: boolean;
}

export class KbAdminApiError extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'KbAdminApiError';
    this.status = status;
    this.code = code;
  }
}

function notifyUnauthorized(): void {
  try {
    window.dispatchEvent(new Event('trzp:unauthorized'));
  } catch {
    // ignore
  }
}

async function request<T>(url: string, init: RequestInit | undefined, fallback: string): Promise<T> {
  let resp: Response;
  try {
    resp = await fetch(url, { credentials: 'include', ...(init ?? {}) });
  } catch {
    throw new KbAdminApiError('连不上服务，请检查网络后重试。', 0, 'NETWORK');
  }
  if (resp.status === 401) {
    notifyUnauthorized();
    throw new KbAdminApiError('登录已过期，请重新登录。', 401, 'UNAUTHORIZED');
  }
  let data: Record<string, unknown> = {};
  try {
    data = (await resp.json()) as Record<string, unknown>;
  } catch {
    // ignore
  }
  if (!resp.ok || data.ok === false) {
    throw new KbAdminApiError(
      typeof data.message === 'string' ? data.message : fallback,
      resp.status,
      typeof data.code === 'string' ? data.code : typeof data.error === 'string' ? data.error : `HTTP_${resp.status}`
    );
  }
  return data as T;
}

function jsonInit(method: string, body: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

// ---------------------------------------------------------------------------
// 开发者后台
// ---------------------------------------------------------------------------

export async function listKbCategories(): Promise<ManagementCategoryMeta[]> {
  const data = await request<{ ok: true; categories: ManagementCategoryMeta[] }>('/api/kb/admin/categories', undefined, '分类读取失败。');
  return data.categories ?? [];
}

export async function listPendingKb(status = 'pending_review'): Promise<{
  items: KbPendingItem[];
  counts: { pending_review: number; needs_attention: number; approved: number; rejected: number };
}> {
  const data = await request<{
    ok: true;
    items: KbPendingItem[];
    counts: { pending_review: number; needs_attention: number; approved: number; rejected: number };
  }>(`/api/kb/admin/pending?status=${encodeURIComponent(status)}`, undefined, '待处理列表读取失败。');
  return { items: data.items ?? [], counts: data.counts };
}

export async function getPendingKbDetail(id: string): Promise<KbPendingItem> {
  const data = await request<{ ok: true; item: KbPendingItem }>(
    `/api/kb/admin/pending/${encodeURIComponent(id)}`,
    undefined,
    '待处理详情读取失败。'
  );
  return data.item;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      resolve(result.replace(/^data:[^;]+;base64,/, ''));
    };
    reader.onerror = () => reject(new Error('文件读取失败，请重试。'));
    reader.readAsDataURL(file);
  });
}

export async function uploadKbFile(file: File): Promise<KbPendingItem> {
  if (file.size > 3 * 1024 * 1024) throw new KbAdminApiError('文件太大了（上限 3MB），请拆分后再上传。', 413, 'FILE_TOO_LARGE');
  const contentBase64 = await fileToBase64(file);
  const data = await request<{ ok: true; item: KbPendingItem }>(
    '/api/kb/admin/upload',
    jsonInit('POST', { fileName: file.name, contentBase64 }),
    '上传失败，请稍后再试。'
  );
  return data.item;
}

export async function confirmPendingKb(
  id: string,
  payload: { category: ManagementCategoryKey; title?: string; acknowledgeFlags?: boolean }
): Promise<{ item: KbPendingItem; docId: string; chunks: number }> {
  const data = await request<{ ok: true; item: KbPendingItem; docId: string; chunks: number }>(
    `/api/kb/admin/pending/${encodeURIComponent(id)}/confirm`,
    jsonInit('POST', payload),
    '确认入库失败。'
  );
  return data;
}

export async function rejectPendingKb(id: string, reason: string): Promise<KbPendingItem> {
  const data = await request<{ ok: true; item: KbPendingItem }>(
    `/api/kb/admin/pending/${encodeURIComponent(id)}/reject`,
    jsonInit('POST', { reason }),
    '驳回失败。'
  );
  return data.item;
}

export async function listSharedKb(query: {
  category?: string;
  q?: string;
  page?: number;
  pageSize?: number;
}): Promise<{
  items: SharedEntryRow[];
  total: number;
  page: number;
  pageSize: number;
  categoryCounts: Record<string, number>;
}> {
  const params = new URLSearchParams();
  if (query.category) params.set('category', query.category);
  if (query.q) params.set('q', query.q);
  if (query.page) params.set('page', String(query.page));
  if (query.pageSize) params.set('pageSize', String(query.pageSize));
  const data = await request<{
    ok: true;
    items: SharedEntryRow[];
    total: number;
    page: number;
    pageSize: number;
    categoryCounts: Record<string, number>;
  }>(`/api/kb/admin/entries?${params.toString()}`, undefined, '共享库列表读取失败。');
  return { items: data.items ?? [], total: data.total ?? 0, page: data.page ?? 1, pageSize: data.pageSize ?? 10, categoryCounts: data.categoryCounts ?? {} };
}

export async function deleteSharedKb(entryId: string): Promise<{ removed: number }> {
  const data = await request<{ ok: true; removed: number }>(
    `/api/kb/admin/entries/${encodeURIComponent(entryId)}`,
    { method: 'DELETE' },
    '删除失败。'
  );
  return { removed: data.removed ?? 0 };
}

// ---------------------------------------------------------------------------
// 教师个人库（只操作自己的账号）
// ---------------------------------------------------------------------------

export async function listPersonalKb(): Promise<PersonalEntryRow[]> {
  const data = await request<{ ok: true; items: PersonalEntryRow[] }>('/api/kb/personal', undefined, '个人知识库读取失败。');
  return data.items ?? [];
}

export async function addPersonalKb(payload: { title: string; content: string }): Promise<PersonalEntryRow[]> {
  const data = await request<{ ok: true; items: PersonalEntryRow[] }>(
    '/api/kb/personal',
    jsonInit('POST', payload),
    '保存失败，请稍后再试。'
  );
  return data.items ?? [];
}

export async function deletePersonalKb(entryId: string): Promise<PersonalEntryRow[]> {
  const data = await request<{ ok: true; items: PersonalEntryRow[] }>(
    `/api/kb/personal/${encodeURIComponent(entryId)}`,
    { method: 'DELETE' },
    '删除失败，请稍后再试。'
  );
  return data.items ?? [];
}