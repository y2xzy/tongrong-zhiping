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
    <section
      aria-label={title}
      className="surface-card rounded-2xl p-5 sm:p-6"
    >
      <div className="mb-4">
        <h3 className="font-editorial text-lg font-bold text-[#182220]">{title}</h3>
        {subtitle && <p className="mt-1 text-[13.5px] text-[#52605D]">{subtitle}</p>}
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
              <PolarGrid stroke="#DAD4C8" />
              <PolarAngleAxis
                dataKey="dimension"
                tick={{ fill: '#182220', fontSize: 12.5, fontWeight: 600 }}
              />
              <PolarRadiusAxis
                angle={90}
                domain={[0, 5]}
                tickCount={6}
                tick={{ fontSize: 11, fill: '#6E7A77' }}
              />
              {compareName && (
                <Radar
                  name={compareName}
                  dataKey="compareScore"
                  stroke="#D66F3A"
                  fill="#D66F3A"
                  fillOpacity={0.14}
                  strokeWidth={2}
                  strokeDasharray="4 4"
                />
              )}
              <Radar
                name={primaryName}
                dataKey="score"
                stroke="#2E735C"
                fill="#2E735C"
                fillOpacity={0.24}
                strokeWidth={2.4}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#FFFFFF',
                  borderColor: '#E5E0D5',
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
                className="rounded-xl border border-[rgba(24,34,32,0.08)] bg-[#FAF9F6] px-3.5 py-2.5"
              >
                <div className="flex items-center justify-between gap-3">
                  <span className="min-w-0 truncate text-[13.5px] font-semibold text-[#182220]">
                    {row.dimension}
                  </span>
                  <div className="tabular-nums flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[13.5px]">
                    {typeof row.compareScore === 'number' && (
                      <span className="text-[#6E7A77]">{row.compareScore} →</span>
                    )}
                    <span className="font-bold text-[#2E735C]">{row.score}</span>
                    <span className="text-[12.5px] text-[#6E7A77]">/ 5</span>
                    {delta !== null && delta !== 0 && (
                      <span
                        className={`rounded-full px-2 py-0.5 text-[12px] font-bold ${
                          delta > 0
                            ? 'bg-[#E6F3EC] text-[#2E735C]'
                            : 'bg-[#FDF1EA] text-[#D66F3A]'
                        }`}
                      >
                        {delta > 0 ? `+${delta}` : delta}
                      </span>
                    )}
                  </div>
                </div>
                <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[#E5E1D8]">
                  <div
                    className="h-full rounded-full bg-[#2E735C] transition-all duration-300"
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
