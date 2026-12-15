import React, { useRef, useState } from 'react';
import frameworkData from '@shared/data/assessment_framework.json';
import { DEFAULT_SYSTEM_PROMPTS } from '@shared/agent/prompts';
import { parseUploadedKnowledgeFile } from '@shared/rag/retriever';
import type {
  CustomPromptMap,
  InteractionLogEntry,
  KnowledgeEntry,
  LLMConfig
} from '@shared/types';
import {
  CheckCircle2,
  Database,
  Download,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  Upload
} from 'lucide-react';

interface AgentStudioViewProps {
  llmConfig: LLMConfig;
  customPrompts: CustomPromptMap;
  onUpdatePrompts: (next: CustomPromptMap) => void;
  customKnowledge: KnowledgeEntry[];
  onUpdateKnowledge: (next: KnowledgeEntry[]) => void;
  interactionLogs: InteractionLogEntry[];
  onOpenSettings: () => void;
}

export const AgentStudioView: React.FC<AgentStudioViewProps> = ({
  llmConfig,
  customPrompts,
  onUpdatePrompts,
  customKnowledge,
  onUpdateKnowledge,
  interactionLogs,
  onOpenSettings
}) => {
  const [activeTab, setActiveTab] = useState<keyof CustomPromptMap>('lesson-optimizer');
  const [savedToast, setSavedToast] = useState('');
  const [uploadMsg, setUploadMsg] = useState('');
  const kbInputRef = useRef<HTMLInputElement>(null);

  const baseCount = (frameworkData.knowledgeEntries as KnowledgeEntry[]).length;

  const handleUploadKb = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      const parsed = parseUploadedKnowledgeFile(file.name, content);
      if (parsed.length === 0) {
        setUploadMsg('未解析出有效知识条目，请确保文件非空。');
        return;
      }
      onUpdateKnowledge([...parsed, ...customKnowledge]);
      setUploadMsg(`已成功解析《${file.name}》，新增 ${parsed.length} 条园本知识库并实时生效于本地 RAG 检索！`);
    } catch {
      setUploadMsg('读取知识库文件失败，请上传 .json / .txt / .md 文件。');
    } finally {
      e.target.value = '';
    }
  };

  const handleExportEvidencePackage = () => {
    const lines: string[] = [
      '# 「童融智评」AI 应用场景创新大赛 · 实操佐证材料包',
      '',
      `> 导出时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`,
      `> 当前推理底座：${llmConfig.mode === 'live' ? `${llmConfig.model} (${llmConfig.baseUrl})` : '同构本地高仿真演示引擎（支持一键切换 DeepSeek 在线推理）'}`,
      `> 当前知识库规模：内置权威条目 ${baseCount} 条 + 自定义上传 ${customKnowledge.length} 条`,
      '',
      '---',
      '',
      '## 一、三大核心模块系统提示词原文（提示词设计佐证）',
      '',
      '### 1. 模块一：融合教案评估与优化 System Prompt',
      '```text',
      customPrompts['lesson-optimizer'],
      '```',
      '',
      '### 2. 模块二：游戏观察记录分析与因材施教 System Prompt',
      '```text',
      customPrompts['observation-tracker'],
      '```',
      '',
      '### 3. 模块三：玩教具方案与 3D 打印图纸生成 System Prompt',
      '```text',
      customPrompts['toy-3d-studio'],
      '```',
      '',
      '---',
      '',
      '## 二、自定义上传知识库记录（文件上传与智能体配置佐证）',
      ''
    ];

    if (customKnowledge.length === 0) {
      lines.push('（本次会话暂未额外上传自定义文件，使用内置《3-6 岁指南》+ UDL + GB 6675.2 权威库）');
    } else {
      customKnowledge.slice(0, 15).forEach((k) => {
        lines.push(`- **[${k.id}] ${k.title}**（来源：${k.source}）：${k.content}`);
      });
    }

    lines.push('', '---', '', '## 三、工具交互与四阶段执行轨迹记录', '');
    if (interactionLogs.length === 0) {
      lines.push('（尚无交互轨迹，请先在三大模块运行一次评估后再次导出）');
    } else {
      interactionLogs.forEach((log, idx) => {
        lines.push(`### 交互 #${idx + 1} · [${log.timestamp}] ${log.module} (${log.modeUsed})`);
        lines.push(`- 输入摘要：${log.inputPreview}`);
        lines.push(`- 知识库命中条款：${log.citationIds.join(', ') || '无'}`);
        lines.push(`- 伦理合规拦截数：${log.ethicsCount}`);
        log.stages.forEach((st) => {
          lines.push(`  - ${st.name} [${st.status}]: ${st.summary}`);
        });
        lines.push('');
      });
    }

    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `童融智评-实操佐证材料包-${new Date().toISOString().slice(0, 10)}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="space-y-5">
      {/* Header & Evidence Export */}
      <section className="rounded-2xl border border-[#E7E2D8] bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <SlidersHorizontal className="h-5 w-5 text-[#155E63]" aria-hidden="true" />
            <div>
              <h2 className="text-lg font-bold text-[#1C252C]">
                智能体配置、提示词工坊与实操佐证导出
              </h2>
              <p className="text-xs text-[#52606D]">
                专为琼台大赛第 3 页 5 大必查环节设计：提示词设计、文件上传处理、智能体配置与一键导出交互佐证包
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={onOpenSettings}
              className="min-h-[40px] rounded-xl border border-[#E7E2D8] bg-[#FAF8F4] px-3.5 text-xs font-bold text-[#1C252C]"
            >
              配置 DeepSeek / 作品二维码
            </button>
            <button
              type="button"
              onClick={handleExportEvidencePackage}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#155E63] px-4 text-xs font-bold text-white hover:bg-[#0F494D]"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              一键导出《实操佐证材料包.md》
            </button>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Prompt Studio */}
        <section className="rounded-2xl border border-[#E7E2D8] bg-white p-5 shadow-xs lg:col-span-7 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-[#1C252C]">1. 三大模块系统提示词（可编辑并即时生效）</h3>
            <button
              type="button"
              onClick={() => {
                onUpdatePrompts({ ...DEFAULT_SYSTEM_PROMPTS });
                setSavedToast('已恢复默认专家系统提示词');
                setTimeout(() => setSavedToast(''), 2000);
              }}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#E7E2D8] px-2.5 text-xs font-semibold text-[#52606D]"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              恢复默认提示词
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            {(
              [
                ['lesson-optimizer', '模块一：教案优化提示词'],
                ['observation-tracker', '模块二：观察与因材施教提示词'],
                ['toy-3d-studio', '模块三：3D 玩教具生成提示词']
              ] as Array<[keyof CustomPromptMap, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={activeTab === id}
                onClick={() => setActiveTab(id)}
                className={`min-h-[36px] rounded-lg border px-3 text-xs font-bold ${
                  activeTab === id
                    ? 'border-[#155E63] bg-[#155E63] text-white'
                    : 'border-[#E7E2D8] bg-[#FAF8F4] text-[#1C252C]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <textarea
            rows={11}
            value={customPrompts[activeTab]}
            onChange={(e) => {
              onUpdatePrompts({ ...customPrompts, [activeTab]: e.target.value });
              setSavedToast('提示词修改已自动保存，下次推理即刻生效');
            }}
            className="w-full rounded-xl border border-[#E7E2D8] bg-[#FAF8F4] p-3 font-mono text-xs leading-relaxed text-[#1C252C]"
          />

          {savedToast && (
            <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              {savedToast}
            </div>
          )}
        </section>

        {/* Knowledge Base Upload + Logs */}
        <section className="space-y-4 lg:col-span-5">
          <div className="rounded-2xl border border-[#E7E2D8] bg-white p-5 shadow-xs space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-1.5 text-sm font-bold text-[#1C252C]">
                <Database className="h-4 w-4 text-[#155E63]" aria-hidden="true" />
                2. 本地可热插拔知识库管理
              </h3>
              <span className="rounded-full bg-[#E6F4F1] px-2.5 py-0.5 text-xs font-bold text-[#155E63]">
                内置 {baseCount} 条 + 上传 {customKnowledge.length} 条
              </span>
            </div>

            <input
              ref={kbInputRef}
              type="file"
              accept=".json,.txt,.md"
              className="hidden"
              onChange={handleUploadKb}
            />

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => kbInputRef.current?.click()}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#155E63] px-3.5 text-xs font-bold text-white hover:bg-[#0F494D]"
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                上传园本量表/指南文档 (.json/.txt/.md)
              </button>
              {customKnowledge.length > 0 && (
                <button
                  type="button"
                  onClick={() => onUpdateKnowledge([])}
                  className="inline-flex min-h-[40px] items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-3 text-xs font-bold text-rose-700"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  清空上传条目
                </button>
              )}
            </div>

            {uploadMsg && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 text-xs text-emerald-800">
                {uploadMsg}
              </div>
            )}

            <div className="max-h-40 space-y-1.5 overflow-y-auto">
              {customKnowledge.map((entry) => (
                <div key={entry.id} className="rounded-lg border border-[#E7E2D8] bg-[#FAF8F4] p-2 text-xs">
                  <div className="font-bold text-[#155E63]">{entry.title}</div>
                  <div className="line-clamp-2 text-[#52606D]">{entry.content}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-2xl border border-[#E7E2D8] bg-white p-5 shadow-xs space-y-2.5">
            <h3 className="text-sm font-bold text-[#1C252C]">
              3. 工具交互实时留痕（共 {interactionLogs.length} 条）
            </h3>
            {interactionLogs.length === 0 ? (
              <p className="text-xs text-[#52606D]">
                在前面三个模块运行评估或生成 3D 图纸后，每一步耗时、RAG 命中条款和伦理拦截都会自动记录于此，支持上方一键打包导出。
              </p>
            ) : (
              <div className="max-h-56 space-y-2 overflow-y-auto">
                {interactionLogs.map((log) => (
                  <div key={log.id} className="rounded-xl border border-[#E7E2D8] bg-[#FAF8F4] p-2.5 text-xs">
                    <div className="flex items-center justify-between font-bold text-[#155E63]">
                      <span>{log.module}</span>
                      <span>{log.timestamp}</span>
                    </div>
                    <div className="mt-0.5 truncate text-[#1C252C]">{log.inputPreview}</div>
                    <div className="mt-0.5 text-[11px] text-[#52606D]">
                      引用：{log.citationIds.join(', ')} · 伦理拦截 {log.ethicsCount} 处
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
