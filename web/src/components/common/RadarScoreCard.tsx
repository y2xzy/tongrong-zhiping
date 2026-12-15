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
    <div className="print-card rounded-2xl border border-[#E7E2D8] bg-white p-4 shadow-xs">
      <div className="mb-2">
        <h3 className="text-base font-bold text-[#1C252C]">{title}</h3>
        {subtitle && <p className="text-xs text-[#52606D]">{subtitle}</p>}
      </div>

      <div className="grid grid-cols-1 items-center gap-3 md:grid-cols-5">
        <div className="h-[250px] w-full md:col-span-3">
          <ResponsiveContainer width="100%" height="100%">
            <RadarChart cx="50%" cy="50%" outerRadius="72%" data={data}>
              <PolarGrid stroke="#CBD5E1" />
              <PolarAngleAxis dataKey="dimension" tick={{ fill: '#1C252C', fontSize: 12, fontWeight: 600 }} />
              <PolarRadiusAxis angle={90} domain={[0, 5]} tickCount={6} tick={{ fontSize: 10, fill: '#64748B' }} />
              {compareName && (
                <Radar
                  name={compareName}
                  dataKey="compareScore"
                  stroke="#D97706"
                  fill="#D97706"
                  fillOpacity={0.18}
                  strokeWidth={2}
                  strokeDasharray="4 4"
                />
              )}
              <Radar
                name={primaryName}
                dataKey="score"
                stroke="#155E63"
                fill="#155E63"
                fillOpacity={0.28}
                strokeWidth={2.5}
              />
              <Tooltip />
              <Legend wrapperStyle={{ fontSize: '12px' }} />
            </RadarChart>
          </ResponsiveContainer>
        </div>

        <div className="space-y-1.5 md:col-span-2" aria-label="维度数值汇总">
          {data.map((row) => {
            const delta =
              typeof row.compareScore === 'number'
                ? Number((row.score - row.compareScore).toFixed(1))
                : null;
            return (
              <div
                key={row.dimension}
                className="flex items-center justify-between rounded-lg border border-[#E7E2D8] bg-[#FAF8F4] px-3 py-1.5 text-xs"
              >
                <span className="font-medium text-[#1C252C]">{row.dimension}</span>
                <div className="flex items-center gap-2">
                  {typeof row.compareScore === 'number' && (
                    <span className="text-[#94A3B8]">{row.compareScore} →</span>
                  )}
                  <span className="font-bold text-[#155E63]">{row.score} / 5</span>
                  {delta !== null && delta !== 0 && (
                    <span
                      className={`rounded px-1.5 py-0.5 text-[11px] font-bold ${
                        delta > 0 ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {delta > 0 ? `+${delta}` : delta}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
