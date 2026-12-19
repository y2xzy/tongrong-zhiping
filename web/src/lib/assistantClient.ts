import type { AgeGroup, CanvasArtifact, ChatTurnResponse, PlayZone } from '@shared/types';
import type { ClassContext, ClassContextSuggestion } from '@shared/classContext';
import type {
  AssistantMissingField,
  AssistantPlan,
  AssistantRun,
  AssistantRunEvent,
  AssistantRunStatus,
  AssistantStepState
} from '@shared/assistant/types';

export interface PlanTurnInput {
  message: string;
  conversationId?: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  activeArtifact?: CanvasArtifact | null;
  ageGroupHint?: AgeGroup;
  sceneHint?: PlayZone;
  customScene?: string;
  childAliasHint?: string;
  allowCreateCompanionActivity?: boolean;
  /** 已由教师确认（或模型高置信度判定）的班型上下文 */
  classContext?: ClassContext;
}

export type PlanTurnResult =
  | { mode: 'single'; chat: ChatTurnResponse }
  | { mode: 'clarify'; reply: string; missing: AssistantMissingField[] }
  | { mode: 'plan'; runId: string; plan: AssistantPlan; run: AssistantRun };

/** 前端内存中的计划运行视图（由 SSE 事件与服务端快照合成）。 */
export interface AssistantRunView {
  runId: string;
  plan: AssistantPlan | null;
  steps: AssistantStepState[];
  runStatus: AssistantRunStatus;
  stageTexts?: Record<string, string>;
  errorText?: string;
  expired?: boolean;
  classContext?: ClassContext;
}

export class AssistantApiError extends Error {
  status: number;
  code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'AssistantApiError';
    this.status = status;
    this.code = code;
  }
}

function notifyUnauthorized(): void {
  try {
    window.dispatchEvent(new Event('trzp:unauthorized'));
  } catch {
    // ignore
  }
}

async function readError(resp: Response, fallback: string): Promise<AssistantApiError> {
  try {
    const data = (await resp.json()) as { message?: string; code?: string };
    return new AssistantApiError(
      data?.message || fallback,
      resp.status,
      data?.code || `HTTP_${resp.status}`
    );
  } catch {
    return new AssistantApiError(fallback, resp.status, `HTTP_${resp.status}`);
  }
}

/** 多动作请求先问规划器：返回单步 / 追问 / 计划三种结果。 */
export async function planAssistantTurn(input: PlanTurnInput): Promise<PlanTurnResult> {
  let resp: Response;
  try {
    resp = await fetch('/api/assistant/plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: input.message,
        conversationId: input.conversationId,
        history: input.history,
        activeArtifact: input.activeArtifact ?? null,
        ageGroupHint: input.ageGroupHint,
        sceneHint: input.sceneHint,
        customScene: input.customScene,
        childAliasHint: input.childAliasHint,
        allowCreateCompanionActivity: input.allowCreateCompanionActivity,
        classContext: input.classContext
      })
    });
  } catch {
    throw new Error('连不上云端工作台服务，请检查网络后点「重试一次」。');
  }

  if (resp.status === 401) {
    notifyUnauthorized();
    throw await readError(resp, '登录已过期，请重新登录');
  }
  if (!resp.ok) {
    throw await readError(resp, `云端工作台暂时不可用（HTTP ${resp.status}），请点「重试一次」。`);
  }

  const data = (await resp.json()) as {
    ok?: boolean;
    mode?: string;
    message?: string;
    chat?: ChatTurnResponse;
    reply?: string;
    missing?: AssistantMissingField[];
    runId?: string;
    plan?: AssistantPlan;
    run?: AssistantRun;
  };
  if (!data?.ok) {
    throw new Error(data?.message || '云端工作台没有返回可用结果，请点「重试一次」。');
  }
  if (data.mode === 'single' && data.chat) {
    return { mode: 'single', chat: data.chat };
  }
  if (data.mode === 'clarify') {
    return {
      mode: 'clarify',
      reply: typeof data.reply === 'string' ? data.reply : '',
      missing: Array.isArray(data.missing) ? data.missing : []
    };
  }
  if (data.mode === 'plan' && data.runId && data.plan && data.run) {
    return { mode: 'plan', runId: data.runId, plan: data.plan, run: data.run };
  }
  throw new Error('云端工作台没有返回可用结果，请点「重试一次」。');
}

const SSE_EVENT_NAMES = new Set(['plan', 'step', 'stage', 'summary', 'error']);

/**
 * 读取服务端 SSE 流：
 * - 解析 id 行与 data.seq（游标），跳过 seq <= initialCursor 的重复事件；
 * - 回调的 event 上附带 seq，供上层记录断线重连游标。
 */
async function consumeAssistantSse(
  resp: Response,
  onEvent: (event: AssistantRunEvent) => void,
  initialCursor = 0
): Promise<number> {
  if (!resp.body) {
    throw new AssistantApiError('服务端没有返回可读取的数据流，请稍后再试。', 500, 'NO_STREAM');
  }
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let lastSeq = initialCursor;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() ?? '';
    for (const block of blocks) {
      let eventName = '';
      let dataLine = '';
      let idLine = '';
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) eventName = line.slice(6).trim();
        if (line.startsWith('data:')) dataLine += line.slice(5).trim();
        if (line.startsWith('id:')) idLine = line.slice(3).trim();
      }
      if (!eventName || !dataLine || !SSE_EVENT_NAMES.has(eventName)) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(dataLine);
      } catch {
        continue;
      }
      const dataSeq =
        parsed && typeof parsed === 'object' && typeof (parsed as { seq?: unknown }).seq === 'number'
          ? Number((parsed as { seq?: number }).seq)
          : NaN;
      const idSeq = idLine ? Number(idLine) : NaN;
      const seq = Number.isFinite(dataSeq) ? dataSeq : Number.isFinite(idSeq) ? idSeq : NaN;
      if (Number.isFinite(seq)) {
        if (seq <= lastSeq) continue;
        lastSeq = seq;
      }
      onEvent({ event: eventName, data: parsed, ...(Number.isFinite(seq) ? { seq } : {}) } as AssistantRunEvent);
    }
  }
  return lastSeq;
}

/** 发起执行并读取 SSE（plan / step / stage / summary / error 五种事件）。cursor 为已收到的最大事件序号。 */
export async function runAssistantPlan(
  runId: string,
  idempotencyKey: string,
  onEvent: (event: AssistantRunEvent) => void,
  signal?: AbortSignal,
  cursor?: number
): Promise<void> {
  let resp: Response;
  try {
    resp = await fetch('/api/assistant/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({
        runId,
        idempotencyKey,
        ...(typeof cursor === 'number' && cursor > 0 ? { cursor } : {})
      }),
      signal
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error('连不上云端工作台服务，请检查网络后点「重试一次」。');
  }

  if (resp.status === 401) {
    notifyUnauthorized();
    throw await readError(resp, '登录已过期，请重新登录');
  }
  if (!resp.ok) {
    throw await readError(resp, `云端工作台暂时不可用（HTTP ${resp.status}）。`);
  }
  await consumeAssistantSse(resp, onEvent, cursor ?? 0);
}

/** 刷新/断线后按游标接续任务事件流（只订阅，不重新发起或取消服务端任务）。 */
export async function streamAssistantRunEvents(
  runId: string,
  cursor: number,
  onEvent: (event: AssistantRunEvent) => void,
  signal?: AbortSignal
): Promise<number> {
  let resp: Response;
  try {
    resp = await fetch(
      `/api/assistant/runs/${encodeURIComponent(runId)}/events?cursor=${Math.max(0, Math.floor(cursor))}`,
      {
        method: 'GET',
        headers: { Accept: 'text/event-stream' },
        signal
      }
    );
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error('连不上云端工作台服务，请检查网络后点「重试一次」。');
  }

  if (resp.status === 401) {
    notifyUnauthorized();
    throw await readError(resp, '登录已过期，请重新登录');
  }
  if (!resp.ok) {
    throw await readError(resp, `云端工作台暂时不可用（HTTP ${resp.status}）。`);
  }
  return consumeAssistantSse(resp, onEvent, cursor);
}

/**
 * 班型识别：模型只提出建议（不直接拍板）。失败或没有班型信息时返回 null，由教师手动选择。
 * 该类目识别失败不弹错误，不打断老师的正常对话。
 */
export async function inferClassContext(
  message: string,
  history?: Array<{ role: 'user' | 'assistant'; content: string }>
): Promise<ClassContextSuggestion | null> {
  let resp: Response;
  try {
    resp = await fetch('/api/assistant/class-context', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ message, history: history?.slice(-6) })
    });
  } catch {
    return null;
  }
  if (resp.status === 401) {
    notifyUnauthorized();
    return null;
  }
  if (!resp.ok) return null;
  try {
    const data = (await resp.json()) as { ok?: boolean; suggestion?: ClassContextSuggestion | null };
    if (!data?.ok || !data.suggestion) return null;
    return data.suggestion;
  } catch {
    return null;
  }
}

/** 取运行快照；404 / 越权返回 null。 */
export async function getAssistantRun(runId: string): Promise<AssistantRun | null> {
  let resp: Response;
  try {
    resp = await fetch(`/api/assistant/runs/${encodeURIComponent(runId)}`);
  } catch {
    throw new Error('连不上云端工作台服务，请检查网络。');
  }
  if (resp.status === 401) {
    notifyUnauthorized();
    throw await readError(resp, '登录已过期，请重新登录');
  }
  if (resp.status === 404) return null;
  if (!resp.ok) {
    throw await readError(resp, `云端工作台暂时不可用（HTTP ${resp.status}）。`);
  }
  const data = (await resp.json()) as { ok?: boolean; run?: AssistantRun };
  return data?.ok && data.run ? data.run : null;
}

/** 取消计划；404 返回 null。 */
export async function cancelAssistantRun(runId: string): Promise<AssistantRun | null> {
  let resp: Response;
  try {
    resp = await fetch(`/api/assistant/runs/${encodeURIComponent(runId)}/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
  } catch {
    throw new Error('连不上云端工作台服务，请检查网络后再试。');
  }
  if (resp.status === 401) {
    notifyUnauthorized();
    throw await readError(resp, '登录已过期，请重新登录');
  }
  if (resp.status === 404) return null;
  if (!resp.ok) {
    throw await readError(resp, `取消失败（HTTP ${resp.status}），请稍后再试。`);
  }
  const data = (await resp.json()) as { ok?: boolean; run?: AssistantRun; message?: string };
  if (!data?.ok) throw new Error(data?.message || '取消失败，请稍后再试。');
  return data.run ?? null;
}

/** 确认闸门：approve 才会执行写入/导出；cancel 取消这一步及后面未做步骤。 */
export async function confirmAssistantStep(
  runId: string,
  stepId: string,
  decision: 'approve' | 'cancel',
  idempotencyKey?: string
): Promise<AssistantRun> {
  let resp: Response;
  try {
    resp = await fetch(`/api/assistant/runs/${encodeURIComponent(runId)}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stepId, decision, ...(idempotencyKey ? { idempotencyKey } : {}) })
    });
  } catch {
    throw new Error('连不上云端工作台服务，请检查网络后再试。');
  }
  if (resp.status === 401) {
    notifyUnauthorized();
    throw await readError(resp, '登录已过期，请重新登录');
  }
  if (!resp.ok) throw await readError(resp, `确认失败（HTTP ${resp.status}），请稍后再试。`);
  const data = (await resp.json()) as { ok?: boolean; run?: AssistantRun; message?: string };
  if (!data?.ok || !data.run) throw new Error(data?.message || '确认失败，请稍后再试。');
  return data.run;
}

/** needs_input 回答后从原步骤继续：把补充内容填进缺失参数。 */
export async function resumeAssistantStep(
  runId: string,
  stepId: string,
  input: string
): Promise<AssistantRun> {
  let resp: Response;
  try {
    resp = await fetch(`/api/assistant/runs/${encodeURIComponent(runId)}/resume`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stepId, input })
    });
  } catch {
    throw new Error('连不上云端工作台服务，请检查网络后再试。');
  }
  if (resp.status === 401) {
    notifyUnauthorized();
    throw await readError(resp, '登录已过期，请重新登录');
  }
  if (!resp.ok) throw await readError(resp, `继续失败（HTTP ${resp.status}），请稍后再试。`);
  const data = (await resp.json()) as { ok?: boolean; run?: AssistantRun; message?: string };
  if (!data?.ok || !data.run) throw new Error(data?.message || '继续失败，请稍后再试。');
  return data.run;
}