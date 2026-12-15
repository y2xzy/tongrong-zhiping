import React, { useRef, useState } from 'react';
import mammoth from 'mammoth';
import { Camera, FileText, Loader2, Sparkles, Upload } from 'lucide-react';

interface PhotoTextInputProps {
  label: string;
  placeholder: string;
  value: string;
  onChange: (nextText: string, source: 'text' | 'file' | 'photo') => void;
  sceneHint: 'lesson' | 'observation';
  photoDataUrl?: string;
  onPhotoChange?: (dataUrl: string | undefined) => void;
  sampleHandwrittenText?: string;
}

function createSampleHandwrittenCanvas(title: string, lines: string[]): string {
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 360;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  // Warm notebook paper background
  ctx.fillStyle = '#FFFDF7';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Notebook horizontal ruled lines
  ctx.strokeStyle = '#DCE7F3';
  ctx.lineWidth = 1;
  for (let y = 52; y < canvas.height - 20; y += 34) {
    ctx.beginPath();
    ctx.moveTo(28, y);
    ctx.lineTo(canvas.width - 24, y);
    ctx.stroke();
  }
  // Margin red line
  ctx.strokeStyle = '#F2B8B5';
  ctx.beginPath();
  ctx.moveTo(56, 16);
  ctx.lineTo(56, canvas.height - 16);
  ctx.stroke();

  ctx.fillStyle = '#1E293B';
  ctx.font = 'bold 20px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText(title, 70, 42);

  ctx.font = '17px "PingFang SC", "Microsoft YaHei", sans-serif';
  lines.forEach((line, idx) => {
    ctx.fillText(line, 70, 80 + idx * 34);
  });

  return canvas.toDataURL('image/png');
}

export const PhotoTextInput: React.FC<PhotoTextInputProps> = ({
  label,
  placeholder,
  value,
  onChange,
  sceneHint,
  photoDataUrl,
  onPhotoChange,
  sampleHandwrittenText
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const [statusMsg, setStatusMsg] = useState<string>('');
  const [busy, setBusy] = useState(false);

  const handleDocUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setStatusMsg('');

    try {
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.docx')) {
        const arrayBuffer = await file.arrayBuffer();
        const result = await mammoth.extractRawText({ arrayBuffer });
        onChange(result.value.trim(), 'file');
        setStatusMsg(`已从 Word 文件《${file.name}》成功提取 ${result.value.trim().length} 字`);
      } else {
        const text = await file.text();
        onChange(text.trim(), 'file');
        setStatusMsg(`已导入文件《${file.name}》（${text.trim().length} 字）`);
      }
    } catch {
      setStatusMsg('文件读取失败，请确认文件未加密或尝试复制文本粘贴。');
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setStatusMsg('');

    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('图片读取失败'));
        reader.readAsDataURL(file);
      });

      onPhotoChange?.(dataUrl);

      const resp = await fetch('/api/ocr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: dataUrl, sceneHint })
      }).catch(() => null);

      if (resp && resp.ok) {
        const data = (await resp.json()) as { ok: boolean; text?: string; message?: string };
        if (data.ok && data.text) {
          onChange(data.text, 'photo');
          setStatusMsg('已完成拍照识字提取，请右侧校对微调后开始分析。');
          return;
        }
        setStatusMsg(data.message || '已载入拍照照片，请对照右侧框核对并补全文字。');
      } else {
        setStatusMsg('已载入拍照照片！当前为离线/静态演示模式，请对照照片核对右侧文字后点击生成。');
      }
    } catch {
      setStatusMsg('照片读取失败，请重新选择图片。');
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  };

  const handleDemoPhoto = () => {
    const isLesson = sceneHint === 'lesson';
    const sampleText =
      sampleHandwrittenText ||
      (isLesson
        ? '活动目标：1.认识红色和黄色并大声说出名字；2.按颜色分塑料小纽扣。\n活动过程：讲解色卡10分钟，提问举手回答；每桌放一小盒纽扣分类；表扬声音最响的同学。'
        : '建构区观察：4岁小宇独自反复排积木轮子15分钟，很整齐。叫他名字两次没抬头，同伴拿走积木时大哭推人。');

    const lines = sampleText.split('\n').flatMap((l) => l.match(/.{1,26}/g) ?? [l]);
    const canvasUrl = createSampleHandwrittenCanvas(
      isLesson ? '手写备课本拍照样例（小班《认识红黄》）' : '纸质观察便签拍照样例（建构区 · 小宇）',
      lines.slice(0, 8)
    );
    onPhotoChange?.(canvasUrl);
    onChange(sampleText, 'photo');
    setStatusMsg('已模拟乡村老师手机拍纸质本并识别文字完成，可直接核对后点击分析！');
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="text-sm font-semibold text-[#1C252C]">{label}</label>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={photoInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={handlePhotoUpload}
          />
          <input
            ref={fileInputRef}
            type="file"
            accept=".docx,.txt,.md"
            className="hidden"
            onChange={handleDocUpload}
          />
          <button
            type="button"
            onClick={() => photoInputRef.current?.click()}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#155E63]/30 bg-[#155E63]/5 px-3 py-1.5 text-xs font-semibold text-[#155E63] hover:bg-[#155E63]/10"
          >
            <Camera className="h-3.5 w-3.5" aria-hidden="true" />
            拍照 / 传图识字
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E7E2D8] bg-white px-3 py-1.5 text-xs font-semibold text-[#1C252C] hover:bg-[#FAF8F4]"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            传 Word(.docx) / TXT
          </button>
          <button
            type="button"
            onClick={handleDemoPhoto}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100"
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            体验手写拍照样例
          </button>
        </div>
      </div>

      {busy && (
        <div className="flex items-center gap-2 rounded-lg bg-[#155E63]/10 px-3 py-2 text-xs font-medium text-[#155E63]">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          正在解析文件内容...
        </div>
      )}

      {statusMsg && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
          <span className="inline-flex items-center gap-1.5">
            <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {statusMsg}
          </span>
          {photoDataUrl && (
            <button
              type="button"
              onClick={() => onPhotoChange?.(undefined)}
              className="text-xs font-semibold text-emerald-900 underline"
            >
              收起照片
            </button>
          )}
        </div>
      )}

      <div className={photoDataUrl ? 'grid grid-cols-1 gap-3 md:grid-cols-2' : ''}>
        {photoDataUrl && (
          <div className="rounded-xl border border-[#E7E2D8] bg-[#FAF8F4] p-2.5">
            <div className="mb-1.5 text-xs font-semibold text-[#52606D]">
              已拍照片原图（对照右侧文字核对）
            </div>
            <img
              src={photoDataUrl}
              alt="上传的教案或观察记录照片"
              className="max-h-56 w-full rounded-lg border border-[#E7E2D8] bg-white object-contain"
            />
          </div>
        )}
        <textarea
          rows={photoDataUrl ? 8 : 6}
          value={value}
          onChange={(e) => onChange(e.target.value, 'text')}
          placeholder={placeholder}
          className="w-full rounded-xl border border-[#E7E2D8] bg-white px-3.5 py-2.5 text-[15px] leading-relaxed text-[#1C252C] placeholder:text-[#94A3B8]"
        />
      </div>
    </div>
  );
};
