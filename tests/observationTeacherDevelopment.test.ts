import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { runAgentModule } from '../shared/agent/orchestrator';
import { inferAgeGroup } from '../shared/agent/chatEngine';
import { observationModelJson, mockModelSequence } from './helpers/mockModel';
import { buildTeacherDevelopmentAnalytics, parseDevelopmentRange } from '../shared/agent/teacherDevelopment';
import { AssessmentWizard } from '../web/src/components/chat/AssessmentWizard';
import type { ObservationOutput } from '../shared/types';
import { closeServerSafely, removeDirSafely, restoreEnv, snapshotEnv } from './helpers/testEnv';

const realFetch = globalThis.fetch.bind(globalThis);
const envSnapshot = snapshotEnv();

const llmConfig = {
  baseUrl: 'https://model.test/v1',
  model: 'GLM-5.3-Flash',
  apiKey: 'test-key',
  temperature: 0.3,
  printerBedMm: 200
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('观察输出扩展：托班、自定义场景与支持有效性复盘', () => {
  it('托班年龄段与自定义场景贯穿提示词，输出保留 customScene 且首次支持有效性固定为待复盘', async () => {
    const fetchMock = mockModelSequence([
      observationModelJson({
        supportEffectiveness: { status: '有效', evidence: '模型自己判的' },
        teacherResponse: '老师蹲下说“老师在这儿”，并轻拍他的背。'
      })
    ]);
    const { output } = await runAgentModule(
      {
        module: 'observation-tracker',
        input: {
          childAlias: '团团',
          ageGroup: '2-3',
          playZone: '游戏活动',
          customScene: '种植角',
          rawText: '种植角活动时，团团用小手反复摸泥土，老师递给他小铲子，他看了看老师，伸手接过去。',
          selectedTags: []
        }
      },
      { llmConfig, requestId: 'req_obs_custom' }
    );

    expect(output.module).toBe('observation-tracker');
    const obs = output as ObservationOutput;
    expect(obs.ageGroup).toBe('2-3');
    expect(obs.playZone).toBe('游戏活动');
    expect(obs.customScene).toBe('种植角');
    expect(obs.developmentInterpretation.length).toBeGreaterThan(0);
    expect(obs.supportNeeds.length).toBeGreaterThan(0);
    expect(obs.teacherResponse.length).toBeGreaterThan(0);
    expect(obs.supportStrategies.length).toBeGreaterThan(0);
    expect(obs.expectedObservableChanges.length).toBeGreaterThan(0);
    expect(obs.reviewAt.length).toBeGreaterThan(0);
    // 首次生成不得相信模型自判“有效”
    expect(obs.supportEffectiveness).toEqual({ status: '待复盘' });

    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    const wholePrompt = body.messages.map((m: { content: string }) => m.content).join('\n');
    expect(wholePrompt).toContain('种植角');
    expect(wholePrompt).toContain('托班');
    expect(body.messages[1].content).toContain('"ageGroup":"2-3"');
    expect(body.messages[1].content).toContain('"customScene":"种植角"');
  });

  it('新增观察字段（发展解释、支持需要、教师回应、支持策略、预期变化、tierLabel）中的诊断词会被清洗', async () => {
    const fetchMock = mockModelSequence([
      observationModelJson({
        developmentInterpretation: '该幼儿患有自闭症，需要持续观察。',
        supportNeeds: ['家长说孩子确诊ADHD，需要座位调整'],
        teacherResponse: '老师回应：疑似发育迟缓的孩子需要更多等待时间。',
        supportStrategies: ['针对癫痫情况做好安全预案', '该幼儿属于孤独症谱系障碍，采用视觉提示'],
        expectedObservableChanges: ['期待该幼儿智力障碍相关表现减少'],
        tierLabel: '疑似多动症支持等级'
      })
    ]);
    const { output } = await runAgentModule(
      {
        module: 'observation-tracker',
        input: {
          childAlias: '团团',
          ageGroup: '2-3',
          playZone: '游戏活动',
          customScene: '种植角',
          rawText: '种植角活动时，团团用小手反复摸泥土，老师递给他小铲子，他看了看老师，伸手接过去。',
          selectedTags: []
        }
      },
      { llmConfig, requestId: 'req_obs_new_fields_ethics' }
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const obs = output as ObservationOutput;
    expect(obs.ethicsLog.length).toBeGreaterThan(0);
    const serialized = JSON.stringify({
      developmentInterpretation: obs.developmentInterpretation,
      supportNeeds: obs.supportNeeds,
      teacherResponse: obs.teacherResponse,
      supportStrategies: obs.supportStrategies,
      expectedObservableChanges: obs.expectedObservableChanges,
      tierLabel: obs.tierLabel
    });
    expect(serialized).not.toMatch(/自闭症|ADHD|发育迟缓|癫痫|孤独症谱系|智力障碍|多动症/);
    expect(obs.developmentInterpretation).toContain('该幼儿');
  });
  it('从文本推断托班年龄，不会被小班/中班默认值吞掉', () => {
    expect(inferAgeGroup('我们班是托班，两岁半的孩子')).toBe('2-3');
    expect(inferAgeGroup('小班 3-4 岁')).toBe('3-4');
    expect(inferAgeGroup('大班 5 岁')).toBe('5-6');
  });

  it('评估向导渲染托班、自定义场景与三种照片用途选项', () => {
    const html = renderToStaticMarkup(
      createElement(AssessmentWizard, {
        mode: 'observation',
        sending: false,
        onCancel: vi.fn(),
        onSubmit: vi.fn()
      })
    );
    expect(html).toContain('托班');
    expect(html).toContain('2–3岁（默认）');
    expect(html).toContain('更多场景');
    const lessonHtml = renderToStaticMarkup(
      createElement(AssessmentWizard, {
        mode: 'lesson',
        sending: false,
        onCancel: vi.fn(),
        onSubmit: vi.fn()
      })
    );
    expect(lessonHtml).toContain('自动判断');
    expect(lessonHtml).toContain('活动照片');
    expect(lessonHtml).toContain('教案或记录照片');
    expect(lessonHtml).toContain('托班');
  });
});

describe('教师专业发展分析（纯函数）', () => {
  const makeObs = (patch: Partial<ObservationOutput>): ObservationOutput =>
    observationModelJson({
      module: 'observation-tracker',
      ...patch
    }) as unknown as ObservationOutput;

  it('按账号已保存观察记录聚合场景、策略、复盘完成率与结果分布，不做评级', () => {
    const records = [
      {
        id: 'a1',
        createdAt: '2026-12-01T08:00:00.000Z',
        dateLabel: '2026-12-01（种植角）',
        fullOutput: makeObs({
          customScene: '种植角',
          playZone: '游戏活动',
          supportStrategies: ['先示范再邀请模仿', '保留一人份材料'],
          supportEffectiveness: { status: '有效', evidence: '能自己拿铲子', reviewedAt: '2026-12-04T08:00:00.000Z' },
          radarScores: { language: 2, social: 4, emotion: 3, cognition: 4, sensory: 3 }
        })
      },
      {
        id: 'a2',
        createdAt: '2026-12-15T08:00:00.000Z',
        dateLabel: '2026-12-15（午睡）',
        fullOutput: makeObs({
          playZone: '午睡',
          customScene: undefined,
          supportStrategies: ['先示范再邀请模仿'],
          supportEffectiveness: { status: '需要调整', evidence: '仍然坐起来', reviewedAt: '2026-12-18T08:00:00.000Z' },
          radarScores: { language: 3, social: 2, emotion: 5, cognition: 3, sensory: 3 }
        })
      },
      { id: 's1', createdAt: '2026-12-15T08:00:00.000Z', title: '普通会话，不是观察', fullOutput: { module: 'lesson-optimizer' } }
    ];

    const result = buildTeacherDevelopmentAnalytics(records);
    expect(result.recordCount).toBe(2);
    expect(result.sceneCoverage.distinctScenes).toEqual(expect.arrayContaining(['种植角', '午睡']));
    expect(result.sceneCoverage.totalSceneTypes).toBe(2);
    expect(result.objectiveDescription.describedCount).toBe(2);
    expect(result.objectiveDescription.rate).toBe(1);
    expect(result.reviewCompletion).toMatchObject({ reviewedCount: 2, total: 2, rate: 1 });
    expect(result.supportResultDistribution.find((s) => s.status === '有效')?.count).toBe(1);
    expect(result.supportResultDistribution.find((s) => s.status === '需要调整')?.count).toBe(1);
    expect(result.supportResultDistribution.find((s) => s.status === '待复盘')?.count).toBe(0);
    expect(result.supportStrategyDistribution[0]).toMatchObject({ strategy: '先示范再邀请模仿', count: 2 });
    expect(result.frequentDevelopmentDomains.length).toBeGreaterThan(0);
    expect(result.nextPracticeSuggestions.length).toBeGreaterThan(0);
    // 不给教师打分/评级
    expect(result).not.toHaveProperty('rating');
    expect(result).not.toHaveProperty('score');
    expect(result).not.toHaveProperty('level');
    expect(result.nextPracticeSuggestions.join('')).not.toMatch(/优秀|不合格|评分|排名/);

    const ranged = buildTeacherDevelopmentAnalytics(records, { from: '2026-12-10', to: '2026-12-20' });
    expect(ranged.recordCount).toBe(1);
    expect(ranged.sceneCoverage.distinctScenes).toEqual(['午睡']);
  });

  it('非法时间范围返回明确错误', () => {
    expect(parseDevelopmentRange('2026-12-20', '2026-12-01').ok).toBe(false);
    expect(parseDevelopmentRange('2026-13-01', null).ok).toBe(false);
    expect(parseDevelopmentRange('2026-12-01', '2026-12-20').ok).toBe(true);
  });
});

describe('教师专业发展分析接口（账号隔离 + 时间范围）', () => {
  let server: Server;
  let baseUrl = '';
  let dataDir = '';
  let teacherA = { cookie: '', id: '' };
  let teacherB = { cookie: '', id: '' };
  let adminCookie = '';

  async function api(route: string, opts: { method?: string; body?: unknown; cookie?: string } = {}) {
    const headers: Record<string, string> = {};
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    if (opts.cookie) headers['Cookie'] = opts.cookie;
    const res = await realFetch(`${baseUrl}${route}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      // ignore
    }
    return { status: res.status, json, text, cookie: (res.headers.getSetCookie()[0] ?? '').split(';')[0] };
  }

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-dev-analytics-'));
    process.env.TRZP_DATA_DIR = dataDir;
    process.env.SESSION_SECRET = 'y'.repeat(32);
    process.env.DEEPSEEK_API_KEY = 'env-secret-key-should-not-leak';
    process.env.LLM_BASE_URL = 'https://server.example/v1';
    process.env.LLM_MODEL = 'GLM-5.3-Flash';
    process.env.ADMIN_INIT_PASSWORD = 'admin123456';
    process.env.NODE_ENV = 'test';
    delete process.env.COOKIE_SECURE;
    delete process.env.TRUST_PROXY;
    vi.resetModules();
    const { createApp } = await import('../server/app');
    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const admin = await api('/api/auth/login', { method: 'POST', body: { username: 'admin', password: 'admin123456' } });
    adminCookie = admin.cookie;
    for (const [username, name] of [['dev-analytics-a', 'A老师'], ['dev-analytics-b', 'B老师']] as const) {
      const created = await api('/api/admin/users', {
        method: 'POST',
        cookie: adminCookie,
        body: { username, displayName: name, role: 'teacher', password: '123456' }
      });
      expect(created.status).toBe(201);
      const logged = await api('/api/auth/login', { method: 'POST', body: { username, password: '123456' } });
      expect(logged.status).toBe(200);
      if (username.endsWith('-a')) teacherA = { cookie: logged.cookie, id: created.json.user.id };
      else teacherB = { cookie: logged.cookie, id: created.json.user.id };
    }
  });

  afterAll(async () => {
    await closeServerSafely(server);
    removeDirSafely(dataDir);
    restoreEnv(envSnapshot);
  });

  it('只聚合当前账号的观察档案、支持时间范围，并拒绝伪造 userId/accountId/ownerUserId', async () => {
    const wsA = await api('/api/workspace', { cookie: teacherA.cookie });
    const baseA = observationModelJson({ module: 'observation-tracker', childAlias: '林林', supportEffectiveness: { status: '有效' } });
    const putA = await api('/api/workspace/archives', {
      method: 'PUT',
      cookie: teacherA.cookie,
      body: {
        version: wsA.json.workspace.version,
        items: [
          { id: 'a1', childAlias: '林林', dateLabel: '2026-12-01（种植角）', createdAt: '2026-12-01T08:00:00.000Z', playZone: '游戏活动', summary: 's1', fullOutput: { ...baseA, customScene: '种植角' } },
          { id: 'a2', childAlias: '林林', dateLabel: '2026-12-16（午睡）', createdAt: '2026-12-16T08:00:00.000Z', playZone: '午睡', summary: 's2', fullOutput: { ...baseA, playZone: '午睡', customScene: undefined } },
          { id: 'a3', childAlias: '林林', dateLabel: '2026-12-16（教案）', createdAt: '2026-12-16T09:00:00.000Z', summary: 's3', fullOutput: { module: 'lesson-optimizer' } }
        ]
      }
    });
    expect(putA.status).toBe(200);

    const wsB = await api('/api/workspace', { cookie: teacherB.cookie });
    const putB = await api('/api/workspace/archives', {
      method: 'PUT',
      cookie: teacherB.cookie,
      body: {
        version: wsB.json.workspace.version,
        items: [
          { id: 'b1', childAlias: 'B班孩子真名', dateLabel: '2026-12-16（进餐）', createdAt: '2026-12-16T08:00:00.000Z', playZone: '进餐', summary: 'b', fullOutput: { ...baseA, playZone: '进餐', childAlias: 'B班孩子真名' } }
        ]
      }
    });
    expect(putB.status).toBe(200);

    const allA = await api('/api/teacher-development', { cookie: teacherA.cookie });
    expect(allA.status).toBe(200);
    expect(allA.json.analytics.recordCount).toBe(2);
    expect(allA.json.analytics.sceneCoverage.distinctScenes).toEqual(expect.arrayContaining(['种植角', '午睡']));
    expect(allA.text).not.toContain('林林');
    expect(allA.text).not.toContain('B班孩子真名');
    expect(allA.text).not.toContain('env-secret-key-should-not-leak');

    const ranged = await api('/api/teacher-development?from=2026-12-10&to=2026-12-20', { cookie: teacherA.cookie });
    expect(ranged.status).toBe(200);
    expect(ranged.json.analytics.recordCount).toBe(1);
    expect(ranged.json.analytics.sceneCoverage.distinctScenes).toEqual(['午睡']);

    const forgedQuery = await api(`/api/teacher-development?userId=${encodeURIComponent(teacherB.id)}`, {
      cookie: teacherA.cookie
    });
    expect(forgedQuery.status).toBe(403);
    expect(forgedQuery.json.code).toBe('FORBIDDEN_OWNER');

    const badRange = await api('/api/teacher-development?from=2026-12-20&to=2026-12-01', { cookie: teacherA.cookie });
    expect(badRange.status).toBe(400);

    const anon = await api('/api/teacher-development');
    expect(anon.status).toBe(401);
  });
});
