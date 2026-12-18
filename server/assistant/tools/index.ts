import type { AssistantToolName } from '../../../shared/assistant/types';
import type { AssistantTool } from './shared';
import { analyzeObservation } from './analyzeObservation';
import { optimizeLesson } from './optimizeLesson';
import { generateToy } from './generateToy';
import { searchKnowledge } from './searchKnowledge';
import { queryArchive } from './queryArchive';
import { saveArchive } from './saveArchive';
import { savePlan } from './savePlan';
import { exportDoc } from './exportDoc';

export type { AssistantTool, AssistantToolContext, AssistantToolResult } from './shared';
export { toStepError, CONFIRM_REQUIRED_TOOLS } from './shared';

export const assistantTools: Record<AssistantToolName, AssistantTool> = {
  analyzeObservation,
  optimizeLesson,
  generateToy,
  searchKnowledge,
  queryArchive,
  saveArchive,
  savePlan,
  exportDoc
};