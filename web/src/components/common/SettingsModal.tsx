import React, { useEffect, useRef } from 'react';
import {
  DatabaseBackup,
  Download,
  KeyRound,
  LogOut,
  ShieldCheck,
  Upload,
  UserRound,
  X
} from 'lucide-react';
import type { AuthUser } from '../../lib/authClient';
import { buildWorkspaceBackup, type WorkspaceBackupPayload } from '../../lib/storage';
import { downloadTextFile } from '../../lib/exporters';
import { BrandMark } from './BrandMark';
import { PersonalKnowledgeSection } from './PersonalKnowledgeSection';
import { MemorySection } from './MemorySection';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  role: 'teacher' | 'developer';
  user: AuthUser;
  onRestoreBackup: (payload: WorkspaceBackupPayload) => void;
  onChangePassword: () => void;
  onLogout: () => void;
  onToast: (msg: string) => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  onClose,
  role,
  user,
  onRestoreBackup,
  onChangePassword,
  onLogout,
  onToast
}) => {
  const isDev = role === 'developer';
  const dialogRef = useRef<HTMLDialogElement>(null);
  const backupFileRef = useRef<HTMLInputElement>(null);
  const pressedOutsideRef = useRef(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Fallback light-dismiss when native closedby="any" is unsupported (per Modern Web Guidance)
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const outside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const onPointerDown = (e: PointerEvent) => {
      pressedOutsideRef.current = outside(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutsideRef.current && outside(e)) {
        dialog.close();
      }
      pressedOutsideRef.current = false;
    };
    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointerup', onPointerUp);
    };
  }, []);

  const handleExportBackup = () => {
    const payload = buildWorkspaceBackup();
    downloadTextFile(
      `童融智评-班务备份-${new Date().toISOString().slice(0, 10)}.json`,
      JSON.stringify(payload, null, 2),
      'application/json;charset=utf-8'
    );
    onToast('已导出您的数据备份 (.json)');
  };

  const handleImportBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as WorkspaceBackupPayload;
      if (!parsed || !Array.isArray(parsed.archives)) {
        onToast('备份文件格式不匹配');
        return;
      }
      onRestoreBackup(parsed);
    } catch {
      onToast('备份文件解析失败，请确认是本工具导出的 .json 备份');
    }
  };

  const accountCard = (
    <section className="rounded-2xl border border-[rgba(28,43,37,0.09)] bg-[#FBF8F2] p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#E5F2EC] text-[#2B6E57]">
            <UserRound className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate text-[15px] font-bold text-[#1C2B25]">{user.displayName}</span>
              <span className="rounded-md bg-[#E7E1D5] px-1.5 py-0.5 text-[11px] font-semibold text-[#53635C]">
                {isDev ? '开发者' : '老师'}
              </span>
            </div>
            <div className="truncate text-[13px] text-[#53635C]">登录账号：{user.username}</div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onChangePassword}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-[rgba(28,43,37,0.14)] bg-white px-3.5 text-[13px] font-semibold text-[#1C2B25] hover:bg-[#F5F1E7]"
          >
            <KeyRound className="h-4 w-4 text-[#2B6E57]" aria-hidden="true" />
            修改密码
          </button>
          <button
            type="button"
            onClick={onLogout}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-[#C96432]/30 bg-white px-3.5 text-[13px] font-semibold text-[#A34A1F] hover:bg-[#FCF0E8]"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            退出登录
          </button>
        </div>
      </div>
    </section>
  );

  const title = isDev ? '系统设置与数据备份' : '设置';
  const subtitle = isDev
    ? '云端在线推理 · 所有观察、教案与玩教具都由在线大模型生成'
    : '账号、我的知识库、系统记得什么、数据导出与退出登录';

  const dataSection = (
    <section className="rounded-2xl border border-[rgba(28,43,37,0.09)] bg-[#FBF8F2] p-4 flex flex-wrap items-center justify-between gap-3">
      <div className="space-y-0.5">
        <h2 className="flex items-center gap-1.5 text-[14.5px] font-bold text-[#1C2B25]">
          <DatabaseBackup className="h-4 w-4 text-[#367699]" aria-hidden="true" />
          {isDev ? '本机班务数据备份与换机恢复' : '导出我的数据'}
        </h2>
        <p className="text-[13px] text-[#53635C]">
          {isDev
            ? '导出的 JSON 文件包含成长追踪档案、班级收藏方案与园本知识库，换电脑或重装浏览器也不丢记录'
            : '把成长档案、收藏的班级方案导出成一个 JSON 文件保存，换电脑或留档时使用'}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <input
          ref={backupFileRef}
          type="file"
          accept=".json"
          className="hidden"
          onChange={handleImportBackup}
        />
        <button
          type="button"
          onClick={handleExportBackup}
          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[rgba(28,43,37,0.14)] bg-white px-3.5 text-[13px] font-semibold text-[#1C2B25] hover:bg-[#F5F1E7]"
        >
          <Download className="h-3.5 w-3.5 text-[#2B6E57]" aria-hidden="true" />
          {isDev ? '导出数据备份' : '导出我的数据'}
        </button>
        {isDev && (
          <button
            type="button"
            onClick={() => backupFileRef.current?.click()}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[rgba(28,43,37,0.14)] bg-white px-3.5 text-[13px] font-semibold text-[#1C2B25] hover:bg-[#F5F1E7]"
          >
            <Upload className="h-3.5 w-3.5 text-[#367699]" aria-hidden="true" />
            导入恢复
          </button>
        )}
      </div>
    </section>
  );

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      onClose={onClose}
      aria-labelledby="settings-modal-title"
      className="m-auto w-[min(95vw,820px)] rounded-2xl border border-[rgba(28,43,37,0.12)] bg-white p-0 text-[#1C2B25] shadow-2xl backdrop:bg-[#1C2B25]/45"
    >
      <div className="flex items-center justify-between border-b border-[rgba(28,43,37,0.08)] px-6 py-4">
        <div className="flex items-center gap-3">
          <BrandMark className="h-9 w-9" />
          <div>
            <h1 id="settings-modal-title" className="font-editorial text-lg font-bold">
              {title}
            </h1>
            <p className="text-[13px] text-[#53635C]">{subtitle}</p>
          </div>
        </div>
        <button
          type="button"
          aria-label="关闭设置弹窗"
          onClick={onClose}
          className="flex h-10 w-10 items-center justify-center rounded-xl text-[#53635C] hover:bg-[#F2EDE2]"
        >
          <X className="h-5 w-5" aria-hidden="true" />
        </button>
      </div>

      {isDev ? (
        <div className="max-h-[82dvh] overflow-y-auto p-6 space-y-5">
          <section className="space-y-3 rounded-2xl border border-[rgba(28,43,37,0.09)] bg-[#FBF8F2] p-4">
            <h2 className="flex items-center gap-2 text-[15px] font-bold text-[#1C2B25]">
              <ShieldCheck className="h-4 w-4 text-[#2B6E57]" aria-hidden="true" />
              模型配置
            </h2>
            <p className="text-[13px] leading-6 text-[#53635C]">
              接口地址、模型名称、思考强度等配置已统一收归服务端管理，不再保存在浏览器里。
              请到左侧「开发者后台 → 模型配置」查看、测试连通性或修改；保存后新请求立即生效，正在运行的计划继续用开始时的旧配置。
            </p>
            <p className="text-[12.5px] leading-5 text-[#72827B]">
              API Key 可在开发者后台填写，只提交给开发者接口并由服务端使用 AES-256-GCM 加密保存，页面不回显。密钥来源优先级：后台加密密钥 &gt; 服务端环境变量 &gt; 未配置；SESSION_SECRET 丢失或变更会导致已保存的密钥无法解密，需要重新填写。教师端不需要、也无法看到或修改模型配置。
            </p>
          </section>

          {accountCard}
          {dataSection}

          <div className="flex justify-end border-t border-[rgba(28,43,37,0.08)] pt-4">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[42px] rounded-xl bg-[#2B6E57] px-6 text-[14px] font-semibold text-white hover:bg-[#215744]"
            >
              关闭
            </button>
          </div>
        </div>
      ) : (
        <div className="max-h-[82dvh] space-y-5 overflow-y-auto p-6">
          {accountCard}
          <PersonalKnowledgeSection onToast={onToast} />
          <MemorySection onToast={onToast} active={open} />
          {dataSection}
          <p className="text-xs leading-5 text-[#72827B]">
            您的记录保存在童融智评云端服务器上，按账号分开存放，只有您登录的账号能查看自己的记录；换一台设备登录也能继续用。
          </p>
          <div className="flex justify-end border-t border-[rgba(28,43,37,0.08)] pt-4">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[42px] rounded-xl bg-[#2B6E57] px-6 text-[14px] font-semibold text-white hover:bg-[#215744]"
            >
              关闭
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
};