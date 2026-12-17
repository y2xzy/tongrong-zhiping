import type { LLMConfig } from '../shared/types';

// 服务端密钥始终与部署时配置的模型地址配对，浏览器自带密钥时优先用自选配置。
export function resolveLLMConfig(config: Partial<LLMConfig> = {}, env = process.env): LLMConfig {
  const clientKey = config.apiKey?.trim();
  const apiKey = clientKey || env.DEEPSEEK_API_KEY?.trim() || '';
  return {
    mode: config.mode ?? (apiKey ? 'live' : 'offline'),
    baseUrl: (clientKey && config.baseUrl?.trim()) || env.LLM_BASE_URL?.trim() || 'https://api.deepseek.com/v1',
    model: (clientKey && config.model?.trim()) || env.LLM_MODEL?.trim() || config.model?.trim() || 'deepseek-chat',
    apiKey,
    temperature: config.temperature ?? 0.3,
    printerBedMm: config.printerBedMm ?? 200
  };
}
