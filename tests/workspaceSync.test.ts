import { describe, expect, it } from 'vitest';
import { loadWorkspaceWithRetry, WORKSPACE_RETRY_DELAYS_MS } from '../web/src/lib/workspaceSync';
import { mergeCollectionById, normalizeWorkspace, type ServerWorkspace } from '../web/src/lib/workspaceClient';

function ws(version: number): ServerWorkspace {
  return normalizeWorkspace({
    ownerUserId: 'u1',
    version,
    updatedAt: '2026-12-19T00:00:00.000Z',
    sessions: [],
    archives: [],
    savedPlans: [],
    interactionLogs: [],
    feedbacks: [],
    memories: []
  });
}

describe('工作区加载重试（loadWorkspaceWithRetry）', () => {
  it('前两次失败后自动重试成功：间隔 1s / 3s，期间状态为 retrying，不展示空数据', async () => {
    const sleeps: number[] = [];
    const states: string[] = [];
    let calls = 0;
    const result = await loadWorkspaceWithRetry({
      fetchOnce: async () => {
        calls += 1;
        if (calls <= 2) throw new Error('网络抖动');
        return ws(5);
      },
      onState: (s) => states.push(`${s.phase}:${s.attempt}:${s.nextDelayMs ?? ''}`),
      sleep: async (ms) => {
        sleeps.push(ms);
      }
    });
    expect(result.status).toBe('ready');
    if (result.status === 'ready') expect(result.workspace.version).toBe(5);
    expect(calls).toBe(3);
    expect(sleeps).toEqual([1000, 3000]);
    expect(states[0]).toBe('loading:0:');
    expect(states).toContain('retrying:1:1000');
    expect(states).toContain('retrying:2:3000');
    expect(states[states.length - 1]).toBe('ready:2:');
    expect(WORKSPACE_RETRY_DELAYS_MS).toEqual([1000, 3000, 8000]);
  });

  it('重试 3 次仍失败（共 4 次请求）→ unavailable，并保留失败原因；绝不返回空工作区', async () => {
    const sleeps: number[] = [];
    const states: string[] = [];
    const result = await loadWorkspaceWithRetry({
      fetchOnce: async () => {
        throw new Error('服务暂时不可用');
      },
      onState: (s) => states.push(s.phase),
      sleep: async (ms) => {
        sleeps.push(ms);
      }
    });
    expect(result.status).toBe('unavailable');
    if (result.status === 'unavailable') expect(result.message).toBe('服务暂时不可用');
    expect(sleeps).toEqual([1000, 3000, 8000]);
    expect(states.filter((p) => p === 'retrying')).toHaveLength(3);
    expect(states[states.length - 1]).toBe('unavailable');
  });

  it('切换账号/卸载（isCancelled）：停止重试并且不再报告状态', async () => {
    let cancelled = false;
    const states: string[] = [];
    let calls = 0;
    const result = await loadWorkspaceWithRetry({
      fetchOnce: async () => {
        calls += 1;
        throw new Error('fail');
      },
      isCancelled: () => cancelled,
      onState: (s) => states.push(s.phase),
      sleep: async () => {
        cancelled = true;
      }
    });
    expect(result.status).toBe('cancelled');
    expect(calls).toBe(1);
    expect(states).toEqual(['loading', 'retrying']);
  });
});

describe('409 冲突后的按 id 合并（mergeCollectionById）', () => {
  it('服务端已有同 id 记录以服务端为准，本地仅新增的记录保留', () => {
    const server = [
      { id: 's1', title: '另一页面改过的标题', updatedAt: 20 },
      { id: 's2', title: '服务端已有', updatedAt: 10 }
    ];
    const local = [
      { id: 's1', title: '本页旧标题', updatedAt: 15 },
      { id: 's3', title: '本页刚新建', updatedAt: 30 }
    ];
    const { merged, localOnlyCount } = mergeCollectionById(server, local);
    expect(localOnlyCount).toBe(1);
    expect(merged.map((x) => x.id)).toEqual(['s3', 's1', 's2']);
    expect(merged.find((x) => x.id === 's1')?.title).toBe('另一页面改过的标题');
    expect(merged.find((x) => x.id === 's3')?.title).toBe('本页刚新建');
  });

  it('重复 id 去重、缺 id 的脏数据丢弃；没有本地新增时直接沿用服务端', () => {
    const server = [{ id: 'a', v: 1 }, { id: 'a', v: 2 }];
    const local = [{ id: 'a', v: 3 }, { v: 9 } as { id?: string; v: number }];
    const { merged, localOnlyCount } = mergeCollectionById(server, local);
    expect(localOnlyCount).toBe(0);
    expect(merged).toEqual([{ id: 'a', v: 1 }]);
  });

  it('旧版服务端数据没有 version 字段时按 1 处理，不产生 NaN', () => {
    const normalized = normalizeWorkspace({ ownerUserId: 'u', updatedAt: 't' } as Partial<ServerWorkspace>);
    expect(normalized.version).toBe(1);
    expect(normalized.sessions).toEqual([]);
  });
});