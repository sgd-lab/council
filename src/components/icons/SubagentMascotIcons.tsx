import { memo } from 'react';
import { cn } from '../../lib/utils';
import type { CouncilIconProps } from './CouncilIcons';

export type SubagentCategory =
  | 'scout'
  | 'critique'
  | 'synthesis'
  | 'coordinator'
  | 'analyst'
  | 'coder';

export interface SubagentCategoryMeta {
  readonly id: SubagentCategory;
  readonly label: string;
  readonly badgeClass: string;
  readonly phasePillClass: string;
}

/**
 * Pathfinder Owl-Scout Mascot — Scout / Research / Discovery / Extractor agents.
 * Geometric owl-visor silhouette with dual binocular lenses and directional tufts.
 */
export const ScoutMascotIcon = memo(function ScoutMascotIcon({
  className = 'w-4 h-4',
  size,
  ...props
}: CouncilIconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.65}
      strokeLinecap="round"
      strokeLinejoin="round"
      width={size}
      height={size}
      className={className}
      {...props}
    >
      {/* Ear tufts & helmet contour */}
      <path d="M5 7.5 6.8 4.2l3 2.1h4.4l3-2.1L19 7.5v6.2c0 3.7-3.1 6.3-7 6.3s-7-2.6-7-6.3V7.5Z" />
      {/* Binocular scout optics */}
      <circle cx="9.2" cy="11.4" r="2.1" fill="currentColor" fillOpacity="0.14" />
      <circle cx="14.8" cy="11.4" r="2.1" fill="currentColor" fillOpacity="0.14" />
      <circle cx="9.2" cy="11.4" r="0.65" fill="currentColor" stroke="none" />
      <circle cx="14.8" cy="11.4" r="0.65" fill="currentColor" stroke="none" />
      <path d="M11.3 11.4h1.4" />
      {/* Beak chevron */}
      <path d="M10.7 15.2 12 16.6l1.3-1.4" />
    </svg>
  );
});

/**
 * Sentinel Auditor Mascot — Critique / Auditor / Reviewer / STORM agents.
 * Sharp shield-visor silhouette with an inspection monocle lens & verification notch.
 */
export const CritiqueMascotIcon = memo(function CritiqueMascotIcon({
  className = 'w-4 h-4',
  size,
  ...props
}: CouncilIconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.65}
      strokeLinecap="round"
      strokeLinejoin="round"
      width={size}
      height={size}
      className={className}
      {...props}
    >
      {/* Shield crest head */}
      <path d="M12 3.4 18.8 6.2v5.9c0 4.2-2.9 7.2-6.8 8.5-3.9-1.3-6.8-4.3-6.8-8.5V6.2L12 3.4Z" />
      {/* Asymmetric inspection monocle + brow */}
      <path d="M8.1 10.6h2.2" />
      <circle cx="14.4" cy="10.8" r="2.2" fill="currentColor" fillOpacity="0.16" />
      <path d="M16.1 12.5 17.5 14" />
      {/* Verification glint */}
      <path d="M9.6 15.1 11.2 16.5 14.3 13.7" strokeWidth={1.5} />
    </svg>
  );
});

/**
 * Archivist Quill-Crane Mascot — Synthesis / Author / Scribe / Narrator agents.
 * Geometric origami bird / nib emblem with folded wings and central ink channel.
 */
export const SynthesisMascotIcon = memo(function SynthesisMascotIcon({
  className = 'w-4 h-4',
  size,
  ...props
}: CouncilIconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.65}
      strokeLinecap="round"
      strokeLinejoin="round"
      width={size}
      height={size}
      className={className}
      {...props}
    >
      {/* Geometric quill-bird body */}
      <path
        d="M12 3.2 18.4 10.6 14.8 18.8 12 20.6l-2.8-1.8L5.6 10.6 12 3.2Z"
        fill="currentColor"
        fillOpacity="0.08"
      />
      {/* Folded wing facets */}
      <path d="M5.6 10.6 12 13.2l6.4-2.6" />
      {/* Nib spine & ink eye */}
      <path d="M12 3.2v6.6" />
      <circle cx="12" cy="11.1" r="1.25" fill="currentColor" stroke="none" />
      <path d="M10.2 16.8h3.6" />
    </svg>
  );
});

/**
 * Council Grandmaster Mascot — Coordinator / Chair / Planner / Lead agents.
 * Sculptural 3-point crown-prism mascot with luminous central vertex.
 */
export const CoordinatorMascotIcon = memo(function CoordinatorMascotIcon({
  className = 'w-4 h-4',
  size,
  ...props
}: CouncilIconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.65}
      strokeLinecap="round"
      strokeLinejoin="round"
      width={size}
      height={size}
      className={className}
      {...props}
    >
      {/* Three-spire crown chassis */}
      <path
        d="M4.5 9.2 8.2 12l3.8-6.4L15.8 12l3.7-2.8-1.5 8.6a2 2 0 0 1-2 1.7H8a2 2 0 0 1-2-1.7L4.5 9.2Z"
        fill="currentColor"
        fillOpacity="0.1"
      />
      <circle cx="12" cy="4.2" r="1.05" fill="currentColor" stroke="none" />
      <circle cx="4.4" cy="7.8" r="0.95" fill="currentColor" stroke="none" />
      <circle cx="19.6" cy="7.8" r="0.95" fill="currentColor" stroke="none" />
      {/* Visor eyes */}
      <circle cx="9.6" cy="15.2" r="0.85" fill="currentColor" stroke="none" />
      <circle cx="14.4" cy="15.2" r="0.85" fill="currentColor" stroke="none" />
    </svg>
  );
});

/**
 * Prism Quant Mascot — Analyst / Data / Forensics / Math agents.
 * Hexagonal crystal-head mascot with telemetry bar optics.
 */
export const AnalystMascotIcon = memo(function AnalystMascotIcon({
  className = 'w-4 h-4',
  size,
  ...props
}: CouncilIconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.65}
      strokeLinecap="round"
      strokeLinejoin="round"
      width={size}
      height={size}
      className={className}
      {...props}
    >
      <path
        d="M12 3.3 19.2 7.5v9L12 20.7l-7.2-4.2v-9L12 3.3Z"
        fill="currentColor"
        fillOpacity="0.08"
      />
      {/* Telemetry eye bars */}
      <path d="M8.6 15.2v-3.1" />
      <path d="M12 15.2V9.3" />
      <path d="M15.4 15.2v-4.4" />
      <circle cx="12" cy="6.8" r="0.85" fill="currentColor" stroke="none" />
    </svg>
  );
});

/**
 * Construct Visor Mascot — Coder / Engineer / Tool / Builder agents.
 * Sleek rounded-cube chassis with chevron optics and top signal node.
 */
export const CoderMascotIcon = memo(function CoderMascotIcon({
  className = 'w-4 h-4',
  size,
  ...props
}: CouncilIconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.65}
      strokeLinecap="round"
      strokeLinejoin="round"
      width={size}
      height={size}
      className={className}
      {...props}
    >
      <path d="M12 3.5v2.7" />
      <circle cx="12" cy="3.1" r="0.95" fill="currentColor" stroke="none" />
      <rect x="4.5" y="6.4" width="15" height="12.6" rx="3.4" fill="currentColor" fillOpacity="0.08" />
      {/* Code bracket eyes */}
      <path d="M9.8 10.8 7.8 12.7l2 1.9" />
      <path d="M14.2 10.8 16.2 12.7l-2 1.9" />
      <path d="M11.4 15.4 12.6 10" strokeWidth={1.45} />
    </svg>
  );
});

const CATEGORY_META: Readonly<Record<SubagentCategory, SubagentCategoryMeta>> = {
  scout: {
    id: 'scout',
    label: 'Scout',
    badgeClass: 'bg-accent-tint/90 text-accent border-accent/35',
    phasePillClass: 'bg-accent-tint/75 text-accent border-accent/30',
  },
  critique: {
    id: 'critique',
    label: 'Critique',
    badgeClass: 'bg-warn-tint text-signal-warn border-warn-border/80',
    phasePillClass: 'bg-warn-tint/75 text-signal-warn border-warn-border/70',
  },
  synthesis: {
    id: 'synthesis',
    label: 'Synthesis',
    badgeClass: 'bg-done-tint text-signal-done border-done-border/80',
    phasePillClass: 'bg-done-tint/75 text-signal-done border-done-border/70',
  },
  coordinator: {
    id: 'coordinator',
    label: 'Coordinator',
    badgeClass: 'bg-accent/12 text-accent border-accent/40',
    phasePillClass: 'bg-accent/10 text-accent border-accent/35',
  },
  analyst: {
    id: 'analyst',
    label: 'Analyst',
    badgeClass: 'bg-recessed text-ink-secondary border-hairline-strong',
    phasePillClass: 'bg-recessed/80 text-ink-secondary border-hairline-strong',
  },
  coder: {
    id: 'coder',
    label: 'Builder',
    badgeClass: 'bg-desk text-ink-secondary border-hairline-strong',
    phasePillClass: 'bg-desk text-ink-secondary border-hairline-strong',
  },
};

export function resolveSubagentCategory(
  role?: string | null,
  wavePhase?: string | null,
  title?: string | null,
): SubagentCategory {
  const combined = `${role ?? ''} ${wavePhase ?? ''} ${title ?? ''}`.toLowerCase();
  if (
    combined.includes('coordinator') ||
    combined.includes('chair') ||
    combined.includes('planner') ||
    combined.includes('orchestrator')
  ) {
    return 'coordinator';
  }
  if (
    combined.includes('critique') ||
    combined.includes('critic') ||
    combined.includes('auditor') ||
    combined.includes('audit') ||
    combined.includes('reviewer') ||
    combined.includes('review') ||
    combined.includes('storm')
  ) {
    return 'critique';
  }
  if (
    combined.includes('synthesis') ||
    combined.includes('synthesizer') ||
    combined.includes('author') ||
    combined.includes('scribe') ||
    combined.includes('narrator') ||
    combined.includes('strategist') ||
    combined.includes('writer') ||
    combined.includes('draft')
  ) {
    return 'synthesis';
  }
  if (
    combined.includes('analyst') ||
    combined.includes('quant') ||
    combined.includes('forensic') ||
    combined.includes('stat') ||
    combined.includes('matrix')
  ) {
    return 'analyst';
  }
  if (
    combined.includes('coder') ||
    combined.includes('code') ||
    combined.includes('engineer') ||
    combined.includes('builder')
  ) {
    return 'coder';
  }
  return 'scout';
}

export function getSubagentCategoryMeta(category: SubagentCategory): SubagentCategoryMeta {
  return CATEGORY_META[category];
}

export interface SubagentCategoryMascotProps extends Omit<CouncilIconProps, 'role' | 'title'> {
  category?: SubagentCategory;
  role?: string | null;
  wavePhase?: string | null;
  title?: string | null;
}

export const SubagentCategoryMascot = memo(function SubagentCategoryMascot({
  category,
  role,
  wavePhase,
  title,
  className = 'w-4 h-4',
  size,
  ...props
}: SubagentCategoryMascotProps) {
  const resolved = category ?? resolveSubagentCategory(role, wavePhase, title);
  switch (resolved) {
    case 'critique':
      return <CritiqueMascotIcon className={className} size={size} {...props} />;
    case 'synthesis':
      return <SynthesisMascotIcon className={className} size={size} {...props} />;
    case 'coordinator':
      return <CoordinatorMascotIcon className={className} size={size} {...props} />;
    case 'analyst':
      return <AnalystMascotIcon className={className} size={size} {...props} />;
    case 'coder':
      return <CoderMascotIcon className={className} size={size} {...props} />;
    case 'scout':
    default:
      return <ScoutMascotIcon className={className} size={size} {...props} />;
  }
});

export interface SubagentMascotBadgeProps {
  role?: string | null;
  wavePhase?: string | null;
  title?: string | null;
  category?: SubagentCategory;
  size?: 'sm' | 'md';
  statusIndicator?: React.ReactNode;
  tooltipTitle?: string;
  className?: string;
}

export const SubagentMascotBadge = memo(function SubagentMascotBadge({
  role,
  wavePhase,
  title,
  category,
  size = 'md',
  statusIndicator,
  tooltipTitle,
  className,
}: SubagentMascotBadgeProps) {
  const resolved = category ?? resolveSubagentCategory(role, wavePhase, title);
  const meta = getSubagentCategoryMeta(resolved);
  const boxClass = size === 'sm' ? 'size-5 rounded-md' : 'size-7 rounded-lg';
  const iconClass = size === 'sm' ? 'size-3.5' : 'size-4';

  return (
    <span
      title={tooltipTitle ?? meta.label}
      data-subagent-category={resolved}
      className={cn(
        'relative inline-flex items-center justify-center border shrink-0 select-none shadow-[inset_0_1px_0_rgba(255,255,255,0.28)]',
        boxClass,
        meta.badgeClass,
        className,
      )}
    >
      <SubagentCategoryMascot category={resolved} className={iconClass} aria-hidden="true" />
      {statusIndicator}
    </span>
  );
});
