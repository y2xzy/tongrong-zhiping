import type { EvidenceOrigin, EvidenceRef } from '../../../shared/types';
import type { AssistantTool, AssistantToolResult } from './shared';

/**
 * searchKnowledge：只通过服务端知识库（由路由层注入 ctx.kbSearch）检索知识库。
 * - 有依据：返回统一 EvidenceRef（knowledgeBaseVersion/documentId/category/sourceTitle/
 *   matchedSnippet/confidence/retrievedAt 等）以及供计划卡片「依据来源」展示的 citations
 * - 无依据：返回 noEvidence=true + evidence=[]，明确告诉老师知识库没有直接依据，不编造
 * - 知识库不可用：返回 KB_UNAVAILABLE，执行器把该步骤标记为 skipped（reason=kb_unavailable）
 * - 敏感内容过滤沿用服务端知识库现有规则（不传 allowSensitive，求医/判断句式强制过滤）
 */

const CATEGORY_LABELS: Record<string, string> = {
  policy: '政策法规',
  observation: '评估观察',
  curriculum: '课程与活动',
  theory: '理论',
  case: '案例 / 家园沟通',
  custom: '园本经验'
};

const ALLOWED_CATEGORIES = ['policy', 'observation', 'curriculum', 'theory', 'case'];

export interface KnowledgeCitation {
  id: string;
  title: string;
  docTitle: string;
  category: string;
  categoryLabel: string;
  source: string;
  year: number | null;
  docNumber: string | null;
  snippet: string;
  // ---- P1-3 统一依据链字段（每条引用都能溯源） ----
  knowledgeBaseVersion: string;
  documentId: string;
  chunkId: string;
  sourceTitle: string;
  matchedSnippet: string;
  confidence: 'high' | 'low';
  retrievedAt: string;
  origin: EvidenceOrigin;
}

function kbUnavailable(): AssistantToolResult {
  return {
    ok: false,
    error: {
      code: 'KB_UNAVAILABLE',
      message: '知识库暂时不可用，这一步先跳过；其他步骤不受影响。',
      retryable: true
    }
  };
}

function asOrigin(value: unknown): EvidenceOrigin {
  return value === 'custom' || value === 'approved' || value === 'personal' ? value : 'builtin';
}

export const searchKnowledge: AssistantTool = async (args, ctx) => {
  const queryRaw = typeof args.query === 'string' ? args.query.trim() : '';
  if (!queryRaw) {
    return {
      ok: false,
      error: { code: 'NEEDS_INPUT', message: '这一步需要知道想查什么内容，请补充要查的主题。', retryable: false, missingFields: ['query'] }
    };
  }
  const query = queryRaw.slice(0, 200);
  const category = typeof args.category === 'string' && ALLOWED_CATEGORIES.includes(args.category) ? args.category : undefined;
  const topK =
    typeof args.topK === 'number' && Number.isFinite(args.topK) ? Math.min(Math.max(Math.round(args.topK), 1), 5) : 3;

  if (!ctx.kbSearch) return kbUnavailable();

  let outcome;
  try {
    outcome = await ctx.kbSearch({ query, ...(category ? { category } : {}), topK });
  } catch {
    return kbUnavailable();
  }
  if (!outcome.ok) return kbUnavailable();

  const data = outcome.data;
  const retrievedAt = typeof data.retrievedAt === 'string' && data.retrievedAt ? data.retrievedAt : new Date().toISOString();
  const kbVersion = typeof data.knowledgeBaseVersion === 'string' && data.knowledgeBaseVersion ? data.knowledgeBaseVersion : 'unknown';
  const hits = Array.isArray(data.hits) ? data.hits : [];
  if (data.noEvidence || hits.length === 0 || data.confidence === 'none') {
    return {
      ok: true,
      data: {
        query,
        noEvidence: true,
        evidenceStatus: 'noEvidence',
        noEvidenceReason: data.noEvidenceReason ?? 'no_match',
        confidence: 'none',
        knowledgeBaseVersion: kbVersion,
        retrievedAt,
        evidence: [],
        citations: [],
        summary: `知识库里没有找到和“${query}”直接相关的依据，我不敢乱编；请按您的观察和专业判断来处理。`
      }
    };
  }

  const overallConfidence: 'high' | 'low' = data.confidence === 'high' ? 'high' : 'low';
  const selectedHits = hits.slice(0, topK);

  const evidence: EvidenceRef[] = selectedHits.map((hit) => {
    const snippet = (hit.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const matchedSnippet =
      typeof hit.matchedSnippet === 'string' && hit.matchedSnippet ? hit.matchedSnippet : snippet;
    return {
      knowledgeBaseVersion:
        typeof hit.knowledgeBaseVersion === 'string' && hit.knowledgeBaseVersion ? hit.knowledgeBaseVersion : kbVersion,
      documentId: hit.docId,
      chunkId: hit.chunkId || hit.id,
      category: hit.category,
      sourceTitle: hit.docTitle || hit.title,
      title: hit.title,
      source: hit.source,
      matchedSnippet,
      confidence: hit.confidence === 'high' ? 'high' : hit.confidence === 'low' ? 'low' : overallConfidence,
      retrievedAt: typeof hit.retrievedAt === 'string' && hit.retrievedAt ? hit.retrievedAt : retrievedAt,
      origin: asOrigin((hit as { origin?: unknown }).origin),
      score: typeof hit.score === 'number' ? hit.score : 0,
      matchedTerms: Array.isArray(hit.matchedTerms) ? hit.matchedTerms : [],
      year: typeof hit.year === 'number' ? hit.year : null,
      docNumber: typeof hit.docNumber === 'string' && hit.docNumber ? hit.docNumber : null
    };
  });

  const citations: KnowledgeCitation[] = evidence.map((ref) => ({
    id: ref.chunkId,
    title: ref.title,
    docTitle: ref.sourceTitle,
    category: ref.category,
    categoryLabel: CATEGORY_LABELS[ref.category] ?? ref.category,
    source: ref.source,
    year: ref.year,
    docNumber: ref.docNumber,
    snippet: ref.matchedSnippet,
    knowledgeBaseVersion: ref.knowledgeBaseVersion,
    documentId: ref.documentId,
    chunkId: ref.chunkId,
    sourceTitle: ref.sourceTitle,
    matchedSnippet: ref.matchedSnippet,
    confidence: ref.confidence,
    retrievedAt: ref.retrievedAt,
    origin: ref.origin
  }));

  return {
    ok: true,
    data: {
      query,
      noEvidence: false,
      evidenceStatus: 'ok',
      confidence: data.confidence,
      knowledgeBaseVersion: kbVersion,
      retrievedAt,
      evidence,
      citations,
      summary: `在知识库里找到 ${citations.length} 条依据，具体见下方“依据来源”。`
    }
  };
};