import type { MeshData, MoldId, ToyParams, Triangle } from '../types';

type Vec3 = [number, number, number];

function computeNormal(a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const uz = b[2] - a[2];
  const vx = c[0] - a[0];
  const vy = c[1] - a[1];
  const vz = c[2] - a[2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
}

function pushTri(list: Triangle[], a: Vec3, b: Vec3, c: Vec3): void {
  list.push({
    normal: computeNormal(a, b, c),
    vertices: [a, b, c]
  });
}

function pushQuad(list: Triangle[], a: Vec3, b: Vec3, c: Vec3, d: Vec3): void {
  pushTri(list, a, b, c);
  pushTri(list, a, c, d);
}

/**
 * Adds an axis-aligned box with outward-facing right-handed winding.
 */
function addBox(
  list: Triangle[],
  cx: number,
  cy: number,
  zMin: number,
  w: number,
  d: number,
  h: number
): void {
  const x0 = cx - w / 2;
  const x1 = cx + w / 2;
  const y0 = cy - d / 2;
  const y1 = cy + d / 2;
  const z0 = zMin;
  const z1 = zMin + h;

  const p000: Vec3 = [x0, y0, z0];
  const p100: Vec3 = [x1, y0, z0];
  const p110: Vec3 = [x1, y1, z0];
  const p010: Vec3 = [x0, y1, z0];

  const p001: Vec3 = [x0, y0, z1];
  const p101: Vec3 = [x1, y0, z1];
  const p111: Vec3 = [x1, y1, z1];
  const p011: Vec3 = [x0, y1, z1];

  // Bottom (-Z)
  pushQuad(list, p000, p010, p110, p100);
  // Top (+Z)
  pushQuad(list, p001, p101, p111, p011);
  // Front (-Y)
  pushQuad(list, p000, p100, p101, p001);
  // Back (+Y)
  pushQuad(list, p110, p010, p011, p111);
  // Left (-X)
  pushQuad(list, p010, p000, p001, p011);
  // Right (+X)
  pushQuad(list, p100, p110, p111, p101);
}

/**
 * Adds a vertical prism/cylinder with given segment count.
 */
function addCylinder(
  list: Triangle[],
  cx: number,
  cy: number,
  zMin: number,
  radius: number,
  height: number,
  segments = 18
): void {
  const zTop = zMin + height;
  const bottomCenter: Vec3 = [cx, cy, zMin];
  const topCenter: Vec3 = [cx, cy, zTop];

  for (let i = 0; i < segments; i++) {
    const a0 = (i / segments) * Math.PI * 2;
    const a1 = ((i + 1) / segments) * Math.PI * 2;
    const b0: Vec3 = [cx + Math.cos(a0) * radius, cy + Math.sin(a0) * radius, zMin];
    const b1: Vec3 = [cx + Math.cos(a1) * radius, cy + Math.sin(a1) * radius, zMin];
    const t0: Vec3 = [cx + Math.cos(a0) * radius, cy + Math.sin(a0) * radius, zTop];
    const t1: Vec3 = [cx + Math.cos(a1) * radius, cy + Math.sin(a1) * radius, zTop];

    // Bottom cap
    pushTri(list, bottomCenter, b1, b0);
    // Top cap
    pushTri(list, topCenter, t0, t1);
    // Side
    pushQuad(list, b0, b1, t1, t0);
  }
}

function buildTactileBoard(params: ToyParams): Triangle[] {
  const tris: Triangle[] = [];
  const { widthMm: W, depthMm: D, thicknessMm: T, reliefHeightMm: R } = params;
  const cols = Math.max(2, Math.min(4, Math.round(params.featureCount)));
  const texture = params.textureStyle ?? 'dots';

  // Main base plate
  addBox(tris, 0, 0, 0, W, D, T);

  // Protective raised border frame (top/bottom/left/right)
  const rimW = 5;
  const rimH = Math.max(2, R * 0.8);
  addBox(tris, 0, D / 2 - rimW / 2, T, W, rimW, rimH);
  addBox(tris, 0, -D / 2 + rimW / 2, T, W, rimW, rimH);
  addBox(tris, -W / 2 + rimW / 2, 0, T, rimW, D - rimW * 2, rimH);
  addBox(tris, W / 2 - rimW / 2, 0, T, rimW, D - rimW * 2, rimH);

  // Tactile zones
  const usableW = W - 20;
  const zoneW = usableW / cols;
  for (let c = 0; c < cols; c++) {
    const zcx = -usableW / 2 + zoneW * (c + 0.5);
    // Divider bar
    if (c > 0) {
      addBox(tris, zcx - zoneW / 2, 0, T, 2.5, D - 14, R * 0.7);
    }

    if (texture === 'dots' || (c % 3 === 0 && texture !== 'stripes')) {
      for (let rx = -1; rx <= 1; rx++) {
        for (let ry = -1; ry <= 1; ry++) {
          addCylinder(tris, zcx + rx * (zoneW * 0.25), ry * (D * 0.22), T, 4.2, R, 12);
        }
      }
    } else if (texture === 'stripes' || c % 3 === 1) {
      for (let s = -2; s <= 2; s++) {
        addBox(tris, zcx, s * Math.min(13, (D - 5) / 4), T, zoneW * 0.72, 4.5, R);
      }
    } else {
      for (let w = -2; w <= 2; w++) {
        addBox(tris, zcx + w * 5, 0, T, 3.5, D * 0.68, R * (0.6 + ((w + 2) % 2) * 0.5));
      }
    }
  }

  return tris;
}

function buildEmotionWheel(params: ToyParams): Triangle[] {
  const tris: Triangle[] = [];
  const slots = Math.max(2, Math.min(5, Math.round(params.featureCount)));
  const W = params.widthMm;
  const D = Math.max(55, params.depthMm);
  const T = params.thicknessMm;
  const ridgeH = Math.max(12, Math.min(26, params.reliefHeightMm));

  // Heavy anti-tip wide base
  addBox(tris, 0, 0, 0, W, D, T);

  // Front and back slotted rails forming stable card holders
  const slotPitch = W / slots;
  const wallThick = 4.5;
  const slotGap = 4.0;
  for (let i = 0; i < slots; i++) {
    const cx = -W / 2 + slotPitch * (i + 0.5);
    const cardW = Math.min(slotPitch - 6, params.featureSizeMm);
    addBox(tris, cx, -slotGap / 2 - wallThick / 2, T, cardW, wallThick, ridgeH * 0.85);
    addBox(tris, cx, slotGap / 2 + wallThick / 2, T, cardW, wallThick, ridgeH);
    // Side end-stops for each card slot
    addBox(tris, cx - cardW / 2 + 2, 0, T, 4, wallThick * 2 + slotGap, ridgeH * 0.75);
    addBox(tris, cx + cardW / 2 - 2, 0, T, 4, wallThick * 2 + slotGap, ridgeH * 0.75);
  }

  return tris;
}

// Reserve the right side of the print envelope for loose parts. Choose the
// grid with the largest part size, then give remaining space to the board.
function loosePartLayout(params: ToyParams, count: number, requestedSize: number) {
  const gap = 3;
  const availableWidth = params.widthMm - 40;
  let size = 0;
  let rows = 1;
  let boardWidth = 0;
  for (let n = 1; n <= count; n++) {
    const cols = Math.ceil(count / n);
    const fit = Math.min(requestedSize, availableWidth / cols - gap, (params.depthMm + gap) / n - gap);
    const remaining = params.widthMm - cols * (fit + gap);
    if (fit > size || (fit === size && remaining > boardWidth)) {
      size = fit;
      rows = n;
      boardWidth = remaining;
    }
  }
  return {
    size,
    count,
    boardWidth,
    boardX: (boardWidth - params.widthMm) / 2,
    position(i: number) {
      return {
        x: params.widthMm / 2 - size / 2 - Math.floor(i / rows) * (size + gap),
        y: (i % rows - (rows - 1) / 2) * (size + gap)
      };
    }
  };
}

export function getPartLayout(moldId: 'adaptive_pegboard' | 'shape_sorter' | 'turn_token_tray', params: ToyParams) {
  const n = Math.round(params.featureCount);
  const size = params.featureSizeMm;
  if (moldId === 'adaptive_pegboard') {
    return loosePartLayout(params, Math.max(3, Math.min(9, n)), Math.max(22, Math.min(44, size * 0.72)));
  }
  if (moldId === 'shape_sorter') {
    return loosePartLayout(params, Math.max(3, Math.min(4, n)), Math.max(26, Math.min(54, size)));
  }
  return loosePartLayout(params, Math.max(2, Math.min(3, n)), Math.max(36, Math.min(48, size)));
}

function buildAdaptivePegboard(params: ToyParams): Triangle[] {
  const tris: Triangle[] = [];
  const D = params.depthMm;
  const T = params.thicknessMm;
  const layout = getPartLayout('adaptive_pegboard', params);
  const pegCount = layout.count;
  const W = layout.boardWidth;
  const pegRadius = layout.size / 2;
  const pegHeight = Math.max(24, params.reliefHeightMm);

  // Base tray placed on negative X side
  const offsetBoardX = layout.boardX;
  addBox(tris, offsetBoardX, 0, 0, W, D, T);

  // Raised socket collars on base board
  const cols = Math.max(1, Math.round(Math.sqrt(pegCount * W / D)));
  const rows = Math.ceil(pegCount / cols);
  for (let i = 0; i < pegCount; i++) {
    const c = i % cols;
    const r = Math.floor(i / cols);
    const sx = offsetBoardX + (c - (cols - 1) / 2) * (W / (cols + 0.4));
    const sy = (r - (rows - 1) / 2) * (D / (rows + 0.4));
    const collarRadius = Math.min(pegRadius + params.clearanceMm + 3.5, W / (cols + 0.4) / 2, D / (rows + 0.4) / 2);
    addCylinder(tris, sx, sy, T, collarRadius, 6, 16);
  }

  // Printable large-grip pegs placed beside board for single-plate printing
  for (let i = 0; i < pegCount; i++) {
    const { x: px, y: py } = layout.position(i);
    // Shaft
    addCylinder(tris, px, py, 0, pegRadius * 0.62, pegHeight * 0.55, 16);
    // Oversized ergonomic top grip knob
    addCylinder(tris, px, py, pegHeight * 0.55, pegRadius, pegHeight * 0.45, 18);
  }

  return tris;
}

function buildVisualSchedule(params: ToyParams): Triangle[] {
  const tris: Triangle[] = [];
  const W = params.widthMm;
  const D = params.depthMm - (params.includeHangingHole !== false ? 12 : 0);
  const T = params.thicknessMm;
  const slots = Math.max(3, Math.min(6, Math.round(params.featureCount)));
  const sliderSize = Math.max(24, Math.min(48, params.featureSizeMm));
  const knobH = Math.max(6, params.reliefHeightMm);

  // Main schedule backing plate
  addBox(tris, 0, 0, 0, W, D, T);

  // Hanging bracket lug if enabled
  if (params.includeHangingHole !== false) {
    addBox(tris, -W * 0.32, D / 2 + 6, 0, 22, 12, T);
    addBox(tris, W * 0.32, D / 2 + 6, 0, 22, 12, T);
  }

  // Track rails and oversized tactile sliders per schedule item
  const rowPitch = (D - 14) / slots;
  for (let i = 0; i < slots; i++) {
    const ry = -((D - 14) / 2) + rowPitch * (i + 0.5);
    addBox(tris, 0, ry - rowPitch * 0.32, T, W - 16, 3.2, 4.5);
    addBox(tris, 0, ry + rowPitch * 0.32, T, W - 16, 3.2, 4.5);
    // Slider block (alternating left/right to illustrate completed vs todo)
    const sx = i % 2 === 0 ? -W * 0.2 : W * 0.2;
    addBox(tris, sx, ry, T, sliderSize, Math.min(rowPitch * 0.52, sliderSize * 0.6), knobH);
  }

  return tris;
}

function buildShapeSorter(params: ToyParams): Triangle[] {
  const tris: Triangle[] = [];
  const D = params.depthMm;
  const T = params.thicknessMm;
  const layout = getPartLayout('shape_sorter', params);
  const count = layout.count;
  const { size: pieceSize, boardWidth: W, boardX: bx } = layout;
  const pieceH = Math.max(12, params.reliefHeightMm);

  // Base sorter board on left
  addBox(tris, bx, 0, 0, W, D, T);

  // Raised frame compartments on board
  const stepX = (W - 20) / count;
  for (let i = 0; i < count; i++) {
    const cx = bx - (W - 20) / 2 + stepX * (i + 0.5);
    addBox(tris, cx, D / 2 - 4, T, stepX - 4, 4, 5);
    addBox(tris, cx, -D / 2 + 4, T, stepX - 4, 4, 5);
    if (i > 0) {
      addBox(tris, cx - stepX / 2, 0, T, 3.5, D - 8, 5);
    }
  }

  // Printable tactile shape blocks with oversized top grip handle on right
  for (let i = 0; i < count; i++) {
    const { x: rightX, y: py } = layout.position(i);
    if (i === 0) {
      // Round cylinder block
      addCylinder(tris, rightX, py, 0, pieceSize * 0.5, pieceH * 0.55, 20);
    } else if (i === 1) {
      // Square block
      addBox(tris, rightX, py, 0, pieceSize, pieceSize, pieceH * 0.55);
    } else if (i === 2) {
      // Hexagon block
      addCylinder(tris, rightX, py, 0, pieceSize * 0.5, pieceH * 0.55, 6);
    } else {
      // Triangle prism block
      addCylinder(tris, rightX - pieceSize * 0.08, py, 0, pieceSize / Math.sqrt(3), pieceH * 0.55, 3);
    }
    // Large safety grip knob on top
    addCylinder(tris, rightX, py, pieceH * 0.55, Math.min(pieceSize / 2, Math.max(12, pieceSize * 0.3)), pieceH * 0.55, 16);
  }

  return tris;
}

function buildGripHelper(params: ToyParams): Triangle[] {
  const tris: Triangle[] = [];
  const W = Math.max(90, params.widthMm);
  const D = Math.max(55, params.depthMm);
  const T = params.thicknessMm;
  const bodyRadius = Math.min(W * 0.34 - 4, D / 2 - 4, Math.max(18, Math.min(28, params.featureSizeMm * 0.48)));
  const gripHeight = Math.max(36, params.reliefHeightMm);
  const ribs = Math.max(4, Math.min(8, Math.round(params.featureCount) * 2));

  // Anti-roll ergonomic cradle base for steady table placement
  addBox(tris, 0, 0, 0, W, D, T * 0.75);

  // Oversized cylindrical ergonomic grip sleeve (outer diameter >= 36-44mm, safe against swallowing)
  addCylinder(tris, -W * 0.16, 0, T * 0.75, bodyRadius, gripHeight, 24);
  addCylinder(tris, -W * 0.16, 0, T * 0.75 + gripHeight, bodyRadius * 0.85, 6, 20);

  // Vertical tactile anti-slip ribs around grip sleeve
  for (let i = 0; i < ribs; i++) {
    const a = (i / ribs) * Math.PI * 2;
    const rx = -W * 0.16 + Math.cos(a) * (bodyRadius + 1.5);
    const ry = Math.sin(a) * (bodyRadius + 1.5);
    addCylinder(tris, rx, ry, T * 0.75 + 4, 2.4, Math.max(18, gripHeight - 8), 8);
  }

  // Secondary finger-rest stabilizer block beside sleeve on cradle
  addBox(tris, W * 0.24, 0, T * 0.75, Math.max(24, W * 0.26), D * 0.72, Math.max(14, gripHeight * 0.48));

  return tris;
}

function buildCalmMaze(params: ToyParams): Triangle[] {
  const tris: Triangle[] = [];
  const W = params.widthMm;
  const D = params.depthMm;
  const T = params.thicknessMm;
  const rings = Math.max(2, Math.min(5, Math.round(params.featureCount)));
  const wallH = Math.max(4.5, params.reliefHeightMm);

  // Solid base board
  addBox(tris, 0, 0, 0, W, D, T);

  // Outer perimeter guard walls
  const rim = 5;
  addBox(tris, 0, D / 2 - rim / 2, T, W, rim, wallH);
  addBox(tris, 0, -D / 2 + rim / 2, T, W, rim, wallH);
  addBox(tris, -W / 2 + rim / 2, 0, T, rim, D - rim * 2, wallH);
  addBox(tris, W / 2 - rim / 2, 0, T, rim, D - rim * 2, wallH);

  // Concentric tactile breathing maze ridges with alternating path openings
  const usableW = W - 26;
  const usableD = D - 24;
  for (let r = 0; r < rings; r++) {
    const factor = 1 - (r + 1) / (rings + 1);
    const rw = usableW * factor;
    const rd = usableD * factor;
    if (rw < 22 || rd < 18) break;
    const bar = 3.8;
    // Top & bottom walls with offset gap
    if (r % 2 === 0) {
      addBox(tris, -rw * 0.14, rd / 2, T, rw * 0.72, bar, wallH);
      addBox(tris, rw * 0.14, -rd / 2, T, rw * 0.72, bar, wallH);
    } else {
      addBox(tris, rw * 0.14, rd / 2, T, rw * 0.72, bar, wallH);
      addBox(tris, -rw * 0.14, -rd / 2, T, rw * 0.72, bar, wallH);
    }
    // Left & right side walls
    addBox(tris, -rw / 2, 0, T, bar, rd, wallH);
    addBox(tris, rw / 2, 0, T, bar, rd, wallH);
  }

  // Center calm "sun" breathing landmark button
  addCylinder(tris, 0, 0, T, 9, wallH * 1.15, 20);

  return tris;
}

function buildTurnTokenTray(params: ToyParams): Triangle[] {
  const tris: Triangle[] = [];
  const D = params.depthMm;
  const T = params.thicknessMm;
  const layout = getPartLayout('turn_token_tray', params);
  const tracks = layout.count;
  const { size: tokenSize, boardWidth: W, boardX: bx } = layout;
  const tokenH = Math.max(12, params.reliefHeightMm);

  // Base tray on left
  addBox(tris, bx, 0, 0, W, D, T);

  // Track divider rails
  const pitch = (D - 16) / tracks;
  for (let i = 0; i < tracks; i++) {
    const ty = -(D - 16) / 2 + pitch * (i + 0.5);
    addBox(tris, bx, ty - pitch * 0.36, T, W - 18, 3.5, 5);
    addBox(tris, bx, ty + pitch * 0.36, T, W - 18, 3.5, 5);
    // Stop block at end of track ("Next turn!")
    addBox(tris, bx + W / 2 - 11, ty, T, 6, pitch * 0.65, 6);
  }

  // Detachable turn tokens on the same print bed
  for (let i = 0; i < tracks; i++) {
    const { x: rightX, y: ty } = layout.position(i);
    addBox(tris, rightX, ty, 0, tokenSize, tokenSize * 0.86, tokenH * 0.55);
    addCylinder(tris, rightX, ty, tokenH * 0.55, Math.min(tokenSize * 0.43, Math.max(13, tokenSize * 0.32)), tokenH * 0.45, 18);
  }

  return tris;
}

export function generateMeshData(moldId: MoldId, params: ToyParams): MeshData {
  let triangles: Triangle[];
  switch (moldId) {
    case 'tactile_board':
      triangles = buildTactileBoard(params);
      break;
    case 'emotion_wheel':
      triangles = buildEmotionWheel(params);
      break;
    case 'adaptive_pegboard':
      triangles = buildAdaptivePegboard(params);
      break;
    case 'visual_schedule':
      triangles = buildVisualSchedule(params);
      break;
    case 'shape_sorter':
      triangles = buildShapeSorter(params);
      break;
    case 'grip_helper':
      triangles = buildGripHelper(params);
      break;
    case 'calm_maze':
      triangles = buildCalmMaze(params);
      break;
    case 'turn_token_tray':
      triangles = buildTurnTokenTray(params);
      break;
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (const tri of triangles) {
    for (const [x, y, z] of tri.vertices) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }

  const widthMm = Number((maxX - minX).toFixed(1));
  const depthMm = Number((maxY - minY).toFixed(1));
  const heightMm = Number((maxZ - minZ).toFixed(1));

  // Signed volume of closed mesh in mm^3 -> cm^3
  let signedVolumeMm3 = 0;
  for (const tri of triangles) {
    const [p1, p2, p3] = tri.vertices;
    const v321 = p3[0] * p2[1] * p1[2];
    const v231 = p2[0] * p3[1] * p1[2];
    const v312 = p3[0] * p1[1] * p2[2];
    const v132 = p1[0] * p3[1] * p2[2];
    const v213 = p2[0] * p1[1] * p3[2];
    const v123 = p1[0] * p2[1] * p3[2];
    signedVolumeMm3 += (1 / 6) * (-v321 + v231 + v312 - v132 - v213 + v123);
  }
  const estimatedVolumeCm3 = Math.max(12, Math.abs(signedVolumeMm3) / 1000);

  return {
    moldId,
    triangleCount: triangles.length,
    triangles,
    bounds: {
      minX,
      maxX,
      minY,
      maxY,
      minZ,
      maxZ,
      widthMm,
      depthMm,
      heightMm
    },
    estimatedVolumeCm3: Number(estimatedVolumeCm3.toFixed(1))
  };
}
