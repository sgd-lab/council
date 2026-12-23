/**
 * SideThreadPane: renders a subagent as a full-powered, calm interactive chat tab
 * in the Right Panel or full-width in the Main View.
 *  - Optional multi-subagent tab switcher strip when 2+ subagents are open
 *  - Minimal 36px `SubagentPaneHeader`: Back (`←`), provider+status badge, title,
 *    live elapsed timer + token/cost pill, Retry, Stop, Open in main view (`↗`), Close (`×`)
 *  - Inline pending approval/question action card above the composer
 *  - Mounts `MessagesTimeline` (with PDF click-through, side-by-side `WorkDiffModal`,
 *    inline Q&A replies, and Manuscript Insert / Propose Patch) + real Tiptap
 *    `ComposerPromptEditorTiptap` (with `@model`/`@agent`/`@source` mentions,
 *    model switcher, and `VoiceDictationControl`) when `interactive !== false`
 *  - Swaps to slim read-only `SubagentStatusBar` with `Open parent` when `interactive === false`
 */

import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  ArrowLeft,
  ArrowUp,
  ArrowUpLeft,
  ArrowUpRight,
  Check,
  CircleDashed,
  CircleX,
  HelpCircle,
  Loader2,
  RotateCw,
  Send,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import type { LibraryCollection, LibraryDocument } from '../../council/client';
import type {
  ChatManuscriptActionPayload,
  ManuscriptActionMode,
} from '../../council/manuscriptPatch';
import type {
  ChatMessage,
  CouncilMember,
  CouncilSession,
  ModelCatalogEntry,
} from '../../council/types';
import { cn } from '../../lib/utils';
import type { RuntimeRequest, ThreadProjection } from '../../stores/orchestrationTypes';
import {
  ComposerPromptEditorTiptap,
  type ComposerPromptEditorHandle,
} from './ComposerPromptEditorTiptap';
import { MessagesTimeline } from './MessagesTimeline';
import { ModelPicker } from '../ui/ModelPicker';
import { projectSubagentStreamToTimeline } from './SideThreadPane.logic';
import {
  formatCompactCost,
  formatCompactTokens,
  formatSubagentElapsed,
  getProviderBrandMeta,
  isSubagentActive,
  type SubagentEntry,
} from './SubagentsPanel.logic';
import type { TimelineWorkEntry, WorkGroupFilterMode } from './TimelineWorkGroupRows.logic';
import { VoiceDictationControl } from './VoiceInputPill';
import { WorkDiffModal } from './WorkDiffModal';

export interface SubagentPaneHeaderProps {
  entry: SubagentEntry;
  inMainView?: boolean;
  stopping?: boolean;
  retrying?: boolean;
  onBackToSubagents: () => void;
  onStop?: () => void;
  onRetry?: () => void;
  onOpenInMainView?: () => void;
  onClose: () => void;
}

function PaneStatusIcon({
  status,
  provider,
}: {
  status: SubagentEntry['status'];
  provider?: string | null;
}) {
  const brand = getProviderBrandMeta(provider);
  const badge =
    status === 'running' ? (
      <Loader2 className="size-3.5 text-signal-active animate-spin shrink-0" aria-hidden="true" />
    ) : status === 'waiting' ? (
      <span className="size-2.5 rounded-full border-[1.5px] border-signal-warn bg-warn-tint shrink-0 animate-pulse" aria-hidden="true" />
    ) : status === 'failed' ? (
      <CircleX className="size-3.5 text-signal-error shrink-0" aria-hidden="true" />
    ) : status === 'cancelled' ? (
      <Square className="size-3 text-ink-faint shrink-0" aria-hidden="true" />
    ) : status === 'completed' ? (
      <Check className="size-3.5 text-signal-done shrink-0" aria-hidden="true" />
    ) : (
      <CircleDashed className="size-3.5 text-ink-faint shrink-0" aria-hidden="true" />
    );

  return (
    <span className="inline-flex items-center gap-1 shrink-0">
      <span
        title={brand.label}
        className={cn(
          'inline-flex size-4 items-center justify-center rounded border font-mono text-[9px] font-semibold select-none',
          brand.badgeClass,
        )}
      >
        {brand.code}
      </span>
      {badge}
    </span>
  );
}

/** Minimal 36px subagent header bar. */
export const SubagentPaneHeader = memo(function SubagentPaneHeader({
  entry,
  inMainView = false,
  stopping = false,
  retrying = false,
  onBackToSubagents,
  onStop,
  onRetry,
  onOpenInMainView,
  onClose,
}: SubagentPaneHeaderProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const isActive = isSubagentActive(entry.status);

  useEffect(() => {
    if (!isActive) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isActive]);

  const elapsed = formatSubagentElapsed(entry, nowMs);
  const tokLabel = formatCompactTokens((entry.inputTokens ?? 0) + (entry.outputTokens ?? 0));
  const costLabel = formatCompactCost(entry.costUsd);
  const statusTone =
    entry.status === 'running'
      ? 'text-signal-active'
      : entry.status === 'waiting'
        ? 'text-signal-warn'
        : entry.status === 'failed'
          ? 'text-signal-error'
          : 'text-ink-muted';

  return (
    <header
      data-slot="subagent-pane-header"
      data-testid="subagent-pane-header"
      className="h-10 sm:h-9 shrink-0 px-2 border-b border-hairline bg-paper flex items-center justify-between gap-1.5"
    >
      <div className="flex items-center gap-1.5 min-w-0 flex-1">
        <button
          type="button"
          onClick={onBackToSubagents}
          aria-label="Back to subagents"
          title="Back to subagents"
          data-testid="subagent-pane-back"
          className="size-6 rounded-md inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-desk transition-colors shrink-0"
        >
          <ArrowLeft className="size-3.5" aria-hidden="true" />
        </button>
        <PaneStatusIcon status={entry.status} provider={entry.provider} />
        <h2 className="text-[12.5px] font-medium text-ink truncate">{entry.title}</h2>
        <span className={cn('font-mono tabular-nums text-[10.5px] shrink-0 hidden sm:inline', statusTone)}>
          {elapsed}
        </span>
        {(tokLabel || costLabel) && (
          <span className="font-mono tabular-nums text-[10px] text-ink-faint shrink-0 hidden md:inline">
            {[tokLabel ? `${tokLabel}t` : null, costLabel].filter(Boolean).join(' · ')}
          </span>
        )}
      </div>

      <div className="flex items-center gap-0.5 shrink-0">
        {!isActive && onRetry && entry.interactive && (
          <button
            type="button"
            disabled={retrying}
            onClick={onRetry}
            aria-label={`Retry ${entry.title}`}
            title="Retry / Re-run subagent"
            data-testid="subagent-pane-retry"
            className="size-6 rounded-md inline-flex items-center justify-center text-ink-muted hover:text-accent hover:bg-accent-tint/70 disabled:opacity-40 transition-colors"
          >
            <RotateCw className={cn('size-3', retrying && 'animate-spin')} aria-hidden="true" />
          </button>
        )}
        {isActive && onStop && (
          <button
            type="button"
            disabled={stopping}
            onClick={onStop}
            aria-label={`Stop ${entry.title}`}
            title="Stop subagent"
            data-testid="subagent-pane-stop"
            className="size-6 rounded-md inline-flex items-center justify-center text-ink-secondary hover:text-signal-error hover:bg-error-tint disabled:opacity-40 transition-colors"
          >
            {stopping ? (
              <Loader2 className="size-3 animate-spin" aria-hidden="true" />
            ) : (
              <Square className="size-3 fill-current" aria-hidden="true" />
            )}
          </button>
        )}
        {!inMainView && onOpenInMainView && (
          <button
            type="button"
            onClick={onOpenInMainView}
            aria-label="Open in main view"
            title="Open in main view"
            data-testid="subagent-pane-open-main"
            className="size-6 rounded-md inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-desk transition-colors"
          >
            <ArrowUpRight className="size-3.5" aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close subagent pane"
          title="Close"
          data-testid="subagent-pane-close"
          className="size-6 rounded-md inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-desk transition-colors"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      </div>
    </header>
  );
});

export interface SubagentStatusBarProps {
  entry: SubagentEntry;
  onOpenParent?: () => void;
}

/** Slim read-only footer bar shown only when `interactive === false`. */
export const SubagentStatusBar = memo(function SubagentStatusBar({
  entry,
  onOpenParent,
}: SubagentStatusBarProps) {
  return (
    <div
      data-slot="subagent-status-bar"
      data-testid="subagent-readonly-bar"
      className="shrink-0 h-10 px-3 border-t border-hairline bg-desk/85 flex items-center justify-between gap-2 text-[12px]"
    >
      <div className="flex items-center gap-2 min-w-0">
        <PaneStatusIcon status={entry.status} provider={entry.provider} />
        <span className="font-mono text-[11.5px] font-medium text-ink truncate">
          {entry.modelLabel}
        </span>
        <span className="text-[11px] text-ink-muted truncate">
          Read-only · {formatSubagentElapsed(entry)}
        </span>
      </div>
      {onOpenParent && (
        <button
          type="button"
          onClick={onOpenParent}
          data-testid="subagent-open-parent"
          className="btn-subtle shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium"
        >
          <ArrowUpLeft className="size-3" aria-hidden="true" />
          <span>Open parent</span>
        </button>
      )}
    </div>
  );
});

const QUICK_STEER_PROMPTS: ReadonlyArray<{ readonly label: string; readonly text: string }> = [
  { label: 'Dig deeper', text: 'Dig deeper into primary sources and quantify key claims with citations.' },
  { label: 'Verify claims', text: 'Audit your strongest claims and flag any contradictory or weak evidence.' },
  { label: 'Summarize', text: 'Summarize your verified findings in concise bullet points ready for the report.' },
];

export interface SideThreadPaneProps {
  entry: SubagentEntry;
  openTabs?: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  onSelectTab?: (subagentId: string) => void;
  onCloseTab?: (subagentId: string) => void;
  projection?: ThreadProjection | null;
  pendingRequests?: ReadonlyArray<RuntimeRequest>;
  member?: CouncilMember | null;
  session?: CouncilSession | null;
  models?: ReadonlyArray<ModelCatalogEntry>;
  documents?: ReadonlyArray<LibraryDocument>;
  collections?: ReadonlyArray<LibraryCollection>;
  inMainView?: boolean;
  workGroupFilterMode?: WorkGroupFilterMode;
  onChangeWorkGroupFilterMode?: (mode: WorkGroupFilterMode) => void;
  onBackToSubagents: () => void;
  onOpenParent?: () => void;
  onOpenInMainView?: () => void;
  onClose: () => void;
  onStopSubagent?: (entry: SubagentEntry) => Promise<void> | void;
  onRetrySubagent?: (entry: SubagentEntry, modelId?: string) => Promise<void> | void;
  onSendMessage?: (entry: SubagentEntry, text: string, modelId?: string) => Promise<void>;
  onRespondToRequest?: (
    threadId: string,
    requestId: string,
    decision: 'approved' | 'rejected' | 'answered',
    response?: string,
  ) => Promise<void> | void;
  onOpenResource?: (entry: TimelineWorkEntry) => void;
  onInsertIntoManuscript?: (payload: ChatManuscriptActionPayload) => void;
  onProposeManuscriptPatch?: (payload: ChatManuscriptActionPayload) => void;
  onOpenReport?: () => void;
  onOpenBoard?: () => void;
  onCitationClick?: (citationId: string) => void;
  className?: string;
}

export const SideThreadPane = memo(function SideThreadPane({
  entry,
  openTabs = [],
  onSelectTab,
  onCloseTab,
  projection = null,
  pendingRequests = [],
  member = null,
  session = null,
  models = [],
  documents = [],
  collections = [],
  inMainView = false,
  workGroupFilterMode,
  onChangeWorkGroupFilterMode,
  onBackToSubagents,
  onOpenParent,
  onOpenInMainView,
  onClose,
  onStopSubagent,
  onRetrySubagent,
  onSendMessage,
  onRespondToRequest,
  onOpenResource,
  onInsertIntoManuscript,
  onProposeManuscriptPatch,
  onOpenReport,
  onOpenBoard,
  onCitationClick,
  className,
}: SideThreadPaneProps) {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [selectedModelId, setSelectedModelId] = useState<string>(entry.modelId || '');
  const [diffEntry, setDiffEntry] = useState<TimelineWorkEntry | null>(null);
  const [approvalReply, setApprovalReply] = useState('');
  const [approvalBusy, setApprovalBusy] = useState(false);
  const editorRef = useRef<ComposerPromptEditorHandle | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const copyTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setSendError(null);
    setSelectedModelId(entry.modelId || '');
    setApprovalReply('');
    setDraft('');
    editorRef.current?.clear();
    setDiffEntry(null);
    setCopiedMsgId(null);
  }, [entry.id, entry.modelId]);

  const projected = useMemo(
    () => projectSubagentStreamToTimeline({ projection, member, session }),
    [projection, member, session],
  );

  const activePendingRequest = useMemo(() => {
    for (const r of pendingRequests) {
      if (
        r.status === 'pending' &&
        (r.threadId === entry.threadId ||
          r.sourceThreadId === entry.threadId ||
          r.sourceThreadId === entry.id)
      ) {
        return r;
      }
    }
    return null;
  }, [pendingRequests, entry.threadId, entry.id]);

  const availableModels = useMemo(
    () => models.filter((m) => m.available !== false),
    [models],
  );

  const isRunning = entry.status === 'running' || entry.status === 'queued';

  const handleStop = useCallback(async () => {
    if (!onStopSubagent || stopping) return;
    setStopping(true);
    try {
      await onStopSubagent(entry);
    } finally {
      setStopping(false);
    }
  }, [entry, onStopSubagent, stopping]);

  const handleRetry = useCallback(async () => {
    if (!onRetrySubagent || retrying) return;
    setRetrying(true);
    setSendError(null);
    try {
      await onRetrySubagent(entry, selectedModelId || undefined);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : 'Unable to retry subagent.');
    } finally {
      setRetrying(false);
    }
  }, [entry, onRetrySubagent, retrying, selectedModelId]);

  const handleSend = useCallback(
    async (e?: FormEvent) => {
      e?.preventDefault();
      const cleaned = draftRef.current.trim();
      if (!cleaned || !onSendMessage || sending || !entry.interactive) return;
      setSending(true);
      setSendError(null);
      try {
        const overrideModel =
          selectedModelId && selectedModelId !== entry.modelId ? selectedModelId : undefined;
        await onSendMessage(entry, cleaned, overrideModel);
        setDraft('');
        editorRef.current?.clear();
      } catch (err) {
        setSendError(err instanceof Error ? err.message : 'Unable to send message to subagent.');
      } finally {
        setSending(false);
      }
    },
    [entry, onSendMessage, sending, selectedModelId],
  );

  const handleRespondInline = useCallback(
    async (
      requestId: string,
      decision: 'approved' | 'rejected' | 'answered',
      response?: string,
    ) => {
      if (!onRespondToRequest) return;
      setApprovalBusy(true);
      setSendError(null);
      try {
        await onRespondToRequest(entry.threadId, requestId, decision, response);
        setApprovalReply('');
      } catch (err) {
        setSendError(err instanceof Error ? err.message : 'Unable to submit response.');
      } finally {
        setApprovalBusy(false);
      }
    },
    [entry.threadId, onRespondToRequest],
  );

  const handleCopyMessage = useCallback(async (msg: ChatMessage) => {
    try {
      await navigator.clipboard.writeText(msg.text || msg.partialText || '');
      setCopiedMsgId(msg.id);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedMsgId((prev) => (prev === msg.id ? null : prev));
      }, 1600);
    } catch {
      // ignore clipboard restrictions
    }
  }, []);

  const handleManuscriptAction = useCallback(
    (msg: ChatMessage, _msgIndex: number, mode: ManuscriptActionMode) => {
      const content = (msg.text || msg.partialText || '').trim();
      if (!content) return;
      const payload: ChatManuscriptActionPayload = {
        id: `subagent-${entry.id}-${msg.id}-${Date.now()}`,
        messageId: msg.id,
        mode,
        content,
        title: `${entry.title} (${mode === 'patch' ? 'Proposed Patch' : 'Insert'})`,
      };
      if (mode === 'insert') onInsertIntoManuscript?.(payload);
      else onProposeManuscriptPatch?.(payload);
    },
    [entry.id, entry.title, onInsertIntoManuscript, onProposeManuscriptPatch],
  );

  const handleProposeDiffToManuscript = useCallback(
    (workEntry: TimelineWorkEntry) => {
      const content = (workEntry.afterSnippet || workEntry.snippet || '').trim();
      if (!content || !onProposeManuscriptPatch) return;
      onProposeManuscriptPatch({
        id: `subagent-diff-${workEntry.id}-${Date.now()}`,
        messageId: workEntry.id,
        mode: 'patch',
        content,
        targetExcerpt: workEntry.beforeSnippet,
        sectionHeading: workEntry.sectionTitle,
        title: `Patch from ${entry.title}: ${workEntry.sectionTitle || workEntry.targetPath || workEntry.title}`,
      });
    },
    [entry.title, onProposeManuscriptPatch],
  );

  const noopAsync = useCallback(async () => {}, []);
  const noop = useCallback(() => {}, []);

  return (
    <section
      data-slot="side-thread-pane"
      data-testid="side-thread-pane"
      data-subagent-id={entry.id}
      aria-label={`Subagent thread: ${entry.title}`}
      className={cn('flex-1 min-h-0 h-full flex flex-col bg-paper overflow-hidden', className)}
    >
      {/* Multi-subagent tab switcher when 2+ subagents are open */}
      {openTabs.length > 1 && onSelectTab && (
        <div
          data-slot="side-thread-tab-strip"
          data-testid="side-thread-tab-strip"
          className="shrink-0 h-7 px-1.5 border-b border-hairline bg-desk/75 flex items-center gap-1 overflow-x-auto"
        >
          {openTabs.map((tab) => {
            const active = tab.id === entry.id;
            return (
              <div
                key={tab.id}
                className={cn(
                  'group inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] max-w-[160px] shrink-0 transition-colors',
                  active
                    ? 'bg-paper text-ink font-medium border border-hairline shadow-2xs'
                    : 'text-ink-muted hover:text-ink hover:bg-recessed/70',
                )}
              >
                <button
                  type="button"
                  onClick={() => onSelectTab(tab.id)}
                  className="truncate text-left"
                  title={tab.title}
                >
                  {tab.title}
                </button>
                {onCloseTab && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseTab(tab.id);
                    }}
                    aria-label={`Close ${tab.title} tab`}
                    className="opacity-60 hover:opacity-100 rounded p-0.5 hover:bg-desk"
                  >
                    <X className="size-2.5" aria-hidden="true" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      <SubagentPaneHeader
        entry={entry}
        inMainView={inMainView}
        stopping={stopping}
        retrying={retrying}
        onBackToSubagents={onBackToSubagents}
        onStop={onStopSubagent ? () => void handleStop() : undefined}
        onRetry={onRetrySubagent ? () => void handleRetry() : undefined}
        onOpenInMainView={onOpenInMainView}
        onClose={onClose}
      />

      <MessagesTimeline
        session={session}
        timelineKey={`subagent:${entry.id}`}
        messages={projected.messages}
        parentDelegation={projected.delegation}
        workEntriesByMessageId={projected.workEntriesByMessageId}
        trailingWorkEntries={projected.trailingWorkEntries}
        workGroupFilterMode={workGroupFilterMode}
        onChangeWorkGroupFilterMode={onChangeWorkGroupFilterMode}
        onOpenDiff={(workItem) => setDiffEntry(workItem)}
        onOpenResource={onOpenResource}
        onRespondToQuestion={onRespondToRequest ? handleRespondInline : undefined}
        selectedModel={selectedModelId || entry.modelId || entry.modelLabel}
        isOrchestrating={isRunning}
        stopping={stopping}
        copiedMsgId={copiedMsgId}
        editingMsgId={null}
        editDraft=""
        actionBusyId={null}
        onChangeEditDraft={noop}
        onSelectStarterPrompt={(prompt) => {
          setDraft(prompt);
          editorRef.current?.setText(prompt);
          editorRef.current?.focus();
        }}
        onCopyMessage={handleCopyMessage}
        onBeginEdit={noop}
        onCancelEdit={noop}
        onSaveEdit={noopAsync}
        onRetry={onRetrySubagent ? () => handleRetry() : noopAsync}
        onStop={handleStop}
        onQuoteMessage={(msg) => {
          const snippet = (msg.text || '').replace(/\s+/g, ' ').trim().slice(0, 180);
          if (snippet) {
            const quoted = `> ${snippet}\n\n`;
            setDraft(quoted);
            editorRef.current?.setText(quoted);
            editorRef.current?.focus();
          }
        }}
        onManuscriptAction={handleManuscriptAction}
        canInsertIntoManuscript={Boolean(onInsertIntoManuscript)}
        canProposeManuscriptPatch={Boolean(onProposeManuscriptPatch)}
        onOpenReport={onOpenReport ?? noop}
        onOpenBoard={onOpenBoard ?? noop}
        onCitationClick={onCitationClick}
        compact
      />

      {/* Inline pending approval / question card pinned right above composer */}
      {activePendingRequest && onRespondToRequest && (
        <div
          data-testid="side-thread-pending-request"
          className="shrink-0 mx-3 mb-2 rounded-xl border border-warn-border bg-warn-tint/85 px-3 py-2.5 space-y-2 text-[12px]"
        >
          <div className="flex items-start gap-2">
            <HelpCircle className="size-3.5 text-signal-warn shrink-0 mt-0.5" aria-hidden="true" />
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="font-mono text-[10px] uppercase tracking-[0.05em] text-signal-warn font-medium">
                {activePendingRequest.kind === 'approval' ? 'Approval required' : 'Subagent question'}
              </div>
              <p className="text-ink leading-snug break-words">
                {activePendingRequest.prompt || activePendingRequest.detail}
              </p>
            </div>
          </div>

          {activePendingRequest.options && activePendingRequest.options.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pl-5">
              {activePendingRequest.options.map((opt) => (
                <button
                  key={opt}
                  type="button"
                  disabled={approvalBusy}
                  onClick={() => void handleRespondInline(activePendingRequest.id, 'answered', opt)}
                  className="rounded-md border border-hairline-strong bg-paper hover:bg-accent-tint hover:text-accent hover:border-accent/40 px-2 py-0.5 text-[11px] text-ink transition-colors disabled:opacity-50"
                >
                  {opt}
                </button>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-1.5 pl-5">
            <button
              type="button"
              disabled={approvalBusy}
              onClick={() => void handleRespondInline(activePendingRequest.id, 'approved', 'Approved')}
              data-testid="side-thread-approve-btn"
              className="inline-flex items-center gap-1 rounded-md bg-done-tint border border-done-border px-2.5 py-1 text-[11px] font-medium text-signal-done hover:opacity-90 disabled:opacity-50"
            >
              <Check className="size-3" aria-hidden="true" />
              <span>Approve</span>
            </button>
            <button
              type="button"
              disabled={approvalBusy}
              onClick={() => void handleRespondInline(activePendingRequest.id, 'rejected', 'Rejected')}
              data-testid="side-thread-reject-btn"
              className="inline-flex items-center gap-1 rounded-md bg-error-tint border border-error-border px-2.5 py-1 text-[11px] font-medium text-signal-error hover:opacity-90 disabled:opacity-50"
            >
              <X className="size-3" aria-hidden="true" />
              <span>Reject</span>
            </button>
            <div className="flex-1 min-w-[140px] flex items-center gap-1">
              <input
                type="text"
                value={approvalReply}
                onChange={(e) => setApprovalReply(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && approvalReply.trim()) {
                    e.preventDefault();
                    void handleRespondInline(activePendingRequest.id, 'answered', approvalReply.trim());
                  }
                }}
                placeholder="Or reply with custom guidance…"
                disabled={approvalBusy}
                className="flex-1 min-w-0 h-7 px-2 rounded-md border border-hairline bg-paper text-[11.5px] text-ink placeholder:text-ink-faint focus:outline-none focus:border-accent"
              />
              <button
                type="button"
                disabled={approvalBusy || !approvalReply.trim()}
                onClick={() =>
                  void handleRespondInline(activePendingRequest.id, 'answered', approvalReply.trim())
                }
                className="btn-ink h-7 px-2 rounded-md inline-flex items-center gap-1 text-[11px] disabled:opacity-40"
              >
                {approvalBusy ? <Loader2 className="size-3 animate-spin" /> : <Send className="size-3" />}
              </button>
            </div>
          </div>
        </div>
      )}

      {entry.interactive && onSendMessage ? (
        <form
          onSubmit={(e) => void handleSend(e)}
          data-testid="subagent-steering-composer"
          className="shrink-0 border-t border-hairline bg-paper px-3 pt-2.5 pb-2.5 safe-area-bottom space-y-1.5"
        >
          {sendError && (
            <div role="alert" className="text-[11.5px] text-signal-error">
              {sendError}
            </div>
          )}

          {/* Quick-steer chips when draft is empty */}
          {!draft.trim() && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              <Sparkles className="size-3 text-ink-faint shrink-0" aria-hidden="true" />
              {QUICK_STEER_PROMPTS.map((qp) => (
                <button
                  key={qp.label}
                  type="button"
                  onClick={() => {
                    setDraft(qp.text);
                    editorRef.current?.setText(qp.text);
                    editorRef.current?.focus();
                  }}
                  className="shrink-0 rounded-md border border-hairline bg-desk/80 hover:bg-recessed hover:text-ink px-2 py-0.5 text-[10.5px] text-ink-secondary transition-colors"
                >
                  {qp.label}
                </button>
              ))}
            </div>
          )}

          <div className="composer-shell rounded-xl px-2.5 pt-1.5 pb-1.5 space-y-1.5">
            <ComposerPromptEditorTiptap
              ref={editorRef}
              value={draft}
              onChange={setDraft}
              disabled={sending}
              placeholder={
                isRunning
                  ? `Steer ${entry.title} live (@source, @model)…`
                  : `Message ${entry.title} directly (@source, @model)…`
              }
              models={availableModels}
              members={session?.members ?? []}
              documents={documents}
              collections={collections}
              skills={[]}
              onSubmit={() => void handleSend()}
              className="text-[12.5px]"
            />

            <div className="flex items-center justify-between gap-2 pt-1 border-t border-hairline/60">
              <div className="flex items-center gap-1.5 min-w-0 flex-1">
                {availableModels.length > 0 && (
                  <ModelPicker
                    testId="subagent-model-select"
                    ariaLabel={`Model for ${entry.title}`}
                    value={selectedModelId || entry.modelId || availableModels[0]?.id || ''}
                    models={availableModels}
                    fallbackLabel={entry.modelLabel}
                    onChange={setSelectedModelId}
                    size="xs"
                    variant="subtle"
                    direction="up"
                    align="left"
                    className="min-w-0 max-w-[210px]"
                  />
                )}

                <VoiceDictationControl
                  ownerKey={`subagent:${entry.id}`}
                  getText={() => draftRef.current}
                  setDraftText={(next) => {
                    setDraft(next);
                    editorRef.current?.setText(next);
                  }}
                  testId={`subagent-voice-${entry.id}`}
                  label="Dictate to subagent"
                />
              </div>

              <button
                type="submit"
                disabled={sending || !draft.trim()}
                aria-label={`Send message to ${entry.title}`}
                className="btn-ink size-7 rounded-lg inline-flex items-center justify-center disabled:opacity-40 shrink-0"
              >
                {sending ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <ArrowUp className="size-3.5" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>
        </form>
      ) : (
        <SubagentStatusBar entry={entry} onOpenParent={onOpenParent} />
      )}

      <WorkDiffModal
        entry={diffEntry}
        onClose={() => setDiffEntry(null)}
        onProposeToManuscript={onProposeManuscriptPatch ? handleProposeDiffToManuscript : undefined}
      />
    </section>
  );
});
