import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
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
  PlayZone,
  SavedClassPlan,
  SessionCategory,
  Toy3DInput,
  Toy3DOutput
} from '@shared/types';
import { executeChatTurn, testBackendHealth } from './lib/agentClient';
import {
  artifactKey,
  hasHistory,
  hasSavedLLMConfig,
  loadChatSessions,
  loadChildArchives,
  loadCustomKnowledge,
  loadCustomPrompts,
  loadDefaultAgeGroup,
  loadInteractionLogs,
  loadLLMConfig,
  loadSavedPlans,
  saveChatSessions,
  saveChildArchives,
  saveCustomKnowledge,
  saveCustomPrompts,
  saveDefaultAgeGroup,
  saveInteractionLogs,
  saveLLMConfig,
  saveSavedPlans,
  type WorkspaceBackupPayload
} from './lib/storage';
import { ArtifactCanvas } from './components/canvas/ArtifactCanvas';
import { ChatWorkspace } from './components/chat/ChatWorkspace';
import { SidebarRail, type ActiveWorkspaceView } from './components/chat/SidebarRail';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { SettingsModal } from './components/common/SettingsModal';
import { ToastBar, type ToastItem } from './components/common/ToastBar';

const ChildArchiveView = lazy(() =>
  import('./components/archive/ChildArchiveView').then((m) => ({ default: m.ChildArchiveView }))
);
const SavedPlansView = lazy(() =>
  import('./components/archive/SavedPlansView').then((m) => ({ default: m.SavedPlansView }))
);
const JudgeStudioView = lazy(() =>
  import('./components/studio/JudgeStudioView').then((m) => ({ default: m.JudgeStudioView }))
);

function WorkspaceSkeleton({ title }: { title: string }) {
  return (
    <div role="status" aria-busy="true" className="min-w-0 flex-1 bg-canvas text-secondary">
      <div className="flex h-14 items-center border-b border-line px-6 text-sm">正在打开{title}…</div>
      <div className="mx-auto max-w-5xl space-y-5 p-6" aria-hidden="true">
        <div className="h-6 w-40 rounded-lg bg-line" />
        {[0, 1, 2].map(row => (
          <div key={row} className="surface-card space-y-3 p-5">
            <div className="h-4 w-1/4 rounded-lg bg-line" />
            <div className="h-3 w-3/4 rounded-lg bg-line" />
          </div>
        ))}
      </div>
    </div>
  );
}

function createEmptySession(): ChatSession {
  return {
    id: `chat-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: '新教研记录',
    updatedAt: Date.now(),
    messages: []
  };
}

interface LastSendOpts {
  text: string;
  intent: ChatIntent;
  ageGroup: AgeGroup;
  sceneHint?: PlayZone;
  childAliasHint?: string;
  specialNeedsNote?: string;
  allowCreateCompanionActivity?: boolean;
  photoDataUrl?: string;
  attachmentName?: string;
  overrideSessionId?: string;
}

export const App: React.FC = () => {
  const [sessions, setSessions] = useState<ChatSession[]>(() => {
    const saved = loadChatSessions();
    return saved.length > 0 ? saved : [createEmptySession()];
  });
  const [activeSessionId, setActiveSessionId] = useState(sessions[0].id);
  const [composerVersion, setComposerVersion] = useState(0);
  const historySessions = useMemo(() => sessions.filter(hasHistory), [sessions]);

  useEffect(() => {
    if (!activeSessionId || !sessions.some((s) => s.id === activeSessionId)) {
      setActiveSessionId(sessions[0]?.id ?? '');
    }
  }, [activeSessionId, sessions]);

  const [activeView, setActiveView] = useState<ActiveWorkspaceView>('chat');
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const handleChange = (e: MediaQueryListEvent) => setSidebarOpen(e.matches);
    mq.addEventListener('change', handleChange);
    return () => mq.removeEventListener('change', handleChange);
  }, []);
  const [canvasOpen, setCanvasOpen] = useState<boolean>(false);
  const [canvasFullscreen, setCanvasFullscreen] = useState<boolean>(false);

  const [defaultAgeGroup, setDefaultAgeGroup] = useState<AgeGroup>(() => loadDefaultAgeGroup());
  const [llmConfig, setLlmConfig] = useState<LLMConfig>(() => loadLLMConfig());
  const [customPrompts, setCustomPrompts] = useState<CustomPromptMap>(() => loadCustomPrompts());
  const [customKnowledge, setCustomKnowledge] = useState<KnowledgeEntry[]>(() => loadCustomKnowledge());
  const [archives, setArchives] = useState<ChildArchiveRecord[]>(() => loadChildArchives());
  const [savedPlans, setSavedPlans] = useState<SavedClassPlan[]>(() => loadSavedPlans());
  const [interactionLogs, setInteractionLogs] = useState<InteractionLogEntry[]>(() => loadInteractionLogs());
  const [hasServerKey, setHasServerKey] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [sending, setSending] = useState(false);
  const [sendingIntent, setSendingIntent] = useState<ChatIntent>('auto');
  const [liveStages, setLiveStages] = useState<AgentStageEvent[]>([]);
  const [toast, setToast] = useState<ToastItem | null>(null);
  const [archiveTargetAlias, setArchiveTargetAlias] = useState<string | undefined>();
  const [wizardPrefill, setWizardPrefill] = useState<{
    mode: 'observation' | 'lesson';
    childAlias?: string;
    ageGroup?: AgeGroup;
    scene?: PlayZone;
  } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const lastSendRef = useRef<LastSendOpts | null>(null);

  const showToast = (
    message: string,
    opts?: { tone?: ToastItem['tone']; undoLabel?: string; onUndo?: () => void }
  ) => {
    setToast({
      id: `toast-${Date.now()}`,
      message,
      tone: opts?.tone ?? 'success',
      undoLabel: opts?.undoLabel,
      onUndo: opts?.onUndo
    });
  };

  useEffect(() => {
    void testBackendHealth().then((info) => {
      setHasServerKey(info.hasServerDeepSeekKey);
      if (info.hasServerDeepSeekKey) {
        const savedAlready = hasSavedLLMConfig();
        setLlmConfig((prev) => {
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

  const handleChangeDefaultAgeGroup = (nextAge: AgeGroup) => {
    setDefaultAgeGroup(nextAge);
    saveDefaultAgeGroup(nextAge);
  };

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? sessions[0] ?? createEmptySession(),
    [sessions, activeSessionId]
  );

  const archiveChildCount = useMemo(
    () => new Set(archives.map((a) => a.childAlias)).size,
    [archives]
  );

  const openCanvasSafely = () => {
    setCanvasOpen(true);
    if (window.innerWidth < 1536) setSidebarOpen(false);
  };

  const canvasAge = activeSession.activeArtifact?.ageGroup;
  useEffect(() => {
    if (activeView !== 'chat' || !canvasOpen || !activeSession.activeArtifact) return;
    if (canvasAge) handleChangeDefaultAgeGroup(canvasAge);
    const narrow = window.matchMedia('(width < 1536px)');
    const collapse = () => { if (narrow.matches) setSidebarOpen(false); };
    collapse();
    narrow.addEventListener('change', collapse);
    return () => narrow.removeEventListener('change', collapse);
  }, [activeView, canvasOpen, activeSession.id, activeSession.activeMessageId, canvasAge]);

  const handleNewChat = () => {
    const fresh = createEmptySession();
    setComposerVersion((version) => version + 1);
    setWizardPrefill(null);
    setSessions((prev) => [fresh, ...prev.filter(s => hasHistory(s) || s.workshopPreview)]);
    setActiveSessionId(fresh.id);
    setActiveView('chat');
    setCanvasOpen(false);
    setCanvasFullscreen(false);
  };

  const handleSelectSession = (sessionId: string) => {
    setWizardPrefill(null);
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

  const handleRenameSession = (sessionId: string, nextTitle: string) => {
    setSessions((prev) =>
      prev.map((s) => (s.id === sessionId ? { ...s, title: nextTitle } : s))
    );
    showToast('已更新记录名称');
  };

  const handleDeleteSession = (sessionId: string) => {
    const removedIndex = sessions.findIndex((s) => s.id === sessionId);
    const removed = sessions[removedIndex];
    setSessions((prev) => {
      const next = prev.filter((s) => s.id !== sessionId);
      const result = next.length > 0 ? next : [createEmptySession()];
      if (activeSessionId === sessionId) {
        setActiveSessionId(result[0].id);
        setCanvasOpen(Boolean(result[0].activeArtifact));
      }
      return result;
    });
    if (removed) {
      showToast(`已删除「${removed.title}」`, {
        tone: 'info',
        undoLabel: '撤销删除',
        onUndo: () => {
          setSessions((prev) => {
            const copy = [...prev];
            copy.splice(Math.max(0, Math.min(removedIndex, copy.length)), 0, removed);
            return copy;
          });
          setActiveSessionId(removed.id);
        }
      });
    }
  };

  const handleSendMessage = async (opts: LastSendOpts) => {
    lastSendRef.current = opts;
    const targetId = opts.overrideSessionId ?? activeSession.id;
    const currentSession = sessions.find((s) => s.id === targetId);

    const userMsg: ChatMessage = {
      id: `msg-${Date.now()}-u`,
      role: 'user',
      content: opts.text,
      createdAt: Date.now(),
      intent: opts.intent,
      photoDataUrl: opts.photoDataUrl,
      attachmentName: opts.attachmentName
    };

    const historyForTurn = (currentSession?.messages ?? []).slice(-6).map((m) => ({
      role: m.role,
      content: m.content
    }));

    setSessions((prev) =>
      prev.map((s) =>
        s.id === targetId
          ? {
              ...s,
              ageGroup: opts.ageGroup,
              workshopPreview: false,
              title: s.messages.length === 0 || s.workshopPreview ? opts.text.slice(0, 16) : s.title,
              updatedAt: Date.now(),
              messages: [...s.messages, userMsg]
            }
          : s
      )
    );

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setSending(true);
    setSendingIntent(opts.intent);
    setLiveStages([]);

    try {
      const resp = await executeChatTurn({
        request: {
          message: opts.text,
          preferredIntent: opts.intent,
          ageGroupHint: opts.ageGroup,
          sceneHint: opts.sceneHint,
          childAliasHint: opts.childAliasHint,
          specialNeedsNote: opts.specialNeedsNote,
          allowCreateCompanionActivity: opts.allowCreateCompanionActivity,
          history: historyForTurn,
          activeArtifact: currentSession?.activeArtifact,
          photoDataUrl: opts.photoDataUrl,
          attachmentName: opts.attachmentName
        },
        llmConfig,
        customPrompts,
        customKnowledge,
        signal: controller.signal,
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
        modeUsed: resp.modeUsed,
        structuredBlocks: resp.structuredBlocks
      };

      setSessions((prev) =>
        prev.map((s) =>
          s.id === targetId
            ? {
                ...s,
                title: resp.suggestedTitle || s.title,
                category: resp.suggestedCategory ?? s.category,
                updatedAt: Date.now(),
                messages: [...s.messages, assistantMsg],
                activeMessageId: resp.artifact ? assistantMsg.id : s.activeMessageId,
                ageGroup: resp.artifact?.ageGroup ?? s.ageGroup,
                activeArtifact: resp.artifact ?? s.activeArtifact
              }
            : s
        )
      );

      if (resp.artifact) {
        openCanvasSafely();
        const nextLog: InteractionLogEntry = {
          id: `log-${Date.now()}`,
          timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
          module: resp.artifact.module,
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
    } catch (err) {
      const isAbort = controller.signal.aborted;
      const errMsg: ChatMessage = {
        id: `msg-${Date.now()}-err`,
        role: 'assistant',
        content: isAbort
          ? '已按您的要求暂停本次整理。您可以修改刚才的问题后重新发送。'
          : `【网络或服务异常】${err instanceof Error ? err.message : '请求暂时没有回应，请检查网络或点右侧重试一次。'}`,
        createdAt: Date.now(),
        modeUsed: 'offline'
      };
      setSessions((prev) =>
        prev.map((s) =>
          s.id === targetId
            ? { ...s, updatedAt: Date.now(), messages: [...s.messages, errMsg] }
            : s
        )
      );
    } finally {
      setSending(false);
    }
  };

  const handleStopGeneration = () => {
    abortRef.current?.abort();
  };

  const handleRetryLastMessage = () => {
    if (sending || !lastSendRef.current) return;
    void handleSendMessage(lastSendRef.current);
  };

  const handleQuickOpen3DLibrary = () => {
    setComposerVersion(v => v + 1);
    setWizardPrefill(null);
    setCanvasFullscreen(false);
    const preview = sessions.find(s => s.workshopPreview);
    if (preview) {
      handleSelectSession(preview.id);
      return;
    }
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
      title: '玩教具小工坊',
      workshopPreview: true,
      ageGroup: offline.output.ageGroup,
      category: 'toy',
      updatedAt: Date.now(),
      activeArtifact: offline.output,
      messages: [
        {
          id: `msg-${Date.now()}-a`,
          role: 'assistant',
          content:
            '欢迎来到「玩教具小工坊」！右侧已为您备好 8 套经过防误吞校验的融合玩教具（含新增的大握柄握勺/握笔套、指尖安静呼吸迷宫、同伴轮流等待盘等），点「查看图纸」「下载打印说明」或「生成配套活动」就能直接用。',
          createdAt: Date.now(),
          artifact: offline.output,
          followUps: ['生成配套活动方案', '换成小班防吞加厚大一点的尺寸'],
          modeUsed: 'offline'
        }
      ]
    };
    setSessions((prev) => [freshSession, ...prev.filter(hasHistory)]);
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

  const handleGenerateCompanionActivity = (toy: Toy3DOutput) => {
    void handleSendMessage({
      text: `请结合玩教具《${toy.toyName}》为我生成一节可以直接进班开展的融合配套活动方案`,
      intent: 'lesson-optimizer',
      ageGroup: toy.ageGroup ?? defaultAgeGroup,
      allowCreateCompanionActivity: true
    });
  };

  const savedKeys = useMemo(() => new Set(savedPlans.flatMap(plan => plan.artifact ? [artifactKey(plan.artifact)] : [])), [savedPlans]);
  const isPlanSaved = (artifact: CanvasArtifact) => savedKeys.has(artifactKey(artifact));
  const isMessageSaved = (msg: ChatMessage) => msg.artifact
    ? isPlanSaved(msg.artifact)
    : savedPlans.some(plan => !plan.artifact && plan.summary === msg.content && JSON.stringify(plan.blocks) === JSON.stringify(msg.structuredBlocks));

  const handleSaveToClassPlans = (msg: ChatMessage) => {
    if (isMessageSaved(msg)) return;
    const plan: SavedClassPlan = {
      id: `plan-${Date.now()}`,
      title: activeSession.title || '班级融合方案',
      category: activeSession.category ?? 'play',
      createdAt: new Date().toLocaleDateString('zh-CN'),
      summary: msg.content,
      blocks: msg.structuredBlocks,
      artifact: msg.artifact
    };
    const nextPlans = [plan, ...savedPlans];
    setSavedPlans(nextPlans);
    saveSavedPlans(nextPlans);
    showToast(`已收藏「${plan.title}」到班级方案夹`);
  };

  const handleSaveArtifactToPlans = (artifact: CanvasArtifact, title: string) => {
    if (isPlanSaved(artifact)) return;
    const category: SessionCategory =
      artifact.module === 'toy-3d-studio'
        ? 'toy'
        : artifact.module === 'lesson-optimizer'
          ? 'lesson'
          : artifact.sceneCategory === 'daily'
            ? 'daily'
            : 'play';
    const blocks = artifact.module !== 'toy-3d-studio' ? artifact.structuredSummary : undefined;
    const summary =
      artifact.module === 'lesson-optimizer'
        ? artifact.strengths[0] ?? artifact.lessonTitle
        : artifact.module === 'observation-tracker'
          ? artifact.stateAndStageSummary
          : artifact.educationalValue;

    const plan: SavedClassPlan = {
      id: `plan-${Date.now()}`,
      title,
      category,
      createdAt: new Date().toLocaleDateString('zh-CN'),
      summary,
      blocks,
      artifact
    };
    const nextPlans = [plan, ...savedPlans];
    setSavedPlans(nextPlans);
    saveSavedPlans(nextPlans);
    showToast(`已收藏「${title}」到班级方案夹`);
  };

  const handleDeleteSavedPlan = (id: string) => {
    const removed = savedPlans.find((p) => p.id === id);
    const next = savedPlans.filter((p) => p.id !== id);
    setSavedPlans(next);
    saveSavedPlans(next);
    if (removed) {
      showToast(`已移除收藏「${removed.title}」`, {
        tone: 'info',
        undoLabel: '撤销',
        onUndo: () => {
          const restored = [removed, ...next];
          setSavedPlans(restored);
          saveSavedPlans(restored);
        }
      });
    }
  };

  const handleUpdatePlanNote = (id: string, note: string) => {
    const next = savedPlans.map((p) => (p.id === id ? { ...p, note } : p));
    setSavedPlans(next);
    saveSavedPlans(next);
    showToast('已保存班用随记');
  };

  const handleOpenArtifactFromPlan = (artifact: CanvasArtifact, title: string) => {
    const fresh = createEmptySession();
    fresh.title = title;
    fresh.category =
      artifact.module === 'toy-3d-studio'
        ? 'toy'
        : artifact.module === 'lesson-optimizer'
          ? 'lesson'
          : artifact.sceneCategory === 'daily'
            ? 'daily'
            : 'play';
    fresh.activeArtifact = artifact;
    fresh.messages = [
      {
        id: `msg-${Date.now()}-restore`,
        role: 'assistant',
        content: `已为您从「班级实用方案夹」调出完整档案《${title}》，您可以在右侧继续查看、微调或导出 Word。`,
        createdAt: Date.now(),
        artifact,
        structuredBlocks: artifact.module !== 'toy-3d-studio' ? artifact.structuredSummary : undefined,
        modeUsed: artifact.modeUsed
      }
    ];
    fresh.activeMessageId = fresh.messages[0].id;
    fresh.ageGroup = artifact.ageGroup;
    setSessions((prev) => [fresh, ...prev.filter(s => hasHistory(s) || s.workshopPreview)]);
    setActiveSessionId(fresh.id);
    setActiveView('chat');
    openCanvasSafely();
  };

  const handleShowArtifact = (artifact: CanvasArtifact, messageId?: string) => {
    setSessions(prev => prev.map(s => s.id !== activeSession.id ? s : {
      ...s, activeArtifact: artifact, activeMessageId: messageId ?? s.activeMessageId,
      ageGroup: artifact.ageGroup ?? s.ageGroup
    }));
    openCanvasSafely();
  };

  const handleUpdateArtifact = (nextArtifact: CanvasArtifact) => {
    setSessions(prev => prev.map(s => {
      if (s.id !== activeSession.id || !s.activeArtifact) return s;
      const currentKey = artifactKey(s.activeArtifact);
      const target = s.activeMessageId ?? [...s.messages].reverse().find(m =>
        m.artifact && artifactKey(m.artifact) === currentKey
      )?.id;
      return {
        ...s, activeArtifact: nextArtifact, activeMessageId: target,
        messages: s.messages.map(m => m.id === target ? { ...m, artifact: nextArtifact,
          structuredBlocks: nextArtifact.module === 'toy-3d-studio' ? m.structuredBlocks : nextArtifact.structuredSummary
        } : m)
      };
    }));
  };

  const archiveIndex = (obs: ObservationOutput) => archives.findIndex(a =>
    a.childAlias === obs.childAlias && a.playZone === obs.playZone && a.ageGroup === obs.ageGroup &&
    a.summary === obs.stateAndStageSummary && (!a.fullOutput ||
      JSON.stringify(a.fullOutput.objectiveFacts) === JSON.stringify(obs.objectiveFacts))
  );
  const isObservationSaved = (obs: ObservationOutput) => archiveIndex(obs) >= 0;

  const handleSaveObservationArchive = (obs: ObservationOutput) => {
    const dateLabel = new Date().toLocaleDateString('sv-SE') + '（' + obs.playZone + '）';
    const existingIdx = archiveIndex(obs);
    if (existingIdx >= 0) {
      const updated = archives.map((a, idx) =>
        idx === existingIdx ? { ...a, fullOutput: obs } : a
      );
      setArchives(updated);
      saveChildArchives(updated);
      showToast(`已更新${obs.childAlias}今日的成长档案记录`);
      return;
    }

    const rec: ChildArchiveRecord = {
      id: `arch-${Date.now()}`,
      childAlias: obs.childAlias,
      dateLabel,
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
    setArchiveTargetAlias(obs.childAlias);
    showToast(`已存入${obs.childAlias}的成长档案，支持对比进步曲线`);
  };

  const handleUpdateArchiveNote = (id: string, teacherNote: string) => {
    const next = archives.map((a) => (a.id === id ? { ...a, teacherNote } : a));
    setArchives(next);
    saveChildArchives(next);
    showToast('已保存老师回访跟进备注');
  };

  const handleDeleteArchiveRecord = (id: string) => {
    const removed = archives.find((a) => a.id === id);
    const next = archives.filter((a) => a.id !== id);
    setArchives(next);
    saveChildArchives(next);
    if (removed) {
      showToast(`已移除${removed.childAlias}的该条观察记录`, {
        tone: 'info',
        undoLabel: '撤销',
        onUndo: () => {
          const restored = [...next, removed];
          setArchives(restored);
          saveChildArchives(restored);
        }
      });
    }
  };

  const handleStartObservationForChild = (alias: string, childAge?: AgeGroup) => {
    const fresh = createEmptySession();
    fresh.title = `观察：${alias}`;
    fresh.category = 'daily';
    setSessions((prev) => [fresh, ...prev.filter(s => hasHistory(s) || s.workshopPreview)]);
    setActiveSessionId(fresh.id);
    setWizardPrefill({
      mode: 'observation',
      childAlias: alias,
      ageGroup: childAge ?? defaultAgeGroup,
      scene: '入园问好'
    });
    setActiveView('chat');
    setCanvasOpen(false);
  };

  const handleRunSampleInWorkspace = (prompt: string, ageGroup: AgeGroup) => {
    handleChangeDefaultAgeGroup(ageGroup);
    const fresh = createEmptySession();
    setSessions((prev) => [fresh, ...prev.filter(s => hasHistory(s) || s.workshopPreview)]);
    setActiveSessionId(fresh.id);
    setActiveView('chat');
    setCanvasOpen(false);
    void handleSendMessage({
      text: prompt,
      intent: 'auto',
      ageGroup,
      overrideSessionId: fresh.id
    });
  };

  const handleRestoreBackup = (payload: WorkspaceBackupPayload) => {
    if (payload.archives?.length) {
      setArchives(payload.archives);
      saveChildArchives(payload.archives);
    }
    if (Array.isArray(payload.savedPlans)) {
      setSavedPlans(payload.savedPlans);
      saveSavedPlans(payload.savedPlans);
    }
    if (Array.isArray(payload.customKnowledge)) {
      setCustomKnowledge(payload.customKnowledge);
      saveCustomKnowledge(payload.customKnowledge);
    }
    if (payload.customPrompts) {
      setCustomPrompts(payload.customPrompts);
      saveCustomPrompts(payload.customPrompts);
    }
    if (payload.defaultAgeGroup) {
      handleChangeDefaultAgeGroup(payload.defaultAgeGroup);
    }
    setSettingsOpen(false);
    showToast('已成功从备份恢复全班档案、收藏方案与知识库');
  };

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-[#FBF8F2] text-[#1C2B25]">
      <SidebarRail
        open={sidebarOpen}
        onCloseMobile={() => {
          if (typeof window !== 'undefined' && window.innerWidth < 1024) {
            setSidebarOpen(false);
          }
        }}
        onToggleCollapse={() => setSidebarOpen((v) => !v)}
        activeView={activeView}
        onSelectView={(v) => {
          setActiveView(v);
          setCanvasFullscreen(false);
        }}
        sessions={historySessions}
        activeSessionId={activeSession.id}
        onNewChat={handleNewChat}
        onSelectSession={handleSelectSession}
        onRenameSession={handleRenameSession}
        onDeleteSession={handleDeleteSession}
        onQuickOpen3DLibrary={handleQuickOpen3DLibrary}
        savedPlansCount={savedPlans.length}
        llmConfig={llmConfig}
        hasServerKey={hasServerKey}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <main className="flex min-w-0 flex-1 overflow-hidden">
        <ErrorBoundary fallbackTitle="教研工作台暂时遇到异常">
          {activeView === 'chat' && (
            <>
              <ChatWorkspace
                key={activeSession.id + '-' + composerVersion}
                session={activeSession}
                sidebarOpen={sidebarOpen}
                onOpenSidebar={() => setSidebarOpen(true)}
                hasArtifactOpen={canvasOpen && Boolean(activeSession.activeArtifact)}
                onShowArtifact={handleShowArtifact}
                isMessageSaved={isMessageSaved}
                isObservationSaved={isObservationSaved}
                onSaveObservationArchive={handleSaveObservationArchive}
                sending={sending}
                sendingIntent={sendingIntent}
                liveStages={liveStages}
                defaultAgeGroup={defaultAgeGroup}
                onChangeDefaultAgeGroup={handleChangeDefaultAgeGroup}
                archiveChildCount={archiveChildCount}
                savedPlansCount={savedPlans.length}
                wizardPrefill={wizardPrefill}
                onConsumeWizardPrefill={() => setWizardPrefill(null)}
                onOpenArchiveView={() => {
                  setCanvasOpen(false);
                  setActiveView('archive');
                }}
                onOpenSavedPlansView={() => {
                  setCanvasOpen(false);
                  setActiveView('saved-plans');
                }}
                onQuickOpen3D={handleQuickOpen3DLibrary}
                onStopGeneration={handleStopGeneration}
                onRetryLastMessage={handleRetryLastMessage}
                onSaveToClassPlans={handleSaveToClassPlans}
                onToast={(m) => showToast(m)}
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
                  defaultAgeGroup={defaultAgeGroup}
                  isPlanSaved={isPlanSaved}
                  isObservationSaved={isObservationSaved}
                  onUpdateArtifact={handleUpdateArtifact}
                  onSaveObservationArchive={handleSaveObservationArchive}
                  onSaveArtifactToPlans={handleSaveArtifactToPlans}
                  onOpenArchiveForAlias={(alias) => {
                    setArchiveTargetAlias(alias);
                    setCanvasOpen(false);
                    setCanvasFullscreen(false);
                    setActiveView('archive');
                  }}
                  onCreateToyFromBrief={handleCreateToyFromBrief}
                  onGenerateCompanionActivity={handleGenerateCompanionActivity}
                  onToast={(m) => showToast(m)}
                />
              )}
            </>
          )}

          {activeView === 'archive' && (
            <Suspense
              fallback={<WorkspaceSkeleton title="成长档案" />}
            >
              <ChildArchiveView
                archives={archives}
                initialAlias={archiveTargetAlias}
                sidebarOpen={sidebarOpen}
                onOpenSidebar={() => setSidebarOpen(true)}
                onStartObservationForChild={handleStartObservationForChild}
                onUpdateArchiveNote={handleUpdateArchiveNote}
                onDeleteArchiveRecord={handleDeleteArchiveRecord}
                onToast={(m) => showToast(m)}
              />
            </Suspense>
          )}

          {activeView === 'saved-plans' && (
            <Suspense
              fallback={<WorkspaceSkeleton title="收藏的班级方案" />}
            >
              <SavedPlansView
                plans={savedPlans}
                sidebarOpen={sidebarOpen}
                onOpenSidebar={() => setSidebarOpen(true)}
                onDeletePlan={handleDeleteSavedPlan}
                onUpdatePlanNote={handleUpdatePlanNote}
                onOpenArtifactFromPlan={handleOpenArtifactFromPlan}
                onToast={(m) => showToast(m)}
              />
            </Suspense>
          )}

          {activeView === 'judge-studio' && (
            <Suspense
              fallback={<WorkspaceSkeleton title="教研后台" />}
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
                onRunSampleInWorkspace={handleRunSampleInWorkspace}
                onToast={(m) => showToast(m)}
              />
            </Suspense>
          )}
        </ErrorBoundary>
      </main>

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        config={llmConfig}
        onSave={(next) => {
          setLlmConfig(next);
          saveLLMConfig(next);
          showToast('系统设置已保存');
        }}
        hasServerKey={hasServerKey}
        onRestoreBackup={handleRestoreBackup}
        onToast={(m) => showToast(m)}
      />

      <ToastBar toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
};

export default App;
