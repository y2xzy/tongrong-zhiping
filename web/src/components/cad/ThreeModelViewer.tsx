import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { Grid, RotateCcw } from 'lucide-react';
import type { MeshData } from '@shared/types';

interface ThreeModelViewerProps {
  meshData: MeshData;
  safetyPassed: boolean;
}

export const ThreeModelViewer: React.FC<ThreeModelViewerProps> = ({ meshData, safetyPassed }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [wireframe, setWireframe] = useState(false);

  const rotationRef = useRef({ theta: 0.72, phi: 0.92, distance: 260 });
  const draggingRef = useRef<{ active: boolean; x: number; y: number }>({
    active: false,
    x: 0,
    y: 0
  });

  const resetCamera = () => {
    const maxDim = Math.max(meshData.bounds.widthMm, meshData.bounds.depthMm, meshData.bounds.heightMm, 120);
    rotationRef.current = { theta: 0.72, phi: 0.92, distance: maxDim * 1.65 };
  };

  useEffect(() => {
    const maxDim = Math.max(meshData.bounds.widthMm, meshData.bounds.depthMm, meshData.bounds.heightMm, 120);
    rotationRef.current.distance = maxDim * 1.65;
  }, [meshData.moldId, meshData.bounds.widthMm, meshData.bounds.depthMm, meshData.bounds.heightMm]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#F8FAFC');

    const width = container.clientWidth || 480;
    const height = container.clientHeight || 320;
    const camera = new THREE.PerspectiveCamera(42, width / height, 1, 2000);

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    // Lighting
    const ambient = new THREE.AmbientLight(0xffffff, 0.78);
    scene.add(ambient);

    const dirLight1 = new THREE.DirectionalLight(0xffffff, 0.85);
    dirLight1.position.set(160, 220, 180);
    scene.add(dirLight1);

    const dirLight2 = new THREE.DirectionalLight(0x99f6e4, 0.4);
    dirLight2.position.set(-140, 100, -140);
    scene.add(dirLight2);

    // Build print-bed reference grid (200x200mm)
    const grid = new THREE.GridHelper(220, 22, 0xcbd5e1, 0xe2e8f0);
    scene.add(grid);

    // Convert CAD coordinates (Z-up) to Three.js (Y-up) and center on bed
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
      color: safetyPassed ? 0x155e63 : 0xdc2626,
      roughness: 0.42,
      metalness: 0.08,
      wireframe,
      side: THREE.DoubleSide
    });

    const mesh = new THREE.Mesh(geometry, material);
    scene.add(mesh);

    const updateCamera = () => {
      const { theta, phi, distance } = rotationRef.current;
      const targetY = meshData.bounds.heightMm * 0.35;
      camera.position.x = distance * Math.sin(phi) * Math.cos(theta);
      camera.position.y = targetY + distance * Math.cos(phi);
      camera.position.z = distance * Math.sin(phi) * Math.sin(theta);
      camera.lookAt(0, targetY, 0);
    };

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
      updateCamera();
      renderer.render(scene, camera);
      rafId = requestAnimationFrame(renderLoop);
    };
    renderLoop();

    const dom = renderer.domElement;
    const onPointerDown = (e: PointerEvent) => {
      draggingRef.current = { active: true, x: e.clientX, y: e.clientY };
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!draggingRef.current.active) return;
      const dx = e.clientX - draggingRef.current.x;
      const dy = e.clientY - draggingRef.current.y;
      draggingRef.current.x = e.clientX;
      draggingRef.current.y = e.clientY;
      rotationRef.current.theta += dx * 0.01;
      rotationRef.current.phi = Math.max(0.2, Math.min(1.48, rotationRef.current.phi - dy * 0.01));
    };
    const onPointerUp = () => {
      draggingRef.current.active = false;
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      rotationRef.current.distance = Math.max(
        90,
        Math.min(520, rotationRef.current.distance + e.deltaY * 0.2)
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

      scene.remove(mesh);
      geometry.dispose();
      material.dispose();
      grid.geometry.dispose();
      if (Array.isArray(grid.material)) {
        grid.material.forEach((m) => m.dispose());
      } else {
        grid.material.dispose();
      }
      renderer.dispose();
    };
  }, [meshData, safetyPassed, wireframe]);

  return (
    <div className="relative overflow-hidden rounded-2xl border border-[#E7E2D8] bg-[#F8FAFC]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E7E2D8] bg-white px-3.5 py-2">
        <span className="text-xs font-bold text-[#1C252C]">
          实时 3D 模型预览（鼠标拖拽旋转 · 滚轮缩放 · 共 {meshData.triangleCount} 三角面片）
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-pressed={wireframe}
            onClick={() => setWireframe((w) => !w)}
            className={`inline-flex min-h-[32px] items-center gap-1 rounded-lg border px-2.5 text-xs font-semibold ${
              wireframe
                ? 'border-[#155E63] bg-[#155E63] text-white'
                : 'border-[#E7E2D8] bg-white text-[#52606D]'
            }`}
          >
            <Grid className="h-3.5 w-3.5" aria-hidden="true" />
            {wireframe ? '实体视图' : '线框检查'}
          </button>
          <button
            type="button"
            onClick={resetCamera}
            aria-label="重置 3D 预览视角"
            className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[#E7E2D8] bg-white px-2.5 text-xs font-semibold text-[#52606D] hover:bg-[#FAF8F4]"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            重置视角
          </button>
        </div>
      </div>

      <div
        ref={containerRef}
        className="h-[310px] w-full cursor-grab active:cursor-grabbing"
        aria-label="可交互 3D 玩教具模型画布"
      />

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E7E2D8] bg-white px-3.5 py-1.5 text-[11px] text-[#52606D]">
        <span>
          包络尺寸：{meshData.bounds.widthMm} × {meshData.bounds.depthMm} × {meshData.bounds.heightMm} mm
        </span>
        <span>实体近似体积：{meshData.estimatedVolumeCm3} cm³</span>
      </div>
    </div>
  );
};
