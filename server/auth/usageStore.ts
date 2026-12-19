import fs from 'node:fs';
import path from 'node:path';
import { getDataDir, getUsageFilePath } from './paths';
import { writeFileAtomicSync } from '../fs/atomicWrite';

type DayUsage = Record<string, number>;
type UsageFile = Record<string, DayUsage>;

/** 按 Asia/Shanghai 自然日生成日期键（en-CA 格式即 YYYY-MM-DD）。 */
export function todayKey(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(now);
}

function readUsage(): UsageFile {
  try {
    const file = getUsageFilePath();
    if (!fs.existsSync(file)) return {};
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as UsageFile;
  } catch {
    return {};
  }
}

/** 写盘时只保留当天，自动清掉旧日期。 */
function writeUsage(dayKey: string, dayUsage: DayUsage): void {
  const file = getUsageFilePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // 保留临时文件 + rename 语义；Windows 瞬时占用由统一助手重试
  writeFileAtomicSync(file, JSON.stringify({ [dayKey]: dayUsage }), { encoding: 'utf8' });
}

export function getUsedToday(userId: string, now: Date = new Date()): number {
  const usage = readUsage();
  const n = usage[todayKey(now)]?.[userId];
  return typeof n === 'number' && Number.isFinite(n) ? n : 0;
}

/** 记一次模型调用，返回该账号今天累计次数。 */
export function consumeQuota(userId: string, now: Date = new Date()): number {
  const key = todayKey(now);
  const usage = readUsage();
  const dayUsage: DayUsage = { ...(usage[key] ?? {}) };
  const next = (typeof dayUsage[userId] === 'number' ? dayUsage[userId] : 0) + 1;
  dayUsage[userId] = next;
  writeUsage(key, dayUsage);
  return next;
}