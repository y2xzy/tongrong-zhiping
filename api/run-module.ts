import { runAgentModule } from '../shared/agent/orchestrator';
import { AgentUnavailableError, ModelOutputError, NO_API_KEY_MESSAGE } from '../shared/agent/errors';
import { resolveLLMConfig } from '../server/llmConfig';
import type { AnyModulePayload, CustomPromptMap, KnowledgeEntry, LLMConfig } from '../shared/types';

// Lightweight serverless proxy adapter (Vercel / EdgeOne / Cloud Functions)
const rateMap = new Map<string, { count: number; resetAt: number }>();

function allowIp(ip: string): boolean {
  const now = Date.now();
  const entry = rateMap.get(ip);
  if (!entry || now > entry.resetAt) {
    rateMap.set(ip, { count: 1, resetAt: now + 3600_000 });
    return true;
  }
  if (entry.count >= 300) return false;
  entry.count += 1;
  return true;
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' });
    return;
  }

  const ip = String(req.headers['x-forwarded-for'] || 'unknown').split(',')[0].trim();
  if (!allowIp(ip)) {
    res.status(429).json({ ok: false, code: 'RATE_LIMITED', message: '当前使用人数较多，请稍后再试。' });
    return;
  }

  const body = (req.body ?? {}) as {
    payload?: AnyModulePayload;
    llmConfig?: Partial<LLMConfig>;
    customPrompts?: Partial<CustomPromptMap>;
    customKnowledge?: KnowledgeEntry[];
  };

  if (!body.payload) {
    res.status(400).json({ ok: false, code: 'BAD_REQUEST', message: '缺少 payload 参数' });
    return;
  }

  const llmConfig = resolveLLMConfig(body.llmConfig);
  if (!llmConfig.apiKey) {
    res.status(400).json({ ok: false, code: 'NO_API_KEY', message: NO_API_KEY_MESSAGE });
    return;
  }

  try {
    const result = await runAgentModule(body.payload, {
      llmConfig,
      customPrompts: body.customPrompts,
      customKnowledge: body.customKnowledge
    });
    res.status(200).json({ ok: true, ...result });
  } catch (error) {
    if (error instanceof AgentUnavailableError) {
      res.status(503).json({ ok: false, code: error.code, message: error.message });
      return;
    }
    if (error instanceof ModelOutputError) {
      res.status(502).json({ ok: false, code: error.code, message: error.message });
      return;
    }
    res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message: '智能体执行失败，请稍后点「重试一次」。' });
  }
}