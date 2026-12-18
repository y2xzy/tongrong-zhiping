import React, { useCallback, useEffect, useState } from 'react';
import { BookOpen, Loader2, Plus, Trash2, X } from 'lucide-react';
import {
  addPersonalKb,
  deletePersonalKb,
  listPersonalKb,
  KbAdminApiError,
  type PersonalEntryRow
} from '../../lib/kbAdminClient';

interface PersonalKnowledgeSectionProps {
  onToast: (msg: string) => void;
}

/**
 * 教师「我的知识库」：按账号隔离，只有本人能看到和检索到。
 * 班级里常用的儿歌、活动小妙招、家长沟通话术都可以记在这里。
 */
export const PersonalKnowledgeSection: React.FC<PersonalKnowledgeSectionProps> = ({ onToast }) => {
  const [items, setItems] = useState<PersonalEntryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      setItems(await listPersonalKb());
    } catch (err) {
      setLoadError(err instanceof KbAdminApiError ? err.message : '我的知识库加载失败，请稍后再试。');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const t = title.trim();
    const c = content.trim();
    if (t.length < 1 || t.length > 60) {
      setFormError('标题请填写 1–60 个字。');
      return;
    }
    if (c.length < 10 || c.length > 5000) {
      setFormError('内容请填写 10–5000 个字。');
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      const next = await addPersonalKb({ title: t, content: c });
      setItems(next);
      setTitle('');
      setContent('');
      setAdding(false);
      onToast('已存进我的知识库，助手指到相关内容时可以作为依据');
    } catch (err) {
      setFormError(err instanceof KbAdminApiError ? err.message : '保存失败，请稍后再试。');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (entry: PersonalEntryRow) => {
    if (deletingId) return;
    setDeletingId(entry.entryId);
    try {
      const next = await deletePersonalKb(entry.entryId);
      setItems(next);
      onToast(`已删除「${entry.title}」`);
    } catch (err) {
      onToast(err instanceof KbAdminApiError ? err.message : '删除失败，请稍后再试。');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <section className="space-y-3 rounded-2xl border border-[rgba(28,43,37,0.09)] bg-[#FBF8F2] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-1.5 text-[15px] font-bold text-[#1C2B25]">
            <BookOpen className="h-4 w-4 text-[#2B6E57]" aria-hidden="true" />
            我的知识库
          </h2>
          <p className="mt-0.5 text-[12.5px] leading-5 text-[#53635C]">
            这里记的是您自己的小妙招、儿歌和沟通话术，只有您的账号能看、能检索；不会给别的老师看到。
          </p>
        </div>
        {!adding && (
          <button
            type="button"
            onClick={() => {
              setAdding(true);
              setFormError(null);
            }}
            className="inline-flex min-h-[36px] items-center gap-1 rounded-xl bg-[#2B6E57] px-3 text-[13px] font-semibold text-white hover:bg-[#215744]"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            记一条
          </button>
        )}
      </div>

      {adding && (
        <form onSubmit={handleAdd} className="space-y-2.5 rounded-xl border border-[rgba(28,43,37,0.10)] bg-white p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-[13.5px] font-semibold text-[#1C2B25]">记一条新内容</span>
            <button
              type="button"
              aria-label="收起"
              onClick={() => setAdding(false)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#53635C] hover:bg-[#F2EDE2]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <label className="block">
            <span className="mb-1 block text-[12.5px] text-[#53635C]">标题（1–60 字）</span>
            <input
              type="text"
              value={title}
              maxLength={60}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="比如：午睡不肯入睡时的小儿歌"
              className="min-h-[40px] w-full rounded-xl border border-[rgba(28,43,37,0.14)] bg-white px-3 text-[13.5px] text-[#1C2B25] focus:border-[#2B6E57] focus:outline-none"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[12.5px] text-[#53635C]">内容（10–5000 字；手机号、身份证号会自动打码）</span>
            <textarea
              value={content}
              rows={4}
              onChange={(e) => setContent(e.target.value)}
              placeholder="把您平时的做法写下来，下次遇到类似情况就能用上。"
              className="w-full rounded-xl border border-[rgba(28,43,37,0.14)] bg-white px-3 py-2 text-[13.5px] leading-6 text-[#1C2B25] focus:border-[#2B6E57] focus:outline-none"
            />
          </label>
          {formError && <p className="text-[12.5px] text-[#C96432]">{formError}</p>}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setAdding(false)}
              className="min-h-[36px] rounded-xl px-3 text-[13px] font-medium text-[#53635C] hover:bg-[#F2EDE2]"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-[#2B6E57] px-4 text-[13px] font-semibold text-white hover:bg-[#215744] disabled:opacity-60"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              保存到我的知识库
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="flex items-center gap-2 py-2 text-[13px] text-[#53635C]" role="status">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          正在读取我的知识库…
        </div>
      ) : loadError ? (
        <div className="flex items-center justify-between gap-2 rounded-xl bg-[#FCF0E8] p-3 text-[13px] text-[#1C2B25]">
          <span>{loadError}</span>
          <button type="button" onClick={() => void refresh()} className="shrink-0 rounded-lg px-2 py-1 text-[12.5px] font-semibold text-[#2B6E57] hover:bg-white">
            重试
          </button>
        </div>
      ) : items.length === 0 ? (
        <p className="rounded-xl border border-dashed border-[rgba(28,43,37,0.16)] p-4 text-center text-[13px] text-[#72827B]">
          还没有记录。点右上角「记一条」，把您带班时用得上的做法存进来。
        </p>
      ) : (
        <ul className="divide-y divide-[rgba(28,43,37,0.08)] rounded-xl border border-[rgba(28,43,37,0.10)] bg-white">
          {items.map((entry) => (
            <li key={entry.entryId} className="flex items-start justify-between gap-3 px-3.5 py-2.5">
              <div className="min-w-0">
                <p className="truncate text-[13.5px] font-semibold text-[#1C2B25]">
                  {entry.title}
                  {entry.sensitive && <span className="ml-1.5 rounded bg-[#FCF0E8] px-1.5 py-0.5 text-[11px] font-normal text-[#C96432]">含敏感词，默认不参与检索</span>}
                </p>
                <p className="mt-0.5 text-[12.5px] leading-5 text-[#53635C]">{entry.snippet}</p>
              </div>
              <button
                type="button"
                aria-label={`删除：${entry.title}`}
                disabled={deletingId === entry.entryId}
                onClick={() => void handleDelete(entry)}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#72827B] hover:bg-[#FCF0E8] hover:text-[#C96432] disabled:opacity-50"
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};