import React, { useRef, useState } from 'react';
import mammoth from 'mammoth';
import { Camera, FileText, Image as ImageIcon, Loader2, Upload } from 'lucide-react';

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

/**
 * 绘制高质感暖木桌面俯拍手账备课本/观察便签效果，用于手写拍照识字演示。
 */
function createWarmDeskNotebookPhoto(title: string, lines: string[]): string {
  const canvas = document.createElement('canvas');
  canvas.width = 680;
  canvas.height = 400;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  // Warm wooden desk background
  const deskGrad = ctx.createLinearGradient(0, 0, 680, 400);
  deskGrad.addColorStop(0, '#DFCEB7');
  deskGrad.addColorStop(1, '#CDB79B');
  ctx.fillStyle = deskGrad;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Subtle wood grain strokes
  ctx.strokeStyle = 'rgba(130, 96, 62, 0.08)';
  ctx.lineWidth = 2;
  for (let y = 12; y < canvas.height; y += 22) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.bezierCurveTo(220, y + 4, 450, y - 4, 680, y + 2);
    ctx.stroke();
  }

  // Soft shadow under notebook paper
  ctx.save();
  ctx.translate(340, 200);
  ctx.rotate(-0.015);
  ctx.shadowColor = 'rgba(27, 42, 41, 0.22)';
  ctx.shadowBlur = 22;
  ctx.shadowOffsetY = 8;
  ctx.fillStyle = '#FFFDF8';
  ctx.fillRect(-295, -168, 590, 336);
  ctx.restore();

  // Notebook sheet lines & handwriting
  ctx.save();
  ctx.translate(340, 200);
  ctx.rotate(-0.015);

  ctx.strokeStyle = 'rgba(45, 106, 79, 0.14)';
  ctx.lineWidth = 1;
  for (let y = -110; y < 145; y += 31) {
    ctx.beginPath();
    ctx.moveTo(-270, y);
    ctx.lineTo(270, y);
    ctx.stroke();
  }

  // Top terracotta accent line
  ctx.strokeStyle = '#C85A32';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(-270, -124);
  ctx.lineTo(270, -124);
  ctx.stroke();

  ctx.fillStyle = '#1B2A29';
  ctx.font = 'bold 17px "Source Han Serif SC", "Songti SC", Georgia, serif';
  ctx.fillText(title, -266, -135);

  ctx.fillStyle = '#2B4C7E';
  ctx.font = '16px "KaiTi", "STKaiti", "PingFang SC", sans-serif';
  lines.forEach((line, idx) => {
    ctx.fillText(line, -264, -88 + idx * 31);
  });

  ctx.restore();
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
        setStatusMsg(`已解析《${file.name}》（${result.value.trim().length} 字）`);
      } else {
        const text = await file.text();
        onChange(text.trim(), 'file');
        setStatusMsg(`已导入《${file.name}》（${text.trim().length} 字）`);
      }
    } catch {
      setStatusMsg('文件读取失败，请确认文件未加密或直接粘贴正文。');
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
          setStatusMsg('已完成拍照识字提取，请右侧校对后继续。');
          return;
        }
        setStatusMsg(data.message || '照片已载入，可对照下方图片校对文字。');
      } else {
        setStatusMsg('照片已载入，请对照原图微调右侧文字后点击生成。');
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

    const lines = sampleText.split('\n').flatMap((l) => l.match(/.{1,27}/g) ?? [l]);
    const canvasUrl = createWarmDeskNotebookPhoto(
      isLesson ? '手写教案备课本 · 小班《认识红黄》' : '区角游戏观察手记 · 建构区（小宇）',
      lines.slice(0, 8)
    );
    onPhotoChange?.(canvasUrl);
    onChange(sampleText, 'photo');
    setStatusMsg('已载入纸质手写拍照稿并提取文字，可核对后直接分析。');
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="text-xs font-bold tracking-wide text-[#5C6B68] uppercase">{label}</label>
        <div className="flex flex-wrap items-center gap-1.5">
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
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-[rgba(27,42,41,0.12)] bg-white px-3 text-xs font-semibold text-[#1B2A29] hover:border-[#C85A32] hover:text-[#C85A32]"
          >
            <Camera className="h-3.5 w-3.5" aria-hidden="true" />
            拍照识字
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-[rgba(27,42,41,0.12)] bg-white px-3 text-xs font-semibold text-[#1B2A29] hover:border-[#2D6A4F] hover:text-[#2D6A4F]"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            Word / TXT
          </button>
          <button
            type="button"
            onClick={handleDemoPhoto}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full bg-[#EDE8DC] px-3 text-xs font-semibold text-[#1B2A29] hover:bg-[#E4DDD0]"
          >
            <ImageIcon className="h-3.5 w-3.5 text-[#C85A32]" aria-hidden="true" />
            手写拍图示例
          </button>
        </div>
      </div>

      {busy && (
        <div className="flex items-center gap-2 rounded-xl bg-[#EDE8DC]/60 px-3 py-2 text-xs font-medium text-[#1B2A29]">
          <Loader2 className="h-4 w-4 animate-spin text-[#C85A32]" aria-hidden="true" />
          正在识别文档或照片文字...
        </div>
      )}

      {statusMsg && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-[#2D6A4F]/20 bg-[#2D6A4F]/8 px-3 py-1.5 text-xs text-[#2D6A4F]">
          <span className="inline-flex items-center gap-1.5">
            <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {statusMsg}
          </span>
          {photoDataUrl && (
            <button
              type="button"
              onClick={() => onPhotoChange?.(undefined)}
              className="text-xs font-semibold underline"
            >
              收起原图
            </button>
          )}
        </div>
      )}

      {photoDataUrl && (
        <div className="atelier-card-soft rounded-xl p-2.5">
          <div className="mb-1.5 text-[11px] font-semibold text-[#5C6B68]">拍摄原件对照</div>
          <img
            src={photoDataUrl}
            alt="教案或观察记录拍摄原图"
            className="max-h-48 w-full rounded-lg border border-[rgba(27,42,41,0.08)] bg-white object-contain"
          />
        </div>
      )}

      <textarea
        rows={photoDataUrl ? 6 : 7}
        value={value}
        onChange={(e) => onChange(e.target.value, 'text')}
        placeholder={placeholder}
        className="w-full rounded-xl border border-[rgba(27,42,41,0.12)] bg-[#FFFEFB] px-3.5 py-2.5 text-[14.5px] leading-relaxed text-[#1B2A29] placeholder:text-[#98A3A0]"
      />
    </div>
  );
};
