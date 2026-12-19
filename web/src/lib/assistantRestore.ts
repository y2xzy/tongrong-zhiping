import type { ChatSession } from '@shared/types';
import { isTerminalRunStatus } from '@shared/assistant/types';

export interface UnfinishedAssistantTask {
  sessionId: string;
  runId: string;
  view: 'assistant' | 'chat';
}

/**
 * D7：刷新/重进后找出仍未完成的助手任务，用于自动回到能看到计划卡片的视图。
 * 优先「融合教研助手」里的未完成任务；没有时再回退到含未完成任务的普通会话。
 */
export function findUnfinishedAssistantTask(sessions: ChatSession[]): UnfinishedAssistantTask | null {
  const pickLatest = (kind: 'assistant' | 'chat'): UnfinishedAssistantTask | null => {
    let best: UnfinishedAssistantTask | null = null;
    let bestAt = -1;
    for (const session of sessions) {
      if ((session.kind === 'assistant') !== (kind === 'assistant')) continue;
      for (const msg of session.messages ?? []) {
        const assistant = msg.assistant;
        if (!assistant?.runId) continue;
        if (isTerminalRunStatus(assistant.status)) continue;
        const at = typeof msg.createdAt === 'number' ? msg.createdAt : typeof session.updatedAt === 'number' ? session.updatedAt : 0;
        if (best === null || at > bestAt) {
          bestAt = at;
          best = { sessionId: session.id, runId: assistant.runId, view: kind === 'assistant' ? 'assistant' : 'chat' };
        }
      }
    }
    return best;
  };
  return pickLatest('assistant') ?? pickLatest('chat');
}