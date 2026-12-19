import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { getAuthUser, requireAuth, requireDeveloper } from '../auth/middleware';
import { getWorkspace, listAllRecords, upsertRecord } from '../workspace/store';
import { sanitizePersonalInfo } from '../kb/adminStore';
import { appendPrivacyAudit, redactSensitiveText } from '../privacy/audit';
import { describeForeignClaim, findForeignOwnerClaim } from '../privacy/ownership';

/**
 * 教师反馈：
 * - 支持三种范围：message（当前消息）/ artifact（画布成果）/ session（整个聊天窗口）
 * - 服务端按登录账号的工作区取出原文，先脱敏生成预览；提交时服务端再次脱敏，不信任客户端传入的原文
 * - 反馈归当前账号所有；开发者后台可筛选、备注、改变处理状态
 */

export type FeedbackScope = 'message' | 'artifact' | 'session';
export type FeedbackStatus = 'pending' | 'reviewing' | 'resolved' | 'ignored';

export const FEEDBACK_SCOPES: FeedbackScope[] = ['message', 'artifact', 'session'];
export const FEEDBACK_STATUSES: FeedbackStatus[] = ['pending', 'reviewing', 'resolved', 'ignored'];
export const FEEDBACK_STATUS_LABELS: Record<FeedbackStatus, string> = {
  pending: '待处理',
  reviewing: '处理中',
  resolved: '已处理',
  ignored: '不采纳'
};

const MAX_TEXT = 4000;

export interface MaskResult {
  maskedText: string;
  maskedCount: number;
  hitKinds: string[];
}

/** 反馈脱敏：复用知识库的个人信息脱敏规则，额外遮掉疑似密钥/长串编号。 */
export function maskFeedbackText(raw: string): MaskResult {
  const clipped = (raw ?? '').slice(0, MAX_TEXT);
  const sanitized = sanitizePersonalInfo(clipped);
  const hitKinds = Array.from(new Set(sanitized.hits.map((h) => h.label)));
  let secretHits = 0;
  let maskedText = redactSensitiveText(
    sanitized.text
      .replace(/sk-[A-Za-z0-9_-]{8,}/g, () => {
        secretHits += 1;
        return 'sk-****';
      })
      .replace(/Bearer\s+[A-Za-z0-9._-]{10,}/gi, () => {
        secretHits += 1;
        return 'Bearer ****';
      })
  );
  if (secretHits > 0) hitKinds.push('疑似密钥或令牌');
  if (/Cookie\s*[:=]|trzp_session=/i.test(clipped) || /api[_-]?key\s*[:=]/i.test(clipped)) {
    hitKinds.push('疑似密钥或凭据');
    secretHits += 1;
  }
  return { maskedText, maskedCount: sanitized.hits.length + secretHits, hitKinds };
}

function maskDisplayName(name: string): string {
  const trimmed = String(name ?? '').trim();
  if (!trimmed) return '';
  return `${trimmed.slice(0, 1)}**`;
}

/** 读取历史反馈时再次兜底脱敏，兼容升级前可能保存过原始备注/会话标题的记录。 */
export function sanitizeStoredFeedback(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...record };
  if (typeof out.maskedText === 'string') out.maskedText = redactSensitiveText(out.maskedText);
  if (typeof out.comment === 'string') out.comment = redactSensitiveText(out.comment);
  if (typeof out.sessionTitle === 'string') out.sessionTitle = redactSensitiveText(out.sessionTitle);
  if (typeof out.devNote === 'string') out.devNote = redactSensitiveText(out.devNote);
  if (typeof out.ownerDisplayName === 'string') out.ownerDisplayName = maskDisplayName(out.ownerDisplayName);
  if (out.handledBy && typeof out.handledBy === 'object') {
    const handled = out.handledBy as Record<string, unknown>;
    if (typeof handled.displayName === 'string') {
      out.handledBy = { ...handled, displayName: maskDisplayName(handled.displayName) };
    }
  }
  return out;
}

interface ResolvedTarget {
  text: string;
  sessionId: string;
  messageId?: string;
  sessionTitle?: string;
}

/** 从当前账号自己的工作区中取出反馈目标的原文（读不到 → null）。 */
export function resolveFeedbackTarget(
  userId: string,
  input: { scope?: unknown; sessionId?: unknown; messageId?: unknown }
): ResolvedTarget | null {
  const scope = input.scope as FeedbackScope;
  if (!FEEDBACK_SCOPES.includes(scope)) return null;
  const sessionId = typeof input.sessionId === 'string' ? input.sessionId : '';
  if (!sessionId) return null;
  const ws = getWorkspace(userId);
  const session = (ws.sessions as Array<Record<string, unknown>>).find((s) => s.id === sessionId);
  if (!session) return null;
  const messages = Array.isArray(session.messages) ? (session.messages as unknown as Array<Record<string, unknown>>) : [];

  if (scope === 'session') {
    const text = messages
      .map((m) => `${m.role === 'user' ? '老师' : '助手'}：${String(m.content ?? '')}`)
      .join('\n');
    return { text: text || String(session.title ?? ''), sessionId, sessionTitle: String(session.title ?? '') };
  }

  const messageId = typeof input.messageId === 'string' ? input.messageId : '';
  const msg = messages.find((m) => m.id === messageId);
  if (!msg) return null;
  if (scope === 'message') {
    return { text: String(msg.content ?? ''), sessionId, messageId, sessionTitle: String(session.title ?? '') };
  }
  // artifact：画布成果
  if (!msg.artifact) return null;
  const artifact = msg.artifact as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof artifact.toyName === 'string') parts.push(`玩教具：${artifact.toyName}`);
  if (typeof artifact.lessonTitle === 'string') parts.push(`教案：${artifact.lessonTitle}`);
  if (typeof artifact.childAlias === 'string') parts.push(`孩子：${artifact.childAlias}`);
  parts.push(JSON.stringify(artifact));
  return { text: parts.join('\n'), sessionId, messageId, sessionTitle: String(session.title ?? '') };
}

function fail(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ ok: false, code, message });
}

function getSessionOwnerForAudit(sessionId: string): string | null {
  try {
    const found = listAllRecords('sessions').find((item) => item.id === sessionId);
    return found && typeof found.ownerUserId === 'string' ? found.ownerUserId : null;
  } catch {
    return null;
  }
}

/** /api/feedback —— 教师反馈（预览、提交、查看自己的）。 */
export function createFeedbackRouter(): Router {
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
        resourceType: 'feedback',
        resourceId: req.path,
        outcome: 'denied',
        detail: { field: describeForeignClaim(claim) }
      });
      fail(res, 403, 'FORBIDDEN_OWNER', '只能访问自己的反馈。');
      return;
    }
    next();
  });

  router.post('/preview', (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const scopeRaw = body.scope;
      if (!FEEDBACK_SCOPES.includes(scopeRaw as FeedbackScope)) {
        fail(res, 400, 'BAD_REQUEST', '反馈范围只能是当前消息、画布成果或整个聊天窗口。');
        return;
      }
      let targetText = '';
      if (body.sessionId) {
        const target = resolveFeedbackTarget(user.id, body);
        if (!target) {
          const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
          if (sessionId) {
            const owner = getSessionOwnerForAudit(sessionId);
            if (owner && owner !== user.id) {
              appendPrivacyAudit({
                action: 'authz_denied',
                actorUserId: user.id,
                actorUsername: user.username,
                ownerUserId: owner,
                resourceType: 'session',
                resourceId: sessionId,
                outcome: 'denied'
              });
            }
          }
          fail(res, 404, 'NOT_FOUND', '找不到要反馈的内容。');
          return;
        }
        targetText = target.text;
      }
      if (typeof body.extraText === 'string' && body.extraText.trim()) {
        targetText = `${targetText}\n${body.extraText.trim()}`.trim();
      }
      const masked = maskFeedbackText(targetText);
      res.json({ ok: true, preview: masked });
    } catch {
      fail(res, 500, 'INTERNAL_ERROR', '生成预览失败，请稍后再试。');
    }
  });

  router.post('/', (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const scope = body.scope as FeedbackScope;
      if (!FEEDBACK_SCOPES.includes(scope)) {
        fail(res, 400, 'BAD_REQUEST', '反馈范围只能是当前消息、画布成果或整个聊天窗口。');
        return;
      }
      const rating = body.rating === 'up' || body.rating === 'down' ? body.rating : null;
      const comment = typeof body.comment === 'string' ? body.comment.trim().slice(0, 500) : '';
      let target: ResolvedTarget;
      if (body.sessionId) {
        const resolved = resolveFeedbackTarget(user.id, body);
        if (!resolved) {
          const sessionIdRaw = typeof body.sessionId === 'string' ? body.sessionId : '';
          if (sessionIdRaw) {
            const owner = getSessionOwnerForAudit(sessionIdRaw);
            if (owner && owner !== user.id) {
              appendPrivacyAudit({
                action: 'authz_denied',
                actorUserId: user.id,
                actorUsername: user.username,
                ownerUserId: owner,
                resourceType: 'session',
                resourceId: sessionIdRaw,
                outcome: 'denied'
              });
            }
          }
          fail(res, 404, 'NOT_FOUND', '找不到要反馈的内容。');
          return;
        }
        target = resolved;
      } else {
        // 允许不带会话的纯文字反馈（例如画布单独反馈时前端带上内容）
        target = {
          text: typeof body.extraText === 'string' ? body.extraText : '',
          sessionId: '',
          sessionTitle: ''
        };
      }
      const commentMasked = maskFeedbackText(comment);
      // 不保存完整聊天原文：session 范围只保存教师填写的反馈；其他范围最多保留脱敏后的 200 字目标摘要
      const targetExcerpt = scope === 'session' ? '' : maskFeedbackText(target.text).maskedText.slice(0, 200);
      const storedCombined = [targetExcerpt, commentMasked.maskedText].filter(Boolean).join('\n').slice(0, 600);
      const masked = maskFeedbackText(storedCombined);
      if (masked.maskedText.trim().length < 2) {
        fail(res, 400, 'BAD_REQUEST', '请填写反馈内容。');
        return;
      }
      const now = new Date().toISOString();
      const actor = getAuthUser(req);
      const record = {
        id: `fb_${crypto.randomBytes(6).toString('hex')}`,
        ownerUserId: user.id,
        ownerUsername: actor.username,
        // 不保存教师真实姓名明文
        ownerDisplayName: maskDisplayName(actor.displayName),
        scope,
        sessionId: target.sessionId,
        messageId: typeof body.messageId === 'string' ? body.messageId : undefined,
        sessionTitle: maskFeedbackText(target.sessionTitle ?? '').maskedText.slice(0, 80),
        rating,
        // comment 只保存脱敏后的短反馈，不保存原始备注
        comment: commentMasked.maskedText.slice(0, 500),
        maskedText: masked.maskedText,
        maskedCount: Math.max(masked.maskedCount, commentMasked.maskedCount),
        hitKinds: Array.from(new Set([...masked.hitKinds, ...commentMasked.hitKinds])),
        status: 'pending' as FeedbackStatus,
        devNote: '',
        createdAt: now,
        updatedAt: now
      };
      upsertRecord(user.id, 'feedbacks', record as unknown as { id: string }, { bumpVersion: false });
      res.json({
        ok: true,
        feedback: {
          id: record.id,
          scope,
          maskedText: masked.maskedText,
          maskedCount: record.maskedCount,
          hitKinds: record.hitKinds,
          status: record.status,
          createdAt: now
        }
      });
    } catch {
      fail(res, 500, 'INTERNAL_ERROR', '提交反馈失败，请稍后再试。');
    }
  });

  router.get('/mine', (req: Request, res: Response) => {
    try {
      const user = getAuthUser(req);
      const ws = getWorkspace(user.id);
      const items = [...(ws.feedbacks as unknown as Array<Record<string, unknown>>)]
        .sort((a, b) => (String(b.createdAt ?? '') < String(a.createdAt ?? '') ? 1 : -1))
        .map(sanitizeStoredFeedback);
      res.json({ ok: true, items });
    } catch {
      fail(res, 500, 'INTERNAL_ERROR', '读取反馈失败，请稍后再试。');
    }
  });

  return router;
}

/** /api/admin/feedback —— 开发者后台：筛选、备注、改变处理状态（仅 developer）。 */
export function createFeedbackAdminRouter(): Router {
  const router = Router();
  router.use(requireAuth, requireDeveloper);

  router.get('/', (req: Request, res: Response) => {
    try {
      const status = typeof req.query.status === 'string' ? req.query.status : 'all';
      const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
      let items = (listAllRecords('feedbacks') as unknown as Array<Record<string, unknown>>).map(sanitizeStoredFeedback);
      if (status && status !== 'all' && FEEDBACK_STATUSES.includes(status as FeedbackStatus)) {
        items = items.filter((f) => f.status === status);
      }
      if (q) {
        items = items.filter(
          (f) =>
            String(f.maskedText ?? '').toLowerCase().includes(q) ||
            String(f.comment ?? '').toLowerCase().includes(q) ||
            String(f.devNote ?? '').toLowerCase().includes(q) ||
            String(f.ownerUsername ?? '').toLowerCase().includes(q)
        );
      }
      items.sort((a, b) => (String(a.createdAt ?? '') < String(b.createdAt ?? '') ? 1 : -1));
      const counts: Record<string, number> = { all: 0, pending: 0, reviewing: 0, resolved: 0, ignored: 0 };
      for (const rec of listAllRecords('feedbacks') as unknown as Array<Record<string, unknown>>) {
        counts.all += 1;
        if (typeof rec.status === 'string' && rec.status in counts) counts[rec.status] += 1;
      }
      res.json({ ok: true, items, counts, statusLabels: FEEDBACK_STATUS_LABELS });
    } catch {
      fail(res, 500, 'INTERNAL_ERROR', '读取反馈列表失败，请稍后再试。');
    }
  });

  router.patch('/:id', (req: Request, res: Response) => {
    try {
      const actor = getAuthUser(req);
      const id = String(req.params.id ?? '');
      const body = (req.body ?? {}) as Record<string, unknown>;
      const all = listAllRecords('feedbacks') as unknown as Array<Record<string, unknown>>;
      const existing = all.find((f) => f.id === id);
      if (!existing) {
        fail(res, 404, 'NOT_FOUND', '找不到这条反馈。');
        return;
      }
      const patch: Record<string, unknown> = {
        id,
        handledBy: { id: actor.id, username: actor.username, displayName: maskDisplayName(actor.displayName) },
        handledAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      if (body.status !== undefined) {
        if (!FEEDBACK_STATUSES.includes(body.status as FeedbackStatus)) {
          fail(res, 400, 'BAD_REQUEST', '处理状态不对。');
          return;
        }
        patch.status = body.status;
      }
      if (body.note !== undefined) {
        patch.devNote = typeof body.note === 'string' ? redactSensitiveText(body.note.trim()).slice(0, 500) : '';
      }
      const owner = String(existing.ownerUserId ?? '');
      if (!owner) {
        fail(res, 400, 'BAD_REQUEST', '反馈归属账号缺失。');
        return;
      }
      const merged = sanitizeStoredFeedback({ ...existing, ...patch });
      upsertRecord(owner, 'feedbacks', merged as unknown as { id: string }, { bumpVersion: false });
      res.json({ ok: true, item: merged });
    } catch {
      fail(res, 500, 'INTERNAL_ERROR', '更新反馈失败，请稍后再试。');
    }
  });

  return router;
}