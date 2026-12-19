import type { AgeGroup, AgentStageEvent, CanvasArtifact, DomainKey, KbSearchResponse, KnowledgeCategory, LLMConfig, PlayZone } from '../../../shared/types';
import type { AssistantStepError } from '../../../shared/assistant/types';
import {
  AgentUnavailableError,
  ModelOutputError,
  QuotaExceededError,
  toTeacherFacingMessage
} from '../../../shared/agent/errors';

/** 知识库检索适配器：由路由层用当前登录账号的 Cookie 调用服务端 POST /api/kb/search */
export type KbToolSearchOutcome =
  | { ok: true; data: KbSearchResponse }
  | { ok: false; reason: 'unavailable' | 'unauthorized' | 'error'; status?: number };

export interface AssistantToolContext {
  userId: string;
  runId: string;
  stepId: string;
  /** 稳定幂等键：同一 run 的同一计划步骤在重试/恢复/重复回调中不变，副作用工具据此避免重复写入 */
  idempotencyKey?: string;
  signal: AbortSignal;
  llmConfig: LLMConfig; // 服务端配置
  onStageEvent: (e: AgentStageEvent) => void; // 执行器会补 stepId 再发 SSE
  onModelCall: () => void;
  /** 服务端请求追踪号（仅进脱敏模型诊断日志） */
  requestId?: string;
  /** 知识库检索统一入口：只允许走服务端知识库（KbService），不直接读知识库 JSON，也不走旧 shared/rag */
  kbSearch?: (input: {
    query: string;
    category?: string;
    topK?: number;
    categories?: KnowledgeCategory[];
    ageGroup?: AgeGroup;
    domains?: DomainKey[];
  }) => Promise<KbToolSearchOutcome>;
}

/** 需要教师先确认的写入/导出工具（执行器统一按此判断，避免只靠各工具自觉） */
export const CONFIRM_REQUIRED_TOOLS: ReadonlySet<string> = new Set(['saveArchive', 'savePlan', 'exportDoc']);

export interface AssistantToolResult {
  ok: boolean;
  data?: Record<string, unknown>;
  artifact?: CanvasArtifact;
  error?: AssistantStepError;
}

export type AssistantTool = (
  args: Record<string, unknown>,
  ctx: AssistantToolContext
) => Promise<AssistantToolResult>;

export const AGE_GROUPS: AgeGroup[] = ['2-3', '3-4', '4-5', '5-6'];

export const PLAY_ZONES: PlayZone[] = [
  '入园问好',
  '进餐',
  '午睡',
  '盥洗如厕',
  '游戏活动',
  '同伴交往',
  '集体活动',
  '活动转换',
  '户外',
  '生活过渡环节',
  '建构区',
  '角色区',
  '美工区',
  '户外感统',
  '绘本阅读'
];

export const DOMAIN_KEYS: DomainKey[] = ['language', 'social', 'emotion', 'cognition', 'sensory'];

export function isAgeGroup(value: unknown): value is AgeGroup {
  return typeof value === 'string' && (AGE_GROUPS as string[]).includes(value);
}

export function isPlayZone(value: unknown): value is PlayZone {
  return typeof value === 'string' && (PLAY_ZONES as string[]).includes(value);
}

export function isDomainKey(value: unknown): value is DomainKey {
  return typeof value === 'string' && (DOMAIN_KEYS as string[]).includes(value);
}

export function needsInput(message: string, missingFields?: string[]): AssistantToolResult {
  return {
    ok: false,
    error: {
      code: 'NEEDS_INPUT',
      message,
      retryable: false,
      ...(missingFields && missingFields.length > 0 ? { missingFields } : {})
    }
  };
}

/** 类型不对 / 不在枚举 / 缺必填：统一按 NEEDS_INPUT 追问。 */
export function incompleteInput(missingFields: string[], labels: string[]): AssistantToolResult {
  return needsInput(`这一步需要的信息还不全，请补充后再试：${labels.join('、')}。`, missingFields);
}

export function toStepError(error: unknown): AssistantStepError {
  if (error instanceof QuotaExceededError) {
    return { code: 'QUOTA_EXCEEDED', message: error.message, retryable: false };
  }
  if (error instanceof AgentUnavailableError) {
    return { code: error.code, message: error.message, retryable: error.code !== 'CLIENT_DISCONNECT' };
  }
  if (error instanceof ModelOutputError) {
    return { code: 'MODEL_OUTPUT', message: error.message, retryable: true };
  }
  if (error instanceof Error && /abort/i.test(error.name)) {
    return { code: 'CANCELLED', message: '已取消。', retryable: false };
  }
  return { code: 'INTERNAL', message: toTeacherFacingMessage(error), retryable: false };
}