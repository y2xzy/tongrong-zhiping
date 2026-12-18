import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checklistPath = path.join(REPO_ROOT, 'knowledge-base', '抽查清单-50条.json');
const templatePath = path.join(REPO_ROOT, 'knowledge-base', '项目方确认记录模板.md');

describe('知识库 50 条抽查清单与项目方确认模板（提交物完整性）', () => {
  it('抽查清单存在，正好 50 条，编号唯一，分类分层数量符合模板说明', () => {
    expect(fs.existsSync(checklistPath)).toBe(true);
    const doc = JSON.parse(fs.readFileSync(checklistPath, 'utf8')) as {
      抽样条数?: number;
      条目?: Array<Record<string, unknown>>;
    };
    const items = doc.条目 ?? [];
    expect(doc.抽样条数).toBe(50);
    expect(items).toHaveLength(50);
    expect(new Set(items.map((x) => x.条目编号)).size).toBe(50);
    const counts: Record<string, number> = {};
    for (const item of items) {
      const code = String(item.分类代码 ?? '');
      counts[code] = (counts[code] ?? 0) + 1;
    }
    expect(counts).toEqual({ policy: 15, observation: 8, curriculum: 9, theory: 6, case: 12 });
    for (const item of items) {
      expect(['待确认', '通过', '需修改', '移除']).toContain(item.确认状态);
      expect(typeof item.脱敏摘要).toBe('string');
      expect(String(item.脱敏摘要).length).toBeGreaterThan(0);
    }
  });

  it('项目方确认记录模板存在，含确认字段、汇总签字与未通过确认条目的处理说明', () => {
    expect(fs.existsSync(templatePath)).toBe(true);
    const md = fs.readFileSync(templatePath, 'utf8');
    for (const keyword of ['确认状态', '项目方确认意见', '通过数', '需修改数', '移除数', '签字', '未通过确认']) {
      expect(md).toContain(keyword);
    }
  });
});