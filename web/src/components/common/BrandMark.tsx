import React from 'react';

interface BrandMarkProps {
  className?: string;
}

/**
 * 童融智评图标：戴黎锦头带的椰子娃娃（静态资源 public/brand-icon.png，圆形透明底）。
 */
export const BrandMark: React.FC<BrandMarkProps> = ({ className = 'h-9 w-9' }) => (
  <img
    src="/brand-icon.png"
    alt=""
    aria-hidden="true"
    draggable={false}
    width={192}
    height={192}
    className={`${className} object-contain`}
  />
);
