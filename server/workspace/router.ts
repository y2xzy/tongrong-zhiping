import fs from 'node:fs';
import path from 'node:path';
import { Router, type Request, type Response } from 'express';
import { getAuthUser, requireAuth, requireDeveloper } from '../auth/middleware';
import { getDataDir } from '../auth/paths';
import {
  COLLECTION_LIMITS,
  COLLECTION_ROUTES,
  MAX_COLLECTION_BYTES,
  WorkspaceConflictError,
  getWorkspace,
  mergeImport,
  replaceCollection,
  summarizeAllWorkspaces,
  type WorkspaceCollection
} from './store';

function authError(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ ok: false, code, message });
}

function publicWorkspace(ws: ReturnType<typeof getWorkspace>) {
  return {
    ownerUserId: ws.ownerUserId,
    version: ws.version,
    updatedAt: ws.updatedAt,
    sessions: ws.sessions,
    archives: ws.archives,
    savedPlans: ws.savedPlans,
    interactionLogs: ws.interactionLogs,
    feedbacks: ws.feedbacks,
    memories: ws.memories
  };
}

/**
 * /api/workspace —— 当前登录账号自己的工作区（requireAuth）。
 * 账号只取自登录态（getAuthUser(req)），请求体里的 userId / ownerUserId 一律忽略。
 */
export function createWorkspaceRouter(): Router {
  const router = Router();
  router.use(requireAuth);

  router.get('/', (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const ws = getWorkspace(user.id);
      res.json({ ok: true, workspace: publicWorkspace(ws) });
    } catch {
      authError(res, 500, 'INTERNAL_ERROR', '工作区数据读取失败，请稍后再试。');
    }
  });

  router.put('/:collection', (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const route = String(req.params.collection ?? '');
      const collection = COLLECTION_ROUTES[route] as WorkspaceCollection | undefined;
      if (!collection) {
        authError(res, 404, 'UNKNOWN_COLLECTION', '未知的数据类型。');
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (body.userId !== undefined || body.ownerUserId !== undefined) {
        // 显式拒绝：客户端不得代替其他账号写入
        const claimed = body.userId ?? body.ownerUserId;
        if (typeof claimed === 'string' && claimed && claimed !== user.id) {
          authError(res, 403, 'FORBIDDEN_OWNER', '只能访问自己的数据。');
          return;
        }
      }
      // 兼容旧客户端字段名 expectedVersion；优先取 version
      const expectedVersion = body.version !== undefined ? body.version : body.expectedVersion;
      try {
        const { count, version, updatedAt } = replaceCollection(user.id, collection, body.items, expectedVersion);
        res.json({ ok: true, collection, count, version, updatedAt });
      } catch (err) {
        if (err instanceof WorkspaceConflictError) {
          res.status(409).json({
            ok: false,
            code: 'WORKSPACE_CONFLICT',
            message: '其他页面刚刚保存了更新，请重新加载。',
            version: err.current.version,
            workspace: publicWorkspace(err.current)
          });
          return;
        }
        throw err;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'VERSION_REQUIRED') {
        authError(res, 400, 'VERSION_REQUIRED', '保存时缺少数据版本号，请刷新页面后重试。');
      } else if (msg === 'INVALID_ITEMS') {
        authError(res, 400, 'BAD_REQUEST', '提交的数据格式不正确。');
      } else if (msg === 'PAYLOAD_TOO_LARGE') {
        authError(res, 413, 'PAYLOAD_TOO_LARGE', '一次提交的数据太大了，请分几次保存。');
      } else if (msg === 'TOO_MANY_ITEMS') {
        authError(res, 400, 'TOO_MANY_ITEMS', '保存的记录条数超过上限，请先清理不需要的记录。');
      } else {
        authError(res, 500, 'INTERNAL_ERROR', '保存失败，请稍后再试。');
      }
    }
  });

  /** 一次性导入旧版本地数据（只导入到当前登录账号）。 */
  router.post('/import', (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (body.userId !== undefined && body.userId !== user.id) {
        authError(res, 403, 'FORBIDDEN_OWNER', '只能导入到自己的账号。');
        return;
      }
      const payload: Partial<Record<WorkspaceCollection, unknown>> = {};
      for (const [routeName, collection] of Object.entries(COLLECTION_ROUTES)) {
        if (body[routeName] !== undefined) {
          if (!Array.isArray(body[routeName])) {
            authError(res, 400, 'BAD_REQUEST', `字段 ${routeName} 应为数组。`);
            return;
          }
          if (Buffer.byteLength(JSON.stringify(body[routeName]), 'utf8') > MAX_COLLECTION_BYTES) {
            authError(res, 413, 'PAYLOAD_TOO_LARGE', '导入的数据太大了，请分批导入。');
            return;
          }
          payload[collection] = body[routeName];
        }
        // 同时接受 camelCase 字段名（savedPlans / interactionLogs）
        if (body[collection] !== undefined && payload[collection] === undefined) {
          if (!Array.isArray(body[collection])) {
            authError(res, 400, 'BAD_REQUEST', `字段 ${collection} 应为数组。`);
            return;
          }
          payload[collection] = body[collection];
        }
      }
      const { imported, workspace } = mergeImport(user.id, payload);
      res.json({ ok: true, imported, workspace: publicWorkspace(workspace) });
    } catch {
      authError(res, 500, 'INTERNAL_ERROR', '导入失败，请稍后再试。');
    }
  });

  return router;
}

/**
 * /api/admin/workspace —— 开发者只读查看各账号数据量（不含正文），并写入审计记录。
 */
export function createWorkspaceAdminRouter(): Router {
  const router = Router();
  router.use(requireAuth, requireDeveloper);

  router.get('/summary', (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const summaries = summarizeAllWorkspaces();
      appendWorkspaceAudit({ at: new Date().toISOString(), byUserId: user.id, byUsername: user.username, action: 'workspace_summary_view' });
      res.json({ ok: true, summaries, limits: COLLECTION_LIMITS });
    } catch {
      authError(res, 500, 'INTERNAL_ERROR', '读取失败，请稍后再试。');
    }
  });

  return router;
}

function appendWorkspaceAudit(entry: Record<string, unknown>): void {
  try {
    const dir = path.join(getDataDir(), 'audit');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'workspace-audit.jsonl'), `${JSON.stringify(entry)}\n`, 'utf8');
  } catch {
    // 审计写入失败不阻断读取
  }
}