import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import demoCases from '@shared/data/demo_cases.json';
import { buildToyFromCatalog } from '@shared/agent/toyBuilder';
import type {
  AgeGroup,
  AgentStageEvent,
  CanvasArtifact,
  ChatIntent,
  ChatMessage,
  ChatSession,
  ChatTurnResponse,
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
import { executeChatTurn } from './lib/agentClient';
import { fetchMe, logout, type AuthUser } from './lib/authClient';
import { shouldConsiderAssistant } from '@shared/assistant/trigger';
import { isTerminalRunStatus } from '@shared/assistant/types';
import type { AssistantRun, AssistantRunEvent, AssistantRunStatus, AssistantStepState } from '@shared/assistant/types';
import {
  AssistantApiError,
  cancelAssistantRun,
  getAssistantRun,
  planAssistantTurn,
  runAssistantPlan,
  type AssistantRunView
} from './lib/assistantClient';
import {
  artifactKey,
  hasHistory,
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
import { LoginPage } from './components/auth/LoginPage';
import { ChangePasswordDialog } from './components/auth/ChangePasswordDialog';

const ChildArchiveView = lazy(() =>
  import('./components/archive/ChildArchiveView').then((m) => ({ default: m.ChildArchiveView }))
);
const SavedPlansView = lazy(() =>
  import('./components/archive/SavedPlansView').then((m) => ({ default: m.SavedPlansView }))
);
const JudgeStudioView = lazy(() =>
  import('./components/studio/JudgeStudioView').then((m) => ({ default: m.JudgeStudioView }))
);
const AdminUsersView = lazy(() =>
  import('./components/admin/AdminUsersView').then((m) => ({ default: m.AdminUsersView }))
);

function clearLocalApiKey(): void {
  try {
    const cfg = loadLLMConfig();
    if (cfg.apiKey) saveLLMConfig({ ...cfg, apiKey: '' });
  } catch {
    // ignore
  }
}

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
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [loginNotice, setLoginNotice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchMe().then((user) => {
      if (cancelled) return;
      if (user) clearLocalApiKey();
      setAuthUser(user);
      setAuthChecking(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const handleUnauthorized = () => {
      setLoginNotice('登录已过期，请重新登录');
      setAuthUser(null);
    };
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload();
    };
    window.addEventListener('trzp:unauthorized', handleUnauthorized);
    window.addEventListener('pageshow', handlePageShow);
    return () => {
      window.removeEventListener('trzp:unauthorized', handleUnauthorized);
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, []);

  if (authChecking) {
    return (
      <div className="flex min-h-dvh w-full items-center justify-center bg-[#FBF8F2] text-sm text-[#53635C]" role="status">
        正在进入…
      </div>
    );
  }

  if (!authUser) {
    return (
      <LoginPage
        notice={loginNotice}
        onLoggedIn={(user) => {
          clearLocalApiKey();
          setLoginNotice(null);
          setAuthUser(user);
        }}
      />
    );
  }

  return (
    <Workspace
      key={authUser.id}
      user={authUser}
      onLogout={() => {
        setLoginNotice(null);
        setAuthUser(null);
      }}
    />
  );
};

interface WorkspaceProps {
  user: AuthUser;
  onLogout: () => void;
}

const Workspace: React.FC<WorkspaceProps> = ({ user, onLogout }) => {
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
  const hasServerKey = user.serverModelReady;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [changePwdOpen, setChangePwdOpen] = useState(false);
  const [pwdTipOpen, setPwdTipOpen] = useState<boolean>(() => {
    try {
      return !window.localStorage.getItem(`trzp_pwd_prompted_${user.id}`);
    } catch {
      return false;
    }
  });

  useEffect(() => {
    if (!pwdTipOpen) return;
    try {
      window.localStorage.setItem(`trzp_pwd_prompted_${user.id}`, '1');
    } catch {
      // ignore
    }
  }, [pwdTipOpen, user.id]);

  const [sending, setSending] = useState(false);
  const [sendingIntent, setSendingIntent] = useState<ChatIntent>('auto');
  const [liveStages, setLiveStages] = useState<AgentStageEvent[]>([]);
  const [assistantRuns, setAssistantRuns] = useState<Record<string, AssistantRunView>>({});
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
  const runStreamsRef = useRef<Record<string, AbortController>>({});
  const runKeysRef = useRef<Record<string, string>>({});
  const restoringRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    return () => {
      Object.values(runStreamsRef.current).forEach((controller) => controller.abort());
      runStreamsRef.current = {};
      restoringRef.current.clear();
    };
  }, []);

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

  const patchAssistantRun = (
    runId: string,
    patch: Partial<AssistantRunView> | ((view: AssistantRunView) => AssistantRunView)
  ) => {
    setAssistantRuns((prev) => {
      const base: AssistantRunView = prev[runId] ?? { runId, plan: null, steps: [], runStatus: 'planned' };
      const next = typeof patch === 'function' ? patch(base) : { ...base, ...patch };
      return { ...prev, [runId]: next };
    });
  };

  const viewFromRun = (run: AssistantRun, extra?: Partial<AssistantRunView>): AssistantRunView => ({
    runId: run.runId,
    plan: run.plan,
    steps: run.steps,
    runStatus: run.status,
    ...extra
  });

  /** 把计划运行状态同步到对应助手消息（只在摘要/终态同步时写一次会话）。 */
  const syncAssistantMessageStatus = (
    runId: string,
    status: AssistantRunStatus,
    opts?: { messageId?: string; replyText?: string }
  ) => {
    setSessions((prev) => {
      let changed = false;
      const next = prev.map((session) => {
        let sessionChanged = false;
        const messages = session.messages.map((msg) => {
          if (msg.assistant?.runId !== runId) return msg;
          if (opts?.messageId && msg.id !== opts.messageId) return msg;
          const nextAssistant =
            opts?.replyText !== undefined
              ? { runId, status, replyText: opts.replyText }
              : { ...msg.assistant, status };
          const nextContent = opts?.replyText !== undefined ? opts.replyText : msg.content;
          if (
            msg.assistant.status === status &&
            msg.content === nextContent &&
            msg.assistant.replyText === nextAssistant.replyText
          ) {
            return msg;
          }
          sessionChanged = true;
          return { ...msg, content: nextContent, assistant: nextAssistant };
        });
        if (!sessionChanged) return session;
        changed = true;
        return { ...session, updatedAt: Date.now(), messages };
      });
      return changed ? next : prev;
    });
  };

  const syncAssistantRunView = (run: AssistantRun, messageId?: string) => {
    patchAssistantRun(run.runId, (view) => ({
      ...view,
      plan: run.plan,
      steps: run.steps,
      runStatus: run.status,
      expired: false,
      ...(isTerminalRunStatus(run.status) ? { stageTexts: {} } : {})
    }));
    syncAssistantMessageStatus(run.runId, run.status, messageId ? { messageId } : undefined);
  };

  const handleAssistantRunEvent = (
    runId: string,
    messageId: string | undefined,
    event: AssistantRunEvent
  ) => {
    if (event.event === 'plan') {
      const run = event.data;
      patchAssistantRun(runId, { plan: run.plan, steps: run.steps, runStatus: run.status, expired: false });
      return;
    }
    if (event.event === 'step') {
      const data = event.data;
      patchAssistantRun(runId, (view) => {
        const steps = [...view.steps];
        const index = steps.findIndex((item) => item.stepId === data.stepId);
        const prevStep: AssistantStepState =
          index >= 0 ? steps[index] : { stepId: data.stepId, status: data.status };
        const nextStep: AssistantStepState = { ...prevStep, status: data.status };
        if (data.reason !== undefined) nextStep.reason = data.reason;
        if (data.outputRef !== undefined) nextStep.outputRef = data.outputRef;
        if (data.error !== undefined) nextStep.error = data.error;
        if (index >= 0) steps[index] = nextStep;
        else steps.push(nextStep);
        const stageTexts = { ...(view.stageTexts ?? {}) };
        if (data.status !== 'running') delete stageTexts[data.stepId];
        return { ...view, steps, stageTexts };
      });
      return;
    }
    if (event.event === 'stage') {
      const data = event.data;
      patchAssistantRun(runId, (view) => ({
        ...view,
        stageTexts: { ...(view.stageTexts ?? {}), [data.stepId]: data.summary }
      }));
      return;
    }
    if (event.event === 'summary') {
      const data = event.data;
      patchAssistantRun(runId, (view) => ({ ...view, runStatus: data.status, stageTexts: {} }));
      syncAssistantMessageStatus(runId, data.status, {
        ...(messageId ? { messageId } : {}),
        replyText: data.replyText
      });
      // 摘要后拉一次完整快照，把各步骤的 artifact 挂到计划卡片上。
      void getAssistantRun(runId)
        .then((run) => {
          if (run) syncAssistantRunView(run, messageId);
        })
        .catch(() => undefined);
      return;
    }
    if (event.event === 'error') {
      patchAssistantRun(runId, { errorText: event.data.message });
    }
  };

  const pollAssistantRunUntilDone = async (
    runId: string,
    signal: AbortSignal,
    messageId?: string
  ): Promise<void> => {
    while (!signal.aborted) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 1500);
      });
      if (signal.aborted) return;
      let run: AssistantRun | null = null;
      try {
        run = await getAssistantRun(runId);
      } catch {
        return;
      }
      if (!run) {
        patchAssistantRun(runId, { expired: true });
        return;
      }
      syncAssistantRunView(run, messageId);
      if (isTerminalRunStatus(run.status)) return;
    }
  };

  const startAssistantRunStream = async (
    runId: string,
    idempotencyKey: string,
    messageId?: string
  ): Promise<void> => {
    runStreamsRef.current[runId]?.abort();
    const controller = new AbortController();
    runStreamsRef.current[runId] = controller;
    try {
      await runAssistantPlan(
        runId,
        idempotencyKey,
        (event) => handleAssistantRunEvent(runId, messageId, event),
        controller.signal
      );
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof AssistantApiError && error.code === 'RUN_ALREADY_RUNNING') {
        // 服务端还在执行（例如刚刷新过页面）：改为轮询直到终态。
        await pollAssistantRunUntilDone(runId, controller.signal, messageId);
        return;
      }
      patchAssistantRun(runId, {
        errorText: error instanceof Error ? error.message : '计划执行暂时没有回应，请稍后再试。'
      });
    } finally {
      if (runStreamsRef.current[runId] === controller) {
        delete runStreamsRef.current[runId];
      }
    }
  };

  const handleCancelAssistantRun = async (runId: string) => {
    try {
      const run = await cancelAssistantRun(runId);
      runStreamsRef.current[runId]?.abort();
      delete runStreamsRef.current[runId];
      if (!run) {
        patchAssistantRun(runId, { expired: true });
        return;
      }
      patchAssistantRun(runId, (view) => ({
        ...view,
        plan: run.plan,
        steps: run.steps,
        runStatus: run.status,
        stageTexts: {}
      }));
      syncAssistantMessageStatus(runId, run.status);
      showToast('已取消这个计划');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '取消没有成功，请稍后再试。', { tone: 'warn' });
    }
  };

  const applyChatResponse = (resp: ChatTurnResponse, targetId: string, sourceText: string) => {
    const assistantMsg: ChatMessage = {
      id: `msg-${Date.now()}-a`,
      role: 'assistant',
      content: resp.replyText,
      createdAt: Date.now(),
      stages: resp.stages,
      artifact: resp.artifact,
      followUps: resp.followUps,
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
        inputPreview: sourceText.slice(0, 48),
        stages: resp.stages,
        citationIds: resp.artifact.ragCitations.map((c) => c.id),
        ethicsCount: resp.artifact.ethicsLog.length
      };
      const updatedLogs = [nextLog, ...interactionLogs].slice(0, 30);
      setInteractionLogs(updatedLogs);
      saveInteractionLogs(updatedLogs);
    }
  };

  useEffect(() => {
    saveChatSessions(sessions);
  }, [sessions]);

  const handleLogout = async () => {
    setSettingsOpen(false);
    setChangePwdOpen(false);
    await logout();
    onLogout();
  };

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

  // 刷新/换设备后恢复计划卡片：扫描当前会话里带 assistant.runId 的消息，按 runId 拉取快照。
  useEffect(() => {
    if (activeView !== 'chat') return;
    for (const msg of activeSession.messages ?? []) {
      const runId = msg.assistant?.runId;
      if (!runId) continue;
      if (assistantRuns[runId] || restoringRef.current.has(runId)) continue;
      restoringRef.current.add(runId);
      void getAssistantRun(runId)
        .then((run) => {
          if (!run) {
            patchAssistantRun(runId, { expired: true });
            return;
          }
          syncAssistantRunView(run, msg.id);
          if (run.status === 'running') {
            const key = runKeysRef.current[runId] ?? crypto.randomUUID();
            runKeysRef.current[runId] = key;
            void startAssistantRunStream(runId, key, msg.id);
          }
        })
        .catch(() => undefined)
        .finally(() => {
          restoringRef.current.delete(runId);
        });
    }
    // 依赖里带上 assistantRuns，确保快照写入后不会重复拉取。
  }, [activeView, activeSession.id, activeSession.messages, assistantRuns]);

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
      if (shouldConsiderAssistant(opts.text)) {
        const historyForPlan = (currentSession?.messages ?? [])
          .filter((m) => m.content.trim().length > 0)
          .slice(-10)
          .map((m) => ({ role: m.role, content: m.content }));

        const planResult = await planAssistantTurn({
          message: opts.text,
          conversationId: targetId,
          history: historyForPlan,
          activeArtifact: currentSession?.activeArtifact ?? null,
          ageGroupHint: opts.ageGroup,
          sceneHint: opts.sceneHint,
          childAliasHint: opts.childAliasHint,
          allowCreateCompanionActivity: opts.allowCreateCompanionActivity
        });

        if (planResult.mode === 'single') {
          applyChatResponse(planResult.chat, targetId, opts.text);
          return;
        }

        if (planResult.mode === 'clarify') {
          const clarifyText =
            planResult.reply || planResult.missing[0]?.question || '我还需要您补充一点信息，才能继续安排。';
          const clarifyMsg: ChatMessage = {
            id: `msg-${Date.now()}-a`,
            role: 'assistant',
            content: clarifyText,
            createdAt: Date.now(),
            followUps: planResult.missing
              .map((item) => item.question)
              .filter((q) => q && q !== clarifyText)
              .slice(0, 3)
          };
          setSessions((prev) =>
            prev.map((s) =>
              s.id === targetId
                ? { ...s, updatedAt: Date.now(), messages: [...s.messages, clarifyMsg] }
                : s
            )
          );
          return;
        }

        const { runId, run } = planResult;
        if (!run.plan) {
          throw new Error('计划内容缺失，请重新发一次。');
        }
        const planMsgId = `msg-${Date.now()}-a`;
        const planMsg: ChatMessage = {
          id: planMsgId,
          role: 'assistant',
          content: '',
          createdAt: Date.now(),
          assistant: { runId, status: run.status }
        };
        const idempotencyKey = crypto.randomUUID();
        runKeysRef.current[runId] = idempotencyKey;
        patchAssistantRun(runId, viewFromRun(run));
        setSessions((prev) =>
          prev.map((s) =>
            s.id === targetId
              ? { ...s, updatedAt: Date.now(), messages: [...s.messages, planMsg] }
              : s
          )
        );
        // 不 await：输入框立刻恢复可用，计划进度由计划卡片实时显示。
        void startAssistantRunStream(runId, idempotencyKey, planMsgId);
        return;
      }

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

      applyChatResponse(resp, targetId, opts.text);
    } catch (err) {
      const isAbort = controller.signal.aborted;
      const detail =
        err instanceof Error ? err.message : '请求暂时没有回应，请检查网络后点「重试一次」。';
      const errMsg: ChatMessage = {
        id: `msg-${Date.now()}-err`,
        role: 'assistant',
        content: isAbort
          ? '已按您的要求暂停本次整理。您可以修改刚才的问题后重新发送。'
          : err instanceof AssistantApiError
            ? `【暂时没能处理】${detail}`
            : `【网络或服务异常】${detail}`,
        createdAt: Date.now()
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
    const built = buildToyFromCatalog(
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
      ageGroup: built.output.ageGroup,
      category: 'toy',
      updatedAt: Date.now(),
      activeArtifact: built.output,
      messages: [
        {
          id: `msg-${Date.now()}-a`,
          role: 'assistant',
          content:
            '欢迎来到「玩教具小工坊」！右侧已为您备好 8 套经过防误吞校验的融合玩教具（含新增的大握柄握勺/握笔套、指尖安静呼吸迷宫、同伴轮流等待盘等），点「查看图纸」「下载打印说明」或「生成配套活动」就能直接用。',
          createdAt: Date.now(),
          artifact: built.output,
          followUps: ['生成配套活动方案', '换成小班防吞加厚大一点的尺寸']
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
        structuredBlocks: artifact.module !== 'toy-3d-studio' ? artifact.structuredSummary : undefined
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
          if (user.role !== 'developer' && (v === 'judge-studio' || v === 'admin-users')) {
            setActiveView('chat');
            return;
          }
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
        user={user}
        onLogout={() => void handleLogout()}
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
                assistantRuns={assistantRuns}
                onCancelAssistantRun={(runId) => {
                  void handleCancelAssistantRun(runId);
                }}
                onToast={(m) => showToast(m)}
                onSendMessage={handleSendMessage}
                aiConfigured={Boolean(llmConfig.apiKey?.trim() || hasServerKey)}
                onOpenSettings={() => setSettingsOpen(true)}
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

          {activeView === 'judge-studio' && user.role === 'developer' && (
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

          {activeView === 'admin-users' && user.role === 'developer' && (
            <Suspense fallback={<WorkspaceSkeleton title="开发者后台" />}>
              <AdminUsersView
                sidebarOpen={sidebarOpen}
                onOpenSidebar={() => setSidebarOpen(true)}
                currentUserId={user.id}
                onToast={(m) => showToast(m)}
              />
            </Suspense>
          )}
        </ErrorBoundary>
      </main>

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        role={user.role}
        user={user}
        config={llmConfig}
        onSave={(next) => {
          setLlmConfig(next);
          saveLLMConfig(next);
          showToast('系统设置已保存');
        }}
        hasServerKey={hasServerKey}
        onRestoreBackup={handleRestoreBackup}
        onChangePassword={() => {
          setSettingsOpen(false);
          setChangePwdOpen(true);
        }}
        onLogout={() => void handleLogout()}
        onToast={(m) => showToast(m)}
      />

      <ChangePasswordDialog
        open={changePwdOpen}
        onClose={() => setChangePwdOpen(false)}
        onToast={(m) => showToast(m)}
      />

      {pwdTipOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#1C2B25]/45 p-4" role="presentation">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="pwd-tip-title"
            className="w-[min(92vw,400px)] rounded-2xl bg-white p-5 text-[#1C2B25] shadow-2xl"
          >
            <h2 id="pwd-tip-title" className="text-base font-bold">
              建议修改初始密码
            </h2>
            <p className="mt-2 text-sm leading-6 text-[#53635C]">
              如果这是管理员给您的初始密码，为了账号安全，建议现在改成只有您自己知道的新密码。
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPwdTipOpen(false)}
                className="min-h-[42px] rounded-xl px-4 text-sm font-semibold text-[#53635C] hover:bg-[#F2EDE2]"
              >
                以后再说
              </button>
              <button
                type="button"
                onClick={() => {
                  setPwdTipOpen(false);
                  setChangePwdOpen(true);
                }}
                className="min-h-[42px] rounded-xl bg-[#2B6E57] px-5 text-sm font-semibold text-white hover:bg-[#215744]"
              >
                去改密码
              </button>
            </div>
          </div>
        </div>
      )}

      <ToastBar toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
};

export default App;
