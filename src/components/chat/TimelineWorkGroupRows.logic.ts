/**
 * Pure logic for TimelineWorkGroupRows, WorkDisclosure, ReasoningTraceEntry,
 * and the 4-mode Activity Log filter:
 * `show-all` | `hide-successful` | `hide-all` | `zen`
 *
 * Invariant: errors and pending/unanswered questions stay visible in ALL modes
 * (including `hide-all` and `zen`) so users never miss a blocked subagent.
 */

export type WorkGroupFilterMode = 'show-all' | 'hide-successful' | 'hide-all' | 'zen';

export const WORK_GROUP_FILTER_MODES: ReadonlyArray<{
  readonly id: WorkGroupFilterMode;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
}> = [
  {
    id: 'show-all',
    label: 'Show all',
    shortLabel: 'All',
    description: 'Display every reasoning step, read, search, edit, and tool call.',
  },
  {
    id: 'hide-successful',
    label: 'Hide successful',
    shortLabel: 'Active & errors',
    description: 'Hide completed steps; keep running work, errors, and pending questions visible.',
  },
  {
    id: 'hide-all',
    label: 'Hide all',
    shortLabel: 'Hide all',
    description: 'Collapse routine activity into a slim summary strip while keeping errors and pending questions visible.',
  },
  {
    id: 'zen',
    label: 'Zen',
    shortLabel: 'Zen',
    description: 'Distraction-free conversation; only errors and pending questions remain visible.',
  },
];

export type WorkEntryStatus =
  | 'pending'
  | 'running'
  | 'waiting'
  | 'completed'
  | 'failed'
  | 'interrupted'
  | 'cancelled';

export interface WorkSourceRef {
  readonly title: string;
  readonly url: string;
  readonly domain?: string;
  readonly snippet?: string;
}

export interface QuestionAnswerAttachment {
  readonly id: string;
  readonly name: string;
  readonly type?: 'file' | 'image' | 'url';
  readonly url?: string;
  readonly mimeType?: string;
}

export interface QuestionAnswerPayload {
  readonly questionId?: string;
  readonly requestId?: string;
  readonly kind?: 'approval' | 'clarification';
  readonly question: string;
  readonly askedBy?: string;
  readonly answeredBy?: string;
  readonly answer?: string | null;
  readonly answeredAt?: string | null;
  readonly status?: 'pending' | 'answered' | 'dismissed';
  readonly options?: ReadonlyArray<string>;
  readonly attachments?: ReadonlyArray<QuestionAnswerAttachment>;
}

export type WorkEntryItemType =
  | 'reasoning'
  | 'resource_read'
  | 'search'
  | 'file_edit'
  | 'draft_write'
  | 'tool_call'
  | 'question_answer'
  // Legacy / stream aliases kept for compatibility
  | 'command_execution'
  | 'file_change'
  | 'file_search'
  | 'web_search'
  | 'dynamic_tool'
  | 'delegation'
  | 'checkpoint'
  | 'handoff';

export interface TimelineWorkEntry {
  readonly id: string;
  readonly itemType: WorkEntryItemType;
  readonly title: string;
  readonly detail?: string;
  readonly status: WorkEntryStatus;
  readonly startedAt?: string;
  readonly completedAt?: string | null;
  readonly durationMs?: number;
  readonly streaming?: boolean;
  // Structured fields for the 6 typed work-log items
  readonly reasoningText?: string;
  readonly resourcePath?: string;
  readonly resourceKind?: 'pdf' | 'pdf_page' | 'vault_doc' | 'url' | 'file' | string;
  readonly resourceDocId?: string;
  readonly resourceUrl?: string;
  readonly resourcePage?: number;
  readonly snippet?: string;
  readonly query?: string;
  readonly resultCount?: number;
  readonly provider?: string;
  readonly sources?: ReadonlyArray<WorkSourceRef>;
  readonly targetPath?: string;
  readonly sectionTitle?: string;
  readonly diff?: string;
  readonly beforeSnippet?: string;
  readonly afterSnippet?: string;
  readonly additions?: number;
  readonly deletions?: number;
  readonly toolName?: string;
  readonly toolInput?: unknown;
  readonly toolOutput?: unknown;
  readonly questionAnswer?: QuestionAnswerPayload;
}

export interface ParentDelegationPayload {
  readonly id?: string;
  readonly parentThreadId?: string;
  readonly parentTitle?: string;
  readonly prompt: string;
  readonly objective?: string;
  readonly modelLabel?: string;
  readonly contextItems?: ReadonlyArray<{ readonly label: string; readonly detail?: string }>;
  readonly createdAt?: string;
}

export interface WorkGroupSummary {
  readonly total: number;
  readonly running: number;
  readonly completed: number;
  readonly failed: number;
  readonly cancelled: number;
  readonly reasoning: number;
  readonly pendingQuestions: number;
  readonly urgentCount: number;
  readonly visibleCount: number;
  readonly hiddenCount: number;
}

export function isWorkEntryFailure(entry: TimelineWorkEntry): boolean {
  return entry.status === 'failed' || entry.status === 'interrupted';
}

export function isWorkEntryPendingQuestion(entry: TimelineWorkEntry): boolean {
  if (entry.itemType !== 'question_answer') return false;
  if (entry.questionAnswer?.status === 'answered' || entry.questionAnswer?.status === 'dismissed') {
    return false;
  }
  if (entry.questionAnswer?.answer && entry.questionAnswer.answer.trim().length > 0) {
    return false;
  }
  return entry.status === 'pending' || entry.status === 'waiting' || entry.status === 'running' || !entry.questionAnswer?.answer;
}

export function isWorkEntryUrgent(entry: TimelineWorkEntry): boolean {
  return isWorkEntryFailure(entry) || isWorkEntryPendingQuestion(entry);
}

export function isWorkEntryActive(entry: TimelineWorkEntry): boolean {
  return entry.status === 'running' || entry.status === 'pending' || entry.status === 'waiting';
}

export function isWorkEntrySuccessful(entry: TimelineWorkEntry): boolean {
  return entry.status === 'completed' && !isWorkEntryPendingQuestion(entry);
}

/**
 * Returns whether the work-group header/entries row should be rendered for `mode`.
 * Errors and pending questions force visibility even in `zen` and `hide-all`.
 */
export function shouldRenderWorkGroupRow(
  entries: ReadonlyArray<TimelineWorkEntry>,
  mode: WorkGroupFilterMode,
): boolean {
  if (entries.length === 0) return false;
  if (mode === 'zen') {
    return entries.some(isWorkEntryUrgent);
  }
  return true;
}

/**
 * Filters individual work entries inside a group according to `mode`.
 * Errors and pending questions are ALWAYS preserved in every mode.
 */
export function filterWorkEntries(
  entries: ReadonlyArray<TimelineWorkEntry>,
  mode: WorkGroupFilterMode,
): TimelineWorkEntry[] {
  switch (mode) {
    case 'show-all':
      return entries.slice();
    case 'hide-successful':
      return entries.filter((entry) => !isWorkEntrySuccessful(entry));
    case 'hide-all':
    case 'zen':
      return entries.filter(isWorkEntryUrgent);
  }
}

export function summarizeWorkGroup(
  entries: ReadonlyArray<TimelineWorkEntry>,
  mode: WorkGroupFilterMode,
): WorkGroupSummary {
  let running = 0;
  let completed = 0;
  let failed = 0;
  let cancelled = 0;
  let reasoning = 0;
  let pendingQuestions = 0;

  for (const entry of entries) {
    if (entry.itemType === 'reasoning') reasoning += 1;
    if (isWorkEntryPendingQuestion(entry)) pendingQuestions += 1;
    if (isWorkEntryActive(entry)) running += 1;
    else if (entry.status === 'completed') completed += 1;
    else if (isWorkEntryFailure(entry)) failed += 1;
    else if (entry.status === 'cancelled') cancelled += 1;
  }

  const visibleCount = filterWorkEntries(entries, mode).length;
  return {
    total: entries.length,
    running,
    completed,
    failed,
    cancelled,
    reasoning,
    pendingQuestions,
    urgentCount: entries.filter(isWorkEntryUrgent).length,
    visibleCount,
    hiddenCount: Math.max(0, entries.length - visibleCount),
  };
}

export interface PartitionedWorkEntries {
  readonly reasoning: TimelineWorkEntry[];
  readonly actions: TimelineWorkEntry[];
}

/**
 * Separates reasoning traces from concrete research actions (searches, reads, edits, tools, Q&A)
 * so thinking traces can render as first-class live/collapsible chat elements instead of being
 * buried inside a generic step counter.
 */
export function partitionWorkEntries(
  entries: ReadonlyArray<TimelineWorkEntry>,
): PartitionedWorkEntries {
  const reasoning: TimelineWorkEntry[] = [];
  const actions: TimelineWorkEntry[] = [];
  for (const entry of entries) {
    if (entry.itemType === 'reasoning') {
      reasoning.push(entry);
    } else {
      actions.push(entry);
    }
  }
  return { reasoning, actions };
}

/**
 * Produces one calm single-line status label for a `WorkDisclosure` group header.
 */
export function describeWorkGroupLiveStatus(entries: ReadonlyArray<TimelineWorkEntry>): string {
  const active = entries.find((e) => e.status === 'running' || e.status === 'waiting');
  if (active) {
    if (isWorkEntryPendingQuestion(active)) return `Waiting for answer · ${active.title}`;
    if (active.itemType === 'reasoning') return active.title || 'Thinking…';
    if (active.itemType === 'search' || active.itemType === 'web_search') {
      return active.query ? `Searching “${active.query}”` : active.title;
    }
    if (active.itemType === 'resource_read') {
      return active.resourcePath ? `Reading ${active.resourcePath}` : active.title;
    }
    if (active.itemType === 'file_edit' || active.itemType === 'draft_write') {
      return active.targetPath ? `Drafting ${active.sectionTitle || active.targetPath}` : active.title;
    }
    return active.title;
  }

  const failed = entries.filter(isWorkEntryFailure).length;
  const pendingQ = entries.filter(isWorkEntryPendingQuestion).length;
  const parts: string[] = [];

  if (entries.length === 1) {
    parts.push(entries[0]!.title);
  } else {
    let searches = 0;
    let reads = 0;
    let edits = 0;
    let thoughts = 0;
    let tools = 0;
    for (const e of entries) {
      if (e.itemType === 'search' || e.itemType === 'web_search' || e.itemType === 'file_search') {
        searches += 1;
      } else if (e.itemType === 'resource_read') {
        reads += 1;
      } else if (e.itemType === 'file_edit' || e.itemType === 'draft_write' || e.itemType === 'file_change') {
        edits += 1;
      } else if (e.itemType === 'reasoning') {
        thoughts += 1;
      } else {
        tools += 1;
      }
    }
    const breakdown: string[] = [];
    if (searches > 0) breakdown.push(`${searches} search${searches === 1 ? '' : 'es'}`);
    if (reads > 0) breakdown.push(`${reads} read${reads === 1 ? '' : 's'}`);
    if (edits > 0) breakdown.push(`${edits} edit${edits === 1 ? '' : 's'}`);
    if (thoughts > 0 && breakdown.length === 0) {
      breakdown.push(`${thoughts} thought${thoughts === 1 ? '' : 's'}`);
    }
    if (tools > 0 && breakdown.length < 2) {
      breakdown.push(`${tools} step${tools === 1 ? '' : 's'}`);
    }
    parts.push(breakdown.length > 0 ? breakdown.join(' · ') : `${entries.length} steps`);
  }

  if (failed > 0) parts.push(`${failed} failed`);
  if (pendingQ > 0) parts.push(`${pendingQ} question${pendingQ === 1 ? '' : 's'} pending`);
  return parts.join(' · ');
}

export function formatDurationMs(durationMs: number): string {
  const safe = Math.max(0, Math.floor(durationMs));
  const seconds = Math.floor(safe / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remSec = seconds % 60;
  if (minutes < 60) return remSec > 0 ? `${minutes}m ${remSec}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remMin = minutes % 60;
  return remMin > 0 ? `${hours}h ${remMin}m` : `${hours}h`;
}

export function formatWorkingTimerNow(startIso: string, nowMs: number = Date.now()): string {
  const startedAtMs = Date.parse(startIso);
  if (!Number.isFinite(startedAtMs)) return '0s';
  return formatDurationMs(Math.max(0, nowMs - startedAtMs));
}

export const WORK_GROUP_MODE_STORAGE_KEY = 'council:work-group-filter-mode';

export function loadSavedWorkGroupFilterMode(): WorkGroupFilterMode {
  if (typeof window === 'undefined') return 'show-all';
  try {
    const raw = window.localStorage.getItem(WORK_GROUP_MODE_STORAGE_KEY);
    if (raw === 'show-all' || raw === 'hide-successful' || raw === 'hide-all' || raw === 'zen') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'show-all';
}

export function saveWorkGroupFilterMode(mode: WorkGroupFilterMode): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(WORK_GROUP_MODE_STORAGE_KEY, mode);
  } catch {
    // ignore storage errors
  }
}
