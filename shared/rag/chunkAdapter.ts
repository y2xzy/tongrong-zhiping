import type { KnowledgeChunk, KnowledgeEntry } from '../types';

/**
 * 显式转换：服务端知识库条目 KnowledgeChunk → 旧对话/模块层使用的 KnowledgeEntry。
 *
 * 为什么要转换：KnowledgeEntry 的 category 只有 'guide' | 'udl' | 'parten' | 'rti' | 'custom'
 * 五个旧语义，不能直接塞新分类（policy/observation/curriculum/theory/case）。
 * 这里按白名单显式映射，禁止 `as KnowledgeEntry` / `as any` 强转。
 *
 * 溯源字段（docId / docTitle / docType / year / docNumber 等）保留在 KnowledgeChunk / KnowledgeHit 上，
 * 由接口直接返回；不要先把它们丢掉再转换。
 */
export function toKnowledgeEntry(chunk: KnowledgeChunk): KnowledgeEntry {
  let category: KnowledgeEntry['category'];
  switch (chunk.category) {
    case 'case':
      category = 'custom';
      break;
    case 'policy':
    case 'observation':
    case 'curriculum':
    case 'theory':
    case 'custom':
      category = 'guide';
      break;
  }

  const entry: KnowledgeEntry = {
    id: chunk.id,
    source: chunk.source,
    category,
    title: chunk.title,
    ageGroups: chunk.ageGroups,
    domains: chunk.domains,
    keywords: chunk.keywords,
    content: chunk.content
  };
  return entry;
}