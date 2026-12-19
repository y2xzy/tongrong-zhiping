import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, KeyRound, Loader2, PlugZap, RefreshCw, Save, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react';
import {
  CONTEXT_LENGTH_OPTIONS,
  THINKING_LEVELS,
  thinkingLevelLabel,
  thinkingProbeLevelLabel,
  type ModelConfigAuditEntry,
  type ModelConfigProbeResult,
  type ModelConfigPublic,
  type ThinkingLevel
} from '@shared/modelConfig';
import type { ModelRuntimeDiagnostics } from '@shared/agent/modelDiagnostics';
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
  apiKey: 'API Key',
  model: '模型名称',
  baseUrl: '接口地址',
  temperature: '温度',
  timeoutMs: '超时时间',
  maxTokens: '最大输出长度',
  thinkingLevel: '思考强度',
  contextLength: '上下文长度',
  sendReasoningEffort: '发送思考强度参数'
};

/** 开发者后台 · 模型配置（服务端持久化、脱敏展示、连通性探查、版本与审计）。 */
export const ModelConfigPanel: React.FC<ModelConfigPanelProps> = ({ onToast }) => {
  const [config, setConfig] = useState<ModelConfigPublic | null>(null);
  const [audit, setAudit] = useState<ModelConfigAuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState('');
  const [temperature, setTemperature] = useState('0.3');
  const [timeoutMs, setTimeoutMs] = useState('60000');
  const [maxTokens, setMaxTokens] = useState('8192');
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel>('low');
  const [contextLength, setContextLength] = useState<number>(16000);
  const [sendReasoningEffort, setSendReasoningEffort] = useState(true);
  const [diagnostics, setDiagnostics] = useState<ModelRuntimeDiagnostics | null>(null);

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
    setSendReasoningEffort(cfg.sendReasoningEffort !== false);
  };

  const refresh = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const bundle = await getModelConfig();
      setConfig(bundle.config);
      setDiagnostics(bundle.diagnostics ?? null);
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
    const trimmedKey = apiKey.trim();
    return {
      baseUrl: baseUrl.trim(),
      ...(trimmedKey ? { apiKey: trimmedKey } : {}),
      model: model.trim(),
      temperature: Number(temperature),
      timeoutMs: Math.round(Number(timeoutMs)),
      maxTokens: Math.round(Number(maxTokens)),
      thinkingLevel,
      contextLength,
      sendReasoningEffort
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
      setApiKey('');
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

  const handleClearKey = async () => {
    if (saving || probing) return;
    if (typeof window !== 'undefined' && !window.confirm('确定清除后台保存的 API Key 吗？清除后会按优先级回退到服务端环境变量；如果环境变量也没有配置，将变为未配置。')) return;
    setSaving(true);
    setError(null);
    try {
      const next = await saveModelConfig({ clearApiKey: true });
      setConfig(next);
      setApiKey('');
      fillForm(next);
      const entries = await getModelConfigAudit(12).catch(() => []);
      setAudit(entries);
      onToast(next.apiKeySource === 'env' ? '已清除后台密钥，当前使用服务端环境变量' : '已清除后台密钥，当前尚未配置可用密钥');
    } catch (err) {
      setError(err instanceof ModelConfigApiError ? err.message : '清除密钥失败，请稍后再试。');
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
              <strong>接口地址、模型名称、调优参数和 API Key 可在此修改</strong>。API Key 只提交给开发者接口
              <code>/api/admin/model-config</code> 和 <code>/api/admin/model-config/probe</code>，由服务端使用
              <strong>AES-256-GCM 加密保存</strong>；<strong>页面不回显密钥</strong>，不写入浏览器 localStorage，
              不进入日志、审计、反馈或 Git。响应只返回脱敏后的配置状态。
            </p>
            <p className="mt-1">
              <strong>密钥来源优先级：后台加密密钥 &gt; 服务端环境变量 &gt; 未配置。</strong>
              后台未保存密钥时，才会使用服务端环境变量 <code>DEEPSEEK_API_KEY</code> 兜底。
              保存生成新版本后，<strong>新请求立即使用新配置</strong>，已经开始运行的计划继续使用开始时的旧版本。
            </p>
            <p className="mt-1 rounded-lg border border-[#C96432]/25 bg-[#FCF0E8]/70 px-2.5 py-1.5 text-[12.5px] leading-5 text-[#7A3F1D]">
              注意：加密密钥由服务端环境变量 <code>SESSION_SECRET</code> 派生。<strong>SESSION_SECRET 丢失或变更会导致已保存的 API Key 无法解密</strong>，
              此时会按优先级回退到服务端环境变量（或变为未配置），需要重新在后台填写 API Key。
            </p>
          </div>
        </div>
      </div>

      {config && (config.apiKeyStoredState === 'decrypt_failed' || config.apiKeyStoredState === 'secret_missing') && (
        <div
          className="rounded-2xl border border-[#C96432]/35 bg-[#FCF0E8] p-3.5 text-[13px] leading-6 text-[#7A3F1D]"
          role="alert"
        >
          <p className="font-semibold">
            {config.apiKeyStoredState === 'secret_missing' ? '服务端缺少 SESSION_SECRET，后台密钥暂时无法解密' : '后台已保存的 API Key 无法解密（SESSION_SECRET 已变更或丢失）'}
          </p>
          <p>
            错误码：<code>{config.apiKeyStoredState === 'secret_missing' ? 'SESSION_SECRET_MISSING' : 'API_KEY_DECRYPT_FAILED'}</code>。
            原密文仍保留在服务端配置文件中，不会假装可用，也不会回显任何密钥内容：
            {config.apiKeySource === 'env'
              ? '当前已按优先级回退使用服务端环境变量 DEEPSEEK_API_KEY。'
              : '当前没有可用的兜底密钥，模型调用会被明确拒绝。'}
            请先恢复原 SESSION_SECRET；如果无法恢复，请重新填写 API Key（或点「清除后台密钥」回退环境变量）。
          </p>
        </div>
      )}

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
            当前密钥来源（优先级：后台加密密钥 &gt; 服务端环境变量 &gt; 未配置）：
            {config.apiKeySource === 'store' ? (
              <span className="font-medium text-[#2B6E57]">
                后台加密保存（已配置，不回显）{config.apiKeyUpdatedAt ? ` · ${formatTime(config.apiKeyUpdatedAt)} 更新` : ''}
              </span>
            ) : config.apiKeySource === 'env' ? (
              <span className="font-medium text-[#2B6E57]">服务端环境变量（已配置，不展示）</span>
            ) : (
              <span className="font-medium text-[#C96432]">未配置（可在上方填写 API Key，或配置服务端环境变量）</span>
            )}
          </span>
          <span>非密钥配置来源：{config.source === 'store' ? '后台保存的配置' : '环境变量默认值'}</span>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block sm:col-span-2">
          <span className={labelCls}>接口地址（Base URL）</span>
          <input type="url" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} className={inputCls} placeholder="https://open.bigmodel.cn/api/paas/v4" />
        </label>
        <div className="block sm:col-span-2">
          <label htmlFor="model-api-key" className={`${labelCls} flex flex-wrap items-center gap-1.5`}>
            <KeyRound className="h-3.5 w-3.5 text-[#2B6E57]" aria-hidden="true" />
            API Key（可选，留空表示保持当前密钥不变）
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              id="model-api-key"
              type="password"
              autoComplete="new-password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              className={`${inputCls} min-w-[220px] flex-1`}
              placeholder={
                config?.apiKeyStoredState === 'decrypt_failed' || config?.apiKeyStoredState === 'secret_missing'
                  ? '后台保存的密钥无法解密；请重新输入 API Key，或先清除后台密钥'
                  : config?.apiKeySource === 'store'
                    ? '已加密保存，不回显；如需更换请重新输入'
                    : config?.apiKeySource === 'env'
                      ? '当前使用环境变量密钥；如需覆盖请在这里填写'
                      : '请填写模型服务的 API Key'
              }
            />
            {(config?.apiKeySource === 'store' ||
              (config?.apiKeyStoredState && config.apiKeyStoredState !== 'none')) && (
              <button
                type="button"
                disabled={saving || probing}
                onClick={() => void handleClearKey()}
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-[#C96432]/30 bg-white px-3.5 text-[13px] font-semibold text-[#A34A1F] hover:bg-[#FCF0E8] disabled:opacity-60"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                清除后台密钥
              </button>
            )}
          </div>
          <p className="mt-1 text-[12px] leading-5 text-[#72827B]">
            仅提交给开发者接口（测试连通性 / 保存配置）；服务端用 AES-256-GCM 加密保存，页面不回显，不写入 localStorage、日志、审计、反馈或 Git。
            留空表示保持当前密钥不变；清除后台密钥后会按优先级回退到服务端环境变量或未配置。
          </p>
        </div>
        <label className="block">
          <span className={labelCls}>模型名称</span>
          <input type="text" value={model} onChange={(e) => setModel(e.target.value)} className={inputCls} placeholder="GLM-5.3-Flash" />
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
            {THINKING_LEVELS.map((lv) => {
              const result = probe?.thinkingProbeResults?.find((p) => p.level === lv);
              const status = result ? (result.accepted ? ' · 已实测支持' : ' · 该模型不接受') : '';
              return (
                <option key={lv} value={lv}>
                  {thinkingLevelLabel(lv)}{status}
                </option>
              );
            })}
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
        <label className="flex items-start gap-2 rounded-xl border border-[rgba(28,43,37,0.12)] bg-white p-3 text-[13px] leading-5 text-[#53635C] sm:col-span-2">
          <input
            type="checkbox"
            checked={sendReasoningEffort}
            onChange={(e) => setSendReasoningEffort(e.target.checked)}
            className="mt-0.5 h-4 w-4 accent-[#2B6E57]"
          />
          <span>
            <strong className="text-[#1C2B25]">发送思考强度参数（reasoning_effort，默认开启）</strong>
            <br />
            开启后请求体携带所选档位（low / high / max）。若模型不认该参数并返回 HTTP 400，服务端会自动去掉该参数重试一次；
            如果反复被拒或供应商不支持，可关闭此开关（请求体将不发送 reasoning_effort）。
          </span>
        </label>
      </div>

      {(diagnostics?.reasoningEffortRejected ||
        (probe?.ok &&
          (probe.thinkingProbeResults ?? []).filter((p) => p.level === 'low' || p.level === 'high' || p.level === 'max').length > 0 &&
          (probe.thinkingProbeResults ?? [])
            .filter((p) => p.level === 'low' || p.level === 'high' || p.level === 'max')
            .every((p) => !p.accepted))) && (
        <div
          className="flex items-start gap-2 rounded-xl border border-[#C96432]/35 bg-[#FCF0E8] p-3 text-[13.5px] text-[#1C2B25]"
          role="alert"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#C96432]" aria-hidden="true" />
          <span>
            <strong>当前模型不接受思考强度参数，建议关闭发送。</strong>
            {diagnostics?.reasoningEffortRejectedModel ? `（最近触发模型：${diagnostics.reasoningEffortRejectedModel}）` : ''}
            关闭上方的“发送思考强度参数”后保存配置即可。
          </span>
        </div>
      )}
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
            <div className="mt-2 space-y-1.5 rounded-lg bg-white/70 p-2.5 text-[12.5px] leading-5 text-[#53635C]">
              <div>
                <span className="font-semibold text-[#1C2B25]">思考强度行为实测（固定极短问题，每次小额度请求）：</span>
                <ul className="mt-1 space-y-0.5">
                  {(probe.thinkingProbeResults ?? []).map((item) => (
                    <li key={item.level}>
                      <span>{thinkingProbeLevelLabel(item.level)}：</span>
                      <strong className={item.accepted ? 'text-[#2B6E57]' : 'text-[#A34A1F]'}>
                        {item.accepted
                          ? '已实测支持'
                          : item.outcome === 'rejected'
                            ? '该模型不接受'
                            : '该模型不接受（实测未完成）'}
                      </strong>
                      <span>
                        {' '}· 耗时 {item.latencyMs} ms · reasoning_tokens {item.reasoningTokens ?? '—'}
                        {item.httpStatus ? ` · HTTP ${item.httpStatus}` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <span className="font-semibold text-[#1C2B25]">已实测支持的思考强度：</span>
                {probe.supportedThinkingLevels.length > 0
                  ? probe.supportedThinkingLevels.map((lv) => `${lv}（${thinkingLevelLabel(lv)}）`).join('、')
                  : '暂无（只把行为实测被接受的档位视为支持）'}
              </div>
              <div>
                <span className="font-semibold text-[#1C2B25]">供应商元数据确认的上下文长度：</span>
                {probe.supportedContextLengths.length > 0
                  ? probe.supportedContextLengths.map((len) => `${len / 1000}K`).join('、')
                  : '未确认（元数据未返回可确认的上下文档位）'}
              </div>
              {probe.note && <div className="text-[#72827B]">{probe.note}</div>}
            </div>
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
                  <strong>
                    {entry.action === 'save' ? '保存配置' : entry.action === 'migrate' ? '配置迁移' : '测试连通性'}
                  </strong>
                  <span className="ml-1.5 text-[#53635C]">
                    v{entry.version} · {entry.byUsername || '开发者'}
                    {(entry.action === 'save' || entry.action === 'migrate') && entry.changedFields.length > 0
                      ? ` · 变更：${entry.changedFields.map((f) => FIELD_LABELS[f] || f).join('、')}`
                      : ''}
                    {entry.note ? ` · ${entry.note}` : ''}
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
