/**
 * 查询改写（LLM，可选增强）：在映射表之上再调一次 DeepSeek 做泛化。
 * 约束（实施提示词 01 §八）：
 *  - POST {LLM_BASE_URL}/chat/completions，model = LLM_MODEL || 'GLM-5.3-Flash'，密钥 = DEEPSEEK_API_KEY；
 *  - temperature 0，max_tokens 160，response_format: { type: 'json_object' }；
 *  - 超时 1500ms；超时 / 报错 / 没密钥 → 返回 []，由调用方回退到「原 query + 映射表结果」，不抛错、不阻塞；
 *  - 进程内 LRU 500 条缓存，key 用 query 原文；
 *  - 只认 {"terms": ["...", ...]}，最多取 8 个词，空串 / 多词句子丢弃。
 */

export const REWRITE_TIMEOUT_MS = 1500;
export const REWRITE_CACHE_SIZE = 500;
export const REWRITE_MAX_TERMS = 8;

const REWRITE_PROMPT_HEAD = [
  '你是幼教检索助手。把老师的一句话改写成 5-8 个中文检索词，覆盖：原话里的关键词、对应的学前教育专业术语、同义表达。',
  '只输出 JSON：{"terms":["...","..."]}',
  '不要解释，不要输出标点以外的符号。',
  '老师的话：'
].join('\n');

export interface RewriterOptions {
  enabled: boolean;
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
  cacheSize?: number;
  fetchImpl?: typeof fetch;
}

export class QueryRewriter {
  private readonly enabled: boolean;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly maxCache: number;
  private readonly fetchImpl: typeof fetch;
  private readonly cache = new Map<string, string[]>();

  constructor(options: RewriterOptions) {
    this.enabled = options.enabled && Boolean(options.apiKey);
    this.apiKey = options.apiKey ?? '';
    this.baseUrl = (options.baseUrl || 'https://open.bigmodel.cn/api/paas/v4').replace(/\/+$/, '');
    this.model = options.model || 'GLM-5.3-Flash';
    this.timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : REWRITE_TIMEOUT_MS;
    this.maxCache = options.cacheSize && options.cacheSize > 0 ? options.cacheSize : REWRITE_CACHE_SIZE;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  cacheSize(): number {
    return this.cache.size;
  }

  peekCache(query: string): string[] | undefined {
    return this.cache.get(query);
  }

  /** 返回改写词；任何失败都返回空数组（不抛错）。 */
  async rewrite(query: string): Promise<string[]> {
    if (!this.enabled) return [];
    const key = query.trim();
    if (!key) return [];

    const cached = this.cache.get(key);
    if (cached) {
      // LRU：命中后挪到队尾
      this.cache.delete(key);
      this.cache.set(key, cached);
      return cached;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const controller = new AbortController();
      const call = this.requestTerms(key, controller.signal).catch(() => [] as string[]);
      const timeout = new Promise<string[]>((resolve) => {
        timer = setTimeout(() => {
          controller.abort();
          resolve([]);
        }, this.timeoutMs);
      });
      const terms = await Promise.race([call, timeout]);
      if (terms.length > 0) this.remember(key, terms);
      return terms;
    } catch {
      return [];
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private remember(key: string, terms: string[]): void {
    if (this.cache.has(key)) this.cache.delete(key);
    this.cache.set(key, terms);
    while (this.cache.size > this.maxCache) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }

  private async requestTerms(query: string, signal: AbortSignal): Promise<string[]> {
    const resp = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`
      },
      body: JSON.stringify({
        model: this.model,
        temperature: 0,
        max_tokens: 160,
        reasoning_effort: 'low',
        response_format: { type: 'json_object' },
        messages: [{ role: 'user', content: REWRITE_PROMPT_HEAD + query }]
      }),
      signal
    });
    if (!resp.ok) return [];
    const data: unknown = await resp.json();
    const content = extractMessageContent(data);
    return parseRewriteTerms(content);
  }
}

function extractMessageContent(data: unknown): string {
  if (typeof data !== 'object' || data === null) return '';
  const choices = (data as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return '';
  const first = choices[0];
  if (typeof first !== 'object' || first === null) return '';
  const message = (first as { message?: unknown }).message;
  if (typeof message !== 'object' || message === null) return '';
  const content = (message as { content?: unknown }).content;
  return typeof content === 'string' ? content : '';
}

/** 解析 {"terms":[...]}；任何不合规输入返回 []。 */
export function parseRewriteTerms(content: string): string[] {
  if (!content) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return [];
  }
  if (typeof parsed !== 'object' || parsed === null) return [];
  const rawTerms = (parsed as { terms?: unknown }).terms;
  if (!Array.isArray(rawTerms)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const t of rawTerms) {
    if (typeof t !== 'string') continue;
    const term = t.replace(/\s+/g, ' ').trim();
    if (!term || term.length > 20) continue;
    if (seen.has(term)) continue;
    seen.add(term);
    out.push(term);
    if (out.length >= REWRITE_MAX_TERMS) break;
  }
  return out;
}
