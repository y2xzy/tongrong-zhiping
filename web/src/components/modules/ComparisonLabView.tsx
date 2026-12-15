import React, { useState } from 'react';
import demoCases from '@shared/data/demo_cases.json';
import { CheckCircle2, Scale, XCircle } from 'lucide-react';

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
    <div className="space-y-5">
      <section className="rounded-2xl border border-[#E7E2D8] bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E7E2D8] pb-3">
          <div className="flex items-center gap-2.5">
            <Scale className="h-5 w-5 text-[#155E63]" aria-hidden="true" />
            <div>
              <h2 className="text-lg font-bold text-[#1C252C]">
                「普通通用 AI vs 童融智评智能体」短板对比实验室
              </h2>
              <p className="text-xs text-[#52606D]">
                直击评委“和直接问豆包/DeepSeek 有什么区别”的拷问，覆盖融合教案、游戏观察与 3D 玩教具三大核心场景
              </p>
            </div>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          {cases.map((c) => (
            <button
              key={c.id}
              type="button"
              aria-pressed={c.id === activeCaseId}
              onClick={() => setActiveCaseId(c.id)}
              className={`min-h-[40px] rounded-xl border px-4 py-1.5 text-xs font-bold ${
                c.id === activeCaseId
                  ? 'border-[#155E63] bg-[#155E63] text-white'
                  : 'border-[#E7E2D8] bg-[#FAF8F4] text-[#1C252C]'
              }`}
            >
              {c.title}
            </button>
          ))}
        </div>

        <div className="mt-4 rounded-xl border border-[#E7E2D8] bg-[#FAF8F4] p-3.5 text-xs">
          <strong className="text-[#155E63]">同一乡村幼师输入：</strong>
          <span className="text-[#1C252C]">{current.userPrompt}</span>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          {/* General AI */}
          <div className="rounded-2xl border border-rose-200 bg-rose-50/40 p-4">
            <div className="flex items-center justify-between">
              <span className="text-sm font-bold text-rose-900">{current.generalAI.modelLabel}</span>
              <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-[11px] font-bold text-rose-800">
                存在明显短板与安全风险
              </span>
            </div>
            <pre className="mt-2.5 whitespace-pre-wrap rounded-xl border border-rose-200 bg-white p-3 font-sans text-xs leading-relaxed text-[#334155]">
              {current.generalAI.response}
            </pre>
            <ul className="mt-3 space-y-1.5">
              {current.generalAI.flaws.map((f, i) => (
                <li key={i} className="flex items-start gap-1.5 text-xs text-rose-800">
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" aria-hidden="true" />
                  <span>{f}</span>
                </li>
              ))}
            </ul>
          </div>

          {/* TongRongZhiPing */}
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4">
            <div className="flex items-center justify-between">
              <span className="text-sm font-bold text-emerald-900">「童融智评」专用融合教育智能体</span>
              <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800">
                循证 · 合规 · 闭环可打印
              </span>
            </div>
            <div className="mt-2.5 rounded-xl border border-emerald-200 bg-white p-3 text-xs font-semibold leading-relaxed text-[#155E63]">
              {current.tongrong.previewSummary}
            </div>
            <ul className="mt-3 space-y-2">
              {current.tongrong.highlights.map((h, i) => (
                <li key={i} className="flex items-start gap-1.5 text-xs text-emerald-900">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
                  <span>{h}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* 6-Dimension Comparison Table */}
      <section className="rounded-2xl border border-[#E7E2D8] bg-white p-5 shadow-xs">
        <h3 className="mb-3 text-base font-bold text-[#1C252C]">六维度专业能力对照矩阵</h3>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[#E7E2D8] bg-[#FAF8F4] text-[#1C252C]">
                <th className="p-3 font-bold">对比维度</th>
                <th className="p-3 font-bold text-rose-800">普通通用 AI（直接问豆包/原生大模型）</th>
                <th className="p-3 font-bold text-[#155E63]">童融智评（本项目智能体）</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E7E2D8]">
              {matrix.map((row) => (
                <tr key={row.dimension}>
                  <td className="p-3 font-bold text-[#1C252C]">{row.dimension}</td>
                  <td className="p-3 text-[#52606D]">{row.generalAI}</td>
                  <td className="p-3 font-medium text-[#155E63]">{row.tongrong}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
