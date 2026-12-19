import type { LLMConfig } from '../shared/types';

// 服务端密钥始终与部署时配置的模型地址配对，浏览器自带密钥时优先用自选配置。
// 应用只做云端在线推理，不再按“模式”分流；密钥缺失由调用方明确报错。
export function resolveLLMConfig(config: Partial<LLMConfig> = {}, env = process.env): LLMConfig {
  const clientKey = config.apiKey?.trim();
  const apiKey = clientKey || env.DEEPSEEK_API_KEY?.trim() || '';
  return {
    baseUrl: (clientKey && config.baseUrl?.trim()) || env.LLM_BASE_URL?.trim() || 'https://open.bigmodel.cn/api/paas/v4',
    model: (clientKey && config.model?.trim()) || env.LLM_MODEL?.trim() || config.model?.trim() || 'GLM-5.3-Flash',
    apiKey,
    temperature: config.temperature ?? 0.3,
    printerBedMm: config.printerBedMm ?? 200
  };
}
