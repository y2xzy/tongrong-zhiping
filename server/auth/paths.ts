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

/** 每个账号一份的服务端工作区文件目录（教研记录/成长档案/收藏方案/交互日志等）。 */
export function getWorkspaceDir(): string {
  return path.join(getDataDir(), 'workspace');
}

/** 开发者后台模型配置（仅服务端保存，密钥不返回前端）。 */
export function getModelConfigFile(): string {
  return path.join(getDataDir(), 'model-config.json');
}

/** 开发者后台维护的系统提示词（服务端持久化，所有账号的模型调用都读取这里）。 */
export function getSystemPromptsFile(): string {
  return path.join(getDataDir(), 'system-prompts.json');
}

export function getModelConfigAuditFile(): string {
  return path.join(getDataDir(), 'model-config-audit.json');
}