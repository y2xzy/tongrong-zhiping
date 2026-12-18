import crypto from 'node:crypto';
import { getWorkspace } from '../../workspace/store';
import type { AssistantTool } from './shared';

/** queryArchive：只读当前登录账号自己的成长档案（按 ctx.userId，不信任任何客户端归属参数）。 */
export const queryArchive: AssistantTool = async (args, ctx) => {
  const childAlias = typeof args.childAlias === 'string' ? args.childAlias.trim().slice(0, 20) : '';
  const limitRaw = typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.round(args.limit) : 5;
  const limit = Math.min(Math.max(limitRaw, 1), 20);

  const ws = getWorkspace(ctx.userId);
  const all = ws.archives as Array<Record<string, unknown>>;
  const filtered = childAlias ? all.filter((a) => String(a.childAlias ?? '').includes(childAlias)) : all;
  const items = filtered.slice(0, limit).map((a) => ({
    id: String(a.id ?? ''),
    childAlias: String(a.childAlias ?? ''),
    dateLabel: String(a.dateLabel ?? ''),
    ageGroup: String(a.ageGroup ?? ''),
    playZone: String(a.playZone ?? ''),
    summary: String(a.summary ?? '').slice(0, 200)
  }));

  return {
    ok: true,
    data: {
      count: items.length,
      total: filtered.length,
      ...(childAlias ? { childAlias } : {}),
      items,
      summary:
        items.length > 0
          ? `档案里找到 ${items.length} 条${childAlias ? `和“${childAlias}”有关的` : ''}成长记录。`
          : `档案里还没有${childAlias ? `“${childAlias}”的` : ''}成长记录。`
    }
  };
};

export function stableStepKey(userId: string, runId: string, stepId: string): string {
  return crypto.createHash('sha1').update(`${userId}:${runId}:${stepId}`).digest('hex').slice(0, 12);
}