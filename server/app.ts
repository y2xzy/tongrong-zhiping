import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolveLLMConfig } from './llmConfig';
import { createAuthRouter } from './auth/router';
import { ensureAuthInitialized } from './auth/userStore';
import { getAuthUser, requireAuth, requireDeveloper, type AuthUser } from './auth/middleware';
import { consumeQuota, getUsedToday } from './auth/usageStore';
import { runChatTurn } from '../shared/agent/chatEngine';
import { runAgentModule } from '../shared/agent/orchestrator';
import {
  AgentUnavailableError,
  ModelOutputError,
  NO_API_KEY_MESSAGE,
  QuotaExceededError
} from '../shared/agent/errors';
import type { AnyModulePayload, ChatTurnRequest, CustomPromptMap, KnowledgeEntry, LLMConfig } from '../shared/types';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function mapAgentError(error: unknown): { status: number; code: string; message: string } {
  if (error instanceof QuotaExceededError) {
    return { status: 429, code: 'QUOTA_EXCEEDED', message: error.message };
  }
  if (error instanceof AgentUnavailableError) {
    return { status: 503, code: error.code, message: error.message };
  }
  if (error instanceof ModelOutputError) {
    return { status: 502, code: error.code, message: error.message };
  }
  return { status: 500, code: 'INTERNAL_ERROR', message: '智能体执行失败，请稍后点「重试一次」。' };
}

function isOverDailyQuota(user: AuthUser): boolean {
  return user.role === 'teacher' && user.dailyQuota > 0 && getUsedToday(user.id) >= user.dailyQuota;
}

/** 每次真实模型请求前计数；教师超出每日上限时抛 QuotaExceededError 中止请求。 */
function makeOnModelCall(user: AuthUser): () => void {
  return () => {
    consumeQuota(user.id);
    if (user.role === 'teacher' && user.dailyQuota > 0 && getUsedToday(user.id) > user.dailyQuota) {
      throw new QuotaExceededError();
    }
  };
}

export function createApp(): express.Express {
  ensureAuthInitialized();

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

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, service: 'tongrong-zhiping' });
  });

  app.use('/api', createAuthRouter());

  app.post('/api/test-llm', requireAuth, requireDeveloper, async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Partial<LLMConfig>;
    const { apiKey, baseUrl: endpoint, model } = resolveLLMConfig(body);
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
          ? '接口额度或频率受限（HTTP 429），请稍后再试或更换密钥。'
          : isAuth
            ? 'API 密钥验证未通过，请核对密钥后重试。'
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
        message: err instanceof Error ? err.message : '识图接口调用失败，请对照照片手动校对文字'
      });
    }
  });

  app.post('/api/run-module', requireAuth, async (req: Request, res: Response) => {
    const user = getAuthUser(req);
    const isDev = user.role === 'developer';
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

    // 教师请求里的 llmConfig / customPrompts / customKnowledge 一律丢弃。
    const effectiveConfig = isDev ? resolveLLMConfig(body.llmConfig) : resolveLLMConfig({});
    const customPrompts = isDev ? body.customPrompts : undefined;
    const customKnowledge: KnowledgeEntry[] = isDev && Array.isArray(body.customKnowledge) ? body.customKnowledge : [];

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
          customKnowledge,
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
        customKnowledge,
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
    const isDev = user.role === 'developer';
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

    // 教师请求里的 llmConfig / customPrompts / customKnowledge 一律丢弃。
    const effectiveConfig = isDev ? resolveLLMConfig(body.llmConfig) : resolveLLMConfig({});
    const customPrompts = isDev ? body.customPrompts : undefined;
    const customKnowledge: KnowledgeEntry[] = isDev && Array.isArray(body.customKnowledge) ? body.customKnowledge : [];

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
          customKnowledge,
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
        customKnowledge,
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