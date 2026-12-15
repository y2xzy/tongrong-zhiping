import React, { useState } from 'react';
import frameworkData from '@shared/data/assessment_framework.json';
import demoCases from '@shared/data/demo_cases.json';
import { runLessonOffline } from '@shared/agent/offlineEngine';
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

const PRESET_SHORT_LABELS: Record<string, string> = {
  'lesson-color-34': '小班科学 · 认识红黄',
  'lesson-rabbit-45': '中班体育 · 小兔拔萝卜'
};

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

  const [activePresetId, setActivePresetId] = useState(presets[0].id);
  const [title, setTitle] = useState(presets[0].title);
  const [ageGroup, setAgeGroup] = useState<AgeGroup>(presets[0].ageGroup);
  const [needsFocus, setNeedsFocus] = useState<string[]>(presets[0].needsFocus);
  const [rawText, setRawText] = useState(presets[0].rawText);
  const [inputSource, setInputSource] = useState<'text' | 'file' | 'photo'>('text');
  const [photoDataUrl, setPhotoDataUrl] = useState<string | undefined>();

  // Pre-hydrate first view immediately so users never land on an empty form
  const [initialBoot] = useState(() => {
    const res = runLessonOffline({
      title: presets[0].title,
      ageGroup: presets[0].ageGroup,
      needsFocus: presets[0].needsFocus,
      rawText: presets[0].rawText
    });
    const initStages: AgentStageEvent[] = [
      { stage: 1, name: 'Stage 1 · 教案结构拆解', status: 'done', summary: res.facts[0] ?? '完成拆解' },
      { stage: 2, name: 'Stage 2 · 循证策略检索', status: 'done', summary: `命中 ${res.citations.length} 条标准` },
      { stage: 3, name: 'Stage 3 · 优缺点与方案生成', status: 'done', summary: '已生成融合教案' },
      { stage: 4, name: 'Stage 4 · 伦理与去标签质检', status: 'done', summary: '合规校验通过' }
    ];
    return { output: res.output, stages: initStages };
  });

  const [running, setRunning] = useState(false);
  const [stages, setStages] = useState<AgentStageEvent[]>(initialBoot.stages);
  const [result, setResult] = useState<LessonOutput | null>(initialBoot.output);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [manualEdits, setManualEdits] = useState<Record<number, { before: string; after: string }>>({});
  const [editDraft, setEditDraft] = useState('');

  const toggleFocus = (tag: string) => {
    setNeedsFocus((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]));
  };

  const applyPreset = (p: (typeof presets)[number]) => {
    setActivePresetId(p.id);
    setTitle(p.title);
    setAgeGroup(p.ageGroup);
    setNeedsFocus(p.needsFocus);
    setRawText(p.rawText);
    setPhotoDataUrl(undefined);
    setInputSource('text');
    const pre = runLessonOffline(
      { title: p.title, ageGroup: p.ageGroup, needsFocus: p.needsFocus, rawText: p.rawText },
      customKnowledge
    );
    setResult(pre.output);
    setStages([
      { stage: 1, name: 'Stage 1 · 教案结构拆解', status: 'done', summary: pre.facts[0] ?? '完成拆解' },
      { stage: 2, name: 'Stage 2 · 循证策略检索', status: 'done', summary: `命中 ${pre.citations.length} 条标准` },
      { stage: 3, name: 'Stage 3 · 优缺点与方案生成', status: 'done', summary: '已生成融合教案' },
      { stage: 4, name: 'Stage 4 · 伦理与去标签质检', status: 'done', summary: '合规校验通过' }
    ]);
    setManualEdits({});
    setEditingIndex(null);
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
        inputPreview: `《${title || '未命名教案'}》(${rawText.slice(0, 40)}...)`,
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
    <div className="atelier-enter space-y-5">
      {/* Page Title Header */}
      <div className="no-print flex flex-wrap items-end justify-between gap-3 border-b border-[rgba(27,42,41,0.08)] pb-4">
        <div>
          <span className="text-[11px] font-bold tracking-widest text-[#C85A32] uppercase">
            课前融合备课工坊
          </span>
          <h2 className="font-editorial mt-0.5 text-2xl font-bold text-[#1B2A29]">
            融合教案评估与优化
          </h2>
          <p className="mt-1 text-xs text-[#5C6B68]">
            拍照上传纸质教案或导入 Word 文档，先肯定优点、再标出融合缺口并微调教案，直出配套 3D 玩教具图纸
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-[#5C6B68]">示范教案：</span>
          {presets.map((p) => (
            <button
              key={p.id}
              type="button"
              aria-pressed={activePresetId === p.id}
              onClick={() => applyPreset(p)}
              className={`min-h-[34px] rounded-full px-3.5 text-xs font-semibold transition-colors ${
                activePresetId === p.id
                  ? 'bg-[#1B2A29] text-[#FFFEFB]'
                  : 'atelier-pill hover:bg-[#E4DDD0]'
              }`}
            >
              {PRESET_SHORT_LABELS[p.id] ?? p.label}
            </button>
          ))}
        </div>
      </div>

      {/* Split-Pane Studio */}
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-12">
        {/* Left Input Drawer */}
        <aside className="no-print atelier-card rounded-3xl p-5 xl:sticky xl:top-6 xl:col-span-5 space-y-4">
          <div>
            <label htmlFor="lesson-title" className="mb-1.5 block text-xs font-bold text-[#5C6B68]">
              活动名称
            </label>
            <input
              id="lesson-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：小班科学活动：认识红色和黄色"
              className="w-full rounded-xl border border-[rgba(27,42,41,0.12)] bg-[#FFFEFB] px-3.5 py-2.5 text-sm font-medium text-[#1B2A29]"
            />
          </div>

          <div>
            <span className="mb-1.5 block text-xs font-bold text-[#5C6B68]">班级年龄段</span>
            <div className="grid grid-cols-3 gap-2">
              {(['3-4', '4-5', '5-6'] as AgeGroup[]).map((ag) => (
                <button
                  key={ag}
                  type="button"
                  aria-pressed={ageGroup === ag}
                  onClick={() => setAgeGroup(ag)}
                  className={`min-h-[38px] rounded-xl border text-xs font-bold transition-all ${
                    ageGroup === ag
                      ? 'border-[#1B2A29] bg-[#1B2A29] text-[#FFFEFB]'
                      : 'border-[rgba(27,42,41,0.1)] bg-[#FAF7F1] text-[#1B2A29]'
                  }`}
                >
                  {ag === '3-4' ? '小班 3–4岁' : ag === '4-5' ? '中班 4–5岁' : '大班 5–6岁'}
                </button>
              ))}
            </div>
          </div>

          <div>
            <span className="mb-1.5 block text-xs font-bold text-[#5C6B68]">
              班内特需幼儿关注点（可多选）
            </span>
            <div className="flex flex-wrap gap-1.5">
              {(frameworkData.lessonNeedsFocusOptions as string[]).map((tag) => {
                const active = needsFocus.includes(tag);
                return (
                  <button
                    key={tag}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleFocus(tag)}
                    className={`min-h-[32px] rounded-full border px-3 text-[11px] font-semibold transition-colors ${
                      active
                        ? 'border-[#2D6A4F] bg-[#2D6A4F] text-white'
                        : 'border-[rgba(27,42,41,0.1)] bg-[#FAF7F1] text-[#1B2A29] hover:border-[#2D6A4F]'
                    }`}
                  >
                    {tag}
                  </button>
                );
              })}
            </div>
          </div>

          <PhotoTextInput
            label="原教案正文"
            placeholder="请粘贴原教案内容，或点击上方按钮拍照/导入 Word..."
            value={rawText}
            onChange={(next, src) => {
              setRawText(next);
              setInputSource(src);
            }}
            sceneHint="lesson"
            photoDataUrl={photoDataUrl}
            onPhotoChange={setPhotoDataUrl}
          />

          <button
            type="button"
            disabled={running}
            onClick={handleAnalyze}
            className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-2xl bg-[#C85A32] px-5 py-3 text-sm font-bold text-white shadow-sm transition-colors hover:bg-[#AE4925] disabled:opacity-60"
          >
            {running ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                正在评估优缺点并重构融合教案...
              </>
            ) : (
              <>
                <Sparkles className="h-4 w-4" aria-hidden="true" />
                重新分析并优化教案
              </>
            )}
          </button>
        </aside>

        {/* Right Editorial Canvas */}
        <section className="space-y-5 xl:col-span-7">
          <PipelineTrace
            stages={stages}
            citations={result?.ragCitations}
            ethicsLog={result?.ethicsLog}
            modeUsed={result?.modeUsed}
            fallbackReason={result?.fallbackReason}
          />

          {result?.needsMoreInfo && (
            <div className="atelier-card rounded-2xl border-[#B7791F]/35 bg-[#B7791F]/8 p-5 text-sm text-[#1B2A29]">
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
              {/* Top Action Strip */}
              <div className="no-print atelier-card flex flex-wrap items-center justify-between gap-3 rounded-2xl px-5 py-3.5">
                <div>
                  <h3 className="font-editorial text-lg font-bold text-[#1B2A29]">
                    《{result.lessonTitle}》
                  </h3>
                  <p className="text-xs text-[#5C6B68]">
                    已完成优缺点诊断与 UDL 分层支架嵌入 · 可直接打印或推导配套 3D 玩教具
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-[rgba(27,42,41,0.12)] bg-white px-3.5 text-xs font-bold text-[#1B2A29] hover:bg-[#FAF7F1]"
                  >
                    <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                    打印教案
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
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-[#1B2A29] px-4 text-xs font-bold text-[#FFFEFB] hover:bg-[#2B403F]"
                  >
                    依此教案出 3D 玩教具
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>

              {/* Strengths & Weaknesses */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="print-card atelier-card rounded-2xl p-4">
                  <h4 className="flex items-center gap-1.5 text-xs font-bold tracking-wide text-[#2D6A4F] uppercase">
                    <ThumbsUp className="h-4 w-4" aria-hidden="true" />
                    原教案优点（值得保留）
                  </h4>
                  <ul className="mt-2.5 space-y-2 text-xs leading-relaxed text-[#1B2A29]">
                    {result.strengths.map((s, idx) => (
                      <li key={idx} className="flex items-start gap-2 rounded-xl bg-[#2D6A4F]/6 p-2.5">
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#2D6A4F]" aria-hidden="true" />
                        <span>{s}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="print-card atelier-card rounded-2xl p-4">
                  <h4 className="flex items-center gap-1.5 text-xs font-bold tracking-wide text-[#B91C1C] uppercase">
                    <AlertCircle className="h-4 w-4" aria-hidden="true" />
                    融合视角缺点与掉队风险
                  </h4>
                  <ul className="mt-2.5 space-y-2 text-xs">
                    {result.weaknesses.map((w, idx) => (
                      <li key={idx} className="rounded-xl bg-[#C85A32]/7 p-2.5">
                        <div className="font-bold text-[#1B2A29]">{w.section}</div>
                        <p className="mt-0.5 leading-relaxed text-[#5C6B68]">{w.risk}</p>
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {w.affectedNeeds.map((n) => (
                            <span
                              key={n}
                              className="rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold text-[#C85A32]"
                            >
                              {n}
                            </span>
                          ))}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>

              <RadarScoreCard
                title="原教案五维融合适配度诊断"
                subtitle="1–5 分制评估，低分环节已在下方融合教案中重点补齐低成本支架"
                data={radarData}
                primaryName="原教案适配度"
              />

              {/* Diff & Inline Teacher Calibration */}
              <div className="print-card atelier-card rounded-3xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="font-editorial text-base font-bold text-[#1B2A29]">
                      原教案 vs 优化融合教案对照
                    </h4>
                    <p className="text-xs text-[#5C6B68]">
                      保留教师原本思路，仅按缺点逐段补齐分层目标、乡村代用材料与应急预案
                    </p>
                  </div>
                  {Object.keys(manualEdits).length > 0 && (
                    <span className="rounded-full bg-[#2D6A4F]/12 px-3 py-1 text-[11px] font-bold text-[#2D6A4F]">
                      已人工校验定稿 {Object.keys(manualEdits).length} 处
                    </span>
                  )}
                </div>

                {result.optimizedSections.map((sec, idx) => {
                  const isEditing = editingIndex === idx;
                  const editLog = manualEdits[idx];
                  return (
                    <div key={idx} className="atelier-card-soft rounded-2xl p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h5 className="text-sm font-bold text-[#1B2A29]">{sec.title}</h5>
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
                          className="no-print inline-flex min-h-[32px] items-center gap-1 rounded-full border border-[rgba(27,42,41,0.12)] bg-white px-3 text-xs font-semibold text-[#1B2A29] hover:border-[#C85A32]"
                        >
                          <Edit3 className="h-3 w-3" aria-hidden="true" />
                          {isEditing ? '取消' : '人工微调'}
                        </button>
                      </div>

                      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                        <div className="rounded-xl bg-white/80 p-3 border border-[rgba(27,42,41,0.06)]">
                          <div className="mb-1 text-[11px] font-bold text-[#7B8885]">原教案片段</div>
                          <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-[#5C6B68]">
                            {sec.original}
                          </pre>
                        </div>

                        <div className="rounded-xl border-l-4 border-l-[#2D6A4F] bg-white p-3 border border-[#2D6A4F]/20">
                          <div className="mb-1 text-[11px] font-bold text-[#2D6A4F]">
                            融合优化稿 {editLog ? '· 教师已定稿' : ''}
                          </div>

                          {isEditing ? (
                            <div className="space-y-2">
                              <textarea
                                rows={5}
                                value={editDraft}
                                onChange={(e) => setEditDraft(e.target.value)}
                                className="w-full rounded-xl border border-[#2D6A4F] p-2.5 text-xs leading-relaxed"
                              />
                              <button
                                type="button"
                                onClick={() => saveManualEdit(idx)}
                                className="inline-flex min-h-[34px] items-center gap-1 rounded-full bg-[#2D6A4F] px-3.5 text-xs font-bold text-white"
                              >
                                <Save className="h-3.5 w-3.5" aria-hidden="true" />
                                保存人工终版
                              </button>
                            </div>
                          ) : (
                            <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-[#1B2A29]">
                              {sec.optimized}
                            </pre>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-2 text-xs md:grid-cols-3">
                        <div className="rounded-xl bg-white px-3 py-2 border border-[rgba(27,42,41,0.06)]">
                          <span className="font-bold text-[#2D6A4F]">融合支架：</span>
                          {sec.scaffolds.join('；')}
                        </div>
                        <div className="rounded-xl bg-white px-3 py-2 border border-[rgba(27,42,41,0.06)]">
                          <span className="font-bold text-[#B7791F]">乡村材料：</span>
                          {sec.ruralMaterials}
                        </div>
                        <div className="rounded-xl bg-white px-3 py-2 border border-[rgba(27,42,41,0.06)]">
                          <span className="font-bold text-[#C85A32]">突发安抚：</span>
                          {sec.emergencyTip}
                        </div>
                      </div>

                      {editLog && (
                        <div className="rounded-xl bg-[#2D6A4F]/8 px-3 py-2 text-[11px] text-[#2D6A4F]">
                          <strong>人工校准记录：</strong>已根据本班实际把 AI 建议微调为最终教案。
                        </div>
                      )}
                    </div>
                  );
                })}

                <div className="rounded-xl bg-[#FAF7F1] px-3.5 py-2.5 text-[11px] text-[#5C6B68]">
                  {result.disclaimer}
                </div>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
