export type UserRole = 'teacher' | 'developer';

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  dailyQuota: number;
  usedToday: number;
  serverModelReady: boolean;
}

export interface AdminUser {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  disabled: boolean;
  deletedAt: string | null;
  dailyQuota: number;
  usedToday: number;
  createdAt: string;
  lastLoginAt: string | null;
}

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(message: string, code: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

let unauthorizedHandler: (() => void) | null = null;

/** 注册全局“登录失效”回调；同时会在 window 上派发 trzp:unauthorized 事件。 */
export function onUnauthorized(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

function notifyUnauthorized(): void {
  try {
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('trzp:unauthorized'));
  } catch {
    // ignore
  }
  unauthorizedHandler?.();
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  /** 登录/启动检查时 401 是正常的“未登录”，不广播全局失效事件。 */
  skipUnauthorizedEvent?: boolean;
}

async function request<T>(url: string, options: RequestOptions = {}): Promise<T> {
  let resp: Response;
  try {
    resp = await fetch(url, {
      method: options.method ?? 'GET',
      credentials: 'same-origin',
      headers: options.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined
    });
  } catch {
    throw new ApiError('连不上服务，请检查这台电脑是否已启动童融智评服务', 'NETWORK_ERROR', 0);
  }

  let data: unknown = null;
  try {
    data = await resp.json();
  } catch {
    // non-JSON
  }
  const payload = (data ?? {}) as Record<string, unknown>;

  if (!resp.ok) {
    const code = typeof payload.code === 'string' ? payload.code : `HTTP_${resp.status}`;
    const message = typeof payload.message === 'string' && payload.message ? payload.message : '操作没有成功，请稍后再试';
    if (resp.status === 401 && !options.skipUnauthorizedEvent) notifyUnauthorized();
    throw new ApiError(message, code, resp.status);
  }
  return payload as T;
}

export async function login(username: string, password: string, sharedDevice: boolean): Promise<AuthUser> {
  const data = await request<{ ok: true; user: AuthUser }>('/api/auth/login', {
    method: 'POST',
    body: { username, password, sharedDevice },
    skipUnauthorizedEvent: true
  });
  return data.user;
}

export async function logout(): Promise<void> {
  try {
    await request('/api/auth/logout', { method: 'POST' });
  } catch {
    // 本地照常退出
  }
}

export async function fetchMe(): Promise<AuthUser | null> {
  try {
    const data = await request<{ ok: true; user: AuthUser }>('/api/auth/me', { skipUnauthorizedEvent: true });
    return data.user;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    return null;
  }
}

export async function changePassword(oldPassword: string, newPassword: string): Promise<void> {
  await request('/api/auth/change-password', {
    method: 'POST',
    body: { oldPassword, newPassword }
  });
}

export async function adminListUsers(): Promise<AdminUser[]> {
  const data = await request<{ ok: true; users: AdminUser[] }>('/api/admin/users');
  return data.users;
}

export interface AdminCreateUserInput {
  username: string;
  displayName: string;
  role: UserRole;
  password: string;
  dailyQuota?: number;
}

export async function adminCreateUser(input: AdminCreateUserInput): Promise<AdminUser> {
  const data = await request<{ ok: true; user: AdminUser }>('/api/admin/users', { method: 'POST', body: input });
  return data.user;
}

export interface AdminUpdateUserInput {
  displayName?: string;
  role?: UserRole;
  disabled?: boolean;
  dailyQuota?: number;
  password?: string;
}

export async function adminUpdateUser(id: string, patch: AdminUpdateUserInput): Promise<AdminUser> {
  const data = await request<{ ok: true; user: AdminUser }>(`/api/admin/users/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: patch
  });
  return data.user;
}

export async function adminDeleteUser(
  id: string,
  opts: { hard?: boolean; confirmUsername?: string } = {}
): Promise<{ ok: true; mode: 'soft' | 'hard' }> {
  const query = opts.hard ? '?hard=1' : '';
  return request<{ ok: true; mode: 'soft' | 'hard' }>(`/api/admin/users/${encodeURIComponent(id)}${query}`, {
    method: 'DELETE',
    body: opts.hard ? { confirmUsername: opts.confirmUsername ?? '' } : {}
  });
}