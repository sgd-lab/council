import { memo, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  HelpCircle,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { Badge, Spinner, Toggle, ToggleGroup } from '../ui';
import { ReasoningTraceEntry, TimelineWorkEntryRow } from './TimelineWorkEntryRow';
import {
  describeWorkGroupLiveStatus,
  filterWorkEntries,
  partitionWorkEntries,
  shouldRenderWorkGroupRow,
  summarizeWorkGroup,
  WORK_GROUP_FILTER_MODES,
  type TimelineWorkEntry,
  type WorkGroupFilterMode,
} from './TimelineWorkGroupRows.logic';

export interface WorkGroupFilterBarProps {
  mode: WorkGroupFilterMode;
  onChangeMode: (mode: WorkGroupFilterMode) => void;
  totalEntries?: number;
  className?: string;
}

/** Segmented filter control exposing all 4 modes: Show all | Hide successful | Hide all | Zen. */
export const WorkGroupFilterBar = memo(function WorkGroupFilterBar({
  mode,
  onChangeMode,
  totalEntries,
  className,
}: WorkGroupFilterBarProps) {
  return (
    <div
      data-slot="work-group-filter-bar"
      data-filter-mode={mode}
      className={cn('flex items-center justify-between gap-2 text-[11px]', className)}
    >
      <span className="text-ink-muted font-medium flex items-center gap-1.5">
        <span>Activity</span>
        {typeof totalEntries === 'number' && totalEntries > 0 && (
          <Badge variant="default" className="font-mono tabular-nums px-1.5 py-0 text-[10px]">
            {totalEntries}
          </Badge>
        )}
      </span>
      <ToggleGroup
        aria-label="Activity log filter mode"
        value={[mode]}
        onValueChange={(values) => {
          const next = values.at(-1) as WorkGroupFilterMode | undefined;
          if (next) onChangeMode(next);
        }}
      >
        {WORK_GROUP_FILTER_MODES.map((opt) => (
          <Toggle
            key={opt.id}
            value={opt.id}
            title={opt.description}
            aria-label={opt.label}
            data-testid={`work-filter-${opt.id}`}
          >
            {opt.label}
          </Toggle>
        ))}
      </ToggleGroup>
    </div>
  );
});

export interface WorkDisclosureProps {
  groupId: string;
  entries: ReadonlyArray<TimelineWorkEntry>;
  mode: WorkGroupFilterMode;
  defaultOpen?: boolean;
  label?: string;
  onOpenDiff?: (entry: TimelineWorkEntry) => void;
  onOpenResource?: (entry: TimelineWorkEntry) => void;
  onRespondToQuestion?: (
    requestId: string,
    decision: 'approved' | 'rejected' | 'answered',
    response?: string,
  ) => Promise<void> | void;
  className?: string;
}

/**
 * Calm, chat-native `WorkDisclosure`:
 *  - Surfaces `reasoning` (thinking) entries as first-class cards right in the chat turn
 *    (auto-open while streaming, 1-click expandable preview when done — never buried!)
 *  - Groups concrete research steps (searches, reads, drafts, tool calls, Q&A) beneath a
 *    clear, human-readable activity header (`4 searches · 12 reads` or live `Reading …`)
 *  - Honors `show-all`, `hide-successful`, `hide-all`, and `zen` while ALWAYS keeping
 *    errors and pending questions visible in every mode.
 */
export const WorkDisclosure = memo(function WorkDisclosure({
  groupId,
  entries,
  mode,
  defaultOpen,
  label,
  onOpenDiff,
  onOpenResource,
  onRespondToQuestion,
  className,
}: WorkDisclosureProps) {
  const shouldRender = shouldRenderWorkGroupRow(entries, mode);
  const visibleEntries = useMemo(() => filterWorkEntries(entries, mode), [entries, mode]);
  const partitioned = useMemo(() => partitionWorkEntries(visibleEntries), [visibleEntries]);

  // Separate summary for action entries when reasoning entries are surfaced directly
  const surfaceReasoningDirectly = mode !== 'hide-all' && mode !== 'zen' && partitioned.reasoning.length > 0;
  const actionEntriesForDisclosure = surfaceReasoningDirectly ? partitioned.actions : visibleEntries;
  const allActionEntries = useMemo(
    () => (surfaceReasoningDirectly ? entries.filter((e) => e.itemType !== 'reasoning') : entries),
    [entries, surfaceReasoningDirectly],
  );
  const actionSummary = useMemo(
    () => summarizeWorkGroup(allActionEntries, mode),
    [allActionEntries, mode],
  );

  const [manualOpen, setManualOpen] = useState<boolean | null>(defaultOpen ?? null);

  if (!shouldRender) {
    return null;
  }

  // In Zen mode, render only urgent entries (errors + pending questions) without group chrome.
  if (mode === 'zen') {
    return (
      <div
        data-slot="timeline-work-group"
        data-timeline-row-kind="work"
        data-work-group-id={groupId}
        data-work-filter-mode={mode}
        className={cn('space-y-1.5', className)}
      >
        {visibleEntries.map((entry) => (
          <div key={entry.id} className="rounded-xl border border-hairline bg-desk/70">
            <TimelineWorkEntryRow
              entry={entry}
              onOpenDiff={onOpenDiff}
              onOpenResource={onOpenResource}
              onRespondToQuestion={onRespondToQuestion}
            />
          </div>
        ))}
      </div>
    );
  }

  const isExpanded =
    manualOpen !== null
      ? manualOpen
      : mode === 'hide-all'
        ? actionSummary.urgentCount > 0
        : actionEntriesForDisclosure.length > 0 &&
          (actionSummary.running > 0 ||
            actionSummary.failed > 0 ||
            actionSummary.pendingQuestions > 0);

  const headerLabel = label ?? describeWorkGroupLiveStatus(allActionEntries);
  const showActionDisclosure = allActionEntries.length > 0;

  return (
    <div
      data-slot="timeline-work-group"
      data-timeline-row-kind="work"
      data-work-group-id={groupId}
      data-work-filter-mode={mode}
      className={cn('space-y-2 text-[12px]', className)}
    >
      {/* First-class Thinking trace cards — always directly visible, live-streaming when active */}
      {surfaceReasoningDirectly && (
        <div className="space-y-1.5">
          {partitioned.reasoning.map((reasoningEntry) => (
            <ReasoningTraceEntry key={reasoningEntry.id} entry={reasoningEntry} />
          ))}
        </div>
      )}

      {/* Structured Research Activity disclosure (Searches, Reads, Drafts, Tool Calls, Q&A) */}
      {showActionDisclosure && (
        <div className="rounded-xl border border-hairline/75 bg-desk/35 overflow-hidden">
          <button
            type="button"
            onClick={() => setManualOpen(!isExpanded)}
            aria-expanded={isExpanded}
            data-testid={`work-group-toggle-${groupId}`}
            className="group w-full flex min-h-8 items-center justify-between gap-2 px-3 py-1.5 text-left text-ink-muted hover:text-ink hover:bg-desk/70 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
          >
            <span className="flex items-center gap-2 min-w-0">
              {actionSummary.running > 0 ? (
                <Spinner size="xs" className="text-signal-active shrink-0" />
              ) : actionSummary.failed > 0 ? (
                <AlertTriangle className="size-3.5 text-signal-error shrink-0" aria-hidden="true" />
              ) : actionSummary.pendingQuestions > 0 ? (
                <HelpCircle className="size-3.5 text-signal-warn shrink-0" aria-hidden="true" />
              ) : (
                <CheckCircle2
                  className="size-3.5 text-signal-done/80 shrink-0"
                  aria-hidden="true"
                />
              )}
              <span
                className={cn(
                  'truncate text-[12px]',
                  actionSummary.running > 0
                    ? 'text-ink font-medium'
                    : actionSummary.failed > 0
                      ? 'text-signal-error font-medium'
                      : actionSummary.pendingQuestions > 0
                        ? 'text-signal-warn font-medium'
                        : 'font-medium text-ink-secondary',
                )}
              >
                {headerLabel}
              </span>
            </span>

            <span className="flex items-center gap-1.5 shrink-0 font-mono tabular-nums text-[10.5px] text-ink-faint">
              {actionSummary.hiddenCount > 0 && <span>{actionSummary.hiddenCount} hidden</span>}
              {actionSummary.failed > 0 && (
                <span className="text-signal-error">{actionSummary.failed} err</span>
              )}
              {actionSummary.pendingQuestions > 0 && (
                <span className="text-signal-warn">{actionSummary.pendingQuestions} waiting</span>
              )}
              <ChevronRight
                className={cn(
                  'size-3.5 text-ink-faint transition-transform duration-150',
                  isExpanded && 'rotate-90',
                )}
                aria-hidden="true"
              />
            </span>
          </button>

          {isExpanded && (
            <div className="border-t border-hairline/60 bg-surface/55 divide-y divide-hairline/40">
              {actionEntriesForDisclosure.length === 0 ? (
                <div className="px-3 py-2 text-[11.5px] text-ink-faint italic">
                  {mode === 'hide-all'
                    ? `${actionSummary.total} step${actionSummary.total === 1 ? '' : 's'} collapsed.`
                    : `All ${actionSummary.completed} completed step${actionSummary.completed === 1 ? '' : 's'} hidden.`}
                </div>
              ) : (
                actionEntriesForDisclosure.map((entry) => (
                  <TimelineWorkEntryRow
                    key={entry.id}
                    entry={entry}
                    onOpenDiff={onOpenDiff}
                    onOpenResource={onOpenResource}
                    onRespondToQuestion={onRespondToQuestion}
                  />
                ))
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
});

export type TimelineWorkGroupRowsProps = WorkDisclosureProps;
export const TimelineWorkGroupRows = WorkDisclosure;
