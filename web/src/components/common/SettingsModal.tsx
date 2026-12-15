import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { CheckCircle2, Download, Loader2, QrCode, Settings, X, XCircle } from 'lucide-react';
import type { LLMConfig } from '@shared/types';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  config: LLMConfig;
  onSave: (next: LLMConfig) => void;
  hasServerKey: boolean;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  onClose,
  config,
  onSave,
  hasServerKey
}) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<LLMConfig>(config);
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

  useEffect(() => {
    if (!open || !qrUrlInput.trim()) return;
    QRCode.toDataURL(qrUrlInput.trim(), { width: 220, margin: 2 })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(''));
  }, [open, qrUrlInput]);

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
        message: '本地代理未响应（纯静态托管时可直接使用“离线高仿真引擎”体验全流程）。'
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

  const downloadQr = () => {
    if (!qrDataUrl) return;
    const a = document.createElement('a');
    a.href = qrDataUrl;
    a.download = '童融智评-参赛作品体验二维码.png';
    a.click();
  };

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      aria-labelledby="settings-modal-title"
      className="m-auto w-[min(94vw,680px)] rounded-2xl border border-[#E7E2D8] bg-white p-0 text-[#1C252C] shadow-2xl backdrop:bg-slate-900/50"
    >
      <div className="flex items-center justify-between border-b border-[#E7E2D8] px-5 py-4">
        <div className="flex items-center gap-2">
          <Settings className="h-5 w-5 text-[#155E63]" aria-hidden="true" />
          <h2 id="settings-modal-title" className="text-base font-bold">
            大模型底座配置 & 参赛作品二维码生成
          </h2>
        </div>
        <button
          type="button"
          aria-label="关闭设置弹窗"
          onClick={onClose}
          className="flex h-9 w-9 items-center justify-center rounded-lg text-[#52606D] hover:bg-[#FAF8F4]"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <form onSubmit={handleSave} className="max-h-[80vh] space-y-5 overflow-y-auto p-5">
        <section className="space-y-3 rounded-xl border border-[#E7E2D8] bg-[#FAF8F4] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-[#1C252C]">1. 运行模式与 DeepSeek 接入</h3>
            {hasServerKey && (
              <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
                后端 .env 已托管密钥
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              aria-pressed={draft.mode === 'offline'}
              onClick={() => setDraft({ ...draft, mode: 'offline' })}
              className={`min-h-[44px] rounded-xl border px-3 py-2 text-left text-xs font-semibold ${
                draft.mode === 'offline'
                  ? 'border-[#155E63] bg-[#155E63] text-white'
                  : 'border-[#E7E2D8] bg-white text-[#1C252C]'
              }`}
            >
              <div>离线高仿真演示模式（零报错兜底）</div>
              <div className="mt-0.5 font-normal opacity-85">无需 Key · 断网可用 · 真执行 RAG 与 3D</div>
            </button>
            <button
              type="button"
              aria-pressed={draft.mode === 'live'}
              onClick={() => setDraft({ ...draft, mode: 'live' })}
              className={`min-h-[44px] rounded-xl border px-3 py-2 text-left text-xs font-semibold ${
                draft.mode === 'live'
                  ? 'border-[#155E63] bg-[#155E63] text-white'
                  : 'border-[#E7E2D8] bg-white text-[#1C252C]'
              }`}
            >
              <div>DeepSeek 在线大模型模式</div>
              <div className="mt-0.5 font-normal opacity-85">实时推理 · 支持修改提示词即时生效</div>
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-[#52606D]">
                API Base URL（兼容 DeepSeek/智谱/豆包）
              </label>
              <input
                type="url"
                value={draft.baseUrl}
                onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
                className="w-full rounded-lg border border-[#E7E2D8] bg-white px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[#52606D]">模型名称</label>
              <input
                type="text"
                value={draft.model}
                onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                className="w-full rounded-lg border border-[#E7E2D8] bg-white px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[#52606D]">
                API Key（可选，不填则用服务端 .env 或离线模式）
              </label>
              <input
                type="password"
                value={draft.apiKey}
                onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
                placeholder="sk-..."
                className="w-full rounded-lg border border-[#E7E2D8] bg-white px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[#52606D]">
                学院 3D 打印机平台尺寸上限 (mm)
              </label>
              <input
                type="number"
                min={120}
                max={350}
                value={draft.printerBedMm}
                onChange={(e) => setDraft({ ...draft, printerBedMm: Number(e.target.value) || 200 })}
                className="w-full rounded-lg border border-[#E7E2D8] bg-white px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={handleTest}
              disabled={testing}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#155E63] bg-white px-3 py-1.5 text-xs font-semibold text-[#155E63] hover:bg-[#155E63]/5"
            >
              {testing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              测试 API 连通性
            </button>
            {testResult && (
              <span
                className={`inline-flex items-center gap-1 text-xs font-semibold ${
                  testResult.ok ? 'text-emerald-700' : 'text-rose-700'
                }`}
              >
                {testResult.ok ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
                {testResult.message}
              </span>
            )}
          </div>
        </section>

        <section className="space-y-3 rounded-xl border border-[#E7E2D8] bg-white p-4">
          <div className="flex items-center gap-2">
            <QrCode className="h-4 w-4 text-[#155E63]" aria-hidden="true" />
            <h3 className="text-sm font-bold text-[#1C252C]">
              2. 琼台申报表附件作品二维码生成器（可直接下载贴表）
            </h3>
          </div>
          <div className="flex flex-col items-center gap-4 sm:flex-row">
            <div className="flex-1 space-y-2 w-full">
              <label className="block text-xs font-semibold text-[#52606D]">
                输入公网部署访问链接（默认当前网页地址）：
              </label>
              <input
                type="url"
                value={qrUrlInput}
                onChange={(e) => setQrUrlInput(e.target.value)}
                className="w-full rounded-lg border border-[#E7E2D8] px-3 py-2 text-sm"
              />
              <button
                type="button"
                onClick={downloadQr}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#155E63] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#0F494D]"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                下载二维码 PNG 图片
              </button>
            </div>
            {qrDataUrl && (
              <img
                src={qrDataUrl}
                alt="童融智评作品体验二维码"
                className="h-32 w-32 rounded-xl border border-[#E7E2D8] p-1"
              />
            )}
          </div>
        </section>

        <div className="flex justify-end gap-2 border-t border-[#E7E2D8] pt-3">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] rounded-xl border border-[#E7E2D8] px-4 py-2 text-sm font-semibold text-[#52606D]"
          >
            取消
          </button>
          <button
            type="submit"
            className="min-h-[44px] rounded-xl bg-[#155E63] px-5 py-2 text-sm font-semibold text-white hover:bg-[#0F494D]"
          >
            保存配置
          </button>
        </div>
      </form>
    </dialog>
  );
};
