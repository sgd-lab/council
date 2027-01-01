/**
 * Calm, chat-native timeline row primitives for Council subagent and parent streams:
 *  - `ParentDelegationBanner`: renders the parent model's exact delegated prompt as an authentic,
 *    readable chat instruction bubble (structured brief + verbatim copy + graceful fold)
 *  - `ReasoningTraceEntry`: first-class live-streaming thinking card (auto-open while streaming,
 *    clean collapsible preview when done)
 *  - `QuestionAnswerHistory`: Q&A history + inline reply controls when pending
 *  - `TimelineWorkEntryRow`: crisp single-line row for reading, searching, drafting/editing,
 *    tool calls, and questions with expandable source chips, excerpts, diffs, and payloads
 */

import { memo, useEffect, useMemo, useRef, useState } from 'react';

function isSafeLinkHref(rawUrl: string | undefined): boolean {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  FileSearch,
  FileText,
  GitBranch,
  Globe,
  HelpCircle,
  Paperclip,
  Send,
  Terminal,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import {
  CoordinatorMascotIcon,
  FileDiffIcon,
  ProviderBrandIcon,
  ReasoningHeadCircuitIcon,
  TopologyStarIcon,
} from '../icons';
import { cn } from '../../lib/utils';
import { Button, Input, Spinner } from '../ui';
import { parseParentDelegationPrompt } from './SideThreadPane.logic';
import { formatDisplayModelName } from './SubagentsPanel.logic';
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

function formatShortTime(iso?: string): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function stripMarkdownForPreview(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function renderFormattedThoughtText(text: string) {
  const parts = text.split(/(\*\*[^*\n]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-ink">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

export interface ParentDelegationBannerProps {
  delegation: ParentDelegationPayload;
  defaultExpanded?: boolean;
  className?: string;
}

/**
 * Displays the exact message sent by the parent model as a genuine, readable
 * chat prompt turn — never a raw dark debug dump. Shows the objective & exact
 * prompt right away with graceful folding when long + 1-click verbatim copy.
 */
export const ParentDelegationBanner = memo(function ParentDelegationBanner({
  delegation,
  defaultExpanded = false,
  className,
}: ParentDelegationBannerProps) {
  const [showFull, setShowFull] = useState(defaultExpanded);
  const [showRaw, setShowRaw] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const parsed = useMemo(() => parseParentDelegationPrompt(delegation.prompt), [delegation.prompt]);
  const fullVerbatim = useMemo(() => {
    const parts: string[] = [];
    if (delegation.objective && !delegation.prompt.includes(delegation.objective)) {
      parts.push(delegation.objective);
    }
    if (delegation.prompt) parts.push(delegation.prompt);
    return parts.join('\n\n').trim();
  }, [delegation.objective, delegation.prompt]);

  const isLongPrompt =
    delegation.prompt.length > 340 ||
    delegation.prompt.split('\n').length > 6 ||
    parsed.questions.length > 2 ||
    parsed.plannedQueries.length > 0;

  const senderLabel = delegation.parentTitle?.trim() || 'Council Chair';
  const modelDisplay = delegation.modelLabel
    ? formatDisplayModelName(delegation.modelLabel, delegation.modelLabel)
    : null;
  const timeLabel = formatShortTime(delegation.createdAt);

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(fullVerbatim || delegation.prompt);
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1600);
    } catch {
      // Clipboard blocked in restricted context
    }
  };

  return (
    <article
      data-slot="parent-delegation"
      data-testid="parent-delegation-banner"
      aria-label={`Prompt from ${senderLabel}`}
      className={cn('group flex flex-col items-end gap-1.5', className)}
    >
      {/* Clean chat sender attribution */}
      <div className="flex items-center gap-1.5 px-1 text-[11px] text-ink-muted max-w-[94%]">
        <span className="inline-flex size-4 items-center justify-center rounded-md bg-accent/12 text-accent border border-accent/25 shrink-0">
          <CoordinatorMascotIcon className="size-2.5" aria-hidden="true" />
        </span>
        <span className="font-medium text-ink-secondary truncate max-w-[200px]" title={senderLabel}>
          {senderLabel}
        </span>
        {modelDisplay && (
          <>
            <span className="text-ink-faint" aria-hidden="true">
              ·
            </span>
            <span className="inline-flex items-center gap-1 text-ink-muted shrink-0">
              <ProviderBrandIcon modelId={delegation.modelLabel} className="size-3 opacity-80" aria-hidden="true" />
              <span>{modelDisplay}</span>
            </span>
          </>
        )}
        {timeLabel && (
          <span className="font-mono tabular-nums text-[10px] text-ink-faint shrink-0">
            {timeLabel}
          </span>
        )}
      </div>

      {/* Chat-native instruction bubble */}
      <div className="w-full max-w-[94%] rounded-2xl rounded-tr-md border border-hairline/80 bg-message px-3.5 py-3 space-y-2 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
        <div
          className={cn(
            'relative space-y-2.5',
            isLongPrompt && !showFull && 'max-h-48 overflow-hidden',
          )}
        >
          {delegation.objective && (
            <div className="text-[13px] font-medium text-ink leading-snug">
              {delegation.objective}
            </div>
          )}

          {showRaw || !parsed.hasStructure ? (
            <p className="text-[12.5px] text-ink-secondary leading-[1.6] whitespace-pre-wrap break-words select-text">
              {delegation.prompt}
            </p>
          ) : (
            <div className="space-y-2.5 text-[12.5px] text-ink-secondary leading-[1.55] select-text">
              {parsed.lead && (
                <p className="whitespace-pre-wrap break-words">{parsed.lead}</p>
              )}

              {parsed.questions.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-ink-muted">Research questions</div>
                  <ol className="space-y-1.5">
                    {parsed.questions.map((q) => (
                      <li key={q.id} className="flex items-start gap-2">
                        <span className="font-mono text-[10.5px] font-semibold text-accent/90 shrink-0 mt-0.5 min-w-[22px]">
                          {q.id}
                        </span>
                        <span className="text-ink/90 break-words">{q.text}</span>
                      </li>
                    ))}
                  </ol>
                </div>
              )}

              {parsed.plannedQueries.length > 0 && (
                <div className="space-y-1.5 pt-0.5">
                  {parsed.plannedQueries.map((group) => (
                    <div key={group.label} className="space-y-1">
                      <div className="text-[11px] font-medium text-ink-muted">{group.label}</div>
                      <div className="flex flex-wrap gap-1">
                        {group.items.map((query, idx) => (
                          <span
                            key={`${group.label}-${idx}`}
                            className="inline-flex items-center rounded-md bg-surface/85 border border-hairline/75 px-2 py-0.5 text-[11px] text-ink-secondary"
                          >
                            {query}
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {parsed.extraLines.length > 0 && (
                <p className="whitespace-pre-wrap break-words text-[12px] text-ink-muted">
                  {parsed.extraLines.join('\n')}
                </p>
              )}
            </div>
          )}

          {isLongPrompt && !showFull && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-message via-message/75 to-transparent"
            />
          )}
        </div>

        {delegation.contextItems && delegation.contextItems.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-1 border-t border-hairline/60">
            {delegation.contextItems.map((ctx, idx) => (
              <span
                key={`${ctx.label}-${idx}`}
                title={ctx.detail}
                className="inline-flex items-center gap-1 rounded-md border border-hairline/80 bg-surface/80 px-2 py-0.5 text-[11px] text-ink-secondary"
              >
                <Paperclip className="size-2.5 text-ink-faint shrink-0" aria-hidden="true" />
                <span className="truncate max-w-[200px]">{ctx.label}</span>
              </span>
            ))}
          </div>
        )}

        {/* Quiet footer controls: expand full brief, toggle raw exact prompt, copy */}
        <div className="flex items-center justify-between gap-2 pt-0.5">
          <div className="flex items-center gap-1 -ml-1.5">
            {isLongPrompt && (
              <Button
                type="button"
                variant="ghost"
                size="micro"
                onClick={() => setShowFull((v) => !v)}
                aria-expanded={showFull}
                data-testid="parent-delegation-toggle"
                className="text-ink-muted hover:text-ink"
              >
                <ChevronDown
                  className={cn(
                    'size-3 transition-transform duration-150',
                    showFull && 'rotate-180',
                  )}
                  aria-hidden="true"
                />
                <span>{showFull ? 'Show less' : 'Show full prompt'}</span>
              </Button>
            )}
            {parsed.hasStructure && showFull && (
              <Button
                type="button"
                variant="ghost"
                size="micro"
                onClick={() => setShowRaw((v) => !v)}
                className="text-ink-faint hover:text-ink"
              >
                {showRaw ? 'Formatted view' : 'Exact raw text'}
              </Button>
            )}
          </div>

          <Button
            type="button"
            variant="ghost"
            size="micro"
            onClick={() => void handleCopyPrompt()}
            aria-label="Copy parent prompt"
            className="text-ink-faint hover:text-ink -mr-1"
          >
            {copied ? (
              <>
                <Check className="size-3 text-signal-done" aria-hidden="true" />
                <span className="text-signal-done">Copied</span>
              </>
            ) : (
              <>
                <Copy className="size-3" aria-hidden="true" />
                <span>Copy</span>
              </>
            )}
          </Button>
        </div>
      </div>
    </article>
  );
});

export interface ReasoningTraceEntryProps {
  entry: TimelineWorkEntry;
  defaultOpen?: boolean;
  className?: string;
}

/**
 * First-class collapsible reasoning trace card:
 * - Auto-expanded while actively thinking so the user reads live thoughts in real time
 * - Clean compact card with a readable preview snippet when completed (1-click expand)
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
  const body = (entry.reasoningText ?? entry.detail ?? '').trim();

  useEffect(() => {
    if (!open || !isLive || !stickBottomRef.current) return;
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [body, open, isLive]);

  const label = isLive
    ? 'Thinking…'
    : typeof entry.durationMs === 'number' && entry.durationMs > 0
      ? `Thought for ${formatDurationMs(entry.durationMs)}`
      : entry.title && entry.title !== 'Thought'
        ? entry.title
        : 'Thinking trace';

  const previewLine = useMemo(() => {
    if (!body) return '';
    return stripMarkdownForPreview(body).slice(0, 120);
  }, [body]);

  return (
    <div
      data-slot="reasoning-trace"
      data-work-entry-id={entry.id}
      data-reasoning-streaming={isLive ? 'true' : 'false'}
      className={cn(
        'rounded-xl border transition-colors text-[12.5px] leading-relaxed',
        isLive
          ? 'border-accent/30 bg-accent-tint/25'
          : open
            ? 'border-hairline bg-desk/55'
            : 'border-hairline/70 bg-desk/35 hover:bg-desk/65',
        className,
      )}
    >
      <button
        type="button"
        onClick={() => setManualOpen(!open)}
        aria-expanded={open}
        data-testid={`reasoning-toggle-${entry.id}`}
        className="group flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
      >
        <span className="flex size-4 items-center justify-center shrink-0">
          {isLive ? (
            <Spinner size="xs" className="text-accent" />
          ) : (
            <ReasoningHeadCircuitIcon
              className="size-3.5 text-ink-muted group-hover:text-accent transition-colors"
              aria-hidden="true"
            />
          )}
        </span>
        <span
          className={cn(
            'text-[12px] font-medium shrink-0',
            isLive ? 'text-accent' : 'text-ink-secondary group-hover:text-ink',
          )}
        >
          {label}
        </span>
        {!open && previewLine && (
          <span className="truncate text-[11.5px] text-ink-muted font-normal min-w-0 flex-1">
            — {previewLine}
          </span>
        )}
        <ChevronRight
          className={cn(
            'size-3.5 ml-auto text-ink-faint shrink-0 transition-transform duration-150',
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
          className="px-3 pb-2.5 pt-0.5 max-h-64 overflow-y-auto border-t border-hairline/50"
        >
          <p className="pt-2 text-[12px] text-ink-secondary leading-[1.65] whitespace-pre-wrap break-words select-text">
            {body
              ? renderFormattedThoughtText(body)
              : isLive
                ? 'Analyzing the research brief and planning next steps…'
                : 'No reasoning trace recorded.'}
          </p>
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
  const answered =
    Boolean(payload.answer && payload.answer.trim().length > 0) ||
    payload.status === 'answered' ||
    payload.status === 'dismissed';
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
      className={cn(
        'ml-5 mt-1 border-l border-hairline pl-3 py-1 space-y-1.5 text-[12px]',
        className,
      )}
    >
      <div className="space-y-0.5">
        <div className="text-[10.5px] font-medium text-ink-faint">
          Question{payload.askedBy ? ` from ${payload.askedBy}` : ''}
        </div>
        <p className="text-ink whitespace-pre-wrap break-words leading-relaxed">
          {payload.question}
        </p>
      </div>
      {answered ? (
        <div className="space-y-0.5">
          <div className="text-[10.5px] font-medium text-signal-done">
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
          <div className="text-[11px] font-medium text-signal-warn">Awaiting user response</div>
          {canReply && (
            <div className="space-y-1.5">
              {payload.options && payload.options.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {payload.options.map((opt) => (
                    <Button
                      key={opt}
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={submitting}
                      onClick={() => void sendResponse('answered', opt)}
                    >
                      {opt}
                    </Button>
                  ))}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-1.5">
                {payload.kind === 'approval' && (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={submitting}
                      onClick={() => void sendResponse('approved', 'Approved')}
                      data-testid={`qa-approve-${reqId}`}
                      className="bg-done-tint border-done-border text-signal-done hover:opacity-90"
                    >
                      <Check className="size-3" aria-hidden="true" />
                      <span>Approve</span>
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={submitting}
                      onClick={() => void sendResponse('rejected', 'Rejected')}
                      data-testid={`qa-reject-${reqId}`}
                      className="bg-error-tint border-error-border text-signal-error hover:opacity-90"
                    >
                      <X className="size-3" aria-hidden="true" />
                      <span>Reject</span>
                    </Button>
                  </>
                )}
                <div className="flex-1 min-w-[160px] flex items-center gap-1">
                  <Input
                    type="text"
                    size="sm"
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === 'Enter' && replyText.trim()) {
                        e.preventDefault();
                        void sendResponse('answered', replyText.trim());
                      }
                    }}
                    placeholder="Type answer…"
                    disabled={submitting}
                    className="flex-1 min-w-0 h-7 text-[11.5px]"
                  />
                  <Button
                    type="button"
                    variant="primary"
                    size="xs"
                    disabled={submitting || !replyText.trim()}
                    onClick={() => void sendResponse('answered', replyText.trim())}
                  >
                    {submitting ? <Spinner size="xs" /> : <Send className="size-3" aria-hidden="true" />}
                    <span>Reply</span>
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
      {payload.attachments && payload.attachments.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {payload.attachments.map((att) =>
            att.url && isSafeLinkHref(att.url) ? (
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
    <pre className="max-h-72 overflow-auto rounded-lg border border-hairline bg-surface p-2.5 font-mono text-[11px] leading-[1.55] select-text">
      {lines.map((line, i) => {
        const cls =
          line.startsWith('+') && !line.startsWith('+++')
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

function ToolPayloadInspector({
  toolInput,
  toolOutput,
}: {
  toolInput?: unknown;
  toolOutput?: unknown;
}) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const formatted = [
    toolInput !== undefined
      ? `input:\n${typeof toolInput === 'string' ? toolInput : JSON.stringify(toolInput, null, 2)}`
      : '',
    toolOutput !== undefined
      ? `output:\n${typeof toolOutput === 'string' ? toolOutput : JSON.stringify(toolOutput, null, 2)}`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(formatted);
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1600);
    } catch {
      // Clipboard unavailable in restricted contexts.
    }
  };

  return (
    <div className="ml-5 rounded-lg border border-hairline bg-surface overflow-hidden">
      <div className="flex items-center justify-between px-2.5 py-1 border-b border-hairline bg-desk/70">
        <span className="font-mono text-[10px] text-ink-muted">Tool payload</span>
        <Button
          type="button"
          variant="ghost"
          size="micro"
          onClick={() => void handleCopy()}
          aria-label="Copy tool payload"
          className="h-5 px-1.5 text-[10.5px]"
        >
          {copied ? (
            <>
              <Check className="size-3 text-signal-done" aria-hidden="true" />
              <span className="text-signal-done">Copied</span>
            </>
          ) : (
            <>
              <Copy className="size-3" aria-hidden="true" />
              <span>Copy</span>
            </>
          )}
        </Button>
      </div>
      <pre className="max-h-52 overflow-auto p-2.5 font-mono text-[10.5px] leading-[1.5] text-ink-secondary whitespace-pre-wrap break-words select-text">
        {formatted}
      </pre>
    </div>
  );
}

function WorkEntryIcon({ entry }: { entry: TimelineWorkEntry }) {
  if (entry.status === 'running' || entry.status === 'pending') {
    return <Spinner size="xs" className="text-signal-active shrink-0" />;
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
      return <ReasoningHeadCircuitIcon className="size-3.5 text-ink-muted shrink-0" aria-hidden="true" />;
    case 'search':
    case 'web_search':
      return <Globe className="size-3.5 text-ink-muted shrink-0" aria-hidden="true" />;
    case 'resource_read':
    case 'file_search':
      return <FileSearch className="size-3.5 text-ink-muted shrink-0" aria-hidden="true" />;
    case 'file_edit':
    case 'draft_write':
    case 'file_change':
      return <FileDiffIcon className="size-3.5 text-ink-muted shrink-0" aria-hidden="true" />;
    case 'question_answer':
      return <HelpCircle className="size-3.5 text-accent shrink-0" aria-hidden="true" />;
    case 'command_execution':
      return <Terminal className="size-3.5 text-ink-muted shrink-0" aria-hidden="true" />;
    case 'delegation':
      return <TopologyStarIcon className="size-3.5 text-accent shrink-0" aria-hidden="true" />;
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
  const isPendingQ = isWorkEntryPendingQuestion(entry);
  const failed = isWorkEntryFailure(entry);
  const [expanded, setExpanded] = useState(isPendingQ || failed);

  useEffect(() => {
    if (isPendingQ || failed) {
      setExpanded(true);
    }
  }, [isPendingQ, failed]);

  if (entry.itemType === 'reasoning') {
    return (
      <div className="py-1">
        <ReasoningTraceEntry entry={entry} />
      </div>
    );
  }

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
      className="px-2.5 py-1.5 text-[12px]"
    >
      <div className="flex items-center gap-1.5 min-h-[24px]">
        <button
          type="button"
          disabled={!hasExpandable}
          onClick={() => hasExpandable && setExpanded((v) => !v)}
          aria-expanded={hasExpandable ? expanded : undefined}
          className={cn(
            'flex-1 min-w-0 flex items-center gap-2 text-left rounded py-0.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
            hasExpandable && 'hover:text-ink cursor-pointer',
            !hasExpandable && 'cursor-default',
          )}
        >
          <WorkEntryIcon entry={entry} />
          <span
            className={cn(
              'truncate',
              entry.status === 'running'
                ? 'text-ink font-medium'
                : failed
                  ? 'text-signal-error font-medium'
                  : isPendingQ
                    ? 'text-signal-warn font-medium'
                    : 'text-ink-secondary',
            )}
          >
            {entry.title}
          </span>
          {entry.itemType === 'search' && typeof entry.resultCount === 'number' && (
            <span className="font-mono text-[10px] text-ink-faint shrink-0 tabular-nums">
              {entry.resultCount} result{entry.resultCount === 1 ? '' : 's'}
            </span>
          )}
          {entry.resourcePage !== undefined && (
            <span className="font-mono text-[10px] text-ink-faint shrink-0 tabular-nums">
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
            <Button
              type="button"
              variant="ghost"
              size="micro"
              data-testid={`open-resource-${entry.id}`}
              onClick={(e) => {
                e.stopPropagation();
                onOpenResource(entry);
              }}
              className="shrink-0 font-mono text-[10.5px] text-accent hover:bg-accent-tint"
            >
              <span>{entry.resourcePage ? `Open p.${entry.resourcePage}` : 'Open PDF'}</span>
              <ExternalLink className="size-2.5" aria-hidden="true" />
            </Button>
          ) : entry.resourceUrl && isSafeLinkHref(entry.resourceUrl) ? (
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
          <Button
            type="button"
            variant="ghost"
            size="micro"
            data-testid={`open-diff-${entry.id}`}
            onClick={(e) => {
              e.stopPropagation();
              if (onOpenDiff) onOpenDiff(entry);
              else setExpanded(true);
            }}
            className="shrink-0 font-mono text-[10.5px] text-accent hover:bg-accent-tint"
          >
            Open diff
          </Button>
        )}

        {timeLabel && (
          <span
            className={cn(
              'shrink-0 font-mono tabular-nums text-[10.5px]',
              entry.status === 'running'
                ? 'text-signal-active'
                : failed
                  ? 'text-signal-error'
                  : isPendingQ
                    ? 'text-signal-warn'
                    : 'text-ink-faint',
            )}
          >
            {timeLabel}
          </span>
        )}

        {hasExpandable && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            aria-label={expanded ? `Collapse ${entry.title}` : `Expand ${entry.title}`}
            className="inline-flex items-center justify-center size-5 rounded text-ink-faint hover:text-ink hover:bg-recessed shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
          >
            <ChevronRight
              className={cn(
                'size-3 transition-transform duration-150',
                expanded && 'rotate-90',
              )}
              aria-hidden="true"
            />
          </button>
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
              {entry.sources.map((src, i) =>
                isSafeLinkHref(src.url) ? (
                  <a
                    key={`${entry.id}-src-${i}`}
                    href={src.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-md border border-hairline bg-surface px-2 py-0.5 text-[11px] text-ink-secondary hover:text-accent hover:border-hairline-strong max-w-[260px]"
                  >
                    <Globe className="size-2.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">{src.domain || src.title}</span>
                  </a>
                ) : (
                  <span
                    key={`${entry.id}-src-${i}`}
                    className="inline-flex items-center gap-1 rounded-md border border-hairline bg-surface px-2 py-0.5 text-[11px] text-ink-secondary max-w-[260px]"
                  >
                    <Globe className="size-2.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">{src.domain || src.title}</span>
                  </span>
                ),
              )}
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
            <ToolPayloadInspector
              toolInput={entry.toolInput}
              toolOutput={entry.toolOutput}
            />
          )}
        </div>
      )}
    </div>
  );
});
