export default function handler(_req: any, res: any) {
  res.status(200).json({
    ok: true,
    service: 'tongrong-zhiping',
    hasServerDeepSeekKey: Boolean(process.env.DEEPSEEK_API_KEY?.trim()),
    defaultBaseUrl: process.env.LLM_BASE_URL || 'https://api.deepseek.com/v1',
    defaultModel: process.env.LLM_MODEL || 'deepseek-chat',
    hasVisionOcr: Boolean(process.env.VISION_API_KEY?.trim())
  });
}
