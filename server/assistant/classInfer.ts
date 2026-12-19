import type { LLMConfig } from '../../shared/types';
import type { ClassContextSuggestion, ClassType } from '../../shared/classContext';
import { repairAndParseJson } from '../../shared/agent/jsonRepair';
import { callChatCompletions } from '../../shared/agent/orchestrator';

export const CLASS_INFER_SYSTEM_PROMPT = `你是幼儿园老师的“带班信息识别员”。从老师的话里判断他目前带的班型，只输出 JSON，不要解释。

classType 只能是下列之一：
- "toddler"：托班（2-3 岁）
- "small"：小班（3-4 岁）
- "middle"：中班（4-5 岁）
- "large"：大班（5-6 岁）
- "other"：其他班（混龄班、学前班、特教班、资源班等非标准班型，把老师说的班名填进 className，2-12 字）
- "none"：明确说自己没有固定班级 / 不带班（如园长、巡回指导教师、保育员）
- null：话里没有提到任何班型信息

同时提取：
- classCount：老师提到的班级数量（1-99 的整数），没提到填 null
- confidence：0 到 1 的小数，表示你有多确定；只是模糊猜测（如“大一点的孩子”）不要超过 0.5
- evidence：一句话写出依据（不超过 30 字）

【只输出下面这一个 JSON】
{"classType":"toddler"|"small"|"middle"|"large"|"other"|"none"|null,"className":string|null,"classCount":number|null,"confidence":0.0,"evidence":""}`;

const VALID_TYPES: ClassType[] = ['toddler', 'small', 'middle', 'large', 'other', 'none'];

export interface InferClassContextOptions {
  llmConfig: LLMConfig;
  signal?: AbortSignal;
  onModelCall?: () => void;
  requestId?: string;
}

function regexFallback(message: string): ClassContextSuggestion | null {
  const countMatch = /(\d{1,2})\s*个班/.exec(message);
  const classCount = countMatch ? Math.min(99, Math.max(1, Number(countMatch[1]))) : null;
  if (/没有固定(的)?班|不带班|不固定带班|没有班级/.test(message)) {
    return { classType: 'none', className: null, classCount, confidence: 0.95, evidence: '老师明确说没有固定班级' };
  }
  if (/(托班|2\s*[-–—~到至]\s*3\s*岁|两岁|2\s*岁)/.test(message)) {
    return { classType: 'toddler', className: null, classCount, confidence: 0.92, evidence: '话里提到托班/2-3岁' };
  }
  if (/(小班)/.test(message)) return { classType: 'small', className: null, classCount, confidence: 0.92, evidence: '话里提到小班' };
  if (/(中班)/.test(message)) return { classType: 'middle', className: null, classCount, confidence: 0.92, evidence: '话里提到中班' };
  if (/(大班)/.test(message)) return { classType: 'large', className: null, classCount, confidence: 0.92, evidence: '话里提到大班' };
  const other = /(混龄班|混龄|学前班|特教班|资源班|融合班)/.exec(message);
  if (other) {
    return { classType: 'other', className: other[1], classCount, confidence: 0.9, evidence: `话里提到${other[1]}` };
  }
  return null;
}

function sanitizeSuggestion(raw: unknown): ClassContextSuggestion | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const classType = VALID_TYPES.includes(r.classType as ClassType) ? (r.classType as ClassType) : null;
  if (!classType) return null;
  const className =
    classType === 'other' && typeof r.className === 'string' && r.className.trim() && r.className.trim().length <= 12
      ? r.className.trim()
      : classType === 'other' && typeof r.className === 'string' && r.className.trim()
        ? r.className.trim().slice(0, 12)
        : null;
  const classCount =
    typeof r.classCount === 'number' && Number.isFinite(r.classCount) && r.classCount >= 1 && r.classCount <= 99
      ? Math.round(r.classCount)
      : null;
  let confidence = typeof r.confidence === 'number' && Number.isFinite(r.confidence) ? r.confidence : 0;
  confidence = Math.min(1, Math.max(0, confidence));
  if (classType === 'other' && !className) {
    return { classType, className: '其他班', classCount, confidence: Math.min(confidence, 0.6), evidence: String(r.evidence ?? '').slice(0, 120) };
  }
  return {
    classType,
    className,
    classCount,
    confidence,
    evidence: typeof r.evidence === 'string' ? r.evidence.slice(0, 120) : ''
  };
}

/**
 * 班型识别（模型只负责“提出建议”）：返回 null 表示话里没有班型信息或模型没给出可用结果。
 * 调用失败时退回确定性关键词判断（只识别非常明确的“小班/中班/大班/没有固定班级”等）。
 */
/**
 * 从当前会话消息/历史中给出班型建议（只返回 suggestion，不读取也不接受任何全局 defaultAgeGroup 或旧 ageGroup）。
 * 是否追问、采用哪条建议由前端按当前会话唯一 classContext 状态机决定；其他会话不受影响。
 */
export async function inferClassContext(
  input: { message: string; history?: Array<{ role: 'user' | 'assistant'; content: string }> },
  options: InferClassContextOptions
): Promise<ClassContextSuggestion | null> {
  const message = input.message.trim().slice(0, 2000);
  if (!message) return null;
  const historyLines = (input.history ?? [])
    .slice(-4)
    .map((t) => `${t.role === 'user' ? '老师' : '助手'}：${(t.content ?? '').replace(/\s+/g, ' ').slice(0, 120)}`)
    .join('\n');
  const userPrompt = historyLines ? `【最近对话】\n${historyLines}\n\n【老师这句话】\n${message}` : message;

  try {
    const config: LLMConfig = { ...options.llmConfig, temperature: 0 };
    const raw = await callChatCompletions(
      config,
      [
        { role: 'system', content: CLASS_INFER_SYSTEM_PROMPT },
        { role: 'user', content: userPrompt }
      ],
      {
        maxTokens: 200,
        reasoningEffort: 'low',
        timeoutMs: 15000,
        signal: options.signal,
        onModelCall: options.onModelCall,
        requestId: options.requestId,
        feature: 'class-infer'
      }
    );
    const parsed = repairAndParseJson<unknown>(raw);
    const suggestion = sanitizeSuggestion(parsed);
    if (suggestion) return suggestion;
    return regexFallback(message);
  } catch {
    return regexFallback(message);
  }
}
