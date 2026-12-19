import type { ChatMessage, ChatSession, ChatTurnResponse } from '@shared/types';

export interface ChatResponseMergeResult {
  session: ChatSession;
  hadAssistantReply: boolean;
  shouldActivateArtifact: boolean;
}

/**
 * D3：把单轮对话回复并入会话。
 * - 仅新对话首条回复可更新标题/分类；已有会话永不改写标题；
 * - 仅新对话首条回复可自动挂载并展开画布；已有会话只追加消息与新成果卡片，原画布保持不变；
 * - 观察成果里带具体化名时写回会话，供后续追问沿用（D5）。
 */
export function mergeChatResponseIntoSession(
  session: ChatSession,
  resp: ChatTurnResponse,
  assistantMsg: ChatMessage,
  now: number
): ChatResponseMergeResult {
  const hadAssistantReply = session.messages.some((m) => m.role === 'assistant');
  const shouldActivateArtifact = Boolean(resp.artifact) && !hadAssistantReply;
  const nextChildAlias =
    resp.artifact?.module === 'observation-tracker' &&
    resp.artifact.childAlias &&
    resp.artifact.childAlias !== '该幼儿'
      ? resp.artifact.childAlias
      : session.childAlias;
  const nextSession: ChatSession = {
    ...session,
    title: session.kind === 'assistant' ? session.title : hadAssistantReply ? session.title : resp.suggestedTitle || session.title,
    category: !hadAssistantReply ? resp.suggestedCategory ?? session.category : session.category,
    ...(nextChildAlias ? { childAlias: nextChildAlias } : {}),
    updatedAt: now,
    messages: [...session.messages, assistantMsg],
    activeMessageId: shouldActivateArtifact ? assistantMsg.id : session.activeMessageId,
    activeArtifact: shouldActivateArtifact ? resp.artifact : session.activeArtifact
  };
  return { session: nextSession, hadAssistantReply, shouldActivateArtifact };
}