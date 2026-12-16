import React, { useState } from 'react';
import type { ChatSession, LLMConfig, SessionCategory } from '@shared/types';
import {
  Bookmark,
  Box,
  Check,
  ClipboardList,
  Edit2,
  MessageSquarePlus,
  PanelLeftClose,
  Settings,
  SlidersHorizontal,
  Trash2,
  Users,
  X
} from 'lucide-react';
import { BrandMark } from '../common/BrandMark';
import { GentleWaveFooter } from '../common/HainanAccents';

export type ActiveWorkspaceView = 'chat' | 'archive' | 'saved-plans' | 'judge-studio';

interface SidebarRailProps {
  open: boolean;
  onCloseMobile: () => void;
  onToggleCollapse: () => void;
  activeView: ActiveWorkspaceView;
  onSelectView: (view: ActiveWorkspaceView) => void;
  sessions: ChatSession[];
  activeSessionId: string;
  onNewChat: () => void;
  onSelectSession: (sessionId: string) => void;
  onRenameSession: (sessionId: string, nextTitle: string) => void;
  onDeleteSession: (sessionId: string) => void;
  onQuickOpen3DLibrary: () => void;
  savedPlansCount: number;
  llmConfig: LLMConfig;
  hasServerKey: boolean;
  onOpenSettings: () => void;
}

const CATEGORY_FILTERS: Array<{ id: 'all' | SessionCategory; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'daily', label: '日常' },
  { id: 'play', label: '游戏' },
  { id: 'lesson', label: '活动' },
  { id: 'toy', label: '教具' }
];

function resolveSessionCategory(s: ChatSession): SessionCategory {
  if (s.category) return s.category;
  if (s.activeArtifact?.module === 'toy-3d-studio' || /^(教具|玩教具)/.test(s.title)) return 'toy';
  if (s.activeArtifact?.module === 'lesson-optimizer' || /^(备课|活动|配套活动)/.test(s.title)) return 'lesson';
  if (
    s.activeArtifact?.module === 'observation-tracker' &&
    s.activeArtifact.sceneCategory === 'daily'
  ) {
    return 'daily';
  }
  return 'play';
}

export const SidebarRail: React.FC<SidebarRailProps> = ({
  open,
  onCloseMobile,
  onToggleCollapse,
  activeView,
  onSelectView,
  sessions,
  activeSessionId,
  onNewChat,
  onSelectSession,
  onRenameSession,
  onDeleteSession,
  onQuickOpen3DLibrary,
  savedPlansCount,
  llmConfig,
  hasServerKey,
  onOpenSettings
}) => {
  const isLive = llmConfig.mode === 'live' && Boolean(llmConfig.apiKey || hasServerKey);
  const [filterCat, setFilterCat] = useState<'all' | SessionCategory>('all');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const visibleSessions = sessions.filter((s) =>
    filterCat === 'all' ? true : resolveSessionCategory(s) === filterCat
  );

  const commitRename = (id: string) => {
    if (renameDraft.trim()) {
      onRenameSession(id, renameDraft.trim());
    }
    setRenamingId(null);
  };

  const navContent = (
    <div className="flex h-full w-[268px] flex-col justify-between bg-[#F4F1E8] border-r border-[rgba(26,40,36,0.08)]">
      {/* Top Header + New Chat + Core Views */}
      <div className="p-4 space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <BrandMark className="h-9 w-9 shrink-0" />
            <div className="min-w-0">
              <div className="truncate text-[16px] font-bold text-[#1A2824]">童融智评</div>
              <div className="truncate text-[12.5px] text-[#53635E]">您的融合教育伙伴</div>
            </div>
          </div>

          <button
            type="button"
            onClick={onToggleCollapse}
            aria-label="收起侧边栏"
            className="hidden lg:inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[#53635E] hover:bg-[#EAE5D9] hover:text-[#1A2824]"
          >
            <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="关闭侧边栏"
            className="inline-flex lg:hidden h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[#53635E] hover:bg-[#EAE5D9] hover:text-[#1A2824]"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => {
            onNewChat();
            onCloseMobile();
          }}
          className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-2xl bg-[#2E735C] px-4 text-[14.5px] font-semibold text-white transition-colors hover:bg-[#245B49]"
        >
          <MessageSquarePlus className="h-4 w-4 shrink-0" aria-hidden="true" />
          新建教研对话
        </button>

        {/* Primary Shortcuts */}
        <div className="space-y-1">
          <button
            type="button"
            aria-current={activeView === 'archive' ? 'page' : undefined}
            onClick={() => {
              onSelectView('archive');
              onCloseMobile();
            }}
            className={`flex min-h-[40px] w-full items-center gap-2.5 rounded-xl px-3 text-left text-[14px] font-medium transition-colors ${
              activeView === 'archive'
                ? 'bg-white text-[#1A2824] shadow-xs font-semibold'
                : 'text-[#1A2824] hover:bg-[#EAE5D9]'
            }`}
          >
            <Users className="h-4 w-4 shrink-0 text-[#2E735C]" aria-hidden="true" />
            <span className="truncate">孩子的成长档案</span>
          </button>

          <button
            type="button"
            aria-current={activeView === 'saved-plans' ? 'page' : undefined}
            onClick={() => {
              onSelectView('saved-plans');
              onCloseMobile();
            }}
            className={`flex min-h-[40px] w-full items-center justify-between gap-2 rounded-xl px-3 text-left text-[14px] font-medium transition-colors ${
              activeView === 'saved-plans'
                ? 'bg-white text-[#1A2824] shadow-xs font-semibold'
                : 'text-[#1A2824] hover:bg-[#EAE5D9]'
            }`}
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <Bookmark className="h-4 w-4 shrink-0 text-[#3E82A6]" aria-hidden="true" />
              <span className="truncate">收藏的班级方案</span>
            </span>
            {savedPlansCount > 0 && (
              <span className="tabular-nums rounded-full bg-[#EBF4F8] px-2 py-0.5 text-[12px] font-semibold text-[#3E82A6]">
                {savedPlansCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              onQuickOpen3DLibrary();
              onCloseMobile();
            }}
            className="flex min-h-[40px] w-full items-center gap-2.5 rounded-xl px-3 text-left text-[14px] font-medium text-[#1A2824] transition-colors hover:bg-[#EAE5D9]"
          >
            <Box className="h-4 w-4 shrink-0 text-[#D66F3A]" aria-hidden="true" />
            <span className="truncate">玩教具小工坊</span>
          </button>
        </div>
      </div>

      {/* Categorized & Renameable History */}
      <div className="flex flex-1 flex-col overflow-hidden px-4 py-1">
        <div className="grid grid-cols-5 gap-1 pb-2">
          {CATEGORY_FILTERS.map((cat) => {
            const active = filterCat === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                aria-pressed={active}
                onClick={() => setFilterCat(cat.id)}
                className={`rounded-full px-1.5 py-1 text-center text-[12px] font-medium whitespace-nowrap transition-colors ${
                  active
                    ? 'bg-[#2E735C] text-white'
                    : 'bg-white/65 text-[#53635E] hover:bg-white'
                }`}
              >
                {cat.label}
              </button>
            );
          })}
        </div>

        <div className="flex-1 overflow-y-auto space-y-1 pr-0.5">
          {visibleSessions.length === 0 ? (
            <p className="px-2 py-3 text-[13px] text-[#6E7D78]">
              该分类下暂无记录，可以直接发起一次新记录。
            </p>
          ) : (
            visibleSessions.map((s) => {
              const selected = activeView === 'chat' && s.id === activeSessionId;
              const isRenaming = renamingId === s.id;
              return (
                <div key={s.id} className="group flex items-center gap-1">
                  {isRenaming ? (
                    <div className="flex flex-1 items-center gap-1 rounded-xl bg-white px-2 py-1 border border-[#2E735C]">
                      <input
                        type="text"
                        autoFocus
                        value={renameDraft}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commitRename(s.id);
                          if (e.key === 'Escape') setRenamingId(null);
                        }}
                        className="min-w-0 flex-1 bg-transparent text-[13.5px] text-[#1A2824] focus:outline-none"
                      />
                      <button
                        type="button"
                        aria-label="保存名称"
                        onClick={() => commitRename(s.id)}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#2E735C] hover:bg-[#E6F3EC]"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          onSelectSession(s.id);
                          onCloseMobile();
                        }}
                        className={`flex min-h-[38px] flex-1 items-center gap-2 rounded-xl px-2.5 text-left text-[13.5px] transition-colors min-w-0 ${
                          selected
                            ? 'bg-white font-semibold text-[#1A2824] shadow-2xs'
                            : 'text-[#3C4B46] hover:bg-[#EAE5D9]'
                        }`}
                      >
                        <ClipboardList className="h-3.5 w-3.5 shrink-0 text-[#6E7D78]" aria-hidden="true" />
                        <span className="truncate">{s.title}</span>
                      </button>

                      <button
                        type="button"
                        aria-label={`重命名：${s.title}`}
                        onClick={() => {
                          setRenameDraft(s.title);
                          setRenamingId(s.id);
                        }}
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#6E7D78] opacity-0 transition-opacity hover:bg-[#E2DDD0] hover:text-[#1A2824] group-hover:opacity-100 focus-visible:opacity-100"
                      >
                        <Edit2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>

                      {sessions.length > 1 && (
                        <button
                          type="button"
                          aria-label={`删除对话：${s.title}`}
                          onClick={() => onDeleteSession(s.id)}
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#6E7D78] opacity-0 transition-opacity hover:bg-[#E2DDD0] hover:text-[#B91C1C] group-hover:opacity-100 focus-visible:opacity-100"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Bottom Project Motto + Admin/Settings */}
      <div className="border-t border-[rgba(26,40,36,0.08)] p-4 space-y-2">
        <button
          type="button"
          aria-current={activeView === 'judge-studio' ? 'page' : undefined}
          onClick={() => {
            onSelectView('judge-studio');
            onCloseMobile();
          }}
          className={`flex min-h-[38px] w-full items-center gap-2.5 rounded-xl px-3 text-left text-[13.5px] font-medium transition-colors ${
            activeView === 'judge-studio'
              ? 'bg-white font-semibold text-[#1A2824] shadow-2xs'
              : 'text-[#53635E] hover:bg-[#EAE5D9] hover:text-[#1A2824]'
          }`}
        >
          <SlidersHorizontal className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="truncate">教研后台与评委佐证</span>
        </button>

        <button
          type="button"
          onClick={() => {
            onOpenSettings();
            onCloseMobile();
          }}
          className="flex min-h-[40px] w-full items-center justify-between gap-2 rounded-xl bg-white/85 px-3 text-left text-[13px] font-medium text-[#1A2824] border border-[rgba(26,40,36,0.08)] hover:bg-white"
        >
          <span className="flex items-center gap-2 min-w-0">
            <span
              className={`h-2.5 w-2.5 shrink-0 rounded-full ${isLive ? 'bg-[#2E735C]' : 'bg-[#D66F3A]'}`}
            />
            <span className="truncate">{isLive ? '智能体在线已连接' : '园本离线兜底运行'}</span>
          </span>
          <Settings className="h-4 w-4 shrink-0 text-[#53635E]" aria-hidden="true" />
        </button>

        <div className="pt-1 text-center">
          <GentleWaveFooter />
          <p className="mt-1 text-[12px] font-medium leading-relaxed text-[#53635E]">
            “让每一个孩子，都能在熟悉的班级里被看见。”
          </p>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {open && (
        <aside aria-label="教研导航栏" className="no-print hidden lg:block lg:h-full lg:shrink-0">
          {navContent}
        </aside>
      )}

      {open && (
        <div className="no-print fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-[#1A2824]/30 backdrop-blur-xs"
            aria-hidden="true"
            onClick={onCloseMobile}
          />
          <aside aria-label="教研导航栏" className="relative z-10 h-full shadow-xl">
            {navContent}
          </aside>
        </div>
      )}
    </>
  );
};
