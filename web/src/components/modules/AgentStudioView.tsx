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
      setUploadMsg(`已导入《${file.name}》，新增 ${parsed.length} 条园本知识库并实时生效。`);
    } catch {
      setUploadMsg('读取失败，请上传 .json / .txt / .md 文件。');
    } finally {
      e.target.value = '';
    }
  };

  const handleExportEvidencePackage = () => {
    const lines: string[] = [
      '# 「童融智评」提示词配置、知识库与交互佐证包',
      '',
      `> 导出时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`,
      `> 推理底座：${llmConfig.mode === 'live' ? `${llmConfig.model} (${llmConfig.baseUrl})` : '园本离线循证引擎（支持切换 DeepSeek 在线推理）'}`,
      `> 知识库条目：权威内置 ${baseCount} 条 + 自定义上传 ${customKnowledge.length} 条`,
      '',
      '---',
      '',
      '## 一、三大模块系统提示词原文',
      '',
      '### 1. 模块一：融合教案评估与优化',
      '```text',
      customPrompts['lesson-optimizer'],
      '```',
      '',
      '### 2. 模块二：游戏观察记录分析与因材施教',
      '```text',
      customPrompts['observation-tracker'],
      '```',
      '',
      '### 3. 模块三：玩教具方案与 3D 打印图纸生成',
      '```text',
      customPrompts['toy-3d-studio'],
      '```',
      '',
      '---',
      '',
      '## 二、自定义上传园本知识库记录',
      ''
    ];

    if (customKnowledge.length === 0) {
      lines.push('（当前使用内置《3-6 岁指南》+ UDL + GB 6675.2 权威库）');
    } else {
      customKnowledge.slice(0, 15).forEach((k) => {
        lines.push(`- **[${k.id}] ${k.title}**（来源：${k.source}）：${k.content}`);
      });
    }

    lines.push('', '---', '', '## 三、工具交互与四阶段执行轨迹', '');
    if (interactionLogs.length === 0) {
      lines.push('（尚无交互轨迹，可在工作台运行评估后再次导出）');
    } else {
      interactionLogs.forEach((log, idx) => {
        lines.push(`### 交互 #${idx + 1} · [${log.timestamp}] ${log.module} (${log.modeUsed})`);
        lines.push(`- 输入摘要：${log.inputPreview}`);
        lines.push(`- 检索命中：${log.citationIds.join(', ') || '无'}`);
        lines.push(`- 伦理合规拦截：${log.ethicsCount} 项`);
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
    <div className="atelier-enter space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-[rgba(27,42,41,0.08)] pb-4">
        <div>
          <span className="text-[11px] font-bold tracking-widest text-[#5C6B68] uppercase">
            教研配置与可溯源工作台
          </span>
          <h2 className="font-editorial mt-0.5 text-2xl font-bold text-[#1B2A29]">
            提示词与园本知识库工坊
          </h2>
          <p className="mt-1 text-xs text-[#5C6B68]">
            透明编辑三大核心模块系统提示词、导入园本观察量表文档，并一键归档交互佐证包
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-[rgba(27,42,41,0.12)] bg-white px-4 text-xs font-bold text-[#1B2A29]"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-[#C85A32]" aria-hidden="true" />
            DeepSeek 与二维码
          </button>
          <button
            type="button"
            onClick={handleExportEvidencePackage}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-[#1B2A29] px-4 text-xs font-bold text-white hover:bg-[#2C4240]"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            导出佐证材料包 (.MD)
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section className="atelier-card rounded-3xl p-5 lg:col-span-7 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-editorial text-base font-bold text-[#1B2A29]">
              系统提示词原文（修改即刻生效）
            </h3>
            <button
              type="button"
              onClick={() => {
                onUpdatePrompts({ ...DEFAULT_SYSTEM_PROMPTS });
                setSavedToast('已恢复专家默认提示词');
                setTimeout(() => setSavedToast(''), 2000);
              }}
              className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-[rgba(27,42,41,0.12)] bg-white px-3 text-xs font-semibold text-[#5C6B68]"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              恢复默认
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            {(
              [
                ['lesson-optimizer', '模块一 · 融合教案'],
                ['observation-tracker', '模块二 · 观察与因材施教'],
                ['toy-3d-studio', '模块三 · 3D 玩教具']
              ] as Array<[keyof CustomPromptMap, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={activeTab === id}
                onClick={() => setActiveTab(id)}
                className={`min-h-[34px] rounded-full px-3.5 text-xs font-bold ${
                  activeTab === id ? 'bg-[#1B2A29] text-white' : 'atelier-pill'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <textarea
            rows={12}
            value={customPrompts[activeTab]}
            onChange={(e) => {
              onUpdatePrompts({ ...customPrompts, [activeTab]: e.target.value });
              setSavedToast('修改已保存，下次在线推理自动应用');
            }}
            className="w-full rounded-2xl border border-[rgba(27,42,41,0.1)] bg-[#FAF7F1] p-4 font-mono text-xs leading-relaxed text-[#1B2A29]"
          />

          {savedToast && (
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#2D6A4F]">
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              {savedToast}
            </div>
          )}
        </section>

        <section className="space-y-5 lg:col-span-5">
          <div className="atelier-card rounded-3xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-1.5 font-editorial text-base font-bold text-[#1B2A29]">
                <Database className="h-4 w-4 text-[#2D6A4F]" aria-hidden="true" />
                园本知识库管理
              </h3>
              <span className="tabular-nums rounded-full bg-[#2D6A4F]/12 px-2.5 py-0.5 text-[11px] font-bold text-[#2D6A4F]">
                内置 {baseCount} + 上传 {customKnowledge.length} 条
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
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-[#C85A32] px-4 text-xs font-bold text-white hover:bg-[#AE4925]"
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                导入园本量表/指南 (.json/.txt/.md)
              </button>
              {customKnowledge.length > 0 && (
                <button
                  type="button"
                  onClick={() => onUpdateKnowledge([])}
                  className="inline-flex min-h-[38px] items-center gap-1 rounded-full bg-[#B91C1C]/10 px-3 text-xs font-bold text-[#B91C1C]"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  清空
                </button>
              )}
            </div>

            {uploadMsg && (
              <div className="rounded-xl bg-[#2D6A4F]/10 px-3 py-2 text-xs text-[#2D6A4F]">
                {uploadMsg}
              </div>
            )}

            <div className="max-h-40 space-y-2 overflow-y-auto">
              {customKnowledge.map((entry) => (
                <div key={entry.id} className="atelier-card-soft rounded-xl p-2.5 text-xs">
                  <div className="font-bold text-[#1B2A29]">{entry.title}</div>
                  <div className="line-clamp-2 text-[11px] text-[#5C6B68]">{entry.content}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="atelier-card rounded-3xl p-5 space-y-2.5">
            <h3 className="font-editorial text-base font-bold text-[#1B2A29]">
              本次教研交互轨迹（{interactionLogs.length} 条）
            </h3>
            {interactionLogs.length === 0 ? (
              <p className="text-xs text-[#5C6B68]">
                在三大工作台运行分析或生成 3D 图纸后，每阶段推理与检索记录都会自动沉淀于此。
              </p>
            ) : (
              <div className="max-h-56 space-y-2 overflow-y-auto">
                {interactionLogs.map((log) => (
                  <div key={log.id} className="atelier-card-soft rounded-xl p-2.5 text-xs">
                    <div className="flex items-center justify-between font-bold text-[#2D6A4F]">
                      <span>{log.module}</span>
                      <span className="tabular-nums text-[#5C6B68]">{log.timestamp}</span>
                    </div>
                    <div className="mt-0.5 truncate text-[#1B2A29]">{log.inputPreview}</div>
                    <div className="mt-0.5 text-[11px] text-[#5C6B68]">
                      引用：{log.citationIds.join(', ')} · 合规拦截 {log.ethicsCount} 项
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
