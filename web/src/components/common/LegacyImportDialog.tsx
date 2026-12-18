import React, { useState } from 'react';
import { UploadCloud } from 'lucide-react';

interface LegacyImportDialogProps {
  open: boolean;
  counts: { sessions: number; archives: number; savedPlans: number; interactionLogs: number };
  importing: boolean;
  onImport: () => void;
  onSkip: () => void;
}

/**
 * 旧版本地数据一次性导入提示：只导入到当前登录账号；不勾选/点“暂不导入”时原数据保持不动，不删除。
 */
export const LegacyImportDialog: React.FC<LegacyImportDialogProps> = ({ open, counts, importing, onImport, onSkip }) => {
  const [checked, setChecked] = useState(true);
  if (!open) return null;
  const total = counts.sessions + counts.archives + counts.savedPlans + counts.interactionLogs;
  if (total <= 0) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#1C2B25]/45 p-4" role="presentation">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="legacy-import-title"
        className="w-[min(92vw,420px)] rounded-2xl bg-white p-5 text-[#1C2B25] shadow-2xl"
      >
        <div className="flex items-start gap-2.5">
          <UploadCloud className="mt-0.5 h-5 w-5 shrink-0 text-[#2B6E57]" aria-hidden="true" />
          <div>
            <h2 id="legacy-import-title" className="text-base font-bold">
              发现这台电脑上有以前保存的教研数据
            </h2>
            <p className="mt-1.5 text-sm leading-6 text-[#53635C]">
              现在数据按账号分开保存了。要不要把这些旧数据导入到当前账号？
            </p>
          </div>
        </div>

        <ul className="mt-3 space-y-1 rounded-xl bg-[#FBF8F2] p-3 text-sm text-[#1C2B25]">
          <li>教研记录：{counts.sessions} 条</li>
          <li>成长档案：{counts.archives} 条</li>
          <li>收藏的班级方案：{counts.savedPlans} 个</li>
          {counts.interactionLogs > 0 && <li>交互日志：{counts.interactionLogs} 条</li>}
        </ul>

        <label className="mt-3 flex items-start gap-2 text-[13px] leading-5 text-[#53635C]">
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => setChecked(e.target.checked)}
            className="mt-0.5 h-4 w-4 accent-[#2B6E57]"
          />
          <span>我确认这些是本人在本机保存的内容，只导入到我的账号（不会删除电脑上的旧数据）。</span>
        </label>

        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            disabled={importing}
            onClick={onSkip}
            className="min-h-[42px] rounded-xl px-4 text-sm font-semibold text-[#53635C] hover:bg-[#F2EDE2] disabled:opacity-60"
          >
            暂不导入
          </button>
          <button
            type="button"
            disabled={importing || !checked}
            onClick={onImport}
            className="min-h-[42px] rounded-xl bg-[#2B6E57] px-5 text-sm font-semibold text-white hover:bg-[#215744] disabled:opacity-60"
          >
            {importing ? '正在导入…' : '导入到我的账号'}
          </button>
        </div>
      </div>
    </div>
  );
};