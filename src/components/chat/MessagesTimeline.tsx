/**
 * MessagesTimeline: `@legendapp/list` (`LegendList`) virtualized conversation timeline.
 * Renders:
 *  - Optional `parent_delegation` seed banner at the top of subagent chats
 *  - User and Assistant messages via the LRU-cached HAST `ChatMarkdown` renderer (GFM + KaTeX + citation links)
 *  - Mid-thread model-switch dividers whenever the active model changes mid-conversation
 *  - Calm collapsible `WorkDisclosure` groups (`Show all | Hide successful | Hide all | Zen`),
 *    always keeping errors and pending questions visible
 *  - Scroll-stability guarantees: `overflow-anchor: none`, `dataKey` per thread, and
 *    user-scroll-aware `maintainScrollAtEnd` that NEVER fights upward scrolling.
 */

import { LegendList, type LegendListRef } from '@legendapp/list/react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Check,
  Copy,
  FileText,
  GitCompare,
  Loader2,
  Pencil,
  Pin,
  Quote,
  RotateCw,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import type { CompactionSummaryItem } from '../../council/longChatTypes';
import type { ChatMessage, CouncilSession } from '../../council/types';
import { RESEARCH_MODE_PROFILES } from '../../council/researchMode';
import { formatEffortLabel } from '../../council/reasoningSupport';
import { sanitizeChatOutput } from '../../council/outputSanitizer';
import type { ManuscriptActionMode } from '../../council/manuscriptPatch';
import { COUNCIL_MOTION } from '../../design/motion';
import { useLegendListRef } from '../../hooks/useLegendListRef';
import { workspaceAreaProps } from '../../lib/workspaceFocus';
import { useThreadStore, type ModelSwitchDivider } from '../../stores/threadStore';
import { useUiLayoutStore } from '../../stores/uiLayoutStore';
import { ChatMarkdown } from './ChatMarkdown';
import { STARTER_PROMPTS } from './chatHelpers';
import { CompactedMarker } from './CompactedMarker';
import { ElapsedTicker } from './ElapsedTicker';
import {
  buildChatStreamItems,
  getMessageDisplayText,
  getPartialCharCount,
  isMessagePartial,
  isMessageStreaming,
} from './longChatHelpers';
import { ParentDelegationBanner } from './TimelineWorkEntryRow';
import { WorkDisclosure, WorkGroupFilterBar } from './TimelineWorkGroupRows';
import {
  shouldRenderWorkGroupRow,
  type ParentDelegationPayload,
  type TimelineWorkEntry,
  type WorkGroupFilterMode,
} from './TimelineWorkGroupRows.logic';
import { TopicPlanCard } from './TopicPlanCard';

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
    }
  | {
      readonly kind: 'message';
      readonly id: string;
      readonly message: ChatMessage;
      readonly msgIndex: number;
    };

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
  const base = buildChatStreamItems(params.messages as ChatMessage[], params.compactions as CompactionSummaryItem[]);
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

    items.push({
      kind: 'message',
      id: entry.id,
      message: msg,
      msgIndex: entry.msgIndex,
    });

    const workEntries = params.workEntriesByMessageId?.[msg.id];
    if (workEntries && shouldRenderWorkGroupRow(workEntries, params.workGroupMode)) {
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

const ModelSwitchDividerRow = memo(function ModelSwitchDividerRow({
  fromModel,
  toModel,
  switchedAt,
}: {
  fromModel: string;
  toModel: string;
  switchedAt?: string;
}) {
  return (
    <div
      data-slot="model-switch-divider"
      data-timeline-row-kind="model_divider"
      data-from-model={fromModel}
      data-to-model={toModel}
      role="separator"
      aria-label={`Switched model from ${fromModel} to ${toModel}`}
      className="py-2 flex items-center gap-3 text-[11px] text-ink-muted max-w-3xl mx-auto"
    >
      <span className="h-px flex-1 bg-hairline" aria-hidden="true" />
      <span className="inline-flex items-center gap-1.5 rounded-full border border-accent/30 bg-accent-tint/70 px-2.5 py-0.5 font-mono text-[10.5px] text-accent">
        <Sparkles className="size-3 shrink-0" aria-hidden="true" />
        <span className="text-ink-muted line-through decoration-ink-faint/60">{fromModel}</span>
        <span aria-hidden="true">→</span>
        <span className="font-semibold text-accent">{toModel}</span>
        {switchedAt && (
          <span className="text-ink-faint pl-1 hidden sm:inline">
            {new Date(switchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </span>
        )}
      </span>
      <span className="h-px flex-1 bg-hairline" aria-hidden="true" />
    </div>
  );
});

export const MessagesTimeline = memo(function MessagesTimeline({
  session,
  timelineKey,
  messages,
  compactions = [],
  parentDelegation = null,
  modelSwitchDividers: propDividers,
  workEntriesByMessageId,
  trailingWorkEntries,
  workGroupFilterMode: propWorkMode,
  onChangeWorkGroupFilterMode,
  onOpenDiff,
  onOpenResource,
  onRespondToQuestion,
  hasMoreMessages = false,
  loadingMoreMessages = false,
  onLoadEarlierMessages,
  selectedModel,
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
  onOpenSubAgentChat,
  onOpenBoard,
  onCitationClick,
  compact = false,
}: MessagesTimelineProps) {
  const storeDividers = useThreadStore((s) => s.modelSwitchDividers);
  const storeWorkMode = useUiLayoutStore((s) => s.workGroupFilterMode);
  const setStoreWorkMode = useUiLayoutStore((s) => s.setWorkGroupFilterMode);

  const explicitDividers = propDividers ?? storeDividers;
  const workGroupMode = propWorkMode ?? storeWorkMode;
  const handleWorkModeChange = onChangeWorkGroupFilterMode ?? setStoreWorkMode;

  const effectiveKey = timelineKey ?? session?.id ?? 'draft';
  const listRef = useRef<LegendListRef | null>(null);
  const isFollowingEndRef = useRef(true);
  const [isFollowingEnd, setIsFollowingEnd] = useState(true);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);

  // Reset follow state only when switching threads/subagents.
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

  const hasAnyWorkEntries = useMemo(
    () =>
      Boolean(
        (trailingWorkEntries && trailingWorkEntries.length > 0) ||
          (workEntriesByMessageId &&
            Object.values(workEntriesByMessageId).some((arr) => arr.length > 0)),
      ),
    [workEntriesByMessageId, trailingWorkEntries],
  );

  const scrollToBottom = useCallback(() => {
    isFollowingEndRef.current = true;
    setIsFollowingEnd(true);
    listRef.current?.scrollToEnd({ animated: true });
    setShowScrollToBottom(false);
  }, []);

  const rowPad = compact ? 'px-3' : 'px-5';

  const renderItem = useCallback(
    ({ item }: { item: TimelineRenderItem }) => {
      if (item.kind === 'parent_delegation') {
        return (
          <div data-timeline-row-kind="parent_delegation" className={`max-w-3xl mx-auto ${rowPad} pb-3.5`}>
            <ParentDelegationBanner delegation={item.delegation} />
          </div>
        );
      }

      if (item.kind === 'compacted_marker') {
        return (
          <div data-timeline-row-kind="compacted" className={`max-w-3xl mx-auto ${rowPad} pb-4`}>
            <CompactedMarker
              councilId={session?.id ?? ''}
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
        return (
          <div data-timeline-row-kind="work" className={`max-w-3xl mx-auto ${rowPad} pb-2.5`}>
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
        return (
          <div
            data-timeline-row-kind="message"
            data-message-role="user"
            data-message-id={msg.id}
            className={`max-w-3xl mx-auto ${rowPad} pb-4`}
          >
            <div
              data-user-message-bubble=""
              className="ml-auto max-w-[88%] rounded-2xl bg-desk border border-hairline px-3.5 py-2.5 space-y-1.5 shadow-[0_1px_2px_var(--c-shadow-sm)]"
            >
              <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-ink">You</span>
                  {typeof msg.seq === 'number' && (
                    <span className="font-mono tabular-nums text-[10px] text-ink-faint">
                      #{msg.seq}
                    </span>
                  )}
                </div>
                <span className="font-mono tabular-nums truncate">
                  {msg.researchMode ? `${RESEARCH_MODE_PROFILES[msg.researchMode]?.label ?? msg.researchMode} · ` : ''}
                  {msg.model ?? selectedModel}
                  {msg.thinkingLevel ? ` · ${formatEffortLabel(msg.thinkingLevel)}` : ''}
                </span>
              </div>

              {isEditingThis ? (
                <div className="space-y-2.5 pt-0.5">
                  <label htmlFor={`edit-msg-${msg.id}`} className="sr-only">
                    Edit message
                  </label>
                  <textarea
                    id={`edit-msg-${msg.id}`}
                    rows={3}
                    value={editDraft}
                    onChange={(e) => onChangeEditDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                        e.preventDefault();
                        void onSaveEdit(msg.id);
                      } else if (e.key === 'Escape') {
                        onCancelEdit();
                      }
                    }}
                    autoFocus
                    className="w-full resize-y rounded-xl border border-hairline-strong bg-paper px-3 py-2 text-[13px] text-ink leading-relaxed focus:outline-none focus:border-ink"
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={onCancelEdit}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11.5px] font-medium text-ink-secondary hover:text-ink hover:bg-recessed rounded-lg transition-colors"
                    >
                      <X className="w-3 h-3" aria-hidden="true" />
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={isBusyThis}
                      onClick={() => void onSaveEdit(msg.id)}
                      className="btn-ink inline-flex items-center gap-1 px-3 py-1.5 text-[11.5px] font-medium rounded-lg disabled:opacity-50"
                    >
                      <ArrowUp className="w-3 h-3" aria-hidden="true" />
                      Save &amp; Resend
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <p className="text-[13px] text-ink leading-[1.6] whitespace-pre-wrap break-words">
                    {msg.text}
                  </p>
                  {!compact && (
                    <div className="pt-0.5 flex flex-wrap items-center gap-3 text-[11.5px] text-ink-muted">
                      <button
                        type="button"
                        onClick={() => void onCopyMessage(msg)}
                        aria-label="Copy message"
                        className="inline-flex items-center gap-1 hover:text-ink transition-colors"
                      >
                        {isCopiedThis ? (
                          <>
                            <Check className="w-3 h-3 text-signal-done" aria-hidden="true" />
                            <span className="text-signal-done font-medium">Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" aria-hidden="true" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => onBeginEdit(msg)}
                        aria-label="Edit and resend message"
                        className="inline-flex items-center gap-1 hover:text-ink transition-colors"
                      >
                        <Pencil className="w-3 h-3" aria-hidden="true" />
                        <span>Edit</span>
                      </button>
                      <button
                        type="button"
                        disabled={isBusyThis}
                        onClick={() => void onRetry(msg.id)}
                        aria-label="Retry message"
                        className="inline-flex items-center gap-1 hover:text-ink transition-colors disabled:opacity-50"
                      >
                        <RotateCw className={`w-3 h-3 ${isBusyThis ? 'animate-spin' : ''}`} aria-hidden="true" />
                        <span>Retry</span>
                      </button>
                      {onPinMessage && (
                        <button
                          type="button"
                          onClick={() => onPinMessage(msg)}
                          aria-label="Pin message to memory"
                          data-testid={`chat-pin-msg-${msg.id}`}
                          className="inline-flex items-center gap-1 hover:text-accent transition-colors"
                        >
                          <Pin className="w-3 h-3" aria-hidden="true" />
                          <span>Pin</span>
                        </button>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        );
      }

      const cleanedAssistant = sanitizeChatOutput(displayText);
      const isLastMessage = item.msgIndex === messages.length - 1;

      return (
        <div
          data-timeline-row-kind="message"
          data-message-role="assistant"
          data-message-id={msg.id}
          className={`max-w-3xl mx-auto ${rowPad} pb-4 space-y-2`}
        >
          <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-ink">
                {compact ? 'Subagent' : 'Council Chair'}
              </span>
              {typeof msg.seq === 'number' && (
                <span className="font-mono tabular-nums text-[10px] text-ink-faint">#{msg.seq}</span>
              )}
              {isMsgRunning && <ElapsedTicker startTime={msg.timestamp} />}
            </div>
            <span className="font-mono tabular-nums truncate">
              {msg.researchMode ? `${RESEARCH_MODE_PROFILES[msg.researchMode]?.label ?? msg.researchMode} · ` : ''}
              {msg.model ?? selectedModel}
              {msg.thinkingLevel ? ` · ${formatEffortLabel(msg.thinkingLevel)}` : ''}
            </span>
          </div>

          {(msg.topicPlan || msg.thinkingSummary) && <TopicPlanCard msg={msg} />}

          {cleanedAssistant.trim().length > 0 ? (
            <ChatMarkdown
              text={cleanedAssistant}
              onCitationClick={onCitationClick}
              className={
                msg.stage === 'error'
                  ? 'text-signal-error'
                  : msg.stage === 'stopped'
                    ? 'text-ink-muted'
                    : 'text-ink-secondary'
              }
            />
          ) : isMsgRunning ? (
            <div className="flex items-center gap-2 text-[12.5px] text-ink-muted">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-accent" aria-hidden="true" />
              <span>{compact ? 'Working…' : 'Investigating & synthesizing evidence…'}</span>
            </div>
          ) : null}

          {isPartial && (
            <div className="text-[11px] text-signal-warn font-mono">
              Partial response ({partialChars.toLocaleString()} chars captured)
            </div>
          )}

          <div className="pt-0.5 flex flex-wrap items-center gap-3 text-[11.5px] text-ink-muted">
            <button
              type="button"
              onClick={() => void onCopyMessage(msg)}
              aria-label="Copy response"
              className="inline-flex items-center gap-1 hover:text-ink transition-colors"
            >
              {isCopiedThis ? (
                <>
                  <Check className="w-3 h-3 text-signal-done" aria-hidden="true" />
                  <span className="text-signal-done font-medium">Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" aria-hidden="true" />
                  <span>Copy</span>
                </>
              )}
            </button>

            {canInsertIntoManuscript && !isMsgRunning && displayText.trim().length > 0 && (
              <button
                type="button"
                onClick={() => onManuscriptAction(msg, item.msgIndex, 'insert')}
                className="inline-flex items-center gap-1 hover:text-accent transition-colors"
              >
                <FileText className="w-3 h-3" aria-hidden="true" />
                <span>Insert</span>
              </button>
            )}

            {canProposeManuscriptPatch && !isMsgRunning && displayText.trim().length > 0 && (
              <button
                type="button"
                onClick={() => onManuscriptAction(msg, item.msgIndex, 'patch')}
                className="inline-flex items-center gap-1 hover:text-accent transition-colors"
              >
                <GitCompare className="w-3 h-3" aria-hidden="true" />
                <span>Propose patch</span>
              </button>
            )}

            {!isMsgRunning && displayText.trim().length > 0 && (
              <button
                type="button"
                onClick={() => onQuoteMessage(msg)}
                aria-label="Quote and follow up"
                data-testid={`chat-quote-msg-${msg.id}`}
                className="inline-flex items-center gap-1 hover:text-ink transition-colors"
              >
                <Quote className="w-3 h-3" aria-hidden="true" />
                <span>Quote</span>
              </button>
            )}

            {!compact && onPinMessage && (
              <button
                type="button"
                onClick={() => onPinMessage(msg)}
                aria-label="Pin response to memory"
                className="inline-flex items-center gap-1 hover:text-accent transition-colors"
              >
                <Pin className="w-3 h-3" aria-hidden="true" />
                <span>Pin</span>
              </button>
            )}

            {!compact && isLastMessage && session && (
              <button
                type="button"
                onClick={onOpenReport}
                className="inline-flex items-center gap-1 hover:text-accent transition-colors"
              >
                <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                <span>Report</span>
              </button>
            )}

            {!compact && onOpenSubAgentChat && session && session.members.length > 0 && isLastMessage && (
              <button
                type="button"
                onClick={() => onOpenSubAgentChat('coordinator')}
                className="inline-flex items-center gap-1 hover:text-accent transition-colors"
              >
                <span>Subagents</span>
              </button>
            )}

            {isMsgRunning ? (
              <button
                type="button"
                disabled={stopping}
                onClick={() => void onStop()}
                aria-label="Stop generation"
                className="inline-flex items-center gap-1 font-medium text-signal-error hover:opacity-80 disabled:opacity-50"
              >
                <Square className="w-3 h-3 fill-current" aria-hidden="true" />
                <span>{stopping ? 'Stopping…' : 'Stop'}</span>
              </button>
            ) : !compact ? (
              <button
                type="button"
                disabled={isBusyThis}
                onClick={() => void onRetry(msg.id)}
                aria-label="Retry response"
                className="inline-flex items-center gap-1 hover:text-ink transition-colors disabled:opacity-50"
              >
                <RotateCw className={`w-3 h-3 ${isBusyThis ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>Retry</span>
              </button>
            ) : null}
          </div>
        </div>
      );
    },
    [
      rowPad,
      compact,
      session,
      selectedModel,
      messages.length,
      workGroupMode,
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
      onOpenSubAgentChat,
      onStop,
      onCitationClick,
    ],
  );

  return (
    <div
      {...(!compact ? workspaceAreaProps('conversation', 3, 'Conversation timeline') : {})}
      className="flex-1 min-h-0 flex flex-col relative focus:outline-none"
    >
      {hasAnyWorkEntries && (
        <div className="shrink-0 px-3 py-1.5 border-b border-hairline/70 bg-paper/90">
          <WorkGroupFilterBar mode={workGroupMode} onChangeMode={handleWorkModeChange} />
        </div>
      )}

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
            <div className="h-full flex flex-col justify-center max-w-xl mx-auto py-4 space-y-8">
              <div className="space-y-2.5">
                <h1 className="font-editorial text-[28px] sm:text-[32px] font-medium tracking-[-0.025em] text-ink leading-[1.15]">
                  What should the Council investigate?
                </h1>
                <p className="text-[13.5px] text-ink-secondary leading-[1.65]">
                  Select your model and reasoning depth below, then describe one topic or
                  several connected threads. Use <code className="font-mono text-[12px] bg-recessed px-1 rounded">@model</code>,{' '}
                  <code className="font-mono text-[12px] bg-recessed px-1 rounded">@agent</code>, or{' '}
                  <code className="font-mono text-[12px] bg-recessed px-1 rounded">@source</code> to route tasks precisely.
                </p>
              </div>

              <div className="space-y-1">
                <div className="text-[11.5px] font-medium text-ink-muted pb-1.5">
                  Suggested multi-topic briefs
                </div>
                <div className="divide-y divide-hairline border-y border-hairline">
                  {STARTER_PROMPTS.map((item) => (
                    <button
                      key={item.label}
                      type="button"
                      onClick={() => onSelectStarterPrompt(item.prompt)}
                      className="w-full text-left py-3.5 px-2 -mx-2 rounded-xl hover:bg-desk transition-colors group flex items-start gap-3.5"
                    >
                      <span className="font-mono text-[11px] tabular-nums text-ink-faint pt-0.5 shrink-0">
                        {item.index}
                      </span>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[13px] font-semibold text-ink">{item.label}</span>
                          <ArrowUpRight
                            className="w-3.5 h-3.5 text-ink-faint group-hover:text-ink group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all shrink-0"
                            aria-hidden="true"
                          />
                        </div>
                        <p className="text-[12px] text-ink-secondary line-clamp-2 leading-relaxed">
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
            isFollowingEnd ? { data: false, size: false } : { data: true, size: true, anchor: 'start' }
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
                <button
                  type="button"
                  disabled={loadingMoreMessages}
                  onClick={onLoadEarlierMessages}
                  data-testid="load-earlier-messages-btn"
                  className="btn-subtle inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11.5px] font-medium disabled:opacity-60"
                >
                  {loadingMoreMessages && (
                    <Loader2 className="w-3 h-3 animate-spin text-accent" aria-hidden="true" />
                  )}
                  <span>
                    {loadingMoreMessages ? 'Loading earlier messages…' : 'Load earlier messages'}
                  </span>
                </button>
              </div>
            ) : null
          }
        />
      )}

      <AnimatePresence>
        {showScrollToBottom && timelineItems.length > 0 && (
          <motion.button
            type="button"
            initial={{ opacity: 0, y: 8, scale: 0.94 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.94 }}
            transition={COUNCIL_MOTION.springSnappy}
            onClick={scrollToBottom}
            aria-label="Jump to latest message"
            data-testid="chat-scroll-to-bottom-btn"
            className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full popover-surface text-[11.5px] font-medium text-ink hover:text-accent transition-colors"
          >
            <span>Jump to latest</span>
            <ArrowDown className="w-3.5 h-3.5" aria-hidden="true" />
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  );
});
