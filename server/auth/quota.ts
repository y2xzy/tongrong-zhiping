import { consumeQuota, getUsedToday } from './usageStore';
import type { AuthUser } from './middleware';
import { QuotaExceededError } from '../../shared/agent/errors';

export function isOverDailyQuota(user: AuthUser): boolean {
  return user.role === 'teacher' && user.dailyQuota > 0 && getUsedToday(user.id) >= user.dailyQuota;
}

/** 每次真实模型请求前计数；教师超出每日上限时抛 QuotaExceededError 中止请求。 */
export function makeOnModelCall(user: AuthUser): () => void {
  return () => {
    consumeQuota(user.id);
    if (user.role === 'teacher' && user.dailyQuota > 0 && getUsedToday(user.id) > user.dailyQuota) {
      throw new QuotaExceededError();
    }
  };
}