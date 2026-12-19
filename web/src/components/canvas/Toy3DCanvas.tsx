import React, { useEffect, useMemo, useState } from 'react';
import { clampToSafeParams, generateToyCAD, getDefaultMoldParams, getSizePresetParams, MOLD_CATALOG, type SizePreset } from '@shared/cad';
import type { MoldId, Toy3DOutput, ToyParams } from '@shared/types';
import {
  AlertTriangle,
  BookOpen,
  Box,
  ChevronDown,
  Clock,
  Coins,
  Download,
  FileText,
  Layers,
  ShieldCheck,
  Wrench
} from 'lucide-react';
import { downloadTextFile, exportToyPrintGuideToWord } from '../../lib/exporters';
import { ThreeModelViewer } from '../cad/ThreeModelViewer';
import { LayerLinesBadge } from '../common/HainanAccents';

interface Toy3DCanvasProps {
  toy: Toy3DOutput;
  printerBedMm: number;
  onUpdateToy: (next: Toy3DOutput) => void;
  onGenerateCompanionActivity: (toy: Toy3DOutput) => void;
  onToast: (msg: string) => void;
}

const MOLD_WORKSHOP_META: Record<MoldId, { scene: string; difficulty: string }> = {
  tactile_board: { scene: '小/中班科学感知、触觉防卫安抚', difficulty: '入门易打 · 平放无需支撑' },
  emotion_wheel: { scene: '入园问好、情绪冷静角、同伴冲突沟通', difficulty: '入门易打 · 底座一体成型' },
  adaptive_pegboard: { scene: '精细动作训练、颜色数量配对活动', difficulty: '常规易打 · 建议先打 1 套试公差' },
  visual_schedule: { scene: '入园/进餐/午睡/游戏切换预告', difficulty: '入门易打 · 滑块免胶水卡扣' },
  shape_sorter: { scene: '几何图形认知、手眼协调配对', difficulty: '常规易打 · 拿取件已放大防吞' },
  grip_helper: { scene: '进餐握勺撒饭、美工握笔抓握无力', difficulty: '入门易打 · 加厚一体耐摔' },
  calm_maze: { scene: '教室 1㎡ 冷静角、冲动前兆深呼吸降温', difficulty: '入门易打 · 零脱落小件安全板' },
  turn_token_tray: { scene: '建构/桌面区角防抢玩具、双人轮流等待', difficulty: '常规易打 · 大推块 ≥42mm 防吞' }
};

const TOY_SCENE_CATEGORY: Record<MoldId, string> = {
  tactile_board: '触觉感知',
  emotion_wheel: '情绪安抚',
  adaptive_pegboard: '精细动作',
  visual_schedule: '轮流规则',
  shape_sorter: '精细动作',
  grip_helper: '精细动作',
  calm_maze: '情绪安抚',
  turn_token_tray: '轮流规则'
};

const TOY_SHORT_NAME: Record<MoldId, string> = {
  tactile_board: '触觉板',
  emotion_wheel: '情绪轮',
  adaptive_pegboard: '插柱盘',
  visual_schedule: '日程板',
  shape_sorter: '形状盘',
  grip_helper: '握柄套',
  calm_maze: '安静板',
  turn_token_tray: '轮流盘'
};

export const Toy3DCanvas: React.FC<Toy3DCanvasProps> = ({
  toy,
  printerBedMm,
  onUpdateToy,
  onGenerateCompanionActivity,
  onToast
}) => {
  const effectiveBed = printerBedMm || 200;
  const { moldId } = toy;
  const [sizePreset, setSizePreset] = useState<SizePreset>('standard');
  const [viewMode, setViewMode] = useState<'3d' | '2d'>('3d');
  const [advancedOpen, setAdvancedOpen] = useState(false);

  useEffect(() => {
    setSizePreset('standard');
  }, [toy.moldId]);

  const liveCad = useMemo(
    () => generateToyCAD(moldId, toy.recommendedParams, effectiveBed),
    [moldId, toy.recommendedParams, effectiveBed]
  );
  const { params } = liveCad;

  const catalogItem = MOLD_CATALOG.find((m) => m.moldId === moldId) ?? MOLD_CATALOG[0];
  const workshopMeta = MOLD_WORKSHOP_META[moldId];

  const syncToyParams = (nextParams: ToyParams, nextMold: MoldId = moldId) => {
    const nextMeta = MOLD_CATALOG.find((m) => m.moldId === nextMold) ?? MOLD_CATALOG[0];
    const nextCad = generateToyCAD(nextMold, nextParams, effectiveBed);
    onUpdateToy({
      ...toy,
      moldId: nextMold,
      toyName: nextMeta.name,
      educationalValue: nextMeta.educationalValue,
      inclusivePlaySteps: nextMeta.inclusivePlaySteps,
      ruralAdaptationTips: nextMeta.ruralAdaptationTips,
      recommendedParams: nextCad.params,
      cadResult: nextCad
    });
  };

  const handleSwitchMold = (nextId: MoldId) => {
    const nextDefault = getDefaultMoldParams(nextId);
    setSizePreset('standard');
    syncToyParams(nextDefault, nextId);
  };

  const applySizePreset = (preset: SizePreset) => {
    setSizePreset(preset);
    syncToyParams(getSizePresetParams(moldId, preset, effectiveBed));
  };

  const currentToyForExport: Toy3DOutput = {
    ...toy,
    moldId,
    toyName: catalogItem.name,
    // 只使用玩教具成果自身的 ageGroup（生成时来自当前会话已确认班型），不再回退全局默认班型
    ageGroup: toy.ageGroup,
    educationalValue: catalogItem.educationalValue,
    inclusivePlaySteps: catalogItem.inclusivePlaySteps,
    ruralAdaptationTips: catalogItem.ruralAdaptationTips,
    recommendedParams: params,
    cadResult: liveCad
  };

  return (
    <div className="@container/atelier space-y-6">
      <div className="relative space-y-2.5 border-b border-[rgba(28,43,37,0.08)] pb-5">
        <LayerLinesBadge className="absolute right-0 top-0 h-9 w-28" />
        <div className="text-[13px] font-semibold text-[#367699]">
          玩教具小工坊 · 按当前活动需求生成的防误吞融合玩教具
        </div>
        <h2 className="font-editorial text-2xl font-bold text-[#1C2B25] pr-24">
          {catalogItem.name}
        </h2>
        <p className="text-[14px] text-[#53635C]">来源需求：{toy.sourceContext}</p>

        <div className="no-print grid grid-cols-2 gap-2 pt-2 @md/atelier:grid-cols-4">
          {MOLD_CATALOG.map((m) => {
            const active = m.moldId === moldId;
            return (
              <button
                key={m.moldId}
                type="button"
                aria-pressed={active}
                onClick={() => handleSwitchMold(m.moldId)}
                className={`min-h-[44px] rounded-xl border px-2.5 text-left transition-colors ${
                  active
                    ? 'border-[#2B6E57] bg-[#E5F2EC] text-[#1C2B25]'
                    : 'border-[rgba(28,43,37,0.10)] bg-white text-[#1C2B25] hover:border-[#2B6E57]/45'
                }`}
              >
                <span className="block text-[11px] font-medium text-[#53635C]">
                  {TOY_SCENE_CATEGORY[m.moldId]}
                </span>
                <span className="mt-0.5 block truncate text-[13px] font-semibold">
                  {TOY_SHORT_NAME[m.moldId]}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 3D / 2D Preview Stage + Safety Check */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-xl bg-[#F2EDE2] p-1">
            <button
              type="button"
              aria-pressed={viewMode === '3d'}
              onClick={() => setViewMode('3d')}
              className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-4 text-[13.5px] font-semibold transition-all ${
                viewMode === '3d' ? 'bg-white text-[#1C2B25] shadow-2xs' : 'text-[#53635C]'
              }`}
            >
              <Box className="h-4 w-4" aria-hidden="true" />
              立体预览 (3D)
            </button>
            <button
              type="button"
              aria-pressed={viewMode === '2d'}
              onClick={() => setViewMode('2d')}
              className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-4 text-[13.5px] font-semibold transition-all ${
                viewMode === '2d' ? 'bg-white text-[#1C2B25] shadow-2xs' : 'text-[#53635C]'
              }`}
            >
              <Layers className="h-4 w-4" aria-hidden="true" />
              工程尺寸图纸 (2D)
            </button>
          </div>

          <div
            className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-[13px] font-semibold ${
              liveCad.safety.passed
                ? 'bg-[#E5F2EC] text-[#2B6E57]'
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
                ? '已过国标防误吞检测 · 独立件 ≥35mm'
                : '部分零件偏小或超热床，请点下方一键修正'}
            </span>
          </div>
        </div>

        {viewMode === '3d' ? (
          <ThreeModelViewer meshData={liveCad.mesh} safetyPassed={liveCad.safety.passed} />
        ) : (
          <div
            className="surface-card overflow-hidden rounded-2xl bg-white p-3 [&>svg]:h-auto [&>svg]:w-full"
            dangerouslySetInnerHTML={{ __html: liveCad.blueprintSvg }}
          />
        )}
      </div>

      <section className="overflow-hidden rounded-xl border border-[rgba(28,43,37,0.10)] bg-white">
        <div className="grid grid-cols-2 @md/atelier:grid-cols-4">
          <div className="border-b border-r border-[rgba(28,43,37,0.08)] p-3 @md/atelier:border-b-0">
            <div className="whitespace-nowrap text-[12px] font-semibold text-[#53635C]">适用场景</div>
            <div className="mt-1 text-[13px] leading-relaxed text-[#1C2B25]">{workshopMeta.scene}</div>
          </div>
          <div className="border-b border-[rgba(28,43,37,0.08)] p-3 @md/atelier:border-b-0 @md/atelier:border-r">
            <div className="flex items-center gap-1 whitespace-nowrap text-[12px] font-semibold text-[#53635C]">
              <Wrench className="h-3 w-3 shrink-0 text-[#367699]" aria-hidden="true" />
              制作难度
            </div>
            <div className="min-w-0 [word-break:keep-all] [overflow-wrap:normal]">
              {workshopMeta.difficulty.includes(' · ') ? (
                <>
                  <span className="block whitespace-nowrap">{workshopMeta.difficulty.split(' · ')[0]}</span>
                  <span className="block whitespace-nowrap">{workshopMeta.difficulty.split(' · ').slice(1).join(' · ')}</span>
                </>
              ) : (
                <span className="block">{workshopMeta.difficulty}</span>
              )}
            </div>
          </div>
          <div className="border-r border-[rgba(28,43,37,0.08)] p-3">
            <div className="flex items-center gap-1 whitespace-nowrap text-[12px] font-semibold text-[#53635C]">
              <Coins className="h-3 w-3 shrink-0 text-[#2B6E57]" aria-hidden="true" />
              PLA 耗材与成本
            </div>
            <div className="tabular-nums mt-1 whitespace-nowrap text-[13px] font-semibold text-[#1C2B25]">
              ¥{liveCad.costEstimate.materialCostYuan} / {liveCad.costEstimate.weightGrams}g
            </div>
          </div>
          <div className="p-3">
            <div className="flex items-center gap-1 whitespace-nowrap text-[12px] font-semibold text-[#53635C]">
              <Clock className="h-3 w-3 shrink-0 text-[#C96432]" aria-hidden="true" />
              参考耗时
            </div>
            <div className="tabular-nums mt-1 whitespace-nowrap text-[13px] font-semibold text-[#1C2B25]">
              约 {liveCad.costEstimate.printTimeHours} 小时
            </div>
          </div>
        </div>
        <div className="border-t border-[rgba(28,43,37,0.08)] bg-[#FBF8F2] px-3 py-2 text-[12px] leading-relaxed text-[#53635C]">
          打印注意事项：使用环保无味 PLA；打印后用细砂纸轻磨边角，检查独立件尺寸后再进班。
        </div>
      </section>

      {/* Size Presets + Core Action Buttons */}
      <section className="surface-card rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[16px] font-bold text-[#1C2B25]">选择尺寸挡位并带走图纸</h3>
          </div>

          <div className="flex flex-wrap gap-2">
            {[
              { id: 'small-safe' as SizePreset, label: '小班加厚款' },
              { id: 'standard' as SizePreset, label: '标准教学款' },
              { id: 'classroom-large' as SizePreset, label: '大号展示款' }
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={sizePreset === opt.id}
                onClick={() => applySizePreset(opt.id)}
                className={`min-h-[36px] rounded-xl border px-3.5 text-[13px] font-semibold transition-colors ${
                  sizePreset === opt.id
                    ? 'border-[#2B6E57] bg-[#E5F2EC] text-[#2B6E57]'
                    : 'border-[rgba(28,43,37,0.12)] bg-[#FBF8F2] text-[#1C2B25]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {!liveCad.safety.passed && (
          <div className="rounded-xl bg-[#FEF2F2] p-3 text-[13px] text-[#B91C1C] space-y-2">
            {liveCad.safety.violations.map((v, i) => (
              <div key={i}>• {v.message}</div>
            ))}
            <button
              type="button"
              onClick={() => syncToyParams(clampToSafeParams(moldId, params, effectiveBed))}
              className="rounded-lg bg-[#B91C1C] px-3.5 py-1.5 text-[12.5px] font-semibold text-white"
            >
              一键恢复安全尺寸
            </button>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!liveCad.safety.passed}
            onClick={() => {
              downloadTextFile(`${catalogItem.name}-${moldId}.stl`, liveCad.stlText, 'model/stl');
              onToast(`已导出可切片文件 ${catalogItem.name}-${moldId}.stl`);
            }}
            className="order-1 inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg bg-[#2B6E57] px-4 text-[13.5px] font-semibold whitespace-nowrap text-white hover:bg-[#215744] disabled:opacity-45"
          >
            <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
            下载 .STL 图纸
          </button>
          <button
            type="button"
            onClick={() => setViewMode((v) => (v === '2d' ? '3d' : '2d'))}
            className="inline-flex min-h-[38px] items-center justify-center gap-1 rounded-lg border border-[rgba(28,43,37,0.12)] bg-white px-3 text-[12.5px] font-semibold whitespace-nowrap text-[#1C2B25] hover:bg-[#F5F1E7]"
          >
            <Layers className="h-3.5 w-3.5 shrink-0 text-[#367699]" aria-hidden="true" />
            {viewMode === '2d' ? '切回 3D 预览' : '查看图纸'}
          </button>
          <button
            type="button"
            onClick={() => {
              exportToyPrintGuideToWord(currentToyForExport);
              onToast(`已下载《${catalogItem.name}-3D打印委托与玩法单.doc》`);
            }}
            className="inline-flex min-h-[38px] items-center justify-center gap-1 rounded-lg border border-[rgba(28,43,37,0.12)] bg-white px-3 text-[12.5px] font-semibold whitespace-nowrap text-[#1C2B25] hover:bg-[#F5F1E7]"
          >
            <FileText className="h-3.5 w-3.5 shrink-0 text-[#C96432]" aria-hidden="true" />
            下载打印说明
          </button>
          <button
            type="button"
            onClick={() => onGenerateCompanionActivity(currentToyForExport)}
            className="inline-flex min-h-[38px] items-center justify-center gap-1 rounded-lg border border-[rgba(28,43,37,0.12)] bg-white px-3 text-[12.5px] font-semibold whitespace-nowrap text-[#1C2B25] hover:bg-[#F5F1E7]"
          >
            <BookOpen className="h-3.5 w-3.5 shrink-0 text-[#2B6E57]" aria-hidden="true" />
            生成配套活动
          </button>
        </div>
      </section>

      {/* Play Steps + Rural DIY Fallback */}
      <section className="surface-card rounded-2xl p-5 space-y-4">
        <h3 className="text-[17px] font-bold text-[#1C2B25]">拿回班里怎么带全班玩</h3>
        <p className="text-[14px] text-[#53635C]">{catalogItem.educationalValue}</p>
        <ol className="space-y-2">
          {catalogItem.inclusivePlaySteps.map((step, i) => (
            <li key={i} className="rounded-xl bg-[#FBF8F2] px-4 py-3 text-[14px] text-[#1C2B25]">
              {step}
            </li>
          ))}
        </ol>
        <div className="rounded-xl border border-[#C96432]/20 bg-[#FCF0E8]/75 p-4 text-[14px] text-[#1C2B25]">
          <span className="font-bold text-[#A2471B]">暂时没条件打印时的乡村身边替代法：</span>
          <span>{catalogItem.ruralAdaptationTips}</span>
        </div>
      </section>

      {/* Collapsible Millimeter Controls */}
      <div className="rounded-2xl border border-[rgba(28,43,37,0.09)] bg-white">
        <button
          type="button"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((v) => !v)}
          className="flex min-h-[48px] w-full items-center justify-between px-5 text-[14px] font-semibold text-[#53635C] hover:text-[#1C2B25]"
        >
          <span>高级微调：毫米尺寸、纹理与源码 (.SVG / .SCAD)</span>
          <ChevronDown
            className={`h-4 w-4 transition-transform ${advancedOpen ? 'rotate-180' : ''}`}
            aria-hidden="true"
          />
        </button>

        {advancedOpen && (
          <div className="border-t border-[rgba(28,43,37,0.08)] p-5 space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <div className="flex justify-between text-[13px] mb-1">
                  <span>成品总宽（热床上限 {effectiveBed} mm）</span>
                  <span className="tabular-nums font-bold">{params.widthMm} mm</span>
                </div>
                <input
                  type="range"
                  min={Math.min(90, effectiveBed)}
                  max={effectiveBed}
                  step={1}
                  value={params.widthMm}
                  onChange={(e) => syncToyParams({ ...params, widthMm: Number(e.target.value) })}
                  className="atelier-slider w-full"
                />
              </div>

              <div>
                <div className="flex justify-between text-[13px] mb-1">
                  <span>独立件尺寸（安全线 ≥35mm）</span>
                  <span className="tabular-nums font-bold">{params.featureSizeMm} mm</span>
                </div>
                <input
                  type="range"
                  min={28}
                  max={65}
                  step={1}
                  value={params.featureSizeMm}
                  onChange={(e) => syncToyParams({ ...params, featureSizeMm: Number(e.target.value) })}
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
                  onChange={(e) => syncToyParams({ ...params, thicknessMm: Number(e.target.value) })}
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
                  onChange={(e) => syncToyParams({ ...params, featureCount: Number(e.target.value) })}
                  className="atelier-slider w-full"
                />
              </div>
            </div>

            {moldId === 'tactile_board' && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13px] font-semibold text-[#53635C]">触觉纹理：</span>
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
                    onClick={() => syncToyParams({ ...params, textureStyle: t.id })}
                    className={`min-h-[34px] rounded-lg px-3 text-[13px] font-semibold ${
                      (params.textureStyle ?? 'dots') === t.id
                        ? 'bg-[#2B6E57] text-white'
                        : 'bg-[#F5F1E7] text-[#1C2B25]'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            )}

            <div className="flex flex-wrap gap-2.5 border-t border-[rgba(28,43,37,0.08)] pt-3">
              <button
                type="button"
                onClick={() => {
                  downloadTextFile(`${moldId}-blueprint.svg`, liveCad.blueprintSvg, 'image/svg+xml');
                  onToast('已下载 2D 工程图纸 (.SVG)');
                }}
                className="min-h-[38px] rounded-xl border border-[rgba(28,43,37,0.12)] px-4 text-[13px] font-semibold text-[#1C2B25] hover:bg-[#F5F1E7]"
              >
                下载 2D 工程图 (.SVG)
              </button>
              <button
                type="button"
                disabled={!liveCad.safety.passed}
                onClick={() => {
                  downloadTextFile(`${moldId}-parametric.scad`, liveCad.scadText, 'text/plain');
                  onToast('已下载 OpenSCAD 源码 (.SCAD)');
                }}
                className="min-h-[38px] rounded-xl border border-[rgba(28,43,37,0.12)] px-4 text-[13px] font-semibold text-[#1C2B25] hover:bg-[#F5F1E7]"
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
