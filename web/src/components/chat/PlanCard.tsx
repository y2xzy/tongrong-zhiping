import React, { useState } from 'react';
import {
  AlertCircle,
  Ban,
  BookOpen,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  Send,
  ShieldQuestion
} from 'lucide-react';
import type { CanvasArtifact } from '@shared/types';
import type {
  AssistantPlan,
  AssistantRunStatus,
  AssistantStepState,
  AssistantStepStatus
} from '@shared/assistant/types';
import { describeClassContext, type ClassContext } from '@shared/classContext';

export interface PlanCardProps {
  runId: string;
  plan: AssistantPlan;
  steps: AssistantStepState[];
  runStatus: AssistantRunStatus;
  classContext?: ClassContext;
  stageTexts?: Record<string, string>;
  errorText?: string;
  /** 教师点“确认继续/取消这一步”（写档案、收藏方案、导出文档的确认闸门） */
  onConfirmStep?: (runId: string, stepId: string, decision: 'approve' | 'cancel') => void;
  /** needs_input 补充后从原步骤继续 */
  onResumeStep?: (runId: string, stepId: string, input: string) => void;
  confirmBusyStepId?: string | null;
  onOpenArtifact: (artifact: CanvasArtifact) => void;
  onCancel: (runId: string) => void;
}

const RUN_STATUS_META: Record<AssistantRunStatus, { label: string; cls: string }> = {
  planned: { label: '准备开始', cls: 'bg-[#F5F1E7] text-[#53635C]' },
  queued: { label: '排队处理中', cls: 'bg-[#E5F2EC] text-[#2B6E57]' },
  running: { label: '正在处理', cls: 'bg-[#E5F2EC] text-[#2B6E57]' },
  awaiting_confirmation: { label: '等您确认', cls: 'bg-[#FCF0E8] text-[#A34A1F]' },
  needs_input: { label: '等您补充', cls: 'bg-[#FCF0E8] text-[#A34A1F]' },
  paused: { label: '已暂停', cls: 'bg-[#FCF0E8] text-[#A34A1F]' },
  completed: { label: '全部完成', cls: 'bg-[#E5F2EC] text-[#2B6E57]' },
  partially_completed: { label: '部分完成', cls: 'bg-[#FCF0E8] text-[#A34A1F]' },
  failed: { label: '没能完成', cls: 'bg-[#FCF0E8] text-[#A34A1F]' },
  cancelled: { label: '已取消', cls: 'bg-[#F5F1E7] text-[#53635C]' }
};

const STEP_STATUS_META: Record<AssistantStepStatus, { label: string; cls: string }> = {
  pending: { label: '等待中', cls: 'bg-[#F5F1E7] text-[#72827B]' },
  running: { label: '正在处理…', cls: 'bg-[#E5F2EC] text-[#2B6E57]' },
  awaiting_confirm: { label: '等您确认', cls: 'bg-[#FCF0E8] text-[#A34A1F]' },
  completed: { label: '已完成', cls: 'bg-[#E5F2EC] text-[#2B6E57]' },
  needs_input: { label: '需要您补充', cls: 'bg-[#FCF0E8] text-[#A34A1F]' },
  skipped: { label: '已跳过', cls: 'bg-[#F5F1E7] text-[#72827B]' },
  failed: { label: '未完成', cls: 'bg-[#FCF0E8] text-[#A34A1F]' },
  cancelled: { label: '已取消', cls: 'bg-[#F5F1E7] text-[#53635C]' }
};

function translateSkipReason(reason?: string): string {
  if (reason === 'dependency_failed') return '上一步没完成，这一步先跳过';
  if (reason === 'critical_failed') return '前面的关键步骤没完成';
  if (reason === 'cancelled') return '已取消';
  if (reason === 'kb_unavailable') return '知识库暂时用不了，这一步先跳过';
  return '';
}

export interface PlanCitation {
  id: string;
  title: string;
  categoryLabel?: string;
  source?: string;
  year?: number | null;
  docNumber?: string | null;
  snippet?: string;
}

export interface PlanConfirmSummary {
  action?: string;
  title?: string;
  lines?: string[];
}

/**
 * 把执行阶段的进度文案换成老师能看懂的白话。
 * 阶段文案里可能带模型名、字段名、“请求模型修复”等开发层信息，一律不直接展示给一线老师。
 */
export function toTeacherStageText(summary?: string): string {
  const raw = (summary ?? '').trim();
  if (!raw) return '';
  if (/修复|模型输出不完整|输出不完整|重新输出/.test(raw)) return '内容有点小问题，正在重新整理…';
  if (/解析|抽取/.test(raw)) return '正在读您发来的内容…';
  if (/校验|幻觉/.test(raw)) return '正在做最后检查…';
  if (/模型|deepseek|gpt|qwen|chat|token|json|字段|rag|hybrid|调用|请求/i.test(raw)) {
    return '正在结合资料整理内容…';
  }
  return raw.length > 60 ? `${raw.slice(0, 60)}…` : raw;
}

export const PlanCard: React.FC<PlanCardProps> = ({
  runId,
  plan,
  steps,
  runStatus,
  classContext,
  stageTexts,
  errorText,
  onConfirmStep,
  onResumeStep,
  confirmBusyStepId,
  onOpenArtifact,
  onCancel
}) => {
  const [resumeInputs, setResumeInputs] = useState<Record<string, string>>({});
  const canCancel =
    runStatus === 'running' ||
    runStatus === 'planned' ||
    runStatus === 'queued' ||
    runStatus === 'awaiting_confirmation' ||
    runStatus === 'needs_input' ||
    runStatus === 'paused';
  const runMeta = RUN_STATUS_META[runStatus] ?? RUN_STATUS_META.planned;
  const classLabel = classContext ? describeClassContext(classContext) : '';

  return (
    <section
      aria-live="polite"
      aria-label="本次计划"
      className="w-full max-w-full overflow-hidden rounded-xl border border-[rgba(28,43,37,0.12)] bg-[#FBF8F2] p-3.5 sm:p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[14px] font-semibold text-[#1C2B25]">本次计划</span>
          <span className={`rounded-full px-2 py-0.5 text-[12px] font-semibold ${runMeta.cls}`}>
            {runMeta.label}
          </span>
          {classLabel && (
            <span className="rounded-full bg-white px-2 py-0.5 text-[12px] font-semibold text-[#53635C]">
              班型：{classLabel}
            </span>
          )}
        </div>
        {canCancel && (
          <button
            type="button"
            onClick={() => onCancel(runId)}
            className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[rgba(28,43,37,0.14)] bg-white px-2.5 text-[12.5px] font-semibold text-[#53635C] transition-colors hover:border-[#C96432] hover:text-[#A34A1F]"
          >
            <Ban className="h-3.5 w-3.5" aria-hidden="true" />
            取消
          </button>
        )}
      </div>

      {runStatus === 'paused' && (
        <p className="mt-2 rounded-lg bg-[#FCF0E8] px-2.5 py-2 text-[12.5px] leading-relaxed text-[#A34A1F]">
          等您补充超过 10 分钟，已暂停。补充后点「继续完成计划」会从原来的步骤接着做，不用重新描述全部任务。
        </p>
      )}

      <ol className="mt-3 space-y-2.5">
        {plan.steps.map((step, index) => {
          const state: AssistantStepState =
            steps.find((item) => item.stepId === step.id) ?? { stepId: step.id, status: 'pending' };
          const meta = STEP_STATUS_META[state.status] ?? STEP_STATUS_META.pending;
          const stageText = state.status === 'running' ? toTeacherStageText(stageTexts?.[step.id]) : '';
          const hint =
            state.status === 'failed' || state.status === 'needs_input'
              ? state.error?.message ?? ''
              : state.status === 'skipped'
                ? translateSkipReason(state.reason)
                : '';
          const data = (state.data ?? {}) as Record<string, unknown>;
          const citations = Array.isArray(data.citations) ? (data.citations as PlanCitation[]) : [];
          const noEvidence = state.status === 'completed' && data.noEvidence === true;
          const confirm = (data.confirm && typeof data.confirm === 'object' ? data.confirm : null) as PlanConfirmSummary | null;
          const downloadUrl = typeof data.downloadUrl === 'string' ? data.downloadUrl : '';
          const resumeValue = resumeInputs[step.id] ?? '';

          return (
            <li key={step.id} className="rounded-lg border border-[rgba(28,43,37,0.08)] bg-white p-3">
              <div className="flex items-start gap-2">
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#F5F1E7] text-[12px] font-semibold text-[#53635C]">
                  {index + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="min-w-0 break-words text-[14px] font-semibold leading-snug text-[#1C2B25]">
                      {step.reason}
                    </span>
                    <span
                      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[12px] font-semibold ${meta.cls}`}
                    >
                      {state.status === 'running' && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                      {state.status === 'completed' && <CheckCircle2 className="h-3 w-3" aria-hidden="true" />}
                      {state.status === 'awaiting_confirm' && <ShieldQuestion className="h-3 w-3" aria-hidden="true" />}
                      {meta.label}
                    </span>
                  </div>

                  {stageText && (
                    <p className="mt-1 break-words text-[12.5px] leading-relaxed text-[#53635C]">{stageText}</p>
                  )}

                  {hint && (
                    <p
                      className={`mt-1 break-words text-[12.5px] leading-relaxed ${
                        state.status === 'skipped' ? 'text-[#72827B]' : 'text-[#A34A1F]'
                      }`}
                    >
                      {hint}
                    </p>
                  )}

                  {/* 确认闸门：写入档案 / 收藏方案 / 导出文档前必须教师点确认 */}
                  {state.status === 'awaiting_confirm' && confirm && (
                    <div
                      data-testid="confirm-step"
                      className="mt-2 rounded-lg border border-[#C96432]/25 bg-[#FCF0E8]/70 p-2.5"
                    >
                      <p className="text-[13px] font-semibold text-[#1C2B25]">
                        {confirm.title || '这一步需要您确认后才会执行'}
                      </p>
                      {Array.isArray(confirm.lines) && confirm.lines.length > 0 && (
                        <ul className="mt-1 space-y-0.5 text-[12.5px] leading-relaxed text-[#53635C]">
                          {confirm.lines.map((line, i) => (
                            <li key={i} className="break-words">
                              {line}
                            </li>
                          ))}
                        </ul>
                      )}
                      <div className="mt-2 flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={confirmBusyStepId === step.id}
                          onClick={() => onConfirmStep?.(runId, step.id, 'approve')}
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-[#2B6E57] px-3 text-[13px] font-semibold text-white hover:bg-[#215744] disabled:opacity-60"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          确认，继续执行
                        </button>
                        <button
                          type="button"
                          disabled={confirmBusyStepId === step.id}
                          onClick={() => onConfirmStep?.(runId, step.id, 'cancel')}
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[rgba(28,43,37,0.14)] bg-white px-3 text-[13px] font-semibold text-[#53635C] hover:border-[#C96432] hover:text-[#A34A1F] disabled:opacity-60"
                        >
                          <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                          不用了，取消这一步
                        </button>
                      </div>
                    </div>
                  )}

                  {/* needs_input：补充后从原步骤继续，不要求重新描述全部任务 */}
                  {state.status === 'needs_input' && onResumeStep && (
                    <div data-testid="resume-step" className="mt-2 space-y-2">
                      <textarea
                        value={resumeValue}
                        onChange={(e) => setResumeInputs((prev) => ({ ...prev, [step.id]: e.target.value }))}
                        rows={2}
                        placeholder="把缺少的信息写在这里，然后点“继续完成计划”"
                        aria-label="补充缺少的信息"
                        className="w-full rounded-lg border border-[rgba(28,43,37,0.14)] bg-white px-2.5 py-2 text-[13px] text-[#1C2B25] focus:border-[#2B6E57] focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={!resumeValue.trim() || confirmBusyStepId === step.id}
                        onClick={() => onResumeStep(runId, step.id, resumeValue.trim())}
                        className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-[#2B6E57] px-3 text-[13px] font-semibold text-white hover:bg-[#215744] disabled:opacity-60"
                      >
                        <Send className="h-3.5 w-3.5" aria-hidden="true" />
                        继续完成计划
                      </button>
                    </div>
                  )}

                  {/* 依据来源：searchKnowledge 返回的知识库依据，无依据也明确说明 */}
                  {(citations.length > 0 || noEvidence) && (
                    <div
                      data-testid="kb-citations"
                      className="mt-2 rounded-lg border border-[#2B6E57]/20 bg-[#E5F2EC]/40 p-2.5"
                    >
                      <p className="flex items-center gap-1 text-[12.5px] font-semibold text-[#1C3A2F]">
                        <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                        依据来源
                      </p>
                      {/* 知识库来源标题按原始资料展示，不悄悄改写；教师端能看懂这是原始出处名称 */}
                      <p className="mt-1 text-[12px] leading-relaxed text-[#53635C]">
                        来源标题保留知识库原始资料名称（可能包含原始地域表述），只用于标明出处，不代表本产品限定地域。
                      </p>
                      {noEvidence ? (
                        <p className="mt-1 break-words text-[12.5px] leading-relaxed text-[#53635C]">
                          知识库没有找到直接依据，内容按老师的观察与经验整理，不敢乱编。
                        </p>
                      ) : (
                        <ul className="mt-1 space-y-1.5">
                          {citations.map((c) => (
                            <li key={c.id} className="break-words text-[12.5px] leading-relaxed text-[#1C2B25]">
                              <span className="font-medium">《{c.title}》</span>
                              <span className="text-[#53635C]">
                                {c.categoryLabel ? ` · ${c.categoryLabel}` : ''}
                                {c.source ? ` · ${c.source}` : ''}
                                {c.year ? ` · ${c.year}` : ''}
                                {c.docNumber ? ` · ${c.docNumber}` : ''}
                              </span>
                              {c.snippet && <span className="block text-[#53635C]">{c.snippet}</span>}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}

                  {state.status === 'completed' && state.artifact && (
                    <button
                      type="button"
                      onClick={() => onOpenArtifact(state.artifact as CanvasArtifact)}
                      className="mt-2 inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-[#2B6E57] px-3 text-[13px] font-semibold text-white transition-colors hover:bg-[#215744]"
                    >
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      打开画布
                    </button>
                  )}

                  {state.status === 'completed' && downloadUrl && (
                    <a
                      href={downloadUrl}
                      download
                      data-testid="export-download"
                      className="mt-2 inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-[#2B6E57] px-3 text-[13px] font-semibold text-white transition-colors hover:bg-[#215744]"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      下载文档
                    </a>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ol>

      {errorText && (
        <p className="mt-3 flex items-start gap-1.5 break-words rounded-lg border border-[#C96432]/25 bg-[#FCF0E8] p-2.5 text-[13px] leading-relaxed text-[#A34A1F]">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0">{errorText}</span>
        </p>
      )}
    </section>
  );
};