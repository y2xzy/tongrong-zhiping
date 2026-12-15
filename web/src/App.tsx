import React, { Suspense, lazy, useEffect, useState } from 'react';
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
  Loader2,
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
import { BrandMark } from './components/common/BrandMark';
import { SettingsModal } from './components/common/SettingsModal';
import { LessonOptimizerView } from './components/modules/LessonOptimizerView';
import { ObservationTrackerView } from './components/modules/ObservationTrackerView';

const Toy3DStudioView = lazy(() =>
  import('./components/modules/Toy3DStudioView').then((m) => ({ default: m.Toy3DStudioView }))
);
const AgentStudioView = lazy(() =>
  import('./components/modules/AgentStudioView').then((m) => ({ default: m.AgentStudioView }))
);
const ComparisonLabView = lazy(() =>
  import('./components/modules/ComparisonLabView').then((m) => ({ default: m.ComparisonLabView }))
);

const ICON_MAP: Record<string, React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>> = {
  BookOpenCheck,
  ClipboardCheck,
  Box,
  SlidersHorizontal,
  Scale,
  Sparkles,
  Printer
};

const NAV_SHORT_TITLES: Record<string, string> = {
  'lesson-optimizer': '融合备课优化',
  'observation-tracker': '游戏观察与追踪',
  'toy-3d-studio': '3D 玩教具工坊',
  'agent-studio': '提示词与知识库',
  'comparison-lab': '通用 AI 对照',
  'digital-human-lessons': '教学 IP 数字人',
  'printer-direct-link': '打印机局域直连'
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
  const isLive = llmConfig.mode === 'live' && Boolean(llmConfig.apiKey || hasServerKey);

  return (
    <div className="min-h-screen text-[#1B2A29] lg:flex">
      {/* Desktop Fixed Atelier Sidebar */}
      <aside className="no-print hidden lg:flex lg:w-[252px] lg:shrink-0 lg:flex-col lg:justify-between lg:border-r lg:border-[rgba(27,42,41,0.08)] lg:bg-[#FFFEFB]/85 lg:backdrop-blur-md lg:sticky lg:top-0 lg:h-screen">
        <div className="p-5 space-y-6 overflow-y-auto">
          {/* Brand Header */}
          <div className="flex items-center gap-3">
            <BrandMark className="h-10 w-10 shrink-0" />
            <div>
              <h1 className="font-editorial text-lg font-bold tracking-tight text-[#1B2A29]">
                童融智评
              </h1>
              <p className="text-[11px] font-medium text-[#5C6B68]">
                乡村普惠学前融合工作台
              </p>
            </div>
          </div>

          {/* Primary Nav */}
          <nav aria-label="主导航" className="space-y-5">
            <div className="space-y-1">
              <div className="px-2.5 pb-1 text-[10px] font-bold tracking-widest text-[#8B9794] uppercase">
                教研工作台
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
                    className={`flex w-full items-center gap-2.5 rounded-2xl px-3 py-2.5 text-left text-[13.5px] font-semibold transition-all ${
                      selected
                        ? 'bg-[#1B2A29] text-[#FFFEFB] shadow-sm'
                        : 'text-[#1B2A29] hover:bg-[#EDE8DC]/65'
                    }`}
                  >
                    <Icon
                      className={`h-4 w-4 shrink-0 ${selected ? 'text-[#C85A32]' : 'text-[#5C6B68]'}`}
                      aria-hidden={true}
                    />
                    <span className="truncate">{NAV_SHORT_TITLES[item.id] ?? item.title}</span>
                  </button>
                );
              })}
            </div>

            <div className="space-y-1">
              <div className="px-2.5 pb-1 text-[10px] font-bold tracking-widest text-[#8B9794] uppercase">
                教研实验室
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
                    className={`flex w-full items-center gap-2.5 rounded-2xl px-3 py-2.5 text-left text-[13.5px] font-semibold transition-all ${
                      selected
                        ? 'bg-[#1B2A29] text-[#FFFEFB] shadow-sm'
                        : 'text-[#1B2A29] hover:bg-[#EDE8DC]/65'
                    }`}
                  >
                    <Icon
                      className={`h-4 w-4 shrink-0 ${selected ? 'text-[#C85A32]' : 'text-[#5C6B68]'}`}
                      aria-hidden={true}
                    />
                    <span className="truncate">{NAV_SHORT_TITLES[item.id] ?? item.title}</span>
                  </button>
                );
              })}
            </div>

            <div className="space-y-1.5 border-t border-[rgba(27,42,41,0.07)] pt-4">
              <div className="px-2.5 text-[10px] font-bold tracking-widest text-[#8B9794] uppercase">
                后续规划演进
              </div>
              {plannedItems.map((p) => {
                const Icon = ICON_MAP[p.iconName] ?? Sparkles;
                return (
                  <div
                    key={p.id}
                    className="flex items-center justify-between rounded-xl px-3 py-1.5 text-xs text-[#7B8885]"
                  >
                    <span className="inline-flex items-center gap-2">
                      <Icon className="h-3.5 w-3.5" aria-hidden={true} />
                      {NAV_SHORT_TITLES[p.id] ?? p.title}
                    </span>
                    <span className="rounded-full bg-[#EDE8DC] px-1.5 py-0.5 text-[10px] font-semibold">
                      V2
                    </span>
                  </div>
                );
              })}
            </div>
          </nav>
        </div>

        {/* Bottom Engine Status & QR Action */}
        <div className="border-t border-[rgba(27,42,41,0.08)] p-4 space-y-2.5">
          <div className="rounded-2xl bg-[#F5F2EB] p-3 text-xs">
            <div className="flex items-center gap-1.5 font-bold text-[#1B2A29]">
              <span
                className={`h-2 w-2 rounded-full ${isLive ? 'bg-[#2D6A4F]' : 'bg-[#C85A32]'}`}
              />
              {isLive ? `DeepSeek · ${llmConfig.model}` : '园本离线循证引擎'}
            </div>
            <div className="mt-0.5 text-[11px] text-[#5C6B68]">
              {isLive ? '在线实时推理已连接' : '断网可用 · 零配置稳定运行'}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="flex min-h-[40px] w-full items-center justify-center gap-2 rounded-2xl border border-[rgba(27,42,41,0.12)] bg-white px-3 text-xs font-bold text-[#1B2A29] hover:border-[#C85A32]"
          >
            <Settings className="h-3.5 w-3.5 text-[#5C6B68]" aria-hidden="true" />
            <span>引擎配置</span>
            <QrCode className="h-3.5 w-3.5 text-[#C85A32]" aria-hidden="true" />
            <span>二维码</span>
          </button>
        </div>
      </aside>

      {/* Mobile Top Header */}
      <header className="no-print sticky top-0 z-30 border-b border-[rgba(27,42,41,0.08)] bg-[#FFFEFB]/95 backdrop-blur-md lg:hidden">
        <div className="flex items-center justify-between px-4 py-2.5">
          <div className="flex items-center gap-2.5">
            <BrandMark className="h-8 w-8" />
            <div>
              <h1 className="font-editorial text-base font-bold text-[#1B2A29]">童融智评</h1>
              <p className="text-[10px] text-[#5C6B68]">学前融合教育 AI 工作台</p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-[rgba(27,42,41,0.12)] bg-white px-3 text-xs font-bold"
          >
            <Settings className="h-3.5 w-3.5" aria-hidden="true" />
            配置 / 扫码
          </button>
        </div>

        <nav aria-label="移动端模块切换" className="flex gap-1.5 overflow-x-auto border-t border-[rgba(27,42,41,0.06)] px-4 py-2">
          {activeItems.map((item) => {
            const Icon = ICON_MAP[item.iconName] ?? Sparkles;
            const selected = activeModule === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={selected ? 'page' : undefined}
                onClick={() => setActiveModule(item.id as ModuleId)}
                className={`inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-bold ${
                  selected ? 'bg-[#1B2A29] text-white' : 'atelier-pill'
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden={true} />
                {NAV_SHORT_TITLES[item.id] ?? item.title}
              </button>
            );
          })}
        </nav>
      </header>

      {/* Main Fluid Workspace */}
      <main className="flex-1 px-4 py-6 sm:px-7 lg:px-10 lg:py-8">
        <div className="mx-auto max-w-[1240px]">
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

          <Suspense
            fallback={
              <div className="atelier-card flex min-h-[320px] items-center justify-center rounded-3xl p-8 text-sm text-[#5C6B68]">
                <Loader2 className="mr-2 h-5 w-5 animate-spin text-[#C85A32]" />
                正在加载工坊模块...
              </div>
            }
          >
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
          </Suspense>
        </div>
      </main>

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
