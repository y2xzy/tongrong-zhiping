import type { AssistantToolName } from '../../../shared/assistant/types';
import type { AssistantTool } from './shared';
import { analyzeObservation } from './analyzeObservation';
import { optimizeLesson } from './optimizeLesson';
import { generateToy } from './generateToy';

export type { AssistantTool, AssistantToolContext, AssistantToolResult } from './shared';
export { toStepError } from './shared';

export const assistantTools: Record<AssistantToolName, AssistantTool> = {
  analyzeObservation,
  optimizeLesson,
  generateToy
};