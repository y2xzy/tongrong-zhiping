import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Loader2, PlayCircle, RefreshCw, RotateCcw, Save, ShieldAlert, ShieldCheck } from 'lucide-react';
import { DEFAULT_SYSTEM_PROMPTS, SYSTEM_PROMPT_LABELS } from '@shared/agent/prompts';
import type { CustomPromptMap } from '@shared/types';
import {
  SystemPromptsApiError,
  getSystemPrompts,
  saveSystemPrompts,
  testSystemPrompt,
  type SystemPromptTestResult
} from '../../lib/systemPromptsClient';

interface SystemPromptsPanelProps {
  onToast: (msg: string) => void;
}

type PromptKey = keyof CustomPromptMap;
const KEYS: PromptKey[] = ['lesson-optimizer', 'observation-tracker', 'toy-3d-studio'];

/** 开发者后台 · 系统提示词（服务端持久化；仅开发者可查看/编辑/保存/测试，教师不可见）。 */
export const SystemPromptsPanel: React.FC<SystemPromptsPanelProps> = ({ onToast }) => {
  const [prompts, setPrompts] = useState<CustomPromptMap>({ ...DEFAULT_SYSTEM_PROMPTS });
  const [savedPrompts, setSavedPrompts] = useState<CustomPromptMap>({ ...DEFAULT_SYSTEM_PROMPTS });
  const [version, setVersion] = useState(0);
  const [updatedAt, setUpdatedAt] = useState('');
  const [updatedBy, setUpdatedBy] = useState('');
  const [activeKey, setActiveKey] = useState<PromptKey>('lesson-optimizer');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<SystemPromptTestResult | null>(null);

  const applyBundle = (bundle: {
    version: number;
    updatedAt: string;
    updatedBy: { displayName?: string; username?: string } | null;
    prompts: CustomPromptMap;
  }) => {
    setPrompts({ ...bundle.prompts });
    setSavedPrompts({ ...bundle.prompts });
    setVersion(bundle.version);
    setUpdatedAt(bundle.updatedAt || '');
    setUpdatedBy(bundle.updatedBy ? bundle.updatedBy.displayName || bundle.updatedBy.username || '' : '');
  };

  const refresh = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      applyBundle(await getSystemPrompts());
    } catch (err) {
      setLoadError(err instanceof SystemPromptsApiError ? err.message : '系统提示词加载失败，请稍后再试。');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const dirty = KEYS.some((key) => prompts[key] !== savedPrompts[key]);

  const handleSave = async () => {
    if (saving || testing) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await saveSystemPrompts(prompts);
      applyBundle(saved);
      setTestResult(null);
      onToast(`系统提示词已保存（版本 v${saved.version}），新请求立即生效`);
    } catch (err) {
      setError(err instanceof SystemPromptsApiError ? err.message : '保存失败，请稍后再试。');
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    if (saving || testing) return;
    setTesting(true);
    setError(null);
    setTestResult(null);
    try {
      const result = await testSystemPrompt(prompts, activeKey);
      setTestResult(result);
    } catch (err) {
      setError(err instanceof SystemPromptsApiError ? err.message : '测试失败，请稍后再试。');
    } finally {
      setTesting(false);
    }
  };

  const handleResetCurrent = () => {
    setPrompts((prev) => ({ ...prev, [activeKey]: DEFAULT_SYSTEM_PROMPTS[activeKey] }));
    onToast('已填入当前模块的默认提示词，点击「保存」后生效');
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 p-6 text-sm text-[#53635C]" role="status">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        正在读取系统提示词…
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="rounded-2xl border border-[#C96432]/30 bg-[#FCF0E8] p-4 text-sm text-[#1C2B25]">
        <p>{loadError}</p>
        <button
          type="button"
          onClick={() => void refresh()}
          className="mt-3 inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-[#2B6E57] px-3 text-[13px] font-semibold text-white hover:bg-[#215744]"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          重新加载
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="rounded-2xl border border-[#2B6E57]/20 bg-[#E5F2EC]/50 p-4 text-[13px] leading-6 text-[#1C3A2F]">
        <div className="flex items-start gap-2">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#2B6E57]" aria-hidden="true" />
          <div>
            <p className="font-semibold">系统提示词由开发者在服务端统一维护，教师端不可见、也不能修改。</p>
            <p>
              保存后所有账号的新请求立即使用新版本，正在运行的计划继续使用启动时的旧配置。请使用“乡村普惠幼儿园”等通用表述，
              不要限定地区；模板要求模型严格输出合法 JSON，并遵守不诊断红线和防误吞安全线。
            </p>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[13px] text-[#53635C]">
        <span>
          当前版本：<strong className="text-[#1C2B25]">v{version}</strong>
        </span>
        <span>最近更新：{updatedAt ? new Date(updatedAt).toLocaleString('zh-CN') : '—'}</span>
        <span>更新人：{updatedBy || '—'}</span>
        {dirty && <span className="font-semibold text-[#A34A1F]">有未保存的修改</span>}
      </div>

      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="系统提示词模块">
        {KEYS.map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={activeKey === key}
            onClick={() => {
              setActiveKey(key);
              setTestResult(null);
              setError(null);
            }}
            className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-xl px-3.5 text-[13.5px] font-semibold transition-colors ${
              activeKey === key ? 'bg-[#2B6E57] text-white' : 'bg-white text-[#53635C] hover:text-[#1C2B25]'
            }`}
          >
            {SYSTEM_PROMPT_LABELS[key]}
            {prompts[key] !== savedPrompts[key] && <span className="h-1.5 w-1.5 rounded-full bg-[#C96432]" aria-hidden="true" />}
          </button>
        ))}
      </div>

      <div>
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
          <label htmlFor="system-prompt-editor" className="text-[13.5px] font-semibold text-[#1C2B25]">
            {SYSTEM_PROMPT_LABELS[activeKey]} · 系统提示词
          </label>
          <span className="text-[12.5px] tabular-nums text-[#72827B]">当前共 {prompts[activeKey].length} 字</span>
        </div>
        <textarea
          id="system-prompt-editor"
          value={prompts[activeKey]}
          onChange={(e) => setPrompts((prev) => ({ ...prev, [activeKey]: e.target.value }))}
          rows={16}
          className="w-full resize-y rounded-2xl border border-[rgba(28,43,37,0.14)] bg-white p-4 font-mono text-[13px] leading-6 text-[#1C2B25] focus:border-[#2B6E57] focus:outline-none"
        />
        <p className="mt-1.5 text-[12px] leading-5 text-[#72827B]">
          不得包含医学诊断标签，不得把服务对象限定为某一地区；内容过短或包含具体省份/地区限定词时会保存失败。
        </p>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-[#C96432]/30 bg-[#FCF0E8] p-3 text-[13.5px] text-[#1C2B25]" role="alert">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#C96432]" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {testResult && (
        <div
          className={`rounded-xl border p-3 text-[13.5px] ${
            testResult.ok ? 'border-[#2B6E57]/25 bg-[#E5F2EC]/60 text-[#1C3A2F]' : 'border-[#C96432]/30 bg-[#FCF0E8] text-[#1C2B25]'
          }`}
          role="status"
        >
          <p className="font-semibold">{testResult.ok ? '提示词测试通过' : '提示词测试未通过'}</p>
          <p>
            {testResult.message}
            {testResult.model ? ` · 模型：${testResult.model}` : ''}
          </p>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          disabled={saving || testing || !dirty}
          onClick={() => void handleSave()}
          className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[#2B6E57] px-4 text-[14px] font-semibold text-white hover:bg-[#215744] disabled:opacity-60"
        >
          {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
          {saving ? '正在保存…' : '保存提示词'}
        </button>
        <button
          type="button"
          disabled={saving || testing}
          onClick={() => void handleTest()}
          className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-[rgba(28,43,37,0.16)] bg-white px-4 text-[14px] font-semibold text-[#1C2B25] hover:border-[#2B6E57] hover:text-[#2B6E57] disabled:opacity-60"
        >
          {testing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <PlayCircle className="h-4 w-4" aria-hidden="true" />}
          {testing ? '正在测试…' : '测试当前提示词'}
        </button>
        <button
          type="button"
          disabled={saving || testing}
          onClick={handleResetCurrent}
          className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl px-3 text-[13.5px] font-medium text-[#53635C] hover:bg-[#F2EDE2] disabled:opacity-60"
        >
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
          填入默认内容
        </button>
        {!dirty && (
          <span className="inline-flex items-center gap-1 text-[12.5px] text-[#2B6E57]">
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            当前内容已保存
          </span>
        )}
      </div>
    </div>
  );
};