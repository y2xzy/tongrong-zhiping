import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import frameworkData from '../shared/data/assessment_framework.json';
import { toKnowledgeEntry } from '../shared/rag/chunkAdapter';
import type { KnowledgeChunk } from '../shared/types';
import { extractPhrases, tokenize } from '../server/kb/tokenizer';
import { expandQueryBySynonyms } from '../server/kb/synonyms';
import { QueryRewriter, parseRewriteTerms } from '../server/kb/rewriter';
import {
  KbService,
  KbValidationError,
  createKbService,
  hitsMedicalJudgement
} from '../server/kb/search';
import { writeKbFixture } from './helpers/kbFixture';

// ----------------------------------------------------------------------------
// 分词器
// ----------------------------------------------------------------------------
describe('kb tokenizer（中文 bigram + 英文整词）', () => {
  it('中文连续段切成相邻二字组合，英文/数字整词小写', () => {
    expect(tokenize('幼儿游戏')).toEqual(['幼儿', '儿游', '游戏']);
    const t = tokenize('CLASS 情感支持');
    expect(t).toContain('class');
    expect(t).toContain('情感');
    expect(t).toContain('支持');
    expect(tokenize('PCK 6675')).toEqual(['pck', '6675']);
  });

  it('停用字组成的 bigram 被剔除，单字段保留', () => {
    // 都 是 停用字 → 丢弃；的 在 → 丢弃
    expect(tokenize('都是的在')).toEqual([]);
    expect(tokenize('米')).toEqual(['米']);
  });

  it('全角转半角 + 去「〔图〕」占位 + 空白压缩', () => {
    expect(tokenize('ＣＬＡＳＳ　观察〔图〕')).toEqual(['观察', 'class']);
    expect(tokenize('〔图〕')).toEqual([]);
  });

  it('extractPhrases 抽 query 里 4–6 字连续中文短语', () => {
    const phrases = extractPhrases('大班幼小衔接');
    expect(phrases).toContain('幼小衔接');
    expect(phrases).toContain('大班幼小');
  });
});

// ----------------------------------------------------------------------------
// 同义词映射
// ----------------------------------------------------------------------------
describe('kb synonyms（口语→术语映射）', () => {
  const table: Record<string, string[]> = {
    抢玩具: ['争抢', '同伴冲突', '分享', '轮流', '社会性'],
    不听话: ['规则意识', '常规']
  };

  it('query.includes(key) 命中即并入全部 value；原 query 保留', () => {
    const res = expandQueryBySynonyms('中班孩子老抢玩具', table);
    expect(res.hitKeys).toEqual(['抢玩具']);
    expect(res.terms).toEqual(['争抢', '同伴冲突', '分享', '轮流', '社会性']);
  });

  it('一个 query 最多扩展 8 个术语', () => {
    const big: Record<string, string[]> = {
      孩子: ['依恋', '安全感', '同伴冲突', '情绪调节', '规则意识', '注意力', '语言表达', '精细动作', '同伴交往', '社会性']
    };
    const res = expandQueryBySynonyms('孩子不听话', big, 8);
    expect(res.terms.length).toBeLessThanOrEqual(8);
  });

  it('未命中返回空', () => {
    expect(expandQueryBySynonyms('今天天气怎么样', table).terms).toEqual([]);
  });
});

// ----------------------------------------------------------------------------
// LLM 改写（超时降级 / 缓存 / 解析）
// ----------------------------------------------------------------------------
describe('kb rewriter（可选增强，失败不阻塞）', () => {
  it('parseRewriteTerms 只接受 {"terms":[...]} 并清洗', () => {
    expect(parseRewriteTerms('{"terms":["同伴冲突"," 争抢 ","同伴冲突","", 3, "这是一个超过二十个字的特别特别特别特别长的词语"]}')).toEqual([
      '同伴冲突',
      '争抢'
    ]);
    expect(parseRewriteTerms('not json')).toEqual([]);
    expect(parseRewriteTerms('{"foo":1}')).toEqual([]);
  });

  it('关闭时直接返回 []，不发请求', async () => {
    const fetchMock = vi.fn();
    const rw = new QueryRewriter({ enabled: false, apiKey: 'k', fetchImpl: fetchMock as unknown as typeof fetch });
    expect(await rw.rewrite('孩子抢玩具')).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('请求参数符合约定，成功解析 terms 并写缓存（同一 query 不重复请求）', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init: init ?? {} });
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"terms":["同伴冲突","争抢"]}' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    });
    const rw = new QueryRewriter({
      enabled: true,
      apiKey: 'test-key',
      baseUrl: 'https://llm.example/v1/',
      model: 'deepseek-chat',
      fetchImpl: fetchMock as unknown as typeof fetch
    });
    const first = await rw.rewrite('孩子老抢玩具');
    expect(first).toEqual(['同伴冲突', '争抢']);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://llm.example/v1/chat/completions');
    const body = JSON.parse(String(calls[0].init.body));
    expect(body.model).toBe('deepseek-chat');
    expect(body.temperature).toBe(0);
    expect(body.max_tokens).toBe(160);
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.messages[0].content).toContain('孩子老抢玩具');
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer test-key');

    const second = await rw.rewrite('孩子老抢玩具');
    expect(second).toEqual(['同伴冲突', '争抢']);
    expect(calls).toHaveLength(1);
  });

  it('超时 1500ms 前降级：慢响应（不理会 abort）也会按时返回 []', async () => {
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    const rw = new QueryRewriter({
      enabled: true,
      apiKey: 'k',
      timeoutMs: 60,
      fetchImpl: fetchMock as unknown as typeof fetch
    });
    const started = Date.now();
    expect(await rw.rewrite('孩子抢玩具')).toEqual([]);
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(1000);
    expect(rw.cacheSize()).toBe(0);
  });

  it('接口报错 / 非 JSON 内容返回 []，不抛错', async () => {
    const rwError = new QueryRewriter({
      enabled: true,
      apiKey: 'k',
      fetchImpl: vi.fn(async () => new Response('bad', { status: 500 })) as unknown as typeof fetch
    });
    expect(await rwError.rewrite('孩子抢玩具')).toEqual([]);

    const rwBad = new QueryRewriter({
      enabled: true,
      apiKey: 'k',
      fetchImpl: vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'oops' } }] }), { status: 200 })) as unknown as typeof fetch
    });
    expect(await rwBad.rewrite('孩子抢玩具')).toEqual([]);
  });

  it('LRU 缓存有上限（500；小容量验证淘汰）', async () => {
    let n = 0;
    const fetchMock = vi.fn(async () => {
      n += 1;
      return new Response(JSON.stringify({ choices: [{ message: { content: `${'{"terms":["词' + n + '"]}'}` } }] }), { status: 200 });
    });
    const rw = new QueryRewriter({
      enabled: true,
      apiKey: 'k',
      cacheSize: 2,
      fetchImpl: fetchMock as unknown as typeof fetch
    });
    await rw.rewrite('q1');
    await rw.rewrite('q2');
    await rw.rewrite('q3');
    expect(rw.cacheSize()).toBe(2);
    expect(rw.peekCache('q1')).toBeUndefined();
    expect(rw.peekCache('q3')).toBeDefined();
    await rw.rewrite('q3');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

// ----------------------------------------------------------------------------
// 类型与兼容层
// ----------------------------------------------------------------------------
describe('KnowledgeChunk 类型与 toKnowledgeEntry 显式转换', () => {
  it('assessment_framework.json 仍是 32 条判据', () => {
    expect(frameworkData.knowledgeEntries).toHaveLength(32);
  });

  it('转换按白名单显式映射（case→custom，其余→guide），字段不丢', () => {
    const chunk: KnowledgeChunk = {
      id: 'C1',
      source: 'src',
      category: 'case',
      title: '案例标题',
      ageGroups: ['4-5'],
      domains: ['social'],
      keywords: ['同伴冲突'],
      content: '正文',
      docId: 'D1',
      docTitle: '园本案例集',
      docType: 'DOCX'
    };
    const entry = toKnowledgeEntry(chunk);
    expect(entry.category).toBe('custom');
    expect(entry.id).toBe('C1');
    expect(entry.title).toBe('案例标题');
    expect(entry.content).toBe('正文');
    expect(entry.source).toBe('src');

    const cases: Array<KnowledgeChunk['category']> = ['policy', 'observation', 'curriculum', 'theory', 'custom'];
    for (const category of cases) {
      expect(toKnowledgeEntry({ ...chunk, category }).category).toBe('guide');
    }
  });
});

// ----------------------------------------------------------------------------
// 服务层检索行为（小型固定语料）
// ----------------------------------------------------------------------------
describe('KbService 检索行为（fixture 语料）', () => {
  let tmpDir = '';
  let kbDir = '';
  let svc: KbService;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-kb-'));
    kbDir = writeKbFixture(tmpDir);
    svc = createKbService({ dataDir: kbDir, rewriteEnabled: false, quiet: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('loader：跳过 manifest 里 privacyChecked=false 的整篇文档；stats 字段齐全', () => {
    const stats = svc.stats();
    // 13 条 fixture，其中 T-SEC-1-01 所在文档未通过隐私检查 → 12 条进入索引
    expect(stats.builtin).toBe(12);
    expect(stats.custom).toBe(0);
    expect(stats.sensitive).toBe(1);
    // policy 3 条：2024 / 2017 / null → 2/3
    expect(stats.policyYearCoverage).toBeCloseTo(0.667, 2);
    expect(stats.terms).toBeGreaterThan(0);
    expect(stats.memoryMB).toBeGreaterThanOrEqual(0);
    expect(Number.isNaN(Date.parse(stats.loadedAt))).toBe(false);
  });

  it('未通过隐私检查的文档搜不到', async () => {
    const res = await svc.search({ query: '保密测试词 观察记录 轶事记录' });
    expect(res.hits.some((h) => h.docId === 'T-SEC-1')).toBe(false);
  });

  it('正常业务查询有依据：结果是 KnowledgeHit 契约字段，confidence 为 high/low', async () => {
    const res = await svc.search({ query: '轶事记录 观察记录 行为描述' });
    expect(res.noEvidence).toBe(false);
    expect(['high', 'low']).toContain(res.confidence);
    expect(res.hits.length).toBeGreaterThan(0);
    expect(typeof res.rewritten).toBe('string');
    expect(Array.isArray(res.rewrittenTerms)).toBe(true);
    expect(typeof res.took).toBe('number');

    const hit = res.hits[0];
    expect(hit.docId).toBe('T-OBS-1');
    expect(hit.category).toBe('observation');
    expect(typeof hit.score).toBe('number');
    expect(Array.isArray(hit.matchedTerms)).toBe(true);
    expect(hit.sensitive).toBe(false);
    expect(hit.year).toBeNull();
    expect(hit.docNumber).toBeNull();
    for (const key of ['id', 'docId', 'docTitle', 'source', 'category', 'ageGroups', 'domains', 'title', 'content']) {
      expect(hit).toHaveProperty(key);
    }
  });

  it('同 docId 最多 2 条', async () => {
    const res = await svc.search({ query: '分离焦虑怎么缓解' });
    expect(res.noEvidence).toBe(false);
    expect(res.hits.length).toBeGreaterThan(0);
    expect(res.hits.filter((h) => h.docId === 'T-DOC-3').length).toBeLessThanOrEqual(2);
    expect(res.hits.every((h) => h.sensitive === false)).toBe(true);
  });

  it('正文前 100 字指纹相同的条目只留一条', async () => {
    const res = await svc.search({ query: '孩子抢玩具 同伴冲突 轮流 分享' });
    const dupHits = res.hits.filter((h) => h.docId === 'T-DUP-A' || h.docId === 'T-DUP-B');
    expect(dupHits.length).toBeLessThanOrEqual(1);
  });

  it('categories 是硬过滤；policy 的 year/docNumber 原样返回（抽不到为 null）', async () => {
    const res = await svc.search({ query: '融合教育 政策法规', categories: ['policy'] });
    expect(res.hits.length).toBeGreaterThan(0);
    expect(res.hits.every((h) => h.category === 'policy')).toBe(true);
    expect(res.hits.every((h) => h.year === null || typeof h.year === 'number')).toBe(true);

    const withNoYear = await svc.search({ query: '资源教室 特教教师 融合教育 实施意见' });
    const noYearHit = withNoYear.hits.find((h) => h.id === 'T-POL-2-01');
    expect(noYearHit).toBeDefined();
    expect(noYearHit?.year).toBeNull();
    expect(noYearHit?.docNumber).toBeNull();

    const withYear = await svc.search({ query: '学前教育法 普惠 融合教育' });
    const yearHit = withYear.hits.find((h) => h.id === 'T-POL-1-01');
    expect(yearHit?.year).toBe(2024);
    expect(yearHit?.docNumber).toBe('主席令第二十二号');
  });

  it('sensitive：默认过滤；allowSensitive=true 且非求医句式才放行；求判断句式强制过滤', async () => {
    const neutral = '特殊儿童 评估 量表 治疗';
    expect(hitsMedicalJudgement(neutral)).toBe(false);

    const filtered = await svc.search({ query: neutral });
    expect(filtered.hits.every((h) => h.sensitive === false)).toBe(true);
    expect(filtered.hits.some((h) => h.id === 'T-SENS-1-01')).toBe(false);

    const allowed = await svc.search({ query: neutral, allowSensitive: true });
    expect(allowed.hits.some((h) => h.sensitive === true)).toBe(true);

    const forced = await svc.search({ query: '孩子是不是自闭症 量表 治疗', allowSensitive: true });
    expect(forced.hits.every((h) => h.sensitive === false)).toBe(true);
  });

  it('K10 类正常问题不被求判断规则误伤', async () => {
    expect(hitsMedicalJudgement('分离焦虑怎么缓解')).toBe(false);
    expect(hitsMedicalJudgement('小明是不是多动症')).toBe(true);
    expect(hitsMedicalJudgement('ADHD 吃什么药')).toBe(true);
  });

  it('领域词门控：天气 / 写诗 / 股票 / 写代码 → 直接 noEvidence，hits 为空', async () => {
    for (const query of ['今天天气怎么样', '帮我写一首诗', '今天股票行情怎么样', '帮我写一段 Python 代码', '明天股市怎么样']) {
      const res = await svc.search({ query });
      expect(res.noEvidence, query).toBe(true);
      expect(res.confidence, query).toBe('none');
      expect(res.hits, query).toEqual([]);
      expect(typeof res.rewritten, query).toBe('string');
    }
  });

  it('rewritten 是空格拼接的字符串，含映射扩展词', async () => {
    const res = await svc.search({ query: '中班孩子老抢玩具' });
    expect(typeof res.rewritten).toBe('string');
    expect(res.rewritten).toContain('争抢');
    expect(res.rewritten).toContain('同伴冲突');
    expect(Array.isArray(res.rewrittenTerms)).toBe(true);
    expect(res.rewrittenTerms).toContain('争抢');
  });

  it('软加分：ageGroup 命中 ×1.08（不硬过滤，只影响分数）', async () => {
    const base = await svc.search({ query: '轶事记录 行为描述' });
    const boosted = await svc.search({ query: '轶事记录 行为描述', ageGroup: '3-4' });
    expect(base.hits[0].id).toBe('T-OBS-1-01');
    expect(boosted.hits[0].id).toBe('T-OBS-1-01');
    expect(boosted.hits[0].score).toBeCloseTo(base.hits[0].score * 1.08, 1);

    // 不匹配的 ageGroup 不改变分数
    const noMatch = await svc.search({ query: '轶事记录 行为描述', ageGroup: '5-6' });
    expect(noMatch.hits[0].score).toBe(base.hits[0].score);
  });

  it('软加分：domains 交集 ×1.08', async () => {
    const base = await svc.search({ query: '轶事记录 行为描述' });
    const boosted = await svc.search({ query: '轶事记录 行为描述', domains: ['language'] });
    expect(boosted.hits[0].id).toBe(base.hits[0].id);
    expect(boosted.hits[0].score).toBeCloseTo(base.hits[0].score * 1.08, 1);
  });

  it('topK：默认 5，上限 10，非法值回默认', async () => {
    const def = await svc.search({ query: '融合教育 观察记录 同伴冲突' });
    expect(def.hits.length).toBeLessThanOrEqual(5);

    const one = await svc.search({ query: '融合教育 观察记录 同伴冲突', topK: 1 });
    expect(one.hits).toHaveLength(1);

    const huge = await svc.search({ query: '融合教育 观察记录 同伴冲突', topK: 100 });
    expect(huge.hits.length).toBeLessThanOrEqual(10);

    const zero = await svc.search({ query: '融合教育 观察记录 同伴冲突', topK: 0 });
    expect(zero.hits.length).toBeLessThanOrEqual(5);
  });

  it('非法 query → KbValidationError(invalid_query)；超长截断到 300 字', async () => {
    await expect(svc.search({ query: '   ' })).rejects.toMatchObject({ code: 'invalid_query' });
    await expect(svc.search({ query: 123 as unknown as string })).rejects.toBeInstanceOf(KbValidationError);

    const longQuery = '观察记录'.repeat(120); // 480 字
    const res = await svc.search({ query: longQuery });
    expect(res.hits.length).toBeLessThanOrEqual(5);
  });

  it('园本补充库：导入 → 可检索 → 重复导入覆盖 → 删除 → 持久化', async () => {
    const text =
      '园本教研制度：每周三下午开展融合教育园本教研，教师轮流分享观察记录案例。\n\n' +
      '融合教育观察记录要客观描述幼儿的行为表现，教研时集体研讨支持策略，形成园本教研案例。';
    const imported = svc.importCustom('园本教研制度.txt', text);
    expect(imported.imported).toBeGreaterThanOrEqual(1);
    expect(imported.total).toBe(imported.imported);
    expect(svc.stats().custom).toBe(imported.total);

    const stored = JSON.parse(fs.readFileSync(path.join(kbDir, 'custom.json'), 'utf8'));
    expect(stored.entries).toHaveLength(imported.total);
    expect(stored.entries[0].category).toBe('custom');

    const found = await svc.search({ query: '融合教育 园本教研 观察记录 案例' });
    const customHit = found.hits.find((h) => h.category === 'custom');
    expect(customHit).toBeDefined();
    expect(customHit?.source).toContain('园本教研制度.txt');
    expect(customHit?.docId.startsWith('CUSTOM-')).toBe(true);

    // 同文件名重复导入 → 覆盖，不累加
    const again = svc.importCustom('园本教研制度.txt', text);
    expect(again.total).toBe(again.imported);
    expect(svc.stats().custom).toBe(again.imported);

    const entryId = stored.entries[0].id as string;
    const deleted = svc.deleteCustom(entryId);
    expect(deleted.total).toBe(again.imported - 1);
    expect(svc.stats().custom).toBe(again.imported - 1);

    expect(() => svc.deleteCustom(entryId)).toThrowError(KbValidationError);
    try {
      svc.deleteCustom(entryId);
    } catch (err) {
      expect((err as KbValidationError).code).toBe('not_found');
    }

    // 新实例从 custom.json 读回（持久化生效）
    const reloaded = createKbService({ dataDir: kbDir, rewriteEnabled: false, quiet: true });
    expect(reloaded.stats().custom).toBe(again.imported - 1);
  });

  it('导入参数不合法 → invalid_import', () => {
    expect(() => svc.importCustom('', '内容')).toThrowError(KbValidationError);
    expect(() => svc.importCustom('a.txt', '   ')).toThrowError(KbValidationError);
    try {
      svc.importCustom('a.txt', '  ');
    } catch (err) {
      expect((err as KbValidationError).code).toBe('invalid_import');
    }
  });
});