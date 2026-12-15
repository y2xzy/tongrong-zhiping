import { runAgentModule } from '@shared/agent/orchestrator';
import type {
  AgentStageEvent,
  AnyModuleOutput,
  AnyModulePayload,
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Runs the 4-stage pipeline preferring the backend SSE endpoint (`/api/run-module`),
 * and seamlessly falling back to the isomorphic in-browser engine on static hosting
 * or network interruption with gentle stage pacing for clarity.
 */
export async function executeAgentPipeline({
  payload,
  llmConfig,
  customPrompts,
  customKnowledge,
  onStageEvent
}: ExecuteAgentParams): Promise<{ output: AnyModuleOutput; stages: AgentStageEvent[] }> {
  const tryBackend = async (): Promise<{ output: AnyModuleOutput; stages: AgentStageEvent[] }> => {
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

    if (!resp.ok || !resp.body) {
      throw new Error(`HTTP ${resp.status}`);
    }

    const contentType = resp.headers.get('content-type') || '';
    if (!contentType.includes('text/event-stream')) {
      const json = (await resp.json()) as { ok: boolean; output: AnyModuleOutput; stages: AgentStageEvent[] };
      if (!json.ok) throw new Error('Backend returned failure');
      for (const s of json.stages ?? []) {
        onStageEvent(s);
        await sleep(120);
      }
      return { output: json.output, stages: json.stages ?? [] };
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finalResult: { output: AnyModuleOutput; stages: AgentStageEvent[] } | null = null;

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
          finalResult = parsed as { output: AnyModuleOutput; stages: AgentStageEvent[] };
        } else if (eventName === 'error') {
          throw new Error(parsed.message || 'SSE Error');
        }
      }
    }

    if (!finalResult) {
      throw new Error('SSE stream ended without result');
    }
    return finalResult;
  };

  try {
    return await tryBackend();
  } catch {
    const collected: AgentStageEvent[] = [];
    const res = await runAgentModule(payload, {
      llmConfig,
      customPrompts,
      customKnowledge,
      onStageEvent: (ev) => collected.push(ev)
    });

    for (const ev of collected) {
      onStageEvent(ev);
      if (ev.status !== 'running') {
        await sleep(140);
      }
    }
    return res;
  }
}

export async function testBackendHealth(): Promise<{
  backendReachable: boolean;
  hasServerDeepSeekKey: boolean;
  defaultModel: string;
}> {
  try {
    const resp = await fetch('/api/health');
    if (!resp.ok) throw new Error('not ok');
    const data = (await resp.json()) as {
      ok: boolean;
      hasServerDeepSeekKey: boolean;
      defaultModel: string;
    };
    return {
      backendReachable: Boolean(data.ok),
      hasServerDeepSeekKey: Boolean(data.hasServerDeepSeekKey),
      defaultModel: data.defaultModel || 'deepseek-chat'
    };
  } catch {
    return {
      backendReachable: false,
      hasServerDeepSeekKey: false,
      defaultModel: 'deepseek-chat'
    };
  }
}
