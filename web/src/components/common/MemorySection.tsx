import React, { useEffect, useState } from 'react';
import { Brain, Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import {
  MEMORY_SCOPE_LABELS,
  addMemory,
  clearMemories,
  deleteMemory,
  listMemories,
  updateMemory,
  type MemoryRecord,
  type MemoryScope
} from '../../lib/memoryClient';

interface MemorySectionProps {
  onToast: (msg: string) => void;
  /** 设置弹窗是否打开：每次打开都重新拉取，避免显示打开前的旧列表 */
  active?: boolean;
}

const SCOPES: MemoryScope[] = ['teacher', 'class', 'child', 'session'];

function formatRange(m: MemoryRecord): string {
  if (m.timeRange?.from && m.timeRange?.to) {
    return `${m.timeRange.from.slice(0, 10)} 至 ${m.timeRange.to.slice(0, 10)}`;
  }
  return '';
}

/** “系统记得什么”：老师可以看、改、删、全部清空；会话记忆额外显示来源与时间范围。 */
export const MemorySection: React.FC<MemorySectionProps> = ({ onToast, active = true }) => {
  const [memories, setMemories] = useState<MemoryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [newScope, setNewScope] = useState<MemoryScope>('teacher');
  const [newText, setNewText] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    void listMemories()
      .then((items) => {
        if (!cancelled) setMemories(items);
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

  const run = async (fn: () => Promise<MemoryRecord[]>, okMsg: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const items = await fn();
      setMemories(items);
      onToast(okMsg);
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作没有成功，请稍后再试。');
    } finally {
      setBusy(false);
    }
  };

  const handleAdd = () => {
    if (newText.trim().length < 2) return;
    void run(async () => {
      const items = await addMemory({ scope: newScope, content: newText.trim() });
      setNewText('');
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

  const handleClearAll = () => {
    void (async () => {
      if (busy) return;
      setBusy(true);
      setError(null);
      try {
        await clearMemories();
        setMemories([]);
        setConfirmClear(false);
        onToast('已清空全部记忆');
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

      {loading ? (
        <p className="flex items-center gap-1.5 text-[13px] text-[#53635C]" role="status">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          正在读取记忆…
        </p>
      ) : memories.length === 0 ? (
        <p className="rounded-xl border border-dashed border-[rgba(28,43,37,0.16)] p-3 text-[13px] text-[#72827B]">
          还没有记住任何内容。您可以说“记住：……”让助手记下您的习惯，也可以点下面手动添加。
        </p>
      ) : (
        <ul className="max-h-64 space-y-2 overflow-y-auto pr-0.5">
          {memories.map((m) => (
            <li key={m.id} className="rounded-xl border border-[rgba(28,43,37,0.10)] bg-white p-2.5">
              <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[11.5px] text-[#53635C]">
                <span className="rounded-full bg-[#E5F2EC] px-2 py-0.5 font-semibold text-[#1C3A2F]">
                  {MEMORY_SCOPE_LABELS[m.scope]}
                </span>
                {m.scope === 'class' && (m.classLabel || m.classType) && (
                  <span>{m.classLabel || m.classType}</span>
                )}
                {m.scope === 'child' && m.childAlias && <span>同学：{m.childAlias}</span>}
                {m.scope === 'session' && (
                  <span>
                    {m.sourceTitle ? `来源：${m.sourceTitle}` : '来源：会话'}
                    {formatRange(m) ? ` · ${formatRange(m)}` : ''}
                  </span>
                )}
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
                  <p className="min-w-0 flex-1 break-words text-[13px] leading-relaxed text-[#1C2B25]">{m.content}</p>
                  <div className="flex shrink-0 gap-1">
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
          ))}
        </ul>
      )}

      <div className="rounded-xl border border-[rgba(28,43,37,0.10)] bg-[#FBF8F2] p-2.5">
        <div className="flex flex-col gap-2 sm:flex-row">
          <select
            aria-label="记忆范围"
            value={newScope}
            onChange={(e) => setNewScope(e.target.value as MemoryScope)}
            className="min-h-[38px] rounded-lg border border-[rgba(28,43,37,0.14)] bg-white px-2 text-[13px] text-[#1C2B25] sm:w-32"
          >
            {SCOPES.map((s) => (
              <option key={s} value={s}>
                {MEMORY_SCOPE_LABELS[s]}
              </option>
            ))}
          </select>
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