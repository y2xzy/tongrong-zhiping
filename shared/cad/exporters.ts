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

export function generateBlueprintSVG(
  moldId: MoldId,
  params: ToyParams,
  mesh: MeshData,
  safety: SafetyCheckResult
): string {
  const W = mesh.bounds.widthMm;
  const D = mesh.bounds.depthMm;
  const H = mesh.bounds.heightMm;

  // Scale dynamically so all three views fit nicely in 680x360 canvas
  const maxDim = Math.max(W, D, H, 100);
  const scale = 150 / maxDim;
  const fw = Math.round(W * scale);
  const fd = Math.round(D * scale);
  const fh = Math.max(16, Math.round(H * scale));

  const topX = 65;
  const topY = 55;
  const frontX = 65;
  const frontY = 235;
  const sideX = 360;
  const sideY = 235;

  const featureBoxes = Array.from({ length: Math.min(6, Math.max(2, Math.round(params.featureCount))) })
    .map((_, idx, arr) => {
      const boxW = Math.max(12, Math.round((fw - 20) / arr.length) - 6);
      const bx = topX + 10 + idx * ((fw - 20) / arr.length);
      const by = topY + 12;
      const bh = Math.max(14, fd - 24);
      return `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${boxW}" height="${bh}" rx="4" fill="#E6F4F1" stroke="#155E63" stroke-width="1.2"/>`;
    })
    .join('\n    ');

  const safeStroke = safety.passed ? '#059669' : '#DC2626';
  const safeLabel = safety.passed ? 'GB 6675.2 安全合规 (独立件 >=35mm)' : '安全尺寸待修正 (<35mm/超限)';

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 350" width="100%" height="100%" role="img" aria-label="2D 工程尺寸三视图">
  <rect width="680" height="350" fill="#FCFBF8" stroke="#E7E2D8" stroke-width="1.5" rx="8"/>
  <g stroke="#F1ECE2" stroke-width="1">
    <line x1="0" y1="50" x2="680" y2="50"/><line x1="0" y1="150" x2="680" y2="150"/><line x1="0" y1="250" x2="680" y2="250"/>
    <line x1="170" y1="0" x2="170" y2="350"/><line x1="340" y1="0" x2="340" y2="350"/><line x1="510" y1="0" x2="510" y2="350"/>
  </g>
  <text x="20" y="28" font-size="13" font-weight="700" fill="#155E63">2D 工程尺寸三视图 (${moldId} · 单位 mm)</text>
  <rect x="420" y="12" width="242" height="24" rx="12" fill="${safety.passed ? '#ECFDF5' : '#FEF2F2'}" stroke="${safeStroke}" stroke-width="1"/>
  <text x="541" y="28" text-anchor="middle" font-size="11" font-weight="600" fill="${safeStroke}">${safeLabel}</text>

  <!-- 俯视图 (Top View) -->
  <text x="${topX}" y="${topY - 8}" font-size="11" font-weight="600" fill="#334155">俯视图 (Top View)</text>
  <rect x="${topX}" y="${topY}" width="${fw}" height="${fd}" rx="6" fill="#FFFFFF" stroke="#155E63" stroke-width="2"/>
  ${featureBoxes}
  <line x1="${topX}" y1="${topY + fd + 14}" x2="${topX + fw}" y2="${topY + fd + 14}" stroke="#D97706" stroke-width="1.5"/>
  <text x="${topX + fw / 2}" y="${topY + fd + 27}" text-anchor="middle" font-size="11" font-weight="600" fill="#B45309">总宽 W = ${W} mm</text>
  <line x1="${topX + fw + 14}" y1="${topY}" x2="${topX + fw + 14}" y2="${topY + fd}" stroke="#D97706" stroke-width="1.5"/>
  <text x="${topX + fw + 22}" y="${topY + fd / 2 + 4}" font-size="11" font-weight="600" fill="#B45309">纵深 D = ${D} mm</text>

  <!-- 主视图 (Front View) -->
  <text x="${frontX}" y="${frontY - 10}" font-size="11" font-weight="600" fill="#334155">主视图 (Front View)</text>
  <rect x="${frontX}" y="${frontY}" width="${fw}" height="${fh}" rx="3" fill="#FFFFFF" stroke="#155E63" stroke-width="2"/>
  <line x1="${frontX}" y1="${frontY + Math.max(8, fh * 0.45)}" x2="${frontX + fw}" y2="${frontY + Math.max(8, fh * 0.45)}" stroke="#155E63" stroke-dasharray="4 3" stroke-width="1"/>
  <line x1="${frontX + fw + 14}" y1="${frontY}" x2="${frontX + fw + 14}" y2="${frontY + fh}" stroke="#D97706" stroke-width="1.5"/>
  <text x="${frontX + fw + 22}" y="${frontY + fh / 2 + 4}" font-size="11" font-weight="600" fill="#B45309">总高 H = ${H} mm</text>

  <!-- 侧视图 (Side View) -->
  <text x="${sideX}" y="${sideY - 10}" font-size="11" font-weight="600" fill="#334155">左视图 (Side View)</text>
  <rect x="${sideX}" y="${sideY}" width="${fd}" height="${fh}" rx="3" fill="#FFFFFF" stroke="#155E63" stroke-width="2"/>
  <text x="${sideX}" y="${sideY + fh + 22}" font-size="11" fill="#475569">底板壁厚: ${params.thicknessMm} mm | 配合公差: ${params.clearanceMm} mm</text>
  <text x="${sideX}" y="${sideY + fh + 40}" font-size="11" fill="#475569">特征件尺寸: ${params.featureSizeMm} mm | 数量: ${params.featureCount} 组</text>
</svg>`;
}
