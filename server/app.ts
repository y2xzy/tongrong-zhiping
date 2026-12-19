import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolveLLMConfig } from './llmConfig';
import { createAuthRouter } from './auth/router';
import { ensureAuthInitialized } from './auth/userStore';
import { getAuthUser, requireAuth, requireDeveloper, type AuthUser } from './auth/middleware';
import { isOverDailyQuota, makeOnModelCall } from './auth/quota';
import { createAssistantRouter } from './assistant/router';
import { mapAgentError } from './errorMap';
import { runChatTurn } from '../shared/agent/chatEngine';
import { runAgentModule } from '../shared/agent/orchestrator';
import { createKbRouter } from './kb/router';
import { initKbService } from './kb/search';
import { makeEvidenceSearchForUser } from './kb/evidenceService';
import { createWorkspaceAdminRouter, createWorkspaceRouter } from './workspace/router';
import { createModelConfigRouter } from './modelConfig/router';
import { getEffectiveLLMConfig } from './modelConfig/store';
import { createSystemPromptsRouter } from './systemPrompts/router';
import { getEffectiveSystemPrompts } from './systemPrompts/store';
import { createMemoryRouter } from './memory/router';
import { createFeedbackAdminRouter, createFeedbackRouter } from './feedback/router';
import { createPrivacyAdminRouter, createPrivacyRouter } from './privacy/router';
import { redactSensitiveText } from './privacy/audit';
import { purgeExpiredExports } from './assistant/tools/exportDoc';
import { NO_API_KEY_MESSAGE, QuotaExceededError } from '../shared/agent/errors';
import { getStartupState } from './startupState';
import { SINGLE_INSTANCE_MODE } from './singleInstance';
import type { AnyModulePayload, ChatTurnRequest, CustomPromptMap, KnowledgeEntry, LLMConfig } from '../shared/types';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export { mapAgentError } from './errorMap';

export function createApp(): express.Express {
  ensureAuthInitialized();
  // 清理超过 7 天保存期限的服务端导出文件（只动已过期的导出，不触碰工作区/账号数据）
  purgeExpiredExports();
  // 知识库启动时同步加载；加载失败只打日志（[kb] load failed），不阻塞服务启动，/api/kb/* 会回 503 kb_not_ready
  initKbService();

  const app = express();
  if (process.env.TRUST_PROXY === '1') {
    app.set('trust proxy', 1);
  }

  // 生产环境同源部署不挂跨域；仅本地开发（Vite 5173）放行指定来源。
  if (process.env.NODE_ENV !== 'production') {
    app.use(
      cors({
        origin: ['http://localhost:5173', 'http://127.0.0.1:5173'],
        credentials: true
      })
    );
  }

  app.use(express.json({ limit: '6mb' }));

  // 健康/就绪接口：health 始终 200（存活探针，恢复失败也保留）；
  // ready 在 starting / recovery_failed 时返回 503 与稳定错误码，只有恢复完成才 ready=true。
  // 响应只包含固定状态文案，不含任务正文、儿童信息、路径或 API Key。
  app.get('/api/health', (_req: Request, res: Response) => {
    const state = getStartupState();
    res.json({
      ok: true,
      service: 'tongrong-zhiping',
      mode: SINGLE_INSTANCE_MODE,
      status: state.phase,
      ready: state.ready,
      ...(state.errorCode ? { error: state.errorCode } : {})
    });
  });

  app.get('/api/ready', (_req: Request, res: Response) => {
    const state = getStartupState();
    if (state.ready) {
      res.json({ ok: true, service: 'tongrong-zhiping', mode: SINGLE_INSTANCE_MODE, status: 'ready', ready: true });
      return;
    }
    const error = state.phase === 'recovery_failed' ? 'STARTUP_RECOVERY_FAILED' : 'SERVICE_STARTING';
    res.setHeader('Retry-After', '1');
    res.status(503).json({
      ok: false,
      service: 'tongrong-zhiping',
      mode: SINGLE_INSTANCE_MODE,
      status: state.phase,
      ready: false,
      code: error,
      error,
      message: state.phase === 'recovery_failed' ? '服务启动恢复未完成，请稍后再试。' : '服务正在启动，请稍后再试。'
    });
  });

  // 启动恢复未完成前，助手业务请求返回 503 SERVICE_STARTING / STARTUP_RECOVERY_FAILED，
  // 避免教师请求在恢复状态未知时被误判为“找不到这个计划”或读到半恢复数据。
  const requireStartupReady = (_req: Request, res: Response, next: NextFunction): void => {
    const state = getStartupState();
    if (state.ready) {
      next();
      return;
    }
    const error = state.phase === 'recovery_failed' ? 'STARTUP_RECOVERY_FAILED' : 'SERVICE_STARTING';
    res.setHeader('Retry-After', '1');
    res.status(503).json({
      ok: false,
      mode: SINGLE_INSTANCE_MODE,
      code: error,
      error,
      status: state.phase,
      ready: false,
      message: state.phase === 'recovery_failed' ? '服务启动恢复未完成，请稍后再试。' : '服务正在启动，请稍后再试。'
    });
  };

  app.use('/api', createAuthRouter());
  app.use('/api/assistant', requireStartupReady, createAssistantRouter());

  // 知识库检索接口：全部挂 requireAuth（trzp_session Cookie），管理接口再叠 developer 校验
  app.use('/api/kb', createKbRouter());

  // 账号工作区（服务端存储 + 账号隔离）与开发者后台（模型配置、工作区概览）
  app.use('/api/workspace', createWorkspaceRouter());
  app.use('/api/memory', createMemoryRouter());
  app.use('/api/feedback', createFeedbackRouter());
  app.use('/api/admin/feedback', createFeedbackAdminRouter());
  app.use('/api/privacy', createPrivacyRouter());
  app.use('/api/admin/privacy', createPrivacyAdminRouter());
  app.use('/api/admin/model-config', createModelConfigRouter());
  app.use('/api/admin/system-prompts', createSystemPromptsRouter());
  app.use('/api/admin/workspace', createWorkspaceAdminRouter());

  app.post('/api/test-llm', requireAuth, requireDeveloper, async (req: Request, res: Response) => {
    // 密钥边界：只使用服务端生效配置（后台加密保存的密钥优先，环境变量兜底），忽略请求体里的 apiKey
    const { apiKey, baseUrl: endpoint, model } = getEffectiveLLMConfig();
    void req;
    const baseUrl = endpoint.replace(/\/+$/, '');

    if (!apiKey) {
      res.status(400).json({ ok: false, code: 'NO_API_KEY', message: NO_API_KEY_MESSAGE });
      return;
    }

    const startedAt = Date.now();
    try {
      const resp = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model,
          max_tokens: 512,
          messages: [{ role: 'user', content: '仅回复OK' }]
        })
      });

      if (!resp.ok) {
        const txt = await resp.text().catch(() => '');
        const isQuota = resp.status === 429 || /insufficient_quota|rate.?limit/i.test(txt);
        const isAuth = resp.status === 401 || resp.status === 403;
        const friendlyMessage = isQuota
          ? '接口额度或频率受限（HTTP 429），请稍后再试，或在开发者后台「模型配置」更换密钥。'
          : isAuth
            ? 'API 密钥验证未通过，请到开发者后台「模型配置」核对 API Key（密钥来源优先级：后台加密密钥 > 服务端环境变量 > 未配置）。'
            : `在线模型暂未连通（HTTP ${resp.status}），请检查接口地址与模型名后重试。`;
        res.status(isQuota ? 429 : isAuth ? 401 : 502).json({ ok: false, message: friendlyMessage });
        return;
      }

      const data = (await resp.json()) as {
        choices?: Array<{ message?: { content?: string | null; reasoning_content?: string | null } }>;
      };
      const msg = data?.choices?.[0]?.message;
      const reply = msg?.content?.trim() || msg?.reasoning_content?.trim() || '';
      if (!reply) {
        res.status(502).json({ ok: false, message: '接口连通但模型返回空内容，请检查模型名是否正确。' });
        return;
      }

      res.json({
        ok: true,
        latencyMs: Date.now() - startedAt,
        model,
        message: `连通测试成功（${model}，耗时 ${Date.now() - startedAt} ms）`
      });
    } catch {
      res.status(502).json({
        ok: false,
        message: '连不上在线模型服务，请检查网络或接口地址后重试。'
      });
    }
  });

  app.post('/api/ocr', requireAuth, async (req: Request, res: Response) => {
    const { imageDataUrl, sceneHint } = (req.body ?? {}) as {
      imageDataUrl?: string;
      sceneHint?: 'lesson' | 'observation';
    };

    if (!imageDataUrl) {
      res.status(400).json({ ok: false, message: '缺少图片数据' });
      return;
    }

    // 只使用服务端环境变量里的视觉模型配置，忽略客户端传入的密钥/地址/模型。
    const visionKey = process.env.VISION_API_KEY?.trim() || '';
    const visionUrl = (process.env.VISION_BASE_URL || '').replace(/\/+$/, '');
    const visionModel = process.env.VISION_MODEL || 'gpt-4o-mini';

    if (!visionKey || !visionUrl) {
      res.json({
        ok: false,
        fallbackToManual: true,
        message: '未配置多模态视觉识图接口，已为您开启“图片并排人工校对”模式，可对照左侧照片核对并微调文本。'
      });
      return;
    }

    try {
      const prompt =
        sceneHint === 'observation'
          ? '请准确识别这张幼儿园游戏观察记录照片中的全部手写或印刷文字，保持原意分段输出纯文本，不要添加主观评语。'
          : '请准确识别这张幼儿园教案照片中的全部手写或印刷文字（活动目标、准备、过程等），按段落输出纯文本。';

      const resp = await fetch(`${visionUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${visionKey}`
        },
        body: JSON.stringify({
          model: visionModel,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: prompt },
                { type: 'image_url', image_url: { url: imageDataUrl } }
              ]
            }
          ]
        })
      });

      if (!resp.ok) {
        throw new Error(`识图服务 HTTP ${resp.status}`);
      }

      const data = (await resp.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const text = data?.choices?.[0]?.message?.content?.trim() || '';
      res.json({ ok: true, text });
    } catch (err) {
      res.json({
        ok: false,
        fallbackToManual: true,
        message: err instanceof Error ? redactSensitiveText(err.message).slice(0, 200) : '识图接口调用失败，请对照照片手动校对文字'
      });
    }
  });

  app.post('/api/run-module', requireAuth, async (req: Request, res: Response) => {
    const user = getAuthUser(req);
    const body = (req.body ?? {}) as {
      payload?: AnyModulePayload;
      llmConfig?: Partial<LLMConfig>;
      customPrompts?: Partial<CustomPromptMap>;
      customKnowledge?: KnowledgeEntry[];
      stream?: boolean;
    };

    if (!body.payload) {
      res.status(400).json({ ok: false, code: 'BAD_REQUEST', message: '缺少 payload 参数' });
      return;
    }

    // 模型配置只认服务端生效版本（请求开始时取一次快照）：请求体里的 llmConfig/apiKey 一律忽略。
    const effectiveConfig = getEffectiveLLMConfig();
    // 系统提示词由开发者后台在服务端统一维护，忽略客户端提交的任何 customPrompts。
    const customPrompts = getEffectiveSystemPrompts();
    // P1-3：请求体里的 customKnowledge 一律不再进入检索；统一走服务端知识库依据协议（内置 + 园本 + 后台确认 + 当前账号个人库）。
    const evidenceSearch = makeEvidenceSearchForUser(user.id);

    if (!effectiveConfig.apiKey) {
      res.status(400).json({ ok: false, code: 'NO_API_KEY', message: NO_API_KEY_MESSAGE });
      return;
    }
    if (isOverDailyQuota(user)) {
      res.status(429).json({ ok: false, code: 'QUOTA_EXCEEDED', message: new QuotaExceededError().message });
      return;
    }
    const onModelCall = makeOnModelCall(user);

    const wantStream = body.stream !== false && req.headers.accept?.includes('text/event-stream');
    const reqAbort = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) reqAbort.abort();
    });

    if (!wantStream) {
      try {
        const result = await runAgentModule(body.payload, {
          llmConfig: effectiveConfig,
          customPrompts,
          evidenceSearch,
          signal: reqAbort.signal,
          onModelCall
        });
        res.json({ ok: true, ...result });
      } catch (err) {
        if (reqAbort.signal.aborted) return;
        const mapped = mapAgentError(err);
        res.status(mapped.status).json({ ok: false, code: mapped.code, message: mapped.message });
      }
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    const sendEvent = (eventName: string, data: unknown) => {
      if (res.writableEnded || reqAbort.signal.aborted) return;
      res.write(`event: ${eventName}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    try {
      const result = await runAgentModule(body.payload, {
        llmConfig: effectiveConfig,
        customPrompts,
        evidenceSearch,
        onStageEvent: (ev) => sendEvent('stage', ev),
        signal: reqAbort.signal,
        onModelCall
      });
      sendEvent('result', result);
    } catch (err) {
      if (!reqAbort.signal.aborted) {
        const mapped = mapAgentError(err);
        sendEvent('error', { code: mapped.code, message: mapped.message });
      }
    } finally {
      if (!res.writableEnded) res.end();
    }
  });

  app.post('/api/chat', requireAuth, async (req: Request, res: Response) => {
    const user = getAuthUser(req);
    const body = (req.body ?? {}) as {
      request?: ChatTurnRequest;
      llmConfig?: Partial<LLMConfig>;
      customPrompts?: Partial<CustomPromptMap>;
      customKnowledge?: KnowledgeEntry[];
      stream?: boolean;
    };

    if (!body.request?.message) {
      res.status(400).json({ ok: false, code: 'BAD_REQUEST', message: '缺少对话内容' });
      return;
    }

    // 模型配置只认服务端生效版本（请求开始时取一次快照）：请求体里的 llmConfig/apiKey 一律忽略。
    const effectiveConfig = getEffectiveLLMConfig();
    // 系统提示词由开发者后台在服务端统一维护，忽略客户端提交的任何 customPrompts。
    const customPrompts = getEffectiveSystemPrompts();
    // P1-3：请求体里的 customKnowledge 一律不再进入检索；统一走服务端知识库依据协议（内置 + 园本 + 后台确认 + 当前账号个人库）。
    const evidenceSearch = makeEvidenceSearchForUser(user.id);

    if (!effectiveConfig.apiKey) {
      res.status(400).json({ ok: false, code: 'NO_API_KEY', message: NO_API_KEY_MESSAGE });
      return;
    }
    if (isOverDailyQuota(user)) {
      res.status(429).json({ ok: false, code: 'QUOTA_EXCEEDED', message: new QuotaExceededError().message });
      return;
    }
    const onModelCall = makeOnModelCall(user);

    const wantStream = body.stream !== false && req.headers.accept?.includes('text/event-stream');
    const reqAbort = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) reqAbort.abort();
    });

    if (!wantStream) {
      try {
        const result = await runChatTurn(body.request, {
          llmConfig: effectiveConfig,
          customPrompts,
          evidenceSearch,
          signal: reqAbort.signal,
          onModelCall
        });
        res.json({ ok: true, ...result });
      } catch (err) {
        if (reqAbort.signal.aborted) return;
        const mapped = mapAgentError(err);
        res.status(mapped.status).json({ ok: false, code: mapped.code, message: mapped.message });
      }
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    const sendEvent = (eventName: string, data: unknown) => {
      if (res.writableEnded || reqAbort.signal.aborted) return;
      res.write(`event: ${eventName}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    try {
      const result = await runChatTurn(body.request, {
        llmConfig: effectiveConfig,
        customPrompts,
        evidenceSearch,
        onStageEvent: (ev) => sendEvent('stage', ev),
        signal: reqAbort.signal,
        onModelCall
      });
      sendEvent('result', result);
    } catch (err) {
      if (!reqAbort.signal.aborted) {
        const mapped = mapAgentError(err);
        sendEvent('error', { code: mapped.code, message: mapped.message });
      }
    } finally {
      if (!res.writableEnded) res.end();
    }
  });

  // /api 下未知路径统一返回 JSON，不让 Express 默认 HTML 404 漏出去。
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ ok: false, code: 'NOT_FOUND', message: '接口不存在' });
  });

  // Production static file hosting
  const distDir = path.resolve(__dirname, '../dist');
  if (process.env.NODE_ENV === 'production' && fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.use((req, res, next) => {
      if (req.path.startsWith('/api')) {
        next();
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // 统一错误处理：JSON 解析失败或未捕获异常都回 JSON，不泄露堆栈。
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const status = (err as { status?: number })?.status;
    if (req.path.startsWith('/api')) {
      if (status === 400 || err instanceof SyntaxError) {
        res.status(400).json({ ok: false, code: 'BAD_REQUEST', message: '请求内容格式不对' });
        return;
      }
      res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message: '服务暂时不可用，请稍后再试' });
      return;
    }
    res.status(status === 400 ? 400 : 500).send('服务暂时不可用');
  });

  return app;
}