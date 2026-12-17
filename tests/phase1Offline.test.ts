import { describe, expect, it } from 'vitest';
import {
  buildLessonStructuredSummary,
  hasSubstantiveLessonContent,
  runLessonOffline,
  runObservationOffline
} from '../shared/agent/offlineEngine';

const music = '小班音乐《小星星》：老师敲打铃鼓，幼儿依次上台唱歌。';

function lesson(rawText: string, needsFocus: string[] = []) {
  return runLessonOffline({ title: '小星星', ageGroup: '3-4', rawText, needsFocus }).output;
}

describe('离线活动建议与家园沟通', () => {
  it.each([
    ['午餐时孩子挑食，看到新菜就摇头，只吃白饭。', /食物|新菜/],
    ['孩子听觉敏感，老师敲打铃鼓时捂耳离开。', /音量|声音/],
    ['今天叫名字不回头，老师轻声又叫了一次。', /名字/]
  ] as const)('两版话术紧扣观察记录 %s', (rawText, focus) => {
    const result = runObservationOffline({ childAlias: '小林', ageGroup: '3-4', playZone: '集体活动', selectedTags: [], rawText }).output;
    for (const script of [result.parentScript, result.grandparentScript]) {
      expect(script).toMatch(focus);
      expect(script).not.toMatch(/活动活动|伸手推|自己进班真棒/);
    }
  });
  it('区分简短原稿和仅请求修改教案的消息', () => {
    expect(hasSubstantiveLessonContent(music)).toBe(true);
    expect(hasSubstantiveLessonContent('请帮我优化一下小班音乐活动教案')).toBe(false);
  });

  it('小星星提供降噪和留在座位上参与的选择，完整保留单段原文', () => {
    const result = lesson(music, ['听觉敏感，怕大声']);
    expect(result.optimizedSections.length).toBeGreaterThan(0);
    for (const section of result.optimizedSections) expect(section.original).toBe(music);
    const actions = result.optimizedSections.map(section => section.optimized).join(' ');
    expect(actions).toMatch(/降噪|轻音|降低音量|调低音量|轻声/);
    expect(actions).toMatch(/丝巾|拍手|沙锤/);
    expect(actions).toMatch(/原位|座位|免.{0,4}登台|不.{0,6}[上登]台/);
    const visible = [result.weaknesses, result.optimizedSections, result.structuredSummary,
      buildLessonStructuredSummary(result)];
    expect(JSON.stringify(visible)).not.toMatch(/推打|推人|不用手推|暴力倾向/);
  });

  it('分段对照保留原稿的目标、过程和结束内容', () => {
    const lines = ['活动目标：听辨节拍。', '活动过程：教师挥动星星卡。', '结束评价：幼儿选出喜欢的动作。'];
    const result = lesson(lines.join('\n'));
    expect(result.optimizedSections.map(section => section.original.trim())).toEqual(lines);
  });

  it('仅在明确勾选推打需求时加入保护措施', () => {
    const raw = '活动过程：教师敲打铃鼓，有孩子发脾气，老师先暂停音乐。';
    expect(JSON.stringify(lesson(raw).weaknesses)).not.toMatch(/推打|暴力倾向/);
    const focused = lesson(raw, ['情绪冲动或容易推打同伴（暴力倾向保护）']);
    expect(JSON.stringify(focused.weaknesses)).toMatch(/推打|安全间距|防冲突/);
  });

  it('大班阿强握笔受挫时，两版家园话术都回应书写压力', () => {
    const result = runObservationOffline({
      childAlias: '阿强', ageGroup: '5-6', playZone: '游戏活动', selectedTags: [],
      rawText: '大班阿强握笔用力戳破纸，急得撕本，阿婆每天逼他写数字。'
    }).output;
    for (const script of [result.parentScript, result.grandparentScript]) {
      expect(script).toMatch(/握笔|写数字|粗笔|书写/);
      expect(script).not.toMatch(/活动活动|伸手推|自己进班真棒/);
    }
    expect(result.grandparentScript).toMatch(/不催|不逼|别催|别逼|先不|暂停|放慢|少写|不急|不要求|别急/);
  });
});
