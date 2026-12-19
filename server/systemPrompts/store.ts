import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_SYSTEM_PROMPTS } from '../../shared/agent/prompts';
import type { CustomPromptMap } from '../../shared/types';
import { getDataDir, getSystemPromptsFile } from '../auth/paths';
import { writeFileAtomicSync } from '../fs/atomicWrite';

export const SYSTEM_PROMPT_KEYS: Array<keyof CustomPromptMap> = [
  'lesson-optimizer',
  'observation-tracker',
  'toy-3d-studio'
];

const MIN_PROMPT_LEN = 50;
const MAX_PROMPT_LEN = 12000;

export interface StoredSystemPrompts {
  version: number;
  updatedAt: string;
  updatedBy: { id: string; username: string; displayName: string } | null;
  prompts: CustomPromptMap;
}

export class SystemPromptValidationError extends Error {
  field: string;
  constructor(field: string, message: string) {
    super(message);
    this.name = 'SystemPromptValidationError';
    this.field = field;
  }
}

let state: StoredSystemPrompts | null = null;
let loadedDataDir: string | null = null;

export function resetSystemPromptsForTests(): void {
  state = null;
  loadedDataDir = null;
}

function defaults(): StoredSystemPrompts {
  return {
    version: 0,
    updatedAt: '',
    updatedBy: null,
    prompts: { ...DEFAULT_SYSTEM_PROMPTS }
  };
}

function loadState(): StoredSystemPrompts {
  const dir = getDataDir();
  if (state && loadedDataDir === dir) return state;
  loadedDataDir = dir;
  const base = defaults();
  try {
    const file = getSystemPromptsFile();
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<StoredSystemPrompts>;
      const storedPrompts = raw.prompts && typeof raw.prompts === 'object' ? raw.prompts : {};
      const prompts: CustomPromptMap = { ...DEFAULT_SYSTEM_PROMPTS };
      for (const key of SYSTEM_PROMPT_KEYS) {
        const value = (storedPrompts as Record<string, unknown>)[key];
        if (typeof value === 'string' && value.trim().length >= MIN_PROMPT_LEN) {
          prompts[key] = value;
        }
      }
      state = {
        version: typeof raw.version === 'number' && raw.version >= 0 ? raw.version : 0,
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
        updatedBy: raw.updatedBy && typeof raw.updatedBy === 'object' ? raw.updatedBy : null,
        prompts
      };
      return state;
    }
  } catch {
    // 文件损坏时回退内置默认提示词，不阻断服务
  }
  state = base;
  return state;
}

/** 校验单条/整组提示词；返回清洗后的完整提示词表。 */
export function validatePromptsInput(input: unknown): CustomPromptMap {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : null;
  if (!raw) {
    throw new SystemPromptValidationError('prompts', '提示词内容格式不正确。');
  }
  const current = loadState().prompts;
  const next: CustomPromptMap = { ...current };
  for (const key of Object.keys(raw)) {
    if (!(SYSTEM_PROMPT_KEYS as string[]).includes(key)) {
      throw new SystemPromptValidationError(key, `不支持的提示词模块：${key}`);
    }
  }
  for (const key of SYSTEM_PROMPT_KEYS) {
    if (!(key in raw)) continue;
    const value = raw[key];
    if (typeof value !== 'string') {
      throw new SystemPromptValidationError(key, '提示词必须是文本。');
    }
    const trimmed = value.trim();
    if (trimmed.length < MIN_PROMPT_LEN || trimmed.length > MAX_PROMPT_LEN) {
      throw new SystemPromptValidationError(key, `提示词长度需要在 ${MIN_PROMPT_LEN}–${MAX_PROMPT_LEN} 字之间。`);
    }
    if (/海南/.test(trimmed)) {
      throw new SystemPromptValidationError(key, '提示词请使用“乡村普惠幼儿园”等通用表述，不要限定为具体省份或地区。');
    }
    next[key] = trimmed;
  }
  return next;
}

export function getPublicSystemPrompts(): StoredSystemPrompts {
  const s = loadState();
  return { ...s, prompts: { ...s.prompts } };
}

/** 模型调用/提示词测试统一读取服务端生效提示词（教师无法篡改）。 */
export function getEffectiveSystemPrompts(): CustomPromptMap {
  return { ...loadState().prompts };
}

export function saveSystemPrompts(
  input: unknown,
  actor: { id: string; username: string; displayName: string }
): StoredSystemPrompts {
  const current = loadState();
  const nextPrompts = validatePromptsInput(input);
  const changed = SYSTEM_PROMPT_KEYS.some((key) => nextPrompts[key] !== current.prompts[key]);
  if (!changed) return getPublicSystemPrompts();
  const next: StoredSystemPrompts = {
    version: current.version + 1,
    updatedAt: new Date().toISOString(),
    updatedBy: { id: actor.id, username: actor.username, displayName: actor.displayName },
    prompts: nextPrompts
  };
  const file = getSystemPromptsFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // 原子写入（0600 权限 + Windows 瞬时占用重试）；失败达到上限抛出明确错误，不更新内存状态
  writeFileAtomicSync(file, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
  state = next;
  return getPublicSystemPrompts();
}