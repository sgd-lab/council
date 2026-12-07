import React, { memo } from 'react';

interface CouncilLogoProps {
  compact?: boolean;
  className?: string;
}

/**
 * The Quorum Seal / Tri-Arc C — an architectural 32×32 geometric emblem.
 * Three precision faceted council arcs in a 270° open C formation convene
 * around a central keystone diamond, breathing directly on the canvas.
 */
export const CouncilLogo: React.FC<CouncilLogoProps> = memo(({ compact = false, className = '' }) => (
  <div
    className={`group inline-flex items-center gap-2 select-none whitespace-nowrap shrink-0 ${className}`}
    aria-label="Council Research Studio"
  >
    <svg
      width={compact ? 24 : 25}
      height={compact ? 24 : 25}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="block shrink-0"
      aria-hidden="true"
    >
      {/* Top council arc (238° → 318°) */}
      <path
        d="M8.58 4.13A14 14 0 0 1 26.40 6.63L22.84 9.84A9.2 9.2 0 0 0 11.12 8.20Z"
        fill="var(--c-ink)"
      />
      {/* Left spine arc (140° → 220°) */}
      <path
        d="M5.28 25.00A14 14 0 0 1 5.28 7.00L8.95 10.09A9.2 9.2 0 0 0 8.95 21.91Z"
        fill="var(--c-ink)"
      />
      {/* Bottom accent arc (42° → 122°) */}
      <path
        d="M26.40 25.37A14 14 0 0 1 8.58 27.87L11.12 23.80A9.2 9.2 0 0 0 22.84 22.16Z"
        fill="var(--c-accent)"
      />
      {/* Central evidence keystone diamond */}
      <path
        d="M16 11.4L20.6 16L16 20.6L11.4 16Z"
        fill="var(--c-signal-active)"
        className="origin-center transition-transform duration-300 ease-out group-hover:rotate-90"
        style={{ transformBox: 'view-box' }}
      />
    </svg>

    {!compact && (
      <span className="font-editorial font-semibold tracking-[-0.035em] text-[18.5px] leading-none text-ink">
        Council
      </span>
    )}
  </div>
));
