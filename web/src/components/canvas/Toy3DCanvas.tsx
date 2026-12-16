import React, { useMemo, useState } from 'react';
import { clampToSafeParams, generateToyCAD, getDefaultMoldParams, MOLD_CATALOG } from '@shared/cad';
import type { MoldId, Toy3DOutput, ToyParams } from '@shared/types';
import {
  AlertTriangle,
  Box,
  ChevronDown,
  Clock,
  Coins,
  Download,
  FileText,
  Layers,
  ShieldCheck
} from 'lucide-react';
import { downloadTextFile, exportToyPrintGuideToWord } from '../../lib/exporters';
import { ThreeModelViewer } from '../cad/ThreeModelViewer';

interface Toy3DCanvasProps {
  toy: Toy3DOutput;
  printerBedMm: number;
  onUpdateToy: (next: Toy3DOutput) => void;
}

type SizePreset = 'small-safe' | 'standard' | 'classroom-large';

export const Toy3DCanvas: React.FC<Toy3DCanvasProps> = ({ toy, printerBedMm, onUpdateToy }) => {
  const [params, setParams] = useState<ToyParams>(() => toy.recommendedParams);
  const [moldId, setMoldId] = useState<MoldId>(toy.moldId);
  const [sizePreset, setSizePreset] = useState<SizePreset>('standard');
  const [viewMode, setViewMode] = useState<'3d' | '2d'>('3d');
  const [advancedOpen, setAdvancedOpen] = useState(false);

  // Sync if a new toy output arrives from chat
  React.useEffect(() => {
    setMoldId(toy.moldId);
    setParams(toy.recommendedParams);
    setSizePreset('standard');
  }, [toy.moldId, toy.recommendedParams]);

  const liveCad = useMemo(
    () => generateToyCAD(moldId, params, printerBedMm || 200),
    [moldId, params, printerBedMm]
  );

  const catalogItem = MOLD_CATALOG.find((m) => m.moldId === moldId) ?? MOLD_CATALOG[0];

  const handleSwitchMold = (nextId: MoldId) => {
    const nextMeta = MOLD_CATALOG.find((m) => m.moldId === nextId) ?? MOLD_CATALOG[0];
    const nextDefault = getDefaultMoldParams(nextId);
    const nextCad = generateToyCAD(nextId, nextDefault, printerBedMm || 200);
    setMoldId(nextId);
    setParams(nextDefault);
    setSizePreset('standard');
    onUpdateToy({
      ...toy,
      moldId: nextId,
      toyName: nextMeta.name,
      educationalValue: nextMeta.educationalValue,
      inclusivePlaySteps: nextMeta.inclusivePlaySteps,
      ruralAdaptationTips: nextMeta.ruralAdaptationTips,
      recommendedParams: nextDefault,
      cadResult: nextCad
    });
  };

  const applySizePreset = (preset: SizePreset) => {
    setSizePreset(preset);
    const base = getDefaultMoldParams(moldId);
    if (preset === 'small-safe') {
      setParams({
        ...base,
        widthMm: Math.min(200, Math.round(base.widthMm * 1.12)),
        depthMm: Math.min(200, Math.round(base.depthMm * 1.1)),
        featureSizeMm: Math.max(44, base.featureSizeMm + 6),
        thicknessMm: Math.max(9, base.thicknessMm + 2)
      });
    } else if (preset === 'classroom-large') {
      setParams({
        ...base,
        widthMm: Math.min(200, Math.round(base.widthMm * 1.22)),
        depthMm: Math.min(200, Math.round(base.depthMm * 1.18)),
        featureSizeMm: Math.max(42, base.featureSizeMm + 4)
      });
    } else {
      setParams(base);
    }
  };

  const currentToyForExport: Toy3DOutput = {
    ...toy,
    moldId,
    toyName: catalogItem.name,
    educationalValue: catalogItem.educationalValue,
    inclusivePlaySteps: catalogItem.inclusivePlaySteps,
    ruralAdaptationTips: catalogItem.ruralAdaptationTips,
    recommendedParams: params,
    cadResult: liveCad
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="space-y-2 border-b border-[rgba(24,34,32,0.08)] pb-5">
        <div className="text-[13px] font-semibold text-[#C2572E]">
          来源：{toy.sourceContext}
        </div>
        <h2 className="font-editorial text-2xl font-bold text-[#182220]">{catalogItem.name}</h2>
        <p className="text-[14.5px] text-[#52605D]">
          导出模型发给打印店或学校 3D 打印机就能制作（当前暂不硬件直连打印机）
        </p>

        {/* 5 Mold Switcher Pills */}
        <div className="no-print flex flex-wrap gap-2 pt-2">
          {MOLD_CATALOG.map((m) => {
            const active = m.moldId === moldId;
            return (
              <button
                key={m.moldId}
                type="button"
                aria-pressed={active}
                onClick={() => handleSwitchMold(m.moldId)}
                className={`min-h-[38px] rounded-full px-3.5 text-[13px] font-semibold transition-colors ${
                  active
                    ? 'bg-[#182220] text-white'
                    : 'bg-[#F5F3EE] text-[#182220] hover:bg-[#E7E3DA]'
                }`}
              >
                {m.name}
              </button>
            );
          })}
        </div>
      </div>

      {/* View Mode Tabs + Plain Safety Banner */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-full bg-[#F5F3EE] p-1">
            <button
              type="button"
              aria-pressed={viewMode === '3d'}
              onClick={() => setViewMode('3d')}
              className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full px-4 text-[13.5px] font-semibold transition-all ${
                viewMode === '3d' ? 'bg-white text-[#182220] shadow-2xs' : 'text-[#52605D]'
              }`}
            >
              <Box className="h-4 w-4" aria-hidden="true" />
              立体预览 (3D)
            </button>
            <button
              type="button"
              aria-pressed={viewMode === '2d'}
              onClick={() => setViewMode('2d')}
              className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full px-4 text-[13.5px] font-semibold transition-all ${
                viewMode === '2d' ? 'bg-white text-[#182220] shadow-2xs' : 'text-[#52605D]'
              }`}
            >
              <Layers className="h-4 w-4" aria-hidden="true" />
              打印尺寸图 (2D)
            </button>
          </div>

          {/* Plain-Chinese Safety Guarantee */}
          <div
            className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[13px] font-semibold ${
              liveCad.safety.passed
                ? 'bg-[#E9F3EE] text-[#1E5641]'
                : 'bg-[#FEF2F2] text-[#B91C1C]'
            }`}
          >
            {liveCad.safety.passed ? (
              <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <span>
              {liveCad.safety.passed
                ? '已过国标防误吞检测 · 宝宝放不进嘴里'
                : '部分零件偏小，请点下方恢复安全大小'}
            </span>
          </div>
        </div>

        {/* 3D / 2D Stage */}
        {viewMode === '3d' ? (
          <ThreeModelViewer meshData={liveCad.mesh} safetyPassed={liveCad.safety.passed} />
        ) : (
          <div
            className="surface-card overflow-hidden rounded-2xl bg-white p-3 [&>svg]:h-auto [&>svg]:w-full"
            dangerouslySetInnerHTML={{ __html: liveCad.blueprintSvg }}
          />
        )}
      </div>

      {/* Symmetrical Balanced Bottom 2-Column Section (Zero empty corner voids!) */}
      <div className="grid grid-cols-1 gap-5 md:grid-cols-2 items-stretch">
        {/* Left: Teacher-Friendly Size + Cost + Downloads */}
        <section className="surface-card flex flex-col justify-between rounded-2xl p-5 space-y-4">
          <div className="space-y-4">
            <h3 className="font-editorial text-lg font-bold text-[#182220]">
              1. 选大小与下载图纸
            </h3>

            {/* 3 Plain-Language Size Buttons */}
            <div className="space-y-2">
              <div className="text-[13.5px] font-semibold text-[#52605D]">给哪个班用？选一个挡位就行</div>
              <div className="grid grid-cols-3 gap-2">
                {[
                  { id: 'small-safe' as SizePreset, label: '小班加厚款', sub: '更防吞好抓' },
                  { id: 'standard' as SizePreset, label: '标准教学款', sub: '推荐常规用' },
                  { id: 'classroom-large' as SizePreset, label: '大号展示款', sub: '老师台前用' }
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={sizePreset === opt.id}
                    onClick={() => applySizePreset(opt.id)}
                    className={`min-h-[54px] rounded-xl border px-2 py-2 text-center transition-colors ${
                      sizePreset === opt.id
                        ? 'border-[#1E5641] bg-[#E9F3EE] text-[#1E5641]'
                        : 'border-[rgba(24,34,32,0.1)] bg-[#FAF9F6] text-[#182220] hover:bg-[#F0EDE6]'
                    }`}
                  >
                    <div className="text-[13.5px] font-bold">{opt.label}</div>
                    <div className="text-[12px] opacity-80">{opt.sub}</div>
                  </button>
                ))}
              </div>
            </div>

            {/* Plain Cost & Time Strip */}
            <div className="grid grid-cols-2 gap-3 rounded-xl bg-[#FAF9F6] p-3.5 border border-[rgba(24,34,32,0.06)]">
              <div className="flex items-center gap-2.5">
                <Coins className="h-5 w-5 text-[#1E5641] shrink-0" aria-hidden="true" />
                <div>
                  <div className="text-[12.5px] text-[#52605D]">预计材料费</div>
                  <div className="tabular-nums text-[16px] font-bold text-[#182220]">
                    约 ¥{liveCad.costEstimate.materialCostYuan}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2.5">
                <Clock className="h-5 w-5 text-[#C2572E] shrink-0" aria-hidden="true" />
                <div>
                  <div className="text-[12.5px] text-[#52605D]">常规打印耗时</div>
                  <div className="tabular-nums text-[16px] font-bold text-[#182220]">
                    约 {liveCad.costEstimate.printTimeHours} 小时
                  </div>
                </div>
              </div>
            </div>

            <div className="rounded-xl bg-[#E9F3EE]/55 p-3 text-[13px] leading-relaxed text-[#182220]">
              <span className="font-bold text-[#1E5641]">老师怎么打印？</span>
              <span>点下面两个按钮把文件保存下来，直接微信发给有 3D 打印机的学校创客室或打印店即可，推荐使用环保 PLA 耗材。</span>
            </div>

            {!liveCad.safety.passed && (
              <div className="rounded-xl bg-[#FEF2F2] p-3 text-[13px] text-[#B91C1C] space-y-2">
                {liveCad.safety.violations.map((v, i) => (
                  <div key={i}>• {v.message}</div>
                ))}
                <button
                  type="button"
                  onClick={() => setParams(clampToSafeParams(moldId, params, printerBedMm || 200))}
                  className="rounded-lg bg-[#B91C1C] px-3 py-1.5 text-[12.5px] font-semibold text-white"
                >
                  一键放大到安全尺寸
                </button>
              </div>
            )}
          </div>

          <div className="space-y-2.5 pt-2">
            <button
              type="button"
              disabled={!liveCad.safety.passed}
              onClick={() =>
                downloadTextFile(`${catalogItem.name}-${moldId}.stl`, liveCad.stlText, 'model/stl')
              }
              className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-[#1E5641] px-4 text-[14.5px] font-semibold text-white hover:bg-[#174433] disabled:opacity-45"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              下载 3D 打印图纸 (.STL)
            </button>

            <button
              type="button"
              onClick={() => exportToyPrintGuideToWord(currentToyForExport)}
              className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl border border-[rgba(24,34,32,0.14)] bg-white px-4 text-[14px] font-semibold text-[#182220] hover:bg-[#F5F3EE]"
            >
              <FileText className="h-4 w-4 text-[#C2572E]" aria-hidden="true" />
              下载打印委托单与玩法说明 (.doc)
            </button>
          </div>
        </section>

        {/* Right: Classroom Play Steps + Rural DIY Fallback */}
        <section className="surface-card flex flex-col justify-between rounded-2xl p-5 space-y-4">
          <div className="space-y-3">
            <h3 className="font-editorial text-lg font-bold text-[#182220]">
              2. 拿回班里怎么带全班玩
            </h3>
            <p className="text-[14px] text-[#52605D]">{catalogItem.educationalValue}</p>
            <ol className="space-y-2">
              {catalogItem.inclusivePlaySteps.map((step, i) => (
                <li key={i} className="rounded-xl bg-[#FAF9F6] px-3.5 py-2.5 text-[14px] text-[#182220]">
                  {step}
                </li>
              ))}
            </ol>
          </div>

          <div className="rounded-xl border border-[#C2572E]/20 bg-[#FCF0EA]/70 p-3.5 text-[13.5px] text-[#182220]">
            <span className="font-bold text-[#C2572E]">暂时没条件打印时的身边替代法：</span>
            <span>{catalogItem.ruralAdaptationTips}</span>
          </div>
        </section>
      </div>

      {/* Collapsible Engineering Sliders & OpenSCAD Export */}
      <div className="rounded-2xl border border-[rgba(24,34,32,0.08)] bg-white">
        <button
          type="button"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((v) => !v)}
          className="flex min-h-[48px] w-full items-center justify-between px-5 text-[14px] font-semibold text-[#52605D] hover:text-[#182220]"
        >
          <span>高级设置：微调毫米尺寸、纹理风格与工程源码 (.SCAD / .SVG)</span>
          <ChevronDown
            className={`h-4 w-4 transition-transform ${advancedOpen ? 'rotate-180' : ''}`}
            aria-hidden="true"
          />
        </button>

        {advancedOpen && (
          <div className="border-t border-[rgba(24,34,32,0.08)] p-5 space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <div className="flex justify-between text-[13px] mb-1">
                  <span>底板总宽</span>
                  <span className="tabular-nums font-bold">{params.widthMm} mm</span>
                </div>
                <input
                  type="range"
                  min={100}
                  max={210}
                  step={5}
                  value={params.widthMm}
                  onChange={(e) => setParams({ ...params, widthMm: Number(e.target.value) })}
                  className="atelier-slider w-full"
                />
              </div>

              <div>
                <div className="flex justify-between text-[13px] mb-1">
                  <span>独立件尺寸（防吞安全线 ≥35mm）</span>
                  <span className="tabular-nums font-bold">{params.featureSizeMm} mm</span>
                </div>
                <input
                  type="range"
                  min={28}
                  max={65}
                  step={1}
                  value={params.featureSizeMm}
                  onChange={(e) => setParams({ ...params, featureSizeMm: Number(e.target.value) })}
                  className="atelier-slider w-full"
                />
              </div>

              <div>
                <div className="flex justify-between text-[13px] mb-1">
                  <span>底板厚度（安全线 ≥2.5mm）</span>
                  <span className="tabular-nums font-bold">{params.thicknessMm} mm</span>
                </div>
                <input
                  type="range"
                  min={2}
                  max={14}
                  step={1}
                  value={params.thicknessMm}
                  onChange={(e) => setParams({ ...params, thicknessMm: Number(e.target.value) })}
                  className="atelier-slider w-full"
                />
              </div>

              <div>
                <div className="flex justify-between text-[13px] mb-1">
                  <span>模块组数</span>
                  <span className="tabular-nums font-bold">{params.featureCount} 组</span>
                </div>
                <input
                  type="range"
                  min={2}
                  max={6}
                  step={1}
                  value={params.featureCount}
                  onChange={(e) => setParams({ ...params, featureCount: Number(e.target.value) })}
                  className="atelier-slider w-full"
                />
              </div>
            </div>

            {moldId === 'tactile_board' && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13px] font-semibold text-[#52605D]">触觉纹理：</span>
                {(
                  [
                    { id: 'dots', label: '圆点阵' },
                    { id: 'stripes', label: '条纹棱' },
                    { id: 'waves', label: '波浪阶' }
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    aria-pressed={(params.textureStyle ?? 'dots') === t.id}
                    onClick={() => setParams({ ...params, textureStyle: t.id })}
                    className={`min-h-[34px] rounded-full px-3 text-[13px] font-semibold ${
                      (params.textureStyle ?? 'dots') === t.id
                        ? 'bg-[#182220] text-white'
                        : 'bg-[#F5F3EE] text-[#182220]'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            )}

            <div className="flex flex-wrap gap-2.5 border-t border-[rgba(24,34,32,0.08)] pt-3">
              <button
                type="button"
                onClick={() =>
                  downloadTextFile(`${moldId}-blueprint.svg`, liveCad.blueprintSvg, 'image/svg+xml')
                }
                className="min-h-[38px] rounded-xl border border-[rgba(24,34,32,0.12)] px-3.5 text-[13px] font-semibold text-[#182220] hover:bg-[#F5F3EE]"
              >
                下载 2D 工程图 (.SVG)
              </button>
              <button
                type="button"
                onClick={() =>
                  downloadTextFile(`${moldId}-parametric.scad`, liveCad.scadText, 'text/plain')
                }
                className="min-h-[38px] rounded-xl border border-[rgba(24,34,32,0.12)] px-3.5 text-[13px] font-semibold text-[#182220] hover:bg-[#F5F3EE]"
              >
                下载 OpenSCAD 源码 (.SCAD)
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
