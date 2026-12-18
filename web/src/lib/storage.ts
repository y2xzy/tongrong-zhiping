import demoCases from '@shared/data/demo_cases.json';
import { DEFAULT_SYSTEM_PROMPTS } from '@shared/agent/prompts';
import type {
  AgeGroup,
  ChatSession,
  ChildArchiveRecord,
  CustomPromptMap,
  InteractionLogEntry,
  KnowledgeEntry,
  LLMConfig,
  SavedClassPlan
} from '@shared/types';

const KEYS = {
  llmConfig: 'trzp_llm_config_v2',
  prompts: 'trzp_custom_prompts_v1',
  knowledge: 'trzp_custom_knowledge_v1',
  archives: 'trzp_child_archives_v1',
  logs: 'trzp_interaction_logs_v1',
  sessions: 'trzp_chat_sessions_v1',
  savedPlans: 'trzp_saved_class_plans_v1',
  defaultAge: 'trzp_default_age_group_v1'
};

export const DEFAULT_LLM_CONFIG: LLMConfig = {
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  apiKey: '',
  temperature: 0.3,
  printerBedMm: 200
};

export function loadDefaultAgeGroup(): AgeGroup {
  try {
    const val = localStorage.getItem(KEYS.defaultAge);
    if (val === '3-4' || val === '4-5' || val === '5-6') return val;
  } catch {
    // ignore
  }
  return '4-5';
}

export function saveDefaultAgeGroup(age: AgeGroup): void {
  try {
    localStorage.setItem(KEYS.defaultAge, age);
  } catch {
    // ignore
  }
}

export function loadLLMConfig(): LLMConfig {
  try {
    const raw = localStorage.getItem(KEYS.llmConfig);
    if (!raw) return { ...DEFAULT_LLM_CONFIG };
    const parsed = { ...(JSON.parse(raw) as Record<string, unknown>) };
    // 旧版本存过引擎模式字段，纯在线推理后直接丢弃，不参与任何判断。
    delete parsed.mode;
    return { ...DEFAULT_LLM_CONFIG, ...(parsed as Partial<LLMConfig>) };
  } catch {
    return { ...DEFAULT_LLM_CONFIG };
  }
}

export function saveLLMConfig(config: LLMConfig): void {
  localStorage.setItem(KEYS.llmConfig, JSON.stringify(config));
}

export function hasSavedLLMConfig(): boolean {
  return Boolean(localStorage.getItem(KEYS.llmConfig));
}

export function loadCustomPrompts(): CustomPromptMap {
  try {
    const raw = localStorage.getItem(KEYS.prompts);
    if (!raw) return { ...DEFAULT_SYSTEM_PROMPTS };
    return { ...DEFAULT_SYSTEM_PROMPTS, ...(JSON.parse(raw) as Partial<CustomPromptMap>) };
  } catch {
    return { ...DEFAULT_SYSTEM_PROMPTS };
  }
}

export function saveCustomPrompts(prompts: CustomPromptMap): void {
  localStorage.setItem(KEYS.prompts, JSON.stringify(prompts));
}

export function loadCustomKnowledge(): KnowledgeEntry[] {
  try {
    const raw = localStorage.getItem(KEYS.knowledge);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as KnowledgeEntry[]) : [];
  } catch {
    return [];
  }
}

export function saveCustomKnowledge(entries: KnowledgeEntry[]): void {
  localStorage.setItem(KEYS.knowledge, JSON.stringify(entries));
}

export function loadChildArchives(): ChildArchiveRecord[] {
  const presets = demoCases.archivePresets as ChildArchiveRecord[];
  try {
    const raw = localStorage.getItem(KEYS.archives);
    if (!raw) return presets;
    const saved = JSON.parse(raw) as ChildArchiveRecord[];
    if (!Array.isArray(saved)) return presets;
    return saved.map((record) => ({
      ...record,
      fullOutput: record.fullOutput ? stripLegacyFields(record.fullOutput) : undefined
    }));
  } catch {
    return presets;
  }
}

export function saveChildArchives(records: ChildArchiveRecord[]): void {
  localStorage.setItem(KEYS.archives, JSON.stringify(records));
}

export function loadInteractionLogs(): InteractionLogEntry[] {
  try {
    const raw = localStorage.getItem(KEYS.logs);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as InteractionLogEntry[]).map((log) => stripLegacyFields(log)) : [];
  } catch {
    return [];
  }
}

export function saveInteractionLogs(logs: InteractionLogEntry[]): void {
  localStorage.setItem(KEYS.logs, JSON.stringify(logs.slice(0, 30)));
}

/** 历史数据里可能残留 modeUsed / fallbackReason，读取时静默丢弃，保证旧会话不报错。 */
function stripLegacyFields<T>(value: T): T {
  if (!value || typeof value !== 'object') return value;
  const clone = { ...(value as Record<string, unknown>) };
  delete clone.modeUsed;
  delete clone.fallbackReason;
  return clone as T;
}

function stripSessionLegacy(session: ChatSession): ChatSession {
  return {
    ...session,
    messages: session.messages.map((m) => ({
      ...stripLegacyFields(m),
      artifact: m.artifact ? stripLegacyFields(m.artifact) : undefined
    })),
    activeArtifact: session.activeArtifact ? stripLegacyFields(session.activeArtifact) : undefined
  };
}

function stripHeavyArtifact<T extends SavedClassPlan['artifact']>(art: T): T {
  if (!art) return art;
  if (art.module === 'toy-3d-studio') {
    return {
      ...art,
      cadResult: {
        ...art.cadResult,
        stlText: '',
        mesh: { ...art.cadResult.mesh, triangles: [] }
      }
    };
  }
  return art;
}

export function hasHistory(session: ChatSession): boolean {
  if (!session || !Array.isArray(session.messages)) return false;
  if (session.messages.some(m => m.role === 'user' && Boolean(m.content?.trim() || m.attachmentName || m.photoDataUrl))) return true;
  if (session.workshopPreview) return false;
  return Boolean(session.activeArtifact || session.messages.some(m => m.artifact || m.structuredBlocks));
}

// 收藏夹和会话分别序列化，比较时忽略可再生成的网格与 STL。
export function artifactKey(artifact: NonNullable<SavedClassPlan['artifact']>): string {
  if (artifact.module === 'toy-3d-studio') {
    const { cadResult, ...description } = artifact;
    return JSON.stringify(description);
  }
  return JSON.stringify(artifact);
}

export function loadChatSessions(): ChatSession[] {
  try {
    const raw = localStorage.getItem(KEYS.sessions);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ChatSession[]).map(stripSessionLegacy).filter(hasHistory) : [];
  } catch {
    return [];
  }
}

/**
 * Persists recent chat sessions while stripping large inline photo data URLs
 * and raw STL text blobs to stay safely under browser localStorage quotas.
 */
export function saveChatSessions(sessions: ChatSession[]): void {
  try {
    const trimmed = sessions.filter(hasHistory).slice(0, 15).map((s) => ({
      ...s,
      messages: s.messages.map((m) => ({
        ...m,
        photoDataUrl: undefined,
        artifact: m.artifact ? stripHeavyArtifact(m.artifact) : undefined
      })),
      activeArtifact: s.activeArtifact ? stripHeavyArtifact(s.activeArtifact) : undefined
    }));
    localStorage.setItem(KEYS.sessions, JSON.stringify(trimmed));
  } catch {
    // Ignore quota overflow silently
  }
}

export function loadSavedPlans(): SavedClassPlan[] {
  try {
    const raw = localStorage.getItem(KEYS.savedPlans);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? (parsed as SavedClassPlan[]).map((p) => ({
          ...p,
          artifact: p.artifact ? stripLegacyFields(p.artifact) : undefined
        }))
      : [];
  } catch {
    return [];
  }
}

export function saveSavedPlans(plans: SavedClassPlan[]): void {
  try {
    const compact = plans.slice(0, 40).map((p) => ({
      ...p,
      artifact: p.artifact ? stripHeavyArtifact(p.artifact) : undefined
    }));
    localStorage.setItem(KEYS.savedPlans, JSON.stringify(compact));
  } catch {
    // Ignore quota overflow silently
  }
}

export interface WorkspaceBackupPayload {
  version: string;
  exportedAt: string;
  defaultAgeGroup: AgeGroup;
  archives: ChildArchiveRecord[];
  savedPlans: SavedClassPlan[];
  customKnowledge: KnowledgeEntry[];
  customPrompts: CustomPromptMap;
}

export function buildWorkspaceBackup(): WorkspaceBackupPayload {
  return {
    version: 'tongrong-zhiping-v5',
    exportedAt: new Date().toISOString(),
    defaultAgeGroup: loadDefaultAgeGroup(),
    archives: loadChildArchives(),
    savedPlans: loadSavedPlans(),
    customKnowledge: loadCustomKnowledge(),
    customPrompts: loadCustomPrompts()
  };
}
