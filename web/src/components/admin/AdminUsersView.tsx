import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Copy, KeyRound, Loader2, PanelLeftOpen, Plus, RefreshCw, Trash2, UserPlus, X } from 'lucide-react';
import {
  ApiError,
  adminCreateUser,
  adminDeleteUser,
  adminListUsers,
  adminUpdateUser,
  type AdminUser,
  type UserRole
} from '../../lib/authClient';
import { ModelConfigPanel } from './ModelConfigPanel';
import { KbAdminPanel } from './KbAdminPanel';
import { FeedbackAdminPanel } from './FeedbackAdminPanel';
import { SystemPromptsPanel } from './SystemPromptsPanel';

type DevTab = 'accounts' | 'model' | 'kb' | 'prompts' | 'feedback';

const DEV_TABS: Array<{ key: DevTab; label: string }> = [
  { key: 'accounts', label: '账号管理' },
  { key: 'model', label: '模型配置' },
  { key: 'kb', label: '知识库管理' },
  { key: 'prompts', label: '系统提示词' },
  { key: 'feedback', label: '教师反馈' }
];

interface AdminUsersViewProps {
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
  currentUserId: string;
  onToast: (msg: string) => void;
}

function randomPassword(len = 8): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const arr = new Uint32Array(len);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < len; i++) arr[i] = Math.floor(Math.random() * 1000);
  }
  let out = '';
  for (let i = 0; i < len; i++) out += alphabet[arr[i] % alphabet.length];
  return out;
}

function formatTime(iso: string | null): string {
  if (!iso) return '从未登录';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function roleLabel(role: UserRole): string {
  return role === 'developer' ? '开发者' : '教师';
}

function statusLabel(u: AdminUser): string {
  if (u.deletedAt) return '已删除';
  if (u.disabled) return '已停用';
  return '正常';
}

function quotaLabel(u: AdminUser): string {
  if (u.role === 'developer' || u.dailyQuota === 0) return '不限';
  return `${u.usedToday} / ${u.dailyQuota}`;
}

const inputCls =
  'min-h-[42px] w-full rounded-xl border border-[rgba(28,43,37,0.14)] bg-white px-3 text-[14px] text-[#1C2B25] focus:border-[#2B6E57] focus:outline-none';

export const AdminUsersView: React.FC<AdminUsersViewProps> = ({ sidebarOpen, onOpenSidebar, currentUserId, onToast }) => {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [tab, setTab] = useState<DevTab>('accounts');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({
    username: '',
    displayName: '',
    role: 'teacher' as UserRole,
    password: randomPassword(8),
    dailyQuota: '200'
  });
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [createdInfo, setCreatedInfo] = useState<{ username: string; password: string; displayName: string } | null>(null);

  const [resetTarget, setResetTarget] = useState<AdminUser | null>(null);
  const [resetPwd, setResetPwd] = useState('');
  const [resetError, setResetError] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<AdminUser | null>(null);
  const [confirmName, setConfirmName] = useState('');
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [busyId, setBusyId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const list = await adminListUsers();
      setUsers(list);
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : '账号列表加载失败，请稍后再试');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const teacherCount = useMemo(() => users.filter((u) => u.role === 'teacher' && !u.deletedAt).length, [users]);

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onToast(`已复制${label}`);
    } catch {
      onToast('复制失败，请手动选中复制');
    }
  };

  const openCreate = () => {
    setForm({ username: '', displayName: '', role: 'teacher', password: randomPassword(8), dailyQuota: '200' });
    setCreateError(null);
    setCreatedInfo(null);
    setCreateOpen(true);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      const quotaNum = Number(form.dailyQuota);
      const created = await adminCreateUser({
        username: form.username.trim(),
        displayName: form.displayName.trim(),
        role: form.role,
        password: form.password,
        dailyQuota: Number.isFinite(quotaNum) ? quotaNum : form.role === 'teacher' ? 200 : 0
      });
      setCreatedInfo({ username: created.username, password: form.password, displayName: created.displayName });
      onToast('账号已创建');
      void refresh();
    } catch (err) {
      setCreateError(err instanceof ApiError ? err.message : '创建账号没有成功，请稍后再试');
    } finally {
      setCreating(false);
    }
  };

  const handleToggleDisabled = async (u: AdminUser) => {
    setBusyId(u.id);
    try {
      const next = await adminUpdateUser(u.id, { disabled: !u.disabled });
      setUsers((prev) => prev.map((item) => (item.id === u.id ? next : item)));
      onToast(next.disabled ? `已停用「${u.displayName}」` : `已启用「${u.displayName}」`);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : '操作没有成功，请稍后再试');
    } finally {
      setBusyId(null);
    }
  };

  const handleResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    if (resetPwd.length < 6) {
      setResetError('密码需为 6–64 位');
      return;
    }
    setBusyId(resetTarget.id);
    setResetError(null);
    try {
      await adminUpdateUser(resetTarget.id, { password: resetPwd });
      onToast(`已重置「${resetTarget.displayName}」的密码`);
      setResetTarget(null);
    } catch (err) {
      setResetError(err instanceof ApiError ? err.message : '重置密码没有成功，请稍后再试');
    } finally {
      setBusyId(null);
    }
  };

  const handleSoftDelete = async () => {
    if (!deleteTarget) return;
    setBusyId(deleteTarget.id);
    setDeleteError(null);
    try {
      await adminDeleteUser(deleteTarget.id);
      onToast(`已停用并移出「${deleteTarget.displayName}」`);
      setDeleteTarget(null);
      void refresh();
    } catch (err) {
      setDeleteError(err instanceof ApiError ? err.message : '删除没有成功，请稍后再试');
    } finally {
      setBusyId(null);
    }
  };

  const handleHardDelete = async () => {
    if (!deleteTarget) return;
    setBusyId(deleteTarget.id);
    setDeleteError(null);
    try {
      await adminDeleteUser(deleteTarget.id, { hard: true, confirmUsername: confirmName.trim() });
      onToast(`已彻底删除「${deleteTarget.displayName}」的账号`);
      setDeleteTarget(null);
      void refresh();
    } catch (err) {
      setDeleteError(err instanceof ApiError ? err.message : '删除没有成功，请稍后再试');
    } finally {
      setBusyId(null);
    }
  };

  const hardConfirmOk = Boolean(
    deleteTarget && confirmName.trim().toLowerCase() === deleteTarget.username.toLowerCase()
  );

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col bg-[#FBF8F2]">
      <header className="no-print flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[rgba(28,43,37,0.08)] px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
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
            开发者后台 · {DEV_TABS.find((t) => t.key === tab)?.label}
          </h1>
        </div>
        {tab === 'accounts' && (
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={loading}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[rgba(28,43,37,0.14)] bg-white px-3 text-[13px] font-semibold text-[#1C2B25] hover:bg-[#F5F1E7]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            刷新
          </button>
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#2B6E57] px-3.5 text-[13px] font-semibold text-white hover:bg-[#215744]"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            新建账号
          </button>
        </div>
        )}
      </header>

      <div className="no-print flex shrink-0 gap-1.5 border-b border-[rgba(28,43,37,0.08)] px-4 py-2.5 sm:px-6" role="tablist" aria-label="开发者后台分区">
        {DEV_TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => setTab(t.key)}
            className={`min-h-[36px] rounded-lg px-3.5 text-[13.5px] font-semibold transition-colors ${
              tab === t.key ? 'bg-[#2B6E57] text-white' : 'bg-white text-[#53635C] hover:text-[#1C2B25]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'model' && (
        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
          <div className="mx-auto max-w-4xl">
            <ModelConfigPanel onToast={onToast} />
          </div>
        </div>
      )}

      {tab === 'kb' && (
        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
          <div className="mx-auto max-w-5xl">
            <KbAdminPanel onToast={onToast} />
          </div>
        </div>
      )}

      {tab === 'prompts' && (
        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
          <div className="mx-auto max-w-5xl">
            <SystemPromptsPanel onToast={onToast} />
          </div>
        </div>
      )}

      {tab === 'feedback' && (
        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
          <div className="mx-auto max-w-5xl">
            <FeedbackAdminPanel onToast={onToast} />
          </div>
        </div>
      )}

      {tab === 'accounts' && (
      <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
        <div className="mx-auto max-w-6xl space-y-5">
          <div className="grid grid-cols-2 gap-3 sm:max-w-md">
            <div className="rounded-2xl border border-[rgba(28,43,37,0.09)] bg-white p-4">
              <div className="text-xs text-[#53635C]">账号总数</div>
              <div className="mt-1 text-2xl font-bold tabular-nums text-[#1C2B25]">{users.length}</div>
            </div>
            <div className="rounded-2xl border border-[rgba(28,43,37,0.09)] bg-white p-4">
              <div className="text-xs text-[#53635C]">教师账号</div>
              <div className="mt-1 text-2xl font-bold tabular-nums text-[#2B6E57]">{teacherCount}</div>
            </div>
          </div>

          {loadError && (
            <div role="alert" className="rounded-xl border border-[#B91C1C]/25 bg-[#FEF2F2] px-4 py-3 text-sm text-[#B91C1C]">
              {loadError}
            </div>
          )}

          <div className="overflow-hidden rounded-2xl border border-[rgba(28,43,37,0.09)] bg-white">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] border-collapse text-left text-[13.5px]">
                <thead className="bg-[#F5F1E7] text-xs font-semibold text-[#53635C]">
                  <tr>
                    <th className="px-4 py-2.5">显示名</th>
                    <th className="px-4 py-2.5">登录账号</th>
                    <th className="px-4 py-2.5">角色</th>
                    <th className="px-4 py-2.5">状态</th>
                    <th className="px-4 py-2.5">今日用量 / 上限</th>
                    <th className="px-4 py-2.5">最近登录</th>
                    <th className="px-4 py-2.5">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => {
                    const isSelf = u.id === currentUserId;
                    return (
                      <tr key={u.id} className="border-t border-[rgba(28,43,37,0.06)] align-middle">
                        <td className="px-4 py-3 font-medium text-[#1C2B25]">
                          {u.displayName}
                          {isSelf && <span className="ml-1.5 rounded bg-[#E5F2EC] px-1.5 py-0.5 text-[11px] font-semibold text-[#2B6E57]">当前登录</span>}
                        </td>
                        <td className="px-4 py-3 text-[#53635C]">{u.username}</td>
                        <td className="px-4 py-3">{roleLabel(u.role)}</td>
                        <td className="px-4 py-3">
                          <span
                            className={`rounded-lg px-2 py-0.5 text-xs font-semibold ${
                              u.deletedAt || u.disabled ? 'bg-[#FCF0E8] text-[#9A4A22]' : 'bg-[#E5F2EC] text-[#2B6E57]'
                            }`}
                          >
                            {statusLabel(u)}
                          </span>
                        </td>
                        <td className="px-4 py-3 tabular-nums">{quotaLabel(u)}</td>
                        <td className="px-4 py-3 text-[#53635C]">{formatTime(u.lastLoginAt)}</td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setResetTarget(u);
                                setResetPwd(randomPassword(8));
                                setResetError(null);
                              }}
                              className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[rgba(28,43,37,0.14)] px-2.5 text-xs font-semibold text-[#1C2B25] hover:bg-[#F5F1E7]"
                            >
                              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                              重置密码
                            </button>
                            <button
                              type="button"
                              disabled={isSelf || u.deletedAt !== null || busyId === u.id}
                              title={isSelf ? '不能停用当前登录的账号' : u.deletedAt ? '账号已删除' : undefined}
                              onClick={() => void handleToggleDisabled(u)}
                              className="inline-flex min-h-[32px] items-center rounded-lg border border-[rgba(28,43,37,0.14)] px-2.5 text-xs font-semibold text-[#1C2B25] hover:bg-[#F5F1E7] disabled:cursor-not-allowed disabled:opacity-45"
                            >
                              {u.disabled ? '启用' : '停用'}
                            </button>
                            <button
                              type="button"
                              disabled={isSelf || busyId === u.id}
                              title={isSelf ? '不能删除当前登录的账号' : undefined}
                              onClick={() => {
                                setDeleteTarget(u);
                                setConfirmName('');
                                setDeleteError(null);
                              }}
                              className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[#C96432]/30 px-2.5 text-xs font-semibold text-[#A34A1F] hover:bg-[#FCF0E8] disabled:cursor-not-allowed disabled:opacity-45"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              删除
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {!loading && users.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-sm text-[#72827B]">
                        还没有账号，点右上角「新建账号」开始创建。
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
          <p className="text-xs leading-5 text-[#72827B]">
            这里只显示账号与用量信息，不展示教师填写的孩子观察、教案等业务记录内容。
          </p>
        </div>
      </div>
      )}

      {/* 新建账号弹窗 */}
      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#1C2B25]/45 p-4" role="presentation">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="admin-create-title"
            className="max-h-[90dvh] w-[min(94vw,480px)] overflow-y-auto rounded-2xl bg-white p-5 text-[#1C2B25] shadow-2xl"
          >
            <div className="mb-4 flex items-center justify-between">
              <h2 id="admin-create-title" className="flex items-center gap-2 text-base font-bold">
                <UserPlus className="h-4 w-4 text-[#2B6E57]" aria-hidden="true" />
                {createdInfo ? '账号已创建' : '新建账号'}
              </h2>
              <button
                type="button"
                aria-label="关闭新建账号弹窗"
                onClick={() => setCreateOpen(false)}
                className="flex h-9 w-9 items-center justify-center rounded-xl text-[#53635C] hover:bg-[#F2EDE2]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {createdInfo ? (
              <div className="space-y-4">
                <div className="space-y-2 rounded-xl border border-[#2B6E57]/25 bg-[#E5F2EC] p-4 text-[14px]">
                  <div className="flex items-center justify-between gap-2">
                    <span>
                      显示名：<strong>{createdInfo.displayName}</strong>
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span>
                      登录账号：<strong>{createdInfo.username}</strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => void copyText(createdInfo.username, '账号')}
                      className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[#2B6E57]/30 bg-white px-2.5 text-xs font-semibold text-[#2B6E57]"
                    >
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      复制
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span>
                      初始密码：<strong className="font-mono">{createdInfo.password}</strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => void copyText(createdInfo.password, '初始密码')}
                      className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[#2B6E57]/30 bg-white px-2.5 text-xs font-semibold text-[#2B6E57]"
                    >
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      复制
                    </button>
                  </div>
                </div>
                <p className="text-sm text-[#53635C]">请把账号和密码告诉老师，提醒登录后修改。</p>
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => setCreateOpen(false)}
                    className="min-h-[42px] rounded-xl bg-[#2B6E57] px-5 text-sm font-semibold text-white hover:bg-[#215744]"
                  >
                    完成
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleCreate} className="space-y-4">
                <div>
                  <label htmlFor="new-username" className="mb-1 block text-sm font-semibold text-[#53635C]">
                    登录账号
                  </label>
                  <input
                    id="new-username"
                    type="text"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    value={form.username}
                    onChange={(e) => setForm({ ...form, username: e.target.value })}
                    placeholder="3–32 位字母、数字或 _ . @ -"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label htmlFor="new-display" className="mb-1 block text-sm font-semibold text-[#53635C]">
                    显示名
                  </label>
                  <input
                    id="new-display"
                    type="text"
                    value={form.displayName}
                    onChange={(e) => setForm({ ...form, displayName: e.target.value })}
                    placeholder="例如：王老师"
                    className={inputCls}
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="new-role" className="mb-1 block text-sm font-semibold text-[#53635C]">
                      角色
                    </label>
                    <select
                      id="new-role"
                      value={form.role}
                      onChange={(e) => {
                        const role = e.target.value as UserRole;
                        setForm({ ...form, role, dailyQuota: role === 'teacher' ? '200' : '0' });
                      }}
                      className={inputCls}
                    >
                      <option value="teacher">教师</option>
                      <option value="developer">开发者</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="new-quota" className="mb-1 block text-sm font-semibold text-[#53635C]">
                      每日调用上限（0 不限）
                    </label>
                    <input
                      id="new-quota"
                      type="number"
                      min={0}
                      max={10000}
                      value={form.dailyQuota}
                      onChange={(e) => setForm({ ...form, dailyQuota: e.target.value })}
                      className={`${inputCls} tabular-nums`}
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="new-password" className="mb-1 block text-sm font-semibold text-[#53635C]">
                    初始密码
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      id="new-password"
                      type="text"
                      autoComplete="off"
                      value={form.password}
                      onChange={(e) => setForm({ ...form, password: e.target.value })}
                      className={`${inputCls} font-mono`}
                    />
                    <button
                      type="button"
                      onClick={() => setForm({ ...form, password: randomPassword(8) })}
                      className="min-h-[42px] shrink-0 rounded-xl border border-[rgba(28,43,37,0.14)] bg-white px-3 text-xs font-semibold text-[#1C2B25] hover:bg-[#F5F1E7]"
                    >
                      随机生成
                    </button>
                    <button
                      type="button"
                      onClick={() => void copyText(form.password, '初始密码')}
                      className="inline-flex min-h-[42px] shrink-0 items-center gap-1 rounded-xl border border-[rgba(28,43,37,0.14)] bg-white px-3 text-xs font-semibold text-[#1C2B25] hover:bg-[#F5F1E7]"
                    >
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      复制
                    </button>
                  </div>
                </div>

                {createError && (
                  <p role="alert" className="text-sm font-medium text-[#B91C1C]">
                    {createError}
                  </p>
                )}

                <div className="flex justify-end gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => setCreateOpen(false)}
                    className="min-h-[42px] rounded-xl px-4 text-sm font-semibold text-[#53635C] hover:bg-[#F2EDE2]"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={creating}
                    className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[#2B6E57] px-5 text-sm font-semibold text-white hover:bg-[#215744] disabled:opacity-70"
                  >
                    {creating && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                    创建账号
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* 重置密码弹窗 */}
      {resetTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#1C2B25]/45 p-4" role="presentation">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="admin-reset-title"
            className="w-[min(94vw,420px)] rounded-2xl bg-white p-5 text-[#1C2B25] shadow-2xl"
          >
            <h2 id="admin-reset-title" className="mb-1 text-base font-bold">
              重置「{resetTarget.displayName}」的密码
            </h2>
            <p className="mb-4 text-sm text-[#53635C]">登录账号：{resetTarget.username}。重置后对方原密码立即失效。</p>
            <form onSubmit={handleResetSubmit} className="space-y-4">
              <div className="flex items-center gap-2">
                <input
                  aria-label="新密码"
                  type="text"
                  autoComplete="off"
                  value={resetPwd}
                  onChange={(e) => setResetPwd(e.target.value)}
                  className={`${inputCls} font-mono`}
                />
                <button
                  type="button"
                  onClick={() => setResetPwd(randomPassword(8))}
                  className="min-h-[42px] shrink-0 rounded-xl border border-[rgba(28,43,37,0.14)] bg-white px-3 text-xs font-semibold text-[#1C2B25]"
                >
                  随机生成
                </button>
                <button
                  type="button"
                  onClick={() => void copyText(resetPwd, '新密码')}
                  className="inline-flex min-h-[42px] shrink-0 items-center gap-1 rounded-xl border border-[rgba(28,43,37,0.14)] bg-white px-3 text-xs font-semibold text-[#1C2B25]"
                >
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  复制
                </button>
              </div>
              {resetError && (
                <p role="alert" className="text-sm font-medium text-[#B91C1C]">
                  {resetError}
                </p>
              )}
              <div className="flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setResetTarget(null)}
                  className="min-h-[42px] rounded-xl px-4 text-sm font-semibold text-[#53635C] hover:bg-[#F2EDE2]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={busyId === resetTarget.id}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[#2B6E57] px-5 text-sm font-semibold text-white hover:bg-[#215744] disabled:opacity-70"
                >
                  {busyId === resetTarget.id && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                  确认重置
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 删除弹窗 */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#1C2B25]/45 p-4" role="presentation">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="admin-delete-title"
            className="w-[min(94vw,460px)] rounded-2xl bg-white p-5 text-[#1C2B25] shadow-2xl"
          >
            <h2 id="admin-delete-title" className="mb-1 text-base font-bold">
              删除「{deleteTarget.displayName}」（{deleteTarget.username}）
            </h2>
            <p className="mb-4 text-sm leading-6 text-[#53635C]">
              「停用」会立刻让这个账号无法登录，记录仍保留在列表里；「彻底删除」会把账号记录删掉，无法恢复。
            </p>
            {deleteError && (
              <p role="alert" className="mb-3 text-sm font-medium text-[#B91C1C]">
                {deleteError}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="min-h-[42px] rounded-xl px-4 text-sm font-semibold text-[#53635C] hover:bg-[#F2EDE2]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={busyId === deleteTarget.id}
                onClick={() => void handleSoftDelete()}
                className="min-h-[42px] rounded-xl border border-[#C96432]/40 bg-white px-4 text-sm font-semibold text-[#A34A1F] hover:bg-[#FCF0E8] disabled:opacity-70"
              >
                停用并移出
              </button>
            </div>
            <div className="mt-4 space-y-2 rounded-xl border border-[#B91C1C]/20 bg-[#FEF2F2] p-3.5">
              <label htmlFor="hard-confirm" className="block text-[13px] font-semibold text-[#7F1D1D]">
                彻底删除：请输入登录账号「{deleteTarget.username}」确认
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="hard-confirm"
                  type="text"
                  autoCapitalize="none"
                  autoCorrect="off"
                  value={confirmName}
                  onChange={(e) => setConfirmName(e.target.value)}
                  className={inputCls}
                />
                <button
                  type="button"
                  disabled={!hardConfirmOk || busyId === deleteTarget.id}
                  onClick={() => void handleHardDelete()}
                  className="min-h-[42px] shrink-0 rounded-xl bg-[#B91C1C] px-4 text-sm font-semibold text-white hover:bg-[#991B1B] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  彻底删除
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};