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
      <div className="space-y-3 border-b border-[rgba(26,40,36,0.08)] pb-5">
        <div className="flex flex-wrap items-center gap-2 text-[13px] font-semibold text-[#2E735C]">
          <span>{ageLabel}</span>
          <span>·</span>
          <span>基于您的原教案微调</span>
          {lesson.specialNeedsNote && (
            <>
              <span>·</span>
              <span className="text-[#D66F3A]">重点照顾：{lesson.specialNeedsNote}</span>
            </>
          )}
        </div>
        <h2 className="font-editorial text-2xl font-bold text-[#1A2824]">{lesson.lessonTitle}</h2>

        <div className="no-print flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => exportLessonToWord(lesson)}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full bg-[#2E735C] px-4 text-[13.5px] font-semibold text-white hover:bg-[#245B49]"
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            导出 Word 教案 (.doc)
          </button>

          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-[rgba(26,40,36,0.12)] bg-white px-4 text-[13.5px] font-semibold text-[#1A2824] hover:bg-[#F6F3EC]"
          >
            <Printer className="h-4 w-4 text-[#53635E]" aria-hidden="true" />
            打印一页纸
          </button>

          <button
            type="button"
            aria-pressed={showCompare}
            onClick={() => setShowCompare((v) => !v)}
            className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-full border px-4 text-[13.5px] font-semibold transition-colors ${
              showCompare
                ? 'border-[#2E735C] bg-[#E6F3EC] text-[#2E735C]'
                : 'border-[rgba(26,40,36,0.12)] bg-white text-[#1A2824] hover:bg-[#F6F3EC]'
            }`}
          >
            <Columns2 className="h-4 w-4" aria-hidden="true" />
            {showCompare ? '隐藏原教案对照' : '对照原教案改动'}
          </button>
        </div>
      </div>

      {/* Strengths & Weaknesses */}
      <div className="space-y-4">
        <section className="rounded-2xl border border-[#2E735C]/20 bg-[#E6F3EC]/65 p-5 space-y-2.5">
          <h3 className="flex items-center gap-2 text-[15px] font-bold text-[#2E735C]">
            <ThumbsUp className="h-4 w-4 shrink-0" aria-hidden="true" />
            原教案值得保留的亮点
          </h3>
          <ul className="space-y-1.5 text-[14.5px] text-[#1A2824]">
            {lesson.strengths.map((s, i) => (
              <li key={i} className="flex items-start gap-2">
                <CheckCircle2 className="mt-1 h-4 w-4 shrink-0 text-[#2E735C]" aria-hidden="true" />
                <span>{s}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="rounded-2xl border border-[#D66F3A]/22 bg-[#FDF1EA]/75 p-5 space-y-3">
          <h3 className="flex items-center gap-2 text-[15px] font-bold text-[#B94A1E]">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            需要留意的环节风险（已按本班情况改掉）
          </h3>
          <div className="space-y-2.5">
            {lesson.weaknesses.map((w, i) => (
              <div key={i} className="rounded-xl bg-white/90 px-4 py-3 border border-[rgba(26,40,36,0.06)]">
                <div className="text-[14px] font-bold text-[#1A2824]">{w.section}</div>
                <p className="mt-1 text-[14px] text-[#53635E]">{w.risk}</p>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* Optimized Lesson Sections */}
      <section className="space-y-4">
        <h3 className="text-[17px] font-bold text-[#1A2824]">
          改好后的完整教案（保留原教案骨架，进班可直接用）
        </h3>

        <div className="space-y-4">
          {lesson.optimizedSections.map((sec, idx) => {
            const isEditing = editingIndex === idx;
            return (
              <article key={idx} className="surface-card rounded-2xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <h4 className="text-[16px] font-bold text-[#1A2824]">{sec.title}</h4>
                    {editedIndices[idx] && (
                      <span className="rounded-full bg-[#E6F3EC] px-2.5 py-0.5 text-[12.5px] font-semibold text-[#2E735C]">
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
                      className="no-print inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-[rgba(26,40,36,0.12)] px-3 text-[13px] font-semibold text-[#53635E] hover:bg-[#F6F3EC] hover:text-[#1A2824]"
                    >
                      <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                      修改文字
                    </button>
                  )}
                </div>

                <div className={showCompare ? 'grid grid-cols-1 gap-4 md:grid-cols-2' : 'space-y-3'}>
                  {showCompare && (
                    <div className="rounded-xl bg-[#F6F3EC] p-4 text-[14px] text-[#53635E]">
                      <div className="mb-1.5 text-[12.5px] font-bold text-[#6E7D78]">修改前原教案</div>
                      <p className="whitespace-pre-wrap leading-relaxed">{sec.original}</p>
                    </div>
                  )}

                  <div className={showCompare ? 'rounded-xl bg-[#E6F3EC]/55 p-4' : ''}>
                    {showCompare && (
                      <div className="mb-1.5 text-[12.5px] font-bold text-[#2E735C]">融合调整后</div>
                    )}
                    {isEditing ? (
                      <div className="space-y-2.5">
                        <textarea
                          rows={5}
                          value={editDraft}
                          onChange={(e) => setEditDraft(e.target.value)}
                          className="w-full rounded-xl border border-[#2E735C] bg-white p-3 text-[15px] leading-relaxed"
                        />
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingIndex(null)}
                            className="min-h-[36px] rounded-full px-4 text-[13px] font-medium text-[#53635E]"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            onClick={() => saveEdit(idx)}
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-[#2E735C] px-4 text-[13px] font-semibold text-white"
                          >
                            <Save className="h-3.5 w-3.5" aria-hidden="true" />
                            保存修改
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-[#1A2824]">
                        {sec.optimized}
                      </p>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 border-t border-[rgba(26,40,36,0.08)] pt-3.5 sm:grid-cols-2 text-[13.5px]">
                  <div>
                    <span className="font-bold text-[#2E735C]">村里随手材料：</span>
                    <span className="text-[#53635E]">{sec.ruralMaterials}</span>
                  </div>
                  <div>
                    <span className="font-bold text-[#D66F3A]">情绪或冲突怎么处理：</span>
                    <span className="text-[#53635E]">{sec.emergencyTip}</span>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* Companion 3D Toy Recommendation */}
      <section className="no-print flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[#3E82A6]/25 bg-[#EBF4F8]/75 p-5">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="text-[13px] font-bold text-[#3E82A6]">玩教具小工坊推荐配对</div>
          <div className="text-[16px] font-bold text-[#1A2824]">
            推荐打印：{suggestedMold?.name ?? '多纹理触觉感知配对板'}
          </div>
          <p className="text-[14px] text-[#53635E]">{lesson.suggestedToyBrief.goal}</p>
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
          className="inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded-full bg-[#2E735C] px-5 text-[14px] font-semibold text-white hover:bg-[#245B49]"
        >
          生成 3D 玩教具图纸
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </section>

      <RadarScoreCard
        title="教案融合友好度评估"
        subtitle="1–5 分制自检，帮您看清当前活动对特殊幼儿的支持度"
        data={radarData}
        primaryName={`${ageLabel} 原教案基线`}
        layout={fullscreen ? 'auto' : 'stacked'}
      />

      <div className="rounded-2xl border border-[rgba(26,40,36,0.08)] bg-white">
        <button
          type="button"
          aria-expanded={evidenceOpen}
          onClick={() => setEvidenceOpen((v) => !v)}
          className="flex min-h-[48px] w-full items-center justify-between px-5 text-[14px] font-semibold text-[#53635E] hover:text-[#1A2824]"
        >
          <span>查看专业依据与合规质检记录（命中 {lesson.ragCitations.length} 条幼教参考）</span>
          <ChevronDown
            className={`h-4 w-4 transition-transform ${evidenceOpen ? 'rotate-180' : ''}`}
            aria-hidden="true"
          />
        </button>
        {evidenceOpen && (
          <div className="border-t border-[rgba(26,40,36,0.08)] px-5 py-4 space-y-3 text-[13.5px] text-[#53635E]">
            <p className="rounded-xl bg-[#F6F3EC] p-3 text-[#1A2824]">{lesson.disclaimer}</p>
            <div className="space-y-2">
              {lesson.ragCitations.map((c) => (
                <div key={c.id} className="rounded-xl border border-[rgba(26,40,36,0.06)] p-3">
                  <div className="font-semibold text-[#1A2824]">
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
