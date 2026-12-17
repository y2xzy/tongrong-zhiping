import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectIntent, inferChildAlias, runChatTurn } from '../shared/agent/chatEngine';
import { runToy3DOffline } from '../shared/agent/offlineEngine';

const offline = { mode: 'offline' as const, model: 'test', apiKey: '', baseUrl: 'https://example.test/v1', temperature: 0.3, printerBedMm: 200 };
const live = { ...offline, mode: 'live' as const, apiKey: 'mock' };
const message = '户外抢玩具时现场两句话怎么安抚？';

async function archivedRequest() {
  const initial = await runChatTurn({
    preferredIntent: 'observation-tracker', message: '大班阿强握笔时戳破纸，阿婆要求写数字。', history: []
  }, { llmConfig: offline });
  expect(initial.artifact).toMatchObject({ childAlias: '阿强' });
  return { message, activeArtifact: initial.artifact!, history: [{ role: 'assistant' as const, content: '上次建议使用粗笔。' }] };
}

afterEach(() => vi.restoreAllMocks());

describe('化名和归档会话保护', () => {
  it('区分教具玩法追问、画布参数修改和配套活动生成', () => {
    const toy = runToy3DOffline({ sourceModule: 'standalone', sourceTitle: '节奏游戏', ageGroup: '3-4',
      targetDomains: ['sensory'], designGoal: '安静参与', constraints: '低成本' }).output;
    expect(detectIntent('这个教具怎么调整玩法？', 'auto', toy).kind).toBe('contextual-follow-up');
    expect(detectIntent('调整尺寸，宽度改成150毫米', 'auto', toy).kind).toBe('refine-artifact');
    expect(detectIntent('生成配套活动方案', 'auto', toy).kind).toBe('handoff-companion-lesson');
  });
  it.each(['叫名字不回头', '老师叫名字不回头', '小班小朋友叫名字不回头', '阿婆叫孩子不回应', '小男孩不回头'])('%s 回退到该幼儿', text => {
    expect(inferChildAlias(text)).toBe('该幼儿');
  });

  it('优先使用显式化名、标签和明确人名', () => {
    expect(inferChildAlias('观察对象：小明，叫安安', '小林')).toBe('小林');
    expect(inferChildAlias('观察对象：小明，叫安安')).toBe('小明');
    expect(inferChildAlias('这个孩子叫陈晨，老师叫名字不回头')).toBe('陈晨');
    expect(inferChildAlias('大班阿强握笔时戳破纸')).toBe('阿强');
  });

  it('带班追问保留原成果，明确修改继续更新', async () => {
    const request = await archivedRequest();
    const snapshot = structuredClone(request.activeArtifact);
    for (const question of [message, '怎么跟阿婆说？', '他不肯上台怎么办？', '这个教具怎么带孩子玩？']) {
      expect(detectIntent(question, 'auto', request.activeArtifact).kind).toBe('contextual-follow-up');
      const response = await runChatTurn({ ...request, message: question }, { llmConfig: offline });
      expect(response.artifact).toBeUndefined();
      expect(response.suggestedTitle).toBeUndefined();
      expect(response.suggestedCategory).toBeUndefined();
      expect(response.replyText.length).toBeGreaterThan(0);
      expect(request.activeArtifact).toEqual(snapshot);
    }
    const update = await runChatTurn({ ...request, message: '把阿婆话术改成更简短的版本' }, { llmConfig: offline });
    expect(update.artifact).toMatchObject({ childAlias: '阿强' });
  });

  it('在线追问在历史后发送成果摘要和当前问题', async () => {
    const request = await archivedRequest();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ choices: [{ message: { content: '我陪你等一等。' } }] }));
    const response = await runChatTurn(request, { llmConfig: live });
    expect(response.modeUsed).toBe('live');
    expect(response.artifact).toBeUndefined();
    const { messages } = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(messages.at(-2)).toEqual(request.history[0]);
    expect(messages.at(-1).role).toBe('user');
    expect(messages.at(-1).content).toContain('阿强');
    expect(messages.at(-1).content.endsWith(message)).toBe(true);
  });

  it('在线失败保留原因并给出口语回复', async () => {
    const request = await archivedRequest();
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('网络中断'));
    const response = await runChatTurn(request, { llmConfig: live });
    expect(response.stages.find(stage => stage.status === 'warn')?.summary).toContain('网络中断');
    expect(response.replyText).toContain('轮到我');
    expect(response.artifact).toBeUndefined();
  });

  it('敲打、摔倒和发脾气不增加推打标签，自定义需求保留', async () => {
    const specialNeedsNote = '听觉敏感，请允许他坐在门边';
    const result = await runChatTurn({ message: '小班《小星星》敲打铃鼓，摔倒后发脾气。', preferredIntent: 'lesson-optimizer', specialNeedsNote, history: [] }, { llmConfig: offline });
    expect(result.artifact?.module).toBe('lesson-optimizer');
    if (result.artifact?.module === 'lesson-optimizer') {
      expect(result.artifact.specialNeedsNote).toContain(specialNeedsNote);
      expect(result.artifact.specialNeedsNote).not.toContain('推打');
    }
  });
});
