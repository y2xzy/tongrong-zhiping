import { describe, expect, it } from 'vitest';
import { buildToyFromCatalog } from '../shared/agent/toyBuilder';
import { MOLD_CATALOG } from '../shared/cad';
import type { Toy3DInput } from '../shared/types';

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
      expect(citations.length).toBeLessThanOrEqual(4);
      expect(citations.length).toBeGreaterThan(0);
      expect('modeUsed' in output).toBe(false);
    }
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