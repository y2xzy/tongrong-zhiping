import type { NextFunction, Request, Response } from 'express';
import { COOKIE_NAME, clearSessionCookie, parseCookies, verifyToken, type UserRole } from './tokens';
import { readUsersSync } from './userStore';

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  dailyQuota: number;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

function fail(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ ok: false, code, message });
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[COOKIE_NAME];
  const payload = token ? verifyToken(token) : null;
  if (!payload) {
    fail(res, 401, 'UNAUTHENTICATED', '登录已过期，请重新登录');
    return;
  }

  const user = readUsersSync().find((u) => u.id === payload.sub);
  if (!user || user.deletedAt) {
    res.setHeader('Set-Cookie', clearSessionCookie(req));
    fail(res, 401, 'UNAUTHENTICATED', '登录已过期，请重新登录');
    return;
  }
  if (user.disabled) {
    res.setHeader('Set-Cookie', clearSessionCookie(req));
    fail(res, 401, 'ACCOUNT_DISABLED', '这个账号已被停用，请联系管理员');
    return;
  }
  if (payload.pv !== user.pwdVersion || payload.role !== user.role) {
    res.setHeader('Set-Cookie', clearSessionCookie(req));
    fail(res, 401, 'UNAUTHENTICATED', '登录已过期，请重新登录');
    return;
  }
  if (payload.sv !== user.sessionVersion) {
    res.setHeader('Set-Cookie', clearSessionCookie(req));
    fail(res, 401, 'UNAUTHENTICATED', '登录已过期，请重新登录');
    return;
  }

  req.user = {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    dailyQuota: user.dailyQuota
  };
  next();
}

export function requireDeveloper(req: Request, res: Response, next: NextFunction): void {
  if (req.user?.role !== 'developer') {
    fail(res, 403, 'FORBIDDEN', '这个功能只有开发者能用');
    return;
  }
  next();
}

export function getAuthUser(req: Request): AuthUser {
  if (!req.user) throw new Error('requireAuth middleware is missing');
  return req.user;
}