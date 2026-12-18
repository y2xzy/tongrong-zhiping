import type {
  AgentStageEvent,
  ChatTurnRequest,
  ChatTurnResponse,
  CustomPromptMap,
  KnowledgeEntry,
  LLMConfig
} from '@shared/types';

export interface ExecuteChatTurnParams {
  request: ChatTurnRequest;
  llmConfig: LLMConfig;
  customPrompts: CustomPromptMap;
  customKnowledge: KnowledgeEntry[];
  onStageEvent: (event: AgentStageEvent) => void;
  signal?: AbortSignal;
}

async function readErrorMessage(resp: Response, fallback: string): Promise<string> {
  try {
    const data = (await resp.json()) as { message?: string };
    if (data?.message) return data.message;
  } catch {
    // ignore non-JSON error bodies
  }
  return fallback;
}

async function consumeSSEStream<T>(
  resp: Response,
  onStageEvent: (event: AgentStageEvent) => void
): Promise<T> {
  if (!resp.body) {
    throw new Error('服务端没有返回可读取的数据流，请稍后点「重试一次」。');
  }
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalResult: T | null = null;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() ?? '';

    for (const block of blocks) {
      const lines = block.split('\n');
      let eventName = 'message';
      let dataLine = '';
      for (const line of lines) {
        if (line.startsWith('event:')) eventName = line.slice(6).trim();
        if (line.startsWith('data:')) dataLine += line.slice(5).trim();
      }
      if (!dataLine) continue;
      const parsed = JSON.parse(dataLine);
      if (eventName === 'stage') {
        onStageEvent(parsed as AgentStageEvent);
      } else if (eventName === 'result') {
        finalResult = parsed as T;
      } else if (eventName === 'error') {
        throw new Error(parsed.message || '在线模型这次没能完成，请点「重试一次」。');
      }
    }
  }

  if (!finalResult) {
    throw new Error('服务端数据流意外中断，请点「重试一次」。');
  }
  return finalResult;
}

/**
 * 所有推理都交给云端工作台接口完成；接口失败时直接抛出明确错误，
 * 不在浏览器里偷偷兜底，更不生成任何模板内容。
 */
export async function executeChatTurn({
  request,
  llmConfig,
  customPrompts,
  customKnowledge,
  onStageEvent,
  signal
}: ExecuteChatTurnParams): Promise<ChatTurnResponse> {
  let resp: Response;
  try {
    resp = await fetch('/api/chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream'
      },
      body: JSON.stringify({
        request,
        llmConfig,
        customPrompts,
        customKnowledge,
        stream: true
      }),
      signal
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error('连不上云端工作台服务，请检查网络后点「重试一次」。');
  }

  if (!resp.ok) {
    throw new Error(await readErrorMessage(resp, `云端工作台暂时不可用（HTTP ${resp.status}），请点「重试一次」。`));
  }

  const contentType = resp.headers.get('content-type') || '';
  if (!contentType.includes('text/event-stream')) {
    const json = (await resp.json()) as ChatTurnResponse & { ok: boolean; message?: string };
    if (!json.ok) {
      throw new Error(json.message || '云端工作台没有返回可用结果，请点「重试一次」。');
    }
    for (const s of json.stages ?? []) {
      onStageEvent(s);
    }
    return json;
  }
  return consumeSSEStream<ChatTurnResponse>(resp, onStageEvent);
}

export async function testBackendHealth(): Promise<{
  backendReachable: boolean;
  hasServerDeepSeekKey: boolean;
  defaultBaseUrl: string;
  defaultModel: string;
  hasVisionOcr: boolean;
}> {
  try {
    const resp = await fetch('/api/health');
    if (!resp.ok) throw new Error('not ok');
    const data = (await resp.json()) as {
      ok: boolean;
      hasServerDeepSeekKey: boolean;
      defaultBaseUrl?: string;
      defaultModel?: string;
      hasVisionOcr?: boolean;
    };
    return {
      backendReachable: Boolean(data.ok),
      hasServerDeepSeekKey: Boolean(data.hasServerDeepSeekKey),
      defaultBaseUrl: data.defaultBaseUrl || 'https://api.deepseek.com/v1',
      defaultModel: data.defaultModel || 'deepseek-chat',
      hasVisionOcr: Boolean(data.hasVisionOcr)
    };
  } catch {
    return {
      backendReachable: false,
      hasServerDeepSeekKey: false,
      defaultBaseUrl: 'https://api.deepseek.com/v1',
      defaultModel: 'deepseek-chat',
      hasVisionOcr: false
    };
  }
}