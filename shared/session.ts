import type { ChatSession } from './types';

/** 融合教研助手是独立工作区，不伪装成聊天会话。 */
export function isAssistantWorkspaceSession(session: Pick<ChatSession, 'kind' | 'title'>): boolean {
  return session.kind === 'assistant' || session.title === '融合教研助手';
}

/** 聊天会话列表只展示普通教研记录，隐藏助手工作区（含历史遗留的伪会话）。 */
export function isVisibleChatSession(session: Pick<ChatSession, 'kind' | 'title'>): boolean {
  return !isAssistantWorkspaceSession(session);
}