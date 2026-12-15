import React from 'react';

interface BrandMarkProps {
  className?: string;
}

/**
 * 定制品牌印章：双圆交融的蒙氏木作积木几何图形，象征普通幼儿与特需幼儿的自然融合。
 */
export const BrandMark: React.FC<BrandMarkProps> = ({ className = 'h-9 w-9' }) => (
  <svg
    viewBox="0 0 40 40"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-hidden="true"
  >
    <rect width="40" height="40" rx="11" fill="#1B2A29" />
    {/* 温暖赤陶弧块 */}
    <circle cx="15.5" cy="20.5" r="8.2" fill="#C85A32" fillOpacity="0.92" />
    {/* 森苔绿半透明交融块 */}
    <circle cx="24.8" cy="19.5" r="8.2" fill="#2D6A4F" fillOpacity="0.88" />
    {/* 宣纸白高光交汇弧 */}
    <path
      d="M20.15 13.7C21.95 15.2 23 17.45 23 20C23 22.55 21.95 24.8 20.15 26.3C18.35 24.8 17.3 22.55 17.3 20C17.3 17.45 18.35 15.2 20.15 13.7Z"
      fill="#F5F2EB"
      fillOpacity="0.92"
    />
  </svg>
);
