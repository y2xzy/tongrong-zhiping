import { runAgentModule } from '../shared/agent/orchestrator';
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
  if (entry.count >= 45) return false;
  entry.count += 1;
  return true;
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, message: 'Method Not Allowed' });
    return;
  }

  const ip = String(req.headers['x-forwarded-for'] || 'unknown').split(',')[0].trim();
  if (!allowIp(ip)) {
    res.status(429).json({ ok: false, message: '当前访问人数较多，请切换离线高仿真模式体验或稍后再试。' });
    return;
  }

  const body = (req.body ?? {}) as {
    payload?: AnyModulePayload;
    llmConfig?: Partial<LLMConfig>;
    customPrompts?: Partial<CustomPromptMap>;
    customKnowledge?: KnowledgeEntry[];
  };

  if (!body.payload) {
    res.status(400).json({ ok: false, message: '缺少 payload 参数' });
    return;
  }

  const llmConfig = resolveLLMConfig(body.llmConfig);

  const result = await runAgentModule(body.payload, {
    llmConfig,
    customPrompts: body.customPrompts,
    customKnowledge: body.customKnowledge
  });

  res.status(200).json({ ok: true, ...result });
}
