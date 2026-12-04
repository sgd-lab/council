import React from 'react';

interface CouncilLogoProps {
  compact?: boolean;
  className?: string;
}

/**
 * Bespoke Swiss-editorial brand lockup for /council.
 * Combines a precision architectural chess-crown/monolith emblem with the Fraunces optical wordmark.
 */
export const CouncilLogo: React.FC<CouncilLogoProps> = ({ compact = false, className = '' }) => {
  return (
    <div
      className={`group inline-flex items-center gap-2.5 select-none whitespace-nowrap shrink-0 ${className}`}
      aria-label="/council Research Workspace"
    >
      <span
        className="relative flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-[6px] bg-[#111317] text-white shadow-[0_1px_2px_rgba(17,19,23,0.18),inset_0_1px_0_rgba(255,255,255,0.12)] transition-transform duration-150 group-hover:scale-[1.03]"
        aria-hidden="true"
      >
        <svg
          width="17"
          height="17"
          viewBox="0 0 20 20"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          className="block"
        >
          {/* Architectural oblique council slash & stepped citadel crown */}
          <path
            d="M4.25 14.75H15.75V16.25H4.25V14.75Z"
            fill="currentColor"
            fillOpacity="0.92"
          />
          <path
            d="M5.25 13.25L4 6.5L7.65 9.1L10 4.5L12.35 9.1L16 6.5L14.75 13.25H5.25Z"
            fill="currentColor"
          />
          {/* Precision negative-space central aperture */}
          <path
            d="M9.15 11.75L10.85 8.15H11.65L9.95 11.75H9.15Z"
            fill="#111317"
          />
          {/* Sovereign zenith point */}
          <rect x="9.1" y="2.2" width="1.8" height="1.8" rx="0.4" fill="#E5A93C" />
        </svg>
      </span>

      {!compact && (
        <span className="inline-flex items-baseline gap-[1px] font-editorial text-[19px] leading-none tracking-[-0.03em] text-[#111317]">
          <span className="font-mono text-[15px] font-normal text-[#8A92A4] mr-[1.5px]">/</span>
          <span className="font-semibold">council</span>
        </span>
      )}
    </div>
  );
};
