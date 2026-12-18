import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { searchKnowledge } from '../server/assistant/tools/searchKnowledge';
import { queryArchive } from '../server/assistant/tools/queryArchive';
import { saveArchive } from '../server/assistant/tools/saveArchive';
import { savePlan } from '../server/assistant/tools/savePlan';
import { exportDoc, exportFilePath } from '../server/assistant/tools/exportDoc';
import { assistantTools, CONFIRM_REQUIRED_TOOLS } from '../server/assistant/tools';
import type { AssistantToolContext } from '../server/assistant/tools/shared';
import { upsertRecord, getWorkspace } from '../server/workspace/store';
import type { KbSearchResponse } from '../shared/types';
import { removeDirSafely, restoreEnv, snapshotEnv } from './helpers/testEnv';

let dataDir = '';
const envSnapshot = snapshotEnv();

function ctx(userId: string, over: Partial<AssistantToolContext> = {}): AssistantToolContext {
  const controller = new AbortController();
  return {
    userId,
    runId: 'run_test1',
    stepId: 's1',
    signal: controller.signal,
    llmConfig: {
      mode: 'online',
      apiKey: 'k',
      baseUrl: 'https://example/v1',
      model: 'm',
      temperature: 0.3,
      timeoutMs: 5000,
      maxTokens: 100,
      configVersion: 0,
      printerBedMm: 200
    } as never,
    onStageEvent: () => undefined,
    onModelCall: () => undefined,
    ...over
  };
}

function kbResponse(over: Partial<KbSearchResponse>): KbSearchResponse {
  return {
    query: '建构区',
    hits: [],
    noEvidence: true,
    confidence: 'none',
    stats: { totalDocs: 100, totalChunks: 500, matchedChunks: 0, topScore: 0, elapsedMs: 1 },
    ...over
  } as KbSearchResponse;
}

describe('searchKnowledge 工具（只走 ctx.kbSearch 注入的服务端检索）', () => {
  it('命中：返回标题、分类、来源、年份、文号和摘要，citation 不超过 topK', async () => {
    const calls: unknown[] = [];
    const result = await searchKnowledge(
      { query: '建构区 同伴交往', category: 'guidance', topK: 99 },
      ctx('u-a', {
        kbSearch: async (input) => {
          calls.push(input);
          return {
            ok: true,
            data: kbResponse({
              noEvidence: false,
              confidence: 'high',
              hits: [
                {
                  id: 'c1',
                  docId: 'd1',
                  chunkId: 'c1',
                  title: '3-6岁儿童学习与发展指南',
                  docTitle: '指南',
                  category: 'policy',
                  source: '教育部',
                  year: 2012,
                  docNumber: '教基二〔2012〕4号',
                  content: '社会领域：愿意与人交往，能与同伴友好相处。',
                  score: 0.9,
                  tags: []
                },
                {
                  id: 'c2',
                  docId: 'd2',
                  chunkId: 'c2',
                  title: '幼儿园保育教育质量评估指南',
                  docTitle: '评估指南',
                  category: 'policy',
                  source: '教育部',
                  year: 2022,
                  docNumber: null,
                  content: '重视幼儿在活动中的主动学习。',
                  score: 0.8,
                  tags: []
                }
              ]
            } as never)
          };
        }
      })
    );
    // 非法分类被丢弃、topK 夹到 5
    expect(calls[0]).toMatchObject({ query: '建构区 同伴交往', topK: 5 });
    expect((calls[0] as { category?: string }).category).toBeUndefined();
    expect(result.ok).toBe(true);
    const data = result.data as Record<string, any>;
    expect(data.noEvidence).toBe(false);
    expect(data.citations).toHaveLength(2);
    expect(data.citations[0]).toMatchObject({
      id: 'c1',
      title: '3-6岁儿童学习与发展指南',
      categoryLabel: '政策法规',
      source: '教育部',
      year: 2012,
      docNumber: '教基二〔2012〕4号'
    });
    expect(data.citations[0].snippet).toContain('愿意与人交往');
    expect(data.summary).toContain('2 条依据');
  });

  it('无依据：返回 noEvidence 并明确说知识库没有直接依据、不编造（不返回 citations）', async () => {
    const result = await searchKnowledge(
      { query: '怎么让孩子三天学会写字' },
      ctx('u-a', { kbSearch: async () => ({ ok: true, data: kbResponse({}) }) })
    );
    expect(result.ok).toBe(true);
    const data = result.data as Record<string, any>;
    expect(data.noEvidence).toBe(true);
    expect(data.citations).toEqual([]);
    expect(data.summary).toContain('没有找到');
    expect(data.summary).toContain('不敢乱编');
  });

  it('知识库不可用（503 / 超时 / 抛错 / 未登录）→ KB_UNAVAILABLE，执行器会标记 skipped', async () => {
    const cases: Array<AssistantToolContext['kbSearch']> = [
      undefined,
      async () => ({ ok: false, reason: 'unavailable', status: 503 }),
      async () => ({ ok: false, reason: 'unauthorized', status: 401 }),
      async () => {
        throw new Error('timeout');
      }
    ];
    for (const kbSearch of cases) {
      const result = await searchKnowledge({ query: '建构区' }, ctx('u-a', kbSearch ? { kbSearch } : {}));
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe('KB_UNAVAILABLE');
      expect(result.error?.message).toContain('先跳过');
    }
  });

  it('缺少 query → NEEDS_INPUT（missingFields: query），不调用 kbSearch', async () => {
    let called = 0;
    const result = await searchKnowledge(
      { query: '   ' },
      ctx('u-a', {
        kbSearch: async () => {
          called += 1;
          return { ok: true, data: kbResponse({}) };
        }
      })
    );
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('NEEDS_INPUT');
    expect(result.error?.missingFields).toEqual(['query']);
    expect(called).toBe(0);
  });
});

describe('助手工具注册表与确认闸门范围', () => {
  it('注册 8 个工具；只有 saveArchive / savePlan / exportDoc 需要教师确认', () => {
    expect(Object.keys(assistantTools).sort()).toEqual([
      'analyzeObservation',
      'exportDoc',
      'generateToy',
      'optimizeLesson',
      'queryArchive',
      'saveArchive',
      'savePlan',
      'searchKnowledge'
    ]);
    expect([...CONFIRM_REQUIRED_TOOLS].sort()).toEqual(['exportDoc', 'saveArchive', 'savePlan']);
  });
});

describe('档案 / 方案 / 导出工具（账号隔离与幂等）', () => {
  beforeAll(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-tools-'));
    process.env.TRZP_DATA_DIR = dataDir;
  });
  afterAll(() => {
    restoreEnv(envSnapshot);
    removeDirSafely(dataDir);
  });

  it('queryArchive 只读当前账号自己的档案，A 的档案 B 看不到', async () => {
    upsertRecord('u-a', 'archives', {
      id: 'arch-a1',
      childAlias: '林林',
      dateLabel: '2026-12-19',
      summary: 'A 账号的档案'
    });
    const own = await queryArchive({}, ctx('u-a'));
    expect(own.ok).toBe(true);
    expect((own.data as any).count).toBe(1);
    const other = await queryArchive({}, ctx('u-b'));
    expect(other.ok).toBe(true);
    expect((other.data as any).count).toBe(0);
    expect(JSON.stringify(other.data)).not.toContain('A 账号的档案');
  });

  it('saveArchive：缺字段 → NEEDS_INPUT；完整时写入当前账号；同 run+step 重复执行不重复写', async () => {
    const missing = await saveArchive(
      { childAlias: '乐乐', ageGroup: '4-5', playZone: '建构区', summary: '' },
      ctx('u-c', { runId: 'run_save1', stepId: 's1' })
    );
    expect(missing.ok).toBe(false);
    expect(missing.error?.code).toBe('NEEDS_INPUT');
    expect(missing.error?.missingFields).toEqual(['summary']);

    const ok = await saveArchive(
      { childAlias: '乐乐', ageGroup: '4-5', playZone: '建构区', summary: '乐乐今天主动邀请同伴一起搭桥。' },
      ctx('u-c', { runId: 'run_save1', stepId: 's1' })
    );
    expect(ok.ok).toBe(true);
    const first = ok.data as any;
    expect(first.created).toBe(true);
    const again = await saveArchive(
      { childAlias: '乐乐', ageGroup: '4-5', playZone: '建构区', summary: '乐乐今天主动邀请同伴一起搭桥。' },
      ctx('u-c', { runId: 'run_save1', stepId: 's1' })
    );
    expect((again.data as any).created).toBe(false);
    expect((again.data as any).archiveId).toBe(first.archiveId);
    expect(getWorkspace('u-c').archives).toHaveLength(1);
    expect(getWorkspace('u-a').archives).toHaveLength(1);
  });

  it('savePlan：缺标题/摘要 → NEEDS_INPUT；写入后只属于当前账号且同 step 幂等', async () => {
    const missing = await savePlan({ title: '', summary: '摘要内容足够长' }, ctx('u-c', { runId: 'r', stepId: 'p' }));
    expect(missing.error?.code).toBe('NEEDS_INPUT');
    expect(missing.error?.missingFields).toEqual(['title']);

    const ok1 = await savePlan({ title: '建构区一周方案', summary: '围绕合作搭建设计的三次活动方案。' }, ctx('u-c', { runId: 'r', stepId: 'p' }));
    const ok2 = await savePlan({ title: '建构区一周方案', summary: '围绕合作搭建设计的三次活动方案。' }, ctx('u-c', { runId: 'r', stepId: 'p' }));
    expect(ok1.ok && ok2.ok).toBe(true);
    expect((ok2.data as any).created).toBe(false);
    expect(getWorkspace('u-c').savedPlans).toHaveLength(1);
    expect(getWorkspace('u-d').savedPlans).toHaveLength(0);
  });

  it('exportDoc：缺正文 → NEEDS_INPUT；正常生成文件且可幂等重写；非法 exportId 拒绝（防路径穿越）', async () => {
    const missing = await exportDoc({ title: '观察小结', content: '太短' }, ctx('u-c', { runId: 'r', stepId: 'e' }));
    expect(missing.error?.code).toBe('NEEDS_INPUT');
    expect(missing.error?.missingFields).toEqual(['content']);

    const ok = await exportDoc(
      { title: '乐乐观察小结', content: '这是一段足够长的导出正文，用来验证文档导出功能。' },
      ctx('u-c', { runId: 'r', stepId: 'e' })
    );
    expect(ok.ok).toBe(true);
    const data = ok.data as any;
    expect(data.downloadUrl).toMatch(/^\/api\/assistant\/exports\/exp_[0-9a-f]{12}\?format=md$/);
    expect(data.fileName).toBe('乐乐观察小结.md');
    const file = exportFilePath('u-c', data.exportId, 'md');
    expect(fs.existsSync(file)).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toContain('乐乐观察小结');
    // 账号目录隔离：A 与 C 的导出路径不同
    expect(exportFilePath('u-a', data.exportId, 'md')).not.toBe(file);
    expect(() => exportFilePath('u-c', '../evil', 'md')).toThrow();
    expect(() => exportFilePath('u-c', 'exp_0123456789ab', 'exe')).toThrow();
    // 相同 step 再次执行仍只有两份文件且路径一致
    const ok2 = await exportDoc(
      { title: '乐乐观察小结', content: '这是一段足够长的导出正文，用来验证文档导出功能。' },
      ctx('u-c', { runId: 'r', stepId: 'e' })
    );
    expect((ok2.data as any).exportId).toBe(data.exportId);
  });
});