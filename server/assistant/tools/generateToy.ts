import { evidenceSearchFromKbTool } from '../../../shared/evidence';
import { runAgentModule } from '../../../shared/agent/orchestrator';
import type { AgeGroup, DomainKey, Toy3DInput } from '../../../shared/types';
import {
  incompleteInput,
  isAgeGroup,
  isDomainKey,
  toStepError,
  type AssistantTool
} from './shared';

const SOURCE_MODULES = ['lesson-optimizer', 'observation-tracker', 'standalone'] as const;
const DEFAULT_CONSTRAINTS = '乡村低成本材料可替代，防误吞≥35mm';

export const generateToy: AssistantTool = async (args, ctx) => {
  const sourceModule = args.sourceModule;
  const sourceTitle = typeof args.sourceTitle === 'string' ? args.sourceTitle.trim() : '';
  const ageGroup = args.ageGroup;
  const targetDomainsRaw = args.targetDomains;
  const designGoal = typeof args.designGoal === 'string' ? args.designGoal.trim() : '';
  const constraintsRaw = args.constraints;

  const missingFields: string[] = [];
  const labels: string[] = [];
  if (typeof sourceModule !== 'string' || !(SOURCE_MODULES as readonly string[]).includes(sourceModule)) {
    missingFields.push('sourceModule');
    labels.push('教具依据的来源');
  }
  if (!sourceTitle || sourceTitle.length > 60) {
    missingFields.push('sourceTitle');
    labels.push('依据的活动或观察名称（不超过 60 字）');
  }
  if (!isAgeGroup(ageGroup)) {
    missingFields.push('ageGroup');
    labels.push('班型（小班 3-4 岁 / 中班 4-5 岁 / 大班 5-6 岁）');
  }
  if (
    !Array.isArray(targetDomainsRaw) ||
    targetDomainsRaw.length === 0 ||
    targetDomainsRaw.some((item) => !isDomainKey(item))
  ) {
    missingFields.push('targetDomains');
    labels.push('想锻炼的方面（语言、社交、情绪、认知、感官至少选一项）');
  }
  if (!designGoal || designGoal.length > 120) {
    missingFields.push('designGoal');
    labels.push('想让孩子练什么（不超过 120 字）');
  }
  if (constraintsRaw !== undefined && typeof constraintsRaw !== 'string') {
    missingFields.push('constraints');
    labels.push('制作上的要求');
  }
  if (missingFields.length > 0) return incompleteInput(missingFields, labels);

  const constraints =
    typeof constraintsRaw === 'string' && constraintsRaw.trim() ? constraintsRaw.trim() : DEFAULT_CONSTRAINTS;

  const input: Toy3DInput = {
    sourceModule: sourceModule as Toy3DInput['sourceModule'],
    sourceTitle,
    ageGroup: ageGroup as AgeGroup,
    targetDomains: targetDomainsRaw as DomainKey[],
    designGoal,
    constraints
  };

  try {
    const { output } = await runAgentModule(
      { module: 'toy-3d-studio', input },
      {
        llmConfig: ctx.llmConfig,
        evidenceSearch: evidenceSearchFromKbTool(ctx.kbSearch),
        signal: ctx.signal,
        onStageEvent: ctx.onStageEvent,
        onModelCall: ctx.onModelCall,
        requestId: ctx.requestId
      }
    );
    if (output.module !== 'toy-3d-studio') {
      return { ok: false, error: { code: 'INTERNAL', message: '这一步没有完成，请稍后再试。', retryable: false } };
    }
    if (output.cadResult?.safety?.passed !== true) {
      return {
        ok: false,
        error: {
          code: 'SAFETY_BLOCKED',
          message: '这个教具尺寸不安全，已拦截，没有生成图纸。',
          retryable: false
        }
      };
    }
    return {
      ok: true,
      artifact: output,
      data: {
        title: output.toyName,
        toyName: output.toyName,
        moldId: output.moldId,
        safetyPassed: true,
        evidenceStatus: output.evidenceStatus,
        knowledgeBaseVersion: output.knowledgeBaseVersion,
        evidenceCount: output.evidence?.length ?? 0
      }
    };
  } catch (error) {
    return { ok: false, error: toStepError(error) };
  }
};