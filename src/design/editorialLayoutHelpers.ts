/**
 * Pure editorial layout & UX policy helpers for Council's calm researcher UI.
 * All functions are side-effect-free and unit-tested in editorialLayoutHelpers.test.ts.
 */

export type RightPanelSurfaceId =
  | 'report'
  | 'matrix'
  | 'pdf'
  | 'storm'
  | 'review'
  | 'subagents'
  | 'side-thread';

export type CoreStudioTabId = 'report' | 'matrix' | 'pdf';

export interface StudioSecondarySurfaceMeta {
  id: Exclude<RightPanelSurfaceId, CoreStudioTabId>;
  label: string;
  shortLabel: string;
  description: string;
  group: 'verify' | 'workflow' | 'thread';
}

export const CORE_STUDIO_TABS: readonly CoreStudioTabId[] = ['report', 'matrix', 'pdf'] as const;

export const STUDIO_SECONDARY_SURFACES: Readonly<
  Record<Exclude<RightPanelSurfaceId, CoreStudioTabId>, StudioSecondarySurfaceMeta>
> = {
  storm: {
    id: 'storm',
    label: 'Adversarial Review',
    shortLabel: 'Adversarial',
    description: 'Multi-perspective scholarly interrogation and blind-spot discovery',
    group: 'verify',
  },
  review: {
    id: 'review',
    label: 'Claim Provenance',
    shortLabel: 'Provenance',
    description: 'Line-by-line claim grounding, NLI scores, and citation verification',
    group: 'verify',
  },
  subagents: {
    id: 'subagents',
    label: 'Research Agents',
    shortLabel: 'Agents',
    description: 'Live swarm scout progress, search traces, and evidence synthesis',
    group: 'workflow',
  },
  'side-thread': {
    id: 'side-thread',
    label: 'Side Thread',
    shortLabel: 'Thread',
    description: 'Contextual passage inquiry attached to the active manuscript',
    group: 'thread',
  },
};

export type OutlineDisplayMode = 'docked' | 'overlay';

/** Width threshold (px) below which the Studio Outline switches from docked rail to slide-over overlay. */
export const OUTLINE_DOCKED_MIN_WIDTH_PX = 760;

/**
 * Determines whether the Studio outline should dock beside the manuscript
 * or open as a non-crushing overlay drawer.
 */
export function resolveOutlineDisplayMode(containerWidthPx: number, readingMode = false): OutlineDisplayMode {
  if (readingMode) return 'overlay';
  if (!Number.isFinite(containerWidthPx) || containerWidthPx <= 0) return 'docked';
  return containerWidthPx >= OUTLINE_DOCKED_MIN_WIDTH_PX ? 'docked' : 'overlay';
}

/**
 * Returns true if the given surface ID is one of the 3 core Studio tabs (`report`, `matrix`, `pdf`).
 */
export function isCoreStudioTab(surface: RightPanelSurfaceId): surface is CoreStudioTabId {
  return surface === 'report' || surface === 'matrix' || surface === 'pdf';
}

/**
 * Resolves human-readable metadata when viewing a secondary specialist surface
 * (Adversarial Review, Claim Provenance, Research Agents, or Side Thread).
 */
export function getSecondarySurfaceMeta(
  surface: RightPanelSurfaceId,
): StudioSecondarySurfaceMeta | null {
  if (isCoreStudioTab(surface)) return null;
  return STUDIO_SECONDARY_SURFACES[surface];
}

/** Minimum context-window utilization percentage before surfacing the context meter in the chat composer. */
export const CONTEXT_METER_VISIBILITY_THRESHOLD_PCT = 25;

/**
 * Progressive disclosure policy for the Chat Composer context meter:
 * hide completely when usage is below 25% to avoid permanent ambient noise.
 */
export function shouldShowContextMeter(percentUsed: number | null | undefined): boolean {
  if (typeof percentUsed !== 'number' || !Number.isFinite(percentUsed)) return false;
  return percentUsed >= CONTEXT_METER_VISIBILITY_THRESHOLD_PCT;
}

export type ChatRoutingMode = 'auto' | 'chat' | 'edit' | 'edit_report' | 'research';
export type ResearchDepthMode = 'fast' | 'balanced' | 'deep';

/**
 * Formats a compact, single-line trigger label for the unified Research Mode popover
 * in the Chat Composer so the Model Picker always retains generous horizontal room.
 */
export function formatCompactResearchModeLabel(
  routingMode: ChatRoutingMode,
  depth: ResearchDepthMode,
  hasActiveSearchMesh: boolean,
): string {
  const modeLabel: Record<ChatRoutingMode, string> = {
    auto: 'Auto',
    chat: 'Chat',
    edit: 'Edit',
    edit_report: 'Edit',
    research: 'Research',
  };
  const depthLabel: Record<ResearchDepthMode, string> = {
    fast: 'Fast',
    balanced: 'Balanced',
    deep: 'Max rigor',
  };
  const base =
    routingMode === 'auto'
      ? depthLabel[depth]
      : routingMode === 'research'
        ? `Research · ${depthLabel[depth]}`
        : modeLabel[routingMode];
  return hasActiveSearchMesh ? `${base} · Mesh` : base;
}

export interface RecentSessionCandidate {
  id: string;
  title?: string | null;
  updatedAt?: number | string | null;
  createdAt?: number | string | null;
  wordCount?: number | null;
  messageCount?: number | null;
  sourceCount?: number | null;
  reportMarkdown?: string | null;
  isArchived?: boolean;
}

export interface RecentWorkItem {
  id: string;
  title: string;
  updatedAtMs: number;
  wordCount: number;
  sourceCount: number;
  hasManuscript: boolean;
}

function toTimestampMs(value: number | string | null | undefined): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

/**
 * Estimates word count cleanly from markdown when an explicit wordCount is absent.
 */
export function estimateWordCount(markdown: string | null | undefined): number {
  if (!markdown || !markdown.trim()) return 0;
  const cleaned = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/[#>*_~\[\]()]/g, ' ')
    .trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
}

/**
 * Selects and sorts the top N most recently updated non-archived work sessions
 * for the quiet Home Launchpad Recent Work list.
 */
export function selectRecentWorkItems(
  sessions: readonly RecentSessionCandidate[],
  limit = 6,
): RecentWorkItem[] {
  const safeLimit = Math.max(0, Math.floor(limit));
  if (safeLimit === 0 || sessions.length === 0) return [];

  return sessions
    .filter((s) => !s.isArchived && Boolean(s.id))
    .map((s) => {
      const updatedAtMs = Math.max(toTimestampMs(s.updatedAt), toTimestampMs(s.createdAt));
      const explicitWords =
        typeof s.wordCount === 'number' && Number.isFinite(s.wordCount) && s.wordCount > 0
          ? Math.round(s.wordCount)
          : 0;
      const computedWords = explicitWords > 0 ? explicitWords : estimateWordCount(s.reportMarkdown);
      const sourceCount =
        typeof s.sourceCount === 'number' && Number.isFinite(s.sourceCount) && s.sourceCount > 0
          ? Math.round(s.sourceCount)
          : 0;
      const rawTitle = (s.title ?? '').trim();
      return {
        id: s.id,
        title: rawTitle.length > 0 ? rawTitle : 'Untitled investigation',
        updatedAtMs,
        wordCount: computedWords,
        sourceCount,
        hasManuscript: computedWords > 0,
      };
    })
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
    .slice(0, safeLimit);
}

/**
 * Formats a concise human relative timestamp (e.g. "Just now", "14m ago", "3h ago", "2d ago", "Dec 18")
 * without noisy punctuation or pill wrappers.
 */
export function formatEditorialRelativeTime(timestampMs: number, nowMs = Date.now()): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  const d = new Date(timestampMs);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export interface SetupProgressSummary {
  completed: number;
  total: number;
  isComplete: boolean;
  label: string;
}

/**
 * Computes concise single-row progress copy for the collapsible Home setup strip.
 */
export function computeSetupProgress(steps: readonly { done: boolean }[]): SetupProgressSummary {
  const total = steps.length;
  const completed = steps.filter((s) => s.done).length;
  const isComplete = total > 0 && completed >= total;
  return {
    completed,
    total,
    isComplete,
    label: isComplete
      ? 'Workspace ready'
      : `Finish workspace setup · ${completed} of ${total}`,
  };
}

export interface FloatingBubbleRect {
  left: number;
  top: number;
  placement: 'above' | 'below';
}

/**
 * Computes clamped floating formatting bubble coordinates so the selection toolbar
 * never clips past viewport or scroll-container boundaries.
 */
export function computeFloatingBubblePosition(params: {
  selectionLeft: number;
  selectionRight: number;
  selectionTop: number;
  selectionBottom: number;
  bubbleWidth: number;
  bubbleHeight: number;
  containerLeft: number;
  containerRight: number;
  containerTop: number;
  containerBottom: number;
  gapPx?: number;
  edgePaddingPx?: number;
}): FloatingBubbleRect {
  const gap = params.gapPx ?? 10;
  const pad = params.edgePaddingPx ?? 12;

  const centerX = (params.selectionLeft + params.selectionRight) / 2;
  const rawLeft = centerX - params.bubbleWidth / 2;
  const minLeft = params.containerLeft + pad;
  const maxLeft = Math.max(minLeft, params.containerRight - params.bubbleWidth - pad);
  const left = Math.min(Math.max(rawLeft, minLeft), maxLeft);

  const aboveTop = params.selectionTop - params.bubbleHeight - gap;
  if (aboveTop >= params.containerTop + pad) {
    return { left, top: aboveTop, placement: 'above' };
  }

  const belowTop = params.selectionBottom + gap;
  const maxTop = Math.max(params.containerTop + pad, params.containerBottom - params.bubbleHeight - pad);
  return {
    left,
    top: Math.min(belowTop, maxTop),
    placement: 'below',
  };
}
