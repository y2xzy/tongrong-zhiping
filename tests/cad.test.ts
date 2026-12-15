import { describe, expect, it } from 'vitest';
import { clampToSafeParams, evaluateToySafety, generateToyCAD, getDefaultMoldParams, MOLD_CATALOG } from '../shared/cad';
import type { MoldId } from '../shared/types';

describe('Parametric 3D CAD Engine & GB 6675.2 Safety Guardrail', () => {
  const allMolds: MoldId[] = MOLD_CATALOG.map((m) => m.moldId);

  it('generates valid ASCII STL, OpenSCAD, and 2D blueprint SVG for all 5 molds', () => {
    expect(allMolds).toHaveLength(5);

    for (const moldId of allMolds) {
      const params = getDefaultMoldParams(moldId);
      const res = generateToyCAD(moldId, params, 200);

      expect(res.safety.passed).toBe(true);
      expect(res.mesh.triangleCount).toBeGreaterThan(20);
      expect(res.stlText.startsWith(`solid TongRong_${moldId}`)).toBe(true);
      expect(res.stlText.trim().endsWith(`endsolid TongRong_${moldId}`)).toBe(true);
      expect(res.stlText).not.toContain('NaN');
      expect(res.blueprintSvg).toContain('<svg');
      expect(res.blueprintSvg).toContain('总宽 W');
      expect(res.scadText).toContain(`inclusive_toy_${moldId}`);
      expect(res.costEstimate.materialCostYuan).toBeGreaterThanOrEqual(2.5);
      expect(res.costEstimate.materialCostYuan).toBeLessThanOrEqual(15);
    }
  });

  it('blocks undersized detachable parts (<35mm) and thin walls (<2.5mm), and clamps back to safe values', () => {
    const unsafeParams = {
      ...getDefaultMoldParams('adaptive_pegboard'),
      featureSizeMm: 22,
      reliefHeightMm: 24,
      thicknessMm: 1.5
    };

    const check = evaluateToySafety('adaptive_pegboard', unsafeParams, 200);
    expect(check.passed).toBe(false);
    expect(check.violations.length).toBeGreaterThanOrEqual(2);
    expect(check.violations.some((v) => v.standardRef.includes('GB 6675.2'))).toBe(true);

    const fixed = clampToSafeParams('adaptive_pegboard', unsafeParams, 200);
    expect(fixed.featureSizeMm).toBeGreaterThanOrEqual(35);
    expect(fixed.thicknessMm).toBeGreaterThanOrEqual(2.5);
    expect(evaluateToySafety('adaptive_pegboard', fixed, 200).passed).toBe(true);
  });
});
