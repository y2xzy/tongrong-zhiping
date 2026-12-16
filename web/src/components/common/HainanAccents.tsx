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
      stroke="#2B6E57"
      strokeWidth="1.5"
      strokeLinecap="round"
      opacity="0.11"
    />
    <path
      d="M142 20 C112 10, 80 18, 52 38 M120 34 C86 28, 52 44, 24 72 M95 54 C62 54, 34 74, 12 104 M134 26 C138 56, 126 90, 100 120 M108 44 C106 76, 90 104, 66 128"
      stroke="#2B6E57"
      strokeWidth="1.2"
      strokeLinecap="round"
      opacity="0.08"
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
      stroke="#367699"
      strokeWidth="1.2"
      opacity="0.18"
    />
    <path
      d="M0 22 Q35 13, 70 22 T140 22 T210 22 T240 22"
      stroke="#2B6E57"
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
        stroke={i % 2 === 0 ? '#2B6E57' : '#367699'}
        strokeWidth="1.25"
        strokeLinecap="round"
        opacity={0.16 + i * 0.03}
      />
    ))}
  </svg>
);

/**
 * Handcrafted 1.5px stroke icons tailored for early childhood observation, lesson notebook, and 3D wooden toy craft.
 */
export const NotebookSketchIcon: React.FC<{ className?: string }> = ({ className = 'h-6 w-6' }) => (
  <svg viewBox="0 0 28 28" fill="none" aria-hidden="true" className={className}>
    <rect x="6" y="4" width="16" height="20" rx="3" stroke="currentColor" strokeWidth="1.6" />
    <path d="M10 10H18M10 14.5H16M10 19H14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    <circle cx="19.5" cy="19.5" r="2.2" fill="currentColor" fillOpacity="0.22" stroke="currentColor" strokeWidth="1.4" />
  </svg>
);

export const LessonClipboardIcon: React.FC<{ className?: string }> = ({ className = 'h-6 w-6' }) => (
  <svg viewBox="0 0 28 28" fill="none" aria-hidden="true" className={className}>
    <path d="M9 5.5H7.5C6.12 5.5 5 6.62 5 8V22C5 23.38 6.12 24.5 7.5 24.5H20.5C21.88 24.5 23 23.38 23 22V8C23 6.62 21.88 5.5 20.5 5.5H19" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    <rect x="9.5" y="3.5" width="9" height="4" rx="1.5" stroke="currentColor" strokeWidth="1.5" />
    <path d="M9.5 13L12.2 15.5L18.5 10.5" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M9.5 19.5H17.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

export const WoodToyBlockIcon: React.FC<{ className?: string }> = ({ className = 'h-6 w-6' }) => (
  <svg viewBox="0 0 28 28" fill="none" aria-hidden="true" className={className}>
    <path d="M14 3.5L23 8.5V19.5L14 24.5L5 19.5V8.5L14 3.5Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
    <path d="M5 8.5L14 13.5L23 8.5" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    <path d="M14 13.5V24.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    <circle cx="14" cy="8.4" r="1.7" fill="currentColor" fillOpacity="0.24" stroke="currentColor" strokeWidth="1.2" />
  </svg>
);
