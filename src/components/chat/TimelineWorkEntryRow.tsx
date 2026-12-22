/**
 * Calm, expandable timeline row primitives for Council subagent and parent streams:
 *  - `ParentDelegationBanner`: renders the parent prompt, objective & attached context cleanly
 *  - `ReasoningTraceEntry`: collapsible live-streaming thinking trace (folded when done)
 *  - `QuestionAnswerHistory`: Q&A history + pending-question marker
 *  - `TimelineWorkEntryRow`: unified row for resource_read, search, file_edit/draft_write
 *    (with `Open diff`), tool_call, and question_answer entries
 */

import { memo, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Brain,
  Check,
  ChevronRight,
  CornerUpRight,
  ExternalLink,
  FileDiff,
  FileSearch,
  FileText,
  GitBranch,
  Globe,
  HelpCircle,
  Loader2,
  Paperclip,
  Send,
  Terminal,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import {
  formatDurationMs,
  formatWorkingTimerNow,
  isWorkEntryFailure,
  isWorkEntryPendingQuestion,
  type ParentDelegationPayload,
  type QuestionAnswerPayload,
  type TimelineWorkEntry,
} from './TimelineWorkGroupRows.logic';

const stopPropagation = (e: { stopPropagation: () => void }) => e.stopPropagation();

export interface ParentDelegationBannerProps {
  delegation: ParentDelegationPayload;
  className?: string;
}

/**
 * Displays the structured `parent_delegation` seed cleanly at the top of a subagent thread.
 */
export const ParentDelegationBanner = memo(function ParentDelegationBanner({
  delegation,
  className,
}: ParentDelegationBannerProps) {
  const [expanded, setExpanded] = useState(true);
  return (
    <section
      data-slot="parent-delegation"
      data-testid="parent-delegation-banner"
      aria-label="Delegated task from parent"
      className={cn(
        'rounded-xl border border-hairline bg-desk/75 px-3.5 py-2.5 text-[12.5px] space-y-1.5',
        className,
      )}
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="w-full flex items-center justify-between gap-2 text-left"
      >
        <span className="flex items-center gap-1.5 min-w-0 font-mono text-[10.5px] uppercase tracking-[0.06em] text-ink-muted">
          <CornerUpRight className="size-3.5 text-accent shrink-0" aria-hidden="true" />
          <span className="truncate">
            Delegated{delegation.parentTitle ? ` by ${delegation.parentTitle}` : ' from parent'}
          </span>
        </span>
        <span className="flex items-center gap-1.5 shrink-0 font-mono text-[10px] text-ink-faint">
          {delegation.modelLabel && <span className="truncate max-w-[140px]">{delegation.modelLabel}</span>}
          <ChevronRight
            className={cn('size-3 transition-transform duration-150', expanded && 'rotate-90')}
            aria-hidden="true"
          />
        </span>
      </button>
      {expanded && (
        <div className="space-y-1.5 pt-0.5">
          {delegation.objective && (
            <div className="text-[12px] font-medium text-ink leading-snug">
              {delegation.objective}
            </div>
          )}
          <p className="text-[12.5px] text-ink-secondary leading-relaxed whitespace-pre-wrap break-words">
            {delegation.prompt}
          </p>
          {delegation.contextItems && delegation.contextItems.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {delegation.contextItems.map((ctx, idx) => (
                <span
                  key={`${ctx.label}-${idx}`}
                  title={ctx.detail}
                  className="inline-flex items-center gap-1 rounded-md border border-hairline bg-paper px-2 py-0.5 text-[11px] text-ink-secondary font-mono"
                >
                  <Paperclip className="size-2.5 text-ink-faint shrink-0" aria-hidden="true" />
                  <span className="truncate max-w-[200px]">{ctx.label}</span>
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
});

export interface ReasoningTraceEntryProps {
  entry: TimelineWorkEntry;
  defaultOpen?: boolean;
  className?: string;
}

/**
 * Collapsible reasoning trace: live-streaming while active & expanded, folded cleanly when done.
 */
export const ReasoningTraceEntry = memo(function ReasoningTraceEntry({
  entry,
  defaultOpen,
  className,
}: ReasoningTraceEntryProps) {
  const isLive = Boolean(entry.streaming || entry.status === 'running');
  const [manualOpen, setManualOpen] = useState<boolean | null>(defaultOpen ?? null);
  const open = manualOpen !== null ? manualOpen : isLive;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickBottomRef = useRef(true);
  const body = entry.reasoningText ?? entry.detail ?? '';

  useEffect(() => {
    if (!open || !isLive || !stickBottomRef.current) return;
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [body, open, isLive]);

  const label = isLive
    ? 'Thinking…'
    : typeof entry.durationMs === 'number'
      ? `Thought for ${formatDurationMs(entry.durationMs)}`
      : entry.title || 'Thought';

  return (
    <div
      data-slot="reasoning-trace"
      data-work-entry-id={entry.id}
      data-reasoning-streaming={isLive ? 'true' : 'false'}
      className={cn('text-[12.5px] leading-relaxed', className)}
    >
      <button
        type="button"
        onClick={() => setManualOpen(!open)}
        aria-expanded={open}
        data-testid={`reasoning-toggle-${entry.id}`}
        className="group flex w-full min-h-6 items-center gap-1.5 rounded-md px-1 py-0.5 text-left text-[12px] text-ink-muted hover:text-ink transition-colors"
      >
        <span className="flex size-4 items-center justify-center shrink-0">
          {isLive ? (
            <Loader2 className="size-3.5 text-accent animate-spin" aria-hidden="true" />
          ) : (
            <Brain className="size-3.5 text-ink-faint group-hover:text-accent transition-colors" aria-hidden="true" />
          )}
        </span>
        <span className="font-medium truncate">{label}</span>
        {!open && body.trim() && (
          <span className="truncate text-[11.5px] text-ink-faint font-normal hidden sm:inline">
            — {body.replace(/\s+/g, ' ').trim().slice(0, 90)}
          </span>
        )}
        <ChevronRight
          className={cn(
            'size-3 ml-auto text-ink-faint shrink-0 transition-transform duration-150',
            open && 'rotate-90',
          )}
          aria-hidden="true"
        />
      </button>
      {open && (
        <div
          ref={scrollRef}
          onScroll={(e) => {
            const { scrollHeight, scrollTop, clientHeight } = e.currentTarget;
            stickBottomRef.current = scrollHeight - scrollTop - clientHeight <= 8;
          }}
          className="ml-5 mt-1 max-h-64 overflow-y-auto border-l border-hairline pl-3 py-1 text-[12px] text-ink-secondary whitespace-pre-wrap break-words select-text"
        >
          {body || (isLive ? 'Reasoning…' : 'No reasoning trace recorded.')}
        </div>
      )}
    </div>
  );
});

export interface QuestionAnswerHistoryProps {
  payload: QuestionAnswerPayload;
  onRespondToQuestion?: (
    requestId: string,
    decision: 'approved' | 'rejected' | 'answered',
    response?: string,
  ) => Promise<void> | void;
  className?: string;
}

/** Displays a subagent question, answer payload, responder, attachments, and inline reply controls when pending. */
export const QuestionAnswerHistory = memo(function QuestionAnswerHistory({
  payload,
  onRespondToQuestion,
  className,
}: QuestionAnswerHistoryProps) {
  const [replyText, setReplyText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const answered = Boolean(payload.answer && payload.answer.trim().length > 0) || payload.status === 'answered' || payload.status === 'dismissed';
  const reqId = payload.requestId ?? payload.questionId;
  const canReply = !answered && Boolean(onRespondToQuestion && reqId);

  const sendResponse = async (decision: 'approved' | 'rejected' | 'answered', text?: string) => {
    if (!onRespondToQuestion || !reqId || submitting) return;
    setSubmitting(true);
    try {
      await onRespondToQuestion(reqId, decision, text);
      setReplyText('');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-slot="question-answer-history"
      onClick={stopPropagation}
      className={cn('ml-5 mt-1 border-l border-hairline pl-3 py-1 space-y-1.5 text-[12px]', className)}
    >
      <div className="space-y-0.5">
        <div className="font-mono text-[10px] uppercase tracking-[0.05em] text-ink-faint">
          Question{payload.askedBy ? ` from ${payload.askedBy}` : ''}
        </div>
        <p className="text-ink whitespace-pre-wrap break-words leading-relaxed">
          {payload.question}
        </p>
      </div>
      {answered ? (
        <div className="space-y-0.5">
          <div className="font-mono text-[10px] uppercase tracking-[0.05em] text-signal-done">
            {payload.status === 'dismissed' ? 'Rejected' : 'Answered'}
            {payload.answeredBy ? ` by ${payload.answeredBy}` : ''}
          </div>
          {payload.answer && (
            <p className="text-ink-secondary whitespace-pre-wrap break-words leading-relaxed">
              {payload.answer}
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-2 pt-0.5">
          <div className="font-mono text-[10.5px] text-signal-warn">
            Awaiting user response
          </div>
          {canReply && (
            <div className="space-y-1.5">
              {payload.options && payload.options.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {payload.options.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      disabled={submitting}
                      onClick={() => void sendResponse('answered', opt)}
                      className="rounded-md border border-hairline-strong bg-paper hover:bg-accent-tint hover:text-accent hover:border-accent/40 px-2 py-0.5 text-[11px] text-ink transition-colors disabled:opacity-50"
                    >
                      {opt}
                    </button>
                  ))}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-1.5">
                {payload.kind === 'approval' && (
                  <>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void sendResponse('approved', 'Approved')}
                      data-testid={`qa-approve-${reqId}`}
                      className="inline-flex items-center gap-1 rounded-md bg-done-tint border border-done-border px-2 py-1 text-[11px] font-medium text-signal-done hover:opacity-90 disabled:opacity-50"
                    >
                      <Check className="size-3" aria-hidden="true" />
                      <span>Approve</span>
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void sendResponse('rejected', 'Rejected')}
                      data-testid={`qa-reject-${reqId}`}
                      className="inline-flex items-center gap-1 rounded-md bg-error-tint border border-error-border px-2 py-1 text-[11px] font-medium text-signal-error hover:opacity-90 disabled:opacity-50"
                    >
                      <X className="size-3" aria-hidden="true" />
                      <span>Reject</span>
                    </button>
                  </>
                )}
                <div className="flex-1 min-w-[160px] flex items-center gap-1">
                  <input
                    type="text"
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && replyText.trim()) {
                        e.preventDefault();
                        void sendResponse('answered', replyText.trim());
                      }
                    }}
                    placeholder="Type answer…"
                    disabled={submitting}
                    className="flex-1 min-w-0 h-7 px-2 rounded-md border border-hairline bg-paper text-[11.5px] text-ink placeholder:text-ink-faint focus:outline-none focus:border-accent"
                  />
                  <button
                    type="button"
                    disabled={submitting || !replyText.trim()}
                    onClick={() => void sendResponse('answered', replyText.trim())}
                    className="btn-ink h-7 px-2 rounded-md inline-flex items-center gap-1 text-[11px] disabled:opacity-40"
                  >
                    {submitting ? <Loader2 className="size-3 animate-spin" /> : <Send className="size-3" />}
                    <span>Reply</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
      {payload.attachments && payload.attachments.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {payload.attachments.map((att) =>
            att.url ? (
              <a
                key={att.id}
                href={att.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded border border-hairline bg-desk px-2 py-0.5 text-[11px] text-accent hover:underline"
              >
                <Paperclip className="size-2.5 shrink-0" aria-hidden="true" />
                <span>{att.name}</span>
              </a>
            ) : (
              <span
                key={att.id}
                className="inline-flex items-center gap-1 rounded border border-hairline bg-desk px-2 py-0.5 text-[11px] text-ink-secondary"
              >
                <Paperclip className="size-2.5 shrink-0" aria-hidden="true" />
                <span>{att.name}</span>
              </span>
            ),
          )}
        </div>
      )}
    </div>
  );
});

function UnifiedDiffPreview({ diff }: { diff: string }) {
  const lines = diff.split('\n');
  return (
    <pre className="max-h-72 overflow-auto rounded-lg border border-hairline bg-paper p-2.5 font-mono text-[11px] leading-[1.55] select-text">
      {lines.map((line, i) => {
        const cls = line.startsWith('+') && !line.startsWith('+++')
          ? 'bg-done-tint/70 text-signal-done'
          : line.startsWith('-') && !line.startsWith('---')
            ? 'bg-error-tint/70 text-signal-error'
            : line.startsWith('@@')
              ? 'text-accent'
              : 'text-ink-secondary';
        return (
          <div key={i} className={cn('px-1 whitespace-pre-wrap break-all', cls)}>
            {line || ' '}
          </div>
        );
      })}
    </pre>
  );
}

function WorkEntryIcon({ entry }: { entry: TimelineWorkEntry }) {
  if (entry.status === 'running' || entry.status === 'pending') {
    return <Loader2 className="size-3.5 text-signal-active animate-spin shrink-0" aria-hidden="true" />;
  }
  if (isWorkEntryFailure(entry)) {
    return <AlertTriangle className="size-3.5 text-signal-error shrink-0" aria-hidden="true" />;
  }
  if (isWorkEntryPendingQuestion(entry) || entry.status === 'waiting') {
    return <HelpCircle className="size-3.5 text-signal-warn shrink-0" aria-hidden="true" />;
  }
  if (entry.status === 'cancelled') {
    return <XCircle className="size-3.5 text-ink-faint shrink-0" aria-hidden="true" />;
  }
  switch (entry.itemType) {
    case 'reasoning':
      return <Brain className="size-3.5 text-ink-muted shrink-0" aria-hidden="true" />;
    case 'search':
    case 'web_search':
      return <Globe className="size-3.5 text-ink-muted shrink-0" aria-hidden="true" />;
    case 'resource_read':
    case 'file_search':
      return <FileSearch className="size-3.5 text-ink-muted shrink-0" aria-hidden="true" />;
    case 'file_edit':
    case 'draft_write':
    case 'file_change':
      return <FileDiff className="size-3.5 text-ink-muted shrink-0" aria-hidden="true" />;
    case 'question_answer':
      return <HelpCircle className="size-3.5 text-accent shrink-0" aria-hidden="true" />;
    case 'command_execution':
      return <Terminal className="size-3.5 text-ink-muted shrink-0" aria-hidden="true" />;
    case 'delegation':
      return <Bot className="size-3.5 text-accent shrink-0" aria-hidden="true" />;
    case 'checkpoint':
    case 'handoff':
      return <GitBranch className="size-3.5 text-ink-muted shrink-0" aria-hidden="true" />;
    case 'tool_call':
    default:
      return <Wrench className="size-3.5 text-ink-muted shrink-0" aria-hidden="true" />;
  }
}

export interface TimelineWorkEntryRowProps {
  entry: TimelineWorkEntry;
  onOpenDiff?: (entry: TimelineWorkEntry) => void;
  onOpenResource?: (entry: TimelineWorkEntry) => void;
  onRespondToQuestion?: (
    requestId: string,
    decision: 'approved' | 'rejected' | 'answered',
    response?: string,
  ) => Promise<void> | void;
}

/**
 * Calm single-line work entry row expanding inline to show snippets, search sources,
 * tool input/output, unified diff (`Open diff`), PDF/resource jump, or `QuestionAnswerHistory`.
 */
export const TimelineWorkEntryRow = memo(function TimelineWorkEntryRow({
  entry,
  onOpenDiff,
  onOpenResource,
  onRespondToQuestion,
}: TimelineWorkEntryRowProps) {
  if (entry.itemType === 'reasoning') {
    return (
      <div className="px-2 py-0.5">
        <ReasoningTraceEntry entry={entry} />
      </div>
    );
  }

  const isPendingQ = isWorkEntryPendingQuestion(entry);
  const failed = isWorkEntryFailure(entry);
  const hasDiff = Boolean(entry.diff && entry.diff.trim().length > 0);
  const hasExpandable = Boolean(
    hasDiff ||
      entry.snippet ||
      entry.detail ||
      entry.questionAnswer ||
      (entry.sources && entry.sources.length > 0) ||
      entry.toolInput !== undefined ||
      entry.toolOutput !== undefined,
  );
  const [expanded, setExpanded] = useState(isPendingQ || failed);

  const timeLabel =
    typeof entry.durationMs === 'number'
      ? formatDurationMs(entry.durationMs)
      : entry.status === 'running' && entry.startedAt
        ? formatWorkingTimerNow(entry.startedAt)
        : entry.status === 'waiting' || isPendingQ
          ? 'Waiting'
          : failed
            ? 'Failed'
            : entry.status === 'cancelled'
              ? 'Stopped'
              : '';

  return (
    <div
      data-work-entry-id={entry.id}
      data-work-entry-type={entry.itemType}
      data-work-entry-status={entry.status}
      className="px-2.5 py-1 text-[12px]"
    >
      <div className="flex items-center gap-1.5 min-h-[22px]">
        <button
          type="button"
          disabled={!hasExpandable}
          onClick={() => hasExpandable && setExpanded((v) => !v)}
          aria-expanded={hasExpandable ? expanded : undefined}
          className={cn(
            'flex-1 min-w-0 flex items-center gap-2 text-left rounded py-0.5 transition-colors',
            hasExpandable && 'hover:text-ink cursor-pointer',
            !hasExpandable && 'cursor-default',
          )}
        >
          <WorkEntryIcon entry={entry} />
          <span
            className={cn(
              'truncate',
              failed
                ? 'text-signal-error font-medium'
                : isPendingQ
                  ? 'text-signal-warn font-medium'
                  : 'text-ink-secondary',
            )}
          >
            {entry.title}
          </span>
          {entry.itemType === 'search' && typeof entry.resultCount === 'number' && (
            <span className="font-mono text-[10px] text-ink-faint shrink-0">
              {entry.resultCount} result{entry.resultCount === 1 ? '' : 's'}
            </span>
          )}
          {entry.resourcePage !== undefined && (
            <span className="font-mono text-[10px] text-ink-faint shrink-0">
              p. {entry.resourcePage}
            </span>
          )}
          {(typeof entry.additions === 'number' || typeof entry.deletions === 'number') && (
            <span className="font-mono text-[10px] tabular-nums shrink-0 inline-flex gap-1">
              {typeof entry.additions === 'number' && (
                <span className="text-signal-done">+{entry.additions}</span>
              )}
              {typeof entry.deletions === 'number' && (
                <span className="text-signal-error">−{entry.deletions}</span>
              )}
            </span>
          )}
        </button>

        {entry.itemType === 'resource_read' && (entry.resourceDocId || entry.resourceUrl) && (
          onOpenResource && entry.resourceDocId ? (
            <button
              type="button"
              data-testid={`open-resource-${entry.id}`}
              onClick={(e) => {
                e.stopPropagation();
                onOpenResource(entry);
              }}
              className="shrink-0 inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-accent hover:bg-accent-tint transition-colors"
            >
              <span>{entry.resourcePage ? `Open p.${entry.resourcePage}` : 'Open PDF'}</span>
              <ExternalLink className="size-2.5" aria-hidden="true" />
            </button>
          ) : entry.resourceUrl ? (
            <a
              href={entry.resourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={stopPropagation}
              className="shrink-0 inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-accent hover:bg-accent-tint transition-colors"
            >
              <span>Open</span>
              <ExternalLink className="size-2.5" aria-hidden="true" />
            </a>
          ) : null
        )}

        {hasDiff && (
          <button
            type="button"
            data-testid={`open-diff-${entry.id}`}
            onClick={(e) => {
              e.stopPropagation();
              if (onOpenDiff) onOpenDiff(entry);
              else setExpanded(true);
            }}
            className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-accent hover:bg-accent-tint transition-colors"
          >
            Open diff
          </button>
        )}

        {timeLabel && (
          <span
            className={cn(
              'shrink-0 font-mono tabular-nums text-[10.5px]',
              failed ? 'text-signal-error' : isPendingQ ? 'text-signal-warn' : 'text-ink-faint',
            )}
          >
            {timeLabel}
          </span>
        )}

        {hasExpandable && (
          <ChevronRight
            onClick={() => setExpanded((v) => !v)}
            className={cn(
              'size-3 text-ink-faint shrink-0 cursor-pointer transition-transform duration-150',
              expanded && 'rotate-90',
            )}
            aria-hidden="true"
          />
        )}
      </div>

      {expanded && hasExpandable && (
        <div className="pt-1 pb-1.5 space-y-2" onClick={stopPropagation}>
          {entry.questionAnswer && (
            <QuestionAnswerHistory
              payload={entry.questionAnswer}
              onRespondToQuestion={onRespondToQuestion}
            />
          )}

          {entry.snippet && (
            <div className="ml-5 border-l border-hairline pl-3 text-[11.5px] text-ink-secondary whitespace-pre-wrap break-words">
              <div className="flex items-center gap-1 font-mono text-[10px] text-ink-faint mb-0.5">
                <FileText className="size-2.5" aria-hidden="true" />
                <span>{entry.resourcePath || entry.targetPath || 'Excerpt'}</span>
              </div>
              {entry.snippet}
            </div>
          )}

          {entry.sources && entry.sources.length > 0 && (
            <div className="ml-5 flex flex-wrap gap-1.5">
              {entry.sources.map((src, i) => (
                <a
                  key={`${entry.id}-src-${i}`}
                  href={src.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded border border-hairline bg-paper px-2 py-0.5 text-[11px] text-ink-secondary hover:text-accent hover:border-hairline-strong max-w-[260px]"
                >
                  <Globe className="size-2.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{src.domain || src.title}</span>
                </a>
              ))}
            </div>
          )}

          {hasDiff && entry.diff && (
            <div className="ml-5">
              <UnifiedDiffPreview diff={entry.diff} />
            </div>
          )}

          {entry.detail && !entry.questionAnswer && (
            <div className="ml-5 border-l border-hairline pl-3 text-[11.5px] text-ink-secondary whitespace-pre-wrap break-words select-text">
              {entry.detail}
            </div>
          )}

          {(entry.toolInput !== undefined || entry.toolOutput !== undefined) && (
            <pre className="ml-5 max-h-48 overflow-auto rounded-lg border border-hairline bg-paper p-2 font-mono text-[10.5px] text-ink-secondary whitespace-pre-wrap break-words select-text">
              {entry.toolInput !== undefined
                ? `input: ${typeof entry.toolInput === 'string' ? entry.toolInput : JSON.stringify(entry.toolInput, null, 2)}\n`
                : ''}
              {entry.toolOutput !== undefined
                ? `output: ${typeof entry.toolOutput === 'string' ? entry.toolOutput : JSON.stringify(entry.toolOutput, null, 2)}`
                : ''}
            </pre>
          )}
        </div>
      )}
    </div>
  );
});
