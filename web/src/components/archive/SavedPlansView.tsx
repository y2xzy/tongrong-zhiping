import React, { useState } from 'react';
import type { CanvasArtifact, SavedClassPlan, SessionCategory } from '@shared/types';
import {
  Bookmark,
  Check,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  PanelLeftOpen,
  Save,
  Search,
  Trash2
} from 'lucide-react';
import { exportQuickSummaryToWord } from '../../lib/exporters';

interface SavedPlansViewProps {
  plans: SavedClassPlan[];
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
  onDeletePlan: (id: string) => void;
  onUpdatePlanNote: (id: string, note: string) => void;
  onOpenArtifactFromPlan: (artifact: CanvasArtifact, title: string) => void;
  onToast: (msg: string) => void;
}

const CAT_LABELS: Record<SessionCategory, string> = {
  daily: '日常观察',
  play: '游戏记录',
  lesson: '活动调整',
  toy: '玩教具'
};

export const SavedPlansView: React.FC<SavedPlansViewProps> = ({
  plans,
  sidebarOpen,
  onOpenSidebar,
  onDeletePlan,
  onUpdatePlanNote,
  onOpenArtifactFromPlan,
  onToast
}) => {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [catFilter, setCatFilter] = useState<'all' | SessionCategory>('all');
  const [query, setQuery] = useState('');
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');

  const visiblePlans = plans.filter((p) => {
    if (catFilter !== 'all' && p.category !== catFilter) return false;
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      p.title.toLowerCase().includes(q) ||
      p.summary.toLowerCase().includes(q) ||
      (p.note?.toLowerCase().includes(q) ?? false)
    );
  });

  const handleCopy = async (p: SavedClassPlan) => {
    const labels = p.blocks?.labels ?? ['孩子表现', '可能需要的支持', '班级可以先做的一件事', '家园沟通建议'];
    const txt = p.blocks
      ? `${p.title}\n\n【${labels[0]}】${p.blocks.behavior}\n【${labels[1]}】${p.blocks.support}\n【${labels[2]}】${p.blocks.firstAction}\n【${labels[3]}】${p.blocks.parentTip}`
      : `${p.title}\n\n${p.summary}`;
    try {
      await navigator.clipboard.writeText(txt);
      setCopiedId(p.id);
      onToast('已复制到剪贴板，可直接粘贴到微信或 Word');
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      setCopiedId(null);
    }
  };

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col bg-[#FBF8F2]">
      <header className="no-print flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[rgba(28,43,37,0.08)] px-4 sm:px-6">
        <div className="flex items-center gap-2.5 min-w-0">
          {!sidebarOpen && (
            <button
              type="button"
              onClick={onOpenSidebar}
              aria-label="展开导航栏"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[#53635C] hover:bg-[#EFECE2]"
            >
              <PanelLeftOpen className="h-5 w-5" aria-hidden="true" />
            </button>
          )}
          <h1 className="truncate text-[15px] font-semibold text-[#1C2B25]">
            收藏的班级融合方案
          </h1>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
        <div className="mx-auto max-w-[920px] space-y-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="font-editorial text-2xl font-bold text-[#1C2B25]">班级实用方案夹</h2>
              <p className="mt-1 text-[14px] text-[#53635C]">
                在对话卡片或详情页点「收藏到班级方案」后都会存在这里，进班前随时翻出照着做。
              </p>
            </div>

            {plans.length > 0 && (
              <search>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[#72827B]" aria-hidden="true" />
                  <input
                    type="search"
                    aria-label="搜索收藏方案"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="搜索方案标题或关键词..."
                    className="min-h-[38px] rounded-xl border border-[rgba(28,43,37,0.12)] bg-white pl-9 pr-3 text-[13.5px]"
                  />
                </div>
              </search>
            )}
          </div>

          {plans.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {(['all', 'daily', 'play', 'lesson', 'toy'] as const).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  aria-pressed={catFilter === cat}
                  onClick={() => setCatFilter(cat)}
                  className={`min-h-[34px] rounded-xl px-3.5 text-[13px] font-semibold transition-colors ${
                    catFilter === cat
                      ? 'bg-[#2B6E57] text-white'
                      : 'border border-[rgba(28,43,37,0.1)] bg-white text-[#53635C] hover:bg-[#F5F1E7]'
                  }`}
                >
                  {cat === 'all' ? `全部（${plans.length}）` : CAT_LABELS[cat]}
                </button>
              ))}
            </div>
          )}

          {plans.length === 0 ? (
            <div className="surface-card rounded-2xl p-10 text-center space-y-2.5">
              <Bookmark className="mx-auto h-8 w-8 text-[#367699]" aria-hidden="true" />
              <div className="text-[16px] font-bold text-[#1C2B25]">还没有收藏方案</div>
              <p className="text-[14px] text-[#53635C]">
                您在对话里看到顺手的观察建议或活动调整后，点击卡片底部的「收藏到班级方案」即可保存。
              </p>
            </div>
          ) : visiblePlans.length === 0 ? (
            <div className="surface-card rounded-2xl p-8 text-center text-[14px] text-[#53635C]">
              当前筛选下暂无匹配的收藏方案。
            </div>
          ) : (
            <div className="space-y-4">
              {visiblePlans.map((p) => {
                const labels = p.blocks?.labels ?? [
                  '孩子表现',
                  '可能需要的支持',
                  '班级可以先做的一件事',
                  '家园沟通建议'
                ];
                const isEditingNote = editingNoteId === p.id;
                return (
                  <article key={p.id} className="surface-card rounded-xl border border-[rgba(28,43,37,0.10)] bg-white p-5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-md border border-[rgba(28,43,37,0.1)] bg-white px-2 py-0.5 text-[12px] font-medium text-[#53635C]">
                          {CAT_LABELS[p.category] ?? '班级方案'}
                        </span>
                        <h3 className="text-[16px] font-semibold text-[#1C2B25]">{p.title}</h3>
                        <span className="text-[12.5px] text-[#72827B]">{p.createdAt}</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {p.artifact && (
                          <button
                            type="button"
                            onClick={() => onOpenArtifactFromPlan(p.artifact!, p.title)}
                            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-[#2B6E57]/25 bg-white px-3 text-[13px] font-medium text-[#2B6E57] hover:bg-[#F1F7F4]"
                          >
                            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                            打开完整画布
                          </button>
                        )}
                        <button
                          type="button"
                          popoverTarget={`plan-menu-${p.id}`}
                          aria-label={`更多操作：${p.title}`}
                          className="inline-flex h-9 items-center rounded-lg border border-[rgba(28,43,37,0.12)] bg-white px-3 text-[13px] font-medium text-[#53635C] hover:bg-[#F5F1E7]"
                        >
                          更多
                        </button>
                        <div
                          id={`plan-menu-${p.id}`}
                          popover="auto"
                          className="rounded-xl border border-[rgba(28,43,37,0.12)] bg-white p-1.5 shadow-lg"
                        >
                          <button
                            type="button"
                            onClick={() => void handleCopy(p)}
                            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] text-[#1C2B25] hover:bg-[#F5F1E7]"
                          >
                            {copiedId === p.id ? <Check className="h-3.5 w-3.5 text-[#2B6E57]" /> : <Copy className="h-3.5 w-3.5 text-[#53635C]" />}
                            {copiedId === p.id ? '已复制' : '复制全文'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              exportQuickSummaryToWord(p.title, p.blocks, p.summary);
                              onToast(`已导出《${p.title}-支持小结.doc》`);
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] text-[#1C2B25] hover:bg-[#F5F1E7]"
                          >
                            <Download className="h-3.5 w-3.5 text-[#53635C]" />
                            导出小结
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeletePlan(p.id)}
                            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] text-[#8A3B2E] hover:bg-[#FCEDE8]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            删除收藏
                          </button>
                        </div>
                      </div>
                    </div>

                    <details className="group border-t border-[rgba(28,43,37,0.08)] pt-3 text-[14px] leading-[1.75] text-[#1C2B25]">
                      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[13px] font-medium text-[#53635C]">
                        <span>核心摘要</span>
                        <span className="text-[12px] text-[#72827B] group-open:hidden">展开</span>
                        <span className="hidden text-[12px] text-[#72827B] group-open:inline">收起</span>
                      </summary>
                      <div className="mt-2 space-y-1.5">
                        {p.blocks ? (
                          <>
                            <p><span className="font-semibold text-[#2B6E57]">{labels[0]}：</span>{p.blocks.behavior}</p>
                            <p><span className="font-semibold text-[#2B6E57]">{labels[1]}：</span>{p.blocks.support}</p>
                            <p className="rounded-lg bg-[#E5F2EC]/50 px-2 py-1"><span className="font-semibold text-[#2B6E57]">{labels[2]}：</span>{p.blocks.firstAction}</p>
                            <p><span className="font-semibold text-[#2B6E57]">{labels[3]}：</span>{p.blocks.parentTip}</p>
                          </>
                        ) : (
                          <p>{p.summary}</p>
                        )}
                      </div>
                    </details>

                    <div className="border-t border-[rgba(28,43,37,0.08)] pt-3 text-[13px]">
                      {isEditingNote ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            aria-label="编辑班级使用备注"
                            value={noteDraft}
                            onChange={(e) => setNoteDraft(e.target.value)}
                            placeholder="记录这周带班用后的真实效果…"
                            className="min-h-[34px] min-w-0 flex-1 rounded-lg border border-[rgba(28,43,37,0.12)] bg-white px-3 text-[13px]"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              onUpdatePlanNote(p.id, noteDraft.trim());
                              setEditingNoteId(null);
                            }}
                            className="inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-lg bg-[#2B6E57] px-3 text-[12.5px] font-medium text-white"
                          >
                            <Save className="h-3.5 w-3.5" />
                            保存
                          </button>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className={p.note ? 'text-[#1C2B25]' : 'text-[#72827B]'}>
                            {p.note ? `教师随记：${p.note}` : '暂无教师随记'}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setNoteDraft(p.note ?? '');
                              setEditingNoteId(p.id);
                            }}
                            className="inline-flex items-center gap-1 text-[#2B6E57] hover:underline"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                            {p.note ? '修改随记' : '写随记'}
                          </button>
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
