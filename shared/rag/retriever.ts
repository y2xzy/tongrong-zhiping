import frameworkData from '../data/assessment_framework.json';
import type { AgeGroup, DomainKey, KnowledgeEntry } from '../types';

export interface RetrievalQuery {
  text: string;
  ageGroup?: AgeGroup;
  domains?: DomainKey[];
  categories?: KnowledgeEntry['category'][];
  customEntries?: KnowledgeEntry[];
  topK?: number;
}

function extractBigrams(text: string): Set<string> {
  const cleaned = text.replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
  const grams = new Set<string>();
  for (let i = 0; i < cleaned.length - 1; i++) {
    grams.add(cleaned.slice(i, i + 2));
  }
  return grams;
}

export function retrieveKnowledge(query: RetrievalQuery): KnowledgeEntry[] {
  const baseEntries = frameworkData.knowledgeEntries as KnowledgeEntry[];
  const pool: KnowledgeEntry[] = [
    ...baseEntries,
    ...(query.customEntries ?? [])
  ];

  const queryText = query.text.trim().toLowerCase();
  const queryGrams = extractBigrams(queryText);
  const topK = query.topK ?? 5;

  const scored = pool
    .filter((entry) => {
      if (query.categories && query.categories.length > 0 && !query.categories.includes(entry.category)) {
        return false;
      }
      return true;
    })
    .map((entry) => {
      let score = 0;

      if (query.ageGroup && entry.ageGroups.includes(query.ageGroup)) {
        score += 3;
      }

      if (query.domains && query.domains.length > 0) {
        const domainHits = entry.domains.filter((d) => query.domains?.includes(d)).length;
        score += domainHits * 4;
      }

      for (const kw of entry.keywords) {
        if (kw && queryText.includes(kw.toLowerCase())) {
          score += 5;
        }
      }

      const entryGrams = extractBigrams(`${entry.title} ${entry.content}`);
      let gramOverlap = 0;
      for (const g of queryGrams) {
        if (entryGrams.has(g)) gramOverlap++;
      }
      score += Math.min(6, gramOverlap * 0.4);

      if (entry.category === 'custom') {
        // Slightly boost user-uploaded custom knowledge when text overlaps
        if (gramOverlap > 1 || entry.keywords.some((k) => queryText.includes(k.toLowerCase()))) {
          score += 3;
        }
      }

      return {
        ...entry,
        score: Number(score.toFixed(2))
      };
    })
    .filter((item) => (item.score ?? 0) > 0)
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0));

  if (scored.length === 0) {
    return pool.slice(0, Math.min(topK, pool.length)).map((e) => ({ ...e, score: 1 }));
  }

  return scored.slice(0, topK);
}

export function parseUploadedKnowledgeFile(fileName: string, rawContent: string): KnowledgeEntry[] {
  const trimmed = rawContent.trim();
  if (!trimmed) return [];

  if (fileName.toLowerCase().endsWith('.json')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const arr = Array.isArray(parsed)
        ? parsed
        : (parsed as { knowledgeEntries?: unknown[] }).knowledgeEntries;
      if (Array.isArray(arr)) {
        return arr
          .filter((item): item is Partial<KnowledgeEntry> & { content: string } => {
            return Boolean(item && typeof (item as KnowledgeEntry).content === 'string');
          })
          .map((item, idx) => ({
            id: item.id || `CUSTOM-JSON-${Date.now()}-${idx + 1}`,
            source: item.source || `自定义上传知识库（${fileName}）`,
            category: 'custom',
            title: item.title || `自定义条目 #${idx + 1}`,
            ageGroups: item.ageGroups && item.ageGroups.length > 0 ? item.ageGroups : ['3-4', '4-5', '5-6'],
            domains: item.domains && item.domains.length > 0 ? item.domains : ['language', 'social', 'emotion', 'cognition', 'sensory'],
            keywords: item.keywords && item.keywords.length > 0 ? item.keywords : extractTopKeywords(item.content),
            content: item.content.trim()
          }));
      }
    } catch {
      // Fallback to paragraph splitting if JSON parse fails
    }
  }

  const chunks = trimmed
    .split(/\r?\n\s*\r?\n|^#{1,3}\s+/m)
    .map((c) => c.trim())
    .filter((c) => c.length >= 6);

  const effectiveChunks = chunks.length > 0 ? chunks : [trimmed];
  return effectiveChunks.slice(0, 30).map((chunk, idx) => {
    const firstLine = chunk.split(/\r?\n/)[0].slice(0, 28);
    return {
      id: `CUSTOM-${idx + 1}-${fileName.replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '').slice(0, 10) || 'DOC'}`,
      source: `自定义上传知识库（${fileName}）`,
      category: 'custom',
      title: firstLine || `上传知识条目 ${idx + 1}`,
      ageGroups: ['3-4', '4-5', '5-6'],
      domains: inferDomainsFromText(chunk),
      keywords: extractTopKeywords(chunk),
      content: chunk
    };
  });
}

function inferDomainsFromText(text: string): DomainKey[] {
  const domains: DomainKey[] = [];
  if (/语言|说话|沟通|表达|词|倾听|讲述/.test(text)) domains.push('language');
  if (/社交|同伴|轮流|分享|合作|游戏|推|冲突/.test(text)) domains.push('social');
  if (/情绪|哭|焦虑|发脾气|安抚|过渡|规则/.test(text)) domains.push('emotion');
  if (/专注|认知|颜色|形状|数字|排列|分类|注意力/.test(text)) domains.push('cognition');
  if (/感统|触觉|声音|大肌肉|抓握|精细|平衡|动作/.test(text)) domains.push('sensory');
  return domains.length > 0 ? domains : ['language', 'social', 'emotion', 'cognition', 'sensory'];
}

function extractTopKeywords(text: string): string[] {
  const candidates = [
    '语言', '沟通', '表达', '图卡', '社交', '同伴', '轮流', '分享',
    '情绪', '过渡', '安抚', '专注', '颜色', '形状', '触觉', '抓握',
    '感统', '教案', '观察', '融合', '游戏', '建构', '安全', '支持'
  ];
  const hits = candidates.filter((kw) => text.includes(kw));
  return hits.length > 0 ? hits : ['融合支持', '幼儿发展'];
}
