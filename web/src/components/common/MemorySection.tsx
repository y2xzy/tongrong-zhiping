import React, { useEffect, useMemo, useState } from 'react';
import { Brain, Check, Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import {
  MEMORY_CONFLICT_REASON_LABELS,
  MEMORY_SCOPE_LABELS,
  confirmMemory,
  clearChildMemories,
  clearClassMemories,
  clearMemories,
  deleteMemory,
  listMemoryState,
  resolveMemoryConflict,
  updateMemory,
  addMemory,
  type MemoryConflictResolution,
  type MemoryConflictView,
  type MemoryRecord,
  type MemoryScope
} from '../../lib/memoryClient';

interface MemorySectionProps {
  onToast: (msg: string) => void;
  /** 设置弹窗是否打开：每次打开都重新拉取，避免显示打开前的旧列表 */
  active?: boolean;
}

const SCOPES: MemoryScope[] = ['teacher', 'class', 'child', 'session'];

const CLASS_TYPE_LABELS: Record<string, string> = {
  small: '小班',
  middle: '中班',
  large: '大班',
  other: '其他班',
  none: '没有固定班级'
};

const CLASS_TYPE_OPTIONS = ['', 'small', 'middle', 'large', 'other', 'none'];

function formatRange(m: MemoryRecord): string {
  if (m.timeRange?.from && m.timeRange?.to) {
    return `${m.timeRange.from.slice(0, 10)} 至 ${m.timeRange.to.slice(0, 10)}`;
  }
  return '';
}

function classLabelOf(m: MemoryRecord): string {
  if (m.classLabel) return m.classLabel;
  if (m.classId) {
    if (m.classId.startsWith('other:')) return `其他班（${m.classId.slice(6)}）`;
    if (CLASS_TYPE_LABELS[m.classId]) return CLASS_TYPE_LABELS[m.classId];
  }
  if (m.classType && CLASS_TYPE_LABELS[m.classType]) return CLASS_TYPE_LABELS[m.classType];
  return '';
}

/** “系统记得什么”：老师可以看、改、删、确认冲突、按班级/孩子清空、全部清空。 */
export const MemorySection: React.FC<MemorySectionProps> = ({ onToast, active = true }) => {
  const [memories, setMemories] = useState<MemoryRecord[]>([]);
  const [conflicts, setConflicts] = useState<MemoryConflictView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [newScope, setNewScope] = useState<MemoryScope>('teacher');
  const [newText, setNewText] = useState('');
  const [newChildAlias, setNewChildAlias] = useState('');
  const [newClassType, setNewClassType] = useState('');
  const [newClassName, setNewClassName] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [scopeClearTarget, setScopeClearTarget] = useState<{
    kind: 'class' | 'child';
    key: string;
    label: string;
  } | null>(null);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    void listMemoryState()
      .then((state) => {
        if (cancelled) return;
        setMemories(state.memories);
        setConflicts(state.conflicts);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '读取记忆失败。');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [active]);

  const classGroups = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of memories) {
      if ((m.scope === 'class' || m.scope === 'child') && (m.classId || m.classLabel)) {
        const key = m.classId || (m.classLabel as string);
        const label = classLabelOf(m) || key;
        if (!map.has(key)) map.set(key, label);
      }
    }
    return Array.from(map.entries()).map(([key, label]) => ({ key, label }));
  }, [memories]);

  const childGroups = useMemo(() => {
    const set = new Set<string>();
    for (const m of memories) {
      if (m.scope === 'child' && m.childAlias) set.add(m.childAlias);
    }
    return Array.from(set);
  }, [memories]);

  const run = async (fn: () => Promise<MemoryRecord[]>, okMsg: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const items = await fn();
      setMemories(items);
      const state = await listMemoryState();
      setMemories(state.memories);
      setConflicts(state.conflicts);
      onToast(okMsg);
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作没有成功，请稍后再试。');
    } finally {
      setBusy(false);
    }
  };

  const handleAdd = () => {
    if (newText.trim().length < 2) return;
    if (newScope === 'child' && !newChildAlias.trim()) {
      setError('同学记忆需要先填写孩子化名（只写化名，不写真实姓名）。');
      return;
    }
    void run(async () => {
      const items = await addMemory({
        scope: newScope,
        content: newText.trim(),
        ...(newScope === 'child' ? { childAlias: newChildAlias.trim() } : {}),
        ...(newScope === 'class' && newClassType
          ? {
              classType: newClassType,
              ...(newClassType === 'other' && newClassName.trim() ? { className: newClassName.trim() } : {})
            }
          : {})
      });
      setNewText('');
      setNewChildAlias('');
      setNewClassName('');
      return items;
    }, '已记住这条内容');
  };

  const handleSaveEdit = (id: string) => {
    if (editingText.trim().length < 2) return;
    void run(async () => {
      const items = await updateMemory(id, editingText.trim());
      setEditingId(null);
      setEditingText('');
      return items;
    }, '已修改');
  };

  const handleDelete = (id: string) => {
    void run(() => deleteMemory(id), '已删除这条记忆');
  };

  const handleConfirm = (id: string) => {
    void (async () => {
      if (busy) return;
      setBusy(true);
      setError(null);
      try {
        const state = await confirmMemory(id);
        setMemories(state.memories);
        setConflicts(state.conflicts);
        onToast('已确认记住这条');
      } catch (err) {
        setError(err instanceof Error ? err.message : '确认失败，请稍后再试。');
      } finally {
        setBusy(false);
      }
    })();
  };

  const handleResolve = (conflictId: string, resolution: MemoryConflictResolution) => {
    void (async () => {
      if (busy) return;
      setBusy(true);
      setError(null);
      try {
        const state = await resolveMemoryConflict(conflictId, resolution);
        setMemories(state.memories);
        setConflicts(state.conflicts);
        onToast(
          resolution === 'adopt_new' ? '已改用新内容' : resolution === 'keep_old' ? '已保留原来的内容' : '两条都保留了'
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : '保存失败，请稍后再试。');
      } finally {
        setBusy(false);
      }
    })();
  };

  const handleClearAll = () => {
    void (async () => {
      if (busy) return;
      setBusy(true);
      setError(null);
      try {
        await clearMemories();
        setMemories([]);
        setConflicts([]);
        setConfirmClear(false);
        onToast('已清空全部记忆');
      } catch (err) {
        setError(err instanceof Error ? err.message : '清空失败，请稍后再试。');
      } finally {
        setBusy(false);
      }
    })();
  };

  const handleClearScope = () => {
    if (!scopeClearTarget) return;
    void (async () => {
      if (busy) return;
      setBusy(true);
      setError(null);
      try {
        const target = scopeClearTarget;
        const res =
          target.kind === 'class' ? await clearClassMemories(target.key) : await clearChildMemories(target.key);
        setMemories(res.memories);
        setConflicts(res.conflicts);
        setScopeClearTarget(null);
        onToast(`已清空「${target.label}」的记忆（${res.removed} 条）`);
      } catch (err) {
        setError(err instanceof Error ? err.message : '清空失败，请稍后再试。');
      } finally {
        setBusy(false);
      }
    })();
  };

  return (
    <section aria-label="系统记得什么" className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-[14px] font-semibold text-[#1C2B25]">
          <Brain className="h-4 w-4 text-[#2B6E57]" aria-hidden="true" />
          系统记得什么
        </h3>
        {memories.length > 0 && !confirmClear && (
          <button
            type="button"
            onClick={() => setConfirmClear(true)}
            className="text-[12.5px] font-medium text-[#A34A1F] hover:underline"
          >
            全部清空
          </button>
        )}
      </div>
      <p className="text-[12.5px] leading-relaxed text-[#53635C]">
        这些是助手跨对话记住的内容，只保存在您自己的账号里；不想让助手记住某件事，直接说“不要记住”就行，也可以在这里随时改或删。
      </p>

      {confirmClear && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#C96432]/30 bg-[#FCF0E8] p-2.5 text-[13px]">
          <span>确定清空全部记忆吗？清空后不能恢复。</span>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleClearAll()}
            className="min-h-[32px] rounded-lg bg-[#C96432] px-3 text-[12.5px] font-semibold text-white disabled:opacity-60"
          >
            确定清空
          </button>
          <button
            type="button"
            onClick={() => setConfirmClear(false)}
            className="min-h-[32px] rounded-lg border border-[rgba(28,43,37,0.14)] bg-white px-3 text-[12.5px] font-semibold text-[#53635C]"
          >
            取消
          </button>
        </div>
      )}

      {error && (
        <p className="rounded-xl border border-[#C96432]/25 bg-[#FCF0E8] p-2.5 text-[13px] text-[#A34A1F]" role="alert">
          {error}
        </p>
      )}

      {conflicts.length > 0 && (
        <div className="space-y-2 rounded-xl border border-[#C96432]/30 bg-[#FCF0E8] p-2.5">
          <p className="text-[13px] font-semibold text-[#A34A1F]">
            有 {conflicts.length} 处新说法和原来记的不一样，请选择保留哪条：
          </p>
          {conflicts.map((c) => (
            <div key={c.conflictId} className="space-y-1.5 rounded-lg bg-white p-2">
              <p className="text-[11.5px] text-[#53635C]">
                {MEMORY_CONFLICT_REASON_LABELS[c.reason] ?? '和原来记的内容有冲突'}
              </p>
              <p className="text-[13px] leading-relaxed text-[#53635C]">
                原来记的：{c.oldMemory?.content ?? '（旧记录已删除）'}
              </p>
              {c.newMemories.map((n) => (
                <p key={n.id} className="text-[13px] font-medium leading-relaxed text-[#1C2B25]">
                  新听到的：{n.content}
                </p>
              ))}
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleResolve(c.conflictId, 'adopt_new')}
                  className="min-h-[30px] rounded-lg bg-[#2B6E57] px-2.5 text-[12.5px] font-semibold text-white disabled:opacity-60"
                >
                  用新的
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleResolve(c.conflictId, 'keep_old')}
                  className="min-h-[30px] rounded-lg border border-[rgba(28,43,37,0.14)] bg-white px-2.5 text-[12.5px] font-semibold text-[#1C2B25] disabled:opacity-60"
                >
                  保留旧的
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleResolve(c.conflictId, 'keep_both')}
                  className="min-h-[30px] rounded-lg border border-[rgba(28,43,37,0.14)] bg-white px-2.5 text-[12.5px] font-semibold text-[#53635C] disabled:opacity-60"
                >
                  两条都留着
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {loading ? (
        <p className="flex items-center gap-1.5 text-[13px] text-[#53635C]" role="status">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          正在读取记忆…
        </p>
      ) : memories.length === 0 && conflicts.length === 0 ? (
        <p className="rounded-xl border border-dashed border-[rgba(28,43,37,0.16)] p-3 text-[13px] text-[#72827B]">
          还没有记住任何内容。您可以说“记住：……”让助手记下您的习惯，也可以点下面手动添加。
        </p>
      ) : (
        <>
          {(classGroups.length > 0 || childGroups.length > 0) && (
            <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-[#53635C]">
              {classGroups.map((g) => (
                <button
                  key={`class-${g.key}`}
                  type="button"
                  disabled={busy}
                  onClick={() => setScopeClearTarget({ kind: 'class', key: g.key, label: g.label })}
                  className="min-h-[28px] rounded-full border border-[rgba(28,43,37,0.14)] bg-white px-2.5 text-[12px] text-[#53635C] hover:border-[#C96432]/40 hover:text-[#A34A1F] disabled:opacity-60"
                >
                  清空「{g.label}」的记忆
                </button>
              ))}
              {childGroups.map((alias) => (
                <button
                  key={`child-${alias}`}
                  type="button"
                  disabled={busy}
                  onClick={() => setScopeClearTarget({ kind: 'child', key: alias, label: alias })}
                  className="min-h-[28px] rounded-full border border-[rgba(28,43,37,0.14)] bg-white px-2.5 text-[12px] text-[#53635C] hover:border-[#C96432]/40 hover:text-[#A34A1F] disabled:opacity-60"
                >
                  清空「{alias}」的记忆
                </button>
              ))}
            </div>
          )}

          {scopeClearTarget && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#C96432]/30 bg-[#FCF0E8] p-2.5 text-[13px]">
              <span>
                确定清空「{scopeClearTarget.label}」{scopeClearTarget.kind === 'class' ? '这个班' : '这个孩子'}
                的全部记忆吗？清空后不能恢复。
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleClearScope()}
                className="min-h-[32px] rounded-lg bg-[#C96432] px-3 text-[12.5px] font-semibold text-white disabled:opacity-60"
              >
                确定清空
              </button>
              <button
                type="button"
                onClick={() => setScopeClearTarget(null)}
                className="min-h-[32px] rounded-lg border border-[rgba(28,43,37,0.14)] bg-white px-3 text-[12.5px] font-semibold text-[#53635C]"
              >
                取消
              </button>
            </div>
          )}

          <ul className="max-h-64 space-y-2 overflow-y-auto pr-0.5">
            {memories.map((m) => {
              const pendingConflict = m.conflict?.status === 'pending';
              const needsConfirm = m.status === 'pending_confirmation' && !pendingConflict;
              return (
                <li key={m.id} className="rounded-xl border border-[rgba(28,43,37,0.10)] bg-white p-2.5">
                  <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[11.5px] text-[#53635C]">
                    <span className="rounded-full bg-[#E5F2EC] px-2 py-0.5 font-semibold text-[#1C3A2F]">
                      {MEMORY_SCOPE_LABELS[m.scope]}
                    </span>
                    {m.scope === 'class' && classLabelOf(m) && <span>{classLabelOf(m)}</span>}
                    {m.scope === 'child' && m.childAlias && (
                      <span>
                        同学：{m.childAlias}
                        {classLabelOf(m) ? ` · ${classLabelOf(m)}` : ''}
                      </span>
                    )}
                    {m.scope === 'session' && (
                      <span>
                        {m.sourceTitle ? `来源：${m.sourceTitle}` : '来源：会话'}
                        {formatRange(m) ? ` · ${formatRange(m)}` : ''}
                      </span>
                    )}
                    {m.scope !== 'session' && formatRange(m) && <span>{formatRange(m).slice(0, 10)} 记录</span>}
                    {m.sensitivity === 'highly_sensitive' && (
                      <span className="rounded-full bg-[#FCF0E8] px-2 py-0.5 font-semibold text-[#A34A1F]">
                        健康/家庭敏感信息
                      </span>
                    )}
                    {m.sensitivity === 'sensitive' && (
                      <span className="rounded-full bg-[#FBF3D9] px-2 py-0.5 text-[#7A5B12]">含孩子信息</span>
                    )}
                    {pendingConflict && <span className="font-semibold text-[#A34A1F]">有冲突，待确认</span>}
                    {needsConfirm && <span className="font-semibold text-[#A34A1F]">等您确认后才会用</span>}
                    {m.auto && <span className="text-[#72827B]">自动整理</span>}
                  </div>
                  {editingId === m.id ? (
                    <div className="space-y-1.5">
                      <textarea
                        value={editingText}
                        onChange={(e) => setEditingText(e.target.value.slice(0, 300))}
                        rows={2}
                        className="w-full rounded-lg border border-[rgba(28,43,37,0.14)] bg-white px-2.5 py-1.5 text-[13px] focus:border-[#2B6E57] focus:outline-none"
                      />
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          disabled={busy || editingText.trim().length < 2}
                          onClick={() => handleSaveEdit(m.id)}
                          className="min-h-[30px] rounded-lg bg-[#2B6E57] px-2.5 text-[12.5px] font-semibold text-white disabled:opacity-60"
                        >
                          保存
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="min-h-[30px] rounded-lg border border-[rgba(28,43,37,0.14)] px-2.5 text-[12.5px] text-[#53635C]"
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-start justify-between gap-2">
                      <p className="min-w-0 flex-1 break-words text-[13px] leading-relaxed text-[#1C2B25]">
                        {m.content}
                      </p>
                      <div className="flex shrink-0 gap-1">
                        {needsConfirm && (
                          <button
                            type="button"
                            aria-label="确认记住这条"
                            disabled={busy}
                            onClick={() => handleConfirm(m.id)}
                            className="inline-flex min-h-[30px] items-center gap-1 rounded-lg bg-[#2B6E57] px-2 text-[12px] font-semibold text-white disabled:opacity-60"
                          >
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                            确认记住
                          </button>
                        )}
                        {!pendingConflict && (
                          <button
                            type="button"
                            aria-label="修改这条记忆"
                            disabled={busy}
                            onClick={() => {
                              setEditingId(m.id);
                              setEditingText(m.content);
                            }}
                            className="rounded-lg p-1.5 text-[#53635C] hover:bg-[#F5F1E7]"
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label="删除这条记忆"
                          disabled={busy}
                          onClick={() => handleDelete(m.id)}
                          className="rounded-lg p-1.5 text-[#53635C] hover:bg-[#FCF0E8] hover:text-[#A34A1F]"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}

      <div className="rounded-xl border border-[rgba(28,43,37,0.10)] bg-[#FBF8F2] p-2.5">
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <select
            aria-label="记忆范围"
            value={newScope}
            onChange={(e) => setNewScope(e.target.value as MemoryScope)}
            className="min-h-[38px] rounded-lg border border-[rgba(28,43,37,0.14)] bg-white px-2 text-[13px] text-[#1C2B25] sm:w-28"
          >
            {SCOPES.map((s) => (
              <option key={s} value={s}>
                {MEMORY_SCOPE_LABELS[s]}
              </option>
            ))}
          </select>
          {newScope === 'child' && (
            <input
              type="text"
              value={newChildAlias}
              onChange={(e) => setNewChildAlias(e.target.value.slice(0, 20))}
              placeholder="孩子化名（如：林林，不写真实姓名）"
              aria-label="孩子化名"
              className="min-h-[38px] rounded-lg border border-[rgba(28,43,37,0.14)] bg-white px-2.5 text-[13px] focus:border-[#2B6E57] focus:outline-none sm:w-44"
            />
          )}
          {newScope === 'class' && (
            <>
              <select
                aria-label="班级"
                value={newClassType}
                onChange={(e) => setNewClassType(e.target.value)}
                className="min-h-[38px] rounded-lg border border-[rgba(28,43,37,0.14)] bg-white px-2 text-[13px] text-[#1C2B25] sm:w-32"
              >
                <option value="">不指定班级</option>
                {CLASS_TYPE_OPTIONS.filter(Boolean).map((t) => (
                  <option key={t} value={t}>
                    {CLASS_TYPE_LABELS[t] ?? t}
                  </option>
                ))}
              </select>
              {newClassType === 'other' && (
                <input
                  type="text"
                  value={newClassName}
                  onChange={(e) => setNewClassName(e.target.value.slice(0, 30))}
                  placeholder="班级名称（如：向日葵班）"
                  aria-label="班级名称"
                  className="min-h-[38px] rounded-lg border border-[rgba(28,43,37,0.14)] bg-white px-2.5 text-[13px] focus:border-[#2B6E57] focus:outline-none sm:w-40"
                />
              )}
            </>
          )}
          <input
            type="text"
            value={newText}
            onChange={(e) => setNewText(e.target.value.slice(0, 300))}
            placeholder="例如：我们班孩子午睡后注意力比较弱，活动尽量安排在上午"
            aria-label="要记住的内容"
            className="min-h-[38px] min-w-0 flex-1 rounded-lg border border-[rgba(28,43,37,0.14)] bg-white px-2.5 text-[13px] focus:border-[#2B6E57] focus:outline-none"
          />
          <button
            type="button"
            disabled={busy || newText.trim().length < 2}
            onClick={handleAdd}
            className="inline-flex min-h-[38px] items-center justify-center gap-1 rounded-lg bg-[#2B6E57] px-3 text-[13px] font-semibold text-white hover:bg-[#215744] disabled:opacity-60"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            记住
          </button>
        </div>
      </div>
    </section>
  );
};