import { useCallback, useRef } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import {
  councilClient,
  type CouncilUsage,
  type LibraryCollection,
  type LibraryDocument,
  type LibraryImportResult,
} from '../../council/client';
import { resolveComposerReasoningState } from '../../council/reasoningSupport';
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
import type { StudioPanelMode, WorkspaceTab } from '../WorkspaceTabBar';
import type { ChatRoutingMode } from '../chat/types';
import { makeSessionTab } from './workspaceNavigation';

interface UseCouncilSessionActionsOptions {
  session: CouncilSession | null;
  setSession: Dispatch<SetStateAction<CouncilSession | null>>;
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
  setSession,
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
  const activeSessionIdRef = useRef(session?.id ?? '');
  activeSessionIdRef.current = session?.id ?? '';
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
          .catch(() => {});
      }
    },
    [models, selectedThinking, isDraftNewChat, session, setSelectedModel, setSelectedThinking],
  );

  const handleThinkingChange = useCallback(
    (level: ThinkingLevelOption) => {
      setSelectedThinking(level);
      if (!isDraftNewChat && session) {
        councilClient
          .updateModelSettings(session.id, { model: selectedModel, thinkingLevel: level })
          .catch(() => {});
      }
    },
    [isDraftNewChat, session, selectedModel, setSelectedThinking],
  );

  const handleProviderChange = useCallback(
    (provider: ProviderRoutingMode) => {
      setSelectedProvider(provider);
      if (!isDraftNewChat && session) {
        councilClient
          .updateProviderPolicy(session.id, { ...session.providerPolicy, mode: provider })
          .catch(() => {});
      }
    },
    [isDraftNewChat, session, setSelectedProvider],
  );

  const handleRenameSession = useCallback(
    async (id: string, title: string) => {
      await councilClient.renameCouncil(id, title);
      setSummaries((prev) => prev.map((s) => (s.id === id ? { ...s, title } : s)));
      if (session?.id === id) {
        setSession((prev) => (prev ? { ...prev, title } : prev));
      }
      setTabs((prev) =>
        prev.map((t) => (t.kind === 'session' && t.councilId === id ? { ...t, title } : t)),
      );
      showToast(`Renamed session to "${title}".`);
    },
    [session?.id, setSummaries, setSession, setTabs, showToast],
  );

  const handleDeleteSession = useCallback(
    async (id: string) => {
      await councilClient.deleteCouncil(id);
      const remaining = await refreshSummaries();
      handleCloseTab(`session:${id}`, { force: true, silent: true });
      if (activeId === id) {
        if (remaining.length > 0) {
          setIsDraftNewChat(false);
          setActiveId(remaining[0].id);
        } else {
          setIsDraftNewChat(true);
          setSession(null);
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
      setSession,
      showToast,
    ],
  );

  const handleCreateBlankReport = useCallback(async () => {
    try {
      const created = await councilClient.createCouncil({
        title: 'Untitled Report',
        researchBrief: 'Direct manuscript workspace',
        autoRun: false,
      });
      setIsDraftNewChat(false);
      setActiveId(created.id);
      setSession(created);
      setStudioOpen(true);
      setStudioPanelMode('document');
      setReportSurfaceMode('document');
      openOrFocusTab(makeSessionTab(created.id, created.title));
      await refreshSummaries();
      showToast('Created blank report studio.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to create blank report.');
    }
  }, [
    setIsDraftNewChat,
    setActiveId,
    setSession,
    setStudioOpen,
    setStudioPanelMode,
    setReportSurfaceMode,
    openOrFocusTab,
    refreshSummaries,
    showToast,
  ]);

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
          setSession(created);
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
          const targetSessionId = session.id;
          const updated = await councilClient.continueChat(targetSessionId, requestBody);
          if (activeSessionIdRef.current === targetSessionId) {
            setSession(updated);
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
      setSession,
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
    const targetSessionId = session.id;
    const updated = await councilClient.stopChatResearch(targetSessionId);
    if (activeSessionIdRef.current === targetSessionId) {
      setSession(updated);
    }
    await refreshSummaries();
  }, [session, setSession, refreshSummaries]);

  const handleEditMessage = useCallback(
    async (messageId: string, prompt: string, opts?: { chatMode?: 'auto' | 'chat' | 'edit_report' | 'research' }) => {
      if (!session) return;
      const targetSessionId = session.id;
      const updated = await councilClient.editChatMessage(targetSessionId, messageId, {
        prompt,
        model: selectedModel,
        thinkingLevel: selectedThinking,
        providerMode: selectedProvider,
        researchMode: selectedResearchMode,
        chatMode: opts?.chatMode,
      });
      if (activeSessionIdRef.current === targetSessionId) {
        setSession(updated);
      }
      await refreshSummaries();
    },
    [
      session,
      selectedModel,
      selectedThinking,
      selectedProvider,
      selectedResearchMode,
      setSession,
      refreshSummaries,
    ],
  );

  const handleRetryMessage = useCallback(
    async (messageId: string, opts?: { chatMode?: 'auto' | 'chat' | 'edit_report' | 'research' }) => {
      if (!session) return;
      const targetSessionId = session.id;
      const updated = await councilClient.retryChatMessage(targetSessionId, messageId, {
        model: selectedModel,
        thinkingLevel: selectedThinking,
        providerMode: selectedProvider,
        researchMode: selectedResearchMode,
        chatMode: opts?.chatMode,
      });
      if (activeSessionIdRef.current === targetSessionId) {
        setSession(updated);
      }
      await refreshSummaries();
    },
    [
      session,
      selectedModel,
      selectedThinking,
      selectedProvider,
      selectedResearchMode,
      setSession,
      refreshSummaries,
    ],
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
            .catch(() => {});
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
    ],
  );

  const handleSaveReport = useCallback(
    async (markdown: string, title?: string) => {
      if (!session) return;
      const targetSessionId = session.id;
      const res = await councilClient.saveReport(targetSessionId, { markdown, title });
      if (activeSessionIdRef.current === targetSessionId) {
        setSession((prev) => (prev && prev.id === targetSessionId ? { ...prev, title: res.title, report: res.report } : prev));
      }
      await refreshSummaries();
    },
    [session, setSession, refreshSummaries],
  );

  const handleSetBudget = useCallback(
    async (budgetUsd: number | null) => {
      if (!session) return;
      const targetSessionId = session.id;
      const res = await councilClient.setBudget(targetSessionId, budgetUsd);
      if (activeSessionIdRef.current !== targetSessionId) return;
      if (res.usage) {
        setSessionUsage(res.usage);
      } else {
        setSessionUsage((prev) =>
          prev ? { ...prev, budgetCapUsd: budgetUsd, budgetUsd } : prev,
        );
      }
      setSession((prev) => (prev && prev.id === targetSessionId ? { ...prev, budgetCapUsd: budgetUsd } : prev));
      showToast(
        budgetUsd != null
          ? `Session budget cap set to $${budgetUsd.toFixed(2)}.`
          : 'Session budget cap cleared.',
      );
    },
    [session, setSessionUsage, setSession, showToast],
  );

  const handleSendDirectSubAgentMessage = useCallback(
    async (agentName: string, text: string) => {
      if (!session) return;
      const target = session.members.find((m) => m.name === agentName);
      const channel = target?.channels[0] ?? 'main';
      const formatted = text.trim().toLowerCase().startsWith(`@${agentName.toLowerCase()}`)
        ? text.trim()
        : `@${agentName} ${text.trim()}`;
      const targetSessionId = session.id;
      await councilClient.postMessage(targetSessionId, { text: formatted, channel });
      await councilClient.runPieceTurn(targetSessionId, agentName).catch(() => {});
      const fresh = await councilClient.getCouncil(targetSessionId);
      if (activeSessionIdRef.current === targetSessionId) {
        setSession(fresh);
      }
      await refreshSummaries();
    },
    [session, setSession, refreshSummaries],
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
      const targetSessionId = session.id;
      await councilClient.spawnPiece(targetSessionId, payload);
      const fresh = await councilClient.getCouncil(targetSessionId);
      if (activeSessionIdRef.current !== targetSessionId) return;
      setSession(fresh);
      showToast(`Spawned piece "${payload.name}" on #${payload.channels[0] ?? 'main'}.`);
    },
    [session, setSession, showToast],
  );

  const handlePostMessage = useCallback(
    async (text: string, channel: string) => {
      if (!session) return;
      const targetSessionId = session.id;
      await councilClient.postMessage(targetSessionId, { text, channel });
      const fresh = await councilClient.getCouncil(targetSessionId);
      if (activeSessionIdRef.current === targetSessionId) {
        setSession(fresh);
      }
      await refreshSummaries();
    },
    [session, setSession, refreshSummaries],
  );

  const handleCreateChannel = useCallback(
    async (channel: string, topic: string) => {
      if (!session) return;
      const targetSessionId = session.id;
      await councilClient.manageChannel(targetSessionId, { op: 'create', channel, topic });
      const fresh = await councilClient.getCouncil(targetSessionId);
      if (activeSessionIdRef.current === targetSessionId) {
        setSession(fresh);
      }
    },
    [session, setSession],
  );

  const handleRelayFeedback = useCallback(
    async (feedback: string, isDefault: boolean) => {
      if (!session) return;
      const targetSessionId = session.id;
      await councilClient.relayFeedback(targetSessionId, { feedback, isDefault });
      const fresh = await councilClient.getCouncil(targetSessionId);
      if (activeSessionIdRef.current === targetSessionId) {
        setSession(fresh);
      }
    },
    [session, setSession],
  );

  const handleRunMonitorTick = useCallback(async () => {
    if (!session) return;
    const targetSessionId = session.id;
    setMonitorBusy(true);
    try {
      const res = await councilClient.runMonitorTick(targetSessionId);
      const fresh = await councilClient.getCouncil(targetSessionId);
      if (activeSessionIdRef.current !== targetSessionId) return;
      setSession(fresh);
      showToast(`Monitor tick: ${res.decision.reason}`);
    } finally {
      setMonitorBusy(false);
    }
  }, [session, setMonitorBusy, setSession, showToast]);

  const handleUpdateProviderPolicy = useCallback(
    async (policy: ProviderRoutingPolicy) => {
      if (!session) return;
      const targetSessionId = session.id;
      await councilClient.updateProviderPolicy(targetSessionId, policy);
      const fresh = await councilClient.getCouncil(targetSessionId);
      if (activeSessionIdRef.current !== targetSessionId) return;
      setSession(fresh);
      setSelectedProvider(fresh.providerPolicy.mode);
    },
    [session, setSession, setSelectedProvider],
  );

  const handleSwitchModel = useCallback(
    async (name: string, model: string) => {
      if (!session) return;
      const targetSessionId = session.id;
      await councilClient.switchPieceModel(targetSessionId, name, model);
      const fresh = await councilClient.getCouncil(targetSessionId);
      if (activeSessionIdRef.current === targetSessionId) {
        setSession(fresh);
      }
    },
    [session, setSession],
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
      const targetSessionId = session.id;
      await councilClient.killPiece(targetSessionId, name);
      const fresh = await councilClient.getCouncil(targetSessionId);
      if (activeSessionIdRef.current !== targetSessionId) return;
      setSession(fresh);
      showToast(`Retired ${name} permanently.`);
    },
    [session, setSession, showToast],
  );

  const handleWakeAllPieces = useCallback(async () => {
    if (!session) return;
    const targetSessionId = session.id;
    setWakeAllBusy(true);
    try {
      const res = await councilClient.wakeAllPieces(targetSessionId);
      if (activeSessionIdRef.current !== targetSessionId) return;
      setSession(res.session);
      showToast(
        res.woken.length > 0
          ? `Woke ${res.woken.length} specialist piece${res.woken.length === 1 ? '' : 's'} in parallel (${res.woken.join(', ')}).`
          : 'All eligible pieces are already active.',
      );
    } catch (err) {
      if (activeSessionIdRef.current === targetSessionId) {
        showToast(err instanceof Error ? err.message : 'Unable to wake council pieces.');
      }
    } finally {
      setWakeAllBusy(false);
    }
  }, [session, setWakeAllBusy, setSession, showToast]);

  const handleAllocateModels = useCallback(async () => {
    if (!session) return;
    const targetSessionId = session.id;
    setAllocateBusy(true);
    try {
      const res = await councilClient.allocateSubAgentModels(targetSessionId, selectedModel);
      if (activeSessionIdRef.current !== targetSessionId) return;
      setSession(res.session);
      showToast(res.plan.summary);
    } catch (err) {
      if (activeSessionIdRef.current === targetSessionId) {
        showToast(
          err instanceof Error ? err.message : 'Unable to allocate sub-agent models.',
        );
      }
    } finally {
      setAllocateBusy(false);
    }
  }, [session, selectedModel, setAllocateBusy, setSession, showToast]);

  const handleRunCitationAudit = useCallback(async () => {
    if (!session) return;
    const targetSessionId = session.id;
    setAuditBusy(true);
    try {
      const res = await councilClient.runCitationAuditPass(targetSessionId);
      if (activeSessionIdRef.current !== targetSessionId) return;
      setSession(res.session);
      showToast(
        `Citation audit complete: ${res.verifiedCount}/${res.checkedCount} verified${res.flaggedCount > 0 ? `, ${res.flaggedCount} flagged for review` : ''}.`,
      );
    } catch (err) {
      if (activeSessionIdRef.current === targetSessionId) {
        showToast(err instanceof Error ? err.message : 'Citation audit failed.');
      }
    } finally {
      setAuditBusy(false);
    }
  }, [session, setAuditBusy, setSession, showToast]);

  const handleChatVaultUpload = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      setVaultUploading(true);
      try {
        const res = await councilClient.uploadLibraryFiles(files, {
          councilId: !isDraftNewChat && session ? session.id : undefined,
        });
        const added = res.documents?.length ?? 0;
        if (added > 0) {
          await refreshLibrary();
          setScopedDocIds((prev) =>
            Array.from(new Set([...prev, ...res.documents.map((d) => d.id)])),
          );
          const firstName = res.documents[0]?.filename || res.documents[0]?.title || 'file';
          showToast(
            added === 1
              ? `Added & scoped ${firstName}`
              : `Added & scoped ${added} files (${firstName} +${added - 1})`,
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
    handleCreateBlankReport,
    handleCreateCollection,
    handleSendChatPrompt,
    handleStopRun,
    handleEditMessage,
    handleRetryMessage,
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
