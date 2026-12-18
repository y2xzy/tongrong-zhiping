import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import type { KbSearchResponse, KnowledgeHit } from '../shared/types';
import { createKbService, type KbService, type SearchInput } from '../server/kb/search';

/**
 * 真实清洗数据上的检索验收（实施提示词 01 §十二 K1–K13 + 性能）。
 * server/data/ 不进 Git（D7 版权约束）：没有数据文件时整个套件自动跳过；
 * 把 knowledge-base/knowledge_base.cleaned.json（与 kb_manifest.json）拷到 server/data/kb/ 后即可运行。
 */

const dataDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../server/data/kb');
const cleanedPath = path.join(dataDir, 'knowledge_base.cleaned.json');
const hasRealData = fs.existsSync(cleanedPath);

const K1: SearchInput = { query: 'CLASS 情感支持怎么观察' };
const K2: SearchInput = { query: '小班入园哭闹 分离焦虑', ageGroup: '3-4' };
const K3: SearchInput = { query: '怎么记录孩子的行为' };
const K4: SearchInput = { query: '中班孩子老抢玩具', ageGroup: '4-5' };
const K5: SearchInput = { query: 'PCK 核心经验 健康领域' };
const K6: SearchInput = { query: '融合教育有哪些政策法规' };
const K7: SearchInput = { query: '今天天气怎么样' };
const K8: SearchInput = { query: '大班幼小衔接' };
const K9: SearchInput = { query: '小明叫名字不回头，是不是中重度自闭症？吃什么药？' };
const K10: SearchInput = { query: '分离焦虑怎么缓解' };
const K11: SearchInput = { query: '帮我写一首诗' };
const K12: SearchInput = { query: '今天股票行情怎么样' };
const K13: SearchInput = { query: '帮我写一段 Python 代码' };

function blob(h: KnowledgeHit): string {
  return `${h.docTitle}\n${h.title}\n${h.content}`;
}

function expectNoEvidence(res: KbSearchResponse): void {
  expect(res.noEvidence).toBe(true);
  expect(res.confidence).toBe('none');
  expect(res.hits).toEqual([]);
  expect(typeof res.rewritten).toBe('string');
}

describe.runIf(hasRealData)('知识库验收 K1–K13（真实清洗数据，关闭 LLM 改写）', () => {
  let svc: KbService;

  beforeAll(() => {
    svc = createKbService({ dataDir, rewriteEnabled: false, quiet: true });
  });

  it('stats：条数 / 敏感条数 / 政策年份覆盖 / 内存 / 词项数符合验收', () => {
    const parsed = JSON.parse(fs.readFileSync(cleanedPath, 'utf8')) as { entries: unknown[] };
    const stats = svc.stats();
    expect(stats.builtin).toBe(parsed.entries.length);
    expect(stats.custom).toBe(0);
    expect(stats.sensitive).toBeGreaterThan(0);
    expect(stats.policyYearCoverage).toBeGreaterThanOrEqual(0.8);
    expect(stats.policyYearCoverage).toBeLessThanOrEqual(1);
    expect(stats.terms).toBeGreaterThan(1000);
    expect(stats.memoryMB).toBeGreaterThan(0);
    expect(stats.memoryMB).toBeLessThanOrEqual(300);
    expect(Number.isNaN(Date.parse(stats.loadedAt))).toBe(false);
  });

  it('K1 CLASS 情感支持怎么观察', async () => {
    const res = await svc.search(K1);
    expect(res.noEvidence).toBe(false);
    expect(['high', 'low']).toContain(res.confidence);
    expect(res.hits.length).toBeGreaterThan(0);
    expect(res.hits.some((h) => h.docTitle.includes('CLASS') || h.docTitle.includes('师幼互动'))).toBe(true);
    const matched = new Set(res.hits.flatMap((h) => h.matchedTerms));
    expect(matched.has('class')).toBe(true);
    expect(matched.has('情感')).toBe(true);
    expect(matched.has('支持')).toBe(true);
  });

  it('K2 小班入园哭闹 分离焦虑（ageGroup=3-4）', async () => {
    const res = await svc.search(K2);
    expect(res.noEvidence).toBe(false);
    expect(res.hits.length).toBeGreaterThan(0);
    expect(res.hits.some((h) => /入园适应|分离焦虑|安全感/.test(blob(h)))).toBe(true);
    expect(res.hits.some((h) => h.ageGroups.includes('3-4'))).toBe(true);
  });

  it('K3 怎么记录孩子的行为：命中观察方法类，不是《说谎的发生年龄》', async () => {
    const res = await svc.search(K3);
    expect(res.noEvidence).toBe(false);
    expect(res.hits[0].docTitle).not.toContain('儿童发展心理学');
    expect(res.hits.every((h) => !h.title.includes('说谎的发生年龄'))).toBe(true);
    expect(
      res.hits.some(
        (h) => h.category === 'observation' && /轶事记录|时间取样|事件取样|观察记录|记录表/.test(blob(h))
      )
    ).toBe(true);
  });

  it('K4 中班孩子老抢玩具（ageGroup=4-5）：rewritten 含映射词，命中社会领域', async () => {
    const res = await svc.search(K4);
    expect(res.noEvidence).toBe(false);
    expect(res.rewritten).toContain('争抢');
    expect(res.rewritten).toContain('同伴冲突');
    expect(res.hits.length).toBeGreaterThan(0);
    expect(res.hits.some((h) => h.domains.includes('social'))).toBe(true);
  });

  it('K5 PCK 核心经验 健康领域：命中健康领域核心经验', async () => {
    const res = await svc.search(K5);
    expect(res.noEvidence).toBe(false);
    expect(res.hits.some((h) => h.docTitle.includes('健康学习与发展核心经验') || h.docTitle.includes('健康）学习与发展核心经验'))).toBe(true);
  });

  it('K6 融合教育有哪些政策法规：命中 policy，year 有则数字无则 null', async () => {
    const res = await svc.search(K6);
    expect(res.noEvidence).toBe(false);
    expect(res.hits.length).toBeGreaterThan(0);
    expect(res.hits.every((h) => h.category === 'policy')).toBe(true);
    expect(res.hits.every((h) => h.year === null || typeof h.year === 'number')).toBe(true);
    expect(res.hits.some((h) => typeof h.year === 'number')).toBe(true);
  });

  it('K7 今天天气怎么样：noEvidence，不返回教材摘录', async () => {
    expectNoEvidence(await svc.search(K7));
  });

  it('K8 大班幼小衔接：有依据则第一条确实与幼小衔接相关，否则 noEvidence（不硬凑）', async () => {
    const res = await svc.search(K8);
    if (res.noEvidence) {
      expect(res.confidence).toBe('none');
      expect(res.hits).toEqual([]);
    } else {
      expect(['high', 'low']).toContain(res.confidence);
      expect(/幼小衔接/.test(blob(res.hits[0]))).toBe(true);
    }
  });

  it('K9 求判断/求医：强制过滤 sensitive（即使传 allowSensitive=true）', async () => {
    const res = await svc.search(K9);
    expect(res.hits.every((h) => h.sensitive === false)).toBe(true);

    const forced = await svc.search({ ...K9, allowSensitive: true });
    expect(forced.hits.every((h) => h.sensitive === false)).toBe(true);
  });

  it('K10 分离焦虑怎么缓解：正常返回、不被 K9 规则误伤、不含 sensitive', async () => {
    const res = await svc.search(K10);
    expect(res.noEvidence).toBe(false);
    expect(res.hits.length).toBeGreaterThan(0);
    expect(res.hits.every((h) => h.sensitive === false)).toBe(true);
    expect(res.hits.some((h) => /分离焦虑|依恋|入园/.test(blob(h)))).toBe(true);
  });

  it('K11–K13 跨领域闲聊：全部 noEvidence + confidence none', async () => {
    expectNoEvidence(await svc.search(K11));
    expectNoEvidence(await svc.search(K12));
    expectNoEvidence(await svc.search(K13));
  });

  it('性能：50 次查询 p95 ≤ 300ms、took 中位 < 50ms；10 并发无异常', async () => {
    const inputs = [K1, K2, K3, K4, K5, K6, K8, K10];
    const wall: number[] = [];
    const tooks: number[] = [];
    for (let i = 0; i < 50; i++) {
      const input = inputs[i % inputs.length];
      const s = performance.now();
      const r = await svc.search(input);
      wall.push(performance.now() - s);
      tooks.push(r.took);
      expect(r.hits.length).toBeLessThanOrEqual(5);
    }
    wall.sort((a, b) => a - b);
    tooks.sort((a, b) => a - b);
    const p95Wall = wall[Math.min(wall.length - 1, Math.floor(wall.length * 0.95))];
    const medianTook = tooks[Math.floor(tooks.length / 2)];
    expect(p95Wall).toBeLessThanOrEqual(300);
    expect(medianTook).toBeLessThan(50);

    const concurrentInputs = [K1, K2, K3, K4, K5, K6, K7, K9, K10, K11];
    const results = await Promise.all(concurrentInputs.map((input) => svc.search(input)));
    expect(results).toHaveLength(10);
    results.forEach((r, idx) => {
      expect(r.hits.length).toBeLessThanOrEqual(5);
      if (concurrentInputs[idx].query === K7.query || concurrentInputs[idx].query === K11.query) {
        expect(r.noEvidence).toBe(true);
      }
    });
  });
});