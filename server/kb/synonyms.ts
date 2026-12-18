/**
 * 口语 → 术语映射（synonyms.json）。
 * 规则：query.includes(key) 命中即把 value 全部并入检索词；原 query 的词保留；一个 query 最多扩展 8 个术语。
 */

export const MAX_SYNONYM_TERMS = 8;

export interface SynonymExpansion {
  /** 命中的映射表 key（按表内顺序） */
  hitKeys: string[];
  /** 扩展出来的术语（去重，按表内顺序，最多 8 个） */
  terms: string[];
}

export function expandQueryBySynonyms(
  query: string,
  synonyms: Record<string, string[]>,
  maxTerms: number = MAX_SYNONYM_TERMS
): SynonymExpansion {
  const hitKeys: string[] = [];
  const terms: string[] = [];
  const seen = new Set<string>();
  if (!query) return { hitKeys, terms };

  for (const key of Object.keys(synonyms)) {
    if (!key || !query.includes(key)) continue;
    hitKeys.push(key);
    if (terms.length >= maxTerms) continue;
    for (const value of synonyms[key]) {
      if (seen.has(value)) continue;
      if (terms.length >= maxTerms) break;
      seen.add(value);
      terms.push(value);
    }
  }
  return { hitKeys, terms };
}