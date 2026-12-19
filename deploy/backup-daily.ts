// 每日备份脚本：调用现有 createDataBackup（server/storage/backup.ts）。
// 建议在服务停机窗口执行（pm2 stop tongrong-zhiping → 备份 → pm2 start tongrong-zhiping），
// 避免跨文件非事务快照；备份目录必须在数据目录之外，且每次使用新的时间戳子目录。
//
// 用法：
//   npx tsx deploy/backup-daily.ts
// 可选环境变量：
//   TRZP_DATA_DIR   数据目录（默认 server/data，与 server/auth/paths.ts 一致）
//   BACKUP_ROOT     备份根目录（默认项目上一级的 backups/tongrong-zhiping；禁止放在数据目录内部）
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDataBackup } from '../server/storage/backup';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

function timestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

const dataDir = process.env.TRZP_DATA_DIR?.trim() || path.join(projectRoot, 'server', 'data');
const backupRoot = process.env.BACKUP_ROOT?.trim() || path.resolve(projectRoot, '..', 'backups', 'tongrong-zhiping');
const backupDir = path.join(backupRoot, timestamp());

try {
  const manifest = createDataBackup({ dataDir, backupDir });
  console.log(`[备份完成] ${backupDir}，文件数 ${manifest.fileCount}，时间 ${manifest.createdAt}`);
} catch (error) {
  const code = (error as { code?: string } | null)?.code ?? 'BACKUP_FAILED';
  console.error(`[备份失败] 错误码：${code}。原数据未被修改。`);
  process.exitCode = 1;
}