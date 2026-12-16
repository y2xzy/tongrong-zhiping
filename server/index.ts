import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runChatTurn } from '../shared/agent/chatEngine';
import { runAgentModule } from '../shared/agent/orchestrator';
import type { AnyModulePayload, ChatTurnRequest, CustomPromptMap, KnowledgeEntry, LLMConfig } from '../shared/types';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT || 3001);

app.use(cors());
app.use(express.json({ limit: '6mb' }));

// Simple per-IP in-memory rate limiter (60 req / hour)
const rateMap = new Map<string, { count: number; resetAt: number }>();
function checkRateLimit(ip: string, maxPerHour = 60): boolean {
  const cleanIp = ip.replace(/^::ffff:/, '');
  const limit = cleanIp === '127.0.0.1' || cleanIp === '::1' ? Math.max(maxPerHour, 300) : maxPerHour;
  const now = Date.now();
  const rec = rateMap.get(cleanIp);
  if (!rec || now > rec.resetAt) {
    rateMap.set(cleanIp, { count: 1, resetAt: now + 3600_000 });
    return true;
  }
  if (rec.count >= limit) return false;
  rec.count += 1;
  return true;
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'tongrong-zhiping',
    hasServerDeepSeekKey: Boolean(process.env.DEEPSEEK_API_KEY?.trim()),
    defaultBaseUrl: process.env.LLM_BASE_URL || 'https://api.deepseek.com/v1',
    defaultModel: process.env.LLM_MODEL || 'deepseek-chat',
    hasVisionOcr: Boolean(process.env.VISION_API_KEY?.trim())
  });
});

app.post('/api/test-llm', async (req, res) => {
  const body = (req.body ?? {}) as Partial<LLMConfig>;
  const hasExplicitKey = Boolean(body.apiKey?.trim());
  const apiKey = body.apiKey?.trim() || process.env.DEEPSEEK_API_KEY?.trim() || '';
  const baseUrl = (
    (hasExplicitKey ? body.baseUrl?.trim() : '') ||
    process.env.LLM_BASE_URL ||
    body.baseUrl?.trim() ||
    'https://api.deepseek.com/v1'
  ).replace(/\/+$/, '');
  const model =
    (hasExplicitKey ? body.model?.trim() : '') ||
    process.env.LLM_MODEL ||
    body.model?.trim() ||
    'deepseek-chat';

  if (!apiKey) {
    res.status(400).json({ ok: false, message: '未提供 API Key（当前也可直接使用离线高仿真演示模式）' });
    return;
  }

  const startedAt = Date.now();
  try {
    const resp = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        max_tokens: 512,
        messages: [{ role: 'user', content: '仅回复OK' }]
      })
    });

    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      const isQuota = resp.status === 429 || /insufficient_quota|rate.?limit/i.test(txt);
      const isAuth = resp.status === 401 || resp.status === 403;
      const friendlyMessage = isQuota
        ? '当前免费体验接口额度暂已用完（HTTP 429），系统会自动切换为「园本离线兜底模式」稳定运行，所有观察评估、改教案与 3D 出图均可正常使用；如需实时推理，可在上方填写自有 API 密钥。'
        : isAuth
          ? 'API 密钥验证未通过，请核对密钥或先使用「园本离线兜底模式」。'
          : `在线模型暂未连通（HTTP ${resp.status}），可先使用「园本离线兜底模式」继续备课。`;
      res.json({ ok: false, message: friendlyMessage });
      return;
    }

    const data = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string | null; reasoning_content?: string | null } }>;
    };
    const msg = data?.choices?.[0]?.message;
    const reply = msg?.content?.trim() || msg?.reasoning_content?.trim() || '';
    if (!reply) {
      res.status(502).json({ ok: false, message: '接口连通但模型返回空内容，请检查模型名是否正确' });
      return;
    }

    res.json({
      ok: true,
      latencyMs: Date.now() - startedAt,
      model,
      message: `连通测试成功（${model}，耗时 ${Date.now() - startedAt} ms）`
    });
  } catch (err) {
    res.status(500).json({
      ok: false,
      message: err instanceof Error ? err.message : '网络请求失败'
    });
  }
});

app.post('/api/ocr', async (req, res) => {
  const { imageDataUrl, sceneHint, apiKey: bodyKey, baseUrl: bodyUrl, model: bodyModel } = (req.body ?? {}) as {
    imageDataUrl?: string;
    sceneHint?: 'lesson' | 'observation';
    apiKey?: string;
    baseUrl?: string;
    model?: string;
  };

  if (!imageDataUrl) {
    res.status(400).json({ ok: false, message: '缺少图片数据' });
    return;
  }

  const visionKey = bodyKey?.trim() || process.env.VISION_API_KEY?.trim() || '';
  const visionUrl = (bodyUrl?.trim() || process.env.VISION_BASE_URL || '').replace(/\/+$/, '');
  const visionModel = bodyModel?.trim() || process.env.VISION_MODEL || 'gpt-4o-mini';

  if (!visionKey || !visionUrl) {
    res.json({
      ok: false,
      fallbackToManual: true,
      message: '未配置多模态视觉识图接口，已为您开启“图片并排人工校对”模式，可对照左侧照片核对并微调文本。'
    });
    return;
  }

  try {
    const prompt =
      sceneHint === 'observation'
        ? '请准确识别这张幼儿园游戏观察记录照片中的全部手写或印刷文字，保持原意分段输出纯文本，不要添加主观评语。'
        : '请准确识别这张幼儿园教案照片中的全部手写或印刷文字（活动目标、准备、过程等），按段落输出纯文本。';

    const resp = await fetch(`${visionUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${visionKey}`
      },
      body: JSON.stringify({
        model: visionModel,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              { type: 'image_url', image_url: { url: imageDataUrl } }
            ]
          }
        ]
      })
    });

    if (!resp.ok) {
      throw new Error(`识图服务 HTTP ${resp.status}`);
    }

    const data = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = data?.choices?.[0]?.message?.content?.trim() || '';
    res.json({ ok: true, text });
  } catch (err) {
    res.json({
      ok: false,
      fallbackToManual: true,
      message: err instanceof Error ? err.message : '识图接口调用失败，请对照照片手动校对文字'
    });
  }
});

app.post('/api/run-module', async (req, res) => {
  const clientIp = req.ip || 'local';
  if (!checkRateLimit(clientIp)) {
    res.status(429).json({ ok: false, message: '请求过于频繁，请稍后再试或切换离线演示模式。' });
    return;
  }

  const body = (req.body ?? {}) as {
    payload?: AnyModulePayload;
    llmConfig?: Partial<LLMConfig>;
    customPrompts?: Partial<CustomPromptMap>;
    customKnowledge?: KnowledgeEntry[];
    stream?: boolean;
  };

  if (!body.payload) {
    res.status(400).json({ ok: false, message: '缺少 payload 参数' });
    return;
  }

  const effectiveKey = body.llmConfig?.apiKey?.trim() || process.env.DEEPSEEK_API_KEY?.trim() || '';
  const hasExplicitKey = Boolean(body.llmConfig?.apiKey?.trim());
  const effectiveConfig: LLMConfig = {
    mode: body.llmConfig?.mode === 'live' && effectiveKey ? 'live' : body.llmConfig?.mode === 'live' && !effectiveKey ? 'offline' : body.llmConfig?.mode ?? (effectiveKey ? 'live' : 'offline'),
    baseUrl: (hasExplicitKey ? body.llmConfig?.baseUrl?.trim() : '') || process.env.LLM_BASE_URL || body.llmConfig?.baseUrl?.trim() || 'https://api.deepseek.com/v1',
    model: (hasExplicitKey ? body.llmConfig?.model?.trim() : '') || process.env.LLM_MODEL || body.llmConfig?.model?.trim() || 'deepseek-chat',
    apiKey: effectiveKey,
    temperature: body.llmConfig?.temperature ?? 0.3,
    printerBedMm: body.llmConfig?.printerBedMm ?? 200
  };

  const wantStream = body.stream !== false && req.headers.accept?.includes('text/event-stream');
  const reqAbort = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) reqAbort.abort();
  });

  if (!wantStream) {
    try {
      const result = await runAgentModule(body.payload, {
        llmConfig: effectiveConfig,
        customPrompts: body.customPrompts,
        customKnowledge: body.customKnowledge,
        signal: reqAbort.signal
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      if (reqAbort.signal.aborted) return;
      res.status(500).json({ ok: false, message: err instanceof Error ? err.message : '智能体执行失败' });
    }
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  const sendEvent = (eventName: string, data: unknown) => {
    if (res.writableEnded || reqAbort.signal.aborted) return;
    res.write(`event: ${eventName}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  try {
    const result = await runAgentModule(body.payload, {
      llmConfig: effectiveConfig,
      customPrompts: body.customPrompts,
      customKnowledge: body.customKnowledge,
      onStageEvent: (ev) => sendEvent('stage', ev),
      signal: reqAbort.signal
    });
    sendEvent('result', result);
  } catch (err) {
    if (!reqAbort.signal.aborted) {
      sendEvent('error', { message: err instanceof Error ? err.message : '执行失败' });
    }
  } finally {
    if (!res.writableEnded) res.end();
  }
});

app.post('/api/chat', async (req, res) => {
  const clientIp = req.ip || 'local';
  if (!checkRateLimit(clientIp)) {
    res.status(429).json({ ok: false, message: '请求过于频繁，请稍后再试或切换离线演示模式。' });
    return;
  }

  const body = (req.body ?? {}) as {
    request?: ChatTurnRequest;
    llmConfig?: Partial<LLMConfig>;
    customPrompts?: Partial<CustomPromptMap>;
    customKnowledge?: KnowledgeEntry[];
    stream?: boolean;
  };

  if (!body.request?.message) {
    res.status(400).json({ ok: false, message: '缺少对话内容' });
    return;
  }

  const effectiveKey = body.llmConfig?.apiKey?.trim() || process.env.DEEPSEEK_API_KEY?.trim() || '';
  const hasExplicitKey = Boolean(body.llmConfig?.apiKey?.trim());
  const effectiveConfig: LLMConfig = {
    mode:
      body.llmConfig?.mode === 'offline'
        ? 'offline'
        : effectiveKey
          ? 'live'
          : 'offline',
    baseUrl:
      (hasExplicitKey ? body.llmConfig?.baseUrl?.trim() : '') ||
      process.env.LLM_BASE_URL ||
      body.llmConfig?.baseUrl?.trim() ||
      'https://api.deepseek.com/v1',
    model:
      (hasExplicitKey ? body.llmConfig?.model?.trim() : '') ||
      process.env.LLM_MODEL ||
      body.llmConfig?.model?.trim() ||
      'deepseek-chat',
    apiKey: effectiveKey,
    temperature: body.llmConfig?.temperature ?? 0.3,
    printerBedMm: body.llmConfig?.printerBedMm ?? 200
  };

  const wantStream = body.stream !== false && req.headers.accept?.includes('text/event-stream');
  const reqAbort = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) reqAbort.abort();
  });

  if (!wantStream) {
    try {
      const result = await runChatTurn(body.request, {
        llmConfig: effectiveConfig,
        customPrompts: body.customPrompts,
        customKnowledge: body.customKnowledge,
        signal: reqAbort.signal
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      if (reqAbort.signal.aborted) return;
      res.status(500).json({ ok: false, message: err instanceof Error ? err.message : '智能体执行失败' });
    }
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  const sendEvent = (eventName: string, data: unknown) => {
    if (res.writableEnded || reqAbort.signal.aborted) return;
    res.write(`event: ${eventName}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  try {
    const result = await runChatTurn(body.request, {
      llmConfig: effectiveConfig,
      customPrompts: body.customPrompts,
      customKnowledge: optionsCustomKnowledge(body.customKnowledge),
      onStageEvent: (ev) => sendEvent('stage', ev),
      signal: reqAbort.signal
    });
    sendEvent('result', result);
  } catch (err) {
    if (!reqAbort.signal.aborted) {
      sendEvent('error', { message: err instanceof Error ? err.message : '执行失败' });
    }
  } finally {
    if (!res.writableEnded) res.end();
  }
});

function optionsCustomKnowledge(entries?: KnowledgeEntry[]): KnowledgeEntry[] {
  return Array.isArray(entries) ? entries : [];
}

// Production static file hosting
const distDir = path.resolve(__dirname, '../dist');
if (process.env.NODE_ENV === 'production' && fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.use((req, res, next) => {
    if (req.path.startsWith('/api')) {
      next();
      return;
    }
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

app.listen(PORT, () => {
  console.log(`[童融智评] 服务已启动: http://localhost:${PORT}`);
});
