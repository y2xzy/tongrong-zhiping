import { describe, expect, it } from 'vitest';
import { repairAndParseJson } from '../shared/agent/jsonRepair';
import { runAgentModule } from '../shared/agent/orchestrator';
import type { AgentStageEvent, LessonOutput, ObservationOutput, Toy3DOutput } from '../shared/types';

const offlineConfig = {
  mode: 'offline' as const,
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  apiKey: '',
  temperature: 0.3,
  printerBedMm: 200
};

describe('4-Stage Agent Orchestrator & JSON Repair', () => {
  it('runs lesson-optimizer 4 stages in order and outputs strengths, weaknesses, and optimized sections', async () => {
    const events: AgentStageEvent[] = [];
    const { output } = await runAgentModule(
      {
        module: 'lesson-optimizer',
        input: {
          title: '小班科学：认识红色和黄色',
          ageGroup: '3-4',
          needsFocus: ['语言表达较慢/少开口'],
          rawText: '活动目标：认识红黄色并大声说出名字。活动准备：小塑料纽扣若干。活动过程：讲解10分钟，然后自己抓纽扣分类。'
        }
      },
      {
        llmConfig: offlineConfig,
        onStageEvent: (e) => events.push(e)
      }
    );

    const lesson = output as LessonOutput;
    expect(lesson.module).toBe('lesson-optimizer');
    expect(lesson.strengths.length).toBeGreaterThan(0);
    expect(lesson.weaknesses.length).toBeGreaterThan(0);
    expect(lesson.optimizedSections.length).toBeGreaterThan(0);
    expect(lesson.suggestedToyBrief.moldId).toBeTruthy();

    const completedStages = events.filter((e) => e.status === 'done' || e.status === 'warn').map((e) => e.stage);
    expect(completedStages).toEqual([1, 2, 3, 4]);
  });

  it('asks follow-up questions on ultra-short observation input instead of hallucinating', async () => {
    const { output } = await runAgentModule(
      {
        module: 'observation-tracker',
        input: {
          childAlias: '乐乐',
          ageGroup: '3-4',
          playZone: '建构区',
          selectedTags: [],
          rawText: '今天哭了'
        }
      },
      { llmConfig: offlineConfig }
    );

    const obs = output as ObservationOutput;
    expect(obs.needsMoreInfo).toBeTruthy();
    expect(obs.needsMoreInfo?.questions.length).toBe(2);
  });

  it('generates printable STL CAD output in toy-3d-studio module', async () => {
    const { output } = await runAgentModule(
      {
        module: 'toy-3d-studio',
        input: {
          sourceModule: 'lesson-optimizer',
          sourceTitle: '小班科学：认识红色和黄色',
          ageGroup: '3-4',
          targetDomains: ['sensory', 'cognition'],
          designGoal: '替代小纽扣，防误吞触觉配对板',
          constraints: '≥35mm，PLA低成本'
        }
      },
      { llmConfig: offlineConfig }
    );

    const toy = output as Toy3DOutput;
    expect(toy.cadResult.safety.passed).toBe(true);
    expect(toy.cadResult.stlText).toContain('solid TongRong_');
  });

  it('safely repairs fenced LLM JSON and returns null on invalid payloads', () => {
    const repaired = repairAndParseJson<{ ok: boolean }>('下面是结果：\n```json\n{"ok": true,}\n```');
    expect(repaired).toEqual({ ok: true });
    expect(repairAndParseJson('没有JSON的纯文本')).toBeNull();
  });
});
