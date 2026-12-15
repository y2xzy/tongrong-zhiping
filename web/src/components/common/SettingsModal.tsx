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
      color: { dark: '#1B2A29', light: '#FFFEFB' }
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
        message: '本地代理未响应，当前可使用内置离线循证引擎稳定运行。'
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

    ctx.fillStyle = '#F5F2EB';
    ctx.fillRect(0, 0, card.width, card.height);

    ctx.fillStyle = '#FFFEFB';
    ctx.strokeStyle = 'rgba(27, 42, 41, 0.1)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(28, 28, 424, 524, 24);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#1B2A29';
    ctx.font = 'bold 26px "Source Han Serif SC", "Songti SC", serif';
    ctx.textAlign = 'center';
    ctx.fillText('童融智评', 240, 86);

    ctx.fillStyle = '#5C6B68';
    ctx.font = '14px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('乡村普惠幼儿园融合教育 AI 智能体工作台', 240, 116);

    const img = new Image();
    img.src = qrDataUrl;
    await new Promise((res) => {
      img.onload = res;
    });
    ctx.drawImage(img, 100, 148, 280, 280);

    ctx.fillStyle = '#C85A32';
    ctx.font = 'bold 14px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('扫码直接体验 · 融合备课 / 观察追踪 / 3D图纸', 240, 474);

    ctx.fillStyle = '#7B8885';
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
      className="m-auto w-[min(95vw,760px)] rounded-3xl border border-[rgba(27,42,41,0.1)] bg-[#FFFEFB] p-0 text-[#1B2A29] shadow-2xl backdrop:bg-[#1B2A29]/45"
    >
      <div className="flex items-center justify-between border-b border-[rgba(27,42,41,0.08)] px-6 py-4">
        <div className="flex items-center gap-3">
          <BrandMark className="h-8 w-8" />
          <div>
            <h2 id="settings-modal-title" className="font-editorial text-base font-bold">
              工作台引擎配置 & 作品二维码名片
            </h2>
            <p className="text-xs text-[#5C6B68]">随时切换 DeepSeek 实时推理或离线循证引擎</p>
          </div>
        </div>
        <button
          type="button"
          aria-label="关闭设置弹窗"
          onClick={onClose}
          className="flex h-9 w-9 items-center justify-center rounded-full text-[#5C6B68] hover:bg-[#EDE8DC]"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <form onSubmit={handleSave} className="max-h-[82vh] overflow-y-auto p-6 space-y-5">
        <div className="grid grid-cols-1 gap-5 md:grid-cols-12">
          {/* Left: LLM Config */}
          <section className="space-y-3.5 rounded-2xl bg-[#FAF7F1] p-4 border border-[rgba(27,42,41,0.08)] md:col-span-7">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-1.5 text-sm font-bold text-[#1B2A29]">
                <Settings className="h-4 w-4 text-[#C85A32]" aria-hidden="true" />
                推理底座设置
              </h3>
              {hasServerKey && (
                <span className="rounded-full bg-[#2D6A4F]/12 px-2.5 py-0.5 text-[11px] font-bold text-[#2D6A4F]">
                  服务端密钥已就绪
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                aria-pressed={draft.mode === 'offline'}
                onClick={() => setDraft({ ...draft, mode: 'offline' })}
                className={`min-h-[44px] rounded-xl border p-2.5 text-left text-xs transition-all ${
                  draft.mode === 'offline'
                    ? 'border-[#1B2A29] bg-[#1B2A29] text-[#FFFEFB]'
                    : 'border-[rgba(27,42,41,0.1)] bg-white text-[#1B2A29]'
                }`}
              >
                <div className="font-bold">园本离线循证模式</div>
                <div className="mt-0.5 text-[11px] opacity-80">断网零配置 · 秒级响应</div>
              </button>
              <button
                type="button"
                aria-pressed={draft.mode === 'live'}
                onClick={() => setDraft({ ...draft, mode: 'live' })}
                className={`min-h-[44px] rounded-xl border p-2.5 text-left text-xs transition-all ${
                  draft.mode === 'live'
                    ? 'border-[#C85A32] bg-[#C85A32] text-white'
                    : 'border-[rgba(27,42,41,0.1)] bg-white text-[#1B2A29]'
                }`}
              >
                <div className="font-bold">DeepSeek 在线模式</div>
                <div className="mt-0.5 text-[11px] opacity-85">实时生成 · 提示词即时生效</div>
              </button>
            </div>

            <div className="space-y-2.5">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#5C6B68]">API Base URL</label>
                <input
                  type="url"
                  value={draft.baseUrl}
                  onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
                  className="w-full rounded-xl border border-[rgba(27,42,41,0.12)] bg-white px-3 py-2 text-xs"
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#5C6B68]">模型名称</label>
                  <input
                    type="text"
                    value={draft.model}
                    onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                    className="w-full rounded-xl border border-[rgba(27,42,41,0.12)] bg-white px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#5C6B68]">
                    热床打印上限 (mm)
                  </label>
                  <input
                    type="number"
                    min={120}
                    max={350}
                    value={draft.printerBedMm}
                    onChange={(e) => setDraft({ ...draft, printerBedMm: Number(e.target.value) || 200 })}
                    className="tabular-nums w-full rounded-xl border border-[rgba(27,42,41,0.12)] bg-white px-3 py-2 text-xs"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#5C6B68]">
                  API Key（留空则优先用服务端 .env 或离线模式）
                </label>
                <input
                  type="password"
                  value={draft.apiKey}
                  onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
                  placeholder="sk-..."
                  className="w-full rounded-xl border border-[rgba(27,42,41,0.12)] bg-white px-3 py-2 text-xs"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={handleTest}
                disabled={testing}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-[#1B2A29]/20 bg-white px-3.5 text-xs font-semibold text-[#1B2A29] hover:border-[#1B2A29]"
              >
                {testing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                测试连通性
              </button>
              {testResult && (
                <span
                  className={`inline-flex items-center gap-1 text-xs font-semibold ${
                    testResult.ok ? 'text-[#2D6A4F]' : 'text-[#B91C1C]'
                  }`}
                >
                  {testResult.ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
                  {testResult.message}
                </span>
              )}
            </div>
          </section>

          {/* Right: Branded QR Card */}
          <section className="flex flex-col justify-between rounded-2xl border border-[rgba(27,42,41,0.08)] bg-[#F5F2EB] p-4 md:col-span-5">
            <div>
              <h3 className="flex items-center gap-1.5 text-sm font-bold text-[#1B2A29]">
                <QrCode className="h-4 w-4 text-[#2D6A4F]" aria-hidden="true" />
                作品体验二维码名片
              </h3>
              <p className="mt-0.5 text-[11px] text-[#5C6B68]">可下载高清名片直接贴入申报表</p>

              <div className="mt-3 flex justify-center rounded-2xl bg-[#FFFEFB] p-3 border border-[rgba(27,42,41,0.08)]">
                {qrDataUrl && (
                  <img
                    src={qrDataUrl}
                    alt="童融智评体验二维码"
                    className="h-36 w-36 rounded-lg"
                  />
                )}
              </div>

              <label className="mt-3 mb-1 block text-[11px] font-semibold text-[#5C6B68]">
                二维码指向网址
              </label>
              <input
                type="url"
                value={qrUrlInput}
                onChange={(e) => setQrUrlInput(e.target.value)}
                className="w-full rounded-xl border border-[rgba(27,42,41,0.12)] bg-white px-2.5 py-1.5 text-xs"
              />
            </div>

            <button
              type="button"
              onClick={() => void downloadBrandedQr()}
              className="mt-3 inline-flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-xl bg-[#1B2A29] px-3 text-xs font-bold text-[#FFFEFB] hover:bg-[#2C4240]"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              下载品牌二维码名片 PNG
            </button>
          </section>
        </div>

        <div className="flex justify-end gap-2.5 border-t border-[rgba(27,42,41,0.08)] pt-4">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] rounded-xl px-4 text-xs font-semibold text-[#5C6B68] hover:bg-[#EDE8DC]"
          >
            取消
          </button>
          <button
            type="submit"
            className="min-h-[40px] rounded-xl bg-[#C85A32] px-5 text-xs font-bold text-white hover:bg-[#AE4925]"
          >
            保存配置
          </button>
        </div>
      </form>
    </dialog>
  );
};
