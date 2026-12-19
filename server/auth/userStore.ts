import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { hashPassword } from './password';
import { getDataDir, getUsersFilePath } from './paths';
import { writeFileAtomicSync } from '../fs/atomicWrite';
import { isServerModelReady } from '../modelConfig/store';
import type { UserRole } from './tokens';

export interface UserRecord {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  passwordHash: string;
  salt: string;
  pwdVersion: number;
  /** 每账号持久化的会话版本：登录、登出、修改密码时递增，旧 Cookie 立即失效 */
  sessionVersion: number;
  disabled: boolean;
  deletedAt: string | null;
  dailyQuota: number;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface UserDto {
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

export interface SelfDto {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  dailyQuota: number;
  usedToday: number;
  serverModelReady: boolean;
}

interface UsersFile {
  version: 1;
  users: UserRecord[];
}

// 所有写操作走同一条 Promise 链，避免并发修改互相覆盖。
let lockChain: Promise<unknown> = Promise.resolve();

export function withUserStoreLock<T>(task: () => T | Promise<T>): Promise<T> {
  const run = lockChain.then(task, task);
  lockChain = run.then(
    () => undefined,
    () => undefined
  );
  return run as Promise<T>;
}

function writeUsersFile(users: UserRecord[]): void {
  const file = getUsersFilePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const payload: UsersFile = { version: 1, users };
  // 原子写入：保留临时文件 + rename，Windows 下 EPERM/EACCES/EBUSY 有限重试，失败达到上限抛出明确错误
  writeFileAtomicSync(file, JSON.stringify(payload, null, 2), { encoding: 'utf8' });
}

export function newUserId(): string {
  return `u_${randomBytes(4).toString('hex')}`;
}

function randomInitPassword(length = 12): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

/**
 * 首次启动（users.json 不存在）时创建初始开发者账号 admin。
 * users.json 已存在时绝不覆盖现有账号或密码。
 */
export function ensureAuthInitialized(): void {
  fs.mkdirSync(getDataDir(), { recursive: true });
  const file = getUsersFilePath();
  if (fs.existsSync(file)) return;

  const envPwd = process.env.ADMIN_INIT_PASSWORD;
  const useEnvPwd = typeof envPwd === 'string' && envPwd.length >= 6 && envPwd.length <= 64;
  const password = useEnvPwd ? (envPwd as string) : randomInitPassword(12);
  const { hash, salt } = hashPassword(password);
  const admin: UserRecord = {
    id: newUserId(),
    username: 'admin',
    displayName: '开发者',
    role: 'developer',
    passwordHash: hash,
    salt,
    pwdVersion: 1,
    sessionVersion: 1,
    disabled: false,
    deletedAt: null,
    dailyQuota: 0,
    createdAt: new Date().toISOString(),
    lastLoginAt: null
  };
  writeUsersFile([admin]);
  if (!useEnvPwd) {
    console.warn('[auth] 已创建初始开发者账号 username=admin（未配置 ADMIN_INIT_PASSWORD；出于安全考虑不打印密码，请删除数据目录后配置该环境变量再初始化）');
  } else {
    console.log('[auth] 已创建初始开发者账号 username=admin（密码取自 ADMIN_INIT_PASSWORD）');
  }
}

export function readUsersSync(): UserRecord[] {
  const file = getUsersFilePath();
  if (!fs.existsSync(file)) ensureAuthInitialized();
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<UsersFile> | UserRecord[];
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.users) ? raw.users : [];
    // 兼容旧 users.json：缺失 pwdVersion/sessionVersion 时按 1 归一化，下一次写入即持久化
    return list
      .filter((u): u is UserRecord => Boolean(u) && typeof u.id === 'string')
      .map((u) => ({
        ...u,
        pwdVersion:
          typeof u.pwdVersion === 'number' && Number.isFinite(u.pwdVersion) && u.pwdVersion >= 1 ? u.pwdVersion : 1,
        sessionVersion:
          typeof (u as Partial<UserRecord>).sessionVersion === 'number' &&
          Number.isFinite((u as Partial<UserRecord>).sessionVersion) &&
          ((u as Partial<UserRecord>).sessionVersion as number) >= 1
            ? ((u as Partial<UserRecord>).sessionVersion as number)
            : 1
      }));
  } catch {
    return [];
  }
}

export function writeUsersSync(users: UserRecord[]): void {
  writeUsersFile(users);
}

export function findUserByUsernameSync(username: string): UserRecord | undefined {
  return readUsersSync().find((u) => u.username === username);
}

export function findUserByIdSync(id: string): UserRecord | undefined {
  return readUsersSync().find((u) => u.id === id);
}

export function normalizeUsername(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

export function isValidUsername(username: string): boolean {
  return /^[a-z0-9_.@-]{3,32}$/.test(username);
}

export function normalizeDisplayName(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : '';
}

export function isValidDisplayName(name: string): boolean {
  const len = [...name].length;
  return len >= 1 && len <= 20;
}

export function isValidPassword(raw: unknown): raw is string {
  return typeof raw === 'string' && raw.length >= 6 && raw.length <= 64;
}

/** 0–10000 的整数；0 表示不限。非法返回 null。 */
export function parseDailyQuota(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > 10000) return null;
  return raw;
}

export function isActiveDeveloper(user: UserRecord): boolean {
  return user.role === 'developer' && !user.disabled && !user.deletedAt;
}

/** 除目标账号之外，还有几个可用开发者（0 表示不能再停用/降级/删除目标）。 */
export function countOtherActiveDevelopers(users: UserRecord[], targetId: string): number {
  return users.filter((u) => u.id !== targetId && isActiveDeveloper(u)).length;
}

export function toUserDto(record: UserRecord, usedToday: number): UserDto {
  return {
    id: record.id,
    username: record.username,
    displayName: record.displayName,
    role: record.role,
    disabled: record.disabled,
    deletedAt: record.deletedAt,
    dailyQuota: record.dailyQuota,
    usedToday,
    createdAt: record.createdAt,
    lastLoginAt: record.lastLoginAt
  };
}

export function toSelfDto(record: UserRecord, usedToday: number): SelfDto {
  return {
    id: record.id,
    username: record.username,
    displayName: record.displayName,
    role: record.role,
    dailyQuota: record.dailyQuota,
    usedToday,
    serverModelReady: isServerModelReady()
  };
}