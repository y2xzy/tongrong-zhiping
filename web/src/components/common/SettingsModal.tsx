import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { CheckCircle2, Download, Loader2, QrCode, Settings, X, XCircle } from 'lucide-react';
import type { LLMConfig } from '@shared/types';
import { BrandMark } from './BrandMark';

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
    QRCode.toDataURL(qrUrlInput.trim(), {
      width: 240,
      margin: 2,
      color: { dark: '#182220', light: '#FFFFFF' }
    })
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
        message: '本地服务未响应，当前可直接使用离线模式稳定运行。'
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

  const downloadBrandedQr = async () => {
    if (!qrDataUrl) return;
    const card = document.createElement('canvas');
    card.width = 480;
    card.height = 580;
    const ctx = card.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#FAF9F6';
    ctx.fillRect(0, 0, card.width, card.height);

    ctx.fillStyle = '#FFFFFF';
    ctx.strokeStyle = 'rgba(24, 34, 32, 0.1)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(28, 28, 424, 524, 24);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#182220';
    ctx.font = 'bold 26px "Source Han Serif SC", "Songti SC", serif';
    ctx.textAlign = 'center';
    ctx.fillText('童融智评', 240, 86);

    ctx.fillStyle = '#52605D';
    ctx.font = '14px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('乡村普惠幼儿园融合教育 AI 智能体', 240, 116);

    const img = new Image();
    img.src = qrDataUrl;
    await new Promise((res) => {
      img.onload = res;
    });
    ctx.drawImage(img, 100, 148, 280, 280);

    ctx.fillStyle = '#1E5641';
    ctx.font = 'bold 14px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('微信扫码体验 · 改教案 / 看孩子 / 做教具', 240, 474);

    ctx.fillStyle = '#6E7A77';
    ctx.font = '12px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('琼台师范学院 · 学前与信息跨学科创新团队', 240, 506);

    const a = document.createElement('a');
    a.href = card.toDataURL('image/png');
    a.download = '童融智评-作品体验二维码名片.png';
    a.click();
  };

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      aria-labelledby="settings-modal-title"
      className="m-auto w-[min(95vw,780px)] rounded-3xl border border-[rgba(24,34,32,0.1)] bg-white p-0 text-[#182220] shadow-2xl backdrop:bg-[#182220]/45"
    >
      <div className="flex items-center justify-between border-b border-[rgba(24,34,32,0.08)] px-6 py-4">
        <div className="flex items-center gap-3">
          <BrandMark className="h-9 w-9" />
          <div>
            <h2 id="settings-modal-title" className="font-editorial text-lg font-bold">
              大模型引擎配置与作品二维码
            </h2>
            <p className="text-[13px] text-[#52605D]">支持本地网关大模型实时推理或断网离线模式</p>
          </div>
        </div>
        <button
          type="button"
          aria-label="关闭设置弹窗"
          onClick={onClose}
          className="flex h-10 w-10 items-center justify-center rounded-full text-[#52605D] hover:bg-[#F3F1EC]"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <form onSubmit={handleSave} className="max-h-[82vh] overflow-y-auto p-6 space-y-5">
        <div className="grid grid-cols-1 gap-5 md:grid-cols-12">
          <section className="space-y-4 rounded-2xl border border-[rgba(24,34,32,0.08)] bg-[#FAF9F6] p-4 md:col-span-7">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 text-[15px] font-bold text-[#182220]">
                <Settings className="h-4 w-4 text-[#1E5641]" aria-hidden="true" />
                智能体推理引擎
              </h3>
              {hasServerKey && (
                <span className="rounded-full bg-[#E9F3EE] px-3 py-1 text-[12.5px] font-semibold text-[#1E5641]">
                  服务端已自动连通
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                aria-pressed={draft.mode === 'live'}
                onClick={() => setDraft({ ...draft, mode: 'live' })}
                className={`min-h-[48px] rounded-xl border p-3 text-left transition-all ${
                  draft.mode === 'live'
                    ? 'border-[#1E5641] bg-[#1E5641] text-white'
                    : 'border-[rgba(24,34,32,0.1)] bg-white text-[#182220]'
                }`}
              >
                <div className="text-[14px] font-bold">在线大模型模式</div>
                <div className="mt-0.5 text-[12.5px] opacity-85">真实多轮对话与推理</div>
              </button>
              <button
                type="button"
                aria-pressed={draft.mode === 'offline'}
                onClick={() => setDraft({ ...draft, mode: 'offline' })}
                className={`min-h-[48px] rounded-xl border p-3 text-left transition-all ${
                  draft.mode === 'offline'
                    ? 'border-[#182220] bg-[#182220] text-white'
                    : 'border-[rgba(24,34,32,0.1)] bg-white text-[#182220]'
                }`}
              >
                <div className="text-[14px] font-bold">园本离线兜底模式</div>
                <div className="mt-0.5 text-[12.5px] opacity-85">乡村断网可用 · 秒响应</div>
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label htmlFor="cfg-baseurl" className="mb-1 block text-[13px] font-semibold text-[#52605D]">
                  API 接口地址（Base URL）
                </label>
                <input
                  id="cfg-baseurl"
                  type="url"
                  value={draft.baseUrl}
                  onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
                  className="min-h-[40px] w-full rounded-xl border border-[rgba(24,34,32,0.12)] bg-white px-3 text-[13.5px]"
                />
              </div>
              <div>
                <label htmlFor="cfg-model" className="mb-1 block text-[13px] font-semibold text-[#52605D]">
                  模型名称
                </label>
                <input
                  id="cfg-model"
                  type="text"
                  value={draft.model}
                  onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                  className="min-h-[40px] w-full rounded-xl border border-[rgba(24,34,32,0.12)] bg-white px-3 text-[13.5px]"
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="cfg-bed" className="mb-1 block text-[13px] font-semibold text-[#52605D]">
                    3D 打印机尺寸上限 (mm)
                  </label>
                  <input
                    id="cfg-bed"
                    type="number"
                    min={120}
                    max={350}
                    value={draft.printerBedMm}
                    onChange={(e) => setDraft({ ...draft, printerBedMm: Number(e.target.value) || 200 })}
                    className="tabular-nums min-h-[40px] w-full rounded-xl border border-[rgba(24,34,32,0.12)] bg-white px-3 text-[13.5px]"
                  />
                </div>
                <div>
                  <label htmlFor="cfg-key" className="mb-1 block text-[13px] font-semibold text-[#52605D]">
                    API 密钥（留空用服务端）
                  </label>
                  <input
                    id="cfg-key"
                    type="password"
                    value={draft.apiKey}
                    onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
                    placeholder={hasServerKey ? '服务端已就绪' : '输入 API Key'}
                    className="min-h-[40px] w-full rounded-xl border border-[rgba(24,34,32,0.12)] bg-white px-3 text-[13.5px]"
                  />
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={handleTest}
                disabled={testing}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-full border border-[rgba(24,34,32,0.18)] bg-white px-4 text-[13.5px] font-semibold text-[#182220] hover:border-[#1E5641]"
              >
                {testing && <Loader2 className="h-4 w-4 animate-spin" />}
                测试连通性
              </button>
              {testResult && (
                <span
                  className={`inline-flex items-center gap-1.5 text-[13px] font-semibold ${
                    testResult.ok ? 'text-[#1E5641]' : 'text-[#B91C1C]'
                  }`}
                >
                  {testResult.ok ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <XCircle className="h-4 w-4 shrink-0" />}
                  {testResult.message}
                </span>
              )}
            </div>
          </section>

          <section className="flex flex-col justify-between rounded-2xl border border-[rgba(24,34,32,0.08)] bg-[#F3F1EC] p-4 md:col-span-5">
            <div>
              <h3 className="flex items-center gap-1.5 text-[15px] font-bold text-[#182220]">
                <QrCode className="h-4 w-4 text-[#1E5641]" aria-hidden="true" />
                作品体验二维码名片
              </h3>
              <p className="mt-1 text-[13px] text-[#52605D]">可下载高清名片直接贴入申报表</p>

              <div className="mt-3 flex justify-center rounded-2xl border border-[rgba(24,34,32,0.08)] bg-white p-3">
                {qrDataUrl && (
                  <img
                    src={qrDataUrl}
                    alt="童融智评体验二维码"
                    className="h-36 w-36 rounded-lg"
                  />
                )}
              </div>

              <label htmlFor="cfg-qrurl" className="mt-3 mb-1 block text-[13px] font-semibold text-[#52605D]">
                二维码指向网址
              </label>
              <input
                id="cfg-qrurl"
                type="url"
                value={qrUrlInput}
                onChange={(e) => setQrUrlInput(e.target.value)}
                className="min-h-[38px] w-full rounded-xl border border-[rgba(24,34,32,0.12)] bg-white px-3 text-[13px]"
              />
            </div>

            <button
              type="button"
              onClick={() => void downloadBrandedQr()}
              className="mt-4 inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl bg-[#182220] px-4 text-[13.5px] font-semibold text-white hover:bg-[#2B3B38]"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              下载品牌二维码名片 PNG
            </button>
          </section>
        </div>

        <div className="flex justify-end gap-3 border-t border-[rgba(24,34,32,0.08)] pt-4">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[42px] rounded-xl px-5 text-[14px] font-semibold text-[#52605D] hover:bg-[#F3F1EC]"
          >
            取消
          </button>
          <button
            type="submit"
            className="min-h-[42px] rounded-xl bg-[#1E5641] px-6 text-[14px] font-semibold text-white hover:bg-[#174433]"
          >
            保存配置
          </button>
        </div>
      </form>
    </dialog>
  );
};
