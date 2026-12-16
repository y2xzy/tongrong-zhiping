import React, { useRef, useState } from 'react';
import mammoth from 'mammoth';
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
  onToast: (msg: string) => void;
}

export const AgentStudioView: React.FC<AgentStudioViewProps> = ({
  llmConfig,
  customPrompts,
  onUpdatePrompts,
  customKnowledge,
  onUpdateKnowledge,
  interactionLogs,
  onOpenSettings,
  onToast
}) => {
  const [activeTab, setActiveTab] = useState<keyof CustomPromptMap>('lesson-optimizer');
  const [savedToast, setSavedToast] = useState('');
  const [uploadMsg, setUploadMsg] = useState('');
  const kbInputRef = useRef<HTMLInputElement>(null);

  const baseCount = (frameworkData.knowledgeEntries as KnowledgeEntry[]).length;
  const isPromptModified = customPrompts[activeTab] !== DEFAULT_SYSTEM_PROMPTS[activeTab];

  const handleUploadKb = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      let content = '';
      if (file.name.toLowerCase().endsWith('.docx')) {
        const buf = await file.arrayBuffer();
        const res = await mammoth.extractRawText({ arrayBuffer: buf });
        content = res.value;
      } else {
        content = await file.text();
      }
      const parsed = parseUploadedKnowledgeFile(file.name, content);
      if (parsed.length === 0) {
        setUploadMsg('未解析出有效知识条目，请确保文件非空。');
        return;
      }
      onUpdateKnowledge([...parsed, ...customKnowledge]);
      const msg = `已导入《${file.name}》，新增 ${parsed.length} 条园本知识库并实时生效。`;
      setUploadMsg(msg);
      onToast(msg);
    } catch {
      setUploadMsg('读取失败，请上传 .docx / .json / .txt / .md 文件。');
    }
  };

  const handleExportEvidencePackage = () => {
    const lines: string[] = [
      '# 「童融智评」提示词配置、知识库与交互佐证包',
      '',
      `> 导出时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`,
      `> 推理底座：${llmConfig.mode === 'live' ? `${llmConfig.model} (${llmConfig.baseUrl})` : '园本离线循证引擎（支持切换在线大模型推理）'}`,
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
      '### 2. 模块二：一日生活与游戏观察评估',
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
      lines.push(`（当前使用内置 ${baseCount} 条《3-6 岁指南》+ UDL + 海南乡村一日生活 + GB 6675.2 权威库）`);
    } else {
      customKnowledge.slice(0, 20).forEach((k) => {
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
    onToast('已导出比赛实操佐证材料包 (.MD)');
  };

  return (
    <div className="animate-gentle-up space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-[rgba(28,43,37,0.08)] pb-4">
        <div>
          <span className="text-[12.5px] font-bold tracking-wide text-[#53635C]">
            教研配置与可溯源工作台
          </span>
          <h2 className="font-editorial mt-0.5 text-2xl font-bold text-[#1C2B25]">
            提示词与园本知识库工坊
          </h2>
          <p className="mt-1 text-[13.5px] text-[#53635C]">
            透明编辑三大核心模块系统提示词、导入园本观察量表 Word/文本文档，并一键归档交互佐证包
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[rgba(28,43,37,0.14)] bg-white px-4 text-[13px] font-semibold text-[#1C2B25] hover:bg-[#F5F1E7]"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-[#C96432]" aria-hidden="true" />
            模型接口与二维码
          </button>
          <button
            type="button"
            onClick={handleExportEvidencePackage}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#2B6E57] px-4 text-[13px] font-semibold text-white hover:bg-[#215744]"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            导出佐证材料包 (.MD)
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section className="surface-card rounded-2xl p-5 lg:col-span-7 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="font-editorial text-[16px] font-bold text-[#1C2B25]">
                系统提示词原文（修改即刻生效）
              </h3>
              {isPromptModified && (
                <span className="rounded-md bg-[#FCF0E8] px-2 py-0.5 text-[12px] font-semibold text-[#C96432]">
                  已自定义修订
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                onUpdatePrompts({ ...DEFAULT_SYSTEM_PROMPTS });
                setSavedToast('已恢复专家默认提示词');
                setTimeout(() => setSavedToast(''), 2000);
              }}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-xl border border-[rgba(28,43,37,0.12)] bg-white px-3 text-[13px] font-semibold text-[#53635C] hover:bg-[#F5F1E7]"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              恢复默认
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            {(
              [
                ['lesson-optimizer', '模块一 · 融合教案'],
                ['observation-tracker', '模块二 · 观察评估'],
                ['toy-3d-studio', '模块三 · 3D 玩教具']
              ] as Array<[keyof CustomPromptMap, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={activeTab === id}
                onClick={() => setActiveTab(id)}
                className={`min-h-[36px] rounded-xl px-3.5 text-[13px] font-semibold transition-colors ${
                  activeTab === id
                    ? 'bg-[#2B6E57] text-white'
                    : 'bg-[#F5F1E7] text-[#1C2B25] hover:bg-[#EAE4D7]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <textarea
            rows={12}
            aria-label="编辑系统提示词"
            value={customPrompts[activeTab]}
            onChange={(e) => {
              onUpdatePrompts({ ...customPrompts, [activeTab]: e.target.value });
              setSavedToast('修改已保存，下次在线推理自动应用');
            }}
            className="w-full rounded-xl border border-[rgba(28,43,37,0.12)] bg-[#FBF8F2] p-4 text-[13.5px] leading-relaxed text-[#1C2B25]"
          />

          <div className="flex items-center justify-between text-[12.5px] text-[#72827B]">
            <span className="tabular-nums">当前共 {customPrompts[activeTab].length} 字</span>
            {savedToast && (
              <span className="flex items-center gap-1 font-semibold text-[#2B6E57]">
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                {savedToast}
              </span>
            )}
          </div>
        </section>

        <section className="space-y-5 lg:col-span-5">
          <div className="surface-card rounded-2xl p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 font-editorial text-[16px] font-bold text-[#1C2B25]">
                <Database className="h-4 w-4 text-[#2B6E57]" aria-hidden="true" />
                园本知识库管理
              </h3>
              <span className="tabular-nums rounded-lg bg-[#E5F2EC] px-2.5 py-0.5 text-[12px] font-bold text-[#2B6E57]">
                内置 {baseCount} + 上传 {customKnowledge.length} 条
              </span>
            </div>

            <input
              ref={kbInputRef}
              type="file"
              accept=".docx,.json,.txt,.md"
              className="hidden"
              onChange={handleUploadKb}
            />

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => kbInputRef.current?.click()}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#C96432] px-4 text-[13px] font-semibold text-white hover:bg-[#AE4F22]"
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                导入园本量表/指南 (.docx/.json/.txt)
              </button>
              {customKnowledge.length > 0 && (
                <button
                  type="button"
                  onClick={() => onUpdateKnowledge([])}
                  className="inline-flex min-h-[38px] items-center gap-1 rounded-xl bg-[#FEE2E2] px-3 text-[13px] font-semibold text-[#B91C1C]"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  清空
                </button>
              )}
            </div>

            {uploadMsg && (
              <div className="rounded-xl bg-[#E5F2EC] px-3 py-2 text-[13px] text-[#2B6E57]">
                {uploadMsg}
              </div>
            )}

            <div className="max-h-44 space-y-2 overflow-y-auto">
              {customKnowledge.map((entry) => (
                <div key={entry.id} className="surface-soft rounded-xl p-3 text-[13px]">
                  <div className="font-bold text-[#1C2B25]">{entry.title}</div>
                  <div className="line-clamp-2 text-[12.5px] text-[#53635C] mt-0.5">{entry.content}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="surface-card rounded-2xl p-5 space-y-3">
            <h3 className="font-editorial text-[16px] font-bold text-[#1C2B25]">
              本次教研交互轨迹（{interactionLogs.length} 条）
            </h3>
            {interactionLogs.length === 0 ? (
              <p className="text-[13.5px] text-[#53635C]">
                在主工作台完成观察评估、教案微调或生成 3D 图纸后，每阶段推理与检索依据都会自动记录在此，方便赛后导出。
              </p>
            ) : (
              <div className="max-h-56 space-y-2 overflow-y-auto">
                {interactionLogs.map((log) => (
                  <div key={log.id} className="surface-soft rounded-xl p-3 text-[13px]">
                    <div className="flex items-center justify-between font-bold text-[#2B6E57]">
                      <span>{log.module}</span>
                      <span className="tabular-nums text-[#53635C]">{log.timestamp}</span>
                    </div>
                    <div className="mt-0.5 truncate text-[#1C2B25]">{log.inputPreview}</div>
                    <div className="mt-0.5 text-[12px] text-[#53635C]">
                      引用：{log.citationIds.join(', ') || '本地规则'} · 合规拦截 {log.ethicsCount} 项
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
