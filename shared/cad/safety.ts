import { getPartLayout } from './generators';
import type { MoldId, SafetyCheckResult, SafetyViolation, ToyParams } from '../types';

export const MIN_SAFE_PART_MM = 35;
export const MIN_WALL_THICKNESS_MM = 2.5;
export const GB_CHOKING_CYLINDER_DIAMETER_MM = 31.7;

const MOLD_HAS_DETACHABLE_PARTS: Record<MoldId, boolean> = {
  tactile_board: false,
  emotion_wheel: false,
  adaptive_pegboard: true,
  visual_schedule: true,
  shape_sorter: true,
  grip_helper: true,
  calm_maze: false,
  turn_token_tray: true
};

export function evaluateToySafety(
  moldId: MoldId,
  params: ToyParams,
  bedSizeMm = 200
): SafetyCheckResult {
  const violations: SafetyViolation[] = [];

  if (params.thicknessMm < MIN_WALL_THICKNESS_MM) {
    violations.push({
      field: 'thicknessMm',
      label: '底板/主体壁厚',
      currentMm: params.thicknessMm,
      minMm: MIN_WALL_THICKNESS_MM,
      standardRef: 'GB 6675.2 机械强度结构参考',
      message: `壁厚 ${params.thicknessMm}mm 低于最小结构安全线 ${MIN_WALL_THICKNESS_MM}mm，跌落易断裂产生尖锐碎片。`
    });
  }

  const isDetachable = MOLD_HAS_DETACHABLE_PARTS[moldId];
  let partEnvelopeMm = params.featureSizeMm;
  if (moldId === 'adaptive_pegboard') {
    partEnvelopeMm = Math.max(getPartLayout(moldId, params).size, params.reliefHeightMm);
  } else if (moldId === 'shape_sorter' || moldId === 'turn_token_tray') {
    partEnvelopeMm = Math.min(params.featureSizeMm, getPartLayout(moldId, params).size);
  }

  if (isDetachable && partEnvelopeMm < MIN_SAFE_PART_MM) {
    violations.push({
      field: 'featureSizeMm',
      label: '独立配件/可抓握部件防吞咽尺寸',
      currentMm: partEnvelopeMm,
      minMm: MIN_SAFE_PART_MM,
      standardRef: `GB 6675.2 小零件试验器(内径 ${GB_CHOKING_CYLINDER_DIAMETER_MM}mm)`,
      message: `独立部件包络尺寸 ${partEnvelopeMm}mm 低于防吞咽安全线 ${MIN_SAFE_PART_MM}mm（高于国标 31.7mm 咽喉测试筒），存在幼儿误吞窒息风险！`
    });
  } else if (!isDetachable && params.featureSizeMm < 24) {
    violations.push({
      field: 'featureSizeMm',
      label: '交互模块最小抓握/识别宽度',
      currentMm: params.featureSizeMm,
      minMm: 24,
      standardRef: '学前幼儿手指抓握与视觉可读性规范',
      message: `功能区宽度 ${params.featureSizeMm}mm 过小，不利于动作弱幼儿抓握或卡槽稳定放置。`
    });
  }

  if (params.widthMm > bedSizeMm) {
    violations.push({
      field: 'widthMm',
      label: '教具总宽度',
      currentMm: params.widthMm,
      maxMm: bedSizeMm,
      standardRef: `学院 3D 打印平台上限 (${bedSizeMm}mm)`,
      message: `总宽 ${params.widthMm}mm 超出当前设置的打印热床上限 ${bedSizeMm}mm。`
    });
  }

  if (params.depthMm > bedSizeMm) {
    violations.push({
      field: 'depthMm',
      label: '教具总纵深',
      currentMm: params.depthMm,
      maxMm: bedSizeMm,
      standardRef: `学院 3D 打印平台上限 (${bedSizeMm}mm)`,
      message: `总纵深 ${params.depthMm}mm 超出当前设置的打印热床上限 ${bedSizeMm}mm。`
    });
  }

  const passed = violations.length === 0;
  return {
    passed,
    standardName: 'GB 6675.2 幼教防吞咽与结构安全校验',
    minPartCheckMm: MIN_SAFE_PART_MM,
    minWallMm: MIN_WALL_THICKNESS_MM,
    maxBedMm: bedSizeMm,
    violations,
    badgeText: passed
      ? `GB 6675.2 防吞咽安全校验通过（独立件 ≥${MIN_SAFE_PART_MM}mm · 壁厚 ≥${MIN_WALL_THICKNESS_MM}mm）`
      : `发现 ${violations.length} 项安全/尺寸超限，请一键修正后再导出打印`
  };
}

export function clampToBed(params: ToyParams, bedSizeMm: number): ToyParams {
  return {
    ...params,
    widthMm: Math.min(bedSizeMm, Math.max(90, params.widthMm)),
    depthMm: Math.min(bedSizeMm, Math.max(55, params.depthMm))
  };
}

export function clampToSafeParams(
  moldId: MoldId,
  params: ToyParams,
  bedSizeMm = 200
): ToyParams {
  const next = clampToBed(params, bedSizeMm);
  next.thicknessMm = Math.max(MIN_WALL_THICKNESS_MM, Math.min(20, next.thicknessMm));

  if (MOLD_HAS_DETACHABLE_PARTS[moldId]) {
    next.featureSizeMm = Math.max(MIN_SAFE_PART_MM, Math.min(75, next.featureSizeMm));
    if (moldId === 'adaptive_pegboard') {
      next.reliefHeightMm = Math.max(MIN_SAFE_PART_MM, Math.min(70, next.reliefHeightMm));
    }
  } else {
    next.featureSizeMm = Math.max(28, Math.min(80, next.featureSizeMm));
  }

  if ((moldId === 'shape_sorter' || moldId === 'turn_token_tray') && getPartLayout(moldId, next).size < MIN_SAFE_PART_MM) {
    // Two columns of two loose parts, with 3 mm spacing and a 40 mm base.
    next.widthMm = Math.min(bedSizeMm, Math.max(116, next.widthMm));
    next.depthMm = Math.min(bedSizeMm, Math.max(73, next.depthMm));
  }
  return next;
}
