/**
 * SideThreadPane: renders a subagent as a calm, interactive chat pane in the
 * Right Panel or full-width in the Main View.
 *  - Single compact `h-9` `SubagentPaneHeader` (with inline thread switcher Menu when 2+ subagents are open,
 *    eliminating triple header stacking)
 *  - Deduplicated inline pending approval/question card pinned above the composer
 *  - Turn-scoped retry and visible error feedback on clipboard/send failures
 *  - Compact Tiptap steering composer when `interactive`, or read-only `SubagentStatusBar` with `Open parent`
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
  ChevronDown,
  CircleDashed,
  CircleX,
  HelpCircle,
  RotateCw,
  Send,
  Square,
  X,
} from 'lucide-react';
import { BrainResearchIcon } from '../icons';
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
  Button,
  Input,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  Spinner,
} from '../ui';
import { ModelPicker } from '../ui/ModelPicker';
import {
  ComposerPromptEditorTiptap,
  type ComposerPromptEditorHandle,
} from './ComposerPromptEditorTiptap';
import { MessagesTimeline } from './MessagesTimeline';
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
  openTabs?: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  onSelectTab?: (subagentId: string) => void;
  onCloseTab?: (subagentId: string) => void;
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
      <Spinner size="xs" className="text-signal-active shrink-0" />
    ) : status === 'waiting' ? (
      <span
        className="size-2.5 rounded-full border-[1.5px] border-signal-warn bg-warn-tint shrink-0"
        aria-hidden="true"
      />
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

/** Single compact h-9 subagent header bar with optional inline thread switcher Menu. */
export const SubagentPaneHeader = memo(function SubagentPaneHeader({
  entry,
  openTabs = [],
  onSelectTab,
  onCloseTab,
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

  const hasMultipleTabs = openTabs.length > 1 && Boolean(onSelectTab);

  return (
    <header
      data-slot="subagent-pane-header"
      data-testid="subagent-pane-header"
      className="h-9 shrink-0 px-2 border-b border-hairline bg-surface flex items-center justify-between gap-1.5"
    >
      <div className="flex items-center gap-1.5 min-w-0 flex-1">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={onBackToSubagents}
          aria-label="Back to subagents"
          title="Back to subagents"
          data-testid="subagent-pane-back"
          className="shrink-0"
        >
          <ArrowLeft className="size-3.5" aria-hidden="true" />
        </Button>
        <PaneStatusIcon status={entry.status} provider={entry.provider} />

        {hasMultipleTabs ? (
          <Menu>
            <MenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  data-testid="side-thread-tab-strip"
                  className="max-w-[200px] px-1.5 font-medium text-ink gap-1"
                />
              }
            >
              <span className="truncate">{entry.title}</span>
              <span className="font-mono text-[10px] text-ink-faint tabular-nums shrink-0">
                ({openTabs.length})
              </span>
              <ChevronDown className="size-3 text-ink-faint shrink-0" aria-hidden="true" />
            </MenuTrigger>
            <MenuPopup align="start" sideOffset={4} className="w-60">
              {openTabs.map((tab) => {
                const active = tab.id === entry.id;
                return (
                  <MenuItem
                    key={tab.id}
                    onClick={() => onSelectTab?.(tab.id)}
                    className="justify-between gap-2"
                  >
                    <span className={cn('truncate text-[12px]', active && 'font-semibold text-accent')}>
                      {tab.title}
                    </span>
                    {onCloseTab && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onCloseTab(tab.id);
                        }}
                        aria-label={`Close ${tab.title} tab`}
                        className="p-0.5 rounded text-ink-muted hover:text-ink hover:bg-recessed shrink-0"
                      >
                        <X className="size-3" aria-hidden="true" />
                      </button>
                    )}
                  </MenuItem>
                );
              })}
            </MenuPopup>
          </Menu>
        ) : (
          <h2 className="text-[12.5px] font-medium text-ink truncate">{entry.title}</h2>
        )}

        <span
          className={cn(
            'font-mono tabular-nums text-[10.5px] shrink-0 hidden sm:inline',
            statusTone,
          )}
        >
          {elapsed}
        </span>
        {(tokLabel || costLabel) && (
          <span className="font-mono tabular-nums text-[10px] text-ink-faint shrink-0 hidden md:inline">
            {[tokLabel ? `${tokLabel} tok` : null, costLabel].filter(Boolean).join(' · ')}
          </span>
        )}
      </div>

      <div className="flex items-center gap-0.5 shrink-0">
        {!isActive && onRetry && entry.interactive && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={retrying}
            onClick={onRetry}
            aria-label={`Retry ${entry.title}`}
            title="Retry subagent"
            data-testid="subagent-pane-retry"
          >
            {retrying ? <Spinner size="xs" /> : <RotateCw className="size-3" aria-hidden="true" />}
          </Button>
        )}
        {isActive && onStop && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={stopping}
            onClick={onStop}
            aria-label={`Stop ${entry.title}`}
            title="Stop subagent"
            data-testid="subagent-pane-stop"
            className="text-ink-secondary hover:text-signal-error hover:bg-error-tint"
          >
            {stopping ? (
              <Spinner size="xs" />
            ) : (
              <Square className="size-3 fill-current" aria-hidden="true" />
            )}
          </Button>
        )}
        {!inMainView && onOpenInMainView && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onOpenInMainView}
            aria-label="Open in main view"
            title="Open in main view"
            data-testid="subagent-pane-open-main"
          >
            <ArrowUpRight className="size-3.5" aria-hidden="true" />
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={onClose}
          aria-label="Close subagent pane"
          title="Close"
          data-testid="subagent-pane-close"
        >
          <X className="size-3.5" aria-hidden="true" />
        </Button>
      </div>
    </header>
  );
});

export interface SubagentStatusBarProps {
  entry: SubagentEntry;
  onOpenParent?: () => void;
}

/** Slim read-only footer bar shown when `interactive === false`. */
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
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={onOpenParent}
          data-testid="subagent-open-parent"
          className="shrink-0"
        >
          <ArrowUpLeft className="size-3" aria-hidden="true" />
          <span>Open parent</span>
        </Button>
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
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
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

  const activeEntryIdRef = useRef(entry.id);
  const draftStashRef = useRef<Map<string, { draft: string; approvalReply: string }>>(new Map());
  const prevEntryIdRef = useRef(entry.id);
  activeEntryIdRef.current = entry.id;

  useEffect(() => {
    const prevId = prevEntryIdRef.current;
    if (prevId !== entry.id) {
      draftStashRef.current.set(prevId, { draft, approvalReply });
      prevEntryIdRef.current = entry.id;
      const restored = draftStashRef.current.get(entry.id);
      const nextDraft = restored?.draft ?? '';
      setDraft(nextDraft);
      setApprovalReply(restored?.approvalReply ?? '');
      if (nextDraft) {
        editorRef.current?.setText?.(nextDraft);
      } else {
        editorRef.current?.clear();
      }
      setSendError(null);
      setDiffEntry(null);
      setCopiedMsgId(null);
      setActionBusyId(null);
      setSending(false);
      setStopping(false);
      setRetrying(false);
      setApprovalBusy(false);
    }
    setSelectedModelId(entry.modelId || '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
    const targetEntryId = entry.id;
    setStopping(true);
    try {
      await onStopSubagent(entry);
    } finally {
      if (activeEntryIdRef.current === targetEntryId) {
        setStopping(false);
      }
    }
  }, [entry, onStopSubagent, stopping]);

  const handleRetry = useCallback(
    async (messageId?: string) => {
      if (!onRetrySubagent || retrying) return;
      const targetEntryId = entry.id;
      setRetrying(true);
      if (messageId) setActionBusyId(messageId);
      setSendError(null);
      try {
        await onRetrySubagent(entry, selectedModelId || undefined);
      } catch (err) {
        if (activeEntryIdRef.current === targetEntryId) {
          setSendError(err instanceof Error ? err.message : 'Unable to retry subagent.');
        }
      } finally {
        if (activeEntryIdRef.current === targetEntryId) {
          setRetrying(false);
          setActionBusyId(null);
        }
      }
    },
    [entry, onRetrySubagent, retrying, selectedModelId],
  );

  const handleSend = useCallback(
    async (e?: FormEvent) => {
      e?.preventDefault();
      const cleaned = draftRef.current.trim();
      if (!cleaned || !onSendMessage || sending || !entry.interactive) return;
      const targetEntryId = entry.id;
      setSending(true);
      setSendError(null);
      try {
        const overrideModel =
          selectedModelId && selectedModelId !== entry.modelId ? selectedModelId : undefined;
        await onSendMessage(entry, cleaned, overrideModel);
        if (activeEntryIdRef.current !== targetEntryId) return;
        setDraft('');
        editorRef.current?.clear();
      } catch (err) {
        if (activeEntryIdRef.current === targetEntryId) {
          setSendError(err instanceof Error ? err.message : 'Unable to send message to subagent.');
        }
      } finally {
        if (activeEntryIdRef.current === targetEntryId) {
          setSending(false);
        }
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
      const targetEntryId = entry.id;
      setApprovalBusy(true);
      setSendError(null);
      try {
        await onRespondToRequest(entry.threadId, requestId, decision, response);
        if (activeEntryIdRef.current !== targetEntryId) return;
        setApprovalReply('');
      } catch (err) {
        if (activeEntryIdRef.current === targetEntryId) {
          setSendError(err instanceof Error ? err.message : 'Unable to submit response.');
        }
      } finally {
        if (activeEntryIdRef.current === targetEntryId) {
          setApprovalBusy(false);
        }
      }
    },
    [entry.id, entry.threadId, onRespondToRequest],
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
      setSendError('Clipboard copy was blocked by your browser.');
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
      className={cn('flex-1 min-h-0 h-full flex flex-col bg-surface overflow-hidden', className)}
    >
      <SubagentPaneHeader
        entry={entry}
        openTabs={openTabs}
        onSelectTab={onSelectTab}
        onCloseTab={onCloseTab}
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
        // Deduplicate approval controls: when SideThreadPane renders the pinned approval card below,
        // avoid duplicating inline reply boxes inside timeline work rows.
        onRespondToQuestion={
          onRespondToRequest && !activePendingRequest ? handleRespondInline : undefined
        }
        selectedModel={selectedModelId || entry.modelId || entry.modelLabel}
        isOrchestrating={isRunning}
        stopping={stopping}
        copiedMsgId={copiedMsgId}
        editingMsgId={null}
        editDraft=""
        actionBusyId={actionBusyId}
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
        onRetry={onRetrySubagent ? (msgId) => handleRetry(msgId) : noopAsync}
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

      {/* Single authoritative pending approval / question card pinned above the composer */}
      {activePendingRequest && onRespondToRequest && (
        <div
          data-testid="side-thread-pending-request"
          className="shrink-0 mx-3 mb-2 rounded-xl border border-warn-border bg-warn-tint px-3 py-2.5 space-y-2 text-[12px]"
        >
          <div className="flex items-start gap-2">
            <HelpCircle className="size-3.5 text-signal-warn shrink-0 mt-0.5" aria-hidden="true" />
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="font-mono text-[10px] uppercase tracking-[0.05em] text-signal-warn font-medium">
                {activePendingRequest.kind === 'approval'
                  ? 'Approval required'
                  : 'Subagent question'}
              </div>
              <p className="text-ink leading-snug break-words">
                {activePendingRequest.prompt || activePendingRequest.detail}
              </p>
            </div>
          </div>

          {activePendingRequest.options && activePendingRequest.options.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pl-5">
              {activePendingRequest.options.map((opt) => (
                <Button
                  key={opt}
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={approvalBusy}
                  onClick={() => void handleRespondInline(activePendingRequest.id, 'answered', opt)}
                >
                  {opt}
                </Button>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-1.5 pl-5">
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={approvalBusy}
              onClick={() =>
                void handleRespondInline(activePendingRequest.id, 'approved', 'Approved')
              }
              data-testid="side-thread-approve-btn"
              className="bg-done-tint border-done-border text-signal-done hover:opacity-90"
            >
              <Check className="size-3" aria-hidden="true" />
              <span>Approve</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={approvalBusy}
              onClick={() =>
                void handleRespondInline(activePendingRequest.id, 'rejected', 'Rejected')
              }
              data-testid="side-thread-reject-btn"
              className="bg-error-tint border-error-border text-signal-error hover:opacity-90"
            >
              <X className="size-3" aria-hidden="true" />
              <span>Reject</span>
            </Button>
            <div className="flex-1 min-w-[140px] flex items-center gap-1">
              <Input
                type="text"
                size="sm"
                value={approvalReply}
                onChange={(e) => setApprovalReply(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && approvalReply.trim()) {
                    e.preventDefault();
                    void handleRespondInline(
                      activePendingRequest.id,
                      'answered',
                      approvalReply.trim(),
                    );
                  }
                }}
                placeholder="Or reply with custom guidance…"
                disabled={approvalBusy}
                className="flex-1 min-w-0 h-7 text-[11.5px]"
              />
              <Button
                type="button"
                variant="primary"
                size="icon-xs"
                disabled={approvalBusy || !approvalReply.trim()}
                aria-label="Send guidance"
                onClick={() =>
                  void handleRespondInline(
                    activePendingRequest.id,
                    'answered',
                    approvalReply.trim(),
                  )
                }
              >
                {approvalBusy ? (
                  <Spinner size="xs" />
                ) : (
                  <Send className="size-3" aria-hidden="true" />
                )}
              </Button>
            </div>
          </div>
        </div>
      )}

      {entry.interactive && onSendMessage ? (
        <form
          onSubmit={(e) => void handleSend(e)}
          data-testid="subagent-steering-composer"
          className="shrink-0 border-t border-hairline bg-surface px-3 pt-2 pb-2.5 safe-area-bottom space-y-1.5"
        >
          {sendError && (
            <div role="alert" className="flex items-center justify-between gap-2 text-[11.5px] text-signal-error">
              <span className="truncate">{sendError}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon-tiny"
                onClick={() => setSendError(null)}
                aria-label="Dismiss error"
              >
                <X className="size-3" />
              </Button>
            </div>
          )}

          {!draft.trim() && (
            <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
              <BrainResearchIcon className="size-3 text-ink-faint shrink-0" aria-hidden="true" />
              {QUICK_STEER_PROMPTS.map((qp) => (
                <Button
                  key={qp.label}
                  type="button"
                  variant="ghost"
                  size="micro"
                  onClick={() => {
                    setDraft(qp.text);
                    editorRef.current?.setText(qp.text);
                    editorRef.current?.focus();
                  }}
                  className="shrink-0 border border-hairline bg-desk/70 text-ink-secondary hover:text-ink"
                >
                  {qp.label}
                </Button>
              ))}
            </div>
          )}

          <div className="composer-shell rounded-xl border border-hairline-strong bg-surface-raised px-2.5 pt-1.5 pb-1.5 space-y-1.5">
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

              <Button
                type="submit"
                variant="primary"
                size="icon-sm"
                disabled={sending || !draft.trim()}
                aria-label={`Send message to ${entry.title}`}
                className="rounded-full shrink-0"
              >
                {sending ? <Spinner size="xs" /> : <ArrowUp className="size-3.5" aria-hidden="true" />}
              </Button>
            </div>
          </div>
        </form>
      ) : (
        <SubagentStatusBar entry={entry} onOpenParent={onOpenParent} />
      )}

      <WorkDiffModal
        entry={diffEntry}
        onClose={() => setDiffEntry(null)}
        onProposeToManuscript={
          onProposeManuscriptPatch ? handleProposeDiffToManuscript : undefined
        }
      />
    </section>
  );
});
