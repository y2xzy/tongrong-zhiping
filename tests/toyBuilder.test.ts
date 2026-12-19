import { describe, expect, it } from 'vitest';
import { buildToyFromCatalog } from '../shared/agent/toyBuilder';
import { MOLD_CATALOG } from '../shared/cad';
import type { EvidenceRef, Toy3DInput } from '../shared/types';

function makeInput(overrides: Partial<Toy3DInput> = {}): Toy3DInput {
  return {
    sourceModule: 'standalone',
    sourceTitle: '节奏游戏',
    ageGroup: '3-4',
    targetDomains: ['sensory', 'cognition'],
    designGoal: '安静参与的触觉配对板，防误吞',
    constraints: '独立部件≥35mm，PLA低成本',
    ...overrides
  };
}

describe('玩教具确定性装配 toyBuilder', () => {
  it('8 套模具都能生成可打印 STL、工程图与成本估算', () => {
    for (const mold of MOLD_CATALOG) {
      const { output, facts, citations } = buildToyFromCatalog(
        makeInput({ preferredMoldId: mold.moldId, designGoal: mold.name })
      );
      expect(output.moldId).toBe(mold.moldId);
      expect(output.cadResult.safety.passed).toBe(true);
      expect(output.cadResult.mesh.triangleCount).toBeGreaterThan(20);
      expect(output.cadResult.stlText).toContain(`solid TongRong_${mold.moldId}`);
      expect(output.cadResult.blueprintSvg).toContain('<svg');
      expect(output.cadResult.costEstimate.materialCostYuan).toBeGreaterThan(0);
      expect(facts.length).toBe(3);
      // P1-3：目录预览是纯本地确定性装配，没有注入服务端依据时不得拿旧静态判据充当引用
      expect(citations.length).toBe(0);
      expect(output.evidence).toEqual([]);
      expect(output.evidenceStatus).toBe('noEvidence');
      expect(output.evidenceNoEvidence).toBe(true);
    }
  });

  it('注入统一依据链时，预览产物复用 EvidenceRef 协议并可溯源', () => {
    const ref: EvidenceRef = {
      knowledgeBaseVersion: 'kb-fixture#abc',
      documentId: 'D1',
      chunkId: 'D1-01',
      category: 'custom',
      sourceTitle: '园本玩教具资料',
      title: '低成本玩教具',
      source: '上传资料',
      matchedSnippet: '用大瓶盖做抓握练习，独立部件不小于 35mm。',
      confidence: 'high',
      retrievedAt: '2026-12-19T00:00:00.000Z',
      origin: 'custom',
      score: 1,
      matchedTerms: ['玩教具'],
      year: null,
      docNumber: null
    };
    const { output, citations } = buildToyFromCatalog(makeInput(), [], 200, {
      status: 'ok',
      noEvidence: false,
      knowledgeBaseVersion: ref.knowledgeBaseVersion,
      confidence: 'high',
      retrievedAt: ref.retrievedAt,
      query: '玩教具',
      refs: [ref]
    });
    expect(citations).toHaveLength(1);
    expect(citations[0]).toMatchObject({ docId: 'D1', chunkId: 'D1-01', knowledgeBaseVersion: 'kb-fixture#abc' });
    expect(output.evidenceStatus).toBe('ok');
    expect(output.evidence).toEqual([ref]);
  });

  it('小班自动放大防吞咽尺寸并加厚', () => {
    const { output } = buildToyFromCatalog(makeInput({ ageGroup: '3-4', preferredMoldId: 'shape_sorter' }));
    expect(output.recommendedParams.featureSizeMm).toBeGreaterThanOrEqual(42);
    expect(output.recommendedParams.thicknessMm).toBeGreaterThanOrEqual(9);
  });

  it('按需求自动选型而不是固定一套', () => {
    const { output } = buildToyFromCatalog(
      makeInput({ preferredMoldId: undefined, designGoal: '午餐用勺总撒饭，握不住勺子', targetDomains: ['sensory'] })
    );
    expect(output.moldId).toBe('grip_helper');
  });
});