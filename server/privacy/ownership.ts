import type { Request } from 'express';

/** 客户端可能伪造的归属字段；服务端一律以登录态 user.id 为准。 */
export const OWNER_CLAIM_KEYS = ['userId', 'accountId', 'ownerUserId', 'ownerId'] as const;

export interface ForeignOwnerClaim {
  field: string;
  location: 'body' | 'query';
}

function readClaim(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0].trim() || null;
  return null;
}

/** 检查请求 body/query 顶层是否夹带了与当前登录账号不一致的归属字段。 */
export function findForeignOwnerClaim(req: Request, authenticatedUserId: string): ForeignOwnerClaim | null {
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  for (const field of OWNER_CLAIM_KEYS) {
    const claimed = readClaim(body[field]);
    if (claimed && claimed !== authenticatedUserId) return { field, location: 'body' };
  }
  const query = (req.query && typeof req.query === 'object' ? req.query : {}) as Record<string, unknown>;
  for (const field of OWNER_CLAIM_KEYS) {
    const claimed = readClaim(query[field]);
    if (claimed && claimed !== authenticatedUserId) return { field, location: 'query' };
  }
  return null;
}

export function describeForeignClaim(claim: ForeignOwnerClaim): string {
  return `${claim.location}.${claim.field}`;
}