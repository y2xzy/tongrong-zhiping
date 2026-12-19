import { evidenceSearchFromKbTool } from '../../../shared/evidence';
import { enforceLessonEthics } from '../../../shared/ethics/guardrail';
import { hasSubstantiveLessonContent } from '../../../shared/agent/inputGuards';
import { runAgentModule } from '../../../shared/agent/orchestrator';
import type { AgeGroup, LessonInput } from '../../../shared/types';
import { incompleteInput, isAgeGroup, needsInput, toStepError, type AssistantTool } from './shared';

export const optimizeLesson: AssistantTool = async (args, ctx) => {
  const title = typeof args.title === 'string' ? args.title.trim() : '';
  const ageGroup = args.ageGroup;
  const rawText = args.rawText;
  const needsFocusRaw = args.needsFocus === undefined ? [] : args.needsFocus;

  const missingFields: string[] = [];
  const labels: string[] = [];
  if (!title || title.length > 60) {
    missingFields.push('title');
    labels.push('教案的名称（不超过 60 字）');
  }
  if (!isAgeGroup(ageGroup)) {
    missingFields.push('ageGroup');
    labels.push('班型（小班 3-4 岁 / 中班 4-5 岁 / 大班 5-6 岁）');
  }
  if (typeof rawText !== 'string') {
    missingFields.push('rawText');
    labels.push('原教案正文');
  }
  if (!Array.isArray(needsFocusRaw) || needsFocusRaw.some((item) => typeof item !== 'string')) {
    missingFields.push('needsFocus');
    labels.push('想重点调整的地方');
  }
  if (missingFields.length > 0) return incompleteInput(missingFields, labels);

  const text = (rawText as string).trim();
  if (!hasSubstantiveLessonContent(text)) {
    return needsInput('请把原来的教案内容粘贴或拍照发给我，我才能在您的原教案上改。', ['rawText']);
  }

  const input: LessonInput = {
    title,
    ageGroup: ageGroup as AgeGroup,
    rawText: text,
    needsFocus: (needsFocusRaw as string[]).map((item) => item.trim()).filter(Boolean)
  };

  try {
    const { output } = await runAgentModule(
      { module: 'lesson-optimizer', input },
      {
        llmConfig: ctx.llmConfig,
        evidenceSearch: evidenceSearchFromKbTool(ctx.kbSearch),
        signal: ctx.signal,
        onStageEvent: ctx.onStageEvent,
        onModelCall: ctx.onModelCall,
        requestId: ctx.requestId
      }
    );
    if (output.module !== 'lesson-optimizer') {
      return { ok: false, error: { code: 'INTERNAL', message: '这一步没有完成，请稍后再试。', retryable: false } };
    }
    if (output.needsMoreInfo) {
      return needsInput(
        output.needsMoreInfo.questions[0] ?? output.needsMoreInfo.prompt ?? '请把原来的教案内容粘贴或拍照发给我。',
        ['rawText']
      );
    }
    const artifact = enforceLessonEthics(output);
    return {
      ok: true,
      artifact,
      data: {
        title: artifact.lessonTitle,
        ageGroup,
        summary: artifact.structuredSummary?.behavior ?? '',
        evidenceStatus: artifact.evidenceStatus,
        knowledgeBaseVersion: artifact.knowledgeBaseVersion,
        evidenceCount: artifact.evidence?.length ?? 0
      }
    };
  } catch (error) {
    return { ok: false, error: toStepError(error) };
  }
};