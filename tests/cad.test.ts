import { describe, expect, it } from 'vitest';
import { clampToSafeParams, evaluateToySafety, generateToyCAD, getDefaultMoldParams, getSizePresetParams, MOLD_CATALOG } from '../shared/cad';
import { getAdaptivePegSpec, getPartLayout } from '../shared/cad/generators';
import type { MeshData, MoldId, ToyParams } from '../shared/types';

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

  it('measures every independent loose part from mesh triangles across 8 molds × 3 presets × 3 beds (min planar span >= 35mm)', () => {
    const layoutMolds = new Set<MoldId>(['adaptive_pegboard', 'shape_sorter', 'turn_token_tray']);
    let measuredParts = 0;

    for (const moldId of allMolds) {
      for (const bed of [120, 160, 200]) {
        for (const preset of ['small-safe', 'standard', 'classroom-large'] as const) {
          const params = getSizePresetParams(moldId, preset, bed);
          const result = generateToyCAD(moldId, params, bed);
          expect(result.safety.passed).toBe(true);

          if (!layoutMolds.has(moldId)) continue;
          const layout = getPartLayout(moldId as 'adaptive_pegboard' | 'shape_sorter' | 'turn_token_tray', result.params);
          expect(layout.size).toBeGreaterThanOrEqual(35 - 1e-6);

          for (let i = 0; i < layout.count; i++) {
            const center = layout.position(i);
            const half = layout.size / 2 + 0.25;
            const pieceVertices = result.mesh.triangles
              .filter((tri) =>
                tri.vertices.every(
                  ([x, y]) => Math.abs(x - center.x) <= half && Math.abs(y - center.y) <= half
                )
              )
              .flatMap((tri) => tri.vertices);
            expect(pieceVertices.length).toBeGreaterThan(6);
            const xs = pieceVertices.map((v) => v[0]);
            const ys = pieceVertices.map((v) => v[1]);
            const spanX = Math.max(...xs) - Math.min(...xs);
            const spanY = Math.max(...ys) - Math.min(...ys);
            expect(Math.min(spanX, spanY)).toBeGreaterThanOrEqual(35 - 1e-6);
            measuredParts += 1;
          }
        }
      }
    }
    expect(measuredParts).toBeGreaterThan(0);
  });

  it('passes adaptive pegboard by real grip-knob diameter and rejects unsatisfiable featureSizeMm', () => {
    const defaults = getDefaultMoldParams('adaptive_pegboard');
    const result = generateToyCAD('adaptive_pegboard', defaults, 200);
    expect(result.safety.passed).toBe(true);
    const spec = getAdaptivePegSpec(result.params);
    expect(spec.pegRadius * 2).toBeGreaterThanOrEqual(35 - 1e-6);

    // 直接从网格量握钮外包尺寸
    const center = spec.layout.position(0);
    const knobVertices = result.mesh.triangles
      .filter((tri) =>
        tri.vertices.every(
          ([x, y, z]) =>
            Math.abs(x - center.x) <= spec.pegRadius + 0.25 &&
            Math.abs(y - center.y) <= spec.pegRadius + 0.25 &&
            z >= spec.shaftHeight - 1e-4
        )
      )
      .flatMap((tri) => tri.vertices);
    const knobXs = knobVertices.map((v) => v[0]);
    const knobYs = knobVertices.map((v) => v[1]);
    expect(Math.min(Math.max(...knobXs) - Math.min(...knobXs), Math.max(...knobYs) - Math.min(...knobYs))).toBeGreaterThanOrEqual(35 - 1e-6);

    expect(evaluateToySafety('adaptive_pegboard', { ...defaults, featureSizeMm: 22 }, 200).passed).toBe(false);
    expect(evaluateToySafety('adaptive_pegboard', { ...defaults, featureSizeMm: 100 }, 200).passed).toBe(false);
  });

  it('builds adaptive peg sockets as real through-holes with inner diameter larger than peg shaft diameter', () => {
    const result = generateToyCAD('adaptive_pegboard', getDefaultMoldParams('adaptive_pegboard'), 200);
    const spec = getAdaptivePegSpec(result.params);
    const socketCenter = spec.sockets[0];
    const vertices = result.mesh.triangles.flatMap((tri) => tri.vertices);
    const socketRadii = vertices
      .filter(
        ([x, y]) =>
          Math.hypot(x - socketCenter.x, y - socketCenter.y) <= spec.socketOuterRadius + 0.25
      )
      .map(([x, y]) => Math.hypot(x - socketCenter.x, y - socketCenter.y))
      .filter((r) => r > 1e-4);
    expect(socketRadii.length).toBeGreaterThan(0);
    const meshInnerRadius = Math.min(...socketRadii);
    expect(meshInnerRadius).toBeCloseTo(spec.socketInnerRadius, 5);
    expect(meshInnerRadius * 2).toBeGreaterThan(spec.shaftRadius * 2);
    expect(spec.socketInnerRadius * 2).toBeCloseTo(spec.shaftRadius * 2 + result.params.clearanceMm, 6);

    // 插座中心从顶到底都不应被实体面封死
    const blocking = result.mesh.triangles.filter((tri) => {
      const cx = (tri.vertices[0][0] + tri.vertices[1][0] + tri.vertices[2][0]) / 3;
      const cy = (tri.vertices[0][1] + tri.vertices[1][1] + tri.vertices[2][1]) / 3;
      return Math.hypot(cx - socketCenter.x, cy - socketCenter.y) < spec.socketInnerRadius * 0.5;
    });
    expect(blocking).toHaveLength(0);
  });

  it('keeps SCAD peg grip diameter, peg height and base dimensions identical to mesh parameters', () => {
    for (const bed of [120, 160, 200]) {
      for (const preset of ['small-safe', 'standard', 'classroom-large'] as const) {
        const params = getSizePresetParams('adaptive_pegboard', preset, bed);
        const result = generateToyCAD('adaptive_pegboard', params, bed);
        const spec = getAdaptivePegSpec(result.params);
        const gripFromScad = result.scadText.match(/peg_grip_diameter_mm\s*=\s*([0-9.]+)/)?.[1];
        const heightFromScad = result.scadText.match(/peg_height_mm\s*=\s*([0-9.]+)/)?.[1];
        const widthFromScad = result.scadText.match(/width_mm\s*=\s*([0-9.]+)/)?.[1];
        expect(Number(gripFromScad)).toBeCloseTo(spec.pegRadius * 2, 4);
        expect(Number(heightFromScad)).toBeCloseTo(spec.pegHeight, 4);
        expect(Number(widthFromScad)).toBeCloseTo(result.params.widthMm, 4);
        expect(spec.pegRadius * 2).toBeCloseTo(getPartLayout('adaptive_pegboard', result.params).size, 6);
        expect(result.mesh.bounds.heightMm).toBeCloseTo(spec.pegHeight, 1);
      }
    }
  });
});
