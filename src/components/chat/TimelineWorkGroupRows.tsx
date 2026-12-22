import { memo, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  HelpCircle,
  Loader2,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { Badge, Toggle, ToggleGroup } from '../ui';
import { TimelineWorkEntryRow } from './TimelineWorkEntryRow';
import {
  describeWorkGroupLiveStatus,
  filterWorkEntries,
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
 * Calm, collapsible `WorkDisclosure` group showing one live status line while active,
 * honoring `show-all`, `hide-successful`, `hide-all`, and `zen` — always keeping
 * errors and pending questions visible in every mode.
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
  const summary = useMemo(() => summarizeWorkGroup(entries, mode), [entries, mode]);
  const visibleEntries = useMemo(() => filterWorkEntries(entries, mode), [entries, mode]);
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
        className={cn('space-y-1', className)}
      >
        {visibleEntries.map((entry) => (
          <div
            key={entry.id}
            className="rounded-lg border border-hairline bg-desk/70"
          >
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
        ? summary.urgentCount > 0
        : visibleEntries.length > 0 && (summary.running > 0 || summary.failed > 0 || summary.pendingQuestions > 0);

  const headerLabel = label ?? describeWorkGroupLiveStatus(entries);

  return (
    <div
      data-slot="timeline-work-group"
      data-timeline-row-kind="work"
      data-work-group-id={groupId}
      data-work-filter-mode={mode}
      className={cn('text-[12px]', className)}
    >
      <button
        type="button"
        onClick={() => setManualOpen(!isExpanded)}
        aria-expanded={isExpanded}
        data-testid={`work-group-toggle-${groupId}`}
        className="group w-full flex min-h-6 items-center justify-between gap-2 rounded-md px-1.5 py-1 text-left text-ink-muted hover:text-ink hover:bg-desk/80 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
      >
        <span className="flex items-center gap-1.5 min-w-0">
          {summary.running > 0 ? (
            <Loader2 className="size-3.5 text-signal-active animate-spin shrink-0" aria-hidden="true" />
          ) : summary.failed > 0 ? (
            <AlertTriangle className="size-3.5 text-signal-error shrink-0" aria-hidden="true" />
          ) : summary.pendingQuestions > 0 ? (
            <HelpCircle className="size-3.5 text-signal-warn shrink-0" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="size-3.5 text-ink-faint group-hover:text-signal-done shrink-0 transition-colors" aria-hidden="true" />
          )}
          <span
            className={cn(
              'truncate',
              summary.failed > 0
                ? 'text-signal-error font-medium'
                : summary.pendingQuestions > 0
                  ? 'text-signal-warn font-medium'
                  : 'font-medium text-ink-secondary',
            )}
          >
            {headerLabel}
          </span>
        </span>
        <span className="flex items-center gap-1.5 shrink-0 font-mono tabular-nums text-[10.5px] text-ink-faint">
          {summary.hiddenCount > 0 && (
            <span>{summary.hiddenCount} hidden</span>
          )}
          {summary.failed > 0 && (
            <span className="text-signal-error">{summary.failed} err</span>
          )}
          {summary.pendingQuestions > 0 && (
            <span className="text-signal-warn">{summary.pendingQuestions} waiting</span>
          )}
          <ChevronRight
            className={cn(
              'size-3 text-ink-faint transition-transform duration-150',
              isExpanded && 'rotate-90',
            )}
            aria-hidden="true"
          />
        </span>
      </button>

      {isExpanded && (
        <div className="ml-2 mt-0.5 border-l border-hairline pl-1 divide-y divide-hairline/40">
          {visibleEntries.length === 0 ? (
            <div className="px-2.5 py-1 text-[11px] text-ink-faint italic">
              {mode === 'hide-all'
                ? `${summary.total} step${summary.total === 1 ? '' : 's'} collapsed.`
                : `All ${summary.completed} completed step${summary.completed === 1 ? '' : 's'} hidden.`}
            </div>
          ) : (
            visibleEntries.map((entry) => (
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
  );
});

export type TimelineWorkGroupRowsProps = WorkDisclosureProps;
export const TimelineWorkGroupRows = WorkDisclosure;
