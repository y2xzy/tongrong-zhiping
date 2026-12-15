import React, { useState } from 'react';
import demoCases from '@shared/data/demo_cases.json';
import { CheckCircle2, XCircle } from 'lucide-react';

export const ComparisonLabView: React.FC = () => {
  const cases = demoCases.comparisonCases as Array<{
    id: string;
    title: string;
    userPrompt: string;
    generalAI: {
      modelLabel: string;
      response: string;
      flaws: string[];
    };
    tongrong: {
      highlights: string[];
      previewSummary: string;
    };
  }>;

  const matrix = demoCases.comparisonMatrix as Array<{
    dimension: string;
    generalAI: string;
    tongrong: string;
  }>;

  const [activeCaseId, setActiveCaseId] = useState(cases[0].id);
  const current = cases.find((c) => c.id === activeCaseId) ?? cases[0];

  return (
    <div className="atelier-enter space-y-6">
      <div className="border-b border-[rgba(27,42,41,0.08)] pb-4">
        <span className="text-[11px] font-bold tracking-widest text-[#C85A32] uppercase">
          专用智能体不可替代性对照
        </span>
        <h2 className="font-editorial mt-0.5 text-2xl font-bold text-[#1B2A29]">
          通用大模型 vs 童融智评专用智能体
        </h2>
        <p className="mt-1 text-xs text-[#5C6B68]">
          同一份乡村幼师原始输入下的输出差异：循证溯源、医学诊断红线与 3D 玩教具工程闭环
        </p>
      </div>

      <section className="atelier-card rounded-3xl p-5 space-y-4">
        <div className="flex flex-wrap gap-2">
          {cases.map((c) => (
            <button
              key={c.id}
              type="button"
              aria-pressed={c.id === activeCaseId}
              onClick={() => setActiveCaseId(c.id)}
              className={`min-h-[38px] rounded-full px-4 text-xs font-bold transition-all ${
                c.id === activeCaseId
                  ? 'bg-[#1B2A29] text-white'
                  : 'atelier-pill hover:bg-[#E4DDD0]'
              }`}
            >
              {c.title}
            </button>
          ))}
        </div>

        <div className="atelier-card-soft rounded-2xl p-4 text-xs leading-relaxed">
          <strong className="text-[#C85A32]">乡村幼师同一输入：</strong>
          <span className="text-[#1B2A29]">{current.userPrompt}</span>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-2xl border border-[#B91C1C]/20 bg-[#B91C1C]/4 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="font-editorial text-sm font-bold text-[#B91C1C]">
                {current.generalAI.modelLabel}
              </span>
              <span className="rounded-full bg-[#B91C1C]/12 px-2.5 py-0.5 text-[11px] font-bold text-[#B91C1C]">
                存在短板与安全隐患
              </span>
            </div>
            <pre className="whitespace-pre-wrap rounded-xl bg-white p-3 font-sans text-xs leading-relaxed text-[#5C6B68] border border-[rgba(27,42,41,0.06)]">
              {current.generalAI.response}
            </pre>
            <ul className="space-y-1.5">
              {current.generalAI.flaws.map((f, i) => (
                <li key={i} className="flex items-start gap-2 text-xs text-[#8E1B1B]">
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#B91C1C]" aria-hidden="true" />
                  <span>{f}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-2xl border border-[#2D6A4F]/25 bg-[#2D6A4F]/5 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="font-editorial text-sm font-bold text-[#2D6A4F]">
                童融智评专用工作台
              </span>
              <span className="rounded-full bg-[#2D6A4F]/15 px-2.5 py-0.5 text-[11px] font-bold text-[#2D6A4F]">
                循证 · 合规 · 可切片打印
              </span>
            </div>
            <div className="rounded-xl bg-white p-3 text-xs font-semibold leading-relaxed text-[#1B2A29] border border-[#2D6A4F]/15">
              {current.tongrong.previewSummary}
            </div>
            <ul className="space-y-2">
              {current.tongrong.highlights.map((h, i) => (
                <li key={i} className="flex items-start gap-2 text-xs text-[#1B2A29]">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#2D6A4F]" aria-hidden="true" />
                  <span>{h}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section className="atelier-card rounded-3xl p-5">
        <h3 className="font-editorial mb-3 text-base font-bold text-[#1B2A29]">
          六维度能力对照矩阵
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[rgba(27,42,41,0.1)] text-[#5C6B68]">
                <th className="py-3 pr-4 font-bold">能力维度</th>
                <th className="px-4 py-3 font-bold text-[#B91C1C]">普通通用大模型</th>
                <th className="py-3 pl-4 font-bold text-[#2D6A4F]">童融智评智能体</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[rgba(27,42,41,0.06)]">
              {matrix.map((row) => (
                <tr key={row.dimension}>
                  <td className="py-3 pr-4 font-bold text-[#1B2A29]">{row.dimension}</td>
                  <td className="px-4 py-3 text-[#5C6B68]">{row.generalAI}</td>
                  <td className="py-3 pl-4 font-medium text-[#1B2A29]">{row.tongrong}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
