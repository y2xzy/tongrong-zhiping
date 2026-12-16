import demoCases from '@shared/data/demo_cases.json';
import { DEFAULT_SYSTEM_PROMPTS } from '@shared/agent/prompts';
import type {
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
  savedPlans: 'trzp_saved_class_plans_v1'
};

export const DEFAULT_LLM_CONFIG: LLMConfig = {
  mode: 'offline',
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  apiKey: '',
  temperature: 0.3,
  printerBedMm: 200
};

export function loadLLMConfig(): LLMConfig {
  try {
    const raw = localStorage.getItem(KEYS.llmConfig);
    if (!raw) return { ...DEFAULT_LLM_CONFIG };
    return { ...DEFAULT_LLM_CONFIG, ...(JSON.parse(raw) as Partial<LLMConfig>) };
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
    if (!Array.isArray(saved) || saved.length === 0) return presets;
    return saved;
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
    return Array.isArray(parsed) ? (parsed as InteractionLogEntry[]) : [];
  } catch {
    return [];
  }
}

export function saveInteractionLogs(logs: InteractionLogEntry[]): void {
  localStorage.setItem(KEYS.logs, JSON.stringify(logs.slice(0, 30)));
}

export function loadChatSessions(): ChatSession[] {
  try {
    const raw = localStorage.getItem(KEYS.sessions);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ChatSession[]) : [];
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
    const trimmed = sessions.slice(0, 15).map((s) => ({
      ...s,
      messages: s.messages.map((m) => ({
        ...m,
        photoDataUrl: undefined,
        artifact: m.artifact
          ? m.artifact.module === 'toy-3d-studio'
            ? {
                ...m.artifact,
                cadResult: {
                  ...m.artifact.cadResult,
                  stlText: '',
                  mesh: { ...m.artifact.cadResult.mesh, triangles: [] }
                }
              }
            : m.artifact
          : undefined
      })),
      activeArtifact:
        s.activeArtifact?.module === 'toy-3d-studio'
          ? {
              ...s.activeArtifact,
              cadResult: {
                ...s.activeArtifact.cadResult,
                stlText: '',
                mesh: { ...s.activeArtifact.cadResult.mesh, triangles: [] }
              }
            }
          : s.activeArtifact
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
    return Array.isArray(parsed) ? (parsed as SavedClassPlan[]) : [];
  } catch {
    return [];
  }
}

export function saveSavedPlans(plans: SavedClassPlan[]): void {
  try {
    localStorage.setItem(KEYS.savedPlans, JSON.stringify(plans.slice(0, 40)));
  } catch {
    // Ignore quota overflow silently
  }
}
