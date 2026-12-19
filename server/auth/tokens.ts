import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';

export type UserRole = 'teacher' | 'developer';

export const COOKIE_NAME = 'trzp_session';
export const TEACHER_SESSION_SECONDS = 12 * 60 * 60; // 12 小时
export const DEVELOPER_SESSION_SECONDS = 7 * 24 * 60 * 60; // 7 天

export interface TokenPayload {
  sub: string;
  role: UserRole;
  pv: number;
  /** 账号持久化会话版本：登录/登出/改密后递增，使已签发 Cookie 立即失效 */
  sv: number;
  exp: number;
}

function secret(): string {
  return process.env.SESSION_SECRET ?? '';
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

export function signToken(payload: TokenPayload): string {
  const body = b64url(JSON.stringify(payload));
  const sig = b64url(createHmac('sha256', secret()).update(body).digest());
  return `${body}.${sig}`;
}

export function verifyToken(token: string): TokenPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [body, sig] = parts;
    if (!body || !sig) return null;
    const expected = createHmac('sha256', secret()).update(body).digest();
    const actual = Buffer.from(sig, 'base64url');
    if (expected.length !== actual.length) return null;
    if (!timingSafeEqual(expected, actual)) return null;
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<TokenPayload>;
    if (typeof parsed.sub !== 'string' || !parsed.sub) return null;
    if (parsed.role !== 'teacher' && parsed.role !== 'developer') return null;
    if (typeof parsed.pv !== 'number' || !Number.isFinite(parsed.pv)) return null;
    if (typeof parsed.sv !== 'number' || !Number.isFinite(parsed.sv)) return null;
    if (typeof parsed.exp !== 'number' || !Number.isFinite(parsed.exp)) return null;
    if (parsed.exp * 1000 <= Date.now()) return null;
    return { sub: parsed.sub, role: parsed.role, pv: parsed.pv, sv: parsed.sv, exp: parsed.exp };
  } catch {
    return null;
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

function isHttpsRequest(req: Request): boolean {
  if (process.env.TRUST_PROXY === '1') {
    const proto = String(req.headers['x-forwarded-proto'] || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (proto === 'https') return true;
  }
  return Boolean(req.secure);
}

function secureAttribute(req: Request): string {
  const mode = (process.env.COOKIE_SECURE || 'auto').trim().toLowerCase();
  if (mode === 'true') return '; Secure';
  if (mode === 'false') return '';
  return isHttpsRequest(req) ? '; Secure' : '';
}

/** maxAgeSeconds 为 null 时不写 Max-Age（会话 Cookie，关闭浏览器即失效）。 */
export function buildSessionCookie(req: Request, token: string, maxAgeSeconds: number | null): string {
  let cookie = `${COOKIE_NAME}=${token}; HttpOnly; Path=/; SameSite=Lax`;
  if (maxAgeSeconds !== null) cookie += `; Max-Age=${maxAgeSeconds}`;
  cookie += secureAttribute(req);
  return cookie;
}

export function clearSessionCookie(req: Request): string {
  return `${COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${secureAttribute(req)}`;
}

export function sessionSecondsFor(role: UserRole): number {
  return role === 'developer' ? DEVELOPER_SESSION_SECONDS : TEACHER_SESSION_SECONDS;
}