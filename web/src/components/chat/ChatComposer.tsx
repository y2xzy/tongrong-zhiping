import React, { useRef, useState } from 'react';
import mammoth from 'mammoth';
import type { AgeGroup, ChatIntent } from '@shared/types';
import {
  BookOpen,
  Camera,
  ChevronDown,
  FileText,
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
  onToast?: (msg: string) => void;
  onSubmit: (opts: {
    text: string;
    photoDataUrl?: string;
    attachmentName?: string;
  }) => void;
}

const MODE_LABELS: Record<Exclude<ChatIntent, 'auto'>, string> = {
  'observation-tracker': '当前模式：观察评估',
  'lesson-optimizer': '当前模式：教案微调',
  'toy-3d-studio': '当前模式：3D 玩教具图纸'
};

export const ChatComposer: React.FC<ChatComposerProps> = ({
  value,
  onChange,
  intent,
  onIntentChange,
  ageGroup,
  onAgeGroupChange,
  sending,
  compact = false,
  onToast,
  onSubmit
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);

  const [photoDataUrl, setPhotoDataUrl] = useState<string | undefined>();
  const [attachmentName, setAttachmentName] = useState<string | undefined>();
  const [ocrStatus, setOcrStatus] = useState<{ text: string } | null>(null);
  const [busyUpload, setBusyUpload] = useState(false);
  const [sampleMenuOpen, setSampleMenuOpen] = useState(false);
  const [draggingOver, setDraggingOver] = useState(false);

  const { supported: speechSupported, listening, speechError, toggleListening } = useSpeechInput(
    (transcript) => {
      onChange(value.trim() ? `${value.trim()}\n${transcript}` : transcript);
    }
  );

  const processImageFile = async (file: File) => {
    setBusyUpload(true);
    setAttachmentName(file.name || '课堂照片.png');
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
    }
  };

  const processDocFile = async (file: File) => {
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
    }
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await processImageFile(file);
  };

  const handleDocUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await processDocFile(file);
  };

  const handlePaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData.items || []);
    const imgItem = items.find((it) => it.type.startsWith('image/'));
    if (imgItem) {
      const file = imgItem.getAsFile();
      if (file) {
        e.preventDefault();
        onToast?.('检测到剪贴板照片，正在识别文字…');
        await processImageFile(file);
      }
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDraggingOver(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    if (file.type.startsWith('image/')) {
      await processImageFile(file);
    } else if (/\.(docx|txt|md)$/i.test(file.name)) {
      await processDocFile(file);
    } else {
      setOcrStatus({ text: '目前支持图片（拍照/截图）及 .docx / .txt 教案文档。' });
    }
  };

  const applySample = (kind: 'arrival' | 'meal' | 'lesson') => {
    setSampleMenuOpen(false);
    if (kind === 'lesson') {
      const sample = createSampleNotebookPhoto('lesson');
      setPhotoDataUrl(sample.dataUrl);
      setAttachmentName(sample.filename);
      onIntentChange('lesson-optimizer');
      onAgeGroupChange('3-4');
      onChange(sample.sampleText);
      setOcrStatus({ text: '已填入原教案示例文字，点击右侧发送即可看改法。' });
    } else if (kind === 'meal') {
      onIntentChange('observation-tracker');
      onAgeGroupChange('3-4');
      onChange(
        '午餐时3岁的糖糖只肯吃白米饭，一看到碗里有带汤汁的青菜就捂住嘴躲开哭闹，自己用普通小勺经常撒饭，急了就把勺子推掉。'
      );
      setOcrStatus({ text: '已填入一条进餐日常观察记录，点发送即可生成支持建议。' });
    } else {
      onIntentChange('observation-tracker');
      onAgeGroupChange('4-5');
      onChange(
        '早上入园问好时，4岁的陈晨总是低头不敢直视老师的眼睛，叫他名字偶尔轻声回应一下，随后站在门口不动；进建构区能安静把积木排成一长排，同伴靠近拿积木时容易急哭并推人。'
      );
      setOcrStatus({ text: '已填入一条日常+游戏观察示例记录，点发送即可体验。' });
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

  const ageLabel = ageGroup === '3-4' ? '小班' : ageGroup === '5-6' ? '大班' : '中班';

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setDraggingOver(true);
      }}
      onDragLeave={() => setDraggingOver(false)}
      onDrop={(e) => void handleDrop(e)}
      className={`surface-card relative rounded-2xl p-3.5 sm:p-4 transition-all focus-within:border-[#2B6E57] focus-within:ring-2 focus-within:ring-[#2B6E57]/15 ${
        draggingOver ? 'border-[#2B6E57] bg-[#E5F2EC]/35' : ''
      }`}
    >
      {(photoDataUrl || attachmentName || ocrStatus || speechError || intent !== 'auto') && (
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#F5F1E7] px-3 py-2 text-[13px] text-[#1C2B25]">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            {intent !== 'auto' && (
              <span className="inline-flex items-center gap-1 rounded-md bg-[#E5F2EC] px-2 py-0.5 text-[12px] font-semibold text-[#2B6E57]">
                {MODE_LABELS[intent]}
                <button
                  type="button"
                  aria-label="切回自动识别场景"
                  onClick={() => onIntentChange('auto')}
                  className="ml-0.5 rounded hover:bg-[#2B6E57]/15 p-0.5"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </span>
            )}
            {photoDataUrl && (
              <img
                src={photoDataUrl}
                alt="已上传照片预览"
                className="h-10 w-14 shrink-0 rounded-lg object-cover border border-[rgba(28,43,37,0.12)]"
              />
            )}
            {!photoDataUrl && attachmentName && (
              <FileText className="h-4 w-4 shrink-0 text-[#2B6E57]" aria-hidden="true" />
            )}
            <div className="min-w-0">
              {attachmentName && (
                <div className="truncate font-semibold text-[#1C2B25]">{attachmentName}</div>
              )}
              {(ocrStatus?.text || speechError) && (
                <div className="text-[12.5px] text-[#53635C] flex items-center gap-1.5">
                  {busyUpload && <Loader2 className="h-3.5 w-3.5 animate-spin text-[#2B6E57]" />}
                  <span>{speechError || ocrStatus?.text}</span>
                </div>
              )}
            </div>
          </div>

          {(photoDataUrl || attachmentName || ocrStatus) && (
            <button
              type="button"
              aria-label="移除附件"
              onClick={clearAttachment}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#53635C] hover:bg-[#E7E1D5]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      <textarea
        rows={compact ? 2 : 3}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={handleKeyDown}
        onPaste={(e) => void handlePaste(e)}
        aria-label="输入观察记录、原教案或带班疑问"
        placeholder={
          compact
            ? '继续提问或补充细节，例如：跟爷爷奶奶怎么口头沟通？把材料换成椰壳和瓶盖…'
            : '不知道从哪里开始？可以粘贴一段今天的游戏观察记录。'
        }
        className="w-full resize-none border-0 bg-transparent px-1 py-1 text-[16px] leading-relaxed text-[#1C2B25] placeholder:text-[#72827B] focus:outline-none"
      />

      <input
        ref={photoInputRef}
        type="file"
        accept="image/*"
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

      <div className="mt-2.5 flex flex-wrap items-end justify-between gap-2 border-t border-[rgba(28,43,37,0.08)] pt-2.5">
        <div className="relative flex min-w-0 flex-1 flex-wrap items-center gap-1 sm:gap-1.5">
          <button
            type="button"
            disabled={busyUpload}
            onClick={() => photoInputRef.current?.click()}
            className="inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-lg bg-[#F5F1E7] px-2 text-[12px] font-medium text-[#1C2B25] transition-colors hover:bg-[#EAE4D7] sm:min-h-[38px] sm:gap-1.5 sm:px-3 sm:text-[13.5px]"
          >
            <Camera className="h-4 w-4 text-[#2B6E57]" aria-hidden="true" />
            <span>拍照/选图</span>
          </button>

          <button
            type="button"
            disabled={busyUpload}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-lg bg-[#F5F1E7] px-2 text-[12px] font-medium text-[#1C2B25] transition-colors hover:bg-[#EAE4D7] sm:min-h-[38px] sm:gap-1.5 sm:px-3 sm:text-[13.5px]"
          >
            <Upload className="h-4 w-4 text-[#2B6E57]" aria-hidden="true" />
            <span>导 Word</span>
          </button>

          {speechSupported && (
            <button
              type="button"
              onClick={toggleListening}
              aria-pressed={listening}
              className={`inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-lg px-2 text-[12px] font-medium transition-colors sm:min-h-[38px] sm:gap-1.5 sm:px-3 sm:text-[13.5px] ${
                listening ? 'bg-[#C96432] text-white' : 'bg-[#F5F1E7] text-[#1C2B25] hover:bg-[#EAE4D7]'
              }`}
            >
              {listening ? <MicOff className="h-4 w-4" aria-hidden="true" /> : <Mic className="h-4 w-4 text-[#C96432]" aria-hidden="true" />}
              <span>{listening ? '正在听...' : '语音记'}</span>
            </button>
          )}

          {!compact && (
            <div className="relative">
              <button
                type="button"
                aria-expanded={sampleMenuOpen}
                onClick={() => setSampleMenuOpen((v) => !v)}
                className="inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-lg border border-[rgba(28,43,37,0.12)] bg-white px-2 text-[12px] font-medium text-[#367699] hover:bg-[#EAF3F7] sm:min-h-[38px] sm:px-3 sm:text-[13.5px]"
              >
                <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                <span>示例记录</span>
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              </button>

              {sampleMenuOpen && (
                <div className="surface-card absolute bottom-11 left-0 z-20 w-64 rounded-xl p-1.5 shadow-lg animate-gentle-up">
                  <button
                    type="button"
                    onClick={() => applySample('arrival')}
                    className="block w-full rounded-lg px-3 py-2 text-left text-[13.5px] text-[#1C2B25] hover:bg-[#F5F1E7]"
                  >
                    <div className="font-semibold">入园问好不直视 · 建构冲突</div>
                    <div className="text-[12px] text-[#53635C]">中班陈晨 · 日常与区角衔接</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => applySample('meal')}
                    className="block w-full rounded-lg px-3 py-2 text-left text-[13.5px] text-[#1C2B25] hover:bg-[#F5F1E7]"
                  >
                    <div className="font-semibold">进餐挑食推勺哭闹</div>
                    <div className="text-[12px] text-[#53635C]">小班糖糖 · 生活照料感官支持</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => applySample('lesson')}
                    className="block w-full rounded-lg px-3 py-2 text-left text-[13.5px] text-[#1C2B25] hover:bg-[#F5F1E7]"
                  >
                    <div className="font-semibold">教案《认识红色和黄色》</div>
                    <div className="text-[12px] text-[#53635C]">小班科学 · 保留原骨架改防误吞</div>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-2">
          <button
            type="button"
            disabled={sending || busyUpload || (!value.trim() && !photoDataUrl)}
            onClick={triggerSend}
            aria-label="发送给教研伙伴"
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[#2B6E57] px-4.5 text-[14px] font-semibold text-white transition-colors hover:bg-[#215744] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {sending ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <SendHorizontal className="h-4 w-4" aria-hidden="true" />
            )}
            <span>{sending ? '整理中' : '发送'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
