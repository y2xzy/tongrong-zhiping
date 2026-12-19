import React, { useEffect, useId, useRef, useState } from 'react';
import mammoth from 'mammoth';
import type { AgeGroup, PlayZone } from '@shared/types';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Camera,
  FileText,
  Loader2,
  Mic,
  MicOff,
  Upload,
  X
} from 'lucide-react';
import { recognizePhotoText } from '../../lib/ocrClient';
import { useSpeechInput } from '../../lib/useSpeechInput';

export interface WizardSubmitPayload {
  mode: 'observation' | 'lesson';
  text: string;
  ageGroup: AgeGroup;
  sceneHint?: PlayZone;
  childAliasHint?: string;
  specialNeedsNote?: string;
  photoDataUrl?: string;
  attachmentName?: string;
}

interface AssessmentWizardProps {
  mode: 'observation' | 'lesson';
  sending: boolean;
  initialAgeGroup?: AgeGroup;
  initialChildAlias?: string;
  initialScene?: PlayZone;
  initialText?: string;
  onCancel: () => void;
  onSubmit: (payload: WizardSubmitPayload) => void;
}

const PRIMARY_SCENE_OPTIONS: Array<{ value: PlayZone; label: string; hint: string }> = [
  { value: '进餐', label: '进餐', hint: '挑食/用勺/情绪表现' },
  { value: '午睡', label: '午睡', hint: '躺床/安抚/入睡过渡' },
  { value: '游戏活动', label: '游戏', hint: '建构/角色/美工/户外' },
  { value: '集体活动', label: '集体活动', hint: '听讲专注与指令跟进' },
  { value: '同伴交往', label: '同伴交往', hint: '分享/轮流/冲突' }
];

const MORE_SCENE_OPTIONS: Array<{ value: PlayZone; label: string; hint: string }> = [
  { value: '入园问好', label: '入园问好', hint: '晨检/招呼/眼神回应' },
  { value: '盥洗如厕', label: '盥洗如厕', hint: '洗手排队/水声敏感' },
  { value: '生活过渡环节', label: '活动切换过渡', hint: '排队换课/广播提醒' }
];

const PROGRESS_STEPS = ['观察记录', '初步分析', '支持方案'];

const QUICK_OBS_PHRASES = [
  '叫他名字有时没抬头',
  '不敢直视老师眼睛，轻声点点头',
  '同伴拿他东西时容易着急哭或推人',
  '能一个人安静专注摆弄很久',
  '听到大声音会立刻捂住耳朵'
];

const SPECIAL_NEEDS_TAGS = [
  '情绪冲动或容易推打同伴，需要温和支持',
  '说话较慢或不爱开口表达',
  '上课容易坐不住或走神',
  '对大声音或触碰较敏感',
  '手部抓握或动作协调偏弱'
];

const OBS_SAMPLES: Array<{ label: string; scene: PlayZone; alias: string; age: AgeGroup; text: string }> = [
  {
    label: '入园不直视（日常）',
    scene: '入园问好',
    alias: '陈晨',
    age: '4-5',
    text: '每天早上入园跟陈晨打招呼，他从来不敢直视老师的眼睛，只是低着头偶尔轻轻回应一声或者点点头，放完书包就自己站在门口不动。'
  },
  {
    label: '进餐挑食敏感（日常）',
    scene: '进餐',
    alias: '糖糖',
    age: '3-4',
    text: '午餐时3岁的糖糖只肯吃白米饭，一看到碗里有带汤汁的青菜就捂住嘴躲开哭闹，平时自己用普通小勺经常撒饭急得把勺子推掉。'
  },
  {
    label: '建构区独自排列（游戏）',
    scene: '游戏活动',
    alias: '小宇',
    age: '4-5',
    text: '建构区活动时，4岁小宇一个人在角落里反复把小木块和车轮排成一长排，持续15分钟。老师叫他名字两次没抬头，同伴拿走积木时大哭并双手推了对方一下。'
  }
];

const LESSON_SAMPLE_TEXT = `活动名称：小班科学活动《认识红色和黄色》
活动目标：
1. 认识红色和黄色，能用普通话大声说出“这是红色”“这是黄色”。
2. 将塑料小纽扣按颜色分成两堆。
活动准备：红黄小塑料纽扣若干盒（每组共用一盒），大色卡两张。
活动过程：
一、导入：老师出示色卡讲解 10 分钟，提问小朋友安静坐好举手大声回答。
二、操作：每桌中间放一小盒纽扣，让幼儿自己伸手抓着分颜色。
三、结束：表扬声音最响、分得最快的小朋友。`;

export const AssessmentWizard: React.FC<AssessmentWizardProps> = ({
  mode,
  sending,
  initialAgeGroup,
  initialChildAlias = '',
  initialScene = '入园问好',
  initialText = '',
  onCancel,
  onSubmit
}) => {
  const [step, setStep] = useState<1 | 2>(1);
  const [scene, setScene] = useState<PlayZone>(initialScene);
  const [showMoreScenes, setShowMoreScenes] = useState(
    MORE_SCENE_OPTIONS.some((option) => option.value === initialScene)
  );
  const [ageGroup, setAgeGroup] = useState<AgeGroup | null>(initialAgeGroup ?? null);
  const [childAlias, setChildAlias] = useState(initialChildAlias);
  const [text, setText] = useState(initialText);
  const [selectedNeeds, setSelectedNeeds] = useState<string[]>([]);
  const [customNeed, setCustomNeed] = useState('');
  const [formWarning, setFormWarning] = useState('');

  const [photoDataUrl, setPhotoDataUrl] = useState<string | undefined>();
  const [attachmentName, setAttachmentName] = useState<string | undefined>();
  const [ocrTip, setOcrTip] = useState('');
  const [busyFile, setBusyFile] = useState(false);

  const fileRef = useRef<HTMLInputElement>(null);
  const photoRef = useRef<HTMLInputElement>(null);
  const stepHeadingRef = useRef<HTMLHeadingElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const aliasId = useId();
  const needId = useId();
  const textAreaId = useId();
  const errorId = useId();

  useEffect(() => {
    // 只预填当前会话已确认的 classContext（或旧档案明确带出的年龄）；没有就不默认选中，由老师自己选
    setAgeGroup(initialAgeGroup ?? null);
    if (initialChildAlias) setChildAlias(initialChildAlias);
    if (initialScene) setScene(initialScene);
    if (initialText) setText(initialText);
  }, [initialAgeGroup, initialChildAlias, initialScene, initialText]);

  const activeProgressStep = mode === 'observation' && step === 1 ? 0 : 1;

  const { supported: speechSupported, listening, toggleListening } = useSpeechInput((t) => {
    setText((prev) => (prev.trim() ? `${prev.trim()}\n${t}` : t));
  });

  const handlePhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusyFile(true);
    setAttachmentName(file.name);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result));
        r.onerror = () => reject(new Error('fail'));
        r.readAsDataURL(file);
      });
      setPhotoDataUrl(dataUrl);
      const res = await recognizePhotoText(
        dataUrl,
        mode === 'observation' ? 'observation' : 'lesson',
        (label, pct) => setOcrTip(`${label} ${pct}%`)
      );
      if (res.ok && res.text) {
        setText(res.text);
        setFormWarning('');
      }
      setOcrTip(res.message);
    } finally {
      setBusyFile(false);
    }
  };

  const handleDoc = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusyFile(true);
    setAttachmentName(file.name);
    setPhotoDataUrl(undefined);
    try {
      if (file.name.toLowerCase().endsWith('.docx')) {
        const buf = await file.arrayBuffer();
        const res = await mammoth.extractRawText({ arrayBuffer: buf });
        setText(res.value.trim());
        setOcrTip(`已导入《${file.name}》（${res.value.trim().length} 字）`);
      } else {
        const txt = await file.text();
        setText(txt.trim());
        setOcrTip(`已导入《${file.name}》（${txt.trim().length} 字）`);
      }
      setFormWarning('');
    } catch {
      setOcrTip('Word 读取失败，请另存为 .docx 或直接粘贴文字。');
    } finally {
      setBusyFile(false);
    }
  };

  const moveStep = (targetStep: 1 | 2) => {
    setStep(targetStep);
    requestAnimationFrame(() => {
      if (targetStep === 2) {
        textareaRef.current?.focus();
      } else {
        stepHeadingRef.current?.focus();
      }
    });
  };

  const handleFinalSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!ageGroup) {
      setFormWarning('请先选择班型（小班 / 中班 / 大班），这样给的建议才会贴合班里的孩子。');
      return;
    }
    if (!text.trim() && !photoDataUrl) {
      setFormWarning(
        mode === 'observation'
          ? '请先输入或上传一段孩子的日常/游戏观察记录，也可以点上方“示例记录”填充。'
          : '请先放入您原来的教案内容（粘贴文字、上传 Word 或拍照），我才不会脱离课堂胡乱编写。'
      );
      textareaRef.current?.focus();
      return;
    }
    setFormWarning('');

    const needsCombined = [...selectedNeeds, customNeed.trim()].filter(Boolean).join('；');
    onSubmit({
      mode,
      text: text.trim(),
      ageGroup,
      sceneHint: mode === 'observation' ? scene : undefined,
      childAliasHint: mode === 'observation' ? childAlias.trim() || undefined : undefined,
      specialNeedsNote: mode === 'lesson' ? needsCombined : undefined,
      photoDataUrl,
      attachmentName
    });
  };

  return (
    <section
      aria-label={mode === 'observation' ? '观察记录评估向导' : '教案活动调整向导'}
      className="surface-card rounded-2xl p-5 sm:p-6 space-y-5 animate-gentle-up"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[rgba(28,43,37,0.08)] pb-4">
        <div className="space-y-1">
          <nav aria-label="评估步骤进度">
            <ol className="flex w-full max-w-[420px] items-center gap-1.5">
              {PROGRESS_STEPS.map((label, index) => (
                <li key={label} className="flex min-w-0 flex-1 items-center gap-1.5">
                  <div className="min-w-0 flex-1 space-y-1">
                    <span
                      aria-current={index === activeProgressStep ? 'step' : undefined}
                      className={`block truncate text-[13px] ${
                        index <= activeProgressStep
                          ? 'font-semibold text-[#2B6E57]'
                          : 'font-medium text-[#72827B]'
                      }`}
                    >
                      {label}
                    </span>
                    <span
                      aria-hidden="true"
                      className={`block h-[3px] rounded-full ${
                        index <= activeProgressStep ? 'bg-[#2B6E57]' : 'bg-[rgba(28,43,37,0.10)]'
                      }`}
                    />
                  </div>
                  {index < PROGRESS_STEPS.length - 1 && (
                    <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[#72827B]" aria-hidden="true" />
                  )}
                </li>
              ))}
            </ol>
          </nav>
          <h3
            ref={stepHeadingRef}
            tabIndex={-1}
            className="text-[18px] font-semibold text-[#1C2B25] focus:outline-none"
          >
            {mode === 'observation' ? '观察记录评估' : '生成班级活动支持建议'}
          </h3>
        </div>

        <button
          type="button"
          onClick={onCancel}
          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg px-3 text-[13.5px] font-medium text-[#53635C] hover:bg-[#F5F1E7]"
        >
          <X className="h-4 w-4" aria-hidden="true" />
          返回案头
        </button>
      </div>
      {/* Observation Step 1 */}
      {mode === 'observation' && step === 1 && (
        <div className="space-y-5">
          <div className="space-y-2.5">
            <div className="text-[14px] font-semibold text-[#1C2B25]">
              这段观察发生在哪个场景？
            </div>
            <div className="space-y-2.5">
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {PRIMARY_SCENE_OPTIONS.map((opt) => {
                  const active = scene === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setScene(opt.value)}
                      className={`min-h-[56px] rounded-xl border p-3 text-left transition-colors ${
                        active
                          ? 'border-[#2B6E57] bg-[#E5F2EC] text-[#153329]'
                          : 'border-[rgba(28,43,37,0.1)] bg-[#FBF8F2] text-[#1C2B25] hover:bg-[#F2EDE2]'
                      }`}
                    >
                      <div className="text-[14px] font-semibold">{opt.label}</div>
                      <div className="mt-0.5 text-[12px] text-[#53635C]">{opt.hint}</div>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => setShowMoreScenes((value) => !value)}
                aria-expanded={showMoreScenes}
                className="min-h-[36px] rounded-lg px-2 text-[13px] font-medium text-[#53635C] hover:bg-[#F5F1E7]"
              >
                {showMoreScenes ? '收起更多场景' : '更多场景'}
              </button>

              {showMoreScenes && (
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                  {MORE_SCENE_OPTIONS.map((opt) => {
                    const active = scene === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setScene(opt.value)}
                        className={`min-h-[52px] rounded-xl border p-3 text-left transition-colors ${
                          active
                            ? 'border-[#2B6E57] bg-[#E5F2EC] text-[#153329]'
                            : 'border-[rgba(28,43,37,0.1)] bg-[#FBF8F2] text-[#1C2B25] hover:bg-[#F2EDE2]'
                        }`}
                      >
                        <div className="text-[14px] font-semibold">{opt.label}</div>
                        <div className="mt-0.5 text-[12px] text-[#53635C]">{opt.hint}</div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <div className="text-[14px] font-semibold text-[#1C2B25]">孩子在哪个班？</div>
              <div className="grid grid-cols-3 gap-2">
                {(['3-4', '4-5', '5-6'] as AgeGroup[]).map((ag) => (
                  <button
                    key={ag}
                    type="button"
                    aria-pressed={ageGroup === ag}
                    onClick={() => setAgeGroup(ag)}
                    className={`min-h-[42px] rounded-xl border text-[13.5px] font-semibold transition-colors ${
                      ageGroup === ag
                        ? 'border-[#2B6E57] bg-[#2B6E57] text-white'
                        : 'border-[rgba(28,43,37,0.1)] bg-[#FBF8F2] text-[#1C2B25]'
                    }`}
                  >
                    {ag === '3-4' ? '小班' : ag === '4-5' ? '中班' : '大班'}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <label htmlFor={aliasId} className="block text-[14px] font-semibold text-[#1C2B25]">
                幼儿小名或化名（选填，留空自动识别）
              </label>
              <input
                id={aliasId}
                type="text"
                value={childAlias}
                onChange={(e) => setChildAlias(e.target.value)}
                placeholder="例如：陈晨、林林（保护隐私用化名）"
                className="min-h-[42px] w-full rounded-xl border border-[rgba(28,43,37,0.14)] bg-white px-3.5 text-[15px]"
              />
            </div>
          </div>

          <div className="flex justify-end pt-1">
            <button
              type="button"
              onClick={() => moveStep(2)}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#2B6E57] px-6 text-[14.5px] font-semibold text-white hover:bg-[#215744]"
            >
              下一步
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* Observation Step 2 OR Lesson Form */}
      {(mode === 'lesson' || step === 2) && (
        <form onSubmit={handleFinalSubmit} className="space-y-4">
          {mode === 'lesson' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-12">
                <div className="sm:col-span-5 space-y-2">
                  <div className="text-[14px] font-semibold text-[#1C2B25]">这节课面向哪个班？</div>
                  <div className="grid grid-cols-3 gap-2">
                    {(['3-4', '4-5', '5-6'] as AgeGroup[]).map((ag) => (
                      <button
                        key={ag}
                        type="button"
                        aria-pressed={ageGroup === ag}
                        onClick={() => setAgeGroup(ag)}
                        className={`min-h-[42px] rounded-xl border text-[13.5px] font-semibold transition-colors ${
                          ageGroup === ag
                            ? 'border-[#2B6E57] bg-[#2B6E57] text-white'
                            : 'border-[rgba(28,43,37,0.1)] bg-[#FBF8F2] text-[#1C2B25]'
                        }`}
                      >
                        {ag === '3-4' ? '小班' : ag === '4-5' ? '中班' : '大班'}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="sm:col-span-7 space-y-2">
                  <label htmlFor={needId} className="block text-[14px] font-semibold text-[#1C2B25]">
                    班里有需要特别照顾的孩子吗？（点选下方标签或补充）
                  </label>
                  <input
                    id={needId}
                    type="text"
                    value={customNeed}
                    onChange={(e) => setCustomNeed(e.target.value)}
                    placeholder="例如：有容易推人/暴力倾向的小朋友、或怕大声响…"
                    className="min-h-[42px] w-full rounded-xl border border-[rgba(28,43,37,0.14)] bg-white px-3.5 text-[15px]"
                  />
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                {SPECIAL_NEEDS_TAGS.map((tag) => {
                  const active = selectedNeeds.includes(tag);
                  return (
                    <button
                      key={tag}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        setSelectedNeeds((prev) =>
                          prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
                        )
                      }
                      className={`min-h-[34px] rounded-lg border px-3 text-[13px] font-medium transition-colors ${
                        active
                          ? 'border-[#C96432] bg-[#FCF0E8] text-[#A2471B] font-semibold'
                          : 'border-[rgba(28,43,37,0.1)] bg-[#FBF8F2] text-[#53635C]'
                      }`}
                    >
                      {tag}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor={textAreaId} className="text-[14px] font-semibold text-[#1C2B25]">
              {mode === 'observation'
                ? `请写下或上传【${scene}】中${childAlias.trim() ? `「${childAlias.trim()}」` : '孩子'}的具体表现：`
                : '请放入您原来的教案（只保留您的教案改写，绝不凭空胡编）：'}
            </label>
            <div className="flex flex-wrap items-center gap-1.5">
              {mode === 'observation' ? (
                OBS_SAMPLES.map((s) => (
                  <button
                    key={s.label}
                    type="button"
                    onClick={() => {
                      setScene(s.scene);
                      setChildAlias(s.alias);
                      setAgeGroup(s.age);
                      setText(s.text);
                      setFormWarning('');
                    }}
                    className="inline-flex min-h-[32px] items-center gap-1 rounded-lg bg-[#EAF3F7] px-2.5 text-[12.5px] font-semibold text-[#367699] hover:bg-[#DCEAF1]"
                  >
                    <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{`示例：${s.label}`}</span>
                  </button>
                ))
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setAgeGroup('3-4');
                    setText(LESSON_SAMPLE_TEXT);
                    setFormWarning('');
                  }}
                  className="inline-flex min-h-[32px] items-center gap-1 rounded-lg bg-[#EAF3F7] px-3 text-[12.5px] font-semibold text-[#367699] hover:bg-[#DCEAF1]"
                >
                  <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                  填入小班示例教案
                </button>
              )}
            </div>
          </div>

          <textarea
            id={textAreaId}
            ref={textareaRef}
            rows={4}
            value={text}
            aria-invalid={Boolean(formWarning)}
            aria-describedby={formWarning ? errorId : undefined}
            onChange={(e) => {
              setText(e.target.value);
              if (formWarning) setFormWarning('');
            }}
            placeholder={
              mode === 'observation'
                ? '例如：今天入园跟林林打招呼时他低头抓着外婆衣角，不敢直视眼睛，叫他名字才轻声应一下……'
                : '请粘贴您的原教案（活动目标、活动准备、活动过程），或直接点击下方传 Word / 拍手写教案照片…'
            }
            className={`w-full rounded-xl border bg-[#FBF8F2] p-4 text-[16px] leading-relaxed focus:bg-white ${
              formWarning ? 'border-[#C96432]' : 'border-[rgba(28,43,37,0.14)]'
            }`}
          />

          {formWarning && (
            <p id={errorId} role="alert" className="text-[13px] font-medium text-[#A2471B]">
              {formWarning}
            </p>
          )}

          {mode === 'observation' && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[12.5px] text-[#72827B]">懒得打字可点选补充：</span>
              {QUICK_OBS_PHRASES.map((phrase) => (
                <button
                  key={phrase}
                  type="button"
                  onClick={() => {
                    setText((prev) => (prev.trim() ? `${prev.trim().replace(/[。；]$/, '')}，${phrase}。` : `${phrase}。`));
                    setFormWarning('');
                  }}
                  className="rounded-lg border border-[rgba(28,43,37,0.1)] bg-white px-2.5 py-1 text-[12.5px] text-[#53635C] hover:border-[#2B6E57] hover:text-[#2B6E57]"
                >
                  + {phrase}
                </button>
              ))}
            </div>
          )}

          {(attachmentName || ocrTip) && (
            <div className="flex items-center gap-2 rounded-xl bg-[#F5F1E7] px-3.5 py-2 text-[13px] text-[#53635C]">
              <FileText className="h-4 w-4 text-[#2B6E57] shrink-0" aria-hidden="true" />
              <span>{ocrTip || `已载入《${attachmentName}》`}</span>
            </div>
          )}

          <input ref={photoRef} type="file" accept="image/*" className="hidden" onChange={handlePhoto} />
          <input ref={fileRef} type="file" accept=".docx,.txt,.md" className="hidden" onChange={handleDoc} />

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              {mode === 'observation' && (
                <button
                  type="button"
                  onClick={() => moveStep(1)}
                  className="inline-flex min-h-[40px] items-center gap-1 rounded-xl border border-[rgba(28,43,37,0.12)] px-3.5 text-[13.5px] font-medium text-[#53635C] hover:bg-[#F5F1E7]"
                >
                  <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                  上一步
                </button>
              )}

              <button
                type="button"
                disabled={busyFile}
                onClick={() => photoRef.current?.click()}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#F5F1E7] px-3.5 text-[13.5px] font-medium text-[#1C2B25] hover:bg-[#EAE4D7]"
              >
                <Camera className="h-4 w-4 text-[#2B6E57]" aria-hidden="true" />
                拍照/选图
              </button>

              <button
                type="button"
                disabled={busyFile}
                onClick={() => fileRef.current?.click()}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#F5F1E7] px-3.5 text-[13.5px] font-medium text-[#1C2B25] hover:bg-[#EAE4D7]"
              >
                <Upload className="h-4 w-4 text-[#2B6E57]" aria-hidden="true" />
                传 Word
              </button>

              {speechSupported && (
                <button
                  type="button"
                  onClick={toggleListening}
                  className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl px-3.5 text-[13.5px] font-medium ${
                    listening ? 'bg-[#C96432] text-white' : 'bg-[#F5F1E7] text-[#1C2B25]'
                  }`}
                >
                  {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4 text-[#C96432]" />}
                  {listening ? '正在听...' : '语音记'}
                </button>
              )}
            </div>

            <button
              type="submit"
              disabled={sending || busyFile}
              className="inline-flex min-h-[46px] items-center gap-2 rounded-xl bg-[#2B6E57] px-6 text-[15px] font-semibold text-white transition-colors hover:bg-[#215744] disabled:opacity-55"
            >
              {sending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              <span>{mode === 'observation' ? '开始评估' : '生成活动建议'}</span>
            </button>
          </div>
        </form>
      )}
    </section>
  );
};
