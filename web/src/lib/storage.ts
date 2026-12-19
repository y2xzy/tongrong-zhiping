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

/**
 * 本地只保留两类数据：
 *   1. 非敏感的界面偏好（默认年龄段）；
 *   2. 当前登录账号的“按账号分片”临时缓存（trzp_user_<userId>_*），仅作容错缓存，服务端工作区才是数据真相。
 * 禁止把 API Key / Base URL / 模型配置写入 localStorage —— 旧的全局键（含密钥）提供一次性清理与迁移读取。
 */

const LEGACY_KEYS = {
  llmConfig: 'trzp_llm_config_v2',
  prompts: 'trzp_custom_prompts_v1',
  knowledge: 'trzp_custom_knowledge_v1',
  archives: 'trzp_child_archives_v1',
  logs: 'trzp_interaction_logs_v1',
  sessions: 'trzp_chat_sessions_v1',
  savedPlans: 'trzp_saved_class_plans_v1',
  /** 旧全局班型键：只读旧数据兼容，不作为运行时输入 */
  defaultAge: 'trzp_default_age_group_v1'
} as const;

const USER_CACHE_PREFIX = 'trzp_user_';
const DEFAULT_AGE_KEY = LEGACY_KEYS.defaultAge;

export const DEFAULT_LLM_CONFIG: LLMConfig = {
  baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
  model: 'GLM-5.3-Flash',
  apiKey: '',
  temperature: 0.3,
  printerBedMm: 200
};

let scopeUserId: string | null = null;

function validUserId(userId: string | null | undefined): string | null {
  return userId && /^[A-Za-z0-9_-]{2,80}$/.test(userId) ? userId : null;
}

/** 登录 / 切换账号时由 App 设置；为空时所有账号数据缓存都不写 localStorage。 */
export function setStorageUserScope(userId: string | null): void {
  scopeUserId = validUserId(userId);
}

export function getStorageUserScope(): string | null {
  return scopeUserId;
}

function scopedCacheKey(name: string): string | null {
  return scopeUserId ? `${USER_CACHE_PREFIX}${scopeUserId}_${name}` : null;
}

function writeUserCache(name: string, value: unknown): void {
  const key = scopedCacheKey(name);
  if (!key) return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 缓存写满忽略：服务端工作区仍是真相
  }
}

function readUserCache<T>(name: string): T | null {
  const key = scopedCacheKey(name);
  if (!key) return null;
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

/**
 * 只读旧数据兼容，不作为运行时输入。
 * 仅用于导出旧工作区备份时保留历史字段（展示/迁移用途）；新消息、规划器和工具参数只读当前会话 classContext，不再调用本函数。
 */
export function loadDefaultAgeGroup(): AgeGroup {
  try {
    const val = localStorage.getItem(DEFAULT_AGE_KEY);
    if (val === '3-4' || val === '4-5' || val === '5-6') return val;
  } catch {
    // ignore
  }
  return '4-5';
}

/** 清掉历史遗留在浏览器里的密钥/模型配置（一次性迁移清理）。绝不把模型配置再写回 localStorage。 */
export function clearSensitiveLocalCache(): void {
  try {
    localStorage.removeItem(LEGACY_KEYS.llmConfig);
  } catch {
    // ignore
  }
}

/** 登出 / 登录失效时清空当前浏览器里所有账号分片缓存与敏感缓存。 */
export function clearAllUserLocalCaches(): void {
  clearSensitiveLocalCache();
  try {
    const doomed: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key && key.startsWith(USER_CACHE_PREFIX)) doomed.push(key);
    }
    doomed.forEach((key) => localStorage.removeItem(key));
  } catch {
    // ignore
  }
  scopeUserId = null;
}

/** 旧版（全局 localStorage）里的密钥配置：只用于迁移清理判断，不再参与任何模型调用。 */
export function loadLegacyLLMConfig(): LLMConfig {
  try {
    const raw = localStorage.getItem(LEGACY_KEYS.llmConfig);
    if (!raw) return { ...DEFAULT_LLM_CONFIG };
    const parsed = { ...(JSON.parse(raw) as Record<string, unknown>) };
    delete parsed.mode;
    return { ...DEFAULT_LLM_CONFIG, ...(parsed as Partial<LLMConfig>) };
  } catch {
    return { ...DEFAULT_LLM_CONFIG };
  }
}

/** 旧版全局自定义提示词（仅在迁移读取时使用；新数据按账号分片缓存）。 */
export function loadCustomPrompts(): CustomPromptMap {
  const cached = readUserCache<Partial<CustomPromptMap>>('prompts');
  if (cached) return { ...DEFAULT_SYSTEM_PROMPTS, ...cached };
  return { ...DEFAULT_SYSTEM_PROMPTS };
}

export function saveCustomPrompts(prompts: CustomPromptMap): void {
  writeUserCache('prompts', prompts);
}

export function loadCustomKnowledge(): KnowledgeEntry[] {
  const cached = readUserCache<KnowledgeEntry[]>('knowledge');
  if (cached === null) return loadLegacyCustomKnowledge();
  return Array.isArray(cached) ? cached : [];
}

function loadLegacyCustomKnowledge(): KnowledgeEntry[] {
  try {
    const raw = localStorage.getItem(LEGACY_KEYS.knowledge);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as KnowledgeEntry[]) : [];
  } catch {
    return [];
  }
}

export function saveCustomKnowledge(entries: KnowledgeEntry[]): void {
  writeUserCache('knowledge', entries);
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
  if (session.messages.some((m) => m.role === 'user' && Boolean(m.content?.trim() || m.attachmentName || m.photoDataUrl))) return true;
  if (session.workshopPreview) return false;
  return Boolean(session.activeArtifact || session.messages.some((m) => m.artifact || m.structuredBlocks));
}

// 收藏夹和会话分别序列化，比较时忽略可再生成的网格与 STL。
export function artifactKey(artifact: NonNullable<SavedClassPlan['artifact']>): string {
  if (artifact.module === 'toy-3d-studio') {
    const { cadResult, ...description } = artifact;
    return JSON.stringify(description);
  }
  return JSON.stringify(artifact);
}

// ---------------------------------------------------------------------------
// 旧版全局键读取（只用于“旧数据一次性导入我的账号”）
// ---------------------------------------------------------------------------

export function loadLegacyChatSessions(): ChatSession[] {
  try {
    const raw = localStorage.getItem(LEGACY_KEYS.sessions);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ChatSession[]).map(stripSessionLegacy).filter(hasHistory) : [];
  } catch {
    return [];
  }
}

export function loadLegacyChildArchives(): ChildArchiveRecord[] {
  try {
    const raw = localStorage.getItem(LEGACY_KEYS.archives);
    if (!raw) return [];
    const saved = JSON.parse(raw) as ChildArchiveRecord[];
    if (!Array.isArray(saved)) return [];
    return saved.map((record) => ({
      ...record,
      fullOutput: record.fullOutput ? stripLegacyFields(record.fullOutput) : undefined
    }));
  } catch {
    return [];
  }
}

export function loadLegacyInteractionLogs(): InteractionLogEntry[] {
  try {
    const raw = localStorage.getItem(LEGACY_KEYS.logs);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as InteractionLogEntry[]).map((log) => stripLegacyFields(log)) : [];
  } catch {
    return [];
  }
}

export function loadLegacySavedPlans(): SavedClassPlan[] {
  try {
    const raw = localStorage.getItem(LEGACY_KEYS.savedPlans);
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

export interface LegacyWorkspaceCounts {
  sessions: number;
  archives: number;
  savedPlans: number;
  interactionLogs: number;
  total: number;
  hasLegacyLlmConfig: boolean;
}

export function readLegacyCounts(): LegacyWorkspaceCounts {
  const counts = {
    sessions: loadLegacyChatSessions().length,
    archives: loadLegacyChildArchives().length,
    savedPlans: loadLegacySavedPlans().length,
    interactionLogs: loadLegacyInteractionLogs().length,
    total: 0,
    hasLegacyLlmConfig: false
  };
  counts.total = counts.sessions + counts.archives + counts.savedPlans + counts.interactionLogs;
  try {
    counts.hasLegacyLlmConfig = Boolean(localStorage.getItem(LEGACY_KEYS.llmConfig));
  } catch {
    counts.hasLegacyLlmConfig = false;
  }
  return counts;
}

export interface LegacyImportPayload {
  sessions: ChatSession[];
  archives: ChildArchiveRecord[];
  savedPlans: SavedClassPlan[];
  interactionLogs: InteractionLogEntry[];
}

/** 读取旧版本地数据（不删除原数据；导入成功后由 App 记标记，旧数据仍保留作备份）。 */
export function readLegacyImportPayload(): LegacyImportPayload {
  return {
    sessions: loadLegacyChatSessions(),
    archives: loadLegacyChildArchives(),
    savedPlans: loadLegacySavedPlans(),
    interactionLogs: loadLegacyInteractionLogs()
  };
}

// 兼容旧导出名（读取的都来自旧全局键，仅用于迁移/备份）
export const loadChatSessions = loadLegacyChatSessions;
export const loadChildArchives = loadLegacyChildArchives;
export const loadInteractionLogs = loadLegacyInteractionLogs;
export const loadSavedPlans = loadLegacySavedPlans;

// ---------------------------------------------------------------------------
// 按账号分片的本地缓存（只写当前登录账号分片；未登录不写）
// ---------------------------------------------------------------------------

export function saveChatSessions(sessions: ChatSession[]): void {
  try {
    const trimmed = sessions
      .filter(hasHistory)
      .slice(0, 30)
      .map((s) => ({
        ...s,
        messages: s.messages.map((m) => ({
          ...m,
          photoDataUrl: undefined,
          artifact: m.artifact ? stripHeavyArtifact(m.artifact) : undefined
        })),
        activeArtifact: s.activeArtifact ? stripHeavyArtifact(s.activeArtifact) : undefined
      }));
    writeUserCache('sessions', trimmed);
  } catch {
    // ignore
  }
}

export function saveChildArchives(records: ChildArchiveRecord[]): void {
  try {
    writeUserCache('archives', records);
  } catch {
    // ignore
  }
}

export function saveInteractionLogs(logs: InteractionLogEntry[]): void {
  try {
    writeUserCache('logs', logs.slice(0, 100));
  } catch {
    // ignore
  }
}

export function saveSavedPlans(plans: SavedClassPlan[]): void {
  try {
    const compact = plans.slice(0, 80).map((p) => ({
      ...p,
      artifact: p.artifact ? stripHeavyArtifact(p.artifact) : undefined
    }));
    writeUserCache('savedPlans', compact);
  } catch {
    // ignore
  }
}

export interface WorkspaceBackupPayload {
  version: string;
  exportedAt: string;
  /** 只读旧数据兼容，不作为运行时输入：仅用于旧备份导出/展示迁移 */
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
    archives: loadLegacyChildArchives(),
    savedPlans: loadLegacySavedPlans(),
    customKnowledge: loadLegacyCustomKnowledge(),
    customPrompts: loadCustomPrompts()
  };
}
