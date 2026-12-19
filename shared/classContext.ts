import type { AgeGroup, ChatIntent, ChatSession } from './types';

/** 班型确认状态机（托班/小班/中班/大班/其他班/没有），挂在每个会话上，按会话隔离。 */
export type ClassType = 'toddler' | 'small' | 'middle' | 'large' | 'other' | 'none';

export const CLASS_TYPE_LABELS: Record<ClassType, string> = {
  toddler: '托班',
  small: '小班',
  middle: '中班',
  large: '大班',
  other: '其他班',
  none: '没有'
};

export const CLASS_TYPE_OPTIONS: ClassType[] = ['toddler', 'small', 'middle', 'large', 'other', 'none'];

export type ClassContextStatus = 'unknown' | 'suggested' | 'confirmed' | 'waiting_for_teacher' | 'paused';

export type ClassContextSource = 'teacher' | 'model';

export interface ClassContext {
  classType: ClassType | null;
  /** classType === 'other' 时教师自填的班名（2–12 字） */
  className: string | null;
  classCount: number | null;
  source: ClassContextSource | null;
  /** 模型建议置信度 0–1；教师确认固定为 1 */
  confidence: number | null;
  status: ClassContextStatus;
  /** 模型判定依据的一句话（给开发者看，不直接展示给老师） */
  evidence?: string | null;
  /** 进入 waiting_for_teacher 的时间戳；超过 10 分钟无回复转 paused */
  waitingSince?: number | null;
}

/** 模型建议置信度 ≥ 该阈值时，视为可直接确认（source = model）；否则只做建议，仍需教师确认。 */
export const CLASS_CONFIDENCE_CONFIRM_THRESHOLD = 0.8;

/** 等待教师回答班型的时长上限：10 分钟无回复转 paused（不丢任务，回答后继续）。 */
export const CLASS_WAIT_TIMEOUT_MS = 10 * 60 * 1000;

export interface ClassContextSuggestion {
  classType: ClassType | null;
  className: string | null;
  classCount: number | null;
  confidence: number;
  evidence: string;
}

export function createUnknownClassContext(): ClassContext {
  return {
    classType: null,
    className: null,
    classCount: null,
    source: null,
    confidence: null,
    status: 'unknown',
    evidence: null,
    waitingSince: null
  };
}

export function isClassType(value: unknown): value is ClassType {
  return typeof value === 'string' && (CLASS_TYPE_OPTIONS as string[]).includes(value);
}

export function classTypeToAgeGroup(classType: ClassType | null | undefined): AgeGroup | null {
  if (classType === 'toddler') return '2-3';
  if (classType === 'small') return '3-4';
  if (classType === 'middle') return '4-5';
  if (classType === 'large') return '5-6';
  return null;
}

export function ageGroupToClassType(ageGroup: AgeGroup | null | undefined): ClassType | null {
  if (ageGroup === '2-3') return 'toddler';
  if (ageGroup === '3-4') return 'small';
  if (ageGroup === '4-5') return 'middle';
  if (ageGroup === '5-6') return 'large';
  return null;
}

export function isClassContextConfirmed(ctx: ClassContext | null | undefined): boolean {
  return Boolean(ctx && ctx.status === 'confirmed' && ctx.classType);
}

/**
 * 新任务唯一允许的年龄段推导入口：只认当前会话已经确认的 classContext。
 * 未确认、其他班、没有固定班级都返回 null；绝不读取旧 localStorage 的 defaultAgeGroup 或会话兼容字段。
 */
export function classContextToAgeGroup(ctx: ClassContext | null | undefined): AgeGroup | null {
  if (!isClassContextConfirmed(ctx)) return null;
  return classTypeToAgeGroup(ctx?.classType);
}

export function describeClassContext(ctx: ClassContext | null | undefined): string {
  if (!ctx || !ctx.classType) return '未设置';
  if (ctx.classType === 'other') {
    return ctx.className ? `其他班（${ctx.className}）` : '其他班';
  }
  if (ctx.classType === 'none') return '没有固定班级';
  return CLASS_TYPE_LABELS[ctx.classType];
}

/** 服务端/前端通用的班型上下文清洗（非法字段一律丢弃，不信任客户端拼的任意对象）。 */
export function normalizeClassContext(raw: unknown): ClassContext | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const classType = isClassType(r.classType) ? r.classType : null;
  if (!classType) return undefined;
  const status: ClassContextStatus =
    r.status === 'confirmed' || r.status === 'waiting_for_teacher' || r.status === 'paused' || r.status === 'suggested'
      ? r.status
      : 'confirmed';
  const source: ClassContextSource | null = r.source === 'teacher' || r.source === 'model' ? r.source : null;
  const className =
    classType === 'other' && typeof r.className === 'string' && r.className.trim()
      ? r.className.trim().slice(0, 12)
      : null;
  const classCount =
    typeof r.classCount === 'number' && Number.isFinite(r.classCount) && r.classCount >= 1 && r.classCount <= 99
      ? Math.round(r.classCount)
      : null;
  return {
    classType,
    className,
    classCount,
    source,
    confidence: typeof r.confidence === 'number' && Number.isFinite(r.confidence) ? r.confidence : source === 'teacher' ? 1 : null,
    status,
    evidence: typeof r.evidence === 'string' ? r.evidence.slice(0, 120) : null,
    waitingSince: typeof r.waitingSince === 'number' && Number.isFinite(r.waitingSince) ? r.waitingSince : null
  };
}

/** 把模型建议合并进当前状态：教师已确认的班型优先级最高，不被模型建议覆盖。 */
export function applyClassSuggestion(current: ClassContext | undefined, suggestion: ClassContextSuggestion): ClassContext {
  const base = current ?? createUnknownClassContext();
  if (base.status === 'confirmed' && base.source === 'teacher') return base;
  if (!suggestion.classType) return base;
  const high = suggestion.confidence >= CLASS_CONFIDENCE_CONFIRM_THRESHOLD;
  return {
    classType: suggestion.classType,
    className: suggestion.classType === 'other' ? suggestion.className : null,
    classCount: suggestion.classCount,
    source: 'model',
    confidence: suggestion.confidence,
    status: high ? 'confirmed' : 'suggested',
    evidence: suggestion.evidence || null,
    waitingSince: null
  };
}

/** 教师确认结果（优先级最高）。 */
export function applyTeacherClassChoice(input: {
  classType: ClassType;
  className?: string | null;
  classCount?: number | null;
}): ClassContext {
  const className =
    input.classType === 'other' && input.className && input.className.trim() ? input.className.trim().slice(0, 12) : null;
  const classCount =
    typeof input.classCount === 'number' && Number.isFinite(input.classCount) && input.classCount >= 1 && input.classCount <= 99
      ? Math.round(input.classCount)
      : null;
  return {
    classType: input.classType,
    className,
    classCount,
    source: 'teacher',
    confidence: 1,
    status: 'confirmed',
    evidence: '教师选择',
    waitingSince: null
  };
}

const CLASS_NEED_SIGNAL_RE =
  /观察|记录|评估|分析|教案|备课|活动|上课|课程|教具|3D|图纸|打印|模型|档案|方案|话术|家长|祖辈|支持|引导|策略|游戏|环节|目标|孩子.*(表现|情况|问题)|看一个孩子/i;

const SMALL_TALK_RE =
  /^(你好|您好|嗨|哈喽|hi|hello|在吗|谢谢|多谢|感谢|再见|拜拜|你是谁|你叫什么|你能做什么|你会什么|老师好|早上好|上午好|下午好|晚上好|早安|晚安|111|\d+)(呀|啊|哦|呢|啦)?[？?！!。.\s~～]*$/i;

/**
 * 只有当前任务确实需要年龄段信息时才追问班型。
 * 普通闲聊、短消息（如“111”）、纯问候、与年龄无关的知识问答不触发班型追问；
 * 即使前端带着旧 intent，也不得对“111”/问候追问。
 */
export function taskNeedsClassType(input: {
  text: string;
  intent?: ChatIntent;
  forceAssistant?: boolean;
}): boolean {
  const text = input.text.trim();
  if (!text) return false;
  if (SMALL_TALK_RE.test(text)) return false;
  if (text.length < 4) return false;
  if (input.intent && input.intent !== 'auto') return true;
  return CLASS_NEED_SIGNAL_RE.test(text);
}

/**
 * 新任务是否要发班型追问卡：只看当前会话的 classContext，不读取任何全局 defaultAgeGroup / 旧 ageGroup 字段。
 */
export function sessionNeedsClassAsk(
  session: Pick<ChatSession, 'classContext'> | null | undefined,
  input: { text: string; intent?: ChatIntent; forceAssistant?: boolean }
): boolean {
  if (isClassContextConfirmed(session?.classContext)) return false;
  return taskNeedsClassType(input);
}

/**
 * 教师确认班型后只写入指定会话的 classContext（并收起该会话的追问卡），不触碰其他会话，也不写旧 ageGroup 字段。
 */
export function withTeacherClassConfirmed(sessions: ChatSession[], sessionId: string, confirmed: ClassContext): ChatSession[] {
  const label = describeClassContext(confirmed);
  return sessions.map((session) => {
    if (session.id !== sessionId) return session;
    return {
      ...session,
      classContext: confirmed,
      pendingAssistantTurn: undefined,
      messages: session.messages.map((msg) =>
        msg.classAsk && !msg.classAsk.answered
          ? { ...msg, classAsk: { ...msg.classAsk, answered: true, answerLabel: label, paused: false } }
          : msg
      )
    };
  });
}

/** 等待超过 10 分钟无回复 → 转 paused（仅 waiting_for_teacher 且有待续任务时触发）。 */
export function shouldPauseClassWait(ctx: ClassContext | undefined, now: number): boolean {
  if (!ctx || ctx.status !== 'waiting_for_teacher') return false;
  if (typeof ctx.waitingSince !== 'number') return false;
  return now - ctx.waitingSince >= CLASS_WAIT_TIMEOUT_MS;
}