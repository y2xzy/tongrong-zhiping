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
  Bookmark,
  BookmarkCheck,
  Box,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Copy,
  Download,
  FileText,
  Lightbulb,
  Loader2,
  PanelLeftOpen,
  PanelRightOpen
} from 'lucide-react';
import { exportQuickSummaryToWord } from '../../lib/exporters';
import { BrandMark } from '../common/BrandMark';
import { CoconutLeafCorner } from '../common/HainanAccents';
import { AssessmentWizard, type WizardSubmitPayload } from './AssessmentWizard';
import { ChatComposer } from './ChatComposer';

interface ChatWorkspaceProps {
  session: ChatSession;
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
  hasArtifactOpen: boolean;
  onShowArtifact: (artifact: CanvasArtifact) => void;
  sending: boolean;
  liveStages: AgentStageEvent[];
  onQuickOpen3D: () => void;
  onSaveToClassPlans: (msg: ChatMessage) => void;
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
    actionLabel: '进入评估',
    icon: ClipboardCheck,
    tint: 'bg-[#E6F3EC] text-[#2E735C]'
  },
  {
    id: 'lesson-entry' as const,
    title: '生成支持建议',
    desc: '放入原教案或结合观察，调整适合班级的活动',
    actionLabel: '调整活动',
    icon: Lightbulb,
    tint: 'bg-[#FDF1EA] text-[#D66F3A]'
  },
  {
    id: 'toy-entry' as const,
    title: '获取 3D 玩教具图纸',
    desc: '生成适合孩子的 3D 打印玩教具',
    actionLabel: '进入小工坊',
    icon: Box,
    tint: 'bg-[#EBF4F8] text-[#3E82A6]'
  }
];

function getArtifactCardMeta(artifact: CanvasArtifact): {
  tag: string;
  title: string;
  subtitle: string;
} {
  if (artifact.module === 'lesson-optimizer') {
    return {
      tag: '活动调整方案已就绪',
      title: artifact.lessonTitle,
      subtitle: `保留原教案亮点 · 已优化 ${artifact.optimizedSections.length} 个环节 · 支持导出 Word`
    };
  }
  if (artifact.module === 'observation-tracker') {
    return {
      tag: `${artifact.gentleSupportLevel ?? '评估已完成'}`,
      title: `${artifact.childAlias} · ${artifact.playZone}`,
      subtitle: `${artifact.partenStage.stageName} · 含家长沟通话术与成长档案`
    };
  }
  return {
    tag: '玩教具小工坊图纸已就绪',
    title: artifact.toyName,
    subtitle: `${artifact.cadResult.safety.passed ? '通过防误吞安全线' : '需放大调节'} · 约 ¥${artifact.cadResult.costEstimate.materialCostYuan}`
  };
}

function getLoadingStatusText(intent: ChatIntent): string {
  if (intent === 'observation-tracker') return '正在分析观察记录…';
  if (intent === 'lesson-optimizer') return '正在整理活动调整建议…';
  if (intent === 'toy-3d-studio') return '正在生成 3D 玩教具图纸…';
  return '正在结合儿童发展参考为您整理…';
}

function renderFormattedText(text: string): React.ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-[#1A2824]">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export const ChatWorkspace: React.FC<ChatWorkspaceProps> = ({
  session,
  sidebarOpen,
  onOpenSidebar,
  hasArtifactOpen,
  onShowArtifact,
  sending,
  liveStages,
  onQuickOpen3D,
  onSaveToClassPlans,
  onSendMessage
}) => {
  const [inputText, setInputText] = useState('');
  const [intent, setIntent] = useState<ChatIntent>('auto');
  const [ageGroup, setAgeGroup] = useState<AgeGroup>('4-5');
  const [wizardMode, setWizardMode] = useState<'none' | 'observation' | 'lesson'>('none');
  const [expandedTraceIds, setExpandedTraceIds] = useState<Record<string, boolean>>({});
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const scrollEndRef = useRef<HTMLDivElement>(null);

  const isEmpty = session.messages.length === 0;

  useEffect(() => {
    setWizardMode('none');
  }, [session.id]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [session.messages.length, sending, liveStages.length]);

  const handleWizardSubmit = (payload: WizardSubmitPayload) => {
    setWizardMode('none');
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
      onSendMessage({
        text: '活动名称：小班科学《认识红色和黄色》\n活动目标：1.认识红色和黄色并大声说出名字；2.按颜色分塑料小纽扣。\n活动准备：小塑料纽扣若干盒（每桌一盒）。\n活动过程：讲解色卡10分钟，要求安静坐好回答；分组自己抓纽扣分类；表扬最快最响的小朋友。',
        intent: 'lesson-optimizer',
        ageGroup: '3-4',
        specialNeedsNote: '情绪冲动或容易推打同伴（暴力倾向保护）'
      });
      return;
    }
    if (chipText.includes('直接看看防误吞')) {
      onQuickOpen3D();
      return;
    }
    onSendMessage({ text: chipText, intent: 'auto', ageGroup });
  };

  return (
    <div className="relative flex h-full min-w-0 flex-1 flex-col bg-[#FBF9F4]">
      {/* Subtle Top Header */}
      <header className="no-print relative z-10 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[rgba(26,40,36,0.07)] px-4 sm:px-6">
        <div className="flex items-center gap-2.5 min-w-0">
          {!sidebarOpen && (
            <button
              type="button"
              onClick={onOpenSidebar}
              aria-label="展开导航栏"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[#53635E] hover:bg-[#EFECE2] hover:text-[#1A2824]"
            >
              <PanelLeftOpen className="h-5 w-5" aria-hidden="true" />
            </button>
          )}
          <h1 className="truncate text-[15px] font-semibold text-[#1A2824]">
            {isEmpty ? '童融智评 · 融合教育伙伴' : session.title}
          </h1>
        </div>

        {session.activeArtifact && !hasArtifactOpen && (
          <button
            type="button"
            onClick={() => onShowArtifact(session.activeArtifact!)}
            className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-full border border-[rgba(26,40,36,0.12)] bg-white px-3.5 text-[13.5px] font-semibold text-[#2E735C] hover:bg-[#E6F3EC]"
          >
            <PanelRightOpen className="h-4 w-4" aria-hidden="true" />
            <span>查看右侧详情</span>
          </button>
        )}
      </header>

      {/* Empty Home State vs Active Conversation */}
      {isEmpty ? (
        <div className="relative flex-1 overflow-y-auto px-4 py-7 sm:px-8">
          <CoconutLeafCorner className="absolute right-0 top-0 h-36 w-44" />

          <div className="relative z-10 mx-auto flex min-h-full max-w-[780px] flex-col justify-center space-y-7 py-2">
            {/* Partner Greeting */}
            <div className="text-center space-y-3">
              <div className="mx-auto inline-flex items-center gap-2.5 rounded-full border border-[rgba(26,40,36,0.08)] bg-white px-4 py-1.5 shadow-2xs">
                <BrandMark className="h-7 w-7" />
                <span className="text-[13.5px] font-semibold text-[#2E735C]">童融智评 · 融合教育伙伴</span>
              </div>

              <h2 className="font-editorial mx-auto max-w-[600px] text-[22px] sm:text-[26px] font-bold leading-snug text-[#1A2824]">
                您好，我可以陪您一起观察孩子、分析记录，也可以帮您寻找适合的班级支持方法。
              </h2>
            </div>

            {/* Wizard Mode OR 3 Primary Entry Cards + Bottom Prompt Box */}
            {wizardMode !== 'none' ? (
              <AssessmentWizard
                mode={wizardMode}
                sending={sending}
                onCancel={() => setWizardMode('none')}
                onSubmit={handleWizardSubmit}
              />
            ) : (
              <>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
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
                        className="surface-card flex flex-col justify-between rounded-2xl p-5 text-left transition-all hover:border-[#2E735C]/45 hover:shadow-md"
                      >
                        <div className="space-y-2.5">
                          <div className={`inline-flex h-10 w-10 items-center justify-center rounded-xl ${card.tint}`}>
                            <Icon className="h-5 w-5" aria-hidden={true} />
                          </div>
                          <div className="text-[16px] font-bold text-[#1A2824]">{card.title}</div>
                          <p className="text-[14px] leading-relaxed text-[#53635E]">{card.desc}</p>
                        </div>
                        <div className="mt-4 inline-flex items-center gap-1 text-[13.5px] font-semibold text-[#2E735C]">
                          <span>{card.actionLabel}</span>
                          <ChevronRight className="h-4 w-4" aria-hidden="true" />
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Familiar Dialogue Box Underneath */}
                <div className="space-y-2">
                  <ChatComposer
                    value={inputText}
                    onChange={setInputText}
                    intent={intent}
                    onIntentChange={setIntent}
                    ageGroup={ageGroup}
                    onAgeGroupChange={setAgeGroup}
                    sending={sending}
                    onSubmit={(opts) => {
                      setInputText('');
                      onSendMessage({
                        text: opts.text,
                        intent,
                        ageGroup,
                        photoDataUrl: opts.photoDataUrl,
                        attachmentName: opts.attachmentName
                      });
                    }}
                  />
                </div>
              </>
            )}
          </div>
        </div>
      ) : (
        <>
          {/* Active Conversation Feed */}
          <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-6">
            <div className={`mx-auto space-y-6 ${hasArtifactOpen ? 'max-w-[680px]' : 'max-w-[780px]'}`}>
              {session.messages.map((msg) => {
                if (msg.role === 'user') {
                  return (
                    <div key={msg.id} className="flex justify-end animate-gentle-up">
                      <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-[#E6F3EC] border border-[#2E735C]/15 px-4 py-3 text-[15.5px] text-[#153329] space-y-2">
                        {msg.photoDataUrl && (
                          <img
                            src={msg.photoDataUrl}
                            alt="老师上传的照片"
                            className="max-h-40 rounded-xl border border-[#2E735C]/20 object-cover"
                          />
                        )}
                        {!msg.photoDataUrl && msg.attachmentName && (
                          <div className="inline-flex items-center gap-1.5 rounded-lg bg-white/75 px-2.5 py-1 text-[13px] font-medium text-[#2E735C]">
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

                return (
                  <div key={msg.id} className="flex items-start gap-3 animate-gentle-up">
                    <div className="mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white border border-[rgba(26,40,36,0.1)] shadow-2xs">
                      <BrandMark className="h-6 w-6" />
                    </div>

                    {/* White Partner Reply Card */}
                    <div className="surface-card min-w-0 flex-1 rounded-2xl p-4 sm:p-5 space-y-4">
                      {/* Partner Status + Collapsible Thinking Strip */}
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(26,40,36,0.07)] pb-2.5">
                        <span className="inline-flex items-center gap-2 text-[13.5px] font-semibold text-[#2E735C]">
                          <span>融合教育伙伴</span>
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-[12px] font-medium ${
                              msg.modeUsed === 'live'
                                ? 'bg-[#E6F3EC] text-[#2E735C]'
                                : 'bg-[#F6F3EC] text-[#53635E]'
                            }`}
                          >
                            {msg.modeUsed === 'live' ? '在线大模型回复' : '离线循证兜底'}
                          </span>
                        </span>
                        {msg.stages && msg.stages.length > 0 && (
                          <button
                            type="button"
                            aria-expanded={traceOpen}
                            onClick={() =>
                              setExpandedTraceIds((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }))
                            }
                            className="inline-flex min-h-[30px] items-center gap-1.5 rounded-full bg-[#F6F3EC] px-3 text-[12.5px] font-medium text-[#53635E] hover:text-[#1A2824]"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5 text-[#2E735C]" aria-hidden="true" />
                            <span>分析过程</span>
                            <ChevronDown
                              className={`h-3.5 w-3.5 transition-transform ${traceOpen ? 'rotate-180' : ''}`}
                              aria-hidden="true"
                            />
                          </button>
                        )}
                      </div>

                      {traceOpen && msg.stages && (
                        <div className="rounded-xl bg-[#FBF9F4] p-3 text-[13px] space-y-1.5 border border-[rgba(26,40,36,0.06)]">
                          {msg.stages.map((st, idx) => (
                            <div key={`${idx}-${st.stage}-${st.status}`} className="text-[#53635E]">
                              <span className="font-semibold text-[#2E735C]">{st.name}：</span>
                              <span>{st.summary}</span>
                            </div>
                          ))}
                        </div>
                      )}

                      <p className="whitespace-pre-wrap text-[15.5px] leading-relaxed text-[#1A2824]">
                        {renderFormattedText(msg.content)}
                      </p>

                      {/* Auto-Structured 4 Actionable Sections */}
                      {blocks && (
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div className="rounded-xl bg-[#FBF9F4] p-3.5 border border-[rgba(26,40,36,0.07)]">
                            <div className="text-[13px] font-bold text-[#2E735C] mb-1">{labels[0]}</div>
                            <p className="text-[14px] leading-relaxed text-[#1A2824]">{blocks.behavior}</p>
                          </div>
                          <div className="rounded-xl bg-[#FDF1EA]/70 p-3.5 border border-[#D66F3A]/15">
                            <div className="text-[13px] font-bold text-[#D66F3A] mb-1">{labels[1]}</div>
                            <p className="text-[14px] leading-relaxed text-[#1A2824]">{blocks.support}</p>
                          </div>
                          <div className="rounded-xl bg-[#E6F3EC]/55 p-3.5 border border-[#2E735C]/15">
                            <div className="text-[13px] font-bold text-[#2E735C] mb-1">{labels[2]}</div>
                            <p className="text-[14px] leading-relaxed text-[#1A2824]">{blocks.firstAction}</p>
                          </div>
                          <div className="rounded-xl bg-[#EBF4F8]/70 p-3.5 border border-[#3E82A6]/15">
                            <div className="text-[13px] font-bold text-[#3E82A6] mb-1">{labels[3]}</div>
                            <p className="text-[14px] leading-relaxed text-[#1A2824]">{blocks.parentTip}</p>
                          </div>
                        </div>
                      )}

                      {/* Canvas Preview Link */}
                      {msg.artifact && artifactMeta && (
                        <button
                          type="button"
                          onClick={() => onShowArtifact(msg.artifact!)}
                          className="flex w-full items-center justify-between gap-3 rounded-2xl border border-[rgba(26,40,36,0.1)] bg-[#FBF9F4] p-3.5 text-left transition-colors hover:border-[#2E735C]/45 hover:bg-[#F4F8F6]"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="text-[12.5px] font-semibold text-[#2E735C]">
                              {artifactMeta.tag}
                            </div>
                            <div className="truncate text-[15px] font-bold text-[#1A2824]">
                              {artifactMeta.title}
                            </div>
                            <div className="truncate text-[13px] text-[#53635E]">
                              {artifactMeta.subtitle}
                            </div>
                          </div>
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#2E735C] px-3.5 py-1.5 text-[13px] font-semibold text-white">
                            打开详情
                            <ChevronRight className="h-4 w-4" aria-hidden="true" />
                          </span>
                        </button>
                      )}

                      {/* Practical Bottom Actions: Copy / Export / Favorite */}
                      {(Boolean(msg.artifact) || Boolean(msg.structuredBlocks)) && (
                        <div className="flex flex-wrap items-center gap-2 border-t border-[rgba(26,40,36,0.07)] pt-3">
                          <button
                            type="button"
                            onClick={() => void handleCopyMessage(msg)}
                            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full bg-[#F6F3EC] px-3 text-[13px] font-medium text-[#1A2824] hover:bg-[#EAE5D9]"
                          >
                            {copiedMsgId === msg.id ? (
                              <Check className="h-3.5 w-3.5 text-[#2E735C]" aria-hidden="true" />
                            ) : (
                              <Copy className="h-3.5 w-3.5 text-[#53635E]" aria-hidden="true" />
                            )}
                            {copiedMsgId === msg.id ? '已复制建议' : '复制建议'}
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              exportQuickSummaryToWord(
                                session.title || '观察与支持小结',
                                msg.structuredBlocks,
                                msg.content
                              )
                            }
                            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full bg-[#F6F3EC] px-3 text-[13px] font-medium text-[#1A2824] hover:bg-[#EAE5D9]"
                          >
                            <Download className="h-3.5 w-3.5 text-[#53635E]" aria-hidden="true" />
                            导出观察小结
                          </button>

                          <button
                            type="button"
                            disabled={msg.savedToFavorites}
                            onClick={() => onSaveToClassPlans(msg)}
                            className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-3 text-[13px] font-medium transition-colors ${
                              msg.savedToFavorites
                                ? 'bg-[#E6F3EC] text-[#2E735C]'
                                : 'bg-[#F6F3EC] text-[#1A2824] hover:bg-[#EAE5D9]'
                            }`}
                          >
                            {msg.savedToFavorites ? (
                              <BookmarkCheck className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : (
                              <Bookmark className="h-3.5 w-3.5 text-[#3E82A6]" aria-hidden="true" />
                            )}
                            {msg.savedToFavorites ? '已收藏到班级方案' : '收藏到班级方案'}
                          </button>
                        </div>
                      )}

                      {/* Follow-Up Suggestions */}
                      {msg.followUps && msg.followUps.length > 0 && (
                        <div className="flex flex-wrap gap-2 pt-1">
                          {msg.followUps.map((chip) => (
                            <button
                              key={chip}
                              type="button"
                              disabled={sending}
                              onClick={() => handleQuickFollowUp(chip)}
                              className="min-h-[36px] rounded-full border border-[rgba(26,40,36,0.12)] bg-white px-3.5 text-[13px] font-medium text-[#1A2824] transition-colors hover:border-[#2E735C] hover:bg-[#E6F3EC]/60 disabled:opacity-50"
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
                  <div className="mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white border border-[rgba(26,40,36,0.1)]">
                    <Loader2 className="h-4 w-4 animate-spin text-[#2E735C]" aria-hidden="true" />
                  </div>
                  <div className="surface-card flex-1 rounded-2xl p-4 space-y-2">
                    <div className="text-[14.5px] font-semibold text-[#2E735C]">
                      {getLoadingStatusText(intent)}
                    </div>
                    {liveStages.length > 0 && (
                      <div className="space-y-1 text-[13px] text-[#53635E]">
                        {liveStages.map((st, idx) => (
                          <div key={`${st.stage}-${idx}`} className="flex items-center gap-2">
                            {st.status === 'running' ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D66F3A] shrink-0" />
                            ) : (
                              <CheckCircle2 className="h-3.5 w-3.5 text-[#2E735C] shrink-0" />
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

          {/* Persistent Bottom Composer */}
          <div className="no-print shrink-0 border-t border-[rgba(26,40,36,0.07)] bg-[#FBF9F4] px-4 py-3 sm:px-6">
            <div className={`mx-auto ${hasArtifactOpen ? 'max-w-[680px]' : 'max-w-[780px]'}`}>
              <ChatComposer
                compact
                value={inputText}
                onChange={setInputText}
                intent={intent}
                onIntentChange={setIntent}
                ageGroup={ageGroup}
                onAgeGroupChange={setAgeGroup}
                sending={sending}
                onSubmit={(opts) => {
                  setInputText('');
                  onSendMessage({
                    text: opts.text,
                    intent,
                    ageGroup,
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
