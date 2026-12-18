import React, { useEffect, useState } from 'react';
import { Flag, Loader2, ShieldCheck, X } from 'lucide-react';
import {
  FeedbackApiError,
  previewFeedback,
  submitFeedback,
  type FeedbackPreview
} from '../../lib/feedbackClient';

interface FeedbackDialogProps {
  open: boolean;
  sessionId: string;
  messageId: string;
  onClose: () => void;
  onToast: (msg: string) => void;
}

const SCOPES: Array<{ value: 'message' | 'artifact' | 'session'; label: string; hint: string }> = [
  { value: 'message', label: '这条回复', hint: '只反馈当前这条助手回复' },
  { value: 'artifact', label: '当前画布成果', hint: '反馈右侧画布里的教案 / 观察 / 玩教具' },
  { value: 'session', label: '整个聊天窗口', hint: '反馈这次对话的整体体验' }
];

/** 教师反馈弹窗：三种范围 → 提交前脱敏预览 → 确认提交。 */
export const FeedbackDialog: React.FC<FeedbackDialogProps> = ({
  open,
  sessionId,
  messageId,
  onClose,
  onToast
}) => {
  const [scope, setScope] = useState<'message' | 'artifact' | 'session'>('message');
  const [rating, setRating] = useState<'up' | 'down' | null>(null);
  const [comment, setComment] = useState('');
  const [preview, setPreview] = useState<FeedbackPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setScope('message');
    setRating(null);
    setComment('');
    setPreview(null);
    setError(null);
  }, [open, sessionId, messageId]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoadingPreview(true);
    setPreviewError(null);
    setPreview(null);
    void previewFeedback({
      scope,
      sessionId,
      ...(scope === 'session' ? {} : { messageId })
    })
      .then((res) => {
        if (!cancelled) setPreview(res);
      })
      .catch((err) => {
        if (cancelled) return;
        setPreviewError(
          err instanceof FeedbackApiError && err.status === 404
            ? scope === 'artifact'
              ? '这条回复没有画布成果，请选择“这条回复”或“整个聊天窗口”。'
              : '找不到要反馈的内容，请重新打开这条对话后再试。'
            : err instanceof Error
              ? err.message
              : '预览生成失败，请稍后再试。'
        );
      })
      .finally(() => {
        if (!cancelled) setLoadingPreview(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, scope, sessionId, messageId]);

  if (!open) return null;

  const handleSubmit = async () => {
    if (submitting || loadingPreview || previewError || !preview) return;
    setSubmitting(true);
    setError(null);
    try {
      await submitFeedback({
        scope,
        sessionId,
        ...(scope === 'session' ? {} : { messageId }),
        rating,
        comment: comment.trim()
      });
      onToast('反馈已提交，谢谢您的帮忙');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交失败，请稍后再试。');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <dialog
      open
      aria-label="提交反馈"
      className="fixed inset-0 z-50 m-auto w-[min(92vw,560px)] rounded-2xl border border-[rgba(28,43,37,0.12)] bg-[#FBF8F2] p-0 text-[#1C2B25] shadow-xl backdrop:bg-black/35"
    >
      <div className="flex items-center justify-between border-b border-[rgba(28,43,37,0.08)] px-4 py-3">
        <h2 className="flex items-center gap-1.5 text-[15px] font-semibold">
          <Flag className="h-4 w-4 text-[#2B6E57]" aria-hidden="true" />
          反馈
        </h2>
        <button
          type="button"
          aria-label="关闭反馈"
          onClick={onClose}
          className="rounded-lg p-1.5 text-[#53635C] hover:bg-[#F5F1E7]"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      <div className="max-h-[75vh] space-y-3.5 overflow-y-auto px-4 py-4">
        <fieldset>
          <legend className="mb-1.5 text-[13px] font-medium text-[#53635C]">反馈哪部分？</legend>
          <div className="grid gap-2 sm:grid-cols-3">
            {SCOPES.map((s) => (
              <button
                key={s.value}
                type="button"
                onClick={() => setScope(s.value)}
                aria-pressed={scope === s.value}
                className={`rounded-xl border px-2.5 py-2 text-left text-[13px] ${
                  scope === s.value
                    ? 'border-[#2B6E57] bg-[#E5F2EC] font-semibold text-[#1C3A2F]'
                    : 'border-[rgba(28,43,37,0.12)] bg-white text-[#53635C] hover:border-[#2B6E57]/50'
                }`}
              >
                <span className="block">{s.label}</span>
                <span className="mt-0.5 block text-[11.5px] font-normal leading-snug text-[#72827B]">{s.hint}</span>
              </button>
            ))}
          </div>
        </fieldset>

        <div>
          <div className="mb-1.5 text-[13px] font-medium text-[#53635C]">这条回复对您有帮助吗？（可不选）</div>
          <div className="flex gap-2">
            {(['up', 'down'] as const).map((r) => (
              <button
                key={r}
                type="button"
                aria-pressed={rating === r}
                onClick={() => setRating(rating === r ? null : r)}
                className={`min-h-[34px] rounded-xl border px-3 text-[13px] font-medium ${
                  rating === r
                    ? 'border-[#2B6E57] bg-[#E5F2EC] text-[#1C3A2F]'
                    : 'border-[rgba(28,43,37,0.12)] bg-white text-[#53635C]'
                }`}
              >
                {r === 'up' ? '有帮助' : '不太对 / 不好用'}
              </button>
            ))}
          </div>
        </div>

        <label className="block">
          <span className="mb-1 block text-[13px] font-medium text-[#53635C]">想补充说明什么？（可不填）</span>
          <textarea
            value={comment}
            onChange={(e) => setComment(e.target.value.slice(0, 500))}
            rows={3}
            placeholder="例如：建议不够具体；孩子的情况没对上……"
            className="w-full rounded-xl border border-[rgba(28,43,37,0.14)] bg-white px-3 py-2 text-[14px] focus:border-[#2B6E57] focus:outline-none"
          />
        </label>

        <div className="rounded-xl border border-[rgba(28,43,37,0.10)] bg-white p-3">
          <div className="mb-1 flex items-center gap-1.5 text-[12.5px] font-semibold text-[#1C3A2F]">
            <ShieldCheck className="h-3.5 w-3.5 text-[#2B6E57]" aria-hidden="true" />
            提交前脱敏预览
          </div>
          {loadingPreview ? (
            <p className="flex items-center gap-1.5 text-[12.5px] text-[#53635C]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              正在生成预览…
            </p>
          ) : previewError ? (
            <p className="text-[12.5px] leading-relaxed text-[#A34A1F]">{previewError}</p>
          ) : preview ? (
            <>
              <p className="text-[12px] leading-relaxed text-[#53635C]">
                {preview.maskedCount > 0
                  ? `已自动隐藏 ${preview.maskedCount} 处个人信息（${preview.hitKinds.join('、')}），开发者只能看到下面这段脱敏内容。`
                  : '未发现手机号等个人信息，开发者只能看到下面这段脱敏内容。'}
              </p>
              <pre className="mt-1.5 max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-[#FBF8F2] p-2 text-[12px] leading-relaxed text-[#53635C]">
                {preview.maskedText}
              </pre>
            </>
          ) : null}
        </div>

        {error && (
          <p className="rounded-xl border border-[#C96432]/25 bg-[#FCF0E8] p-2.5 text-[13px] text-[#A34A1F]" role="alert">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="min-h-[38px] rounded-xl border border-[rgba(28,43,37,0.14)] bg-white px-4 text-[13.5px] font-semibold text-[#53635C]"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void handleSubmit()}
            disabled={submitting || loadingPreview || Boolean(previewError) || !preview}
            data-testid="feedback-submit"
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#2B6E57] px-4 text-[13.5px] font-semibold text-white hover:bg-[#215744] disabled:opacity-60"
          >
            {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
            确认提交
          </button>
        </div>
      </div>
    </dialog>
  );
};