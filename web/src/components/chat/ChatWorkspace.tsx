import React, { useEffect, useRef, useState } from 'react';
import demoCases from '@shared/data/demo_cases.json';
import type {
  AgeGroup,
  AgentStageEvent,
  CanvasArtifact,
  ChatIntent,
  ChatMessage,
  ChatSession
} from '@shared/types';
import {
  BookOpenCheck,
  Box,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  FileText,
  Loader2,
  PanelLeftOpen,
  PanelRightOpen,
  Sparkles
} from 'lucide-react';
import { BrandMark } from '../common/BrandMark';
import { ChatComposer } from './ChatComposer';

interface ChatWorkspaceProps {
  session: ChatSession;
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
  hasArtifactOpen: boolean;
  onShowArtifact: (artifact: CanvasArtifact) => void;
  sending: boolean;
  liveStages: AgentStageEvent[];
  onSendMessage: (opts: {
    text: string;
    intent: ChatIntent;
    ageGroup: AgeGroup;
    photoDataUrl?: string;
    attachmentName?: string;
  }) => void;
}

const STARTER_CARDS: Array<{
  id: string;
  intent: ChatIntent;
  ageGroup: AgeGroup;
  title: string;
  desc: string;
  icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  prompt: string;
}> = [
  {
    id: 'starter-lesson',
    intent: 'lesson-optimizer',
    ageGroup: '3-4',
    title: '帮我改一份融合教案',
    desc: '示范：小班《认识红色和黄色》，排查小纽扣误吞与静坐风险',
    icon: BookOpenCheck,
    prompt: `${demoCases.lessonPresets[0].title}\n${demoCases.lessonPresets[0].rawText}`
  },
  {
    id: 'starter-obs',
    intent: 'observation-tracker',
    ageGroup: '4-5',
    title: '帮我看一个孩子的游戏表现',
    desc: '示范：4岁小宇建构区观察，生成明天做法和温暖家长微信',
    icon: ClipboardCheck,
    prompt: `建构区观察 4岁小宇：${demoCases.observationPresets[0].rawText}`
  },
  {
    id: 'starter-toy',
    intent: 'toy-3d-studio',
    ageGroup: '3-4',
    title: '按教案出一份 3D 玩教具图纸',
    desc: '示范：防误吞多纹理触觉配对板，直出 .STL 与打印玩法单',
    icon: Box,
    prompt:
      '请帮我根据小班科学《认识红色和黄色》设计一款防误吞的“多纹理触觉感知配对板”3D 玩教具图纸，要安全大件、低成本好打印。'
  }
];

function getArtifactCardMeta(artifact: CanvasArtifact): {
  tag: string;
  title: string;
  subtitle: string;
} {
  if (artifact.module === 'lesson-optimizer') {
    return {
      tag: '融合教案已就绪',
      title: artifact.lessonTitle,
      subtitle: `保留亮点 · 改好 ${artifact.optimizedSections.length} 个课堂环节 · 支持导出 Word`
    };
  }
  if (artifact.module === 'observation-tracker') {
    return {
      tag: '因材施教方案已就绪',
      title: `${artifact.childAlias} · ${artifact.playZone}`,
      subtitle: `${artifact.partenStage.stageName} · 含五场景做法与家长微信话术`
    };
  }
  return {
    tag: '3D 玩教具图纸已就绪',
    title: artifact.toyName,
    subtitle: `${artifact.cadResult.safety.passed ? '已过国标防误吞检测' : '需放大防吞调整'} · 材料约 ¥${artifact.cadResult.costEstimate.materialCostYuan}`
  };
}

export const ChatWorkspace: React.FC<ChatWorkspaceProps> = ({
  session,
  sidebarOpen,
  onOpenSidebar,
  hasArtifactOpen,
  onShowArtifact,
  sending,
  liveStages,
  onSendMessage
}) => {
  const [inputText, setInputText] = useState('');
  const [intent, setIntent] = useState<ChatIntent>('auto');
  const [ageGroup, setAgeGroup] = useState<AgeGroup>('4-5');
  const [expandedTraceIds, setExpandedTraceIds] = useState<Record<string, boolean>>({});
  const scrollEndRef = useRef<HTMLDivElement>(null);

  const isEmpty = session.messages.length === 0;

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [session.messages.length, sending, liveStages.length]);

  const toggleTrace = (msgId: string) => {
    setExpandedTraceIds((prev) => ({ ...prev, [msgId]: !prev[msgId] }));
  };

  const handleStarterClick = (card: (typeof STARTER_CARDS)[number]) => {
    onSendMessage({
      text: card.prompt,
      intent: card.intent,
      ageGroup: card.ageGroup
    });
  };

  const handleQuickFollowUp = (text: string) => {
    if (sending) return;
    if (text.includes('《认识红色和黄色》')) {
      handleStarterClick(STARTER_CARDS[0]);
      return;
    }
    if (text.includes('小宇建构区')) {
      handleStarterClick(STARTER_CARDS[1]);
      return;
    }
    if (text.includes('直接看看防误吞')) {
      handleStarterClick(STARTER_CARDS[2]);
      return;
    }
    onSendMessage({
      text,
      intent: 'auto',
      ageGroup
    });
  };

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col bg-[#FAF9F6]">
      {/* Minimal Top Bar */}
      <header className="no-print flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[rgba(24,34,32,0.06)] px-4 sm:px-6">
        <div className="flex items-center gap-2.5 min-w-0">
          {!sidebarOpen && (
            <button
              type="button"
              onClick={onOpenSidebar}
              aria-label="展开历史对话栏"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[#52605D] hover:bg-[#EDEAE2] hover:text-[#182220]"
            >
              <PanelLeftOpen className="h-5 w-5" aria-hidden="true" />
            </button>
          )}
          <h1 className="truncate text-[15px] font-semibold text-[#182220]">
            {isEmpty ? '童融智评 · 乡村普惠幼教融合助手' : session.title}
          </h1>
        </div>

        {session.activeArtifact && !hasArtifactOpen && (
          <button
            type="button"
            onClick={() => onShowArtifact(session.activeArtifact!)}
            className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-full border border-[rgba(24,34,32,0.12)] bg-white px-3.5 text-[13.5px] font-semibold text-[#1E5641] shadow-xs hover:bg-[#E9F3EE]"
          >
            <PanelRightOpen className="h-4 w-4" aria-hidden="true" />
            <span>查看右侧成果</span>
          </button>
        )}
      </header>

      {/* Empty Welcome Screen vs Conversation Feed */}
      {isEmpty ? (
        <div className="flex-1 overflow-y-auto px-4 py-8 sm:px-6">
          <div className="mx-auto flex min-h-full max-w-[740px] flex-col justify-center space-y-7 py-4">
            <div className="text-center space-y-2.5">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-white shadow-xs border border-[rgba(24,34,32,0.08)]">
                <BrandMark className="h-9 w-9" />
              </div>
              <h2 className="font-editorial text-2xl sm:text-[28px] font-bold text-[#182220]">
                老师您好，今天想先处理哪件事？
              </h2>
              <p className="mx-auto max-w-[560px] text-[15px] text-[#52605D]">
                像平时用微信一样打字、拍照或传 Word 教案进来，我帮您改好教案、分析孩子表现，还能直接出防误吞 3D 玩教具图纸。
              </p>
            </div>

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

            {/* 3 Clear Starter Cards */}
            <div className="space-y-2.5">
              <div className="text-[13px] font-semibold text-[#6E7A77] text-center">
                不知道怎么开头？点下面任意一张试试效果
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {STARTER_CARDS.map((card) => {
                  const Icon = card.icon;
                  return (
                    <button
                      key={card.id}
                      type="button"
                      onClick={() => handleStarterClick(card)}
                      className="surface-card flex flex-col justify-between rounded-2xl p-4 text-left transition-all hover:border-[#1E5641]/40 hover:shadow-md"
                    >
                      <div className="space-y-2">
                        <div className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[#E9F3EE] text-[#1E5641]">
                          <Icon className="h-5 w-5" aria-hidden={true} />
                        </div>
                        <div className="text-[15px] font-bold text-[#182220]">{card.title}</div>
                        <p className="text-[13px] leading-relaxed text-[#52605D]">{card.desc}</p>
                      </div>
                      <div className="mt-3 inline-flex items-center gap-1 text-[13px] font-semibold text-[#1E5641]">
                        <span>点此立即体验</span>
                        <ChevronRight className="h-4 w-4" aria-hidden="true" />
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* Message Feed */}
          <div className="flex-1 overflow-y-auto px-4 py-5 sm:px-6">
            <div className={`mx-auto space-y-6 ${hasArtifactOpen ? 'max-w-[680px]' : 'max-w-[780px]'}`}>
              {session.messages.map((msg: ChatMessage) => {
                if (msg.role === 'user') {
                  return (
                    <div key={msg.id} className="flex justify-end animate-gentle-up">
                      <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-[#1E5641] px-4 py-3 text-[15px] text-white shadow-xs space-y-2">
                        {msg.photoDataUrl && (
                          <img
                            src={msg.photoDataUrl}
                            alt="老师上传的照片"
                            className="max-h-40 rounded-xl border border-white/20 object-cover"
                          />
                        )}
                        {!msg.photoDataUrl && msg.attachmentName && (
                          <div className="inline-flex items-center gap-1.5 rounded-lg bg-white/15 px-2.5 py-1 text-[13px]">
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

                return (
                  <div key={msg.id} className="flex items-start gap-3 animate-gentle-up">
                    <div className="mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white border border-[rgba(24,34,32,0.1)] shadow-2xs">
                      <Sparkles className="h-4 w-4 text-[#1E5641]" aria-hidden="true" />
                    </div>

                    <div className="min-w-0 flex-1 space-y-3">
                      {/* DeepSeek-style Collapsible Thinking Trace */}
                      {msg.stages && msg.stages.length > 0 && (
                        <div>
                          <button
                            type="button"
                            aria-expanded={traceOpen}
                            onClick={() => toggleTrace(msg.id)}
                            className="inline-flex min-h-[34px] items-center gap-2 rounded-full border border-[rgba(24,34,32,0.08)] bg-white px-3.5 text-[13px] font-medium text-[#52605D] hover:text-[#182220]"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#1E5641]" aria-hidden="true" />
                            <span className="whitespace-nowrap">
                              已完成 {msg.stages.length} 步融合分析（
                              {msg.modeUsed === 'live' ? '大模型' : '离线引擎'}）
                            </span>
                            <ChevronDown
                              className={`h-3.5 w-3.5 transition-transform ${traceOpen ? 'rotate-180' : ''}`}
                              aria-hidden="true"
                            />
                          </button>

                          {traceOpen && (
                            <div className="mt-2 rounded-2xl border border-[rgba(24,34,32,0.08)] bg-white p-3.5 text-[13px] space-y-1.5">
                              {msg.stages.map((st, idx) => (
                                <div key={`${idx}-${st.stage}-${st.status}`} className="flex items-start gap-2 text-[#52605D]">
                                  <span className="font-semibold text-[#1E5641] shrink-0">
                                    {st.name}：
                                  </span>
                                  <span>{st.summary}</span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Plain Chinese Reply */}
                      <div className="whitespace-pre-wrap text-[15px] leading-relaxed text-[#182220]">
                        {msg.content}
                      </div>

                      {/* Clickable Canvas Card */}
                      {msg.artifact && artifactMeta && (
                        <button
                          type="button"
                          onClick={() => onShowArtifact(msg.artifact!)}
                          className="surface-card flex w-full items-center justify-between gap-3 rounded-2xl p-4 text-left transition-all hover:border-[#1E5641]/45"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="text-[12.5px] font-semibold text-[#1E5641]">
                              {artifactMeta.tag}
                            </div>
                            <div className="truncate text-[15px] font-bold text-[#182220]">
                              {artifactMeta.title}
                            </div>
                            <div className="truncate text-[13px] text-[#52605D]">
                              {artifactMeta.subtitle}
                            </div>
                          </div>
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#E9F3EE] px-3 py-1.5 text-[13px] font-semibold text-[#1E5641]">
                            查看画布
                            <ChevronRight className="h-4 w-4" aria-hidden="true" />
                          </span>
                        </button>
                      )}

                      {/* Quick Follow-Up Pills */}
                      {msg.followUps && msg.followUps.length > 0 && (
                        <div className="flex flex-wrap gap-2 pt-1">
                          {msg.followUps.map((chip) => (
                            <button
                              key={chip}
                              type="button"
                              disabled={sending}
                              onClick={() => handleQuickFollowUp(chip)}
                              className="min-h-[38px] rounded-full border border-[rgba(24,34,32,0.1)] bg-white px-3.5 text-[13px] font-medium text-[#182220] transition-colors hover:border-[#1E5641] hover:bg-[#E9F3EE]/50 disabled:opacity-50"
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

              {/* Streaming Stage Indicator while waiting */}
              {sending && (
                <div className="flex items-start gap-3 animate-gentle-up" aria-live="polite">
                  <div className="mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white border border-[rgba(24,34,32,0.1)]">
                    <Loader2 className="h-4 w-4 animate-spin text-[#1E5641]" aria-hidden="true" />
                  </div>
                  <div className="surface-card flex-1 rounded-2xl p-4 space-y-2">
                    <div className="text-[14px] font-semibold text-[#182220]">
                      正在为您整理融合方案…
                    </div>
                    {liveStages.length > 0 && (
                      <div className="space-y-1 text-[13px] text-[#52605D]">
                        {liveStages.map((st, idx) => (
                          <div key={`${st.stage}-${idx}`} className="flex items-center gap-2">
                            {st.status === 'running' ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#C2572E] shrink-0" />
                            ) : (
                              <CheckCircle2 className="h-3.5 w-3.5 text-[#1E5641] shrink-0" />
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
          <div className="no-print shrink-0 border-t border-[rgba(24,34,32,0.06)] bg-[#FAF9F6] px-4 py-3 sm:px-6">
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
