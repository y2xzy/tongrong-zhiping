import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronUp, Loader2, ShieldCheck } from 'lucide-react';
import type { AgentStageEvent, EthicsLogItem, KnowledgeEntry } from '@shared/types';

interface PipelineTraceProps {
  stages: AgentStageEvent[];
  citations?: KnowledgeEntry[];
  ethicsLog?: EthicsLogItem[];
  modeUsed?: 'live' | 'offline';
  fallbackReason?: string;
}

export const PipelineTrace: React.FC<PipelineTraceProps> = ({
  stages,
  citations = [],
  ethicsLog = [],
  modeUsed,
  fallbackReason
}) => {
  const [expanded, setExpanded] = useState(false);

  if (stages.length === 0) return null;

  // Deduplicate latest state per stage 1..4
  const byStage = new Map<number, AgentStageEvent>();
  for (const s of stages) {
    byStage.set(s.stage, s);
  }
  const ordered = [1, 2, 3, 4].map((num) => byStage.get(num)).filter(Boolean) as AgentStageEvent[];

  return (
    <section
      aria-label="智能体四阶段运行追踪"
      className="no-print rounded-2xl border border-[#E7E2D8] bg-white p-4 shadow-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-[#155E63]" aria-hidden="true" />
          <h3 className="text-sm font-bold text-[#1C252C]">四阶段 Agent 推理与合规追踪</h3>
          {modeUsed && (
            <span
              className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                modeUsed === 'live'
                  ? 'bg-emerald-100 text-emerald-800'
                  : 'bg-amber-100 text-amber-800'
              }`}
            >
              {modeUsed === 'live' ? 'DeepSeek 在线推理' : '本地同构高仿真引擎'}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-[#E7E2D8] px-2.5 py-1 text-xs font-semibold text-[#52606D] hover:bg-[#FAF8F4]"
        >
          {expanded ? '收起溯源依据' : `展开溯源依据 (${citations.length}) 与质检日志 (${ethicsLog.length})`}
          {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
      </div>

      {fallbackReason && (
        <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-800">
          自动降级说明：{fallbackReason}
        </div>
      )}

      <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {ordered.map((st) => {
          const isRunning = st.status === 'running';
          const isWarn = st.status === 'warn';
          return (
            <div
              key={st.stage}
              className={`rounded-xl border p-2.5 text-xs ${
                isWarn
                  ? 'border-amber-200 bg-amber-50/70'
                  : isRunning
                    ? 'border-[#155E63]/40 bg-[#155E63]/5'
                    : 'border-emerald-200 bg-emerald-50/60'
              }`}
            >
              <div className="flex items-center gap-1.5 font-bold text-[#1C252C]">
                {isRunning ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#155E63]" aria-hidden="true" />
                ) : isWarn ? (
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-600" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                )}
                <span className="truncate">{st.name}</span>
              </div>
              <p className="mt-1 line-clamp-2 text-[#52606D]">{st.summary}</p>
            </div>
          );
        })}
      </div>

      {expanded && (
        <div className="mt-3 grid grid-cols-1 gap-3 border-t border-[#E7E2D8] pt-3 md:grid-cols-2">
          <div>
            <h4 className="text-xs font-bold text-[#155E63]">Stage 2 · 本地 Hybrid RAG 命中依据</h4>
            <ul className="mt-1.5 space-y-1.5">
              {citations.map((c) => (
                <li key={c.id} className="rounded-lg border border-[#E7E2D8] bg-[#FAF8F4] p-2 text-xs">
                  <div className="font-semibold text-[#1C252C]">
                    [{c.id}] {c.title}
                  </div>
                  <div className="text-[11px] text-[#52606D]">{c.source}</div>
                  <p className="mt-0.5 text-[#334155]">{c.content}</p>
                </li>
              ))}
            </ul>
          </div>

          <div>
            <h4 className="text-xs font-bold text-[#155E63]">Stage 4 · 教育伦理与非诊断拦截日志</h4>
            {ethicsLog.length === 0 ? (
              <div className="mt-1.5 rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 text-xs text-emerald-800">
                本次生成全程未出现临床医学诊断或歧视性用词，已自动附带《教育伦理与非诊断声明》。
              </div>
            ) : (
              <ul className="mt-1.5 space-y-1.5">
                {ethicsLog.map((item, idx) => (
                  <li key={idx} className="rounded-lg border border-rose-200 bg-rose-50 p-2 text-xs">
                    <div className="font-semibold text-rose-800">
                      已拦截禁用词：「{item.original}」
                    </div>
                    <div className="mt-0.5 text-emerald-800">
                      合规替换为：「{item.replacement}」
                    </div>
                    <div className="mt-0.5 text-[11px] text-[#52606D]">原因：{item.reason}</div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
