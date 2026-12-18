/** 教师反馈与开发者后台反馈接口客户端 */

export interface FeedbackPreview {
  maskedText: string;
  maskedCount: number;
  hitKinds: string[];
}

export interface FeedbackItem {
  id: string;
  scope: 'message' | 'artifact' | 'session';
  sessionId?: string;
  messageId?: string;
  sessionTitle?: string;
  rating?: 'up' | 'down' | null;
  comment?: string;
  maskedText: string;
  maskedCount?: number;
  status: 'pending' | 'reviewing' | 'resolved' | 'ignored';
  devNote?: string;
  ownerUserId?: string;
  ownerUsername?: string;
  ownerDisplayName?: string;
  createdAt: string;
  updatedAt?: string;
  handledBy?: { id: string; username: string; displayName: string };
  handledAt?: string;
}

export class FeedbackApiError extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'FeedbackApiError';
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
    throw new FeedbackApiError(
      typeof data.message === 'string' ? data.message : fallback,
      resp.status,
      typeof data.code === 'string' ? data.code : `HTTP_${resp.status}`
    );
  }
  return data as T;
}

export interface FeedbackRequest {
  scope: 'message' | 'artifact' | 'session';
  sessionId?: string;
  messageId?: string;
  rating?: 'up' | 'down' | null;
  comment?: string;
}

export async function previewFeedback(input: FeedbackRequest): Promise<FeedbackPreview> {
  let resp: Response;
  try {
    resp = await fetch('/api/feedback/preview', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input)
    });
  } catch {
    throw new FeedbackApiError('连不上服务，请检查网络后重试。', 0, 'NETWORK');
  }
  const data = await parse<{ ok: true; preview: FeedbackPreview }>(resp, '预览生成失败。');
  return data.preview;
}

export async function submitFeedback(input: FeedbackRequest): Promise<FeedbackItem> {
  let resp: Response;
  try {
    resp = await fetch('/api/feedback', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input)
    });
  } catch {
    throw new FeedbackApiError('连不上服务，请检查网络后重试。', 0, 'NETWORK');
  }
  const data = await parse<{ ok: true; feedback: FeedbackItem }>(resp, '提交反馈失败。');
  return data.feedback;
}

export async function listAdminFeedback(params: { status?: string; q?: string } = {}): Promise<{
  items: FeedbackItem[];
  counts: Record<string, number>;
}> {
  const qs = new URLSearchParams();
  if (params.status) qs.set('status', params.status);
  if (params.q) qs.set('q', params.q);
  let resp: Response;
  try {
    resp = await fetch(`/api/admin/feedback?${qs.toString()}`, { credentials: 'include' });
  } catch {
    throw new FeedbackApiError('连不上服务，请检查网络后重试。', 0, 'NETWORK');
  }
  const data = await parse<{ ok: true; items: FeedbackItem[]; counts: Record<string, number> }>(resp, '反馈列表读取失败。');
  return { items: data.items ?? [], counts: data.counts ?? {} };
}

export async function updateAdminFeedback(
  id: string,
  patch: { status?: FeedbackItem['status']; note?: string }
): Promise<FeedbackItem> {
  let resp: Response;
  try {
    resp = await fetch(`/api/admin/feedback/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch)
    });
  } catch {
    throw new FeedbackApiError('连不上服务，请检查网络后重试。', 0, 'NETWORK');
  }
  const data = await parse<{ ok: true; item: FeedbackItem }>(resp, '更新反馈失败。');
  return data.item;
}