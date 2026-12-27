import React, { memo } from 'react';

interface CouncilLogoProps {
  compact?: boolean;
  className?: string;
}

/**
 * The Quorum Seal / Tri-Arc C — an architectural 24×24 geometric emblem.
 * Three precision faceted council arcs in a 270° open C formation convene
 * around a central keystone diamond, breathing directly on the canvas.
 */
export const CouncilLogo: React.FC<CouncilLogoProps> = memo(({ compact = false, className = '' }) => (
  <div
    className={`group inline-flex items-center gap-2 select-none whitespace-nowrap shrink-0 ${className}`}
    aria-label="Council Research Studio"
  >
    <svg
      width={24}
      height={24}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="block shrink-0"
      aria-hidden="true"
    >
      <path
        d="M8.58 4.13A14 14 0 0 1 26.40 6.63L22.84 9.84A9.2 9.2 0 0 0 11.12 8.20Z"
        fill="var(--foreground)"
      />
      <path
        d="M5.28 25.00A14 14 0 0 1 5.28 7.00L8.95 10.09A9.2 9.2 0 0 0 8.95 21.91Z"
        fill="var(--foreground)"
      />
      <path
        d="M26.40 25.37A14 14 0 0 1 8.58 27.87L11.12 23.80A9.2 9.2 0 0 0 22.84 22.16Z"
        fill="var(--c-accent)"
      />
      <path
        d="M16 11.4L20.6 16L16 20.6L11.4 16Z"
        fill="var(--c-accent)"
        className="origin-center transition-transform duration-300 ease-out group-hover:rotate-90"
        style={{ transformBox: 'view-box' }}
      />
    </svg>

    {!compact && (
      <span className="font-editorial font-semibold tracking-[-0.03em] text-[18px] leading-none text-ink">
        Council
      </span>
    )}
  </div>
));

interface AnimatedCouncilMarkProps {
  size?: number;
  className?: string;
}

/**
 * Animated Quorum Seal / Tri-Arc C mark for branded loading states.
 * The three faceted arcs convene in a staggered architectural cadence while
 * the central keystone diamond executes a precision quarter-turn and a fine
 * concentric accent hairline traces the 270° open C perimeter.
 */
export const AnimatedCouncilMark: React.FC<AnimatedCouncilMarkProps> = memo(
  ({ size = 44, className = '' }) => (
    <svg
      width={size}
      height={size}
      viewBox="-2 -2 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={`block shrink-0 overflow-visible ${className}`}
      aria-hidden="true"
      data-testid="council-animated-logo"
    >
      {/* Subtle 270° orbital trace following the open C geometry */}
      <path
        d="M27.3 5.7A15.2 15.2 0 1 0 27.3 26.3"
        stroke="var(--c-accent)"
        strokeWidth="1.05"
        strokeLinecap="round"
        className="council-seal-orbit"
      />
      {/* Top arc */}
      <path
        d="M8.58 4.13A14 14 0 0 1 26.40 6.63L22.84 9.84A9.2 9.2 0 0 0 11.12 8.20Z"
        fill="var(--foreground)"
        className="council-seal-arc-top"
      />
      {/* Left spine arc */}
      <path
        d="M5.28 25.00A14 14 0 0 1 5.28 7.00L8.95 10.09A9.2 9.2 0 0 0 8.95 21.91Z"
        fill="var(--foreground)"
        className="council-seal-arc-left"
      />
      {/* Bottom accent arc */}
      <path
        d="M26.40 25.37A14 14 0 0 1 8.58 27.87L11.12 23.80A9.2 9.2 0 0 0 22.84 22.16Z"
        fill="var(--c-accent)"
        className="council-seal-arc-bottom"
      />
      {/* Central keystone diamond */}
      <path
        d="M16 11.4L20.6 16L16 20.6L11.4 16Z"
        fill="var(--c-accent)"
        className="council-seal-keystone"
      />
    </svg>
  ),
);

