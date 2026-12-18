import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const KEY_LEN = 64;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 } as const;

/** 生成随机盐并用 scrypt 计算密码哈希（hex）。 */
export function hashPassword(password: string): { hash: string; salt: string } {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, Buffer.from(salt, 'hex'), KEY_LEN, SCRYPT_OPTIONS).toString('hex');
  return { hash, salt };
}

/** 恒定时间比对密码哈希。 */
export function verifyPassword(password: string, hash: string, salt: string): boolean {
  try {
    const expected = Buffer.from(hash, 'hex');
    if (expected.length !== KEY_LEN) return false;
    const actual = scryptSync(password, Buffer.from(salt, 'hex'), KEY_LEN, SCRYPT_OPTIONS);
    return timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

/** 账号不存在时也跑一次同等开销的哈希，避免通过响应耗时枚举账号。 */
export function dummyVerify(password: string): void {
  try {
    scryptSync(password, Buffer.alloc(16, 7), KEY_LEN, SCRYPT_OPTIONS);
  } catch {
    // ignore
  }
}