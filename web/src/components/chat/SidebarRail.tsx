import React, { useMemo, useState } from 'react';
import type { AgeGroup, ChatSession, SessionCategory } from '@shared/types';
import {
  BarChart3,
  Blocks,
  BookOpen,
  Bookmark,
  Box,
  Check,
  ClipboardList,
  Edit2,
  LogOut,
  MessageSquarePlus,
  PanelLeftClose,
  Search,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
  Users,
  X
} from 'lucide-react';
import { BrandMark } from '../common/BrandMark';
import type { AuthUser } from '../../lib/authClient';

export type ActiveWorkspaceView = 'chat' | 'assistant' | 'archive' | 'saved-plans' | 'teacher-development' | 'admin-users';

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
  hasServerKey: boolean;
  onOpenSettings: () => void;
  user: AuthUser;
  onLogout: () => void;
}

type CategoryFilterId = 'all' | SessionCategory;
type HistoryGroupId = 'today' | 'week' | 'earlier';

const CATEGORY_FILTERS: Array<{ id: CategoryFilterId; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'daily', label: '日常' },
  { id: 'play', label: '游戏' },
  { id: 'lesson', label: '活动' },
  { id: 'toy', label: '教具' }
];

const HISTORY_GROUPS: Array<{ id: HistoryGroupId; label: string }> = [
  { id: 'today', label: '今天' },
  { id: 'week', label: '近 7 天' },
  { id: 'earlier', label: '更早' }
];

const DAY_IN_MS = 24 * 60 * 60 * 1000;

function resolveSessionCategory(session: ChatSession): SessionCategory {
  if (session.category) return session.category;
  if (session.activeArtifact?.module === 'toy-3d-studio' || /^(教具|玩教具)/.test(session.title)) {
    return 'toy';
  }
  if (
    session.activeArtifact?.module === 'lesson-optimizer' ||
    /^(备课|活动|配套活动)/.test(session.title)
  ) {
    return 'lesson';
  }
  if (
    session.activeArtifact?.module === 'observation-tracker' &&
    session.activeArtifact.sceneCategory === 'daily'
  ) {
    return 'daily';
  }
  return 'play';
}

/** 只读旧数据展示兼容（侧边栏小/中/大角标），不作为运行时输入；新任务班型只看当前会话 classContext */
function resolveAgeGroup(session: ChatSession): AgeGroup {
  const fromSession = (session as ChatSession & { ageGroup?: AgeGroup }).ageGroup;
  if (fromSession) return fromSession;

  const artifact = session.activeArtifact ?? [...session.messages].reverse().find((message) => message.artifact)?.artifact;
  if (artifact && 'ageGroup' in artifact && artifact.ageGroup) return artifact.ageGroup;

  return inferAgeGroupFromTitle(session.title);
}

function inferAgeGroupFromTitle(title: string): AgeGroup {
  if (/托班|2\s*[-–]?\s*3\s*岁|两岁/.test(title)) return '2-3';
  if (/小班|[3３]-[4４]岁/.test(title)) return '3-4';
  if (/中班|[4４]-[5５]岁/.test(title)) return '4-5';
  if (/大班|[5５]-[6６]岁/.test(title)) return '5-6';
  return '4-5';
}

function ageGroupBadge(ageGroup: AgeGroup): string {
  if (ageGroup === '2-3') return '托';
  if (ageGroup === '3-4') return '小';
  if (ageGroup === '5-6') return '大';
  return '中';
}

function getHistoryGroup(updatedAt: number, now: number): HistoryGroupId {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  if (updatedAt >= today.getTime()) return 'today';
  if (updatedAt >= today.getTime() - 6 * DAY_IN_MS) return 'week';
  return 'earlier';
}

function renderSessionIcon(category: SessionCategory) {
  const iconClass = 'h-3.5 w-3.5 shrink-0';
  if (category === 'daily') return <Sun className={`${iconClass} text-[#53635C]`} aria-hidden="true" />;
  if (category === 'play') return <Blocks className={`${iconClass} text-[#2B6E57]`} aria-hidden="true" />;
  if (category === 'lesson') return <BookOpen className={`${iconClass} text-[#367699]`} aria-hidden="true" />;
  return <Box className={`${iconClass} text-[#C96432]`} aria-hidden="true" />;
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
  hasServerKey,
  onOpenSettings,
  user,
  onLogout
}) => {
  const isDeveloper = user.role === 'developer';
  const aiReady = Boolean(hasServerKey || user.serverModelReady);
  const [filterCat, setFilterCat] = useState<CategoryFilterId>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const showCategoryFilters = sessions.length >= 3;
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const now = Date.now();

  const visibleSessions = useMemo(() => {
    return sessions.filter((session) => {
      if (filterCat !== 'all' && resolveSessionCategory(session) !== filterCat) return false;
      if (!normalizedQuery) return true;
      return (
        session.title.toLowerCase().includes(normalizedQuery) ||
        session.messages.some((message) => message.content.toLowerCase().includes(normalizedQuery))
      );
    });
  }, [sessions, filterCat, normalizedQuery]);

  const groupedSessions = useMemo(() => {
    const groups: Record<HistoryGroupId, ChatSession[]> = { today: [], week: [], earlier: [] };
    visibleSessions.forEach((session) => {
      groups[getHistoryGroup(session.updatedAt, now)].push(session);
    });
    return groups;
  }, [visibleSessions, now]);

  const commitRename = (id: string) => {
    if (renameDraft.trim()) onRenameSession(id, renameDraft.trim());
    setRenamingId(null);
  };

  const renderSessionRow = (session: ChatSession) => {
    const selected = activeView === 'chat' && session.id === activeSessionId;
    const isRenaming = renamingId === session.id;
    const category = resolveSessionCategory(session);

    if (isRenaming) {
      return (
        <div key={session.id} className="flex items-center gap-1 rounded-lg border border-[#2B6E57] bg-[#FFFFFF] px-2 py-1">
          <input
            type="text"
            autoFocus
            aria-label="修改记录名称"
            value={renameDraft}
            onChange={(event) => setRenameDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') commitRename(session.id);
              if (event.key === 'Escape') setRenamingId(null);
            }}
            className="min-w-0 flex-1 bg-transparent text-sm text-[#1C2B25] focus:outline-none"
          />
          <button
            type="button"
            aria-label="保存名称"
            onClick={() => commitRename(session.id)}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#2B6E57] hover:bg-[#E5F2EC]"
          >
            <Check className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      );
    }

    return (
      <div
        key={session.id}
        className={`group flex items-center gap-0.5 rounded-lg transition-colors ${
          selected ? 'border border-[rgba(28,43,37,0.10)] bg-[#FFFFFF]' : 'hover:bg-[#E7E1D5]'
        }`}
      >
        <button
          type="button"
          onClick={() => {
            onSelectSession(session.id);
            onCloseMobile();
          }}
          className={`flex min-h-9 min-w-0 flex-1 items-center gap-1.5 rounded-lg px-2 text-left text-sm transition-colors ${
            selected ? 'font-semibold text-[#1C2B25]' : 'text-[#53635C] hover:text-[#1C2B25]'
          }`}
        >
          {session.messages.length === 0 ? (
            <ClipboardList className="h-3.5 w-3.5 shrink-0 text-[#72827B]" aria-hidden="true" />
          ) : (
            renderSessionIcon(category)
          )}
          <span className="truncate">{session.title}</span>
          <span
            className="shrink-0 rounded-md bg-[#E7E1D5] px-1 py-0.5 text-xs leading-none text-[#72827B]"
            aria-label="学段"
          >
            {ageGroupBadge(resolveAgeGroup(session))}
          </span>
        </button>

        <div className="flex shrink-0 items-center pr-1 lg:hidden lg:group-hover:flex lg:group-focus-within:flex">
          <button
            type="button"
            aria-label={`重命名：${session.title}`}
            onClick={() => {
              setRenameDraft(session.title);
              setRenamingId(session.id);
            }}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#72827B] hover:bg-[#E7E1D5] hover:text-[#1C2B25]"
          >
            <Edit2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          {sessions.length > 1 && (
            <button
              type="button"
              aria-label={`删除对话：${session.title}`}
              onClick={() => onDeleteSession(session.id)}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#72827B] hover:bg-[#FCF0E8] hover:text-[#C96432]"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    );
  };

  const navContent = (
    <div className="flex h-full w-[268px] flex-col border-r border-[rgba(28,43,37,0.10)] bg-[#F3EEE4]">
      <div className="space-y-3 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <BrandMark className="h-9 w-9 shrink-0" />
            <div className="min-w-0">
              <div className="truncate text-base font-semibold text-[#1C2B25]">童融智评</div>
              <div className="truncate text-xs text-[#53635C]">乡村融合教研伙伴</div>
            </div>
          </div>

          <button
            type="button"
            onClick={onToggleCollapse}
            aria-label="收起侧边栏"
            className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[#53635C] hover:bg-[#E7E1D5] hover:text-[#1C2B25] lg:inline-flex"
          >
            <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="关闭侧边栏"
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-[#53635C] hover:bg-[#E7E1D5] hover:text-[#1C2B25] lg:hidden"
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
          className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-[#2B6E57] px-4 text-sm font-medium text-white transition-colors hover:bg-[#215744]"
        >
          <MessageSquarePlus className="h-4 w-4 shrink-0" aria-hidden="true" />
          新建教研记录
        </button>

        {/* 融合教研助手：复用现有对话工作区 / 计划卡片 / SSE，不新增一级页面 */}
        <button
          type="button"
          aria-current={activeView === 'assistant' ? 'page' : undefined}
          onClick={() => {
            onSelectView('assistant');
            onCloseMobile();
          }}
          className={`flex min-h-10 w-full items-center gap-2 rounded-lg border px-3 text-sm font-medium transition-colors ${
            activeView === 'assistant'
              ? 'border-[#2B6E57]/30 bg-[#E5F2EC] text-[#1C3A2F]'
              : 'border-[rgba(28,43,37,0.12)] bg-[#FFFFFF] text-[#1C2B25] hover:border-[#2B6E57]/40 hover:bg-[#F7FBF9]'
          }`}
        >
          <Sparkles className="h-4 w-4 shrink-0 text-[#2B6E57]" aria-hidden="true" />
          <span className="truncate">融合教研助手</span>
        </button>

        <nav className="space-y-1" aria-label="主要工作区">
          <button
            type="button"
            aria-current={activeView === 'archive' ? 'page' : undefined}
            onClick={() => {
              onSelectView('archive');
              onCloseMobile();
            }}
            className={`flex min-h-10 w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm font-normal transition-colors ${
              activeView === 'archive' ? 'border border-[rgba(28,43,37,0.10)] bg-[#FFFFFF] text-[#1C2B25]' : 'text-[#1C2B25] hover:bg-[#E7E1D5]'
            }`}
          >
            <Users className="h-4 w-4 shrink-0 text-[#2B6E57]" aria-hidden="true" />
            <span className="truncate">孩子的成长档案</span>
          </button>

          <button
            type="button"
            aria-current={activeView === 'saved-plans' ? 'page' : undefined}
            onClick={() => {
              onSelectView('saved-plans');
              onCloseMobile();
            }}
            className={`flex min-h-10 w-full items-center justify-between gap-2 rounded-lg px-3 text-left text-sm font-normal transition-colors ${
              activeView === 'saved-plans' ? 'border border-[rgba(28,43,37,0.10)] bg-[#FFFFFF] text-[#1C2B25]' : 'text-[#1C2B25] hover:bg-[#E7E1D5]'
            }`}
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <Bookmark className="h-4 w-4 shrink-0 text-[#367699]" aria-hidden="true" />
              <span className="truncate">收藏的班级方案</span>
            </span>
            {savedPlansCount > 0 && (
              <span className="rounded-lg bg-[#EAF3F7] px-2 py-0.5 text-xs font-medium tabular-nums text-[#367699]">
                {savedPlansCount}
              </span>
            )}
          </button>

          <button
            type="button"
            aria-current={activeView === 'teacher-development' ? 'page' : undefined}
            onClick={() => {
              onSelectView('teacher-development');
              onCloseMobile();
            }}
            className={`flex min-h-10 w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm font-normal transition-colors ${
              activeView === 'teacher-development' ? 'border border-[rgba(28,43,37,0.10)] bg-[#FFFFFF] text-[#1C2B25]' : 'text-[#1C2B25] hover:bg-[#E7E1D5]'
            }`}
          >
            <BarChart3 className="h-4 w-4 shrink-0 text-[#367699]" aria-hidden="true" />
            <span className="truncate">我的专业发展</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onQuickOpen3DLibrary();
              onCloseMobile();
            }}
            className="flex min-h-10 w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm font-normal text-[#1C2B25] transition-colors hover:bg-[#E7E1D5]"
          >
            <Box className="h-4 w-4 shrink-0 text-[#C96432]" aria-hidden="true" />
            <span className="truncate">玩教具小工坊</span>
          </button>
        </nav>
      </div>

      <div className="flex min-h-0 flex-1 flex-col space-y-2 border-t border-[rgba(28,43,37,0.10)] px-4 py-2">
        {showCategoryFilters && (
          <div className="grid grid-cols-5 gap-1" role="group" aria-label="历史记录分类">
            {CATEGORY_FILTERS.map((category) => {
              const active = filterCat === category.id;
              return (
                <button
                  key={category.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFilterCat(category.id)}
                  className={`rounded-lg px-1 py-1 text-center text-xs leading-5 transition-colors ${
                    active
                      ? 'bg-[#2B6E57] font-semibold text-white hover:bg-[#215744] focus:bg-[#2B6E57] focus:text-white'
                      : 'bg-[#FFFFFF] text-[#53635C] hover:bg-[#FFFFFF] hover:text-[#1C2B25] focus:bg-[#FFFFFF] focus:text-[#1C2B25]'
                  }`}
                >
                  {category.label}
                </button>
              );
            })}
          </div>
        )}

        {sessions.length > 4 && (
          <search>
            <div className="relative flex items-center">
              <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[#72827B]" aria-hidden="true" />
              <input
                type="search"
                aria-label="搜索历史记录"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="搜孩子小名或教案..."
                className="min-h-8 w-full rounded-lg border border-[rgba(28,43,37,0.10)] bg-[#FFFFFF] pl-8 pr-2.5 text-sm text-[#1C2B25] placeholder:text-[#72827B]"
              />
            </div>
          </search>
        )}

        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-0.5">
          {visibleSessions.length === 0 ? (
            <p className="px-2 py-3 text-sm text-[#72827B]">该条件下暂无记录，可以直接新建一次记录。</p>
          ) : (
            HISTORY_GROUPS.map((group) => {
              const items = groupedSessions[group.id];
              if (items.length === 0) return null;
              return (
                <section key={group.id} aria-label={group.label} className="space-y-0.5">
                  <h3 className="px-2 py-1 text-xs font-medium text-[#72827B]">{group.label}</h3>
                  <div className="space-y-0.5">{items.map(renderSessionRow)}</div>
                </section>
              );
            })
          )}
        </div>
      </div>

      <div className="border-t border-[rgba(28,43,37,0.10)] px-4 py-2">
        {isDeveloper && (
          <div className="mb-1.5 flex min-h-8 items-center justify-end gap-2">
            <button
              type="button"
              aria-current={activeView === 'admin-users' ? 'page' : undefined}
              onClick={() => {
                onSelectView('admin-users');
                onCloseMobile();
              }}
              className={`inline-flex shrink-0 items-center gap-1 text-xs font-normal transition-colors hover:text-[#1C2B25] ${
                activeView === 'admin-users' ? 'text-[#1C2B25]' : 'text-[#72827B]'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              开发者后台
            </button>
          </div>
        )}

        <div className="mb-1.5 flex min-h-8 items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-[#1C2B25]">
            <span className="truncate font-medium">{user.displayName}</span>
            <span className="shrink-0 rounded bg-[#E7E1D5] px-1 py-0.5 text-[11px] leading-none text-[#53635C]">
              {isDeveloper ? '开发者' : '老师'}
            </span>
          </span>
          <button
            type="button"
            onClick={() => {
              onCloseMobile();
              onLogout();
            }}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg px-1.5 py-1 text-xs text-[#72827B] transition-colors hover:bg-[#E7E1D5] hover:text-[#A34A1F]"
            aria-label="退出登录"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            退出登录
          </button>
        </div>

        <div className="flex min-h-8 items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              onOpenSettings();
              onCloseMobile();
            }}
            className="flex min-w-0 items-center gap-1.5 text-xs font-normal text-[#72827B] transition-colors hover:text-[#1C2B25]"
            aria-label="打开设置"
          >
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${aiReady ? 'bg-[#2B6E57]' : 'bg-[#C96432]'}`} />
            <span className="truncate">{aiReady ? '在线模型已配置（连通需测试）' : '未配置模型密钥'}</span>
            <Settings className="h-3 w-3 shrink-0" aria-hidden="true" />
          </button>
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
            className="fixed inset-0 bg-[#1C2B25]/30"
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
