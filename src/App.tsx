import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MessageSquare } from 'lucide-react';
import type {
  AirGapStatus,
  CouncilMember,
  CouncilSession,
  CouncilSummary,
  LlmProviderStatus,
  ModelCatalogEntry,
  ModelCatalogMeta,
  ProviderKeySummary,
  ProviderRoutingMode,
  ResearchMode,
  ResearchProviderStatus,
  SessionUsageSummary,
  ThinkingLevelOption,
  WipeProjectReport,
} from './council/types';
import {
  councilClient,
  type CouncilUsage,
  type LibraryCollection,
  type LibraryDocument,
  type ProvidersSnapshotResponse,
} from './council/client';
import {
  deleteCustomResearchSkill,
  getAllResearchSkills,
  upsertCustomResearchSkill,
  type ResearchSkill,
  type ResearchSkillCategory,
} from './council/researchSkills';
import {
  applyCouncilTheme,
  loadSavedTheme,
  type CouncilTheme,
} from './design/theme';
import { getActiveTabFocusCitation } from './council/pdfTabState';
import type { ChatManuscriptActionPayload } from './council/manuscriptPatch';
import type {
  ReportSurfaceMode,
  RightPaneLayoutSize,
} from './components/ReportStudioView';
import {
  WorkspaceTabBar,
  type StudioPanelMode,
} from './components/WorkspaceTabBar';
import { LeftNavigationRail } from './components/LeftNavigationRail';
import type { CouncilTraceSubView } from './components/CouncilTraceView';
import { AppOverlays } from './components/app/AppOverlays';
import { useCommandPaletteActions } from './components/app/useCommandPaletteActions';
import { useCouncilSessionActions } from './components/app/useCouncilSessionActions';
import {
  resolveInitialActiveId,
  selectPreferredSessionId,
  useSessionSubscription,
} from './components/app/useSessionSubscription';
import type { ChatMessage, BoardMessage } from './council/types';
import { useWorkspaceKeyboardShortcuts } from './components/app/useWorkspaceKeyboardShortcuts';
import { useWorkspaceTabs } from './components/app/useWorkspaceTabs';
import type { ChatRoutingMode, SendChatPromptOptions } from './components/chat/types';
import {
  formatCitedQuoteAsManuscriptAction,
  makeDraftSessionTab,
  makeSessionTab,
  parseHashRoute,
  TIER4_DEFAULT_KEY,
  type CitedPdfQuotePayload,
  type StudioMode,
  type ToastNotice,
} from './components/app/workspaceNavigation';
import { WorkspaceViewFallback } from './components/app/WorkspaceViewFallback';
import { hasUnreadWhatsNew, markWhatsNewSeen } from './council/whatsNew';

export type { StudioMode };

const loadHomeLaunchpadView = () =>
  import('./components/HomeLaunchpadView').then((m) => ({ default: m.HomeLaunchpadView }));
const loadSettingsWorkspaceView = () =>
  import('./components/SettingsWorkspaceView').then((m) => ({ default: m.SettingsWorkspaceView }));
const loadKnowledgeVaultView = () =>
  import('./components/KnowledgeVaultView').then((m) => ({ default: m.KnowledgeVaultView }));
const loadSessionSplitWorkspace = () =>
  import('./components/app/SessionSplitWorkspace').then((m) => ({
    default: m.SessionSplitWorkspace,
  }));

const HomeLaunchpadView = lazy(loadHomeLaunchpadView);
const SettingsWorkspaceView = lazy(loadSettingsWorkspaceView);
const KnowledgeVaultView = lazy(loadKnowledgeVaultView);
const SessionSplitWorkspace = lazy(loadSessionSplitWorkspace);

export default function App() {
  const initialRoute = useMemo(() => parseHashRoute(), []);

  const [theme, setTheme] = useState<CouncilTheme>(() => loadSavedTheme());
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [mobileRailOpen, setMobileRailOpen] = useState(false);

  const [studioOpen, setStudioOpen] = useState(true);
  const [studioPanelMode, setStudioPanelMode] = useState<StudioPanelMode>(() => {
    if (initialRoute.mode === 'evidence') return 'matrix';
    if (initialRoute.mode === 'trace') return 'trace';
    return 'document';
  });
  const [reportSurfaceMode, setReportSurfaceMode] = useState<ReportSurfaceMode>(() =>
    initialRoute.mode === 'evidence' ? 'matrix' : 'document',
  );
  const [traceSubView, setTraceSubView] = useState<CouncilTraceSubView>('overview');
  const [readingMode, setReadingMode] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [whatsNewOpen, setWhatsNewOpen] = useState(false);
  const [unreadWhatsNew, setUnreadWhatsNew] = useState<boolean>(() => hasUnreadWhatsNew());
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [liveAnnouncement, setLiveAnnouncement] = useState<string>('');
  const prevStageRef = useRef<string | null>(null);
  const prevAuditBusyRef = useRef(false);
  const [mobileFocus, setMobileFocus] = useState<'chat' | 'workspace'>('chat');

  const [summaries, setSummaries] = useState<CouncilSummary[]>([]);
  const [activeId, setActiveId] = useState<string>(() =>
    resolveInitialActiveId(initialRoute.councilId),
  );
  const [isDraftNewChat, setIsDraftNewChat] = useState(false);
  const [session, setSession] = useState<CouncilSession | null>(null);
  const [sseStatus, setSseStatus] = useState<'connected' | 'reconnecting' | 'idle'>('idle');
  const [sessionUsage, setSessionUsage] = useState<CouncilUsage | SessionUsageSummary | null>(null);

  const [providers, setProviders] = useState<ResearchProviderStatus[]>([]);
  const [llmProviders, setLlmProviders] = useState<LlmProviderStatus[]>([]);
  const [apiKeys, setApiKeys] = useState<ProviderKeySummary[]>([]);
  const [models, setModels] = useState<ModelCatalogEntry[]>([]);
  const [catalogMeta, setCatalogMeta] = useState<ModelCatalogMeta | null>(null);
  const [catalogRefreshing, setCatalogRefreshing] = useState(false);
  const [airGapStatus, setAirGapStatus] = useState<AirGapStatus | null>(null);

  const [selectedModel, setSelectedModel] = useState<string>('gemini-4-hydrogen');
  const [selectedThinking, setSelectedThinking] = useState<ThinkingLevelOption>('AUTO');
  const [selectedProvider, setSelectedProvider] = useState<ProviderRoutingMode>('auto');
  const [selectedResearchMode, setSelectedResearchMode] = useState<ResearchMode>('deep');
  const [chatSubmitting, setChatSubmitting] = useState(false);
  const [quotedExcerpt, setQuotedExcerpt] = useState<{
    id: string;
    text: string;
    sectionHeading?: string;
  } | null>(null);

  const [libraryDocuments, setLibraryDocuments] = useState<LibraryDocument[]>([]);
  const [libraryCollections, setLibraryCollections] = useState<LibraryCollection[]>([]);
  const [scopedDocIds, setScopedDocIds] = useState<string[]>([]);
  const [libraryDocCount, setLibraryDocCount] = useState<number>(0);
  const [pendingManuscriptAction, setPendingManuscriptAction] =
    useState<ChatManuscriptActionPayload | null>(null);
  const [vaultUploading, setVaultUploading] = useState(false);

  const [researchSkills, setResearchSkills] = useState<ResearchSkill[]>(() =>
    getAllResearchSkills(),
  );
  const [blockTier4Default, setBlockTier4Default] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.localStorage.getItem(TIER4_DEFAULT_KEY) === 'true';
  });

  const [chatWidthPct, setChatWidthPct] = useState<number>(40);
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
  const [toastNotice, setToastNotice] = useState<ToastNotice | null>(null);
  const [toastHovered, setToastHovered] = useState(false);
  const toastIdRef = useRef(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedChatMode, setSelectedChatMode] = useState<ChatRoutingMode>('auto');

  const showToast = useCallback(
    (message: string, action?: { label: string; onClick: () => void }) => {
      toastIdRef.current += 1;
      setToastNotice({ id: toastIdRef.current, message, action });
    },
    [],
  );

  useEffect(() => {
    if (!toastNotice || toastHovered) return;
    const timer = window.setTimeout(() => {
      setToastNotice((curr) => (curr?.id === toastNotice.id ? null : curr));
    }, 4500);
    return () => window.clearTimeout(timer);
  }, [toastNotice, toastHovered]);

  useEffect(() => {
    applyCouncilTheme(theme);
  }, [theme]);

  useEffect(() => {
    const prefetch = () => {
      void loadHomeLaunchpadView();
      void loadSessionSplitWorkspace();
      void loadSettingsWorkspaceView();
      void loadKnowledgeVaultView();
    };
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof w.requestIdleCallback === 'function') {
      const id = w.requestIdleCallback(prefetch, { timeout: 2000 });
      return () => w.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(prefetch, 1200);
    return () => window.clearTimeout(timer);
  }, []);

  const {
    tabs,
    setTabs,
    activeTabId,
    setActiveTabId,
    activeTab,
    closedTabs,
    focusCitationsByTab,
    openOrFocusTab,
    handleReopenClosedTab,
    handleCloseTab,
    handleTogglePinTab,
    handleCloseOtherTabs,
    handleCloseTabsToRight,
    handleOpenHomeTab,
    handleOpenLibraryTab,
    handleOpenSettingsSection,
    handleBackToApp,
    handleOpenDocumentTab,
    handleOpenLibraryPassage,
    clearActiveTabFocusCitation,
  } = useWorkspaceTabs({
    initialRoute,
    studioPanelMode,
    activeId,
    setActiveId,
    setIsDraftNewChat,
    setReadingMode,
    showToast,
  });

  const refreshSummaries = useCallback(async () => {
    const res = await councilClient.listCouncils();
    setSummaries(res.councils);
    return res.councils;
  }, []);

  const refreshLibrary = useCallback(async () => {
    try {
      const snap = await councilClient.getLibrary();
      setLibraryDocuments(snap.documents ?? []);
      setLibraryCollections(snap.collections ?? []);
      setLibraryDocCount(snap.documents?.length ?? 0);
    } catch {}
  }, []);

  const handleLibraryChanged = useCallback(
    (count: number) => {
      setLibraryDocCount(count);
      void refreshLibrary();
    },
    [refreshLibrary],
  );

  const applyProvidersSnapshot = useCallback((snapshot: Partial<ProvidersSnapshotResponse>) => {
    if (Array.isArray(snapshot.providers)) setProviders(snapshot.providers);
    if (Array.isArray(snapshot.llmProviders)) setLlmProviders(snapshot.llmProviders);
    if (Array.isArray(snapshot.apiKeys)) setApiKeys(snapshot.apiKeys);
    if (Array.isArray(snapshot.models)) setModels(snapshot.models);
    if (snapshot.catalogMeta) setCatalogMeta(snapshot.catalogMeta);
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
        const [councilsRes, providersRes, airGapRes] = await Promise.all([
          councilClient.listCouncils(),
          councilClient.getProviders(false),
          councilClient.getAirGapStatus().catch(() => null),
        ]);
        if (cancelled) return;
        setSummaries(councilsRes.councils);
        applyProvidersSnapshot(providersRes);
        if (airGapRes) setAirGapStatus(airGapRes);

        const preferred = selectPreferredSessionId(councilsRes.councils, initialRoute.councilId);
        if (preferred) {
          setActiveId(preferred);

          setTabs((prev) =>
            prev.map((t) => {
              if (t.kind === 'session' && t.councilId) {
                const match = councilsRes.councils.find((c) => c.id === t.councilId);
                return match ? { ...t, title: match.title } : t;
              }
              return t;
            }),
          );
        } else {
          setActiveId('');
          setSession(null);
          setSessionUsage(null);
        }

        await refreshLibrary();
      } catch (err) {
        if (!cancelled) {
          setLoadError(
            err instanceof Error ? err.message : 'Failed to connect to /council server.',
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applyProvidersSnapshot, initialRoute.councilId, refreshLibrary, setTabs]);

  const {
    applyServerUpdate,
    applySessionPatch,
    prependOlderMessages,
    prependOlderBoard,
    resyncNow,
    streamHealth,
    activeCouncilIdRef,
  } = useSessionSubscription({
    activeId,
    isDraftNewChat,
    setSession,
    setSessionUsage,
    setSummaries,
    setTabs,
    setSseStatus,
    setSelectedModel,
    setSelectedThinking,
    setSelectedProvider,
    setSelectedResearchMode,
    setLoadError,
  });

  const clearSession = useCallback(() => {
    setSession(null);
  }, []);

  const handleSessionUpdatedFromChild = useCallback(
    (nextSession: CouncilSession) => {
      applyServerUpdate(nextSession, nextSession.streamSeq);
    },
    [applyServerUpdate],
  );

  const handlePrependOlderMessages = useCallback(
    (councilId: string, older: ChatMessage[]) => {
      prependOlderMessages(councilId, older);
    },
    [prependOlderMessages],
  );

  const handlePrependOlderBoard = useCallback(
    (councilId: string, older: BoardMessage[]) => {
      prependOlderBoard(councilId, older);
    },
    [prependOlderBoard],
  );

  useEffect(() => {
    setQuotedExcerpt(null);
  }, [activeId, isDraftNewChat]);

  useEffect(() => {
    if (!isDraggingSplit) return;
    const handlePointerMove = (e: PointerEvent) => {
      const container = splitContainerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;
      const rawPct = ((e.clientX - rect.left) / rect.width) * 100;
      const clamped = Math.min(62, Math.max(26, rawPct));
      setChatWidthPct(clamped);
      setLayoutSize(clamped <= 32 ? 'wide' : 'split');
    };
    const handlePointerUp = () => setIsDraggingSplit(false);
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };
  }, [isDraggingSplit]);

  const handleLayoutSizeChange = useCallback((size: RightPaneLayoutSize) => {
    setLayoutSize(size);
    if (size === 'split') setChatWidthPct(40);
    else if (size === 'wide') setChatWidthPct(30);
  }, []);

  const handleSelectSession = useCallback(
    (id: string) => {
      const match = summaries.find((s) => s.id === id);
      setIsDraftNewChat(false);
      setActiveId(id);
      setHighlightedSeq(null);
      setReadingMode(false);
      openOrFocusTab(makeSessionTab(id, match?.title));
      setMobileFocus('chat');
    },
    [summaries, openOrFocusTab],
  );

  const handleChangeStudioPanelMode = useCallback((mode: StudioPanelMode) => {
    setStudioOpen(true);
    setStudioPanelMode(mode);
    if (mode === 'matrix') setReportSurfaceMode('matrix');
    else if (mode === 'review') setReportSurfaceMode('review');
    else if (mode === 'document') setReportSurfaceMode('document');
    setMobileFocus('workspace');
  }, []);

  const navigateToMode = useCallback(
    (
      mode: StudioMode,
      opts?: { reportMode?: ReportSurfaceMode; traceSub?: CouncilTraceSubView },
    ) => {
      if (mode === 'library') {
        handleOpenLibraryTab();
        return;
      }
      if (activeTab.kind !== 'session') {
        const targetId = activeId || summaries[0]?.id;
        if (targetId) {
          const match = summaries.find((s) => s.id === targetId);
          openOrFocusTab(makeSessionTab(targetId, match?.title));
        } else {
          openOrFocusTab(makeDraftSessionTab());
        }
      }
      if (mode !== 'studio') {
        setReadingMode(false);
      }
      setStudioOpen(true);
      if (mode === 'evidence') {
        setStudioPanelMode('matrix');
        setReportSurfaceMode('matrix');
      } else if (mode === 'trace') {
        setStudioPanelMode('trace');
        if (opts?.traceSub) setTraceSubView(opts.traceSub);
      } else {
        const nextSurface = opts?.reportMode ?? 'document';
        setReportSurfaceMode(nextSurface);
        setStudioPanelMode(
          nextSurface === 'matrix' ? 'matrix' : nextSurface === 'review' ? 'review' : 'document',
        );
      }
      setMobileFocus('workspace');
    },
    [activeTab.kind, activeId, summaries, handleOpenLibraryTab, openOrFocusTab],
  );

  useWorkspaceKeyboardShortcuts({
    commandOpen,
    setCommandOpen,
    shortcutsOpen,
    setShortcutsOpen,
    importModalOpen,
    setImportModalOpen,
    showSpawnModal,
    setShowSpawnModal,
    inspectedPieceName,
    setInspectedPieceName,
    readingMode,
    setReadingMode,
    tabs,
    activeTabId,
    setActiveTabId,
    handleOpenHomeTab,
    handleCloseTab,
    handleReopenClosedTab,
    handleOpenSettingsSection,
    navigateToMode,
  });

  const actions = useCouncilSessionActions({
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
  });

  const handleStartNewChat = useCallback(() => {
    setReadingMode(false);
    setIsDraftNewChat(true);
    setStudioOpen(true);
    setStudioPanelMode('document');
    setReportSurfaceMode('document');
    setLayoutSize('split');
    setChatWidthPct(42);
    openOrFocusTab(makeDraftSessionTab());
    setMobileFocus('chat');
  }, [openOrFocusTab]);

  const handleLaunchFromHome = useCallback(
    async (prompt: string, opts?: { scopedDocIds?: string[] }) => {
      await actions.handleSendChatPrompt(prompt, {
        forceNew: true,
        scopedDocIds: opts?.scopedDocIds,
      });
    },
    [actions],
  );

  const handleChatWithDocument = useCallback(
    (doc: LibraryDocument) => {
      setScopedDocIds([doc.id]);
      handleStartNewChat();
      showToast(`Scoped "${doc.title || doc.filename}" to your new chat.`);
    },
    [handleStartNewChat, showToast],
  );

  const handleChatWithFolder = useCallback(
    (collection: LibraryCollection) => {
      const ids = libraryDocuments
        .filter((d) => d.collectionIds?.includes(collection.id))
        .map((d) => d.id);
      if (ids.length === 0) {
        showToast(`Folder "${collection.name}" has no documents yet.`);
        handleOpenLibraryTab();
        return;
      }
      setScopedDocIds(ids);
      handleStartNewChat();
      showToast(
        `Scoped folder "${collection.name}" (${ids.length} doc${ids.length === 1 ? '' : 's'}) to your new chat.`,
      );
    },
    [libraryDocuments, handleStartNewChat, handleOpenLibraryTab, showToast],
  );

  const handleUseSkill = useCallback(
    (skill: ResearchSkill) => {
      if (skill.recommendedMode) {
        setSelectedResearchMode(skill.recommendedMode);
      }
      if (activeTab.kind === 'session' && session && !isDraftNewChat) {
        void actions.handleSendChatPrompt(skill.promptTemplate);
      } else {
        void actions.handleSendChatPrompt(skill.promptTemplate, { forceNew: true });
      }
    },
    [activeTab.kind, session, isDraftNewChat, actions],
  );

  const handleSaveCustomSkill = useCallback(
    (input: {
      id?: string;
      slug?: string;
      title: string;
      description: string;
      category?: ResearchSkillCategory;
      promptTemplate: string;
      badge?: string;
    }) => {
      const next = upsertCustomResearchSkill(input);
      setResearchSkills(next);
      showToast(`Saved research skill "${input.title}".`);
    },
    [showToast],
  );

  const handleDeleteCustomSkill = useCallback(
    (id: string) => {
      const next = deleteCustomResearchSkill(id);
      setResearchSkills(next);
      showToast('Deleted custom research skill.');
    },
    [showToast],
  );

  const handleToggleBlockTier4Default = useCallback(
    async (enabled: boolean) => {
      setBlockTier4Default(enabled);
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(TIER4_DEFAULT_KEY, String(enabled));
      }
      if (session && !isDraftNewChat) {
        try {
          const res = await councilClient.updateEpistemicSettings(session.id, {
            blockTier4Sources: enabled,
          });
          if (activeCouncilIdRef.current === session.id) {
            applyServerUpdate(res.session, res.session.streamSeq);
          }
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Unable to save Tier-4 guard setting.');
        }
      }
      showToast(
        enabled
          ? 'Scholarly Tier-4 source guard enabled.'
          : 'Scholarly Tier-4 source guard disabled.',
      );
    },
    [session, isDraftNewChat, activeCouncilIdRef, applyServerUpdate, showToast],
  );

  const handleOpenReport = useCallback(
    () => navigateToMode('studio', { reportMode: 'document' }),
    [navigateToMode],
  );
  const handleOpenTraceOverview = useCallback(
    () => navigateToMode('trace', { traceSub: 'overview' }),
    [navigateToMode],
  );
  const handleOpenTraceBoard = useCallback(
    () => navigateToMode('trace', { traceSub: 'board' }),
    [navigateToMode],
  );
  const handleOpenProvidersSettings = useCallback(
    () => handleOpenSettingsSection('providers'),
    [handleOpenSettingsSection],
  );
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
      void actions.handleSendChatPrompt(prompt);
    },
    [actions],
  );

  const handleAskChatWithExcerpt = useCallback(
    (payload: {
      text: string;
      sectionHeading?: string;
      mode: 'ask' | 'explain' | 'verify' | 'simplify' | 'challenge';
    }) => {
      const cleanExcerpt = payload.text.trim();
      if (!cleanExcerpt) return;

      if (readingMode) setReadingMode(false);
      if (layoutSize === 'full') handleLayoutSizeChange('split');
      setMobileFocus('chat');

      if (payload.mode === 'ask') {
        const id =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        setQuotedExcerpt({
          id,
          text: cleanExcerpt,
          sectionHeading: payload.sectionHeading?.trim() || undefined,
        });
        showToast('Excerpt added to chat');
        return;
      }

      setQuotedExcerpt(null);
      const sectionLabel = payload.sectionHeading?.trim()
        ? ` (${payload.sectionHeading.trim()})`
        : '';
      const instructionByMode: Record<'explain' | 'verify' | 'simplify' | 'challenge', string> = {
        explain:
          "Explain this passage clearly and simply, grounding every point in the report's cited evidence.",
        verify:
          'Adversarially verify this claim against the underlying primary sources and evidence ledger. Highlight any unsupported leaps, missing caveats, or exact source confirmations.',
        simplify:
          'Provide a concise plain-language breakdown of this passage—key takeaways, jargon translated, and why it matters.',
        challenge:
          'Surface counter-evidence, methodological limitations, alternative interpretations, or blind spots that challenge this passage.',
      };
      const prompt = `Regarding this passage from the report${sectionLabel}:\n\n> "${cleanExcerpt}"\n\n${instructionByMode[payload.mode]}`;
      void actions.handleSendChatPrompt(prompt);
    },
    [readingMode, layoutSize, handleLayoutSizeChange, showToast, actions],
  );

  const handleRouteChatActionToManuscript = useCallback(
    (payload: ChatManuscriptActionPayload) => {
      if (!session) {
        showToast('Open or create a manuscript session first.');
        return;
      }
      if (activeTab.kind !== 'session') {
        openOrFocusTab(makeSessionTab(session.id, session.title));
      }
      setReadingMode(false);
      setStudioOpen(true);
      setStudioPanelMode('document');
      setReportSurfaceMode('document');
      setMobileFocus('workspace');
      setPendingManuscriptAction(payload);
    },
    [session, activeTab.kind, openOrFocusTab, showToast],
  );

  const handleInsertIntoManuscript = useCallback(
    (payload: ChatManuscriptActionPayload) => {
      handleRouteChatActionToManuscript({ ...payload, mode: 'insert' });
    },
    [handleRouteChatActionToManuscript],
  );

  const handleProposeManuscriptPatch = useCallback(
    (payload: ChatManuscriptActionPayload) => {
      handleRouteChatActionToManuscript({ ...payload, mode: 'patch' });
    },
    [handleRouteChatActionToManuscript],
  );

  const handleInsertCitedQuote = useCallback(
    (payload: CitedPdfQuotePayload) => {
      const action = formatCitedQuoteAsManuscriptAction(payload);
      handleRouteChatActionToManuscript(action);
      showToast(`Inserted cited quote from "${payload.title}" (p. ${payload.page}).`);
    },
    [handleRouteChatActionToManuscript, showToast],
  );

  useEffect(() => {
    const onCitedQuoteEvent = (evt: Event) => {
      const detail = (evt as CustomEvent<CitedPdfQuotePayload>).detail;
      if (detail && typeof detail.quote === 'string' && detail.quote.trim()) {
        handleInsertCitedQuote(detail);
      }
    };
    window.addEventListener('council:insert-cited-quote', onCitedQuoteEvent);
    return () => window.removeEventListener('council:insert-cited-quote', onCitedQuoteEvent);
  }, [handleInsertCitedQuote]);

  const handleJumpToSeq = useCallback(
    (seq: number) => {
      setReadingMode(false);
      setSelectedChannel('*');
      setHighlightedSeq(seq);
      navigateToMode('trace', { traceSub: 'board' });
    },
    [navigateToMode],
  );

  const handleOpenPieceByName = useCallback((name: string) => {
    setInspectedPieceName(name);
  }, []);

  const handleOpenSubAgentChat = useCallback(
    (agentName?: string) => {
      setReadingMode(false);
      setActiveSubAgentName(agentName || 'coordinator');
      navigateToMode('trace', { traceSub: 'agents' });
    },
    [navigateToMode],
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

  const chatPaneSkills = useMemo(
    () =>
      researchSkills.map((s) => ({
        id: s.id,
        slashCommand: `/${s.slug}`,
        label: s.title,
        description: s.description,
        promptTemplate: s.promptTemplate,
        badge: s.badge,
      })),
    [researchSkills],
  );

  const liveUsage = sessionUsage ?? session?.usageSummary ?? null;
  const liveCostUsd =
    (liveUsage as SessionUsageSummary | null)?.totalCostUsd ??
    (liveUsage as CouncilUsage | null)?.costUsd ??
    0;
  const liveBudgetCap =
    (liveUsage as SessionUsageSummary | null)?.budgetCapUsd ??
    (liveUsage as CouncilUsage | null)?.budgetUsd ??
    session?.budgetCapUsd ??
    null;

  const commandActions = useCommandPaletteActions({
    activeTab,
    studioPanelMode,
    libraryDocCount,
    libraryDocuments,
    libraryCollections,
    scopedDocIds,
    summaries,
    researchSkills,
    closedTabs,
    session,
    liveCostUsd,
    providerCount: providers.length,
    modelCount: models.length,
    theme,
    readingMode,
    setTheme,
    setReadingMode,
    setShortcutsOpen,
    setImportModalOpen,
    setShowSpawnModal,
    setInspectedPieceName,
    handleOpenHomeTab,
    handleOpenLibraryTab,
    handleOpenSettingsSection,
    handleOpenDocumentTab,
    handleToggleScopeDocument: actions.handleToggleScopeDocument,
    handleChatWithFolder,
    handleSelectSession,
    handleUseSkill,
    handleReopenClosedTab,
    navigateToMode,
    handleStartNewChat,
    handleWakeAllPieces: actions.handleWakeAllPieces,
    handleRunCitationAudit: actions.handleRunCitationAudit,
    handleAllocateModels: actions.handleAllocateModels,
    showToast,
  });

  const effectiveFullWidth = layoutSize === 'full' || readingMode;

  const handleProjectWiped = useCallback(
    (report: WipeProjectReport) => {
      setSummaries((prev) => prev.filter((s) => s.id !== report.wipedCouncilId));
      setTabs((prev) => prev.filter((t) => t.councilId !== report.wipedCouncilId));
      if (activeId === report.wipedCouncilId) {
        setActiveId('');
        clearSession();
      }
      void refreshSummaries();
      void refreshLibrary();
    },
    [activeId, clearSession, refreshLibrary, refreshSummaries, setActiveId, setTabs],
  );

  useEffect(() => {
    const stage = session?.orchestrationStage ?? null;
    const prevStage = prevStageRef.current;
    if (
      prevStage &&
      prevStage !== stage &&
      (stage === 'complete' || stage === 'completed' || stage === 'done' || stage === 'idle') &&
      (prevStage === 'planning' ||
        prevStage === 'researching' ||
        prevStage === 'synthesizing' ||
        prevStage === 'auditing')
    ) {
      setLiveAnnouncement('Research synthesis complete.');
    }
    prevStageRef.current = stage;
  }, [session?.orchestrationStage]);

  useEffect(() => {
    if (prevAuditBusyRef.current && !auditBusy) {
      setLiveAnnouncement('Citation claim audit finished.');
    }
    prevAuditBusyRef.current = auditBusy;
  }, [auditBusy]);

  const handleOpenWhatsNew = useCallback(() => {
    setWhatsNewOpen(true);
    markWhatsNewSeen();
    setUnreadWhatsNew(false);
  }, []);

  const hasProviderConfigured = useMemo(
    () =>
      llmProviders.some((p) => p.status === 'healthy' || p.status === 'degraded' || p.status === 'cooldown' || p.configured) ||
      apiKeys.length > 0,
    [llmProviders, apiKeys],
  );

  return (
    <div className="min-h-screen h-screen flex bg-desk text-ink overflow-hidden">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[100] focus:px-3 focus:py-2 focus:rounded-lg focus:bg-paper focus:text-ink focus:border focus:border-accent focus:shadow-md text-[12.5px] font-medium"
      >
        Skip to main content
      </a>
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only" data-testid="a11y-live-announcer">
        {liveAnnouncement}
      </div>
      {!readingMode && (
        <LeftNavigationRail
          collapsed={railCollapsed}
          onToggleCollapsed={() => setRailCollapsed((c) => !c)}
          mobileOpen={mobileRailOpen}
          onCloseMobile={() => setMobileRailOpen(false)}
          activeTabKind={activeTab.kind}
          activeCouncilId={activeTab.kind === 'session' ? activeTab.councilId ?? null : null}
          activeDocId={activeTab.kind === 'pdf' ? activeTab.docId ?? null : null}
          activeSettingsSection={activeTab.settingsSection ?? 'preferences'}
          onOpenHome={handleOpenHomeTab}
          onOpenLibrary={handleOpenLibraryTab}
          onOpenSearch={() => setCommandOpen(true)}
          onOpenSettings={handleOpenSettingsSection}
          onBackToApp={handleBackToApp}
          onCreateDeepResearch={handleStartNewChat}
          onCreateBlankReport={() => void actions.handleCreateBlankReport()}
          onCreateCollection={actions.handleCreateCollection}
          onUploadFiles={actions.handleChatVaultUpload}
          onOpenImportModal={() => setImportModalOpen(true)}
          summaries={summaries}
          documents={libraryDocuments}
          collections={libraryCollections}
          onSelectSession={handleSelectSession}
          onRenameSession={actions.handleRenameSession}
          onDeleteSession={actions.handleDeleteSession}
          onOpenDocument={handleOpenDocumentTab}
          onChatWithFolder={handleChatWithFolder}
          scopedDocIds={scopedDocIds}
          onToggleScopeDocument={actions.handleToggleScopeDocument}
          onToggleScopeFolder={actions.handleToggleScopeFolder}
          liveCostUsd={liveCostUsd}
          liveBudgetCap={liveBudgetCap}
          airGapEnabled={Boolean(airGapStatus?.enabled)}
          onOpenWhatsNew={handleOpenWhatsNew}
          hasUnreadWhatsNew={unreadWhatsNew}
        />
      )}

      <div className="flex-1 min-w-0 h-full flex flex-col overflow-hidden">
        {!readingMode && (
          <WorkspaceTabBar
            tabs={tabs}
            activeTabId={activeTab.id}
            onSelectTab={(id) => {
              setReadingMode(false);
              setActiveTabId(id);
            }}
            onCloseTab={handleCloseTab}
            onNewTab={handleOpenHomeTab}
            onTogglePinTab={handleTogglePinTab}
            onCloseOtherTabs={handleCloseOtherTabs}
            onCloseTabsToRight={handleCloseTabsToRight}
            onReopenClosedTab={handleReopenClosedTab}
            canReopenClosedTab={closedTabs.length > 0}
            railCollapsed={railCollapsed}
            onToggleRail={() => {
              if (window.innerWidth < 1024) setMobileRailOpen((o) => !o);
              else setRailCollapsed((c) => !c);
            }}
            isSessionTab={activeTab.kind === 'session'}
            studioOpen={studioOpen}
            onToggleStudioOpen={() => {
              setStudioOpen((open) => {
                const next = !open;
                if (next && layoutSize === 'full') setLayoutSize('split');
                return next;
              });
            }}
            studioPanelMode={studioPanelMode}
            onChangeStudioPanelMode={handleChangeStudioPanelMode}
            sseStatus={sseStatus}
            streamHealth={streamHealth}
            onResyncStream={resyncNow}
            airGapStatus={airGapStatus}
            onOpenPrivacySettings={() => handleOpenSettingsSection('privacy')}
            theme={theme}
            onChangeTheme={setTheme}
          />
        )}

        {!readingMode && activeTab.kind === 'session' && studioOpen && (
          <nav
            aria-label="Mobile session pane switcher"
            className="print:hidden lg:hidden shrink-0 border-b border-hairline bg-paper px-3 py-1 flex items-center gap-2"
          >
            <button
              type="button"
              onClick={() => setMobileFocus('chat')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[12px] font-medium border-b-2 transition-colors ${
                mobileFocus === 'chat'
                  ? 'border-ink text-ink'
                  : 'border-transparent text-ink-muted'
              }`}
            >
              <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
              Chat
            </button>
            {(['document', 'matrix', 'review', 'trace'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => handleChangeStudioPanelMode(m)}
                className={`px-2.5 py-1 text-[12px] font-medium capitalize border-b-2 transition-colors ${
                  mobileFocus === 'workspace' && studioPanelMode === m
                    ? 'border-ink text-ink'
                    : 'border-transparent text-ink-muted'
                }`}
              >
                {m === 'document' ? 'Report' : m}
              </button>
            ))}
          </nav>
        )}

        <main
          id="main-content"
          tabIndex={-1}
          className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden focus:outline-none"
        >
        {activeTab.kind === 'home' ? (
          <Suspense fallback={<WorkspaceViewFallback label="Home Launchpad" />}>
            <HomeLaunchpadView
              summaries={summaries}
              documents={libraryDocuments}
              collections={libraryCollections}
              skills={researchSkills}
              models={visibleChatModels}
              totalModelCount={models.length}
              selectedModel={selectedModel}
              selectedThinking={selectedThinking}
              selectedProvider={selectedProvider}
              researchMode={selectedResearchMode}
              onChangeModel={actions.handleModelChange}
              onChangeThinking={actions.handleThinkingChange}
              onChangeProvider={actions.handleProviderChange}
              onChangeResearchMode={setSelectedResearchMode}
              onOpenModelSettings={handleOpenProvidersSettings}
              scopedDocIds={scopedDocIds}
              onScopedDocIdsChange={setScopedDocIds}
              vaultUploading={vaultUploading}
              submitting={chatSubmitting}
              onLaunchPrompt={handleLaunchFromHome}
              onSelectSession={handleSelectSession}
              onUploadFiles={actions.handleChatVaultUpload}
              onOpenLibrary={handleOpenLibraryTab}
              onOpenImportModal={() => setImportModalOpen(true)}
              onStartNewResearch={handleStartNewChat}
              onChatWithDocument={handleChatWithDocument}
              onChatWithFolder={handleChatWithFolder}
              onOpenDocument={handleOpenDocumentTab}
              onQuickImportIdentifier={actions.handleQuickImportIdentifier}
              hasProviderConfigured={hasProviderConfigured}
              onOpenAudit={actions.handleRunCitationAudit}
            />
          </Suspense>
        ) : activeTab.kind === 'settings' ? (
          <Suspense fallback={<WorkspaceViewFallback label="Workspace Settings" />}>
            <SettingsWorkspaceView
              section={activeTab.settingsSection ?? 'preferences'}
              onChangeSection={handleOpenSettingsSection}
              theme={theme}
              onChangeTheme={setTheme}
              readingMode={readingMode}
              onChangeReadingMode={setReadingMode}
              blockTier4Default={blockTier4Default}
              onToggleBlockTier4Default={handleToggleBlockTier4Default}
              skills={researchSkills}
              onUseSkill={handleUseSkill}
              onSaveCustomSkill={handleSaveCustomSkill}
              onDeleteCustomSkill={handleDeleteCustomSkill}
              usage={liveUsage}
              budgetUsd={liveBudgetCap}
              currentCostUsd={liveCostUsd}
              onSetBudget={actions.handleSetBudget}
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
              onUpdateVisibleModels={actions.handleUpdateVisibleModels}
              onUpdatePolicy={actions.handleUpdateProviderPolicy}
              libraryDocCount={libraryDocCount}
              onOpenImportModal={() => setImportModalOpen(true)}
              onOpenLibrary={handleOpenLibraryTab}
              summaries={summaries}
              onAirGapChanged={setAirGapStatus}
              onProjectWiped={handleProjectWiped}
            />
          </Suspense>
        ) : activeTab.kind === 'library' || activeTab.kind === 'pdf' ? (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <Suspense fallback={<WorkspaceViewFallback label="Global Library" />}>
              <KnowledgeVaultView
                key={activeTab.kind === 'pdf' ? activeTab.id : 'library'}
                councilId={!isDraftNewChat && session ? session.id : null}
                scopedDocIds={scopedDocIds}
                onScopedDocIdsChange={setScopedDocIds}
                onAskInCouncilChat={handleAskInCouncilChat}
                focusCitation={getActiveTabFocusCitation(focusCitationsByTab, activeTab)}
                onClearFocusCitation={clearActiveTabFocusCitation}
                onLibraryChanged={handleLibraryChanged}
                onNotice={(msg) => showToast(msg)}
              />
            </Suspense>
          </div>
        ) : (
          <Suspense fallback={<WorkspaceViewFallback label="Research Workspace" />}>
            <SessionSplitWorkspace
              splitContainerRef={splitContainerRef}
              isDraggingSplit={isDraggingSplit}
              setIsDraggingSplit={setIsDraggingSplit}
              effectiveFullWidth={effectiveFullWidth}
              studioOpen={studioOpen}
              chatWidthPct={chatWidthPct}
              setChatWidthPct={setChatWidthPct}
              mobileFocus={mobileFocus}
              layoutSize={layoutSize}
              onChangeLayoutSize={handleLayoutSizeChange}
              readingMode={readingMode}
              setReadingMode={setReadingMode}
              loadError={loadError}
              isDraftNewChat={isDraftNewChat}
              session={session}
              onSessionUpdated={handleSessionUpdatedFromChild}
              streamHealth={streamHealth}
              onResyncStream={resyncNow}
              onPrependOlderMessages={handlePrependOlderMessages}
              onPrependOlderBoard={handlePrependOlderBoard}
              onResumeRun={actions.handleResumeRun}
              onCompactNow={actions.handleCompactNow}
              summaries={summaries}
              visibleChatModels={visibleChatModels}
              models={models}
              llmProviders={llmProviders}
              apiKeys={apiKeys}
              selectedModel={selectedModel}
              selectedThinking={selectedThinking}
              selectedProvider={selectedProvider}
              selectedResearchMode={selectedResearchMode}
              selectedChatMode={selectedChatMode}
              chatSubmitting={chatSubmitting}
              onChangeModel={actions.handleModelChange}
              onChangeThinking={actions.handleThinkingChange}
              onChangeProvider={actions.handleProviderChange}
              onChangeResearchMode={setSelectedResearchMode}
              onChangeChatMode={setSelectedChatMode}
              onSelectSession={handleSelectSession}
              onRenameSession={actions.handleRenameSession}
              onDeleteSession={actions.handleDeleteSession}
              onStartNewChat={handleStartNewChat}
              onSendChatPrompt={(prompt: string, opts?: SendChatPromptOptions) =>
                actions.handleSendChatPrompt(prompt, opts)
              }
              onStopRun={actions.handleStopRun}
              onEditMessage={actions.handleEditMessage}
              onRetryMessage={actions.handleRetryMessage}
              onOpenReport={handleOpenReport}
              onOpenTraceOverview={handleOpenTraceOverview}
              onOpenSubAgentChat={handleOpenSubAgentChat}
              onOpenTraceBoard={handleOpenTraceBoard}
              onOpenProvidersSettings={handleOpenProvidersSettings}
              libraryDocCount={libraryDocCount}
              vaultUploading={vaultUploading}
              onUploadVaultFiles={actions.handleChatVaultUpload}
              onOpenLibraryTab={handleOpenLibraryTab}
              scopedDocIds={scopedDocIds}
              onScopedDocIdsChange={setScopedDocIds}
              libraryDocuments={libraryDocuments}
              libraryCollections={libraryCollections}
              onOpenDocumentTab={handleOpenDocumentTab}
              onQuickImportIdentifier={actions.handleQuickImportIdentifier}
              onOpenImportModal={() => setImportModalOpen(true)}
              onRunCitationAudit={actions.handleRunCitationAudit}
              onOpenShortcuts={() => setShortcutsOpen(true)}
              chatPaneSkills={chatPaneSkills}
              quotedExcerpt={quotedExcerpt}
              onClearQuotedExcerpt={() => setQuotedExcerpt(null)}
              onInsertIntoManuscript={handleInsertIntoManuscript}
              onProposeManuscriptPatch={handleProposeManuscriptPatch}
              studioPanelMode={studioPanelMode}
              setStudioPanelMode={setStudioPanelMode}
              reportSurfaceMode={reportSurfaceMode}
              setReportSurfaceMode={setReportSurfaceMode}
              traceSubView={traceSubView}
              setTraceSubView={setTraceSubView}
              selectedChannel={selectedChannel}
              setSelectedChannel={setSelectedChannel}
              highlightedSeq={highlightedSeq}
              activeSubAgentMember={activeSubAgentMember}
              liveUsage={liveUsage}
              onSetBudget={actions.handleSetBudget}
              onJumpToSeq={handleJumpToSeq}
              onOpenPieceByName={handleOpenPieceByName}
              onRelayFeedback={actions.handleRelayFeedback}
              onPostMessage={actions.handlePostMessage}
              onCreateChannel={actions.handleCreateChannel}
              onSendDirectSubAgentMessage={actions.handleSendDirectSubAgentMessage}
              onOpenSpawnModal={handleOpenSpawnModal}
              onRunMonitorTick={actions.handleRunMonitorTick}
              onRunTurn={actions.handleRunTurn}
              onSwitchModel={actions.handleSwitchModel}
              onWakeAllPieces={actions.handleWakeAllPieces}
              onAllocateModels={actions.handleAllocateModels}
              monitorBusy={monitorBusy}
              auditBusy={auditBusy}
              wakeAllBusy={wakeAllBusy}
              allocateBusy={allocateBusy}
              onSaveReport={actions.handleSaveReport}
              theme={theme}
              setTheme={setTheme}
              onOpenLibraryPassage={handleOpenLibraryPassage}
              onAskChatWithExcerpt={handleAskChatWithExcerpt}
              pendingManuscriptAction={pendingManuscriptAction}
              onConsumePendingChatAction={() => setPendingManuscriptAction(null)}
            />
          </Suspense>
        )}
        </main>
      </div>

      <AppOverlays
        importModalOpen={importModalOpen}
        onCloseImportModal={() => setImportModalOpen(false)}
        councilId={!isDraftNewChat && session ? session.id : null}
        libraryCollections={libraryCollections}
        onImportedSources={actions.handleImportedSources}
        commandOpen={commandOpen}
        onCloseCommand={handleCloseCommand}
        commandActions={commandActions}
        inspectedMember={inspectedMember}
        models={models}
        nowLine={session?.view.now?.[inspectedMember?.name ?? '']}
        onClosePieceDrawer={handleClosePieceDrawer}
        onSwitchModel={actions.handleSwitchModel}
        onRunTurn={actions.handleRunTurn}
        onKillPiece={actions.handleKillPiece}
        session={session}
        showSpawnModal={showSpawnModal}
        onCloseSpawnModal={handleCloseSpawnModal}
        onSpawnPiece={actions.handleSpawnPiece}
        shortcutsOpen={shortcutsOpen}
        onCloseShortcuts={() => setShortcutsOpen(false)}
        whatsNewOpen={whatsNewOpen}
        onCloseWhatsNew={() => setWhatsNewOpen(false)}
        globalError={loadError}
        onDismissGlobalError={() => setLoadError(null)}
        onOpenProvidersSettings={handleOpenProvidersSettings}
        onOpenPrivacySettings={() => handleOpenSettingsSection('privacy')}
        toastNotice={toastNotice}
        onDismissToast={() => setToastNotice(null)}
        onToastHoverChange={setToastHovered}
      />
    </div>
  );
}
