import toysData from '../data/toys_3d.json';
import type { CADGenerationResult, CostEstimate, MoldId, ToyParams } from '../types';
import { generateBlueprintSVG, generateOpenSCAD, meshToAsciiSTL } from './exporters';
import { generateMeshData } from './generators';
import { clampToBed, clampToSafeParams, evaluateToySafety } from './safety';

export interface MoldCatalogItem {
  moldId: MoldId;
  name: string;
  tagline: string;
  targetDomains: string[];
  suitableAges: string[];
  educationalValue: string;
  inclusivePlaySteps: string[];
  ruralAdaptationTips: string;
  defaultParams: ToyParams;
}

export const MOLD_CATALOG = toysData.molds as MoldCatalogItem[];

export function getDefaultMoldParams(moldId: MoldId): ToyParams {
  const found = MOLD_CATALOG.find((m) => m.moldId === moldId) ?? MOLD_CATALOG[0];
  return { ...found.defaultParams };
}

export type SizePreset = 'small-safe' | 'standard' | 'classroom-large';

export function getSizePresetParams(moldId: MoldId, preset: SizePreset, bedSizeMm = 200): ToyParams {
  const base = getDefaultMoldParams(moldId);
  if (preset === 'small-safe') {
    base.widthMm = Math.round(base.widthMm * 1.12);
    base.depthMm = Math.round(base.depthMm * 1.1);
    base.featureSizeMm = Math.max(44, base.featureSizeMm + 6);
    base.thicknessMm = Math.max(9, base.thicknessMm + 2);
  } else if (preset === 'classroom-large') {
    base.widthMm = Math.round(base.widthMm * 1.22);
    base.depthMm = Math.round(base.depthMm * 1.18);
    base.featureSizeMm = Math.max(42, base.featureSizeMm + 4);
  }
  return clampToBed(base, bedSizeMm);
}

export function estimatePrintCost(volumeCm3: number): CostEstimate {
  // Effective infill + perimeters factor (~0.38 of solid envelope) * PLA density 1.24 g/cm3
  const weightGrams = Math.max(18, Math.min(220, Math.round(volumeCm3 * 0.38 * 1.24)));
  // PLA filament ~ 55 RMB / 1000g -> ~0.055 RMB/g + electricity margin
  const materialCostYuan = Number(Math.max(2.5, Math.min(15.0, weightGrams * 0.065)).toFixed(1));
  const printTimeHours = Number(Math.max(0.8, Math.min(5.5, weightGrams / 36)).toFixed(1));

  return {
    material: '环保 PLA（食品/皮肤接触友好级，无异味）',
    weightGrams,
    materialCostYuan,
    printTimeHours,
    sliceSettings: {
      layerHeightMm: 0.2,
      infillPercent: 18,
      supports: '无需复杂支撑（底面平整直接打印）',
      nozzleTempC: 205,
      bedTempC: 60
    }
  };
}

export function generateToyCAD(
  moldId: MoldId,
  requestedParams: ToyParams,
  bedSizeMm = 200
): CADGenerationResult {
  // 先在“热床限幅后的请求参数”上做安全判定（完整暴露不合格输入），
  // 再把同一份 clampToSafeParams 结果同时交给网格、SCAD 和工程图，保证三者参数完全一致。
  const checkedParams = clampToBed(requestedParams, bedSizeMm);
  const params = clampToSafeParams(moldId, requestedParams, bedSizeMm);
  const safety = evaluateToySafety(moldId, checkedParams, bedSizeMm);
  const mesh = generateMeshData(moldId, params);
  const stlText = meshToAsciiSTL(`TongRong_${moldId}`, mesh.triangles);
  const scadText = generateOpenSCAD(moldId, params);
  const blueprintSvg = generateBlueprintSVG(moldId, params, mesh, safety);
  const costEstimate = estimatePrintCost(mesh.estimatedVolumeCm3);

  return {
    moldId,
    params,
    mesh,
    stlText,
    scadText,
    blueprintSvg,
    safety,
    costEstimate
  };
}

export { clampToSafeParams, evaluateToySafety };
