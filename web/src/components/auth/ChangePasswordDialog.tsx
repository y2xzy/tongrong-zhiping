import React, { useEffect, useRef, useState } from 'react';
import { KeyRound, Loader2, X } from 'lucide-react';
import { ApiError, changePassword } from '../../lib/authClient';

interface ChangePasswordDialogProps {
  open: boolean;
  onClose: () => void;
  onSuccess?: () => void;
  onToast: (msg: string) => void;
}

export const ChangePasswordDialog: React.FC<ChangePasswordDialogProps> = ({ open, onClose, onSuccess, onToast }) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setOldPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setError(null);
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (!oldPassword) {
      setError('请输入原密码');
      return;
    }
    if (newPassword.length < 6) {
      setError('新密码至少 6 位');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('两次输入的新密码不一样');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await changePassword(oldPassword, newPassword);
      onToast('密码已修改');
      onSuccess?.();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '密码没有改成，请稍后再试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      aria-labelledby="change-password-title"
      className="m-auto w-[min(94vw,440px)] rounded-2xl border border-[rgba(28,43,37,0.12)] bg-white p-0 text-[#1C2B25] shadow-2xl backdrop:bg-[#1C2B25]/45"
    >
      <div className="flex items-center justify-between border-b border-[rgba(28,43,37,0.08)] px-5 py-4">
        <h2 id="change-password-title" className="flex items-center gap-2 text-base font-bold">
          <KeyRound className="h-4 w-4 text-[#2B6E57]" aria-hidden="true" />
          修改密码
        </h2>
        <button
          type="button"
          aria-label="关闭修改密码弹窗"
          onClick={onClose}
          className="flex h-9 w-9 items-center justify-center rounded-xl text-[#53635C] hover:bg-[#F2EDE2]"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4 p-5" noValidate>
        <div>
          <label htmlFor="pwd-old" className="mb-1 block text-sm font-semibold text-[#53635C]">
            原密码
          </label>
          <input
            id="pwd-old"
            type="password"
            autoComplete="current-password"
            value={oldPassword}
            onChange={(e) => setOldPassword(e.target.value)}
            className="min-h-[44px] w-full rounded-xl border border-[rgba(28,43,37,0.14)] bg-white px-3 text-[15px]"
          />
        </div>
        <div>
          <label htmlFor="pwd-new" className="mb-1 block text-sm font-semibold text-[#53635C]">
            新密码（至少 6 位）
          </label>
          <input
            id="pwd-new"
            type="password"
            autoComplete="new-password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className="min-h-[44px] w-full rounded-xl border border-[rgba(28,43,37,0.14)] bg-white px-3 text-[15px]"
          />
        </div>
        <div>
          <label htmlFor="pwd-confirm" className="mb-1 block text-sm font-semibold text-[#53635C]">
            再输入一次新密码
          </label>
          <input
            id="pwd-confirm"
            type="password"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            className="min-h-[44px] w-full rounded-xl border border-[rgba(28,43,37,0.14)] bg-white px-3 text-[15px]"
          />
        </div>

        {error && (
          <p role="alert" className="text-sm font-medium text-[#B91C1C]">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-3 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[42px] rounded-xl px-4 text-sm font-semibold text-[#53635C] hover:bg-[#F2EDE2]"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[#2B6E57] px-5 text-sm font-semibold text-white hover:bg-[#215744] disabled:opacity-70"
          >
            {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            确认修改
          </button>
        </div>
      </form>
    </dialog>
  );
};