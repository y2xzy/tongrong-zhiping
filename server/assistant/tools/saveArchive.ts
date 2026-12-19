import { upsertRecord } from '../../workspace/store';
import type { AssistantTool } from './shared';
import { isAgeGroup, isPlayZone, needsInput } from './shared';
import { stableStepKey } from './queryArchive';
import { normalizeWriteArgs } from '../toolContent';

/**
 * saveArchive：把一段内容存进当前账号的成长档案。
 * 必须经教师确认（执行器统一拦截），确认前不会执行；步骤 key 生成稳定 id，重复执行不会产生重复记录。
 */
export const saveArchive: AssistantTool = async (rawArgs, ctx) => {
  const args = normalizeWriteArgs('saveArchive', rawArgs);
  const childAlias = typeof args.childAlias === 'string' ? args.childAlias.trim().slice(0, 20) : '';
  const summary = typeof args.summary === 'string' ? args.summary.trim().slice(0, 2000) : '';
  const ageGroup = args.ageGroup;
  const playZone = args.playZone;

  const missing: string[] = [];
  const labels: string[] = [];
  if (!childAlias) {
    missing.push('childAlias');
    labels.push('孩子的化名');
  }
  if (!isAgeGroup(ageGroup)) {
    missing.push('ageGroup');
    labels.push('班型');
  }
  if (!isPlayZone(playZone)) {
    missing.push('playZone');
    labels.push('发生场景');
  }
  if (summary.length < 5) {
    missing.push('summary');
    labels.push('要存进档案的内容');
  }
  if (missing.length > 0) return needsInput(`存进成长档案还差这些信息：${labels.join('、')}。`, missing);

  const id = `arch-${stableStepKey(ctx.userId, ctx.runId, ctx.stepId)}`;
  const now = new Date().toISOString();
  const dateLabel = `${now.slice(0, 10)}（${String(playZone)}）`;
  const { record, created } = upsertRecord(ctx.userId, 'archives', {
    id,
    childAlias,
    dateLabel,
    ageGroup: ageGroup as string,
    playZone: playZone as string,
    supportTier: 1,
    partenStageName: '待补充',
    radarScores: { language: 0, social: 0, emotion: 0, cognition: 0, sensory: 0 },
    summary,
    teacherNote: '由融合教研助手保存',
    createdAt: now,
    updatedAt: Date.now()
  });

  return {
    ok: true,
    data: {
      archiveId: record.id,
      childAlias,
      created,
      summary,
      message: created ? `已把“${childAlias}”的这条记录存进成长档案。` : `这条记录已经在成长档案里了，没有重复保存。`
    }
  };
};