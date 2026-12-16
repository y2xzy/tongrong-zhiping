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
  { key: 'groupActivity', shortLabel: '集体课', fullTitle: '集体教学活动时怎么做' },
  { key: 'zonePlay', shortLabel: '区角游戏', fullTitle: '建构/角色/美工区角游戏时怎么做' },
  { key: 'peerSupport', shortLabel: '找小伙伴', fullTitle: '带同伴一起共玩互助怎么做' },
  { key: 'dailyCare', shortLabel: '安静角', fullTitle: '生活照料与情绪平复安静角怎么做' }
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
  const [activeTab, setActiveTab] = useState<keyof ObservationIEPPlan>('arrivalTransition');
  const [editingTab, setEditingTab] = useState(false);
  const [draftText, setDraftText] = useState('');
  const [copiedParent, setCopiedParent] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);

  const activeTabInfo = IEP_TABS.find((t) => t.key === activeTab) ?? IEP_TABS[0];

  const tierTone =
    observation.supportTier === 3
      ? { bg: 'bg-[#FCF0EA]', border: 'border-[#C2572E]/30', text: 'text-[#C2572E]' }
      : observation.supportTier === 2
        ? { bg: 'bg-[#FDF6E7]', border: 'border-[#B7791F]/30', text: 'text-[#9A6314]' }
        : { bg: 'bg-[#E9F3EE]', border: 'border-[#1E5641]/25', text: 'text-[#1E5641]' };

  const radarData = (['language', 'social', 'emotion', 'cognition', 'sensory'] as DomainKey[]).map(
    (k) => ({
      dimension: domainLabels[k],
      score: observation.radarScores[k]
    })
  );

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

  return (
    <div className="space-y-6">
      {/* Header & Top Action Bar */}
      <div className="space-y-3 border-b border-[rgba(24,34,32,0.08)] pb-5">
        <div className="flex flex-wrap items-center gap-2 text-[13px] font-semibold text-[#1E5641]">
          <span>化名：{observation.childAlias}</span>
          <span>·</span>
          <span>{observation.playZone}</span>
          <span>·</span>
          <span>{observation.partenStage.stageName}</span>
        </div>
        <h2 className="font-editorial text-2xl font-bold text-[#182220]">
          {observation.childAlias}的游戏观察与因材施教建议
        </h2>

        <div className="no-print flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => {
              onSaveToArchive(observation);
              setSavedNotice(true);
            }}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#1E5641] px-4 text-[13.5px] font-semibold text-white hover:bg-[#174433]"
          >
            {savedNotice ? (
              <BookmarkCheck className="h-4 w-4" aria-hidden="true" />
            ) : (
              <BookmarkPlus className="h-4 w-4" aria-hidden="true" />
            )}
            {savedNotice ? '已存入成长档案' : '存入孩子成长档案'}
          </button>

          {savedNotice && (
            <button
              type="button"
              onClick={onOpenArchive}
              className="inline-flex min-h-[40px] items-center gap-1 rounded-xl border border-[#1E5641]/30 bg-[#E9F3EE] px-3.5 text-[13.5px] font-semibold text-[#1E5641]"
            >
              看成长曲线
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          )}

          <button
            type="button"
            onClick={() => exportObservationToWord(observation)}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-[rgba(24,34,32,0.12)] bg-white px-3.5 text-[13.5px] font-semibold text-[#182220] hover:bg-[#F5F3EE]"
          >
            <Download className="h-4 w-4 text-[#52605D]" aria-hidden="true" />
            导出支持单 (.doc)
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
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-[#C2572E]/35 bg-[#FCF0EA] px-3.5 text-[13.5px] font-semibold text-[#C2572E] hover:bg-[#FADFD2]"
          >
            配一个 3D 玩教具
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Support Tier & Summary Banner */}
      <section className={`rounded-2xl border p-5 space-y-3 ${tierTone.bg} ${tierTone.border}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className={`text-[14px] font-bold ${tierTone.text}`}>{observation.tierLabel}</span>
          <span className="inline-flex items-center gap-1 text-[13px] font-medium text-[#52605D]">
            <ShieldCheck className="h-4 w-4 text-[#1E5641]" aria-hidden="true" />
            仅作教学支持参考，不作医学诊断
          </span>
        </div>
        <p className="text-[15px] leading-relaxed text-[#182220]">
          {observation.stateAndStageSummary}
        </p>

        <div className="border-t border-black/8 pt-3 space-y-1.5">
          <div className="text-[13.5px] font-bold text-[#1E5641]">孩子身上值得肯定的闪光点：</div>
          <ul className="space-y-1 text-[14.5px] text-[#182220]">
            {observation.childStrengths.map((st, idx) => (
              <li key={idx}>• {st}</li>
            ))}
          </ul>
        </div>
      </section>

      {/* Clean 5-Scene Daily Support Tabs (Eliminates 2-column 5-item orphan bug!) */}
      <section className="surface-card rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-editorial text-lg font-bold text-[#182220]">
              明天进班照着做（一日五场景）
            </h3>
            <p className="text-[13.5px] text-[#52605D]">点选不同时间段查看具体引导方法，支持按本班情况改字</p>
          </div>
          {!editingTab && (
            <button
              type="button"
              onClick={() => {
                setDraftText(observation.iepPlan[activeTab]);
                setEditingTab(true);
              }}
              className="no-print inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-[rgba(24,34,32,0.12)] px-3 text-[13px] font-semibold text-[#52605D] hover:bg-[#F5F3EE] hover:text-[#182220]"
            >
              <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
              微调这一条
            </button>
          )}
        </div>

        <div className="flex flex-wrap gap-2" role="tablist" aria-label="一日五场景支持策略">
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
                className={`min-h-[40px] rounded-full px-4 text-[13.5px] font-semibold transition-colors ${
                  active
                    ? 'bg-[#1E5641] text-white'
                    : 'bg-[#F5F3EE] text-[#182220] hover:bg-[#E7E3DA]'
                }`}
              >
                {tab.shortLabel}
              </button>
            );
          })}
        </div>

        <div className="rounded-2xl bg-[#FAF9F6] p-4 border border-[rgba(24,34,32,0.06)] space-y-2.5">
          <div className="text-[14px] font-bold text-[#1E5641]">{activeTabInfo.fullTitle}</div>
          {editingTab ? (
            <div className="space-y-2.5">
              <textarea
                rows={4}
                value={draftText}
                onChange={(e) => setDraftText(e.target.value)}
                className="w-full rounded-xl border border-[#1E5641] bg-white p-3 text-[15px] leading-relaxed"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingTab(false)}
                  className="min-h-[36px] rounded-full px-4 text-[13px] font-medium text-[#52605D]"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={handleSaveTabEdit}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-[#1E5641] px-4 text-[13px] font-semibold text-white"
                >
                  <Save className="h-3.5 w-3.5" aria-hidden="true" />
                  保存
                </button>
              </div>
            </div>
          ) : (
            <p className="text-[15px] leading-relaxed text-[#182220]">
              {observation.iepPlan[activeTab]}
            </p>
          )}
        </div>
      </section>

      {/* Parent Communication Card (WeChat style) */}
      <section className="surface-card rounded-2xl p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-[16px] font-bold text-[#182220]">
            <HeartHandshake className="h-5 w-5 text-[#C2572E]" aria-hidden="true" />
            发给家长的暖心微信话术
          </h3>
          <button
            type="button"
            onClick={copyParentScript}
            className="no-print inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-[#F5F3EE] px-4 text-[13.5px] font-semibold text-[#182220] hover:bg-[#E7E3DA]"
          >
            {copiedParent ? (
              <Check className="h-4 w-4 text-[#1E5641]" aria-hidden="true" />
            ) : (
              <Copy className="h-4 w-4 text-[#52605D]" aria-hidden="true" />
            )}
            {copiedParent ? '已复制到剪贴板' : '一键复制发微信'}
          </button>
        </div>

        <div className="rounded-2xl bg-[#E9F3EE]/55 p-4 text-[15px] leading-relaxed text-[#182220]">
          {observation.parentScript}
        </div>
      </section>

      {/* Radar Overview */}
      <RadarScoreCard
        title="五维发展表现雷达图"
        subtitle="分值越低代表该方向越需要老师给与日常支架支持"
        data={radarData}
        primaryName={`${observation.childAlias} 当前观察`}
        layout={fullscreen ? 'auto' : 'stacked'}
      />

      {/* Collapsible Objective Facts, Referral & Ethics Guardrail Log */}
      <div className="rounded-2xl border border-[rgba(24,34,32,0.08)] bg-white">
        <button
          type="button"
          aria-expanded={detailsOpen}
          onClick={() => setDetailsOpen((v) => !v)}
          className="flex min-h-[48px] w-full items-center justify-between px-5 text-[14px] font-semibold text-[#52605D] hover:text-[#182220]"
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
          <div className="border-t border-[rgba(24,34,32,0.08)] px-5 py-4 space-y-4 text-[14px] text-[#52605D]">
            <div>
              <div className="font-bold text-[#182220] mb-1">客观行为事实（已剥离主观焦虑）：</div>
              <ul className="space-y-1">
                {observation.objectiveFacts.map((f, i) => (
                  <li key={i}>• {f}</li>
                ))}
              </ul>
            </div>

            {observation.ethicsLog.length > 0 && (
              <div className="rounded-xl bg-[#FCF0EA] p-3.5 text-[#182220] space-y-1">
                <div className="font-bold text-[#C2572E]">非医学诊断合规拦截记录：</div>
                {observation.ethicsLog.map((log, i) => (
                  <div key={i} className="text-[13.5px]">
                    • 已拦截敏感词「{log.original}」→ 转为「{log.replacement}」
                  </div>
                ))}
              </div>
            )}

            <div className="rounded-xl bg-[#F5F3EE] p-3.5 text-[13.5px] space-y-1.5">
              <div className="font-bold text-[#182220]">家校协同与转介提醒：</div>
              <p>{observation.referralNotice}</p>
              <p className="text-[#6E7A77]">{observation.disclaimer}</p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
