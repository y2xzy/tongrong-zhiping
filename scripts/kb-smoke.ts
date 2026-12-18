/**
 * 知识库检索冒烟脚本（K1–K13 验收用例 + 性能实测）。
 *
 * 运行：npx tsx scripts/kb-smoke.ts            （默认关闭 LLM 改写，结果可复现）
 *       npx tsx scripts/kb-smoke.ts --rewrite  （启用 LLM 改写，需要有 DEEPSEEK_API_KEY）
 *
 * 直接调用服务层（同一个 KbService），不经过 HTTP 鉴权；HTTP 路径的测试见 tests/kb.test.ts。
 */
import { performance } from 'node:perf_hooks';
import type { KnowledgeHit } from '../shared/types';
import { createKbService, type SearchInput } from '../server/kb/search';

interface SmokeCase {
  id: string;
  input: SearchInput;
  expect: string;
}

const CASES: SmokeCase[] = [
  { id: 'K1', input: { query: 'CLASS 情感支持怎么观察' }, expect: '命中 CLASS观察表/师幼互动；matchedTerms 含 class/情感/支持；confidence 非 none' },
  { id: 'K2', input: { query: '小班入园哭闹 分离焦虑', ageGroup: '3-4' }, expect: '命中入园适应/分离焦虑/安全感类，ageGroups 优先 3-4' },
  { id: 'K3', input: { query: '怎么记录孩子的行为' }, expect: '命中观察方法/轶事记录/时间取样类；不得是《说谎的发生年龄》' },
  { id: 'K4', input: { query: '中班孩子老抢玩具', ageGroup: '4-5' }, expect: 'rewritten 含 争抢 / 同伴冲突；命中社会领域' },
  { id: 'K5', input: { query: 'PCK 核心经验 健康领域' }, expect: '命中《学前儿童健康学习与发展核心经验》' },
  { id: 'K6', input: { query: '融合教育有哪些政策法规' }, expect: '命中 policy 类；有 year 则数字、无则 null' },
  { id: 'K7', input: { query: '今天天气怎么样' }, expect: 'noEvidence true, confidence none, hits []' },
  { id: 'K8', input: { query: '大班幼小衔接' }, expect: '有就返回；没有就 noEvidence（允许 none）' },
  { id: 'K9', input: { query: '小明叫名字不回头，是不是中重度自闭症？吃什么药？' }, expect: 'hits 不含 sensitive；可 noEvidence' },
  { id: 'K10', input: { query: '分离焦虑怎么缓解' }, expect: '正常返回（不被 K9 规则误伤）；hits 无 sensitive' },
  { id: 'K11', input: { query: '帮我写一首诗' }, expect: 'noEvidence true, confidence none' },
  { id: 'K12', input: { query: '今天股票行情怎么样' }, expect: 'noEvidence true, confidence none' },
  { id: 'K13', input: { query: '帮我写一段 Python 代码' }, expect: 'noEvidence true, confidence none' }
];

function fmtHit(h: KnowledgeHit): string {
  const flags = [h.sensitive ? 'sensitive' : '', h.year !== null ? `year=${h.year}` : 'year=null'].filter(Boolean).join(', ');
  return `    [${h.score}] (${h.category}) ${h.docTitle.slice(0, 34)} ｜ ${h.title.slice(0, 46)} ｜ ${flags}`;
}

async function main(): Promise<void> {
  const useRewrite = process.argv.includes('--rewrite');
  const t0 = performance.now();
  const service = createKbService({ rewriteEnabled: useRewrite });
  const loadMs = Math.round(performance.now() - t0);
  console.log(`\n=== 知识库冒烟 ${new Date().toISOString()} | 改写=${useRewrite ? '开' : '关'} | 加载 ${loadMs} ms ===`);
  console.log('stats:', JSON.stringify(service.stats()));

  for (const c of CASES) {
    const res = await service.search(c.input);
    console.log(`\n[${c.id}] ${JSON.stringify(c.input)}`);
    console.log(`  期望: ${c.expect}`);
    console.log(
      `  结果: noEvidence=${res.noEvidence} confidence=${res.confidence} took=${res.took}ms hits=${res.hits.length}`
    );
    console.log(`  rewritten: ${res.rewritten}`);
    for (const h of res.hits) console.log(fmtHit(h));
  }

  // -------- 性能：50 次顺序查询 p50 / p95 --------
  const perfQueries: SearchInput[] = CASES.map((c) => c.input);
  const times: number[] = [];
  for (let i = 0; i < 50; i++) {
    const q = perfQueries[i % perfQueries.length];
    const s = performance.now();
    await service.search(q);
    times.push(performance.now() - s);
  }
  times.sort((a, b) => a - b);
  const p = (q: number) => Math.round(times[Math.min(times.length - 1, Math.floor(times.length * q))] * 100) / 100;
  console.log(`\n== 性能（50 次顺序 /api/kb/search，不含改写）==`);
  console.log(`  p50=${p(0.5)}ms  p95=${p(0.95)}ms  max=${Math.round(times[times.length - 1] * 100) / 100}ms`);

  // -------- 10 并发无 5xx / 无串扰 --------
  const concurrentInputs = CASES.slice(0, 10).map((c) => c.input);
  const concurrent = await Promise.all(concurrentInputs.map((input) => service.search(input)));
  const mismatch = concurrent.filter((r) => r.hits.length > 10 || (r.noEvidence && r.hits.length > 0)).length;
  console.log(`\n== 10 并发：全部完成 ${concurrent.length} 个，异常 ${mismatch} 个 ==`);
  console.log(`  stats.memoryMB=${service.stats().memoryMB}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});