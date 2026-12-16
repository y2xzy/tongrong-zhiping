import React, { useRef, useState } from 'react';
import mammoth from 'mammoth';
import type { AgeGroup, ChatIntent } from '@shared/types';
import {
  Camera,
  FileText,
  Loader2,
  Mic,
  MicOff,
  SendHorizontal,
  Sparkles,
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
  { value: 'auto', label: '自动识别场景' },
  { value: 'observation-tracker', label: '观察记录评估' },
  { value: 'lesson-optimizer', label: '生成活动建议' },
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
  const [ocrStatus, setOcrStatus] = useState<{ text: string } | null>(null);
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

      const hint = intent === 'lesson-optimizer' ? 'lesson' : 'observation';
      const ocr = await recognizePhotoText(dataUrl, hint, (label, percent) => {
        setOcrStatus({ text: `${label} ${percent}%` });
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
        setOcrStatus({ text: `已导入《${file.name}》（共 ${res.value.trim().length} 字），可直接发送。` });
      } else {
        const txt = await file.text();
        onChange(txt.trim());
        setOcrStatus({ text: `已导入《${file.name}》（共 ${txt.trim().length} 字），可直接发送。` });
      }
    } catch {
      setOcrStatus({ text: 'Word 解析失败，建议另存为 .docx 或直接粘贴内容。' });
    } finally {
      setBusyUpload(false);
      e.target.value = '';
    }
  };

  const handleInsertSample = () => {
    if (intent === 'lesson-optimizer') {
      const sample = createSampleNotebookPhoto('lesson');
      setPhotoDataUrl(sample.dataUrl);
      setAttachmentName(sample.filename);
      onChange(sample.sampleText);
      setOcrStatus({ text: '已填入教案示例文字，直接点发送即可。' });
    } else {
      onChange(
        '早上入园问好时，4岁的陈晨总是低头不敢直视老师的眼睛，叫他名字偶尔会轻声回应，随后站在门口不动；进建构区时能安静把积木排成一长排，但同伴靠近拿积木时容易急哭并推人。'
      );
      setOcrStatus({ text: '已填入一条日常+游戏观察示例记录，可直接发送体验。' });
    }
  };

  const clearAttachment = () => {
    setPhotoDataUrl(undefined);
    setAttachmentName(undefined);
    setOcrStatus(null);
  };

  const triggerSend = () => {
    const trimmed = value.trim();
    if ((!trimmed && !photoDataUrl) || sending || busyUpload) return;
    const textToSend = trimmed || '请帮我识别并分析我刚上传的照片内容。';
    onSubmit({
      text: textToSend,
      photoDataUrl,
      attachmentName
    });
    clearAttachment();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      triggerSend();
    }
  };

  return (
    <div className="surface-card rounded-3xl p-3.5 sm:p-4 transition-shadow focus-within:ring-2 focus-within:ring-[#2E735C]/25">
      {(photoDataUrl || attachmentName || ocrStatus || speechError) && (
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[#F6F3EC] px-3 py-2 text-[13px] text-[#1A2824]">
          <div className="flex items-center gap-2.5 min-w-0">
            {photoDataUrl && (
              <img
                src={photoDataUrl}
                alt="已上传照片预览"
                className="h-11 w-14 shrink-0 rounded-lg object-cover border border-[rgba(26,40,36,0.12)]"
              />
            )}
            {!photoDataUrl && attachmentName && (
              <FileText className="h-4 w-4 shrink-0 text-[#2E735C]" aria-hidden="true" />
            )}
            <div className="min-w-0">
              {attachmentName && (
                <div className="truncate font-semibold text-[#1A2824]">{attachmentName}</div>
              )}
              {(ocrStatus?.text || speechError) && (
                <div className="text-[12.5px] text-[#53635E] flex items-center gap-1.5">
                  {busyUpload && <Loader2 className="h-3.5 w-3.5 animate-spin text-[#2E735C]" />}
                  <span>{speechError || ocrStatus?.text}</span>
                </div>
              )}
            </div>
          </div>

          <button
            type="button"
            aria-label="移除附件"
            onClick={clearAttachment}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#53635E] hover:bg-[#E5E1D8]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      <textarea
        rows={compact ? 2 : 3}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={handleKeyDown}
        aria-label="输入观察记录、原教案或想咨询的问题"
        placeholder={
          compact
            ? '继续提问或提出调整要求，例如：换成农村身边材料、写得再委婉些…'
            : '不知道从哪里开始？可以粘贴一段今天的游戏或日常观察记录，或上传教案 Word / 照片…'
        }
        className="w-full resize-none border-0 bg-transparent px-1.5 py-1 text-[16px] sm:text-[15.5px] leading-relaxed text-[#1A2824] placeholder:text-[#788782] focus:outline-none"
      />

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

      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[rgba(26,40,36,0.07)] pt-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={busyUpload}
            onClick={() => photoInputRef.current?.click()}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-[#F6F3EC] px-3 text-[13px] font-medium text-[#1A2824] transition-colors hover:bg-[#EAE5D9]"
          >
            <Camera className="h-4 w-4 text-[#2E735C]" aria-hidden="true" />
            <span>拍照识字</span>
          </button>

          <button
            type="button"
            disabled={busyUpload}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-[#F6F3EC] px-3 text-[13px] font-medium text-[#1A2824] transition-colors hover:bg-[#EAE5D9]"
          >
            <Upload className="h-4 w-4 text-[#2E735C]" aria-hidden="true" />
            <span>传 Word</span>
          </button>

          {speechSupported && (
            <button
              type="button"
              onClick={toggleListening}
              aria-pressed={listening}
              className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-full px-3 text-[13px] font-medium transition-colors ${
                listening ? 'bg-[#D66F3A] text-white' : 'bg-[#F6F3EC] text-[#1A2824] hover:bg-[#EAE5D9]'
              }`}
            >
              {listening ? <MicOff className="h-4 w-4" aria-hidden="true" /> : <Mic className="h-4 w-4 text-[#D66F3A]" aria-hidden="true" />}
              <span>{listening ? '正在听...' : '语音说'}</span>
            </button>
          )}

          {!compact && (
            <button
              type="button"
              onClick={handleInsertSample}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-[#EBF4F8] px-3 text-[13px] font-semibold text-[#3E82A6] hover:bg-[#DCECF4]"
            >
              <Sparkles className="h-4 w-4" aria-hidden="true" />
              <span>示例记录</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 ml-auto">
          <select
            aria-label="选择班级年龄段"
            value={ageGroup}
            onChange={(e) => onAgeGroupChange(e.target.value as AgeGroup)}
            className="h-[40px] rounded-full border border-[rgba(26,40,36,0.12)] bg-[#FBF9F4] px-3 text-[13px] font-medium text-[#1A2824]"
          >
            <option value="3-4">小班 3-4岁</option>
            <option value="4-5">中班 4-5岁</option>
            <option value="5-6">大班 5-6岁</option>
          </select>

          <select
            aria-label="选择任务类型"
            value={intent}
            onChange={(e) => onIntentChange(e.target.value as ChatIntent)}
            className="h-[40px] rounded-full border border-[rgba(26,40,36,0.12)] bg-[#FBF9F4] px-3 text-[13px] font-medium text-[#1A2824]"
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
            aria-label="发送给融合教育伙伴"
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-full bg-[#2E735C] px-4 text-[14px] font-semibold text-white transition-colors hover:bg-[#245B49] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {sending ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <SendHorizontal className="h-4 w-4" aria-hidden="true" />
            )}
            <span className="hidden sm:inline">{sending ? '整理中' : '发送'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
