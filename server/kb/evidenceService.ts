import type { EvidenceRef, EvidenceSearchFn } from '../../shared/types';
import { bundleFromSearchResponse, unavailableBundle } from '../../shared/evidence';
import { loadPersonalEntries } from './adminStore';
import { getKbService } from './search';

/**
 * P1-3 统一依据链的服务端出口：
 * 普通聊天 / 观察 / 教案 / 玩教具 / 助手工具都通过这里拿到同一个 EvidenceBundle，
 * 底层固定走 KbService（内置库 + 园本补充库 + 后台确认库 + 当前账号个人库），不再使用 shared/rag。
 */
export function makeEvidenceSearchForUser(userId: string): EvidenceSearchFn {
  return async (input) => {
    const service = getKbService();
    if (!service) return unavailableBundle(input.query, 'kb_not_ready');
    try {
      const personalEntries = loadPersonalEntries(userId);
      const result = await service.search(
        {
          query: input.query,
          topK: input.topK,
          categories: input.categories,
          ageGroup: input.ageGroup,
          domains: input.domains,
          // 教师端永远不传 allowSensitive；敏感/医疗判断过滤由服务层统一执行
          allowSensitive: false
        },
        { personalEntries }
      );
      return bundleFromSearchResponse(input.query, result);
    } catch {
      return unavailableBundle(input.query, 'kb_error');
    }
  };
}

/**
 * 删除/撤回校验：已保存到成果/档案里的旧依据，在知识库删除或撤回后不得继续引用。
 * 返回仍生效的 active 与已失效的 dropped。
 */
export function revalidateEvidenceForUser(
  userId: string,
  refs: EvidenceRef[]
): { active: EvidenceRef[]; dropped: EvidenceRef[] } {
  const service = getKbService();
  if (!service) return { active: [], dropped: (refs || []).slice() };
  try {
    return service.filterActiveEvidence(refs || [], loadPersonalEntries(userId));
  } catch {
    return { active: [], dropped: (refs || []).slice() };
  }
}