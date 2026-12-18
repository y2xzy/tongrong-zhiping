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
  confirmAssistantStep,
  getAssistantRun,
  planAssistantTurn,
  resumeAssistantStep,
  runAssistantPlan,
  type AssistantRunView
} from './lib/assistantClient';
import {
  artifactKey,
  clearAllUserLocalCaches,
  clearSensitiveLocalCache,
  DEFAULT_LLM_CONFIG,
  hasHistory,
  loadCustomKnowledge,
  loadCustomPrompts,
  loadDefaultAgeGroup,
  readLegacyCounts,
  readLegacyImportPayload,
  saveChatSessions,
  saveChildArchives,
  saveCustomKnowledge,
  saveCustomPrompts,
  saveDefaultAgeGroup,
  saveInteractionLogs,
  saveSavedPlans,
  setStorageUserScope,
  type WorkspaceBackupPayload
} from './lib/storage';
import {
  WorkspaceApiError,
  fetchWorkspace,
  importLegacyWorkspace,
  mergeCollectionById,
  putWorkspaceCollection,
  type ServerWorkspace,
  type WorkspaceCollectionRoute
} from './lib/workspaceClient';
import { loadWorkspaceWithRetry } from './lib/workspaceSync';
import { LegacyImportDialog } from './components/common/LegacyImportDialog';
import { FeedbackDialog } from './components/common/FeedbackDialog';
import {
  applyClassSuggestion,
  applyTeacherClassChoice,
  classTypeToAgeGroup,
  createUnknownClassContext,
  describeClassContext,
  isClassContextConfirmed,
  shouldPauseClassWait,
  type ClassContext,
  type ClassType
} from '@shared/classContext';
import { inferClassContext } from './lib/assistantClient';
import type { PendingAssistantTurn } from '@shared/types';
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
      if (user) {
        setStorageUserScope(user.id);
        clearSensitiveLocalCache();
      }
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
      clearAllUserLocalCaches();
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
          clearAllUserLocalCaches();
          setStorageUserScope(user.id);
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
  // 账号工作区数据以服务端为准：挂载后从 /api/workspace 拉取，不读旧全局键。
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState('');
  const [workspacePhase, setWorkspacePhase] = useState<'loading' | 'retrying' | 'ready' | 'unavailable'>('loading');
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [workspaceRetryNonce, setWorkspaceRetryNonce] = useState(0);
  const [workspaceConflict, setWorkspaceConflict] = useState<string | null>(null);
  /** 服务端乐观锁版本号：每次成功 PUT 后更新为服务端返回的新版本 */
  const workspaceVersionRef = useRef(0);
  const workspaceReadyRef = useRef(false);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const skipSaveRef = useRef({
    sessions: false,
    archives: false,
    savedPlans: false,
    interactionLogs: false
  });
  const saveBlockedRef = useRef(false);
  /** 连续 409 次数：每次成功保存清零；连续多次仍冲突才阻断并要求重新加载 */
  const conflictStreakRef = useRef(0);
  /** 服务端工具写入（存档案/收藏方案/记录记忆/提交反馈）后主动刷新版本，避免下一笔保存 409 */
  const syncAfterWriteRef = useRef<Promise<void>>(Promise.resolve());
  const collectionsRef = useRef<{
    sessions: ChatSession[];
    archives: ChildArchiveRecord[];
    savedPlans: SavedClassPlan[];
    interactionLogs: InteractionLogEntry[];
  }>({ sessions: [], archives: [], savedPlans: [], interactionLogs: [] });
  const workspaceReady = workspacePhase === 'ready';
  const [confirmBusyStepId, setConfirmBusyStepId] = useState<string | null>(null);
  const [feedbackTarget, setFeedbackTarget] = useState<{ sessionId: string; messageId: string } | null>(null);
  const [legacyPrompt, setLegacyPrompt] = useState<{
    sessions: number;
    archives: number;
    savedPlans: number;
    interactionLogs: number;
  } | null>(null);
  const [legacyImporting, setLegacyImporting] = useState(false);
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
  // 模型配置只保存在服务端（开发者后台维护）；教师端不保存、不读取任何 API Key / 模型参数。
  const [customPrompts, setCustomPrompts] = useState<CustomPromptMap>(() => loadCustomPrompts());
  const [customKnowledge, setCustomKnowledge] = useState<KnowledgeEntry[]>(() => loadCustomKnowledge());
  const [archives, setArchives] = useState<ChildArchiveRecord[]>([]);
  const [savedPlans, setSavedPlans] = useState<SavedClassPlan[]>([]);
  const [interactionLogs, setInteractionLogs] = useState<InteractionLogEntry[]>([]);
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
    ...(run.classContext ? { classContext: run.classContext } : {}),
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
      ...(run.classContext ? { classContext: run.classContext } : {}),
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
      patchAssistantRun(runId, {
        plan: run.plan,
        steps: run.steps,
        runStatus: run.status,
        expired: false,
        ...(run.classContext ? { classContext: run.classContext } : {})
      });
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
      // 执行器可能已写入成长档案/收藏方案（服务端版本 +1），拉一次最新版本与新增记录
      void syncAfterServerWrite();
    }
  };

  const handleCancelAssistantRun = async (runId: string) => {
    try {
      // 只调取消接口，不主动断开 SSE：让服务端把「已取消」的收尾摘要发完，卡片与回复都由服务端快照兜底。
      const run = await cancelAssistantRun(runId);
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

  const findMessageIdForRun = (runId: string): string | undefined => {
    for (const s of sessions) {
      for (const m of s.messages) {
        if (m.assistant?.runId === runId) return m.id;
      }
    }
    return undefined;
  };

  /** 确认闸门：教师点“确认，继续执行”→ 服务端记录确认并再次 /run 接着跑后续步骤；取消则本步及后续取消。 */
  const handleConfirmAssistantStep = async (
    runId: string,
    stepId: string,
    decision: 'approve' | 'cancel'
  ) => {
    if (confirmBusyStepId) return;
    setConfirmBusyStepId(stepId);
    try {
      const messageId = findMessageIdForRun(runId);
      const run = await confirmAssistantStep(runId, stepId, decision);
      syncAssistantRunView(run, messageId);
      if (decision === 'approve') {
        void startAssistantRunStream(runId, `confirm-${runId}-${stepId}-${Date.now()}`, messageId);
      } else {
        showToast('已取消这一步，不会写入或导出', { tone: 'warn' });
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '确认没有成功，请稍后再试', { tone: 'warn' });
    } finally {
      setConfirmBusyStepId(null);
    }
  };

  /** needs_input 补充后从原步骤继续，不要求老师重新描述全部任务。 */
  const handleResumeAssistantStep = async (runId: string, stepId: string, input: string) => {
    if (!input.trim() || confirmBusyStepId) return;
    setConfirmBusyStepId(stepId);
    try {
      const messageId = findMessageIdForRun(runId);
      const run = await resumeAssistantStep(runId, stepId, input.trim());
      syncAssistantRunView(run, messageId);
      void startAssistantRunStream(runId, `resume-${runId}-${stepId}-${Date.now()}`, messageId);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '继续没有成功，请稍后再试', { tone: 'warn' });
    } finally {
      setConfirmBusyStepId(null);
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

  // 账号工作区数据以服务端为准：失败自动重试 3 次（1s/3s/8s），重试期间不展示空数据、不回写；仍失败则显示“重新连接”。
  const applyWorkspaceToState = (ws: ServerWorkspace) => {
    skipSaveRef.current = { sessions: true, archives: true, savedPlans: true, interactionLogs: true };
    const nextSessions = ws.sessions.length > 0 ? ws.sessions : [createEmptySession()];
    setSessions(nextSessions);
    setArchives(ws.archives);
    setSavedPlans(ws.savedPlans);
    setInteractionLogs(ws.interactionLogs);
    setActiveSessionId((prev) => (prev && nextSessions.some((s) => s.id === prev) ? prev : nextSessions[0].id));
  };

  useEffect(() => {
    let cancelled = false;
    workspaceReadyRef.current = false;
    saveBlockedRef.current = false;
    conflictStreakRef.current = 0;
    syncAfterWriteRef.current = Promise.resolve();
    workspaceVersionRef.current = 0;
    saveQueueRef.current = Promise.resolve();
    setWorkspacePhase('loading');
    setWorkspaceError(null);
    setWorkspaceConflict(null);
    void loadWorkspaceWithRetry({
      fetchOnce: fetchWorkspace,
      isCancelled: () => cancelled,
      onState: (state) => {
        if (cancelled) return;
        if (state.phase === 'retrying') {
          setWorkspacePhase('retrying');
          setWorkspaceError(state.message ?? null);
        }
      }
    }).then((result) => {
      if (cancelled || result.status === 'cancelled') return;
      if (result.status === 'unavailable') {
        setWorkspaceError(result.message);
        setWorkspacePhase('unavailable');
        return;
      }
      const ws = result.workspace;
      workspaceVersionRef.current = ws.version;
      workspaceReadyRef.current = true;
      applyWorkspaceToState(ws);
      setWorkspacePhase('ready');

      // 旧版本地数据一次性导入提示（已导入/已跳过/当前账号已有云端记录时不打扰）
      const hasCloudData =
        ws.sessions.length > 0 || ws.archives.length > 0 || ws.savedPlans.length > 0 || ws.interactionLogs.length > 0;
      let alreadyHandled = false;
      try {
        alreadyHandled =
          Boolean(window.localStorage.getItem(`trzp_legacy_imported_${user.id}`)) ||
          Boolean(window.localStorage.getItem(`trzp_legacy_dismissed_${user.id}`));
      } catch {
        alreadyHandled = true;
      }
      if (!hasCloudData && !alreadyHandled) {
        const counts = readLegacyCounts();
        if (counts.total > 0) {
          setLegacyPrompt({
            sessions: counts.sessions,
            archives: counts.archives,
            savedPlans: counts.savedPlans,
            interactionLogs: counts.interactionLogs
          });
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [user.id, workspaceRetryNonce]);

  // 每次渲染同步最新集合，供 409 冲突合并使用
  collectionsRef.current = { sessions, archives, savedPlans, interactionLogs };

  /**
   * 409 WORKSPACE_CONFLICT：以服务端最新工作区为准，按 id 合并本地新增（服务端已有的同 id 记录不覆盖），
   * 然后把有本地新增的集合用新版本重新保存。若 30 秒内再次冲突，进入“请重新加载”阻断，绝不静默覆盖。
   */
  const mergeWorkspaceAfterConflict = async (
    conflictingCollection: WorkspaceCollectionRoute,
    serverWsInput: ServerWorkspace | undefined
  ): Promise<void> => {
    saveBlockedRef.current = true;
    let ws = serverWsInput;
    if (!ws) {
      try {
        ws = await fetchWorkspace();
      } catch {
        saveBlockedRef.current = false;
        return;
      }
    }
    const local = collectionsRef.current;
    // 会话记录按 updatedAt 取较新的一份（服务端可能只被工具改了版本号，会话本身还是旧的）
    const serverSessionById = new Map(
      ws.sessions.filter((x) => x && typeof x.id === 'string').map((x) => [x.id, x] as const)
    );
    const mergedSessionById = new Map<string, ChatSession>();
    for (const item of ws.sessions) {
      if (item && typeof item.id === 'string') mergedSessionById.set(item.id, item);
    }
    for (const item of local.sessions) {
      if (!item || typeof item.id !== 'string') continue;
      const serverItem = serverSessionById.get(item.id);
      if (serverItem && Number(serverItem.updatedAt || 0) >= Number(item.updatedAt || 0)) continue;
      mergedSessionById.set(item.id, item);
    }
    const mergedSessions = Array.from(mergedSessionById.values());
    const serverSessionIds = new Set(ws.sessions.map((x) => (x && typeof x.id === 'string' ? x.id : '')));
    const localOnlySessionCount = local.sessions.filter(
      (x) => x && typeof x.id === 'string' && !serverSessionIds.has(x.id)
    ).length;
    const mSessions = { merged: mergedSessions, localOnlyCount: localOnlySessionCount };
    const mArchives = mergeCollectionById(ws.archives, local.archives);
    const mPlans = mergeCollectionById(ws.savedPlans, local.savedPlans);
    const mLogs = mergeCollectionById(ws.interactionLogs, local.interactionLogs);
    const latestWs = ws;
    workspaceVersionRef.current = latestWs.version;
    skipSaveRef.current = { sessions: true, archives: true, savedPlans: true, interactionLogs: true };
    const nextSessions = mSessions.merged.length > 0 ? mSessions.merged : [createEmptySession()];
    setSessions(nextSessions);
    setArchives(mArchives.merged);
    setSavedPlans(mPlans.merged);
    setInteractionLogs(mLogs.merged);
    setActiveSessionId((prev) => (prev && nextSessions.some((s) => s.id === prev) ? prev : nextSessions[0].id));
    conflictStreakRef.current = Math.max(conflictStreakRef.current, 1);
    const mergedCount =
      mSessions.localOnlyCount +
      mArchives.localOnlyCount +
      mPlans.localOnlyCount +
      mLogs.localOnlyCount;
    saveBlockedRef.current = false;
    if (mergedCount > 0) {
      showToast('其他页面刚刚保存了更新，已把您刚改的内容合并保存', { tone: 'warn' });
      if (mSessions.localOnlyCount > 0) void saveWorkspaceCollection('sessions', mSessions.merged.filter(hasHistory).slice(0, 200));
      if (mArchives.localOnlyCount > 0) void saveWorkspaceCollection('archives', mArchives.merged.slice(0, 300));
      if (mPlans.localOnlyCount > 0) void saveWorkspaceCollection('saved-plans', mPlans.merged.slice(0, 300));
      if (mLogs.localOnlyCount > 0) void saveWorkspaceCollection('interaction-logs', mLogs.merged.slice(0, 500));
    }
    void conflictingCollection;
  };

  /**
   * 服务端工具（存档案/收藏方案/记录记忆/提交反馈）会直接写工作区并让版本 +1。
   * 这里在写入完成后主动拉一次最新版本，并把服务端新增的档案/方案并回本地（不动本地正在编辑的会话）。
   */
  const syncAfterServerWrite = (): Promise<void> => {
    const task = syncAfterWriteRef.current.then(async () => {
      if (!workspaceReadyRef.current) return;
      try {
        const ws = await fetchWorkspace();
        workspaceVersionRef.current = ws.version;
        const local = collectionsRef.current;
        const mArchives = mergeCollectionById(ws.archives, local.archives);
        const mPlans = mergeCollectionById(ws.savedPlans, local.savedPlans);
        if (JSON.stringify(mArchives.merged) !== JSON.stringify(local.archives)) {
          skipSaveRef.current.archives = true;
          collectionsRef.current = { ...collectionsRef.current, archives: mArchives.merged };
          setArchives(mArchives.merged);
        }
        if (JSON.stringify(mPlans.merged) !== JSON.stringify(local.savedPlans)) {
          skipSaveRef.current.savedPlans = true;
          collectionsRef.current = { ...collectionsRef.current, savedPlans: mPlans.merged };
          setSavedPlans(mPlans.merged);
        }
      } catch {
        // 拉取失败不打断教学；下一笔保存遇到 409 会走合并流程
      }
    });
    syncAfterWriteRef.current = task.catch(() => undefined);
    return syncAfterWriteRef.current;
  };

  /** 串行保存队列：保证同一时刻只有一个 PUT 在飞，避免同一标签页两次保存互相撞版本 */
  const saveWorkspaceCollection = (collection: WorkspaceCollectionRoute, items: unknown[]): Promise<void> => {
    const task = saveQueueRef.current.then(async () => {
      if (!workspaceReadyRef.current || saveBlockedRef.current) return;
      try {
        const res = await putWorkspaceCollection(collection, items, workspaceVersionRef.current);
        workspaceVersionRef.current = res.version;
        conflictStreakRef.current = 0;
      } catch (err) {
        if (!(err instanceof WorkspaceApiError)) return;
        if (err.code === 'NETWORK') return; // 网络抖动：保留本地内容，等下一次修改再保存
        if (err.status === 409 || err.code === 'WORKSPACE_CONFLICT') {
          // 连续多次仍冲突（且每次合并重存都没成功）才阻断，避免无限互相覆盖
          if (conflictStreakRef.current >= 2) {
            saveBlockedRef.current = true;
            setWorkspaceConflict('其他页面刚刚保存了更新，请重新加载');
            return;
          }
          await mergeWorkspaceAfterConflict(collection, err.serverWorkspace);
        }
      }
    });
    saveQueueRef.current = task.catch(() => undefined);
    return saveQueueRef.current;
  };

  // 变更后防抖写回服务端（只有工作区加载成功过才写；刚载入/刚合并的数据不重复回写）
  useEffect(() => {
    if (!workspaceReady) return;
    saveChatSessions(sessions);
    if (skipSaveRef.current.sessions) {
      skipSaveRef.current.sessions = false;
      return;
    }
    const timer = window.setTimeout(() => {
      void saveWorkspaceCollection('sessions', sessions.filter(hasHistory).slice(0, 200));
    }, 600);
    return () => window.clearTimeout(timer);
  }, [sessions, workspaceReady]);

  useEffect(() => {
    if (!workspaceReady) return;
    saveChildArchives(archives);
    if (skipSaveRef.current.archives) {
      skipSaveRef.current.archives = false;
      return;
    }
    const timer = window.setTimeout(() => {
      void saveWorkspaceCollection('archives', archives.slice(0, 300));
    }, 600);
    return () => window.clearTimeout(timer);
  }, [archives, workspaceReady]);

  useEffect(() => {
    if (!workspaceReady) return;
    saveSavedPlans(savedPlans);
    if (skipSaveRef.current.savedPlans) {
      skipSaveRef.current.savedPlans = false;
      return;
    }
    const timer = window.setTimeout(() => {
      void saveWorkspaceCollection('saved-plans', savedPlans.slice(0, 300));
    }, 600);
    return () => window.clearTimeout(timer);
  }, [savedPlans, workspaceReady]);

  useEffect(() => {
    if (!workspaceReady) return;
    saveInteractionLogs(interactionLogs);
    if (skipSaveRef.current.interactionLogs) {
      skipSaveRef.current.interactionLogs = false;
      return;
    }
    const timer = window.setTimeout(() => {
      void saveWorkspaceCollection('interaction-logs', interactionLogs.slice(0, 500));
    }, 800);
    return () => window.clearTimeout(timer);
  }, [interactionLogs, workspaceReady]);

  // 班型等待超时：waiting_for_teacher 超过 10 分钟无回复 → 转 paused（任务不丢，教师回答后继续）
  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = Date.now();
      setSessions((prev) => {
        let changed = false;
        const next = prev.map((s) => {
          if (!shouldPauseClassWait(s.classContext, now)) return s;
          changed = true;
          return {
            ...s,
            classContext: { ...(s.classContext as ClassContext), status: 'paused' as const },
            messages: s.messages.map((m) =>
              m.classAsk && !m.classAsk.answered ? { ...m, classAsk: { ...m.classAsk, paused: true } } : m
            )
          };
        });
        return changed ? next : prev;
      });
    }, 30000);
    return () => window.clearInterval(timer);
  }, []);

  const handleLogout = async () => {
    setSettingsOpen(false);
    setChangePwdOpen(false);
    await logout();
    clearAllUserLocalCaches();
    onLogout();
  };

  const handleLegacyImport = async () => {
    setLegacyImporting(true);
    try {
      const payload = readLegacyImportPayload();
      const { workspace: ws } = await importLegacyWorkspace(payload);
      workspaceVersionRef.current = ws.version;
      applyWorkspaceToState(ws);
      try {
        window.localStorage.setItem(`trzp_legacy_imported_${user.id}`, '1');
      } catch {
        // ignore
      }
      setLegacyPrompt(null);
      showToast('已把旧数据导入到当前账号');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '导入没有成功，请稍后再试', { tone: 'warn' });
    } finally {
      setLegacyImporting(false);
    }
  };

  const handleLegacySkip = () => {
    try {
      window.localStorage.setItem(`trzp_legacy_dismissed_${user.id}`, '1');
    } catch {
      // ignore
    }
    setLegacyPrompt(null);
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
    if ((activeView !== 'chat' && activeView !== 'assistant') || !canvasOpen || !activeSession.activeArtifact) return;
    if (canvasAge) handleChangeDefaultAgeGroup(canvasAge);
    const narrow = window.matchMedia('(width < 1536px)');
    const collapse = () => { if (narrow.matches) setSidebarOpen(false); };
    collapse();
    narrow.addEventListener('change', collapse);
    return () => narrow.removeEventListener('change', collapse);
  }, [activeView, canvasOpen, activeSession.id, activeSession.activeMessageId, canvasAge]);

  // 刷新/换设备后恢复计划卡片：扫描当前会话里带 assistant.runId 的消息，按 runId 拉取快照。
  useEffect(() => {
    if (activeView !== 'chat' && activeView !== 'assistant') return;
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

  /** 把老师的一句话/点击结果交给执行层：需要时走多步计划，否则走单轮对话（模型配置全部在服务端）。 */
  const dispatchTurn = async (
    opts: LastSendOpts,
    targetId: string,
    sessionSnapshot: ChatSession | undefined,
    classContext: ClassContext | undefined,
    forceAssistant = false
  ) => {
    const historyForTurn = (sessionSnapshot?.messages ?? [])
      .filter((m) => m.content.trim().length > 0 && !m.classAsk)
      .slice(-6)
      .map((m) => ({ role: m.role, content: m.content }));

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setSending(true);
    setSendingIntent(opts.intent);
    setLiveStages([]);

    try {
      if (forceAssistant || shouldConsiderAssistant(opts.text)) {
        const historyForPlan = (sessionSnapshot?.messages ?? [])
          .filter((m) => m.content.trim().length > 0 && !m.classAsk)
          .slice(-10)
          .map((m) => ({ role: m.role, content: m.content }));

        const planResult = await planAssistantTurn({
          message: opts.text,
          conversationId: targetId,
          history: historyForPlan,
          activeArtifact: sessionSnapshot?.activeArtifact ?? null,
          ageGroupHint: opts.ageGroup,
          sceneHint: opts.sceneHint,
          childAliasHint: opts.childAliasHint,
          allowCreateCompanionActivity: opts.allowCreateCompanionActivity,
          classContext
        });
        // 规划接口会在服务端记录会话记忆/长期记忆（工作区版本 +1），这里同步拉一次版本号
        void syncAfterServerWrite();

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
          activeArtifact: sessionSnapshot?.activeArtifact,
          photoDataUrl: opts.photoDataUrl,
          attachmentName: opts.attachmentName
        },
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

  /**
   * 对话入口：先尝试识别班型（模型只建议，教师选择优先）。
   * 走助手/计划但班型未确认时，不直接规划，而是发一张班型确认卡片并把原任务暂存；
   * 教师回答（点卡片或直接用文字回答）后，从原步骤继续。
   */
  const handleSendMessage = async (opts: LastSendOpts) => {
    lastSendRef.current = opts;
    const targetId = opts.overrideSessionId ?? activeSession.id;
    const currentSession = sessions.find((s) => s.id === targetId);
    const forceAssistant = activeView === 'assistant';

    const userMsg: ChatMessage = {
      id: `msg-${Date.now()}-u`,
      role: 'user',
      content: opts.text,
      createdAt: Date.now(),
      intent: opts.intent,
      photoDataUrl: opts.photoDataUrl,
      attachmentName: opts.attachmentName
    };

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

    const historyForClass = (currentSession?.messages ?? [])
      .filter((m) => m.content.trim().length > 0 && !m.classAsk)
      .slice(-6)
      .map((m) => ({ role: m.role, content: m.content }));

    // 情形 1：会话正在等老师回答班型（等待中或已超时暂停），这条消息可能是老师用文字回复了班型
    const pending = currentSession?.pendingAssistantTurn;
    const ctx = currentSession?.classContext;
    if (
      currentSession &&
      pending &&
      ctx &&
      (ctx.status === 'waiting_for_teacher' || ctx.status === 'paused') &&
      !forceAssistant &&
      !shouldConsiderAssistant(opts.text)
    ) {
      const suggestion = await inferClassContext(opts.text, historyForClass);
      if (suggestion?.classType) {
        const confirmed = applyTeacherClassChoice({
          classType: suggestion.classType,
          className: suggestion.className,
          classCount: suggestion.classCount
        });
        const label = describeClassContext(confirmed);
        const mappedAge = classTypeToAgeGroup(confirmed.classType);
        const patchedMessages = [...currentSession.messages, userMsg].map((m) =>
          m.classAsk && !m.classAsk.answered
            ? { ...m, classAsk: { ...m.classAsk, answered: true, answerLabel: label, paused: false } }
            : m
        );
        const snapshot: ChatSession = {
          ...currentSession,
          classContext: confirmed,
          pendingAssistantTurn: undefined,
          ageGroup: mappedAge ?? currentSession.ageGroup,
          messages: patchedMessages
        };
        setSessions((prev) =>
          prev.map((s) =>
            s.id === targetId
              ? {
                  ...s,
                  classContext: confirmed,
                  pendingAssistantTurn: undefined,
                  ageGroup: mappedAge ?? s.ageGroup,
                  updatedAt: Date.now(),
                  messages: s.messages.map((m) =>
                    m.classAsk && !m.classAsk.answered
                      ? { ...m, classAsk: { ...m.classAsk, answered: true, answerLabel: label, paused: false } }
                      : m
                  )
                }
              : s
          )
        );
        if (mappedAge) handleChangeDefaultAgeGroup(mappedAge);
        const pendingOpts: LastSendOpts = {
          text: pending.text,
          intent: pending.intent ?? 'auto',
          ageGroup: mappedAge ?? pending.ageGroup ?? opts.ageGroup,
          sceneHint: pending.sceneHint,
          childAliasHint: pending.childAliasHint,
          specialNeedsNote: pending.specialNeedsNote,
          overrideSessionId: targetId
        };
        lastSendRef.current = pendingOpts;
        await dispatchTurn(pendingOpts, targetId, snapshot, confirmed);
        return;
      }
      const tipMsg: ChatMessage = {
        id: `msg-${Date.now()}-a`,
        role: 'assistant',
        content: '我还在等您确认班型：请点上面卡片里的「小班 / 中班 / 大班 / 其他班 / 没有」，这样我才能接着帮您安排。',
        createdAt: Date.now()
      };
      setSessions((prev) =>
        prev.map((s) => (s.id === targetId ? { ...s, updatedAt: Date.now(), messages: [...s.messages, tipMsg] } : s))
      );
      return;
    }

    // 情形 2：需要走助手/计划，但班型还没确认 → 先识别；仍不确定就发班型确认卡片并暂存任务
    const wantsAssistant = forceAssistant || shouldConsiderAssistant(opts.text);
    let ctxNext: ClassContext | undefined = ctx;
    if (currentSession && wantsAssistant && !isClassContextConfirmed(ctxNext)) {
      const suggestion = await inferClassContext(opts.text, historyForClass);
      if (suggestion) ctxNext = applyClassSuggestion(ctxNext, suggestion);
      if (!isClassContextConfirmed(ctxNext)) {
        const baseCtx = ctxNext ?? createUnknownClassContext();
        const waitingCtx: ClassContext = {
          ...baseCtx,
          status: 'waiting_for_teacher',
          waitingSince: Date.now()
        };
        const askMsg: ChatMessage = {
          id: `msg-${Date.now()}-ask`,
          role: 'assistant',
          content: baseCtx.classType
            ? `我猜您带的可能是「${describeClassContext(baseCtx)}」，麻烦确认一下：您带的是哪个班型？`
            : '在开始前想先跟您确认一下：您带的是哪个班型？这样给的建议会更贴合班里的孩子。',
          createdAt: Date.now(),
          classAsk: { askId: `ask-${Date.now()}`, answered: false }
        };
        const pendingTurn: PendingAssistantTurn = {
          text: opts.text,
          intent: opts.intent,
          ageGroup: opts.ageGroup,
          sceneHint: opts.sceneHint,
          childAliasHint: opts.childAliasHint,
          specialNeedsNote: opts.specialNeedsNote,
          createdAt: Date.now()
        };
        setSessions((prev) =>
          prev.map((s) =>
            s.id === targetId
              ? {
                  ...s,
                  classContext: waitingCtx,
                  pendingAssistantTurn: pendingTurn,
                  updatedAt: Date.now(),
                  messages: [...s.messages, askMsg]
                }
              : s
          )
        );
        return;
      }
      // 模型高置信度判定（或此前已确认）：写回会话，同步年龄段
      const mappedAge = classTypeToAgeGroup(ctxNext?.classType);
      if (mappedAge) handleChangeDefaultAgeGroup(mappedAge);
      setSessions((prev) =>
        prev.map((s) =>
          s.id === targetId
            ? { ...s, classContext: ctxNext, ...(mappedAge ? { ageGroup: mappedAge } : {}) }
            : s
        )
      );
    }

    const snapshot: ChatSession | undefined = currentSession
      ? { ...currentSession, messages: [...currentSession.messages, userMsg], classContext: ctxNext }
      : undefined;
    await dispatchTurn(opts, targetId, snapshot, ctxNext, forceAssistant);
  };

  /** 老师点了班型确认卡片：以教师选择为准，写回会话；如有待续任务则从原步骤继续。 */
  const handleAnswerClassAsk = (
    sessionId: string,
    _messageId: string,
    answer: { classType: ClassType; className?: string | null; classCount?: number | null }
  ) => {
    const session = sessions.find((s) => s.id === sessionId);
    if (!session) return;
    const confirmed = applyTeacherClassChoice(answer);
    const label = describeClassContext(confirmed);
    const mappedAge = classTypeToAgeGroup(confirmed.classType);
    const pending = session.pendingAssistantTurn;
    const patchedMessages = session.messages.map((m) =>
      m.classAsk && !m.classAsk.answered
        ? { ...m, classAsk: { ...m.classAsk, answered: true, answerLabel: label, paused: false } }
        : m
    );
    const snapshot: ChatSession = {
      ...session,
      classContext: confirmed,
      pendingAssistantTurn: undefined,
      ageGroup: mappedAge ?? session.ageGroup,
      messages: patchedMessages
    };
    setSessions((prev) =>
      prev.map((s) => (s.id === sessionId ? { ...s, ...snapshot, updatedAt: Date.now() } : s))
    );
    if (mappedAge) handleChangeDefaultAgeGroup(mappedAge);
    if (pending) {
      const pendingOpts: LastSendOpts = {
        text: pending.text,
        intent: pending.intent ?? 'auto',
        ageGroup: mappedAge ?? pending.ageGroup ?? defaultAgeGroup,
        sceneHint: pending.sceneHint,
        childAliasHint: pending.childAliasHint,
        specialNeedsNote: pending.specialNeedsNote,
        overrideSessionId: sessionId
      };
      lastSendRef.current = pendingOpts;
      void dispatchTurn(pendingOpts, sessionId, snapshot, confirmed);
    } else {
      showToast(`班型已确认：${label}`);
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
      DEFAULT_LLM_CONFIG.printerBedMm || 200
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

  const assistantContextSummary = useMemo(() => {
    const ctx = activeSession.classContext;
    const art = activeSession.activeArtifact;
    let recentResult: string | undefined;
    if (art) {
      if (art.module === 'lesson-optimizer') recentResult = `活动方案《${art.lessonTitle}》`;
      else if (art.module === 'observation-tracker') recentResult = `${art.childAlias} · ${art.playZone} 观察分析`;
      else recentResult = `玩教具《${art.toyName}》`;
    }
    const pendingItems: string[] = [];
    if (ctx && (ctx.status === 'waiting_for_teacher' || ctx.status === 'paused')) {
      pendingItems.push('等您确认班型');
    }
    return {
      classLabel: ctx && ctx.classType ? describeClassContext(ctx) : undefined,
      currentChild: archives.length > 0 ? archives[archives.length - 1]?.childAlias : undefined,
      recentResult,
      pendingItems
    };
  }, [activeSession.classContext, activeSession.activeArtifact, archives]);

  // 工作区数据还没拉回来 / 正在重试 / 仍失败时的全屏提示（避免用空数据误覆盖云端）
  if (!workspaceReady && workspacePhase === 'loading') {
    return (
      <div className="flex h-dvh w-full items-center justify-center bg-[#FBF8F2] text-sm text-[#53635C]" role="status">
        正在读取您的教研数据…
      </div>
    );
  }
  if (!workspaceReady && workspacePhase === 'retrying') {
    return (
      <div
        className="flex h-dvh w-full flex-col items-center justify-center gap-3 bg-[#FBF8F2] px-4 text-center text-[#1C2B25]"
        role="status"
      >
        <p className="text-[15px] font-semibold">正在重新连接…</p>
        <p className="max-w-md text-sm leading-6 text-[#53635C]">
          历史记录尚未加载，正在自动重试，请稍候；这段时间不会保存任何空数据。
        </p>
      </div>
    );
  }
  if (!workspaceReady) {
    return (
      <div className="flex h-dvh w-full flex-col items-center justify-center gap-4 bg-[#FBF8F2] px-4 text-center text-[#1C2B25]">
        <p className="text-[15px] font-semibold">暂时没能读到您的教研数据</p>
        <p className="max-w-md text-sm leading-6 text-[#53635C]">
          {workspaceError || '请检查网络后点“重新连接”。'}
        </p>
        <button
          type="button"
          onClick={() => setWorkspaceRetryNonce((n) => n + 1)}
          className="min-h-[42px] rounded-xl bg-[#2B6E57] px-5 text-sm font-semibold text-white hover:bg-[#215744]"
        >
          重新连接
        </button>
      </div>
    );
  }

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
    showToast('已成功从备份恢复成长档案与收藏方案');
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
        hasServerKey={hasServerKey}
        onOpenSettings={() => setSettingsOpen(true)}
        user={user}
        onLogout={() => void handleLogout()}
      />

      <main className="flex min-w-0 flex-1 overflow-hidden">
        <ErrorBoundary fallbackTitle="教研工作台暂时遇到异常">
          {(activeView === 'chat' || activeView === 'assistant') && (
            <>
              <ChatWorkspace
                key={activeView + '-' + activeSession.id + '-' + composerVersion}
                session={activeSession}
                assistantMode={activeView === 'assistant'}
                assistantContext={assistantContextSummary}
                onAnswerClassAsk={handleAnswerClassAsk}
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
                onConfirmAssistantStep={(runId, stepId, decision) => {
                  void handleConfirmAssistantStep(runId, stepId, decision);
                }}
                onResumeAssistantStep={(runId, stepId, input) => {
                  void handleResumeAssistantStep(runId, stepId, input);
                }}
                confirmBusyStepId={confirmBusyStepId}
                onOpenFeedback={(sessionId, messageId) => setFeedbackTarget({ sessionId, messageId })}
                onToast={(m) => showToast(m)}
                onSendMessage={handleSendMessage}
                aiConfigured={Boolean(hasServerKey)}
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
                  printerBedMm={DEFAULT_LLM_CONFIG.printerBedMm}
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
                llmConfig={DEFAULT_LLM_CONFIG}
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
        onClose={() => {
          setSettingsOpen(false);
          // 设置里可能新增/修改/删除了“系统记得什么”，关闭时同步最新版本
          void syncAfterServerWrite();
        }}
        role={user.role}
        user={user}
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

      {workspaceConflict && (
        <div
          role="alert"
          data-testid="workspace-conflict-banner"
          className="fixed left-1/2 top-4 z-[60] flex -translate-x-1/2 flex-wrap items-center gap-3 rounded-2xl border border-[#C96432]/35 bg-[#FCF0E8] px-4 py-3 text-[13.5px] text-[#1C2B25] shadow-lg"
        >
          <span>{workspaceConflict}</span>
          <button
            type="button"
            onClick={() => {
              setWorkspaceConflict(null);
              setWorkspaceRetryNonce((n) => n + 1);
            }}
            className="min-h-[34px] rounded-lg bg-[#2B6E57] px-3 text-[13px] font-semibold text-white hover:bg-[#215744]"
          >
            重新加载
          </button>
        </div>
      )}

      <FeedbackDialog
        open={Boolean(feedbackTarget)}
        sessionId={feedbackTarget?.sessionId ?? ''}
        messageId={feedbackTarget?.messageId ?? ''}
        onClose={() => {
          setFeedbackTarget(null);
          // 提交反馈会写入服务端工作区（版本 +1），关闭后同步最新版本
          void syncAfterServerWrite();
        }}
        onToast={(m) => showToast(m)}
      />

      <LegacyImportDialog
        open={Boolean(legacyPrompt)}
        counts={legacyPrompt ?? { sessions: 0, archives: 0, savedPlans: 0, interactionLogs: 0 }}
        importing={legacyImporting}
        onImport={() => void handleLegacyImport()}
        onSkip={handleLegacySkip}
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
