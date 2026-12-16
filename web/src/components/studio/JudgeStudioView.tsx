import React, { useState } from 'react';
import { MODULE_REGISTRY } from '@shared/modules/registry';
import type { CustomPromptMap, InteractionLogEntry, KnowledgeEntry, LLMConfig } from '@shared/types';
import { PanelLeftOpen, Printer, Scale, SlidersHorizontal, Sparkles } from 'lucide-react';
import { AgentStudioView } from '../modules/AgentStudioView';
import { ComparisonLabView } from '../modules/ComparisonLabView';

interface JudgeStudioViewProps {
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
  llmConfig: LLMConfig;
  customPrompts: CustomPromptMap;
  onUpdatePrompts: (next: CustomPromptMap) => void;
  customKnowledge: KnowledgeEntry[];
  onUpdateKnowledge: (next: KnowledgeEntry[]) => void;
  interactionLogs: InteractionLogEntry[];
  onOpenSettings: () => void;
}

export const JudgeStudioView: React.FC<JudgeStudioViewProps> = ({
  sidebarOpen,
  onOpenSidebar,
  llmConfig,
  customPrompts,
  onUpdatePrompts,
  customKnowledge,
  onUpdateKnowledge,
  interactionLogs,
  onOpenSettings
}) => {
  const [tab, setTab] = useState<'studio' | 'compare'>('studio');
  const plannedItems = MODULE_REGISTRY.filter((m) => m.status === 'planned');

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col bg-[#FAF9F6]">
      <header className="no-print flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[rgba(24,34,32,0.06)] px-4 sm:px-6">
        <div className="flex items-center gap-2.5 min-w-0">
          {!sidebarOpen && (
            <button
              type="button"
              onClick={onOpenSidebar}
              aria-label="展开历史对话栏"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[#52605D] hover:bg-[#EDEAE2] hover:text-[#182220]"
            >
              <PanelLeftOpen className="h-5 w-5" aria-hidden="true" />
            </button>
          )}
          <h1 className="truncate text-[15px] font-semibold text-[#182220]">
            教研配置与评委实操佐证后台
          </h1>
        </div>

        <div className="inline-flex rounded-full bg-[#EFECE5] p-1">
          <button
            type="button"
            aria-pressed={tab === 'studio'}
            onClick={() => setTab('studio')}
            className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-3.5 text-[13px] font-semibold transition-all ${
              tab === 'studio' ? 'bg-white text-[#182220] shadow-2xs' : 'text-[#52605D]'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            提示词 · 知识库 · 佐证包
          </button>
          <button
            type="button"
            aria-pressed={tab === 'compare'}
            onClick={() => setTab('compare')}
            className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-3.5 text-[13px] font-semibold transition-all ${
              tab === 'compare' ? 'bg-white text-[#182220] shadow-2xs' : 'text-[#52605D]'
            }`}
          >
            <Scale className="h-3.5 w-3.5" aria-hidden="true" />
            通用 AI 对照实验
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
        <div className="mx-auto max-w-[1060px] space-y-8">
          {tab === 'studio' ? (
            <AgentStudioView
              llmConfig={llmConfig}
              customPrompts={customPrompts}
              onUpdatePrompts={onUpdatePrompts}
              customKnowledge={customKnowledge}
              onUpdateKnowledge={onUpdateKnowledge}
              interactionLogs={interactionLogs}
              onOpenSettings={onOpenSettings}
            />
          ) : (
            <ComparisonLabView />
          )}

          {/* Low-key V2 Future Extension Roadmap Note */}
          <section className="surface-soft rounded-2xl p-5 space-y-2.5">
            <div className="text-[13.5px] font-bold text-[#52605D]">
              后续二期（V2）可扩展模块预留接口（已通过注册表解耦，V1 暂不启用）
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {plannedItems.map((item) => (
                <div
                  key={item.id}
                  className="flex items-start gap-3 rounded-xl bg-white p-3.5 border border-[rgba(24,34,32,0.06)]"
                >
                  {item.id === 'digital-human-lessons' ? (
                    <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-[#C2572E]" aria-hidden="true" />
                  ) : (
                    <Printer className="mt-0.5 h-4 w-4 shrink-0 text-[#1E5641]" aria-hidden="true" />
                  )}
                  <div className="text-[13.5px]">
                    <div className="font-semibold text-[#182220]">{item.title}</div>
                    <p className="mt-0.5 text-[#52605D]">{item.description}</p>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
