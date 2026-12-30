import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
} from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Upload } from 'lucide-react';
import { councilClient } from '../council/client';
import type {
  CompactionSummaryItem,
  ContextBudgetResponse,
  PinnedMemoryItem,
  PinnedMemoryKind,
  RunCheckpointItem,
} from '../council/longChatTypes';
import type {
  ChatMessage,
  CostEstimateResult,
  RoutingPresetId,
  ThinkingLevelOption,
} from '../council/types';
import { resolveComposerReasoningState } from '../council/reasoningSupport';
import {
  extractQuotedContextForAssistant,
  type ChatManuscriptActionPayload,
  type ManuscriptActionMode,
} from '../council/manuscriptPatch';
import { useSafeTimeout } from '../hooks/useSafeTimeout';
import type { SelectOption } from './ui';
import {
  DRAFT_QUOTA_EVENT,
  loadComposerDraft,
  saveComposerDraft,
} from './InlineLibraryScopePopover';
import { ChatComposer } from './chat/ChatComposer';
import { ChatHeaderBar } from './chat/ChatHeaderBar';
import { ChatMessageList } from './chat/ChatMessageList';
import { ChildThreadApprovals, deriveChildThreadApprovals } from './chat/ChildThreadApprovals';
import { buildUnifiedSubagentEntries } from './chat/SubagentsPanel.logic';
import { useOrchestrationStreamStore } from '../stores/orchestrationStreamStore';
import { useUiLayoutStore } from '../stores/uiLayoutStore';
import { ContextMeter, ModelSwitchWarningStrip } from './chat/ContextMeter';
import type { ComposerOverlaySide } from './chat/jumpToLatestLayout';
import {
  BudgetBurnDownBanner,
  CompactingBanner,
  ComposerBanner,
  InterruptedRunBanner,
  LongChatNoticeBanner,
  StreamHealthBanner,
  type ComposerBannerItem,
} from './chat/LongChatStatusBanners';
import { PinnedMemoryDrawer, QuickPinModal } from './chat/PinnedMemoryDrawer';
import { requestPastePreview } from './pastePreviewEvents';
import {
  estimateContextRatioFromSession,
  evaluateModelSwitchWarning,
  validatePromptSize,
  validateUploadBatch,
  type ModelSwitchWarning,
} from './chat/longChatHelpers';
import {
  buildQuotedExcerptPrompt,
  extractClipboardFiles,
  formatCompactTimestamp,
  formatReasoningTag,
  LARGE_PASTE_THRESHOLD,
  PROVIDER_SHORT_LABEL,
} from './chat/chatHelpers';
import type {
  ChatPaneProps,
  ChatPaneSkillInput,
  ChatRoutingMode,
  LargePasteState,
  QuotedQuickActionMode,
} from './chat/types';

export type { ChatPaneSkillInput };

export const ChatPane = memo(function ChatPane({
  session,
  isDraftNewChat,
  summaries,
  models,
  totalModelCount,
  selectedModel,
  selectedThinking,
  selectedProvider,
  researchMode,
  chatMode,
  submitting,
  onChangeModel,
  onChangeThinking,
  onChangeProvider,
  onChangeResearchMode,
  onChangeChatMode,
  onSelectSession,
  onRenameSession,
  onDeleteSession,
  onStartNewChat,
  onSendPrompt,
  onStopRun,
  onEditMessage,
  onRetryMessage,
  onOpenReport,
  onOpenOverview,
  onOpenSubAgentChat,
  onOpenSubAgentInSidePane,
  onRespondToChildApproval,
  onOpenBoard,
  onOpenModelSettings,
  vaultDocumentCount = 0,
  vaultUploading = false,
  onUploadVaultFiles,
  onOpenVault,
  scopedDocIds = [],
  onScopedDocIdsChange,
  onClearScopedDocs,
  documents = [],
  collections = [],
  onOpenDocument,
  onQuickImportIdentifier,
  hideSessionDrawer = false,
  onOpenImportModal,
  onRunCitationAudit,
  onExportReport,
  onDeleteCurrentSession,
  onOpenShortcuts,
  onInvokeSkill,
  researchSkills,
  quotedExcerpt = null,
  onClearQuotedExcerpt,
  onInsertIntoManuscript,
  onProposeManuscriptPatch,
  streamHealth,
  onResyncStream,
  onPrependOlderMessages,
  onResumeRun,
  onCompactNow,
  onJumpToSeq,
}: ChatPaneProps) {
  const [internalChatMode, setInternalChatMode] = useState<ChatRoutingMode>('auto');
  const activeChatMode: ChatRoutingMode = chatMode ?? internalChatMode;
  const handleChangeChatMode = onChangeChatMode ?? setInternalChatMode;
  const [copiedChatMd, setCopiedChatMd] = useState(false);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [plusMenuView, setPlusMenuView] = useState<'menu' | 'scope'>('menu');
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [pastingUploadLabel, setPastingUploadLabel] = useState<string | null>(null);
  const [largePaste, setLargePaste] = useState<LargePasteState | null>(null);
  const [savingLargePaste, setSavingLargePaste] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const dragDepthRef = useRef(0);
  const { setSafeTimeout, clearSafeTimeout } = useSafeTimeout();
  const draftSaveTimerRef = useRef<number | null>(null);

  const draftStorageKey = isDraftNewChat || !session ? 'draft' : session.id;
  const draftStorageKeyRef = useRef(draftStorageKey);
  draftStorageKeyRef.current = draftStorageKey;

  const [draft, setDraft] = useState<string>(() => loadComposerDraft(draftStorageKey));
  const [formError, setFormError] = useState<string | null>(null);
  const [showSearchSettings, setShowSearchSettings] = useState(false);

  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);

  // Long-chat UX state (context budget, compactions, pinned memory, checkpoints, pagination)
  const [contextBudget, setContextBudget] = useState<ContextBudgetResponse | null>(null);
  const [contextBudgetLoading, setContextBudgetLoading] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const [compactions, setCompactions] = useState<CompactionSummaryItem[]>([]);
  const [pinnedItems, setPinnedItems] = useState<PinnedMemoryItem[]>([]);
  const [pinnedTokens, setPinnedTokens] = useState(0);
  const [pinnedLoading, setPinnedLoading] = useState(false);
  const [pinnedDrawerOpen, setPinnedDrawerOpen] = useState(false);
  const [pinTargetMsg, setPinTargetMsg] = useState<ChatMessage | null>(null);
  const [interruptedCheckpoints, setInterruptedCheckpoints] = useState<RunCheckpointItem[]>([]);
  const [dismissedRunIds, setDismissedRunIds] = useState<Set<string>>(() => new Set());
  const [resumingRunId, setResumingRunId] = useState<string | null>(null);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [nextBeforeSeq, setNextBeforeSeq] = useState<number | null>(null);
  const [loadingMoreMessages, setLoadingMoreMessages] = useState(false);
  const [quotaBannerMsg, setQuotaBannerMsg] = useState<string | null>(null);
  const [routingPreset, setRoutingPreset] = useState<RoutingPresetId>(
    session?.routingPreset ?? session?.modelPolicy?.routingPreset ?? 'balanced',
  );
  const [costEstimate, setCostEstimate] = useState<CostEstimateResult | null>(null);
  const [costEstimateLoading, setCostEstimateLoading] = useState(false);
  const [dismissedBudgetCapKey, setDismissedBudgetCapKey] = useState<string | null>(null);
  const [budgetBusyAction, setBudgetBusyAction] = useState<'downgrade_fast' | 'raise_cap' | 'stop' | null>(null);
  const [pendingModelSwitch, setPendingModelSwitch] = useState<{
    modelId: string;
    label: string;
    warning: ModelSwitchWarning;
  } | null>(null);
  const [composerOverlaySide, setComposerOverlaySide] = useState<ComposerOverlaySide>('none');
  const [contextMeterOpen, setContextMeterOpen] = useState(false);

  const effectiveComposerOverlaySide: ComposerOverlaySide =
    composerOverlaySide !== 'none'
      ? composerOverlaySide
      : contextMeterOpen
        ? 'right'
        : 'none';

  const modelsById = useMemo(() => new Map(models.map((m) => [m.id, m])), [models]);
  const activeModelObj = modelsById.get(selectedModel);
  const reasoningState = useMemo(
    () => resolveComposerReasoningState(activeModelObj?.reasoningSupport, selectedThinking),
    [activeModelObj?.reasoningSupport, selectedThinking],
  );
  const messages = isDraftNewChat || !session ? [] : session.chat;
  const isOrchestrating =
    !isDraftNewChat &&
    session !== null &&
    (session.orchestrationStage === 'planning' ||
      session.orchestrationStage === 'researching' ||
      session.orchestrationStage === 'synthesizing' ||
      session.orchestrationStage === 'auditing');

  const sessionId = !isDraftNewChat && session ? session.id : '';

  // Subscribe once to localStorage quota warnings (C-34)
  useEffect(() => {
    const onQuota = (evt: Event) => {
      const detail = (evt as CustomEvent<{ message?: string }>).detail;
      setQuotaBannerMsg(detail?.message || 'Browser storage is full — drafts may not persist.');
    };
    window.addEventListener(DRAFT_QUOTA_EVENT, onQuota);
    return () => window.removeEventListener(DRAFT_QUOTA_EVENT, onQuota);
  }, []);

  // Reset per-session local state when switching chats
  useEffect(() => {
    setFormError(null);
    setEditingMsgId(null);
    setEditDraft('');
    setLargePaste(null);
    setPendingModelSwitch(null);
    setDismissedBudgetCapKey(null);
    setDraft(loadComposerDraft(draftStorageKey));
  }, [draftStorageKey]);

  // Sync routing preset from active session or global routing defaults
  useEffect(() => {
    if (session?.routingPreset || session?.modelPolicy?.routingPreset) {
      setRoutingPreset(session.routingPreset ?? session.modelPolicy?.routingPreset ?? 'balanced');
      return;
    }
    let cancelled = false;
    councilClient
      .getRoutingSettings()
      .then((res) => {
        if (!cancelled && res.settings?.preset) {
          setRoutingPreset(res.settings.preset);
        }
      })
      .catch(() => {
        // Keep current preset fallback quietly if server is unreachable
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, session?.routingPreset, session?.modelPolicy?.routingPreset]);

  // Debounced pre-run cost estimate (WS4) — skip network POST when composer draft is empty
  const trimmedDraft = draft.trim();
  useEffect(() => {
    if (!trimmedDraft) {
      setCostEstimate(null);
      setCostEstimateLoading(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setCostEstimateLoading(true);
      councilClient
        .estimateRunCost({
          prompt: trimmedDraft,
          councilId: sessionId || undefined,
          preset: routingPreset,
          researchMode,
          model: selectedModel,
          corpusDocCount: scopedDocIds.length,
        })
        .then((res) => {
          if (!cancelled) setCostEstimate(res);
        })
        .catch(() => {
          if (!cancelled) setCostEstimate(null);
        })
        .finally(() => {
          if (!cancelled) setCostEstimateLoading(false);
        });
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [trimmedDraft, sessionId, routingPreset, researchMode, selectedModel, scopedDocIds.length]);

  const handleChangeRoutingPreset = useCallback(
    (nextPreset: RoutingPresetId) => {
      setRoutingPreset(nextPreset);
      if (sessionId) {
        void councilClient.setCouncilRoutingPreset(sessionId, nextPreset).catch((err) => {
          setFormError(err instanceof Error ? err.message : 'Unable to update routing preset.');
        });
      }
    },
    [sessionId],
  );

  const handleBudgetAction = useCallback(
    async (action: 'downgrade_fast' | 'raise_cap' | 'stop', newCapUsd?: number) => {
      if (!sessionId) return;
      const originKey = draftStorageKeyRef.current;
      setBudgetBusyAction(action);
      try {
        if (action === 'stop') {
          await onStopRun();
          return;
        }
        const res = await councilClient.performBudgetAction(sessionId, {
          action,
          ...(typeof newCapUsd === 'number' ? { newCapUsd } : {}),
        });
        if (draftStorageKeyRef.current !== originKey) return;
        if (action === 'downgrade_fast' && res.routingPreset) {
          setRoutingPreset(res.routingPreset);
        }
        if (action === 'raise_cap') {
          setDismissedBudgetCapKey(null);
        }
      } catch (err) {
        if (draftStorageKeyRef.current === originKey) {
          setFormError(err instanceof Error ? err.message : 'Unable to apply budget action.');
        }
      } finally {
        if (draftStorageKeyRef.current === originKey) {
          setBudgetBusyAction(null);
        }
      }
    },
    [sessionId, onStopRun],
  );

  // Debounce composer draft persistence by 250ms (C-34)
  useEffect(() => {
    clearSafeTimeout(draftSaveTimerRef.current);
    const keySnapshot = draftStorageKey;
    draftSaveTimerRef.current = setSafeTimeout(() => {
      saveComposerDraft(keySnapshot, draft);
    }, 250);
    return () => clearSafeTimeout(draftSaveTimerRef.current);
  }, [draftStorageKey, draft, setSafeTimeout, clearSafeTimeout]);

  // Load long-chat metadata with in-flight deduplication.
  // Static session metadata (pinned memory & interrupted checkpoints) is fetched only on
  // session switch — never polled every 1.5s when streaming messages.length grows.
  const metadataInFlightRef = useRef<string | null>(null);
  const metadataTimerRef = useRef<number | null>(null);
  const lastMetadataKeyRef = useRef<string>('');
  const lastStaticSessionIdRef = useRef<string>('');

  const refreshLongChatMetadata = useCallback(
    async (cid: string, modelId: string, opts?: { includeStatic?: boolean }) => {
      if (!cid) return;
      const includeStatic = opts?.includeStatic ?? false;
      const reqKey = `${cid}:${modelId}:${includeStatic ? 'full' : 'budget'}`;
      if (metadataInFlightRef.current === reqKey) return;
      metadataInFlightRef.current = reqKey;
      setContextBudgetLoading(true);
      if (includeStatic) setPinnedLoading(true);
      try {
        if (includeStatic) {
          const [budgetRes, compactRes, pinnedRes, ckptRes] = await Promise.allSettled([
            councilClient.getContextBudget(cid, { model: modelId }),
            councilClient.listCompactions(cid, { scope: 'chat', includeSuperseded: false }),
            councilClient.listPinnedMemory(cid, false),
            councilClient.listCheckpoints(cid, { status: 'interrupted', limit: 5 }),
          ]);
          if (draftStorageKeyRef.current !== cid) return;
          if (budgetRes.status === 'fulfilled') setContextBudget(budgetRes.value);
          if (compactRes.status === 'fulfilled') setCompactions(compactRes.value.summaries ?? []);
          if (pinnedRes.status === 'fulfilled') {
            setPinnedItems(pinnedRes.value.items ?? []);
            setPinnedTokens(pinnedRes.value.totalTokens ?? 0);
          }
          if (ckptRes.status === 'fulfilled') {
            setInterruptedCheckpoints(ckptRes.value.checkpoints ?? []);
          }
        } else {
          const [budgetRes, compactRes] = await Promise.allSettled([
            councilClient.getContextBudget(cid, { model: modelId }),
            councilClient.listCompactions(cid, { scope: 'chat', includeSuperseded: false }),
          ]);
          if (draftStorageKeyRef.current !== cid) return;
          if (budgetRes.status === 'fulfilled') setContextBudget(budgetRes.value);
          if (compactRes.status === 'fulfilled') setCompactions(compactRes.value.summaries ?? []);
        }
      } finally {
        if (metadataInFlightRef.current === reqKey) {
          metadataInFlightRef.current = null;
        }
        if (draftStorageKeyRef.current === cid) {
          setContextBudgetLoading(false);
          if (includeStatic) setPinnedLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    if (metadataTimerRef.current !== null) {
      window.clearTimeout(metadataTimerRef.current);
      metadataTimerRef.current = null;
    }
    if (!sessionId) {
      lastMetadataKeyRef.current = '';
      lastStaticSessionIdRef.current = '';
      setContextBudget(null);
      setCompactions([]);
      setPinnedItems([]);
      setPinnedTokens(0);
      setInterruptedCheckpoints([]);
      setHasMoreMessages(false);
      setNextBeforeSeq(null);
      return;
    }
    const baseKey = `${sessionId}:${selectedModel}`;
    const isSessionSwitched = lastStaticSessionIdRef.current !== sessionId;
    const isInitialOrSwitched = lastMetadataKeyRef.current !== baseKey;
    lastMetadataKeyRef.current = baseKey;
    if (isSessionSwitched) {
      lastStaticSessionIdRef.current = sessionId;
    }
    if (isInitialOrSwitched) {
      void refreshLongChatMetadata(sessionId, selectedModel, {
        includeStatic: isSessionSwitched,
      });
      return;
    }
    // Coalesce frequent message updates during streaming to at most once every 1.5s,
    // refreshing only dynamic budget + compactions (never re-fetching static pins/checkpoints).
    metadataTimerRef.current = window.setTimeout(() => {
      metadataTimerRef.current = null;
      void refreshLongChatMetadata(sessionId, selectedModel, { includeStatic: false });
    }, 1500);
    return () => {
      if (metadataTimerRef.current !== null) {
        window.clearTimeout(metadataTimerRef.current);
        metadataTimerRef.current = null;
      }
    };
  }, [sessionId, selectedModel, messages.length, refreshLongChatMetadata]);

  // Check whether earlier paginated messages exist in SQLite (C-29)
  useEffect(() => {
    if (!sessionId || messages.length === 0) {
      setHasMoreMessages(false);
      setNextBeforeSeq(null);
      return;
    }
    const oldestSeq = messages[0]?.seq;
    if (typeof oldestSeq !== 'number' || oldestSeq <= 1) {
      setHasMoreMessages(false);
      setNextBeforeSeq(null);
      return;
    }
    let cancelled = false;
    councilClient
      .getMessagesPage(sessionId, { limit: 1, beforeSeq: oldestSeq, branchId: session?.activeBranchId })
      .then((page) => {
        if (!cancelled) {
          setHasMoreMessages(page.messages.length > 0);
          setNextBeforeSeq(oldestSeq);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHasMoreMessages(false);
          setNextBeforeSeq(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, session?.activeBranchId, messages[0]?.seq]);

  useEffect(() => {
    if (!quotedExcerpt?.id) return;
    window.requestAnimationFrame(() => {
      document
        .querySelector<HTMLElement>('[data-chat-composer-form] [contenteditable="true"]')
        ?.focus();
    });
  }, [quotedExcerpt?.id]);

  useEffect(() => {
    if (activeModelObj?.reasoningSupport && reasoningState.resetNeeded) {
      onChangeThinking('AUTO');
    }
  }, [activeModelObj?.id, activeModelObj?.reasoningSupport, reasoningState.resetNeeded, onChangeThinking]);

  const modelOptions = useMemo<Array<SelectOption<string>>>(() => {
    return models.map((m) => {
      const providerName = PROVIDER_SHORT_LABEL[m.provider ?? 'gemini'] ?? m.provider ?? 'Gemini';
      const metaParts = [providerName];
      if (m.isFree) metaParts.push('Free');
      const reasoningTag = formatReasoningTag(m.reasoningSupport);
      const descParts = [reasoningTag, m.quotaNote].filter(Boolean);
      return {
        value: m.id,
        label: m.shortLabel,
        description: descParts.join(' · ') || undefined,
        meta: metaParts.join(' · '),
      };
    });
  }, [models]);

  const thinkingOptions = useMemo<Array<SelectOption<ThinkingLevelOption>>>(
    () =>
      reasoningState.options.map((opt) => ({
        value: opt.value as ThinkingLevelOption,
        label: opt.label,
        description:
          opt.value === 'AUTO'
            ? 'Use provider native default'
            : reasoningState.mode === 'toggle'
              ? opt.value === 'on'
                ? 'Enable extended thinking'
                : 'Disable extended thinking'
              : undefined,
      })),
    [reasoningState.options, reasoningState.mode],
  );

  const fallbackEstimate = useMemo(
    () => estimateContextRatioFromSession(session, activeModelObj),
    [session, activeModelObj],
  );

  const handleLoadEarlierMessages = useCallback(async () => {
    if (!sessionId || !onPrependOlderMessages || loadingMoreMessages || nextBeforeSeq === null) {
      return;
    }
    setLoadingMoreMessages(true);
    try {
      const page = await councilClient.getMessagesPage(sessionId, {
        limit: 60,
        beforeSeq: nextBeforeSeq,
        branchId: session?.activeBranchId,
      });
      if (draftStorageKeyRef.current !== sessionId) return;
      if (page.messages.length > 0) {
        onPrependOlderMessages(sessionId, page.messages);
      }
      setHasMoreMessages(page.hasMore);
      setNextBeforeSeq(page.nextBeforeSeq);
    } catch (err) {
      if (draftStorageKeyRef.current !== sessionId) return;
      setFormError(err instanceof Error ? err.message : 'Unable to load earlier messages.');
    } finally {
      if (draftStorageKeyRef.current === sessionId) {
        setLoadingMoreMessages(false);
      }
    }
  }, [sessionId, session?.activeBranchId, onPrependOlderMessages, loadingMoreMessages, nextBeforeSeq]);

  const handleModelSelectWithGuard = useCallback(
    (nextModelId: string) => {
      if (nextModelId === selectedModel) return;
      const targetModel = modelsById.get(nextModelId);
      const activeTokens = contextBudget?.budget.usedInputTokens ?? fallbackEstimate.usedTokens;
      const warning = evaluateModelSwitchWarning(activeTokens, targetModel);
      if (sessionId && warning.warn) {
        setPendingModelSwitch({
          modelId: nextModelId,
          label: targetModel?.shortLabel || nextModelId,
          warning,
        });
        return;
      }
      setPendingModelSwitch(null);
      onChangeModel(nextModelId);
    },
    [selectedModel, modelsById, contextBudget?.budget.usedInputTokens, fallbackEstimate.usedTokens, sessionId, onChangeModel],
  );

  const handleCompactNow = useCallback(async (opts?: { targetRatio?: number }): Promise<boolean> => {
    if (!sessionId || !onCompactNow || compacting) return false;
    const originKey = draftStorageKeyRef.current;
    setCompacting(true);
    setFormError(null);
    try {
      await onCompactNow(opts);
      if (draftStorageKeyRef.current !== originKey) return false;
      await refreshLongChatMetadata(sessionId, selectedModel);
      return true;
    } catch (err) {
      if (draftStorageKeyRef.current === originKey) {
        setFormError(err instanceof Error ? err.message : 'Compaction failed.');
      }
      return false;
    } finally {
      if (draftStorageKeyRef.current === originKey) {
        setCompacting(false);
      }
    }
  }, [sessionId, onCompactNow, compacting, refreshLongChatMetadata, selectedModel]);

  const handleChangeThreshold = useCallback(
    async (ratio: number) => {
      if (!sessionId) return;
      const originKey = draftStorageKeyRef.current;
      try {
        await councilClient.updateContextBudgetRatio(sessionId, ratio);
        if (draftStorageKeyRef.current !== originKey) return;
        await refreshLongChatMetadata(sessionId, selectedModel);
      } catch (err) {
        if (draftStorageKeyRef.current === originKey) {
          setFormError(err instanceof Error ? err.message : 'Unable to update compaction threshold.');
        }
      }
    },
    [sessionId, selectedModel, refreshLongChatMetadata],
  );

  const handleCompactAndSwitch = useCallback(async () => {
    if (!pendingModelSwitch || !sessionId) return;
    const originKey = draftStorageKeyRef.current;
    const nextModel = pendingModelSwitch.modelId;
    const compacted = await handleCompactNow({ targetRatio: 0.55 });
    if (draftStorageKeyRef.current !== originKey) return;
    if (!compacted) return;
    setPendingModelSwitch(null);
    onChangeModel(nextModel);
  }, [pendingModelSwitch, sessionId, handleCompactNow, onChangeModel]);

  const handleResumeCheckpoint = useCallback(
    async (runId: string) => {
      if (!onResumeRun || resumingRunId) return;
      const originKey = draftStorageKeyRef.current;
      setResumingRunId(runId);
      setFormError(null);
      try {
        await onResumeRun(runId);
        if (draftStorageKeyRef.current !== originKey) return;
        setInterruptedCheckpoints((prev) => prev.filter((c) => c.runId !== runId));
      } catch (err) {
        if (draftStorageKeyRef.current !== originKey) return;
        setFormError(err instanceof Error ? err.message : 'Unable to resume interrupted run.');
      } finally {
        if (draftStorageKeyRef.current === originKey) {
          setResumingRunId(null);
        }
      }
    },
    [onResumeRun, resumingRunId],
  );

  const handleAddPinned = useCallback(
    async (payload: {
      kind: PinnedMemoryKind;
      title: string;
      content: string;
      priority?: number;
      sourceSeqStart?: number | null;
      sourceSeqEnd?: number | null;
      sourceMessageId?: string | null;
    }) => {
      if (!sessionId) return;
      const originSessionId = sessionId;
      const res = await councilClient.createPinnedMemory(originSessionId, payload);
      if (draftStorageKeyRef.current !== originSessionId) return;
      setPinnedItems((prev) => [res.item, ...prev]);
      setPinnedTokens((prev) => prev + (res.item.active ? res.item.tokenEstimate : 0));
    },
    [sessionId],
  );

  const handleUpdatePinned = useCallback(
    async (
      itemId: string,
      patch: { kind?: PinnedMemoryKind; title?: string; content?: string; active?: boolean },
    ) => {
      if (!sessionId) return;
      const originSessionId = sessionId;
      const res = await councilClient.updatePinnedMemory(originSessionId, itemId, patch);
      if (draftStorageKeyRef.current !== originSessionId) return;
      let nextTokens = 0;
      setPinnedItems((prev) => {
        const next = prev.map((it) => (it.id === itemId ? res.item : it));
        nextTokens = next.filter((i) => i.active).reduce((sum, i) => sum + i.tokenEstimate, 0);
        return next;
      });
      queueMicrotask(() => {
        if (draftStorageKeyRef.current === originSessionId) setPinnedTokens(nextTokens);
      });
    },
    [sessionId],
  );

  const handleDeletePinned = useCallback(
    async (itemId: string) => {
      if (!sessionId) return;
      const originSessionId = sessionId;
      await councilClient.deletePinnedMemory(originSessionId, itemId);
      if (draftStorageKeyRef.current !== originSessionId) return;
      let nextTokens = 0;
      setPinnedItems((prev) => {
        const next = prev.filter((it) => it.id !== itemId);
        nextTokens = next.filter((i) => i.active).reduce((sum, i) => sum + i.tokenEstimate, 0);
        return next;
      });
      queueMicrotask(() => {
        if (draftStorageKeyRef.current === originSessionId) setPinnedTokens(nextTokens);
      });
    },
    [sessionId],
  );

  const handleCopyMessage = useCallback(async (msg: ChatMessage) => {
    try {
      await navigator.clipboard.writeText(msg.text || msg.partialText || '');
      setCopiedMsgId(msg.id);
      setSafeTimeout(() => {
        setCopiedMsgId((prev) => (prev === msg.id ? null : prev));
      }, 1800);
    } catch {
      setFormError('Clipboard copy was blocked by your browser.');
    }
  }, [setSafeTimeout]);

  const handleCopyChatAsMarkdown = useCallback(async () => {
    if (!session || isDraftNewChat) return;
    const lines: string[] = [`# ${session.title || 'Research Session'}`, ''];
    for (const m of messages) {
      const speaker = m.role === 'user' ? 'You' : 'Council Chair';
      lines.push(`**${speaker}:**`, '', (m.text || m.partialText || '').trim(), '', '---', '');
    }
    try {
      await navigator.clipboard.writeText(lines.join('\n').trim());
      setCopiedChatMd(true);
      setSafeTimeout(() => setCopiedChatMd(false), 1800);
    } catch {
      setFormError('Clipboard copy was blocked by your browser.');
    }
  }, [session, isDraftNewChat, messages, setSafeTimeout]);

  const handleManuscriptAction = useCallback(
    (msg: ChatMessage, msgIndex: number, mode: ManuscriptActionMode) => {
      const content = (msg.text || msg.partialText || '').trim();
      if (!content) return;
      const context = extractQuotedContextForAssistant(messages, msgIndex);
      const payload: ChatManuscriptActionPayload = {
        id: `${msg.id}-${mode}-${Date.now()}`,
        messageId: msg.id,
        mode,
        content,
        targetExcerpt: context.targetExcerpt,
        sectionHeading: context.sectionHeading,
        title: mode === 'patch' ? 'Proposed Patch from Council Chat' : 'Insert from Council Chat',
      };
      if (mode === 'insert') onInsertIntoManuscript?.(payload);
      else onProposeManuscriptPatch?.(payload);
    },
    [messages, onInsertIntoManuscript, onProposeManuscriptPatch],
  );

  const handleQuoteMessage = useCallback((msg: ChatMessage) => {
    const collapsed = (msg.text || msg.partialText || '').replace(/\s+/g, ' ').trim();
    const snippet = collapsed.length > 220 ? `${collapsed.slice(0, 220).trimEnd()}…` : collapsed;
    const quotePrefix = `> ${snippet}\n\n`;
    setDraft((prev) => {
      const base = prev.trimStart();
      return base ? `${quotePrefix}${base}` : quotePrefix;
    });
    window.requestAnimationFrame(() => {
      document
        .querySelector<HTMLElement>('[data-chat-composer-form] [contenteditable="true"]')
        ?.focus();
    });
  }, []);

  const handleBeginEdit = useCallback((msg: ChatMessage) => {
    setEditingMsgId(msg.id);
    setEditDraft(msg.text);
    setFormError(null);
  }, []);

  const handleCancelEdit = useCallback(() => {
    setEditingMsgId(null);
    setEditDraft('');
  }, []);

  const handleSaveEdit = useCallback(
    async (messageId: string) => {
      const cleaned = editDraft.trim();
      if (!cleaned) {
        setFormError('Edited prompt cannot be empty.');
        return;
      }
      const sizeCheck = validatePromptSize(cleaned);
      if (!sizeCheck.ok) {
        setFormError(sizeCheck.error ?? 'Edited prompt exceeds size limit.');
        return;
      }
      const originKey = draftStorageKeyRef.current;
      setActionBusyId(messageId);
      setFormError(null);
      try {
        setEditingMsgId(null);
        setEditDraft('');
        await onEditMessage(messageId, cleaned, { chatMode: activeChatMode });
      } catch (err) {
        if (draftStorageKeyRef.current === originKey) {
          setFormError(err instanceof Error ? err.message : 'Unable to resend edited message.');
          setEditingMsgId(messageId);
          setEditDraft(cleaned);
        }
      } finally {
        if (draftStorageKeyRef.current === originKey) {
          setActionBusyId(null);
        }
      }
    },
    [editDraft, onEditMessage, activeChatMode],
  );

  const handleRetry = useCallback(
    async (messageId: string) => {
      const originKey = draftStorageKeyRef.current;
      setActionBusyId(messageId);
      setFormError(null);
      try {
        await onRetryMessage(messageId, { chatMode: activeChatMode });
      } catch (err) {
        if (draftStorageKeyRef.current === originKey) {
          setFormError(err instanceof Error ? err.message : 'Unable to retry this turn.');
        }
      } finally {
        if (draftStorageKeyRef.current === originKey) {
          setActionBusyId(null);
        }
      }
    },
    [onRetryMessage, activeChatMode],
  );

  const handleStop = useCallback(async () => {
    if (stopping) return;
    setStopping(true);
    setFormError(null);
    try {
      await onStopRun();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to stop the active run.');
    } finally {
      setStopping(false);
    }
  }, [stopping, onStopRun]);

  const handleQuotedQuickAction = async (mode: QuotedQuickActionMode) => {
    if (!quotedExcerpt || submitting || isOrchestrating) return;
    const instructions: Record<QuotedQuickActionMode, string> = {
      explain:
        "Explain this passage clearly and simply, grounding every point in the report's cited evidence.",
      verify:
        'Adversarially verify this claim against the underlying primary sources and evidence ledger. Highlight any unsupported leaps, missing caveats, or exact source confirmations.',
      simplify:
        'Provide a concise plain-language breakdown of this passage—key takeaways, jargon translated, and why it matters.',
      challenge:
        'Surface counter-evidence, methodological limitations, alternative interpretations, or blind spots that challenge this passage.',
    };
    const fullPrompt = buildQuotedExcerptPrompt(quotedExcerpt, instructions[mode]);
    const sizeCheck = validatePromptSize(fullPrompt);
    if (!sizeCheck.ok) {
      setFormError(sizeCheck.error ?? 'Prompt exceeds maximum allowed size.');
      return;
    }
    const originKey = draftStorageKeyRef.current;
    setFormError(null);
    onClearQuotedExcerpt?.();
    try {
      await onSendPrompt(fullPrompt, { chatMode: activeChatMode });
    } catch (err) {
      if (draftStorageKeyRef.current === originKey) {
        setFormError(err instanceof Error ? err.message : 'Unable to send prompt.');
      }
    }
  };

  const handleSubmit = async (e?: FormEvent) => {
    e?.preventDefault();
    const cleaned = draft.trim();
    if (!cleaned) {
      setFormError('Enter a question, report edit, or research brief first.');
      return;
    }
    const finalPrompt = quotedExcerpt
      ? buildQuotedExcerptPrompt(quotedExcerpt, cleaned)
      : cleaned;
    // C-33: enforce 128 KB hard cap on raw prompts
    const sizeCheck = validatePromptSize(finalPrompt);
    if (!sizeCheck.ok) {
      setFormError(sizeCheck.error ?? 'Prompt exceeds the 128 KB limit.');
      return;
    }

    // C-31: snapshot origin councilId and draft before clearing/awaiting
    const originStorageKey = draftStorageKeyRef.current;
    const originDraft = cleaned;
    setFormError(null);
    setDraft('');
    setLargePaste(null);
    clearSafeTimeout(draftSaveTimerRef.current);
    saveComposerDraft(originStorageKey, '');
    if (quotedExcerpt) {
      onClearQuotedExcerpt?.();
    }
    try {
      await onSendPrompt(finalPrompt, { chatMode: activeChatMode });
    } catch (err) {
      // Restore ONLY to the origin session's storage key (never clobbering a switched session)
      saveComposerDraft(originStorageKey, originDraft);
      if (draftStorageKeyRef.current === originStorageKey) {
        setFormError(err instanceof Error ? err.message : 'Unable to send prompt.');
        setDraft(originDraft);
      }
    }
  };

  const handleValidatedUpload = useCallback(
    async (rawFiles: File[]) => {
      if (!onUploadVaultFiles || rawFiles.length === 0) return;
      const check = validateUploadBatch(rawFiles);
      if (check.errors.length > 0 && check.validFiles.length === 0) {
        setFormError(check.errors.join(' · '));
        return;
      }
      if (check.errors.length > 0) {
        setFormError(check.errors.join(' · '));
      } else {
        setFormError(null);
      }
      await onUploadVaultFiles(check.validFiles);
    },
    [onUploadVaultFiles],
  );

  const handleComposerPaste = (e: ClipboardEvent<HTMLElement>) => {
    if (e.target instanceof HTMLInputElement) return;
    const files = extractClipboardFiles(e.clipboardData);
    if (files.length > 0 && onUploadVaultFiles) {
      e.preventDefault();
      const check = validateUploadBatch(files);
      if (check.errors.length > 0 && check.validFiles.length === 0) {
        setFormError(check.errors.join(' · '));
        return;
      }
      setFormError(check.errors.length > 0 ? check.errors.join(' · ') : null);
      requestPastePreview(check.validFiles, 'Research Chat');
      return;
    }

    const pastedText = e.clipboardData?.getData('text/plain') ?? '';
    if (pastedText.length >= LARGE_PASTE_THRESHOLD && onUploadVaultFiles) {
      setLargePaste({ text: pastedText, charCount: pastedText.length });
    }
  };

  const handleSaveLargePasteAsMd = async () => {
    if (!largePaste || !onUploadVaultFiles || savingLargePaste) return;
    const originKey = draftStorageKeyRef.current;
    setSavingLargePaste(true);
    setFormError(null);
    const filename = `pasted-notes-${formatCompactTimestamp()}.md`;
    const file = new File([largePaste.text], filename, { type: 'text/markdown' });
    const textToRemove = largePaste.text;
    try {
      await handleValidatedUpload([file]);
      if (draftStorageKeyRef.current !== originKey) return;
      setDraft((prev) =>
        prev.replace(textToRemove, '').replace(/\n{3,}/g, '\n\n').trim(),
      );
      setLargePaste(null);
    } catch (err) {
      if (draftStorageKeyRef.current === originKey) {
        setFormError(
          err instanceof Error ? err.message : 'Unable to save pasted notes to library.',
        );
      }
    } finally {
      if (draftStorageKeyRef.current === originKey) {
        setSavingLargePaste(false);
      }
    }
  };

  const handleDragEnter = (e: DragEvent<HTMLElement>) => {
    if (!onUploadVaultFiles || !e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDraggingFiles(true);
  };

  const handleDragOver = (e: DragEvent<HTMLElement>) => {
    if (!onUploadVaultFiles || !e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: DragEvent<HTMLElement>) => {
    if (!onUploadVaultFiles || !e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingFiles(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLElement>) => {
    if (!onUploadVaultFiles) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    const files = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
    if (files.length > 0) {
      const originKey = draftStorageKeyRef.current;
      void handleValidatedUpload(files).catch((err) => {
        if (draftStorageKeyRef.current === originKey) {
          setFormError(err instanceof Error ? err.message : 'Unable to upload dropped files.');
        }
      });
    }
  };

  const shownCount = models.length;
  const catalogTotal = totalModelCount ?? models.length;
  const workGroupFilterMode = useUiLayoutStore((s) => s.workGroupFilterMode);
  const setWorkGroupFilterMode = useUiLayoutStore((s) => s.setWorkGroupFilterMode);
  const wsThreadsById = useOrchestrationStreamStore((s) => s.threadsById);
  const wsSubagentsByThread = useOrchestrationStreamStore((s) => s.subagentsByThread);
  const wsSubagentSummariesByRoot = useOrchestrationStreamStore((s) => s.subagentSummariesByRoot);
  const wsPendingRequestsByThread = useOrchestrationStreamStore((s) => s.pendingRequestsByThread);
  const childApprovals = useMemo(() => {
    if (!session || isDraftNewChat) return [];
    const rootId = `root:${session.id}`;
    const subagents = wsSubagentsByThread[rootId] ?? wsSubagentsByThread[session.id] ?? [];
    const summariesForRoot = wsSubagentSummariesByRoot[rootId] ?? [];
    const pendingRequests =
      wsPendingRequestsByThread[rootId] ?? wsPendingRequestsByThread[session.id] ?? [];
    const entries = buildUnifiedSubagentEntries({
      session,
      threadsById: wsThreadsById,
      subagents,
      subagentSummaries: summariesForRoot,
      pendingRequests,
      rootThreadId: rootId,
    });
    return deriveChildThreadApprovals(entries, pendingRequests);
  }, [
    session,
    isDraftNewChat,
    wsThreadsById,
    wsSubagentsByThread,
    wsSubagentSummariesByRoot,
    wsPendingRequestsByThread,
  ]);
  const activePinnedCount = useMemo(
    () => pinnedItems.filter((i) => i.active).length,
    [pinnedItems],
  );
  const visibleInterrupted = useMemo(
    () => interruptedCheckpoints.find((c) => !dismissedRunIds.has(c.runId)) ?? null,
    [interruptedCheckpoints, dismissedRunIds],
  );

  // Stabilize callbacks passed to memo(ChatMessageList) and memo(ChatHeaderBar) so
  // typing in `draft` never busts memoization and cascades across the message timeline.
  const handleLoadEarlierMessagesRef = useRef(handleLoadEarlierMessages);
  handleLoadEarlierMessagesRef.current = handleLoadEarlierMessages;

  const handleLoadEarlierMessagesStable = useCallback(() => {
    void handleLoadEarlierMessagesRef.current();
  }, []);

  const handleSelectStarterPrompt = useCallback((prompt: string) => {
    setDraft(prompt);
    setFormError(null);
  }, []);

  const handlePinMessage = useCallback((msg: ChatMessage) => {
    setPinTargetMsg(msg);
  }, []);

  const handleOpenPinnedMemory = useCallback(() => {
    setPinnedDrawerOpen(true);
  }, []);

  return (
    <section
      aria-label="Research chat"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="h-full flex flex-col bg-paper min-w-0 relative"
    >
      <AnimatePresence>
        {isDraggingFiles && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14 }}
            data-testid="chat-drop-overlay"
            className="absolute inset-0 z-50 pointer-events-none flex items-center justify-center bg-paper/85 backdrop-blur-[2px] p-6"
          >
            <div className="rounded-2xl border-2 border-dashed border-accent bg-elevated/95 px-6 py-5 shadow-[var(--shadow-popover)] text-center space-y-2 max-w-xs">
              <div className="w-10 h-10 rounded-full bg-accent-tint text-accent flex items-center justify-center mx-auto">
                <Upload className="w-5 h-5" aria-hidden="true" />
              </div>
              <div className="text-[13.5px] font-semibold text-ink">
                Drop files to upload &amp; scope to this chat
              </div>
              <p className="text-[11.5px] text-ink-muted">
                Up to 5 files (25 MB each): PDF, DOCX, XLSX, CSV, or Markdown
              </p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <ChatHeaderBar
        session={session}
        isDraftNewChat={isDraftNewChat}
        summaries={summaries}
        hideSessionDrawer={hideSessionDrawer}
        scopedDocCount={scopedDocIds.length}
        hasDraft={draft.trim().length > 0}
        showSearchSettings={showSearchSettings}
        copiedChatMd={copiedChatMd}
        pinnedMemoryCount={activePinnedCount}
        onOpenPinnedMemory={handleOpenPinnedMemory}
        onSelectSession={onSelectSession}
        onRenameSession={onRenameSession}
        onDeleteSession={onDeleteSession}
        onDeleteCurrentSession={onDeleteCurrentSession}
        onStartNewChat={onStartNewChat}
        onOpenShortcuts={onOpenShortcuts}
        onRunCitationAudit={onRunCitationAudit}
        onExportReport={onExportReport}
        onOpenReport={onOpenReport}
        onCopyChatAsMarkdown={handleCopyChatAsMarkdown}
        workGroupFilterMode={workGroupFilterMode}
        onChangeWorkGroupFilterMode={setWorkGroupFilterMode}
      />

      <ChatMessageList
        session={session}
        summaries={summaries}
        documents={documents}
        messages={messages}
        compactions={compactions}
        hasMoreMessages={hasMoreMessages}
        loadingMoreMessages={loadingMoreMessages}
        onLoadEarlierMessages={handleLoadEarlierMessagesStable}
        selectedModel={selectedModel}
        isOrchestrating={isOrchestrating}
        stopping={stopping}
        copiedMsgId={copiedMsgId}
        editingMsgId={editingMsgId}
        editDraft={editDraft}
        actionBusyId={actionBusyId}
        onChangeEditDraft={setEditDraft}
        onSelectStarterPrompt={handleSelectStarterPrompt}
        onCopyMessage={handleCopyMessage}
        onBeginEdit={handleBeginEdit}
        onCancelEdit={handleCancelEdit}
        onSaveEdit={handleSaveEdit}
        onRetry={handleRetry}
        onStop={handleStop}
        onQuoteMessage={handleQuoteMessage}
        onPinMessage={sessionId ? handlePinMessage : undefined}
        onJumpToSeq={onJumpToSeq}
        onManuscriptAction={handleManuscriptAction}
        canInsertIntoManuscript={Boolean(onInsertIntoManuscript)}
        canProposeManuscriptPatch={Boolean(onProposeManuscriptPatch)}
        onOpenReport={onOpenReport}
        onOpenOverview={onOpenOverview}
        onOpenSubAgentChat={onOpenSubAgentChat}
        onOpenBoard={onOpenBoard}
        composerOverlaySide={effectiveComposerOverlaySide}
      />

      <ChatComposer
        summaries={summaries}
        sessionTitle={session?.title}
        draft={draft}
        setDraft={setDraft}
        formError={formError}
        setFormError={setFormError}
        messages={messages}
        submitting={submitting}
        isOrchestrating={isOrchestrating}
        stopping={stopping}
        selectedModel={selectedModel}
        models={models}
        modelOptions={modelOptions}
        onChangeModel={handleModelSelectWithGuard}
        reasoningState={reasoningState}
        thinkingOptions={thinkingOptions}
        onChangeThinking={onChangeThinking}
        selectedProvider={selectedProvider}
        onChangeProvider={onChangeProvider}
        showSearchSettings={showSearchSettings}
        onToggleSearchSettings={() => setShowSearchSettings((v) => !v)}
        shownCount={shownCount}
        catalogTotal={catalogTotal}
        onOpenModelSettings={onOpenModelSettings}
        researchMode={researchMode}
        onChangeResearchMode={onChangeResearchMode}
        chatMode={activeChatMode}
        onChangeChatMode={handleChangeChatMode}
        vaultDocumentCount={vaultDocumentCount}
        vaultUploading={vaultUploading}
        onUploadVaultFiles={onUploadVaultFiles ? handleValidatedUpload : undefined}
        onOpenVault={onOpenVault}
        onOpenImportModal={onOpenImportModal}
        scopedDocIds={scopedDocIds}
        onScopedDocIdsChange={onScopedDocIdsChange}
        onClearScopedDocs={onClearScopedDocs}
        documents={documents}
        collections={collections}
        onOpenDocument={onOpenDocument}
        plusMenuOpen={plusMenuOpen}
        setPlusMenuOpen={setPlusMenuOpen}
        plusMenuView={plusMenuView}
        setPlusMenuView={setPlusMenuView}
        onQuickImportIdentifier={onQuickImportIdentifier}
        onInvokeSkill={onInvokeSkill}
        researchSkills={researchSkills}
        quotedExcerpt={quotedExcerpt}
        onClearQuotedExcerpt={onClearQuotedExcerpt}
        onQuotedQuickAction={handleQuotedQuickAction}
        pastingUploadLabel={pastingUploadLabel}
        largePaste={largePaste}
        savingLargePaste={savingLargePaste}
        onComposerPaste={handleComposerPaste}
        onSaveLargePasteAsMd={handleSaveLargePasteAsMd}
        onDismissLargePaste={() => setLargePaste(null)}
        onSubmit={handleSubmit}
        onStop={handleStop}
        routingPreset={routingPreset}
        onChangeRoutingPreset={handleChangeRoutingPreset}
        costEstimate={costEstimate}
        costEstimateLoading={costEstimateLoading}
        onOverlaySideChange={setComposerOverlaySide}
        bannerSlot={(() => {
          const items: ComposerBannerItem[] = [];
          const usage = session?.usageSummary;
          if (usage && usage.budgetCapUsd && usage.budgetWarningTriggered) {
            const capKey = `${sessionId}:${usage.budgetCapUsd}:${usage.budgetExceeded ? 'ex' : 'warn'}`;
            if (usage.budgetExceeded || dismissedBudgetCapKey !== capKey) {
              const pct =
                usage.budgetUtilizationPct ??
                (usage.budgetUsedFraction !== null ? usage.budgetUsedFraction * 100 : 0);
              const rem =
                usage.budgetRemainingUsd ?? Math.max(0, usage.budgetCapUsd - usage.totalCostUsd);
              items.push({
                id: 'budget',
                priority: usage.budgetExceeded ? 1 : 4,
                tone: usage.budgetExceeded ? 'error' : 'warn',
                label: usage.budgetExceeded ? 'Budget cap reached' : 'Budget warning',
                content: (
                  <BudgetBurnDownBanner
                    inline
                    totalCostUsd={usage.totalCostUsd}
                    budgetCapUsd={usage.budgetCapUsd}
                    budgetRemainingUsd={rem}
                    utilizationPct={pct}
                    exceeded={usage.budgetExceeded}
                    isOrchestrating={isOrchestrating}
                    alreadyFast={routingPreset === 'fast'}
                    busyAction={budgetBusyAction}
                    onDowngradeFast={() => void handleBudgetAction('downgrade_fast')}
                    onRaiseCap={(nextCap) => void handleBudgetAction('raise_cap', nextCap)}
                    onStopRun={() => void handleBudgetAction('stop')}
                    onDismiss={() => setDismissedBudgetCapKey(capKey)}
                  />
                ),
              });
            }
          }

          if (childApprovals.length > 0) {
            items.push({
              id: 'child-approvals',
              priority: 2,
              tone: 'warn',
              label: `${childApprovals.length} subagent approval${childApprovals.length === 1 ? '' : 's'}`,
              content: (
                <ChildThreadApprovals
                  approvals={childApprovals}
                  onJumpToSubagent={(subagentId) => {
                    if (onOpenSubAgentInSidePane) {
                      onOpenSubAgentInSidePane(subagentId);
                    } else {
                      onOpenSubAgentChat?.(subagentId);
                    }
                  }}
                  onRespondToApproval={
                    onRespondToChildApproval
                      ? (item, decision, response) => {
                          if (!item.requestId) return;
                          return onRespondToChildApproval(
                            item.threadId,
                            item.requestId,
                            decision,
                            response,
                          );
                        }
                      : undefined
                  }
                />
              ),
            });
          }

          if (
            streamHealth &&
            (streamHealth.status === 'reconnecting' || streamHealth.status === 'degraded') &&
            onResyncStream
          ) {
            items.push({
              id: 'stream-health',
              priority: 3,
              tone: streamHealth.status === 'degraded' ? 'error' : 'warn',
              label: 'Connection status',
              content: (
                <StreamHealthBanner inline health={streamHealth} onResyncNow={onResyncStream} />
              ),
            });
          }

          if (visibleInterrupted && onResumeRun) {
            items.push({
              id: 'interrupted-run',
              priority: 5,
              tone: 'warn',
              label: 'Interrupted run',
              content: (
                <InterruptedRunBanner
                  inline
                  checkpoint={visibleInterrupted}
                  resuming={resumingRunId === visibleInterrupted.runId}
                  onResume={(runId) => void handleResumeCheckpoint(runId)}
                  onDismiss={(runId) =>
                    setDismissedRunIds((prev) => {
                      const next = new Set(prev);
                      next.add(runId);
                      return next;
                    })
                  }
                />
              ),
            });
          }

          if (pendingModelSwitch) {
            items.push({
              id: 'model-switch',
              priority: 6,
              tone: 'warn',
              label: 'Model context warning',
              content: (
                <ModelSwitchWarningStrip
                  inline
                  warning={pendingModelSwitch.warning}
                  targetModelLabel={pendingModelSwitch.label}
                  compacting={compacting}
                  onCompactAndSwitch={() => void handleCompactAndSwitch()}
                  onSwitchAnyway={() => {
                    const target = pendingModelSwitch.modelId;
                    setPendingModelSwitch(null);
                    onChangeModel(target);
                  }}
                  onDismiss={() => setPendingModelSwitch(null)}
                />
              ),
            });
          }

          if (compacting) {
            items.push({
              id: 'compacting',
              priority: 7,
              tone: 'accent',
              label: 'Compacting conversation',
              content: <CompactingBanner inline />,
            });
          }

          if (quotaBannerMsg) {
            items.push({
              id: 'quota',
              priority: 8,
              tone: 'warn',
              label: 'Storage notice',
              content: (
                <LongChatNoticeBanner
                  inline
                  tone="warn"
                  icon="storage"
                  message={quotaBannerMsg}
                  onDismiss={() => setQuotaBannerMsg(null)}
                />
              ),
            });
          }

          return items.length > 0 ? <ComposerBanner items={items} /> : null;
        })()}
        contextMeter={
          sessionId ? (
            <ContextMeter
              budgetData={contextBudget}
              fallbackUsedTokens={fallbackEstimate.usedTokens}
              fallbackLimit={fallbackEstimate.limit}
              loading={contextBudgetLoading}
              compacting={compacting}
              isRunActive={isOrchestrating}
              estimatedCostUsd={costEstimate?.highUsd ?? null}
              sessionCostUsd={session?.usageSummary?.totalCostUsd ?? null}
              budgetCapUsd={session?.usageSummary?.budgetCapUsd ?? null}
              onCompactNow={onCompactNow ? () => { void handleCompactNow(); } : undefined}
              onChangeThreshold={handleChangeThreshold}
              onOpenChange={setContextMeterOpen}
            />
          ) : undefined
        }
      />

      <PinnedMemoryDrawer
        open={pinnedDrawerOpen && Boolean(sessionId)}
        onClose={() => setPinnedDrawerOpen(false)}
        items={pinnedItems}
        totalTokens={pinnedTokens}
        loading={pinnedLoading}
        onAdd={handleAddPinned}
        onUpdate={handleUpdatePinned}
        onDelete={handleDeletePinned}
        onJumpToSeq={onJumpToSeq}
      />

      <AnimatePresence>
        {pinTargetMsg && sessionId && (
          <QuickPinModal
            initialTitle={
              (pinTargetMsg.text || pinTargetMsg.partialText || '')
                .replace(/\s+/g, ' ')
                .trim()
                .slice(0, 60) || 'Pinned turn'
            }
            initialContent={(pinTargetMsg.text || pinTargetMsg.partialText || '').trim()}
            sourceSeq={pinTargetMsg.seq ?? null}
            sourceMessageId={pinTargetMsg.id}
            onSave={handleAddPinned}
            onClose={() => setPinTargetMsg(null)}
          />
        )}
      </AnimatePresence>
    </section>
  );
});
