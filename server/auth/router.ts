import fs from 'node:fs';
import path from 'node:path';
import { Router, type Request, type Response } from 'express';
import { dummyVerify, hashPassword, verifyPassword } from './password';
import {
  COOKIE_NAME,
  buildSessionCookie,
  clearSessionCookie,
  parseCookies,
  sessionSecondsFor,
  signToken,
  verifyToken
} from './tokens';
import {
  countOtherActiveDevelopers,
  ensureAuthInitialized,
  findUserByIdSync,
  findUserByUsernameSync,
  isActiveDeveloper,
  isValidDisplayName,
  isValidPassword,
  isValidUsername,
  newUserId,
  normalizeDisplayName,
  normalizeUsername,
  parseDailyQuota,
  readUsersSync,
  toSelfDto,
  toUserDto,
  withUserStoreLock,
  writeUsersSync,
  type UserRecord
} from './userStore';
import { getUsedToday } from './usageStore';
import { requireAuth, requireDeveloper, getAuthUser } from './middleware';
import { getUsersDir } from './paths';
import { purgeAccountData } from '../privacy/deletion';

const TEN_MIN_MS = 10 * 60_000;
const MAX_USER_FAILS = 5;
const MAX_IP_FAILS = 20;

interface UserFailRecord {
  count: number;
  firstAt: number;
  lockedUntil: number;
}

const ADMIN_ERRORS: Record<string, { status: number; message: string }> = {
  NOT_FOUND: { status: 404, message: '找不到这个账号' },
  CANNOT_DISABLE_SELF: { status: 400, message: '不能停用当前登录的账号' },
  CANNOT_CHANGE_OWN_ROLE: { status: 400, message: '不能修改自己的角色' },
  CANNOT_DELETE_SELF: { status: 400, message: '不能删除当前登录的账号' },
  LAST_DEVELOPER: { status: 400, message: '至少保留一个可用的开发者账号' },
  CONFIRM_REQUIRED: { status: 400, message: '请输入要删除的登录账号确认' },
  USERNAME_TAKEN: { status: 409, message: '这个登录账号已经有人用了，换一个吧' },
  INVALID_USERNAME: { status: 400, message: '登录账号需为 3–32 位字母、数字或 _ . @ -' },
  INVALID_DISPLAY_NAME: { status: 400, message: '显示名请填 1–20 个字' },
  INVALID_ROLE: { status: 400, message: '角色只能选教师或开发者' },
  INVALID_PASSWORD: { status: 400, message: '密码需为 6–64 位' },
  INVALID_QUOTA: { status: 400, message: '每日调用上限请填 0–10000 的整数' },
  INVALID_DISABLED: { status: 400, message: '启用状态格式不对' }
};

function sendAdminError(res: Response, code: string): void {
  const info = ADMIN_ERRORS[code] ?? { status: 400, message: '操作没有成功，请检查后重试' };
  res.status(info.status).json({ ok: false, code, message: info.message });
}

/**
 * 每次 createApp() 新建一份路由与登录限次状态，测试互不干扰。
 * 挂载在 /api 下：/auth/* 与 /admin/users*。
 */
export function createAuthRouter(): Router {
  const router = Router();
  const userFails = new Map<string, UserFailRecord>();
  const ipFails = new Map<string, { count: number; windowStart: number }>();
  const changePwdFails = new Map<string, UserFailRecord>();
  const changePwdIpFails = new Map<string, { count: number; windowStart: number }>();

  router.post('/auth/login', async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const username = normalizeUsername(body.username);
    const password = typeof body.password === 'string' ? body.password : '';
    const sharedDevice = body.sharedDevice === true;

    if (!username || !password) {
      res.status(400).json({ ok: false, code: 'BAD_REQUEST', message: '请输入账号和密码' });
      return;
    }

    const now = Date.now();
    const ip = (req.ip || 'unknown').replace(/^::ffff:/, '');

    // 账号锁：10 分钟内失败 5 次 → 锁 10 分钟；锁定期间即使密码正确也返回 423。
    const uf = userFails.get(username);
    if (uf && uf.lockedUntil > now) {
      res.status(423).json({
        ok: false,
        code: 'ACCOUNT_LOCKED',
        message: '密码输错次数太多，请 10 分钟后再试，或联系管理员帮您重置密码'
      });
      return;
    }
    if (uf && uf.lockedUntil > 0 && uf.lockedUntil <= now) {
      userFails.delete(username);
    }

    // IP 限次：同一 IP 10 分钟内失败 20 次。
    const ipf = ipFails.get(ip);
    if (ipf && now - ipf.windowStart <= TEN_MIN_MS && ipf.count >= MAX_IP_FAILS) {
      res.status(429).json({ ok: false, code: 'TOO_MANY_ATTEMPTS', message: '尝试次数太多，请稍后再试' });
      return;
    }

    const record = findUserByUsernameSync(username);
    let passwordOk = false;
    if (record) {
      passwordOk = verifyPassword(password, record.passwordHash, record.salt);
    } else {
      dummyVerify(password);
    }

    if (!record || !passwordOk) {
      const cur = userFails.get(username);
      if (!cur || now - cur.firstAt > TEN_MIN_MS) {
        userFails.set(username, { count: 1, firstAt: now, lockedUntil: 0 });
      } else {
        cur.count += 1;
        if (cur.count >= MAX_USER_FAILS) cur.lockedUntil = now + TEN_MIN_MS;
      }

      const curIp = ipFails.get(ip);
      if (!curIp || now - curIp.windowStart > TEN_MIN_MS) {
        ipFails.set(ip, { count: 1, windowStart: now });
      } else {
        curIp.count += 1;
      }

      res.status(401).json({ ok: false, code: 'INVALID_CREDENTIALS', message: '账号或密码不对' });
      return;
    }

    if (record.disabled || record.deletedAt) {
      res.status(403).json({ ok: false, code: 'ACCOUNT_DISABLED', message: '这个账号已被停用，请联系管理员' });
      return;
    }

    userFails.delete(username);

    // 在锁内重读并写回 lastLoginAt 与 sessionVersion：单账号每次重新登录都会让此前所有设备下线。
    await withUserStoreLock(() => {
      const users = readUsersSync();
      const target = users.find((u) => u.id === record.id);
      if (!target) return;
      target.sessionVersion = (target.sessionVersion ?? 1) + 1;
      target.lastLoginAt = new Date().toISOString();
      writeUsersSync(users);
    });

    const fresh = findUserByIdSync(record.id) ?? record;
    const maxAge = sessionSecondsFor(fresh.role);
    const exp = Math.floor(now / 1000) + maxAge;
    const token = signToken({
      sub: fresh.id,
      role: fresh.role,
      pv: fresh.pwdVersion,
      sv: fresh.sessionVersion,
      exp
    });
    res.setHeader('Set-Cookie', buildSessionCookie(req, token, sharedDevice ? null : maxAge));

    res.json({ ok: true, user: toSelfDto(fresh, getUsedToday(fresh.id)) });
  });

  router.post('/auth/logout', requireAuth, async (req: Request, res: Response) => {
    const auth = getAuthUser(req);
    await withUserStoreLock(() => {
      const users = readUsersSync();
      const target = users.find((u) => u.id === auth.id);
      if (!target) return;
      target.sessionVersion = (target.sessionVersion ?? 1) + 1;
      writeUsersSync(users);
    });
    res.setHeader('Set-Cookie', clearSessionCookie(req));
    res.json({ ok: true });
  });

  router.get('/auth/me', requireAuth, (req: Request, res: Response) => {
    const auth = getAuthUser(req);
    const record = findUserByIdSync(auth.id);
    if (!record) {
      res.status(401).json({ ok: false, code: 'UNAUTHENTICATED', message: '登录已过期，请重新登录' });
      return;
    }
    res.json({ ok: true, user: toSelfDto(record, getUsedToday(record.id)) });
  });

  router.post('/auth/change-password', requireAuth, async (req: Request, res: Response) => {
    const auth = getAuthUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const oldPassword = typeof body.oldPassword === 'string' ? body.oldPassword : '';
    const newPassword = body.newPassword;
    const record = findUserByIdSync(auth.id);
    if (!record || record.disabled || record.deletedAt) {
      res.status(401).json({ ok: false, code: 'UNAUTHENTICATED', message: '登录已过期，请重新登录' });
      return;
    }
    const now = Date.now();
    const ip = (req.ip || 'unknown').replace(/^::ffff:/, '');
    const cpFail = changePwdFails.get(auth.id);
    if (cpFail && cpFail.lockedUntil > now) {
      res.status(423).json({
        ok: false,
        code: 'ACCOUNT_LOCKED',
        message: '原密码输错次数太多，请 10 分钟后再试，或联系管理员帮您重置密码'
      });
      return;
    }
    if (cpFail && cpFail.lockedUntil > 0 && cpFail.lockedUntil <= now) changePwdFails.delete(auth.id);
    const cpIp = changePwdIpFails.get(ip);
    if (cpIp && now - cpIp.windowStart <= TEN_MIN_MS && cpIp.count >= MAX_IP_FAILS) {
      res.status(429).json({ ok: false, code: 'TOO_MANY_ATTEMPTS', message: '尝试次数太多，请稍后再试' });
      return;
    }
    if (!oldPassword || !verifyPassword(oldPassword, record.passwordHash, record.salt)) {
      const cur = changePwdFails.get(auth.id);
      if (!cur || now - cur.firstAt > TEN_MIN_MS) {
        changePwdFails.set(auth.id, { count: 1, firstAt: now, lockedUntil: 0 });
      } else {
        cur.count += 1;
        if (cur.count >= MAX_USER_FAILS) cur.lockedUntil = now + TEN_MIN_MS;
      }
      const curIp = changePwdIpFails.get(ip);
      if (!curIp || now - curIp.windowStart > TEN_MIN_MS) {
        changePwdIpFails.set(ip, { count: 1, windowStart: now });
      } else {
        curIp.count += 1;
      }
      res.status(400).json({ ok: false, code: 'WRONG_PASSWORD', message: '原密码不对' });
      return;
    }
    if (!isValidPassword(newPassword)) {
      res.status(400).json({ ok: false, code: 'WEAK_PASSWORD', message: '新密码至少 6 位' });
      return;
    }
    if (verifyPassword(newPassword, record.passwordHash, record.salt)) {
      res.status(400).json({ ok: false, code: 'WEAK_PASSWORD', message: '新密码不能和原密码一样' });
      return;
    }

    const updated = await withUserStoreLock(() => {
      const users = readUsersSync();
      const target = users.find((u) => u.id === auth.id);
      if (!target) return null;
      const { hash, salt } = hashPassword(newPassword);
      target.passwordHash = hash;
      target.salt = salt;
      target.pwdVersion += 1;
      target.sessionVersion = (target.sessionVersion ?? 1) + 1;
      writeUsersSync(users);
      return { ...target };
    });
    if (!updated) {
      res.status(401).json({ ok: false, code: 'UNAUTHENTICATED', message: '登录已过期，请重新登录' });
      return;
    }
    userFails.delete(updated.username);
    changePwdFails.delete(auth.id);

    // 改密后所有旧设备 Cookie 立即失效；当前设备用新的 pwdVersion + sessionVersion 重签 Cookie。
    const maxAge = sessionSecondsFor(updated.role);
    const exp = Math.floor(Date.now() / 1000) + maxAge;
    const token = signToken({
      sub: updated.id,
      role: updated.role,
      pv: updated.pwdVersion,
      sv: updated.sessionVersion,
      exp
    });
    res.setHeader('Set-Cookie', buildSessionCookie(req, token, maxAge));
    res.json({ ok: true });
  });

  /* ------------------- P0-3 账号级删除（教师/开发者本人，需显式确认） ------------------- */
  router.delete('/account', requireAuth, async (req: Request, res: Response) => {
    const auth = getAuthUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const confirmText = typeof body.confirm === 'string' ? body.confirm.trim() : '';
    const confirmUsername =
      typeof body.confirmUsername === 'string' ? body.confirmUsername.trim().toLowerCase() : '';

    const outcome = await withUserStoreLock(() => {
      const users = readUsersSync();
      const idx = users.findIndex((u) => u.id === auth.id);
      if (idx < 0) return { ok: false as const, error: 'NOT_FOUND' as const };
      const target = users[idx];
      if (confirmText !== 'DELETE' && confirmUsername !== target.username.toLowerCase()) {
        return { ok: false as const, error: 'CONFIRM_REQUIRED' as const };
      }
      if (isActiveDeveloper(target) && countOtherActiveDevelopers(users, target.id) === 0) {
        return { ok: false as const, error: 'LAST_DEVELOPER' as const };
      }
      users.splice(idx, 1);
      writeUsersSync(users);
      return { ok: true as const, username: target.username };
    });

    if (!outcome.ok) {
      res.status(outcome.error === 'CONFIRM_REQUIRED' ? 400 : 409).json({
        ok: false,
        code: outcome.error,
        message:
          outcome.error === 'CONFIRM_REQUIRED'
            ? '删除账号前请输入确认口令 DELETE 或确认自己的账号名。'
            : outcome.error === 'LAST_DEVELOPER'
              ? '不能删除最后一个可用的开发者账号。'
              : '找不到这个账号。'
      });
      return;
    }

    await purgeAccountData(auth.id, { id: auth.id, username: auth.username }, 'self_deleted');
    userFails.delete(outcome.username);
    res.setHeader('Set-Cookie', clearSessionCookie(req));
    res.json({ ok: true, mode: 'hard', deleted: true });
  });

  /* ---------------------------- 开发者后台 ---------------------------- */

  router.get('/admin/users', requireAuth, requireDeveloper, (_req: Request, res: Response) => {
    const users = readUsersSync()
      .slice()
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    res.json({ ok: true, users: users.map((u) => toUserDto(u, getUsedToday(u.id))) });
  });

  router.post('/admin/users', requireAuth, requireDeveloper, async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const username = normalizeUsername(body.username);
    if (!isValidUsername(username)) return sendAdminError(res, 'INVALID_USERNAME');
    const displayName = normalizeDisplayName(body.displayName);
    if (!isValidDisplayName(displayName)) return sendAdminError(res, 'INVALID_DISPLAY_NAME');
    if (body.role !== 'teacher' && body.role !== 'developer') return sendAdminError(res, 'INVALID_ROLE');
    const role = body.role;
    if (!isValidPassword(body.password)) return sendAdminError(res, 'INVALID_PASSWORD');

    let dailyQuota = role === 'teacher' ? 200 : 0;
    if (body.dailyQuota !== undefined && body.dailyQuota !== null) {
      const parsedQuota = parseDailyQuota(body.dailyQuota);
      if (parsedQuota === null) return sendAdminError(res, 'INVALID_QUOTA');
      dailyQuota = parsedQuota;
    }

    const password = body.password;
    const { hash, salt } = hashPassword(password);
    const outcome = await withUserStoreLock(() => {
      const users = readUsersSync();
      if (users.some((u) => u.username === username)) return { ok: false as const, error: 'USERNAME_TAKEN' as const };
      const record: UserRecord = {
        id: newUserId(),
        username,
        displayName,
        role,
        passwordHash: hash,
        salt,
        pwdVersion: 1,
        sessionVersion: 1,
        disabled: false,
        deletedAt: null,
        dailyQuota,
        createdAt: new Date().toISOString(),
        lastLoginAt: null
      };
      users.push(record);
      writeUsersSync(users);
      return { ok: true as const, record: { ...record } };
    });
    if (!outcome.ok) return sendAdminError(res, outcome.error);
    res.status(201).json({ ok: true, user: toUserDto(outcome.record, 0) });
  });

  router.patch('/admin/users/:id', requireAuth, requireDeveloper, async (req: Request, res: Response) => {
    const selfId = getAuthUser(req).id;
    const targetId = String(req.params.id ?? '');
    const body = (req.body ?? {}) as Record<string, unknown>;

    let nextPwd: { hash: string; salt: string } | null = null;
    if (body.password !== undefined) {
      if (!isValidPassword(body.password)) return sendAdminError(res, 'INVALID_PASSWORD');
      nextPwd = hashPassword(body.password);
    }

    const outcome = await withUserStoreLock(() => {
      const users = readUsersSync();
      const target = users.find((u) => u.id === targetId);
      if (!target) return { ok: false as const, error: 'NOT_FOUND' as const };

      const wasActiveDev = isActiveDeveloper(target);

      const nextDisplayName = body.displayName !== undefined ? normalizeDisplayName(body.displayName) : target.displayName;
      if (!isValidDisplayName(nextDisplayName)) return { ok: false as const, error: 'INVALID_DISPLAY_NAME' as const };

      let nextRole = target.role;
      if (body.role !== undefined) {
        if (body.role !== 'teacher' && body.role !== 'developer') return { ok: false as const, error: 'INVALID_ROLE' as const };
        if (target.id === selfId && body.role !== target.role) return { ok: false as const, error: 'CANNOT_CHANGE_OWN_ROLE' as const };
        nextRole = body.role;
      }

      let nextDisabled = target.disabled;
      if (body.disabled !== undefined) {
        if (typeof body.disabled !== 'boolean') return { ok: false as const, error: 'INVALID_DISABLED' as const };
        if (target.id === selfId && body.disabled === true) return { ok: false as const, error: 'CANNOT_DISABLE_SELF' as const };
        nextDisabled = body.disabled;
      }

      let nextQuota = target.dailyQuota;
      if (body.dailyQuota !== undefined) {
        const parsedQuota = parseDailyQuota(body.dailyQuota);
        if (parsedQuota === null) return { ok: false as const, error: 'INVALID_QUOTA' as const };
        nextQuota = parsedQuota;
      }

      const willBeActiveDev = nextRole === 'developer' && !nextDisabled && !target.deletedAt;
      if (wasActiveDev && !willBeActiveDev) {
        if (countOtherActiveDevelopers(users, target.id) === 0) return { ok: false as const, error: 'LAST_DEVELOPER' as const };
      }

      target.displayName = nextDisplayName;
      target.role = nextRole;
      target.disabled = nextDisabled;
      target.dailyQuota = nextQuota;
      if (nextPwd) {
        target.passwordHash = nextPwd.hash;
        target.salt = nextPwd.salt;
        target.pwdVersion += 1;
      }
      if (nextPwd || nextDisabled !== target.disabled || nextRole !== target.role) {
        target.sessionVersion = (target.sessionVersion ?? 1) + 1;
      }
      writeUsersSync(users);
      return { ok: true as const, record: { ...target }, username: target.username, resetPassword: Boolean(nextPwd) };
    });

    if (!outcome.ok) return sendAdminError(res, outcome.error);
    if (outcome.resetPassword) userFails.delete(outcome.username);
    res.json({ ok: true, user: toUserDto(outcome.record, getUsedToday(outcome.record.id)) });
  });

  router.delete('/admin/users/:id', requireAuth, requireDeveloper, async (req: Request, res: Response) => {
    const selfId = getAuthUser(req).id;
    const targetId = String(req.params.id ?? '');
    const body = (req.body ?? {}) as Record<string, unknown>;
    const hard = req.query.hard === '1' || req.query.hard === 'true';

    const outcome = await withUserStoreLock(() => {
      const users = readUsersSync();
      const idx = users.findIndex((u) => u.id === targetId);
      if (idx < 0) return { ok: false as const, error: 'NOT_FOUND' as const };
      const target = users[idx];
      if (target.id === selfId) return { ok: false as const, error: 'CANNOT_DELETE_SELF' as const };

      if (isActiveDeveloper(target) && countOtherActiveDevelopers(users, target.id) === 0) {
        return { ok: false as const, error: 'LAST_DEVELOPER' as const };
      }

      if (hard) {
        const confirm = typeof body.confirmUsername === 'string' ? body.confirmUsername.trim().toLowerCase() : '';
        if (!confirm || confirm !== target.username.toLowerCase()) return { ok: false as const, error: 'CONFIRM_REQUIRED' as const };
        users.splice(idx, 1);
        writeUsersSync(users);
        return { ok: true as const, mode: 'hard' as const, userId: target.id };
      }

      if (!target.deletedAt) {
        target.disabled = true;
        target.deletedAt = new Date().toISOString();
        writeUsersSync(users);
      }
      return { ok: true as const, mode: 'soft' as const };
    });

    if (!outcome.ok) return sendAdminError(res, outcome.error);
    if (outcome.mode === 'hard') {
      fs.rmSync(path.join(getUsersDir(), outcome.userId), { recursive: true, force: true });
      // 账号级彻底删除：清理工作区、任务、导出、个人知识库与相关索引（软删除保留数据，硬删除彻底清理）
      const actor = getAuthUser(req);
      await purgeAccountData(outcome.userId, { id: actor.id, username: actor.username }, 'admin_hard_delete');
      res.json({ ok: true, mode: 'hard' });
      return;
    }
    res.json({ ok: true, mode: 'soft' });
  });

  return router;
}

/** 仅测试与启动自检使用：确保数据目录与初始账号就绪。 */
export function initAuth(): void {
  ensureAuthInitialized();
}

/** 供其他模块复用的辅助：当前请求是否已登录（读 Cookie 验签，不查库）。 */
export function hasSessionCookie(req: Request): boolean {
  const token = parseCookies(req.headers.cookie)[COOKIE_NAME];
  return Boolean(token && verifyToken(token));
}