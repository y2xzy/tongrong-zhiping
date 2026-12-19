import React, { useCallback, useEffect, useState } from 'react';
import type { TeacherDevelopmentAnalytics } from '@shared/agent/teacherDevelopment';

interface TeacherDevelopmentViewProps {
  onBack: () => void;
}

async function fetchTeacherDevelopment(from: string, to: string): Promise<TeacherDevelopmentAnalytics> {
  const params = new URLSearchParams();
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  const resp = await fetch(`/api/teacher-development${params.size ? `?${params.toString()}` : ''}`, {
    credentials: 'include'
  });
  const data = (await resp.json().catch(() => ({}))) as {
    ok?: boolean;
    message?: string;
    analytics?: TeacherDevelopmentAnalytics;
  };
  if (!resp.ok || !data.ok || !data.analytics) {
    throw new Error(data.message || '专业发展分析暂时没有加载成功，请稍后再试。');
  }
  return data.analytics;
}

function percent(rate: number): string {
  return `${Math.round(rate * 100)}%`;
}

export const TeacherDevelopmentView: React.FC<TeacherDevelopmentViewProps> = ({ onBack }) => {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [analytics, setAnalytics] = useState<TeacherDevelopmentAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async (rangeFrom: string, rangeTo: string) => {
    setLoading(true);
    setError('');
    try {
      const result = await fetchTeacherDevelopment(rangeFrom, rangeTo);
      setAnalytics(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : '专业发展分析暂时没有加载成功，请稍后再试。');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load('', '');
  }, [load]);

  return (
    <section className="mx-auto w-full max-w-4xl overflow-y-auto px-4 py-6 sm:px-6" aria-label="我的专业发展">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[22px] font-bold text-[#1C2B25]">我的专业发展</h1>
          <p className="mt-1 text-[13.5px] leading-relaxed text-[#53635C]">
            只按当前登录账号和您保存的观察记录做事实统计，帮助老师看到自己的记录习惯和下一步练习方向；不打分、不评级、不与他人比较。
          </p>
        </div>
        <button
          type="button"
          onClick={onBack}
          className="min-h-[36px] rounded-xl border border-[rgba(28,43,37,0.12)] px-3.5 text-[13px] font-medium text-[#53635C] hover:bg-[#F5F1E7]"
        >
          返回工作台
        </button>
      </div>

      <form
        className="mb-5 flex flex-wrap items-end gap-3 rounded-2xl border border-[rgba(28,43,37,0.1)] bg-white p-4"
        onSubmit={(e) => {
          e.preventDefault();
          void load(from, to);
        }}
      >
        <label className="space-y-1 text-[13px] text-[#53635C]">
          <span className="block font-medium">开始日期（可选）</span>
          <input
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            className="min-h-[38px] rounded-lg border border-[rgba(28,43,37,0.14)] px-2.5 text-[14px] text-[#1C2B25]"
          />
        </label>
        <label className="space-y-1 text-[13px] text-[#53635C]">
          <span className="block font-medium">结束日期（可选）</span>
          <input
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            className="min-h-[38px] rounded-lg border border-[rgba(28,43,37,0.14)] px-2.5 text-[14px] text-[#1C2B25]"
          />
        </label>
        <button
          type="submit"
          disabled={loading}
          className="min-h-[38px] rounded-xl bg-[#2B6E57] px-4 text-[13.5px] font-semibold text-white disabled:opacity-55"
        >
          {loading ? '正在统计...' : '按时间范围查看'}
        </button>
        {(from || to) && (
          <button
            type="button"
            onClick={() => {
              setFrom('');
              setTo('');
              void load('', '');
            }}
            className="min-h-[38px] rounded-xl px-3 text-[13px] text-[#53635C] hover:bg-[#F5F1E7]"
          >
            清空时间范围
          </button>
        )}
      </form>

      {error && (
        <div role="alert" className="rounded-xl border border-[#C96432]/30 bg-[#FCF0E8] p-4 text-[14px] text-[#A2471B]">
          {error}
        </div>
      )}

      {!error && analytics && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-2xl border border-[rgba(28,43,37,0.1)] bg-white p-4">
              <div className="text-[12.5px] text-[#53635C]">观察记录</div>
              <div className="mt-1 text-[24px] font-bold tabular-nums text-[#1C2B25]">{analytics.recordCount} 条</div>
            </div>
            <div className="rounded-2xl border border-[rgba(28,43,37,0.1)] bg-white p-4">
              <div className="text-[12.5px] text-[#53635C]">覆盖场景</div>
              <div className="mt-1 text-[24px] font-bold tabular-nums text-[#1C2B25]">{analytics.sceneCoverage.totalSceneTypes} 种</div>
            </div>
            <div className="rounded-2xl border border-[rgba(28,43,37,0.1)] bg-white p-4">
              <div className="text-[12.5px] text-[#53635C]">写了客观事实</div>
              <div className="mt-1 text-[24px] font-bold tabular-nums text-[#1C2B25]">{percent(analytics.objectiveDescription.rate)}</div>
              <div className="text-[11.5px] text-[#72827B]">平均每条 {analytics.objectiveDescription.averageFacts} 条</div>
            </div>
            <div className="rounded-2xl border border-[rgba(28,43,37,0.1)] bg-white p-4">
              <div className="text-[12.5px] text-[#53635C]">已复盘支持</div>
              <div className="mt-1 text-[24px] font-bold tabular-nums text-[#1C2B25]">{percent(analytics.reviewCompletion.rate)}</div>
              <div className="text-[11.5px] text-[#72827B]">{analytics.reviewCompletion.reviewedCount} / {analytics.reviewCompletion.total} 条</div>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="rounded-2xl border border-[rgba(28,43,37,0.1)] bg-white p-4">
              <h2 className="text-[15px] font-bold text-[#1C2B25]">场景覆盖</h2>
              {analytics.sceneCoverage.distribution.length === 0 ? (
                <p className="mt-2 text-[13.5px] text-[#72827B]">还没有观察记录。</p>
              ) : (
                <ul className="mt-2 space-y-1.5 text-[13.5px] text-[#1C2B25]">
                  {analytics.sceneCoverage.distribution.map((item) => (
                    <li key={item.scene} className="flex justify-between gap-2">
                      <span>{item.scene}</span>
                      <span className="tabular-nums text-[#53635C]">{item.count} 次</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="rounded-2xl border border-[rgba(28,43,37,0.1)] bg-white p-4">
              <h2 className="text-[15px] font-bold text-[#1C2B25]">支持结果分布</h2>
              <ul className="mt-2 space-y-1.5 text-[13.5px] text-[#1C2B25]">
                {analytics.supportResultDistribution.map((item) => (
                  <li key={item.status} className="flex justify-between gap-2">
                    <span>{item.status}</span>
                    <span className="tabular-nums text-[#53635C]">{item.count} 条</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="rounded-2xl border border-[rgba(28,43,37,0.1)] bg-white p-4">
              <h2 className="text-[15px] font-bold text-[#1C2B25]">常用支持策略</h2>
              {analytics.supportStrategyDistribution.length === 0 ? (
                <p className="mt-2 text-[13.5px] text-[#72827B]">记录里还没有写下支持策略。</p>
              ) : (
                <ul className="mt-2 space-y-1.5 text-[13.5px] leading-relaxed text-[#1C2B25]">
                  {analytics.supportStrategyDistribution.map((item) => (
                    <li key={item.strategy} className="flex justify-between gap-3">
                      <span>{item.strategy}</span>
                      <span className="shrink-0 tabular-nums text-[#53635C]">{item.count} 次</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="rounded-2xl border border-[rgba(28,43,37,0.1)] bg-white p-4">
              <h2 className="text-[15px] font-bold text-[#1C2B25]">常关注的发展领域</h2>
              {analytics.frequentDevelopmentDomains.length === 0 ? (
                <p className="mt-2 text-[13.5px] text-[#72827B]">暂无数据。</p>
              ) : (
                <ul className="mt-2 space-y-1.5 text-[13.5px] text-[#1C2B25]">
                  {analytics.frequentDevelopmentDomains.map((item) => (
                    <li key={item.domain} className="flex justify-between gap-2">
                      <span>{item.label}</span>
                      <span className="tabular-nums text-[#53635C]">{item.count} 次</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <div className="rounded-2xl border border-[rgba(43,110,87,0.2)] bg-[#F7FBF9] p-4">
            <h2 className="text-[15px] font-bold text-[#1C2B25]">下一阶段练习建议（只给练习方向，不做评级）</h2>
            <ul className="mt-2 space-y-1.5 text-[13.5px] leading-relaxed text-[#1C2B25]">
              {analytics.nextPracticeSuggestions.map((suggestion, idx) => (
                <li key={idx}>• {suggestion}</li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </section>
  );
};