import React from 'react';

/**
 * Very faint decorative coconut-leaf linework for empty-state / header corners.
 */
export const CoconutLeafCorner: React.FC<{ className?: string }> = ({ className = '' }) => (
  <svg
    viewBox="0 0 180 140"
    fill="none"
    aria-hidden="true"
    className={`pointer-events-none select-none ${className}`}
  >
    <path
      d="M170 8 C115 24, 68 58, 22 126"
      stroke="#2E735C"
      strokeWidth="1.5"
      strokeLinecap="round"
      opacity="0.11"
    />
    <path
      d="M142 20 C112 10, 80 18, 52 38 M120 34 C86 28, 52 44, 24 72 M95 54 C62 54, 34 74, 12 104 M134 26 C138 56, 126 90, 100 120 M108 44 C106 76, 90 104, 66 128"
      stroke="#2E735C"
      strokeWidth="1.2"
      strokeLinecap="round"
      opacity="0.085"
    />
  </svg>
);

/**
 * Subtle coastal wave line for sidebar bottom motto area.
 */
export const GentleWaveFooter: React.FC<{ className?: string }> = ({ className = '' }) => (
  <svg
    viewBox="0 0 240 28"
    fill="none"
    aria-hidden="true"
    className={`pointer-events-none select-none w-full ${className}`}
  >
    <path
      d="M0 16 Q30 6, 60 16 T120 16 T180 16 T240 16"
      stroke="#3E82A6"
      strokeWidth="1.2"
      opacity="0.18"
    />
    <path
      d="M0 22 Q35 13, 70 22 T140 22 T210 22 T240 22"
      stroke="#2E735C"
      strokeWidth="1"
      opacity="0.14"
    />
  </svg>
);

/**
 * Fine 3D-printed layer lines visual motif for the Toy Workshop corner.
 */
export const LayerLinesBadge: React.FC<{ className?: string }> = ({ className = '' }) => (
  <svg
    viewBox="0 0 110 36"
    fill="none"
    aria-hidden="true"
    className={`pointer-events-none select-none ${className}`}
  >
    {[6, 12, 18, 24, 30].map((y, i) => (
      <line
        key={y}
        x1={10 + i * 6}
        y1={y}
        x2={106}
        y2={y}
        stroke={i % 2 === 0 ? '#2E735C' : '#3E82A6'}
        strokeWidth="1.25"
        strokeLinecap="round"
        opacity={0.14 + i * 0.03}
      />
    ))}
  </svg>
);
