import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { computeScaledSize, estimateDataUrlBytes, fnv1aHash } from '../web/src/lib/imageCompress';
import { clearOcrCache, recognizePhoto } from '../web/src/lib/ocrClient';
import { closeServerSafely, removeDirSafely, restoreEnv, snapshotEnv } from './helpers/testEnv';

const realFetch = globalThis.fetch.bind(globalThis);
const envSnapshot = snapshotEnv();
const tinyImage = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

describe('图片压缩与 OCR 客户端路由边界', () => {
  beforeEach(() => {
    clearOcrCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('压缩尺寸按最长边缩放且不放大；字节估算与 FNV 缓存键稳定且不泄漏图片', () => {
    expect(computeScaledSize(4000, 3000, 1280)).toEqual({ width: 1280, height: 960 });
    expect(computeScaledSize(800, 600, 1280)).toEqual({ width: 800, height: 600 });
    expect(computeScaledSize(0, 300, 1280)).toEqual({ width: 0, height: 300 });
    expect(estimateDataUrlBytes('data:image/png;base64,AAAA')).toBe(3);
    expect(estimateDataUrlBytes(tinyImage)).toBeGreaterThan(0);
    const hashA = fnv1aHash('same-image');
    expect(hashA).toBe(fnv1aHash('same-image'));
    expect(hashA).not.toBe(fnv1aHash('other-image'));
  });

  it('活动照片无视觉接口时不调用 OCR、返回 allowLocalOcr=false 且不返回文字', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: false,
          code: 'VISION_NOT_CONFIGURED',
          route: 'vision_behavior',
          purpose: 'activity',
          source: 'manual',
          allowLocalOcr: false,
          message: '请用文字描述活动照片'
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    vi.stubGlobal('fetch', fetchMock);
    const result = await recognizePhoto(tinyImage, 'observation', { purpose: 'activity' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      ok: false,
      text: '',
      route: 'vision_behavior',
      allowLocalOcr: false,
      source: 'manual',
      code: 'VISION_NOT_CONFIGURED'
    });
  });

  it('自动判断且未配置视觉时要求教师选用途，不擅自 OCR', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            ok: false,
            code: 'VISION_NOT_CONFIGURED',
            route: 'manual_required',
            needsPurposeConfirm: true,
            allowLocalOcr: false,
            message: '请选择用途'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
    );
    const result = await recognizePhoto(tinyImage, 'observation', { purpose: 'auto' });
    expect(result).toMatchObject({
      ok: false,
      route: 'manual_required',
      purpose: 'auto',
      allowLocalOcr: false,
      code: 'VISION_NOT_CONFIGURED',
      text: ''
    });
  });

  it('同图同用途成功结果使用缓存，不重复请求；不同用途互不复用', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          text: '孩子把积木递给同伴并说“轮到你”',
          route: 'vision_behavior',
          source: 'cloud-vision'
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    vi.stubGlobal('fetch', fetchMock);
    const first = await recognizePhoto(tinyImage, 'observation', { purpose: 'activity' });
    const second = await recognizePhoto(tinyImage, 'observation', { purpose: 'activity' });
    expect(first).toMatchObject({ ok: true, route: 'vision_behavior', cached: false });
    expect(second).toMatchObject({ ok: true, route: 'vision_behavior', cached: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await recognizePhoto(tinyImage, 'observation', { purpose: 'auto' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('客户端已取消时不发请求并返回 CLIENT_DISCONNECT', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();
    controller.abort();
    const result = await recognizePhoto(tinyImage, 'observation', { purpose: 'activity', signal: controller.signal });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, code: 'CLIENT_DISCONNECT', text: '' });
  });

  it('独立超时返回 MODEL_TIMEOUT，活动照片不会回退到本地 OCR', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            },
            { once: true }
          );
        });
      })
    );
    const result = await recognizePhoto(tinyImage, 'observation', { purpose: 'activity', timeoutMs: 15 });
    expect(result).toMatchObject({
      ok: false,
      code: 'MODEL_TIMEOUT',
      route: 'vision_behavior',
      allowLocalOcr: false,
      text: ''
    });
  });

  it('网络失败时活动照片明确回退手动描述，不改动文字（返回空 text）', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    const result = await recognizePhoto(tinyImage, 'observation', { purpose: 'activity' });
    expect(result).toMatchObject({
      ok: false,
      code: 'NETWORK_ERROR',
      route: 'vision_behavior',
      allowLocalOcr: false,
      text: '',
      source: 'manual'
    });
  });
});

describe('服务端 /api/ocr 图片用途分流、视觉重试与脱敏日志', () => {
  let server: Server;
  let baseUrl = '';
  let dataDir = '';
  let cookie = '';

  async function api(route: string, body: unknown) {
    const res = await realFetch(`${baseUrl}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(body)
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      // ignore
    }
    return { status: res.status, json, text };
  }

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trzp-ocr-routing-'));
    process.env.TRZP_DATA_DIR = dataDir;
    process.env.SESSION_SECRET = 'z'.repeat(32);
    process.env.DEEPSEEK_API_KEY = 'llm-secret-should-not-log';
    process.env.LLM_BASE_URL = 'https://llm.invalid/v1';
    process.env.LLM_MODEL = 'GLM-5.3-Flash';
    process.env.ADMIN_INIT_PASSWORD = 'admin123456';
    process.env.NODE_ENV = 'test';
    delete process.env.COOKIE_SECURE;
    delete process.env.TRUST_PROXY;
    delete process.env.VISION_API_KEY;
    delete process.env.VISION_BASE_URL;
    delete process.env.VISION_MODEL;
    delete process.env.VISION_TIMEOUT_MS;
    vi.resetModules();
    const { createApp } = await import('../server/app');
    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const login = await realFetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin123456' })
    });
    cookie = (login.headers.getSetCookie()[0] ?? '').split(';')[0];
    expect(cookie).toContain('trzp_session=');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.VISION_API_KEY;
    delete process.env.VISION_BASE_URL;
    delete process.env.VISION_MODEL;
    delete process.env.VISION_TIMEOUT_MS;
  });

  afterAll(async () => {
    await closeServerSafely(server);
    removeDirSafely(dataDir);
    restoreEnv(envSnapshot);
  });

  it('未配置视觉接口：活动照片禁止本地 OCR；文档允许本地 OCR；自动判断要求选用途', async () => {
    const activity = await api('/api/ocr', { imageDataUrl: tinyImage, sceneHint: 'observation', purpose: 'activity' });
    expect(activity.status).toBe(200);
    expect(activity.json).toMatchObject({
      ok: false,
      code: 'VISION_NOT_CONFIGURED',
      route: 'vision_behavior',
      allowLocalOcr: false
    });
    expect(activity.json.text ?? '').toBe('');

    const document = await api('/api/ocr', { imageDataUrl: tinyImage, sceneHint: 'lesson', purpose: 'document' });
    expect(document.json).toMatchObject({
      ok: false,
      code: 'VISION_NOT_CONFIGURED',
      route: 'ocr',
      allowLocalOcr: true
    });

    const auto = await api('/api/ocr', { imageDataUrl: tinyImage, sceneHint: 'observation', purpose: 'auto' });
    expect(auto.json).toMatchObject({
      ok: false,
      code: 'VISION_NOT_CONFIGURED',
      route: 'manual_required',
      allowLocalOcr: false,
      needsPurposeConfirm: true
    });
  });

  it('视觉接口 5xx 后重试一次成功；活动照片返回行为描述、文档返回文字、日志只含脱敏元数据', async () => {
    process.env.VISION_API_KEY = 'vision-secret-key-should-not-log';
    process.env.VISION_BASE_URL = 'https://vision.test/v1';
    process.env.VISION_MODEL = 'vision-test-model';
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    let call = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (!String(url).startsWith('https://vision.test/v1')) return realFetch(url, init);
        call += 1;
        if (call === 1) return new Response('upstream failed', { status: 503 });
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: '孩子在建构区把两块积木递给同伴，并等待同伴接过去。'
                }
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      })
    );

    const activity = await api('/api/ocr', { imageDataUrl: tinyImage, sceneHint: 'observation', purpose: 'activity' });
    expect(activity.status).toBe(200);
    expect(activity.json).toMatchObject({
      ok: true,
      route: 'vision_behavior',
      source: 'cloud-vision'
    });
    expect(activity.json.text).toContain('积木');
    expect(activity.json.text).not.toContain('ACTIVITY');
    expect(call).toBe(2);

    const logs = infoSpy.mock.calls.map((c) => String(c[0]));
    const visionLogs = logs.filter((line) => line.startsWith('[vision-call]'));
    expect(visionLogs.length).toBeGreaterThanOrEqual(2);
    for (const line of visionLogs) {
      const meta = JSON.parse(line.replace('[vision-call] ', ''));
      // 只允许脱敏白名单字段：requestId、attempt、耗时、HTTP 状态、错误分类
      expect(Object.keys(meta).sort()).toEqual(['attempt', 'durationMs', 'finalErrorCategory', 'httpStatus', 'requestId']);
      expect(typeof meta.requestId).toBe('string');
      expect([1, 2]).toContain(meta.attempt);
      expect(typeof meta.durationMs).toBe('number');
      expect(line).not.toContain('vision-secret-key');
      expect(line).not.toContain(tinyImage.slice(30));
      expect(line).not.toContain('孩子在建构区');
    }
    expect(JSON.stringify(logs)).not.toContain('upstream failed');
  });

  it('文档照片与自动分类分别返回 OCR 文字与分类后的行为描述', async () => {
    process.env.VISION_API_KEY = 'vision-secret-key-should-not-log';
    process.env.VISION_BASE_URL = 'https://vision.test/v1';
    process.env.VISION_MODEL = 'vision-test-model';
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (!String(url).startsWith('https://vision.test/v1')) return realFetch(url, init);
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: 'DOCUMENT\n活动目标：认识颜色。活动过程：分瓶盖。' } }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      })
    );

    const document = await api('/api/ocr', { imageDataUrl: tinyImage, sceneHint: 'lesson', purpose: 'document' });
    expect(document.json).toMatchObject({ ok: true, route: 'ocr', source: 'cloud-vision' });
    expect(document.json.text).toContain('活动目标');

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (!String(url).startsWith('https://vision.test/v1')) return realFetch(url, init);
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: 'ACTIVITY\n老师把教具举高，孩子们抬头看颜色卡片。' } }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      })
    );
    const auto = await api('/api/ocr', { imageDataUrl: tinyImage, sceneHint: 'observation', purpose: 'auto' });
    expect(auto.json).toMatchObject({ ok: true, route: 'vision_behavior', source: 'cloud-vision' });
    expect(auto.json.text).toContain('老师把教具举高');
  });

  it('视觉接口 401 不重试，返回稳定 HTTP_401_403 且不泄露密钥', async () => {
    process.env.VISION_API_KEY = 'vision-secret-key-should-not-log';
    process.env.VISION_BASE_URL = 'https://vision.test/v1';
    process.env.VISION_MODEL = 'vision-test-model';
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    let call = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (!String(url).startsWith('https://vision.test/v1')) return realFetch(url, init);
        call += 1;
        return new Response('unauthorized vision-secret-key-should-not-log', { status: 401 });
      })
    );
    const res = await api('/api/ocr', { imageDataUrl: tinyImage, sceneHint: 'observation', purpose: 'activity' });
    expect(res.json).toMatchObject({ ok: false, code: 'HTTP_401_403', route: 'vision_behavior', allowLocalOcr: false });
    expect(res.text).not.toContain('vision-secret-key-should-not-log');
    expect(res.json.text ?? '').toBe('');
    expect(call).toBe(1);
  });

  it('每次视觉尝试独立超时：第一次超时后，第二次在独立时间窗口内成功', async () => {
    process.env.VISION_API_KEY = 'vision-secret-key-should-not-log';
    process.env.VISION_BASE_URL = 'https://vision.test/v1';
    process.env.VISION_MODEL = 'vision-test-model';
    process.env.VISION_TIMEOUT_MS = '40';
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    let call = 0;
    const secondSignal = { aborted: true };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (!String(url).startsWith('https://vision.test/v1')) return realFetch(url, init);
        call += 1;
        if (call === 1) {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              'abort',
              () => {
                const err = new Error('aborted');
                err.name = 'AbortError';
                reject(err);
              },
              { once: true }
            );
          });
        }
        secondSignal.aborted = init?.signal?.aborted === true;
        return new Response(
          JSON.stringify({ choices: [{ message: { content: '第二次尝试在独立超时窗口内成功描述行为。' } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      })
    );

    const started = Date.now();
    const res = await api('/api/ocr', { imageDataUrl: tinyImage, sceneHint: 'observation', purpose: 'activity' });
    expect(call).toBe(2);
    expect(secondSignal.aborted).toBe(false);
    expect(res.json).toMatchObject({ ok: true, route: 'vision_behavior', source: 'cloud-vision' });
    expect(res.json.text).toContain('第二次尝试');
    // 总耗时超过单个 40ms 窗口（第一次超时 + 退避 + 第二次立即成功），证明第二次拥有新的超时窗口
    expect(Date.now() - started).toBeGreaterThan(40);
  });

  it('两次视觉尝试都超时后返回 MODEL_TIMEOUT，且日志记录两次 attempt', async () => {
    process.env.VISION_API_KEY = 'vision-secret-key-should-not-log';
    process.env.VISION_BASE_URL = 'https://vision.test/v1';
    process.env.VISION_MODEL = 'vision-test-model';
    process.env.VISION_TIMEOUT_MS = '35';
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    let call = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (!String(url).startsWith('https://vision.test/v1')) return realFetch(url, init);
        call += 1;
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            },
            { once: true }
          );
        });
      })
    );

    const res = await api('/api/ocr', { imageDataUrl: tinyImage, sceneHint: 'observation', purpose: 'activity' });
    expect(call).toBe(2);
    expect(res.json).toMatchObject({
      ok: false,
      code: 'MODEL_TIMEOUT',
      route: 'vision_behavior',
      allowLocalOcr: false
    });
    const metaLogs = infoSpy.mock.calls
      .map((c) => String(c[0]))
      .filter((line) => line.startsWith('[vision-call]'))
      .map((line) => JSON.parse(line.replace('[vision-call] ', '')));
    expect(metaLogs.map((m) => m.attempt)).toEqual([1, 2]);
    expect(metaLogs.every((m) => m.finalErrorCategory === 'MODEL_TIMEOUT')).toBe(true);
  });

  it('客户端取消视觉请求只调用一次上游且不再重试', async () => {
    process.env.VISION_API_KEY = 'vision-secret-key-should-not-log';
    process.env.VISION_BASE_URL = 'https://vision.test/v1';
    process.env.VISION_MODEL = 'vision-test-model';
    process.env.VISION_TIMEOUT_MS = '2000';
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    let call = 0;
    let releaseUpstream!: () => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (!String(url).startsWith('https://vision.test/v1')) return realFetch(url, init);
        call += 1;
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
              releaseUpstream?.();
            },
            { once: true }
          );
        });
      })
    );

    const controller = new AbortController();
    const pending = realFetch(`${baseUrl}/api/ocr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ imageDataUrl: tinyImage, sceneHint: 'observation', purpose: 'activity' }),
      signal: controller.signal
    }).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(call).toBe(1);
    controller.abort();
    await pending;
    await new Promise((resolve) => setTimeout(resolve, 140));
    expect(call).toBe(1);
  });

  it('连续 5xx 最多请求两次并返回 HTTP_5XX', async () => {
    process.env.VISION_API_KEY = 'vision-secret-key-should-not-log';
    process.env.VISION_BASE_URL = 'https://vision.test/v1';
    process.env.VISION_MODEL = 'vision-test-model';
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    let call = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (!String(url).startsWith('https://vision.test/v1')) return realFetch(url, init);
        call += 1;
        return new Response('upstream failed', { status: 503 });
      })
    );
    const res = await api('/api/ocr', { imageDataUrl: tinyImage, sceneHint: 'observation', purpose: 'activity' });
    expect(call).toBe(2);
    expect(res.json).toMatchObject({ ok: false, code: 'HTTP_5XX', route: 'vision_behavior', allowLocalOcr: false });
  });
});