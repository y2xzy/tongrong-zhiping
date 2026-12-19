import { Router, type Request, type Response } from 'express';
import { getAuthUser, requireAuth, requireDeveloper } from '../auth/middleware';
import { getEffectiveLLMConfig } from '../modelConfig/store';
import { REDIRECT_ERROR_MESSAGE } from '../../shared/agent/errors';
import {
  SystemPromptValidationError,
  getPublicSystemPrompts,
  saveSystemPrompts,
  validatePromptsInput
} from './store';

function fail(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ ok: false, code, message });
}

/**
 * /api/admin/system-prompts —— 开发者后台「系统提示词」（全部 requireDeveloper）。
 * 教师不能查看、编辑、保存或测试；/api/chat 与 /api/run-module 一律读取服务端生效提示词。
 */
export function createSystemPromptsRouter(): Router {
  const router = Router();
  router.use(requireAuth, requireDeveloper);

  router.get('/', (_req: Request, res: Response) => {
    try {
      res.json({ ok: true, ...getPublicSystemPrompts() });
    } catch {
      fail(res, 500, 'INTERNAL_ERROR', '系统提示词读取失败，请稍后再试。');
    }
  });

  router.put('/', (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const input = body.prompts && typeof body.prompts === 'object' ? body.prompts : body;
      const saved = saveSystemPrompts(input, {
        id: user.id,
        username: user.username,
        displayName: user.displayName
      });
      res.json({ ok: true, ...saved });
    } catch (err) {
      if (err instanceof SystemPromptValidationError) {
        fail(res, 400, 'VALIDATION_ERROR', err.message);
        return;
      }
      fail(res, 500, 'INTERNAL_ERROR', '保存系统提示词失败，请稍后再试。');
    }
  });

  /** 测试提示词：先做结构与内容校验，再用服务端模型配置发起一次最小真实调用。 */
  router.post('/test', async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const input = body.prompts && typeof body.prompts === 'object' ? body.prompts : body;
      let prompts;
      try {
        prompts = validatePromptsInput(input);
      } catch (err) {
        if (err instanceof SystemPromptValidationError) {
          fail(res, 400, 'VALIDATION_ERROR', err.message);
          return;
        }
        throw err;
      }
      const key = typeof body.key === 'string' && (body.key as string).length > 0 ? body.key : 'observation-tracker';
      const systemPrompt = prompts[key as keyof typeof prompts] ?? prompts['observation-tracker'];
      const cfg = getEffectiveLLMConfig();
      if (!cfg.apiKey) {
        res.json({ ok: true, test: { ok: false, model: cfg.model, latencyMs: 0, message:
            '还没有可用的模型密钥。请先在开发者后台「模型配置」填写 API Key；只有后台没有保存密钥时，才会使用服务端环境变量 DEEPSEEK_API_KEY（密钥优先级：后台加密密钥 > 服务端环境变量 > 未配置）。保存或配置好后再点测试。若 SESSION_SECRET 丢失或变更，已保存的后台密钥将无法解密，需要重新填写。' } });
        return;
      }
      const started = Date.now();
      try {
        const resp = await fetch(`${cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
          body: JSON.stringify({
            model: cfg.model,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: '这是一次提示词连通性测试，请只回复“收到”。' }
            ],
            max_tokens: 16,
            stream: false
          }),
          // 不跟随重定向：白名单只校验填写的接口地址，跳转目标可能指向内网或云元数据地址
          redirect: 'manual',
          signal: AbortSignal.timeout(Math.min(cfg.timeoutMs || 30000, 20000))
        });
        const latencyMs = Date.now() - started;
        if (resp.status >= 300 && resp.status < 400) {
          // 3xx 一律当失败：不跟随、不读取跳转目标返回的正文
          const message = `${REDIRECT_ERROR_MESSAGE}（HTTP ${resp.status}）`;
          res.json({
            ok: false,
            code: 'HTTP_3XX',
            message,
            test: { ok: false, model: cfg.model, latencyMs, message }
          });
          return;
        }
        if (!resp.ok) {
          res.json({
            ok: true,
            test: { ok: false, model: cfg.model, latencyMs, message: `模型服务返回异常（HTTP ${resp.status}），提示词格式校验已通过。` }
          });
          return;
        }
        res.json({
          ok: true,
          test: { ok: true, model: cfg.model, latencyMs, message: `提示词校验通过，模型已成功响应（${latencyMs} 毫秒）。` }
        });
      } catch {
        res.json({
          ok: true,
          test: { ok: false, model: cfg.model, latencyMs: Date.now() - started, message: '模型服务连接失败，提示词格式校验已通过，请稍后重试。' }
        });
      }
    } catch {
      fail(res, 500, 'INTERNAL_ERROR', '测试系统提示词失败，请稍后再试。');
    }
  });

  return router;
}