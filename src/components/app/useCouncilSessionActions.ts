import { useCallback } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import {
  councilClient,
  type CouncilUsage,
  type LibraryCollection,
  type LibraryDocument,
  type LibraryImportResult,
} from '../../council/client';
import { clearManuscriptDraft } from '../../council/manuscriptAutosave';
import { resolveComposerReasoningState } from '../../council/reasoningSupport';
import { removeComposerDraft } from '../InlineLibraryScopePopover';
import { validateUploadBatch } from '../chat/longChatHelpers';
import type {
  CouncilSession,
  CouncilSummary,
  MemberRole,
  ModelCatalogEntry,
  ModelCatalogMeta,
  ProviderRoutingMode,
  ProviderRoutingPolicy,
  ResearchMode,
  SessionUsageSummary,
  ThinkingLevelOption,
} from '../../council/types';
import type { ReportSurfaceMode } from '../ReportStudioView';
import type { RightPaneLayoutSize } from '../studio/studioTypes';
import type { StudioPanelMode, WorkspaceTab } from '../WorkspaceTabBar';
import type { ChatRoutingMode } from '../chat/types';
import { makeSessionTab } from './workspaceNavigation';

interface UseCouncilSessionActionsOptions {
  session: CouncilSession | null;
  applyServerUpdate: (incoming: CouncilSession, streamSeq?: number | null) => boolean;
  applySessionPatch: (
    councilId: string,
    updater: (prev: CouncilSession) => CouncilSession,
    streamSeq?: number | null,
  ) => void;
  clearSession: () => void;
  activeCouncilIdRef: React.RefObject<string>;
  setSessionUsage: Dispatch<SetStateAction<CouncilUsage | SessionUsageSummary | null>>;
  activeId: string;
  setActiveId: Dispatch<SetStateAction<string>>;
  isDraftNewChat: boolean;
  setIsDraftNewChat: Dispatch<SetStateAction<boolean>>;
  models: ModelCatalogEntry[];
  setModels: Dispatch<SetStateAction<ModelCatalogEntry[]>>;
  setCatalogMeta: Dispatch<SetStateAction<ModelCatalogMeta | null>>;
  selectedModel: string;
  setSelectedModel: Dispatch<SetStateAction<string>>;
  selectedThinking: ThinkingLevelOption;
  setSelectedThinking: Dispatch<SetStateAction<ThinkingLevelOption>>;
  selectedProvider: ProviderRoutingMode;
  setSelectedProvider: Dispatch<SetStateAction<ProviderRoutingMode>>;
  selectedResearchMode: ResearchMode;
  setChatSubmitting: Dispatch<SetStateAction<boolean>>;
  scopedDocIds: string[];
  setScopedDocIds: Dispatch<SetStateAction<string[]>>;
  libraryDocuments: LibraryDocument[];
  setVaultUploading: Dispatch<SetStateAction<boolean>>;
  setStudioOpen: Dispatch<SetStateAction<boolean>>;
  setStudioPanelMode: Dispatch<SetStateAction<StudioPanelMode>>;
  setReportSurfaceMode: Dispatch<SetStateAction<ReportSurfaceMode>>;
  setLayoutSize?: (size: RightPaneLayoutSize) => void;
  setSummaries: Dispatch<SetStateAction<CouncilSummary[]>>;
  setTabs: Dispatch<SetStateAction<WorkspaceTab[]>>;
  setActiveTabId: Dispatch<SetStateAction<string>>;
  setImportModalOpen: Dispatch<SetStateAction<boolean>>;
  setMonitorBusy: Dispatch<SetStateAction<boolean>>;
  setAuditBusy: Dispatch<SetStateAction<boolean>>;
  setWakeAllBusy: Dispatch<SetStateAction<boolean>>;
  setAllocateBusy: Dispatch<SetStateAction<boolean>>;
  openOrFocusTab: (tab: WorkspaceTab) => void;
  handleCloseTab: (tabId: string, opts?: { force?: boolean; silent?: boolean }) => void;
  refreshSummaries: () => Promise<CouncilSummary[]>;
  refreshLibrary: () => Promise<void>;
  showToast: (message: string, action?: { label: string; onClick: () => void }) => void;
}

export function useCouncilSessionActions({
  session,
  applyServerUpdate,
  applySessionPatch,
  clearSession,
  activeCouncilIdRef,
  setSessionUsage,
  activeId,
  setActiveId,
  isDraftNewChat,
  setIsDraftNewChat,
  models,
  setModels,
  setCatalogMeta,
  selectedModel,
  setSelectedModel,
  selectedThinking,
  setSelectedThinking,
  selectedProvider,
  setSelectedProvider,
  selectedResearchMode,
  setChatSubmitting,
  scopedDocIds,
  setScopedDocIds,
  libraryDocuments,
  setVaultUploading,
  setStudioOpen,
  setStudioPanelMode,
  setReportSurfaceMode,
  setLayoutSize,
  setSummaries,
  setTabs,
  setActiveTabId,
  setImportModalOpen,
  setMonitorBusy,
  setAuditBusy,
  setWakeAllBusy,
  setAllocateBusy,
  openOrFocusTab,
  handleCloseTab,
  refreshSummaries,
  refreshLibrary,
  showToast,
}: UseCouncilSessionActionsOptions) {
  const handleModelChange = useCallback(
    (model: string) => {
      const targetModel = models.find((m) => m.id === model);
      const resolved = resolveComposerReasoningState(targetModel?.reasoningSupport, selectedThinking);
      const nextThinking: ThinkingLevelOption = resolved.resetNeeded
        ? 'AUTO'
        : (resolved.effectiveValue as ThinkingLevelOption);
      setSelectedModel(model);
      setSelectedThinking(nextThinking);
      if (!isDraftNewChat && session) {
        councilClient
          .updateModelSettings(session.id, { model, thinkingLevel: nextThinking })
          .catch((err) => {
            showToast(err instanceof Error ? err.message : 'Unable to save model preference.');
          });
      }
    },
    [models, selectedThinking, isDraftNewChat, session, setSelectedModel, setSelectedThinking, showToast],
  );

  const handleThinkingChange = useCallback(
    (level: ThinkingLevelOption) => {
      setSelectedThinking(level);
      if (!isDraftNewChat && session) {
        councilClient
          .updateModelSettings(session.id, { model: selectedModel, thinkingLevel: level })
          .catch((err) => {
            showToast(err instanceof Error ? err.message : 'Unable to save thinking level.');
          });
      }
    },
    [isDraftNewChat, session, selectedModel, setSelectedThinking, showToast],
  );

  const handleProviderChange = useCallback(
    (provider: ProviderRoutingMode) => {
      setSelectedProvider(provider);
      if (!isDraftNewChat && session) {
        councilClient
          .updateProviderPolicy(session.id, { ...session.providerPolicy, mode: provider })
          .catch((err) => {
            showToast(err instanceof Error ? err.message : 'Unable to save search provider policy.');
          });
      }
    },
    [isDraftNewChat, session, setSelectedProvider, showToast],
  );

  const handleRenameSession = useCallback(
    async (id: string, title: string) => {
      const res = await councilClient.renameCouncil(id, title);
      const nextTitle = res.title || title;
      setSummaries((prev) => prev.map((s) => (s.id === id ? { ...s, title: nextTitle } : s)));
      if (activeCouncilIdRef.current === id) {
        applySessionPatch(id, (prev) => ({ ...prev, title: nextTitle }), res.streamSeq);
      }
      setTabs((prev) =>
        prev.map((t) =>
          t.kind === 'session' && t.councilId === id ? { ...t, title: nextTitle } : t,
        ),
      );
      showToast(`Renamed session to "${nextTitle}".`);
    },
    [activeCouncilIdRef, applySessionPatch, setSummaries, setTabs, showToast],
  );

  const handleDeleteSession = useCallback(
    async (id: string) => {
      await councilClient.deleteCouncil(id);
      // C-34: purge per-session composer and manuscript drafts on delete
      removeComposerDraft(id);
      clearManuscriptDraft(id);
      const remaining = await refreshSummaries();
      handleCloseTab(`session:${id}`, { force: true, silent: true });
      if (activeId === id) {
        if (remaining.length > 0) {
          setIsDraftNewChat(false);
          setActiveId(remaining[0].id);
        } else {
          setIsDraftNewChat(true);
          clearSession();
          setActiveId('');
        }
      }
      showToast('Deleted research session.');
    },
    [
      activeId,
      refreshSummaries,
      handleCloseTab,
      setIsDraftNewChat,
      setActiveId,
      clearSession,
      showToast,
    ],
  );

  const handleCreateBlankDocument = useCallback(async () => {
    try {
      const created = await councilClient.createCouncil({
        title: 'Untitled Document',
        researchBrief: 'Direct manuscript workspace',
        autoRun: false,
      });
      setIsDraftNewChat(false);
      setActiveId(created.id);
      applyServerUpdate(created, created.streamSeq);
      setStudioOpen(true);
      setStudioPanelMode('document');
      setReportSurfaceMode('document');
      setLayoutSize?.('full');
      openOrFocusTab(makeSessionTab(created.id, created.title));
      await refreshSummaries();
      showToast('Started a new full-width document.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to create blank document.');
    }
  }, [
    setIsDraftNewChat,
    setActiveId,
    applyServerUpdate,
    setStudioOpen,
    setStudioPanelMode,
    setReportSurfaceMode,
    setLayoutSize,
    openOrFocusTab,
    refreshSummaries,
    showToast,
  ]);

  const handleCreateBlankReport = handleCreateBlankDocument;

  const handleCreateCollection = useCallback(
    async (name: string) => {
      await councilClient.createLibraryCollection(name);
      await refreshLibrary();
      showToast(`Created folder "${name}".`);
    },
    [refreshLibrary, showToast],
  );

  const handleSendChatPrompt = useCallback(
    async (
      prompt: string,
      opts?: { forceNew?: boolean; scopedDocIds?: string[]; chatMode?: ChatRoutingMode },
    ) => {
      setChatSubmitting(true);
      try {
        const effectiveScope = opts?.scopedDocIds ?? scopedDocIds;
        const scopePayload = effectiveScope.length > 0 ? effectiveScope : undefined;
        const chatModePayload: ChatRoutingMode = opts?.chatMode ?? 'auto';
        const requestBody: Parameters<typeof councilClient.continueChat>[1] & {
          chatMode: ChatRoutingMode;
        } = {
          prompt,
          model: selectedModel,
          thinkingLevel: selectedThinking,
          providerMode: selectedProvider,
          researchMode: selectedResearchMode,
          scopedDocIds: scopePayload,
          chatMode: chatModePayload,
        };
        if (opts?.forceNew || isDraftNewChat || !session) {
          const created = await councilClient.startChatResearch(requestBody);
          setIsDraftNewChat(false);
          setActiveId(created.id);
          applyServerUpdate(created, created.streamSeq);
          setStudioOpen(true);
          setStudioPanelMode('document');
          setReportSurfaceMode('document');
          const nextTab = makeSessionTab(created.id, created.title);
          setTabs((prev) => {
            const draftIdx = prev.findIndex((t) => t.id === 'session:draft');
            if (draftIdx >= 0) {
              return prev.map((t, i) => (i === draftIdx ? nextTab : t));
            }
            if (prev.some((t) => t.id === nextTab.id)) return prev;
            return [...prev, nextTab];
          });
          setActiveTabId(nextTab.id);
          await refreshSummaries();
        } else {
          const originCouncilId = session.id;
          const updated = await councilClient.continueChat(originCouncilId, requestBody);
          // C-31: only apply update if the user is still viewing the origin session
          if (activeCouncilIdRef.current === originCouncilId) {
            applyServerUpdate(updated, updated.streamSeq);
            openOrFocusTab(makeSessionTab(updated.id, updated.title));
          }
          await refreshSummaries();
        }
      } finally {
        setChatSubmitting(false);
      }
    },
    [
      isDraftNewChat,
      session,
      selectedModel,
      selectedThinking,
      selectedProvider,
      selectedResearchMode,
      scopedDocIds,
      setChatSubmitting,
      setIsDraftNewChat,
      setActiveId,
      applyServerUpdate,
      activeCouncilIdRef,
      setStudioOpen,
      setStudioPanelMode,
      setReportSurfaceMode,
      setTabs,
      setActiveTabId,
      refreshSummaries,
      openOrFocusTab,
    ],
  );

  const handleStopRun = useCallback(async () => {
    if (!session) return;
    const originId = session.id;
    const updated = await councilClient.stopChatResearch(originId);
    if (activeCouncilIdRef.current === originId) {
      applyServerUpdate(updated, updated.streamSeq);
    }
    await refreshSummaries();
  }, [session, activeCouncilIdRef, applyServerUpdate, refreshSummaries]);

  const handleEditMessage = useCallback(
    async (messageId: string, prompt: string, opts?: { chatMode?: 'auto' | 'chat' | 'edit_report' | 'research' }) => {
      if (!session) return;
      const originId = session.id;
      const updated = await councilClient.editChatMessage(originId, messageId, {
        prompt,
        model: selectedModel,
        thinkingLevel: selectedThinking,
        providerMode: selectedProvider,
        researchMode: selectedResearchMode,
        chatMode: opts?.chatMode,
      });
      if (activeCouncilIdRef.current === originId) {
        applyServerUpdate(updated, updated.streamSeq);
      }
      await refreshSummaries();
    },
    [
      session,
      selectedModel,
      selectedThinking,
      selectedProvider,
      selectedResearchMode,
      activeCouncilIdRef,
      applyServerUpdate,
      refreshSummaries,
    ],
  );

  const handleRetryMessage = useCallback(
    async (messageId: string, opts?: { chatMode?: 'auto' | 'chat' | 'edit_report' | 'research' }) => {
      if (!session) return;
      const originId = session.id;
      const updated = await councilClient.retryChatMessage(originId, messageId, {
        model: selectedModel,
        thinkingLevel: selectedThinking,
        providerMode: selectedProvider,
        researchMode: selectedResearchMode,
        chatMode: opts?.chatMode,
      });
      if (activeCouncilIdRef.current === originId) {
        applyServerUpdate(updated, updated.streamSeq);
      }
      await refreshSummaries();
    },
    [
      session,
      selectedModel,
      selectedThinking,
      selectedProvider,
      selectedResearchMode,
      activeCouncilIdRef,
      applyServerUpdate,
      refreshSummaries,
    ],
  );

  const handleResumeRun = useCallback(
    async (runId: string) => {
      if (!session) return;
      const originId = session.id;
      const res = await councilClient.resumeRun(originId, runId);
      if (activeCouncilIdRef.current === originId) {
        applyServerUpdate(res.session, res.streamSeq);
      }
      showToast('Resumed interrupted research run.');
      await refreshSummaries();
    },
    [session, activeCouncilIdRef, applyServerUpdate, showToast, refreshSummaries],
  );

  const handleCompactNow = useCallback(
    async (opts?: { targetRatio?: number }) => {
      if (!session) return;
      const originId = session.id;
      const res = await councilClient.compactSession(originId, {
        model: selectedModel,
        branchId: session.activeBranchId || 'main',
        targetRatio: opts?.targetRatio,
        force: true,
      });
      if (!res.ok) {
        throw new Error(res.deferredReason || res.error || 'Compaction could not complete.');
      }
      if (activeCouncilIdRef.current === originId) {
        const fresh = await councilClient.getCouncil(originId);
        applyServerUpdate(fresh, res.streamSeq ?? fresh.streamSeq);
      }
      showToast(
        res.summary
          ? `Compacted turns #${res.summary.startSeq}–#${res.summary.endSeq}.`
          : 'Context compaction completed.',
      );
      return res;
    },
    [session, selectedModel, activeCouncilIdRef, applyServerUpdate, showToast],
  );

  const handleUpdateVisibleModels = useCallback(
    async (visibleModelIds: string[]) => {
      const res = await councilClient.updateVisibleModels(visibleModelIds);
      setModels(res.models);
      setCatalogMeta(res.catalogMeta);
      const nextVisible = res.models.filter((m) => m.visibleInChat);
      if (nextVisible.length > 0 && !nextVisible.some((m) => m.id === selectedModel)) {
        const fallbackModel = nextVisible[0];
        const resolved = resolveComposerReasoningState(
          fallbackModel.reasoningSupport,
          selectedThinking,
        );
        const nextThinking: ThinkingLevelOption = resolved.resetNeeded
          ? 'AUTO'
          : (resolved.effectiveValue as ThinkingLevelOption);
        setSelectedModel(fallbackModel.id);
        setSelectedThinking(nextThinking);
        if (!isDraftNewChat && session) {
          councilClient
            .updateModelSettings(session.id, {
              model: fallbackModel.id,
              thinkingLevel: nextThinking,
            })
            .catch((err) => {
              showToast(err instanceof Error ? err.message : 'Unable to save fallback model setting.');
            });
        }
      }
    },
    [
      selectedModel,
      selectedThinking,
      isDraftNewChat,
      session,
      setModels,
      setCatalogMeta,
      setSelectedModel,
      setSelectedThinking,
      showToast,
    ],
  );

  const handleSaveReport = useCallback(
    async (markdown: string, title?: string) => {
      if (!session) return;
      const originId = session.id;
      const res = await councilClient.saveReport(originId, { markdown, title });
      applySessionPatch(
        originId,
        (prev) => ({ ...prev, title: res.title, report: res.report }),
        res.streamSeq,
      );
      await refreshSummaries();
    },
    [session, applySessionPatch, refreshSummaries],
  );

  const handleSetBudget = useCallback(
    async (budgetUsd: number | null) => {
      if (!session) return;
      const originId = session.id;
      const res = await councilClient.setBudget(originId, budgetUsd);
      if (res.usage) {
        setSessionUsage(res.usage);
      } else {
        setSessionUsage((prev) =>
          prev ? { ...prev, budgetCapUsd: budgetUsd, budgetUsd } : prev,
        );
      }
      applySessionPatch(originId, (prev) => ({ ...prev, budgetCapUsd: budgetUsd }));
      showToast(
        budgetUsd != null
          ? `Session budget cap set to $${budgetUsd.toFixed(2)}.`
          : 'Session budget cap cleared.',
      );
    },
    [session, setSessionUsage, applySessionPatch, showToast],
  );

  const handleSendDirectSubAgentMessage = useCallback(
    async (agentName: string, text: string) => {
      if (!session) return;
      const originId = session.id;
      const target = session.members.find((m) => m.name === agentName);
      const channel = target?.channels[0] ?? 'main';
      const formatted = text.trim().toLowerCase().startsWith(`@${agentName.toLowerCase()}`)
        ? text.trim()
        : `@${agentName} ${text.trim()}`;
      const posted = await councilClient.postMessage(originId, { text: formatted, channel });
      if (activeCouncilIdRef.current === originId) {
        applySessionPatch(
          originId,
          (prev) => ({
            ...prev,
            boardSeq: Math.max(prev.boardSeq, posted.seq),
            board: prev.board.some((m) => m.seq === posted.seq)
              ? prev.board
              : [...prev.board, posted],
          }),
          posted.streamSeq,
        );
      }
      await councilClient.runPieceTurn(originId, agentName).catch((err) => {
        showToast(err instanceof Error ? err.message : `Unable to wake @${agentName}.`);
      });
      await refreshSummaries();
    },
    [session, activeCouncilIdRef, applySessionPatch, refreshSummaries, showToast],
  );

  const handleSpawnPiece = useCallback(
    async (payload: {
      name: string;
      role: MemberRole;
      brief: string;
      channels: string[];
      ownedSections?: string[];
      fork?: string;
      n?: number;
    }) => {
      if (!session) return;
      const originId = session.id;
      const res = await councilClient.spawnPiece(originId, payload);
      if (activeCouncilIdRef.current === originId && Array.isArray(res.pieces)) {
        applySessionPatch(
          originId,
          (prev) => {
            const byName = new Map(prev.members.map((m) => [m.name, m]));
            for (const piece of res.pieces) {
              if (piece?.name) byName.set(piece.name, piece);
            }
            return { ...prev, members: Array.from(byName.values()) };
          },
          res.streamSeq,
        );
      }
      showToast(`Spawned piece "${payload.name}" on #${payload.channels[0] ?? 'main'}.`);
    },
    [session, activeCouncilIdRef, applySessionPatch, showToast],
  );

  const handlePostMessage = useCallback(
    async (text: string, channel: string) => {
      if (!session) return;
      const originId = session.id;
      const posted = await councilClient.postMessage(originId, { text, channel });
      if (activeCouncilIdRef.current === originId) {
        applySessionPatch(
          originId,
          (prev) => ({
            ...prev,
            boardSeq: Math.max(prev.boardSeq, posted.seq),
            board: prev.board.some((m) => m.seq === posted.seq)
              ? prev.board
              : [...prev.board, posted],
          }),
          posted.streamSeq,
        );
      }
      await refreshSummaries();
    },
    [session, activeCouncilIdRef, applySessionPatch, refreshSummaries],
  );

  const handleCreateChannel = useCallback(
    async (channel: string, topic: string) => {
      if (!session) return;
      const originId = session.id;
      const res = await councilClient.manageChannel(originId, { op: 'create', channel, topic });
      if (activeCouncilIdRef.current === originId) {
        const cleanName = channel.trim().toLowerCase().replace(/^#/, '');
        applySessionPatch(
          originId,
          (prev) =>
            prev.channels.some((c) => c.name === cleanName)
              ? prev
              : {
                  ...prev,
                  channels: [
                    ...prev.channels,
                    {
                      name: cleanName,
                      topic: topic.trim() || 'Working channel',
                      createdAt: new Date().toISOString(),
                      createdBy: 'coordinator',
                      archived: false,
                    },
                  ],
                },
          res.streamSeq,
        );
      }
    },
    [session, activeCouncilIdRef, applySessionPatch],
  );

  const handleRelayFeedback = useCallback(
    async (feedback: string, isDefault: boolean) => {
      if (!session) return;
      const originId = session.id;
      const res = await councilClient.relayFeedback(originId, { feedback, isDefault });
      if (activeCouncilIdRef.current === originId) {
        applySessionPatch(
          originId,
          (prev) => ({
            ...prev,
            ...(res.view ? { view: res.view } : {}),
            ...(Array.isArray(res.prefs) ? { prefs: res.prefs } : {}),
            boardSeq: Math.max(prev.boardSeq, res.message.seq),
            board: prev.board.some((m) => m.seq === res.message.seq)
              ? prev.board
              : [...prev.board, res.message],
          }),
          res.streamSeq,
        );
      }
    },
    [session, activeCouncilIdRef, applySessionPatch],
  );

  const handleRunMonitorTick = useCallback(async () => {
    if (!session) return;
    const originId = session.id;
    setMonitorBusy(true);
    try {
      const res = await councilClient.runMonitorTick(originId);
      if (activeCouncilIdRef.current === originId && res.alertPost) {
        const alertPost = res.alertPost;
        applySessionPatch(originId, (prev) => ({
          ...prev,
          boardSeq: Math.max(prev.boardSeq, alertPost.seq),
          board: prev.board.some((m) => m.seq === alertPost.seq)
            ? prev.board
            : [...prev.board, alertPost],
        }));
      }
      showToast(`Monitor tick: ${res.decision.reason}`);
    } finally {
      setMonitorBusy(false);
    }
  }, [session, setMonitorBusy, activeCouncilIdRef, applySessionPatch, showToast]);

  const handleUpdateProviderPolicy = useCallback(
    async (policy: ProviderRoutingPolicy) => {
      if (!session) return;
      const originId = session.id;
      const res = await councilClient.updateProviderPolicy(originId, policy);
      if (activeCouncilIdRef.current === originId) {
        const nextPolicy = res.providerPolicy ?? policy;
        applySessionPatch(
          originId,
          (prev) => ({ ...prev, providerPolicy: nextPolicy }),
          res.streamSeq,
        );
        setSelectedProvider(nextPolicy.mode);
      }
    },
    [session, activeCouncilIdRef, applySessionPatch, setSelectedProvider],
  );

  const handleSwitchModel = useCallback(
    async (name: string, model: string) => {
      if (!session) return;
      const originId = session.id;
      const res = await councilClient.switchPieceModel(originId, name, model);
      if (activeCouncilIdRef.current === originId) {
        applySessionPatch(
          originId,
          (prev) => ({
            ...prev,
            members: prev.members.map((m) =>
              m.name === name ? (res.piece ?? { ...m, model }) : m,
            ),
          }),
          res.streamSeq,
        );
      }
    },
    [session, activeCouncilIdRef, applySessionPatch],
  );

  const handleRunTurn = useCallback(
    async (name: string) => {
      if (!session) return;
      await councilClient.runPieceTurn(session.id, name);
      showToast(`Woke ${name} for a live turn.`);
    },
    [session, showToast],
  );

  const handleKillPiece = useCallback(
    async (name: string) => {
      if (!session) return;
      const originId = session.id;
      const res = await councilClient.killPiece(originId, name);
      if (activeCouncilIdRef.current === originId) {
        const killedByName = new Map((res.killed ?? []).map((k) => [k.name, k]));
        applySessionPatch(
          originId,
          (prev) => ({
            ...prev,
            members: prev.members.map((m) => {
              const updated = killedByName.get(m.name);
              if (updated) return updated;
              return m.name === name ? { ...m, state: 'killed' } : m;
            }),
          }),
          res.streamSeq,
        );
      }
      showToast(`Retired ${name} permanently.`);
    },
    [session, activeCouncilIdRef, applySessionPatch, showToast],
  );

  const handleWakeAllPieces = useCallback(async () => {
    if (!session) return;
    const originId = session.id;
    setWakeAllBusy(true);
    try {
      const res = await councilClient.wakeAllPieces(originId);
      if (activeCouncilIdRef.current === originId) {
        applyServerUpdate(res.session, res.session.streamSeq);
      }
      showToast(
        res.woken.length > 0
          ? `Woke ${res.woken.length} specialist piece${res.woken.length === 1 ? '' : 's'} in parallel (${res.woken.join(', ')}).`
          : 'All eligible pieces are already active.',
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to wake council pieces.');
    } finally {
      setWakeAllBusy(false);
    }
  }, [session, setWakeAllBusy, activeCouncilIdRef, applyServerUpdate, showToast]);

  const handleAllocateModels = useCallback(async () => {
    if (!session) return;
    const originId = session.id;
    setAllocateBusy(true);
    try {
      const res = await councilClient.allocateSubAgentModels(originId, selectedModel);
      if (activeCouncilIdRef.current === originId) {
        applyServerUpdate(res.session, res.session.streamSeq);
      }
      showToast(res.plan.summary);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Unable to allocate sub-agent models.',
      );
    } finally {
      setAllocateBusy(false);
    }
  }, [session, selectedModel, setAllocateBusy, activeCouncilIdRef, applyServerUpdate, showToast]);

  const handleRunCitationAudit = useCallback(async () => {
    if (!session) return;
    const originId = session.id;
    setAuditBusy(true);
    try {
      const res = await councilClient.runCitationAuditPass(originId);
      if (activeCouncilIdRef.current === originId) {
        applyServerUpdate(res.session, res.session.streamSeq);
      }
      showToast(
        `Citation audit complete: ${res.verifiedCount}/${res.checkedCount} verified${res.flaggedCount > 0 ? `, ${res.flaggedCount} flagged for review` : ''}.`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Citation audit failed.');
    } finally {
      setAuditBusy(false);
    }
  }, [session, setAuditBusy, activeCouncilIdRef, applyServerUpdate, showToast]);

  const handleChatVaultUpload = useCallback(
    async (files: File[], options?: { scopeToPrompt?: boolean }) => {
      if (files.length === 0) return;
      const shouldScope = options?.scopeToPrompt ?? true;
      // C-33: validate batch size (max 5), file size (max 25 MB), ext/MIME before network upload
      const validation = validateUploadBatch(files);
      if (validation.errors.length > 0 && validation.validFiles.length === 0) {
        const msg = validation.errors.join(' · ');
        showToast(msg);
        throw new Error(msg);
      }
      if (validation.errors.length > 0) {
        showToast(validation.errors.join(' · '));
      }
      setVaultUploading(true);
      try {
        const res = await councilClient.uploadLibraryFiles(validation.validFiles, {
          councilId: shouldScope && !isDraftNewChat && session ? session.id : undefined,
        });
        const added = res.documents?.length ?? 0;
        if (added > 0) {
          await refreshLibrary();
          if (shouldScope) {
            setScopedDocIds((prev) =>
              Array.from(new Set([...prev, ...res.documents.map((d) => d.id)])),
            );
          }
          const firstName = res.documents[0]?.filename || res.documents[0]?.title || 'file';
          showToast(
            shouldScope
              ? added === 1
                ? `Attached & scoped ${firstName}`
                : `Attached & scoped ${added} files (${firstName} +${added - 1})`
              : added === 1
                ? `Saved ${firstName} to Library`
                : `Saved ${added} files to Library`,
          );
        }
        if (res.errors?.length > 0) {
          showToast(
            res.errors.map((e) => `${e.filename ?? e.input ?? 'file'}: ${e.error}`).join(' · '),
          );
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Unable to upload file.');
        throw err;
      } finally {
        setVaultUploading(false);
      }
    },
    [isDraftNewChat, session, setVaultUploading, refreshLibrary, setScopedDocIds, showToast],
  );

  const handleToggleScopeDocument = useCallback(
    (doc: LibraryDocument) => {
      setScopedDocIds((prev) => {
        if (prev.includes(doc.id)) {
          return prev.filter((id) => id !== doc.id);
        }
        return [...prev, doc.id];
      });
    },
    [setScopedDocIds],
  );

  const handleToggleScopeFolder = useCallback(
    (collection: LibraryCollection) => {
      const ids = libraryDocuments
        .filter((d) => d.collectionIds?.includes(collection.id))
        .map((d) => d.id);
      if (ids.length === 0) return;
      setScopedDocIds((prev) => {
        const prevSet = new Set(prev);
        const allScoped = ids.every((id) => prevSet.has(id));
        if (allScoped) {
          const removeSet = new Set(ids);
          return prev.filter((id) => !removeSet.has(id));
        }
        return Array.from(new Set([...prev, ...ids]));
      });
    },
    [libraryDocuments, setScopedDocIds],
  );

  const handleQuickImportIdentifier = useCallback(
    async (identifier: string) => {
      const res = await councilClient.importIdentifiers({
        text: identifier,
        councilId: !isDraftNewChat && session ? session.id : undefined,
      });
      const added = res.documents?.length ?? 0;
      if (added > 0) {
        await refreshLibrary();
        setScopedDocIds((prev) =>
          Array.from(new Set([...prev, ...res.documents.map((d) => d.id)])),
        );
        const firstTitle = res.documents[0]?.title || identifier;
        showToast(`Imported "${firstTitle}" into Library & scoped to chat.`);
      } else if (res.errors?.length > 0) {
        showToast(res.errors.map((e) => e.error).join(' · '));
      } else {
        showToast(`Could not resolve identifier "${identifier}".`);
      }
    },
    [isDraftNewChat, session, refreshLibrary, setScopedDocIds, showToast],
  );

  const handleImportedSources = useCallback(
    (result: LibraryImportResult, summary: string) => {
      void refreshLibrary();
      if (result.documents?.length > 0) {
        setScopedDocIds((prev) =>
          Array.from(new Set([...prev, ...result.documents.map((d) => d.id)])),
        );
      }
      showToast(summary);
      setImportModalOpen(false);
    },
    [refreshLibrary, setScopedDocIds, showToast, setImportModalOpen],
  );

  return {
    handleModelChange,
    handleThinkingChange,
    handleProviderChange,
    handleRenameSession,
    handleDeleteSession,
    handleCreateBlankDocument,
    handleCreateBlankReport,
    handleCreateCollection,
    handleSendChatPrompt,
    handleStopRun,
    handleEditMessage,
    handleRetryMessage,
    handleResumeRun,
    handleCompactNow,
    handleUpdateVisibleModels,
    handleSaveReport,
    handleSetBudget,
    handleSendDirectSubAgentMessage,
    handleSpawnPiece,
    handlePostMessage,
    handleCreateChannel,
    handleRelayFeedback,
    handleRunMonitorTick,
    handleUpdateProviderPolicy,
    handleSwitchModel,
    handleRunTurn,
    handleKillPiece,
    handleWakeAllPieces,
    handleAllocateModels,
    handleRunCitationAudit,
    handleChatVaultUpload,
    handleToggleScopeDocument,
    handleToggleScopeFolder,
    handleQuickImportIdentifier,
    handleImportedSources,
  };
}
