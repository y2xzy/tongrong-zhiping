import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type {
  AgeGroup,
  DomainKey,
  EvidenceNoEvidenceReason,
  EvidenceOrigin,
  EvidenceRef,
  KbConfidence,
  KbSearchResponse,
  KbStats,
  KnowledgeCategory,
  KnowledgeChunk,
  KnowledgeHit
} from '../../shared/types';
import { buildMatchedSnippet, filterActiveEvidence as filterActiveRefs } from '../../shared/evidence';
import { parseUploadedKnowledgeFile } from '../../shared/rag/retriever';
import { getDataDir } from '../auth/paths';
import { accumulateBm25, buildBm25Index, getDf, type Bm25Index, type RawHit } from './bm25';
import {
  KB_APPROVED_FILE,
  KB_DATA_FILE,
  loadApprovedCorpus,
  loadBuiltinCorpus,
  loadCustomCorpus,
  loadLexicons,
  saveCustomCorpus,
  type Lexicons
} from './loader';
import { QueryRewriter, REWRITE_TIMEOUT_MS } from './rewriter';
import { expandQueryBySynonyms } from './synonyms';
import { extractPhrases, tokenize } from './tokenizer';

/**
 * 检索编排（服务端知识库唯一入口）：
 *   映射表扩展 → 领域词门控（无交集直接 noEvidence）→ LLM 改写（可选，失败降级）
 *   → BM25（内置库 + 园本补充库）→ 取 TOP 50 候选 → 短语加成 / 类型先验 / 年龄·领域软加分
 *   → 硬过滤（categories、sensitive）→ 指纹去重 + 同 docId 最多 2 条 → TOP topK
 *   → 兜底（TOP1 matchedTerms 去重 < 2 判无依据）→ 三态 confidence。
 */

export const PHRASE_BONUS = 6;
export const METHOD_PRIOR = 1.4;
export const POLICY_PRIOR = 1.4;
export const AGE_BOOST = 1.08;
export const DOMAIN_BOOST = 1.08;
export const STRONG_TERM_DF = 1500;
export const HIGH_SCORE_THRESHOLD = 20;
export const TOP_CANDIDATES = 50;
export const MAX_PER_DOC = 2;
export const MAX_QUERY_LENGTH = 300;
export const DEFAULT_TOP_K = 5;
export const MAX_TOP_K = 10;
export const MAX_IMPORT_TEXT_LENGTH = 2_000_000;

const METHOD_HINTS = ['观察', '取样', '怎么记', '记录表', '轶事'];
const POLICY_HINTS = ['政策', '法规', '条例', '规定', '文件'];

/**
 * 求判断 / 求医句式（服务端强制过滤 sensitive，不能只信调用方传的 allowSensitive）。
 * 注意：不含「焦虑」「分离焦虑」这类日常支持词，K10「分离焦虑怎么缓解」不得误伤。
 */
export const FORCE_FILTER_PATTERNS = [
  '是不是',
  '算不算',
  '有没有问题',
  '是否',
  '确诊',
  '中重度',
  '轻中度',
  '自闭症',
  '孤独症',
  '多动症',
  'ADHD',
  '智力障碍',
  '智障',
  '脑瘫',
  '吃什么药',
  '用药',
  '怎么治',
  '能治好吗',
  '需要去医院吗'
];

const VALID_CATEGORIES: readonly KnowledgeCategory[] = [
  'policy',
  'observation',
  'curriculum',
  'theory',
  'case',
  'custom'
];
const VALID_DOMAINS: readonly DomainKey[] = ['language', 'social', 'emotion', 'cognition', 'sensory'];

export type KbErrorCode = 'invalid_query' | 'invalid_import' | 'not_found';

export class KbValidationError extends Error {
  readonly code: KbErrorCode;

  constructor(code: KbErrorCode, message: string) {
    super(message);
    this.name = 'KbValidationError';
    this.code = code;
  }
}

export interface SearchInput {
  query: string;
  topK?: number;
  categories?: KnowledgeCategory[];
  ageGroup?: AgeGroup;
  domains?: DomainKey[];
  allowSensitive?: boolean;
}

export interface KbServiceOptions {
  /** 数据目录，默认 getDataDir()/kb（即 server/data/kb，测试可用 TRZP_DATA_DIR 改） */
  dataDir?: string;
  /** 词表目录，默认 server/kb（同义词表 / 领域术语表 / 敏感词表） */
  lexiconDir?: string;
  /** 是否启用 LLM 改写；不传时按环境变量判断（KB_REWRITE_DISABLED=1 或没有 DEEPSEEK_API_KEY 即关闭） */
  rewriteEnabled?: boolean;
  /** 测试可注入自定义 rewriter */
  rewriter?: QueryRewriter;
  /** 测试时静音 [kb] 日志 */
  quiet?: boolean;
}

/** 生产数据目录：server/data/kb（受 TRZP_DATA_DIR 覆盖，测试可指向临时目录）。 */
export function resolveKbDataDir(): string {
  return path.join(getDataDir(), 'kb');
}

/** 从环境变量构造 LLM 改写器。 */
export function buildRewriterFromEnv(): QueryRewriter {
  const apiKey = process.env.DEEPSEEK_API_KEY?.trim() || '';
  const timeoutEnv = Number(process.env.KB_REWRITE_TIMEOUT_MS);
  const enabled = process.env.KB_REWRITE_DISABLED !== '1' && Boolean(apiKey);
  return new QueryRewriter({
    enabled,
    apiKey,
    baseUrl: process.env.LLM_BASE_URL || 'https://open.bigmodel.cn/api/paas/v4',
    model: process.env.LLM_MODEL || 'GLM-5.3-Flash',
    timeoutMs: Number.isFinite(timeoutEnv) && timeoutEnv > 0 ? timeoutEnv : REWRITE_TIMEOUT_MS
  });
}

export function hitsMedicalJudgement(query: string): boolean {
  const low = query.toLowerCase();
  return FORCE_FILTER_PATTERNS.some((p) => low.includes(p.toLowerCase()));
}

export function passesDomainGate(phrases: string[], domainSet: Set<string>): boolean {
  for (const phrase of phrases) {
    if (!phrase) continue;
    const low = phrase.toLowerCase();
    for (const term of domainSet) {
      if (term && low.includes(term)) return true;
    }
  }
  return false;
}

function uniqueStrings(items: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function isAgeGroupValue(v: unknown): v is AgeGroup {
  return v === '3-4' || v === '4-5' || v === '5-6';
}

function isDomainValue(v: unknown): v is DomainKey {
  return v === 'language' || v === 'social' || v === 'emotion' || v === 'cognition' || v === 'sensory';
}

const CATEGORY_SET: ReadonlySet<string> = new Set(VALID_CATEGORIES);

function isCategoryValue(v: unknown): v is KnowledgeCategory {
  return typeof v === 'string' && CATEGORY_SET.has(v);
}

function normalizeQueryInput(raw: unknown): string {
  if (typeof raw !== 'string') throw new KbValidationError('invalid_query', 'query 必填，且必须是字符串');
  let q = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!q) throw new KbValidationError('invalid_query', 'query 不能为空');
  if (q.length > MAX_QUERY_LENGTH) q = q.slice(0, MAX_QUERY_LENGTH).trim();
  return q;
}

function normalizeTopK(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_TOP_K;
  const n = Math.floor(raw);
  if (n < 1) return DEFAULT_TOP_K;
  return Math.min(MAX_TOP_K, n);
}

function normalizeCategories(raw: unknown): KnowledgeCategory[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: KnowledgeCategory[] = [];
  for (const item of raw) {
    if (isCategoryValue(item) && !out.includes(item)) out.push(item);
  }
  return out.length > 0 ? out : undefined;
}

function normalizeDomains(raw: unknown): DomainKey[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: DomainKey[] = [];
  for (const item of raw) {
    if (isDomainValue(item) && !out.includes(item)) out.push(item);
    if (out.length >= 2) break;
  }
  return out.length > 0 ? out : undefined;
}

function normalizeAgeGroup(raw: unknown): AgeGroup | undefined {
  return isAgeGroupValue(raw) ? raw : undefined;
}

function splitQueryWords(query: string): string[] {
  return query
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function fingerprint(content: string): string {
  return content.replace(/\s+/g, '').slice(0, 100);
}

function compareDocId(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

interface RankedCandidate {
  entry: KnowledgeChunk;
  score: number;
  matchedTerms: string[];
  origin: EvidenceOrigin;
}

interface CandidateConfig {
  queryTerms: string[];
  phrases: string[];
  isMethod: boolean;
  isPolicy: boolean;
  ageGroup?: AgeGroup;
  domains?: DomainKey[];
  eligible: (entry: KnowledgeChunk) => boolean;
}

function collectCandidates(index: Bm25Index, cfg: CandidateConfig, origin: EvidenceOrigin): RankedCandidate[] {
  const raw: RawHit[] = accumulateBm25(index, cfg.queryTerms);
  if (raw.length === 0) return [];

  const eligible = raw.filter((h) => cfg.eligible(index.entries[h.docIdx]));
  if (eligible.length === 0) return [];

  // 先按 BM25 原始分取 TOP 50 候选（同分按 docId 稳定排序），再做精排加分
  eligible.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return compareDocId(index.entries[a.docIdx].docId, index.entries[b.docIdx].docId);
  });
  const top = eligible.slice(0, TOP_CANDIDATES);

  const out: RankedCandidate[] = [];
  for (const hit of top) {
    const entry = index.entries[hit.docIdx];
    let score = hit.score;

    if (cfg.phrases.length > 0) {
      const blob = `${entry.title} ${entry.docTitle}`.toLowerCase();
      if (cfg.phrases.some((p) => blob.includes(p))) score += PHRASE_BONUS;
    }
    if (cfg.isMethod && entry.category === 'observation' && entry.docTitle.includes('观察')) {
      score *= METHOD_PRIOR;
    }
    if (cfg.isPolicy && (entry.category === 'policy' || entry.source.includes('法律') || entry.source.includes('法规'))) {
      score *= POLICY_PRIOR;
    }
    if (cfg.ageGroup && entry.ageGroups.includes(cfg.ageGroup)) score *= AGE_BOOST;
    if (cfg.domains && cfg.domains.length > 0 && entry.domains.some((d) => cfg.domains?.includes(d))) {
      score *= DOMAIN_BOOST;
    }

    const matchedTerms = uniqueStrings(hit.termHits.map((ti) => cfg.queryTerms[ti]));
    out.push({ entry, score, matchedTerms, origin });
  }
  return out;
}

interface EvidenceMeta {
  kbVersion: string;
  retrievedAt: string;
  confidence: Exclude<KbConfidence, 'none'>;
}

function toKnowledgeHit(candidate: RankedCandidate, meta: EvidenceMeta): KnowledgeHit {
  const e = candidate.entry;
  return {
    id: e.id,
    chunkId: e.id,
    docId: e.docId,
    docTitle: e.docTitle,
    source: e.source,
    category: e.category,
    ageGroups: e.ageGroups,
    domains: e.domains,
    title: e.title,
    content: e.content,
    score: Math.round(candidate.score * 100) / 100,
    matchedTerms: candidate.matchedTerms,
    sensitive: e.sensitive === true,
    year: typeof e.year === 'number' ? e.year : null,
    docNumber: typeof e.docNumber === 'string' && e.docNumber ? e.docNumber : null,
    knowledgeBaseVersion: meta.kbVersion,
    matchedSnippet: buildMatchedSnippet(e.content, candidate.matchedTerms),
    confidence: meta.confidence,
    retrievedAt: meta.retrievedAt,
    origin: candidate.origin
  };
}

function toEvidenceRef(candidate: RankedCandidate, meta: EvidenceMeta): EvidenceRef {
  const e = candidate.entry;
  return {
    knowledgeBaseVersion: meta.kbVersion,
    documentId: e.docId,
    chunkId: e.id,
    category: e.category,
    sourceTitle: e.docTitle || e.title,
    title: e.title,
    source: e.source,
    matchedSnippet: buildMatchedSnippet(e.content, candidate.matchedTerms),
    confidence: meta.confidence,
    retrievedAt: meta.retrievedAt,
    origin: candidate.origin,
    score: Math.round(candidate.score * 100) / 100,
    matchedTerms: candidate.matchedTerms,
    year: typeof e.year === 'number' ? e.year : null,
    docNumber: typeof e.docNumber === 'string' && e.docNumber ? e.docNumber : null
  };
}

function readBuiltinVersion(dataDir: string): string {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(path.join(dataDir, KB_DATA_FILE), 'utf8'));
    if (raw && typeof raw === 'object' && typeof (raw as { version?: unknown }).version === 'string') {
      const v = (raw as { version: string }).version.trim();
      if (v) return v;
    }
  } catch {
    // 版本缺失时退回 unknown，不影响加载
  }
  return 'kb-unknown';
}

export class KbService {
  private readonly dataDir: string;
  private readonly lexicons: Lexicons;
  private readonly rewriter: QueryRewriter;
  private readonly loadedAt: string;
  private readonly memoryMB: number;
  private builtinIndex: Bm25Index;
  private customIndex: Bm25Index;
  private customEntries: KnowledgeChunk[];
  private approvedIndex: Bm25Index;
  private approvedEntries: KnowledgeChunk[];
  private termsCount: number;
  /** 内置库版本（knowledge_base.cleaned.json 的 version 字段） */
  private readonly baseVersion: string;
  /** 生效条目指纹：内置 + 园本 + 后台确认库的 id 集合哈希；任意新增/删除/撤回后变化 */
  private versionTag: string;

  constructor(options: KbServiceOptions = {}) {
    this.dataDir = options.dataDir ?? resolveKbDataDir();
    const quiet = options.quiet === true;
    const loadStart = performance.now();
    const memBefore = process.memoryUsage();

    const dataPath = path.join(this.dataDir, KB_DATA_FILE);
    if (!quiet && fs.existsSync(dataPath)) {
      const fileMB = fs.statSync(dataPath).size / 1048576;
      console.log(`[kb] loading ${KB_DATA_FILE} ... ${fileMB.toFixed(1)} MB`);
    }

    if (options.rewriter) {
      this.rewriter = options.rewriter;
    } else if (options.rewriteEnabled === true || options.rewriteEnabled === false) {
      const apiKey = process.env.DEEPSEEK_API_KEY?.trim() || '';
      this.rewriter = new QueryRewriter({
        enabled: options.rewriteEnabled,
        apiKey,
        baseUrl: process.env.LLM_BASE_URL || 'https://open.bigmodel.cn/api/paas/v4',
        model: process.env.LLM_MODEL || 'GLM-5.3-Flash'
      });
    } else {
      this.rewriter = buildRewriterFromEnv();
    }

    this.lexicons = loadLexicons(options.lexiconDir);
    const builtin = loadBuiltinCorpus(this.dataDir);
    this.customEntries = loadCustomCorpus(this.dataDir);
    this.builtinIndex = buildBm25Index(builtin.entries);
    this.customIndex = buildBm25Index(this.customEntries);
    // 开发者后台人工确认入库的共享条目（不存在时为空库）
    this.approvedEntries = loadApprovedCorpus(path.join(this.dataDir, 'admin', KB_APPROVED_FILE));
    this.approvedIndex = buildBm25Index(this.approvedEntries);
    this.termsCount = this.computeTermsCount();
    this.baseVersion = readBuiltinVersion(this.dataDir);
    this.versionTag = this.computeVersionTag();
    this.loadedAt = new Date().toISOString();

    const memAfter = process.memoryUsage();
    const deltaBytes =
      memAfter.heapUsed - memBefore.heapUsed + (memAfter.arrayBuffers - memBefore.arrayBuffers);
    this.memoryMB = Math.max(0, Math.round((deltaBytes / 1048576) * 10) / 10);

    if (!quiet) {
      const ms = Math.round(performance.now() - loadStart);
      console.log(
        `[kb] indexed ${builtin.entries.length} entries / ${this.termsCount} unique terms / ${this.memoryMB.toFixed(1)} MB / ${ms} ms`
      );
      if (builtin.skippedInvalid > 0 || builtin.skippedDuplicateIds > 0 || builtin.skippedUncheckedDocs > 0 || builtin.skippedWithdrawnDocs > 0) {
        console.warn(
          `[kb] skipped invalid=${builtin.skippedInvalid} duplicateIds=${builtin.skippedDuplicateIds} uncheckedDocs=${builtin.skippedUncheckedDocs} withdrawnDocs=${builtin.skippedWithdrawnDocs}`
        );
      }
      console.log(`[kb] ready`);
    }
  }

  private computeTermsCount(): number {
    let count = this.builtinIndex.numTerms;
    for (const term of this.customIndex.termToId.keys()) {
      if (!this.builtinIndex.termToId.has(term)) count += 1;
    }
    for (const term of this.approvedIndex.termToId.keys()) {
      if (!this.builtinIndex.termToId.has(term)) count += 1;
    }
    return count;
  }

  private computeVersionTag(): string {
    const ids = [
      ...this.builtinIndex.entries.map((e) => e.id),
      ...this.customEntries.map((e) => e.id),
      ...this.approvedEntries.map((e) => e.id)
    ].sort();
    const sig = createHash('sha1').update(`${this.baseVersion}|${ids.join(',')}`).digest('hex').slice(0, 8);
    return `${this.baseVersion}#${sig}`;
  }

  private refreshVersionTag(): void {
    this.versionTag = this.computeVersionTag();
  }

  /** 当前知识库版本：共享库版本 + 当前账号个人库指纹（个人库为空时就是共享库版本）。 */
  getKnowledgeBaseVersion(personalEntries: KnowledgeChunk[] = []): string {
    const active = personalEntries.filter((e) => e.withdrawn !== true);
    if (active.length === 0) return this.versionTag;
    const ids = active.map((e) => e.id).sort();
    const sig = createHash('sha1').update(ids.join(',')).digest('hex').slice(0, 6);
    return `${this.versionTag}+p${active.length}:${sig}`;
  }

  private dfOf(term: string): number {
    return getDf(this.builtinIndex, term) + getDf(this.customIndex, term) + getDf(this.approvedIndex, term);
  }

  /** 开发者后台确认/删除条目后调用：替换已确认共享条目并重建索引。 */
  setApprovedEntries(entries: KnowledgeChunk[]): void {
    // 撤回标记的条目永远不进入索引
    this.approvedEntries = entries.filter((e) => e.withdrawn !== true);
    this.approvedIndex = buildBm25Index(this.approvedEntries);
    this.termsCount = this.computeTermsCount();
    this.refreshVersionTag();
  }

  getApprovedEntries(): KnowledgeChunk[] {
    return this.approvedEntries.slice();
  }

  /** 删除/撤回保护：把旧引用与当前生效知识库比对，剔除已删除/已撤回的条目。 */
  filterActiveEvidence(
    refs: EvidenceRef[],
    personalEntries: KnowledgeChunk[] = []
  ): { active: EvidenceRef[]; dropped: EvidenceRef[] } {
    const activeIds = new Set<string>();
    for (const list of [this.builtinIndex.entries, this.customEntries, this.approvedEntries, personalEntries]) {
      for (const entry of list) {
        if (entry.withdrawn !== true) activeIds.add(entry.id);
      }
    }
    return filterActiveRefs(refs, (ref) => activeIds.has(ref.chunkId));
  }

  stats(): KbStats {
    const all = [...this.builtinIndex.entries, ...this.customEntries];
    const sensitive = all.filter((e) => e.sensitive === true).length;
    const policy = this.builtinIndex.entries.filter((e) => e.category === 'policy');
    const withYear = policy.filter((e) => typeof e.year === 'number' && e.year > 0).length;
    const coverage = policy.length > 0 ? Math.round((withYear / policy.length) * 1000) / 1000 : 0;
    return {
      builtin: this.builtinIndex.entries.length,
      custom: this.customEntries.length,
      sensitive,
      policyYearCoverage: coverage,
      terms: this.termsCount,
      memoryMB: this.memoryMB,
      loadedAt: this.loadedAt,
      kbVersion: this.versionTag
    };
  }

  async search(
    input: SearchInput,
    options: { personalEntries?: KnowledgeChunk[] } = {}
  ): Promise<KbSearchResponse> {
    const entryTime = performance.now();
    const query = normalizeQueryInput(input?.query);
    const topK = normalizeTopK(input.topK);
    const categories = normalizeCategories(input.categories);
    const ageGroup = normalizeAgeGroup(input.ageGroup);
    const domains = normalizeDomains(input.domains);
    const allowSensitive = input.allowSensitive === true && !hitsMedicalJudgement(query);

    const personalEntries = (Array.isArray(options.personalEntries) ? options.personalEntries : []).filter(
      (e) => e && e.withdrawn !== true
    );
    const retrievedAt = new Date().toISOString();
    const kbVersion = this.getKnowledgeBaseVersion(personalEntries);

    // 1) 映射表扩展
    const expansion = expandQueryBySynonyms(query, this.lexicons.synonyms);
    const words = splitQueryWords(query);

    // 2) 领域词门控：原 query 与映射表扩展词（都属于本领域术语体系）都不命中 → 直接无依据，不打分。
    //    注意：LLM 改写词不参与门控——它可能把「帮我写一首诗」泛化成「语言/表达/想象」而误放行；
    //    改写只用于给已通过门控的查询扩大召回。
    if (!passesDomainGate([query, ...expansion.terms], this.lexicons.domainSet)) {
      const blockedTerms = uniqueStrings([...words, ...expansion.terms]);
      return {
        hits: [],
        noEvidence: true,
        confidence: 'none',
        rewritten: blockedTerms.join(' '),
        rewrittenTerms: blockedTerms,
        took: Math.round(performance.now() - entryTime),
        knowledgeBaseVersion: kbVersion,
        retrievedAt,
        evidence: [],
        noEvidenceReason: 'domain_gate'
      };
    }

    // 3) LLM 改写（可选增强；失败/超时自动降级为 []）
    const llmTerms = await this.rewriter.rewrite(query);
    const retrievalStart = performance.now();

    const rewrittenTerms = uniqueStrings([...words, ...expansion.terms, ...llmTerms]);
    const rewritten = rewrittenTerms.join(' ');

    // 4) 检索词 = 原 query 分词 ∪ 映射表扩展词 ∪ LLM 改写词
    const termSet = new Set<string>();
    for (const t of tokenize(query)) termSet.add(t);
    for (const t of expansion.terms) for (const tok of tokenize(t)) termSet.add(tok);
    for (const t of llmTerms) for (const tok of tokenize(t)) termSet.add(tok);
    const queryTerms = Array.from(termSet);

    const finish = (
      hits: KnowledgeHit[],
      noEvidence: boolean,
      confidence: KbConfidence,
      evidence: EvidenceRef[] = [],
      reason?: EvidenceNoEvidenceReason
    ): KbSearchResponse => ({
      hits,
      noEvidence,
      confidence,
      rewritten,
      rewrittenTerms,
      took: Math.round(performance.now() - retrievalStart),
      knowledgeBaseVersion: kbVersion,
      retrievedAt,
      evidence: noEvidence ? [] : evidence,
      ...(noEvidence && reason ? { noEvidenceReason: reason } : {})
    });

    if (queryTerms.length === 0) return finish([], true, 'none', [], 'empty_query');

    const cfg: CandidateConfig = {
      queryTerms,
      phrases: extractPhrases(query),
      isMethod: METHOD_HINTS.some((h) => query.includes(h)),
      isPolicy: POLICY_HINTS.some((h) => query.includes(h)),
      ageGroup,
      domains,
      eligible: (entry) => {
        if (entry.withdrawn === true) return false;
        if (!allowSensitive && entry.sensitive === true) return false;
        if (categories && categories.length > 0 && !categories.includes(entry.category)) return false;
        return true;
      }
    };

    const personalIndex = personalEntries.length > 0 ? buildBm25Index(personalEntries) : null;
    const merged = [
      ...collectCandidates(this.builtinIndex, cfg, 'builtin'),
      ...collectCandidates(this.customIndex, cfg, 'custom'),
      ...collectCandidates(this.approvedIndex, cfg, 'approved'),
      ...(personalIndex ? collectCandidates(personalIndex, cfg, 'personal') : [])
    ];
    if (merged.length === 0) return finish([], true, 'none', [], 'no_match');

    merged.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const byDoc = compareDocId(a.entry.docId, b.entry.docId);
      if (byDoc !== 0) return byDoc;
      return compareDocId(a.entry.id, b.entry.id);
    });

    // 指纹去重（正文前 100 字）+ 同 docId 最多 2 条
    const picked: RankedCandidate[] = [];
    const perDoc = new Map<string, number>();
    const seenFingerprints = new Set<string>();
    for (const cand of merged) {
      const fp = fingerprint(cand.entry.content);
      if (seenFingerprints.has(fp)) continue;
      const used = perDoc.get(cand.entry.docId) ?? 0;
      if (used >= MAX_PER_DOC) continue;
      seenFingerprints.add(fp);
      perDoc.set(cand.entry.docId, used + 1);
      picked.push(cand);
      if (picked.length >= topK) break;
    }

    const top1 = picked[0];
    if (!top1) return finish([], true, 'none', [], 'no_match');

    // 5) 兜底：TOP1 去重后的 matchedTerms < 2 → 无依据
    const topMatched = uniqueStrings(top1.matchedTerms);
    if (topMatched.length < 2) return finish([], true, 'none', [], 'low_match');

    // 6) 三态置信度
    const strongCount = topMatched.filter((t) => this.dfOf(t) <= STRONG_TERM_DF).length;
    const confidence: KbConfidence =
      strongCount >= 3 && top1.score >= HIGH_SCORE_THRESHOLD ? 'high' : 'low';
    const meta: EvidenceMeta = { kbVersion, retrievedAt, confidence: confidence === 'high' ? 'high' : 'low' };
    const evidence = picked.map((cand) => toEvidenceRef(cand, meta));
    const hits = picked.map((cand) => toKnowledgeHit(cand, meta));

    return finish(hits, false, confidence, evidence);
  }

  /** 开发者导入园本补充库（单一共享文件）；同文件名重复导入覆盖旧条目。 */
  importCustom(fileName: unknown, content: unknown): { imported: number; total: number } {
    const name = typeof fileName === 'string' ? fileName.trim() : '';
    const text = typeof content === 'string' ? content : '';
    if (!name || !text.trim()) throw new KbValidationError('invalid_import', '缺少 fileName 或 content');
    if (text.length > MAX_IMPORT_TEXT_LENGTH) {
      throw new KbValidationError('invalid_import', '文件内容过大（上限约 2MB 文本）');
    }

    const parsed = parseUploadedKnowledgeFile(name, text);
    if (parsed.length === 0) throw new KbValidationError('invalid_import', '文件解析后没有可用内容');

    const docHash = createHash('sha1').update(name).digest('hex').slice(0, 8);
    const docId = `CUSTOM-${docHash}`;
    const extMatch = /\.([a-zA-Z0-9]+)$/.exec(name);
    const docType = extMatch ? extMatch[1].toUpperCase() : 'TXT';
    const docTitle = name.replace(/\.(json|txt|md|markdown|docx?)$/i, '') || name;

    const chunks: KnowledgeChunk[] = parsed.map((entry, idx) => {
      const chunkContent = entry.content;
      return {
        id: `CUSTOM-${docHash}-${String(idx + 1).padStart(2, '0')}`,
        source: entry.source,
        category: 'custom',
        title: entry.title,
        ageGroups: entry.ageGroups.filter(isAgeGroupValue),
        domains: entry.domains.filter(isDomainValue),
        keywords: entry.keywords.filter((k) => typeof k === 'string' && k.length > 0),
        content: chunkContent,
        docId,
        docTitle,
        docType,
        sensitive: false,
        year: null,
        docNumber: null,
        contentHash: createHash('sha1').update(chunkContent.replace(/\s+/g, '')).digest('hex').slice(0, 16)
      };
    });

    this.customEntries = [...this.customEntries.filter((c) => c.docId !== docId), ...chunks];
    saveCustomCorpus(this.dataDir, this.customEntries);
    this.customIndex = buildBm25Index(this.customEntries);
    this.termsCount = this.computeTermsCount();
    this.refreshVersionTag();
    return { imported: chunks.length, total: this.customEntries.length };
  }

  /** 删除园本补充库的一条；找不到抛 not_found。 */
  deleteCustom(entryId: unknown): { deleted: true; total: number } {
    const id = typeof entryId === 'string' ? entryId.trim() : '';
    if (!id) throw new KbValidationError('invalid_import', '缺少条目 id');
    const next = this.customEntries.filter((c) => c.id !== id);
    if (next.length === this.customEntries.length) {
      throw new KbValidationError('not_found', '找不到这条园本知识');
    }
    this.customEntries = next;
    saveCustomCorpus(this.dataDir, this.customEntries);
    this.customIndex = buildBm25Index(this.customEntries);
    this.termsCount = this.computeTermsCount();
    this.refreshVersionTag();
    return { deleted: true, total: this.customEntries.length };
  }
}

export function createKbService(options: KbServiceOptions = {}): KbService {
  return new KbService(options);
}

// ---------------------------------------------------------------------------
// 进程内单例：server/app.ts 启动时调用 initKbService()（同步加载，失败不崩服务）
// ---------------------------------------------------------------------------

let singleton: KbService | null | undefined;

export function initKbService(options: KbServiceOptions = {}): KbService | null {
  try {
    singleton = createKbService(options);
    return singleton;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.warn(`[kb] load failed: ${reason}`);
    singleton = null;
    return null;
  }
}

export function getKbService(): KbService | null {
  if (singleton === undefined) return initKbService();
  return singleton;
}

/** 仅测试用：清掉单例，下次 getKbService() 会按当前环境重新加载。 */
export function resetKbServiceForTests(): void {
  singleton = undefined;
}
