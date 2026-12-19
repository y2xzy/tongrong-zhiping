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
import { getModelRuntimeDiagnostics } from '../../shared/agent/modelDiagnostics';

function fail(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ ok: false, code, message });
}

/**
 * /api/admin/model-config —— 开发者后台「模型配置」（全部 requireDeveloper）。
 * API Key 允许开发者在网页录入，只提交给本开发者接口（requireDeveloper）；服务端用 AES-256-GCM 加密保存，页面不回显密钥。
 * 密钥来源优先级：后台加密密钥 > 服务端环境变量 > 未配置；明文永不出现在响应、审计、日志、反馈、浏览器 localStorage 或 Git 中。
 * 若 SESSION_SECRET 丢失或变更，后台已保存的密钥将无法解密（按优先级回退环境变量或未配置），需重新填写。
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
        options: { thinkingLevels: [...THINKING_LEVELS], contextLengths: [...CONTEXT_LENGTH_OPTIONS] },
        diagnostics: getModelRuntimeDiagnostics()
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
      res.json({ ok: true, config, diagnostics: getModelRuntimeDiagnostics() });
    } catch (err) {
      if (err instanceof ModelConfigValidationError) {
        fail(res, 400, err.code, err.message);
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
      res.json({ ok: true, probe, diagnostics: getModelRuntimeDiagnostics() });
    } catch (err) {
      if (err instanceof ModelConfigValidationError) {
        fail(res, 400, err.code, err.message);
        return;
      }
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
