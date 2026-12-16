import React, { useRef, useState } from 'react';
import mammoth from 'mammoth';
import type { AgeGroup, ChatIntent } from '@shared/types';
import {
  Camera,
  FileText,
  Image as ImageIcon,
  Loader2,
  Mic,
  MicOff,
  SendHorizontal,
  Upload,
  X
} from 'lucide-react';
import { createSampleNotebookPhoto, recognizePhotoText } from '../../lib/ocrClient';
import { useSpeechInput } from '../../lib/useSpeechInput';

interface ChatComposerProps {
  value: string;
  onChange: (next: string) => void;
  intent: ChatIntent;
  onIntentChange: (next: ChatIntent) => void;
  ageGroup: AgeGroup;
  onAgeGroupChange: (next: AgeGroup) => void;
  sending: boolean;
  compact?: boolean;
  onSubmit: (opts: {
    text: string;
    photoDataUrl?: string;
    attachmentName?: string;
  }) => void;
}

const INTENT_OPTIONS: Array<{ value: ChatIntent; label: string }> = [
  { value: 'auto', label: '自动帮我判断' },
  { value: 'lesson-optimizer', label: '帮我改教案' },
  { value: 'observation-tracker', label: '看孩子游戏表现' },
  { value: 'toy-3d-studio', label: '定制 3D 玩教具' }
];

export const ChatComposer: React.FC<ChatComposerProps> = ({
  value,
  onChange,
  intent,
  onIntentChange,
  ageGroup,
  onAgeGroupChange,
  sending,
  compact = false,
  onSubmit
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);

  const [photoDataUrl, setPhotoDataUrl] = useState<string | undefined>();
  const [attachmentName, setAttachmentName] = useState<string | undefined>();
  const [ocrStatus, setOcrStatus] = useState<{ text: string; progress?: number } | null>(null);
  const [busyUpload, setBusyUpload] = useState(false);

  const { supported: speechSupported, listening, speechError, toggleListening } = useSpeechInput(
    (transcript) => {
      onChange(value.trim() ? `${value.trim()}\n${transcript}` : transcript);
    }
  );

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusyUpload(true);
    setAttachmentName(file.name);

    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('图片读取失败'));
        reader.readAsDataURL(file);
      });
      setPhotoDataUrl(dataUrl);

      const hint = intent === 'observation-tracker' ? 'observation' : 'lesson';
      const ocr = await recognizePhotoText(dataUrl, hint, (label, percent) => {
        setOcrStatus({ text: `${label} ${percent}%`, progress: percent });
      });

      if (ocr.ok && ocr.text) {
        onChange(ocr.text);
      }
      setOcrStatus({ text: ocr.message });
    } catch {
      setOcrStatus({ text: '照片读取失败，请重新选择图片或直接打字。' });
    } finally {
      setBusyUpload(false);
      e.target.value = '';
    }
  };

  const handleDocUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusyUpload(true);
    setAttachmentName(file.name);
    setPhotoDataUrl(undefined);

    try {
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.docx')) {
        const arrayBuffer = await file.arrayBuffer();
        const res = await mammoth.extractRawText({ arrayBuffer });
        onChange(res.value.trim());
        setOcrStatus({ text: `已导入《${file.name}》（共 ${res.value.trim().length} 字），可直接发送分析。` });
      } else {
        const txt = await file.text();
        onChange(txt.trim());
        setOcrStatus({ text: `已导入《${file.name}》（共 ${txt.trim().length} 字），可直接发送分析。` });
      }
    } catch {
      setOcrStatus({ text: 'Word 文档解析失败，建议另存为 .docx 或直接粘贴内容。' });
    } finally {
      setBusyUpload(false);
      e.target.value = '';
    }
  };

  const handleTrySamplePhoto = () => {
    const hint = intent === 'observation-tracker' ? 'observation' : 'lesson';
    const sample = createSampleNotebookPhoto(hint);
    setPhotoDataUrl(sample.dataUrl);
    setAttachmentName(sample.filename);
    onChange(sample.sampleText);
    setOcrStatus({ text: `已载入模拟手写照片《${sample.filename}》并提取文字，点发送即可体验。` });
  };

  const clearAttachment = () => {
    setPhotoDataUrl(undefined);
    setAttachmentName(undefined);
    setOcrStatus(null);
  };

  const triggerSend = () => {
    const trimmed = value.trim();
    if ((!trimmed && !photoDataUrl) || sending || busyUpload) return;
    const textToSend = trimmed || '请帮我识别并分析我刚上传的这份照片内容。';
    onSubmit({
      text: textToSend,
      photoDataUrl,
      attachmentName
    });
    clearAttachment();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Follow WCAG/UI-UX-Pro-Max IME composition protection
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      triggerSend();
    }
  };

  return (
    <div className="surface-card rounded-3xl p-3 sm:p-4 transition-shadow focus-within:ring-2 focus-within:ring-[#1E5641]/25">
      {/* Attachment / OCR Status Banner */}
      {(photoDataUrl || attachmentName || ocrStatus || speechError) && (
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[#F5F3EE] px-3 py-2 text-[13px] text-[#182220]">
          <div className="flex items-center gap-2.5 min-w-0">
            {photoDataUrl && (
              <img
                src={photoDataUrl}
                alt="已上传照片预览"
                className="h-11 w-14 shrink-0 rounded-lg object-cover border border-[rgba(24,34,32,0.12)]"
              />
            )}
            {!photoDataUrl && attachmentName && (
              <FileText className="h-4 w-4 shrink-0 text-[#1E5641]" aria-hidden="true" />
            )}
            <div className="min-w-0">
              {attachmentName && (
                <div className="truncate font-semibold text-[#182220]">{attachmentName}</div>
              )}
              {(ocrStatus?.text || speechError) && (
                <div className="text-[12.5px] text-[#52605D] flex items-center gap-1.5">
                  {busyUpload && <Loader2 className="h-3.5 w-3.5 animate-spin text-[#1E5641]" />}
                  <span>{speechError || ocrStatus?.text}</span>
                </div>
              )}
            </div>
          </div>

          <button
            type="button"
            aria-label="移除附件"
            onClick={clearAttachment}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#52605D] hover:bg-[#E5E1D8]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Main Textarea */}
      <textarea
        rows={compact ? 2 : 3}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={handleKeyDown}
        aria-label="输入教案内容、孩子游戏观察或教具要求"
        placeholder="像发微信一样直接说吧：粘贴教案、描述孩子刚才在游戏里的表现，或点下面拍照传手写稿…"
        className="w-full resize-none border-0 bg-transparent px-1.5 py-1 text-[16px] sm:text-[15px] leading-relaxed text-[#182220] placeholder:text-[#788581] focus:outline-none"
      />

      {/* Hidden File Pickers */}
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

      {/* Bottom Action Bar */}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[rgba(24,34,32,0.07)] pt-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={busyUpload}
            onClick={() => photoInputRef.current?.click()}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-[#F5F3EE] px-3 text-[13px] font-medium text-[#182220] transition-colors hover:bg-[#E9E6DD]"
          >
            <Camera className="h-4 w-4 text-[#1E5641]" aria-hidden="true" />
            <span>拍照识字</span>
          </button>

          <button
            type="button"
            disabled={busyUpload}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-[#F5F3EE] px-3 text-[13px] font-medium text-[#182220] transition-colors hover:bg-[#E9E6DD]"
          >
            <Upload className="h-4 w-4 text-[#1E5641]" aria-hidden="true" />
            <span>传 Word</span>
          </button>

          {speechSupported && (
            <button
              type="button"
              onClick={toggleListening}
              aria-pressed={listening}
              className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-full px-3 text-[13px] font-medium transition-colors ${
                listening
                  ? 'bg-[#C2572E] text-white'
                  : 'bg-[#F5F3EE] text-[#182220] hover:bg-[#E9E6DD]'
              }`}
            >
              {listening ? (
                <MicOff className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Mic className="h-4 w-4 text-[#C2572E]" aria-hidden="true" />
              )}
              <span>{listening ? '正在听...' : '语音说'}</span>
            </button>
          )}

          {!compact && (
            <button
              type="button"
              onClick={handleTrySamplePhoto}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full px-3 text-[13px] font-medium text-[#52605D] hover:bg-[#F5F3EE] hover:text-[#182220]"
            >
              <ImageIcon className="h-4 w-4 text-[#C2572E]" aria-hidden="true" />
              <span>体验拍手写稿</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 ml-auto">
          <select
            aria-label="选择班级年龄段"
            value={ageGroup}
            onChange={(e) => onAgeGroupChange(e.target.value as AgeGroup)}
            className="h-[40px] rounded-full border border-[rgba(24,34,32,0.1)] bg-[#FAF9F6] px-3 text-[13px] leading-normal font-medium text-[#182220]"
          >
            <option value="3-4">小班 3-4岁</option>
            <option value="4-5">中班 4-5岁</option>
            <option value="5-6">大班 5-6岁</option>
          </select>

          <select
            aria-label="选择任务类型"
            value={intent}
            onChange={(e) => onIntentChange(e.target.value as ChatIntent)}
            className="h-[40px] rounded-full border border-[rgba(24,34,32,0.1)] bg-[#FAF9F6] px-3 text-[13px] leading-normal font-medium text-[#182220]"
          >
            {INTENT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            disabled={sending || busyUpload || (!value.trim() && !photoDataUrl)}
            onClick={triggerSend}
            aria-label="发送给智能体"
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-full bg-[#1E5641] px-4 text-[14px] font-semibold text-white shadow-xs transition-colors hover:bg-[#174433] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {sending ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <SendHorizontal className="h-4 w-4" aria-hidden="true" />
            )}
            <span className="hidden sm:inline">{sending ? '思考中' : '发送'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
