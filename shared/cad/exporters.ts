import type { MeshData, MoldId, SafetyCheckResult, ToyParams, Triangle } from '../types';
import { getAdaptivePegSpec, getPartLayout } from './generators';
import { clampToSafeParams } from './safety';

export function meshToAsciiSTL(solidName: string, triangles: Triangle[]): string {
  const safeName = solidName.replace(/[^a-zA-Z0-9_-]/g, '_');
  const lines: string[] = [`solid ${safeName}`];

  for (const tri of triangles) {
    const [nx, ny, nz] = tri.normal;
    lines.push(`  facet normal ${nx.toFixed(5)} ${ny.toFixed(5)} ${nz.toFixed(5)}`);
    lines.push('    outer loop');
    for (const [x, y, z] of tri.vertices) {
      lines.push(`      vertex ${x.toFixed(3)} ${y.toFixed(3)} ${z.toFixed(3)}`);
    }
    lines.push('    endloop');
    lines.push('  endfacet');
  }

  lines.push(`endsolid ${safeName}`);
  return lines.join('\n');
}

function scadNum(value: number): string {
  return String(Number(value.toFixed(4)));
}

export function generateOpenSCAD(moldId: MoldId, inputParams: ToyParams): string {
  // 与网格生成使用同一份安全钳位结果，避免 SCAD 图纸与 STL 尺寸不一致。
  const p = clampToSafeParams(moldId, inputParams);
  const W = p.widthMm;
  const D = p.depthMm;
  const T = p.thicknessMm;
  const R = p.reliefHeightMm;
  const N = p.featureCount;
  const F = p.featureSizeMm;
  const C = p.clearanceMm;

  const common = `// 童融智评 — 参数化幼教融合玩教具 OpenSCAD 源码
// 模具类型: ${moldId}
// 入口模块名: inclusive_toy_${moldId}()
// 单位: 毫米 (mm) | 遵循 GB 6675.2 防吞咽安全底线 (独立部件 >= 35mm)

width_mm = ${scadNum(W)};
depth_mm = ${scadNum(D)};
thickness_mm = ${scadNum(T)};
feature_count = ${scadNum(N)};
feature_size_mm = ${scadNum(F)};
relief_height_mm = ${scadNum(R)};
clearance_mm = ${scadNum(C)};
${p.textureStyle ? `texture_style = "${p.textureStyle}";` : `// texture_style 未设置`}
${p.slotAngleDeg ? `slot_angle_deg = ${scadNum(p.slotAngleDeg)};` : `// slot_angle_deg 未设置`}
`;

  if (moldId === 'adaptive_pegboard') {
    const spec = getAdaptivePegSpec(p);
    const positions = Array.from({ length: spec.pegCount }, (_, i) => spec.layout.position(i));
    const pegPositions = positions.map((pos) => `[${scadNum(pos.x)}, ${scadNum(pos.y)}]`).join(', ');
    const socketPositions = spec.sockets
      .map((socket) => `[${scadNum(socket.x)}, ${scadNum(socket.y)}]`)
      .join(', ');
    const shaftDiameter = spec.shaftRadius * 2;
    const innerDiameter = spec.socketInnerRadius * 2;
    const outerDiameter = spec.socketOuterRadius * 2;
    const cellWidth = spec.cellWidth;
    const cellDepth = spec.cellDepth;
    return `${common}
// 插柱盘专用参数（与三角网格逐项同源）
board_width_mm = ${scadNum(spec.boardWidth)};
board_x_mm = ${scadNum(spec.boardX)};
peg_count = ${spec.pegCount};
peg_grip_diameter_mm = ${scadNum(spec.pegRadius * 2)};
peg_radius_mm = ${scadNum(spec.pegRadius)};
peg_height_mm = ${scadNum(spec.pegHeight)};
peg_shaft_diameter_mm = ${scadNum(shaftDiameter)};
peg_shaft_radius_mm = ${scadNum(spec.shaftRadius)};
peg_shaft_height_mm = ${scadNum(spec.shaftHeight)};
peg_knob_height_mm = ${scadNum(spec.knobHeight)};
socket_inner_diameter_mm = ${scadNum(innerDiameter)};
socket_inner_radius_mm = ${scadNum(spec.socketInnerRadius)};
socket_outer_diameter_mm = ${scadNum(outerDiameter)};
socket_outer_radius_mm = ${scadNum(spec.socketOuterRadius)};
socket_collar_height_mm = ${scadNum(spec.collarHeight)};
socket_cols = ${spec.cols};
socket_rows = ${spec.rows};
socket_cell_width_mm = ${scadNum(cellWidth)};
socket_cell_depth_mm = ${scadNum(cellDepth)};
peg_positions = [${pegPositions}];
socket_positions = [${socketPositions}];

module inclusive_toy_adaptive_pegboard() {
  // 带真实通孔的底板
  translate([board_x_mm - board_width_mm / 2, -depth_mm / 2, 0])
    difference() {
      cube([board_width_mm, depth_mm, thickness_mm]);
      for (pos = socket_positions)
        translate([pos[0] - (board_x_mm - board_width_mm / 2), pos[1] + depth_mm / 2, -0.1])
          cylinder(h = thickness_mm + 0.2, d = socket_inner_diameter_mm, $fn = 32);
    }
  // 中空插座：外圆柱面 + 内圆柱面 + 顶面圆环；内径 = 插柱轴径 + clearance_mm
  for (pos = socket_positions)
    translate([pos[0], pos[1], 0])
      difference() {
        cylinder(h = thickness_mm + socket_collar_height_mm, d = socket_outer_diameter_mm, $fn = 32);
        translate([0, 0, -0.1])
          cylinder(h = thickness_mm + socket_collar_height_mm + 0.2, d = socket_inner_diameter_mm, $fn = 32);
      }
  // 独立大握柄插柱（轴径与柱高同网格）
  for (pos = peg_positions) {
    translate([pos[0], pos[1], 0])
      cylinder(h = peg_shaft_height_mm, d = peg_shaft_diameter_mm, $fn = 32);
    translate([pos[0], pos[1], peg_shaft_height_mm])
      cylinder(h = peg_knob_height_mm, d = peg_grip_diameter_mm, $fn = 32);
  }
}

inclusive_toy_adaptive_pegboard();
`;
  }

  if (moldId === 'shape_sorter') {
    const layout = getPartLayout('shape_sorter', p);
    const pieceH = Math.max(12, R);
    const stepX = (layout.boardWidth - 20) / layout.count;
    const knobRadius = Math.min(layout.size / 2, Math.max(12, layout.size * 0.3));
    const positions = Array.from({ length: layout.count }, (_, i) => layout.position(i));
    const posText = positions.map((pos) => `[${scadNum(pos.x)}, ${scadNum(pos.y)}]`).join(', ');
    return `${common}
// 形状嵌板专用参数（与三角网格逐项同源）
board_width_mm = ${scadNum(layout.boardWidth)};
board_x_mm = ${scadNum(layout.boardX)};
piece_size_mm = ${scadNum(layout.size)};
piece_height_mm = ${scadNum(pieceH)};
piece_knob_diameter_mm = ${scadNum(knobRadius * 2)};
piece_count = ${layout.count};
piece_positions = [${posText}];

module inclusive_toy_shape_sorter() {
  translate([board_x_mm, 0, 0]) {
    translate([-board_width_mm / 2, -depth_mm / 2, 0])
      cube([board_width_mm, depth_mm, thickness_mm]);
    for (i = [0 : piece_count - 1]) {
      x_pos = -board_width_mm / 2 + 10 + (${scadNum(stepX)}) * (i + 0.5);
      translate([x_pos, depth_mm / 2 - 6, thickness_mm]) cube([${scadNum(Math.max(1, stepX - 4))}, 4, 5]);
      translate([x_pos, -depth_mm / 2 + 2, thickness_mm]) cube([${scadNum(Math.max(1, stepX - 4))}, 4, 5]);
    }
  }
  for (i = [0 : piece_count - 1]) {
    pos = piece_positions[i];
    if (i % 3 == 0)
      translate([pos[0], pos[1], 0]) cylinder(h = piece_height_mm * 0.55, d = piece_size_mm, $fn = 32);
    else if (i % 3 == 1)
      translate([pos[0] - piece_size_mm / 2, pos[1] - piece_size_mm / 2, 0]) cube([piece_size_mm, piece_size_mm, piece_height_mm * 0.55]);
    else
      translate([pos[0], pos[1], 0]) cylinder(h = piece_height_mm * 0.55, d = piece_size_mm, $fn = 6);
    translate([pos[0], pos[1], piece_height_mm * 0.55])
      cylinder(h = piece_height_mm * 0.55, d = piece_knob_diameter_mm, $fn = 32);
  }
}

inclusive_toy_shape_sorter();
`;
  }

  if (moldId === 'turn_token_tray') {
    const layout = getPartLayout('turn_token_tray', p);
    const tokenH = Math.max(12, R);
    const pitch = (D - 16) / layout.count;
    const gripRadius = Math.min(layout.size * 0.43, Math.max(13, layout.size * 0.32));
    const positions = Array.from({ length: layout.count }, (_, i) => layout.position(i));
    const posText = positions.map((pos) => `[${scadNum(pos.x)}, ${scadNum(pos.y)}]`).join(', ');
    return `${common}
// 轮流等待盘专用参数（与三角网格逐项同源）
board_width_mm = ${scadNum(layout.boardWidth)};
board_x_mm = ${scadNum(layout.boardX)};
token_size_mm = ${scadNum(layout.size)};
token_height_mm = ${scadNum(tokenH)};
token_grip_diameter_mm = ${scadNum(gripRadius * 2)};
token_count = ${layout.count};
track_pitch_mm = ${scadNum(pitch)};
token_positions = [${posText}];

module inclusive_toy_turn_token_tray() {
  translate([board_x_mm, 0, 0]) {
    translate([-board_width_mm / 2, -depth_mm / 2, 0])
      cube([board_width_mm, depth_mm, thickness_mm]);
    for (i = [0 : token_count - 1]) {
      y_pos = -((depth_mm - 16) / 2) + (${scadNum(pitch)}) * (i + 0.5);
      translate([-(board_width_mm - 18) / 2, y_pos - ${scadNum(pitch * 0.36)} - 1.75, thickness_mm])
        cube([board_width_mm - 18, 3.5, 5]);
      translate([-(board_width_mm - 18) / 2, y_pos + ${scadNum(pitch * 0.36)} - 1.75, thickness_mm])
        cube([board_width_mm - 18, 3.5, 5]);
      translate([board_width_mm / 2 - 14, y_pos - ${scadNum(pitch * 0.325)}, thickness_mm])
        cube([6, ${scadNum(pitch * 0.65)}, 6]);
    }
  }
  for (pos = token_positions) {
    translate([pos[0] - token_size_mm / 2, pos[1] - token_size_mm / 2, 0])
      cube([token_size_mm, token_size_mm, token_height_mm * 0.55]);
    translate([pos[0], pos[1], token_height_mm * 0.55])
      cylinder(h = token_height_mm * 0.45, d = token_grip_diameter_mm, $fn = 32);
  }
}

inclusive_toy_turn_token_tray();
`;
  }

  if (moldId === 'visual_schedule') {
    const plateD = D - (p.includeHangingHole !== false ? 12 : 0);
    const slots = Math.max(3, Math.min(6, Math.round(N)));
    const sliderSize = Math.max(24, Math.min(48, F));
    const knobH = Math.max(6, R);
    const rowPitch = (plateD - 14) / slots;
    const sliderDepth = Math.min(rowPitch * 0.52, sliderSize * 0.6);
    return `${common}
// 视觉日程板专用参数（与三角网格逐项同源）
plate_depth_mm = ${scadNum(plateD)};
slot_count = ${slots};
slider_size_mm = ${scadNum(sliderSize)};
slider_depth_mm = ${scadNum(sliderDepth)};
slider_height_mm = ${scadNum(knobH)};
row_pitch_mm = ${scadNum(rowPitch)};
include_hanging_hole = ${p.includeHangingHole !== false ? 'true' : 'false'};

module inclusive_toy_visual_schedule() {
  translate([-width_mm / 2, -plate_depth_mm / 2, 0])
    cube([width_mm, plate_depth_mm, thickness_mm]);
  if (include_hanging_hole) {
    translate([-width_mm * 0.32 - 11, plate_depth_mm / 2, 0]) cube([22, 12, thickness_mm]);
    translate([width_mm * 0.32 - 11, plate_depth_mm / 2, 0]) cube([22, 12, thickness_mm]);
  }
  for (i = [0 : slot_count - 1]) {
    y_pos = -((plate_depth_mm - 14) / 2) + row_pitch_mm * (i + 0.5);
    translate([-(width_mm - 16) / 2, y_pos - row_pitch_mm * 0.32 - 1.6, thickness_mm])
      cube([width_mm - 16, 3.2, 4.5]);
    translate([-(width_mm - 16) / 2, y_pos + row_pitch_mm * 0.32 - 1.6, thickness_mm])
      cube([width_mm - 16, 3.2, 4.5]);
    x_pos = (i % 2 == 0 ? -width_mm * 0.2 : width_mm * 0.2) - slider_size_mm / 2;
    translate([x_pos, y_pos - slider_depth_mm / 2, thickness_mm])
      cube([slider_size_mm, slider_depth_mm, slider_height_mm]);
  }
}

inclusive_toy_visual_schedule();
`;
  }

  if (moldId === 'grip_helper') {
    const gripW = Math.max(90, W);
    const gripD = Math.max(55, D);
    const bodyRadius = Math.min(gripW * 0.34 - 4, gripD / 2 - 4, Math.max(18, Math.min(28, F * 0.48)));
    const gripHeight = Math.max(36, R);
    const ribs = Math.max(4, Math.min(8, Math.round(N) * 2));
    return `${common}
// 握柄辅助套专用参数（与三角网格逐项同源）
grip_width_mm = ${scadNum(gripW)};
grip_depth_mm = ${scadNum(gripD)};
grip_body_radius_mm = ${scadNum(bodyRadius)};
grip_body_diameter_mm = ${scadNum(bodyRadius * 2)};
grip_height_mm = ${scadNum(gripHeight)};
grip_rib_count = ${ribs};

module inclusive_toy_grip_helper() {
  translate([-grip_width_mm / 2, -grip_depth_mm / 2, 0])
    cube([grip_width_mm, grip_depth_mm, thickness_mm * 0.75]);
  translate([-grip_width_mm * 0.16, 0, thickness_mm * 0.75])
    cylinder(h = grip_height_mm, r = grip_body_radius_mm, $fn = 32);
  translate([-grip_width_mm * 0.16, 0, thickness_mm * 0.75 + grip_height_mm])
    cylinder(h = 6, r = grip_body_radius_mm * 0.85, $fn = 32);
  translate([grip_width_mm * 0.24 - Math.max(24, grip_width_mm * 0.26) / 2, -grip_depth_mm * 0.36, thickness_mm * 0.75])
    cube([Math.max(24, grip_width_mm * 0.26), grip_depth_mm * 0.72, Math.max(14, grip_height_mm * 0.48)]);
}

inclusive_toy_grip_helper();
`;
  }

  if (moldId === 'tactile_board') {
    const cols = Math.max(2, Math.min(4, Math.round(N)));
    const rimH = Math.max(2, R * 0.8);
    const zoneW = (W - 20) / cols;
    return `${common}
// 触觉板专用参数（与三角网格逐项同源）
tactile_cols = ${cols};
tactile_zone_width_mm = ${scadNum(zoneW)};
tactile_rim_height_mm = ${scadNum(rimH)};

module inclusive_toy_tactile_board() {
  translate([-width_mm / 2, -depth_mm / 2, 0]) cube([width_mm, depth_mm, thickness_mm]);
  translate([-width_mm / 2, depth_mm / 2 - 5, thickness_mm]) cube([width_mm, 5, tactile_rim_height_mm]);
  translate([-width_mm / 2, -depth_mm / 2, thickness_mm]) cube([width_mm, 5, tactile_rim_height_mm]);
  translate([-width_mm / 2, -depth_mm / 2 + 5, thickness_mm]) cube([5, depth_mm - 10, tactile_rim_height_mm]);
  translate([width_mm / 2 - 5, -depth_mm / 2 + 5, thickness_mm]) cube([5, depth_mm - 10, tactile_rim_height_mm]);
  for (c = [0 : tactile_cols - 1]) {
    zcx = -(width_mm - 20) / 2 + tactile_zone_width_mm * (c + 0.5);
    if (c > 0) translate([zcx - tactile_zone_width_mm / 2 - 1.25, -(depth_mm - 14) / 2, thickness_mm]) cube([2.5, depth_mm - 14, relief_height_mm * 0.7]);
    for (rx = [-1 : 1]) for (ry = [-1 : 1])
      translate([zcx + rx * tactile_zone_width_mm * 0.25, ry * depth_mm * 0.22, thickness_mm])
        cylinder(h = relief_height_mm, r = 4.2, $fn = 24);
  }
}

inclusive_toy_tactile_board();
`;
  }

  if (moldId === 'emotion_wheel') {
    const slots = Math.max(2, Math.min(5, Math.round(N)));
    const dd = Math.max(55, D);
    const ridgeH = Math.max(12, Math.min(26, R));
    const slotPitch = W / slots;
    const wallThick = 4.5;
    const slotGap = 4;
    return `${common}
// 情绪卡座专用参数（与三角网格逐项同源）
wheel_depth_mm = ${scadNum(dd)};
card_slot_count = ${slots};
card_slot_pitch_mm = ${scadNum(slotPitch)};
card_slot_wall_mm = ${scadNum(wallThick)};
card_slot_gap_mm = ${scadNum(slotGap)};
wheel_ridge_height_mm = ${scadNum(ridgeH)};

module inclusive_toy_emotion_wheel() {
  translate([-width_mm / 2, -wheel_depth_mm / 2, 0]) cube([width_mm, wheel_depth_mm, thickness_mm]);
  for (i = [0 : card_slot_count - 1]) {
    cx = -width_mm / 2 + card_slot_pitch_mm * (i + 0.5);
    card_w = min(card_slot_pitch_mm - 6, feature_size_mm);
    translate([cx - card_w / 2, -card_slot_gap_mm / 2 - card_slot_wall_mm, thickness_mm]) cube([card_w, card_slot_wall_mm, wheel_ridge_height_mm * 0.85]);
    translate([cx - card_w / 2, card_slot_gap_mm / 2, thickness_mm]) cube([card_w, card_slot_wall_mm, wheel_ridge_height_mm]);
  }
}

inclusive_toy_emotion_wheel();
`;
  }

  // calm_maze
  const rings = Math.max(2, Math.min(5, Math.round(N)));
  const wallH = Math.max(4.5, R);
  const bar = 3.8;
  const rim = 5;
  return `${common}
// 安静迷宫专用参数（与三角网格逐项同源）
maze_ring_count = ${rings};
maze_wall_height_mm = ${scadNum(wallH)};
maze_wall_bar_mm = ${bar};

module inclusive_toy_calm_maze() {
  translate([-width_mm / 2, -depth_mm / 2, 0]) cube([width_mm, depth_mm, thickness_mm]);
  translate([-width_mm / 2, depth_mm / 2 - ${rim}, thickness_mm]) cube([width_mm, ${rim}, maze_wall_height_mm]);
  translate([-width_mm / 2, -depth_mm / 2, thickness_mm]) cube([width_mm, ${rim}, maze_wall_height_mm]);
  translate([-width_mm / 2, -depth_mm / 2 + ${rim}, thickness_mm]) cube([${rim}, depth_mm - ${rim * 2}, maze_wall_height_mm]);
  translate([width_mm / 2 - ${rim}, -depth_mm / 2 + ${rim}, thickness_mm]) cube([${rim}, depth_mm - ${rim * 2}, maze_wall_height_mm]);
  translate([-9, -9, thickness_mm]) cylinder(h = maze_wall_height_mm * 1.15, r = 9, $fn = 32);
}

inclusive_toy_calm_maze();
`;
}

const MOLD_TITLES: Record<MoldId, string> = {
  tactile_board: '多纹理触觉感知配对板',
  emotion_wheel: '情绪表达与视觉沟通卡座',
  adaptive_pegboard: '大握柄精细动作插柱配对盘',
  visual_schedule: '一日生活视觉日程滑块板',
  shape_sorter: '分层几何形状认知嵌板',
  grip_helper: '防滑大握柄握勺/握笔辅助套',
  calm_maze: '指尖安静迷宫呼吸安抚板',
  turn_token_tray: '同伴轮流“小火车”等待盘'
};

export function generateBlueprintSVG(
  moldId: MoldId,
  params: ToyParams,
  mesh: MeshData,
  safety: SafetyCheckResult
): string {
  const W = mesh.bounds.widthMm;
  const D = mesh.bounds.depthMm;
  const H = mesh.bounds.heightMm;

  // Scale dynamically so all three views fit nicely in 680x350 canvas
  const maxDim = Math.max(W, D, H, 100);
  const scale = 150 / maxDim;
  const fw = Math.round(W * scale);
  const fd = Math.round(D * scale);
  const fh = Math.max(16, Math.round(H * scale));

  const topX = 65;
  const topY = 58;
  const frontX = 65;
  const frontY = 238;
  const sideX = 360;
  const sideY = 238;

  const count = Math.min(6, Math.max(2, Math.round(params.featureCount)));
  let topFeatures = '';

  if (moldId === 'grip_helper') {
    const r = Math.max(10, Math.min(fw * 0.24, fd * 0.36));
    const cx = topX + fw * 0.36;
    const cy = topY + fd / 2;
    topFeatures = `
      <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="#E5F2EC" stroke="#2B6E57" stroke-width="1.6"/>
      <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(r * 0.42).toFixed(1)}" fill="#FCFBF8" stroke="#2B6E57" stroke-width="1.2"/>
      <rect x="${(topX + fw * 0.62).toFixed(1)}" y="${(topY + 8).toFixed(1)}" width="${(fw * 0.28).toFixed(1)}" height="${Math.max(12, fd - 16)}" rx="4" fill="#FCF0E8" stroke="#C96432" stroke-width="1.2"/>
    `;
  } else if (moldId === 'calm_maze') {
    topFeatures = Array.from({ length: Math.min(4, count) })
      .map((_, i) => {
        const inset = 6 + i * 7;
        return `<rect x="${topX + inset}" y="${topY + inset}" width="${Math.max(10, fw - inset * 2)}" height="${Math.max(10, fd - inset * 2)}" rx="4" fill="none" stroke="#2B6E57" stroke-width="1.2" stroke-dasharray="${i % 2 === 0 ? 'none' : '14 4'}"/>`;
      })
      .join('\n    ') + `<circle cx="${topX + fw / 2}" cy="${topY + fd / 2}" r="6" fill="#FCF0E8" stroke="#C96432" stroke-width="1.5"/>`;
  } else if (moldId === 'visual_schedule' || moldId === 'turn_token_tray') {
    const tracks = Math.min(5, count);
    topFeatures = Array.from({ length: tracks })
      .map((_, i) => {
        const rowH = Math.max(6, (fd - 18) / tracks - 4);
        const ry = topY + 10 + i * ((fd - 18) / tracks);
        const knobX = i % 2 === 0 ? topX + 14 : topX + fw - 30;
        return `<rect x="${topX + 10}" y="${ry.toFixed(1)}" width="${Math.max(18, fw - 20)}" height="${rowH.toFixed(1)}" rx="3" fill="#F5F1E7" stroke="#2B6E57" stroke-width="1"/>
          <rect x="${knobX.toFixed(1)}" y="${(ry + 1).toFixed(1)}" width="14" height="${Math.max(4, rowH - 2).toFixed(1)}" rx="2" fill="#FCF0E8" stroke="#C96432" stroke-width="1.2"/>`;
      })
      .join('\n    ');
  } else if (moldId === 'adaptive_pegboard') {
    topFeatures = Array.from({ length: count })
      .map((_, i) => {
        const cols = Math.min(3, count);
        const c = i % cols;
        const r = Math.floor(i / cols);
        const cx = topX + 18 + c * ((fw * 0.65) / cols);
        const cy = topY + 16 + r * ((fd - 20) / Math.ceil(count / cols));
        return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="7" fill="#E5F2EC" stroke="#2B6E57" stroke-width="1.3"/>`;
      })
      .join('\n    ');
  } else {
    topFeatures = Array.from({ length: count })
      .map((_, idx, arr) => {
        const boxW = Math.max(12, Math.round((fw - 20) / arr.length) - 6);
        const bx = topX + 10 + idx * ((fw - 20) / arr.length);
        const by = topY + 12;
        const bh = Math.max(14, fd - 24);
        return `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${boxW}" height="${bh}" rx="4" fill="#E5F2EC" stroke="#2B6E57" stroke-width="1.2"/>`;
      })
      .join('\n    ');
  }

  const safeStroke = safety.passed ? '#2B6E57' : '#B91C1C';
  const safeLabel = safety.passed ? 'GB 6675.2 安全合规 (独立件 ≥35mm)' : '安全尺寸待修正 (<35mm/超限)';

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 350" width="100%" height="100%" role="img" aria-label="2D 工程尺寸三视图">
  <rect width="680" height="350" fill="#FCFBF8" stroke="#E7E1D5" stroke-width="1.5" rx="8"/>
  <g stroke="#F2ECE0" stroke-width="1">
    <line x1="0" y1="50" x2="680" y2="50"/><line x1="0" y1="150" x2="680" y2="150"/><line x1="0" y1="250" x2="680" y2="250"/>
    <line x1="170" y1="0" x2="170" y2="350"/><line x1="340" y1="0" x2="340" y2="350"/><line x1="510" y1="0" x2="510" y2="350"/>
  </g>
  <text x="20" y="28" font-size="13" font-weight="700" fill="#2B6E57">2D 工程尺寸三视图 · ${MOLD_TITLES[moldId] ?? moldId} (mm)</text>
  <rect x="420" y="12" width="242" height="24" rx="12" fill="${safety.passed ? '#E5F2EC' : '#FEF2F2'}" stroke="${safeStroke}" stroke-width="1"/>
  <text x="541" y="28" text-anchor="middle" font-size="11" font-weight="600" fill="${safeStroke}">${safeLabel}</text>

  <!-- 俯视图 (Top View) -->
  <text x="${topX}" y="${topY - 8}" font-size="11" font-weight="600" fill="#53635C">俯视图 (Top View)</text>
  <rect x="${topX}" y="${topY}" width="${fw}" height="${fd}" rx="6" fill="#FFFFFF" stroke="#2B6E57" stroke-width="2"/>
  ${topFeatures}
  <line x1="${topX}" y1="${topY + fd + 14}" x2="${topX + fw}" y2="${topY + fd + 14}" stroke="#C96432" stroke-width="1.5"/>
  <text x="${topX + fw / 2}" y="${topY + fd + 27}" text-anchor="middle" font-size="11" font-weight="600" fill="#C96432">总宽 W = ${W} mm</text>
  <line x1="${topX + fw + 14}" y1="${topY}" x2="${topX + fw + 14}" y2="${topY + fd}" stroke="#C96432" stroke-width="1.5"/>
  <text x="${topX + fw + 22}" y="${topY + fd / 2 + 4}" font-size="11" font-weight="600" fill="#C96432">纵深 D = ${D} mm</text>

  <!-- 主视图 (Front View) -->
  <text x="${frontX}" y="${frontY - 10}" font-size="11" font-weight="600" fill="#53635C">主视图 (Front View)</text>
  <rect x="${frontX}" y="${frontY}" width="${fw}" height="${fh}" rx="3" fill="#FFFFFF" stroke="#2B6E57" stroke-width="2"/>
  <line x1="${frontX}" y1="${frontY + Math.max(8, fh * 0.45)}" x2="${frontX + fw}" y2="${frontY + Math.max(8, fh * 0.45)}" stroke="#2B6E57" stroke-dasharray="4 3" stroke-width="1"/>
  <line x1="${frontX + fw + 14}" y1="${frontY}" x2="${frontX + fw + 14}" y2="${frontY + fh}" stroke="#C96432" stroke-width="1.5"/>
  <text x="${frontX + fw + 22}" y="${frontY + fh / 2 + 4}" font-size="11" font-weight="600" fill="#C96432">总高 H = ${H} mm</text>

  <!-- 侧视图 (Side View) -->
  <text x="${sideX}" y="${sideY - 10}" font-size="11" font-weight="600" fill="#53635C">左视图 (Side View)</text>
  <rect x="${sideX}" y="${sideY}" width="${fd}" height="${fh}" rx="3" fill="#FFFFFF" stroke="#2B6E57" stroke-width="2"/>
  <text x="${sideX}" y="${sideY + fh + 22}" font-size="11" fill="#53635C">底板壁厚: ${params.thicknessMm} mm | 配合公差: ${params.clearanceMm} mm</text>
  <text x="${sideX}" y="${sideY + fh + 40}" font-size="11" fill="#53635C">特征件尺寸: ${params.featureSizeMm} mm | 数量: ${params.featureCount} 组</text>
</svg>`;
}
