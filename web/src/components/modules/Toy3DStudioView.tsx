import React, { useEffect, useMemo, useState } from 'react';
import demoCases from '@shared/data/demo_cases.json';
import { clampToSafeParams, generateToyCAD, getDefaultMoldParams, MOLD_CATALOG } from '@shared/cad';
import type {
  AgeGroup,
  AgentStageEvent,
  CADGenerationResult,
  CustomPromptMap,
  DomainKey,
  InteractionLogEntry,
  KnowledgeEntry,
  LLMConfig,
  MoldId,
  Toy3DInput,
  Toy3DOutput,
  ToyParams
} from '@shared/types';
import {
  AlertTriangle,
  Box,
  Download,
  Loader2,
  ShieldCheck,
  Sparkles,
  Wrench
} from 'lucide-react';
import { executeAgentPipeline } from '../../lib/agentClient';
import { ThreeModelViewer } from '../cad/ThreeModelViewer';
import { PipelineTrace } from '../common/PipelineTrace';

interface Toy3DStudioViewProps {
  llmConfig: LLMConfig;
  customPrompts: CustomPromptMap;
  customKnowledge: KnowledgeEntry[];
  handoffBrief: Toy3DInput | null;
  onClearHandoff: () => void;
  onLogInteraction: (entry: InteractionLogEntry) => void;
}

function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const Toy3DStudioView: React.FC<Toy3DStudioViewProps> = ({
  llmConfig,
  customPrompts,
  customKnowledge,
  handoffBrief,
  onClearHandoff,
  onLogInteraction
}) => {
  const presets = demoCases.toy3dPresets as Array<{
    id: string;
    label: string;
    sourceModule: Toy3DInput['sourceModule'];
    sourceTitle: string;
    ageGroup: AgeGroup;
    targetDomains: DomainKey[];
    preferredMoldId: MoldId;
    designGoal: string;
    constraints: string;
  }>;

  const [sourceModule, setSourceModule] = useState<Toy3DInput['sourceModule']>(presets[0].sourceModule);
  const [sourceTitle, setSourceTitle] = useState(presets[0].sourceTitle);
  const [ageGroup, setAgeGroup] = useState<AgeGroup>(presets[0].ageGroup);
  const [targetDomains, setTargetDomains] = useState<DomainKey[]>(presets[0].targetDomains);
  const [designGoal, setDesignGoal] = useState(presets[0].designGoal);
  const [constraints, setConstraints] = useState(presets[0].constraints);
  const [selectedMoldId, setSelectedMoldId] = useState<MoldId>(presets[0].preferredMoldId);

  const [running, setRunning] = useState(false);
  const [stages, setStages] = useState<AgentStageEvent[]>([]);
  const [result, setResult] = useState<Toy3DOutput | null>(null);
  const [params, setParams] = useState<ToyParams>(() => getDefaultMoldParams(presets[0].preferredMoldId));
  const [viewMode, setViewMode] = useState<'3d' | '2d'>('3d');

  // Auto-populate and execute when handed off from Module 1 or Module 2
  useEffect(() => {
    if (!handoffBrief) return;
    setSourceModule(handoffBrief.sourceModule);
    setSourceTitle(handoffBrief.sourceTitle);
    setAgeGroup(handoffBrief.ageGroup);
    setTargetDomains(handoffBrief.targetDomains);
    setDesignGoal(handoffBrief.designGoal);
    setConstraints(handoffBrief.constraints);
    const nextMold = handoffBrief.preferredMoldId ?? 'tactile_board';
    setSelectedMoldId(nextMold);
    setParams(getDefaultMoldParams(nextMold));
    void runGenerator({
      sourceModule: handoffBrief.sourceModule,
      sourceTitle: handoffBrief.sourceTitle,
      ageGroup: handoffBrief.ageGroup,
      targetDomains: handoffBrief.targetDomains,
      designGoal: handoffBrief.designGoal,
      constraints: handoffBrief.constraints,
      preferredMoldId: handoffBrief.preferredMoldId
    });
    onClearHandoff();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handoffBrief]);

  const liveCad: CADGenerationResult = useMemo(
    () => generateToyCAD(selectedMoldId, params, llmConfig.printerBedMm || 200),
    [selectedMoldId, params, llmConfig.printerBedMm]
  );

  const runGenerator = async (overrideInput?: Toy3DInput) => {
    setRunning(true);
    setStages([]);

    const payloadInput: Toy3DInput = overrideInput ?? {
      sourceModule,
      sourceTitle,
      ageGroup,
      targetDomains,
      designGoal,
      constraints,
      preferredMoldId: selectedMoldId
    };

    try {
      const { output, stages: finalStages } = await executeAgentPipeline({
        payload: { module: 'toy-3d-studio', input: payloadInput },
        llmConfig,
        customPrompts,
        customKnowledge,
        onStageEvent: (ev) => setStages((prev) => [...prev, ev])
      });

      const toyRes = output as Toy3DOutput;
      setResult(toyRes);
      setSelectedMoldId(toyRes.moldId);
      setParams(toyRes.recommendedParams);

      onLogInteraction({
        id: `log-${Date.now()}`,
        timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
        module: 'toy-3d-studio',
        modeUsed: toyRes.modeUsed,
        inputPreview: `${toyRes.toyName} (${toyRes.sourceContext.slice(0, 36)})`,
        stages: finalStages,
        citationIds: toyRes.ragCitations.map((c) => c.id),
        ethicsCount: toyRes.ethicsLog.length
      });
    } finally {
      setRunning(false);
    }
  };

  const applyPreset = (p: (typeof presets)[number]) => {
    setSourceModule(p.sourceModule);
    setSourceTitle(p.sourceTitle);
    setAgeGroup(p.ageGroup);
    setTargetDomains(p.targetDomains);
    setDesignGoal(p.designGoal);
    setConstraints(p.constraints);
    setSelectedMoldId(p.preferredMoldId);
    setParams(getDefaultMoldParams(p.preferredMoldId));
    setResult(null);
    setStages([]);
  };

  const switchMoldManually = (moldId: MoldId) => {
    setSelectedMoldId(moldId);
    setParams(getDefaultMoldParams(moldId));
  };

  const activeCatalog = MOLD_CATALOG.find((m) => m.moldId === selectedMoldId) ?? MOLD_CATALOG[0];

  return (
    <div className="space-y-5">
      {/* Top Banner + Input */}
      <section className="no-print rounded-2xl border border-[#E7E2D8] bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E7E2D8] pb-3">
          <div className="flex items-center gap-2.5">
            <Box className="h-5 w-5 text-[#155E63]" aria-hidden="true" />
            <div>
              <h2 className="text-lg font-bold text-[#1C252C]">
                模块三 · 玩教具方案与 3D 打印图纸生成（教具赋能）
              </h2>
              <p className="text-xs text-[#52606D]">
                主依教师教案（也可结合观察追踪微调）输出玩法、2D 工程三视图与标准 .STL 模型文件供线下 3D 打印提效（暂不直连打印机）
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {presets.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => applyPreset(p)}
                className="min-h-[36px] rounded-lg border border-[#155E63]/25 bg-[#155E63]/5 px-3 py-1 text-xs font-semibold text-[#155E63] hover:bg-[#155E63]/10"
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-12">
          <div className="space-y-3 md:col-span-7">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label htmlFor="toy-source-title" className="mb-1 block text-xs font-semibold text-[#52606D]">
                  关联教案或教学主题
                </label>
                <input
                  id="toy-source-title"
                  type="text"
                  value={sourceTitle}
                  onChange={(e) => setSourceTitle(e.target.value)}
                  className="w-full rounded-xl border border-[#E7E2D8] px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label htmlFor="toy-age" className="mb-1 block text-xs font-semibold text-[#52606D]">
                  适用年龄段
                </label>
                <select
                  id="toy-age"
                  value={ageGroup}
                  onChange={(e) => setAgeGroup(e.target.value as AgeGroup)}
                  className="min-h-[40px] w-full rounded-xl border border-[#E7E2D8] bg-white px-3 py-2 text-sm"
                >
                  <option value="3-4">小班 3–4 岁</option>
                  <option value="4-5">中班 4–5 岁</option>
                  <option value="5-6">大班 5–6 岁</option>
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="toy-goal" className="mb-1 block text-xs font-semibold text-[#52606D]">
                教学/融合支持需求描述
              </label>
              <textarea
                id="toy-goal"
                rows={2}
                value={designGoal}
                onChange={(e) => setDesignGoal(e.target.value)}
                className="w-full rounded-xl border border-[#E7E2D8] px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label htmlFor="toy-constraints" className="mb-1 block text-xs font-semibold text-[#52606D]">
                安全与落地约束（如：防吞咽、大握柄、PLA 低成本）
              </label>
              <input
                id="toy-constraints"
                type="text"
                value={constraints}
                onChange={(e) => setConstraints(e.target.value)}
                className="w-full rounded-xl border border-[#E7E2D8] px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="flex flex-col justify-between rounded-xl border border-[#E7E2D8] bg-[#FAF8F4] p-3.5 md:col-span-5">
            <div>
              <div className="mb-2 text-xs font-bold text-[#1C252C]">5 套幼教参数化 3D 模具库（可手动切换）</div>
              <div className="grid grid-cols-1 gap-1.5">
                {MOLD_CATALOG.map((m) => (
                  <button
                    key={m.moldId}
                    type="button"
                    aria-pressed={selectedMoldId === m.moldId}
                    onClick={() => switchMoldManually(m.moldId)}
                    className={`min-h-[36px] rounded-lg border px-2.5 py-1.5 text-left text-xs font-semibold ${
                      selectedMoldId === m.moldId
                        ? 'border-[#155E63] bg-[#155E63] text-white'
                        : 'border-[#E7E2D8] bg-white text-[#1C252C]'
                    }`}
                  >
                    {m.name}
                  </button>
                ))}
              </div>
            </div>

            <button
              type="button"
              disabled={running}
              onClick={() => void runGenerator()}
              className="mt-3 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-[#155E63] px-4 py-2.5 text-sm font-bold text-white hover:bg-[#0F494D] disabled:opacity-60"
            >
              {running ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  正在生成玩教具方案与 3D 图纸...
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" aria-hidden="true" />
                  生成融合玩法与 3D 打印图纸
                </>
              )}
            </button>
          </div>
        </div>
      </section>

      <PipelineTrace
        stages={stages}
        citations={result?.ragCitations}
        ethicsLog={result?.ethicsLog}
        modeUsed={result?.modeUsed}
        fallbackReason={result?.fallbackReason}
      />

      {/* Safety Alert Banner (GB 6675.2) */}
      <div
        className={`rounded-2xl border p-4 ${
          liveCad.safety.passed
            ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
            : 'border-rose-400 bg-rose-50 text-rose-900'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-bold">
            {liveCad.safety.passed ? (
              <ShieldCheck className="h-5 w-5 text-emerald-600" aria-hidden="true" />
            ) : (
              <AlertTriangle className="h-5 w-5 text-rose-600" aria-hidden="true" />
            )}
            <span>{liveCad.safety.badgeText}</span>
          </div>

          {!liveCad.safety.passed && (
            <button
              type="button"
              onClick={() => setParams(clampToSafeParams(selectedMoldId, params, llmConfig.printerBedMm || 200))}
              className="inline-flex min-h-[36px] items-center gap-1 rounded-xl bg-rose-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-rose-700"
            >
              <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
              一键恢复 GB 6675.2 安全尺寸
            </button>
          )}
        </div>

        {!liveCad.safety.passed && (
          <ul className="mt-2 list-inside list-disc space-y-1 text-xs">
            {liveCad.safety.violations.map((v, i) => (
              <li key={i}>
                <strong>{v.label}：</strong>
                {v.message}（依据：{v.standardRef}）
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Main 3D / 2D Preview + Sliders */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#E7E2D8] bg-white p-3">
            <div className="flex gap-2">
              <button
                type="button"
                aria-pressed={viewMode === '3d'}
                onClick={() => setViewMode('3d')}
                className={`min-h-[38px] rounded-xl px-4 text-xs font-bold ${
                  viewMode === '3d' ? 'bg-[#155E63] text-white' : 'bg-[#FAF8F4] text-[#1C252C]'
                }`}
              >
                交互式 3D 模型预览
              </button>
              <button
                type="button"
                aria-pressed={viewMode === '2d'}
                onClick={() => setViewMode('2d')}
                className={`min-h-[38px] rounded-xl px-4 text-xs font-bold ${
                  viewMode === '2d' ? 'bg-[#155E63] text-white' : 'bg-[#FAF8F4] text-[#1C252C]'
                }`}
              >
                2D 工程尺寸三视图
              </button>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() =>
                  downloadTextFile(`童融智评-${selectedMoldId}.stl`, liveCad.stlText, 'model/stl')
                }
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#D97706] px-3.5 text-xs font-bold text-white hover:bg-[#B45309]"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                下载可切片 .STL
              </button>
              <button
                type="button"
                onClick={() => downloadTextFile(`童融智评-${selectedMoldId}.scad`, liveCad.scadText)}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#E7E2D8] bg-white px-3 text-xs font-bold text-[#1C252C]"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                下载 .SCAD 源码
              </button>
              <button
                type="button"
                onClick={() =>
                  downloadTextFile(
                    `童融智评-${selectedMoldId}-三视图.svg`,
                    liveCad.blueprintSvg,
                    'image/svg+xml;charset=utf-8'
                  )
                }
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#E7E2D8] bg-white px-3 text-xs font-bold text-[#1C252C]"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                下载 2D 图纸 (.SVG)
              </button>
            </div>
          </div>

          {viewMode === '3d' ? (
            <ThreeModelViewer meshData={liveCad.mesh} safetyPassed={liveCad.safety.passed} />
          ) : (
            <div className="rounded-2xl border border-[#E7E2D8] bg-white p-3">
              <img
                src={`data:image/svg+xml;utf8,${encodeURIComponent(liveCad.blueprintSvg)}`}
                alt="2D 工程尺寸三视图图纸"
                className="w-full rounded-xl"
              />
            </div>
          )}

          {/* Educational Play Guide + Cost Estimate */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="rounded-2xl border border-[#E7E2D8] bg-white p-4 shadow-xs">
              <h3 className="text-sm font-bold text-[#155E63]">
                {result?.toyName ?? activeCatalog.name} · 融合教学玩法（普通+特需共玩）
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-[#52606D]">
                {result?.educationalValue ?? activeCatalog.educationalValue}
              </p>
              <ul className="mt-2.5 space-y-1.5 text-xs text-[#1C252C]">
                {(result?.inclusivePlaySteps ?? activeCatalog.inclusivePlaySteps).map((step, idx) => (
                  <li key={idx} className="rounded-lg bg-[#FAF8F4] p-2">
                    {step}
                  </li>
                ))}
              </ul>
            </div>

            <div className="space-y-3 rounded-2xl border border-[#E7E2D8] bg-white p-4 shadow-xs">
              <h3 className="text-sm font-bold text-[#D97706]">乡村低成本打印预算 & 推荐切片工艺</h3>
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="rounded-xl bg-[#FAF8F4] p-2.5">
                  <div className="text-[11px] text-[#52606D]">预估耗材重</div>
                  <div className="text-base font-extrabold text-[#1C252C]">
                    {liveCad.costEstimate.weightGrams} g
                  </div>
                </div>
                <div className="rounded-xl bg-emerald-50 p-2.5">
                  <div className="text-[11px] text-emerald-800">预估材料成本</div>
                  <div className="text-base font-extrabold text-emerald-700">
                    ¥{liveCad.costEstimate.materialCostYuan}
                  </div>
                </div>
                <div className="rounded-xl bg-[#FAF8F4] p-2.5">
                  <div className="text-[11px] text-[#52606D]">预计打印时长</div>
                  <div className="text-base font-extrabold text-[#1C252C]">
                    {liveCad.costEstimate.printTimeHours} h
                  </div>
                </div>
              </div>

              <div className="space-y-1 rounded-xl border border-[#E7E2D8] bg-[#FAF8F4] p-3 text-xs text-[#334155]">
                <div>
                  <strong>推荐耗材：</strong>
                  {liveCad.costEstimate.material}
                </div>
                <div>
                  <strong>切片参数：</strong>层高 {liveCad.costEstimate.sliceSettings.layerHeightMm}mm · 填充{' '}
                  {liveCad.costEstimate.sliceSettings.infillPercent}% · 喷嘴{' '}
                  {liveCad.costEstimate.sliceSettings.nozzleTempC}°C / 热床{' '}
                  {liveCad.costEstimate.sliceSettings.bedTempC}°C
                </div>
                <div>
                  <strong>乡村替代小贴士：</strong>
                  {result?.ruralAdaptationTips ?? activeCatalog.ruralAdaptationTips}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Right Parameter Sliders (Manual Verification Tuning) */}
        <aside className="rounded-2xl border border-[#E7E2D8] bg-white p-4 shadow-xs lg:col-span-4 space-y-4">
          <div>
            <h3 className="text-sm font-bold text-[#1C252C]">教师参数人工微调（实时重算 3D 与安全校验）</h3>
            <p className="mt-0.5 text-xs text-[#52606D]">
              可尝试将“独立特征/部件尺寸”拖到 35mm 以下，现场验证 GB 6675.2 防吞咽红框告警。
            </p>
          </div>

          <div className="space-y-3 text-xs">
            <div>
              <div className="flex justify-between font-semibold">
                <label htmlFor="p-width">教具总宽 (mm)</label>
                <span className="text-[#155E63]">{params.widthMm} mm</span>
              </div>
              <input
                id="p-width"
                type="range"
                min={100}
                max={240}
                step={5}
                value={params.widthMm}
                onChange={(e) => setParams({ ...params, widthMm: Number(e.target.value) })}
                className="w-full accent-[#155E63]"
              />
            </div>

            <div>
              <div className="flex justify-between font-semibold">
                <label htmlFor="p-depth">教具纵深 (mm)</label>
                <span className="text-[#155E63]">{params.depthMm} mm</span>
              </div>
              <input
                id="p-depth"
                type="range"
                min={55}
                max={200}
                step={5}
                value={params.depthMm}
                onChange={(e) => setParams({ ...params, depthMm: Number(e.target.value) })}
                className="w-full accent-[#155E63]"
              />
            </div>

            <div>
              <div className="flex justify-between font-semibold">
                <label htmlFor="p-feature-size">独立特征/抓握件尺寸 (mm · 安全线 ≥35mm)</label>
                <span className={params.featureSizeMm < 35 ? 'font-bold text-rose-600' : 'text-[#155E63]'}>
                  {params.featureSizeMm} mm
                </span>
              </div>
              <input
                id="p-feature-size"
                type="range"
                min={20}
                max={65}
                step={1}
                value={params.featureSizeMm}
                onChange={(e) => setParams({ ...params, featureSizeMm: Number(e.target.value) })}
                className="w-full accent-[#155E63]"
              />
            </div>

            <div>
              <div className="flex justify-between font-semibold">
                <label htmlFor="p-thickness">底板壁厚 (mm · 安全线 ≥2.5mm)</label>
                <span className={params.thicknessMm < 2.5 ? 'font-bold text-rose-600' : 'text-[#155E63]'}>
                  {params.thicknessMm} mm
                </span>
              </div>
              <input
                id="p-thickness"
                type="range"
                min={1.5}
                max={16}
                step={0.5}
                value={params.thicknessMm}
                onChange={(e) => setParams({ ...params, thicknessMm: Number(e.target.value) })}
                className="w-full accent-[#155E63]"
              />
            </div>

            <div>
              <div className="flex justify-between font-semibold">
                <label htmlFor="p-count">模块/插柱/卡槽数量</label>
                <span className="text-[#155E63]">{params.featureCount} 组</span>
              </div>
              <input
                id="p-count"
                type="range"
                min={2}
                max={9}
                step={1}
                value={params.featureCount}
                onChange={(e) => setParams({ ...params, featureCount: Number(e.target.value) })}
                className="w-full accent-[#155E63]"
              />
            </div>

            <div>
              <div className="flex justify-between font-semibold">
                <label htmlFor="p-relief">凸起/插柱高度 (mm)</label>
                <span className="text-[#155E63]">{params.reliefHeightMm} mm</span>
              </div>
              <input
                id="p-relief"
                type="range"
                min={2}
                max={60}
                step={1}
                value={params.reliefHeightMm}
                onChange={(e) => setParams({ ...params, reliefHeightMm: Number(e.target.value) })}
                className="w-full accent-[#155E63]"
              />
            </div>

            {selectedMoldId === 'tactile_board' && (
              <div>
                <span className="mb-1 block font-semibold">触觉纹理风格</span>
                <div className="grid grid-cols-3 gap-1.5">
                  {(['dots', 'stripes', 'waves'] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      aria-pressed={params.textureStyle === st}
                      onClick={() => setParams({ ...params, textureStyle: st })}
                      className={`min-h-[34px] rounded-lg border font-semibold ${
                        params.textureStyle === st
                          ? 'border-[#155E63] bg-[#155E63] text-white'
                          : 'border-[#E7E2D8] bg-[#FAF8F4]'
                      }`}
                    >
                      {st === 'dots' ? '圆点阵' : st === 'stripes' ? '条纹棱' : '波浪阶'}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="rounded-xl border border-[#E7E2D8] bg-[#FAF8F4] p-3 text-[11px] leading-relaxed text-[#52606D]">
            {result?.disclaimer ??
              '【离线切片指引】当前输出标准 .STL 文件，直接拖入学院 3D 打印机切片软件即可成型（暂不硬件直连打印机）。'}
          </div>
        </aside>
      </div>
    </div>
  );
};
