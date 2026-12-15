import React, { useMemo, useState } from 'react';
import frameworkData from '@shared/data/assessment_framework.json';
import demoCases from '@shared/data/demo_cases.json';
import { runObservationOffline } from '@shared/agent/offlineEngine';
import type {
  AgeGroup,
  AgentStageEvent,
  ChildArchiveRecord,
  CustomPromptMap,
  DomainKey,
  InteractionLogEntry,
  KnowledgeEntry,
  LLMConfig,
  ObservationIEPPlan,
  ObservationOutput,
  PlayZone,
  Toy3DInput
} from '@shared/types';
import {
  ArrowRight,
  BookmarkPlus,
  Check,
  Copy,
  Edit3,
  HeartHandshake,
  History,
  Loader2,
  Printer,
  Save,
  ShieldAlert,
  Sparkles
} from 'lucide-react';
import { executeAgentPipeline } from '../../lib/agentClient';
import { PhotoTextInput } from '../common/PhotoTextInput';
import { PipelineTrace } from '../common/PipelineTrace';
import { RadarScoreCard } from '../common/RadarScoreCard';

interface ObservationTrackerViewProps {
  llmConfig: LLMConfig;
  customPrompts: CustomPromptMap;
  customKnowledge: KnowledgeEntry[];
  archives: ChildArchiveRecord[];
  onSaveArchive: (record: ChildArchiveRecord) => void;
  onLogInteraction: (entry: InteractionLogEntry) => void;
  onSendToToyStudio: (brief: Toy3DInput) => void;
}

const PLAY_ZONES: PlayZone[] = [
  '建构区',
  '角色区',
  '美工区',
  '户外感统',
  '绘本阅读',
  '集体活动',
  '生活过渡环节'
];

const PARTEN_STEPS = ['无所事事', '旁观', '独自游戏', '平行游戏', '联合游戏', '合作游戏'];

const PRESET_NATURAL_LABELS: Record<string, string> = {
  'obs-xiaoyu-45': '小宇 · 4岁建构区',
  'obs-duoduo-56': '朵朵 · 5岁过渡环节',
  'obs-lele-34': '乐乐 · 3岁半户外感统'
};

const IEP_LABELS: Array<{ key: keyof ObservationIEPPlan; title: string }> = [
  { key: 'arrivalTransition', title: '1. 入园与活动过渡' },
  { key: 'groupActivity', title: '2. 集体教学调整' },
  { key: 'zonePlay', title: '3. 区域游戏支持' },
  { key: 'peerSupport', title: '4. 同伴互助引导' },
  { key: 'dailyCare', title: '5. 生活照料与安静角' }
];

export const ObservationTrackerView: React.FC<ObservationTrackerViewProps> = ({
  llmConfig,
  customPrompts,
  customKnowledge,
  archives,
  onSaveArchive,
  onLogInteraction,
  onSendToToyStudio
}) => {
  const presets = demoCases.observationPresets as Array<{
    id: string;
    label: string;
    childAlias: string;
    ageGroup: AgeGroup;
    playZone: PlayZone;
    selectedTags: string[];
    rawText: string;
  }>;

  const quickTagsByDomain = frameworkData.observationQuickTags as Record<DomainKey, string[]>;
  const domainLabels = frameworkData.domainLabels as Record<DomainKey, string>;

  const [subView, setSubView] = useState<'observe' | 'archive'>('observe');
  const [activePresetId, setActivePresetId] = useState(presets[0].id);

  const [childAlias, setChildAlias] = useState(presets[0].childAlias);
  const [ageGroup, setAgeGroup] = useState<AgeGroup>(presets[0].ageGroup);
  const [playZone, setPlayZone] = useState<PlayZone>(presets[0].playZone);
  const [selectedTags, setSelectedTags] = useState<string[]>(presets[0].selectedTags);
  const [rawText, setRawText] = useState(presets[0].rawText);
  const [inputSource, setInputSource] = useState<'text' | 'file' | 'photo'>('text');
  const [photoDataUrl, setPhotoDataUrl] = useState<string | undefined>();

  // Pre-hydrate first observation analysis cleanly
  const [initialBoot] = useState(() => {
    const res = runObservationOffline({
      childAlias: presets[0].childAlias,
      ageGroup: presets[0].ageGroup,
      playZone: presets[0].playZone,
      selectedTags: presets[0].selectedTags,
      rawText: presets[0].rawText
    });
    const initStages: AgentStageEvent[] = [
      { stage: 1, name: 'Stage 1 · 客观事实抽取', status: 'done', summary: res.facts[0] ?? '已完成事实清洗' },
      { stage: 2, name: 'Stage 2 · 指南与分级检索', status: 'done', summary: `命中 ${res.citations.length} 条标准` },
      { stage: 3, name: 'Stage 3 · 水平阶段与因材施教', status: 'done', summary: '已生成 5 环节支持方案' },
      { stage: 4, name: 'Stage 4 · 伦理非诊断质检', status: 'done', summary: `已合规拦截 ${res.output.ethicsLog.length} 项` }
    ];
    return { output: res.output, stages: initStages };
  });

  const [running, setRunning] = useState(false);
  const [stages, setStages] = useState<AgentStageEvent[]>(initialBoot.stages);
  const [result, setResult] = useState<ObservationOutput | null>(initialBoot.output);
  const [copiedParent, setCopiedParent] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  const [editingIep, setEditingIep] = useState(false);
  const [iepDraft, setIepDraft] = useState<ObservationIEPPlan | null>(null);
  const [iepBeforeEdit, setIepBeforeEdit] = useState<ObservationIEPPlan | null>(null);

  const [activeArchiveAlias, setActiveArchiveAlias] = useState<string>('小宇');

  const toggleTag = (tag: string) => {
    setSelectedTags((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]));
  };

  const applyPreset = (p: (typeof presets)[number]) => {
    setActivePresetId(p.id);
    setChildAlias(p.childAlias);
    setAgeGroup(p.ageGroup);
    setPlayZone(p.playZone);
    setSelectedTags(p.selectedTags);
    setRawText(p.rawText);
    setPhotoDataUrl(undefined);
    setInputSource('text');

    const pre = runObservationOffline(
      {
        childAlias: p.childAlias,
        ageGroup: p.ageGroup,
        playZone: p.playZone,
        selectedTags: p.selectedTags,
        rawText: p.rawText
      },
      customKnowledge
    );
    setResult(pre.output);
    setStages([
      { stage: 1, name: 'Stage 1 · 客观事实抽取', status: 'done', summary: pre.facts[0] ?? '已完成清洗' },
      { stage: 2, name: 'Stage 2 · 指南与分级检索', status: 'done', summary: `命中 ${pre.citations.length} 条标准` },
      { stage: 3, name: 'Stage 3 · 水平阶段与因材施教', status: 'done', summary: '已生成因材施教方案' },
      { stage: 4, name: 'Stage 4 · 伦理非诊断质检', status: 'done', summary: `已拦截 ${pre.output.ethicsLog.length} 项` }
    ]);
    setSavedNotice(false);
    setIepBeforeEdit(null);
    setEditingIep(false);
  };

  const handleRun = async () => {
    setRunning(true);
    setStages([]);
    setSavedNotice(false);
    setEditingIep(false);
    setIepBeforeEdit(null);

    try {
      const { output, stages: finalStages } = await executeAgentPipeline({
        payload: {
          module: 'observation-tracker',
          input: { childAlias, ageGroup, playZone, rawText, selectedTags, inputSource, photoDataUrl }
        },
        llmConfig,
        customPrompts,
        customKnowledge,
        onStageEvent: (ev) => setStages((prev) => [...prev, ev])
      });

      const obsRes = output as ObservationOutput;
      setResult(obsRes);
      onLogInteraction({
        id: `log-${Date.now()}`,
        timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
        module: 'observation-tracker',
        modeUsed: obsRes.modeUsed,
        inputPreview: `${obsRes.childAlias} · ${playZone} (${rawText.slice(0, 36)}...)`,
        stages: finalStages,
        citationIds: obsRes.ragCitations.map((c) => c.id),
        ethicsCount: obsRes.ethicsLog.length
      });
    } finally {
      setRunning(false);
    }
  };

  const handleSaveToArchive = () => {
    if (!result) return;
    const nowLabel = new Date().toISOString().slice(0, 10);
    onSaveArchive({
      id: `arch-${Date.now()}`,
      childAlias: result.childAlias,
      dateLabel: `${nowLabel}（新观察）`,
      ageGroup: result.ageGroup,
      playZone: result.playZone,
      supportTier: result.supportTier,
      partenStageName: result.partenStage.stageName,
      radarScores: result.radarScores,
      summary: result.stateAndStageSummary
    });
    setActiveArchiveAlias(result.childAlias);
    setSavedNotice(true);
  };

  const copyParentScript = async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.parentScript);
      setCopiedParent(true);
      setTimeout(() => setCopiedParent(false), 2000);
    } catch {
      setCopiedParent(false);
    }
  };

  const archiveAliases = useMemo(
    () => Array.from(new Set(archives.map((a) => a.childAlias))),
    [archives]
  );

  const selectedChildRecords = useMemo(
    () => archives.filter((a) => a.childAlias === activeArchiveAlias),
    [archives, activeArchiveAlias]
  );

  const latestRecord = selectedChildRecords[selectedChildRecords.length - 1];
  const prevRecord =
    selectedChildRecords.length >= 2
      ? selectedChildRecords[selectedChildRecords.length - 2]
      : undefined;

  const archiveRadarData = latestRecord
    ? (['language', 'social', 'emotion', 'cognition', 'sensory'] as DomainKey[]).map((k) => ({
        dimension: domainLabels[k],
        score: latestRecord.radarScores[k],
        compareScore: prevRecord ? prevRecord.radarScores[k] : undefined
      }))
    : [];

  const activePartenIndex = result
    ? PARTEN_STEPS.findIndex((s) => result.partenStage.stageName.includes(s))
    : -1;

  return (
    <div className="atelier-enter space-y-5">
      {/* Header + Segmented Switch */}
      <div className="no-print flex flex-wrap items-end justify-between gap-3 border-b border-[rgba(27,42,41,0.08)] pb-4">
        <div>
          <span className="text-[11px] font-bold tracking-widest text-[#2D6A4F] uppercase">
            课后游戏观察与持续追踪
          </span>
          <h2 className="font-editorial mt-0.5 text-2xl font-bold text-[#1B2A29]">
            游戏观察记录分析与因材施教
          </h2>
          <p className="mt-1 text-xs text-[#5C6B68]">
            立足幼儿园以游戏为主的保教场景：辨识幼儿发展水平与特殊儿童状态阶段，守牢非医学诊断红线
          </p>
        </div>

        <div className="inline-flex rounded-full bg-[#EDE8DC] p-1">
          <button
            type="button"
            aria-pressed={subView === 'observe'}
            onClick={() => setSubView('observe')}
            className={`min-h-[36px] rounded-full px-4 text-xs font-bold transition-all ${
              subView === 'observe'
                ? 'bg-[#FFFEFB] text-[#1B2A29] shadow-xs'
                : 'text-[#5C6B68] hover:text-[#1B2A29]'
            }`}
          >
            今日游戏观察
          </button>
          <button
            type="button"
            aria-pressed={subView === 'archive'}
            onClick={() => setSubView('archive')}
            className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full px-4 text-xs font-bold transition-all ${
              subView === 'archive'
                ? 'bg-[#FFFEFB] text-[#1B2A29] shadow-xs'
                : 'text-[#5C6B68] hover:text-[#1B2A29]'
            }`}
          >
            <History className="h-3.5 w-3.5" aria-hidden="true" />
            成长追踪档案 ({archives.length})
          </button>
        </div>
      </div>

      {subView === 'observe' ? (
        <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-12">
          {/* Left Observation Input */}
          <aside className="no-print atelier-card rounded-3xl p-5 xl:sticky xl:top-6 xl:col-span-5 space-y-4">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-bold text-[#5C6B68]">园本观察样本：</span>
              {presets.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={activePresetId === p.id}
                  onClick={() => applyPreset(p)}
                  className={`min-h-[30px] rounded-full px-2.5 text-[11px] font-semibold ${
                    activePresetId === p.id
                      ? 'bg-[#1B2A29] text-[#FFFEFB]'
                      : 'atelier-pill hover:bg-[#E4DDD0]'
                  }`}
                >
                  {PRESET_NATURAL_LABELS[p.id] ?? p.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="child-alias" className="mb-1 block text-xs font-bold text-[#5C6B68]">
                  幼儿化名（不填真名）
                </label>
                <input
                  id="child-alias"
                  type="text"
                  value={childAlias}
                  onChange={(e) => setChildAlias(e.target.value)}
                  className="w-full rounded-xl border border-[rgba(27,42,41,0.12)] bg-[#FFFEFB] px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label htmlFor="play-zone" className="mb-1 block text-xs font-bold text-[#5C6B68]">
                  游戏情境
                </label>
                <select
                  id="play-zone"
                  value={playZone}
                  onChange={(e) => setPlayZone(e.target.value as PlayZone)}
                  className="min-h-[38px] w-full rounded-xl border border-[rgba(27,42,41,0.12)] bg-[#FFFEFB] px-2.5 py-1.5 text-sm"
                >
                  {PLAY_ZONES.map((z) => (
                    <option key={z} value={z}>
                      {z}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <span className="mb-1 block text-xs font-bold text-[#5C6B68]">年龄段</span>
              <div className="grid grid-cols-3 gap-2">
                {(['3-4', '4-5', '5-6'] as AgeGroup[]).map((ag) => (
                  <button
                    key={ag}
                    type="button"
                    aria-pressed={ageGroup === ag}
                    onClick={() => setAgeGroup(ag)}
                    className={`min-h-[36px] rounded-xl border text-xs font-bold ${
                      ageGroup === ag
                        ? 'border-[#1B2A29] bg-[#1B2A29] text-white'
                        : 'border-[rgba(27,42,41,0.1)] bg-[#FAF7F1]'
                    }`}
                  >
                    {ag}岁
                  </button>
                ))}
              </div>
            </div>

            <div className="atelier-card-soft rounded-2xl p-3 space-y-2">
              <div className="text-[11px] font-bold text-[#5C6B68]">快捷行为勾选（减轻打字负担）</div>
              {(['language', 'social', 'emotion', 'cognition', 'sensory'] as DomainKey[]).map((dk) => (
                <div key={dk} className="flex flex-wrap items-center gap-1">
                  <span className="w-20 shrink-0 text-[11px] font-bold text-[#2D6A4F]">
                    {domainLabels[dk]}
                  </span>
                  {quickTagsByDomain[dk].map((tag) => {
                    const active = selectedTags.includes(tag);
                    return (
                      <button
                        key={tag}
                        type="button"
                        aria-pressed={active}
                        onClick={() => toggleTag(tag)}
                        className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                          active
                            ? 'border-[#2D6A4F] bg-[#2D6A4F] text-white'
                            : 'border-[rgba(27,42,41,0.1)] bg-white text-[#1B2A29]'
                        }`}
                      >
                        {tag}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>

            <PhotoTextInput
              label="游戏观察手记"
              placeholder="用大白话写下刚刚看到的幼儿游戏行为..."
              value={rawText}
              onChange={(next, src) => {
                setRawText(next);
                setInputSource(src);
              }}
              sceneHint="observation"
              photoDataUrl={photoDataUrl}
              onPhotoChange={setPhotoDataUrl}
            />

            <button
              type="button"
              disabled={running}
              onClick={handleRun}
              className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-2xl bg-[#C85A32] px-5 py-3 text-sm font-bold text-white shadow-sm hover:bg-[#AE4925] disabled:opacity-60"
            >
              {running ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  正在研判状态阶段与因材施教...
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" aria-hidden="true" />
                  重新分析发展水平与支持策略
                </>
              )}
            </button>
          </aside>

          {/* Right Analysis Canvas */}
          <section className="space-y-5 xl:col-span-7">
            <PipelineTrace
              stages={stages}
              citations={result?.ragCitations}
              ethicsLog={result?.ethicsLog}
              modeUsed={result?.modeUsed}
              fallbackReason={result?.fallbackReason}
            />

            {result?.needsMoreInfo && (
              <div className="atelier-card rounded-2xl border-[#B7791F]/35 bg-[#B7791F]/8 p-5 text-sm">
                <div className="font-bold text-[#8E5B10]">{result.needsMoreInfo.prompt}</div>
                <ul className="mt-2 list-inside list-disc space-y-1 text-xs text-[#5C6B68]">
                  {result.needsMoreInfo.questions.map((q) => (
                    <li key={q}>{q}</li>
                  ))}
                </ul>
              </div>
            )}

            {result && !result.needsMoreInfo && (
              <div className="space-y-5">
                {/* Summary Banner */}
                <div className="print-card atelier-card rounded-3xl p-5 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-full bg-[#EDE8DC] px-3 py-0.5 text-xs font-bold text-[#1B2A29]">
                          {result.childAlias} · {result.ageGroup}岁 · {result.playZone}
                        </span>
                        <span
                          className={`rounded-full px-3 py-0.5 text-xs font-bold ${
                            result.supportTier === 3
                              ? 'bg-[#B91C1C]/12 text-[#B91C1C]'
                              : result.supportTier === 2
                                ? 'bg-[#B7791F]/15 text-[#8E5B10]'
                                : 'bg-[#2D6A4F]/12 text-[#2D6A4F]'
                          }`}
                        >
                          {result.tierLabel}
                        </span>
                      </div>
                      <p className="mt-2.5 text-sm leading-relaxed text-[#1B2A29]">
                        {result.stateAndStageSummary}
                      </p>
                    </div>

                    <div className="no-print flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={handleSaveToArchive}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-[#2D6A4F] bg-white px-3.5 text-xs font-bold text-[#2D6A4F] hover:bg-[#2D6A4F]/8"
                      >
                        <BookmarkPlus className="h-3.5 w-3.5" aria-hidden="true" />
                        {savedNotice ? '已存入成长档案' : '存入档案'}
                      </button>
                      <button
                        type="button"
                        onClick={() => window.print()}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-[rgba(27,42,41,0.12)] bg-white px-3.5 text-xs font-bold text-[#1B2A29]"
                      >
                        <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                        打印支持单
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onSendToToyStudio({
                            sourceModule: 'observation-tracker',
                            sourceTitle: `${result.childAlias}（${result.playZone}观察）`,
                            ageGroup: result.ageGroup,
                            targetDomains: result.suggestedToyBrief.targetDomains,
                            designGoal: result.suggestedToyBrief.goal,
                            constraints: result.suggestedToyBrief.constraints,
                            preferredMoldId: result.suggestedToyBrief.moldId
                          })
                        }
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-[#1B2A29] px-3.5 text-xs font-bold text-white"
                      >
                        定制 3D 玩教具
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {result.ethicsLog.length > 0 && (
                    <div className="flex items-center gap-2 rounded-xl border border-[#C85A32]/25 bg-[#C85A32]/6 px-3.5 py-2 text-xs text-[#8E3C1D]">
                      <ShieldAlert className="h-4 w-4 shrink-0 text-[#C85A32]" aria-hidden="true" />
                      <span>
                        <strong>教育伦理护栏已生效：</strong> 已自动拦截并改写 {result.ethicsLog.length} 处医学诊断词，严格保持教育观察立场。
                      </span>
                    </div>
                  )}
                </div>

                {/* Parten 6-stage ladder + Strengths */}
                <div className="print-card atelier-card rounded-3xl p-5 space-y-4">
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="font-editorial text-base font-bold text-[#1B2A29]">
                        帕滕社会性游戏发展阶梯定位
                      </h3>
                      <span className="rounded-full bg-[#2D6A4F]/12 px-3 py-0.5 text-xs font-bold text-[#2D6A4F]">
                        {result.partenStage.stageName}
                      </span>
                    </div>

                    <div className="mt-3 grid grid-cols-3 gap-1.5 sm:grid-cols-6">
                      {PARTEN_STEPS.map((step, idx) => {
                        const isCurrent = idx === activePartenIndex;
                        const isPassed = activePartenIndex >= 0 && idx < activePartenIndex;
                        return (
                          <div
                            key={step}
                            className={`rounded-xl px-2 py-2 text-center text-[11px] font-bold transition-all ${
                              isCurrent
                                ? 'bg-[#C85A32] text-white shadow-xs'
                                : isPassed
                                  ? 'bg-[#2D6A4F]/15 text-[#2D6A4F]'
                                  : 'bg-[#FAF7F1] text-[#8B9794]'
                            }`}
                          >
                            {idx + 1}. {step}
                          </div>
                        );
                      })}
                    </div>
                    <p className="mt-2.5 text-xs leading-relaxed text-[#5C6B68]">
                      {result.partenStage.explanation}
                    </p>
                  </div>

                  <div className="grid grid-cols-1 gap-3 border-t border-[rgba(27,42,41,0.08)] pt-3 md:grid-cols-2">
                    <div>
                      <h4 className="text-xs font-bold text-[#2D6A4F]">幼儿优势闪光点</h4>
                      <ul className="mt-1.5 list-inside list-disc space-y-1 text-xs text-[#1B2A29]">
                        {result.childStrengths.map((s, i) => (
                          <li key={i}>{s}</li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-[#5C6B68]">客观轶事记录洗练</h4>
                      <ul className="mt-1.5 space-y-1 text-xs text-[#5C6B68]">
                        {result.objectiveFacts.map((f, i) => (
                          <li key={i}>{f}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </div>

                <RadarScoreCard
                  title="五维发展水平雷达图"
                  subtitle="1–5 分制评估，识别需要班级支架支持的发展方向"
                  data={(['language', 'social', 'emotion', 'cognition', 'sensory'] as DomainKey[]).map((k) => ({
                    dimension: domainLabels[k],
                    score: result.radarScores[k]
                  }))}
                  primaryName={`${result.childAlias} 当前评估`}
                />

                {/* 5-segment IEP */}
                <section className="print-card atelier-card rounded-3xl p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="font-editorial text-base font-bold text-[#1B2A29]">
                        一日生活五环节 · 因材施教策略（简化 IEP）
                      </h3>
                      <p className="text-xs text-[#5C6B68]">明天进班就能照做，支持教师人工微调</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (editingIep) {
                          setEditingIep(false);
                        } else {
                          setIepDraft({ ...result.iepPlan });
                          setEditingIep(true);
                        }
                      }}
                      className="no-print inline-flex min-h-[34px] items-center gap-1 rounded-full border border-[rgba(27,42,41,0.12)] bg-white px-3 text-xs font-semibold"
                    >
                      <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                      {editingIep ? '取消' : '人工微调'}
                    </button>
                  </div>

                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {IEP_LABELS.map(({ key, title }) => (
                      <div key={key} className="atelier-card-soft rounded-2xl p-3.5">
                        <div className="text-xs font-bold text-[#2D6A4F]">{title}</div>
                        {editingIep && iepDraft ? (
                          <textarea
                            rows={4}
                            value={iepDraft[key]}
                            onChange={(e) => setIepDraft({ ...iepDraft, [key]: e.target.value })}
                            className="mt-1.5 w-full rounded-xl border border-[#2D6A4F] bg-white p-2 text-xs leading-relaxed"
                          />
                        ) : (
                          <p className="mt-1.5 text-xs leading-relaxed text-[#1B2A29]">{result.iepPlan[key]}</p>
                        )}
                      </div>
                    ))}
                  </div>

                  {editingIep && iepDraft && (
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => {
                          setIepBeforeEdit(iepBeforeEdit ?? result.iepPlan);
                          setResult({ ...result, iepPlan: iepDraft });
                          setEditingIep(false);
                        }}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-[#2D6A4F] px-4 text-xs font-bold text-white"
                      >
                        <Save className="h-3.5 w-3.5" aria-hidden="true" />
                        保存人工校验终版
                      </button>
                    </div>
                  )}

                  {iepBeforeEdit && (
                    <div className="rounded-xl bg-[#2D6A4F]/8 px-3 py-2 text-xs text-[#2D6A4F]">
                      已保留教师人工校准终版，可随档案与佐证材料包一并导出。
                    </div>
                  )}
                </section>

                {/* Parent Letter & Referral */}
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div className="print-card atelier-card rounded-2xl border-l-4 border-l-[#C85A32] p-4">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="flex items-center gap-1.5 text-sm font-bold text-[#C85A32]">
                        <HeartHandshake className="h-4 w-4" aria-hidden="true" />
                        温和家园沟通参考信笺
                      </h3>
                      <button
                        type="button"
                        onClick={copyParentScript}
                        className="no-print inline-flex min-h-[30px] items-center gap-1 rounded-full bg-[#FAF7F1] px-2.5 text-xs font-semibold text-[#1B2A29]"
                      >
                        {copiedParent ? <Check className="h-3 w-3 text-[#2D6A4F]" /> : <Copy className="h-3 w-3" />}
                        {copiedParent ? '已复制' : '复制话术'}
                      </button>
                    </div>
                    <p className="mt-2.5 rounded-xl bg-[#FAF7F1] p-3 text-xs leading-relaxed text-[#1B2A29]">
                      {result.parentScript}
                    </p>
                  </div>

                  <div className="print-card atelier-card rounded-2xl p-4 space-y-2">
                    <h3 className="text-sm font-bold text-[#B7791F]">转介与非临床观察边界说明</h3>
                    <p className="text-xs leading-relaxed text-[#1B2A29]">{result.referralNotice}</p>
                    <div className="rounded-xl bg-[#FAF7F1] px-3 py-2 text-[11px] text-[#5C6B68]">
                      {result.disclaimer}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </section>
        </div>
      ) : (
        /* Archive Longitudinal Comparison Tab */
        <section className="print-card atelier-card rounded-3xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[rgba(27,42,41,0.08)] pb-4">
            <div>
              <h3 className="font-editorial text-lg font-bold text-[#1B2A29]">
                匿名幼儿长期发展追踪档案
              </h3>
              <p className="text-xs text-[#5C6B68]">
                同一化名幼儿累计两次及以上观察记录时，自动叠加绘制前后变化曲线
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {archiveAliases.map((alias) => (
                <button
                  key={alias}
                  type="button"
                  aria-pressed={activeArchiveAlias === alias}
                  onClick={() => setActiveArchiveAlias(alias)}
                  className={`min-h-[36px] rounded-full px-4 text-xs font-bold ${
                    activeArchiveAlias === alias
                      ? 'bg-[#1B2A29] text-white'
                      : 'atelier-pill hover:bg-[#E4DDD0]'
                  }`}
                >
                  {alias}（{archives.filter((a) => a.childAlias === alias).length} 次）
                </button>
              ))}
            </div>
          </div>

          {latestRecord && (
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
              <div className="lg:col-span-7">
                <RadarScoreCard
                  title={`${activeArchiveAlias} · 前后阶段变化雷达对比`}
                  subtitle={
                    prevRecord
                      ? `对照 ${prevRecord.dateLabel} 与 ${latestRecord.dateLabel}`
                      : `当前记录：${latestRecord.dateLabel}`
                  }
                  data={archiveRadarData}
                  primaryName={latestRecord.dateLabel}
                  compareName={prevRecord?.dateLabel}
                />
              </div>
              <div className="space-y-3 lg:col-span-5">
                {selectedChildRecords.map((rec) => (
                  <div key={rec.id} className="atelier-card-soft rounded-2xl p-4">
                    <div className="flex items-center justify-between text-xs font-bold text-[#2D6A4F]">
                      <span>{rec.dateLabel}</span>
                      <span>
                        {rec.playZone} · {rec.partenStageName}
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-[#1B2A29]">{rec.summary}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
};
