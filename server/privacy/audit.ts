import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { getDataDir } from '../auth/paths';

/**
 * P0-3 隐私审计：越权访问、导出确认/生成/下载、删除/清空与备份恢复。
 * 只记录账号 ID、资源 ID、动作、结果与数量，不记录聊天原文、儿童化名/真实姓名、Cookie、API Key 或导出正文。
 */

export type PrivacyAuditAction =
  | 'authz_denied'
  | 'export_preview'
  | 'export_confirm'
  | 'export_generate'
  | 'export_download'
  | 'delete_session'
  | 'delete_child'
  | 'delete_class'
  | 'delete_memory'
  | 'clear_memories'
  | 'update_memory'
  | 'confirm_memory'
  | 'resolve_memory_conflict'
  | 'delete_account'
  | 'backup_export'
  | 'backup_restore';

export interface PrivacyAuditEntry {
  id: string;
  at: string;
  action: PrivacyAuditAction;
  actorUserId: string;
  actorUsername?: string;
  ownerUserId?: string;
  resourceType?: string;
  resourceId?: string;
  outcome: 'allowed' | 'denied';
  detail?: Record<string, string | number | boolean>;
}

const MAX_LINES = 5000;

/** 日志/审计/反馈统一脱敏：遮掉 API Key、Bearer、Cookie、会话令牌、手机号/身份证/邮箱与显式“姓名：”字段。 */
export function redactSensitiveText(raw: string): string {
  let text = String(raw ?? '');
  text = text
    .replace(/sk-[A-Za-z0-9_-]{6,}/g, 'sk-****')
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 ****')
    .replace(/\b(Authorization)\s*[:=]\s*[^\s,;]+/gi, '$1=[已脱敏]')
    .replace(/\b(Cookie)\s*[:=]\s*[^\n]+/gi, 'Cookie=[已脱敏]')
    .replace(/trzp_session=[A-Za-z0-9._~+/=-]+/gi, 'trzp_session=[已脱敏]')
    .replace(/(?:api[_-]?key|access[_-]?token|session[_-]?token)\s*[:=]\s*[A-Za-z0-9._~+/=-]{6,}/gi, '[已脱敏：密钥]')
    .replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, '[已脱敏：手机号]')
    .replace(/(?<!\d)\d{17}[\dXx](?!\d)/g, '[已脱敏：身份证号]')
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[已脱敏：邮箱]')
    .replace(/((?:真实)?姓名|名字)\s*[：:]\s*[\u4e00-\u9fa5A-Za-z·]{2,20}/g, '$1：[已脱敏]');
  return text;
}

function auditFilePath(dataDir = getDataDir()): string {
  return path.join(dataDir, 'audit', 'privacy-audit.jsonl');
}

function sanitizeDetail(detail?: Record<string, unknown>): Record<string, string | number | boolean> | undefined {
  if (!detail) return undefined;
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(detail)) {
    if (typeof value === 'number' || typeof value === 'boolean') out[key] = value;
    else if (typeof value === 'string') out[key] = redactSensitiveText(value).slice(0, 200);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function appendPrivacyAudit(
  entry: Omit<PrivacyAuditEntry, 'id' | 'at'> & { at?: string }
): PrivacyAuditEntry {
  const record: PrivacyAuditEntry = {
    id: `pa_${randomBytes(5).toString('hex')}`,
    at: entry.at ?? new Date().toISOString(),
    action: entry.action,
    actorUserId: entry.actorUserId,
    ...(entry.actorUsername ? { actorUsername: redactSensitiveText(entry.actorUsername).slice(0, 80) } : {}),
    ...(entry.ownerUserId ? { ownerUserId: entry.ownerUserId } : {}),
    ...(entry.resourceType ? { resourceType: entry.resourceType } : {}),
    ...(entry.resourceId ? { resourceId: redactSensitiveText(entry.resourceId).slice(0, 120) } : {}),
    outcome: entry.outcome,
    ...(entry.detail ? { detail: sanitizeDetail(entry.detail) } : {})
  };
  try {
    const file = auditFilePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(record)}\n`, 'utf8');
  } catch {
    // 审计写入失败不阻断主流程
  }
  return record;
}

export function listPrivacyAudit(limit = 100, dataDir = getDataDir()): PrivacyAuditEntry[] {
  const file = auditFilePath(dataDir);
  if (!fs.existsSync(file)) return [];
  try {
    const lines = fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    const slice = lines.slice(-Math.max(1, Math.min(limit, MAX_LINES)));
    const out: PrivacyAuditEntry[] = [];
    for (const line of slice) {
      try {
        out.push(JSON.parse(line) as PrivacyAuditEntry);
      } catch {
        // 跳过损坏行
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function resetPrivacyAuditForTests(dataDir = getDataDir()): void {
  try {
    fs.rmSync(auditFilePath(dataDir), { force: true });
  } catch {
    // ignore
  }
}