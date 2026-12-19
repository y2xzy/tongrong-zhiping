import { enforceObservationEthics } from '../../../shared/ethics/guardrail';
import { evidenceSearchFromKbTool } from '../../../shared/evidence';
import { hasSubstantiveObservationContent } from '../../../shared/agent/inputGuards';
import { observationSceneLabel } from '../../../shared/agent/rules';
import { runAgentModule } from '../../../shared/agent/orchestrator';
import type { AgeGroup, ObservationInput, PlayZone } from '../../../shared/types';
import {
  incompleteInput,
  isAgeGroup,
  isPlayZone,
  needsInput,
  toStepError,
  type AssistantTool
} from './shared';

export const analyzeObservation: AssistantTool = async (args, ctx) => {
  const childAlias = typeof args.childAlias === 'string' ? args.childAlias.trim() : '';
  const ageGroup = args.ageGroup;
  const playZone = args.playZone;
  const rawText = args.rawText;
  const customScene =
    typeof args.customScene === 'string' && args.customScene.trim()
      ? args.customScene.trim().slice(0, 40)
      : undefined;
  const tagsRaw = args.selectedTags === undefined ? [] : args.selectedTags;

  const missingFields: string[] = [];
  const labels: string[] = [];
  if (!childAlias || childAlias.length > 20) {
    missingFields.push('childAlias');
    labels.push('孩子的化名（不超过 20 字）');
  }
  if (!isAgeGroup(ageGroup)) {
    missingFields.push('ageGroup');
    labels.push('班型（托班 2-3 岁 / 小班 3-4 岁 / 中班 4-5 岁 / 大班 5-6 岁）');
  }
  if (!isPlayZone(playZone)) {
    missingFields.push('playZone');
    labels.push('发生场景（比如建构区、进餐、同伴交往）');
  }
  if (typeof rawText !== 'string') {
    missingFields.push('rawText');
    labels.push('观察原文（至少 15 字的具体表现）');
  }
  if (!Array.isArray(tagsRaw) || tagsRaw.some((tag) => typeof tag !== 'string')) {
    missingFields.push('selectedTags');
    labels.push('观察标签');
  }
  if (missingFields.length > 0) return incompleteInput(missingFields, labels);

  const selectedTags = (tagsRaw as string[]).map((tag) => tag.trim()).filter(Boolean);
  const text = (rawText as string).trim();
  if (!hasSubstantiveObservationContent(text, selectedTags)) {
    return needsInput('观察记录太短了，请再补充一点孩子具体做了什么、说了什么。', ['rawText']);
  }

  const input: ObservationInput = {
    childAlias,
    ageGroup: ageGroup as AgeGroup,
    playZone: playZone as PlayZone,
    ...(customScene ? { customScene } : {}),
    rawText: text,
    selectedTags
  };

  try {
    const { output } = await runAgentModule(
      { module: 'observation-tracker', input },
      {
        llmConfig: ctx.llmConfig,
        evidenceSearch: evidenceSearchFromKbTool(ctx.kbSearch),
        signal: ctx.signal,
        onStageEvent: ctx.onStageEvent,
        onModelCall: ctx.onModelCall,
        requestId: ctx.requestId
      }
    );
    if (output.module !== 'observation-tracker') {
      return { ok: false, error: { code: 'INTERNAL', message: '这一步没有完成，请稍后再试。', retryable: false } };
    }
    if (output.needsMoreInfo) {
      return needsInput(
        output.needsMoreInfo.questions[0] ?? output.needsMoreInfo.prompt ?? '观察记录还不够具体，请再补充一点。',
        ['rawText']
      );
    }
    // 护栏返回新对象，artifact 用护栏后的结果。
    const artifact = enforceObservationEthics(output);
    return {
      ok: true,
      artifact,
      data: {
        childAlias: artifact.childAlias,
        ageGroup: artifact.ageGroup,
        playZone: artifact.playZone,
        title: `${artifact.childAlias} · ${observationSceneLabel(artifact)}`,
        supportTier: artifact.supportTier,
        summary: artifact.stateAndStageSummary,
        evidenceStatus: artifact.evidenceStatus,
        knowledgeBaseVersion: artifact.knowledgeBaseVersion,
        evidenceCount: artifact.evidence?.length ?? 0
      }
    };
  } catch (error) {
    return { ok: false, error: toStepError(error) };
  }
};