import { upsertRecord } from '../../workspace/store';
import type { AssistantTool } from './shared';
import { needsInput } from './shared';
import { stableStepKey } from './queryArchive';
import { normalizeWriteArgs } from '../toolContent';

const CATEGORIES = ['daily', 'play', 'lesson', 'toy'];

/** savePlan：收藏一份班级方案到当前账号（先经教师确认；稳定 id 保证重复请求幂等）。 */
export const savePlan: AssistantTool = async (rawArgs, ctx) => {
  const args = normalizeWriteArgs('savePlan', rawArgs);
  const title = typeof args.title === 'string' ? args.title.trim().slice(0, 60) : '';
  const summary = typeof args.summary === 'string' ? args.summary.trim().slice(0, 3000) : '';
  const category = typeof args.category === 'string' && CATEGORIES.includes(args.category) ? args.category : 'daily';

  const missing: string[] = [];
  const labels: string[] = [];
  if (!title) {
    missing.push('title');
    labels.push('方案标题');
  }
  if (summary.length < 5) {
    missing.push('summary');
    labels.push('方案内容摘要');
  }
  if (missing.length > 0) return needsInput(`收藏方案还差这些信息：${labels.join('、')}。`, missing);

  const id = `plan-${stableStepKey(ctx.userId, ctx.runId, ctx.stepId)}`;
  const now = new Date().toISOString();
  const { record, created } = upsertRecord(ctx.userId, 'savedPlans', {
    id,
    title,
    category,
    createdAt: now,
    summary,
    note: '由融合教研助手收藏',
    updatedAt: Date.now()
  });

  return {
    ok: true,
    data: {
      planId: record.id,
      title,
      created,
      message: created ? `已把《${title}》收藏到班级方案。` : `《${title}》已经收藏过了，没有重复保存。`
    }
  };
};