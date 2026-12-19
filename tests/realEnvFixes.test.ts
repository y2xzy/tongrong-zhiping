import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { completionPayload, mockModelReply, observationModelJson } from './helpers/mockModel';
import { normalizeWriteArgs, toTeacherReadableText } from '../server/assistant/toolContent';
import { precheckConfirmTool, resolveRefs } from '../server/assistant/executor';
import { extractSceneChildAlias } from '../shared/childAlias';
import { detectIntent, inferChildAlias, runChatTurn } from '../shared/agent/chatEngine';
import { WorkspaceSaveQueue, workspaceSaveRetryDelay, type WorkspaceSaveSyncState } from '../web/src/lib/workspaceSync';
import { WorkspaceApiError } from '../web/src/lib/workspaceClient';
import { mergeChatResponseIntoSession } from '../web/src/lib/chatSessionPolicy';
import {
  assistantPlanIdempotencyKey,
  clearOfflineCompensationForSessions,
  mergeOfflineCompensationIntoSessions,
  offlineCompensationStorageKey,
  readOfflineCompensation,
  syncOfflineCompensation
} from '../web/src/lib/offlineCompensation';
import { findUnfinishedAssistantTask } from '../web/src/lib/assistantRestore';
import type { ChatMessage, ChatSession, ChatTurnResponse, ObservationOutput } from '../shared/types';
import type { AssistantRun } from '../shared/assistant/types';

const llmConfig = {
  baseUrl: 'https://model.test/v1',
  model: 'test-model',
  apiKey: 'test-key',
  temperature: 0.3,
  printerBedMm: 200
};

afterEach(() => vi.unstubAllGlobals());

const observationArtifact = {
  module: 'observation-tracker',
  childAlias: '陈晨',
  ageGroup: '4-5',
  playZone: '入园问好',
  sceneCategory: 'daily',
  objectiveFacts: ['【情绪表达】入园时拉着奶奶衣角哭了约 3 分钟', '【语言沟通】老师蹲下问好时点头回应'],
  childStrengths: ['愿意用点头回应老师'],
  supportTier: 2,
  tierLabel: '二级支持 · 班级内嵌支持',
  iepPlan: {
    arrivalTransition: '入园时老师先蹲下平视问好，允许陈晨先抱一会儿小书包再进班。',
    groupActivity: '集体活动坐在靠近老师的位置。',
    zonePlay: '区域活动先选熟悉的建构区。',
    peerSupport: '请一名温和的同伴带陈晨一起放书包。',
    dailyCare: '过渡环节提前预告。'
  },
  parentScript: '陈晨妈妈您好，陈晨今天入园哭了一会儿，老师陪着很快就平静了。',
  grandparentScript: '陈晨奶奶您好，陈晨今天入园有点舍不得您，老师一直陪着，下午您可以早点来接他。',
  referralNotice: '',
  ragCitations: [],
  ethicsLog: []
} as unknown as ObservationOutput;

describe('D1 跨步骤对象参数归一化（观察成果存入成长档案不再误判缺信息）', () => {
  it('saveArchive 收到观察 artifact 对象时转成教师可读文本，预检通过且不出现 [object Object]', () => {
    const normalized = normalizeWriteArgs('saveArchive', { summary: observationArtifact });
    expect(typeof normalized.summary).toBe('string');
    expect(String(normalized.summary)).toContain('入园时拉着奶奶衣角哭了约 3 分钟');
    expect(String(normalized.summary)).toContain('陈晨奶奶您好');
    expect(String(normalized.summary)).not.toContain('[object Object]');
    expect(normalized.childAlias).toBe('陈晨');
    expect(normalized.ageGroup).toBe('4-5');
    expect(normalized.playZone).toBe('入园问好');

    expect(precheckConfirmTool('saveArchive', { summary: observationArtifact })).toBeNull();
    expect(precheckConfirmTool('saveArchive', { summary: '' })).not.toBeNull();
  });

  it('resolveRefs 解析 s1.artifact 为对象后可直接通过预检；嵌套 artifact.summary 也能转文本', () => {
    const run = {
      id: 'run_test',
      steps: [{ stepId: 's1', status: 'completed', artifact: observationArtifact }]
    } as unknown as AssistantRun;
    const resolved = resolveRefs({ summary: { $ref: 's1.artifact' } }, run) as { summary: unknown };
    expect(typeof resolved.summary).toBe('object');
    expect(precheckConfirmTool('saveArchive', { summary: resolved.summary })).toBeNull();

    const nested = resolveRefs({ summary: { $ref: 's1.artifact.grandparentScript' } }, run) as { summary: unknown };
    expect(nested.summary).toBe(observationArtifact.grandparentScript);
  });

  it('savePlan / exportDoc 收到对象摘要时生成可用标题和正文', () => {
    const plan = normalizeWriteArgs('savePlan', { summary: observationArtifact });
    expect(plan.title).toBe('陈晨');
    expect(plan.category).toBe('daily');
    expect(precheckConfirmTool('savePlan', { summary: observationArtifact })).toBeNull();

    const doc = normalizeWriteArgs('exportDoc', { content: observationArtifact });
    expect(doc.title).toBe('陈晨观察记录');
    expect(String(doc.content)).toContain('支持等级');
    expect(precheckConfirmTool('exportDoc', { content: observationArtifact })).toBeNull();
  });

  it('toTeacherReadableText 兼容 JSON 字符串和数组，不吞掉教师需要看的事实', () => {
    expect(toTeacherReadableText(JSON.stringify(observationArtifact))).toContain('入园时拉着奶奶衣角');
    expect(toTeacherReadableText(['第一条观察事实', '第二条观察事实'])).toBe('第一条观察事实\n第二条观察事实');
    expect(toTeacherReadableText({ note: '普通对象摘要' })).toContain('普通对象摘要');
  });
});

describe('D2 离线保存重试队列（不把本地保存误报成已同步）', () => {
  function makeHarness(putImpl: (collection: string, items: unknown[], version: number) => Promise<{ version: number }>) {
    let version = 1;
    const states: Array<{ state: WorkspaceSaveSyncState; pending: number; delay?: number }> = [];
    const scheduled: Array<{ fn: () => void; ms: number; cancelled: boolean }> = [];
    let blocked = false;
    const put = vi.fn(putImpl);
    const onConflict = vi.fn(async () => undefined);
    const queue = new WorkspaceSaveQueue({
      getVersion: () => version,
      setVersion: (v) => {
        version = v;
      },
      put,
      onState: (state, detail) => states.push({ state, pending: detail.pendingCount, delay: detail.retryDelayMs }),
      onConflict,
      isReady: () => true,
      isBlocked: () => blocked,
      schedule: (fn, ms) => {
        const entry = { fn, ms, cancelled: false };
        scheduled.push(entry);
        return () => {
          entry.cancelled = true;
        };
      }
    });
    return {
      queue,
      put,
      onConflict,
      states,
      scheduled,
      getVersion: () => version,
      setVersion: (v: number) => {
        version = v;
      },
      setBlocked: (v: boolean) => {
        blocked = v;
      }
    };
  }

  const flush = async () => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  };

  it('联网失败时保留待保存数据并进入 offline，自动重试成功后回到 synced 才提升版本', async () => {
    let fail = true;
    const h = makeHarness(async () => {
      if (fail) throw new WorkspaceApiError('网络连接失败，请检查网络后重试', 0, 'NETWORK');
      return { version: 7 };
    });
    await h.queue.enqueue('sessions', [{ id: 's1' }]);
    expect(h.put).toHaveBeenCalledTimes(1);
    expect(h.queue.pendingCount()).toBe(1);
    expect(h.states.at(-1)?.state).toBe('offline');
    expect(h.states.some((x) => x.state === 'synced')).toBe(false);
    expect(h.scheduled).toHaveLength(1);
    expect(h.scheduled[0].ms).toBe(1000);
    expect(h.getVersion()).toBe(1);

    fail = false;
    h.scheduled[0].fn();
    await flush();
    expect(h.put).toHaveBeenCalledTimes(2);
    expect(h.queue.pendingCount()).toBe(0);
    expect(h.states.at(-1)?.state).toBe('synced');
    expect(h.getVersion()).toBe(7);
  });

  it('连续失败按 1s/2s/4s/8s/15s 退避，不丢失最新一次本地改动', async () => {
    const h = makeHarness(async () => {
      throw new WorkspaceApiError('网络连接失败', 0, 'NETWORK');
    });
    await h.queue.enqueue('sessions', [{ id: 'v1' }]);
    expect(h.scheduled.at(-1)?.ms).toBe(1000);
    await h.queue.enqueue('sessions', [{ id: 'v2' }]);
    expect(h.scheduled.at(-1)?.ms).toBe(2000);
    h.scheduled.at(-1)!.fn();
    await flush();
    expect(h.scheduled.at(-1)?.ms).toBe(4000);
    h.scheduled.at(-1)!.fn();
    await flush();
    expect(h.scheduled.at(-1)?.ms).toBe(8000);
    h.scheduled.at(-1)!.fn();
    await flush();
    expect(h.scheduled.at(-1)?.ms).toBe(15000);
    expect(h.queue.pendingCount()).toBe(1);
    expect(h.put.mock.calls.at(-1)?.[1]).toEqual([{ id: 'v2' }]);
    expect(workspaceSaveRetryDelay(99)).toBe(15000);
  });

  it('409 冲突交给合并流程，合并后以新版本重试并最终 synced；失败时不丢待保存数据', async () => {
    const h = makeHarness(async (_c, items, version) => {
      if (version === 1) throw new WorkspaceApiError('版本冲突', 409, 'WORKSPACE_CONFLICT');
      return { version: 3 };
    });
    h.onConflict.mockImplementation(async () => {
      // 模拟合并流程拉取服务端最新版本并把合并后的集合重新入队
      h.setVersion(2);
      void h.queue.enqueue('sessions', [{ id: 'merged' }]);
    });
    await h.queue.enqueue('sessions', [{ id: 'local' }]);
    await flush();
    expect(h.onConflict).toHaveBeenCalledTimes(1);
    expect(h.put).toHaveBeenCalledTimes(2);
    expect(h.put.mock.calls[1]?.[1]).toEqual([{ id: 'merged' }]);
    expect(h.put.mock.calls[1]?.[2]).toBe(2);
    expect(h.states.at(-1)?.state).toBe('synced');
    expect(h.queue.pendingCount()).toBe(0);
    expect(h.getVersion()).toBe(3);
  });

  it('服务端 5xx 保留 pending 并进入 error，不伪装成功', async () => {
    const h = makeHarness(async () => {
      throw new WorkspaceApiError('服务器暂时不可用', 500, 'HTTP_500');
    });
    await h.queue.enqueue('archives', [{ id: 'a1' }]);
    expect(h.states.at(-1)?.state).toBe('error');
    expect(h.queue.pendingCount()).toBe(1);
    expect(h.states.some((x) => x.state === 'synced')).toBe(false);
  });
});

describe('D2 断网刷新离线补偿队列（localStorage、按账号+sessionId隔离、assistant-plan:<runId>）', () => {
  function makeStorage() {
    const map = new Map<string, string>();
    return {
      map,
      getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
      setItem: (key: string, value: string) => {
        map.set(key, value);
      },
      removeItem: (key: string) => {
        map.delete(key);
      }
    };
  }

  const planSession = (overrides: Partial<ChatSession> = {}): ChatSession =>
    ({
      id: 'sess-plan-1',
      title: '入园观察任务',
      kind: 'assistant',
      category: 'play',
      createdAt: 100,
      updatedAt: 200,
      classContext: { classKey: 'c1', classLabel: '中班', ageGroup: '4-5', confirmedAt: 100 },
      messages: [
        { id: 'u-1', role: 'user', content: '观察陈晨并存入成长档案', createdAt: 101 },
        {
          id: 'a-plan-1',
          role: 'assistant',
          content: '最终摘要：已完成观察分析',
          createdAt: 102,
          assistant: { runId: 'run_abc', status: 'completed', replyText: '最终摘要：已完成观察分析' }
        }
      ],
      ...overrides
    }) as unknown as ChatSession;

  it('按账号和 sessionId 隔离存储，幂等键固定为 assistant-plan:<runId>', () => {
    const storage = makeStorage();
    const s1 = planSession();
    const noPlanSession = { ...planSession({ id: 'sess-plain' }), messages: [{ id: 'u2', role: 'user', content: '普通聊天', createdAt: 1 }] } as unknown as ChatSession;
    syncOfflineCompensation('user-a', [s1, noPlanSession], storage);
    const s1ForB = planSession({ id: 'sess-plan-1', title: '账号B会话' });
    syncOfflineCompensation('user-b', [s1ForB], storage);

    const a = readOfflineCompensation('user-a', storage);
    const b = readOfflineCompensation('user-b', storage);
    expect(a).toHaveLength(1);
    expect(a[0].sessionId).toBe('sess-plan-1');
    expect(a[0].session.title).toBe('入园观察任务');
    expect(a[0].idempotencyKeys).toEqual(['assistant-plan:run_abc']);
    expect(a[0].session.messages).toHaveLength(2);
    expect(b).toHaveLength(1);
    expect(b[0].session.title).toBe('账号B会话');
    expect(storage.map.has(offlineCompensationStorageKey('user-a'))).toBe(true);
    expect(storage.map.has(offlineCompensationStorageKey('user-b'))).toBe(true);
    expect(assistantPlanIdempotencyKey('run_abc')).toBe('assistant-plan:run_abc');
  });

  it('刷新后与服务端会话按消息 id/runId 去重合并，计划消息只保留一条且恢复最终摘要', () => {
    const storage = makeStorage();
    syncOfflineCompensation('user-a', [planSession()], storage);
    const serverSession = {
      id: 'sess-plan-1',
      title: '旧标题',
      kind: 'assistant',
      updatedAt: 150,
      messages: [
        { id: 'u-1', role: 'user', content: '观察陈晨并存入成长档案', createdAt: 101 },
        {
          id: 'a-plan-1',
          role: 'assistant',
          content: '',
          createdAt: 102,
          assistant: { runId: 'run_abc', status: 'running' }
        }
      ]
    } as unknown as ChatSession;
    const otherServerSession = { id: 'sess-other', title: '其他会话', messages: [], createdAt: 1, updatedAt: 1 } as unknown as ChatSession;

    const merged = mergeOfflineCompensationIntoSessions('user-a', [serverSession, otherServerSession], storage);
    expect(merged.restoredCount).toBe(1);
    expect(merged.idempotencyKeys).toEqual(['assistant-plan:run_abc']);
    expect(merged.sessions).toHaveLength(2);
    const session = merged.sessions.find((s) => s.id === 'sess-plan-1')!;
    const planMessages = session.messages.filter((m) => m.assistant?.runId === 'run_abc');
    expect(planMessages).toHaveLength(1);
    expect(planMessages[0].assistant?.status).toBe('completed');
    expect(planMessages[0].content).toContain('已完成观察分析');
    expect(session.messages.filter((m) => m.id === 'u-1')).toHaveLength(1);
    expect(merged.sessions.find((s) => s.id === 'sess-other')?.title).toBe('其他会话');
    // 再合并一次不会重复追加
    const again = mergeOfflineCompensationIntoSessions('user-a', merged.sessions, storage);
    expect(again.sessions.find((s) => s.id === 'sess-plan-1')!.messages).toHaveLength(2);
  });

  it('服务端保存成功后清除补偿；保存的是旧快照时不清除更新的补偿', () => {
    const storage = makeStorage();
    syncOfflineCompensation('user-a', [planSession({ updatedAt: 200 })], storage);
    clearOfflineCompensationForSessions('user-a', [{ id: 'sess-plan-1', updatedAt: 150 }], storage);
    expect(readOfflineCompensation('user-a', storage)).toHaveLength(1);
    clearOfflineCompensationForSessions('user-a', [{ id: 'sess-plan-1', updatedAt: 200 }], storage);
    expect(readOfflineCompensation('user-a', storage)).toHaveLength(0);
    expect(storage.map.has(offlineCompensationStorageKey('user-a'))).toBe(false);
  });

  it('保存队列成功回调 onSaved 在 PUT 成功后触发，失败时不触发', async () => {
    const savedCalls: Array<{ collection: string; count: number }> = [];
    let attempts = 0;
    let version = 1;
    let queue!: WorkspaceSaveQueue;
    queue = new WorkspaceSaveQueue({
      getVersion: () => version,
      setVersion: (v) => {
        version = v;
      },
      put: async () => {
        attempts += 1;
        if (attempts === 1) throw new WorkspaceApiError('网络连接失败', 0, 'NETWORK');
        return { version: 2 };
      },
      onState: () => undefined,
      onSaved: (collection, items) => savedCalls.push({ collection, count: items.length }),
      isReady: () => true,
      isBlocked: () => false,
      schedule: () => () => undefined
    });
    await queue.enqueue('sessions', [{ id: 'sess-plan-1', updatedAt: 200 }]);
    expect(savedCalls).toHaveLength(0);
    await queue.retryNow();
    expect(savedCalls).toEqual([{ collection: 'sessions', count: 1 }]);
  });
});

describe('D5 “场景：幼儿化名”识别与话术称呼', () => {
  it('extractSceneChildAlias / inferChildAlias / detectIntent 识别入园问好：陈晨，不当作问候', () => {
    expect(extractSceneChildAlias('入园问好：陈晨')).toBe('陈晨');
    expect(extractSceneChildAlias('入园问好：老师')).toBe('');
    expect(inferChildAlias('入园问好：陈晨')).toBe('陈晨');
    const action = detectIntent('入园问好：陈晨', 'auto');
    expect(action).toEqual({ kind: 'run-fresh', module: 'observation-tracker' });
  });

  it('首句“入园问好：陈晨”进入观察记录，称呼陈晨而不是“陈晨老师好”', async () => {
    mockModelReply(
      observationModelJson({
        childAlias: '陈晨',
        parentScript: '陈晨妈妈您好，陈晨今天入园有点舍不得您。',
        grandparentScript: '陈晨奶奶您好，陈晨今天入园哭了一小会儿，老师陪着他很快就好了。'
      })
    );
    const res = await runChatTurn(
      { message: '入园问好：陈晨\n家长很焦虑，安抚家长的话怎么说？', history: [], ageGroupHint: '4-5' },
      { llmConfig }
    );
    expect(res.resolvedModule).toBe('observation-tracker');
    expect(res.artifact?.module).toBe('observation-tracker');
    expect((res.artifact as ObservationOutput).childAlias).toBe('陈晨');
    expect(res.replyText).not.toContain('陈晨老师');
    expect(res.replyText).toContain('可以这样对陈晨说');
  });

  it('已有观察成果的安抚追问从会话化名/历史提取陈晨，注入提示词并替换“该幼儿”', async () => {
    let capturedBody = '';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: { body?: string }) => {
        capturedBody = String(init?.body ?? '');
        return completionPayload('该幼儿今天入园哭了一会儿，陈晨奶奶您好，可以先抱抱他再慢慢说。');
      })
    );
    const res = await runChatTurn(
      {
        message: '家长很焦虑，怎么安抚？',
        preferredIntent: 'auto',
        history: [
          { role: 'user', content: '入园问好：陈晨' },
          { role: 'assistant', content: '已记录陈晨入园时的表现。' }
        ],
        activeArtifact: observationArtifact
      },
      { llmConfig }
    );
    expect(capturedBody).toContain('【孩子化名】陈晨');
    expect(res.replyText).toContain('陈晨奶奶您好');
    expect(res.replyText).not.toContain('该幼儿');
  });
});

describe('D4 玩教具规格表“制作难度”两行短语防孤字断行', () => {
  it('制作难度按“ · ”拆成两个不换行短语，单元格允许正常收缩', () => {
    const source = readFileSync(resolve(process.cwd(), 'web/src/components/canvas/Toy3DCanvas.tsx'), 'utf8');
    expect(source).toContain("workshopMeta.difficulty.split(' · ')");
    expect(source).toContain('whitespace-nowrap');
    expect(source).toContain('min-w-0');
  });
});

describe('D3 已有会话追问保留原标题与原画布，新成果不自动覆盖', () => {
  const baseSession = {
    id: 'sess-1',
    title: '入园问好观察',
    category: 'play',
    createdAt: 1,
    updatedAt: 1,
    messages: [
      { id: 'u1', role: 'user', content: '看看陈晨入园表现', createdAt: 1 },
      { id: 'a1', role: 'assistant', content: '已有回复', createdAt: 2 }
    ],
    activeMessageId: 'a1',
    activeArtifact: observationArtifact
  } as unknown as ChatSession;

  const newArtifact = {
    ...observationArtifact,
    childAlias: '陈晨',
    objectiveFacts: ['【新观察】今天入园主动和老师招手']
  } as unknown as ObservationOutput;

  const response = {
    replyText: '已补充一条新观察。',
    resolvedModule: 'observation-tracker',
    stages: [],
    followUps: [],
    suggestedTitle: '游戏活动：该幼儿',
    suggestedCategory: 'daily',
    artifact: newArtifact
  } as unknown as ChatTurnResponse;

  const newMsg = {
    id: 'a2',
    role: 'assistant',
    content: '已补充一条新观察。',
    createdAt: 3,
    artifact: newArtifact
  } as ChatMessage;

  it('原会话标题、原画布、原 activeMessageId 保留，历史消息追加，新成果可后续单独打开', () => {
    const result = mergeChatResponseIntoSession(baseSession, response, newMsg, 3);
    expect(result.shouldActivateArtifact).toBe(false);
    expect(result.hadAssistantReply).toBe(true);
    expect(result.session.title).toBe('入园问好观察');
    expect(result.session.category).toBe('play');
    expect(result.session.activeArtifact).toBe(observationArtifact);
    expect(result.session.activeMessageId).toBe('a1');
    expect(result.session.messages.map((m) => m.id)).toEqual(['u1', 'a1', 'a2']);
    expect(result.session.messages.at(-1)?.artifact).toBe(newArtifact);
    expect(result.session.childAlias).toBe('陈晨');
  });

  it('原会话 activeArtifact 为空也不自动挂载新成果，只追加消息', () => {
    const emptyCanvasSession = { ...baseSession, activeArtifact: undefined, activeMessageId: undefined, title: '入园问好观察' };
    const result = mergeChatResponseIntoSession(emptyCanvasSession, response, newMsg, 3);
    expect(result.shouldActivateArtifact).toBe(false);
    expect(result.session.activeArtifact).toBeUndefined();
    expect(result.session.activeMessageId).toBeUndefined();
    expect(result.session.title).toBe('入园问好观察');
    expect(result.session.messages).toHaveLength(3);
  });

  it('新对话首条回复才更新标题并自动挂载画布', () => {
    const fresh = {
      id: 'sess-new',
      title: '新对话',
      category: 'play',
      createdAt: 1,
      updatedAt: 1,
      messages: [{ id: 'u1', role: 'user', content: '看看陈晨入园表现', createdAt: 1 }]
    } as unknown as ChatSession;
    const result = mergeChatResponseIntoSession(fresh, response, newMsg, 3);
    expect(result.shouldActivateArtifact).toBe(true);
    expect(result.session.title).toBe('游戏活动：该幼儿');
    expect(result.session.activeArtifact).toBe(newArtifact);
    expect(result.session.activeMessageId).toBe('a2');
  });
});

describe('D7 刷新后未完成助手任务自动恢复视图', () => {
  const sessionWithRun = (id: string, kind: 'assistant' | 'chat', runId: string, status: string, createdAt: number) =>
    ({
      id,
      kind,
      title: id,
      createdAt,
      updatedAt: createdAt,
      messages: [
        { id: `${id}-u`, role: 'user', content: '请帮我做观察记录', createdAt },
        { id: `${id}-a`, role: 'assistant', content: '有一项操作需要您先确认', createdAt, assistant: { runId, status } }
      ]
    }) as unknown as ChatSession;

  it('存在未完成的助手会话任务时优先回到融合教研助手视图（即使普通会话有更新的未完成任务）', () => {
    const sessions = [
      sessionWithRun('assistant-1', 'assistant', 'run_assistant_wait', 'awaiting_confirmation', 100),
      sessionWithRun('chat-1', 'chat', 'run_chat_wait', 'awaiting_confirmation', 300)
    ];
    expect(findUnfinishedAssistantTask(sessions)).toEqual({
      sessionId: 'assistant-1',
      runId: 'run_assistant_wait',
      view: 'assistant'
    });
  });

  it('助手会话里多个未完成任务时取最新的计划消息', () => {
    const older = sessionWithRun('assistant-old', 'assistant', 'run_old', 'paused', 100);
    const newer = sessionWithRun('assistant-new', 'assistant', 'run_new', 'needs_input', 200);
    expect(findUnfinishedAssistantTask([older, newer])).toMatchObject({ sessionId: 'assistant-new', runId: 'run_new', view: 'assistant' });
  });

  it('已完成、已取消、失败的终态任务不会触发恢复', () => {
    const sessions = [
      sessionWithRun('assistant-1', 'assistant', 'run_done', 'completed', 100),
      sessionWithRun('assistant-2', 'assistant', 'run_cancel', 'cancelled', 200),
      sessionWithRun('assistant-3', 'assistant', 'run_fail', 'failed', 300),
      sessionWithRun('chat-1', 'chat', 'run_partial', 'partially_completed', 400)
    ];
    expect(findUnfinishedAssistantTask(sessions)).toBeNull();
  });

  it('只有普通会话存在未完成任务时定位到该会话，不跳到空的助手会话', () => {
    const sessions = [
      sessionWithRun('assistant-empty', 'assistant', 'run_done', 'completed', 100),
      sessionWithRun('chat-wait', 'chat', 'run_chat_wait', 'awaiting_confirmation', 200)
    ];
    expect(findUnfinishedAssistantTask(sessions)).toEqual({
      sessionId: 'chat-wait',
      runId: 'run_chat_wait',
      view: 'chat'
    });
  });
});