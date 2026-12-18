import type { AssistantTool, AssistantToolResult } from './shared';

/**
 * searchKnowledge：只通过服务端 POST /api/kb/search 检索知识库（由路由层注入 ctx.kbSearch）。
 * - 有依据：返回标题、分类、来源、年份、文号和摘要，供计划卡片「依据来源」展示
 * - 无依据：返回 noEvidence=true，明确告诉老师知识库没有直接依据，不编造
 * - 知识库不可用：返回 KB_UNAVAILABLE，执行器把该步骤标记为 skipped（reason=kb_unavailable）
 * - 敏感内容过滤沿用 /api/kb/search 的现有规则（不传 allowSensitive，求医/判断句式强制过滤）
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
  const hits = Array.isArray(data.hits) ? data.hits : [];
  if (data.noEvidence || hits.length === 0 || data.confidence === 'none') {
    return {
      ok: true,
      data: {
        query,
        noEvidence: true,
        confidence: 'none',
        citations: [],
        summary: `知识库里没有找到和“${query}”直接相关的依据，我不敢乱编；请按您的观察和专业判断来处理。`
      }
    };
  }

  const citations: KnowledgeCitation[] = hits.slice(0, topK).map((hit) => ({
    id: hit.id,
    title: hit.title,
    docTitle: hit.docTitle,
    category: hit.category,
    categoryLabel: CATEGORY_LABELS[hit.category] ?? hit.category,
    source: hit.source,
    year: typeof hit.year === 'number' ? hit.year : null,
    docNumber: hit.docNumber ?? null,
    snippet: (hit.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 120)
  }));

  return {
    ok: true,
    data: {
      query,
      noEvidence: false,
      confidence: data.confidence,
      citations,
      summary: `在知识库里找到 ${citations.length} 条依据，具体见下方“依据来源”。`
    }
  };
};