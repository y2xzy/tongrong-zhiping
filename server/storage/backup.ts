import fs from 'node:fs';
import path from 'node:path';
import { getDataDir } from '../auth/paths';
import { INSTANCE_LOCK_FILE, SINGLE_INSTANCE_MODE } from '../singleInstance';

export const BACKUP_MANIFEST_FILE = 'backup-manifest.json';
export const BACKUP_SCHEMA_VERSION = 1;

export type BackupErrorCode =
  | 'BACKUP_SOURCE_MISSING'
  | 'BACKUP_TARGET_EXISTS'
  | 'BACKUP_TARGET_INSIDE_DATA_DIR'
  | 'BACKUP_FAILED'
  | 'RESTORE_BACKUP_INVALID'
  | 'RESTORE_TARGET_NOT_EMPTY'
  | 'RESTORE_FAILED';

export class DataBackupError extends Error {
  readonly code: BackupErrorCode;

  constructor(code: BackupErrorCode, message: string) {
    super(message);
    this.name = 'DataBackupError';
    this.code = code;
  }
}

export interface BackupManifest {
  schemaVersion: 1;
  mode: typeof SINGLE_INSTANCE_MODE;
  createdAt: string;
  fileCount: number;
  excluded: string[];
}

function shouldExcludeFile(name: string): boolean {
  return name === INSTANCE_LOCK_FILE || name === BACKUP_MANIFEST_FILE || name.endsWith('.tmp');
}

function copyTreeFiltered(sourceDir: string, targetDir: string): number {
  let count = 0;
  fs.mkdirSync(targetDir, { recursive: true });
  for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
    const src = path.join(sourceDir, entry.name);
    const dst = path.join(targetDir, entry.name);
    if (entry.isDirectory()) {
      count += copyTreeFiltered(src, dst);
    } else if (entry.isFile()) {
      if (shouldExcludeFile(entry.name)) continue;
      fs.copyFileSync(src, dst);
      count += 1;
    }
    // 忽略符号链接/设备文件，避免备份越界或复制异常文件
  }
  return count;
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

export interface CreateBackupOptions {
  dataDir?: string;
  backupDir: string;
}

export interface RestoreBackupOptions {
  backupDir: string;
  targetDataDir: string;
}

/**
 * 单实例数据目录备份（方案 B）：
 * - 不修改/不删除源数据；只读取复制；
 * - 排除 instance.lock、backup-manifest.json 与 *.tmp 临时文件；
 * - 用 mkdir 原子独占创建目标目录（已存在即拒绝，不覆盖旧备份），文件复制完成后最后写 manifest；
 *   缺少 manifest 的目录会被 restore 判为无效备份，因此中途失败不会生成“看似有效”的备份；
 * - 失败时只清理本次新建的目标目录，不动源数据。
 * - 不使用 Windows 下容易受杀毒/索引占用而 EPERM 的目录 rename；最终一致性由清单文件最后落盘保证。
 * 建议在服务停止时执行，保证跨文件一致性；非事务快照风险见设计文档。
 */
export function createDataBackup(options: CreateBackupOptions): BackupManifest {
  const dataDir = path.resolve(options.dataDir ?? getDataDir());
  const backupDir = path.resolve(options.backupDir);
  if (!fs.existsSync(dataDir)) {
    throw new DataBackupError('BACKUP_SOURCE_MISSING', '数据目录不存在，无法备份。');
  }
  if (isInside(dataDir, backupDir)) {
    throw new DataBackupError('BACKUP_TARGET_INSIDE_DATA_DIR', '备份目录不能放在数据目录内部。');
  }
  if (fs.existsSync(backupDir)) {
    throw new DataBackupError('BACKUP_TARGET_EXISTS', '备份目标已存在，已拒绝覆盖旧备份。');
  }

  let createdTarget = false;
  try {
    fs.mkdirSync(path.dirname(backupDir), { recursive: true });
    try {
      fs.mkdirSync(backupDir);
      createdTarget = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'EEXIST') {
        throw new DataBackupError('BACKUP_TARGET_EXISTS', '备份目标已存在，已拒绝覆盖旧备份。');
      }
      throw error;
    }
    const fileCount = copyTreeFiltered(dataDir, backupDir);
    const manifest: BackupManifest = {
      schemaVersion: BACKUP_SCHEMA_VERSION,
      mode: SINGLE_INSTANCE_MODE,
      createdAt: new Date().toISOString(),
      fileCount,
      excluded: [INSTANCE_LOCK_FILE, BACKUP_MANIFEST_FILE, '*.tmp']
    };
    // 清单最后写入：有 manifest 才代表目录已完整复制
    fs.writeFileSync(path.join(backupDir, BACKUP_MANIFEST_FILE), JSON.stringify(manifest, null, 2), 'utf-8');
    return manifest;
  } catch (error) {
    if (createdTarget) {
      try {
        fs.rmSync(backupDir, { recursive: true, force: true });
      } catch {
        // 清理本次失败创建的备份目录失败不影响错误返回
      }
    }
    if (error instanceof DataBackupError) throw error;
    throw new DataBackupError('BACKUP_FAILED', '备份失败，原数据未被修改。');
  }
}

function readManifest(backupDir: string): BackupManifest {
  const manifestPath = path.join(backupDir, BACKUP_MANIFEST_FILE);
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as Partial<BackupManifest> | null;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.schemaVersion !== BACKUP_SCHEMA_VERSION ||
      parsed.mode !== SINGLE_INSTANCE_MODE ||
      typeof parsed.createdAt !== 'string' ||
      typeof parsed.fileCount !== 'number'
    ) {
      throw new Error('invalid manifest');
    }
    return parsed as BackupManifest;
  } catch {
    throw new DataBackupError('RESTORE_BACKUP_INVALID', '备份目录缺少有效的备份清单，已拒绝恢复。');
  }
}

/**
 * 将备份恢复到空/不存在的目标目录：
 * - 目标目录非空时拒绝（不删除现有用户数据；请先把旧目录改名保留为回滚副本）；
 * - 不复制 instance.lock，避免把旧实例锁带入恢复后的服务；
 * - 文件数必须与备份清单一致；失败时只清理本次恢复写入的目标目录（恢复前已确认为空）；
 * - 恢复后返回清单，调用方应核对文件数与任务/事件/确认状态。
 */
export function restoreDataBackup(options: RestoreBackupOptions): BackupManifest {
  const backupDir = path.resolve(options.backupDir);
  const targetDataDir = path.resolve(options.targetDataDir);
  const manifest = readManifest(backupDir);

  if (fs.existsSync(targetDataDir)) {
    const entries = fs.readdirSync(targetDataDir);
    if (entries.length > 0) {
      throw new DataBackupError('RESTORE_TARGET_NOT_EMPTY', '目标数据目录非空，已拒绝覆盖；请先保留原目录为回滚副本。');
    }
  }

  try {
    const copied = copyTreeFiltered(backupDir, targetDataDir);
    if (copied !== manifest.fileCount) {
      throw new DataBackupError('RESTORE_FAILED', '恢复文件数与备份清单不一致，请检查备份完整性。');
    }
    return manifest;
  } catch (error) {
    try {
      // 恢复前已确认目标为空或不存在；失败时清理本次写入，避免留下半恢复目录被误用
      fs.rmSync(targetDataDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup
    }
    if (error instanceof DataBackupError) throw error;
    throw new DataBackupError('RESTORE_FAILED', '恢复失败，目标目录未被完整写入。');
  }
}