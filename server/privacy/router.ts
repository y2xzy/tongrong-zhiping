import { Router, type Request, type Response } from 'express';
import { requireAuth, requireDeveloper } from '../auth/middleware';
import { getDataPolicyCatalog, SENSITIVITY_LEVELS, DATA_POLICY } from '../../shared/privacy/dataPolicy';
import { listPrivacyAudit } from './audit';
import { listTombstones } from './tombstones';

function fail(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ ok: false, code, message });
}

/** /api/privacy —— 登录账号可查看的数据分级、保存期限与导出提示（只含规则，不含任何业务数据）。 */
export function createPrivacyRouter(): Router {
  const router = Router();
  router.use(requireAuth);

  router.get('/policy', (_req: Request, res: Response) => {
    res.json({ ok: true, policy: getDataPolicyCatalog() });
  });

  router.get('/policy/:type', (req: Request, res: Response) => {
    const type = String(req.params.type ?? '') as keyof typeof DATA_POLICY;
    const entry = DATA_POLICY[type];
    if (!entry) {
      fail(res, 404, 'NOT_FOUND', '未知的数据类型。');
      return;
    }
    res.json({ ok: true, entry, level: SENSITIVITY_LEVELS[entry.level] });
  });

  return router;
}

/** /api/admin/privacy —— 仅开发者查看隐私审计（越权/导出/删除）与墓碑统计，不返回业务正文。 */
export function createPrivacyAdminRouter(): Router {
  const router = Router();
  router.use(requireAuth, requireDeveloper);

  router.get('/audit', (req: Request, res: Response) => {
    const raw = Number(req.query.limit ?? 100);
    const limit = Number.isFinite(raw) ? Math.max(1, Math.min(Math.floor(raw), 1000)) : 100;
    const items = listPrivacyAudit(limit);
    res.json({ ok: true, items, count: items.length, limit });
  });

  router.get('/tombstones/summary', (_req: Request, res: Response) => {
    const items = listTombstones();
    const counts: Record<string, number> = {};
    for (const item of items) counts[item.kind] = (counts[item.kind] ?? 0) + 1;
    res.json({ ok: true, counts, total: items.length });
  });

  return router;
}