import { afterEach, describe, expect, it, vi } from 'vitest';
import { callChatCompletions } from '../shared/agent/orchestrator';
import { AgentUnavailableError, ModelOutputError } from '../shared/agent/errors';

const config = {
  baseUrl: 'https://model.test/v1',
  model: 'GLM-5.3-Flash',
  apiKey: 'sk-unit-secret-value-never-log',
  temperature: 0.3,
  printerBedMm: 200
};

function jsonResponse(content: string, status = 200): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function abortableHangingFetch() {
  return vi.fn((_url: string, init?: RequestInit) => {
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      const onAbort = () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      };
      if (signal?.aborted) onAbort();
      else signal?.addEventListener('abort', onAbort, { once: true });
    });
  });
}

describe('在线模型超时诊断、错误分类与一次安全重试', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('网络错误最多自动重试一次；成功后只记录脱敏元数据日志', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('fetch failed: getaddrinfo ENOTFOUND'))
      .mockResolvedValueOnce(jsonResponse('最终成功内容'));
    vi.stubGlobal('fetch', fetchMock);
    const onModelCall = vi.fn();
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    const result = await callChatCompletions(
      config,
      [{ role: 'user', content: '这是一段绝不能被写进日志的孩子观察原文' }],
      {
        maxTokens: 128,
        onModelCall,
        timeoutMs: 200,
        retryBackoffMs: 1,
        requestId: 'req_network_1',
        feature: 'observation'
      }
    );

    expect(result).toBe('最终成功内容');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onModelCall).toHaveBeenCalledTimes(2);
    const logLines = infoSpy.mock.calls
      .map((args) => String(args[0]))
      .filter((line) => line.startsWith('[model-call]'));
    expect(logLines).toHaveLength(1);
    const meta = JSON.parse(logLines[0].replace('[model-call] ', ''));
    expect(meta).toMatchObject({
      requestId: 'req_network_1',
      feature: 'observation',
      model: 'GLM-5.3-Flash',
      httpStatus: 200,
      retryCount: 1,
      finalErrorCategory: 'OK'
    });
    expect(typeof meta.durationMs).toBe('number');
    expect(logLines[0]).not.toContain('sk-unit-secret');
    expect(logLines[0]).not.toContain('孩子观察原文');
    expect(logLines[0]).not.toContain('最终成功内容');
    expect(logLines[0]).not.toContain('Bearer');
  });

  it('5xx 最多重试一次；连续 5xx 返回稳定 HTTP_5XX 分类且不泄露供应商正文', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('sk-leak upstream stack', { status: 500 }))
      .mockResolvedValueOnce(new Response('sk-leak upstream stack', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);
    const error = await callChatCompletions(config, [{ role: 'user', content: 'hi' }], {
      retryBackoffMs: 1,
      timeoutMs: 200
    }).catch((e) => e);

    expect(error).toBeInstanceOf(AgentUnavailableError);
    expect(error.code).toBe('HTTP_5XX');
    expect(error.message).toContain('HTTP_5XX');
    expect(error.message).not.toContain('sk-leak');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('5xx 一次后重试成功', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('bad gateway', { status: 502 }))
      .mockResolvedValueOnce(jsonResponse('恢复成功'));
    vi.stubGlobal('fetch', fetchMock);
    const result = await callChatCompletions(config, [{ role: 'user', content: 'hi' }], {
      retryBackoffMs: 1,
      timeoutMs: 200
    });
    expect(result).toBe('恢复成功');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('上游 504 归类为 UPSTREAM_TIMEOUT 并最多重试一次', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('gateway timeout', { status: 504 }));
    vi.stubGlobal('fetch', fetchMock);
    const error = await callChatCompletions(config, [{ role: 'user', content: 'hi' }], {
      retryBackoffMs: 1,
      timeoutMs: 200
    }).catch((e) => e);
    expect(error).toBeInstanceOf(AgentUnavailableError);
    expect(error.code).toBe('UPSTREAM_TIMEOUT');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('401/403 不重试，归类为 HTTP_401_403', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('invalid key', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    const error = await callChatCompletions(config, [{ role: 'user', content: 'hi' }], {
      retryBackoffMs: 1,
      timeoutMs: 200
    }).catch((e) => e);
    expect(error).toBeInstanceOf(AgentUnavailableError);
    expect(error.code).toBe('HTTP_401_403');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('429 只做一次短退避并重试一次，仍失败返回 HTTP_429', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('quota', { status: 429 }));
    vi.stubGlobal('fetch', fetchMock);
    const error = await callChatCompletions(config, [{ role: 'user', content: 'hi' }], {
      retryBackoffMs: 1,
      timeoutMs: 200
    }).catch((e) => e);
    expect(error).toBeInstanceOf(AgentUnavailableError);
    expect(error.code).toBe('HTTP_429');
    expect(error.message).toContain('429');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('自身超时归类 MODEL_TIMEOUT 并最多重试一次', async () => {
    const fetchMock = abortableHangingFetch();
    vi.stubGlobal('fetch', fetchMock);
    const error = await callChatCompletions(config, [{ role: 'user', content: 'hi' }], {
      timeoutMs: 15,
      retryBackoffMs: 1
    }).catch((e) => e);
    expect(error).toBeInstanceOf(AgentUnavailableError);
    expect(error.code).toBe('MODEL_TIMEOUT');
    expect(error.message).toContain('MODEL_TIMEOUT');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('客户端取消归类 CLIENT_DISCONNECT 且不重试', async () => {
    const fetchMock = abortableHangingFetch();
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 10);
    const error = await callChatCompletions(config, [{ role: 'user', content: 'hi' }], {
      timeoutMs: 1000,
      retryBackoffMs: 1,
      signal: controller.signal
    }).catch((e) => e);
    expect(error).toBeInstanceOf(AgentUnavailableError);
    expect(error.code).toBe('CLIENT_DISCONNECT');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('返回非 JSON 内容归类 MODEL_OUTPUT_INVALID 且不重试', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response('<html>not json</html>', { status: 200, headers: { 'Content-Type': 'text/html' } })
    );
    vi.stubGlobal('fetch', fetchMock);
    const error = await callChatCompletions(config, [{ role: 'user', content: 'hi' }], {
      timeoutMs: 200,
      retryBackoffMs: 1
    }).catch((e) => e);
    expect(error).toBeInstanceOf(ModelOutputError);
    expect(error.code).toBe('MODEL_OUTPUT_INVALID');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('模型配置里的 timeoutMs 会生效', async () => {
    const fetchMock = abortableHangingFetch();
    vi.stubGlobal('fetch', fetchMock);
    const started = Date.now();
    const error = await callChatCompletions(
      { ...config, timeoutMs: 12 } as typeof config & { timeoutMs: number },
      [{ role: 'user', content: 'hi' }],
      { retryBackoffMs: 1 }
    ).catch((e) => e);
    expect(error.code).toBe('MODEL_TIMEOUT');
    expect(Date.now() - started).toBeLessThan(800);
  });
});