/**
 * MessagesTimeline: `@legendapp/list` (`LegendList`) virtualized conversation timeline.
 * Renders:
 *  - Optional `parent_delegation` seed banner at the top of subagent chats (collapsed by default)
 *  - Calm user bubbles (`max-w-[80%]`, long-prompt folding at `max-h-44` + fade) and unboxed assistant prose
 *  - Mid-thread model-switch dividers whenever the active model changes mid-conversation
 *  - Calm collapsible `WorkDisclosure` groups
 *  - Hover/focus-within message actions (`Copy`, `Insert`, `Quote`, `Retry`, `More ⋯`)
 */

import { LegendList, type LegendListRef } from '@legendapp/list/react';
import { AnimatePresence, motion } from 'motion/react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { COUNCIL_MOTION } from '../../design/motion';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronDown,
  Copy,
  FileText,
  GitCompare,
  MoreHorizontal,
  Pencil,
  Pin,
  Quote,
  RotateCw,
  Square,
  Users,
  X,
} from 'lucide-react';
import {
  BrainResearchIcon,
  ProviderBrandIcon,
  SubagentMascotBadge,
  SwissMetroSplitIcon,
  resolveSubagentCategory,
} from '../icons';
import { formatDisplayModelName } from './SubagentsPanel.logic';
import type { CompactionSummaryItem } from '../../council/longChatTypes';
import type { ChatMessage, CouncilSession, CouncilSummary } from '../../council/types';
import type { LibraryDocument } from '../../council/client';
import { generatePersonalizedBriefs } from '../../council/personalizedSuggestions';
import { sanitizeChatOutput } from '../../council/outputSanitizer';
import type { ManuscriptActionMode } from '../../council/manuscriptPatch';
import { useLegendListRef } from '../../hooks/useLegendListRef';
import { cn } from '../../lib/utils';
import { workspaceAreaProps } from '../../lib/workspaceFocus';
import { useThreadStore, type ModelSwitchDivider } from '../../stores/threadStore';
import { useUiLayoutStore } from '../../stores/uiLayoutStore';
import {
  Button,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  Spinner,
} from '../ui';
import { ChatMarkdown } from './ChatMarkdown';
import { CompactedMarker } from './CompactedMarker';
import {
  getNextSessionSuggestionSeed,
  ResearchTopicPrefsPopover,
  useUserResearchPreferences,
} from './ResearchTopicPrefsPopover';
import { ElapsedTicker } from './ElapsedTicker';
import {
  buildChatStreamItems,
  getMessageDisplayText,
  getPartialCharCount,
  isMessagePartial,
  isMessageStreaming,
} from './longChatHelpers';
import { ParentDelegationBanner } from './TimelineWorkEntryRow';
import { WorkDisclosure } from './TimelineWorkGroupRows';
import {
  shouldRenderWorkGroupRow,
  type ParentDelegationPayload,
  type TimelineWorkEntry,
  type WorkGroupFilterMode,
} from './TimelineWorkGroupRows.logic';
import { TopicPlanCard } from './TopicPlanCard';
import { resolveJumpToLatestLayout, type ComposerOverlaySide } from './jumpToLatestLayout';

export type TimelineRenderItem =
  | { readonly kind: 'parent_delegation'; readonly id: string; readonly delegation: ParentDelegationPayload }
  | { readonly kind: 'compacted_marker'; readonly id: string; readonly summary: CompactionSummaryItem }
  | {
      readonly kind: 'model_divider';
      readonly id: string;
      readonly fromModel: string;
      readonly toModel: string;
      readonly switchedAt?: string;
    }
  | {
      readonly kind: 'work_group';
      readonly id: string;
      readonly entries: ReadonlyArray<TimelineWorkEntry>;
      readonly label?: string;
      readonly startsSubagentTurn?: boolean;
      readonly turnTimestamp?: string;
    }
  | {
      readonly kind: 'message';
      readonly id: string;
      readonly message: ChatMessage;
      readonly msgIndex: number;
      readonly precededByWorkGroup?: boolean;
    };

export interface SubagentSpeakerIdentity {
  readonly title: string;
  readonly modelId?: string | null;
  readonly modelLabel?: string | null;
  readonly provider?: string | null;
  readonly role?: string | null;
  readonly wavePhase?: string | null;
}

/**
 * Pure follow-end transition helper ensuring `LegendList` never fights upward
 * user scroll or bounces back to the bottom while reading history.
 */
export function resolveFollowEndAfterScrollEvent(params: {
  currentlyFollowing: boolean;
  isAtEnd: boolean;
  userInitiated: boolean;
}): boolean {
  if (params.isAtEnd) return true;
  if (params.userInitiated) return false;
  return params.currentlyFollowing;
}

export interface MessagesTimelineProps {
  session: CouncilSession | null;
  summaries?: ReadonlyArray<CouncilSummary>;
  documents?: ReadonlyArray<LibraryDocument>;
  timelineKey?: string;
  messages: ChatMessage[];
  compactions?: CompactionSummaryItem[];
  parentDelegation?: ParentDelegationPayload | null;
  modelSwitchDividers?: ReadonlyArray<ModelSwitchDivider>;
  workEntriesByMessageId?: Readonly<Record<string, ReadonlyArray<TimelineWorkEntry>>>;
  trailingWorkEntries?: ReadonlyArray<TimelineWorkEntry>;
  workGroupFilterMode?: WorkGroupFilterMode;
  onChangeWorkGroupFilterMode?: (mode: WorkGroupFilterMode) => void;
  onOpenDiff?: (entry: TimelineWorkEntry) => void;
  onOpenResource?: (entry: TimelineWorkEntry) => void;
  onRespondToQuestion?: (
    requestId: string,
    decision: 'approved' | 'rejected' | 'answered',
    response?: string,
  ) => Promise<void> | void;
  hasMoreMessages?: boolean;
  loadingMoreMessages?: boolean;
  onLoadEarlierMessages?: () => void;
  selectedModel: string;
  isOrchestrating: boolean;
  stopping: boolean;
  copiedMsgId: string | null;
  editingMsgId: string | null;
  editDraft: string;
  actionBusyId: string | null;
  onChangeEditDraft: (value: string) => void;
  onSelectStarterPrompt: (prompt: string) => void;
  onCopyMessage: (msg: ChatMessage) => Promise<void>;
  onBeginEdit: (msg: ChatMessage) => void;
  onCancelEdit: () => void;
  onSaveEdit: (messageId: string) => Promise<void>;
  onRetry: (messageId: string) => Promise<void>;
  onStop: () => Promise<void>;
  onQuoteMessage: (msg: ChatMessage) => void;
  onPinMessage?: (msg: ChatMessage) => void;
  onJumpToSeq?: (seq: number) => void;
  onManuscriptAction: (msg: ChatMessage, msgIndex: number, mode: ManuscriptActionMode) => void;
  canInsertIntoManuscript: boolean;
  canProposeManuscriptPatch: boolean;
  onOpenReport: () => void;
  onOpenOverview?: () => void;
  onOpenSubAgentChat?: (agentName: string) => void;
  onOpenBoard: () => void;
  onCitationClick?: (citationId: string) => void;
  compact?: boolean;
  /** Optional specialist identity so subagent side-threads render authentic speaker headers. */
  subagentIdentity?: SubagentSpeakerIdentity | null;
  /** Active composer popover/slash menu position so Jump to latest shifts out of the way. */
  composerOverlaySide?: ComposerOverlaySide;
}

/**
 * Builds the flat virtualized item list interleaving optional `parent_delegation`,
 * compacted markers, mid-thread model switch dividers, work groups (always keeping
 * errors & pending questions visible even in `zen`), and chat messages.
 */
export function buildTimelineRenderItems(params: {
  messages: ReadonlyArray<ChatMessage>;
  compactions: ReadonlyArray<CompactionSummaryItem>;
  explicitDividers: ReadonlyArray<ModelSwitchDivider>;
  parentDelegation?: ParentDelegationPayload | null;
  workEntriesByMessageId?: Readonly<Record<string, ReadonlyArray<TimelineWorkEntry>>>;
  trailingWorkEntries?: ReadonlyArray<TimelineWorkEntry>;
  workGroupMode: WorkGroupFilterMode;
  councilId?: string;
}): TimelineRenderItem[] {
  const base = buildChatStreamItems(
    params.messages as ChatMessage[],
    params.compactions as CompactionSummaryItem[],
  );
  const items: TimelineRenderItem[] = [];
  const emittedDividerKeys = new Set<string>();

  if (params.parentDelegation) {
    items.push({
      kind: 'parent_delegation',
      id: params.parentDelegation.id ?? 'parent-delegation',
      delegation: params.parentDelegation,
    });
  }

  const matchingExplicit = params.councilId
    ? params.explicitDividers.filter((d) => d.councilId === params.councilId)
    : params.explicitDividers;

  const dividersAfterMessageId = new Map<string, ModelSwitchDivider[]>();
  const trailingDividers: ModelSwitchDivider[] = [];
  for (const d of matchingExplicit) {
    if (d.afterMessageId) {
      const list = dividersAfterMessageId.get(d.afterMessageId) ?? [];
      list.push(d);
      dividersAfterMessageId.set(d.afterMessageId, list);
    } else {
      trailingDividers.push(d);
    }
  }

  let prevModel: string | null = null;
  for (const entry of base) {
    if (entry.kind === 'compacted_marker') {
      items.push(entry);
      continue;
    }
    const msg = entry.message;
    const msgModel = msg.model?.trim() || null;
    if (prevModel && msgModel && msgModel !== prevModel) {
      const autoKey = `auto:${msg.id}:${prevModel}->${msgModel}`;
      if (!emittedDividerKeys.has(autoKey)) {
        emittedDividerKeys.add(autoKey);
        items.push({
          kind: 'model_divider',
          id: `mdiv-auto-${msg.id}`,
          fromModel: prevModel,
          toModel: msgModel,
          switchedAt: msg.timestamp,
        });
      }
    }
    if (msgModel) prevModel = msgModel;

    const workEntries = params.workEntriesByMessageId?.[msg.id];
    const hasRenderableWork = Boolean(
      workEntries && shouldRenderWorkGroupRow(workEntries, params.workGroupMode),
    );

    // Chronological chat order: assistant thinking, searches, and reads happen BEFORE the reply prose.
    if (msg.role === 'assistant' && hasRenderableWork && workEntries) {
      items.push({
        kind: 'work_group',
        id: `wg-${msg.id}`,
        entries: workEntries,
        startsSubagentTurn: true,
        turnTimestamp: msg.timestamp,
      });
    }

    items.push({
      kind: 'message',
      id: entry.id,
      message: msg,
      msgIndex: entry.msgIndex,
      precededByWorkGroup: msg.role === 'assistant' && hasRenderableWork,
    });

    if (msg.role !== 'assistant' && hasRenderableWork && workEntries) {
      items.push({
        kind: 'work_group',
        id: `wg-${msg.id}`,
        entries: workEntries,
      });
    }

    const explicitAfter = dividersAfterMessageId.get(msg.id);
    if (explicitAfter) {
      for (const div of explicitAfter) {
        const key = `${div.fromModel}->${div.toModel}:${div.id}`;
        if (emittedDividerKeys.has(key)) continue;
        emittedDividerKeys.add(key);
        items.push({
          kind: 'model_divider',
          id: div.id,
          fromModel: div.fromModel,
          toModel: div.toModel,
          switchedAt: div.switchedAt,
        });
        prevModel = div.toModel;
      }
    }
  }

  if (
    params.trailingWorkEntries &&
    shouldRenderWorkGroupRow(params.trailingWorkEntries, params.workGroupMode)
  ) {
    items.push({
      kind: 'work_group',
      id: 'wg-trailing',
      entries: params.trailingWorkEntries,
      startsSubagentTurn: true,
      turnTimestamp: params.trailingWorkEntries[0]?.startedAt,
    });
  }

  for (const div of trailingDividers) {
    items.push({
      kind: 'model_divider',
      id: div.id,
      fromModel: div.fromModel,
      toModel: div.toModel,
      switchedAt: div.switchedAt,
    });
  }

  return items;
}

function formatHandoffModelName(rawModel: string): string {
  const trimmed = rawModel.trim();
  if (!trimmed) return 'Model';
  const colonIdx = trimmed.indexOf(':');
  const withoutProvider = colonIdx > 0 ? trimmed.slice(colonIdx + 1) : trimmed;
  const slashIdx = withoutProvider.lastIndexOf('/');
  const leaf = slashIdx >= 0 ? withoutProvider.slice(slashIdx + 1) : withoutProvider;
  return leaf
    .replace(/:free$/i, '')
    .replace(/-preview$/i, '')
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => {
      if (/^gpt$/i.test(part)) return 'GPT';
      if (/^subq$/i.test(part)) return 'SubQ';
      if (/^o\d/i.test(part)) return part.toLowerCase();
      if (/^\d+(\.\d+)*[a-z]?$/i.test(part)) return part;
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(' ');
}

const ModelSwitchDividerRow = memo(function ModelSwitchDividerRow({
  fromModel,
  toModel,
  switchedAt,
}: {
  fromModel: string;
  toModel: string;
  switchedAt?: string;
}) {
  const fromDisplay = formatHandoffModelName(fromModel);
  const toDisplay = formatHandoffModelName(toModel);
  const timeLabel = switchedAt
    ? new Date(switchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : null;

  const [handoffExpanded, setHandoffExpanded] = useState(false);

  return (
    <div
      data-slot="model-switch-divider"
      data-timeline-row-kind="model_divider"
      data-from-model={fromModel}
      data-to-model={toModel}
      role="separator"
      aria-label={`Switched model from ${fromModel} to ${toModel}`}
      className="py-3 flex items-center gap-3 max-w-(--chat-content-max-width) mx-auto"
    >
      <span
        className="h-px flex-1 bg-gradient-to-r from-transparent via-hairline to-hairline-strong/80"
        aria-hidden="true"
      />
      <button
        type="button"
        onClick={() => setHandoffExpanded((v) => !v)}
        aria-expanded={handoffExpanded}
        data-testid="model-handoff-toggle"
        title="Click to inspect compacted context handoff details"
        className="text-left inline-flex flex-col gap-1.5 rounded-xl border border-hairline/90 hover:border-hairline-strong bg-elevated/95 px-3.5 py-2 shadow-[0_1px_3px_rgba(0,0,0,0.04)] max-w-full transition-colors cursor-pointer"
      >
        <div className="flex items-center justify-between gap-4">
          <span className="inline-flex items-center gap-1.5 text-[9.5px] font-semibold uppercase tracking-[0.08em] text-ink-faint">
            <SwissMetroSplitIcon className="size-3 text-accent shrink-0" aria-hidden="true" />
            <span>Context Handoff</span>
          </span>
          {timeLabel && (
            <span className="font-mono tabular-nums text-[10px] text-ink-faint shrink-0">
              {timeLabel}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
          <span
            title={fromModel}
            className="inline-flex items-center gap-1.5 rounded-md bg-desk/90 border border-hairline/70 px-2 py-0.5 text-ink-muted whitespace-nowrap"
          >
            <ProviderBrandIcon
              modelId={fromModel}
              className="size-3.5 shrink-0 opacity-65"
              aria-hidden="true"
            />
            <span className="line-through decoration-ink-faint/60">{fromDisplay}</span>
          </span>
          <span
            aria-hidden="true"
            className="inline-flex items-center justify-center size-5 rounded-full bg-accent-tint/85 text-accent text-[11px] font-semibold shrink-0"
          >
            →
          </span>
          <span
            title={toModel}
            className="inline-flex items-center gap-1.5 rounded-md bg-accent-tint/70 border border-accent/25 px-2 py-0.5 font-semibold text-ink whitespace-nowrap"
          >
            <ProviderBrandIcon
              modelId={toModel}
              className="size-3.5 shrink-0"
              aria-hidden="true"
            />
            <span>{toDisplay}</span>
          </span>
        </div>
        {handoffExpanded && (
          <div
            data-testid="model-handoff-details"
            className="mt-1 pt-1.5 border-t border-hairline/70 text-[11px] text-ink-muted space-y-0.5 font-mono tabular-nums"
          >
            <div>Handoff: {fromModel} → {toModel}</div>
            <div>Compacted context preserved across model switch.</div>
          </div>
        )}
      </button>
      <span
        className="h-px flex-1 bg-gradient-to-l from-transparent via-hairline to-hairline-strong/80"
        aria-hidden="true"
      />
    </div>
  );
});

function isLongUserPrompt(text: string): boolean {
  return text.length > 420 || text.split('\n').length > 7;
}

export const MessagesTimeline = memo(function MessagesTimeline({
  session,
  summaries = [],
  documents = [],
  timelineKey,
  messages,
  compactions = [],
  parentDelegation = null,
  modelSwitchDividers: propDividers,
  workEntriesByMessageId,
  trailingWorkEntries,
  workGroupFilterMode: propWorkMode,
  onOpenDiff,
  onOpenResource,
  onRespondToQuestion,
  hasMoreMessages = false,
  loadingMoreMessages = false,
  onLoadEarlierMessages,
  isOrchestrating,
  stopping,
  copiedMsgId,
  editingMsgId,
  editDraft,
  actionBusyId,
  onChangeEditDraft,
  onSelectStarterPrompt,
  onCopyMessage,
  onBeginEdit,
  onCancelEdit,
  onSaveEdit,
  onRetry,
  onStop,
  onQuoteMessage,
  onPinMessage,
  onJumpToSeq,
  onManuscriptAction,
  canInsertIntoManuscript,
  canProposeManuscriptPatch,
  onOpenReport,
  onOpenOverview,
  onOpenBoard,
  onCitationClick,
  compact = false,
  subagentIdentity = null,
  composerOverlaySide = 'none',
}: MessagesTimelineProps) {
  const storeDividers = useThreadStore((s) => s.modelSwitchDividers);
  const storeWorkMode = useUiLayoutStore((s) => s.workGroupFilterMode);

  const explicitDividers = propDividers ?? storeDividers;
  const workGroupMode = propWorkMode ?? storeWorkMode;

  const effectiveKey = timelineKey ?? session?.id ?? 'draft';
  const listRef = useRef<LegendListRef | null>(null);
  const isFollowingEndRef = useRef(true);
  const [isFollowingEnd, setIsFollowingEnd] = useState(true);
  const { preferences: topicPrefs, updatePreferences: updateTopicPrefs } =
    useUserResearchPreferences();
  const [suggestionSeed, setSuggestionSeed] = useState<number>(() =>
    getNextSessionSuggestionSeed(),
  );
  const personalizedBriefs = useMemo(
    () =>
      generatePersonalizedBriefs({
        preferences: topicPrefs,
        summaries,
        documents,
        seed: suggestionSeed,
        count: 3,
      }),
    [topicPrefs, summaries, documents, suggestionSeed],
  );

  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [expandedUserMsgIds, setExpandedUserMsgIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    isFollowingEndRef.current = true;
    setIsFollowingEnd(true);
    setShowScrollToBottom(false);
  }, [effectiveKey]);

  const attachListRef = useLegendListRef(listRef, () => {
    const state = listRef.current?.getState();
    if (!state) return;
    const nextFollow = resolveFollowEndAfterScrollEvent({
      currentlyFollowing: isFollowingEndRef.current,
      isAtEnd: state.isAtEnd,
      userInitiated: false,
    });
    if (nextFollow !== isFollowingEndRef.current) {
      isFollowingEndRef.current = nextFollow;
      setIsFollowingEnd(nextFollow);
    }
    setShowScrollToBottom(!state.isAtEnd);
  });

  const handleUserScroll = useCallback(() => {
    const state = listRef.current?.getState();
    const isAtEnd = state ? state.isAtEnd : false;
    const nextFollow = resolveFollowEndAfterScrollEvent({
      currentlyFollowing: isFollowingEndRef.current,
      isAtEnd,
      userInitiated: true,
    });
    if (nextFollow !== isFollowingEndRef.current) {
      isFollowingEndRef.current = nextFollow;
      setIsFollowingEnd(nextFollow);
    }
    setShowScrollToBottom(!isAtEnd);
  }, []);

  const timelineItems = useMemo(
    () =>
      buildTimelineRenderItems({
        messages,
        compactions,
        explicitDividers,
        parentDelegation,
        workEntriesByMessageId,
        trailingWorkEntries,
        workGroupMode,
        councilId: compact ? undefined : session?.id,
      }),
    [
      messages,
      compactions,
      explicitDividers,
      parentDelegation,
      workEntriesByMessageId,
      trailingWorkEntries,
      workGroupMode,
      compact,
      session?.id,
    ],
  );

  const scrollToBottom = useCallback(() => {
    isFollowingEndRef.current = true;
    setIsFollowingEnd(true);
    listRef.current?.scrollToEnd({ animated: true });
    setShowScrollToBottom(false);
  }, []);

  const rowPad = compact ? 'px-3' : 'px-5';
  const openSubagentsPanel = onOpenOverview ?? onOpenBoard;
  const sessionId = session?.id ?? '';
  const hasSession = Boolean(session);
  const memberCount = session?.members.length ?? 0;

  const renderItem = useCallback(
    ({ item }: { item: TimelineRenderItem }) => {
      if (item.kind === 'parent_delegation') {
        return (
          <div
            data-timeline-row-kind="parent_delegation"
            className={`max-w-(--chat-content-max-width) mx-auto ${rowPad} pt-2 pb-4`}
          >
            <ParentDelegationBanner delegation={item.delegation} />
          </div>
        );
      }

      if (item.kind === 'compacted_marker') {
        return (
          <div
            data-timeline-row-kind="compacted"
            className={`max-w-(--chat-content-max-width) mx-auto ${rowPad} pb-3.5`}
          >
            <CompactedMarker
              councilId={sessionId}
              summary={item.summary}
              onJumpToSeq={onJumpToSeq}
            />
          </div>
        );
      }

      if (item.kind === 'model_divider') {
        return (
          <div className={`${rowPad} pb-3`}>
            <ModelSwitchDividerRow
              fromModel={item.fromModel}
              toModel={item.toModel}
              switchedAt={item.switchedAt}
            />
          </div>
        );
      }

      if (item.kind === 'work_group') {
        const workTime = item.turnTimestamp
          ? new Date(item.turnTimestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
          : null;
        return (
          <div
            data-timeline-row-kind="work"
            className={`max-w-(--chat-content-max-width) mx-auto ${rowPad} pb-2.5 space-y-2`}
          >
            {subagentIdentity && item.startsSubagentTurn && (
              <div className="flex items-center gap-2 pt-1">
                <SubagentMascotBadge
                  category={resolveSubagentCategory(
                    subagentIdentity.role,
                    subagentIdentity.wavePhase,
                    subagentIdentity.title,
                  )}
                  size="sm"
                />
                <span className="text-[12.5px] font-semibold text-ink truncate">
                  {subagentIdentity.title}
                </span>
                {(subagentIdentity.modelLabel || subagentIdentity.modelId) && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-ink-muted shrink-0">
                    <ProviderBrandIcon
                      provider={subagentIdentity.provider}
                      modelId={subagentIdentity.modelId}
                      className="size-3 opacity-80"
                      aria-hidden="true"
                    />
                    <span>
                      {formatDisplayModelName(
                        subagentIdentity.modelId,
                        subagentIdentity.modelLabel,
                      )}
                    </span>
                  </span>
                )}
                {workTime && (
                  <span className="font-mono tabular-nums text-[10px] text-ink-faint ml-auto shrink-0">
                    {workTime}
                  </span>
                )}
              </div>
            )}
            <WorkDisclosure
              groupId={item.id}
              entries={item.entries}
              mode={workGroupMode}
              onOpenDiff={onOpenDiff}
              onOpenResource={onOpenResource}
              onRespondToQuestion={onRespondToQuestion}
            />
          </div>
        );
      }

      const msg = item.message;
      const isMsgRunning = isMessageStreaming(msg);
      const isPartial = isMessagePartial(msg);
      const isCopiedThis = copiedMsgId === msg.id;
      const isEditingThis = editingMsgId === msg.id;
      const isBusyThis = actionBusyId === msg.id;
      const displayText = getMessageDisplayText(msg);
      const partialChars = isPartial ? getPartialCharCount(msg) : 0;

      if (msg.role === 'user') {
        const foldable = !isEditingThis && isLongUserPrompt(msg.text);
        const isFoldExpanded = Boolean(expandedUserMsgIds[msg.id]);

        return (
          <div
            data-timeline-row-kind="message"
            data-message-role="user"
            data-message-id={msg.id}
            className={`group max-w-(--chat-content-max-width) mx-auto ${rowPad} pb-4`}
          >
            <div className="flex flex-col items-end gap-1">
              <div
                data-user-message-bubble=""
                className="max-w-[80%] rounded-2xl bg-message border border-hairline/70 px-3.5 py-2.5 space-y-1.5"
              >
                {isEditingThis ? (
                  <div className="space-y-2 min-w-[260px]">
                    <label htmlFor={`edit-msg-${msg.id}`} className="sr-only">
                      Edit message
                    </label>
                    <textarea
                      id={`edit-msg-${msg.id}`}
                      rows={3}
                      value={editDraft}
                      onChange={(e) => onChangeEditDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                          e.preventDefault();
                          void onSaveEdit(msg.id);
                        } else if (e.key === 'Escape') {
                          onCancelEdit();
                        }
                      }}
                      autoFocus
                      className="w-full resize-y rounded-lg border border-hairline-strong bg-surface px-3 py-2 text-[13px] text-ink leading-relaxed focus:outline-none focus:ring-2 focus:ring-inset focus:ring-accent"
                    />
                    <div className="flex items-center justify-end gap-1.5">
                      <Button type="button" variant="ghost" size="xs" onClick={onCancelEdit}>
                        <X className="size-3" aria-hidden="true" />
                        <span>Cancel</span>
                      </Button>
                      <Button
                        type="button"
                        variant="primary"
                        size="xs"
                        disabled={isBusyThis}
                        onClick={() => void onSaveEdit(msg.id)}
                      >
                        <ArrowUp className="size-3" aria-hidden="true" />
                        <span>Save &amp; Resend</span>
                      </Button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div
                      className={cn(
                        'relative',
                        foldable && !isFoldExpanded && 'max-h-44 overflow-hidden',
                      )}
                    >
                      <p className="text-[13.5px] text-ink leading-[1.6] whitespace-pre-wrap break-words">
                        {msg.text}
                      </p>
                      {foldable && !isFoldExpanded && (
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-message to-transparent"
                        />
                      )}
                    </div>
                    {foldable && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="micro"
                        onClick={() =>
                          setExpandedUserMsgIds((prev) => ({
                            ...prev,
                            [msg.id]: !prev[msg.id],
                          }))
                        }
                        className="text-ink-muted hover:text-ink -ml-1.5"
                      >
                        <ChevronDown
                          className={cn(
                            'size-3 transition-transform duration-150',
                            isFoldExpanded && 'rotate-180',
                          )}
                          aria-hidden="true"
                        />
                        <span>{isFoldExpanded ? 'Show less' : 'Show full prompt'}</span>
                      </Button>
                    )}
                  </>
                )}
              </div>

              {!compact && !isEditingThis && (
                <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150">
                  <Button
                    type="button"
                    variant="ghost"
                    size="micro"
                    onClick={() => void onCopyMessage(msg)}
                    aria-label="Copy message"
                  >
                    {isCopiedThis ? (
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
                  <Button
                    type="button"
                    variant="ghost"
                    size="micro"
                    onClick={() => onBeginEdit(msg)}
                    aria-label="Edit and resend message"
                  >
                    <Pencil className="size-3" aria-hidden="true" />
                    <span>Edit</span>
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="micro"
                    disabled={isBusyThis}
                    onClick={() => void onRetry(msg.id)}
                    aria-label="Retry message"
                  >
                    {isBusyThis ? (
                      <Spinner size="xs" />
                    ) : (
                      <RotateCw className="size-3" aria-hidden="true" />
                    )}
                    <span>Retry</span>
                  </Button>
                  {onPinMessage && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="micro"
                      onClick={() => onPinMessage(msg)}
                      aria-label="Pin message to notes"
                      data-testid={`chat-pin-msg-${msg.id}`}
                    >
                      <Pin className="size-3" aria-hidden="true" />
                      <span>Pin</span>
                    </Button>
                  )}
                </div>
              )}
            </div>
          </div>
        );
      }

      const cleanedAssistant = sanitizeChatOutput(displayText);
      const isLastMessage = item.msgIndex === messages.length - 1;
      const hasSecondaryActions =
        (canProposeManuscriptPatch && !isMsgRunning && displayText.trim().length > 0) ||
        (!compact && Boolean(onPinMessage)) ||
        (!compact && hasSession) ||
        (!compact && memberCount > 0);

      const assistantTime = msg.timestamp
        ? new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : null;

      return (
        <div
          data-timeline-row-kind="message"
          data-message-role="assistant"
          data-message-id={msg.id}
          className={`group max-w-(--chat-content-max-width) mx-auto ${rowPad} pb-5 space-y-2`}
        >
          {subagentIdentity && !item.precededByWorkGroup && (
            <div className="flex items-center gap-2 pt-1">
              <SubagentMascotBadge
                category={resolveSubagentCategory(
                  subagentIdentity.role,
                  subagentIdentity.wavePhase,
                  subagentIdentity.title,
                )}
                size="sm"
              />
              <span className="text-[12.5px] font-semibold text-ink truncate">
                {subagentIdentity.title}
              </span>
              {(msg.model || subagentIdentity.modelLabel || subagentIdentity.modelId) && (
                <span className="inline-flex items-center gap-1 text-[11px] text-ink-muted shrink-0">
                  <ProviderBrandIcon
                    provider={subagentIdentity.provider}
                    modelId={subagentIdentity.modelId || msg.model}
                    className="size-3 opacity-80"
                    aria-hidden="true"
                  />
                  <span>
                    {formatDisplayModelName(
                      subagentIdentity.modelId,
                      msg.model || subagentIdentity.modelLabel,
                    )}
                  </span>
                </span>
              )}
              {assistantTime && (
                <span className="font-mono tabular-nums text-[10px] text-ink-faint ml-auto shrink-0">
                  {assistantTime}
                </span>
              )}
            </div>
          )}

          {isMsgRunning && (
            <div className="flex items-center gap-2 text-[11px] text-ink-muted">
              <Spinner size="xs" className="text-accent" />
              <span className="font-medium text-ink-secondary">
                {compact ? 'Writing response…' : 'Researching…'}
              </span>
              <ElapsedTicker startTime={msg.timestamp} className="font-mono tabular-nums" />
            </div>
          )}

          {(msg.topicPlan || msg.thinkingSummary) && <TopicPlanCard msg={msg} />}

          {cleanedAssistant.trim().length > 0 ? (
            <ChatMarkdown
              text={cleanedAssistant}
              cacheResult={!isMsgRunning}
              onCitationClick={onCitationClick}
              className={
                msg.stage === 'error'
                  ? 'text-signal-error'
                  : msg.stage === 'stopped'
                    ? 'text-ink-muted'
                    : 'text-ink'
              }
            />
          ) : isMsgRunning ? (
            <div className="flex items-center gap-2 text-[12.5px] text-ink-muted">
              <span>{compact ? 'Generating response…' : 'Investigating & synthesizing evidence…'}</span>
            </div>
          ) : null}

          {isPartial && (
            <div className="text-[11px] text-signal-warn font-mono tabular-nums">
              Partial response ({partialChars.toLocaleString()} chars captured)
            </div>
          )}

          <div
            className={cn(
              'pt-0.5 flex flex-wrap items-center gap-0.5 -ml-1.5 transition-opacity duration-150',
              isMsgRunning || isLastMessage
                ? 'opacity-100'
                : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100',
            )}
          >
            <Button
              type="button"
              variant="ghost"
              size="micro"
              onClick={() => void onCopyMessage(msg)}
              aria-label="Copy response"
            >
              {isCopiedThis ? (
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

            {canInsertIntoManuscript && !isMsgRunning && displayText.trim().length > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="micro"
                onClick={() => onManuscriptAction(msg, item.msgIndex, 'insert')}
              >
                <FileText className="size-3" aria-hidden="true" />
                <span>Insert</span>
              </Button>
            )}

            {!isMsgRunning && displayText.trim().length > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="micro"
                onClick={() => onQuoteMessage(msg)}
                aria-label="Quote and follow up"
                data-testid={`chat-quote-msg-${msg.id}`}
              >
                <Quote className="size-3" aria-hidden="true" />
                <span>Quote</span>
              </Button>
            )}

            {isMsgRunning ? (
              <Button
                type="button"
                variant="ghost"
                size="micro"
                disabled={stopping}
                onClick={() => void onStop()}
                aria-label="Stop generation"
                className="text-signal-error hover:text-signal-error"
              >
                <Square className="size-3 fill-current" aria-hidden="true" />
                <span>{stopping ? 'Stopping…' : 'Stop'}</span>
              </Button>
            ) : !compact ? (
              <Button
                type="button"
                variant="ghost"
                size="micro"
                disabled={isBusyThis}
                onClick={() => void onRetry(msg.id)}
                aria-label="Retry response"
              >
                {isBusyThis ? (
                  <Spinner size="xs" />
                ) : (
                  <RotateCw className="size-3" aria-hidden="true" />
                )}
                <span>Retry</span>
              </Button>
            ) : null}

            {hasSecondaryActions && (
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-micro"
                      aria-label="More message actions"
                      title="More actions"
                    />
                  }
                >
                  <MoreHorizontal className="size-3.5" aria-hidden="true" />
                </MenuTrigger>
                <MenuPopup align="start" sideOffset={4} className="w-48">
                  {canProposeManuscriptPatch && !isMsgRunning && displayText.trim().length > 0 && (
                    <MenuItem onClick={() => onManuscriptAction(msg, item.msgIndex, 'patch')}>
                      <GitCompare className="size-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                      <span>Propose patch</span>
                    </MenuItem>
                  )}
                  {!compact && onPinMessage && (
                    <MenuItem onClick={() => onPinMessage(msg)}>
                      <Pin className="size-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                      <span>Pin to notes</span>
                    </MenuItem>
                  )}
                  {!compact && hasSession && (
                    <>
                      <MenuSeparator />
                      <MenuItem onClick={onOpenReport}>
                        <ArrowUpRight className="size-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                        <span>Open Report</span>
                      </MenuItem>
                    </>
                  )}
                  {!compact && memberCount > 0 && (
                    <MenuItem onClick={openSubagentsPanel}>
                      <Users className="size-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                      <span>View Subagents ({memberCount})</span>
                    </MenuItem>
                  )}
                </MenuPopup>
              </Menu>
            )}
          </div>
        </div>
      );
    },
    [
      rowPad,
      compact,
      subagentIdentity,
      sessionId,
      hasSession,
      memberCount,
      messages.length,
      workGroupMode,
      expandedUserMsgIds,
      onOpenDiff,
      onOpenResource,
      onRespondToQuestion,
      copiedMsgId,
      editingMsgId,
      editDraft,
      actionBusyId,
      stopping,
      canInsertIntoManuscript,
      canProposeManuscriptPatch,
      onJumpToSeq,
      onChangeEditDraft,
      onSaveEdit,
      onCancelEdit,
      onCopyMessage,
      onBeginEdit,
      onRetry,
      onPinMessage,
      onManuscriptAction,
      onQuoteMessage,
      onOpenReport,
      openSubagentsPanel,
      onStop,
      onCitationClick,
    ],
  );

  return (
    <div
      {...(!compact ? workspaceAreaProps('conversation', 3, 'Conversation timeline') : {})}
      className="flex-1 min-h-0 flex flex-col relative z-10 focus:outline-none bg-surface"
    >
      {timelineItems.length === 0 ? (
        <div
          data-testid="chat-message-list"
          style={{ overflowAnchor: 'none' }}
          className="messages-timeline-scroll flex-1 min-h-0 overflow-y-auto px-5 py-6"
        >
          {compact ? (
            <div className="h-full flex flex-col items-center justify-center text-center text-[12.5px] text-ink-muted py-10">
              No messages yet. Send an instruction below to steer this subagent.
            </div>
          ) : (
            <div className="h-full flex flex-col justify-center max-w-xl mx-auto py-4 space-y-6">
              <div className="space-y-2">
                <h1 className="font-editorial text-[26px] sm:text-[30px] font-medium tracking-[-0.025em] text-ink leading-[1.15]">
                  What should we investigate?
                </h1>
                <p className="text-[13px] text-ink-secondary leading-[1.6]">
                  Describe a question, attach PDFs from your library, or use{' '}
                  <code className="font-mono text-[11.5px] bg-recessed px-1 rounded">@model</code> /{' '}
                  <code className="font-mono text-[11.5px] bg-recessed px-1 rounded">@source</code>{' '}
                  to route tasks directly.
                </p>
              </div>

              <div className="space-y-1.5" data-testid="personalized-briefs-section">
                <div className="flex items-center justify-between gap-2 pb-1">
                  <div className="text-xs font-medium text-muted-foreground">
                    {topicPrefs.topics.length > 0
                      ? 'Tailored for your topics'
                      : summaries.length > 0 || documents.length > 0
                        ? 'Suggested from your workspace'
                        : 'Suggested research briefs'}
                  </div>
                  <div className="flex items-center gap-1">
                    <ResearchTopicPrefsPopover
                      preferences={topicPrefs}
                      onUpdatePreferences={updateTopicPrefs}
                      testIdPrefix="chat-topic-prefs"
                      align="right"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="micro"
                      onClick={() => setSuggestionSeed((s) => s + 1)}
                      aria-label="Refresh suggested research briefs"
                      data-testid="refresh-briefs-btn"
                      className="text-muted-foreground hover:text-foreground gap-1"
                    >
                      <RotateCw className="size-3" aria-hidden="true" />
                      <span>Refresh</span>
                    </Button>
                  </div>
                </div>
                <div className="divide-y divide-hairline border-y border-hairline">
                  {personalizedBriefs.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      data-testid="personalized-brief-item"
                      onClick={() => onSelectStarterPrompt(item.prompt)}
                      className="w-full text-left py-3 px-2 -mx-2 rounded-lg hover:bg-desk transition-colors group flex items-start gap-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
                    >
                      <span className="font-mono text-[11px] tabular-nums text-ink-faint pt-0.5 shrink-0">
                        {item.index}
                      </span>
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-[13px] font-medium text-ink truncate">
                              {item.label}
                            </span>
                            <span className="text-[11px] text-ink-faint shrink-0 hidden sm:inline">
                              · {item.reason}
                            </span>
                          </div>
                          <ArrowUpRight
                            className="size-3.5 text-ink-faint group-hover:text-ink transition-colors shrink-0"
                            aria-hidden="true"
                          />
                        </div>
                        <p className="text-[12px] text-ink-secondary line-clamp-1 leading-relaxed">
                          {item.prompt}
                        </p>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      ) : (
        <LegendList<TimelineRenderItem>
          ref={attachListRef}
          dataKey={effectiveKey}
          data={timelineItems}
          renderItem={renderItem}
          keyExtractor={(item) => item.id}
          getItemType={(item) => item.kind}
          estimatedItemSize={compact ? 96 : 140}
          recycleItems={false}
          maintainScrollAtEnd={
            isFollowingEnd ? { animated: false, on: { dataAppend: true, itemLayout: true } } : false
          }
          maintainVisibleContentPosition={
            isFollowingEnd
              ? { data: false, size: false }
              : { data: true, size: true, anchor: 'start' }
          }
          onUserScroll={handleUserScroll}
          drawDistance={320}
          data-testid="chat-message-list"
          style={{ overflowAnchor: 'none' }}
          className="messages-timeline-scroll flex-1 min-h-0"
          contentContainerStyle={{ paddingTop: compact ? 12 : 16, paddingBottom: 24 }}
          ListHeaderComponent={
            hasMoreMessages && onLoadEarlierMessages ? (
              <div className="pb-4 flex justify-center">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={loadingMoreMessages}
                  onClick={onLoadEarlierMessages}
                  data-testid="load-earlier-messages-btn"
                  className="rounded-full"
                >
                  {loadingMoreMessages && <Spinner size="xs" className="text-accent" />}
                  <span>
                    {loadingMoreMessages ? 'Loading earlier messages…' : 'Load earlier messages'}
                  </span>
                </Button>
              </div>
            ) : null
          }
        />
      )}

      <AnimatePresence>
        {showScrollToBottom && timelineItems.length > 0 && (() => {
          const jumpLayout = resolveJumpToLatestLayout({
            overlaySide: composerOverlaySide,
            compactPane: compact,
          });
          const isIconOnly = jumpLayout.mode === 'icon';
          return (
            <motion.div
              key="jump-to-latest-floating"
              initial={{ opacity: 0, y: 10, scale: 0.94 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.94 }}
              transition={COUNCIL_MOTION.springSnappy}
              className={cn('absolute z-20', jumpLayout.positionClass)}
            >
              <Button
                type="button"
                variant="outline"
                size={isIconOnly ? 'icon-sm' : 'xs'}
                onClick={scrollToBottom}
                aria-label="Jump to latest message"
                title="Jump to latest"
                data-testid="chat-scroll-to-bottom-btn"
                data-jump-mode={jumpLayout.mode}
                data-jump-align={jumpLayout.align}
                className={cn(
                  'w-auto rounded-full surface-glass-strong transition-transform duration-150 hover:-translate-y-0.5 active:translate-y-0',
                  isIconOnly
                    ? 'size-8 p-0 text-ink'
                    : 'h-7 px-3 gap-1.5 text-[11px] font-medium text-ink',
                )}
              >
                {isOrchestrating && (
                  <span
                    aria-hidden="true"
                    className="size-1.5 rounded-full bg-accent shrink-0 motion-safe:animate-pulse"
                  />
                )}
                {!isIconOnly && <span>Latest</span>}
                <ArrowDown className="size-3.5 shrink-0" aria-hidden="true" />
              </Button>
            </motion.div>
          );
        })()}
      </AnimatePresence>
    </div>
  );
});
