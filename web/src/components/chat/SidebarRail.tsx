import React from 'react';
import type { ChatSession, LLMConfig } from '@shared/types';
import {
  Box,
  ClipboardList,
  MessageSquarePlus,
  PanelLeftClose,
  Settings,
  SlidersHorizontal,
  Trash2,
  Users,
  X
} from 'lucide-react';
import { BrandMark } from '../common/BrandMark';

export type ActiveWorkspaceView = 'chat' | 'archive' | 'judge-studio';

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
  onDeleteSession: (sessionId: string) => void;
  onQuickOpen3DLibrary: () => void;
  llmConfig: LLMConfig;
  hasServerKey: boolean;
  onOpenSettings: () => void;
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
  onDeleteSession,
  onQuickOpen3DLibrary,
  llmConfig,
  hasServerKey,
  onOpenSettings
}) => {
  const isLive = llmConfig.mode === 'live' && Boolean(llmConfig.apiKey || hasServerKey);

  const navContent = (
    <div className="flex h-full w-[264px] flex-col justify-between bg-[#F3F1EC] border-r border-[rgba(24,34,32,0.08)]">
      {/* Top Header + New Chat */}
      <div className="p-4 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <BrandMark className="h-9 w-9 shrink-0" />
            <div className="min-w-0">
              <div className="font-editorial truncate text-[16px] font-bold text-[#182220]">
                童融智评
              </div>
              <div className="truncate text-[12.5px] text-[#52605D]">融合幼教小助手</div>
            </div>
          </div>

          <button
            type="button"
            onClick={onToggleCollapse}
            aria-label="收起侧边栏"
            className="hidden lg:inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[#52605D] hover:bg-[#E7E4DC] hover:text-[#182220]"
          >
            <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="关闭侧边栏"
            className="inline-flex lg:hidden h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[#52605D] hover:bg-[#E7E4DC] hover:text-[#182220]"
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
          className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-2xl bg-[#1E5641] px-4 text-[14px] font-semibold text-white shadow-xs transition-colors hover:bg-[#174433]"
        >
          <MessageSquarePlus className="h-4 w-4 shrink-0" aria-hidden="true" />
          新建教研对话
        </button>

        {/* Quick Shortcuts (max 2) */}
        <div className="space-y-1">
          <button
            type="button"
            aria-current={activeView === 'archive' ? 'page' : undefined}
            onClick={() => {
              onSelectView('archive');
              onCloseMobile();
            }}
            className={`flex min-h-[42px] w-full items-center gap-2.5 rounded-xl px-3 text-left text-[14px] font-medium transition-colors ${
              activeView === 'archive'
                ? 'bg-white text-[#182220] shadow-xs font-semibold'
                : 'text-[#182220] hover:bg-[#E8E5DD]'
            }`}
          >
            <Users className="h-4 w-4 shrink-0 text-[#1E5641]" aria-hidden="true" />
            <span className="truncate">孩子的成长档案</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onQuickOpen3DLibrary();
              onCloseMobile();
            }}
            className="flex min-h-[42px] w-full items-center gap-2.5 rounded-xl px-3 text-left text-[14px] font-medium text-[#182220] transition-colors hover:bg-[#E8E5DD]"
          >
            <Box className="h-4 w-4 shrink-0 text-[#C2572E]" aria-hidden="true" />
            <span className="truncate">3D 玩教具图纸库</span>
          </button>
        </div>
      </div>

      {/* Conversation History */}
      <div className="flex-1 overflow-y-auto px-4 py-2">
        <div className="px-2 pb-2 text-[12.5px] font-semibold text-[#6E7A77]">
          最近教研记录
        </div>
        {sessions.length === 0 ? (
          <p className="px-2 text-[13px] text-[#6E7A77]">
            发一句教案或观察手记，对话会自动保存在这里。
          </p>
        ) : (
          <ul className="space-y-1">
            {sessions.map((s) => {
              const selected = activeView === 'chat' && s.id === activeSessionId;
              return (
                <li key={s.id} className="group flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      onSelectSession(s.id);
                      onCloseMobile();
                    }}
                    className={`flex min-h-[40px] flex-1 items-center gap-2 rounded-xl px-3 text-left text-[13.5px] transition-colors min-w-0 ${
                      selected
                        ? 'bg-white font-semibold text-[#182220] shadow-xs'
                        : 'text-[#3B4946] hover:bg-[#E8E5DD]'
                    }`}
                  >
                    <ClipboardList className="h-3.5 w-3.5 shrink-0 text-[#6E7A77]" aria-hidden="true" />
                    <span className="truncate">{s.title}</span>
                  </button>
                  {sessions.length > 1 && (
                    <button
                      type="button"
                      aria-label={`删除对话：${s.title}`}
                      onClick={() => onDeleteSession(s.id)}
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#6E7A77] opacity-0 transition-opacity hover:bg-[#E2DFD7] hover:text-[#B91C1C] group-hover:opacity-100 focus-visible:opacity-100"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Bottom Low-Key Admin & Status */}
      <div className="border-t border-[rgba(24,34,32,0.08)] p-4 space-y-1.5">
        <button
          type="button"
          aria-current={activeView === 'judge-studio' ? 'page' : undefined}
          onClick={() => {
            onSelectView('judge-studio');
            onCloseMobile();
          }}
          className={`flex min-h-[40px] w-full items-center gap-2.5 rounded-xl px-3 text-left text-[13.5px] font-medium transition-colors ${
            activeView === 'judge-studio'
              ? 'bg-white font-semibold text-[#182220] shadow-xs'
              : 'text-[#52605D] hover:bg-[#E8E5DD] hover:text-[#182220]'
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
          className="flex min-h-[42px] w-full items-center justify-between gap-2 rounded-xl bg-white/80 px-3 text-left text-[13px] font-medium text-[#182220] border border-[rgba(24,34,32,0.08)] hover:bg-white"
        >
          <span className="flex items-center gap-2 min-w-0">
            <span
              className={`h-2.5 w-2.5 shrink-0 rounded-full ${isLive ? 'bg-[#1E5641]' : 'bg-[#C2572E]'}`}
            />
            <span className="truncate">
              {isLive ? '大模型在线已连接' : '园本离线兜底运行'}
            </span>
          </span>
          <Settings className="h-4 w-4 shrink-0 text-[#52605D]" aria-hidden="true" />
        </button>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Rail */}
      {open && (
        <aside aria-label="教研导航栏" className="no-print hidden lg:block lg:h-full lg:shrink-0">
          {navContent}
        </aside>
      )}

      {/* Mobile Drawer */}
      {open && (
        <div className="no-print fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-[#182220]/35 backdrop-blur-xs"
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
