import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { MessageAiIcon } from './components/icons';
import type {
  BoardMessage,
  ChatMessage,
  CouncilMember,
  CouncilSession,
  LibraryReadingStatus,
  ModelCatalogEntry,
  ModelCatalogMeta,
  SessionUsageSummary,
  WipeProjectReport,
} from './council/types';
import {
  councilClient,
  type CouncilUsage,
  type LibraryCollection,
  type LibraryDocument,
} from './council/client';
import {
  deleteCustomResearchSkill,
  upsertCustomResearchSkill,
  type ResearchSkill,
  type ResearchSkillCategory,
} from './council/researchSkills';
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
import { MobileBottomDock } from './components/MobileBottomDock';
import { LeftNavigationRail } from './components/LeftNavigationRail';
import { PastePreviewDrawer } from './components/PastePreviewDrawer';
import {
  PASTE_PREVIEW_EVENT,
  type PastePreviewRequestDetail,
} from './components/pastePreviewEvents';
import { extractClipboardFiles } from './components/chat/chatHelpers';
import { AppSidebarLayout } from './components/layout/AppSidebarLayout';
import { AppOverlays } from './components/app/AppOverlays';
import { useCommandPaletteActions } from './components/app/useCommandPaletteActions';
import { useCouncilSessionActions } from './components/app/useCouncilSessionActions';
import {
  resolveInitialActiveId,
  selectPreferredSessionId,
  useSessionSubscription,
} from './components/app/useSessionSubscription';
import { useWorkspaceKeyboardShortcuts } from './components/app/useWorkspaceKeyboardShortcuts';
import { useWorkspaceTabs } from './components/app/useWorkspaceTabs';
import type { SendChatPromptOptions } from './components/chat/types';
import {
  formatCitedQuoteAsManuscriptAction,
  makeDraftSessionTab,
  makeSessionTab,
  parseHashRoute,
  TIER4_DEFAULT_KEY,
  type CitedPdfQuotePayload,
  type StudioMode,
} from './components/app/workspaceNavigation';
import { WorkspaceViewFallback } from './components/app/WorkspaceViewFallback';
import { Button, StatusBanner } from './components/ui';
import {
  dismissPersistentBannerKey,
  shouldShowPersistentBanner,
} from './design/statusAndOptimisticHelpers';
import {
  requestOpenStudioFeature,
  STUDIO_FEATURE_OPEN_EVENT,
} from './components/studio/featurePanelRegistry';
import { markWhatsNewSeen } from './council/whatsNew';
import type { LibraryPassageFocus } from './components/KnowledgeVaultView';
import type { PdfHighlight } from './components/PdfPassageViewer';
import {
  mapRawStatusToSubagentDisplay,
  useComposerStore,
  useOrchestrationStreamStore,
  useResearchPanelsStore,
  useThemeStore,
  useThreadStore,
  useUiLayoutStore,
  type SubagentTreeNode,
} from './stores';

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
const ImportManuscriptDrawer = lazy(() =>
  import('./components/studio/ImportManuscriptDrawer').then((m) => ({
    default: m.ImportManuscriptDrawer,
  })),
);
const WholeThesisExportDrawer = lazy(() =>
  import('./components/studio/WholeThesisExportDrawer').then((m) => ({
    default: m.WholeThesisExportDrawer,
  })),
);

const HomeLaunchpadView = lazy(loadHomeLaunchpadView);
const SettingsWorkspaceView = lazy(loadSettingsWorkspaceView);
const KnowledgeVaultView = lazy(loadKnowledgeVaultView);
const SessionSplitWorkspace = lazy(loadSessionSplitWorkspace);

export default function App() {
  const initialRoute = useMemo(() => parseHashRoute(), []);

  // Theme store slices
  const theme = useThemeStore((s) => s.theme);
  const setTheme = useThemeStore((s) => s.setTheme);
  const applyCurrentTheme = useThemeStore((s) => s.applyCurrentTheme);

  // UI layout store slices
  const railCollapsed = useUiLayoutStore((s) => s.railCollapsed);
  const setRailCollapsed = useUiLayoutStore((s) => s.setRailCollapsed);
  const mobileRailOpen = useUiLayoutStore((s) => s.mobileRailOpen);
  const setMobileRailOpen = useUiLayoutStore((s) => s.setMobileRailOpen);
  const subagentTreeOpen = useUiLayoutStore((s) => s.subagentTreeOpen);
  const setSubagentTreeOpen = useUiLayoutStore((s) => s.setSubagentTreeOpen);
  const studioOpen = useUiLayoutStore((s) => s.studioOpen);
  const setStudioOpen = useUiLayoutStore((s) => s.setStudioOpen);
  const studioPanelMode = useUiLayoutStore((s) => s.studioPanelMode);
  const setStudioPanelMode = useUiLayoutStore((s) => s.setStudioPanelMode);
  const reportSurfaceMode = useUiLayoutStore((s) => s.reportSurfaceMode);
  const setReportSurfaceMode = useUiLayoutStore((s) => s.setReportSurfaceMode);
  const openSubagentInSidePane = useUiLayoutStore((s) => s.openSubagentInSidePane);
  const readingMode = useUiLayoutStore((s) => s.readingMode);
  const setReadingMode = useUiLayoutStore((s) => s.setReadingMode);
  const commandOpen = useUiLayoutStore((s) => s.commandOpen);
  const setCommandOpen = useUiLayoutStore((s) => s.setCommandOpen);
  const shortcutsOpen = useUiLayoutStore((s) => s.shortcutsOpen);
  const setShortcutsOpen = useUiLayoutStore((s) => s.setShortcutsOpen);
  const whatsNewOpen = useUiLayoutStore((s) => s.whatsNewOpen);
  const setWhatsNewOpen = useUiLayoutStore((s) => s.setWhatsNewOpen);
  const unreadWhatsNew = useUiLayoutStore((s) => s.unreadWhatsNew);
  const setUnreadWhatsNew = useUiLayoutStore((s) => s.setUnreadWhatsNew);
  const importModalOpen = useUiLayoutStore((s) => s.importModalOpen);
  const setImportModalOpen = useUiLayoutStore((s) => s.setImportModalOpen);
  const showSpawnModal = useUiLayoutStore((s) => s.showSpawnModal);
  const setShowSpawnModal = useUiLayoutStore((s) => s.setShowSpawnModal);
  const liveAnnouncement = useUiLayoutStore((s) => s.liveAnnouncement);
  const setLiveAnnouncement = useUiLayoutStore((s) => s.setLiveAnnouncement);
  const mobileFocus = useUiLayoutStore((s) => s.mobileFocus);
  const setMobileFocus = useUiLayoutStore((s) => s.setMobileFocus);
  const chatWidthPct = useUiLayoutStore((s) => s.chatWidthPct);
  const setChatWidthPct = useUiLayoutStore((s) => s.setChatWidthPct);
  const layoutSize = useUiLayoutStore((s) => s.layoutSize);
  const setLayoutSize = useUiLayoutStore((s) => s.setLayoutSize);
  const setRightPanelTab = useUiLayoutStore((s) => s.setRightPanelTab);
  const openPdfBesideDraftStore = useResearchPanelsStore((s) => s.openPdfBesideDraft);
  const [importManuscriptOpen, setImportManuscriptOpen] = useState(false);
  const [wholeThesisExportOpen, setWholeThesisExportOpen] = useState(false);
  const [wholeThesisProjectId, setWholeThesisProjectId] = useState<string | null>(null);
  const isDraggingSplit = useUiLayoutStore((s) => s.isDraggingSplit);
  const setIsDraggingSplit = useUiLayoutStore((s) => s.setIsDraggingSplit);
  const monitorBusy = useUiLayoutStore((s) => s.monitorBusy);
  const setMonitorBusy = useUiLayoutStore((s) => s.setMonitorBusy);
  const auditBusy = useUiLayoutStore((s) => s.auditBusy);
  const setAuditBusy = useUiLayoutStore((s) => s.setAuditBusy);
  const wakeAllBusy = useUiLayoutStore((s) => s.wakeAllBusy);
  const setWakeAllBusy = useUiLayoutStore((s) => s.setWakeAllBusy);
  const allocateBusy = useUiLayoutStore((s) => s.allocateBusy);
  const setAllocateBusy = useUiLayoutStore((s) => s.setAllocateBusy);
  const toastNotice = useUiLayoutStore((s) => s.toastNotice);
  const toastHovered = useUiLayoutStore((s) => s.toastHovered);
  const setToastHovered = useUiLayoutStore((s) => s.setToastHovered);
  const showToast = useUiLayoutStore((s) => s.showToast);
  const dismissToast = useUiLayoutStore((s) => s.dismissToast);

  // Thread store slices
  const summaries = useThreadStore((s) => s.summaries);
  const setSummaries = useThreadStore((s) => s.setSummaries);
  const activeId = useThreadStore((s) => s.activeId);
  const setActiveId = useThreadStore((s) => s.setActiveId);
  const isDraftNewChat = useThreadStore((s) => s.isDraftNewChat);
  const setIsDraftNewChat = useThreadStore((s) => s.setIsDraftNewChat);
  const session = useThreadStore((s) => s.session);
  const setSession = useThreadStore((s) => s.setSession);
  const sseStatus = useThreadStore((s) => s.sseStatus);
  const setSseStatus = useThreadStore((s) => s.setSseStatus);
  const sessionUsage = useThreadStore((s) => s.sessionUsage);
  const setSessionUsage = useThreadStore((s) => s.setSessionUsage);
  const loadError = useThreadStore((s) => s.loadError);
  const setLoadError = useThreadStore((s) => s.setLoadError);
  const providers = useThreadStore((s) => s.providers);
  const llmProviders = useThreadStore((s) => s.llmProviders);
  const apiKeys = useThreadStore((s) => s.apiKeys);
  const models = useThreadStore((s) => s.models);
  const setModels = useThreadStore((s) => s.setModels);
  const catalogMeta = useThreadStore((s) => s.catalogMeta);
  const setCatalogMeta = useThreadStore((s) => s.setCatalogMeta);
  const catalogRefreshing = useThreadStore((s) => s.catalogRefreshing);
  const setCatalogRefreshing = useThreadStore((s) => s.setCatalogRefreshing);
  const airGapStatus = useThreadStore((s) => s.airGapStatus);
  const setAirGapStatus = useThreadStore((s) => s.setAirGapStatus);
  const applyProvidersSnapshot = useThreadStore((s) => s.applyProvidersSnapshot);
  const libraryDocuments = useThreadStore((s) => s.libraryDocuments);
  const setLibraryDocuments = useThreadStore((s) => s.setLibraryDocuments);
  const libraryCollections = useThreadStore((s) => s.libraryCollections);
  const setLibraryCollections = useThreadStore((s) => s.setLibraryCollections);
  const scopedDocIds = useThreadStore((s) => s.scopedDocIds);
  const setScopedDocIds = useThreadStore((s) => s.setScopedDocIds);
  const libraryDocCount = useThreadStore((s) => s.libraryDocCount);
  const setLibraryDocCount = useThreadStore((s) => s.setLibraryDocCount);
  const researchSkills = useThreadStore((s) => s.researchSkills);
  const setResearchSkills = useThreadStore((s) => s.setResearchSkills);
  const blockTier4Default = useThreadStore((s) => s.blockTier4Default);
  const setBlockTier4Default = useThreadStore((s) => s.setBlockTier4Default);
  const selectedChannel = useThreadStore((s) => s.selectedChannel);
  const setSelectedChannel = useThreadStore((s) => s.setSelectedChannel);
  const highlightedSeq = useThreadStore((s) => s.highlightedSeq);
  const setHighlightedSeq = useThreadStore((s) => s.setHighlightedSeq);
  const inspectedPieceName = useThreadStore((s) => s.inspectedPieceName);
  const setInspectedPieceName = useThreadStore((s) => s.setInspectedPieceName);
  const activeSubAgentName = useThreadStore((s) => s.activeSubAgentName);
  const setActiveSubAgentName = useThreadStore((s) => s.setActiveSubAgentName);

  // Composer store slices
  const selectedModel = useComposerStore((s) => s.selectedModel);
  const setSelectedModel = useComposerStore((s) => s.setSelectedModel);
  const selectedThinking = useComposerStore((s) => s.selectedThinking);
  const setSelectedThinking = useComposerStore((s) => s.setSelectedThinking);
  const selectedProvider = useComposerStore((s) => s.selectedProvider);
  const setSelectedProvider = useComposerStore((s) => s.setSelectedProvider);
  const selectedResearchMode = useComposerStore((s) => s.selectedResearchMode);
  const setSelectedResearchMode = useComposerStore((s) => s.setSelectedResearchMode);
  const selectedChatMode = useComposerStore((s) => s.selectedChatMode);
  const setSelectedChatMode = useComposerStore((s) => s.setSelectedChatMode);
  const chatSubmitting = useComposerStore((s) => s.chatSubmitting);
  const setChatSubmitting = useComposerStore((s) => s.setChatSubmitting);
  const vaultUploading = useComposerStore((s) => s.vaultUploading);
  const setVaultUploading = useComposerStore((s) => s.setVaultUploading);
  const quotedExcerpt = useComposerStore((s) => s.quotedExcerpt);
  const setQuotedExcerpt = useComposerStore((s) => s.setQuotedExcerpt);
  const pendingManuscriptAction = useComposerStore((s) => s.pendingManuscriptAction);
  const setPendingManuscriptAction = useComposerStore((s) => s.setPendingManuscriptAction);

  // Orchestration WS ThreadStream store slices
  const wsSubagentTree = useOrchestrationStreamStore((s) => s.subagentTree);
  const connectOrchestrationWs = useOrchestrationStreamStore((s) => s.connect);
  const disconnectOrchestrationWs = useOrchestrationStreamStore((s) => s.disconnect);
  const subscribeOrchestrationThread = useOrchestrationStreamStore((s) => s.subscribeThread);
  const setSubagentSummaries = useOrchestrationStreamStore((s) => s.setSubagentSummaries);
  const setPendingRequests = useOrchestrationStreamStore((s) => s.setPendingRequests);
  const activeWsThreadId = useOrchestrationStreamStore((s) => s.activeThreadId);

  const prevStageRef = useRef<string | null>(null);
  const [pasteQueue, setPasteQueue] = useState<PastePreviewRequestDetail | null>(null);
  const [dismissedBannerKeys, setDismissedBannerKeys] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    const onPastePreviewRequest = (ev: Event) => {
      const detail = (ev as CustomEvent<PastePreviewRequestDetail>).detail;
      if (detail?.files && detail.files.length > 0) {
        setPasteQueue(detail);
      }
    };

    const onGlobalWindowPaste = (ev: ClipboardEvent) => {
      if (ev.defaultPrevented) return;
      const target = ev.target;
      if (target instanceof Element && target.closest('[data-testid="paste-preview-drawer"]')) return;
      if (target instanceof HTMLInputElement && target.type !== 'file') return;
      if (target instanceof HTMLTextAreaElement) return;
      if (target instanceof HTMLElement && target.isContentEditable) return;
      const files = extractClipboardFiles(ev.clipboardData);
      if (files.length === 0) return;
      ev.preventDefault();
      setPasteQueue({ files, sourceLabel: 'Workspace' });
    };

    window.addEventListener(PASTE_PREVIEW_EVENT, onPastePreviewRequest);
    window.addEventListener('paste', onGlobalWindowPaste);
    return () => {
      window.removeEventListener(PASTE_PREVIEW_EVENT, onPastePreviewRequest);
      window.removeEventListener('paste', onGlobalWindowPaste);
    };
  }, []);
  const prevAuditBusyRef = useRef(false);
  const splitContainerRef = useRef<HTMLDivElement>(null);

  // Initialize initial route state into stores once on mount.
  useEffect(() => {
    const initActive = resolveInitialActiveId(initialRoute.councilId);
    if (initActive) setActiveId(initActive);
    if (initialRoute.mode === 'evidence') {
      setStudioPanelMode('matrix');
      setReportSurfaceMode('matrix');
    } else if (initialRoute.mode === 'subagents') {
      setStudioPanelMode('subagents');
    }
    connectOrchestrationWs();
    return () => {
      disconnectOrchestrationWs();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Subscribe to `root:${activeId}` on `/ws/orchestration` and hydrate unified subagent summaries.
  useEffect(() => {
    if (!activeId || isDraftNewChat) return;
    const rootThreadId = `root:${activeId}`;
    void subscribeOrchestrationThread(rootThreadId).catch(() => {});
    let cancelled = false;
    void councilClient
      .getCouncilSubagents(activeId)
      .then((res) => {
        if (cancelled) return;
        setSubagentSummaries(res.rootThreadId || rootThreadId, res.subagents ?? []);
        setPendingRequests(res.rootThreadId || rootThreadId, res.pendingRequests ?? []);
      })
      .catch(() => {
        // Session may have no orchestration root thread yet; fall back quietly.
      });
    return () => {
      cancelled = true;
    };
  }, [activeId, isDraftNewChat, subscribeOrchestrationThread, setSubagentSummaries, setPendingRequests]);

  useEffect(() => {
    if (!toastNotice || toastHovered) return;
    const timer = window.setTimeout(() => {
      dismissToast(toastNotice.id);
    }, 4500);
    return () => window.clearTimeout(timer);
  }, [toastNotice, toastHovered, dismissToast]);

  useEffect(() => {
    applyCurrentTheme();
  }, [theme, applyCurrentTheme]);

  useEffect(() => {
    const conn = (
      navigator as Navigator & {
        connection?: { saveData?: boolean; effectiveType?: string };
      }
    ).connection;
    if (
      conn?.saveData ||
      conn?.effectiveType === 'slow-2g' ||
      conn?.effectiveType === '2g' ||
      conn?.effectiveType === '3g'
    ) {
      return;
    }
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
    handleOpenLibraryPassage: openLibraryPassageInTab,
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
    [refreshLibrary, setLibraryDocCount],
  );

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

    // Decouple boot calls so workspace sessions, library, providers, and air-gap status
    // hydrate independently in parallel without blocking on slow provider discovery.
    void councilClient
      .listCouncils()
      .then((councilsRes) => {
        if (cancelled) return;
        setSummaries(councilsRes.councils);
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
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(
            err instanceof Error ? err.message : 'Failed to connect to /council server.',
          );
        }
      });

    void councilClient
      .getProviders(false)
      .then((providersRes) => {
        if (!cancelled) applyProvidersSnapshot(providersRes);
      })
      .catch(() => {
        // Non-fatal at boot; user can still view sessions and retry in Settings.
      });

    void councilClient
      .getAirGapStatus()
      .then((airGapRes) => {
        if (!cancelled && airGapRes) setAirGapStatus(airGapRes);
      })
      .catch(() => {});

    void refreshLibrary();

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
      opts?: { reportMode?: ReportSurfaceMode },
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
      } else if (mode === 'subagents') {
        setStudioPanelMode('subagents');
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

  const handleOpenNoveltyCheck = useCallback(() => {
    requestOpenStudioFeature('novelty-grid');
    if (session) {
      setReadingMode(false);
      setIsDraftNewChat(false);
      setStudioOpen(true);
      setStudioPanelMode('document');
      setReportSurfaceMode('document');
      openOrFocusTab(makeSessionTab(session.id, session.title));
      return;
    }
    if (summaries.length > 0) {
      const target = summaries[0];
      setReadingMode(false);
      setIsDraftNewChat(false);
      setActiveId(target.id);
      setStudioOpen(true);
      setStudioPanelMode('document');
      setReportSurfaceMode('document');
      openOrFocusTab(makeSessionTab(target.id, target.title));
      return;
    }
    void actions.handleCreateBlankReport().then(() => {
      requestOpenStudioFeature('novelty-grid');
    });
  }, [session, summaries, openOrFocusTab, actions]);

  useEffect(() => {
    const onOpenStudioFeature = () => {
      if (!session) return;
      setReadingMode(false);
      setIsDraftNewChat(false);
      setStudioOpen(true);
      setStudioPanelMode('document');
      setReportSurfaceMode('document');
    };
    window.addEventListener(STUDIO_FEATURE_OPEN_EVENT, onOpenStudioFeature);
    return () => {
      window.removeEventListener(STUDIO_FEATURE_OPEN_EVENT, onOpenStudioFeature);
    };
  }, [session]);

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
  const handleOpenSubagents = useCallback(
    () => navigateToMode('subagents'),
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
      void actions.handleSendChatPrompt(prompt, { chatMode: selectedChatMode });
    },
    [actions, selectedChatMode],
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
      void actions.handleSendChatPrompt(prompt, { chatMode: selectedChatMode });
    },
    [readingMode, layoutSize, handleLayoutSizeChange, showToast, actions, selectedChatMode],
  );

  const handleOpenWholeThesisExport = useCallback((projectId?: string) => {
    setWholeThesisProjectId(projectId ?? null);
    setWholeThesisExportOpen(true);
  }, []);

  const handleLibraryReadingStatusUpdated = useCallback(
    (docId: string, status: LibraryReadingStatus) => {
      setLibraryDocuments((prev) =>
        prev.map((d) => (d.id === docId ? { ...d, readingStatus: status } : d)),
      );
    },
    [setLibraryDocuments],
  );

  const handleOpenPdfBesideDraft = useCallback(
    (
      doc: LibraryDocument,
      page = 1,
      opts?: { highlight?: PdfHighlight | null; textFallback?: string | null },
    ) => {
      setReadingMode(false);
      openPdfBesideDraftStore({
        doc,
        page,
        highlight: opts?.highlight ?? null,
        textFallback: opts?.textFallback ?? null,
      });
      setStudioOpen(true);
      setRightPanelTab('report');
      setStudioPanelMode('document');
      setReportSurfaceMode('document');
      setMobileFocus('workspace');

      if (session && !isDraftNewChat) {
        if (activeTab.kind !== 'session') {
          openOrFocusTab(makeSessionTab(session.id, session.title));
        }
        return;
      }

      if (summaries.length > 0) {
        const target = summaries[0]!;
        setIsDraftNewChat(false);
        setActiveId(target.id);
        openOrFocusTab(makeSessionTab(target.id, target.title));
        return;
      }

      void actions.handleCreateBlankDocument();
    },
    [
      setReadingMode,
      openPdfBesideDraftStore,
      setStudioOpen,
      setRightPanelTab,
      setStudioPanelMode,
      setReportSurfaceMode,
      setMobileFocus,
      session,
      isDraftNewChat,
      activeTab.kind,
      openOrFocusTab,
      summaries,
      setIsDraftNewChat,
      setActiveId,
      actions,
    ],
  );

  const handleOpenLibraryPassage = useCallback(
    (focus: LibraryPassageFocus) => {
      if (activeTab.kind === 'session' && session && !isDraftNewChat) {
        const matched = libraryDocuments.find((d) => d.id === focus.docId);
        if (matched) {
          const highlight: PdfHighlight | null =
            focus.text || focus.bbox || focus.bboxes
              ? {
                  page: focus.page ?? 1,
                  bbox: focus.bbox,
                  bboxes: focus.bboxes,
                  text: focus.text,
                }
              : null;
          handleOpenPdfBesideDraft(matched, focus.page ?? 1, {
            highlight,
            textFallback: focus.text ?? null,
          });
          return;
        }
      }
      openLibraryPassageInTab(focus);
    },
    [
      activeTab.kind,
      session,
      isDraftNewChat,
      libraryDocuments,
      handleOpenPdfBesideDraft,
      openLibraryPassageInTab,
    ],
  );

  const handleRouteChatActionToManuscript = useCallback(
    (payload: ChatManuscriptActionPayload, targetSessionOverride?: CouncilSession | null) => {
      const targetSession = targetSessionOverride ?? session;
      if (!targetSession) {
        showToast('Open or create a manuscript session first.');
        return;
      }
      if (activeTab.kind !== 'session') {
        openOrFocusTab(makeSessionTab(targetSession.id, targetSession.title));
      }
      setReadingMode(false);
      setStudioOpen(true);
      setRightPanelTab('report');
      setStudioPanelMode('document');
      setReportSurfaceMode('document');
      setMobileFocus('workspace');
      setPendingManuscriptAction(payload);
    },
    [
      session,
      activeTab.kind,
      openOrFocusTab,
      setReadingMode,
      setStudioOpen,
      setRightPanelTab,
      setStudioPanelMode,
      setReportSurfaceMode,
      setMobileFocus,
      setPendingManuscriptAction,
      showToast,
    ],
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
    async (payload: CitedPdfQuotePayload) => {
      let targetSession: CouncilSession | null =
        session && !isDraftNewChat ? session : null;

      if (!targetSession) {
        try {
          const created = await councilClient.createCouncil({
            title: 'Untitled Manuscript',
            researchBrief: '',
            autoRun: false,
          });
          targetSession = created;
          setIsDraftNewChat(false);
          setActiveId(created.id);
          applyServerUpdate(created, created.streamSeq);
          openOrFocusTab(makeSessionTab(created.id, created.title));
          void refreshSummaries();
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Unable to create draft for quote.');
          return;
        }
      }

      let resolvedEvidenceId = payload.evidenceId;
      if (payload.docId) {
        try {
          const linked = await councilClient.linkLibraryDocToEvidence(targetSession.id, {
            docId: payload.docId,
            pageNumber: payload.page,
            excerpt: payload.quote,
          });
          resolvedEvidenceId = linked.evidence.id;
          targetSession = linked.session;
          handleSessionUpdatedFromChild(linked.session);
        } catch {
          // Graceful fallback: insert quote with title & page number even if evidence link fails
        }
      }

      const action = formatCitedQuoteAsManuscriptAction({
        ...payload,
        evidenceId: resolvedEvidenceId,
      });
      handleRouteChatActionToManuscript(action, targetSession);
      const label =
        payload.mode === 'paraphrase'
          ? `Inserted citation for "${payload.title}" (p. ${payload.page}).`
          : `Sent quote from "${payload.title}" (p. ${payload.page}) to Draft.`;
      showToast(label);
    },
    [
      session,
      isDraftNewChat,
      setIsDraftNewChat,
      setActiveId,
      applyServerUpdate,
      openOrFocusTab,
      refreshSummaries,
      handleSessionUpdatedFromChild,
      handleRouteChatActionToManuscript,
      showToast,
    ],
  );

  useEffect(() => {
    const onCitedQuoteEvent = (evt: Event) => {
      const detail = (evt as CustomEvent<CitedPdfQuotePayload>).detail;
      if (detail && typeof detail.quote === 'string' && detail.quote.trim()) {
        void handleInsertCitedQuote(detail);
      }
    };
    window.addEventListener('council:insert-cited-quote', onCitedQuoteEvent);
    return () => window.removeEventListener('council:insert-cited-quote', onCitedQuoteEvent);
  }, [handleInsertCitedQuote]);

  const handleJumpToSeq = useCallback(
    (seq: number, channel?: string) => {
      setReadingMode(false);
      setHighlightedSeq(seq);
      if (channel && channel !== 'chat') {
        setSelectedChannel(channel);
        navigateToMode('subagents');
      } else {
        navigateToMode('studio');
      }
    },
    [navigateToMode],
  );

  const handleOpenPieceByName = useCallback((name: string) => {
    setInspectedPieceName(name);
  }, []);

  const handleOpenSubAgentChat = useCallback(
    (agentName?: string) => {
      setReadingMode(false);
      if (agentName && agentName !== 'coordinator') {
        const targetId = agentName.startsWith('member:') || agentName.includes(':') ? agentName : `member:${agentName}`;
        setActiveSubAgentName(agentName);
        openSubagentInSidePane(targetId, agentName);
        return;
      }
      navigateToMode('subagents');
    },
    [navigateToMode, openSubagentInSidePane],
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
    handleCreateBlankDocument: () => void actions.handleCreateBlankDocument(),
    onOpenImportManuscript: () => setImportManuscriptOpen(true),
    onOpenWholeThesisExport: () => handleOpenWholeThesisExport(),
    handleWakeAllPieces: actions.handleWakeAllPieces,
    handleRunCitationAudit: actions.handleRunCitationAudit,
    handleAllocateModels: actions.handleAllocateModels,
    showToast,
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.altKey && e.shiftKey && e.key.toLowerCase() === 'n') {
        const target = e.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.isContentEditable ||
            target.closest('[role="dialog"]'))
        ) {
          return;
        }
        e.preventDefault();
        void actions.handleCreateBlankDocument();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [actions]);

  const handleManuscriptImported = useCallback(
    (result: { session: CouncilSession; mode: 'new' | 'replace'; linkedEvidenceCount: number }) => {
      setIsDraftNewChat(false);
      setActiveId(result.session.id);
      applyServerUpdate(result.session, result.session.streamSeq);
      setStudioOpen(true);
      setStudioPanelMode('document');
      setReportSurfaceMode('document');
      setLayoutSize('full');
      openOrFocusTab(makeSessionTab(result.session.id, result.session.title));
      void refreshSummaries();
      const linkedSuffix =
        result.linkedEvidenceCount > 0
          ? ` (${result.linkedEvidenceCount} Library paper${result.linkedEvidenceCount === 1 ? '' : 's'} linked)`
          : '';
      showToast(
        result.mode === 'replace'
          ? `Replaced draft with imported manuscript${linkedSuffix}.`
          : `Imported "${result.session.title}" into Draft Studio${linkedSuffix}.`,
      );
    },
    [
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
    ],
  );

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
      (stage === 'done' || stage === 'idle') &&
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
      llmProviders.some((p) => p.configured || Boolean(p.cooldownUntil)) ||
      apiKeys.length > 0,
    [llmProviders, apiKeys],
  );

  const combinedSubagentTree = useMemo<SubagentTreeNode[]>(() => {
    if (wsSubagentTree.length > 0) return wsSubagentTree as SubagentTreeNode[];
    if (!session || session.members.length === 0) return [];
    const coord = session.members.find((m) => m.name === 'coordinator') ?? session.members[0]!;
    const isSessionLive =
      session.orchestrationStage === 'planning' ||
      session.orchestrationStage === 'researching' ||
      session.orchestrationStage === 'synthesizing' ||
      session.orchestrationStage === 'auditing' ||
      session.members.some((m) => m.state === 'working');

    const resolveMemberStatus = (m: CouncilMember): SubagentTreeNode['status'] => {
      if (m.state === 'working') return 'running';
      if (m.state === 'stalled' && m.lastError) return 'failed';
      if (m.state === 'waiting') {
        if (m.handoffStatus === 'submitted' || m.handoffStatus === 'integrated') {
          return 'completed';
        }
        if (!isSessionLive && session.orchestrationStage === 'done' && m.turnCount > 0) {
          return 'completed';
        }
        return 'idle';
      }
      return mapRawStatusToSubagentDisplay(m.state, { sessionActive: isSessionLive });
    };

    const byName = new Map<string, CouncilMember>();
    for (const m of session.members) byName.set(m.name, m);

    const childrenByParent = new Map<string, CouncilMember[]>();
    for (const m of session.members) {
      if (m.name === coord.name) continue;
      const parentKey =
        m.parentAgent && m.parentAgent !== m.name && byName.has(m.parentAgent)
          ? m.parentAgent
          : coord.name;
      const list = childrenByParent.get(parentKey) ?? [];
      list.push(m);
      childrenByParent.set(parentKey, list);
    }

    const visited = new Set<string>();
    const buildNode = (m: CouncilMember, parentId: string | null, depth: number): SubagentTreeNode => {
      visited.add(m.name);
      const rawChildren = (childrenByParent.get(m.name) ?? []).filter((c) => !visited.has(c.name));
      const children = rawChildren.map((c) => buildNode(c, `member:${m.name}`, depth + 1));
      const totalDescendants = children.reduce((acc, c) => acc + 1 + c.totalDescendants, 0);
      const activeDescendants = children.reduce(
        (acc, c) =>
          acc +
          c.activeDescendants +
          (c.status === 'running' ||
          c.status === 'streaming' ||
          c.status === 'waiting' ||
          c.status === 'rate-limited'
            ? 1
            : 0),
        0,
      );
      return {
        id: `member:${m.name}`,
        parentId,
        label: m.name,
        displayName: m.title || null,
        subtitle: m.brief || null,
        currentAction: m.currentAction || m.lastSearchQuery || null,
        turnCount: m.turnCount,
        lastError: m.lastError || null,
        role: m.role,
        model: m.model,
        status: resolveMemberStatus(m),
        threadId: null,
        depth,
        children,
        totalDescendants,
        activeDescendants,
      };
    };

    return [buildNode(coord, null, 0)];
  }, [wsSubagentTree, session]);

  return (
    <AppSidebarLayout
      collapsed={readingMode || railCollapsed}
      onExpandSidebar={() => {
        setReadingMode(false);
        setRailCollapsed(false);
      }}
      subagentTree={combinedSubagentTree}
      subagentPanelOpen={subagentTreeOpen}
      onToggleSubagentPanel={setSubagentTreeOpen}
      activeSubagentThreadId={
        activeSubAgentName ? `member:${activeSubAgentName}` : activeWsThreadId
      }
      onSelectSubagent={(node) => {
        if (node.depth === 0 || node.role === 'coordinator' || !node.threadId) {
          navigateToMode('subagents');
          return;
        }
        setReadingMode(false);
        const label = node.label || node.threadId;
        setActiveSubAgentName(label);
        openSubagentInSidePane(node.threadId, label);
      }}
      sidebarContent={
        !readingMode ? (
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
            onCreateBlankReport={() => void actions.handleCreateBlankDocument()}
            onOpenImportManuscript={() => setImportManuscriptOpen(true)}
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
            subagentTree={combinedSubagentTree}
            activeSubagentThreadId={
              activeSubAgentName ? `member:${activeSubAgentName}` : activeWsThreadId
            }
            onSelectSubagent={(node) => {
              if (node.depth === 0 || node.role === 'coordinator' || !node.threadId) {
                navigateToMode('subagents');
                return;
              }
              setReadingMode(false);
              const label = node.label || node.threadId;
              setActiveSubAgentName(label);
              openSubagentInSidePane(node.threadId, label);
            }}
            onOpenFullAgentsView={() => navigateToMode('subagents')}
            theme={theme}
            onChangeTheme={setTheme}
          />
        ) : null
      }
    >
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[100] focus:px-3 focus:py-2 focus:rounded-lg focus:bg-paper focus:text-ink focus:border focus:border-accent focus:shadow-md text-[12.5px] font-medium"
      >
        Skip to main content
      </a>
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only" data-testid="a11y-live-announcer">
        {liveAnnouncement}
      </div>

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
            onRenameSession={actions.handleRenameSession}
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
            isMaximized={layoutSize === 'full'}
            onToggleMaximize={() =>
              handleLayoutSizeChange(layoutSize === 'full' ? 'split' : 'full')
            }
            studioPanelMode={studioPanelMode}
            onChangeStudioPanelMode={handleChangeStudioPanelMode}
            sseStatus={sseStatus}
            streamHealth={streamHealth}
            onResyncStream={resyncNow}
            airGapStatus={airGapStatus}
            onOpenPrivacySettings={() => handleOpenSettingsSection('privacy')}
            onOpenCommandPalette={() => setCommandOpen(true)}
            theme={theme}
            onChangeTheme={setTheme}
          />
        )}

        {!readingMode && activeTab.kind === 'session' && studioOpen && (
          <nav
            aria-label="Mobile session pane switcher"
            className="print:hidden lg:hidden shrink-0 border-b border-hairline bg-paper/95 backdrop-blur-xs px-2.5 py-1.5 flex items-center gap-1 overflow-x-auto no-scrollbar"
          >
            <button
              type="button"
              onClick={() => setMobileFocus('chat')}
              className={`shrink-0 inline-flex items-center gap-1.5 min-h-[34px] px-3 py-1 rounded-lg text-[12px] font-medium transition-colors ${
                mobileFocus === 'chat'
                  ? 'bg-ink text-paper shadow-2xs'
                  : 'text-ink-muted hover:text-ink hover:bg-desk'
              }`}
            >
              <MessageAiIcon className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Chat</span>
            </button>
            {(['document', 'matrix', 'review', 'subagents'] as const).map((m) => {
              const active = mobileFocus === 'workspace' && studioPanelMode === m;
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => handleChangeStudioPanelMode(m)}
                  className={`shrink-0 inline-flex items-center min-h-[34px] px-3 py-1 rounded-lg text-[12px] font-medium capitalize transition-colors ${
                    active
                      ? 'bg-accent-tint text-accent border border-accent/25 shadow-2xs'
                      : 'text-ink-muted hover:text-ink hover:bg-desk border border-transparent'
                  }`}
                >
                  {m === 'document' ? 'Report' : m}
                </button>
              );
            })}
          </nav>
        )}

        <main
          id="main-content"
          tabIndex={-1}
          className={`flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden focus:outline-none ${!readingMode ? 'pb-[76px] lg:pb-0' : ''}`}
        >
        {!readingMode && (() => {
          const activeBanner =
            airGapStatus?.enabled
              ? {
                  key: `air-gap:${airGapStatus.source}`,
                  tone: 'warn' as const,
                  title: 'Air-Gap Offline Mode is active',
                  description: `External web search and cloud APIs are blocked (${airGapStatus.blockedCount} blocked). Local Ollama/LM Studio endpoints remain available.`,
                  actionLabel: 'Privacy settings',
                  onAction: () => handleOpenSettingsSection('privacy'),
                }
              : null;

          if (!activeBanner || !shouldShowPersistentBanner(activeBanner.key, dismissedBannerKeys)) {
            return null;
          }

          return (
            <div className="shrink-0 px-3 lg:px-4 pt-2">
              <StatusBanner
                tone={activeBanner.tone}
                title={activeBanner.title}
                description={activeBanner.description}
                data-testid="workspace-persistent-banner"
                action={
                  <Button variant="outline" size="xs" onClick={activeBanner.onAction}>
                    {activeBanner.actionLabel}
                  </Button>
                }
                onDismiss={() =>
                  setDismissedBannerKeys((prev) => dismissPersistentBannerKey(prev, activeBanner.key))
                }
              />
            </div>
          );
        })()}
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
              onOpenNoveltyCheck={handleOpenNoveltyCheck}
              onCreateBlankDocument={() => void actions.handleCreateBlankDocument()}
              onOpenImportManuscript={() => setImportManuscriptOpen(true)}
            />
          </Suspense>
        ) : activeTab.kind === 'settings' ? (
          <Suspense fallback={<WorkspaceViewFallback label="Workspace Settings" />}>
            <SettingsWorkspaceView
              section={activeTab.settingsSection ?? 'preferences'}
              onChangeSection={handleOpenSettingsSection}
              onBackToApp={() => handleCloseTab(activeTab.id)}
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
                onOpenBesideDraft={(doc, page) => handleOpenPdfBesideDraft(doc, page)}
                onInsertCitedQuote={(payload) => void handleInsertCitedQuote(payload)}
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
              onOpenSubagents={handleOpenSubagents}
              onOpenSubAgentChat={handleOpenSubAgentChat}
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
              liveUsage={liveUsage}
              onSetBudget={actions.handleSetBudget}
              onJumpToSeq={handleJumpToSeq}
              onSendDirectSubAgentMessage={actions.handleSendDirectSubAgentMessage}
              onKillPiece={actions.handleKillPiece}
              auditBusy={auditBusy}
              onSaveReport={actions.handleSaveReport}
              theme={theme}
              setTheme={setTheme}
              onOpenLibraryPassage={handleOpenLibraryPassage}
              onAskChatWithExcerpt={handleAskChatWithExcerpt}
              pendingManuscriptAction={pendingManuscriptAction}
              onConsumePendingChatAction={() => setPendingManuscriptAction(null)}
              onOpenImportManuscript={() => setImportManuscriptOpen(true)}
              onOpenWholeThesisExport={handleOpenWholeThesisExport}
              onOpenPdfBesideDraft={(doc, page) => handleOpenPdfBesideDraft(doc, page)}
              onInsertCitedQuote={(payload) => void handleInsertCitedQuote(payload)}
              onLibraryReadingStatusUpdated={handleLibraryReadingStatusUpdated}
            />
          </Suspense>
        )}
        </main>
      </div>

      {!readingMode && (
        <MobileBottomDock
          activeKind={activeTab.kind}
          hasActiveSession={Boolean(session) || tabs.some((t) => t.kind === 'session')}
          mobileRailOpen={mobileRailOpen}
          onGoHome={() => {
            setMobileRailOpen(false);
            handleOpenHomeTab();
          }}
          onToggleSessionsRail={() => setMobileRailOpen((o) => !o)}
          onOpenLibrary={() => {
            setMobileRailOpen(false);
            handleOpenLibraryTab();
          }}
          onOpenActiveSessionOrNew={() => {
            setMobileRailOpen(false);
            const existingSessionTab = tabs.find((t) => t.kind === 'session');
            if (existingSessionTab) {
              setActiveTabId(existingSessionTab.id);
            } else if (summaries[0]) {
              handleSelectSession(summaries[0].id);
            } else {
              handleStartNewChat();
            }
          }}
          onOpenCommandPalette={() => {
            setMobileRailOpen(false);
            setCommandOpen(true);
          }}
        />
      )}

      <PastePreviewDrawer
        files={pasteQueue?.files ?? []}
        sourceLabel={pasteQueue?.sourceLabel}
        onAttachToPrompt={(files) => actions.handleChatVaultUpload(files, { scopeToPrompt: true })}
        onSaveToLibraryOnly={(files) => actions.handleChatVaultUpload(files, { scopeToPrompt: false })}
        onDiscard={() => setPasteQueue(null)}
      />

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
        onOpenSpeechSettings={() => handleOpenSettingsSection('speech')}
        toastNotice={toastNotice}
        onDismissToast={() => dismissToast()}
        onToastHoverChange={setToastHovered}
      />

      {importManuscriptOpen && (
        <Suspense fallback={null}>
          <ImportManuscriptDrawer
            open={importManuscriptOpen}
            onClose={() => setImportManuscriptOpen(false)}
            activeSession={!isDraftNewChat ? session : null}
            onImported={handleManuscriptImported}
          />
        </Suspense>
      )}

      {wholeThesisExportOpen && (
        <Suspense fallback={null}>
          <WholeThesisExportDrawer
            open={wholeThesisExportOpen}
            onClose={() => {
              setWholeThesisExportOpen(false);
              setWholeThesisProjectId(null);
            }}
            activeSessionId={!isDraftNewChat ? session?.id ?? null : null}
            initialProjectId={wholeThesisProjectId}
            summaries={summaries}
            onNotice={(msg) => showToast(msg)}
          />
        </Suspense>
      )}
    </AppSidebarLayout>
  );
}
