import { describe, expect, it } from 'vitest';
import {
  buildLessonNeedsMoreInfo,
  buildObservationNeedsMoreInfo,
  hasSubstantiveLessonContent,
  hasSubstantiveObservationContent,
  MIN_OBSERVATION_LENGTH
} from '../shared/agent/inputGuards';
import type { LessonInput, ObservationInput } from '../shared/types';

const lessonInput: LessonInput = {
  title: '小班科学：认识红色和黄色',
  ageGroup: '3-4',
  rawText: '活动目标：认识红黄。活动准备：纽扣。活动过程：一、讲解；二、分类。',
  needsFocus: ['语言表达较慢/少开口']
};

const obsInput: ObservationInput = {
  childAlias: '乐乐',
  ageGroup: '3-4',
  playZone: '入园问好',
  rawText: '今天哭了',
  selectedTags: []
};

describe('输入门禁 inputGuards', () => {
  it('拒绝没有原教案正文的“帮我写个教案”类请求', () => {
    expect(hasSubstantiveLessonContent('帮我写个教案')).toBe(false);
    expect(hasSubstantiveLessonContent('')).toBe(false);
    expect(hasSubstantiveLessonContent('班里有暴力倾向的小朋友帮我写个教案')).toBe(false);
  });

  it('识别带活动目标/过程结构的真实教案', () => {
    expect(hasSubstantiveLessonContent(lessonInput.rawText)).toBe(true);
    expect(
      hasSubstantiveLessonContent(
        '活动名称：中班科学《认识磁铁》，活动目标：1.发现磁铁能吸铁；活动准备：回形针；活动过程：一、导入；二、操作；三、结束。'
      )
    ).toBe(true);
  });

  it('观察记录过短且无标签时要求补充，有标签或达到长度则放行', () => {
    expect(hasSubstantiveObservationContent('今天哭了', [])).toBe(false);
    expect(hasSubstantiveObservationContent('今天哭了', ['被碰玩具易推人抢夺'])).toBe(true);
    expect(hasSubstantiveObservationContent('今天上午他在建构区一个人搭积木十五分钟', [])).toBe(true);
    expect(MIN_OBSERVATION_LENGTH).toBe(15);
  });

  it('生成追问卡片时不带任何方案内容', () => {
    const lesson = buildLessonNeedsMoreInfo(lessonInput, [], ['cognition']);
    expect(lesson.needsMoreInfo?.prompt).toContain('原教案');
    expect(lesson.optimizedSections).toEqual([]);
    expect(lesson.strengths).toEqual([]);
    expect(lesson.weaknesses).toEqual([]);

    const obs = buildObservationNeedsMoreInfo(obsInput, [], ['language']);
    expect(obs.needsMoreInfo?.questions.length).toBe(2);
    expect(obs.objectiveFacts).toEqual([]);
    expect(obs.sceneCategory).toBe('daily');
    expect(obs.childAlias).toBe('乐乐');
  });
});