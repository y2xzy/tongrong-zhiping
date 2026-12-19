import { Router, type Request, type Response } from 'express';
import { getAuthUser, requireAuth } from '../auth/middleware';
import { listAllRecords } from '../workspace/store';
import { appendPrivacyAudit } from '../privacy/audit';
import { describeForeignClaim, findForeignOwnerClaim } from '../privacy/ownership';
import {
  MemoryError,
  addMemory,
  clearMemories,
  clearMemoriesByChild,
  clearMemoriesByClass,
  confirmMemory,
  deleteMemory,
  listMemories,
  listPendingConflicts,
  resolveMemoryConflict,
  updateMemory,
  type MemoryActor
} from './store';

function fail(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ ok: false, code, message });
}

function actorOf(req: Request): MemoryActor {
  const user = getAuthUser(req);
  return { id: user.id, username: user.username };
}

function memoryErrorStatus(code: string): number {
  if (code === 'NOT_FOUND') return 404;
  if (code === 'CONFLICT_PENDING' || code === 'CLASS_DELETED' || code === 'CHILD_DELETED' || code === 'SESSION_DELETED') {
    return 409;
  }
  return 400;
}

function memoryState(userId: string) {
  return { memories: listMemories(userId), conflicts: listPendingConflicts(userId) };
}

/** /api/memory —— “系统记得什么”：查看、新增、修改、确认、冲突处理、单条删除、班级/孩子/全部清空（按登录账号隔离）。 */
export function createMemoryRouter(): Router {
  const router = Router();
  router.use(requireAuth);
  router.use((req: Request, res: Response, next) => {
    const user = getAuthUser(req);
    const claim = findForeignOwnerClaim(req, user.id);
    if (claim) {
      appendPrivacyAudit({
        action: 'authz_denied',
        actorUserId: user.id,
        actorUsername: user.username,
        resourceType: 'memory',
        resourceId: req.path,
        outcome: 'denied',
        detail: { field: describeForeignClaim(claim) }
      });
      fail(res, 403, 'FORBIDDEN_OWNER', '只能访问自己的记忆。');
      return;
    }
    next();
  });

  router.get('/', (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      res.json({ ok: true, ...memoryState(user.id) });
    } catch {
      fail(res, 500, 'INTERNAL_ERROR', '读取记忆失败，请稍后再试。');
    }
  });

  router.post('/', (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const memory = addMemory(user.id, body);
      res.json({ ok: true, memory, ...memoryState(user.id) });
    } catch (err) {
      if (err instanceof MemoryError) {
        fail(res, memoryErrorStatus(err.code), err.code, err.message);
        return;
      }
      fail(res, 500, 'INTERNAL_ERROR', '保存记忆失败，请稍后再试。');
    }
  });

  router.post('/conflicts/:conflictId/resolve', (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const updated = resolveMemoryConflict(user.id, String(req.params.conflictId ?? ''), body.resolution, actorOf(req));
      res.json({ ok: true, resolution: updated[0]?.conflict?.resolution, ...memoryState(user.id) });
    } catch (err) {
      if (err instanceof MemoryError) {
        fail(res, memoryErrorStatus(err.code), err.code, err.message);
        return;
      }
      fail(res, 500, 'INTERNAL_ERROR', '保存冲突确认失败，请稍后再试。');
    }
  });

  router.post('/:id/confirm', (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const memory = confirmMemory(user.id, String(req.params.id ?? ''), actorOf(req));
      res.json({ ok: true, memory, ...memoryState(user.id) });
    } catch (err) {
      if (err instanceof MemoryError) {
        fail(res, memoryErrorStatus(err.code), err.code, err.message);
        return;
      }
      fail(res, 500, 'INTERNAL_ERROR', '确认记忆失败，请稍后再试。');
    }
  });

  router.patch('/:id', (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const memory = updateMemory(user.id, String(req.params.id ?? ''), body, actorOf(req));
      res.json({ ok: true, memory, ...memoryState(user.id) });
    } catch (err) {
      if (err instanceof MemoryError) {
        fail(res, memoryErrorStatus(err.code), err.code, err.message);
        return;
      }
      fail(res, 500, 'INTERNAL_ERROR', '修改记忆失败，请稍后再试。');
    }
  });

  router.delete('/class/:classId', (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const removed = clearMemoriesByClass(user.id, String(req.params.classId ?? ''), actorOf(req));
      res.json({ ok: true, removed, ...memoryState(user.id) });
    } catch (err) {
      if (err instanceof MemoryError) {
        fail(res, memoryErrorStatus(err.code), err.code, err.message);
        return;
      }
      fail(res, 500, 'INTERNAL_ERROR', '清空班级记忆失败，请稍后再试。');
    }
  });

  router.delete('/child/:childAlias', (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const removed = clearMemoriesByChild(user.id, String(req.params.childAlias ?? ''), actorOf(req));
      res.json({ ok: true, removed, ...memoryState(user.id) });
    } catch (err) {
      if (err instanceof MemoryError) {
        fail(res, memoryErrorStatus(err.code), err.code, err.message);
        return;
      }
      fail(res, 500, 'INTERNAL_ERROR', '清空孩子记忆失败，请稍后再试。');
    }
  });

  router.delete('/:id', (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const id = String(req.params.id ?? '');
      const removed = deleteMemory(user.id, id, actorOf(req));
      if (!removed) {
        const owner = listAllRecords('memories').find((item) => item.id === id)?.ownerUserId;
        if (owner && owner !== user.id) {
          appendPrivacyAudit({
            action: 'authz_denied',
            actorUserId: user.id,
            actorUsername: user.username,
            ownerUserId: owner,
            resourceType: 'memory',
            resourceId: id,
            outcome: 'denied'
          });
        }
        fail(res, 404, 'NOT_FOUND', '找不到这条记忆。');
        return;
      }
      res.json({ ok: true, ...memoryState(user.id) });
    } catch {
      fail(res, 500, 'INTERNAL_ERROR', '删除记忆失败，请稍后再试。');
    }
  });

  router.delete('/', (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const removed = clearMemories(user.id, actorOf(req));
      res.json({ ok: true, removed, memories: [], conflicts: [] });
    } catch {
      fail(res, 500, 'INTERNAL_ERROR', '清空记忆失败，请稍后再试。');
    }
  });

  return router;
}