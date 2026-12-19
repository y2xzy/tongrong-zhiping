import { describe, expect, it } from 'vitest';
import { parseUploadedKnowledgeFile, retrieveKnowledge } from '../shared/rag/retriever';

describe('Local Hybrid RAG Retriever', () => {
  it('filters and ranks age- and domain-relevant guide entries', () => {
    const results = retrieveKnowledge({
      text: '小班孩子不愿意说话，颜色配对有困难，需要视觉图卡支持',
      ageGroup: '3-4',
      domains: ['language', 'cognition'],
      topK: 4
    });

    expect(results.length).toBeGreaterThan(0);
    expect(results[0].id).toBeTruthy();
    expect(results.some((r) => r.ageGroups.includes('3-4'))).toBe(true);
    expect(results.some((r) => r.domains.includes('language') || r.domains.includes('cognition'))).toBe(true);
  });

  it('immediately retrieves newly uploaded custom knowledge documents', () => {
    // 测试数据（fixture）：仅用于验证自定义知识上传/检索，不代表产品文案或地域限定
    const uploaded = parseUploadedKnowledgeFile(
      'qiongtai_rural_guide.md',
      '## 海南乡村普惠园过渡角细则\n在椰壳沙锤信号响起后，引导触觉敏感幼儿到安静竹垫角休息2分钟，再拿视觉滑块板交接。'
    );

    expect(uploaded.length).toBe(1);

    const results = retrieveKnowledge({
      text: '椰壳沙锤 竹垫角 视觉滑块板 触觉敏感',
      ageGroup: '4-5',
      domains: ['emotion', 'sensory'],
      customEntries: uploaded,
      topK: 3
    });

    expect(results.some((r) => r.category === 'custom' && r.content.includes('椰壳沙锤'))).toBe(true);
  });
});
