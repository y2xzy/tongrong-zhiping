import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { Cylinder, Grid, Pause, Play, RotateCcw } from 'lucide-react';
import type { MeshData } from '@shared/types';

interface ThreeModelViewerProps {
  meshData: MeshData;
  safetyPassed: boolean;
}

const PLA_SWATCHES = [
  { id: 'moss', label: '松苔绿', hex: 0x2d6a4f, css: '#2D6A4F' },
  { id: 'terracotta', label: '赤陶橘', hex: 0xc85a32, css: '#C85A32' },
  { id: 'cream', label: '奶油白', hex: 0xe6dec8, css: '#E6DEC8' },
  { id: 'ochre', label: '暖鹅黄', hex: 0xd99b26, css: '#D99B26' },
  { id: 'mist', label: '雾海蓝', hex: 0x477694, css: '#477694' }
] as const;

export const ThreeModelViewer: React.FC<ThreeModelViewerProps> = ({ meshData, safetyPassed }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [wireframe, setWireframe] = useState(false);
  const [autoRotate, setAutoRotate] = useState(true);
  const [showSafetyGauge, setShowSafetyGauge] = useState(false);
  const [swatchHex, setSwatchHex] = useState<number>(PLA_SWATCHES[0].hex);

  const autoRotateRef = useRef(true);
  autoRotateRef.current = autoRotate;

  const targetOrbitRef = useRef({ theta: 0.72, phi: 0.94, distance: 265 });
  const currentOrbitRef = useRef({ theta: 0.72, phi: 0.94, distance: 265 });
  const draggingRef = useRef<{ active: boolean; x: number; y: number }>({
    active: false,
    x: 0,
    y: 0
  });

  const resetCamera = () => {
    const maxDim = Math.max(meshData.bounds.widthMm, meshData.bounds.depthMm, meshData.bounds.heightMm, 120);
    targetOrbitRef.current = { theta: 0.72, phi: 0.94, distance: maxDim * 1.65 };
  };

  useEffect(() => {
    const maxDim = Math.max(meshData.bounds.widthMm, meshData.bounds.depthMm, meshData.bounds.heightMm, 120);
    targetOrbitRef.current.distance = maxDim * 1.65;
  }, [meshData.moldId, meshData.bounds.widthMm, meshData.bounds.depthMm, meshData.bounds.heightMm]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#F2EFE8');
    scene.fog = new THREE.Fog('#F2EFE8', 420, 860);

    const width = container.clientWidth || 560;
    const height = container.clientHeight || 390;
    const camera = new THREE.PerspectiveCamera(38, width / height, 1, 2000);

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;

    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    // Three-point soft studio lighting
    const hemi = new THREE.HemisphereLight(0xfffdf8, 0xd4ccbc, 0.92);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff4e2, 1.35);
    keyLight.position.set(160, 250, 170);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.width = 1024;
    keyLight.shadow.mapSize.height = 1024;
    keyLight.shadow.camera.near = 20;
    keyLight.shadow.camera.far = 650;
    const d = 190;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.bias = -0.0005;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xd9ebe8, 0.55);
    rimLight.position.set(-160, 110, -170);
    scene.add(rimLight);

    // Seamless studio turntable pedestal + concentric scale ring
    const pedestalGeo = new THREE.CylinderGeometry(148, 152, 6, 64);
    const pedestalMat = new THREE.MeshStandardMaterial({
      color: 0xfaf7f0,
      roughness: 0.85,
      metalness: 0.02
    });
    const pedestal = new THREE.Mesh(pedestalGeo, pedestalMat);
    pedestal.position.y = -3.05;
    pedestal.receiveShadow = true;
    scene.add(pedestal);

    const ringGeo = new THREE.RingGeometry(116, 117.5, 64);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xcbc3b4,
      side: THREE.DoubleSide
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.04;
    scene.add(ring);

    // Build CAD mesh centered on pedestal
    const cx = (meshData.bounds.minX + meshData.bounds.maxX) / 2;
    const cy = (meshData.bounds.minY + meshData.bounds.maxY) / 2;
    const minZ = meshData.bounds.minZ;

    const positions = new Float32Array(meshData.triangles.length * 9);
    const normals = new Float32Array(meshData.triangles.length * 9);

    let ptr = 0;
    for (const tri of meshData.triangles) {
      const [nx, ny, nz] = tri.normal;
      for (const [vx, vy, vz] of tri.vertices) {
        positions[ptr] = vx - cx;
        positions[ptr + 1] = vz - minZ;
        positions[ptr + 2] = -(vy - cy);

        normals[ptr] = nx;
        normals[ptr + 1] = nz;
        normals[ptr + 2] = -ny;
        ptr += 3;
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.computeBoundingSphere();

    const material = new THREE.MeshStandardMaterial({
      color: safetyPassed ? swatchHex : 0xb91c1c,
      roughness: 0.44,
      metalness: 0.04,
      wireframe,
      side: THREE.DoubleSide
    });

    const toyMesh = new THREE.Mesh(geometry, material);
    toyMesh.castShadow = true;
    toyMesh.receiveShadow = true;
    scene.add(toyMesh);

    // Optional GB 6675.2 Choking Test Cylinder (inner diameter 31.7mm, depth 57.1mm)
    let gaugeGroup: THREE.Group | null = null;
    const disposableExtras: Array<{ dispose: () => void }> = [];

    if (showSafetyGauge) {
      gaugeGroup = new THREE.Group();
      const gaugeRadius = 31.7 / 2;
      const gaugeHeight = 57.1;
      const offsetX = meshData.bounds.widthMm / 2 + 34;

      const cylGeo = new THREE.CylinderGeometry(gaugeRadius, gaugeRadius, gaugeHeight, 36, 1, true);
      const cylMat = new THREE.MeshPhysicalMaterial({
        color: 0xd97706,
        transparent: true,
        opacity: 0.28,
        roughness: 0.15,
        side: THREE.DoubleSide
      });
      const cylMesh = new THREE.Mesh(cylGeo, cylMat);
      cylMesh.position.set(offsetX, gaugeHeight / 2, 0);
      gaugeGroup.add(cylMesh);

      const rimGeo = new THREE.TorusGeometry(gaugeRadius, 1.1, 12, 36);
      const rimMat = new THREE.MeshStandardMaterial({ color: 0xb45309, roughness: 0.4 });
      const topRim = new THREE.Mesh(rimGeo, rimMat);
      topRim.rotation.x = Math.PI / 2;
      topRim.position.set(offsetX, gaugeHeight, 0);
      gaugeGroup.add(topRim);

      const botRim = new THREE.Mesh(rimGeo, rimMat);
      botRim.rotation.x = Math.PI / 2;
      botRim.position.set(offsetX, 0.8, 0);
      gaugeGroup.add(botRim);

      scene.add(gaugeGroup);
      disposableExtras.push(cylGeo, cylMat, rimGeo, rimMat);
    }

    const resizeObserver = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || rect.width <= 0 || rect.height <= 0) return;
      camera.aspect = rect.width / rect.height;
      camera.updateProjectionMatrix();
      renderer.setSize(rect.width, rect.height);
    });
    resizeObserver.observe(container);

    let rafId = 0;
    const renderLoop = () => {
      if (autoRotateRef.current && !draggingRef.current.active) {
        targetOrbitRef.current.theta += 0.0032;
      }

      // Smooth damped interpolation
      const cur = currentOrbitRef.current;
      const tgt = targetOrbitRef.current;
      cur.theta += (tgt.theta - cur.theta) * 0.14;
      cur.phi += (tgt.phi - cur.phi) * 0.14;
      cur.distance += (tgt.distance - cur.distance) * 0.14;

      const targetY = Math.max(12, meshData.bounds.heightMm * 0.35);
      camera.position.x = cur.distance * Math.sin(cur.phi) * Math.cos(cur.theta);
      camera.position.y = targetY + cur.distance * Math.cos(cur.phi);
      camera.position.z = cur.distance * Math.sin(cur.phi) * Math.sin(cur.theta);
      camera.lookAt(0, targetY, 0);

      renderer.render(scene, camera);
      rafId = requestAnimationFrame(renderLoop);
    };
    renderLoop();

    const dom = renderer.domElement;
    const onPointerDown = (e: PointerEvent) => {
      draggingRef.current = { active: true, x: e.clientX, y: e.clientY };
      if (autoRotateRef.current) setAutoRotate(false);
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!draggingRef.current.active) return;
      const dx = e.clientX - draggingRef.current.x;
      const dy = e.clientY - draggingRef.current.y;
      draggingRef.current.x = e.clientX;
      draggingRef.current.y = e.clientY;
      targetOrbitRef.current.theta += dx * 0.011;
      targetOrbitRef.current.phi = Math.max(
        0.18,
        Math.min(1.48, targetOrbitRef.current.phi - dy * 0.011)
      );
    };
    const onPointerUp = () => {
      draggingRef.current.active = false;
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      targetOrbitRef.current.distance = Math.max(
        95,
        Math.min(540, targetOrbitRef.current.distance + e.deltaY * 0.22)
      );
    };

    dom.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    dom.addEventListener('wheel', onWheel, { passive: false });

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      dom.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      dom.removeEventListener('wheel', onWheel);

      scene.remove(toyMesh);
      if (gaugeGroup) scene.remove(gaugeGroup);
      geometry.dispose();
      material.dispose();
      pedestalGeo.dispose();
      pedestalMat.dispose();
      ringGeo.dispose();
      ringMat.dispose();
      disposableExtras.forEach((dObj) => dObj.dispose());
      renderer.dispose();
    };
  }, [meshData, safetyPassed, wireframe, swatchHex, showSafetyGauge]);

  return (
    <div className="atelier-card relative overflow-hidden rounded-2xl">
      {/* Top Floating Control Bar */}
      <div className="pointer-events-none absolute inset-x-3 top-3 z-10 flex flex-wrap items-center justify-between gap-2">
        {/* Left: PLA Filament Swatches */}
        <div className="pointer-events-auto flex items-center gap-1.5 rounded-full border border-[rgba(27,42,41,0.1)] bg-[#FFFEFB]/90 px-3 py-1.5 shadow-sm backdrop-blur-md">
          <span className="text-[11px] font-semibold text-[#5C6B68] mr-1">PLA 耗材</span>
          {PLA_SWATCHES.map((sw) => {
            const active = swatchHex === sw.hex && safetyPassed;
            return (
              <button
                key={sw.id}
                type="button"
                title={sw.label}
                aria-label={`切换耗材颜色：${sw.label}`}
                aria-pressed={active}
                onClick={() => setSwatchHex(sw.hex)}
                className={`h-5 w-5 rounded-full border transition-transform ${
                  active ? 'scale-115 ring-2 ring-[#1B2A29] ring-offset-1' : 'border-black/15 hover:scale-105'
                }`}
                style={{ backgroundColor: sw.css }}
              />
            );
          })}
        </div>

        {/* Right: View & Safety Gauge Controls */}
        <div className="pointer-events-auto flex flex-wrap items-center gap-1.5 rounded-full border border-[rgba(27,42,41,0.1)] bg-[#FFFEFB]/90 p-1 shadow-sm backdrop-blur-md">
          <button
            type="button"
            aria-pressed={showSafetyGauge}
            onClick={() => setShowSafetyGauge((v) => !v)}
            className={`inline-flex min-h-[30px] items-center gap-1 rounded-full px-2.5 text-[11px] font-bold transition-colors ${
              showSafetyGauge
                ? 'bg-[#B7791F] text-white'
                : 'text-[#1B2A29] hover:bg-[#EDE8DC]'
            }`}
          >
            <Cylinder className="h-3.5 w-3.5" aria-hidden="true" />
            Ø31.7mm 安全筒参照
          </button>

          <button
            type="button"
            aria-pressed={wireframe}
            onClick={() => setWireframe((w) => !w)}
            aria-label="切换线框视图"
            className={`inline-flex min-h-[30px] items-center gap-1 rounded-full px-2.5 text-[11px] font-semibold ${
              wireframe ? 'bg-[#1B2A29] text-white' : 'text-[#5C6B68] hover:bg-[#EDE8DC]'
            }`}
          >
            <Grid className="h-3.5 w-3.5" aria-hidden="true" />
            线框
          </button>

          <button
            type="button"
            aria-pressed={autoRotate}
            onClick={() => setAutoRotate((r) => !r)}
            aria-label={autoRotate ? '暂停旋转展示' : '开启旋转展示'}
            className="inline-flex h-[30px] w-[30px] items-center justify-center rounded-full text-[#5C6B68] hover:bg-[#EDE8DC]"
          >
            {autoRotate ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            onClick={resetCamera}
            aria-label="重置 3D 视角"
            className="inline-flex h-[30px] w-[30px] items-center justify-center rounded-full text-[#5C6B68] hover:bg-[#EDE8DC]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div
        ref={containerRef}
        className="h-[395px] w-full cursor-grab active:cursor-grabbing"
        aria-label="可交互 3D 玩教具模型摄影棚画布"
      />

      {/* Bottom Metric Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[rgba(27,42,41,0.08)] bg-[#FFFEFB] px-4 py-2 text-[11px] text-[#5C6B68]">
        <span className="tabular-nums">
          模型包络：<strong className="text-[#1B2A29]">{meshData.bounds.widthMm} × {meshData.bounds.depthMm} × {meshData.bounds.heightMm} mm</strong>
        </span>
        <div className="tabular-nums flex items-center gap-4">
          {showSafetyGauge && (
            <span className="font-semibold text-[#B7791F]">
              琥珀柱体 = GB 6675.2 小零件测试筒 (Ø31.7×57.1mm)
            </span>
          )}
          <span>三角面片：{meshData.triangleCount}</span>
          <span>实体体积：{meshData.estimatedVolumeCm3} cm³</span>
        </div>
      </div>
    </div>
  );
};
