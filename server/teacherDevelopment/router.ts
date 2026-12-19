import { Router, type Request, type Response } from 'express';
import { getAuthUser, requireAuth } from '../auth/middleware';
import { getWorkspace } from '../workspace/store';
import {
  buildTeacherDevelopmentAnalytics,
  parseDevelopmentRange,
  type ObservationArchiveLike
} from '../../shared/agent/teacherDevelopment';
import { appendPrivacyAudit } from '../privacy/audit';
import { describeForeignClaim, findForeignOwnerClaim } from '../privacy/ownership';

/**
 * 教师专业发展分析接口：只按当前登录账号聚合观察档案，忽略并拒绝客户端传入的 userId/accountId/ownerUserId。
 * 数据源：当前账号服务端工作区 archives 中已保存的观察记录（fullOutput.module === 'observation-tracker'）。
 */
export function createTeacherDevelopmentRouter(): Router {
  const router = Router();
  router.use(requireAuth);

  router.get('/', (req: Request, res: Response) => {
    const user = getAuthUser(req);
    const claim = findForeignOwnerClaim(req, user.id);
    if (claim) {
      appendPrivacyAudit({
        action: 'authz_denied',
        actorUserId: user.id,
        actorUsername: user.username,
        resourceType: 'teacher_development',
        resourceId: '/api/teacher-development',
        outcome: 'denied',
        detail: { field: describeForeignClaim(claim) }
      });
      res.status(403).json({ ok: false, code: 'FORBIDDEN_OWNER', message: '只能查看自己的专业发展分析。' });
      return;
    }

    try {
      const from = typeof req.query.from === 'string' ? req.query.from : null;
      const to = typeof req.query.to === 'string' ? req.query.to : null;
      const range = parseDevelopmentRange(from, to);
      if (!range.ok) {
        res.status(400).json({ ok: false, code: 'BAD_RANGE', message: range.message });
        return;
      }

      const workspace = getWorkspace(user.id);
      const archives = Array.isArray(workspace.archives)
        ? (workspace.archives as unknown as ObservationArchiveLike[])
        : [];
      const analytics = buildTeacherDevelopmentAnalytics(archives, { from: range.from, to: range.to });
      res.json({ ok: true, analytics });
    } catch {
      res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message: '专业发展分析暂时生成失败，请稍后再试。' });
    }
  });

  return router;
}