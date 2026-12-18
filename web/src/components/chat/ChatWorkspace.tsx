import React, { useEffect, useRef, useState } from 'react';
import type {
  AgeGroup,
  AgentStageEvent,
  CanvasArtifact,
  ChatIntent,
  ChatMessage,
  ChatSession,
  PlayZone
} from '@shared/types';
import {
  AlertCircle,
  Bookmark,
  BookmarkCheck,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileText,
  Flag,
  Loader2,
  PanelLeftOpen,
  PanelRightOpen,
  RotateCcw,
  Square,
  Users
} from 'lucide-react';
import { exportQuickSummaryToWord } from '../../lib/exporters';
import { BrandMark } from '../common/BrandMark';
import {
  CoconutLeafCorner,
  GentleWaveFooter,
  LessonClipboardIcon,
  NotebookSketchIcon,
  WoodToyBlockIcon
} from '../common/HainanAccents';
import { RichMessageBody } from '../common/RichMessageBody';
import { AssessmentWizard, type WizardSubmitPayload } from './AssessmentWizard';
import { ChatComposer } from './ChatComposer';
import { PlanCard } from './PlanCard';
import { ClassAskCard, type ClassAskAnswer } from './ClassAskCard';
import type { AssistantRunView } from '../../lib/assistantClient';
import { Sparkles } from 'lucide-react';

/** 助手模式顶部的语境摘要（仅白话，不暴露技术字段） */
export interface AssistantContextSummary {
  classLabel?: string;
  currentChild?: string;
  recentResult?: string;
  pendingItems?: string[];
}

const ASSISTANT_QUICK_PROMPTS = [
  '帮我看一个孩子的观察记录，并给出下一步支持建议',
  '我班原教案不太好用，帮我调整一下活动环节',
  '想给家长（或祖辈）准备一段沟通话术',
  '问问我在保教工作中遇到的问题'
];

interface ChatWorkspaceProps {
  session: ChatSession;
  assistantMode?: boolean;
  assistantContext?: AssistantContextSummary;
  onAnswerClassAsk?: (sessionId: string, messageId: string, answer: ClassAskAnswer) => void;
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
  hasArtifactOpen: boolean;
  onShowArtifact: (artifact: CanvasArtifact, messageId?: string) => void;
  isMessageSaved: (message: ChatMessage) => boolean;
  isObservationSaved: (obs: import('@shared/types').ObservationOutput) => boolean;
  onSaveObservationArchive: (obs: import('@shared/types').ObservationOutput) => void;
  sending: boolean;
  sendingIntent: ChatIntent;
  liveStages: AgentStageEvent[];
  defaultAgeGroup: AgeGroup;
  onChangeDefaultAgeGroup: (age: AgeGroup) => void;
  archiveChildCount: number;
  savedPlansCount: number;
  wizardPrefill?: {
    mode: 'observation' | 'lesson';
    childAlias?: string;
    ageGroup?: AgeGroup;
    scene?: PlayZone;
  } | null;
  onConsumeWizardPrefill?: () => void;
  onOpenArchiveView: () => void;
  onOpenSavedPlansView: () => void;
  onQuickOpen3D: () => void;
  onRetryLastMessage: () => void;
  onStopGeneration: () => void;
  aiConfigured: boolean;
  onSaveToClassPlans: (msg: ChatMessage) => void;
  assistantRuns: Record<string, AssistantRunView>;
  onCancelAssistantRun: (runId: string) => void;
  onConfirmAssistantStep?: (runId: string, stepId: string, decision: 'approve' | 'cancel') => void;
  onResumeAssistantStep?: (runId: string, stepId: string, input: string) => void;
  confirmBusyStepId?: string | null;
  /** 教师点某条助手回复的“反馈”，由外层弹脱敏预览与提交 */
  onOpenFeedback?: (sessionId: string, messageId: string) => void;
  onToast: (msg: string) => void;
  onSendMessage: (opts: {
    text: string;
    intent: ChatIntent;
    ageGroup: AgeGroup;
    sceneHint?: PlayZone;
    childAliasHint?: string;
    specialNeedsNote?: string;
    photoDataUrl?: string;
    attachmentName?: string;
  }) => void;
}

const HOME_CARDS = [
  {
    id: 'obs-entry' as const,
    title: '观察记录评估',
    desc: '记录孩子今天的表现，帮您发现需要支持的地方',
    actionLabel: '开始评估',
    icon: NotebookSketchIcon,
    iconTint: 'text-[#2B6E57]'
  },
  {
    id: 'lesson-entry' as const,
    title: '生成支持建议',
    desc: '根据评估结果，调整班级活动',
    actionLabel: '生成活动建议',
    icon: LessonClipboardIcon,
    iconTint: 'text-[#2B6E57]'
  },
  {
    id: 'toy-entry' as const,
    title: '获取 3D 玩教具图纸',
    desc: '生成适合孩子的 3D 打印玩教具',
    actionLabel: '进入小工坊',
    icon: WoodToyBlockIcon,
    iconTint: 'text-[#2B6E57]'
  }
];

function getTimeOfDayGreeting(): string {
  const hour = new Date().getHours();
  if (hour >= 5 && hour < 9) return '早安，老师 · 准备迎接孩子入园';
  if (hour >= 9 && hour < 12) return '上午带班辛苦了，老师';
  if (hour >= 12 && hour < 14) return '午休整理辛苦了，老师';
  if (hour >= 14 && hour < 18) return '下午好，老师 · 放学前留一点观察随记';
  return '晚上好，老师 · 备课早些休息';
}

function getArtifactCardMeta(artifact: CanvasArtifact): {
  tag: string;
  title: string;
  subtitle: string;
} {
  if (artifact.module === 'lesson-optimizer') {
    return {
      tag: '活动调整方案已就绪',
      title: artifact.lessonTitle,
      subtitle: `保留原教案骨架 · 已微调 ${artifact.optimizedSections.length} 个环节 · 支持改字与导 Word`
    };
  }
  if (artifact.module === 'observation-tracker') {
    return {
      tag: `${artifact.gentleSupportLevel ?? '观察分析已完成'}`,
      title: `${artifact.childAlias} · ${artifact.playZone}`,
      subtitle: `${artifact.partenStage.stageName} · 含父母/祖辈双版沟通话术`
    };
  }
  return {
    tag: '玩教具小工坊图纸已就绪',
    title: artifact.toyName,
    subtitle: `${artifact.cadResult.safety.passed ? '已过国标防误吞校验 ≥35mm' : '需放大调节'} · 约 ¥${artifact.cadResult.costEstimate.materialCostYuan}`
  };
}

function getLoadingStatusText(intent: ChatIntent): string {
  if (intent === 'observation-tracker') return '正在分析观察记录…';
  if (intent === 'lesson-optimizer') return '正在整理活动调整建议…';
  if (intent === 'toy-3d-studio') return '正在生成 3D 玩教具图纸…';
  return '正在结合儿童发展参考为您整理…';
}

function getCoreReply(text: string): string {
  const clean = text.replace(/```[\s\S]*?```/g, '').replace(/\s+/g, ' ').trim();
  if (!clean) return text;
  const sentences = clean.match(/[^。！？!?；;]+[。！？!?；;]?/g) ?? [clean];
  return sentences.slice(0, 4).join('').trim();
}

export const ChatWorkspace: React.FC<ChatWorkspaceProps> = ({
  session,
  assistantMode = false,
  assistantContext,
  onAnswerClassAsk,
  sidebarOpen,
  onOpenSidebar,
  hasArtifactOpen,
  onShowArtifact,
  isMessageSaved,
  isObservationSaved,
  onSaveObservationArchive,
  sending,
  sendingIntent,
  liveStages,
  defaultAgeGroup,
  onChangeDefaultAgeGroup,
  archiveChildCount,
  savedPlansCount,
  wizardPrefill,
  onConsumeWizardPrefill,
  onOpenArchiveView,
  onOpenSavedPlansView,
  onQuickOpen3D,
  onStopGeneration,
  onRetryLastMessage,
  onSaveToClassPlans,
  assistantRuns,
  onCancelAssistantRun,
  onConfirmAssistantStep,
  onResumeAssistantStep,
  confirmBusyStepId,
  onOpenFeedback,
  onToast,
  onSendMessage,
  aiConfigured
}) => {
  const [inputText, setInputText] = useState('');
  const [intent, setIntent] = useState<ChatIntent>('auto');
  const [wizardMode, setWizardMode] = useState<'none' | 'observation' | 'lesson'>('none');
  const [expandedTraceIds, setExpandedTraceIds] = useState<Record<string, boolean>>({});
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const scrollEndRef = useRef<HTMLDivElement>(null);

  const isEmpty = session.messages.length === 0;

  useEffect(() => {
    setIntent('auto');
    if (wizardPrefill) {
      setWizardMode(wizardPrefill.mode);
    } else {
      setWizardMode('none');
    }
  }, [session.id, wizardPrefill]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [session.messages.length, sending, liveStages.length]);

  const handleWizardSubmit = (payload: WizardSubmitPayload) => {
    setWizardMode('none');
    onConsumeWizardPrefill?.();
    onChangeDefaultAgeGroup(payload.ageGroup);
    onSendMessage({
      text: payload.text,
      intent: payload.mode === 'observation' ? 'observation-tracker' : 'lesson-optimizer',
      ageGroup: payload.ageGroup,
      sceneHint: payload.sceneHint,
      childAliasHint: payload.childAliasHint,
      specialNeedsNote: payload.specialNeedsNote,
      photoDataUrl: payload.photoDataUrl,
      attachmentName: payload.attachmentName
    });
  };

  const handleCopyMessage = async (msg: ChatMessage) => {
    const blocks = msg.structuredBlocks;
    const labels = blocks?.labels ?? ['孩子表现', '可能需要的支持', '班级可以先做的一件事', '家园沟通建议'];
    const txt = blocks
      ? `${msg.content}\n\n【${labels[0]}】${blocks.behavior}\n【${labels[1]}】${blocks.support}\n【${labels[2]}】${blocks.firstAction}\n【${labels[3]}】${blocks.parentTip}`
      : msg.content;
    try {
      await navigator.clipboard.writeText(txt);
      setCopiedMsgId(msg.id);
      onToast('已复制到剪贴板，可直接粘贴到微信或 Word');
      setTimeout(() => setCopiedMsgId(null), 1800);
    } catch {
      setCopiedMsgId(null);
    }
  };

  const handleQuickFollowUp = (chipText: string) => {
    if (sending) return;
    if (chipText.includes('入园问好不直视')) {
      onSendMessage({
        text: '每天早上入园跟陈晨打招呼，他从来不敢直视老师的眼睛，只是低着头偶尔轻轻回应一声或者点点头，放完书包就自己站在门口不动。',
        intent: 'observation-tracker',
        ageGroup: '4-5',
        sceneHint: '入园问好',
        childAliasHint: '陈晨'
      });
      return;
    }
    if (chipText.includes('小宇建构区')) {
      onSendMessage({
        text: '建构区活动时，4岁小宇一个人在角落里反复把小木块和车轮排成一长排，持续15分钟。老师叫他名字两次没抬头，同伴拿走积木时大哭并双手推了对方一下。',
        intent: 'observation-tracker',
        ageGroup: '4-5',
        sceneHint: '建构区',
        childAliasHint: '小宇'
      });
      return;
    }
    if (chipText.includes('《认识红色和黄色》')) {
      onChangeDefaultAgeGroup('3-4');
      onSendMessage({
        text: '活动名称：小班科学《认识红色和黄色》\n活动目标：1.认识红色和黄色并大声说出名字；2.按颜色分塑料小纽扣。\n活动准备：小塑料纽扣若干盒（每桌一盒）。\n活动过程：讲解色卡10分钟，要求安静坐好回答；分组自己抓纽扣分类；表扬最快最响的小朋友。',
        intent: 'lesson-optimizer',
        ageGroup: '3-4',
        specialNeedsNote: /推打|攻击|抢夺/.test(chipText) ? '容易推打同伴' : undefined
      });
      return;
    }
    if (chipText.includes('直接看看防误吞')) {
      onQuickOpen3D();
      return;
    }
    onSendMessage({ text: chipText, intent: 'auto', ageGroup: defaultAgeGroup });
  };

  return (
    <div className="relative flex h-full min-w-0 flex-1 flex-col bg-[#FBF8F2]">
      {/* Clean Single-Row Workbench Header */}
      <header className="no-print relative z-10 flex h-14 shrink-0 items-center justify-between gap-2 border-b border-[rgba(28,43,37,0.08)] px-4 sm:px-6">
        <div className="flex items-center gap-2.5 min-w-0">
          {!sidebarOpen && (
            <button
              type="button"
              onClick={onOpenSidebar}
              aria-label="展开导航栏"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[#53635C] hover:bg-[#EFECE2] hover:text-[#1C2B25]"
            >
              <PanelLeftOpen className="h-5 w-5" aria-hidden="true" />
            </button>
          )}
          <h1 className="truncate text-[15px] font-semibold text-[#1C2B25]">
            {assistantMode ? '融合教研助手' : isEmpty ? '今日教研案头' : session.title}
          </h1>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* 3-Band Segmented Age Control（助手模式用班型询问卡，不重复显示年龄段） */}
          {!assistantMode && (
          <div
            role="group"
            aria-label="当前带班年龄段"
            className="inline-flex rounded-xl border border-[rgba(28,43,37,0.1)] bg-[#F5F1E7] p-0.5"
          >
            {(
              [
                ['3-4', '小班'],
                ['4-5', '中班'],
                ['5-6', '大班']
              ] as Array<[AgeGroup, string]>
            ).map(([ag, label]) => {
              const active = defaultAgeGroup === ag;
              return (
                <button
                  key={ag}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onChangeDefaultAgeGroup(ag)}
                  className={`rounded-lg px-2 sm:px-2.5 py-1 text-[12px] sm:text-[12.5px] font-semibold whitespace-nowrap transition-colors ${
                    active ? 'bg-white text-[#2B6E57] shadow-2xs' : 'text-[#53635C] hover:text-[#1C2B25]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
          )}

          {session.activeArtifact && !hasArtifactOpen && (
            <button
              type="button"
              onClick={() => onShowArtifact(session.activeArtifact!, session.activeMessageId)}
              className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-xl border border-[rgba(28,43,37,0.12)] bg-white px-3.5 text-[13.5px] font-semibold text-[#2B6E57] hover:bg-[#E5F2EC]"
            >
              <PanelRightOpen className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">展开右侧方案</span>
              <span className="sm:hidden">看方案</span>
            </button>
          )}
        </div>
      </header>

      {!aiConfigured && (
        <div className="no-print border-b border-[#C96432]/25 bg-[#FCF0E8] px-4 py-2.5 sm:px-6">
          <div className="mx-auto flex max-w-[800px] items-center gap-2 text-[13.5px] text-[#1C2B25]">
            <AlertCircle className="h-4 w-4 shrink-0 text-[#C96432]" aria-hidden="true" />
            <span>
              在线模型服务暂时没连上，现在还不能生成内容。请稍后再试；如果一直不行，请联系开发者检查服务端模型配置。
            </span>
          </div>
        </div>
      )}

      {assistantMode && (assistantContext || assistantMode) && (
        <div className="no-print border-b border-[rgba(28,43,37,0.08)] bg-[#F5F1E7]/70 px-4 py-2 sm:px-6">
          <div className="mx-auto flex max-w-[800px] flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-[#53635C]">
            <span className="inline-flex items-center gap-1 font-semibold text-[#2B6E57]">
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              助手已知
            </span>
            <span>当前班型：{assistantContext?.classLabel || '还没确认'}</span>
            {assistantContext?.currentChild && <span>当前孩子：{assistantContext.currentChild}</span>}
            {assistantContext?.recentResult && <span>最近成果：{assistantContext.recentResult}</span>}
            {assistantContext?.pendingItems && assistantContext.pendingItems.length > 0 && (
              <span className="text-[#A34A1F]">待确认：{assistantContext.pendingItems.join('、')}</span>
            )}
          </div>
        </div>
      )}

      {/* Empty Desk Home vs Active Dialogue */}
      {isEmpty && assistantMode ? (
        <div className="relative flex-1 overflow-y-auto px-4 py-6 sm:px-8">
          <CoconutLeafCorner className="absolute right-0 top-0 h-36 w-44 max-[420px]:h-20 max-[420px]:w-24" />
          <div className="relative z-10 mx-auto flex min-h-full max-w-[800px] flex-col justify-center space-y-6 py-2">
            <div className="space-y-2 text-left sm:px-1">
              <div className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-[#2B6E57]">
                <Sparkles className="h-4 w-4" aria-hidden="true" />
                融合教研助手
              </div>
              <h2 className="font-editorial text-[22px] font-bold leading-snug text-[#1C2B25] sm:text-[26px]">
                您说一句话，我来拆步骤、找依据、帮您整理好成果。
              </h2>
              <p className="text-[14px] leading-relaxed text-[#53635C]">
                可以帮您看观察记录、调整教案、准备家长话术，或回答保教工作中的问题。写成长档案、导出和发给家长的话术前，都会先请您确认。
              </p>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {ASSISTANT_QUICK_PROMPTS.map((p) => (
                <button
                  key={p}
                  type="button"
                  disabled={sending}
                  onClick={() => onSendMessage({ text: p, intent: 'auto', ageGroup: defaultAgeGroup })}
                  className="rounded-xl border border-[rgba(28,43,37,0.10)] bg-white px-4 py-3 text-left text-[14px] leading-relaxed text-[#1C2B25] transition-colors hover:border-[#2B6E57]/45 disabled:opacity-50"
                >
                  {p}
                </button>
              ))}
            </div>
            <ChatComposer
              value={inputText}
              onChange={setInputText}
              intent={intent}
              onIntentChange={setIntent}
              ageGroup={defaultAgeGroup}
              onAgeGroupChange={onChangeDefaultAgeGroup}
              sending={sending}
              onToast={onToast}
              onSubmit={(opts) => {
                setInputText('');
                setIntent('auto');
                onSendMessage({
                  text: opts.text,
                  intent,
                  ageGroup: defaultAgeGroup,
                  photoDataUrl: opts.photoDataUrl,
                  attachmentName: opts.attachmentName
                });
              }}
            />
            <div className="relative flex flex-col items-center gap-1 pb-1">
              <GentleWaveFooter className="h-6 opacity-80" />
              <p className="text-center text-[12px] leading-relaxed text-[#72827B]">让每一个孩子，都能在熟悉的班级里被看见。</p>
            </div>
          </div>
        </div>
      ) : isEmpty ? (
        <div className="relative flex-1 overflow-y-auto px-4 py-6 sm:px-8">
          <CoconutLeafCorner className="absolute right-0 top-0 h-36 w-44 max-[420px]:h-20 max-[420px]:w-24" />

          <div className="relative z-10 mx-auto flex min-h-full max-w-[800px] flex-col justify-center space-y-6 py-2">
            {/* Warm Natural Greeting (No floating AI badge pill!) */}
            <div className="space-y-2 text-left sm:px-1">
              <div className="text-[13.5px] font-semibold text-[#2B6E57]">
                {getTimeOfDayGreeting()}
              </div>
              <h2 className={`font-editorial leading-snug text-[#1C2B25] ${wizardMode !== 'none' ? 'text-[18px] font-semibold' : 'text-[22px] font-bold sm:text-[26px]'}`}>
                您好，我可以陪您一起观察孩子、分析记录，
                <br className="hidden sm:inline" />
                也可以帮您寻找适合的班级支持方法。
              </h2>
            </div>

            {wizardMode !== 'none' ? (
              <AssessmentWizard
                mode={wizardMode}
                sending={sending}
                initialAgeGroup={wizardPrefill?.ageGroup ?? defaultAgeGroup}
                initialChildAlias={wizardPrefill?.childAlias}
                initialScene={wizardPrefill?.scene}
                onCancel={() => {
                  setWizardMode('none');
                  onConsumeWizardPrefill?.();
                }}
                onSubmit={handleWizardSubmit}
              />
            ) : (
              <>
                <div className="grid grid-cols-1 gap-5 sm:grid-cols-3">
                  {HOME_CARDS.map((card) => {
                    const Icon = card.icon;
                    return (
                      <button
                        key={card.id}
                        type="button"
                        onClick={() => {
                          if (card.id === 'obs-entry') setWizardMode('observation');
                          else if (card.id === 'lesson-entry') setWizardMode('lesson');
                          else onQuickOpen3D();
                        }}
                        className="surface-card flex flex-col justify-between rounded-xl border border-[rgba(28,43,37,0.10)] bg-white p-6 text-left transition-colors hover:border-[#2B6E57]/45"
                      >
                        <div className="space-y-2.5">
                          <div className={`inline-flex h-8 w-8 items-center justify-center ${card.iconTint}`}>
                            <Icon className="h-[26px] w-[26px]" />
                          </div>
                          <div className="text-[16px] font-semibold text-[#1C2B25]">{card.title}</div>
                          <p className="text-[14px] leading-relaxed text-[#53635C]">{card.desc}</p>
                        </div>
                        <div className="mt-4 inline-flex items-center gap-1 text-[13.5px] font-semibold text-[#2B6E57]">
                          <span>{card.actionLabel}</span>
                          <ChevronRight className="h-4 w-4" aria-hidden="true" />
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Live Desk Quick Status Strip */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[rgba(28,43,37,0.08)] bg-[#F5F1E7]/85 px-4 py-2.5 text-[13px] text-[#53635C]">
                  <span className="inline-flex items-center gap-1.5">
                    <Users className="h-4 w-4 text-[#2B6E57]" aria-hidden="true" />
                    班级备忘：
                  </span>
                  <div className="flex flex-wrap items-center gap-3 max-[420px]:w-full max-[420px]:gap-1">
                    <button
                      type="button"
                      onClick={onOpenArchiveView}
                      className="font-semibold text-[#2B6E57] hover:underline"
                    >
                      已追踪 {archiveChildCount} 位孩子成长档案 →
                    </button>
                    <span className="text-[rgba(28,43,37,0.2)] max-[420px]:hidden">|</span>
                    <button
                      type="button"
                      onClick={onOpenSavedPlansView}
                      className="font-semibold text-[#367699] hover:underline"
                    >
                      已收藏 {savedPlansCount} 份班级方案 →
                    </button>
                  </div>
                </div>

                <ChatComposer
                  value={inputText}
                  onChange={setInputText}
                  intent={intent}
                  onIntentChange={setIntent}
                  ageGroup={defaultAgeGroup}
                  onAgeGroupChange={onChangeDefaultAgeGroup}
                  sending={sending}
                  onToast={onToast}
                  onSubmit={(opts) => {
                    setInputText('');
                    setIntent('auto');
                    onSendMessage({
                      text: opts.text,
                      intent,
                      ageGroup: defaultAgeGroup,
                      photoDataUrl: opts.photoDataUrl,
                      attachmentName: opts.attachmentName
                    });
                  }}
                />

                <div className="relative flex flex-col items-center gap-1 pb-1">
                  <GentleWaveFooter className="h-6 opacity-80" />
                  <p className="text-center text-[12px] leading-relaxed text-[#72827B]">让每一个孩子，都能在熟悉的班级里被看见。</p>
                </div>
              </>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-6">
            <div className={`mx-auto space-y-5 ${hasArtifactOpen ? 'max-w-[680px]' : 'max-w-[780px]'}`}>
              {session.messages.map((msg) => {
                if (msg.role === 'user') {
                  return (
                    <div key={msg.id} className="flex justify-end animate-gentle-up">
                      <div className="max-w-[85%] rounded-xl bg-[#E5F2EC] px-4 py-3 text-[15.5px] leading-relaxed text-[#1C2B25] space-y-2">
                        {msg.photoDataUrl && (
                          <img
                            src={msg.photoDataUrl}
                            alt="老师上传的照片"
                            className="max-h-40 rounded-lg object-cover"
                          />
                        )}
                        {!msg.photoDataUrl && msg.attachmentName && (
                          <div className="inline-flex items-center gap-1.5 rounded-lg bg-white/75 px-2.5 py-1 text-[13px] font-medium text-[#2B6E57]">
                            <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{msg.attachmentName}</span>
                          </div>
                        )}
                        <p className="whitespace-pre-wrap leading-relaxed">{msg.content}</p>
                      </div>
                    </div>
                  );
                }

                const traceOpen = Boolean(expandedTraceIds[msg.id]);
                const artifactMeta = msg.artifact ? getArtifactCardMeta(msg.artifact) : null;
                const blocks = msg.structuredBlocks;
                const labels = blocks?.labels ?? [
                  '孩子表现',
                  '可能需要的支持',
                  '班级可以先做的一件事',
                  '家园沟通建议'
                ];
                const isErrorReply = msg.content.startsWith('【网络或服务异常】');

                return (
                  <div key={msg.id} className="flex items-start gap-3 animate-gentle-up">
                    <div className="mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white border border-[rgba(28,43,37,0.1)] shadow-2xs">
                      <BrandMark className="h-6 w-6" />
                    </div>

                    <div className="surface-card min-w-0 flex-1 rounded-2xl p-4 sm:p-5 space-y-4">
                      {/* Partner Status Header (no robotic model badge!) */}
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(28,43,37,0.07)] pb-2.5">
                        <div className="flex items-center gap-2">
                          <span>{assistantMode || msg.assistant || msg.classAsk ? '融合教研助手' : '融合教育伙伴'}</span>
                          {onOpenFeedback && (!msg.classAsk) && (
                            <button
                              type="button"
                              onClick={() => onOpenFeedback(session.id, msg.id)}
                              aria-label="反馈这条回复"
                              className="inline-flex items-center gap-1 rounded-lg px-1.5 py-0.5 text-[12px] font-medium text-[#72827B] hover:bg-[#F5F1E7] hover:text-[#2B6E57]"
                            >
                              <Flag className="h-3 w-3" aria-hidden="true" />
                              反馈
                            </button>
                          )}
                        </div>
                        {msg.stages && msg.stages.length > 0 && (
                          <button
                            type="button"
                            aria-expanded={traceOpen}
                            onClick={() =>
                              setExpandedTraceIds((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }))
                            }
                            className="inline-flex min-h-[28px] items-center gap-1 rounded-lg bg-[#F5F1E7] px-2.5 text-[12.5px] font-medium text-[#53635C] hover:text-[#1C2B25]"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5 text-[#2B6E57]" aria-hidden="true" />
                            <span>梳理依据</span>
                            <ChevronDown
                              className={`h-3.5 w-3.5 transition-transform ${traceOpen ? 'rotate-180' : ''}`}
                              aria-hidden="true"
                            />
                          </button>
                        )}
                      </div>

                      {msg.classAsk && (
                        <ClassAskCard
                          ask={msg.classAsk}
                          disabled={sending}
                          onAnswer={(answer) => onAnswerClassAsk?.(session.id, msg.id, answer)}
                        />
                      )}

                      {traceOpen && msg.stages && (
                        <div className="rounded-xl bg-[#FBF8F2] p-3 text-[13px] space-y-1.5 border border-[rgba(28,43,37,0.07)]">
                          {msg.stages.map((st, idx) => (
                            <div key={`${idx}-${st.stage}-${st.status}`} className="text-[#53635C]">
                              <span className="font-semibold text-[#2B6E57]">{st.name}：</span>
                              <span>{st.summary}</span>
                            </div>
                          ))}
                        </div>
                      )}

                      {isErrorReply ? (
                        <div className="rounded-xl border border-[#C96432]/25 bg-[#FCF0E8] p-3.5 text-[14.5px] text-[#1C2B25] flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-center gap-2">
                            <AlertCircle className="h-5 w-5 text-[#C96432] shrink-0" aria-hidden="true" />
                            <div>
                              <span>{msg.content.replace('【网络或服务异常】', '').trim()}</span>
                              <p className="mt-1 text-[12.5px] text-[#72827B]">
                                本轮没有使用任何模板内容，右侧也不会出现半截方案。
                              </p>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={onRetryLastMessage}
                            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-[#C96432] px-3 text-[13px] font-semibold text-white hover:bg-[#AE4F22]"
                          >
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                            重试一次
                          </button>
                        </div>
                      ) : (
                        <>
                          {msg.assistant && (() => {
                            const runView = assistantRuns[msg.assistant.runId];
                            if (runView?.expired) {
                              return (
                                <div className="rounded-xl border border-[rgba(28,43,37,0.10)] bg-[#FBF8F2] p-3.5 text-[13.5px] text-[#53635C]">
                                  这个计划已经过期了，请重新发一次。
                                </div>
                              );
                            }
                            if (runView?.plan) {
                              return (
                                <PlanCard
                                  runId={msg.assistant.runId}
                                  plan={runView.plan}
                                  steps={runView.steps}
                                  runStatus={runView.runStatus}
                                  classContext={runView.classContext}
                                  stageTexts={runView.stageTexts}
                                  errorText={runView.errorText}
                                  onConfirmStep={onConfirmAssistantStep}
                                  onResumeStep={onResumeAssistantStep}
                                  confirmBusyStepId={confirmBusyStepId}
                                  onOpenArtifact={(artifact) => onShowArtifact(artifact, msg.id)}
                                  onCancel={onCancelAssistantRun}
                                />
                              );
                            }
                            return (
                              <div className="rounded-xl border border-[rgba(28,43,37,0.10)] bg-[#FBF8F2] p-3.5 text-[13.5px] text-[#53635C]">
                                正在恢复计划状态…
                              </div>
                            );
                          })()}
                          {msg.content.trim() && (
                            <RichMessageBody text={hasArtifactOpen ? getCoreReply(msg.content) : msg.content} />
                          )}
                        </>
                      )}

                      {blocks && !hasArtifactOpen && (
                        <div className="space-y-0 divide-y divide-[rgba(28,43,37,0.10)] rounded-xl border border-[rgba(28,43,37,0.10)] bg-white">
                          <div className="p-3.5">
                            <div className="text-[13px] font-semibold text-[#53635C] mb-1">{labels[0]}</div>
                            <p className="text-[14px] leading-relaxed text-[#1C2B25]">{blocks.behavior}</p>
                          </div>
                          <div className="p-3.5">
                            <div className="text-[13px] font-semibold text-[#53635C] mb-1">{labels[1]}</div>
                            <p className="text-[14px] leading-relaxed text-[#1C2B25]">{blocks.support}</p>
                          </div>
                          <div className="rounded-xl bg-[#E5F2EC]/45 p-3.5">
                            <div className="text-[13px] font-semibold text-[#2B6E57] mb-1">{labels[2]}</div>
                            <p className="text-[14px] leading-relaxed text-[#1C2B25]">{blocks.firstAction}</p>
                          </div>
                          <div className="p-3.5">
                            <div className="text-[13px] font-semibold text-[#53635C] mb-1">{labels[3]}</div>
                            <p className="text-[14px] leading-relaxed text-[#1C2B25]">{blocks.parentTip}</p>
                          </div>
                        </div>
                      )}

                      {msg.artifact && artifactMeta && hasArtifactOpen && (
                        <div className="flex items-center gap-2 rounded-lg border border-[rgba(28,43,37,0.10)] bg-[#FBF8F2] px-3 py-2 text-[13px] font-medium text-[#53635C]">
                          <FileText className="h-4 w-4 text-[#2B6E57]" aria-hidden="true" />
                          <span className="min-w-0 flex-1 truncate">已在右侧展开：{artifactMeta.title}</span>
                          <button
                            type="button"
                            onClick={() => onShowArtifact(msg.artifact!, msg.id)}
                            className="shrink-0 text-[12.5px] font-semibold text-[#2B6E57] hover:underline"
                          >
                            查看
                          </button>
                        </div>
                      )}

                      {msg.artifact && artifactMeta && !hasArtifactOpen && (
                        <button
                          type="button"
                          onClick={() => onShowArtifact(msg.artifact!, msg.id)}
                          className="flex w-full items-center justify-between gap-3 rounded-xl border border-[rgba(28,43,37,0.12)] bg-[#FBF8F2] p-3.5 text-left transition-colors hover:border-[#2B6E57]/45"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="text-[12.5px] font-semibold text-[#2B6E57]">
                              {artifactMeta.tag}
                            </div>
                            <div className="truncate text-[15px] font-semibold text-[#1C2B25]">
                              {artifactMeta.title}
                            </div>
                            <div className="truncate text-[13px] text-[#53635C]">
                              {artifactMeta.subtitle}
                            </div>
                          </div>
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#2B6E57] px-3.5 py-1.5 text-[13px] font-semibold text-white">
                            展开右侧方案
                            <ChevronRight className="h-4 w-4" aria-hidden="true" />
                          </span>
                        </button>
                      )}

                      {hasArtifactOpen ? (
                        (Boolean(msg.artifact) || Boolean(msg.structuredBlocks)) && (
                          <div className="flex flex-wrap items-center gap-2 border-t border-[rgba(28,43,37,0.07)] pt-3">
                            <button
                              type="button"
                              onClick={() => void handleCopyMessage(msg)}
                              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-[#F5F1E7] px-3 text-[13px] font-medium text-[#1C2B25] hover:bg-[#EAE4D7]"
                            >
                              {copiedMsgId === msg.id ? (
                                <Check className="h-3.5 w-3.5 text-[#2B6E57]" aria-hidden="true" />
                              ) : (
                                <Copy className="h-3.5 w-3.5 text-[#53635C]" aria-hidden="true" />
                              )}
                              {copiedMsgId === msg.id ? '已复制' : '复制话术'}
                            </button>
                          </div>
                        )
                      ) : (
                        (Boolean(msg.artifact) || Boolean(msg.structuredBlocks)) && (
                          <div className="flex flex-wrap items-center gap-2 border-t border-[rgba(28,43,37,0.07)] pt-3">
                            <button
                              type="button"
                              onClick={() => void handleCopyMessage(msg)}
                              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-[#F5F1E7] px-3 text-[13px] font-medium text-[#1C2B25] hover:bg-[#EAE4D7]"
                            >
                              {copiedMsgId === msg.id ? (
                                <Check className="h-3.5 w-3.5 text-[#2B6E57]" aria-hidden="true" />
                              ) : (
                                <Copy className="h-3.5 w-3.5 text-[#53635C]" aria-hidden="true" />
                              )}
                              {copiedMsgId === msg.id ? '已复制话术' : '复制话术'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                exportQuickSummaryToWord(
                                  session.title || '观察与支持小结',
                                  msg.structuredBlocks,
                                  msg.content
                                );
                                onToast('已导出观察支持小结 (.doc)');
                              }}
                              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-[#F5F1E7] px-3 text-[13px] font-medium text-[#1C2B25] hover:bg-[#EAE4D7]"
                            >
                              <Download className="h-3.5 w-3.5 text-[#53635C]" aria-hidden="true" />
                              导出观察小结
                            </button>
                            <button
                              type="button"
                              disabled={isMessageSaved(msg)}
                              onClick={() => onSaveToClassPlans(msg)}
                              className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium transition-colors ${
                                isMessageSaved(msg)
                                  ? 'bg-[#E5F2EC] text-[#2B6E57]'
                                  : 'bg-[#F5F1E7] text-[#1C2B25] hover:bg-[#EAE4D7]'
                              }`}
                            >
                              {isMessageSaved(msg) ? (
                                <BookmarkCheck className="h-3.5 w-3.5" aria-hidden="true" />
                              ) : (
                                <Bookmark className="h-3.5 w-3.5 text-[#367699]" aria-hidden="true" />
                              )}
                              {isMessageSaved(msg) ? '已收藏到班级方案' : '收藏到班级方案'}
                            </button>
                          </div>
                        )
                      )}

                      {msg.followUps && msg.followUps.length > 0 && (
                        <div className="flex flex-wrap gap-2 pt-1">
                          {msg.followUps.map((chip) => (
                            <button
                              key={chip}
                              type="button"
                              disabled={sending}
                              onClick={() => handleQuickFollowUp(chip)}
                              className="min-h-[34px] rounded-lg border border-[rgba(28,43,37,0.12)] bg-white px-3 text-[13px] font-medium text-[#1C2B25] transition-colors hover:border-[#2B6E57] hover:bg-[#E5F2EC]/50 disabled:opacity-50"
                            >
                              {chip}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}

              {sending && (
                <div className="flex items-start gap-3 animate-gentle-up" aria-live="polite">
                  <div className="mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white border border-[rgba(28,43,37,0.1)]">
                    <Loader2 className="h-4 w-4 animate-spin text-[#2B6E57]" aria-hidden="true" />
                  </div>
                  <div className="surface-card flex-1 rounded-2xl p-4 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[14.5px] font-semibold text-[#2B6E57]">
                        {getLoadingStatusText(sendingIntent)}
                      </span>
                      <button
                        type="button"
                        onClick={onStopGeneration}
                        className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-[rgba(28,43,37,0.14)] bg-[#FBF8F2] px-2.5 text-[12.5px] font-semibold text-[#53635C] hover:text-[#1C2B25]"
                      >
                        <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                        停止生成
                      </button>
                    </div>
                    {liveStages.length > 0 && (
                      <div className="space-y-1 text-[13px] text-[#53635C]">
                        {liveStages.map((st, idx) => (
                          <div key={`${st.stage}-${idx}`} className="flex items-center gap-2">
                            {st.status === 'running' ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#C96432] shrink-0" />
                            ) : (
                              <CheckCircle2 className="h-3.5 w-3.5 text-[#2B6E57] shrink-0" />
                            )}
                            <span>{st.name} · {st.summary}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              <div ref={scrollEndRef} />
            </div>
          </div>

          <div className="no-print shrink-0 border-t border-[rgba(28,43,37,0.08)] bg-[#FBF8F2] px-4 py-3 sm:px-6">
            <div className={`mx-auto ${hasArtifactOpen ? 'max-w-[680px]' : 'max-w-[780px]'}`}>
              <ChatComposer
                compact
                value={inputText}
                onChange={setInputText}
                intent={intent}
                onIntentChange={setIntent}
                ageGroup={defaultAgeGroup}
                onAgeGroupChange={onChangeDefaultAgeGroup}
                sending={sending}
                onToast={onToast}
                onSubmit={(opts) => {
                  setInputText('');
                  setIntent('auto');
                  onSendMessage({
                    text: opts.text,
                    intent,
                    ageGroup: defaultAgeGroup,
                    photoDataUrl: opts.photoDataUrl,
                    attachmentName: opts.attachmentName
                  });
                }}
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
};
