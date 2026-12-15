import React, { useMemo, useState } from 'react';
import frameworkData from '@shared/data/assessment_framework.json';
import demoCases from '@shared/data/demo_cases.json';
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
  ClipboardCheck,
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

  const [childAlias, setChildAlias] = useState(presets[0].childAlias);
  const [ageGroup, setAgeGroup] = useState<AgeGroup>(presets[0].ageGroup);
  const [playZone, setPlayZone] = useState<PlayZone>(presets[0].playZone);
  const [selectedTags, setSelectedTags] = useState<string[]>(presets[0].selectedTags);
  const [rawText, setRawText] = useState(presets[0].rawText);
  const [inputSource, setInputSource] = useState<'text' | 'file' | 'photo'>('text');
  const [photoDataUrl, setPhotoDataUrl] = useState<string | undefined>();

  const [running, setRunning] = useState(false);
  const [stages, setStages] = useState<AgentStageEvent[]>([]);
  const [result, setResult] = useState<ObservationOutput | null>(null);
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
    setChildAlias(p.childAlias);
    setAgeGroup(p.ageGroup);
    setPlayZone(p.playZone);
    setSelectedTags(p.selectedTags);
    setRawText(p.rawText);
    setPhotoDataUrl(undefined);
    setInputSource('text');
    setResult(null);
    setStages([]);
    setSavedNotice(false);
    setIepBeforeEdit(null);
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

  return (
    <div className="space-y-5">
      {/* Input Section */}
      <section className="no-print rounded-2xl border border-[#E7E2D8] bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E7E2D8] pb-3">
          <div className="flex items-center gap-2.5">
            <ClipboardCheck className="h-5 w-5 text-[#155E63]" aria-hidden="true" />
            <div>
              <h2 className="text-lg font-bold text-[#1C252C]">
                模块二 · 游戏观察记录分析与因材施教（课后评估追踪）
              </h2>
              <p className="text-xs text-[#52606D]">
                紧扣幼儿园以游戏为主场景：分析幼儿发展水平、特殊儿童状态阶段与因材施教办法，支持前后追踪对比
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

        <div className="mt-4 space-y-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div>
              <label htmlFor="child-alias" className="mb-1 block text-sm font-semibold text-[#1C252C]">
                幼儿匿名化名（严禁填真实姓名）
              </label>
              <input
                id="child-alias"
                type="text"
                value={childAlias}
                onChange={(e) => setChildAlias(e.target.value)}
                placeholder="仅填化名，如：小宇、朵朵"
                className="w-full rounded-xl border border-[#E7E2D8] px-3.5 py-2.5 text-[15px]"
              />
            </div>

            <div>
              <span className="mb-1 block text-sm font-semibold text-[#1C252C]">幼儿年龄段</span>
              <div className="grid grid-cols-3 gap-2">
                {(['3-4', '4-5', '5-6'] as AgeGroup[]).map((ag) => (
                  <button
                    key={ag}
                    type="button"
                    aria-pressed={ageGroup === ag}
                    onClick={() => setAgeGroup(ag)}
                    className={`min-h-[42px] rounded-xl border text-xs font-bold ${
                      ageGroup === ag
                        ? 'border-[#155E63] bg-[#155E63] text-white'
                        : 'border-[#E7E2D8] bg-[#FAF8F4] text-[#1C252C]'
                    }`}
                  >
                    {ag}岁
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label htmlFor="play-zone" className="mb-1 block text-sm font-semibold text-[#1C252C]">
                游戏 / 保教情境
              </label>
              <select
                id="play-zone"
                value={playZone}
                onChange={(e) => setPlayZone(e.target.value as PlayZone)}
                className="min-h-[42px] w-full rounded-xl border border-[#E7E2D8] bg-white px-3 py-2 text-sm font-medium"
              >
                {PLAY_ZONES.map((z) => (
                  <option key={z} value={z}>
                    {z}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="rounded-xl border border-[#E7E2D8] bg-[#FAF8F4] p-3">
            <div className="mb-2 text-xs font-bold text-[#52606D]">
              高频游戏行为快捷点选（降低乡村教师打字负担，可多选）：
            </div>
            <div className="space-y-2">
              {(['language', 'social', 'emotion', 'cognition', 'sensory'] as DomainKey[]).map((dk) => (
                <div key={dk} className="flex flex-wrap items-center gap-1.5">
                  <span className="w-24 shrink-0 text-xs font-bold text-[#155E63]">{domainLabels[dk]}：</span>
                  {quickTagsByDomain[dk].map((tag) => {
                    const active = selectedTags.includes(tag);
                    return (
                      <button
                        key={tag}
                        type="button"
                        aria-pressed={active}
                        onClick={() => toggleTag(tag)}
                        className={`min-h-[32px] rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                          active
                            ? 'border-[#155E63] bg-[#155E63] text-white'
                            : 'border-[#E7E2D8] bg-white text-[#1C252C]'
                        }`}
                      >
                        {tag}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>

          <PhotoTextInput
            label="游戏观察记录（大白话输入、拍照传纸质观察便签或传 Word）"
            placeholder="请用大白话写下刚刚游戏中看到的情况（持续多久、孩子说了/做了什么、同伴反应）..."
            value={rawText}
            onChange={(next, src) => {
              setRawText(next);
              setInputSource(src);
            }}
            sceneHint="observation"
            photoDataUrl={photoDataUrl}
            onPhotoChange={setPhotoDataUrl}
          />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs font-medium text-rose-700">
              教育伦理承诺：严禁采集真实姓名/身份证/人脸；绝不输出任何临床医学诊断词。
            </span>
            <button
              type="button"
              disabled={running}
              onClick={handleRun}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#155E63] px-6 py-2.5 text-sm font-bold text-white shadow-xs hover:bg-[#0F494D] disabled:opacity-60"
            >
              {running ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  正在分析发展水平与因材施教策略...
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" aria-hidden="true" />
                  开始游戏观察评估与因材施教生成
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

      {result?.needsMoreInfo && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          <div className="font-bold">{result.needsMoreInfo.prompt}</div>
          <ul className="mt-2 list-inside list-disc space-y-1 text-xs">
            {result.needsMoreInfo.questions.map((q) => (
              <li key={q}>{q}</li>
            ))}
          </ul>
        </div>
      )}

      {result && !result.needsMoreInfo && (
        <div className="space-y-5">
          {/* Tier Banner & Actions */}
          <div
            className={`print-card rounded-2xl border p-4 ${
              result.supportTier === 3
                ? 'border-rose-300 bg-rose-50'
                : result.supportTier === 2
                  ? 'border-amber-300 bg-amber-50'
                  : 'border-emerald-300 bg-emerald-50'
            }`}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full bg-white px-3 py-0.5 text-xs font-bold text-[#1C252C] border border-[#E7E2D8]">
                    {result.childAlias} · {result.ageGroup}岁 · {result.playZone}
                  </span>
                  <span className="text-sm font-extrabold text-[#1C252C]">{result.tierLabel}</span>
                </div>
                <p className="mt-2 text-sm leading-relaxed text-[#1C252C]">{result.stateAndStageSummary}</p>
              </div>

              <div className="no-print flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handleSaveToArchive}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-[#155E63] bg-white px-3.5 py-1.5 text-xs font-bold text-[#155E63] hover:bg-[#155E63]/5"
                >
                  <BookmarkPlus className="h-4 w-4" aria-hidden="true" />
                  {savedNotice ? '已存入下方成长档案' : '存入课后追踪档案'}
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-[#E7E2D8] bg-white px-3.5 py-1.5 text-xs font-bold text-[#1C252C]"
                >
                  <Printer className="h-4 w-4" aria-hidden="true" />
                  打印 A4 支持单
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onSendToToyStudio({
                      sourceModule: 'observation-tracker',
                      sourceTitle: `${result.childAlias}（${result.playZone}观察追踪）`,
                      ageGroup: result.ageGroup,
                      targetDomains: result.suggestedToyBrief.targetDomains,
                      designGoal: result.suggestedToyBrief.goal,
                      constraints: result.suggestedToyBrief.constraints,
                      preferredMoldId: result.suggestedToyBrief.moldId
                    })
                  }
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#D97706] px-3.5 py-1.5 text-xs font-bold text-white hover:bg-[#B45309]"
                >
                  按观察状态微调 3D 玩教具
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>

            {result.ethicsLog.length > 0 && (
              <div className="mt-3 flex items-center gap-2 rounded-xl border border-rose-200 bg-white px-3 py-2 text-xs text-rose-800">
                <ShieldAlert className="h-4 w-4 shrink-0 text-rose-600" aria-hidden="true" />
                <span>
                  <strong>伦理护栏已介入：</strong> 已自动拦截并合规替换 {result.ethicsLog.length} 处临床医学诊断相关词（可在上方追踪栏展开查看完整修改前后日志）。
                </span>
              </div>
            )}
          </div>

          {/* Radar + Strengths & Parten */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="lg:col-span-6">
              <RadarScoreCard
                title="五维发展水平雷达图"
                subtitle="1–5 分制，分数较低的领域即班级优先融合支持方向"
                data={(['language', 'social', 'emotion', 'cognition', 'sensory'] as DomainKey[]).map((k) => ({
                  dimension: domainLabels[k],
                  score: result.radarScores[k]
                }))}
                primaryName={`${result.childAlias} 当前发展水平`}
              />
            </div>

            <div className="space-y-4 lg:col-span-6">
              <div className="print-card rounded-2xl border border-[#E7E2D8] bg-white p-4 shadow-xs">
                <h3 className="text-sm font-bold text-[#155E63]">
                  帕滕社会性游戏阶段：{result.partenStage.stageName}
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-[#334155]">{result.partenStage.explanation}</p>

                <h4 className="mt-3 text-xs font-bold text-emerald-800">幼儿优势闪光点（学习故事视角）</h4>
                <ul className="mt-1.5 list-inside list-disc space-y-1 text-xs text-[#1C252C]">
                  {result.childStrengths.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ul>

                <h4 className="mt-3 text-xs font-bold text-[#52606D]">客观轶事事实清洗</h4>
                <ul className="mt-1 space-y-1 text-xs text-[#475569]">
                  {result.objectiveFacts.map((f, i) => (
                    <li key={i}>{f}</li>
                  ))}
                </ul>
              </div>
            </div>
          </div>

          {/* 5-segment IEP + Manual Verification */}
          <section className="print-card rounded-2xl border border-[#E7E2D8] bg-white p-5 shadow-xs">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-[#1C252C]">
                  一日生活五环节 · 因材施教融合支持方案（简化版 IEP）
                </h3>
                <p className="text-xs text-[#52606D]">
                  全部采用大白话可实操建议，明天进班即可使用；支持教师人工修订定稿
                </p>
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
                className="no-print inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#E7E2D8] bg-[#FAF8F4] px-3 py-1.5 text-xs font-semibold text-[#1C252C]"
              >
                <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                {editingIep ? '取消修订' : '教师人工校验微调'}
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
              {IEP_LABELS.map(({ key, title }) => (
                <div key={key} className="rounded-xl border border-[#E7E2D8] bg-[#FAF8F4] p-3.5">
                  <div className="text-xs font-bold text-[#155E63]">{title}</div>
                  {editingIep && iepDraft ? (
                    <textarea
                      rows={4}
                      value={iepDraft[key]}
                      onChange={(e) => setIepDraft({ ...iepDraft, [key]: e.target.value })}
                      className="mt-1.5 w-full rounded-lg border border-[#155E63] bg-white p-2 text-xs leading-relaxed"
                    />
                  ) : (
                    <p className="mt-1.5 text-xs leading-relaxed text-[#1C252C]">{result.iepPlan[key]}</p>
                  )}
                </div>
              ))}
            </div>

            {editingIep && iepDraft && (
              <div className="mt-3 flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    setIepBeforeEdit(iepBeforeEdit ?? result.iepPlan);
                    setResult({ ...result, iepPlan: iepDraft });
                    setEditingIep(false);
                  }}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#155E63] px-4 py-2 text-xs font-bold text-white"
                >
                  <Save className="h-4 w-4" aria-hidden="true" />
                  保存人工校验终版
                </button>
              </div>
            )}

            {iepBeforeEdit && (
              <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
                <strong>AI 初稿 vs 教师人工校验终版对比留痕：</strong> 教师已结合本班具体环境完成个性化校准，已保存为最终可执行版本。
              </div>
            )}
          </section>

          {/* Parent Script + Referral + Disclaimer */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="print-card rounded-2xl border border-[#E7E2D8] bg-white p-4 shadow-xs">
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-sm font-bold text-[#155E63]">
                  <HeartHandshake className="h-4 w-4" aria-hidden="true" />
                  温和家园沟通参考话术（不贴标签）
                </h3>
                <button
                  type="button"
                  onClick={copyParentScript}
                  className="no-print inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[#E7E2D8] px-2.5 text-xs font-semibold text-[#1C252C]"
                >
                  {copiedParent ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedParent ? '已复制' : '一键复制'}
                </button>
              </div>
              <p className="mt-2 rounded-xl bg-[#FAF8F4] p-3 text-xs leading-relaxed text-[#1C252C]">
                {result.parentScript}
              </p>
            </div>

            <div className="print-card rounded-2xl border border-[#E7E2D8] bg-white p-4 shadow-xs space-y-2">
              <h3 className="text-sm font-bold text-[#D97706]">专业转介建议与教育伦理免责声明</h3>
              <p className="text-xs leading-relaxed text-[#1C252C]">{result.referralNotice}</p>
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] font-medium text-rose-900">
                {result.disclaimer}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Longitudinal Archive & Before/After Comparison */}
      <section className="print-card rounded-2xl border border-[#E7E2D8] bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E7E2D8] pb-3">
          <div className="flex items-center gap-2">
            <History className="h-5 w-5 text-[#155E63]" aria-hidden="true" />
            <div>
              <h3 className="text-base font-bold text-[#1C252C]">
                课后成长追踪档案（同一化名幼儿多次观察自动叠图对比）
              </h3>
              <p className="text-xs text-[#52606D]">
                已内置「小宇 9 月初评 → 11 月复评」示范追踪记录，可点击上方“存入课后追踪档案”持续累积
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {archiveAliases.map((alias) => (
              <button
                key={alias}
                type="button"
                aria-pressed={activeArchiveAlias === alias}
                onClick={() => setActiveArchiveAlias(alias)}
                className={`min-h-[34px] rounded-full border px-3 py-1 text-xs font-bold ${
                  activeArchiveAlias === alias
                    ? 'border-[#155E63] bg-[#155E63] text-white'
                    : 'border-[#E7E2D8] bg-[#FAF8F4] text-[#1C252C]'
                }`}
              >
                {alias}（{archives.filter((a) => a.childAlias === alias).length} 次记录）
              </button>
            ))}
          </div>
        </div>

        {latestRecord && (
          <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <RadarScoreCard
                title={`${activeArchiveAlias} · 成长追踪发展对比`}
                subtitle={
                  prevRecord
                    ? `对比 ${prevRecord.dateLabel} 与 ${latestRecord.dateLabel} 五维变化`
                    : `当前记录：${latestRecord.dateLabel}（再存入 1 次即可生成前后对比曲线）`
                }
                data={archiveRadarData}
                primaryName={latestRecord.dateLabel}
                compareName={prevRecord?.dateLabel}
              />
            </div>
            <div className="space-y-2.5 lg:col-span-5">
              {selectedChildRecords.map((rec) => (
                <div key={rec.id} className="rounded-xl border border-[#E7E2D8] bg-[#FAF8F4] p-3">
                  <div className="flex items-center justify-between text-xs font-bold text-[#155E63]">
                    <span>{rec.dateLabel}</span>
                    <span>
                      {rec.playZone} · {rec.partenStageName}
                    </span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-[#334155]">{rec.summary}</p>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
