import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUpRight,
  BookOpen,
  Command,
  MessageSquare,
  Moon,
  PanelLeftOpen,
  Sun,
  X,
} from 'lucide-react';
import type {
  CouncilMember,
  CouncilSession,
  CouncilSummary,
  LlmProviderStatus,
  MemberRole,
  ModelCatalogEntry,
  ModelCatalogMeta,
  ProviderKeySummary,
  ProviderRoutingMode,
  ProviderRoutingPolicy,
  ResearchMode,
  ResearchProviderStatus,
  ThinkingLevelOption,
} from './council/types';
import { councilClient, type ProvidersSnapshotResponse } from './council/client';
import type { VaultWorkspaceState } from './council/ragCore';
import { resolveComposerReasoningState } from './council/reasoningSupport';
import {
  applyCouncilTheme,
  COUNCIL_THEMES,
  loadSavedTheme,
  type CouncilTheme,
} from './design/theme';
import { COUNCIL_MOTION } from './design/motion';
import { isEditableTarget, resolveViewShortcut } from './design/keyboard';
import { CouncilLogo } from './components/CouncilLogo';
import { ChatPane } from './components/ChatPane';
import {
  ReportStudioView,
  type ReportSurfaceMode,
  type RightPaneLayoutSize,
} from './components/ReportStudioView';
import type { CommandPaletteAction } from './components/CommandPalette';

const KnowledgeVaultView = lazy(() =>
  import('./components/KnowledgeVaultView').then((m) => ({ default: m.KnowledgeVaultView })),
);
const OverviewView = lazy(() =>
  import('./components/OverviewView').then((m) => ({ default: m.OverviewView })),
);
const BoardView = lazy(() =>
  import('./components/BoardView').then((m) => ({ default: m.BoardView })),
);
const ProvidersView = lazy(() =>
  import('./components/ProvidersView').then((m) => ({ default: m.ProvidersView })),
);
const PieceInspectorDrawer = lazy(() =>
  import('./components/PieceInspectorDrawer').then((m) => ({ default: m.PieceInspectorDrawer })),
);
const SpawnPieceModal = lazy(() =>
  import('./components/Modals').then((m) => ({ default: m.SpawnPieceModal })),
);
const CommandPalette = lazy(() =>
  import('./components/CommandPalette').then((m) => ({ default: m.CommandPalette })),
);
const SubAgentChatView = lazy(() =>
  import('./components/SubAgentChatView').then((m) => ({ default: m.SubAgentChatView })),
);

function WorkspaceViewFallback({ label }: { label: string }) {
  return (
    <div className="flex-1 min-h-0 flex items-center justify-center bg-desk p-8">
      <div className="inline-flex items-center gap-2.5 rounded-xl border border-hairline bg-paper px-4 py-2.5 shadow-[var(--shadow-paper)]">
        <span className="h-2 w-2 rounded-full bg-accent" aria-hidden="true" />
        <span className="font-mono text-[11.5px] uppercase tracking-[0.06em] text-ink-muted">
          Loading {label}
        </span>
      </div>
    </div>
  );
}

type RightTab = 'report' | 'agents' | 'vault' | 'overview' | 'board' | 'sources';

const RIGHT_TABS: Array<{ id: RightTab; label: string; shortcut: string }> = [
  { id: 'report', label: 'Report', shortcut: '1' },
  { id: 'agents', label: 'Sub-Agents', shortcut: '' },
  { id: 'vault', label: 'Vault', shortcut: '4' },
  { id: 'overview', label: 'Overview', shortcut: '5' },
  { id: 'board', label: 'Board', shortcut: '6' },
  { id: 'sources', label: 'Sources', shortcut: '7' },
];

export default function App() {
  const [theme, setTheme] = useState<CouncilTheme>(() => loadSavedTheme());
  const [rightTab, setRightTab] = useState<RightTab>('report');
  const [reportSurfaceMode, setReportSurfaceMode] = useState<ReportSurfaceMode>('document');
  const [readingMode, setReadingMode] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [mobileFocus, setMobileFocus] = useState<'chat' | 'workspace'>('chat');

  const [summaries, setSummaries] = useState<CouncilSummary[]>([]);
  const [activeId, setActiveId] = useState<string>('ai-grid-2026');
  const [isDraftNewChat, setIsDraftNewChat] = useState(false);
  const [session, setSession] = useState<CouncilSession | null>(null);

  const [providers, setProviders] = useState<ResearchProviderStatus[]>([]);
  const [llmProviders, setLlmProviders] = useState<LlmProviderStatus[]>([]);
  const [apiKeys, setApiKeys] = useState<ProviderKeySummary[]>([]);
  const [models, setModels] = useState<ModelCatalogEntry[]>([]);
  const [catalogMeta, setCatalogMeta] = useState<ModelCatalogMeta | null>(null);
  const [catalogRefreshing, setCatalogRefreshing] = useState(false);

  const [selectedModel, setSelectedModel] = useState<string>('gemini-4-hydrogen');
  const [selectedThinking, setSelectedThinking] = useState<ThinkingLevelOption>('AUTO');
  const [selectedProvider, setSelectedProvider] = useState<ProviderRoutingMode>('auto');
  const [selectedResearchMode, setSelectedResearchMode] = useState<ResearchMode>('deep');
  const [chatSubmitting, setChatSubmitting] = useState(false);

  const [chatWidthPct, setChatWidthPct] = useState<number>(36);
  const [layoutSize, setLayoutSize] = useState<RightPaneLayoutSize>('split');
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const splitContainerRef = useRef<HTMLDivElement>(null);

  const [selectedChannel, setSelectedChannel] = useState<string>('*');
  const [highlightedSeq, setHighlightedSeq] = useState<number | null>(null);
  const [inspectedPieceName, setInspectedPieceName] = useState<string | null>(null);
  const [activeSubAgentName, setActiveSubAgentName] = useState<string | null>(null);
  const [showSpawnModal, setShowSpawnModal] = useState(false);
  const [monitorBusy, setMonitorBusy] = useState(false);
  const [auditBusy, setAuditBusy] = useState(false);
  const [wakeAllBusy, setWakeAllBusy] = useState(false);
  const [allocateBusy, setAllocateBusy] = useState(false);
  const [vaultState, setVaultState] = useState<VaultWorkspaceState | null>(null);
  const [vaultUploading, setVaultUploading] = useState(false);
  const [bannerNotice, setBannerNotice] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const rightScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    applyCouncilTheme(theme);
  }, [theme]);

  const refreshSummaries = useCallback(async () => {
    const res = await councilClient.listCouncils();
    setSummaries(res.councils);
    return res.councils;
  }, []);

  const applyProvidersSnapshot = useCallback((snapshot: ProvidersSnapshotResponse) => {
    setProviders(snapshot.providers);
    setLlmProviders(snapshot.llmProviders ?? []);
    setApiKeys(snapshot.apiKeys ?? []);
    setModels(snapshot.models);
    setCatalogMeta(snapshot.catalogMeta);
  }, []);

  const refreshCatalog = useCallback(
    async (force = false) => {
      setCatalogRefreshing(true);
      try {
        const providersRes = await councilClient.getProviders(force);
        applyProvidersSnapshot(providersRes);
      } finally {
        setCatalogRefreshing(false);
      }
    },
    [applyProvidersSnapshot],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [councilsRes, providersRes] = await Promise.all([
          councilClient.listCouncils(),
          councilClient.getProviders(false),
        ]);
        if (cancelled) return;
        setSummaries(councilsRes.councils);
        applyProvidersSnapshot(providersRes);

        if (councilsRes.councils.length > 0) {
          const preferred =
            councilsRes.councils.find((c) => c.id === 'ai-grid-2026')?.id ??
            councilsRes.councils[0].id;
          setActiveId(preferred);
        } else {
          setIsDraftNewChat(true);
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Failed to connect to /council server.');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!activeId) return;
    let cancelled = false;

    councilClient
      .getCouncil(activeId)
      .then((data) => {
        if (!cancelled) {
          setSession(data);
          setSelectedModel(data.defaultModel || 'gemini-4-hydrogen');
          setSelectedThinking(data.defaultThinkingLevel || 'AUTO');
          setSelectedProvider(data.providerPolicy?.mode ?? 'auto');
          if (data.researchMode) {
            setSelectedResearchMode(data.researchMode);
          }
          setLoadError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Unable to load workspace.');
        }
      });

    councilClient
      .getVault(activeId)
      .then((vault) => {
        if (!cancelled) setVaultState(vault);
      })
      .catch(() => {
        if (!cancelled) setVaultState(null);
      });

    const unsubscribe = councilClient.subscribeStream(activeId, (updated) => {
      if (!cancelled) {
        setSession(updated);
        setSummaries((prev) =>
          prev.map((item) =>
            item.id === updated.id
              ? {
                  ...item,
                  title: updated.title,
                  status: updated.status,
                  orchestrationStage: updated.orchestrationStage,
                  updatedAt: updated.updatedAt,
                  memberCount: updated.members.filter((m) => m.state !== 'killed').length,
                  boardSeq: updated.boardSeq,
                  wordCount: updated.report.wordCount,
                }
              : item,
          ),
        );
      }
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [activeId]);

  useEffect(() => {
    if (rightScrollRef.current && rightTab !== 'board') {
      rightScrollRef.current.scrollTop = 0;
    }
  }, [rightTab]);

  useEffect(() => {
    if (!isDraggingSplit) return;
    const handlePointerMove = (e: PointerEvent) => {
      const container = splitContainerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;
      const rawPct = ((e.clientX - rect.left) / rect.width) * 100;
      const clamped = Math.min(60, Math.max(25, rawPct));
      setChatWidthPct(clamped);
      setLayoutSize(clamped <= 31 ? 'wide' : 'split');
    };
    const handlePointerUp = () => {
      setIsDraggingSplit(false);
    };
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };
  }, [isDraggingSplit]);

  const handleLayoutSizeChange = useCallback((size: RightPaneLayoutSize) => {
    setLayoutSize(size);
    if (size === 'split') setChatWidthPct(36);
    else if (size === 'wide') setChatWidthPct(28);
  }, []);

  const handleSelectSession = useCallback((id: string) => {
    setIsDraftNewChat(false);
    setActiveId(id);
    setHighlightedSeq(null);
    setRightTab('report');
  }, []);

  const navigateToTab = useCallback(
    (tab: RightTab, reportMode?: ReportSurfaceMode) => {
      if (isDraftNewChat && tab !== 'report' && summaries.length > 0) {
        setIsDraftNewChat(false);
        if (!session) {
          handleSelectSession(summaries[0].id);
        }
      }
      if (tab !== 'report') {
        setReadingMode(false);
      }
      if (reportMode) {
        setReportSurfaceMode(reportMode);
      }
      setRightTab(tab);
      setMobileFocus('workspace');
    },
    [isDraftNewChat, summaries, session, handleSelectSession],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen((prev) => !prev);
        return;
      }

      if (e.key === 'Escape') {
        if (commandOpen) {
          setCommandOpen(false);
          return;
        }
        if (showSpawnModal) {
          setShowSpawnModal(false);
          return;
        }
        if (inspectedPieceName) {
          setInspectedPieceName(null);
          return;
        }
        if (readingMode) {
          setReadingMode(false);
          return;
        }
        return;
      }

      if (commandOpen || showSpawnModal || e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }

      if (isEditableTarget(e.target)) {
        return;
      }

      const shortcut = resolveViewShortcut(e.key);
      if (shortcut) {
        e.preventDefault();
        navigateToTab(shortcut.view, shortcut.reportMode);
        return;
      }

      if (e.key === '/') {
        const searchEl = document.querySelector<HTMLInputElement>(
          '[data-testid="right-workspace-pane"] [data-search-input="true"]',
        );
        if (searchEl) {
          e.preventDefault();
          searchEl.focus();
          searchEl.select();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [commandOpen, showSpawnModal, inspectedPieceName, readingMode, navigateToTab]);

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
    [models, selectedThinking, isDraftNewChat, session],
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
    [isDraftNewChat, session, selectedModel],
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
    [isDraftNewChat, session],
  );

  const handleStartNewChat = useCallback(() => {
    setReadingMode(false);
    setIsDraftNewChat(true);
    setRightTab('report');
    setReportSurfaceMode('document');
    setLayoutSize('split');
    setChatWidthPct(40);
    setMobileFocus('chat');
  }, []);

  const handleSendChatPrompt = useCallback(
    async (prompt: string) => {
      setChatSubmitting(true);
      try {
        if (isDraftNewChat || !session) {
          const created = await councilClient.startChatResearch({
            prompt,
            model: selectedModel,
            thinkingLevel: selectedThinking,
            providerMode: selectedProvider,
            researchMode: selectedResearchMode,
          });
          setIsDraftNewChat(false);
          setActiveId(created.id);
          setSession(created);
          setRightTab('report');
          await refreshSummaries();
        } else {
          const updated = await councilClient.continueChat(session.id, {
            prompt,
            model: selectedModel,
            thinkingLevel: selectedThinking,
            providerMode: selectedProvider,
            researchMode: selectedResearchMode,
          });
          setSession(updated);
          setRightTab('report');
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
      refreshSummaries,
    ],
  );

  const handleStopRun = useCallback(async () => {
    if (!session) return;
    const updated = await councilClient.stopChatResearch(session.id);
    setSession(updated);
    await refreshSummaries();
  }, [session, refreshSummaries]);

  const handleEditMessage = useCallback(
    async (messageId: string, prompt: string) => {
      if (!session) return;
      const updated = await councilClient.editChatMessage(session.id, messageId, {
        prompt,
        model: selectedModel,
        thinkingLevel: selectedThinking,
        providerMode: selectedProvider,
        researchMode: selectedResearchMode,
      });
      setSession(updated);
      setRightTab('report');
      await refreshSummaries();
    },
    [
      session,
      selectedModel,
      selectedThinking,
      selectedProvider,
      selectedResearchMode,
      refreshSummaries,
    ],
  );

  const handleRetryMessage = useCallback(
    async (messageId: string) => {
      if (!session) return;
      const updated = await councilClient.retryChatMessage(session.id, messageId, {
        model: selectedModel,
        thinkingLevel: selectedThinking,
        providerMode: selectedProvider,
        researchMode: selectedResearchMode,
      });
      setSession(updated);
      setRightTab('report');
      await refreshSummaries();
    },
    [
      session,
      selectedModel,
      selectedThinking,
      selectedProvider,
      selectedResearchMode,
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
    [selectedModel, selectedThinking, isDraftNewChat, session],
  );

  const handleSaveReport = useCallback(
    async (markdown: string, title?: string) => {
      if (!session) return;
      const res = await councilClient.saveReport(session.id, { markdown, title });
      setSession((prev) => (prev ? { ...prev, title: res.title, report: res.report } : prev));
      await refreshSummaries();
    },
    [session, refreshSummaries],
  );

  const handleOpenReport = useCallback(() => navigateToTab('report', 'document'), [navigateToTab]);
  const handleOpenOverview = useCallback(() => navigateToTab('overview'), [navigateToTab]);
  const handleOpenBoard = useCallback(() => navigateToTab('board'), [navigateToTab]);
  const handleOpenSources = useCallback(() => navigateToTab('sources'), [navigateToTab]);
  const handleOpenVault = useCallback(() => navigateToTab('vault'), [navigateToTab]);
  const handleOpenSpawnModal = useCallback(() => setShowSpawnModal(true), []);
  const handleCloseCommand = useCallback(() => setCommandOpen(false), []);
  const handleClosePieceDrawer = useCallback(() => setInspectedPieceName(null), []);
  const handleCloseSpawnModal = useCallback(() => setShowSpawnModal(false), []);
  const handleModelsUpdated = useCallback(
    (nextModels: ModelCatalogEntry[], nextMeta: ModelCatalogMeta) => {
      setModels(nextModels);
      setCatalogMeta(nextMeta);
    },
    [],
  );
  const handleAskInCouncilChat = useCallback(
    (prompt: string) => {
      void handleSendChatPrompt(prompt);
    },
    [handleSendChatPrompt],
  );

  const handleJumpToSeq = useCallback((seq: number) => {
    setReadingMode(false);
    setSelectedChannel('*');
    setHighlightedSeq(seq);
    setRightTab('board');
    setMobileFocus('workspace');
  }, []);

  const handleOpenPieceByName = useCallback((name: string) => {
    setInspectedPieceName(name);
  }, []);

  const handleOpenSubAgentChat = useCallback(
    (agentName?: string) => {
      if (isDraftNewChat && summaries.length > 0) {
        setIsDraftNewChat(false);
        if (!session) {
          handleSelectSession(summaries[0].id);
        }
      }
      setReadingMode(false);
      setActiveSubAgentName(agentName || 'coordinator');
      setRightTab('agents');
      setMobileFocus('workspace');
    },
    [isDraftNewChat, summaries, session, handleSelectSession],
  );

  const handleSendDirectSubAgentMessage = useCallback(
    async (agentName: string, text: string) => {
      if (!session) return;
      const target = session.members.find((m) => m.name === agentName);
      const channel = target?.channels[0] ?? 'main';
      const formatted = text.trim().toLowerCase().startsWith(`@${agentName.toLowerCase()}`)
        ? text.trim()
        : `@${agentName} ${text.trim()}`;
      await councilClient.postMessage(session.id, { text: formatted, channel });
      await councilClient.runPieceTurn(session.id, agentName).catch(() => {});
      const fresh = await councilClient.getCouncil(session.id);
      setSession(fresh);
      await refreshSummaries();
    },
    [session, refreshSummaries],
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
      await councilClient.spawnPiece(session.id, payload);
      const fresh = await councilClient.getCouncil(session.id);
      setSession(fresh);
      setBannerNotice(`Spawned piece "${payload.name}" on #${payload.channels[0] ?? 'main'}.`);
    },
    [session],
  );

  const handlePostMessage = useCallback(
    async (text: string, channel: string) => {
      if (!session) return;
      await councilClient.postMessage(session.id, { text, channel });
      const fresh = await councilClient.getCouncil(session.id);
      setSession(fresh);
      await refreshSummaries();
    },
    [session, refreshSummaries],
  );

  const handleCreateChannel = useCallback(
    async (channel: string, topic: string) => {
      if (!session) return;
      await councilClient.manageChannel(session.id, { op: 'create', channel, topic });
      const fresh = await councilClient.getCouncil(session.id);
      setSession(fresh);
    },
    [session],
  );

  const handleRelayFeedback = useCallback(
    async (feedback: string, isDefault: boolean) => {
      if (!session) return;
      await councilClient.relayFeedback(session.id, { feedback, isDefault });
      const fresh = await councilClient.getCouncil(session.id);
      setSession(fresh);
    },
    [session],
  );

  const handleRunMonitorTick = useCallback(async () => {
    if (!session) return;
    setMonitorBusy(true);
    try {
      const res = await councilClient.runMonitorTick(session.id);
      const fresh = await councilClient.getCouncil(session.id);
      setSession(fresh);
      setBannerNotice(`Monitor tick: ${res.decision.reason}`);
    } finally {
      setMonitorBusy(false);
    }
  }, [session]);

  const handleUpdateProviderPolicy = useCallback(
    async (policy: ProviderRoutingPolicy) => {
      if (!session) return;
      await councilClient.updateProviderPolicy(session.id, policy);
      const fresh = await councilClient.getCouncil(session.id);
      setSession(fresh);
      setSelectedProvider(fresh.providerPolicy.mode);
    },
    [session],
  );

  const handleSwitchModel = useCallback(
    async (name: string, model: string) => {
      if (!session) return;
      await councilClient.switchPieceModel(session.id, name, model);
      const fresh = await councilClient.getCouncil(session.id);
      setSession(fresh);
    },
    [session],
  );

  const handleRunTurn = useCallback(
    async (name: string) => {
      if (!session) return;
      await councilClient.runPieceTurn(session.id, name);
      setBannerNotice(`Woke ${name} for a live turn.`);
    },
    [session],
  );

  const handleKillPiece = useCallback(
    async (name: string) => {
      if (!session) return;
      await councilClient.killPiece(session.id, name);
      const fresh = await councilClient.getCouncil(session.id);
      setSession(fresh);
      setBannerNotice(`Retired ${name} permanently.`);
    },
    [session],
  );

  const handleWakeAllPieces = useCallback(async () => {
    if (!session) return;
    setWakeAllBusy(true);
    try {
      const res = await councilClient.wakeAllPieces(session.id);
      setSession(res.session);
      setBannerNotice(
        res.woken.length > 0
          ? `Woke ${res.woken.length} specialist piece${res.woken.length === 1 ? '' : 's'} in parallel (${res.woken.join(', ')}).`
          : 'All eligible pieces are already active.',
      );
    } catch (err) {
      setBannerNotice(err instanceof Error ? err.message : 'Unable to wake council pieces.');
    } finally {
      setWakeAllBusy(false);
    }
  }, [session]);

  const handleAllocateModels = useCallback(async () => {
    if (!session) return;
    setAllocateBusy(true);
    try {
      const res = await councilClient.allocateSubAgentModels(session.id, selectedModel);
      setSession(res.session);
      setBannerNotice(res.plan.summary);
    } catch (err) {
      setBannerNotice(
        err instanceof Error ? err.message : 'Unable to allocate sub-agent models.',
      );
    } finally {
      setAllocateBusy(false);
    }
  }, [session, selectedModel]);

  const handleRunCitationAudit = useCallback(async () => {
    if (!session) return;
    setAuditBusy(true);
    try {
      const res = await councilClient.runCitationAuditPass(session.id);
      setSession(res.session);
      setBannerNotice(
        `Citation audit complete: ${res.verifiedCount}/${res.checkedCount} verified${res.flaggedCount > 0 ? `, ${res.flaggedCount} flagged for review` : ''}.`,
      );
    } catch (err) {
      setBannerNotice(err instanceof Error ? err.message : 'Citation audit failed.');
    } finally {
      setAuditBusy(false);
    }
  }, [session]);

  const handleChatVaultUpload = useCallback(
    async (files: File[]) => {
      if (!session || files.length === 0) return;
      setVaultUploading(true);
      try {
        const res = await councilClient.uploadVaultFiles(session.id, files);
        setVaultState(res.vault);
        setRightTab('vault');
        setMobileFocus('workspace');
        if (res.documents.length > 0) {
          setBannerNotice(
            `OCR & RAG indexed ${res.documents.length} file${res.documents.length === 1 ? '' : 's'} into Knowledge Vault (${res.vault.totalChunks} total chunks).`,
          );
        }
        if (res.errors.length > 0) {
          setBannerNotice(res.errors.map((e) => `${e.filename}: ${e.error}`).join(' · '));
        }
      } finally {
        setVaultUploading(false);
      }
    },
    [session],
  );

  const memberByName = useMemo(() => {
    const map = new Map<string, CouncilMember>();
    if (session) {
      for (const m of session.members) map.set(m.name, m);
    }
    return map;
  }, [session]);

  const inspectedMember: CouncilMember | null = inspectedPieceName
    ? memberByName.get(inspectedPieceName) ?? null
    : null;

  const activeSubAgentMember: CouncilMember | null = useMemo(() => {
    if (!session || session.members.length === 0) return null;
    if (activeSubAgentName && memberByName.has(activeSubAgentName)) {
      return memberByName.get(activeSubAgentName) ?? null;
    }
    return memberByName.get('coordinator') ?? session.members[0] ?? null;
  }, [session, activeSubAgentName, memberByName]);

  const visibleChatModels = useMemo(() => {
    const flagged = models.filter((m) => m.visibleInChat);
    const list = flagged.length > 0 ? flagged.slice(0, 6) : models.slice(0, 6);
    if (selectedModel && list.length > 0 && !list.some((m) => m.id === selectedModel)) {
      const activeEntry = models.find((m) => m.id === selectedModel);
      if (activeEntry) {
        return [activeEntry, ...list.slice(0, 5)];
      }
    }
    return list;
  }, [models, selectedModel]);

  const commandActions = useMemo<CommandPaletteAction[]>(() => {
    const list: CommandPaletteAction[] = [
      {
        id: 'view-report',
        group: 'Views',
        label: 'Report Studio',
        hint: 'Editorial manuscript & figures',
        shortcut: '1',
        active: rightTab === 'report' && reportSurfaceMode === 'document',
        onSelect: () => navigateToTab('report', 'document'),
      },
      {
        id: 'view-matrix',
        group: 'Views',
        label: 'Extraction Matrix',
        hint: 'Structured evidence ledger + CSV',
        shortcut: '2',
        active: rightTab === 'report' && reportSurfaceMode === 'matrix',
        onSelect: () => navigateToTab('report', 'matrix'),
      },
      {
        id: 'view-review',
        group: 'Views',
        label: 'Peer Review Roundtable',
        hint: 'Multi-perspective adversarial audit',
        shortcut: '3',
        active: rightTab === 'report' && reportSurfaceMode === 'review',
        onSelect: () => navigateToTab('report', 'review'),
      },
      {
        id: 'view-vault',
        group: 'Views',
        label: 'Knowledge Vault',
        hint: `${vaultState?.documents.length ?? 0} indexed documents`,
        shortcut: '4',
        active: rightTab === 'vault',
        onSelect: () => navigateToTab('vault'),
      },
      {
        id: 'view-overview',
        group: 'Views',
        label: 'Overview & Sub-Agent Studio',
        hint: 'Live map & specialist turns',
        shortcut: '5',
        active: rightTab === 'overview',
        onSelect: () => navigateToTab('overview'),
      },
      {
        id: 'view-board',
        group: 'Views',
        label: 'Council Board',
        hint: session ? `#${session.boardSeq} transmissions` : 'Live message board',
        shortcut: '6',
        active: rightTab === 'board',
        onSelect: () => navigateToTab('board'),
      },
      {
        id: 'view-sources',
        group: 'Views',
        label: 'Sources & Model Catalog',
        hint: `${providers.length} search engines · ${models.length} models`,
        shortcut: '7',
        active: rightTab === 'sources',
        onSelect: () => navigateToTab('sources'),
      },
      ...COUNCIL_THEMES.map((t) => ({
        id: `theme-${t.id}`,
        group: 'Theme' as const,
        label: `${t.label} — ${t.folioName}`,
        swatchColor: t.swatchBg,
        active: theme === t.id,
        onSelect: () => setTheme(t.id),
      })),
      {
        id: 'action-new-research',
        group: 'Actions',
        label: 'Start New Research Session',
        hint: 'Clear canvas & launch brief',
        onSelect: handleStartNewChat,
      },
      {
        id: 'action-reading-mode',
        group: 'Layout',
        label: readingMode ? 'Exit Reading Mode' : 'Enter Distraction-Free Reading Mode',
        hint: 'Full archival paper focus',
        onSelect: () => {
          navigateToTab('report', 'document');
          setReadingMode((r) => !r);
        },
      },
      {
        id: 'layout-split',
        group: 'Layout',
        label: 'Split View (Chat + Workspace)',
        active: !readingMode && layoutSize === 'split',
        onSelect: () => {
          setReadingMode(false);
          handleLayoutSizeChange('split');
        },
      },
      {
        id: 'layout-wide',
        group: 'Layout',
        label: 'Wide Workspace Layout',
        active: !readingMode && layoutSize === 'wide',
        onSelect: () => {
          setReadingMode(false);
          handleLayoutSizeChange('wide');
        },
      },
      {
        id: 'layout-full',
        group: 'Layout',
        label: 'Full-Width Workspace Layout',
        active: !readingMode && layoutSize === 'full',
        onSelect: () => {
          setReadingMode(false);
          handleLayoutSizeChange('full');
        },
      },
    ];

    if (session) {
      list.push(
        {
          id: 'action-wake-all',
          group: 'Actions',
          label: 'Wake All Council Pieces',
          hint: 'Run eligible specialists in parallel',
          onSelect: () => void handleWakeAllPieces(),
        },
        {
          id: 'action-citation-audit',
          group: 'Actions',
          label: 'Run Citation Audit Pass',
          hint: 'Verify manuscript claims against sources',
          onSelect: () => void handleRunCitationAudit(),
        },
        {
          id: 'action-spawn-piece',
          group: 'Actions',
          label: 'Spawn New Chess Piece',
          hint: 'Add Scout, Author, Auditor, or Pawn',
          onSelect: () => setShowSpawnModal(true),
        },
        {
          id: 'action-allocate-models',
          group: 'Actions',
          label: 'Auto-Allocate Sub-Agent Models',
          hint: 'Assign configured models by role',
          onSelect: () => void handleAllocateModels(),
        },
      );

      for (const m of session.members) {
        list.push({
          id: `piece-${m.name}`,
          group: 'Chess Roster',
          label: m.name,
          hint: `${m.role} · ${m.model}`,
          piece: m.chessPiece,
          pieceState: m.state,
          onSelect: () => setInspectedPieceName(m.name),
        });
      }

      for (const ch of session.channels) {
        list.push({
          id: `channel-${ch.name}`,
          group: 'Channels',
          label: ch.name,
          hint: ch.topic || 'Board channel',
          channel: true,
          onSelect: () => {
            setSelectedChannel(ch.name);
            navigateToTab('board');
          },
        });
      }
    }

    return list;
  }, [
    rightTab,
    reportSurfaceMode,
    vaultState?.documents.length,
    session,
    providers.length,
    models.length,
    theme,
    readingMode,
    layoutSize,
    navigateToTab,
    handleStartNewChat,
    handleLayoutSizeChange,
    handleWakeAllPieces,
    handleRunCitationAudit,
    handleAllocateModels,
  ]);

  const effectiveFullWidth = layoutSize === 'full' || readingMode;

  return (
    <div className="min-h-screen h-screen flex flex-col bg-desk text-ink overflow-hidden">

      {!readingMode && (
        <header className="print:hidden h-14 shrink-0 border-b border-hairline bg-paper px-4 sm:px-6 flex items-center justify-between gap-4">

          <a
            href="#report"
            onClick={(e) => {
              e.preventDefault();
              navigateToTab('report', 'document');
            }}
            className="inline-flex items-center whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 rounded-md"
          >
            <CouncilLogo />
          </a>

          <nav
            aria-label="Right workspace views"
            className="hidden md:flex items-center gap-1 p-1 rounded-xl bg-desk border border-hairline"
          >
            {RIGHT_TABS.map((tab) => {
              const active = rightTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => navigateToTab(tab.id)}
                  data-testid={`top-tab-${tab.id}`}
                  className={`group relative px-3 py-1.5 rounded-lg inline-flex items-center gap-1.5 text-[12.5px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                    active ? 'text-ink' : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="council-active-tab"
                      transition={COUNCIL_MOTION.springSnappy}
                      className="absolute inset-0 rounded-lg bg-elevated border border-hairline-strong shadow-xs"
                      aria-hidden="true"
                    />
                  )}
                  <span className="relative z-10">{tab.label}</span>
                  {tab.id === 'vault' && (vaultState?.documents.length ?? 0) > 0 && (
                    <span className="relative z-10 font-mono tabular-nums text-[10.5px] text-ink-muted">
                      {vaultState?.documents.length}
                    </span>
                  )}
                  {tab.shortcut && (
                    <kbd
                      className={`relative z-10 kbd-keycap transition-opacity duration-150 ${
                        active ? 'opacity-70' : 'opacity-0 group-hover:opacity-80'
                      }`}
                    >
                      {tab.shortcut}
                    </kbd>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-2 shrink-0">

            <div
              role="group"
              aria-label="Paper theme"
              data-testid="theme-switcher"
              className="hidden sm:inline-flex items-center p-0.5 rounded-lg bg-desk border border-hairline"
            >
              {COUNCIL_THEMES.map((t) => {
                const active = theme === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTheme(t.id)}
                    aria-pressed={active}
                    aria-label={`${t.label} theme (${t.folioName})`}
                    title={`${t.label} — ${t.folioName}`}
                    data-testid={`theme-btn-${t.id}`}
                    className={`relative w-7 h-7 rounded-md inline-flex items-center justify-center transition-colors ${
                      active ? 'text-ink' : 'text-ink-muted hover:text-ink'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="theme-active-pill"
                        transition={COUNCIL_MOTION.springSnappy}
                        className="absolute inset-0 rounded-md bg-elevated border border-hairline-strong shadow-xs"
                        aria-hidden="true"
                      />
                    )}
                    <span className="relative z-10 flex items-center justify-center">
                      {t.id === 'light' ? (
                        <Sun className="w-3.5 h-3.5" aria-hidden="true" />
                      ) : t.id === 'sepia' ? (
                        <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
                      ) : (
                        <Moon className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                    </span>
                  </button>
                );
              })}
            </div>

            <motion.button
              type="button"
              whileTap={COUNCIL_MOTION.tactileTap}
              onClick={() => setCommandOpen(true)}
              aria-label="Open Command Palette"
              title="Command Palette (⌘K)"
              data-testid="command-palette-trigger"
              className="btn-subtle hidden sm:inline-flex items-center gap-1.5 px-2.5 h-8 rounded-lg text-[12px] font-medium whitespace-nowrap shrink-0"
            >
              <Command className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
              <kbd className="kbd-keycap border-none bg-transparent shadow-none px-0">⌘K</kbd>
            </motion.button>

            <motion.button
              type="button"
              whileTap={COUNCIL_MOTION.tactileTap}
              onClick={handleStartNewChat}
              className="btn-ink px-3.5 h-8 text-[12.5px] font-medium rounded-lg whitespace-nowrap shrink-0"
            >
              New Research
            </motion.button>
          </div>
        </header>
      )}

      {!readingMode && (
        <nav
          aria-label="Mobile workspace navigation"
          className="print:hidden lg:hidden shrink-0 border-b border-hairline bg-paper px-3 py-1 flex items-center justify-between gap-1 overflow-x-auto"
        >
          <button
            type="button"
            onClick={() => setMobileFocus('chat')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium whitespace-nowrap shrink-0 border-b-2 transition-colors ${
              mobileFocus === 'chat'
                ? 'border-ink text-ink'
                : 'border-transparent text-ink-muted'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
            Chat
          </button>
          {RIGHT_TABS.map((tab) => {
            const active = mobileFocus === 'workspace' && rightTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => navigateToTab(tab.id)}
                className={`px-2.5 py-1.5 text-[12px] font-medium whitespace-nowrap shrink-0 border-b-2 transition-colors ${
                  active ? 'border-ink text-ink' : 'border-transparent text-ink-muted'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </nav>
      )}

      <AnimatePresence>
        {bannerNotice && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={COUNCIL_MOTION.springSnappy}
            className="print:hidden shrink-0 bg-ink text-paper px-5 py-2 flex items-center justify-between text-[12px]"
          >
            <span>{bannerNotice}</span>
            <button
              type="button"
              onClick={() => setBannerNotice(null)}
              aria-label="Dismiss notice"
              className="opacity-70 hover:opacity-100 transition-opacity"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <div
        ref={splitContainerRef}
        className={`flex-1 min-h-0 flex relative overflow-hidden ${
          isDraggingSplit ? 'select-none cursor-col-resize' : ''
        }`}
      >

        {!effectiveFullWidth && (
          <div
            style={{ ['--chat-w' as string]: `${chatWidthPct}%` }}
            className={`print:hidden h-full min-w-0 shrink-0 w-full lg:w-[var(--chat-w)] ${
              mobileFocus === 'chat' ? 'flex' : 'hidden lg:flex'
            }`}
            data-testid="left-chat-pane"
          >
            <div className="w-full h-full min-w-0">
              <ChatPane
                session={session}
                isDraftNewChat={isDraftNewChat}
                summaries={summaries}
                models={visibleChatModels}
                totalModelCount={models.length}
                selectedModel={selectedModel}
                selectedThinking={selectedThinking}
                selectedProvider={selectedProvider}
                researchMode={selectedResearchMode}
                submitting={chatSubmitting}
                onChangeModel={handleModelChange}
                onChangeThinking={handleThinkingChange}
                onChangeProvider={handleProviderChange}
                onChangeResearchMode={setSelectedResearchMode}
                onSelectSession={handleSelectSession}
                onStartNewChat={handleStartNewChat}
                onSendPrompt={handleSendChatPrompt}
                onStopRun={handleStopRun}
                onEditMessage={handleEditMessage}
                onRetryMessage={handleRetryMessage}
                onOpenReport={handleOpenReport}
                onOpenOverview={handleOpenOverview}
                onOpenSubAgentChat={handleOpenSubAgentChat}
                onOpenBoard={handleOpenBoard}
                onOpenModelSettings={handleOpenSources}
                vaultDocumentCount={vaultState?.documents.length ?? 0}
                vaultUploading={vaultUploading}
                onUploadVaultFiles={handleChatVaultUpload}
                onOpenVault={handleOpenVault}
              />
            </div>
          </div>
        )}

        {!effectiveFullWidth && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize chat and report panels"
            aria-valuenow={Math.round(chatWidthPct)}
            aria-valuemin={25}
            aria-valuemax={60}
            tabIndex={0}
            onPointerDown={(e) => {
              e.preventDefault();
              setIsDraggingSplit(true);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft') setChatWidthPct((w) => Math.max(25, w - 3));
              if (e.key === 'ArrowRight') setChatWidthPct((w) => Math.min(60, w + 3));
            }}
            className="print:hidden hidden lg:flex w-[5px] -mx-[2px] z-20 shrink-0 cursor-col-resize items-center justify-center group focus:outline-none"
          >
            <span className="w-[1px] h-full bg-hairline group-hover:w-[2px] group-hover:bg-accent/70 group-focus:w-[2px] group-focus:bg-accent transition-all" />
          </div>
        )}

        <main
          className={`flex-1 min-w-0 h-full flex flex-col bg-desk relative ${
            mobileFocus === 'workspace' ? 'flex' : 'hidden lg:flex'
          }`}
          data-testid="right-workspace-pane"
        >

          {layoutSize === 'full' && !readingMode && (
            <div className="print:hidden hidden lg:flex items-center justify-between px-5 py-1.5 border-b border-hairline bg-paper">
              <button
                type="button"
                onClick={() => handleLayoutSizeChange('split')}
                className="inline-flex items-center gap-1.5 text-[12px] font-medium text-ink hover:text-accent transition-colors"
              >
                <PanelLeftOpen className="w-3.5 h-3.5" aria-hidden="true" />
                Show Chat Panel
              </button>
              <span className="text-[11.5px] text-ink-muted">Full-width workspace mode</span>
            </div>
          )}

          {loadError ? (
            <div className="flex-1 flex items-center justify-center px-6">
              <div className="paper-sheet rounded-2xl max-w-md w-full p-8 text-center space-y-2">
                <h1 className="font-editorial text-[20px] font-medium text-ink">
                  Workspace Unavailable
                </h1>
                <p className="text-[13.5px] text-signal-error">{loadError}</p>
              </div>
            </div>
          ) : isDraftNewChat ? (
            <div className="flex-1 flex flex-col items-center justify-center px-8 text-center">
              <motion.div
                {...COUNCIL_MOTION.viewTransition}
                className="paper-sheet rounded-2xl max-w-lg w-full px-10 py-12 space-y-4"
              >
                <div className="text-[11px] font-mono uppercase tracking-[0.07em] text-ink-muted">
                  Direct Publication Editor · Grounded Source Dossiers
                </div>
                <h2 className="font-editorial text-[26px] font-medium tracking-[-0.02em] text-ink leading-tight">
                  Your report will open here
                </h2>
                <p className="text-[13.5px] text-ink-secondary leading-[1.7]">
                  Send a topic or multi-topic brief on the left. Once the Council completes live scout research and citation verification, the formatted publication opens directly here—ready to read, edit, inspect citations, and export.
                </p>
                {summaries.length > 0 && (
                  <div className="pt-3">
                    <button
                      type="button"
                      onClick={() => handleSelectSession(summaries[0].id)}
                      className="btn-subtle inline-flex items-center gap-2 px-4 py-2 text-[12.5px] font-medium rounded-xl"
                    >
                      <span>
                        Open Latest Report: {summaries[0].title.slice(0, 38)}
                        {summaries[0].title.length > 38 ? '…' : ''}
                      </span>
                      <ArrowUpRight className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                    </button>
                  </div>
                )}
              </motion.div>
            </div>
          ) : !session ? (
            <div className="max-w-3xl mx-auto w-full px-8 py-12">
              <div className="paper-sheet rounded-2xl p-10 space-y-5">
                <div className="h-4 w-36 bg-recessed rounded" />
                <div className="h-9 w-4/5 bg-recessed rounded" />
                <div className="space-y-2.5 pt-4">
                  <div className="h-3.5 w-full bg-desk rounded" />
                  <div className="h-3.5 w-11/12 bg-desk rounded" />
                  <div className="h-3.5 w-4/5 bg-desk rounded" />
                </div>
              </div>
            </div>
          ) : (
            <AnimatePresence mode="wait">
              <motion.div
                key={rightTab}
                initial={COUNCIL_MOTION.viewTransition.initial}
                animate={COUNCIL_MOTION.viewTransition.animate}
                exit={COUNCIL_MOTION.viewTransition.exit}
                transition={COUNCIL_MOTION.viewTransition.transition}
                className="flex-1 min-h-0 flex flex-col overflow-hidden"
              >
                {rightTab === 'report' ? (
                  <ReportStudioView
                    session={session}
                    layoutSize={layoutSize}
                    onChangeLayoutSize={handleLayoutSizeChange}
                    onSaveReport={handleSaveReport}
                    surfaceMode={reportSurfaceMode}
                    onChangeSurfaceMode={setReportSurfaceMode}
                    theme={theme}
                    onChangeTheme={setTheme}
                    readingMode={readingMode}
                    onChangeReadingMode={setReadingMode}
                    onRunCitationAudit={handleRunCitationAudit}
                    auditBusy={auditBusy}
                    onOpenOverview={handleOpenOverview}
                  />
                ) : rightTab === 'agents' ? (
                  <div className="flex-1 min-h-0 flex flex-col bg-paper overflow-hidden">
                    <Suspense fallback={<WorkspaceViewFallback label="Sub-Agent Chat" />}>
                      {activeSubAgentMember ? (
                        <SubAgentChatView
                          member={activeSubAgentMember}
                          allMembers={session.members}
                          models={models}
                          session={session}
                          nowLine={session.view.now?.[activeSubAgentMember.name]}
                          onSelectAgent={handleOpenSubAgentChat}
                          onOpenReport={handleOpenReport}
                          onSwitchModel={handleSwitchModel}
                          onRunTurn={handleRunTurn}
                          onSendDirectMessage={handleSendDirectSubAgentMessage}
                        />
                      ) : (
                        <WorkspaceViewFallback label="Sub-Agent Chat" />
                      )}
                    </Suspense>
                  </div>
                ) : rightTab === 'overview' ? (
                  <div className="flex-1 min-h-0 flex flex-col bg-paper overflow-hidden">
                    <Suspense fallback={<WorkspaceViewFallback label="Overview" />}>
                      <OverviewView
                        session={session}
                        models={models}
                        llmProviders={llmProviders}
                        apiKeys={apiKeys}
                        vaultDocumentCount={vaultState?.documents.length ?? 0}
                        onJumpToSeq={handleJumpToSeq}
                        onOpenPieceByName={handleOpenPieceByName}
                        onOpenSubAgentChat={handleOpenSubAgentChat}
                        onOpenSources={handleOpenSources}
                        onRelayFeedback={handleRelayFeedback}
                        onOpenSpawnModal={handleOpenSpawnModal}
                        onRunMonitorTick={handleRunMonitorTick}
                        onRunPieceTurn={handleRunTurn}
                        onSwitchPieceModel={handleSwitchModel}
                        onSendDirective={handlePostMessage}
                        onWakeAllPieces={handleWakeAllPieces}
                        onRunCitationAudit={handleRunCitationAudit}
                        onAllocateModels={handleAllocateModels}
                        monitorBusy={monitorBusy}
                        auditBusy={auditBusy}
                        wakeAllBusy={wakeAllBusy}
                        allocateBusy={allocateBusy}
                      />
                    </Suspense>
                  </div>
                ) : rightTab === 'board' ? (
                  <div className="flex-1 min-h-0 flex overflow-hidden bg-desk">
                    <Suspense fallback={<WorkspaceViewFallback label="Council Board" />}>
                      <BoardView
                        session={session}
                        summaries={summaries}
                        selectedChannel={selectedChannel}
                        highlightedSeq={highlightedSeq}
                        onSelectSession={handleSelectSession}
                        onSelectChannel={setSelectedChannel}
                        onJumpToSeq={handleJumpToSeq}
                        onOpenPieceByName={handleOpenPieceByName}
                        onPostMessage={handlePostMessage}
                        onCreateChannel={handleCreateChannel}
                        onOpenSpawnModal={handleOpenSpawnModal}
                        onRunMonitorTick={handleRunMonitorTick}
                        onRunPieceTurn={handleRunTurn}
                        monitorBusy={monitorBusy}
                      />
                    </Suspense>
                  </div>
                ) : (
                  <div ref={rightScrollRef} className="flex-1 min-h-0 overflow-y-auto bg-desk">
                    {rightTab === 'vault' ? (
                      <Suspense fallback={<WorkspaceViewFallback label="Knowledge Vault" />}>
                        <KnowledgeVaultView
                          councilId={session.id}
                          vault={vaultState}
                          onVaultUpdated={setVaultState}
                          onAskInCouncilChat={handleAskInCouncilChat}
                        />
                      </Suspense>
                    ) : (
                      <Suspense fallback={<WorkspaceViewFallback label="Sources & Models" />}>
                        <ProvidersView
                          session={session}
                          providers={providers}
                          llmProviders={llmProviders}
                          apiKeys={apiKeys}
                          models={models}
                          catalogMeta={catalogMeta}
                          catalogRefreshing={catalogRefreshing}
                          onRefreshCatalog={refreshCatalog}
                          onSnapshotUpdated={applyProvidersSnapshot}
                          onModelsUpdated={handleModelsUpdated}
                          onUpdateVisibleModels={handleUpdateVisibleModels}
                          onUpdatePolicy={handleUpdateProviderPolicy}
                        />
                      </Suspense>
                    )}
                  </div>
                )}
              </motion.div>
            </AnimatePresence>
          )}
        </main>
      </div>

      {commandOpen && (
        <Suspense fallback={null}>
          <CommandPalette
            open={commandOpen}
            onClose={handleCloseCommand}
            actions={commandActions}
          />
        </Suspense>
      )}

      {inspectedMember && (
        <Suspense fallback={null}>
          <PieceInspectorDrawer
            member={inspectedMember}
            models={models}
            nowLine={session?.view.now?.[inspectedMember.name]}
            onClose={handleClosePieceDrawer}
            onSwitchModel={handleSwitchModel}
            onRunTurn={handleRunTurn}
            onKillPiece={handleKillPiece}
          />
        </Suspense>
      )}

      {session && showSpawnModal && (
        <Suspense fallback={null}>
          <SpawnPieceModal
            open={showSpawnModal}
            session={session}
            onClose={handleCloseSpawnModal}
            onSpawn={handleSpawnPiece}
          />
        </Suspense>
      )}
    </div>
  );
}
