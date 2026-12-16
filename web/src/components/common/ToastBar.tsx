import React, { useEffect } from 'react';
import { CheckCircle2, Info, RotateCcw, X } from 'lucide-react';

export interface ToastItem {
  id: string;
  message: string;
  tone?: 'success' | 'info' | 'warn';
  undoLabel?: string;
  onUndo?: () => void;
}

interface ToastBarProps {
  toast: ToastItem | null;
  onDismiss: () => void;
}

export const ToastBar: React.FC<ToastBarProps> = ({ toast, onDismiss }) => {
  useEffect(() => {
    if (!toast) return;
    const ms = toast.onUndo ? 5500 : 2800;
    const timer = setTimeout(onDismiss, ms);
    return () => clearTimeout(timer);
  }, [toast, onDismiss]);

  if (!toast) return null;

  const isWarn = toast.tone === 'warn';
  const Icon = isWarn ? Info : CheckCircle2;

  return (
    <div
      role="status"
      aria-live="polite"
      className="no-print pointer-events-none fixed top-16 right-4 sm:right-6 z-50 flex justify-end"
    >
      <div className="pointer-events-auto flex max-w-[92vw] items-center gap-2.5 rounded-xl border border-[rgba(28,43,37,0.14)] bg-[#1C2B25] px-4 py-2.5 text-[13.5px] font-medium text-[#FBF8F2] shadow-lg animate-gentle-up">
        <Icon
          className={`h-4 w-4 shrink-0 ${isWarn ? 'text-[#F3B18A]' : 'text-[#7DD3B0]'}`}
          aria-hidden="true"
        />
        <span>{toast.message}</span>
        {toast.onUndo && (
          <button
            type="button"
            onClick={() => {
              toast.onUndo?.();
              onDismiss();
            }}
            className="inline-flex items-center gap-1 rounded-lg bg-white/15 px-2.5 py-1 text-[12.5px] font-semibold text-white hover:bg-white/25"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            {toast.undoLabel ?? '撤销'}
          </button>
        )}
        <button
          type="button"
          onClick={onDismiss}
          aria-label="关闭提示"
          className="ml-1 inline-flex h-6 w-6 items-center justify-center rounded-md text-[#B8C4BE] hover:bg-white/10 hover:text-white"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};
