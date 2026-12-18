import { Router, type NextFunction, type Request, type Response } from 'express';
import { requireAuth } from '../auth/middleware';
import { getKbService, KbValidationError, type KbService, type SearchInput } from './search';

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
      const result = await service.search(input);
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

  return router;
}