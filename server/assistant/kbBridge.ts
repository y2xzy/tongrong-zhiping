import type { AgeGroup, DomainKey, KnowledgeCategory, KbSearchResponse } from '../../shared/types';
import { loadPersonalEntries } from '../kb/adminStore';
import { getKbService } from '../kb/search';
import type { KbToolSearchOutcome } from './tools/shared';

export interface KbToolSearchInput {
  query: string;
  category?: string;
  topK?: number;
  categories?: KnowledgeCategory[];
  ageGroup?: AgeGroup;
  domains?: DomainKey[];
}

/**
 * 助手 searchKnowledge 的服务端直连桥：不依赖 HTTP 请求、Cookie 或端口。
 * 这样任务在 SSE 断开、甚至服务重启恢复后，仍可按 run.userId 的个人库 + 共享库继续检索。
 * 返回的 KbSearchResponse 自带统一依据链字段（knowledgeBaseVersion / evidence / retrievedAt）。
 */
export function makeKbSearchForUser(
  userId: string
): (input: KbToolSearchInput) => Promise<KbToolSearchOutcome> {
  return async (input) => {
    const service = getKbService();
    if (!service) return { ok: false, reason: 'unavailable', status: 503 };
    try {
      const personalEntries = loadPersonalEntries(userId);
      const categories =
        Array.isArray(input.categories) && input.categories.length > 0
          ? input.categories
          : input.category
            ? [input.category as KnowledgeCategory]
            : undefined;
      const result: KbSearchResponse = await service.search(
        {
          query: input.query,
          topK: input.topK,
          categories,
          ageGroup: input.ageGroup,
          domains: input.domains,
          // 教师端助手永远不传 allowSensitive；过滤规则由服务层统一执行
          allowSensitive: false
        },
        { personalEntries }
      );
      return { ok: true, data: result };
    } catch {
      return { ok: false, reason: 'error' };
    }
  };
}