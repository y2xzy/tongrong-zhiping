import React, { useState } from 'react';
import { MOLD_CATALOG } from '@shared/cad';
import type { LessonOutput, Toy3DInput } from '@shared/types';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Columns2,
  Download,
  Edit3,
  Printer,
  Save,
  ThumbsUp
} from 'lucide-react';
import { exportLessonToWord } from '../../lib/exporters';
import { RadarScoreCard } from '../common/RadarScoreCard';

interface LessonCanvasProps {
  lesson: LessonOutput;
  fullscreen: boolean;
  onUpdateLesson: (next: LessonOutput) => void;
  onCreateToyFromBrief: (brief: Toy3DInput) => void;
}

export const LessonCanvas: React.FC<LessonCanvasProps> = ({
  lesson,
  fullscreen,
  onUpdateLesson,
  onCreateToyFromBrief
}) => {
  const [showCompare, setShowCompare] = useState(false);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [editedIndices, setEditedIndices] = useState<Record<number, boolean>>({});
  const [evidenceOpen, setEvidenceOpen] = useState(false);

  const radarData = [
    { dimension: '目标分层支持', score: lesson.radarScores.goalLayering },
    { dimension: '多感官教学通道', score: lesson.radarScores.multiSensory },
    { dimension: '课堂环境包容性', score: lesson.radarScores.environmentInclusion },
    { dimension: '同伴互助设计', score: lesson.radarScores.peerSupport },
    { dimension: '乡村低成本落地', score: lesson.radarScores.ruralFeasibility }
  ];

  const suggestedMold = MOLD_CATALOG.find((m) => m.moldId === lesson.suggestedToyBrief.moldId);

  const saveEdit = (idx: number) => {
    const nextSections = lesson.optimizedSections.map((s, i) =>
      i === idx ? { ...s, optimized: editDraft } : s
    );
    onUpdateLesson({ ...lesson, optimizedSections: nextSections });
    setEditedIndices((prev) => ({ ...prev, [idx]: true }));
    setEditingIndex(null);
  };

  const ageLabel =
    lesson.ageGroup === '3-4' ? '小班（3–4岁）' : lesson.ageGroup === '4-5' ? '中班（4–5岁）' : '大班（5–6岁）';

  return (
    <div className="space-y-6">
      {/* Header & Clean Action Strip */}
      <div className="space-y-3 border-b border-[rgba(24,34,32,0.08)] pb-5">
        <div className="flex flex-wrap items-center gap-2 text-[13px] font-semibold text-[#1E5641]">
          <span>{ageLabel}</span>
          <span>·</span>
          <span>{lesson.modeUsed === 'live' ? '大模型实时优化' : '园本离线循证优化'}</span>
        </div>
        <h2 className="font-editorial text-2xl font-bold text-[#182220]">{lesson.lessonTitle}</h2>

        <div className="no-print flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => exportLessonToWord(lesson)}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#1E5641] px-4 text-[13.5px] font-semibold text-white hover:bg-[#174433]"
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            导出 Word 教案 (.doc)
          </button>

          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-[rgba(24,34,32,0.12)] bg-white px-3.5 text-[13.5px] font-semibold text-[#182220] hover:bg-[#F5F3EE]"
          >
            <Printer className="h-4 w-4 text-[#52605D]" aria-hidden="true" />
            打印一页纸
          </button>

          <button
            type="button"
            aria-pressed={showCompare}
            onClick={() => setShowCompare((v) => !v)}
            className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-3.5 text-[13.5px] font-semibold transition-colors ${
              showCompare
                ? 'border-[#1E5641] bg-[#E9F3EE] text-[#1E5641]'
                : 'border-[rgba(24,34,32,0.12)] bg-white text-[#182220] hover:bg-[#F5F3EE]'
            }`}
          >
            <Columns2 className="h-4 w-4" aria-hidden="true" />
            {showCompare ? '隐藏原教案对照' : '对照原教案改动'}
          </button>
        </div>
      </div>

      {/* Balanced Strengths & Weaknesses (Stacked to prevent mismatched column voids) */}
      <div className="space-y-4">
        <section className="rounded-2xl border border-[#1E5641]/18 bg-[#E9F3EE]/55 p-5 space-y-2.5">
          <h3 className="flex items-center gap-2 text-[15px] font-bold text-[#1E5641]">
            <ThumbsUp className="h-4 w-4 shrink-0" aria-hidden="true" />
            原教案值得保留的亮点
          </h3>
          <ul className="space-y-1.5 text-[14.5px] text-[#182220]">
            {lesson.strengths.map((s, i) => (
              <li key={i} className="flex items-start gap-2">
                <CheckCircle2 className="mt-1 h-4 w-4 shrink-0 text-[#1E5641]" aria-hidden="true" />
                <span>{s}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="rounded-2xl border border-[#C2572E]/22 bg-[#FCF0EA]/70 p-5 space-y-3">
          <h3 className="flex items-center gap-2 text-[15px] font-bold text-[#C2572E]">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            容易让特殊孩子掉队的卡点（已帮您改掉）
          </h3>
          <div className="space-y-2.5">
            {lesson.weaknesses.map((w, i) => (
              <div key={i} className="rounded-xl bg-white/85 px-4 py-3 border border-[rgba(24,34,32,0.06)]">
                <div className="text-[14px] font-bold text-[#182220]">{w.section}</div>
                <p className="mt-1 text-[14px] text-[#52605D]">{w.risk}</p>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* Optimized Lesson Sections (Single clean container per section, no box-in-box soup) */}
      <section className="space-y-4">
        <h3 className="font-editorial text-lg font-bold text-[#182220]">
          改好后的教案（明天进班可直接用）
        </h3>

        <div className="space-y-4">
          {lesson.optimizedSections.map((sec, idx) => {
            const isEditing = editingIndex === idx;
            return (
              <article
                key={idx}
                className="surface-card rounded-2xl p-5 space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <h4 className="text-[16px] font-bold text-[#182220]">{sec.title}</h4>
                    {editedIndices[idx] && (
                      <span className="rounded-full bg-[#E9F3EE] px-2.5 py-0.5 text-[12.5px] font-semibold text-[#1E5641]">
                        教师已校准
                      </span>
                    )}
                  </div>

                  {!isEditing && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditDraft(sec.optimized);
                        setEditingIndex(idx);
                      }}
                      className="no-print inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-[rgba(24,34,32,0.12)] px-3 text-[13px] font-semibold text-[#52605D] hover:bg-[#F5F3EE] hover:text-[#182220]"
                    >
                      <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                      修改文字
                    </button>
                  )}
                </div>

                <div className={showCompare ? 'grid grid-cols-1 gap-4 md:grid-cols-2' : 'space-y-3'}>
                  {showCompare && (
                    <div className="rounded-xl bg-[#F5F3EE] p-4 text-[14px] text-[#52605D]">
                      <div className="mb-1.5 text-[12.5px] font-bold text-[#6E7A77]">修改前原教案</div>
                      <p className="whitespace-pre-wrap leading-relaxed">{sec.original}</p>
                    </div>
                  )}

                  <div className={showCompare ? 'rounded-xl bg-[#E9F3EE]/50 p-4' : ''}>
                    {showCompare && (
                      <div className="mb-1.5 text-[12.5px] font-bold text-[#1E5641]">融合优化后</div>
                    )}
                    {isEditing ? (
                      <div className="space-y-2.5">
                        <textarea
                          rows={5}
                          value={editDraft}
                          onChange={(e) => setEditDraft(e.target.value)}
                          className="w-full rounded-xl border border-[#1E5641] bg-white p-3 text-[15px] leading-relaxed"
                        />
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingIndex(null)}
                            className="min-h-[36px] rounded-full px-4 text-[13px] font-medium text-[#52605D] hover:bg-[#F5F3EE]"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            onClick={() => saveEdit(idx)}
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-[#1E5641] px-4 text-[13px] font-semibold text-white"
                          >
                            <Save className="h-3.5 w-3.5" aria-hidden="true" />
                            保存修改
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-[#182220]">
                        {sec.optimized}
                      </p>
                    )}
                  </div>
                </div>

                {/* Clean hairline divider + 2 practical teacher tips */}
                <div className="grid grid-cols-1 gap-3 border-t border-[rgba(24,34,32,0.08)] pt-3.5 sm:grid-cols-2 text-[13.5px]">
                  <div>
                    <span className="font-bold text-[#1E5641]">村里随手材料：</span>
                    <span className="text-[#52605D]">{sec.ruralMaterials}</span>
                  </div>
                  <div>
                    <span className="font-bold text-[#C2572E]">孩子哭闹怎么安抚：</span>
                    <span className="text-[#52605D]">{sec.emergencyTip}</span>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* Companion 3D Toy Recommendation Banner */}
      <section className="no-print flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[#C2572E]/22 bg-[#FCF0EA]/65 p-5">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="text-[13px] font-bold text-[#C2572E]">顺手配一个防误吞教具</div>
          <div className="text-[16px] font-bold text-[#182220]">
            推荐打印：{suggestedMold?.name ?? '多纹理触觉感知配对板'}
          </div>
          <p className="text-[14px] text-[#52605D]">{lesson.suggestedToyBrief.goal}</p>
        </div>

        <button
          type="button"
          onClick={() =>
            onCreateToyFromBrief({
              sourceModule: 'lesson-optimizer',
              sourceTitle: lesson.lessonTitle,
              ageGroup: lesson.suggestedToyBrief.ageGroup,
              targetDomains: lesson.suggestedToyBrief.targetDomains,
              designGoal: lesson.suggestedToyBrief.goal,
              constraints: lesson.suggestedToyBrief.constraints,
              preferredMoldId: lesson.suggestedToyBrief.moldId
            })
          }
          className="inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded-full bg-[#C2572E] px-5 text-[14px] font-semibold text-white hover:bg-[#A64722]"
        >
          生成 3D 打印图纸
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </section>

      {/* Radar Overview */}
      <RadarScoreCard
        title="教案融合友好度评估"
        subtitle="1–5 分制自检，帮您看清这节课哪里好、哪里还需要支架"
        data={radarData}
        primaryName="原教案基线诊断"
        layout={fullscreen ? 'auto' : 'stacked'}
      />

      {/* Collapsible Professional Citations & Ethics Drawer */}
      <div className="rounded-2xl border border-[rgba(24,34,32,0.08)] bg-white">
        <button
          type="button"
          aria-expanded={evidenceOpen}
          onClick={() => setEvidenceOpen((v) => !v)}
          className="flex min-h-[48px] w-full items-center justify-between px-5 text-[14px] font-semibold text-[#52605D] hover:text-[#182220]"
        >
          <span>查看专业依据与合规质检记录（共命中 {lesson.ragCitations.length} 条幼教标准）</span>
          <ChevronDown
            className={`h-4 w-4 transition-transform ${evidenceOpen ? 'rotate-180' : ''}`}
            aria-hidden="true"
          />
        </button>
        {evidenceOpen && (
          <div className="border-t border-[rgba(24,34,32,0.08)] px-5 py-4 space-y-3 text-[13.5px] text-[#52605D]">
            <p className="rounded-xl bg-[#F5F3EE] p-3 text-[#182220]">{lesson.disclaimer}</p>
            <div className="space-y-2">
              {lesson.ragCitations.map((c) => (
                <div key={c.id} className="rounded-xl border border-[rgba(24,34,32,0.06)] p-3">
                  <div className="font-semibold text-[#182220]">
                    [{c.id}] {c.title}（{c.source}）
                  </div>
                  <p className="mt-1">{c.content}</p>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
