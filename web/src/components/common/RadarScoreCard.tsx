import React from 'react';
import {
  Legend,
  PolarAngleAxis,
  PolarGrid,
  PolarRadiusAxis,
  Radar,
  RadarChart,
  ResponsiveContainer,
  Tooltip
} from 'recharts';

export interface RadarDatum {
  dimension: string;
  score: number;
  compareScore?: number;
}

interface RadarScoreCardProps {
  title: string;
  subtitle?: string;
  data: RadarDatum[];
  primaryName: string;
  compareName?: string;
  layout?: 'auto' | 'stacked';
}

export const RadarScoreCard: React.FC<RadarScoreCardProps> = ({
  title,
  subtitle,
  data,
  primaryName,
  compareName,
  layout = 'auto'
}) => {
  const isStacked = layout === 'stacked';

  return (
    <section aria-label={title} className="surface-card rounded-2xl p-5 sm:p-6">
      <div className="mb-4">
        <h3 className="font-editorial text-[17px] font-bold text-[#1C2B25]">{title}</h3>
        {subtitle && <p className="mt-1 text-[13.5px] text-[#53635C]">{subtitle}</p>}
      </div>

      <div
        className={
          isStacked
            ? 'grid grid-cols-1 gap-5'
            : 'grid grid-cols-1 items-center gap-6 lg:grid-cols-12'
        }
      >
        <div className={isStacked ? 'h-[250px] w-full' : 'h-[260px] w-full lg:col-span-6'}>
          <ResponsiveContainer width="100%" height="100%">
            <RadarChart cx="50%" cy="50%" outerRadius="70%" data={data}>
              <PolarGrid stroke="#DDD6C7" />
              <PolarAngleAxis
                dataKey="dimension"
                tick={{ fill: '#1C2B25', fontSize: 12.5, fontWeight: 600 }}
              />
              <PolarRadiusAxis
                angle={90}
                domain={[0, 5]}
                tickCount={6}
                tick={{ fontSize: 11, fill: '#72827B' }}
              />
              {compareName && (
                <Radar
                  name={compareName}
                  dataKey="compareScore"
                  stroke="#C96432"
                  fill="#C96432"
                  fillOpacity={0.14}
                  strokeWidth={2}
                  strokeDasharray="4 4"
                />
              )}
              <Radar
                name={primaryName}
                dataKey="score"
                stroke="#2B6E57"
                fill="#2B6E57"
                fillOpacity={0.22}
                strokeWidth={2.3}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#FFFFFF',
                  borderColor: '#E5DFD3',
                  borderRadius: '12px',
                  fontSize: '13px'
                }}
              />
              <Legend wrapperStyle={{ fontSize: '12.5px' }} />
            </RadarChart>
          </ResponsiveContainer>
        </div>

        <div
          className={isStacked ? 'grid grid-cols-1 gap-2.5 sm:grid-cols-2' : 'space-y-2.5 lg:col-span-6'}
          aria-label="各维度评分明细"
        >
          {data.map((row) => {
            const delta =
              typeof row.compareScore === 'number'
                ? Number((row.score - row.compareScore).toFixed(1))
                : null;
            const pct = Math.min(100, Math.max(0, (row.score / 5) * 100));
            return (
              <div
                key={row.dimension}
                className="rounded-xl border border-[rgba(28,43,37,0.08)] bg-[#FBF8F2] px-3.5 py-2.5"
              >
                <div className="flex items-center justify-between gap-3">
                  <span className="min-w-0 truncate text-[13.5px] font-semibold text-[#1C2B25]">
                    {row.dimension}
                  </span>
                  <div className="tabular-nums flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[13.5px]">
                    {typeof row.compareScore === 'number' && (
                      <span className="text-[#72827B]">{row.compareScore} →</span>
                    )}
                    <span className="font-bold text-[#2B6E57]">{row.score}</span>
                    <span className="text-[12.5px] text-[#72827B]">/ 5</span>
                    {delta !== null && delta !== 0 && (
                      <span
                        className={`rounded-md px-1.5 py-0.5 text-[12px] font-bold ${
                          delta > 0
                            ? 'bg-[#E5F2EC] text-[#2B6E57]'
                            : 'bg-[#FCF0E8] text-[#C96432]'
                        }`}
                      >
                        {delta > 0 ? `+${delta}` : delta}
                      </span>
                    )}
                  </div>
                </div>
                <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[#E5DFD3]">
                  <div
                    className="h-full rounded-full bg-[#2B6E57] transition-all duration-300"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
};
