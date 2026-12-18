import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** 运行时数据目录：测试可通过 TRZP_DATA_DIR 指向临时目录。 */
export function getDataDir(): string {
  const override = process.env.TRZP_DATA_DIR?.trim();
  return override || path.join(__dirname, '..', 'data');
}

export function getUsersFilePath(): string {
  return path.join(getDataDir(), 'users.json');
}

export function getUsageFilePath(): string {
  return path.join(getDataDir(), 'usage.json');
}

export function getUsersDir(): string {
  return path.join(getDataDir(), 'users');
}

export function getRunsDir(): string {
  return path.join(getDataDir(), 'runs');
}