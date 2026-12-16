import React, { useState } from 'react';
import frameworkData from '@shared/data/assessment_framework.json';
import type { DomainKey, ObservationIEPPlan, ObservationOutput, Toy3DInput } from '@shared/types';
import {
  ArrowRight,
  BookmarkCheck,
  BookmarkPlus,
  Check,
  ChevronDown,
  Copy,
  Download,
  Edit3,
  HeartHandshake,
  Save,
  ShieldCheck
} from 'lucide-react';
import { exportObservationToWord } from '../../lib/exporters';
import { RadarScoreCard } from '../common/RadarScoreCard';

interface ObservationCanvasProps {
  observation: ObservationOutput;
  fullscreen: boolean;
  onUpdateObservation: (next: ObservationOutput) => void;
  onSaveToArchive: (obs: ObservationOutput) => void;
  onOpenArchive: () => void;
  onCreateToyFromBrief: (brief: Toy3DInput) => void;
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
  onUpdateObservation,
  onSaveToArchive,
  onOpenArchive,
  onCreateToyFromBrief
}) => {
  const domainLabels = frameworkData.domainLabels as Record<DomainKey, string>;
  const [activeTab, setActiveTab] = useState<keyof ObservationIEPPlan>(
    observation.sceneCategory === 'daily' ? 'arrivalTransition' : 'zonePlay'
  );
  const [editingTab, setEditingTab] = useState(false);
  const [draftText, setDraftText] = useState('');
  const [copiedParent, setCopiedParent] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);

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
      ? { bg: 'bg-[#FDF1EA]', border: 'border-[#D66F3A]/30', text: 'text-[#B94A1E]' }
      : observation.supportTier === 2
        ? { bg: 'bg-[#EBF4F8]', border: 'border-[#3E82A6]/25', text: 'text-[#2D6380]' }
        : { bg: 'bg-[#E6F3EC]', border: 'border-[#2E735C]/25', text: 'text-[#2E735C]' };

  const radarData = (['language', 'social', 'emotion', 'cognition', 'sensory'] as DomainKey[]).map(
    (k) => ({
      dimension: domainLabels[k],
      score: observation.radarScores[k]
    })
  );

  const ageLabel =
    observation.ageGroup === '3-4' ? '小班（3–4岁）' : observation.ageGroup === '4-5' ? '中班（4–5岁）' : '大班（5–6岁）';

  const copyParentScript = async () => {
    try {
      await navigator.clipboard.writeText(observation.parentScript);
      setCopiedParent(true);
      setTimeout(() => setCopiedParent(false), 2000);
    } catch {
      setCopiedParent(false);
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
  };

  const firstStepText =
    observation.structuredSummary?.firstAction ||
    (observation.sceneCategory === 'daily'
      ? observation.iepPlan.arrivalTransition
      : observation.iepPlan.zonePlay);

  return (
    <div className="space-y-6">
      {/* Progress & Meta Header */}
      <div className="space-y-3 border-b border-[rgba(26,40,36,0.08)] pb-5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
          <span className="font-semibold text-[#3E82A6]">
            观察记录 → 初步分析 → <strong className="text-[#2E735C]">支持方案</strong>
          </span>
          <span className="text-[#53635E]">
            {ageLabel} · {observation.playZone} · {observation.observationMethod ?? '日常观察'}
          </span>
        </div>

        <h2 className="font-editorial text-2xl font-bold text-[#1A2824]">
          {observation.childAlias}的观察评估与支持建议
        </h2>

        <div className="no-print flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => {
              onSaveToArchive(observation);
              setSavedNotice(true);
            }}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full bg-[#2E735C] px-4 text-[13.5px] font-semibold text-white hover:bg-[#245B49]"
          >
            {savedNotice ? <BookmarkCheck className="h-4 w-4" aria-hidden="true" /> : <BookmarkPlus className="h-4 w-4" aria-hidden="true" />}
            {savedNotice ? '已存入成长档案' : '存入孩子成长档案'}
          </button>

          {savedNotice && (
            <button
              type="button"
              onClick={onOpenArchive}
              className="inline-flex min-h-[40px] items-center gap-1 rounded-full border border-[#2E735C]/30 bg-[#E6F3EC] px-3.5 text-[13.5px] font-semibold text-[#2E735C]"
            >
              看成长曲线
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          )}

          <button
            type="button"
            onClick={() => exportObservationToWord(observation)}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-[rgba(26,40,36,0.12)] bg-white px-4 text-[13.5px] font-semibold text-[#1A2824] hover:bg-[#F6F3EC]"
          >
            <Download className="h-4 w-4 text-[#53635E]" aria-hidden="true" />
            导出观察小结 (.doc)
          </button>

          <button
            type="button"
            onClick={() =>
              onCreateToyFromBrief({
                sourceModule: 'observation-tracker',
                sourceTitle: `${observation.childAlias} · ${observation.playZone}`,
                ageGroup: observation.suggestedToyBrief.ageGroup,
                targetDomains: observation.suggestedToyBrief.targetDomains,
                designGoal: observation.suggestedToyBrief.goal,
                constraints: observation.suggestedToyBrief.constraints,
                preferredMoldId: observation.suggestedToyBrief.moldId
              })
            }
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-[#D66F3A]/35 bg-[#FDF1EA] px-4 text-[13.5px] font-semibold text-[#B94A1E] hover:bg-[#FAE2D4]"
          >
            生成 3D 玩教具图纸
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Current Presentation -> Support Need -> Next Step (Non-Labeling Card) */}
      <section className={`rounded-2xl border p-5 space-y-4 ${tierTone.bg} ${tierTone.border}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className={`rounded-full bg-white/85 px-3.5 py-1 text-[13.5px] font-bold ${tierTone.text}`}>
            支持建议：{gentleLevel}
          </span>
          <span className="inline-flex items-center gap-1 text-[13px] font-medium text-[#53635E]">
            <ShieldCheck className="h-4 w-4 text-[#2E735C]" aria-hidden="true" />
            不给孩子贴医学标签，仅供班级支持参考
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-xl bg-white/85 p-3.5 border border-black/5">
            <div className="text-[13px] font-bold text-[#2E735C] mb-1">当前表现（{observation.partenStage.stageName}）</div>
            <p className="text-[14px] leading-relaxed text-[#1A2824]">
              {observation.childStrengths[0]}
            </p>
          </div>
          <div className="rounded-xl bg-white/85 p-3.5 border border-black/5">
            <div className="text-[13px] font-bold text-[#D66F3A] mb-1">支持需求</div>
            <p className="text-[14px] leading-relaxed text-[#1A2824]">
              {observation.stateAndStageSummary}
            </p>
          </div>
          <div className="rounded-xl bg-white/85 p-3.5 border border-black/5">
            <div className="text-[13px] font-bold text-[#3E82A6] mb-1">下一步行动</div>
            <p className="text-[14px] leading-relaxed text-[#1A2824]">{firstStepText}</p>
          </div>
        </div>
      </section>

      {/* 5-Scene Daily Practice Tabs */}
      <section className="surface-card rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[17px] font-bold text-[#1A2824]">
              明天进班照着做（一日生活与游戏五个环节）
            </h3>
            <p className="text-[13.5px] text-[#53635E]">点选不同时间段查看做法，支持按本班情况微调</p>
          </div>
          {!editingTab && (
            <button
              type="button"
              onClick={() => {
                setDraftText(observation.iepPlan[activeTab]);
                setEditingTab(true);
              }}
              className="no-print inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-[rgba(26,40,36,0.12)] px-3 text-[13px] font-semibold text-[#53635E] hover:bg-[#F6F3EC] hover:text-[#1A2824]"
            >
              <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
              微调这一条
            </button>
          )}
        </div>

        <div className="flex flex-wrap gap-2" role="tablist" aria-label="一日五个环节支持策略">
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
                className={`min-h-[38px] rounded-full px-4 text-[13.5px] font-semibold transition-colors ${
                  active
                    ? 'bg-[#2E735C] text-white'
                    : 'bg-[#F6F3EC] text-[#1A2824] hover:bg-[#EAE5D9]'
                }`}
              >
                {tab.shortLabel}
              </button>
            );
          })}
        </div>

        <div className="rounded-2xl bg-[#FBF9F4] p-4 border border-[rgba(26,40,36,0.07)] space-y-2.5">
          <div className="text-[14px] font-bold text-[#2E735C]">{activeTabInfo.fullTitle}</div>
          {editingTab ? (
            <div className="space-y-2.5">
              <textarea
                rows={4}
                value={draftText}
                onChange={(e) => setDraftText(e.target.value)}
                className="w-full rounded-xl border border-[#2E735C] bg-white p-3 text-[15px] leading-relaxed"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingTab(false)}
                  className="min-h-[36px] rounded-full px-4 text-[13px] font-medium text-[#53635E]"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={handleSaveTabEdit}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-[#2E735C] px-4 text-[13px] font-semibold text-white"
                >
                  <Save className="h-3.5 w-3.5" aria-hidden="true" />
                  保存
                </button>
              </div>
            </div>
          ) : (
            <p className="text-[15px] leading-relaxed text-[#1A2824]">
              {observation.iepPlan[activeTab]}
            </p>
          )}
        </div>
      </section>

      {/* Parent Communication Card */}
      <section className="surface-card rounded-2xl p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-[16px] font-bold text-[#1A2824]">
            <HeartHandshake className="h-5 w-5 text-[#D66F3A]" aria-hidden="true" />
            家园沟通参考话术
          </h3>
          <button
            type="button"
            onClick={copyParentScript}
            className="no-print inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-[#F6F3EC] px-4 text-[13.5px] font-semibold text-[#1A2824] hover:bg-[#EAE5D9]"
          >
            {copiedParent ? <Check className="h-4 w-4 text-[#2E735C]" aria-hidden="true" /> : <Copy className="h-4 w-4 text-[#53635E]" aria-hidden="true" />}
            {copiedParent ? '已复制到剪贴板' : '复制建议'}
          </button>
        </div>

        <div className="rounded-2xl bg-[#E6F3EC]/70 p-4 text-[15px] leading-relaxed text-[#153329]">
          {observation.parentScript}
        </div>
      </section>

      {/* Radar Reference */}
      <RadarScoreCard
        title="五维观察参考概览"
        subtitle="辅助查看不同发展维度的强弱分布（仅供日常支持参考，非医学评分）"
        data={radarData}
        primaryName={`${observation.childAlias}（${ageLabel}）`}
        layout={fullscreen ? 'auto' : 'stacked'}
      />

      {/* Collapsible Objective Facts & Guardrail Audit */}
      <div className="rounded-2xl border border-[rgba(26,40,36,0.08)] bg-white">
        <button
          type="button"
          aria-expanded={detailsOpen}
          onClick={() => setDetailsOpen((v) => !v)}
          className="flex min-h-[48px] w-full items-center justify-between px-5 text-[14px] font-semibold text-[#53635E] hover:text-[#1A2824]"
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
          <div className="border-t border-[rgba(26,40,36,0.08)] px-5 py-4 space-y-4 text-[14px] text-[#53635E]">
            <div>
              <div className="font-bold text-[#1A2824] mb-1">客观行为事实（已剥离主观情绪与猜测）：</div>
              <ul className="space-y-1">
                {observation.objectiveFacts.map((f, i) => (
                  <li key={i}>• {f}</li>
                ))}
              </ul>
            </div>

            {observation.ethicsLog.length > 0 && (
              <div className="rounded-xl bg-[#FDF1EA] p-3.5 text-[#1A2824] space-y-1">
                <div className="font-bold text-[#B94A1E]">非医学诊断合规拦截记录：</div>
                {observation.ethicsLog.map((log, i) => (
                  <div key={i} className="text-[13.5px]">
                    • 已拦截敏感词「{log.original}」→ 转为「{log.replacement}」
                  </div>
                ))}
              </div>
            )}

            <div className="rounded-xl bg-[#F6F3EC] p-3.5 text-[13.5px] space-y-1.5">
              <div className="font-bold text-[#1A2824]">家校协同与转介提醒：</div>
              <p>{observation.referralNotice}</p>
              <p className="text-[#6E7D78]">{observation.disclaimer}</p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
