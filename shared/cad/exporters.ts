import type { MeshData, MoldId, SafetyCheckResult, ToyParams, Triangle } from '../types';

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

export function generateOpenSCAD(moldId: MoldId, params: ToyParams): string {
  return `// 童融智评 — 参数化幼教融合玩教具 OpenSCAD 源码
// 模具类型: ${moldId}
// 单位: 毫米 (mm) | 遵循 GB 6675.2 防吞咽安全底线 (独立部件 >= 35mm)

width_mm = ${params.widthMm};
depth_mm = ${params.depthMm};
thickness_mm = ${params.thicknessMm};
feature_count = ${params.featureCount};
feature_size_mm = ${params.featureSizeMm};
relief_height_mm = ${params.reliefHeightMm};
clearance_mm = ${params.clearanceMm};
${params.textureStyle ? `texture_style = "${params.textureStyle}";` : ''}
${params.slotAngleDeg ? `slot_angle_deg = ${params.slotAngleDeg};` : ''}

module base_plate() {
  cube([width_mm, depth_mm, thickness_mm], center = true);
}

module inclusive_toy_${moldId}() {
  translate([0, 0, thickness_mm / 2]) base_plate();
  for (i = [0 : feature_count - 1]) {
    x_pos = -width_mm / 2 + (width_mm / feature_count) * (i + 0.5);
    translate([x_pos, 0, thickness_mm])
      cylinder(h = relief_height_mm, d = max(24, feature_size_mm * 0.65), $fn = 32);
  }
}

inclusive_toy_${moldId}();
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
