import { describe, expect, it } from 'vitest';
import { AGE_PROFILES } from '../shared/agent/ageProfiles';
import {
  buildLessonStructuredSummary,
  buildObservationStructuredSummary,
  chooseMoldByContext,
  getSceneCategory,
  inferDomainsFromObservation,
  inferDomainsFromLesson
} from '../shared/agent/rules';

describe('确定性规则与年龄梯度', () => {
  it('三个年龄段的听讲时长梯度为 3 / 5 / 8 分钟', () => {
    expect(AGE_PROFILES['3-4'].maxListenMinutes).toBe(3);
    expect(AGE_PROFILES['4-5'].maxListenMinutes).toBe(5);
    expect(AGE_PROFILES['5-6'].maxListenMinutes).toBe(8);
  });

  it('同样的教案素材在不同年龄段生成不同的支持摘要', () => {
    const base = {
      strengths: ['材料简单易得'],
      weaknesses: [{ section: '活动过程', risk: '环节偏长', affectedNeeds: ['注意力'] }],
      optimizedSections: [
        {
          title: '一、导入',
          original: '讲解',
          optimized: '缩短讲解',
          scaffolds: ['步骤卡'],
          ruralMaterials: '旧纸箱',
          emergencyTip: '降低音量'
        }
      ],
      specialNeedsNote: undefined
    };
    const junior = buildLessonStructuredSummary({ ...base, ageGroup: '3-4' });
    const senior = buildLessonStructuredSummary({ ...base, ageGroup: '5-6' });
    expect(junior.behavior).toContain('小班');
    expect(junior.support).toContain('3 分钟');
    expect(senior.behavior).toContain('大班');
    expect(senior.support).toContain('8 分钟');
  });

  it('观察摘要按年龄段引用班型，并带出最弱两项能力', () => {
    const summary = buildObservationStructuredSummary({
      childAlias: '林林',
      ageGroup: '5-6',
      playZone: '入园问好',
      sceneCategory: 'daily',
      gentleSupportLevel: '可以提供少量支持',
      partenStage: { stageName: '旁观', explanation: '' },
      objectiveFacts: ['【语言沟通】低头不直视老师'],
      radarScores: { language: 1, social: 2, emotion: 3, cognition: 4, sensory: 4 },
      iepPlan: {
        arrivalTransition: '蹲下平视用签到卡问好',
        groupActivity: '',
        zonePlay: '',
        peerSupport: '',
        dailyCare: ''
      },
      parentScript: '回家多陪他慢慢说。'
    });
    expect(summary.behavior).toContain('大班');
    expect(summary.support).toContain('语言与沟通');
    expect(summary.firstAction).toContain('签到卡');
  });

  it('日常场景与游戏场景分类正确', () => {
    expect(getSceneCategory('入园问好', '低头抓衣角')).toBe('daily');
    expect(getSceneCategory('进餐', '挑食只吃白米饭')).toBe('daily');
    expect(getSceneCategory('建构区', '反复排列积木')).toBe('play');
  });

  it('领域推断命中关键词，空输入有安全默认值', () => {
    expect(inferDomainsFromObservation('叫名字不抬头，推人抢玩具', [])).toEqual(
      expect.arrayContaining(['language', 'social'])
    );
    expect(inferDomainsFromObservation('', [])).toEqual(['social', 'emotion', 'language']);
    expect(inferDomainsFromLesson('练习握笔和撕纸', [])).toEqual(expect.arrayContaining(['sensory']));
  });

  it('模具选择覆盖握勺、冷静角与轮流等待场景', () => {
    expect(chooseMoldByContext('午餐用勺撒饭握不住勺子', ['sensory'])).toBe('grip_helper');
    expect(chooseMoldByContext('在冷静角深呼吸安抚', ['emotion'])).toBe('calm_maze');
    expect(chooseMoldByContext('积木区总抢玩具不会轮流等待', ['social'])).toBe('turn_token_tray');
    expect(chooseMoldByContext('任意描述', ['cognition'])).toBe('shape_sorter');
  });
});