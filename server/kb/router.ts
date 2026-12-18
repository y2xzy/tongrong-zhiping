import { Router, type NextFunction, type Request, type Response } from 'express';
import { requireAuth } from '../auth/middleware';
import { getKbService, KbValidationError, type KbService, type SearchInput } from './search';
import {
  KbAdminError,
  MANAGEMENT_CATEGORIES,
  addPersonalEntry,
  confirmPending,
  deletePersonalEntry,
  deleteSharedEntry,
  getKbAudit,
  getPendingDetail,
  listPending,
  listPersonalEntries,
  listSharedEntries,
  loadPersonalEntries,
  rejectPending,
  uploadKnowledge,
  type KbActor,
  type PendingStatus
} from './adminStore';

/**
 * /api/kb/* 路由（挂在 /api/kb 下）：
 *   POST   /search             登录即可；单用户 60 次/分钟；不计入教师每日 200 次模型配额
 *   GET    /stats              登录即可
 *   POST   /custom/import      仅 developer
 *   DELETE /custom/:entryId    仅 developer
 *
 * 错误码统一小写下划线：503 { error: "kb_not_ready" } / 400 { error: "invalid_query" } /
 * 401 { error: "unauthorized" } / 403 { error: "forbidden" }。
 * 不信任 x-user-id header，不做 127.0.0.1 白名单旁路——只认 requireAuth 写入的 req.user。
 */

export const KB_RATE_LIMIT_PER_MINUTE = 60;
const RATE_WINDOW_MS = 60_000;

export interface KbRouterOptions {
  /** 测试可注入 service；默认取进程内单例 getKbService() */
  getService?: () => KbService | null;
  rateLimitPerMinute?: number;
  now?: () => number;
}

interface AuthProbe {
  status(code: number): AuthProbe;
  json(body: unknown): AuthProbe;
  setHeader(name: string, value: string | string[]): AuthProbe;
}

/**
 * 把 requireAuth 的响应转成接口契约要求的 `{ error: "unauthorized" }`：
 * 用一个只记录状态码的小探针接住 requireAuth 的失败响应，成功时它自己会调 next()。
 */
function kbRequireAuth(req: Request, res: Response, next: NextFunction): void {
  let failedStatus = 0;
  const capturedHeaders: Array<[string, string | string[]]> = [];
  const probe: AuthProbe = {
    status(code: number) {
      failedStatus = code;
      return probe;
    },
    json() {
      return probe;
    },
    setHeader(name: string, value: string | string[]) {
      capturedHeaders.push([name, value]);
      return probe;
    }
  };

  requireAuth(req, probe as unknown as Response, () => next());

  if (failedStatus !== 0) {
    for (const [name, value] of capturedHeaders) res.setHeader(name, value);
    res.status(failedStatus === 401 ? 401 : failedStatus).json({ error: 'unauthorized' });
  }
}

function kbRequireDeveloper(req: Request, res: Response, next: NextFunction): void {
  if (req.user?.role !== 'developer') {
    res.status(403).json({ error: 'forbidden' });
    return;
  }
  next();
}

function sendKbError(res: Response, err: unknown): void {
  if (err instanceof KbValidationError) {
    if (err.code === 'not_found') {
      res.status(404).json({ error: 'not_found', message: err.message });
      return;
    }
    res.status(400).json({ error: err.code, message: err.message });
    return;
  }
  console.warn('[kb] request failed:', err instanceof Error ? err.message : String(err));
  res.status(500).json({ error: 'internal_error' });
}

export function createKbRouter(options: KbRouterOptions = {}): Router {
  const router = Router();
  const serviceOf = options.getService ?? getKbService;
  const rateLimit = options.rateLimitPerMinute ?? KB_RATE_LIMIT_PER_MINUTE;
  const now = options.now ?? (() => Date.now());
  const buckets = new Map<string, { windowStart: number; count: number }>();

  router.post('/search', kbRequireAuth, async (req: Request, res: Response) => {
    const user = req.user;
    if (!user) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }

    // 限流：单用户 60 次/分钟（本地计算，不消耗模型配额）
    const t = now();
    let bucket = buckets.get(user.id);
    if (!bucket || t - bucket.windowStart >= RATE_WINDOW_MS) {
      bucket = { windowStart: t, count: 0 };
      buckets.set(user.id, bucket);
    }
    if (bucket.count >= rateLimit) {
      res.status(429).json({ error: 'rate_limited', message: '查询太频繁，请稍后再试' });
      return;
    }
    bucket.count += 1;

    const service = serviceOf();
    if (!service) {
      res.status(503).json({ error: 'kb_not_ready' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const input: SearchInput = {
      query: body.query as string,
      topK: typeof body.topK === 'number' ? body.topK : undefined,
      categories: Array.isArray(body.categories) ? (body.categories as SearchInput['categories']) : undefined,
      ageGroup: typeof body.ageGroup === 'string' ? (body.ageGroup as SearchInput['ageGroup']) : undefined,
      domains: Array.isArray(body.domains) ? (body.domains as SearchInput['domains']) : undefined,
      // allowSensitive 只对开发者排查生效（教师端永远看不到诊断/量表/治疗类条目）；
      // 求判断/求医句式即使开发者传 true 也会被服务层强制按 false 处理
      allowSensitive: body.allowSensitive === true && user.role === 'developer'
    };

    try {
      // 共享库（内置 + 园本 + 后台确认入库） + 仅当前登录账号自己的个人库
      const result = await service.search(input, { personalEntries: loadPersonalEntries(user.id) });
      res.json(result);
    } catch (err) {
      sendKbError(res, err);
    }
  });

  router.get('/stats', kbRequireAuth, (req: Request, res: Response) => {
    const service = serviceOf();
    if (!service) {
      res.status(503).json({ error: 'kb_not_ready' });
      return;
    }
    res.json(service.stats());
  });

  router.post('/custom/import', kbRequireAuth, kbRequireDeveloper, (req: Request, res: Response) => {
    const service = serviceOf();
    if (!service) {
      res.status(503).json({ error: 'kb_not_ready' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    try {
      const result = service.importCustom(body.fileName, body.content);
      res.json(result);
    } catch (err) {
      sendKbError(res, err);
    }
  });

  router.delete('/custom/:entryId', kbRequireAuth, kbRequireDeveloper, (req: Request, res: Response) => {
    const service = serviceOf();
    if (!service) {
      res.status(503).json({ error: 'kb_not_ready' });
      return;
    }
    const entryId = req.params.entryId;
    try {
      const result = service.deleteCustom(entryId);
      res.json(result);
    } catch (err) {
      sendKbError(res, err);
    }
  });

  registerKbAdminRoutes(router, options);
  return router;
}

// ---------------------------------------------------------------------------
// 开发者后台「知识库管理」+ 教师个人库（挂到同一 /api/kb 路由下）
// ---------------------------------------------------------------------------

function actorOf(req: Request): KbActor {
  const u = req.user;
  return { id: u?.id ?? '', username: u?.username ?? '', displayName: u?.displayName ?? '' };
}

function sendAdminError(res: Response, err: unknown): void {
  if (err instanceof KbAdminError) {
    const status =
      err.code === 'NOT_FOUND' ? 404 : err.code === 'ALREADY_REVIEWED' || err.code === 'NEEDS_ACK' ? 409 : err.code === 'FILE_TOO_LARGE' ? 413 : err.code === 'BAD_USER' ? 401 : 400;
    res.status(status).json({ ok: false, code: err.code, message: err.message });
    return;
  }
  console.warn('[kb-admin] request failed:', err instanceof Error ? err.message : String(err));
  res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message: '服务暂时不可用，请稍后再试。' });
}

/** 把后台管理与个人库路由挂到已有 /api/kb 路由上（保持 /api/kb 路径前缀）。 */
export function registerKbAdminRoutes(router: Router, options: KbRouterOptions = {}): void {
  const serviceOf = options.getService ?? getKbService;

  router.get('/admin/categories', kbRequireAuth, kbRequireDeveloper, (_req: Request, res: Response) => {
    res.json({ ok: true, categories: MANAGEMENT_CATEGORIES });
  });

  router.get('/admin/pending', kbRequireAuth, kbRequireDeveloper, (req: Request, res: Response) => {
    try {
      const raw = typeof req.query.status === 'string' ? req.query.status : 'pending_review';
      const status = (['pending_review', 'needs_attention', 'approved', 'rejected', 'all'] as const).includes(
        raw as PendingStatus | 'all'
      )
        ? (raw as PendingStatus | 'all')
        : 'pending_review';
      const counts = {
        pending_review: listPending('pending_review').length,
        needs_attention: listPending('needs_attention').length,
        approved: listPending('approved').length,
        rejected: listPending('rejected').length
      };
      res.json({ ok: true, status, items: listPending(status), counts });
    } catch (err) {
      sendAdminError(res, err);
    }
  });

  router.get('/admin/pending/:id', kbRequireAuth, kbRequireDeveloper, (req: Request, res: Response) => {
    try {
      const item = getPendingDetail(String(req.params.id ?? ''));
      if (!item) {
        res.status(404).json({ ok: false, code: 'NOT_FOUND', message: '找不到这条待处理内容。' });
        return;
      }
      // 详情返回脱敏后的正文（最多 20000 字），供开发者人工核对
      res.json({ ok: true, item: { ...item, fullText: (item.fullText ?? '').slice(0, 20000) } });
    } catch (err) {
      sendAdminError(res, err);
    }
  });

  router.post('/admin/upload', kbRequireAuth, kbRequireDeveloper, async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const item = await uploadKnowledge(
        {
          fileName: String(body.fileName ?? ''),
          contentBase64: typeof body.contentBase64 === 'string' ? body.contentBase64 : undefined,
          text: typeof body.text === 'string' ? body.text : undefined
        },
        actorOf(req)
      );
      res.json({ ok: true, item });
    } catch (err) {
      sendAdminError(res, err);
    }
  });

  router.post('/admin/pending/:id/confirm', kbRequireAuth, kbRequireDeveloper, (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const result = confirmPending(
        String(req.params.id ?? ''),
        { category: body.category, title: body.title, acknowledgeFlags: body.acknowledgeFlags },
        actorOf(req)
      );
      res.json({ ok: true, ...result });
    } catch (err) {
      sendAdminError(res, err);
    }
  });

  router.post('/admin/pending/:id/reject', kbRequireAuth, kbRequireDeveloper, (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const item = rejectPending(String(req.params.id ?? ''), body.reason, actorOf(req));
      res.json({ ok: true, item });
    } catch (err) {
      sendAdminError(res, err);
    }
  });

  router.get('/admin/entries', kbRequireAuth, kbRequireDeveloper, (req: Request, res: Response) => {
    try {
      const page = Number(req.query.page);
      const pageSize = Number(req.query.pageSize);
      const result = listSharedEntries({
        category: typeof req.query.category === 'string' ? req.query.category : undefined,
        q: typeof req.query.q === 'string' ? req.query.q : undefined,
        page: Number.isFinite(page) ? page : 1,
        pageSize: Number.isFinite(pageSize) ? pageSize : 10
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      sendAdminError(res, err);
    }
  });

  router.delete('/admin/entries/:entryId', kbRequireAuth, kbRequireDeveloper, (req: Request, res: Response) => {
    try {
      const result = deleteSharedEntry(String(req.params.entryId ?? ''), actorOf(req));
      res.json({ ok: true, ...result });
    } catch (err) {
      sendAdminError(res, err);
    }
  });

  router.get('/admin/audit', kbRequireAuth, kbRequireDeveloper, (req: Request, res: Response) => {
    try {
      const limitRaw = Number(req.query.limit);
      const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.round(limitRaw), 1), 200) : 50;
      res.json({ ok: true, entries: getKbAudit(limit) });
    } catch (err) {
      sendAdminError(res, err);
    }
  });

  /* ---------------- 教师个人库（只读写当前登录账号自己的） ---------------- */

  router.get('/personal', kbRequireAuth, (req: Request, res: Response) => {
    try {
      const user = req.user;
      if (!user) {
        res.status(401).json({ error: 'unauthorized' });
        return;
      }
      res.json({ ok: true, items: listPersonalEntries(user.id) });
    } catch (err) {
      sendAdminError(res, err);
    }
  });

  router.post('/personal', kbRequireAuth, (req: Request, res: Response) => {
    try {
      const user = req.user;
      if (!user) {
        res.status(401).json({ error: 'unauthorized' });
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const result = addPersonalEntry(user.id, { title: body.title, content: body.content });
      res.json({ ok: true, ...result, items: listPersonalEntries(user.id) });
    } catch (err) {
      sendAdminError(res, err);
    }
  });

  router.delete('/personal/:entryId', kbRequireAuth, (req: Request, res: Response) => {
    try {
      const user = req.user;
      if (!user) {
        res.status(401).json({ error: 'unauthorized' });
        return;
      }
      const result = deletePersonalEntry(user.id, String(req.params.entryId ?? ''));
      res.json({ ok: true, ...result, items: listPersonalEntries(user.id) });
    } catch (err) {
      sendAdminError(res, err);
    }
  });

  // 保留给测试清索引用（避免 unused 警告）
  void serviceOf;
}