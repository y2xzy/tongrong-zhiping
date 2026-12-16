import React, { useState } from 'react';
import type { SavedClassPlan, SessionCategory } from '@shared/types';
import { Bookmark, Check, Copy, Download, PanelLeftOpen, Trash2 } from 'lucide-react';
import { exportQuickSummaryToWord } from '../../lib/exporters';

interface SavedPlansViewProps {
  plans: SavedClassPlan[];
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
  onDeletePlan: (id: string) => void;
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
  onDeletePlan
}) => {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleCopy = async (p: SavedClassPlan) => {
    const labels = p.blocks?.labels ?? ['孩子表现', '可能需要的支持', '班级可以先做的一件事', '家园沟通建议'];
    const txt = p.blocks
      ? `${p.title}\n\n【${labels[0]}】${p.blocks.behavior}\n【${labels[1]}】${p.blocks.support}\n【${labels[2]}】${p.blocks.firstAction}\n【${labels[3]}】${p.blocks.parentTip}`
      : `${p.title}\n\n${p.summary}`;
    try {
      await navigator.clipboard.writeText(txt);
      setCopiedId(p.id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      setCopiedId(null);
    }
  };

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col bg-[#FBF9F4]">
      <header className="no-print flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[rgba(26,40,36,0.07)] px-4 sm:px-6">
        <div className="flex items-center gap-2.5 min-w-0">
          {!sidebarOpen && (
            <button
              type="button"
              onClick={onOpenSidebar}
              aria-label="展开导航栏"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[#53635E] hover:bg-[#EFECE2]"
            >
              <PanelLeftOpen className="h-5 w-5" aria-hidden="true" />
            </button>
          )}
          <h1 className="truncate text-[15px] font-semibold text-[#1A2824]">
            收藏的班级融合方案
          </h1>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
        <div className="mx-auto max-w-[920px] space-y-5">
          <div>
            <h2 className="font-editorial text-2xl font-bold text-[#1A2824]">班级实用方案夹</h2>
            <p className="mt-1 text-[14px] text-[#53635E]">
              在对话卡片里点「收藏到班级方案」后都会存在这里，进班前随时翻出照着做。
            </p>
          </div>

          {plans.length === 0 ? (
            <div className="surface-card rounded-3xl p-10 text-center space-y-2.5">
              <Bookmark className="mx-auto h-8 w-8 text-[#3E82A6]" aria-hidden="true" />
              <div className="text-[16px] font-bold text-[#1A2824]">还没有收藏方案</div>
              <p className="text-[14px] text-[#53635E]">
                您在对话里看到顺手的观察建议或活动调整后，点击卡片底部的「收藏到班级方案」即可保存。
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {plans.map((p) => {
                const labels = p.blocks?.labels ?? [
                  '孩子表现',
                  '可能需要的支持',
                  '班级可以先做的一件事',
                  '家园沟通建议'
                ];
                return (
                  <article key={p.id} className="surface-card rounded-2xl p-5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-full bg-[#E6F3EC] px-3 py-0.5 text-[12.5px] font-semibold text-[#2E735C]">
                          {CAT_LABELS[p.category] ?? '班级方案'}
                        </span>
                        <h3 className="text-[16px] font-bold text-[#1A2824]">{p.title}</h3>
                        <span className="text-[12.5px] text-[#6E7D78]">{p.createdAt}</span>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleCopy(p)}
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-full bg-[#F6F3EC] px-3 text-[13px] font-medium text-[#1A2824] hover:bg-[#EAE5D9]"
                        >
                          {copiedId === p.id ? <Check className="h-3.5 w-3.5 text-[#2E735C]" /> : <Copy className="h-3.5 w-3.5 text-[#53635E]" />}
                          {copiedId === p.id ? '已复制' : '复制'}
                        </button>
                        <button
                          type="button"
                          onClick={() => exportQuickSummaryToWord(p.title, p.blocks, p.summary)}
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-full bg-[#F6F3EC] px-3 text-[13px] font-medium text-[#1A2824] hover:bg-[#EAE5D9]"
                        >
                          <Download className="h-3.5 w-3.5 text-[#53635E]" />
                          导出
                        </button>
                        <button
                          type="button"
                          aria-label={`删除收藏：${p.title}`}
                          onClick={() => onDeletePlan(p.id)}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[#6E7D78] hover:bg-[#FEE2E2] hover:text-[#B91C1C]"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    {p.blocks ? (
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 text-[14px]">
                        <div className="rounded-xl bg-[#FBF9F4] p-3">
                          <span className="font-bold text-[#2E735C]">{labels[0]}：</span>
                          <span>{p.blocks.behavior}</span>
                        </div>
                        <div className="rounded-xl bg-[#FDF1EA]/70 p-3">
                          <span className="font-bold text-[#D66F3A]">{labels[1]}：</span>
                          <span>{p.blocks.support}</span>
                        </div>
                        <div className="rounded-xl bg-[#E6F3EC]/55 p-3">
                          <span className="font-bold text-[#2E735C]">{labels[2]}：</span>
                          <span>{p.blocks.firstAction}</span>
                        </div>
                        <div className="rounded-xl bg-[#EBF4F8]/70 p-3">
                          <span className="font-bold text-[#3E82A6]">{labels[3]}：</span>
                          <span>{p.blocks.parentTip}</span>
                        </div>
                      </div>
                    ) : (
                      <p className="text-[14.5px] text-[#53635E]">{p.summary}</p>
                    )}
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
