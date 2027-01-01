/**
 * SideThreadPane: authentic 1-on-1 chat workspace for inspecting and steering a subagent.
 *  - Clean `SubagentPaneHeader` with unobstructed geometric mascot emblem, normalized model name,
 *    truthful live status, and optional thread switcher menu
 *  - Live Activity Status Strip (`Thinking`, `Reading`, `Searching`, `Drafting`, `Waiting`)
 *    with expandable real-time thought preview whenever the subagent is active
 *  - Chat-native `MessagesTimeline` showing the parent model's exact prompt, first-class thinking
 *    trace, chronological reading/search activity, and specialist responses
 *  - Deduplicated inline approval/question card + refined Tiptap steering composer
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
  ChevronRight,
  CircleDashed,
  CircleX,
  FileSearch,
  Globe,
  HelpCircle,
  PenLine,
  RotateCw,
  Send,
  Square,
  Wrench,
  X,
} from 'lucide-react';
import {
  ProviderBrandIcon,
  ReasoningHeadCircuitIcon,
  SubagentMascotBadge,
  resolveSubagentCategory,
} from '../icons';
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
import { MessagesTimeline, type SubagentSpeakerIdentity } from './MessagesTimeline';
import {
  projectSubagentStreamToTimeline,
  type SubagentLiveActivity,
} from './SideThreadPane.logic';
import {
  formatCompactCost,
  formatCompactTokens,
  formatDisplayModelName,
  formatSubagentElapsed,
  isSubagentActive,
  type SubagentActivityKind,
  type SubagentEntry,
} from './SubagentsPanel.logic';
import type { TimelineWorkEntry, WorkGroupFilterMode } from './TimelineWorkGroupRows.logic';
import { VoiceDictationControl } from './VoiceInputPill';
import { WorkDiffModal } from './WorkDiffModal';

export interface SubagentPaneHeaderProps {
  entry: SubagentEntry;
  liveActivity?: SubagentLiveActivity | null;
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

function LivePhaseIcon({ phase }: { phase: SubagentActivityKind }) {
  switch (phase) {
    case 'thinking':
      return <ReasoningHeadCircuitIcon className="size-3.5 text-accent shrink-0" aria-hidden="true" />;
    case 'reading':
      return <FileSearch className="size-3.5 text-signal-active shrink-0" aria-hidden="true" />;
    case 'searching':
      return <Globe className="size-3.5 text-signal-active shrink-0" aria-hidden="true" />;
    case 'writing':
      return <PenLine className="size-3.5 text-signal-active shrink-0" aria-hidden="true" />;
    case 'waiting':
      return <HelpCircle className="size-3.5 text-signal-warn shrink-0" aria-hidden="true" />;
    case 'tool':
    default:
      return <Wrench className="size-3.5 text-signal-active shrink-0" aria-hidden="true" />;
  }
}

/** Clean, editorial subagent header bar with unobstructed specialist emblem & truthful live status. */
export const SubagentPaneHeader = memo(function SubagentPaneHeader({
  entry,
  liveActivity = null,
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
  const compactElapsed =
    entry.status === 'running' ? elapsed.replace(/^Working\s*·\s*/i, '') : elapsed;
  const displayModel = formatDisplayModelName(entry.modelId, entry.modelLabel);
  const tokLabel = formatCompactTokens((entry.inputTokens ?? 0) + (entry.outputTokens ?? 0));
  const costLabel = formatCompactCost(entry.costUsd);
  const category = resolveSubagentCategory(entry.role, entry.wavePhase, entry.title);
  const hasMultipleTabs = openTabs.length > 1 && Boolean(onSelectTab);

  return (
    <header
      data-slot="subagent-pane-header"
      data-testid="subagent-pane-header"
      className="min-h-11 shrink-0 px-2.5 py-1.5 border-b border-hairline bg-surface flex items-center justify-between gap-2"
    >
      <div className="flex items-center gap-2 min-w-0 flex-1">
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

        <SubagentMascotBadge category={category} size="sm" />

        <div className="min-w-0 flex-1 flex flex-col justify-center">
          <div className="flex items-center gap-1.5 min-w-0">
            {hasMultipleTabs ? (
              <Menu>
                <MenuTrigger
                  render={
                    <button
                      type="button"
                      data-testid="side-thread-tab-strip"
                      className="inline-flex items-center gap-1 max-w-full text-left text-[12.5px] font-semibold text-ink hover:text-accent transition-colors rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent leading-tight"
                    />
                  }
                >
                  <span className="truncate">{entry.title}</span>
                  <span className="font-mono text-[10px] text-ink-faint tabular-nums shrink-0">
                    ({openTabs.length})
                  </span>
                  <ChevronDown className="size-3 text-ink-faint shrink-0" aria-hidden="true" />
                </MenuTrigger>
                <MenuPopup align="start" sideOffset={4} className="w-64">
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
              <h2 className="text-[12.5px] font-semibold text-ink truncate leading-tight">
                {entry.title}
              </h2>
            )}
          </div>

          <div className="flex items-center gap-1.5 text-[11px] text-ink-muted leading-tight min-w-0">
            <span className="inline-flex items-center gap-1 min-w-0 truncate">
              <ProviderBrandIcon
                provider={entry.provider}
                modelId={entry.modelId}
                className="size-3 shrink-0 opacity-85"
                aria-hidden="true"
              />
              <span className="truncate">{displayModel}</span>
            </span>

            <span className="text-ink-faint shrink-0" aria-hidden="true">
              ·
            </span>

            {entry.status === 'running' ? (
              <span className="inline-flex items-center gap-1 text-signal-active font-medium shrink-0">
                <Spinner size="xs" className="size-2.5 text-signal-active" />
                <span>{liveActivity?.verb || 'Working'}</span>
                <span className="font-mono tabular-nums text-[10.5px]">{compactElapsed}</span>
              </span>
            ) : entry.status === 'waiting' ? (
              <span className="inline-flex items-center gap-1 text-signal-warn font-medium shrink-0">
                <HelpCircle className="size-3 shrink-0" aria-hidden="true" />
                <span>Needs input</span>
              </span>
            ) : entry.status === 'failed' ? (
              <span className="inline-flex items-center gap-1 text-signal-error font-medium shrink-0">
                <CircleX className="size-3 shrink-0" aria-hidden="true" />
                <span>Failed</span>
              </span>
            ) : entry.status === 'completed' ? (
              <span className="inline-flex items-center gap-1 text-ink-muted shrink-0">
                <Check className="size-3 text-signal-done shrink-0" aria-hidden="true" />
                <span className="font-mono tabular-nums text-[10.5px]">{elapsed}</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-ink-faint shrink-0">
                <CircleDashed className="size-3 shrink-0" aria-hidden="true" />
                <span className="font-mono tabular-nums text-[10.5px]">{elapsed}</span>
              </span>
            )}

            {(tokLabel || costLabel) && (
              <span className="font-mono tabular-nums text-[10px] text-ink-faint shrink-0 hidden md:inline">
                · {[tokLabel ? `${tokLabel} tok` : null, costLabel].filter(Boolean).join(' · ')}
              </span>
            )}
          </div>
        </div>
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
            title="Open full-width"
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

/**
 * Live observable status strip pinned under the header whenever the subagent is actively
 * thinking, reading, searching, drafting, or waiting — lets the user watch live thoughts
 * and exact current actions at a glance.
 */
const SubagentLiveActivityBar = memo(function SubagentLiveActivityBar({
  activity,
}: {
  activity: SubagentLiveActivity;
}) {
  const [thoughtExpanded, setThoughtExpanded] = useState(true);

  if (!activity.isLive) return null;

  const isWaiting = activity.phase === 'waiting';
  const statParts: string[] = [];
  if (activity.stats.searches > 0) {
    statParts.push(`${activity.stats.searches} search${activity.stats.searches === 1 ? '' : 'es'}`);
  }
  if (activity.stats.reads > 0) {
    statParts.push(`${activity.stats.reads} read${activity.stats.reads === 1 ? '' : 's'}`);
  }
  if (activity.stats.edits > 0) {
    statParts.push(`${activity.stats.edits} edit${activity.stats.edits === 1 ? '' : 's'}`);
  }

  return (
    <div
      data-slot="subagent-live-activity"
      data-testid="subagent-live-activity"
      data-activity-phase={activity.phase}
      className={cn(
        'shrink-0 border-b px-3 py-2 text-[12px] space-y-1.5',
        isWaiting
          ? 'border-warn-border/70 bg-warn-tint/45'
          : 'border-accent/20 bg-accent-tint/20',
      )}
    >
      <div className="flex items-center justify-between gap-2 min-w-0">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <LivePhaseIcon phase={activity.phase} />
          <span
            className={cn(
              'font-medium shrink-0',
              isWaiting ? 'text-signal-warn' : 'text-ink',
            )}
          >
            {activity.verb}
          </span>
          {activity.detail && (
            <span className="truncate text-ink-secondary min-w-0">{activity.detail}</span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {statParts.length > 0 && (
            <span className="font-mono tabular-nums text-[10.5px] text-ink-faint hidden sm:inline">
              {statParts.join(' · ')}
            </span>
          )}
          {activity.activeThought && (
            <button
              type="button"
              onClick={() => setThoughtExpanded((v) => !v)}
              aria-expanded={thoughtExpanded}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-accent hover:bg-accent-tint transition-colors"
            >
              <span>{thoughtExpanded ? 'Hide thought' : 'Show thought'}</span>
              <ChevronRight
                className={cn(
                  'size-3 transition-transform duration-150',
                  thoughtExpanded && 'rotate-90',
                )}
                aria-hidden="true"
              />
            </button>
          )}
        </div>
      </div>

      {activity.activeThought && thoughtExpanded && (
        <div
          data-testid="subagent-live-thought-preview"
          className="rounded-lg border border-hairline/70 bg-surface/85 px-2.5 py-2 max-h-28 overflow-y-auto text-[11.5px] leading-[1.55] text-ink-secondary whitespace-pre-wrap break-words select-text"
        >
          {activity.activeThought}
        </div>
      )}
    </div>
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
  const displayModel = formatDisplayModelName(entry.modelId, entry.modelLabel);
  return (
    <div
      data-slot="subagent-status-bar"
      data-testid="subagent-readonly-bar"
      className="shrink-0 h-10 px-3 border-t border-hairline bg-desk/85 flex items-center justify-between gap-2 text-[12px]"
    >
      <div className="flex items-center gap-2 min-w-0">
        <ProviderBrandIcon
          provider={entry.provider}
          modelId={entry.modelId}
          className="size-3.5 shrink-0 opacity-85"
          aria-hidden="true"
        />
        <span className="text-[12px] font-medium text-ink truncate">{displayModel}</span>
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
  activeEntryIdRef.current = entry.id;

  useEffect(() => {
    setSendError(null);
    setSelectedModelId(entry.modelId || '');
    setApprovalReply('');
    setDraft('');
    editorRef.current?.clear();
    setDiffEntry(null);
    setCopiedMsgId(null);
    setActionBusyId(null);
    setSending(false);
    setStopping(false);
    setRetrying(false);
    setApprovalBusy(false);
  }, [entry.id, entry.modelId]);

  const projected = useMemo(
    () => projectSubagentStreamToTimeline({ projection, member, session, entry }),
    [projection, member, session, entry],
  );

  const subagentIdentity = useMemo<SubagentSpeakerIdentity>(
    () => ({
      title: entry.title,
      modelId: entry.modelId,
      modelLabel: formatDisplayModelName(entry.modelId, entry.modelLabel),
      provider: entry.provider,
      role: entry.role,
      wavePhase: entry.wavePhase,
    }),
    [entry.title, entry.modelId, entry.modelLabel, entry.provider, entry.role, entry.wavePhase],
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
  const displayModelLabel = formatDisplayModelName(entry.modelId, entry.modelLabel);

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
        liveActivity={projected.liveActivity}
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

      <SubagentLiveActivityBar activity={projected.liveActivity} />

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
        onRespondToQuestion={
          onRespondToRequest && !activePendingRequest ? handleRespondInline : undefined
        }
        selectedModel={selectedModelId || entry.modelId || displayModelLabel}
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
        subagentIdentity={subagentIdentity}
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
              <div className="text-[11px] text-signal-warn font-semibold">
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
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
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
          className="shrink-0 border-t border-hairline/80 bg-surface px-3 pt-2 pb-2.5 safe-area-bottom space-y-2"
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
            <div className="flex items-center gap-1.5 overflow-x-auto px-0.5">
              {QUICK_STEER_PROMPTS.map((qp) => (
                <button
                  key={qp.label}
                  type="button"
                  onClick={() => {
                    setDraft(qp.text);
                    editorRef.current?.setText(qp.text);
                    editorRef.current?.focus();
                  }}
                  className="shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium text-ink-muted hover:text-ink hover:bg-desk transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  {qp.label}
                </button>
              ))}
            </div>
          )}

          <div className="composer-shell rounded-xl border border-hairline-strong bg-surface-raised px-3 pt-2 pb-1.5 space-y-1.5">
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
                    fallbackLabel={displayModelLabel}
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
