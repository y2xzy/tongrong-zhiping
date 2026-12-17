import React, { useState } from 'react';
import demoCases from '@shared/data/demo_cases.json';
import type { AgeGroup } from '@shared/types';
import { ArrowRight, CheckCircle2, XCircle } from 'lucide-react';

interface ComparisonLabViewProps {
  onRunSampleInWorkspace: (prompt: string, ageGroup: AgeGroup) => void;
}

export const ComparisonLabView: React.FC<ComparisonLabViewProps> = ({
  onRunSampleInWorkspace
}) => {
  const cases = demoCases.comparisonCases as Array<{
    id: string;
    ageGroup: AgeGroup;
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

  const handleLaunchInWorkspace = () => {
    if (current.id === 'cmp-lesson') {
      onRunSampleInWorkspace(
        '《小班科学活动：认识红色和黄色》\n活动目标：1.认识红色和黄色并大声说出名字；2.按颜色分塑料小纽扣。\n活动准备：红黄小塑料纽扣若干盒。\n活动过程：老师讲解色卡10分钟，要求安静坐好回答；每桌一盒纽扣自己抓着分颜色；表扬最响的小朋友。',
        current.ageGroup
      );
    } else if (current.id === 'cmp-observation') {
      onRunSampleInWorkspace(
        '4岁小宇总自己反复排积木轮子，持续15分钟。老师叫名字两次没抬头，同伴拿他积木就大哭推人，家长之前偷偷问是不是自闭症，我也好焦虑不知道怎么教。',
        current.ageGroup
      );
    } else {
      onRunSampleInWorkspace(
        '根据小班科学《认识红色和黄色》教案，帮我设计一款防误吞低成本 3D 打印玩教具图纸。',
        current.ageGroup
      );
    }
  };

  return (
    <div className="animate-gentle-up space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-[rgba(28,43,37,0.08)] pb-4">
        <div>
          <span className="text-[12.5px] font-bold tracking-wide text-[#C96432]">
            专用智能体不可替代性对照
          </span>
          <h2 className="font-editorial mt-0.5 text-2xl font-bold text-[#1C2B25]">
            通用大模型 vs 童融智评专用智能体
          </h2>
          <p className="mt-1 text-[13.5px] text-[#53635C]">
            同一份乡村幼师原始输入下的输出差异：循证溯源、医学诊断红线与 3D 玩教具工程闭环
          </p>
        </div>

        <button
          type="button"
          onClick={handleLaunchInWorkspace}
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#2B6E57] px-4 text-[13.5px] font-semibold text-white hover:bg-[#215744]"
        >
          在工作台实测此案例
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <section className="surface-card rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap gap-2">
          {cases.map((c) => (
            <button
              key={c.id}
              type="button"
              aria-pressed={c.id === activeCaseId}
              onClick={() => setActiveCaseId(c.id)}
              className={`min-h-[38px] rounded-xl px-4 text-[13px] font-semibold transition-all ${
                c.id === activeCaseId
                  ? 'bg-[#2B6E57] text-white'
                  : 'bg-[#F5F1E7] text-[#1C2B25] hover:bg-[#EAE4D7]'
              }`}
            >
              {c.title}
            </button>
          ))}
        </div>

        <div className="surface-soft rounded-xl p-4 text-[14px] leading-relaxed">
          <strong className="text-[#C96432]">乡村幼师同一输入：</strong>
          <span className="text-[#1C2B25]">{current.userPrompt}</span>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-2xl border border-[#B91C1C]/20 bg-[#FEF2F2]/60 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="font-editorial text-[15px] font-bold text-[#B91C1C]">
                {current.generalAI.modelLabel}
              </span>
              <span className="rounded-md bg-[#FEE2E2] px-2.5 py-0.5 text-[12px] font-semibold text-[#B91C1C]">
                存在短板与安全隐患
              </span>
            </div>
            <pre className="whitespace-pre-wrap rounded-xl bg-white p-3.5 font-sans text-[13.5px] leading-relaxed text-[#53635C] border border-[rgba(28,43,37,0.06)]">
              {current.generalAI.response}
            </pre>
            <ul className="space-y-1.5">
              {current.generalAI.flaws.map((f, i) => (
                <li key={i} className="flex items-start gap-2 text-[13.5px] text-[#8E1B1B]">
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#B91C1C]" aria-hidden="true" />
                  <span>{f}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-2xl border border-[#2B6E57]/25 bg-[#E5F2EC]/55 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="font-editorial text-[15px] font-bold text-[#2B6E57]">
                童融智评专用工作台
              </span>
              <span className="rounded-md bg-[#E5F2EC] px-2.5 py-0.5 text-[12px] font-semibold text-[#2B6E57]">
                循证 · 合规 · 可切片打印
              </span>
            </div>
            <div className="rounded-xl bg-white p-3.5 text-[13.5px] font-semibold leading-relaxed text-[#1C2B25] border border-[#2B6E57]/15">
              {current.tongrong.previewSummary}
            </div>
            <ul className="space-y-2">
              {current.tongrong.highlights.map((h, i) => (
                <li key={i} className="flex items-start gap-2 text-[13.5px] text-[#1C2B25]">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#2B6E57]" aria-hidden="true" />
                  <span>{h}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section className="surface-card rounded-2xl p-5">
        <h3 className="font-editorial mb-3 text-[16px] font-bold text-[#1C2B25]">
          六维度能力对照矩阵
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[13.5px]">
            <thead>
              <tr className="border-b border-[rgba(28,43,37,0.1)] text-[#53635C]">
                <th scope="col" className="py-3 pr-4 font-bold">能力维度</th>
                <th scope="col" className="px-4 py-3 font-bold text-[#B91C1C]">普通通用大模型</th>
                <th scope="col" className="py-3 pl-4 font-bold text-[#2B6E57]">童融智评智能体</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[rgba(28,43,37,0.06)]">
              {matrix.map((row) => (
                <tr key={row.dimension}>
                  <th scope="row" className="py-3 pr-4 font-bold text-[#1C2B25]">{row.dimension}</th>
                  <td className="px-4 py-3 text-[#53635C]">{row.generalAI}</td>
                  <td className="py-3 pl-4 font-medium text-[#1C2B25]">{row.tongrong}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
