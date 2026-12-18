import type { KnowledgeChunk } from '../../shared/types';
import { tokenize } from './tokenizer';

/**
 * BM25 倒排索引（参数来自离线两轮评测实测，不要自己调）：
 *   k1 = 1.2, b = 0.75
 *   字段权重：title ×3.5 / keywords ×2.0 / docTitle ×1.5 / source ×1.5 / content ×1.0（只索引前 1200 字）
 *   IDF(q) = ln(1 + (N - df + 0.5) / (df + 0.5))
 *   score(D,Q) = Σ IDF(q) × tf×(k1+1) / (tf + k1×(1 - b + b×dl/avgdl))
 *
 * tf 使用「词频 × 字段权重」的加权词频；dl 是该条所有加权词频之和。
 *
 * 存储用 CSR（compressed sparse row）布局而不是「每个词一个 typed array」：
 *   termToId(term) → 词 id → termStart[id]..termStart[id+1] 是在 postDocs / postTfs 里的区间。
 * 好处：20 万词只有 4 个大的 typed array，没有 40 万个 JIT 对象头，内存省一大截、遍历也更快。
 * 内置库建完即冻结；园本补充库每次变更重建一个很小的子索引。
 */

export const BM25_K1 = 1.2;
export const BM25_B = 0.75;
export const CONTENT_INDEX_CAP = 1200;

export const FIELD_WEIGHTS = {
  title: 3.5,
  keywords: 2.0,
  docTitle: 1.5,
  source: 1.5,
  content: 1.0
} as const;

export interface Bm25Index {
  readonly entries: KnowledgeChunk[];
  readonly termToId: Map<string, number>;
  /** 长度 numTerms + 1；第 id 个词的发帖区间是 [termStart[id], termStart[id+1]) */
  readonly termStart: Int32Array;
  readonly termDf: Int32Array;
  readonly postDocs: Int32Array;
  readonly postTfs: Float32Array;
  readonly docLen: Float32Array;
  readonly n: number;
  readonly avgdl: number;
  readonly numTerms: number;
  readonly totalPostings: number;
}

function addFieldTokens(tf: Map<string, number>, text: string, weight: number): void {
  if (!text) return;
  for (const token of tokenize(text)) {
    tf.set(token, (tf.get(token) ?? 0) + weight);
  }
}

/** 一条记录按字段权重累计加权词频。 */
function weightedTf(entry: KnowledgeChunk): Map<string, number> {
  const tf = new Map<string, number>();
  addFieldTokens(tf, entry.title, FIELD_WEIGHTS.title);
  addFieldTokens(tf, entry.keywords.join(' '), FIELD_WEIGHTS.keywords);
  addFieldTokens(tf, entry.docTitle, FIELD_WEIGHTS.docTitle);
  addFieldTokens(tf, entry.source, FIELD_WEIGHTS.source);
  addFieldTokens(tf, entry.content.slice(0, CONTENT_INDEX_CAP), FIELD_WEIGHTS.content);
  return tf;
}

export function buildBm25Index(entries: KnowledgeChunk[]): Bm25Index {
  const n = entries.length;
  const docLen = new Float32Array(n);

  // 第一遍：统计每个词的 df 与总发帖数（词 id 按首次出现顺序分配）
  const termToId = new Map<string, number>();
  const dfList: number[] = [];
  let totalPostings = 0;

  for (let i = 0; i < n; i++) {
    const tf = weightedTf(entries[i]);
    let len = 0;
    for (const [term, weight] of tf) {
      len += weight;
      const existing = termToId.get(term);
      if (existing === undefined) {
        termToId.set(term, dfList.length);
        dfList.push(1);
      } else {
        dfList[existing] += 1;
      }
      totalPostings += 1;
    }
    docLen[i] = len;
  }

  const numTerms = dfList.length;
  const termStart = new Int32Array(numTerms + 1);
  for (let id = 0; id < numTerms; id++) {
    termStart[id + 1] = termStart[id] + dfList[id];
  }
  const termDf = Int32Array.from(dfList);
  const postDocs = new Int32Array(totalPostings);
  const postTfs = new Float32Array(totalPostings);
  const cursor = Int32Array.from(termStart.subarray(0, numTerms));

  // 第二遍：按 docId 升序回填 postings，使每个词的区间内 doc 下标天然有序
  let totalLen = 0;
  for (let i = 0; i < n; i++) {
    const tf = weightedTf(entries[i]);
    for (const [term, weight] of tf) {
      const id = termToId.get(term);
      if (id === undefined) continue;
      const pos = cursor[id];
      cursor[id] = pos + 1;
      postDocs[pos] = i;
      postTfs[pos] = weight;
    }
    totalLen += docLen[i];
  }

  const avgdl = n > 0 ? totalLen / n : 0;

  return {
    entries,
    termToId,
    termStart,
    termDf,
    postDocs,
    postTfs,
    docLen,
    n,
    avgdl,
    numTerms,
    totalPostings
  };
}

export function idfFor(n: number, df: number): number {
  return Math.log(1 + (n - df + 0.5) / (df + 0.5));
}

export function getDf(index: Bm25Index, term: string): number {
  const id = index.termToId.get(term);
  return id === undefined ? 0 : index.termDf[id];
}

export interface RawHit {
  docIdx: number;
  score: number;
  /** 命中的查询词下标（指向传入的 queryTerms 数组） */
  termHits: number[];
}

/**
 * 对一条查询词数组累计 BM25 原始分（不含短语加成 / 类型先验 / 软加分）。
 * 只返回分数 > 0 的条目；排序与候选截断由调用方处理。
 */
export function accumulateBm25(index: Bm25Index, queryTerms: string[]): RawHit[] {
  const { termToId, termStart, termDf, postDocs, postTfs, docLen, n, avgdl } = index;
  if (n === 0 || queryTerms.length === 0) return [];

  const scores = new Map<number, number>();
  const hits = new Map<number, number[]>();

  for (let ti = 0; ti < queryTerms.length; ti++) {
    const id = termToId.get(queryTerms[ti]);
    if (id === undefined) continue;
    const df = termDf[id];
    const idf = idfFor(n, df);
    const start = termStart[id];
    const end = termStart[id + 1];
    for (let k = start; k < end; k++) {
      const d = postDocs[k];
      const tf = postTfs[k];
      const dl = docLen[d];
      const denom = tf + BM25_K1 * (1 - BM25_B + (BM25_B * dl) / avgdl);
      if (denom <= 0) continue;
      const s = (idf * (tf * (BM25_K1 + 1))) / denom;
      scores.set(d, (scores.get(d) ?? 0) + s);
      let list = hits.get(d);
      if (!list) {
        list = [];
        hits.set(d, list);
      }
      list.push(ti);
    }
  }

  const out: RawHit[] = [];
  for (const [docIdx, score] of scores) {
    if (score > 0) out.push({ docIdx, score, termHits: hits.get(docIdx) ?? [] });
  }
  return out;
}