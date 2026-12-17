import React, { useEffect, useState } from 'react';
import frameworkData from '@shared/data/assessment_framework.json';
import type { DomainKey, ObservationIEPPlan, ObservationOutput, Toy3DInput } from '@shared/types';
import {
  ArrowRight,
  Bookmark,
  BookmarkCheck,
  BookmarkPlus,
  Check,
  CheckSquare,
  ChevronDown,
  Copy,
  Download,
  Edit3,
  HeartHandshake,
  MoreHorizontal,
  Save,
  ShieldCheck,
  Square
} from 'lucide-react';
import { exportObservationToWord } from '../../lib/exporters';
import { RadarScoreCard } from '../common/RadarScoreCard';

interface ObservationCanvasProps {
  observation: ObservationOutput;
  fullscreen: boolean;
  alreadySaved?: boolean;
  isPlanSaved?: (artifact: ObservationOutput) => boolean;
  onUpdateObservation: (next: ObservationOutput) => void;
  onSaveToArchive: (obs: ObservationOutput) => void;
  onSaveToClassPlans: (obs: ObservationOutput) => void;
  onOpenArchive: () => void;
  onCreateToyFromBrief: (brief: Toy3DInput) => void;
  onToast: (msg: string) => void;
}

const IEP_TABS: Array<{ key: keyof ObservationIEPPlan; shortLabel: string; fullTitle: string }> = [
  { key: 'arrivalTransition', shortLabel: '入园过渡', fullTitle: '早晨入园与换活动过渡时怎么做' },
  { key: 'groupActivity', shortLabel: '集体活动', fullTitle: '集体教学活动时怎么做' },
  { key: 'zonePlay', shortLabel: '区角 / 日常场景', fullTitle: '在当前主要观察场景中怎么陪伴引导' },
  { key: 'peerSupport', shortLabel: '同伴交往', fullTitle: '带小伙伴一起互助共处怎么做' },
  { key: 'dailyCare', shortLabel: '生活照料与安抚', fullTitle: '进餐、午睡与情绪安静角怎么做' }
];

export const ObservationCanvas: React.FC<ObservationCanvasProps> = ({
  observation,
  fullscreen,
  alreadySaved = false,
  isPlanSaved,
  onUpdateObservation,
  onSaveToArchive,
  onSaveToClassPlans,
  onOpenArchive,
  onCreateToyFromBrief,
  onToast
}) => {
  const domainLabels = frameworkData.domainLabels as Record<DomainKey, string>;
  const [activeTab, setActiveTab] = useState<keyof ObservationIEPPlan>(
    observation.sceneCategory === 'daily' ? 'arrivalTransition' : 'zonePlay'
  );
  const [editingTab, setEditingTab] = useState(false);
  const [draftText, setDraftText] = useState('');
  const [commAudience, setCommAudience] = useState<'parent' | 'grandparent'>('parent');
  const [copiedScript, setCopiedScript] = useState(false);
  const favorited = isPlanSaved?.(observation) ?? false;
  const [detailsOpen, setDetailsOpen] = useState(false);

  // Sync local UI states whenever switching to a different observation session/result (Fixes BUG-11)
  useEffect(() => {
    setActiveTab(observation.sceneCategory === 'daily' ? 'arrivalTransition' : 'zonePlay');
    setEditingTab(false);
    setDraftText('');
    setDetailsOpen(false);
    setCommAudience('parent');
  }, [observation.childAlias, observation.playZone, observation.stateAndStageSummary]);

  const activeTabInfo = IEP_TABS.find((t) => t.key === activeTab) ?? IEP_TABS[0];

  const gentleLevel =
    observation.gentleSupportLevel ??
    (observation.supportTier === 3
      ? '建议进一步观察或转介'
      : observation.supportTier === 2
        ? '可以提供少量支持'
        : '可以继续观察');

  const tierTone =
    observation.supportTier === 3
      ? { bg: 'bg-[#FCF0E8]', border: 'border-[#C96432]/30', text: 'text-[#A2471B]' }
      : observation.supportTier === 2
        ? { bg: 'bg-[#EAF3F7]', border: 'border-[#367699]/25', text: 'text-[#285E7B]' }
        : { bg: 'bg-[#E5F2EC]', border: 'border-[#2B6E57]/25', text: 'text-[#2B6E57]' };

  const radarData = (['language', 'social', 'emotion', 'cognition', 'sensory'] as DomainKey[]).map(
    (k) => ({
      dimension: domainLabels[k],
      score: observation.radarScores[k]
    })
  );

  const ageLabel =
    observation.ageGroup === '3-4' ? '小班（3–4岁）' : observation.ageGroup === '4-5' ? '中班（4–5岁）' : '大班（5–6岁）';

  const displayedScript =
    commAudience === 'grandparent'
      ? observation.grandparentScript || observation.parentScript
      : observation.parentScript;

  const copyScript = async () => {
    try {
      await navigator.clipboard.writeText(displayedScript);
      setCopiedScript(true);
      onToast('已复制到剪贴板，可直接粘贴到微信或 Word');
      setTimeout(() => setCopiedScript(false), 2000);
    } catch {
      setCopiedScript(false);
    }
  };

  const handleSaveTabEdit = () => {
    onUpdateObservation({
      ...observation,
      iepPlan: {
        ...observation.iepPlan,
        [activeTab]: draftText
      }
    });
    setEditingTab(false);
    onToast('已保存您修改的班级支持策略');
  };

  const toggleChecklist = (id: string) => {
    if (!observation.checklistSteps) return;
    const nextList = observation.checklistSteps.map((item) =>
      item.id === id ? { ...item, done: !item.done } : item
    );
    onUpdateObservation({ ...observation, checklistSteps: nextList });
  };

  const firstStepText =
    observation.structuredSummary?.firstAction ||
    (observation.sceneCategory === 'daily'
      ? observation.iepPlan.arrivalTransition
      : observation.iepPlan.zonePlay);

  return (
    <div className="space-y-6 @container">
      {/* Progress & Meta Header */}
      <div className="space-y-3 border-b border-[rgba(28,43,37,0.08)] pb-5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
          <span className="font-semibold text-[#367699]">
            观察记录 → 初步分析 → <strong className="text-[#2B6E57]">支持方案</strong>
          </span>
          <span className="text-[#53635C]">
            {ageLabel} · {observation.playZone} · {observation.observationMethod ?? '日常观察'}
          </span>
        </div>

        <h2 className="font-editorial text-2xl font-bold text-[#1C2B25]">
          {observation.childAlias}的观察评估与支持建议
        </h2>

        <nav aria-label="观察画布快捷跳转" className="no-print flex flex-wrap items-center gap-3 text-[12.5px] font-medium text-[#53635C]">
          <a href="#observation-quick" className="hover:text-brand">明日速查</a>
          <a href="#observation-scenes" className="hover:text-brand">一日五场景</a>
          <a href="#observation-comm" className="hover:text-brand">家园沟通</a>
          <a href="#observation-reference" className="hover:text-brand">参考维度</a>
        </nav>

        <div className="no-print flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => {
              onSaveToArchive(observation);
            }}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#2B6E57] px-4 text-[13.5px] font-semibold text-white hover:bg-[#215744]"
          >
            {alreadySaved ? <BookmarkCheck className="h-4 w-4" aria-hidden="true" /> : <BookmarkPlus className="h-4 w-4" aria-hidden="true" />}
            {alreadySaved ? '已存入成长档案' : '存入孩子成长档案'}
          </button>

          {alreadySaved && (
            <button
              type="button"
              onClick={onOpenArchive}
              className="inline-flex min-h-[40px] items-center gap-1 rounded-xl border border-[#2B6E57]/30 bg-[#E5F2EC] px-3.5 text-[13.5px] font-semibold text-[#2B6E57]"
            >
              看成长曲线
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          )}

          <button
            type="button"
            popoverTarget="observation-more-actions"
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-line bg-paper px-3.5 text-[13.5px] font-semibold text-ink hover:bg-canvas"
          >
            <MoreHorizontal className="h-4 w-4 text-secondary" aria-hidden="true" />
            更多操作
          </button>
          <div id="observation-more-actions" popover="auto" className="surface-card w-56 rounded-xl border border-line bg-paper p-1.5 shadow-lg">
            {alreadySaved && (
              <button type="button" onClick={onOpenArchive} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] text-ink hover:bg-brand-soft/45">
                <ArrowRight className="h-3.5 w-3.5 text-brand" aria-hidden="true" />看成长曲线
              </button>
            )}
            <button type="button" onClick={() => onSaveToClassPlans(observation)} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] text-ink hover:bg-brand-soft/45">
              <Bookmark className="h-3.5 w-3.5 text-secondary" aria-hidden="true" />{favorited ? '已收藏到班级方案' : '收藏到班级方案'}
            </button>
            <button type="button" onClick={() => { exportObservationToWord(observation); onToast(`已导出《${observation.childAlias}-因材施教支持单.doc》`); }} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] text-ink hover:bg-brand-soft/45">
              <Download className="h-3.5 w-3.5 text-secondary" aria-hidden="true" />导出支持单 (.doc)
            </button>
            <button type="button" onClick={() => onCreateToyFromBrief({ sourceModule: 'observation-tracker', sourceTitle: `${observation.childAlias} · ${observation.playZone}`, ageGroup: observation.suggestedToyBrief.ageGroup, targetDomains: observation.suggestedToyBrief.targetDomains, designGoal: observation.suggestedToyBrief.goal, constraints: observation.suggestedToyBrief.constraints, preferredMoldId: observation.suggestedToyBrief.moldId })} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] text-ink hover:bg-brand-soft/45">
              <ArrowRight className="h-3.5 w-3.5 text-warm" aria-hidden="true" />生成 3D 玩教具图纸
            </button>
          </div>
        </div>
      </div>

      {/* Current Presentation -> Support Need -> Next Step */}
      <section id="observation-quick" className="space-y-3 border-y border-line py-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className={`border-b pb-1 text-[14px] font-semibold ${tierTone.border} ${tierTone.text}`}>
            {gentleLevel}
          </span>
          <span className="inline-flex items-center gap-1 text-[13px] font-medium text-[#53635C]">
            <ShieldCheck className="h-4 w-4 text-[#2B6E57]" aria-hidden="true" />
            不给孩子贴医学标签，仅供班级支持参考
          </span>
        </div>

        <div className="divide-y divide-line">
          <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-3 py-3 @max-[360px]:grid-cols-1">
            <div className="text-[13px] font-semibold text-brand">当前表现</div>
            <p className="text-[14px] leading-relaxed text-ink">
              {observation.childStrengths[0]}
            </p>
          </div>
          <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-3 py-3 @max-[360px]:grid-cols-1">
            <div className="text-[13px] font-semibold text-secondary">支持需求</div>
            <p className="text-[14px] leading-relaxed text-ink">
              {observation.stateAndStageSummary}
            </p>
          </div>
          <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-3 rounded-lg bg-brand-soft/45 px-3 py-3 @max-[360px]:grid-cols-1">
            <div className="text-[13px] font-semibold text-brand">下一步行动</div>
            <p className="text-[14px] leading-relaxed text-ink">{firstStepText}</p>
          </div>
        </div>
      </section>

      {/* Tomorrow Classroom 3-Step Checklist */}
      {observation.checklistSteps && observation.checklistSteps.length > 0 && (
        <section className="space-y-3 border-t border-line pt-7">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[16px] font-bold text-[#1C2B25]">明天进班 3 步行动清单（可勾选留痕）</h3>
            <span className="tabular-nums text-[12.5px] font-medium text-[#72827B]">
              已完成 {observation.checklistSteps.filter((c) => c.done).length} / {observation.checklistSteps.length}
            </span>
          </div>
          <div className="space-y-2">
            {observation.checklistSteps.map((step) => (
              <button
                key={step.id}
                type="button"
                aria-pressed={Boolean(step.done)}
                onClick={() => toggleChecklist(step.id)}
                className={`flex w-full items-start gap-2.5 rounded-xl border p-3 text-left transition-colors ${
                  step.done
                    ? 'border-[#2B6E57]/25 bg-[#E5F2EC]/55 text-[#53635C] line-through'
                    : 'border-[rgba(28,43,37,0.08)] bg-[#FBF8F2] text-[#1C2B25] hover:bg-[#F5F1E7]'
                }`}
              >
                {step.done ? (
                  <CheckSquare className="mt-0.5 h-4 w-4 shrink-0 text-[#2B6E57]" aria-hidden="true" />
                ) : (
                  <Square className="mt-0.5 h-4 w-4 shrink-0 text-[#72827B]" aria-hidden="true" />
                )}
                <span className="text-[14px] leading-relaxed">{step.text}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* 5-Scene Daily Practice Tabs */}
      <section id="observation-scenes" className="space-y-4 border-t border-line pt-7">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[17px] font-bold text-[#1C2B25]">
              一日生活与游戏五个环节具体做法
            </h3>
            <p className="text-[13.5px] text-[#53635C]">点选不同时间段查看做法，支持按本班情况微调并自动保存</p>
          </div>
          {!editingTab && (
            <button
              type="button"
              onClick={() => {
                setDraftText(observation.iepPlan[activeTab]);
                setEditingTab(true);
              }}
              className="no-print inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-[rgba(28,43,37,0.12)] px-3 text-[13px] font-semibold text-[#53635C] hover:bg-[#F5F1E7] hover:text-[#1C2B25]"
            >
              <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
              微调这一条
            </button>
          )}
        </div>

        <div className="flex flex-wrap gap-x-5 gap-y-1 border-b border-line" role="tablist" aria-label="一日五个环节支持策略">
          {IEP_TABS.map((tab) => {
            const active = tab.key === activeTab;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setActiveTab(tab.key);
                  setEditingTab(false);
                }}
                className={`min-h-[38px] border-b-2 px-2 text-[13.5px] font-semibold transition-colors ${
                  active ? 'border-brand text-brand' : 'border-transparent text-secondary hover:text-ink'
                }`}
              >
                {tab.shortLabel}
              </button>
            );
          })}
        </div>

        <div className="space-y-2.5 py-2">
          <div className="text-[14px] font-bold text-[#2B6E57]">{activeTabInfo.fullTitle}</div>
          {editingTab ? (
            <div className="space-y-2.5">
              <textarea
                rows={4}
                value={draftText}
                onChange={(e) => setDraftText(e.target.value)}
                className="w-full rounded-xl border border-[#2B6E57] bg-white p-3 text-[15px] leading-relaxed"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingTab(false)}
                  className="min-h-[36px] rounded-lg px-4 text-[13px] font-medium text-[#53635C]"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={handleSaveTabEdit}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[#2B6E57] px-4 text-[13px] font-semibold text-white"
                >
                  <Save className="h-3.5 w-3.5" aria-hidden="true" />
                  保存
                </button>
              </div>
            </div>
          ) : (
            <p className="text-[15px] leading-relaxed text-[#1C2B25]">
              {observation.iepPlan[activeTab]}
            </p>
          )}
        </div>
      </section>

      {/* Dual-Audience Parent & Grandparent Communication Card */}
      <section id="observation-comm" className="space-y-4 border-t border-line pt-7">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-[16px] font-bold text-[#1C2B25]">
            <HeartHandshake className="h-5 w-5 text-[#C96432]" aria-hidden="true" />
            家园沟通参考话术（双版本一键切换）
          </h3>
          <button
            type="button"
            onClick={() => void copyScript()}
            className="no-print inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-[#F5F1E7] px-3.5 text-[13.5px] font-semibold text-[#1C2B25] hover:bg-[#EAE4D7]"
          >
            {copiedScript ? <Check className="h-4 w-4 text-[#2B6E57]" aria-hidden="true" /> : <Copy className="h-4 w-4 text-[#53635C]" aria-hidden="true" />}
            {copiedScript ? '已复制话术' : '复制当前话术'}
          </button>
        </div>

        <div className="no-print inline-flex rounded-xl bg-[#F5F1E7] p-1">
          <button
            type="button"
            aria-pressed={commAudience === 'parent'}
            onClick={() => setCommAudience('parent')}
            className={`rounded-lg px-3.5 py-1.5 text-[13px] font-semibold transition-colors ${
              commAudience === 'parent' ? 'bg-white text-[#2B6E57] shadow-2xs' : 'text-[#53635C]'
            }`}
          >
            发给爸爸妈妈（微信版）
          </button>
          <button
            type="button"
            aria-pressed={commAudience === 'grandparent'}
            onClick={() => setCommAudience('grandparent')}
            className={`rounded-lg px-3.5 py-1.5 text-[13px] font-semibold transition-colors ${
              commAudience === 'grandparent' ? 'bg-white text-[#C96432] shadow-2xs' : 'text-[#53635C]'
            }`}
          >
            跟爷爷奶奶/阿公阿婆口头聊
          </button>
        </div>

        <div className={`border-y border-line py-5 text-[15px] leading-[1.75] ${commAudience === 'grandparent' ? 'text-[#4A2511]' : 'text-ink'}`}>
          {displayedScript}
        </div>
      </section>

      {/* Radar Reference */}
      <div id="observation-reference" className="scroll-mt-4">
      <RadarScoreCard
        title="五维观察参考概览"
        subtitle="辅助查看不同发展维度的强弱分布（仅供日常支持参考，非医学评分）"
        data={radarData}
        primaryName={`${observation.childAlias}（${ageLabel}）`}
        layout={fullscreen ? 'auto' : 'stacked'}
      />

      </div>

      {/* Collapsible Objective Facts & Guardrail Audit */}
      <div className="rounded-2xl border border-[rgba(28,43,37,0.09)] bg-white">
        <button
          type="button"
          aria-expanded={detailsOpen}
          onClick={() => setDetailsOpen((v) => !v)}
          className="flex min-h-[48px] w-full items-center justify-between px-5 text-[14px] font-semibold text-[#53635C] hover:text-[#1C2B25]"
        >
          <span>
            查看客观记录洗练、转介指引与合规拦截（已拦截 {observation.ethicsLog.length} 项）
          </span>
          <ChevronDown
            className={`h-4 w-4 transition-transform ${detailsOpen ? 'rotate-180' : ''}`}
            aria-hidden="true"
          />
        </button>
        {detailsOpen && (
          <div className="border-t border-[rgba(28,43,37,0.08)] px-5 py-4 space-y-4 text-[14px] text-[#53635C]">
            <div>
              <div className="font-bold text-[#1C2B25] mb-1">客观行为事实（已剥离主观情绪与猜测）：</div>
              <ul className="space-y-1">
                {observation.objectiveFacts.map((f, i) => (
                  <li key={i}>• {f}</li>
                ))}
              </ul>
            </div>

            {observation.ethicsLog.length > 0 && (
              <div className="rounded-xl bg-[#FCF0E8] p-3.5 text-[#1C2B25] space-y-1">
                <div className="font-bold text-[#A2471B]">非医学诊断合规拦截记录：</div>
                {observation.ethicsLog.map((log, i) => (
                  <div key={i} className="text-[13.5px]">
                    • 已拦截敏感词「{log.original}」→ 转为「{log.replacement}」
                  </div>
                ))}
              </div>
            )}

            <div className="rounded-xl bg-[#F5F1E7] p-3.5 text-[13.5px] space-y-1.5">
              <div className="font-bold text-[#1C2B25]">家校协同与转介提醒：</div>
              <p>{observation.referralNotice}</p>
              <p className="text-[#72827B]">{observation.disclaimer}</p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
