import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Loader2, PlugZap, RefreshCw, Save, ShieldAlert, ShieldCheck } from 'lucide-react';
import {
  CONTEXT_LENGTH_OPTIONS,
  THINKING_LEVELS,
  thinkingLevelLabel,
  type ModelConfigAuditEntry,
  type ModelConfigProbeResult,
  type ModelConfigPublic,
  type ThinkingLevel
} from '@shared/modelConfig';
import {
  ModelConfigApiError,
  getModelConfig,
  getModelConfigAudit,
  probeModelConfig,
  saveModelConfig,
  type ModelConfigDraft
} from '../../lib/modelConfigClient';

interface ModelConfigPanelProps {
  onToast: (msg: string) => void;
}

const inputCls =
  'min-h-[42px] w-full rounded-xl border border-[rgba(28,43,37,0.14)] bg-white px-3 text-[14px] text-[#1C2B25] focus:border-[#2B6E57] focus:outline-none';
const labelCls = 'block text-[13px] font-medium text-[#53635C] mb-1';

function formatTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

const FIELD_LABELS: Record<string, string> = {
  model: '模型名称',
  baseUrl: '接口地址',
  temperature: '温度',
  timeoutMs: '超时时间',
  maxTokens: '最大输出长度',
  thinkingLevel: '思考强度',
  contextLength: '上下文长度'
};

/** 开发者后台 · 模型配置（服务端持久化、脱敏展示、连通性探查、版本与审计）。 */
export const ModelConfigPanel: React.FC<ModelConfigPanelProps> = ({ onToast }) => {
  const [config, setConfig] = useState<ModelConfigPublic | null>(null);
  const [audit, setAudit] = useState<ModelConfigAuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [temperature, setTemperature] = useState('0.3');
  const [timeoutMs, setTimeoutMs] = useState('60000');
  const [maxTokens, setMaxTokens] = useState('4096');
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel>('medium');
  const [contextLength, setContextLength] = useState<number>(16000);

  const [saving, setSaving] = useState(false);
  const [probing, setProbing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [probe, setProbe] = useState<ModelConfigProbeResult | null>(null);

  const fillForm = (cfg: ModelConfigPublic) => {
    setBaseUrl(cfg.baseUrl);
    setModel(cfg.model);
    setTemperature(String(cfg.temperature));
    setTimeoutMs(String(cfg.timeoutMs));
    setMaxTokens(String(cfg.maxTokens));
    setThinkingLevel(cfg.thinkingLevel);
    setContextLength(cfg.contextLength);
  };

  const refresh = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const bundle = await getModelConfig();
      setConfig(bundle.config);
      fillForm(bundle.config);
      const entries = await getModelConfigAudit(12).catch(() => []);
      setAudit(entries);
    } catch (err) {
      setLoadError(err instanceof ModelConfigApiError ? err.message : '模型配置加载失败，请稍后再试。');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const buildDraft = (): ModelConfigDraft => {
    return {
      baseUrl: baseUrl.trim(),
      model: model.trim(),
      temperature: Number(temperature),
      timeoutMs: Math.round(Number(timeoutMs)),
      maxTokens: Math.round(Number(maxTokens)),
      thinkingLevel,
      contextLength
    };
  };

  const handleProbe = async () => {
    if (probing || saving) return;
    setProbing(true);
    setError(null);
    setProbe(null);
    try {
      const result = await probeModelConfig(buildDraft());
      setProbe(result);
      const entries = await getModelConfigAudit(12).catch(() => []);
      setAudit(entries);
    } catch (err) {
      setError(err instanceof ModelConfigApiError ? err.message : '探查失败，请稍后再试。');
    } finally {
      setProbing(false);
    }
  };

  const handleSave = async () => {
    if (saving || probing) return;
    setSaving(true);
    setError(null);
    try {
      const next = await saveModelConfig(buildDraft());
      setConfig(next);
      fillForm(next);
      setProbe(null);
      const entries = await getModelConfigAudit(12).catch(() => []);
      setAudit(entries);
      onToast(`模型配置已保存（版本 v${next.version}），新请求立即生效`);
    } catch (err) {
      setError(err instanceof ModelConfigApiError ? err.message : '保存失败，请稍后再试。');
    } finally {
      setSaving(false);
    }
  };

  if (loading && !config) {
    return (
      <div className="flex items-center gap-2 p-6 text-sm text-[#53635C]" role="status">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        正在读取模型配置…
      </div>
    );
  }

  if (loadError && !config) {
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
            <p className="font-semibold">模型配置只在服务端保存，教师端看不到、也改不了。</p>
            <p>
              模型密钥<strong>只从服务端环境变量读取</strong>，页面不展示、不保存、也不能修改；这里只调整模型名称、接口地址和调优参数。
              保存生成新版本后，<strong>新请求立即使用新配置</strong>，已经开始运行的计划继续使用开始时的旧版本。
              每次保存和测试都会写入操作记录（不记录任何密钥内容）。
            </p>
          </div>
        </div>
      </div>

      {config && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[13px] text-[#53635C]">
          <span>
            当前版本：<strong className="text-[#1C2B25]">v{config.version}</strong>
          </span>
          <span>最近更新：{formatTime(config.updatedAt)}</span>
          <span>
            更新人：{config.updatedBy ? `${config.updatedBy.displayName || config.updatedBy.username}` : '—'}
          </span>
          <span>
            密钥来源：
            {config.apiKeyFromEnv ? (
              <span className="font-medium text-[#2B6E57]">服务端环境变量（已配置，不展示）</span>
            ) : (
              <span className="font-medium text-[#C96432]">服务端环境变量未配置</span>
            )}
          </span>
          <span>来源：{config.source === 'store' ? '后台保存的配置' : '环境变量默认值'}</span>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block sm:col-span-2">
          <span className={labelCls}>接口地址（Base URL）</span>
          <input type="url" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} className={inputCls} placeholder="https://api.deepseek.com/v1" />
        </label>
        <label className="block">
          <span className={labelCls}>模型名称</span>
          <input type="text" value={model} onChange={(e) => setModel(e.target.value)} className={inputCls} placeholder="deepseek-chat" />
        </label>
        <label className="block">
          <span className={labelCls}>温度（0–1.5，越小越稳定）</span>
          <input type="number" step="0.05" min={0} max={1.5} value={temperature} onChange={(e) => setTemperature(e.target.value)} className={inputCls} />
        </label>
        <label className="block">
          <span className={labelCls}>超时时间（毫秒，5000–180000）</span>
          <input type="number" step="1000" min={5000} max={180000} value={timeoutMs} onChange={(e) => setTimeoutMs(e.target.value)} className={inputCls} />
        </label>
        <label className="block">
          <span className={labelCls}>最大输出长度（tokens）</span>
          <input type="number" step="256" min={256} max={16384} value={maxTokens} onChange={(e) => setMaxTokens(e.target.value)} className={inputCls} />
        </label>
        <label className="block">
          <span className={labelCls}>思考强度</span>
          <select value={thinkingLevel} onChange={(e) => setThinkingLevel(e.target.value as ThinkingLevel)} className={inputCls}>
            {THINKING_LEVELS.map((lv) => (
              <option key={lv} value={lv}>
                {thinkingLevelLabel(lv)}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className={labelCls}>上下文长度</span>
          <select value={contextLength} onChange={(e) => setContextLength(Number(e.target.value))} className={inputCls}>
            {CONTEXT_LENGTH_OPTIONS.map((len) => (
              <option key={len} value={len}>
                {len >= 1000 ? `${len / 1000}K` : len}
              </option>
            ))}
          </select>
        </label>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-[#C96432]/30 bg-[#FCF0E8] p-3 text-[13.5px] text-[#1C2B25]" role="alert">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#C96432]" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {probe && (
        <div
          className={`flex items-start gap-2 rounded-xl border p-3 text-[13.5px] ${
            probe.ok ? 'border-[#2B6E57]/25 bg-[#E5F2EC]/60 text-[#1C3A2F]' : 'border-[#C96432]/30 bg-[#FCF0E8] text-[#1C2B25]'
          }`}
          role="status"
        >
          {probe.ok ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#2B6E57]" aria-hidden="true" />
          ) : (
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#C96432]" aria-hidden="true" />
          )}
          <div>
            <p className="font-semibold">{probe.ok ? '连通性正常' : '连通性异常'}</p>
            <p>
              {probe.message}
              {probe.model ? ` · 模型：${probe.model}` : ''}
              {probe.latencyMs > 0 ? ` · 耗时 ${probe.latencyMs} ms` : ''}
            </p>
            {!probe.ok && <p className="mt-0.5 text-[12.5px] text-[#53635C]">探查结果不会改动已保存的配置。</p>}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          disabled={probing || saving}
          onClick={() => void handleProbe()}
          className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-[rgba(28,43,37,0.16)] bg-white px-4 text-[14px] font-semibold text-[#1C2B25] hover:border-[#2B6E57] hover:text-[#2B6E57] disabled:opacity-60"
        >
          {probing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <PlugZap className="h-4 w-4" aria-hidden="true" />}
          {probing ? '正在探查…' : '测试连通性'}
        </button>
        <button
          type="button"
          disabled={saving || probing}
          onClick={() => void handleSave()}
          className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[#2B6E57] px-4 text-[14px] font-semibold text-white hover:bg-[#215744] disabled:opacity-60"
        >
          {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
          {saving ? '正在保存…' : '保存配置'}
        </button>
        <button
          type="button"
          disabled={loading}
          onClick={() => void refresh()}
          className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl px-3 text-[13.5px] font-medium text-[#53635C] hover:bg-[#F2EDE2]"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          刷新
        </button>
      </div>

      {audit.length > 0 && (
        <div>
          <h3 className="mb-2 text-[14px] font-semibold text-[#1C2B25]">最近操作记录</h3>
          <ul className="divide-y divide-[rgba(28,43,37,0.08)] rounded-2xl border border-[rgba(28,43,37,0.10)] bg-white">
            {audit.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-[13px]">
                <span className="text-[#1C2B25]">
                  <strong>{entry.action === 'save' ? '保存配置' : '测试连通性'}</strong>
                  <span className="ml-1.5 text-[#53635C]">
                    v{entry.version} · {entry.byUsername || '开发者'}
                    {entry.action === 'save' && entry.changedFields.length > 0
                      ? ` · 变更：${entry.changedFields.map((f) => FIELD_LABELS[f] || f).join('、')}`
                      : ''}
                    {entry.action === 'probe' && entry.probeResult ? ` · ${entry.probeResult.ok ? '成功' : '失败'}` : ''}
                  </span>
                </span>
                <span className="text-[#72827B]">{formatTime(entry.at)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};