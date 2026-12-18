import { Router, type Request, type Response } from 'express';
import { getAuthUser, requireAuth, requireDeveloper } from '../auth/middleware';
import {
  CONTEXT_LENGTH_OPTIONS,
  THINKING_LEVELS,
  type ModelConfigAuditEntry,
  type ModelConfigProbeResult,
  type ModelConfigPublic
} from '../../shared/modelConfig';
import {
  ModelConfigValidationError,
  getModelConfigAudit,
  getPublicModelConfig,
  probeModelConfig,
  saveModelConfig
} from './store';

function fail(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ ok: false, code, message });
}

/**
 * /api/admin/model-config —— 开发者后台「模型配置」（全部 requireDeveloper）。
 * 密钥永不出现在任何响应里，只返回 apiKeySet / apiKeyMasked。
 */
export function createModelConfigRouter(): Router {
  const router = Router();
  router.use(requireAuth, requireDeveloper);

  router.get('/', (_req: Request, res: Response) => {
    try {
      const config: ModelConfigPublic = getPublicModelConfig();
      res.json({
        ok: true,
        config,
        options: { thinkingLevels: [...THINKING_LEVELS], contextLengths: [...CONTEXT_LENGTH_OPTIONS] }
      });
    } catch {
      fail(res, 500, 'INTERNAL_ERROR', '模型配置读取失败，请稍后再试。');
    }
  });

  router.put('/', (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const config = saveModelConfig(body, { id: user.id, username: user.username, displayName: user.displayName });
      res.json({ ok: true, config });
    } catch (err) {
      if (err instanceof ModelConfigValidationError) {
        fail(res, 400, 'VALIDATION_ERROR', err.message);
        return;
      }
      fail(res, 500, 'INTERNAL_ERROR', '保存失败，请稍后再试。');
    }
  });

  router.post('/probe', async (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const draft = body.draft && typeof body.draft === 'object' ? (body.draft as Record<string, unknown>) : body;
      const probe: ModelConfigProbeResult = await probeModelConfig(draft, {
        id: user.id,
        username: user.username,
        displayName: user.displayName
      });
      res.json({ ok: true, probe });
    } catch {
      fail(res, 500, 'INTERNAL_ERROR', '探查失败，请稍后再试。');
    }
  });

  router.get('/audit', (req: Request, res: Response) => {
    try {
      const limitRaw = Number(req.query.limit);
      const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.round(limitRaw), 1), 200) : 50;
      const entries: ModelConfigAuditEntry[] = getModelConfigAudit(limit);
      res.json({ ok: true, entries });
    } catch {
      fail(res, 500, 'INTERNAL_ERROR', '审计记录读取失败，请稍后再试。');
    }
  });

  return router;
}