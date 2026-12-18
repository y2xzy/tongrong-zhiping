import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadChatSessions, loadLegacyLLMConfig } from '../web/src/lib/storage';

class MemoryStorage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  key(index: number) {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
}

beforeEach(() => {
  vi.stubGlobal('localStorage', new MemoryStorage());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('旧版本地存储兼容（纯在线改造后）', () => {
  it('读取旧版全局配置时丢弃 mode 字段（仅用于迁移清理，不再参与模型调用）', () => {
    localStorage.setItem(
      'trzp_llm_config_v2',
      JSON.stringify({ apiKey: 'sk-legacy', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', mode: 'legacy-demo' })
    );
    const config = loadLegacyLLMConfig();
    expect(config.apiKey).toBe('sk-legacy');
    expect(config).not.toHaveProperty('mode');
  });

  it('读取旧会话时静默丢弃消息与成果里的 modeUsed/fallbackReason', () => {
    localStorage.setItem(
      'trzp_chat_sessions_v1',
      JSON.stringify([
        {
          id: 'legacy-1',
          title: '旧会话',
          createdAt: 1,
          updatedAt: 1,
          messages: [
            { id: 'm1', role: 'user', content: '帮我改一份小班教案', modeUsed: 'legacy-demo' },
            {
              id: 'm2',
              role: 'assistant',
              content: '旧成果',
              modeUsed: 'legacy-demo',
              artifact: { module: 'lesson-optimizer', lessonTitle: '旧教案', modeUsed: 'legacy-demo', fallbackReason: 'NO_KEY' }
            }
          ],
          activeArtifact: { module: 'lesson-optimizer', lessonTitle: '旧教案', modeUsed: 'legacy-demo', fallbackReason: 'NO_KEY' }
        }
      ])
    );

    const sessions = loadChatSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0].messages[0]).not.toHaveProperty('modeUsed');
    expect(sessions[0].messages[1]).not.toHaveProperty('modeUsed');
    expect(sessions[0].activeArtifact).not.toHaveProperty('fallbackReason');
    expect(JSON.stringify(sessions)).not.toMatch(/modeUsed|fallbackReason/);
  });
});