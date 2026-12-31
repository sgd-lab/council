import { memo } from 'react';
import { cn } from '../../lib/utils';
import type { CouncilIconProps } from './CouncilIcons';

export type SubagentCategory =
  | 'scout'
  | 'critique'
  | 'synthesis'
  | 'coordinator'
  | 'narrator'
  | 'analyst'
  | 'coder';

export interface SubagentCategoryMeta {
  readonly id: SubagentCategory;
  readonly label: string;
  readonly badgeClass: string;
  readonly phasePillClass: string;
}

/**
 * Optical Discovery Lens — Scout / Research / Discovery / Extractor agents.
 * Bold lens silhouette with diagonal handle and precision center reticle for instant legibility at 16px.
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
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
      width={size}
      height={size}
      className={className}
      {...props}
    >
      <circle cx="10.8" cy="10.8" r="6.3" fill="currentColor" fillOpacity="0.1" />
      <path d="M15.6 15.6 20 20" />
      <circle cx="10.8" cy="10.8" r="1.5" fill="currentColor" stroke="none" />
      <path d="M10.8 7.4v1.1" strokeWidth={1.5} />
      <path d="M10.8 13.1v1.1" strokeWidth={1.5} />
      <path d="M7.4 10.8h1.1" strokeWidth={1.5} />
      <path d="M13.1 10.8h1.1" strokeWidth={1.5} />
    </svg>
  );
});

/**
 * Verification Shield — Critique / Auditor / Reviewer / STORM agents.
 * Clean geometric shield housing a bold verification checkmark with generous negative space.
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
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
      width={size}
      height={size}
      className={className}
      {...props}
    >
      <path
        d="M12 3.2 19 6v5.6c0 4.6-3 7.7-7 9.2-4-1.5-7-4.6-7-9.2V6l7-2.8Z"
        fill="currentColor"
        fillOpacity="0.1"
      />
      <path d="m8.8 12.1 2.2 2.2 4.4-4.6" strokeWidth={1.95} />
    </svg>
  );
});

/**
 * Editorial Fountain Nib — Synthesis / Author / Scribe / Writer agents.
 * Architectural diamond pen nib with crisp ink slit, breather eye, and collar.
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
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
      width={size}
      height={size}
      className={className}
      {...props}
    >
      <path
        d="M12 3.2 18 11l-3 7.2H9L6 11l6-7.8Z"
        fill="currentColor"
        fillOpacity="0.1"
      />
      <path d="M12 3.2v6.9" />
      <circle cx="12" cy="11.6" r="1.45" fill="currentColor" stroke="none" />
      <path d="M8.5 20.8h7" />
    </svg>
  );
});

/**
 * Orchestration Compass Hub — Coordinator / Chair / Planner / Orchestrator agents.
 * Precision 3-way routing hub with central ring and three balanced specialist vectors.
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
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
      width={size}
      height={size}
      className={className}
      {...props}
    >
      <circle cx="12" cy="12" r="2.7" fill="currentColor" fillOpacity="0.16" />
      <path d="M12 9.3V5.4" />
      <path d="M9.6 13.4 6.2 16.4" />
      <path d="M14.4 13.4 17.8 16.4" />
      <circle cx="12" cy="4.4" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="5.2" cy="17.4" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="18.8" cy="17.4" r="1.5" fill="currentColor" stroke="none" />
    </svg>
  );
});

/**
 * Dispatch Brief — Narrator / Briefing / Digest agents.
 * Crisp editorial speech frame with two structured narrative lines.
 */
export const NarratorMascotIcon = memo(function NarratorMascotIcon({
  className = 'w-4 h-4',
  size,
  ...props
}: CouncilIconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
      width={size}
      height={size}
      className={className}
      {...props}
    >
      <path
        d="M5 5.5h14a1.5 1.5 0 0 1 1.5 1.5v8.2a1.5 1.5 0 0 1-1.5 1.5H10l-4.2 3.1a.6.6 0 0 1-.95-.48V16.7H5A1.5 1.5 0 0 1 3.5 15.2V7A1.5 1.5 0 0 1 5 5.5Z"
        fill="currentColor"
        fillOpacity="0.09"
      />
      <path d="M8 9.8h8" />
      <path d="M8 13.2h5.2" />
    </svg>
  );
});

/**
 * Telemetry Pulse Bars — Run Monitor / Analyst / Quant / Forensics agents.
 * Clean ascending bar cadence with live heartbeat accent node.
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
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      width={size}
      height={size}
      className={className}
      {...props}
    >
      <path d="M4.5 19h15" strokeWidth={1.6} strokeOpacity={0.65} />
      <path d="M7.2 19v-5.5" />
      <path d="M12 19V9.2" />
      <path d="M16.8 19v-7.5" />
      <circle cx="12" cy="5.6" r="1.4" fill="currentColor" stroke="none" />
    </svg>
  );
});

/**
 * Geometric Code Brackets — Coder / Engineer / Tool / Builder agents.
 * Clean `< / >` emblem that remains razor-sharp at compact sidebar scales.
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
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      width={size}
      height={size}
      className={className}
      {...props}
    >
      <path d="M8.5 7.5 4 12l4.5 4.5" />
      <path d="M15.5 7.5 20 12l-4.5 4.5" />
      <path d="M13.6 5.8 10.4 18.2" strokeWidth={1.7} />
    </svg>
  );
});

const CATEGORY_META: Readonly<Record<SubagentCategory, SubagentCategoryMeta>> = {
  coordinator: {
    id: 'coordinator',
    label: 'Coordinator',
    badgeClass: 'bg-accent/12 text-accent border-accent/28',
    phasePillClass: 'bg-accent/10 text-accent border-accent/28',
  },
  scout: {
    id: 'scout',
    label: 'Scout',
    badgeClass: 'bg-signal-active/12 text-signal-active border-signal-active/28',
    phasePillClass: 'bg-signal-active/10 text-signal-active border-signal-active/25',
  },
  synthesis: {
    id: 'synthesis',
    label: 'Synthesis',
    badgeClass: 'bg-signal-done/12 text-signal-done border-signal-done/28',
    phasePillClass: 'bg-signal-done/10 text-signal-done border-signal-done/25',
  },
  critique: {
    id: 'critique',
    label: 'Auditor',
    badgeClass: 'bg-signal-warn/12 text-signal-warn border-signal-warn/28',
    phasePillClass: 'bg-signal-warn/10 text-signal-warn border-signal-warn/25',
  },
  narrator: {
    id: 'narrator',
    label: 'Narrator',
    badgeClass: 'bg-ink/[0.06] text-foreground border-hairline-strong',
    phasePillClass: 'bg-ink/[0.05] text-ink-secondary border-hairline-strong',
  },
  analyst: {
    id: 'analyst',
    label: 'Monitor',
    badgeClass: 'bg-ink/[0.06] text-ink-secondary border-hairline-strong',
    phasePillClass: 'bg-ink/[0.05] text-ink-secondary border-hairline-strong',
  },
  coder: {
    id: 'coder',
    label: 'Builder',
    badgeClass: 'bg-ink/[0.06] text-ink-secondary border-hairline-strong',
    phasePillClass: 'bg-ink/[0.05] text-ink-secondary border-hairline-strong',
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
    combined.includes('narrator') ||
    combined.includes('briefing') ||
    combined.includes('digest')
  ) {
    return 'narrator';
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
    combined.includes('strategist') ||
    combined.includes('writer') ||
    combined.includes('draft')
  ) {
    return 'synthesis';
  }
  if (
    combined.includes('monitor') ||
    combined.includes('telemetry') ||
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
    case 'narrator':
      return <NarratorMascotIcon className={className} size={size} {...props} />;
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
  size?: 'sm' | 'md' | 'lg';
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
  const boxClass =
    size === 'sm'
      ? 'size-6 rounded-md'
      : size === 'lg'
        ? 'size-8 rounded-lg'
        : 'size-7 rounded-lg';
  const iconClass =
    size === 'sm'
      ? 'size-3.5'
      : size === 'lg'
        ? 'size-[17px]'
        : 'size-4';

  return (
    <span
      title={tooltipTitle ?? meta.label}
      data-subagent-category={resolved}
      className={cn(
        'relative inline-flex items-center justify-center border shrink-0 select-none transition-colors',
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
