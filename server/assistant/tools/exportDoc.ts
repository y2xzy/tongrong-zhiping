import fs from 'node:fs';
import path from 'node:path';
import { getDataDir } from '../../auth/paths';
import { writeFileAtomicSync } from '../../fs/atomicWrite';
import {
  DATA_POLICY,
  EXPORT_RETENTION_DAYS,
  detectSensitiveFieldsForExport
} from '../../../shared/privacy/dataPolicy';
import { appendPrivacyAudit } from '../../privacy/audit';
import { isTombstoned } from '../../privacy/tombstones';
import type { AssistantTool } from './shared';
import { needsInput } from './shared';
import { stableStepKey } from './queryArchive';
import { normalizeWriteArgs } from '../toolContent';

function safeUserId(userId: string): string {
  return userId.replace(/[^A-Za-z0-9_-]/g, '_');
}

export function exportFilePath(userId: string, exportId: string, ext: string): string {
  if (!/^exp_[0-9a-f]{12}$/.test(exportId)) throw new Error('INVALID_EXPORT_ID');
  if (ext !== 'md' && ext !== 'txt') throw new Error('INVALID_EXT');
  return path.join(getDataDir(), 'exports', safeUserId(userId), `${exportId}.${ext}`);
}

export function exportsDirForUser(userId: string): string {
  return path.join(getDataDir(), 'exports', safeUserId(userId));
}

/** 清理超过保存期限（7 天）的服务端导出文件，返回清理数量。 */
export function purgeExpiredExports(options: { nowMs?: number; dataDir?: string } = {}): number {
  const now = options.nowMs ?? Date.now();
  const root = path.join(options.dataDir ?? getDataDir(), 'exports');
  const cutoff = now - EXPORT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  let removed = 0;
  let userDirs: string[];
  try {
    userDirs = fs.readdirSync(root);
  } catch {
    return 0;
  }
  for (const dirName of userDirs) {
    const dir = path.join(root, dirName);
    let names: string[];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!/^exp_[0-9a-f]{12}\.(md|txt)$/.test(name)) continue;
      const file = path.join(dir, name);
      try {
        const stat = fs.statSync(file);
        if (stat.isFile() && stat.mtimeMs < cutoff) {
          fs.rmSync(file, { force: true });
          removed += 1;
        }
      } catch {
        // ignore
      }
    }
  }
  return removed;
}

/** exportDoc：把内容导出成可下载的文档（先经教师确认；同一 run+step 重复执行覆盖同一个文件，幂等）。 */
export const exportDoc: AssistantTool = async (rawArgs, ctx) => {
  const args = normalizeWriteArgs('exportDoc', rawArgs);
  const title = typeof args.title === 'string' ? args.title.trim().slice(0, 80) : '';
  const content = typeof args.content === 'string' ? args.content.trim().slice(0, 30000) : '';
  const format = args.format === 'txt' ? 'txt' : 'md';

  const missing: string[] = [];
  const labels: string[] = [];
  if (!title) {
    missing.push('title');
    labels.push('文档标题');
  }
  if (content.length < 10) {
    missing.push('content');
    labels.push('要导出的正文');
  }
  if (missing.length > 0) return needsInput(`导出文档还差这些信息：${labels.join('、')}。`, missing);

  const exportId = `exp_${stableStepKey(ctx.userId, ctx.runId, ctx.stepId)}`;
  if (isTombstoned('account', ctx.userId, ctx.userId) || isTombstoned('export', exportId, ctx.userId)) {
    return {
      ok: false,
      error: {
        code: 'EXPORT_BLOCKED',
        message: '这份导出内容已被删除，请重新描述需要导出的内容。',
        retryable: false
      }
    };
  }
  const file = exportFilePath(ctx.userId, exportId, format);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = format === 'md' ? `# ${title}\n\n${content}\n` : `${title}\n\n${content}\n`;
  // 保留临时文件 + rename 原子替换；Windows 文件占用时有限重试，避免导出半截文件
  writeFileAtomicSync(file, body, { encoding: 'utf8' });

  const safeName = `${title.replace(/[\\/:*?"<>|]/g, '_')}.${format}`;
  const sensitiveFields = detectSensitiveFieldsForExport({ title, content });

  const audit = appendPrivacyAudit({
    action: 'export_generate',
    actorUserId: ctx.userId,
    resourceType: 'export',
    resourceId: exportId,
    outcome: 'allowed',
    detail: {
      format,
      size: Buffer.byteLength(body, 'utf8'),
      retentionDays: EXPORT_RETENTION_DAYS,
      sensitiveTypes: sensitiveFields.map((field) => field.type).join(',')
    }
  });

  return {
    ok: true,
    data: {
      exportId,
      fileName: safeName,
      format,
      size: Buffer.byteLength(body, 'utf8'),
      downloadUrl: `/api/assistant/exports/${exportId}?format=${format}`,
      sensitiveFields,
      saveLocation: '服务端临时导出区（仅当前登录账号可下载）',
      retentionDays: EXPORT_RETENTION_DAYS,
      retentionNote: DATA_POLICY.exportFile.retentionNote,
      confirmationResult: '教师已确认，导出文件已生成',
      auditId: audit.id,
      message: `文档《${title}》已生成，可以点“下载文档”保存到电脑。`
    }
  };
};