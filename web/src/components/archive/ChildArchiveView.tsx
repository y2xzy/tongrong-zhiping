import React, { useMemo, useState } from 'react';
import frameworkData from '@shared/data/assessment_framework.json';
import type { ChildArchiveRecord, DomainKey } from '@shared/types';
import {
  ChevronDown,
  Download,
  MessageSquarePlus,
  PanelLeftOpen
} from 'lucide-react';
import { exportArchiveToWord } from '../../lib/exporters';
import { RadarScoreCard } from '../common/RadarScoreCard';

interface ChildArchiveViewProps {
  archives: ChildArchiveRecord[];
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
  onStartObservationForChild: (alias: string) => void;
}

export const ChildArchiveView: React.FC<ChildArchiveViewProps> = ({
  archives,
  sidebarOpen,
  onOpenSidebar,
  onStartObservationForChild
}) => {
  const domainLabels = frameworkData.domainLabels as Record<DomainKey, string>;
  const aliases = useMemo(() => Array.from(new Set(archives.map((a) => a.childAlias))), [archives]);
  const [selectedAlias, setSelectedAlias] = useState<string>(aliases[0] ?? '小宇');
  const [expandedRecordId, setExpandedRecordId] = useState<string | null>(null);

  const childRecords = useMemo(
    () => archives.filter((a) => a.childAlias === selectedAlias),
    [archives, selectedAlias]
  );

  const latest = childRecords[childRecords.length - 1];
  const previous = childRecords.length >= 2 ? childRecords[childRecords.length - 2] : undefined;

  const radarData = latest
    ? (['language', 'social', 'emotion', 'cognition', 'sensory'] as DomainKey[]).map((k) => ({
        dimension: domainLabels[k],
        score: latest.radarScores[k],
        compareScore: previous ? previous.radarScores[k] : undefined
      }))
    : [];

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col bg-[#FAF9F6]">
      <header className="no-print flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[rgba(24,34,32,0.06)] px-4 sm:px-6">
        <div className="flex items-center gap-2.5 min-w-0">
          {!sidebarOpen && (
            <button
              type="button"
              onClick={onOpenSidebar}
              aria-label="展开历史对话栏"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[#52605D] hover:bg-[#EDEAE2] hover:text-[#182220]"
            >
              <PanelLeftOpen className="h-5 w-5" aria-hidden="true" />
            </button>
          )}
          <h1 className="truncate text-[15px] font-semibold text-[#182220]">
            孩子的成长追踪档案（化名保密）
          </h1>
        </div>

        <div className="flex items-center gap-2">
          {childRecords.length > 0 && (
            <button
              type="button"
              onClick={() => exportArchiveToWord(selectedAlias, childRecords)}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-[rgba(24,34,32,0.12)] bg-white px-3.5 text-[13.5px] font-semibold text-[#182220] hover:bg-[#F5F3EE]"
            >
              <Download className="h-4 w-4 text-[#52605D]" aria-hidden="true" />
              <span className="hidden sm:inline">导出成长档案 (.doc)</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onStartObservationForChild(selectedAlias)}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-[#1E5641] px-4 text-[13.5px] font-semibold text-white hover:bg-[#174433]"
          >
            <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
            记一次新观察
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
        <div className="mx-auto max-w-[960px] space-y-6">
          {/* Child Switcher */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-editorial text-2xl font-bold text-[#182220]">
                {selectedAlias} · 阶段变化对比
              </h2>
              <p className="mt-1 text-[14px] text-[#52605D]">
                累计两次及以上游戏观察时，自动对比孩子在表达、社交与情绪上的进步
              </p>
            </div>

            <div className="flex flex-wrap gap-2">
              {aliases.map((alias) => {
                const count = archives.filter((a) => a.childAlias === alias).length;
                const active = alias === selectedAlias;
                return (
                  <button
                    key={alias}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSelectedAlias(alias)}
                    className={`min-h-[40px] rounded-full px-4 text-[14px] font-semibold transition-colors ${
                      active
                        ? 'bg-[#1E5641] text-white'
                        : 'border border-[rgba(24,34,32,0.1)] bg-white text-[#182220] hover:bg-[#F5F3EE]'
                    }`}
                  >
                    {alias}（{count} 次）
                  </button>
                );
              })}
            </div>
          </div>

          {latest && (
            <RadarScoreCard
              title={`${selectedAlias} · 前后发展维度变化对比`}
              subtitle={
                previous
                  ? `对照 ${previous.dateLabel} 与 ${latest.dateLabel}`
                  : `当前记录：${latest.dateLabel}`
              }
              data={radarData}
              primaryName={latest.dateLabel}
              compareName={previous?.dateLabel}
              layout="auto"
            />
          )}

          {/* Expandable Timeline Records */}
          <section className="space-y-3">
            <h3 className="font-editorial text-lg font-bold text-[#182220]">
              历次观察记录时间线
            </h3>
            <div className="space-y-3">
              {childRecords.map((rec) => {
                const isOpen = expandedRecordId === rec.id;
                return (
                  <article key={rec.id} className="surface-card rounded-2xl overflow-hidden">
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      onClick={() => setExpandedRecordId(isOpen ? null : rec.id)}
                      className="flex w-full items-start justify-between gap-4 p-5 text-left hover:bg-[#FAF9F6]"
                    >
                      <div className="space-y-1.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-[13px] font-semibold text-[#1E5641]">
                          <span>{rec.dateLabel}</span>
                          <span>·</span>
                          <span>{rec.playZone}</span>
                          <span>·</span>
                          <span>{rec.partenStageName}</span>
                        </div>
                        <p className="text-[15px] leading-relaxed text-[#182220]">{rec.summary}</p>
                      </div>
                      <ChevronDown
                        className={`mt-1 h-5 w-5 shrink-0 text-[#52605D] transition-transform ${
                          isOpen ? 'rotate-180' : ''
                        }`}
                        aria-hidden="true"
                      />
                    </button>

                    {isOpen && (
                      <div className="border-t border-[rgba(24,34,32,0.08)] bg-[#FAF9F6] px-5 py-4 space-y-3 text-[14px]">
                        <div className="flex flex-wrap gap-3 tabular-nums">
                          {(['language', 'social', 'emotion', 'cognition', 'sensory'] as DomainKey[]).map(
                            (k) => (
                              <span
                                key={k}
                                className="rounded-lg border border-[rgba(24,34,32,0.08)] bg-white px-3 py-1.5"
                              >
                                {domainLabels[k]}：<strong>{rec.radarScores[k]} / 5</strong>
                              </span>
                            )
                          )}
                        </div>
                        {rec.fullOutput?.parentScript && (
                          <div className="rounded-xl bg-white p-3.5 border border-[rgba(24,34,32,0.06)]">
                            <div className="text-[13px] font-bold text-[#1E5641] mb-1">
                              当时的家长沟通话术：
                            </div>
                            <p className="text-[14px] text-[#52605D]">{rec.fullOutput.parentScript}</p>
                          </div>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
