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
}

export const RadarScoreCard: React.FC<RadarScoreCardProps> = ({
  title,
  subtitle,
  data,
  primaryName,
  compareName
}) => {
  return (
    <div className="print-card atelier-card rounded-2xl p-4 sm:p-5">
      <div className="mb-3">
        <h3 className="font-editorial text-base font-bold text-[#1B2A29]">{title}</h3>
        {subtitle && <p className="mt-0.5 text-xs text-[#5C6B68]">{subtitle}</p>}
      </div>

      <div className="grid grid-cols-1 items-center gap-4 md:grid-cols-12">
        <div className="h-[245px] w-full md:col-span-7">
          <ResponsiveContainer width="100%" height="100%">
            <RadarChart cx="50%" cy="50%" outerRadius="72%" data={data}>
              <PolarGrid stroke="#D8D2C5" />
              <PolarAngleAxis
                dataKey="dimension"
                tick={{ fill: '#1B2A29', fontSize: 11.5, fontWeight: 600 }}
              />
              <PolarRadiusAxis
                angle={90}
                domain={[0, 5]}
                tickCount={6}
                tick={{ fontSize: 10, fill: '#7B8885' }}
              />
              {compareName && (
                <Radar
                  name={compareName}
                  dataKey="compareScore"
                  stroke="#C85A32"
                  fill="#C85A32"
                  fillOpacity={0.14}
                  strokeWidth={2}
                  strokeDasharray="4 4"
                />
              )}
              <Radar
                name={primaryName}
                dataKey="score"
                stroke="#2D6A4F"
                fill="#2D6A4F"
                fillOpacity={0.25}
                strokeWidth={2.4}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#FFFEFB',
                  borderColor: '#E5DFD2',
                  borderRadius: '12px',
                  fontSize: '12px'
                }}
              />
              <Legend wrapperStyle={{ fontSize: '11.5px' }} />
            </RadarChart>
          </ResponsiveContainer>
        </div>

        <div className="space-y-2 md:col-span-5" aria-label="维度数值汇总">
          {data.map((row) => {
            const delta =
              typeof row.compareScore === 'number'
                ? Number((row.score - row.compareScore).toFixed(1))
                : null;
            const pct = Math.min(100, Math.max(0, (row.score / 5) * 100));
            return (
              <div
                key={row.dimension}
                className="atelier-card-soft rounded-xl px-3 py-2 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[#1B2A29]">{row.dimension}</span>
                  <div className="tabular-nums flex items-center gap-1.5">
                    {typeof row.compareScore === 'number' && (
                      <span className="text-[#8B9794]">{row.compareScore} →</span>
                    )}
                    <span className="font-bold text-[#2D6A4F]">{row.score}</span>
                    <span className="text-[11px] text-[#8B9794]">/ 5</span>
                    {delta !== null && delta !== 0 && (
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                          delta > 0
                            ? 'bg-[#2D6A4F]/12 text-[#2D6A4F]'
                            : 'bg-[#C85A32]/12 text-[#C85A32]'
                        }`}
                      >
                        {delta > 0 ? `+${delta}` : delta}
                      </span>
                    )}
                  </div>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#E6E0D3]">
                  <div
                    className="h-full rounded-full bg-[#2D6A4F] transition-all"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
