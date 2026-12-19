import fs from 'node:fs';
import path from 'node:path';
import { getDataDir } from '../../auth/paths';
import { writeFileAtomicSync } from '../../fs/atomicWrite';
import type { AssistantTool } from './shared';
import { needsInput } from './shared';
import { stableStepKey } from './queryArchive';

function safeUserId(userId: string): string {
  return userId.replace(/[^A-Za-z0-9_-]/g, '_');
}

export function exportFilePath(userId: string, exportId: string, ext: string): string {
  if (!/^exp_[0-9a-f]{12}$/.test(exportId)) throw new Error('INVALID_EXPORT_ID');
  if (ext !== 'md' && ext !== 'txt') throw new Error('INVALID_EXT');
  return path.join(getDataDir(), 'exports', safeUserId(userId), `${exportId}.${ext}`);
}

/** exportDoc：把内容导出成可下载的文档（先经教师确认；同一 run+step 重复执行覆盖同一个文件，幂等）。 */
export const exportDoc: AssistantTool = async (args, ctx) => {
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
  const file = exportFilePath(ctx.userId, exportId, format);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = format === 'md' ? `# ${title}\n\n${content}\n` : `${title}\n\n${content}\n`;
  // 保留临时文件 + rename 原子替换；Windows 文件占用时有限重试，避免导出半截文件
  writeFileAtomicSync(file, body, { encoding: 'utf8' });

  const safeName = `${title.replace(/[\\/:*?"<>|]/g, '_')}.${format}`;
  return {
    ok: true,
    data: {
      exportId,
      fileName: safeName,
      format,
      size: Buffer.byteLength(body, 'utf8'),
      downloadUrl: `/api/assistant/exports/${exportId}?format=${format}`,
      message: `文档《${title}》已生成，可以点“下载文档”保存到电脑。`
    }
  };
};