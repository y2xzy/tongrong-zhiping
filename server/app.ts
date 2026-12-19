import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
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
import { AgentUnavailableError, NO_API_KEY_MESSAGE, QuotaExceededError } from '../shared/agent/errors';
import { createModelRequestId } from '../shared/agent/modelDiagnostics';
import { callChatCompletions } from '../shared/agent/orchestrator';
import { createTeacherDevelopmentRouter } from './teacherDevelopment/router';
import { getStartupState } from './startupState';
import { SINGLE_INSTANCE_MODE } from './singleInstance';
import type { AnyModulePayload, ChatTurnRequest, CustomPromptMap, KnowledgeEntry, LLMConfig } from '../shared/types';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODEL_KEY_PRIORITY_HINT = '后台加密密钥 > 服务端环境变量 > 未配置';

export const SSE_HEARTBEAT_INTERVAL_MS = 15_000;

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
    }
  }
}

export function getRequestId(req: Request): string {
  return req.requestId ?? '';
}

export function isCspEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.CSP_ENABLED ?? '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'on';
}

const CSP_DIRECTIVES = {
  defaultSrc: ["'self'"],
  scriptSrc: ["'self'"],
  styleSrc: ["'self'", "'unsafe-inline'"],
  imgSrc: ["'self'", 'data:', 'blob:'],
  connectSrc: ["'self'"],
  fontSrc: ["'self'", 'data:'],
  objectSrc: ["'none'"],
  frameAncestors: ["'self'"],
  baseUri: ["'self'"],
  formAction: ["'self'"]
};

/** 请求级 requestId：写入 req.requestId 并通过 X-Request-Id 返回，便于跨日志追踪。 */
export function createRequestIdMiddleware() {
  return (req: Request, res: Response, next: NextFunction): void => {
    const incoming = String(req.headers['x-request-id'] ?? '').trim();
    const requestId = /^[A-Za-z0-9._-]{8,64}$/.test(incoming) ? incoming : `req_${randomUUID()}`;
    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);
    next();
  };
}

/** 安全响应头：先开启 nosniff、frameguard、referrer-policy；CSP 默认关闭，通过 CSP_ENABLED=1 开启。 */
export function createSecurityHeadersMiddleware(env: NodeJS.ProcessEnv = process.env) {
  return helmet({
    contentSecurityPolicy: isCspEnabled(env) ? { directives: CSP_DIRECTIVES } : false,
    noSniff: true,
    frameguard: { action: 'sameorigin' },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: false,
    crossOriginResourcePolicy: false,
    dnsPrefetchControl: false,
    hsts: false,
    ieNoOpen: false,
    originAgentCluster: false,
    permittedCrossDomainPolicies: false,
    xssFilter: false
  });
}

function createCompressionMiddleware() {
  return compression({
    threshold: 1024,
    filter: (req: Request, res: Response) => {
      // SSE 必须关闭压缩，避免代理/压缩缓冲导致事件延迟
      const accept = String(req.headers.accept ?? '');
      if (accept.includes('text/event-stream')) return false;
      if (req.path === '/api/chat' || req.path === '/api/run-module' || req.path.startsWith('/api/assistant')) return false;
      return compression.filter(req, res);
    }
  });
}

export { mapAgentError } from './errorMap';

const CSRF_SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * 本地开发前端（Vite）来源名单：cors 跨域放行与 CSRF 来源校验共用同一份常量，
 * 避免“跨域放行了 5173、来源校验却按 Host 拦掉 5173”的自相矛盾。
 */
export const DEV_ALLOWED_ORIGINS: readonly string[] = ['http://localhost:5173', 'http://127.0.0.1:5173'];

const DEV_ALLOWED_ORIGIN_SET = new Set(DEV_ALLOWED_ORIGINS.map((origin) => origin.toLowerCase()));

/** 仅这三种回环主机名视为“本机 Host”，与开发来源名单配对放行。 */
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1']);

function isLoopbackHostHeader(rawHost: string | undefined): boolean {
  if (!rawHost) return false;
  const host = rawHost.trim().toLowerCase();
  if (!host) return false;
  let hostname = host;
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    if (end < 0) return false;
    hostname = host.slice(1, end);
  } else {
    const colon = host.indexOf(':');
    if (colon >= 0) hostname = host.slice(0, colon);
  }
  return LOOPBACK_HOSTNAMES.has(hostname);
}

function normalizedHost(rawHost: string, protocol: string): string {
  const host = rawHost.trim().toLowerCase();
  if (!host) return '';
  try {
    return new URL(`${protocol}//${host}`).host.toLowerCase();
  } catch {
    return host;
  }
}

export type OriginCheckVerdict = 'ok' | 'invalid' | 'mismatch';

export interface OriginCheckInput {
  origin: string;
  host?: string;
  forwardedHost?: string;
}

/**
 * 纯函数：判断请求 Origin 是否通过来源校验（env 可注入，便于测试与不同部署形态复用）。
 * - Origin 无法解析或协议不是 http/https → invalid；
 * - Origin 主机与 Host 一致（TRUST_PROXY=1 时额外接受 X-Forwarded-Host）→ ok；
 * - 非 production 且 Origin 命中开发名单、Host 为回环地址（localhost / 127.0.0.1 / [::1]）→ ok
 *   （Vite 代理 changeOrigin 会把 Host 改写成后端端口，Origin 仍是 5173）；
 * - 其余 → mismatch。production 下不启用开发名单，行为与修复前完全一致。
 */
export function checkRequestOrigin(input: OriginCheckInput, env: NodeJS.ProcessEnv = process.env): OriginCheckVerdict {
  let originUrl: URL;
  try {
    originUrl = new URL(input.origin);
    if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') return 'invalid';
  } catch {
    return 'invalid';
  }

  const allowedHosts = new Set<string>();
  if (input.host) allowedHosts.add(normalizedHost(input.host, originUrl.protocol));
  if (env.TRUST_PROXY === '1' && input.forwardedHost) {
    allowedHosts.add(normalizedHost(input.forwardedHost, originUrl.protocol));
  }
  if (allowedHosts.has(originUrl.host.toLowerCase())) return 'ok';

  if (
    env.NODE_ENV !== 'production' &&
    DEV_ALLOWED_ORIGIN_SET.has(originUrl.origin.toLowerCase()) &&
    isLoopbackHostHeader(input.host)
  ) {
    return 'ok';
  }
  return 'mismatch';
}

/**
 * CSRF 来源校验：对 POST/PUT/PATCH/DELETE 检查 Origin 与 Sec-Fetch-Site。
 * - Origin 存在且与当前主机不一致 → 403；
 * - Sec-Fetch-Site 为 cross-site → 403；
 * - 两者都不存在（命令行/测试）→ 放行。
 * env 可注入；不传时每次请求实时读取 process.env。
 */
export function createCsrfMiddleware(env?: NodeJS.ProcessEnv) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (CSRF_SAFE_METHODS.has(req.method.toUpperCase())) {
      next();
      return;
    }
    const secFetchSite = String(req.headers['sec-fetch-site'] ?? '').trim().toLowerCase();
    if (secFetchSite === 'cross-site') {
      res.status(403).json({ ok: false, code: 'CSRF_CROSS_SITE', message: '请求来源校验未通过。' });
      return;
    }
    const origin = req.headers.origin;
    if (origin !== undefined) {
      const forwardedRaw = req.headers['x-forwarded-host'];
      const verdict = checkRequestOrigin(
        {
          origin: String(origin),
          host: req.headers.host ? String(req.headers.host) : undefined,
          forwardedHost: forwardedRaw ? String(forwardedRaw).split(',')[0] : undefined
        },
        env ?? process.env
      );
      if (verdict !== 'ok') {
        res.status(403).json({ ok: false, code: 'CSRF_ORIGIN_MISMATCH', message: '请求来源校验未通过。' });
        return;
      }
    }
    next();
  };
}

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

  app.use(createRequestIdMiddleware());
  app.use(createSecurityHeadersMiddleware());
  app.use(createCompressionMiddleware());

  // 生产环境同源部署不挂跨域；仅本地开发（Vite 5173）放行指定来源（与 CSRF 来源校验共用 DEV_ALLOWED_ORIGINS）。
  if (process.env.NODE_ENV !== 'production') {
    app.use(
      cors({
        origin: [...DEV_ALLOWED_ORIGINS],
        credentials: true
      })
    );
  }

  app.use(express.json({ limit: '6mb' }));
  app.use(createCsrfMiddleware());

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
  app.use('/api/teacher-development', requireStartupReady, createTeacherDevelopmentRouter());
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
    const effective = getEffectiveLLMConfig();
    const { apiKey, model } = effective;
    void req;

    if (!apiKey) {
      res.status(400).json({ ok: false, code: 'NO_API_KEY', message: NO_API_KEY_MESSAGE });
      return;
    }

    const startedAt = Date.now();
    const requestId = createModelRequestId();
    try {
      await callChatCompletions(
        effective,
        [{ role: 'user', content: '仅回复OK' }],
        {
          maxTokens: 512,
          reasoningEffort: 'low',
          timeoutMs: Math.min(effective.timeoutMs || 20000, 20000),
          allowReasoningFallback: true,
          requestId,
          feature: 'test-llm'
        }
      );
      const latencyMs = Date.now() - startedAt;
      res.json({
        ok: true,
        latencyMs,
        model,
        message: `连通测试成功（${model}，耗时 ${latencyMs} ms）`
      });
    } catch (err) {
      const mapped = mapAgentError(err);
      const status =
        mapped.code === 'HTTP_401_403' ? 401 : mapped.code === 'HTTP_429' ? 429 : mapped.status === 504 ? 504 : 502;
      const message =
        mapped.code === 'HTTP_401_403'
          ? `${mapped.message}（来源优先级：${MODEL_KEY_PRIORITY_HINT}）`
          : mapped.message;
      res.status(status).json({ ok: false, code: mapped.code, message });
    }
  });

  app.post('/api/ocr', requireAuth, async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      imageDataUrl?: string;
      sceneHint?: 'lesson' | 'observation';
      purpose?: string;
      imagePurpose?: string;
    };
    const imageDataUrl = typeof body.imageDataUrl === 'string' ? body.imageDataUrl : '';
    const sceneHint = body.sceneHint === 'observation' ? 'observation' : 'lesson';
    const rawPurpose = body.purpose ?? body.imagePurpose;
    const purpose: 'activity' | 'document' | 'auto' =
      rawPurpose === 'activity' || rawPurpose === 'document' || rawPurpose === 'auto' ? rawPurpose : 'auto';

    if (!imageDataUrl) {
      res.status(400).json({ ok: false, code: 'BAD_REQUEST', message: '缺少图片数据' });
      return;
    }
    if (!/^data:image\/(png|jpeg|jpg|webp);base64,/i.test(imageDataUrl) || imageDataUrl.length > 5_800_000) {
      res.status(400).json({ ok: false, code: 'BAD_IMAGE', message: '图片格式不支持或图片过大，请压缩后再试。' });
      return;
    }

    // 只使用服务端环境变量里的视觉模型配置，忽略客户端传入的密钥/地址/模型。
    const visionKey = process.env.VISION_API_KEY?.trim() || '';
    const visionUrl = (process.env.VISION_BASE_URL || '').replace(/\/+$/, '');
    const visionModel = process.env.VISION_MODEL || 'gpt-4o-mini';

    if (!visionKey || !visionUrl) {
      if (purpose === 'activity') {
        res.json({
          ok: false,
          code: 'VISION_NOT_CONFIGURED',
          route: 'vision_behavior',
          purpose,
          source: 'manual',
          allowLocalOcr: false,
          fallbackToManual: true,
          message:
            '当前没有配置视觉识图接口，活动照片不会用文字识别（OCR）硬凑，也不会回填乱码。请直接用文字或语音描述孩子当时的具体表现。'
        });
        return;
      }
      if (purpose === 'document') {
        res.json({
          ok: false,
          code: 'VISION_NOT_CONFIGURED',
          route: 'ocr',
          purpose,
          source: 'manual',
          allowLocalOcr: true,
          fallbackToManual: true,
          message: '当前未配置云端文字识别接口，可尝试本地文字识别并人工校对；识别失败不会覆盖您已输入的内容。'
        });
        return;
      }
      res.json({
        ok: false,
        code: 'VISION_NOT_CONFIGURED',
        route: 'manual_required',
        purpose,
        source: 'manual',
        allowLocalOcr: false,
        needsPurposeConfirm: true,
        fallbackToManual: true,
        message:
          '当前没有配置视觉识图接口，无法自动判断照片用途。请先选择“活动照片”（用文字或语音描述）或“教案或观察记录照片”（文字识别）。'
      });
      return;
    }

    const configuredVisionTimeout = Number(process.env.VISION_TIMEOUT_MS);
    const timeoutMs =
      Number.isFinite(configuredVisionTimeout) && configuredVisionTimeout > 0 ? configuredVisionTimeout : 25000;
    let activeController: AbortController | null = null;
    let clientClosed = false;
    const onClientClose = () => {
      if (!res.writableEnded) {
        clientClosed = true;
        activeController?.abort();
      }
    };
    res.on('close', onClientClose);

    const promptFor = (p: 'activity' | 'document' | 'auto', retryNote = ''): string => {
      if (p === 'activity') {
        return `请只看这张幼儿园活动现场照片，用客观大白话描述可观察到的行为事实：孩子做了什么动作、用了什么材料、和谁有互动、持续或重复的情况。不要识别或写出任何姓名、正脸身份信息，不要做医学诊断或贴标签，不要输出文字识别（OCR）结果，不要编造照片里看不到的内容。只输出描述正文。${retryNote}`;
      }
      if (p === 'document') {
        const hint =
          sceneHint === 'observation'
            ? '这是一张幼儿园观察记录照片，请准确识别其中全部手写或印刷文字，保持原意分段输出纯文本，不要添加主观评语。'
            : '这是一张幼儿园教案照片，请准确识别其中全部手写或印刷文字（活动目标、准备、过程等），按段落输出纯文本。';
        return `${hint} 只输出识别出的正文。${retryNote}`;
      }
      return `先判断这张图片属于哪一类：如果主要是纸面文字（教案、观察记录本、表格），第一行只输出 DOCUMENT，换行后准确识别全部手写或印刷文字并分段输出；如果是幼儿园活动现场照片，第一行只输出 ACTIVITY，换行后用客观大白话描述可观察到的孩子动作、材料、互动，不要识别文字、不要贴标签或做诊断、不要编造。${retryNote}`;
    };

    const classifyHttpStatus = (status: number): { code: string; message: string; retryable: boolean } => {
      if (status === 401 || status === 403) {
        return { code: 'HTTP_401_403', message: '识图服务密钥验证未通过（HTTP_401_403）。', retryable: false };
      }
      if (status === 429) {
        return { code: 'HTTP_429', message: '识图服务当前请求较多或额度受限（HTTP 429）。', retryable: true };
      }
      if (status === 408 || status === 504) {
        return { code: 'UPSTREAM_TIMEOUT', message: '识图服务上游超时（UPSTREAM_TIMEOUT）。', retryable: true };
      }
      if (status >= 500) {
        return { code: 'HTTP_5XX', message: `识图服务暂时不可用（HTTP ${status}）。`, retryable: true };
      }
      return { code: 'HTTP_4XX', message: `识图请求未被接受（HTTP ${status}）。`, retryable: false };
    };

    const baseFailure = () => ({
      ok: false as const,
      route: purpose === 'activity' ? 'vision_behavior' : purpose === 'document' ? 'ocr' : 'manual_required',
      purpose,
      source: 'manual' as const,
      allowLocalOcr: purpose === 'document',
      fallbackToManual: true
    });

    let finalCode = 'MODEL_UNAVAILABLE';
    let finalMessage = '识图接口调用失败，请直接用文字或语音描述，已输入的内容不会被覆盖。';
    const requestId = createModelRequestId();
    const logVisionCall = (started: number, httpStatus: number | null, attempt: number, category: string) => {
      // 只记录脱敏元数据：requestId、第几次尝试、耗时、HTTP 状态与错误分类；不写图片、提示词、密钥或响应正文
      console.info(
        `[vision-call] ${JSON.stringify({
          requestId,
          attempt: attempt + 1,
          durationMs: Date.now() - started,
          httpStatus,
          finalErrorCategory: category
        })}`
      );
    };

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const started = Date.now();
      // 每次尝试独立 AbortController 与独立超时窗口：上一次超时不会吞掉下一次尝试的时间
      const controller = new AbortController();
      activeController = controller;
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      let httpStatus: number | null = null;
      let retryable = false;
      let backoffMs = 80;
      try {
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
                  { type: 'text', text: promptFor(purpose, attempt > 0 ? '上次没有返回可用结果，请严格按上述要求重新输出。' : '') },
                  { type: 'image_url', image_url: { url: imageDataUrl } }
                ]
              }
            ]
          }),
          signal: controller.signal
        });
        httpStatus = resp.status;

        if (!resp.ok) {
          const classified = classifyHttpStatus(resp.status);
          finalCode = classified.code;
          finalMessage = classified.message;
          retryable = classified.retryable;
          backoffMs = resp.status === 429 ? 300 : 80;
        } else {
          const data = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
          const raw = data?.choices?.[0]?.message?.content?.trim() || '';
          if (!raw) {
            finalCode = 'MODEL_OUTPUT_INVALID';
            finalMessage = '识图服务没有返回可用内容（MODEL_OUTPUT_INVALID）。';
            retryable = false;
          } else if (purpose === 'document') {
            clearTimeout(timer);
            activeController = null;
            res.off('close', onClientClose);
            logVisionCall(started, httpStatus, attempt, 'OK');
            res.json({
              ok: true,
              text: raw,
              route: 'ocr',
              purpose,
              source: 'cloud-vision',
              allowLocalOcr: false,
              cached: false,
              requestId
            });
            return;
          } else if (purpose === 'activity') {
            clearTimeout(timer);
            activeController = null;
            res.off('close', onClientClose);
            logVisionCall(started, httpStatus, attempt, 'OK');
            res.json({
              ok: true,
              text: raw,
              route: 'vision_behavior',
              purpose,
              source: 'cloud-vision',
              allowLocalOcr: false,
              cached: false,
              requestId
            });
            return;
          } else {
            const firstLineEnd = raw.search(/\r?\n/);
            const firstLine = (firstLineEnd >= 0 ? raw.slice(0, firstLineEnd) : raw).trim().toUpperCase();
            const rest = firstLineEnd >= 0 ? raw.slice(firstLineEnd).trim() : '';
            if (firstLine.startsWith('DOCUMENT')) {
              clearTimeout(timer);
              activeController = null;
              res.off('close', onClientClose);
              logVisionCall(started, httpStatus, attempt, 'OK');
              res.json({
                ok: true,
                text: rest || raw,
                route: 'ocr',
                purpose: 'document',
                source: 'cloud-vision',
                allowLocalOcr: false,
                cached: false,
                requestId
              });
              return;
            }
            if (firstLine.startsWith('ACTIVITY')) {
              clearTimeout(timer);
              activeController = null;
              res.off('close', onClientClose);
              logVisionCall(started, httpStatus, attempt, 'OK');
              res.json({
                ok: true,
                text: rest || raw,
                route: 'vision_behavior',
                purpose: 'activity',
                source: 'cloud-vision',
                allowLocalOcr: false,
                cached: false,
                requestId
              });
              return;
            }
            finalCode = 'MODEL_OUTPUT_INVALID';
            finalMessage = '无法判断这张照片的用途（MODEL_OUTPUT_INVALID），请手动选择照片用途后再试。';
            retryable = false;
          }
        }
      } catch {
        if (clientClosed) {
          finalCode = 'CLIENT_DISCONNECT';
          finalMessage = '本次识图已取消（CLIENT_DISCONNECT），已输入的内容保持不变。';
          retryable = false;
        } else if (timedOut) {
          finalCode = 'MODEL_TIMEOUT';
          finalMessage = `识图服务响应超时（MODEL_TIMEOUT，已等待 ${Math.round(timeoutMs / 1000)} 秒）。`;
          retryable = true;
        } else {
          finalCode = 'NETWORK_ERROR';
          finalMessage = '连接识图服务失败（NETWORK_ERROR）。';
          retryable = true;
        }
      }
      clearTimeout(timer);
      activeController = null;
      // 每次尝试只记录脱敏元数据，不写提示词、图片内容、API Key 或返回正文
      logVisionCall(started, httpStatus, attempt, finalCode);
      if (clientClosed) break;
      if (!retryable || attempt === 1) break;
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
      if (clientClosed) break;
    }

    res.off('close', onClientClose);
    if (clientClosed) {
      // 客户端已断开，不再写响应
      return;
    }
    res.json({
      ...baseFailure(),
      code: finalCode,
      message: `${finalMessage}${purpose === 'document' ? ' 可手动校对文字，识别失败不会覆盖您已输入的内容。' : ' 请直接用文字或语音描述，已输入的内容不会被覆盖。'}`
    });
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
    const requestId = createModelRequestId();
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
          onModelCall,
          requestId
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
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const sendEvent = (eventName: string, data: unknown) => {
      if (res.writableEnded || reqAbort.signal.aborted) return;
      res.write(`event: ${eventName}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };
    const heartbeat = setInterval(() => {
      if (res.writableEnded || reqAbort.signal.aborted) return;
      res.write(': ping\n\n');
    }, SSE_HEARTBEAT_INTERVAL_MS);
    heartbeat.unref?.();

    try {
      const result = await runAgentModule(body.payload, {
        llmConfig: effectiveConfig,
        customPrompts,
        evidenceSearch,
        onStageEvent: (ev) => sendEvent('stage', ev),
        signal: reqAbort.signal,
        onModelCall,
        requestId
      });
      sendEvent('result', result);
    } catch (err) {
      if (!reqAbort.signal.aborted) {
        const mapped = mapAgentError(err);
        sendEvent('error', { code: mapped.code, message: mapped.message });
      }
    } finally {
      clearInterval(heartbeat);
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
    const requestId = createModelRequestId();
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
          onModelCall,
          requestId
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
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const sendEvent = (eventName: string, data: unknown) => {
      if (res.writableEnded || reqAbort.signal.aborted) return;
      res.write(`event: ${eventName}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };
    const heartbeat = setInterval(() => {
      if (res.writableEnded || reqAbort.signal.aborted) return;
      res.write(': ping\n\n');
    }, SSE_HEARTBEAT_INTERVAL_MS);
    heartbeat.unref?.();

    try {
      const result = await runChatTurn(body.request, {
        llmConfig: effectiveConfig,
        customPrompts,
        evidenceSearch,
        onStageEvent: (ev) => sendEvent('stage', ev),
        signal: reqAbort.signal,
        onModelCall,
        requestId
      });
      sendEvent('result', result);
    } catch (err) {
      if (!reqAbort.signal.aborted) {
        const mapped = mapAgentError(err);
        sendEvent('error', { code: mapped.code, message: mapped.message });
      }
    } finally {
      clearInterval(heartbeat);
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
