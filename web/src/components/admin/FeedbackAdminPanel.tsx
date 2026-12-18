import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, RefreshCw, Save } from 'lucide-react';
import {
  FeedbackApiError,
  listAdminFeedback,
  updateAdminFeedback,
  type FeedbackItem
} from '../../lib/feedbackClient';

interface FeedbackAdminPanelProps {
  onToast: (msg: string) => void;
}

const STATUS_LABELS: Record<string, string> = {
  all: '全部',
  pending: '待处理',
  reviewing: '处理中',
  resolved: '已处理',
  ignored: '不采纳'
};

const SCOPE_LABELS: Record<string, string> = {
  message: '这条回复',
  artifact: '画布成果',
  session: '整个聊天窗口'
};

function fmt(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** 开发者后台 · 教师反馈：按状态筛选、关键词搜索、写备注、改处理状态。 */
export const FeedbackAdminPanel: React.FC<FeedbackAdminPanelProps> = ({ onToast }) => {
  const [items, setItems] = useState<FeedbackItem[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [status, setStatus] = useState('all');
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState<string | null>(null);

  const load = useCallback(async (nextStatus = status, nextQ = q) => {
    setLoading(true);
    setError(null);
    try {
      const res = await listAdminFeedback({ status: nextStatus, q: nextQ.trim() });
      setItems(res.items);
      setCounts(res.counts);
    } catch (err) {
      setError(err instanceof FeedbackApiError ? err.message : '反馈列表读取失败。');
    } finally {
      setLoading(false);
    }
  }, [status, q]);

  useEffect(() => {
    void load(status, q);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  const handleSave = async (item: FeedbackItem, patch: { status?: FeedbackItem['status']; note?: string }) => {
    if (savingId) return;
    setSavingId(item.id);
    try {
      const updated = await updateAdminFeedback(item.id, patch);
      const res = await listAdminFeedback({ status, q: q.trim() });
      setItems(res.items);
      setCounts(res.counts);
      setNotes((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
      onToast(`反馈已更新为「${STATUS_LABELS[updated.status] ?? updated.status}」`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '更新反馈失败');
    } finally {
      setSavingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {(['all', 'pending', 'reviewing', 'resolved', 'ignored'] as const).map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={status === s}
            onClick={() => setStatus(s)}
            className={`min-h-[34px] rounded-lg px-3 text-[13px] font-semibold ${
              status === s ? 'bg-[#2B6E57] text-white' : 'bg-white text-[#53635C] border border-[rgba(28,43,37,0.12)]'
            }`}
          >
            {STATUS_LABELS[s]}
            {typeof counts[s] === 'number' ? `（${counts[s]}）` : ''}
          </button>
        ))}
        <div className="flex flex-1 items-center gap-1.5">
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void load(status, q);
            }}
            placeholder="搜索反馈内容 / 备注 / 老师账号"
            className="min-h-[36px] min-w-0 flex-1 rounded-lg border border-[rgba(28,43,37,0.14)] bg-white px-3 text-[13px] focus:border-[#2B6E57] focus:outline-none"
          />
          <button
            type="button"
            onClick={() => void load(status, q)}
            disabled={loading}
            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-white px-3 text-[13px] font-medium text-[#53635C] border border-[rgba(28,43,37,0.12)]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            刷新
          </button>
        </div>
      </div>

      {error && (
        <p className="rounded-xl border border-[#C96432]/25 bg-[#FCF0E8] p-3 text-[13px] text-[#A34A1F]" role="alert">
          {error}
        </p>
      )}

      {loading && items.length === 0 ? (
        <p className="flex items-center gap-2 p-4 text-[13.5px] text-[#53635C]">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          正在读取反馈…
        </p>
      ) : items.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-[rgba(28,43,37,0.16)] p-6 text-center text-[13.5px] text-[#72827B]">
          暂时没有符合条件的反馈
        </p>
      ) : (
        <ul className="space-y-3">
          {items.map((item) => {
            const noteValue = notes[item.id] ?? item.devNote ?? '';
            return (
              <li key={item.id} className="rounded-2xl border border-[rgba(28,43,37,0.10)] bg-white p-4 space-y-2.5">
                <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-[#53635C]">
                  <span className="rounded-full bg-[#E5F2EC] px-2 py-0.5 font-semibold text-[#1C3A2F]">
                    {SCOPE_LABELS[item.scope] ?? item.scope}
                  </span>
                  <span>账号：{item.ownerUsername || item.ownerUserId || '—'}</span>
                  {item.rating && <span>{item.rating === 'up' ? '👍 有帮助' : '👎 不太对'}</span>}
                  <span className="ml-auto">{fmt(item.createdAt)}</span>
                </div>
                {item.sessionTitle && (
                  <p className="text-[12.5px] text-[#72827B]">来源会话：{item.sessionTitle}</p>
                )}
                <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-[#FBF8F2] p-3 text-[12.5px] leading-relaxed text-[#1C2B25]">
                  {item.maskedText}
                </pre>
                {item.maskedCount ? (
                  <p className="text-[12px] text-[#72827B]">
                    已脱敏 {item.maskedCount} 处{(item as { hitKinds?: string[] }).hitKinds?.length ? `（${(item as { hitKinds?: string[] }).hitKinds!.join('、')}）` : ''}
                  </p>
                ) : null}
                <div className="flex flex-wrap items-start gap-2">
                  <select
                    aria-label="处理状态"
                    value={item.status}
                    onChange={(e) =>
                      void handleSave(item, { status: e.target.value as FeedbackItem['status'] })
                    }
                    disabled={savingId === item.id}
                    className="min-h-[36px] rounded-lg border border-[rgba(28,43,37,0.14)] bg-white px-2 text-[13px]"
                  >
                    {(['pending', 'reviewing', 'resolved', 'ignored'] as const).map((s) => (
                      <option key={s} value={s}>
                        {STATUS_LABELS[s]}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={noteValue}
                    onChange={(e) => setNotes((prev) => ({ ...prev, [item.id]: e.target.value.slice(0, 500) }))}
                    placeholder="内部备注（老师看不到）"
                    className="min-h-[36px] min-w-[180px] flex-1 rounded-lg border border-[rgba(28,43,37,0.14)] bg-white px-2.5 text-[13px] focus:border-[#2B6E57] focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={savingId === item.id || noteValue === (item.devNote ?? '')}
                    onClick={() => void handleSave(item, { note: noteValue })}
                    className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-[#2B6E57] px-3 text-[13px] font-semibold text-white disabled:opacity-50"
                  >
                    {savingId === item.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Save className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    保存备注
                  </button>
                </div>
                {item.handledBy && (
                  <p className="text-[12px] text-[#72827B]">
                    最近处理：{item.handledBy.displayName || item.handledBy.username} · {fmt(item.handledAt)}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};