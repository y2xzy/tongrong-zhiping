import React, { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import demoCases from '@shared/data/demo_cases.json';
import { runToy3DOffline } from '@shared/agent/offlineEngine';
import type {
  AgeGroup,
  AgentStageEvent,
  CanvasArtifact,
  ChatIntent,
  ChatMessage,
  ChatSession,
  ChildArchiveRecord,
  CustomPromptMap,
  InteractionLogEntry,
  KnowledgeEntry,
  LLMConfig,
  ObservationOutput,
  Toy3DInput
} from '@shared/types';
import { Loader2 } from 'lucide-react';
import { executeChatTurn, testBackendHealth } from './lib/agentClient';
import {
  hasSavedLLMConfig,
  loadChatSessions,
  loadChildArchives,
  loadCustomKnowledge,
  loadCustomPrompts,
  loadInteractionLogs,
  loadLLMConfig,
  saveChatSessions,
  saveChildArchives,
  saveCustomKnowledge,
  saveCustomPrompts,
  saveInteractionLogs,
  saveLLMConfig
} from './lib/storage';
import { ArtifactCanvas } from './components/canvas/ArtifactCanvas';
import { ChatWorkspace } from './components/chat/ChatWorkspace';
import { SidebarRail, type ActiveWorkspaceView } from './components/chat/SidebarRail';
import { SettingsModal } from './components/common/SettingsModal';

const ChildArchiveView = lazy(() =>
  import('./components/archive/ChildArchiveView').then((m) => ({ default: m.ChildArchiveView }))
);
const JudgeStudioView = lazy(() =>
  import('./components/studio/JudgeStudioView').then((m) => ({ default: m.JudgeStudioView }))
);

function createEmptySession(): ChatSession {
  return {
    id: `chat-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: '新教研对话',
    updatedAt: Date.now(),
    messages: []
  };
}

export const App: React.FC = () => {
  const [sessions, setSessions] = useState<ChatSession[]>(() => {
    const saved = loadChatSessions();
    return saved.length > 0 ? saved : [createEmptySession()];
  });
  const [activeSessionId, setActiveSessionId] = useState<string>(() => {
    const saved = loadChatSessions();
    return saved[0]?.id ?? '';
  });

  // Sync activeSessionId if initialized fresh
  useEffect(() => {
    if (!activeSessionId || !sessions.some((s) => s.id === activeSessionId)) {
      setActiveSessionId(sessions[0]?.id ?? '');
    }
  }, [activeSessionId, sessions]);

  const [activeView, setActiveView] = useState<ActiveWorkspaceView>('chat');
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );
  const [canvasOpen, setCanvasOpen] = useState<boolean>(false);
  const [canvasFullscreen, setCanvasFullscreen] = useState<boolean>(false);

  const [llmConfig, setLlmConfig] = useState<LLMConfig>(() => loadLLMConfig());
  const [customPrompts, setCustomPrompts] = useState<CustomPromptMap>(() => loadCustomPrompts());
  const [customKnowledge, setCustomKnowledge] = useState<KnowledgeEntry[]>(() => loadCustomKnowledge());
  const [archives, setArchives] = useState<ChildArchiveRecord[]>(() => loadChildArchives());
  const [interactionLogs, setInteractionLogs] = useState<InteractionLogEntry[]>(() => loadInteractionLogs());
  const [hasServerKey, setHasServerKey] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [sending, setSending] = useState(false);
  const [liveStages, setLiveStages] = useState<AgentStageEvent[]>([]);

  // Check backend .env gateway on mount and auto-connect live mode when ready
  useEffect(() => {
    void testBackendHealth().then((info) => {
      setHasServerKey(info.hasServerDeepSeekKey);
      if (info.hasServerDeepSeekKey) {
        const savedAlready = hasSavedLLMConfig();
        setLlmConfig((prev) => {
          // If user hasn't customized or was using stale default deepseek URL without own key, sync to server gateway
          const shouldSync =
            !savedAlready || (!prev.apiKey?.trim() && prev.mode === 'live') || !prev.apiKey?.trim();
          if (!shouldSync) return prev;
          const synced: LLMConfig = {
            ...prev,
            mode: savedAlready && prev.mode === 'offline' ? 'offline' : 'live',
            baseUrl: info.defaultBaseUrl,
            model: info.defaultModel
          };
          saveLLMConfig(synced);
          return synced;
        });
      }
    });
  }, []);

  useEffect(() => {
    saveChatSessions(sessions);
  }, [sessions]);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? sessions[0] ?? createEmptySession(),
    [sessions, activeSessionId]
  );

  const openCanvasSafely = () => {
    setCanvasOpen(true);
    // On laptops <= 1360px, gently collapse history sidebar so Chat + Canvas share full width comfortably
    if (typeof window !== 'undefined' && window.innerWidth < 1360) {
      setSidebarOpen(false);
    }
  };

  const handleNewChat = () => {
    const fresh = createEmptySession();
    setSessions((prev) => [fresh, ...prev]);
    setActiveSessionId(fresh.id);
    setActiveView('chat');
    setCanvasOpen(false);
    setCanvasFullscreen(false);
  };

  const handleSelectSession = (sessionId: string) => {
    setActiveSessionId(sessionId);
    setActiveView('chat');
    const target = sessions.find((s) => s.id === sessionId);
    if (target?.activeArtifact) {
      openCanvasSafely();
    } else {
      setCanvasOpen(false);
    }
    setCanvasFullscreen(false);
  };

  const handleDeleteSession = (sessionId: string) => {
    setSessions((prev) => {
      const next = prev.filter((s) => s.id !== sessionId);
      const result = next.length > 0 ? next : [createEmptySession()];
      if (activeSessionId === sessionId) {
        setActiveSessionId(result[0].id);
        setCanvasOpen(Boolean(result[0].activeArtifact));
      }
      return result;
    });
  };

  const handleSendMessage = async (opts: {
    text: string;
    intent: ChatIntent;
    ageGroup: AgeGroup;
    photoDataUrl?: string;
    attachmentName?: string;
    overrideSessionId?: string;
  }) => {
    const targetId = opts.overrideSessionId ?? activeSession.id;
    const currentSession = sessions.find((s) => s.id === targetId) ?? activeSession;

    const userMsg: ChatMessage = {
      id: `msg-${Date.now()}-u`,
      role: 'user',
      content: opts.text,
      createdAt: Date.now(),
      intent: opts.intent,
      photoDataUrl: opts.photoDataUrl,
      attachmentName: opts.attachmentName
    };

    const historyForTurn = currentSession.messages.slice(-6).map((m) => ({
      role: m.role,
      content: m.content
    }));

    // Append user message optimistically
    setSessions((prev) =>
      prev.map((s) =>
        s.id === targetId
          ? {
              ...s,
              title: s.messages.length === 0 ? opts.text.slice(0, 16) : s.title,
              updatedAt: Date.now(),
              messages: [...s.messages, userMsg]
            }
          : s
      )
    );

    setSending(true);
    setLiveStages([]);

    try {
      const resp = await executeChatTurn({
        request: {
          message: opts.text,
          preferredIntent: opts.intent,
          ageGroupHint: opts.ageGroup,
          history: historyForTurn,
          activeArtifact: currentSession.activeArtifact,
          photoDataUrl: opts.photoDataUrl,
          attachmentName: opts.attachmentName
        },
        llmConfig,
        customPrompts,
        customKnowledge,
        onStageEvent: (ev) =>
          setLiveStages((prev) => {
            const idx = prev.findIndex((p) => p.stage === ev.stage);
            if (idx >= 0) {
              const copy = [...prev];
              copy[idx] = ev;
              return copy;
            }
            return [...prev, ev];
          })
      });

      const assistantMsg: ChatMessage = {
        id: `msg-${Date.now()}-a`,
        role: 'assistant',
        content: resp.replyText,
        createdAt: Date.now(),
        stages: resp.stages,
        artifact: resp.artifact,
        followUps: resp.followUps,
        modeUsed: resp.modeUsed
      };

      setSessions((prev) =>
        prev.map((s) =>
          s.id === targetId
            ? {
                ...s,
                title: resp.suggestedTitle || s.title,
                updatedAt: Date.now(),
                messages: [...s.messages, assistantMsg],
                activeArtifact: resp.artifact ?? s.activeArtifact
              }
            : s
        )
      );

      if (resp.artifact) {
        openCanvasSafely();
        const mod = resp.artifact.module;
        const nextLog: InteractionLogEntry = {
          id: `log-${Date.now()}`,
          timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
          module: mod,
          modeUsed: resp.modeUsed,
          inputPreview: opts.text.slice(0, 48),
          stages: resp.stages,
          citationIds: resp.artifact.ragCitations.map((c) => c.id),
          ethicsCount: resp.artifact.ethicsLog.length
        };
        const updatedLogs = [nextLog, ...interactionLogs].slice(0, 30);
        setInteractionLogs(updatedLogs);
        saveInteractionLogs(updatedLogs);
      }
    } finally {
      setSending(false);
    }
  };

  const handleQuickOpen3DLibrary = () => {
    const preset = demoCases.toy3dPresets[0];
    const offline = runToy3DOffline(
      {
        sourceModule: 'standalone',
        sourceTitle: preset.sourceTitle,
        ageGroup: preset.ageGroup as AgeGroup,
        targetDomains: preset.targetDomains as Toy3DInput['targetDomains'],
        designGoal: preset.designGoal,
        constraints: preset.constraints,
        preferredMoldId: preset.preferredMoldId as Toy3DInput['preferredMoldId']
      },
      customKnowledge,
      llmConfig.printerBedMm || 200
    );

    const freshId = `chat-${Date.now()}-3d`;
    const freshSession: ChatSession = {
      id: freshId,
      title: '3D 玩教具图纸库',
      updatedAt: Date.now(),
      activeArtifact: offline.output,
      messages: [
        {
          id: `msg-${Date.now()}-a`,
          role: 'assistant',
          content:
            '已经为您打开 3D 融合玩教具图纸库！上方可以直接切换 5 款针对特殊儿童设计的防误吞教具（多纹理感知板、情绪沟通卡座、大握柄插柱、视觉日程板、几何嵌板），选好大小挡位就能下载 .STL 打印文件。',
          createdAt: Date.now(),
          artifact: offline.output,
          followUps: ['换成小班防吞加厚大一点的尺寸', '如果园里暂时没法打印怎么替代？'],
          modeUsed: 'offline'
        }
      ]
    };
    setSessions((prev) => [freshSession, ...prev]);
    setActiveSessionId(freshId);
    setActiveView('chat');
    openCanvasSafely();
  };

  const handleCreateToyFromBrief = (brief: Toy3DInput) => {
    void handleSendMessage({
      text: `请帮我根据《${brief.sourceTitle}》生成配套 3D 玩教具图纸：${brief.designGoal}`,
      intent: 'toy-3d-studio',
      ageGroup: brief.ageGroup
    });
  };

  const handleUpdateArtifact = (nextArtifact: CanvasArtifact) => {
    setSessions((prev) =>
      prev.map((s) => (s.id === activeSession.id ? { ...s, activeArtifact: nextArtifact } : s))
    );
  };

  const handleSaveObservationArchive = (obs: ObservationOutput) => {
    const nowLabel = new Date().toISOString().slice(0, 10);
    const rec: ChildArchiveRecord = {
      id: `arch-${Date.now()}`,
      childAlias: obs.childAlias,
      dateLabel: `${nowLabel}（新观察）`,
      ageGroup: obs.ageGroup,
      playZone: obs.playZone,
      supportTier: obs.supportTier,
      partenStageName: obs.partenStage.stageName,
      radarScores: obs.radarScores,
      summary: obs.stateAndStageSummary,
      fullOutput: obs
    };
    const next = [...archives, rec];
    setArchives(next);
    saveChildArchives(next);
  };

  const handleStartObservationForChild = (alias: string) => {
    const fresh = createEmptySession();
    fresh.title = `观察：${alias}`;
    setSessions((prev) => [fresh, ...prev]);
    setActiveSessionId(fresh.id);
    setActiveView('chat');
    setCanvasOpen(false);
  };

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-[#FAF9F6] text-[#182220]">
      <SidebarRail
        open={sidebarOpen}
        onCloseMobile={() => setSidebarOpen(false)}
        onToggleCollapse={() => setSidebarOpen((v) => !v)}
        activeView={activeView}
        onSelectView={(v) => {
          setActiveView(v);
          setCanvasFullscreen(false);
        }}
        sessions={sessions}
        activeSessionId={activeSession.id}
        onNewChat={handleNewChat}
        onSelectSession={handleSelectSession}
        onDeleteSession={handleDeleteSession}
        onQuickOpen3DLibrary={handleQuickOpen3DLibrary}
        llmConfig={llmConfig}
        hasServerKey={hasServerKey}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <main className="flex min-w-0 flex-1 overflow-hidden">
        {activeView === 'chat' && (
          <>
            <ChatWorkspace
              session={activeSession}
              sidebarOpen={sidebarOpen}
              onOpenSidebar={() => setSidebarOpen(true)}
              hasArtifactOpen={canvasOpen && Boolean(activeSession.activeArtifact)}
              onShowArtifact={(art) => {
                handleUpdateArtifact(art);
                openCanvasSafely();
              }}
              sending={sending}
              liveStages={liveStages}
              onSendMessage={handleSendMessage}
            />

            {canvasOpen && activeSession.activeArtifact && (
              <ArtifactCanvas
                artifact={activeSession.activeArtifact}
                fullscreen={canvasFullscreen}
                onToggleFullscreen={() => setCanvasFullscreen((f) => !f)}
                onClose={() => {
                  setCanvasOpen(false);
                  setCanvasFullscreen(false);
                }}
                printerBedMm={llmConfig.printerBedMm}
                onUpdateArtifact={handleUpdateArtifact}
                onSaveObservationArchive={handleSaveObservationArchive}
                onOpenArchive={() => {
                  setCanvasOpen(false);
                  setCanvasFullscreen(false);
                  setActiveView('archive');
                }}
                onCreateToyFromBrief={handleCreateToyFromBrief}
              />
            )}
          </>
        )}

        {activeView === 'archive' && (
          <Suspense
            fallback={
              <div className="flex flex-1 items-center justify-center gap-2 text-[14px] text-[#52605D]">
                <Loader2 className="h-5 w-5 animate-spin text-[#1E5641]" />
                正在载入成长追踪档案...
              </div>
            }
          >
            <ChildArchiveView
              archives={archives}
              sidebarOpen={sidebarOpen}
              onOpenSidebar={() => setSidebarOpen(true)}
              onStartObservationForChild={handleStartObservationForChild}
            />
          </Suspense>
        )}

        {activeView === 'judge-studio' && (
          <Suspense
            fallback={
              <div className="flex flex-1 items-center justify-center gap-2 text-[14px] text-[#52605D]">
                <Loader2 className="h-5 w-5 animate-spin text-[#1E5641]" />
                正在载入教研后台...
              </div>
            }
          >
            <JudgeStudioView
              sidebarOpen={sidebarOpen}
              onOpenSidebar={() => setSidebarOpen(true)}
              llmConfig={llmConfig}
              customPrompts={customPrompts}
              onUpdatePrompts={(next) => {
                setCustomPrompts(next);
                saveCustomPrompts(next);
              }}
              customKnowledge={customKnowledge}
              onUpdateKnowledge={(next) => {
                setCustomKnowledge(next);
                saveCustomKnowledge(next);
              }}
              interactionLogs={interactionLogs}
              onOpenSettings={() => setSettingsOpen(true)}
            />
          </Suspense>
        )}
      </main>

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        config={llmConfig}
        onSave={(next) => {
          setLlmConfig(next);
          saveLLMConfig(next);
        }}
        hasServerKey={hasServerKey}
      />
    </div>
  );
};

export default App;
