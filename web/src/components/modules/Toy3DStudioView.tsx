import React, { useEffect, useMemo, useState } from 'react';
import demoCases from '@shared/data/demo_cases.json';
import { clampToSafeParams, generateToyCAD, getDefaultMoldParams, MOLD_CATALOG } from '@shared/cad';
import { runToy3DOffline } from '@shared/agent/offlineEngine';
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
  ChevronDown,
  ChevronUp,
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

  const [initialBoot] = useState(() => {
    const res = runToy3DOffline({
      sourceModule: presets[0].sourceModule,
      sourceTitle: presets[0].sourceTitle,
      ageGroup: presets[0].ageGroup,
      targetDomains: presets[0].targetDomains,
      preferredMoldId: presets[0].preferredMoldId,
      designGoal: presets[0].designGoal,
      constraints: presets[0].constraints
    });
    return res.output;
  });

  const [briefExpanded, setBriefExpanded] = useState(false);
  const [running, setRunning] = useState(false);
  const [stages, setStages] = useState<AgentStageEvent[]>([]);
  const [result, setResult] = useState<Toy3DOutput | null>(initialBoot);
  const [params, setParams] = useState<ToyParams>(() => initialBoot.recommendedParams);
  const [viewMode, setViewMode] = useState<'3d' | '2d'>('3d');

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
    const nextParams = getDefaultMoldParams(p.preferredMoldId);
    setParams(nextParams);
    setResult(
      runToy3DOffline(
        {
          sourceModule: p.sourceModule,
          sourceTitle: p.sourceTitle,
          ageGroup: p.ageGroup,
          targetDomains: p.targetDomains,
          preferredMoldId: p.preferredMoldId,
          designGoal: p.designGoal,
          constraints: p.constraints
        },
        customKnowledge
      ).output
    );
    setStages([]);
  };

  const switchMoldManually = (moldId: MoldId) => {
    setSelectedMoldId(moldId);
    setParams(getDefaultMoldParams(moldId));
  };

  const activeCatalog = MOLD_CATALOG.find((m) => m.moldId === selectedMoldId) ?? MOLD_CATALOG[0];

  return (
    <div className="atelier-enter space-y-5">
      {/* Editorial Header + Mold Selector Bar */}
      <div className="no-print flex flex-wrap items-end justify-between gap-3 border-b border-[rgba(27,42,41,0.08)] pb-4">
        <div>
          <span className="text-[11px] font-bold tracking-widest text-[#C85A32] uppercase">
            参数化 3D 玩教具智造工坊
          </span>
          <h2 className="font-editorial mt-0.5 text-2xl font-bold text-[#1B2A29]">
            {activeCatalog.name}
          </h2>
          <p className="mt-1 text-xs text-[#5C6B68]">
            依据教案或幼儿状态直出可切片 .STL 模型与 2D 工程三视图供线下打印提效（当前暂不硬件直连打印机）
          </p>
        </div>

        <button
          type="button"
          onClick={() => setBriefExpanded((b) => !b)}
          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-[rgba(27,42,41,0.12)] bg-[#FFFEFB] px-3.5 text-xs font-bold text-[#1B2A29] hover:border-[#C85A32]"
        >
          关联教案需求：{sourceTitle.slice(0, 14)}
          {sourceTitle.length > 14 ? '…' : ''}
          {briefExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
      </div>

      {/* Horizontal 5-Mold Pills */}
      <div className="no-print flex flex-wrap gap-2">
        {MOLD_CATALOG.map((m) => (
          <button
            key={m.moldId}
            type="button"
            aria-pressed={selectedMoldId === m.moldId}
            onClick={() => switchMoldManually(m.moldId)}
            className={`min-h-[38px] rounded-full px-4 text-xs font-bold transition-all ${
              selectedMoldId === m.moldId
                ? 'bg-[#1B2A29] text-[#FFFEFB] shadow-xs'
                : 'atelier-pill hover:bg-[#E4DDD0]'
            }`}
          >
            {m.name}
          </button>
        ))}
      </div>

      {/* Collapsible Demand Brief Drawer */}
      {briefExpanded && (
        <section className="no-print atelier-card atelier-enter rounded-2xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold text-[#1B2A29]">教案 / 观察联动需求调整</span>
            <div className="flex flex-wrap gap-1.5">
              {presets.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => applyPreset(p)}
                  className="rounded-full bg-[#EDE8DC] px-2.5 py-1 text-[11px] font-semibold text-[#1B2A29] hover:bg-[#E4DDD0]"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
            <div className="md:col-span-4">
              <label htmlFor="toy-source-title" className="mb-1 block text-[11px] font-bold text-[#5C6B68]">
                关联教案/主题
              </label>
              <input
                id="toy-source-title"
                type="text"
                value={sourceTitle}
                onChange={(e) => setSourceTitle(e.target.value)}
                className="w-full rounded-xl border border-[rgba(27,42,41,0.12)] bg-white px-3 py-2 text-xs"
              />
            </div>
            <div className="md:col-span-2">
              <label htmlFor="toy-age" className="mb-1 block text-[11px] font-bold text-[#5C6B68]">
                年龄段
              </label>
              <select
                id="toy-age"
                value={ageGroup}
                onChange={(e) => setAgeGroup(e.target.value as AgeGroup)}
                className="min-h-[34px] w-full rounded-xl border border-[rgba(27,42,41,0.12)] bg-white px-2 text-xs"
              >
                <option value="3-4">小班 3–4岁</option>
                <option value="4-5">中班 4–5岁</option>
                <option value="5-6">大班 5–6岁</option>
              </select>
            </div>
            <div className="md:col-span-4">
              <label htmlFor="toy-goal" className="mb-1 block text-[11px] font-bold text-[#5C6B68]">
                核心设计目标
              </label>
              <input
                id="toy-goal"
                type="text"
                value={designGoal}
                onChange={(e) => setDesignGoal(e.target.value)}
                className="w-full rounded-xl border border-[rgba(27,42,41,0.12)] bg-white px-3 py-2 text-xs"
              />
            </div>
            <div className="flex items-end md:col-span-2">
              <button
                type="button"
                disabled={running}
                onClick={() => void runGenerator()}
                className="inline-flex min-h-[36px] w-full items-center justify-center gap-1 rounded-xl bg-[#C85A32] px-3 text-xs font-bold text-white hover:bg-[#AE4925]"
              >
                {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                重新推导
              </button>
            </div>
          </div>
        </section>
      )}

      <PipelineTrace
        stages={stages}
        citations={result?.ragCitations}
        ethicsLog={result?.ethicsLog}
        modeUsed={result?.modeUsed}
        fallbackReason={result?.fallbackReason}
      />

      {/* 70% Studio Viewport + 30% Precision Control Panel */}
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-12">
        {/* Left Studio Stage */}
        <div className="space-y-4 xl:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-full bg-[#EDE8DC] p-1">
              <button
                type="button"
                aria-pressed={viewMode === '3d'}
                onClick={() => setViewMode('3d')}
                className={`min-h-[34px] rounded-full px-4 text-xs font-bold transition-all ${
                  viewMode === '3d' ? 'bg-[#FFFEFB] text-[#1B2A29] shadow-xs' : 'text-[#5C6B68]'
                }`}
              >
                3D 摄影棚预览
              </button>
              <button
                type="button"
                aria-pressed={viewMode === '2d'}
                onClick={() => setViewMode('2d')}
                className={`min-h-[34px] rounded-full px-4 text-xs font-bold transition-all ${
                  viewMode === '2d' ? 'bg-[#FFFEFB] text-[#1B2A29] shadow-xs' : 'text-[#5C6B68]'
                }`}
              >
                2D 工程尺寸三视图
              </button>
            </div>

            <span className="text-xs text-[#5C6B68]">
              来源：{result?.sourceContext ?? sourceTitle}
            </span>
          </div>

          {viewMode === '3d' ? (
            <ThreeModelViewer meshData={liveCad.mesh} safetyPassed={liveCad.safety.passed} />
          ) : (
            <div className="atelier-card rounded-2xl p-4">
              <img
                src={`data:image/svg+xml;utf8,${encodeURIComponent(liveCad.blueprintSvg)}`}
                alt="2D 工程尺寸三视图"
                className="w-full rounded-xl"
              />
            </div>
          )}

          {/* Metric Gauge & Play Steps */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
            <div className="atelier-card rounded-2xl p-4 md:col-span-5 space-y-3">
              <div className="text-xs font-bold text-[#5C6B68]">乡村低成本打印仪表盘</div>
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="atelier-card-soft rounded-xl p-2.5">
                  <div className="text-[11px] text-[#5C6B68]">材料费</div>
                  <div className="tabular-nums mt-0.5 text-lg font-extrabold text-[#2D6A4F]">
                    ¥{liveCad.costEstimate.materialCostYuan}
                  </div>
                </div>
                <div className="atelier-card-soft rounded-xl p-2.5">
                  <div className="text-[11px] text-[#5C6B68]">PLA 克重</div>
                  <div className="tabular-nums mt-0.5 text-lg font-extrabold text-[#1B2A29]">
                    {liveCad.costEstimate.weightGrams}g
                  </div>
                </div>
                <div className="atelier-card-soft rounded-xl p-2.5">
                  <div className="text-[11px] text-[#5C6B68]">打印耗时</div>
                  <div className="tabular-nums mt-0.5 text-lg font-extrabold text-[#1B2A29]">
                    {liveCad.costEstimate.printTimeHours}h
                  </div>
                </div>
              </div>
              <div className="rounded-xl bg-[#FAF7F1] p-2.5 text-[11px] leading-relaxed text-[#5C6B68]">
                <strong className="text-[#1B2A29]">切片参数：</strong>
                层高 {liveCad.costEstimate.sliceSettings.layerHeightMm}mm · 填充{' '}
                {liveCad.costEstimate.sliceSettings.infillPercent}% · 喷嘴{' '}
                {liveCad.costEstimate.sliceSettings.nozzleTempC}°C / 热床{' '}
                {liveCad.costEstimate.sliceSettings.bedTempC}°C
              </div>
            </div>

            <div className="atelier-card rounded-2xl p-4 md:col-span-7 space-y-2">
              <h3 className="font-editorial text-sm font-bold text-[#1B2A29]">
                班级融合共玩三步法
              </h3>
              <p className="text-xs leading-relaxed text-[#5C6B68]">
                {result?.educationalValue ?? activeCatalog.educationalValue}
              </p>
              <ul className="space-y-1.5 text-xs text-[#1B2A29]">
                {(result?.inclusivePlaySteps ?? activeCatalog.inclusivePlaySteps).map((step, idx) => (
                  <li key={idx} className="atelier-card-soft rounded-xl px-3 py-2">
                    {step}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>

        {/* Right Precision Sliders + Safety + Export */}
        <aside className="atelier-card rounded-3xl p-5 xl:col-span-4 space-y-4">
          {/* GB 6675.2 Status Card */}
          <div
            className={`rounded-2xl border p-3.5 text-xs transition-colors ${
              liveCad.safety.passed
                ? 'border-[#2D6A4F]/25 bg-[#2D6A4F]/8 text-[#2D6A4F]'
                : 'border-[#B91C1C]/35 bg-[#B91C1C]/8 text-[#B91C1C]'
            }`}
          >
            <div className="flex items-start gap-2 font-bold">
              {liveCad.safety.passed ? (
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              ) : (
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              )}
              <span>{liveCad.safety.badgeText}</span>
            </div>

            {!liveCad.safety.passed && (
              <div className="mt-2 space-y-2">
                <ul className="list-inside list-disc space-y-1 text-[11px]">
                  {liveCad.safety.violations.map((v, i) => (
                    <li key={i}>{v.message}</li>
                  ))}
                </ul>
                <button
                  type="button"
                  onClick={() =>
                    setParams(clampToSafeParams(selectedMoldId, params, llmConfig.printerBedMm || 200))
                  }
                  className="inline-flex min-h-[34px] w-full items-center justify-center gap-1 rounded-xl bg-[#B91C1C] px-3 text-xs font-bold text-white"
                >
                  <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                  一键恢复 GB 6675.2 安全尺寸
                </button>
              </div>
            )}
          </div>

          {/* Sliders */}
          <div className="space-y-3.5 text-xs">
            <div className="font-bold text-[#1B2A29]">毫米级参数精调（实时重绘）</div>

            <div>
              <div className="flex justify-between font-medium">
                <label htmlFor="p-width">总宽 W</label>
                <span className="tabular-nums font-bold text-[#1B2A29]">{params.widthMm} mm</span>
              </div>
              <input
                id="p-width"
                type="range"
                min={100}
                max={240}
                step={5}
                value={params.widthMm}
                onChange={(e) => setParams({ ...params, widthMm: Number(e.target.value) })}
                className="atelier-slider mt-1.5 w-full"
              />
            </div>

            <div>
              <div className="flex justify-between font-medium">
                <label htmlFor="p-depth">纵深 D</label>
                <span className="tabular-nums font-bold text-[#1B2A29]">{params.depthMm} mm</span>
              </div>
              <input
                id="p-depth"
                type="range"
                min={55}
                max={200}
                step={5}
                value={params.depthMm}
                onChange={(e) => setParams({ ...params, depthMm: Number(e.target.value) })}
                className="atelier-slider mt-1.5 w-full"
              />
            </div>

            <div>
              <div className="flex justify-between font-medium">
                <label htmlFor="p-feature-size">独立件尺寸（安全线 ≥35mm）</label>
                <span
                  className={`tabular-nums font-bold ${
                    params.featureSizeMm < 35 ? 'text-[#B91C1C]' : 'text-[#2D6A4F]'
                  }`}
                >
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
                className="atelier-slider mt-1.5 w-full"
              />
            </div>

            <div>
              <div className="flex justify-between font-medium">
                <label htmlFor="p-thickness">底板壁厚（安全线 ≥2.5mm）</label>
                <span
                  className={`tabular-nums font-bold ${
                    params.thicknessMm < 2.5 ? 'text-[#B91C1C]' : 'text-[#1B2A29]'
                  }`}
                >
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
                className="atelier-slider mt-1.5 w-full"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <div className="flex justify-between font-medium">
                  <label htmlFor="p-count">组数</label>
                  <span className="tabular-nums font-bold">{params.featureCount}</span>
                </div>
                <input
                  id="p-count"
                  type="range"
                  min={2}
                  max={9}
                  step={1}
                  value={params.featureCount}
                  onChange={(e) => setParams({ ...params, featureCount: Number(e.target.value) })}
                  className="atelier-slider mt-1.5 w-full"
                />
              </div>
              <div>
                <div className="flex justify-between font-medium">
                  <label htmlFor="p-relief">凸起高</label>
                  <span className="tabular-nums font-bold">{params.reliefHeightMm} mm</span>
                </div>
                <input
                  id="p-relief"
                  type="range"
                  min={2}
                  max={60}
                  step={1}
                  value={params.reliefHeightMm}
                  onChange={(e) => setParams({ ...params, reliefHeightMm: Number(e.target.value) })}
                  className="atelier-slider mt-1.5 w-full"
                />
              </div>
            </div>

            {selectedMoldId === 'tactile_board' && (
              <div>
                <span className="mb-1.5 block font-medium">触觉纹理风格</span>
                <div className="grid grid-cols-3 gap-1.5">
                  {(['dots', 'stripes', 'waves'] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      aria-pressed={params.textureStyle === st}
                      onClick={() => setParams({ ...params, textureStyle: st })}
                      className={`min-h-[32px] rounded-xl border text-[11px] font-bold ${
                        params.textureStyle === st
                          ? 'border-[#1B2A29] bg-[#1B2A29] text-white'
                          : 'border-[rgba(27,42,41,0.1)] bg-[#FAF7F1]'
                      }`}
                    >
                      {st === 'dots' ? '圆点阵' : st === 'stripes' ? '条纹棱' : '波浪阶'}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Export Buttons */}
          <div className="space-y-2 border-t border-[rgba(27,42,41,0.08)] pt-4">
            <button
              type="button"
              onClick={() =>
                downloadTextFile(`童融智评-${selectedMoldId}.stl`, liveCad.stlText, 'model/stl')
              }
              className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-2xl bg-[#C85A32] px-4 text-sm font-bold text-white shadow-sm hover:bg-[#AE4925]"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              导出可切片 .STL 三维文件
            </button>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() =>
                  downloadTextFile(
                    `童融智评-${selectedMoldId}-三视图.svg`,
                    liveCad.blueprintSvg,
                    'image/svg+xml;charset=utf-8'
                  )
                }
                className="inline-flex min-h-[38px] items-center justify-center gap-1 rounded-xl border border-[rgba(27,42,41,0.12)] bg-white text-xs font-bold text-[#1B2A29] hover:bg-[#FAF7F1]"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                2D 三视图 (.SVG)
              </button>
              <button
                type="button"
                onClick={() => downloadTextFile(`童融智评-${selectedMoldId}.scad`, liveCad.scadText)}
                className="inline-flex min-h-[38px] items-center justify-center gap-1 rounded-xl border border-[rgba(27,42,41,0.12)] bg-white text-xs font-bold text-[#1B2A29] hover:bg-[#FAF7F1]"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                源码 (.SCAD)
              </button>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
};
