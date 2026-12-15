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

const SHORT_STAGE_LABELS: Record<number, string> = {
  1: '1. 要素抽取',
  2: '2. 循证检索',
  3: '3. 方案生成',
  4: '4. 伦理安全校验'
};

export const PipelineTrace: React.FC<PipelineTraceProps> = ({
  stages,
  citations = [],
  ethicsLog = [],
  modeUsed,
  fallbackReason
}) => {
  const [expanded, setExpanded] = useState(false);

  if (stages.length === 0) return null;

  const byStage = new Map<number, AgentStageEvent>();
  for (const s of stages) {
    byStage.set(s.stage, s);
  }
  const ordered = [1, 2, 3, 4].map((num) => byStage.get(num)).filter(Boolean) as AgentStageEvent[];

  return (
    <section
      aria-label="智能体推理过程丝带"
      className="no-print atelier-card rounded-2xl px-4 py-2.5 transition-all"
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#1B2A29]">
            <ShieldCheck className="h-4 w-4 text-[#2D6A4F]" aria-hidden="true" />
            推理脉络
          </span>

          <div className="flex flex-wrap items-center gap-1.5">
            {ordered.map((st) => {
              const isRunning = st.status === 'running';
              const isWarn = st.status === 'warn';
              return (
                <span
                  key={st.stage}
                  title={st.summary}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                    isWarn
                      ? 'bg-[#B7791F]/12 text-[#8E5B10]'
                      : isRunning
                        ? 'bg-[#C85A32]/12 text-[#C85A32]'
                        : 'bg-[#2D6A4F]/10 text-[#2D6A4F]'
                  }`}
                >
                  {isRunning ? (
                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                  ) : isWarn ? (
                    <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                  ) : (
                    <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                  )}
                  {SHORT_STAGE_LABELS[st.stage] ?? st.name}
                </span>
              );
            })}
          </div>

          {modeUsed && (
            <span className="rounded-full bg-[#EDE8DC] px-2.5 py-0.5 text-[11px] font-medium text-[#5C6B68]">
              {modeUsed === 'live' ? 'DeepSeek 实时引擎' : '园本离线循证引擎'}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex min-h-[32px] items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold text-[#5C6B68] hover:bg-[#EDE8DC]/60 hover:text-[#1B2A29]"
        >
          <span className="tabular-nums">
            依据 {citations.length} 条 · 合规拦截 {ethicsLog.length} 项
          </span>
          {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
      </div>

      {fallbackReason && (
        <div className="mt-2 rounded-xl bg-[#B7791F]/10 px-3 py-1.5 text-xs text-[#8E5B10]">
          连接提示：{fallbackReason}
        </div>
      )}

      {expanded && (
        <div className="atelier-enter mt-3 space-y-3 border-t border-[rgba(27,42,41,0.08)] pt-3">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {ordered.map((st) => (
              <div key={st.stage} className="atelier-card-soft rounded-xl p-2.5 text-xs">
                <div className="font-semibold text-[#1B2A29]">{st.name}</div>
                <p className="mt-1 text-[11px] leading-relaxed text-[#5C6B68]">{st.summary}</p>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div>
              <h4 className="text-xs font-bold text-[#2D6A4F]">权威知识库命中溯源</h4>
              <ul className="mt-1.5 space-y-1.5">
                {citations.map((c) => (
                  <li key={c.id} className="atelier-card-soft rounded-xl p-2.5 text-xs">
                    <div className="font-semibold text-[#1B2A29]">
                      <span className="tabular-nums text-[#2D6A4F]">[{c.id}]</span> {c.title}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[#5C6B68]">{c.source}</div>
                    <p className="mt-1 text-[11px] leading-relaxed text-[#1B2A29]/85">{c.content}</p>
                  </li>
                ))}
              </ul>
            </div>

            <div>
              <h4 className="text-xs font-bold text-[#C85A32]">教育伦理与非诊断合规审计</h4>
              {ethicsLog.length === 0 ? (
                <div className="mt-1.5 rounded-xl border border-[#2D6A4F]/20 bg-[#2D6A4F]/6 p-3 text-xs text-[#2D6A4F]">
                  全程未触发临床医学诊断禁用词，已自动附带《教育观察与非诊断声明》。
                </div>
              ) : (
                <ul className="mt-1.5 space-y-1.5">
                  {ethicsLog.map((item, idx) => (
                    <li
                      key={idx}
                      className="rounded-xl border border-[#C85A32]/25 bg-[#C85A32]/6 p-2.5 text-xs"
                    >
                      <div className="font-semibold text-[#B91C1C]">已拦截：「{item.original}」</div>
                      <div className="mt-0.5 text-[#2D6A4F]">已转为：「{item.replacement}」</div>
                      <div className="mt-0.5 text-[11px] text-[#5C6B68]">{item.reason}</div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
