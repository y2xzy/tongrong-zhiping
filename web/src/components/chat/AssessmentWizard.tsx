import React, { useRef, useState } from 'react';
import mammoth from 'mammoth';
import type { AgeGroup, PlayZone } from '@shared/types';
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  FileText,
  Loader2,
  Mic,
  MicOff,
  Sparkles,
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
  onCancel: () => void;
  onSubmit: (payload: WizardSubmitPayload) => void;
}

const SCENE_OPTIONS: Array<{ value: PlayZone; label: string; hint: string }> = [
  { value: '入园问好', label: '入园问好', hint: '晨检/招呼/眼神回应' },
  { value: '进餐', label: '进餐', hint: '挑食/用勺/情绪表现' },
  { value: '午睡', label: '午睡', hint: '躺床/安抚/入睡过渡' },
  { value: '游戏活动', label: '游戏活动', hint: '建构/角色/美工/户外' },
  { value: '集体活动', label: '集体活动', hint: '上课专注与指令跟进' },
  { value: '同伴交往', label: '同伴交往', hint: '分享/轮流/推打冲突' }
];

const SPECIAL_NEEDS_TAGS = [
  '情绪冲动或容易推打同伴（暴力倾向保护）',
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
  onCancel,
  onSubmit
}) => {
  const [step, setStep] = useState<1 | 2>(1);
  const [scene, setScene] = useState<PlayZone>('入园问好');
  const [ageGroup, setAgeGroup] = useState<AgeGroup>('4-5');
  const [childAlias, setChildAlias] = useState('');
  const [text, setText] = useState('');
  const [selectedNeeds, setSelectedNeeds] = useState<string[]>([SPECIAL_NEEDS_TAGS[0]]);
  const [customNeed, setCustomNeed] = useState('');
  const [formWarning, setFormWarning] = useState('');

  const [photoDataUrl, setPhotoDataUrl] = useState<string | undefined>();
  const [attachmentName, setAttachmentName] = useState<string | undefined>();
  const [ocrTip, setOcrTip] = useState('');
  const [busyFile, setBusyFile] = useState(false);

  const fileRef = useRef<HTMLInputElement>(null);
  const photoRef = useRef<HTMLInputElement>(null);

  const { supported: speechSupported, listening, toggleListening } = useSpeechInput((t) => {
    setText((prev) => (prev.trim() ? `${prev.trim()}\n${t}` : t));
  });

  const handlePhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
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
      if (res.ok && res.text) setText(res.text);
      setOcrTip(res.message);
    } finally {
      setBusyFile(false);
      e.target.value = '';
    }
  };

  const handleDoc = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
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
    } catch {
      setOcrTip('Word 读取失败，请另存为 .docx 或直接粘贴文字。');
    } finally {
      setBusyFile(false);
      e.target.value = '';
    }
  };

  const handleFinalSubmit = () => {
    if (!text.trim() && !photoDataUrl) {
      setFormWarning(
        mode === 'observation'
          ? '请先输入或上传一段孩子的日常/游戏观察记录，也可以点上方“示例记录”试试。'
          : '请先放入您原来的教案内容（粘贴文字、上传 Word 或拍照），我才不会脱离课堂胡乱编写。'
      );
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
      className="surface-card rounded-3xl p-5 sm:p-6 space-y-5 animate-gentle-up"
    >
      {/* Top Progress Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[rgba(26,40,36,0.08)] pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-[#3E82A6]">
            {mode === 'observation' ? (
              <>
                <span className={step === 1 ? 'text-[#2E735C] font-bold' : ''}>1. 选场景与班型</span>
                <span>→</span>
                <span className={step === 2 ? 'text-[#2E735C] font-bold' : ''}>2. 观察记录</span>
                <span>→</span>
                <span>3. 支持方案</span>
              </>
            ) : (
              <>
                <span className="text-[#2E735C] font-bold">放入原教案</span>
                <span>→</span>
                <span>结合班内特需调整</span>
                <span>→</span>
                <span>带进班的活动方案</span>
              </>
            )}
          </div>
          <h3 className="text-[18px] font-bold text-[#1A2824]">
            {mode === 'observation' ? '观察记录评估' : '生成班级活动支持建议'}
          </h3>
        </div>

        <button
          type="button"
          onClick={onCancel}
          className="inline-flex min-h-[36px] items-center gap-1 rounded-full px-3 text-[13px] font-medium text-[#53635E] hover:bg-[#F6F3EC]"
        >
          <X className="h-4 w-4" aria-hidden="true" />
          返回首页
        </button>
      </div>

      {/* Observation Step 1 */}
      {mode === 'observation' && step === 1 && (
        <div className="space-y-5">
          <div className="space-y-2.5">
            <div className="text-[14px] font-semibold text-[#1A2824]">
              这段观察发生在哪个场景？（支持一日生活与游戏）
            </div>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              {SCENE_OPTIONS.map((opt) => {
                const active = scene === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setScene(opt.value)}
                    className={`rounded-2xl border p-3 text-left transition-colors ${
                      active
                        ? 'border-[#2E735C] bg-[#E6F3EC] text-[#153329]'
                        : 'border-[rgba(26,40,36,0.1)] bg-[#FBF9F4] text-[#1A2824] hover:bg-[#F4F1E8]'
                    }`}
                  >
                    <div className="text-[14.5px] font-bold">{opt.label}</div>
                    <div className="text-[12.5px] text-[#53635E] mt-0.5">{opt.hint}</div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <div className="text-[14px] font-semibold text-[#1A2824]">孩子在哪个班？</div>
              <div className="grid grid-cols-3 gap-2">
                {(['3-4', '4-5', '5-6'] as AgeGroup[]).map((ag) => (
                  <button
                    key={ag}
                    type="button"
                    aria-pressed={ageGroup === ag}
                    onClick={() => setAgeGroup(ag)}
                    className={`min-h-[42px] rounded-xl border text-[13.5px] font-semibold transition-colors ${
                      ageGroup === ag
                        ? 'border-[#2E735C] bg-[#2E735C] text-white'
                        : 'border-[rgba(26,40,36,0.1)] bg-[#FBF9F4] text-[#1A2824]'
                    }`}
                  >
                    {ag === '3-4' ? '小班' : ag === '4-5' ? '中班' : '大班'}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <label htmlFor="wiz-alias" className="block text-[14px] font-semibold text-[#1A2824]">
                幼儿小名或化名（选填，留空自动从记录识别）
              </label>
              <input
                id="wiz-alias"
                type="text"
                value={childAlias}
                onChange={(e) => setChildAlias(e.target.value)}
                placeholder="例如：陈晨、糖糖（保护隐私建议用化名）"
                className="min-h-[42px] w-full rounded-xl border border-[rgba(26,40,36,0.14)] bg-white px-3.5 text-[14.5px]"
              />
            </div>
          </div>

          <div className="flex justify-end pt-1">
            <button
              type="button"
              onClick={() => setStep(2)}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-full bg-[#2E735C] px-6 text-[14.5px] font-semibold text-white hover:bg-[#245B49]"
            >
              下一步：放进观察记录
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* Observation Step 2 OR Lesson Guided Form */}
      {(mode === 'lesson' || step === 2) && (
        <div className="space-y-4">
          {mode === 'lesson' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-12">
                <div className="sm:col-span-5 space-y-2">
                  <div className="text-[14px] font-semibold text-[#1A2824]">这节课面向哪个班？</div>
                  <div className="grid grid-cols-3 gap-2">
                    {(['3-4', '4-5', '5-6'] as AgeGroup[]).map((ag) => (
                      <button
                        key={ag}
                        type="button"
                        aria-pressed={ageGroup === ag}
                        onClick={() => setAgeGroup(ag)}
                        className={`min-h-[42px] rounded-xl border text-[13.5px] font-semibold transition-colors ${
                          ageGroup === ag
                            ? 'border-[#2E735C] bg-[#2E735C] text-white'
                            : 'border-[rgba(26,40,36,0.1)] bg-[#FBF9F4] text-[#1A2824]'
                        }`}
                      >
                        {ag === '3-4' ? '小班' : ag === '4-5' ? '中班' : '大班'}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="sm:col-span-7 space-y-2">
                  <label htmlFor="wiz-need" className="block text-[14px] font-semibold text-[#1A2824]">
                    班里有需要特别照顾的孩子吗？（可选勾选或补充）
                  </label>
                  <input
                    id="wiz-need"
                    type="text"
                    value={customNeed}
                    onChange={(e) => setCustomNeed(e.target.value)}
                    placeholder="例如：有容易打人/暴力倾向的小朋友、或者不说话坐不住..."
                    className="min-h-[42px] w-full rounded-xl border border-[rgba(26,40,36,0.14)] bg-white px-3.5 text-[14.5px]"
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
                      className={`min-h-[34px] rounded-full border px-3 text-[13px] font-medium transition-colors ${
                        active
                          ? 'border-[#D66F3A] bg-[#FDF1EA] text-[#A84D1E] font-semibold'
                          : 'border-[rgba(26,40,36,0.1)] bg-[#FBF9F4] text-[#53635E]'
                      }`}
                    >
                      {tag}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Examples Strip */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[14px] font-semibold text-[#1A2824]">
              {mode === 'observation'
                ? `请写下或上传【${scene}】中孩子的真实表现：`
                : '请先放入您原来的教案（只在您的教案基础上改，绝不凭空编造）：'}
            </span>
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
                    className="inline-flex min-h-[32px] items-center gap-1 rounded-full bg-[#EBF4F8] px-3 text-[12.5px] font-semibold text-[#3E82A6] hover:bg-[#DCECF4]"
                  >
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{`示例：${s.label}`}</span>
                  </button>
                ))
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setAgeGroup('3-4');
                    setText(LESSON_SAMPLE_TEXT);
                    setSelectedNeeds([SPECIAL_NEEDS_TAGS[0], SPECIAL_NEEDS_TAGS[2]]);
                    setFormWarning('');
                  }}
                  className="inline-flex min-h-[32px] items-center gap-1 rounded-full bg-[#EBF4F8] px-3 text-[12.5px] font-semibold text-[#3E82A6] hover:bg-[#DCECF4]"
                >
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  填入示例教案（含冲动孩子）
                </button>
              )}
            </div>
          </div>

          <textarea
            rows={4}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              if (formWarning) setFormWarning('');
            }}
            placeholder={
              mode === 'observation'
                ? '例如：今天入园跟陈晨打招呼时他低头不敢直视，叫他名字偶尔才轻声答应……'
                : '请粘贴您的原教案（活动目标、活动准备、活动过程），或直接点击下方上传 Word / 拍手写教案照片…'
            }
            className="w-full rounded-2xl border border-[rgba(26,40,36,0.14)] bg-[#FBF9F4] p-4 text-[15.5px] leading-relaxed focus:bg-white"
          />

          {(attachmentName || ocrTip) && (
            <div className="flex items-center gap-2 rounded-xl bg-[#F6F3EC] px-3.5 py-2 text-[13px] text-[#53635E]">
              <FileText className="h-4 w-4 text-[#2E735C] shrink-0" />
              <span>{ocrTip || `已载入《${attachmentName}》`}</span>
            </div>
          )}

          {formWarning && (
            <div className="rounded-xl bg-[#FDF1EA] px-4 py-2.5 text-[13.5px] font-medium text-[#B94A1E]">
              {formWarning}
            </div>
          )}

          <input ref={photoRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={handlePhoto} />
          <input ref={fileRef} type="file" accept=".docx,.txt,.md" className="hidden" onChange={handleDoc} />

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              {mode === 'observation' && (
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="inline-flex min-h-[40px] items-center gap-1 rounded-full border border-[rgba(26,40,36,0.12)] px-3.5 text-[13.5px] font-medium text-[#53635E] hover:bg-[#F6F3EC]"
                >
                  <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                  上一步
                </button>
              )}

              <button
                type="button"
                disabled={busyFile}
                onClick={() => photoRef.current?.click()}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full bg-[#F6F3EC] px-3.5 text-[13.5px] font-medium text-[#1A2824] hover:bg-[#EAE5D9]"
              >
                <Camera className="h-4 w-4 text-[#2E735C]" aria-hidden="true" />
                拍照识字
              </button>

              <button
                type="button"
                disabled={busyFile}
                onClick={() => fileRef.current?.click()}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full bg-[#F6F3EC] px-3.5 text-[13.5px] font-medium text-[#1A2824] hover:bg-[#EAE5D9]"
              >
                <Upload className="h-4 w-4 text-[#2E735C]" aria-hidden="true" />
                传 Word
              </button>

              {speechSupported && (
                <button
                  type="button"
                  onClick={toggleListening}
                  className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-full px-3.5 text-[13.5px] font-medium ${
                    listening ? 'bg-[#D66F3A] text-white' : 'bg-[#F6F3EC] text-[#1A2824]'
                  }`}
                >
                  {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4 text-[#D66F3A]" />}
                  {listening ? '正在听...' : '语音说'}
                </button>
              )}
            </div>

            <button
              type="button"
              disabled={sending || busyFile}
              onClick={handleFinalSubmit}
              className="inline-flex min-h-[46px] items-center gap-2 rounded-full bg-[#2E735C] px-6 text-[15px] font-semibold text-white transition-colors hover:bg-[#245B49] disabled:opacity-55"
            >
              {sending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              <span>{mode === 'observation' ? '开始评估' : '生成活动建议'}</span>
            </button>
          </div>
        </div>
      )}
    </section>
  );
};
