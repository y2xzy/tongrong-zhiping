import { Router, type Request, type Response } from 'express';
import { getAuthUser, requireAuth } from '../auth/middleware';
import {
  MemoryError,
  addMemory,
  clearMemories,
  deleteMemory,
  listMemories,
  updateMemory
} from './store';

function fail(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ ok: false, code, message });
}

/** /api/memory —— “系统记得什么”：查看、新增、修改、单条删除、全部清空（全部按登录账号隔离）。 */
export function createMemoryRouter(): Router {
  const router = Router();
  router.use(requireAuth);

  router.get('/', (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      res.json({ ok: true, memories: listMemories(user.id) });
    } catch {
      fail(res, 500, 'INTERNAL_ERROR', '读取记忆失败，请稍后再试。');
    }
  });

  router.post('/', (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const memory = addMemory(user.id, body);
      res.json({ ok: true, memory, memories: listMemories(user.id) });
    } catch (err) {
      if (err instanceof MemoryError) {
        fail(res, err.code === 'NOT_FOUND' ? 404 : 400, err.code, err.message);
        return;
      }
      fail(res, 500, 'INTERNAL_ERROR', '保存记忆失败，请稍后再试。');
    }
  });

  router.patch('/:id', (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const memory = updateMemory(user.id, String(req.params.id ?? ''), body);
      res.json({ ok: true, memory, memories: listMemories(user.id) });
    } catch (err) {
      if (err instanceof MemoryError) {
        fail(res, err.code === 'NOT_FOUND' ? 404 : 400, err.code, err.message);
        return;
      }
      fail(res, 500, 'INTERNAL_ERROR', '修改记忆失败，请稍后再试。');
    }
  });

  router.delete('/:id', (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const removed = deleteMemory(user.id, String(req.params.id ?? ''));
      if (!removed) {
        fail(res, 404, 'NOT_FOUND', '找不到这条记忆。');
        return;
      }
      res.json({ ok: true, memories: listMemories(user.id) });
    } catch {
      fail(res, 500, 'INTERNAL_ERROR', '删除记忆失败，请稍后再试。');
    }
  });

  router.delete('/', (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const removed = clearMemories(user.id);
      res.json({ ok: true, removed, memories: [] });
    } catch {
      fail(res, 500, 'INTERNAL_ERROR', '清空记忆失败，请稍后再试。');
    }
  });

  return router;
}