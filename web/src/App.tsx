import React, { useEffect, useState } from 'react';
import { MODULE_REGISTRY } from '@shared/modules/registry';
import type {
  ChildArchiveRecord,
  CustomPromptMap,
  InteractionLogEntry,
  KnowledgeEntry,
  LLMConfig,
  ModuleId,
  Toy3DInput
} from '@shared/types';
import {
  BookOpenCheck,
  Box,
  ClipboardCheck,
  Printer,
  QrCode,
  Scale,
  Settings,
  SlidersHorizontal,
  Sparkles
} from 'lucide-react';
import { testBackendHealth } from './lib/agentClient';
import {
  loadChildArchives,
  loadCustomKnowledge,
  loadCustomPrompts,
  loadInteractionLogs,
  loadLLMConfig,
  saveChildArchives,
  saveCustomKnowledge,
  saveCustomPrompts,
  saveInteractionLogs,
  saveLLMConfig
} from './lib/storage';
import { SettingsModal } from './components/common/SettingsModal';
import { AgentStudioView } from './components/modules/AgentStudioView';
import { ComparisonLabView } from './components/modules/ComparisonLabView';
import { LessonOptimizerView } from './components/modules/LessonOptimizerView';
import { ObservationTrackerView } from './components/modules/ObservationTrackerView';
import { Toy3DStudioView } from './components/modules/Toy3DStudioView';

const ICON_MAP: Record<string, React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>> = {
  BookOpenCheck,
  ClipboardCheck,
  Box,
  SlidersHorizontal,
  Scale,
  Sparkles,
  Printer
};

export const App: React.FC = () => {
  const [activeModule, setActiveModule] = useState<ModuleId>('lesson-optimizer');
  const [llmConfig, setLlmConfig] = useState<LLMConfig>(() => loadLLMConfig());
  const [customPrompts, setCustomPrompts] = useState<CustomPromptMap>(() => loadCustomPrompts());
  const [customKnowledge, setCustomKnowledge] = useState<KnowledgeEntry[]>(() => loadCustomKnowledge());
  const [archives, setArchives] = useState<ChildArchiveRecord[]>(() => loadChildArchives());
  const [interactionLogs, setInteractionLogs] = useState<InteractionLogEntry[]>(() => loadInteractionLogs());

  const [handoffBrief, setHandoffBrief] = useState<Toy3DInput | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [hasServerKey, setHasServerKey] = useState(false);

  useEffect(() => {
    void testBackendHealth().then((info) => {
      setHasServerKey(info.hasServerDeepSeekKey);
      if (info.hasServerDeepSeekKey && !localStorage.getItem('trzp_llm_config_v1')) {
        const autoLive: LLMConfig = {
          ...llmConfig,
          mode: 'live',
          model: info.defaultModel
        };
        setLlmConfig(autoLive);
        saveLLMConfig(autoLive);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSaveConfig = (next: LLMConfig) => {
    setLlmConfig(next);
    saveLLMConfig(next);
  };

  const handleUpdatePrompts = (next: CustomPromptMap) => {
    setCustomPrompts(next);
    saveCustomPrompts(next);
  };

  const handleUpdateKnowledge = (next: KnowledgeEntry[]) => {
    setCustomKnowledge(next);
    saveCustomKnowledge(next);
  };

  const handleSaveArchive = (rec: ChildArchiveRecord) => {
    const next = [...archives, rec];
    setArchives(next);
    saveChildArchives(next);
  };

  const handleLogInteraction = (entry: InteractionLogEntry) => {
    const next = [entry, ...interactionLogs].slice(0, 30);
    setInteractionLogs(next);
    saveInteractionLogs(next);
  };

  const handleSendToToyStudio = (brief: Toy3DInput) => {
    setHandoffBrief(brief);
    setActiveModule('toy-3d-studio');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const activeItems = MODULE_REGISTRY.filter((m) => m.status === 'active');
  const plannedItems = MODULE_REGISTRY.filter((m) => m.status === 'planned');

  return (
    <div className="min-h-screen bg-[#FAF8F4] text-[#1C252C]">
      {/* Top Bar */}
      <header className="no-print sticky top-0 z-30 border-b border-[#E7E2D8] bg-white/95 backdrop-blur-xs">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#155E63] text-white shadow-xs">
              <Sparkles className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-base font-extrabold tracking-tight text-[#1C252C] sm:text-lg">
                  童融智评
                </h1>
                <span className="rounded-full bg-[#E6F4F1] px-2.5 py-0.5 text-[11px] font-bold text-[#155E63]">
                  乡村普惠幼儿园融合教育 AI 智能体工作台
                </span>
              </div>
              <p className="hidden text-xs text-[#52606D] sm:block">
                课前融合备课 → 课后游戏观察追踪 → 教案直出低成本 3D 玩教具图纸（海南琼台师范赛道一）
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span
              className={`hidden rounded-full px-3 py-1 text-xs font-bold md:inline-block ${
                llmConfig.mode === 'live' && (llmConfig.apiKey || hasServerKey)
                  ? 'bg-emerald-100 text-emerald-800'
                  : 'bg-amber-100 text-amber-900'
              }`}
            >
              {llmConfig.mode === 'live' && (llmConfig.apiKey || hasServerKey)
                ? `在线大模型：${llmConfig.model}`
                : '离线高仿真引擎（零配置可用）'}
            </span>

            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-[#E7E2D8] bg-[#FAF8F4] px-3 py-1.5 text-xs font-bold text-[#1C252C] hover:border-[#155E63]"
            >
              <Settings className="h-4 w-4 text-[#155E63]" aria-hidden="true" />
              <span className="hidden sm:inline">DeepSeek 配置</span>
              <QrCode className="h-4 w-4 text-[#D97706]" aria-hidden="true" />
              <span className="hidden sm:inline">/ 二维码</span>
            </button>
          </div>
        </div>

        {/* Mobile horizontal nav */}
        <nav aria-label="移动端模块切换" className="flex gap-2 overflow-x-auto border-t border-[#E7E2D8] px-4 py-2 lg:hidden">
          {activeItems.map((item) => {
            const Icon = ICON_MAP[item.iconName] ?? Sparkles;
            const selected = activeModule === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={selected ? 'page' : undefined}
                onClick={() => setActiveModule(item.id as ModuleId)}
                className={`inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold ${
                  selected
                    ? 'border-[#155E63] bg-[#155E63] text-white'
                    : 'border-[#E7E2D8] bg-white text-[#1C252C]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden={true} />
                {item.title}
              </button>
            );
          })}
        </nav>
      </header>

      {/* Body shell */}
      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 px-4 py-5 lg:grid-cols-12">
        {/* Desktop Sidebar */}
        <aside className="no-print hidden lg:col-span-3 lg:block">
          <div className="sticky top-24 space-y-4">
            <nav aria-label="核心模块与工坊导航" className="rounded-2xl border border-[#E7E2D8] bg-white p-3 shadow-xs space-y-1.5">
              <div className="px-2 py-1 text-[11px] font-bold uppercase tracking-wider text-[#52606D]">
                三大核心功能闭环
              </div>
              {activeItems.slice(0, 3).map((item) => {
                const Icon = ICON_MAP[item.iconName] ?? Sparkles;
                const selected = activeModule === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={selected ? 'page' : undefined}
                    onClick={() => setActiveModule(item.id as ModuleId)}
                    className={`flex w-full items-start gap-2.5 rounded-xl p-2.5 text-left transition-colors ${
                      selected
                        ? 'bg-[#155E63] text-white shadow-xs'
                        : 'text-[#1C252C] hover:bg-[#FAF8F4]'
                    }`}
                  >
                    <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden={true} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-bold">
                        <span className="truncate">{item.title}</span>
                      </div>
                      <div className={`mt-0.5 text-[11px] ${selected ? 'text-white/85' : 'text-[#52606D]'}`}>
                        {item.stageTag}
                      </div>
                    </div>
                  </button>
                );
              })}

              <div className="mt-3 border-t border-[#E7E2D8] px-2 pt-3 pb-1 text-[11px] font-bold uppercase tracking-wider text-[#52606D]">
                大赛实操佐证与对比
              </div>
              {activeItems.slice(3).map((item) => {
                const Icon = ICON_MAP[item.iconName] ?? Sparkles;
                const selected = activeModule === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={selected ? 'page' : undefined}
                    onClick={() => setActiveModule(item.id as ModuleId)}
                    className={`flex w-full items-start gap-2.5 rounded-xl p-2.5 text-left transition-colors ${
                      selected
                        ? 'bg-[#155E63] text-white shadow-xs'
                        : 'text-[#1C252C] hover:bg-[#FAF8F4]'
                    }`}
                  >
                    <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden={true} />
                    <div className="min-w-0">
                      <div className="text-xs font-bold">{item.title}</div>
                      <div className={`mt-0.5 text-[11px] ${selected ? 'text-white/85' : 'text-[#52606D]'}`}>
                        {item.stageTag}
                      </div>
                    </div>
                  </button>
                );
              })}
            </nav>

            {/* Planned Extensible Slots */}
            <div className="rounded-2xl border border-dashed border-[#CBD5E1] bg-white/70 p-3.5 space-y-2">
              <div className="text-[11px] font-bold text-[#52606D]">
                架构预留扩展位（V2 后续迭代插槽）
              </div>
              {plannedItems.map((p) => {
                const Icon = ICON_MAP[p.iconName] ?? Sparkles;
                return (
                  <div key={p.id} className="flex items-start gap-2 rounded-xl bg-[#FAF8F4] p-2 text-xs text-[#64748B]">
                    <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden={true} />
                    <div>
                      <div className="font-semibold text-[#475569]">{p.title}</div>
                      <div className="text-[11px]">{p.subtitle}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </aside>

        {/* Main Workspace */}
        <main className="lg:col-span-9">
          {activeModule === 'lesson-optimizer' && (
            <LessonOptimizerView
              llmConfig={llmConfig}
              customPrompts={customPrompts}
              customKnowledge={customKnowledge}
              onLogInteraction={handleLogInteraction}
              onSendToToyStudio={handleSendToToyStudio}
            />
          )}

          {activeModule === 'observation-tracker' && (
            <ObservationTrackerView
              llmConfig={llmConfig}
              customPrompts={customPrompts}
              customKnowledge={customKnowledge}
              archives={archives}
              onSaveArchive={handleSaveArchive}
              onLogInteraction={handleLogInteraction}
              onSendToToyStudio={handleSendToToyStudio}
            />
          )}

          {activeModule === 'toy-3d-studio' && (
            <Toy3DStudioView
              llmConfig={llmConfig}
              customPrompts={customPrompts}
              customKnowledge={customKnowledge}
              handoffBrief={handoffBrief}
              onClearHandoff={() => setHandoffBrief(null)}
              onLogInteraction={handleLogInteraction}
            />
          )}

          {activeModule === 'agent-studio' && (
            <AgentStudioView
              llmConfig={llmConfig}
              customPrompts={customPrompts}
              onUpdatePrompts={handleUpdatePrompts}
              customKnowledge={customKnowledge}
              onUpdateKnowledge={handleUpdateKnowledge}
              interactionLogs={interactionLogs}
              onOpenSettings={() => setSettingsOpen(true)}
            />
          )}

          {activeModule === 'comparison-lab' && <ComparisonLabView />}
        </main>
      </div>

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        config={llmConfig}
        onSave={handleSaveConfig}
        hasServerKey={hasServerKey}
      />
    </div>
  );
};

export default App;
