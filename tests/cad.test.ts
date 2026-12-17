import { describe, expect, it } from 'vitest';
import { clampToSafeParams, evaluateToySafety, generateToyCAD, getDefaultMoldParams, getSizePresetParams, MOLD_CATALOG } from '../shared/cad';
import type { MoldId } from '../shared/types';

describe('Parametric 3D CAD Engine & GB 6675.2 Safety Guardrail', () => {
  const allMolds: MoldId[] = MOLD_CATALOG.map((m) => m.moldId);

  it('generates valid ASCII STL, OpenSCAD, and 2D blueprint SVG for all 8 molds', () => {
    expect(allMolds).toHaveLength(8);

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

  it('aligns the three UI presets, triangle vertices and drawing dimensions on every mold', () => {
    for (const moldId of allMolds) {
      for (const bed of [120, 160, 200]) {
        for (const preset of ['small-safe', 'standard', 'classroom-large'] as const) {
          const params = getSizePresetParams(moldId, preset, bed);
          const result = generateToyCAD(moldId, params, bed);
          expect(result.params).toEqual(params);
          expect(result.safety.passed).toBe(true);
          const vertices = result.mesh.triangles.flatMap((tri) => tri.vertices);
          const spans = [0, 1, 2].map((axis) => {
            const coordinates = vertices.map((vertex) => vertex[axis]);
            return Math.max(...coordinates) - Math.min(...coordinates);
          });
          expect(spans[0]).toBeCloseTo(params.widthMm, 6);
          expect(spans[1]).toBeCloseTo(params.depthMm, 6);
          expect(Math.max(...spans)).toBeLessThanOrEqual(bed + 1e-6);
          const { widthMm, depthMm, heightMm } = result.mesh.bounds;
          expect(widthMm).toBe(params.widthMm);
          expect(depthMm).toBe(params.depthMm);
          expect(result.blueprintSvg).toContain('总宽 W = ' + widthMm + ' mm');
          expect(result.blueprintSvg).toContain('纵深 D = ' + depthMm + ' mm');
          expect(result.blueprintSvg).toContain('总高 H = ' + heightMm + ' mm');
        }
      }
    }
  });

  it('clamps oversized input at the generation boundary without mutating saved parameters', () => {
    for (const moldId of allMolds) {
      const input = { ...getDefaultMoldParams(moldId), widthMm: 500, depthMm: 500 };
      const result = generateToyCAD(moldId, input, 160);
      expect(result.params).toMatchObject({ widthMm: 160, depthMm: 160 });
      expect(result.mesh.bounds).toMatchObject({ widthMm: 160, depthMm: 160 });
      expect(input.widthMm).toBe(500);
    }
  });

  it('blocks loose parts squeezed below 35mm by a narrow layout and restores them on repair', () => {
    const request = { ...getDefaultMoldParams('shape_sorter'), widthMm: 90, depthMm: 55 };
    const result = generateToyCAD('shape_sorter', request);
    expect(result.safety.passed).toBe(false);
    expect(result.safety.violations[0].currentMm).toBeLessThan(35);
    const fixed = clampToSafeParams('shape_sorter', request, 120);
    expect(generateToyCAD('shape_sorter', fixed, 120).safety.passed).toBe(true);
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
