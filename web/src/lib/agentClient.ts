import { runChatTurn } from '@shared/agent/chatEngine';
import { runAgentModule } from '@shared/agent/orchestrator';
import type {
  AgentStageEvent,
  AnyModuleOutput,
  AnyModulePayload,
  ChatTurnRequest,
  ChatTurnResponse,
  CustomPromptMap,
  KnowledgeEntry,
  LLMConfig
} from '@shared/types';

export interface ExecuteAgentParams {
  payload: AnyModulePayload;
  llmConfig: LLMConfig;
  customPrompts: CustomPromptMap;
  customKnowledge: KnowledgeEntry[];
  onStageEvent: (event: AgentStageEvent) => void;
}

export interface ExecuteChatTurnParams {
  request: ChatTurnRequest;
  llmConfig: LLMConfig;
  customPrompts: CustomPromptMap;
  customKnowledge: KnowledgeEntry[];
  onStageEvent: (event: AgentStageEvent) => void;
  signal?: AbortSignal;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function recordBackendFailure(
  error: unknown,
  result: { stages: AgentStageEvent[] },
  output: AnyModuleOutput | undefined,
  onStageEvent: (event: AgentStageEvent) => void
) {
  const reason = '工作台接口请求失败，已在浏览器继续处理。' + (error instanceof Error ? error.message : '连接异常');
  const warning: AgentStageEvent = { stage: 1, name: '工作台连接', status: 'warn', summary: reason };
  result.stages.unshift(warning);
  if (output?.modeUsed === 'offline') output.fallbackReason = [reason, output.fallbackReason].filter(Boolean).join('。');
  onStageEvent(warning);
}

async function consumeSSEStream<T>(
  resp: Response,
  onStageEvent: (event: AgentStageEvent) => void
): Promise<T> {
  if (!resp.body) {
    throw new Error('Response body unavailable');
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
        throw new Error(parsed.message || 'SSE Error');
      }
    }
  }

  if (!finalResult) {
    throw new Error('SSE stream ended without result');
  }
  return finalResult;
}

export async function executeAgentPipeline({
  payload,
  llmConfig,
  customPrompts,
  customKnowledge,
  onStageEvent
}: ExecuteAgentParams): Promise<{ output: AnyModuleOutput; stages: AgentStageEvent[] }> {
  try {
    const resp = await fetch('/api/run-module', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream'
      },
      body: JSON.stringify({
        payload,
        llmConfig,
        customPrompts,
        customKnowledge,
        stream: true
      })
    });

    if (!resp.ok || !resp.body) throw new Error(`HTTP ${resp.status}`);
    const contentType = resp.headers.get('content-type') || '';
    if (!contentType.includes('text/event-stream')) {
      const json = (await resp.json()) as { ok: boolean; output: AnyModuleOutput; stages: AgentStageEvent[] };
      if (!json.ok) throw new Error('Backend returned failure');
      for (const s of json.stages ?? []) {
        onStageEvent(s);
        await sleep(100);
      }
      return { output: json.output, stages: json.stages ?? [] };
    }
    return await consumeSSEStream<{ output: AnyModuleOutput; stages: AgentStageEvent[] }>(resp, onStageEvent);
  } catch (err) {
    const collected: AgentStageEvent[] = [];
    const res = await runAgentModule(payload, {
      llmConfig,
      customPrompts,
      customKnowledge,
      onStageEvent: (ev) => collected.push(ev)
    });

    recordBackendFailure(err, res, res.output, onStageEvent);
    for (const ev of collected) {
      onStageEvent(ev);
      if (ev.status !== 'running') await sleep(120);
    }
    return res;
  }
}

export async function executeChatTurn({
  request,
  llmConfig,
  customPrompts,
  customKnowledge,
  onStageEvent,
  signal
}: ExecuteChatTurnParams): Promise<ChatTurnResponse> {
  try {
    const resp = await fetch('/api/chat', {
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

    if (!resp.ok || !resp.body) throw new Error(`HTTP ${resp.status}`);
    const contentType = resp.headers.get('content-type') || '';
    if (!contentType.includes('text/event-stream')) {
      const json = (await resp.json()) as ChatTurnResponse & { ok: boolean };
      if (!json.ok) throw new Error('Chat backend failure');
      for (const s of json.stages ?? []) {
        onStageEvent(s);
        await sleep(90);
      }
      return json;
    }
    return await consumeSSEStream<ChatTurnResponse>(resp, onStageEvent);
  } catch (err) {
    if (signal?.aborted) {
      throw err;
    }
    const collected: AgentStageEvent[] = [];
    const res = await runChatTurn(request, {
      llmConfig,
      customPrompts,
      customKnowledge,
      onStageEvent: (ev) => collected.push(ev),
      signal
    });
    recordBackendFailure(err, res, res.artifact, onStageEvent);
    for (const ev of collected) {
      onStageEvent(ev);
      if (ev.status !== 'running') await sleep(100);
    }
    return res;
  }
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
