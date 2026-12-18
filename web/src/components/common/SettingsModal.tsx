import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  CheckCircle2,
  DatabaseBackup,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  LogOut,
  QrCode,
  Settings,
  Upload,
  UserRound,
  X,
  XCircle
} from 'lucide-react';
import type { LLMConfig } from '@shared/types';
import type { AuthUser } from '../../lib/authClient';
import { buildWorkspaceBackup, type WorkspaceBackupPayload } from '../../lib/storage';
import { downloadTextFile } from '../../lib/exporters';
import { BrandMark } from './BrandMark';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  role: 'teacher' | 'developer';
  user: AuthUser;
  config: LLMConfig;
  onSave: (next: LLMConfig) => void;
  hasServerKey: boolean;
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
  config,
  onSave,
  hasServerKey,
  onRestoreBackup,
  onChangePassword,
  onLogout,
  onToast
}) => {
  const isDev = role === 'developer';
  const dialogRef = useRef<HTMLDialogElement>(null);
  const backupFileRef = useRef<HTMLInputElement>(null);
  const pressedOutsideRef = useRef(false);

  const [draft, setDraft] = useState<LLMConfig>(config);
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [qrUrlInput, setQrUrlInput] = useState<string>(() =>
    typeof window !== 'undefined' ? window.location.href : 'https://tongrong-zhiping.pages.dev'
  );
  const [qrDataUrl, setQrDataUrl] = useState<string>('');

  useEffect(() => {
    setDraft(config);
    setTestResult(null);
  }, [config, open]);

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

  useEffect(() => {
    if (!isDev || !open || !qrUrlInput.trim()) return;
    QRCode.toDataURL(qrUrlInput.trim(), {
      width: 240,
      margin: 2,
      color: { dark: '#1C2B25', light: '#FFFFFF' }
    })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(''));
  }, [isDev, open, qrUrlInput]);

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const resp = await fetch('/api/test-llm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft)
      });
      const data = (await resp.json()) as { ok: boolean; message: string };
      setTestResult(data);
    } catch {
      setTestResult({
        ok: false,
        message: '本地服务未响应，请确认后端已启动或稍后重试。'
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    onSave(draft);
    onClose();
  };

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

  const downloadBrandedQr = async () => {
    if (!qrDataUrl) return;
    const card = document.createElement('canvas');
    card.width = 480;
    card.height = 580;
    const ctx = card.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#FBF8F2';
    ctx.fillRect(0, 0, card.width, card.height);

    ctx.fillStyle = '#FFFFFF';
    ctx.strokeStyle = 'rgba(28, 43, 37, 0.1)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(28, 28, 424, 524, 24);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#1C2B25';
    ctx.font = 'bold 26px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('童融智评', 240, 86);

    ctx.fillStyle = '#53635C';
    ctx.font = '14px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('海南乡村普惠幼儿园融合教育伙伴', 240, 116);

    const img = new Image();
    img.src = qrDataUrl;
    await new Promise((res) => {
      img.onload = res;
    });
    ctx.drawImage(img, 100, 148, 280, 280);

    ctx.fillStyle = '#2B6E57';
    ctx.font = 'bold 14px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('微信扫码体验 · 观幼儿 / 调教案 / 做教具', 240, 474);

    ctx.fillStyle = '#72827B';
    ctx.font = '12px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('琼台师范学院 · 学前与信息跨学科创新团队', 240, 506);

    const a = document.createElement('a');
    a.href = card.toDataURL('image/png');
    a.download = '童融智评-作品体验二维码名片.png';
    a.click();
    onToast('已下载品牌体验二维码名片 PNG');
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

  const title = isDev ? '系统设置、数据备份与作品二维码' : '设置';
  const subtitle = isDev
    ? '云端在线推理 · 所有观察、教案与玩教具都由在线大模型生成'
    : '账号、数据导出与退出登录';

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
        <form onSubmit={handleSave} className="max-h-[82dvh] overflow-y-auto p-6 space-y-5">
          <div className="grid grid-cols-1 gap-5 md:grid-cols-12">
            <section className="space-y-4 rounded-2xl border border-[rgba(28,43,37,0.09)] bg-[#FBF8F2] p-4 md:col-span-7">
              <div className="flex items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-[15px] font-bold text-[#1C2B25]">
                  <Settings className="h-4 w-4 text-[#2B6E57]" aria-hidden="true" />
                  教研推理引擎
                </h2>
                {hasServerKey && (
                  <span className="rounded-lg bg-[#E5F2EC] px-2.5 py-1 text-[12.5px] font-semibold text-[#2B6E57]">
                    服务端已自动连通
                  </span>
                )}
              </div>

              <div className="rounded-xl border border-[#2B6E57]/25 bg-[#E5F2EC] p-3.5">
                <div className="text-[14px] font-bold text-[#1C2B25]">云端在线推理</div>
                <p className="mt-0.5 text-[12.5px] leading-5 text-[#3F5C51]">
                  观察评估、教案优化和 3D 玩教具都由在线大模型实时生成，不再提供模板兜底。请确保上方接口地址、模型名称与 API 密钥可用。
                </p>
              </div>

              <div className="space-y-3">
                <div>
                  <label htmlFor="cfg-baseurl" className="mb-1 block text-[13px] font-semibold text-[#53635C]">
                    API 接口地址（Base URL）
                  </label>
                  <input
                    id="cfg-baseurl"
                    type="url"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={draft.baseUrl}
                    onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
                    className="min-h-[40px] w-full rounded-xl border border-[rgba(28,43,37,0.12)] bg-white px-3 text-[13.5px]"
                  />
                </div>
                <div>
                  <label htmlFor="cfg-model" className="mb-1 block text-[13px] font-semibold text-[#53635C]">
                    模型名称
                  </label>
                  <input
                    id="cfg-model"
                    type="text"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={draft.model}
                    onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                    className="min-h-[40px] w-full rounded-xl border border-[rgba(28,43,37,0.12)] bg-white px-3 text-[13.5px]"
                  />
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="cfg-bed" className="mb-1 block text-[13px] font-semibold text-[#53635C]">
                      3D 打印机尺寸上限 (mm)
                    </label>
                    <input
                      id="cfg-bed"
                      type="number"
                      min={120}
                      max={350}
                      value={draft.printerBedMm}
                      onChange={(e) => setDraft({ ...draft, printerBedMm: Number(e.target.value) || 200 })}
                      className="tabular-nums min-h-[40px] w-full rounded-xl border border-[rgba(28,43,37,0.12)] bg-white px-3 text-[13.5px]"
                    />
                  </div>
                  <div>
                    <label htmlFor="cfg-key" className="mb-1 block text-[13px] font-semibold text-[#53635C]">
                      API 密钥（留空用服务端）
                    </label>
                    <div className="relative flex items-center">
                      <input
                        id="cfg-key"
                        type={showKey ? 'text' : 'password'}
                        autoComplete="off"
                        value={draft.apiKey}
                        onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
                        placeholder={hasServerKey ? '服务端已就绪' : '输入 API Key'}
                        className="min-h-[40px] w-full rounded-xl border border-[rgba(28,43,37,0.12)] bg-white pl-3 pr-10 text-[13.5px]"
                      />
                      <button
                        type="button"
                        aria-pressed={showKey}
                        aria-label={showKey ? '隐藏 API 密钥' : '显示 API 密钥'}
                        onClick={() => setShowKey((v) => !v)}
                        className="absolute right-1.5 inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#53635C] hover:bg-[#F2EDE2]"
                      >
                        {showKey ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={handleTest}
                  disabled={testing}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-[rgba(28,43,37,0.16)] bg-white px-4 text-[13.5px] font-semibold text-[#1C2B25] hover:border-[#2B6E57]"
                >
                  {testing && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                  测试连通性
                </button>
                {testResult && (
                  <span
                    role="status"
                    className={`inline-flex items-center gap-1.5 text-[13px] font-semibold ${
                      testResult.ok ? 'text-[#2B6E57]' : 'text-[#B91C1C]'
                    }`}
                  >
                    {testResult.ok ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <XCircle className="h-4 w-4 shrink-0" />}
                    {testResult.message}
                  </span>
                )}
              </div>
            </section>

            <section className="flex flex-col justify-between rounded-2xl border border-[rgba(28,43,37,0.09)] bg-[#F5F1E7] p-4 md:col-span-5">
              <div>
                <h2 className="flex items-center gap-1.5 text-[15px] font-bold text-[#1C2B25]">
                  <QrCode className="h-4 w-4 text-[#2B6E57]" aria-hidden="true" />
                  作品体验二维码名片
                </h2>
                <p className="mt-1 text-[13px] text-[#53635C]">可下载高清名片直接贴入申报表</p>

                <div className="mt-3 flex justify-center rounded-2xl border border-[rgba(28,43,37,0.08)] bg-white p-3">
                  {qrDataUrl && (
                    <img
                      src={qrDataUrl}
                      alt="童融智评体验二维码"
                      className="h-36 w-36 rounded-lg"
                    />
                  )}
                </div>

                <label htmlFor="cfg-qrurl" className="mt-3 mb-1 block text-[13px] font-semibold text-[#53635C]">
                  二维码指向网址
                </label>
                <input
                  id="cfg-qrurl"
                  type="url"
                  value={qrUrlInput}
                  onChange={(e) => setQrUrlInput(e.target.value)}
                  className="min-h-[38px] w-full rounded-xl border border-[rgba(28,43,37,0.12)] bg-white px-3 text-[13px]"
                />
              </div>

              <button
                type="button"
                onClick={() => void downloadBrandedQr()}
                className="mt-4 inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl bg-[#1C2B25] px-4 text-[13.5px] font-semibold text-white hover:bg-[#2A4037]"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                下载品牌二维码名片 PNG
              </button>
            </section>
          </div>

          {accountCard}
          {dataSection}

          <div className="flex justify-end gap-3 border-t border-[rgba(28,43,37,0.08)] pt-4">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[42px] rounded-xl px-5 text-[14px] font-semibold text-[#53635C] hover:bg-[#F2EDE2]"
            >
              取消
            </button>
            <button
              type="submit"
              className="min-h-[42px] rounded-xl bg-[#2B6E57] px-6 text-[14px] font-semibold text-white hover:bg-[#215744]"
            >
              保存配置
            </button>
          </div>
        </form>
      ) : (
        <div className="max-h-[82dvh] space-y-5 overflow-y-auto p-6">
          {accountCard}
          {dataSection}
          <p className="text-xs leading-5 text-[#72827B]">
            您的记录保存在这台童融智评服务器上，只有您登录的账号能查看自己的记录。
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