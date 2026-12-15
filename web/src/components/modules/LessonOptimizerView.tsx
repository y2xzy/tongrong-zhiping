import React, { useState } from 'react';
import frameworkData from '@shared/data/assessment_framework.json';
import demoCases from '@shared/data/demo_cases.json';
import type {
  AgeGroup,
  AgentStageEvent,
  CustomPromptMap,
  InteractionLogEntry,
  KnowledgeEntry,
  LLMConfig,
  LessonOutput,
  Toy3DInput
} from '@shared/types';
import {
  AlertCircle,
  ArrowRight,
  BookOpenCheck,
  CheckCircle2,
  Edit3,
  Loader2,
  Printer,
  Save,
  Sparkles,
  ThumbsUp
} from 'lucide-react';
import { executeAgentPipeline } from '../../lib/agentClient';
import { PhotoTextInput } from '../common/PhotoTextInput';
import { PipelineTrace } from '../common/PipelineTrace';
import { RadarScoreCard } from '../common/RadarScoreCard';

interface LessonOptimizerViewProps {
  llmConfig: LLMConfig;
  customPrompts: CustomPromptMap;
  customKnowledge: KnowledgeEntry[];
  onLogInteraction: (entry: InteractionLogEntry) => void;
  onSendToToyStudio: (brief: Toy3DInput) => void;
}

export const LessonOptimizerView: React.FC<LessonOptimizerViewProps> = ({
  llmConfig,
  customPrompts,
  customKnowledge,
  onLogInteraction,
  onSendToToyStudio
}) => {
  const presets = demoCases.lessonPresets as Array<{
    id: string;
    label: string;
    ageGroup: AgeGroup;
    needsFocus: string[];
    title: string;
    rawText: string;
  }>;

  const [title, setTitle] = useState(presets[0].title);
  const [ageGroup, setAgeGroup] = useState<AgeGroup>(presets[0].ageGroup);
  const [needsFocus, setNeedsFocus] = useState<string[]>(presets[0].needsFocus);
  const [rawText, setRawText] = useState(presets[0].rawText);
  const [inputSource, setInputSource] = useState<'text' | 'file' | 'photo'>('text');
  const [photoDataUrl, setPhotoDataUrl] = useState<string | undefined>();

  const [running, setRunning] = useState(false);
  const [stages, setStages] = useState<AgentStageEvent[]>([]);
  const [result, setResult] = useState<LessonOutput | null>(null);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [manualEdits, setManualEdits] = useState<Record<number, { before: string; after: string }>>({});
  const [editDraft, setEditDraft] = useState('');

  const toggleFocus = (tag: string) => {
    setNeedsFocus((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]));
  };

  const applyPreset = (p: (typeof presets)[number]) => {
    setTitle(p.title);
    setAgeGroup(p.ageGroup);
    setNeedsFocus(p.needsFocus);
    setRawText(p.rawText);
    setPhotoDataUrl(undefined);
    setInputSource('text');
    setResult(null);
    setStages([]);
    setManualEdits({});
  };

  const handleAnalyze = async () => {
    setRunning(true);
    setStages([]);
    setManualEdits({});
    setEditingIndex(null);

    try {
      const { output, stages: finalStages } = await executeAgentPipeline({
        payload: {
          module: 'lesson-optimizer',
          input: { title, ageGroup, rawText, needsFocus, inputSource, photoDataUrl }
        },
        llmConfig,
        customPrompts,
        customKnowledge,
        onStageEvent: (ev) => setStages((prev) => [...prev, ev])
      });

      const lessonRes = output as LessonOutput;
      setResult(lessonRes);
      onLogInteraction({
        id: `log-${Date.now()}`,
        timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
        module: 'lesson-optimizer',
        modeUsed: lessonRes.modeUsed,
        inputPreview: `《${title || '未命名教案'}》(${rawText.slice(0, 42)}...)`,
        stages: finalStages,
        citationIds: lessonRes.ragCitations.map((c) => c.id),
        ethicsCount: lessonRes.ethicsLog.length
      });
    } finally {
      setRunning(false);
    }
  };

  const saveManualEdit = (idx: number) => {
    if (!result) return;
    const prevText = result.optimizedSections[idx].optimized;
    const nextSections = result.optimizedSections.map((s, i) =>
      i === idx ? { ...s, optimized: editDraft } : s
    );
    setResult({ ...result, optimizedSections: nextSections });
    setManualEdits((prev) => ({
      ...prev,
      [idx]: { before: prev[idx]?.before ?? prevText, after: editDraft }
    }));
    setEditingIndex(null);
  };

  const radarData = result
    ? [
        { dimension: '目标分层度', score: result.radarScores.goalLayering },
        { dimension: '多感官支持', score: result.radarScores.multiSensory },
        { dimension: '环境包容性', score: result.radarScores.environmentInclusion },
        { dimension: '同伴互助', score: result.radarScores.peerSupport },
        { dimension: '乡村低成本', score: result.radarScores.ruralFeasibility }
      ]
    : [];

  return (
    <div className="space-y-5">
      {/* Input card */}
      <section className="no-print rounded-2xl border border-[#E7E2D8] bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E7E2D8] pb-3">
          <div className="flex items-center gap-2.5">
            <BookOpenCheck className="h-5 w-5 text-[#155E63]" aria-hidden="true" />
            <div>
              <h2 className="text-lg font-bold text-[#1C252C]">模块一 · 融合教案评估与优化（课前备课）</h2>
              <p className="text-xs text-[#52606D]">
                支持手机拍照识字 / Word 上传：先分析原教案优点，再精准挑出融合缺点并优化，可直出 3D 玩教具图纸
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
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="md:col-span-2">
              <label htmlFor="lesson-title" className="mb-1 block text-sm font-semibold text-[#1C252C]">
                教案活动名称
              </label>
              <input
                id="lesson-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：小班科学活动：认识红色和黄色"
                className="w-full rounded-xl border border-[#E7E2D8] px-3.5 py-2.5 text-[15px]"
              />
            </div>

            <div>
              <span className="mb-1 block text-sm font-semibold text-[#1C252C]">适用班级年龄段</span>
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
                    {ag === '3-4' ? '小班 3-4岁' : ag === '4-5' ? '中班 4-5岁' : '大班 5-6岁'}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div>
            <span className="mb-1.5 block text-sm font-semibold text-[#1C252C]">
              班内特殊需要幼儿关注重点（可多选）
            </span>
            <div className="flex flex-wrap gap-2">
              {(frameworkData.lessonNeedsFocusOptions as string[]).map((tag) => {
                const active = needsFocus.includes(tag);
                return (
                  <button
                    key={tag}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleFocus(tag)}
                    className={`min-h-[38px] rounded-full border px-3.5 py-1 text-xs font-semibold transition-colors ${
                      active
                        ? 'border-[#155E63] bg-[#155E63] text-white'
                        : 'border-[#E7E2D8] bg-[#FAF8F4] text-[#1C252C] hover:border-[#155E63]/50'
                    }`}
                  >
                    {tag}
                  </button>
                );
              })}
            </div>
          </div>

          <PhotoTextInput
            label="原教案正文（支持拍照上传手写备课本、传 Word 或直接粘贴）"
            placeholder="请粘贴原教案的活动目标、材料准备、活动过程，或点击右上角拍照/传 Word..."
            value={rawText}
            onChange={(next, src) => {
              setRawText(next);
              setInputSource(src);
            }}
            sceneHint="lesson"
            photoDataUrl={photoDataUrl}
            onPhotoChange={setPhotoDataUrl}
          />

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <span className="text-xs text-[#52606D]">
              小提示：分析完成后支持教师逐段人工校验改写，并可一键带教案去模块三生成配套 3D 玩教具。
            </span>
            <button
              type="button"
              disabled={running}
              onClick={handleAnalyze}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#155E63] px-6 py-2.5 text-sm font-bold text-white shadow-xs hover:bg-[#0F494D] disabled:opacity-60"
            >
              {running ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  正在运行四阶段融合评估...
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" aria-hidden="true" />
                  分析原教案优缺点并生成融合方案
                </>
              )}
            </button>
          </div>
        </div>
      </section>

      {/* Pipeline tracker */}
      <PipelineTrace
        stages={stages}
        citations={result?.ragCitations}
        ethicsLog={result?.ethicsLog}
        modeUsed={result?.modeUsed}
        fallbackReason={result?.fallbackReason}
      />

      {/* Short input warning */}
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

      {/* Result area */}
      {result && !result.needsMoreInfo && (
        <div className="space-y-5">
          {/* Action header for printing & handoff */}
          <div className="no-print flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#155E63]/25 bg-[#E6F4F1]/60 p-4">
            <div>
              <div className="text-sm font-bold text-[#155E63]">
                《{result.lessonTitle}》融合评估与优化已完成
              </div>
              <div className="text-xs text-[#334155]">
                下一步可直接带着本教案需求，到模块三自动生成配套低成本 3D 打印玩教具图纸
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-[#E7E2D8] bg-white px-4 py-2 text-xs font-bold text-[#1C252C] hover:bg-[#FAF8F4]"
              >
                <Printer className="h-4 w-4" aria-hidden="true" />
                打印 A4 融合教案
              </button>
              <button
                type="button"
                onClick={() =>
                  onSendToToyStudio({
                    sourceModule: 'lesson-optimizer',
                    sourceTitle: result.lessonTitle,
                    ageGroup: result.ageGroup,
                    targetDomains: result.suggestedToyBrief.targetDomains,
                    designGoal: result.suggestedToyBrief.goal,
                    constraints: result.suggestedToyBrief.constraints,
                    preferredMoldId: result.suggestedToyBrief.moldId
                  })
                }
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[#D97706] px-4 py-2 text-xs font-bold text-white hover:bg-[#B45309]"
              >
                依据本教案生成配套 3D 玩教具图纸
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Strengths + Weaknesses + Radar */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-6">
              <div className="print-card rounded-2xl border border-emerald-200 bg-white p-4 shadow-xs">
                <h3 className="flex items-center gap-2 text-sm font-bold text-emerald-800">
                  <ThumbsUp className="h-4 w-4" aria-hidden="true" />
                  一、原教案优点（值得保留的设计亮点）
                </h3>
                <ul className="mt-2.5 space-y-2 text-sm text-[#1C252C]">
                  {result.strengths.map((s, idx) => (
                    <li key={idx} className="flex items-start gap-2 rounded-lg bg-emerald-50/70 p-2.5">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
                      <span>{s}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="print-card rounded-2xl border border-rose-200 bg-white p-4 shadow-xs">
                <h3 className="flex items-center gap-2 text-sm font-bold text-rose-800">
                  <AlertCircle className="h-4 w-4" aria-hidden="true" />
                  二、融合视角缺点与“掉队风险点”
                </h3>
                <ul className="mt-2.5 space-y-2.5 text-sm">
                  {result.weaknesses.map((w, idx) => (
                    <li key={idx} className="rounded-xl border border-rose-100 bg-rose-50/60 p-3">
                      <div className="font-bold text-rose-900">{w.section}</div>
                      <p className="mt-1 text-xs leading-relaxed text-[#334155]">{w.risk}</p>
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {w.affectedNeeds.map((n) => (
                          <span
                            key={n}
                            className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-rose-700 border border-rose-200"
                          >
                            易受影响：{n}
                          </span>
                        ))}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            <div className="lg:col-span-6">
              <RadarScoreCard
                title="原教案 5 维融合适配度诊断"
                subtitle="1–5 分评估：分数偏低维度已自动在右侧优化方案中重点补齐支架"
                data={radarData}
                primaryName="原教案适配度"
              />
            </div>
          </div>

          {/* Left-Right Diff + Teacher Manual Verification */}
          <section className="print-card rounded-2xl border border-[#E7E2D8] bg-white p-5 shadow-xs">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-[#1C252C]">
                  三、原教案 vs 优化融合教案对照（支持教师人工校验定稿）
                </h3>
                <p className="text-xs text-[#52606D]">
                  保留原教案骨架，仅针对缺点嵌入 UDL 分层目标、乡村低成本材料与应急预案
                </p>
              </div>
              {Object.keys(manualEdits).length > 0 && (
                <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold text-emerald-800">
                  已完成 {Object.keys(manualEdits).length} 处教师人工校验定稿
                </span>
              )}
            </div>

            <div className="space-y-4">
              {result.optimizedSections.map((sec, idx) => {
                const isEditing = editingIndex === idx;
                const editLog = manualEdits[idx];
                return (
                  <div key={idx} className="rounded-2xl border border-[#E7E2D8] bg-[#FAF8F4] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-sm font-bold text-[#155E63]">{sec.title}</h4>
                      <button
                        type="button"
                        onClick={() => {
                          if (isEditing) {
                            setEditingIndex(null);
                          } else {
                            setEditingIndex(idx);
                            setEditDraft(sec.optimized);
                          }
                        }}
                        className="no-print inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#E7E2D8] bg-white px-2.5 text-xs font-semibold text-[#1C252C] hover:bg-[#155E63]/5"
                      >
                        <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                        {isEditing ? '取消编辑' : '人工校验微调'}
                      </button>
                    </div>

                    <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
                      <div className="rounded-xl border border-[#E7E2D8] bg-white p-3">
                        <div className="mb-1 text-xs font-bold text-[#64748B]">原教案对应片段</div>
                        <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-[#475569]">
                          {sec.original}
                        </pre>
                      </div>

                      <div className="rounded-xl border-l-4 border-l-emerald-600 border border-emerald-200 bg-white p-3">
                        <div className="mb-1 flex items-center justify-between">
                          <span className="text-xs font-bold text-emerald-800">
                            优化后融合教案 {editLog ? '（教师已人工定稿）' : '（AI 建议）'}
                          </span>
                        </div>

                        {isEditing ? (
                          <div className="space-y-2">
                            <textarea
                              rows={5}
                              value={editDraft}
                              onChange={(e) => setEditDraft(e.target.value)}
                              className="w-full rounded-lg border border-[#155E63] p-2 text-xs leading-relaxed"
                            />
                            <button
                              type="button"
                              onClick={() => saveManualEdit(idx)}
                              className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-[#155E63] px-3 py-1 text-xs font-bold text-white"
                            >
                              <Save className="h-3.5 w-3.5" aria-hidden="true" />
                              保存人工校验终版
                            </button>
                          </div>
                        ) : (
                          <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-[#1C252C]">
                            {sec.optimized}
                          </pre>
                        )}
                      </div>
                    </div>

                    <div className="mt-3 grid grid-cols-1 gap-2 text-xs md:grid-cols-3">
                      <div className="rounded-lg bg-white px-3 py-2 border border-[#E7E2D8]">
                        <span className="font-bold text-[#155E63]">融合支架：</span>
                        {sec.scaffolds.join('；')}
                      </div>
                      <div className="rounded-lg bg-white px-3 py-2 border border-[#E7E2D8]">
                        <span className="font-bold text-[#D97706]">乡村低成本材料：</span>
                        {sec.ruralMaterials}
                      </div>
                      <div className="rounded-lg bg-white px-3 py-2 border border-[#E7E2D8]">
                        <span className="font-bold text-rose-700">突发应对：</span>
                        {sec.emergencyTip}
                      </div>
                    </div>

                    {editLog && (
                      <div className="mt-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] text-emerald-900">
                        <strong>人工校验对比留痕：</strong> 已由教师将 AI 初稿（{editLog.before.slice(0, 32)}...）修订为本班终版（{editLog.after.slice(0, 32)}...）。
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="mt-4 rounded-xl border border-[#E7E2D8] bg-[#FAF8F4] px-3.5 py-2.5 text-xs text-[#52606D]">
              {result.disclaimer}
            </div>
          </section>
        </div>
      )}
    </div>
  );
};
