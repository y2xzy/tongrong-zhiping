import React, { useEffect, useMemo, useState } from 'react';
import frameworkData from '@shared/data/assessment_framework.json';
import type { AgeGroup, ChildArchiveRecord, DomainKey } from '@shared/types';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import {
  ChevronDown,
  Download,
  Edit3,
  MessageSquarePlus,
  PanelLeftOpen,
  Save,
  Search,
  Trash2,
  TrendingUp
} from 'lucide-react';
import { exportArchiveToWord } from '../../lib/exporters';
import { RadarScoreCard } from '../common/RadarScoreCard';

interface ChildArchiveViewProps {
  archives: ChildArchiveRecord[];
  initialAlias?: string;
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
  onStartObservationForChild: (alias: string, ageGroup?: AgeGroup) => void;
  onUpdateArchiveNote: (id: string, note: string) => void;
  onDeleteArchiveRecord: (id: string) => void;
  onToast: (msg: string) => void;
}

export const ChildArchiveView: React.FC<ChildArchiveViewProps> = ({
  archives,
  initialAlias,
  sidebarOpen,
  onOpenSidebar,
  onStartObservationForChild,
  onUpdateArchiveNote,
  onDeleteArchiveRecord,
  onToast
}) => {
  const domainLabels = frameworkData.domainLabels as Record<DomainKey, string>;
  const aliases = useMemo(() => Array.from(new Set(archives.map((a) => a.childAlias))), [archives]);
  const [selectedAlias, setSelectedAlias] = useState<string>(() =>
    initialAlias && aliases.includes(initialAlias) ? initialAlias : (aliases[0] || '小宇')
  );
  const [searchChild, setSearchChild] = useState('');
  const [expandedRecordId, setExpandedRecordId] = useState<string | null>(null);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');

  useEffect(() => {
    if (initialAlias && aliases.includes(initialAlias)) {
      setSelectedAlias(initialAlias);
    }
    // Only snap to initialAlias when the incoming target prop changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialAlias]);

  useEffect(() => {
    if (!aliases.includes(selectedAlias) && aliases[0]) {
      setSelectedAlias(aliases[0]);
    }
  }, [aliases, selectedAlias]);

  const visibleAliases = aliases.filter((a) =>
    searchChild.trim() ? a.toLowerCase().includes(searchChild.trim().toLowerCase()) : true
  );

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

  const trendChartData = childRecords.map((rec, idx) => ({
    name: `第${idx + 1}次 ${rec.dateLabel.slice(5, 10)}`,
    语言: rec.radarScores.language,
    社交: rec.radarScores.social,
    情绪: rec.radarScores.emotion,
    认知: rec.radarScores.cognition,
    感统: rec.radarScores.sensory
  }));

  const biggestImprovements = useMemo(() => {
    if (!latest || !previous) return [];
    return (['language', 'social', 'emotion', 'cognition', 'sensory'] as DomainKey[])
      .map((k) => ({
        domain: domainLabels[k],
        delta: Number((latest.radarScores[k] - previous.radarScores[k]).toFixed(1)),
        now: latest.radarScores[k]
      }))
      .filter((x) => x.delta > 0)
      .sort((a, b) => b.delta - a.delta);
  }, [latest, previous, domainLabels]);

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col bg-[#FBF8F2]">
      <header className="no-print flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[rgba(28,43,37,0.08)] px-4 sm:px-6">
        <div className="flex items-center gap-2.5 min-w-0">
          {!sidebarOpen && (
            <button
              type="button"
              onClick={onOpenSidebar}
              aria-label="展开导航栏"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[#53635C] hover:bg-[#EFECE2] hover:text-[#1C2B25]"
            >
              <PanelLeftOpen className="h-5 w-5" aria-hidden="true" />
            </button>
          )}
          <h1 className="truncate text-[15px] font-semibold text-[#1C2B25]">
            孩子的成长追踪档案（化名保密）
          </h1>
        </div>

        <div className="flex items-center gap-2">
          {childRecords.length > 0 && (
            <button
              type="button"
              onClick={() => {
                exportArchiveToWord(selectedAlias, childRecords);
                onToast(`已导出《${selectedAlias}-成长追踪档案.doc》`);
              }}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[rgba(28,43,37,0.12)] bg-white px-3.5 text-[13.5px] font-semibold text-[#1C2B25] hover:bg-[#F5F1E7]"
            >
              <Download className="h-4 w-4 text-[#53635C]" aria-hidden="true" />
              <span className="hidden sm:inline">导出成长档案 (.doc)</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onStartObservationForChild(selectedAlias, latest?.ageGroup)}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#2B6E57] px-4 text-[13.5px] font-semibold text-white hover:bg-[#215744]"
          >
            <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
            记一次新观察
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
        <div className="mx-auto max-w-[960px] space-y-6">
          {/* Child Switcher & Search */}
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="font-editorial text-2xl font-bold text-[#1C2B25]">
                {selectedAlias} · 阶段变化对比
              </h2>
              <p className="mt-1 text-[14px] text-[#53635C]">
                累计两次及以上日常或游戏观察时，自动对比孩子在表达、社交与情绪上的进步
              </p>
            </div>

            {aliases.length > 3 && (
              <search>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[#72827B]" aria-hidden="true" />
                  <input
                    type="search"
                    aria-label="筛选幼儿档案"
                    value={searchChild}
                    onChange={(e) => setSearchChild(e.target.value)}
                    placeholder="按化名搜幼儿..."
                    className="min-h-[38px] rounded-xl border border-[rgba(28,43,37,0.12)] bg-white pl-9 pr-3 text-[13.5px]"
                  />
                </div>
              </search>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            {visibleAliases.map((alias) => {
              const count = archives.filter((a) => a.childAlias === alias).length;
              const active = alias === selectedAlias;
              return (
                <button
                  key={alias}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedAlias(alias)}
                  className={`min-h-[40px] rounded-xl px-4 text-[14px] font-semibold transition-colors ${
                    active
                      ? 'bg-[#2B6E57] text-white'
                      : 'border border-[rgba(28,43,37,0.1)] bg-white text-[#1C2B25] hover:bg-[#F5F1E7]'
                  }`}
                >
                  {alias}（{count} 次）
                </button>
              );
            })}
          </div>

          {/* Quantified Progress Highlight Banner */}
          {biggestImprovements.length > 0 && (
            <section className="rounded-2xl border border-[#2B6E57]/25 bg-[#E5F2EC]/70 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-[14.5px] font-semibold text-[#153329]">
                <TrendingUp className="h-5 w-5 text-[#2B6E57] shrink-0" aria-hidden="true" />
                <span>较上次观察，{selectedAlias}最明显的进步在：</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {biggestImprovements.map((imp) => (
                  <span
                    key={imp.domain}
                    className="tabular-nums rounded-lg bg-white px-3 py-1 text-[13px] font-bold text-[#2B6E57] border border-[#2B6E57]/20"
                  >
                    {imp.domain} +{imp.delta}（现 {imp.now}/5）
                  </span>
                ))}
              </div>
            </section>
          )}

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

          {/* Longitudinal Line Chart when >= 2 observations exist */}
          {childRecords.length >= 2 && (
            <section className="surface-card rounded-2xl p-5 sm:p-6 space-y-3">
              <div>
                <h3 className="font-editorial text-[17px] font-bold text-[#1C2B25]">
                  历次观察进步曲线（{childRecords.length} 次追踪）
                </h3>
                <p className="text-[13.5px] text-[#53635C]">每次在观察画布点「存入孩子成长档案」，此处曲线自动延长</p>
              </div>
              <div className="h-[220px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={trendChartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E5DFD3" />
                    <XAxis dataKey="name" tick={{ fontSize: 12, fill: '#53635C' }} />
                    <YAxis domain={[1, 5]} tick={{ fontSize: 12, fill: '#53635C' }} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#FFFFFF',
                        borderColor: '#E5DFD3',
                        borderRadius: '12px',
                        fontSize: '13px'
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: '12.5px' }} />
                    <Line type="monotone" dataKey="语言" stroke="#2B6E57" strokeWidth={2.2} dot={{ r: 4 }} />
                    <Line type="monotone" dataKey="社交" stroke="#367699" strokeWidth={2.2} dot={{ r: 4 }} />
                    <Line type="monotone" dataKey="情绪" stroke="#C96432" strokeWidth={2.2} dot={{ r: 4 }} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </section>
          )}

          {/* Timeline Records */}
          <section className="space-y-3">
            <h3 className="font-editorial text-lg font-bold text-[#1C2B25]">
              历次观察记录时间线
            </h3>
            <div className="space-y-3">
              {childRecords.map((rec) => {
                const isOpen = expandedRecordId === rec.id;
                const isEditingNote = editingNoteId === rec.id;
                return (
                  <article key={rec.id} className="surface-card rounded-2xl overflow-hidden">
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      onClick={() => setExpandedRecordId(isOpen ? null : rec.id)}
                      className="flex w-full items-start justify-between gap-4 p-5 text-left hover:bg-[#FBF8F2]"
                    >
                      <div className="space-y-1.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-[13px] font-semibold text-[#2B6E57]">
                          <span>{rec.dateLabel}</span>
                          <span>·</span>
                          <span>{rec.playZone}</span>
                          <span>·</span>
                          <span>{rec.partenStageName}</span>
                          {rec.isPreset && (
                            <span className="rounded bg-[#F5F1E7] px-2 py-0.5 text-[11.5px] font-medium text-[#72827B]">
                              示范案例
                            </span>
                          )}
                        </div>
                        <p className="text-[15px] leading-relaxed text-[#1C2B25]">{rec.summary}</p>
                        {rec.teacherNote && (
                          <div className="text-[13px] font-medium text-[#C96432]">
                            老师跟踪随笔：{rec.teacherNote}
                          </div>
                        )}
                      </div>
                      <ChevronDown
                        className={`mt-1 h-5 w-5 shrink-0 text-[#53635C] transition-transform ${
                          isOpen ? 'rotate-180' : ''
                        }`}
                        aria-hidden="true"
                      />
                    </button>

                    {isOpen && (
                      <div className="border-t border-[rgba(28,43,37,0.08)] bg-[#FBF8F2] px-5 py-4 space-y-3 text-[14px]">
                        <div className="flex flex-wrap gap-2.5 tabular-nums">
                          {(['language', 'social', 'emotion', 'cognition', 'sensory'] as DomainKey[]).map(
                            (k) => (
                              <span
                                key={k}
                                className="rounded-lg border border-[rgba(28,43,37,0.08)] bg-white px-3 py-1.5"
                              >
                                {domainLabels[k]}：<strong>{rec.radarScores[k]} / 5</strong>
                              </span>
                            )
                          )}
                        </div>
                        {rec.fullOutput?.parentScript && (
                          <div className="rounded-xl bg-white p-3.5 border border-[rgba(28,43,37,0.06)]">
                            <div className="text-[13px] font-bold text-[#2B6E57] mb-1">
                              当时的家长沟通话术：
                            </div>
                            <p className="text-[14px] text-[#53635C]">{rec.fullOutput.parentScript}</p>
                          </div>
                        )}

                        {/* Teacher Reflection Note + Delete */}
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          {isEditingNote ? (
                            <div className="flex w-full items-center gap-2">
                              <input
                                type="text"
                                aria-label="填写老师回访跟进备注"
                                value={noteDraft}
                                onChange={(e) => setNoteDraft(e.target.value)}
                                placeholder="例如：今天用大图片卡打招呼后他轻轻挥手回应了！"
                                className="min-h-[38px] flex-1 rounded-xl border border-[#2B6E57] bg-white px-3 text-[13.5px]"
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  onUpdateArchiveNote(rec.id, noteDraft.trim());
                                  setEditingNoteId(null);
                                }}
                                className="inline-flex min-h-[38px] items-center gap-1 rounded-xl bg-[#2B6E57] px-3.5 text-[13px] font-semibold text-white"
                              >
                                <Save className="h-3.5 w-3.5" aria-hidden="true" />
                                保存备注
                              </button>
                            </div>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setNoteDraft(rec.teacherNote ?? '');
                                  setEditingNoteId(rec.id);
                                }}
                                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[rgba(28,43,37,0.12)] bg-white px-3 text-[13px] font-medium text-[#53635C] hover:text-[#1C2B25]"
                              >
                                <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                                {rec.teacherNote ? '修改老师跟进备注' : '添一条老师跟进备注'}
                              </button>

                              {!rec.isPreset && (
                                <button
                                  type="button"
                                  onClick={() => onDeleteArchiveRecord(rec.id)}
                                  className="inline-flex min-h-[34px] items-center gap-1 rounded-lg px-3 text-[13px] font-medium text-[#72827B] hover:bg-[#FEE2E2] hover:text-[#B91C1C]"
                                >
                                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                  删除此记录
                                </button>
                              )}
                            </>
                          )}
                        </div>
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
