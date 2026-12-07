import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowUpRight, MessageSquare, PanelLeftOpen, X } from 'lucide-react';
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
  SessionUsageSummary,
  ThinkingLevelOption,
} from './council/types';
import {
  councilClient,
  type CouncilUsage,
  type LibraryCollection,
  type LibraryDocument,
  type LibraryImportResult,
  type ProvidersSnapshotResponse,
} from './council/client';
import { resolveComposerReasoningState } from './council/reasoningSupport';
import {
  deleteCustomResearchSkill,
  getAllResearchSkills,
  upsertCustomResearchSkill,
  type ResearchSkill,
  type ResearchSkillCategory,
} from './council/researchSkills';
import {
  applyCouncilTheme,
  COUNCIL_THEMES,
  loadSavedTheme,
  type CouncilTheme,
} from './design/theme';
import { COUNCIL_MOTION } from './design/motion';
import { isEditableTarget, resolveViewShortcut } from './design/keyboard';
import { ChatPane } from './components/ChatPane';
import {
  ReportStudioView,
  type ReportSurfaceMode,
  type RightPaneLayoutSize,
} from './components/ReportStudioView';
import {
  WorkspaceTabBar,
  type SettingsSectionId,
  type StudioPanelMode,
  type WorkspaceTab,
} from './components/WorkspaceTabBar';
import { LeftNavigationRail } from './components/LeftNavigationRail';
import { HomeLaunchpadView } from './components/HomeLaunchpadView';
import { SettingsWorkspaceView } from './components/SettingsWorkspaceView';
import { KeyboardShortcutsModal } from './components/KeyboardShortcutsModal';
import type { CommandPaletteAction } from './components/CommandPalette';
import type { CouncilTraceSubView } from './components/CouncilTraceView';
import type { LibraryPassageFocus } from './components/KnowledgeVaultView';

const KnowledgeVaultView = lazy(() =>
  import('./components/KnowledgeVaultView').then((m) => ({ default: m.KnowledgeVaultView })),
);
const CouncilTraceView = lazy(() =>
  import('./components/CouncilTraceView').then((m) => ({ default: m.CouncilTraceView })),
);
const ImportSourcesModal = lazy(() =>
  import('./components/ImportSourcesModal').then((m) => ({ default: m.ImportSourcesModal })),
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

export type StudioMode = 'studio' | 'library' | 'evidence' | 'trace';

interface ToastNotice {
  id: number;
  message: string;
  action?: { label: string; onClick: () => void };
}

const VALID_MODES = new Set<StudioMode>(['studio', 'library', 'evidence', 'trace']);
const VALID_SETTINGS_SECTIONS = new Set<SettingsSectionId>([
  'preferences',
  'skills',
  'usage',
  'providers',
  'connectors',
]);
const TABS_STORAGE_KEY = 'council.workspaceTabs.v1';
const TIER4_DEFAULT_KEY = 'council.blockTier4Default.v1';

const HOME_TAB: WorkspaceTab = { id: 'home', kind: 'home', title: 'Home' };

function makeSessionTab(councilId: string, title?: string): WorkspaceTab {
  return {
    id: `session:${councilId}`,
    kind: 'session',
    title: title || 'Research Session',
    councilId,
  };
}

function makeDraftSessionTab(): WorkspaceTab {
  return {
    id: 'session:draft',
    kind: 'session',
    title: 'New Research',
  };
}

function makeLibraryTab(): WorkspaceTab {
  return { id: 'library', kind: 'library', title: 'Library' };
}

function makePdfTab(doc: { id: string; title?: string; filename?: string }): WorkspaceTab {
  return {
    id: `pdf:${doc.id}`,
    kind: 'pdf',
    title: doc.title || doc.filename || 'Document',
    docId: doc.id,
  };
}

function makeSettingsTab(section: SettingsSectionId): WorkspaceTab {
  const titles: Record<SettingsSectionId, string> = {
    preferences: 'Settings',
    skills: 'Research Skills',
    usage: 'Usage & Budget',
    providers: 'Providers & Models',
    connectors: 'Connectors & Search',
  };
  return {
    id: `settings:${section}`,
    kind: 'settings',
    title: titles[section],
    settingsSection: section,
  };
}

function parseHashRoute(): {
  kind: 'home' | 'library' | 'settings' | 'session' | null;
  councilId: string | null;
  mode: StudioMode | null;
  settingsSection: SettingsSectionId | null;
} {
  if (typeof window === 'undefined') {
    return { kind: null, councilId: null, mode: null, settingsSection: null };
  }
  const raw = window.location.hash.replace(/^#\/?/, '').trim();
  if (!raw) return { kind: null, councilId: null, mode: null, settingsSection: null };
  const parts = raw.split('/').filter(Boolean);
  const first = parts[0]?.toLowerCase();
  if (first === 'home') {
    return { kind: 'home', councilId: null, mode: null, settingsSection: null };
  }
  if (first === 'library') {
    return { kind: 'library', councilId: null, mode: 'library', settingsSection: null };
  }
  if (first === 'settings') {
    const sec = (parts[1]?.toLowerCase() ?? 'preferences') as SettingsSectionId;
    return {
      kind: 'settings',
      councilId: null,
      mode: null,
      settingsSection: VALID_SETTINGS_SECTIONS.has(sec) ? sec : 'preferences',
    };
  }
  if (parts.length >= 2) {
    const cid = decodeURIComponent(parts[0]);
    const maybeMode = parts[1].toLowerCase() as StudioMode;
    return {
      kind: maybeMode === 'library' ? 'library' : 'session',
      councilId: cid || null,
      mode: VALID_MODES.has(maybeMode) ? maybeMode : null,
      settingsSection: null,
    };
  }
  if (parts.length === 1) {
    const single = parts[0].toLowerCase() as StudioMode;
    if (VALID_MODES.has(single)) {
      return {
        kind: single === 'library' ? 'library' : 'session',
        councilId: null,
        mode: single,
        settingsSection: null,
      };
    }
    return {
      kind: 'session',
      councilId: decodeURIComponent(parts[0]),
      mode: null,
      settingsSection: null,
    };
  }
  return { kind: null, councilId: null, mode: null, settingsSection: null };
}

function loadSavedTabs(): { tabs: WorkspaceTab[]; activeTabId: string } | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(TABS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { tabs?: WorkspaceTab[]; activeTabId?: string };
    if (!Array.isArray(parsed.tabs) || parsed.tabs.length === 0) return null;
    const valid = parsed.tabs.filter(
      (t): t is WorkspaceTab =>
        Boolean(t) && typeof t.id === 'string' && typeof t.kind === 'string' && typeof t.title === 'string',
    );
    if (valid.length === 0) return null;
    const active =
      typeof parsed.activeTabId === 'string' && valid.some((t) => t.id === parsed.activeTabId)
        ? parsed.activeTabId
        : valid[0].id;
    return { tabs: valid, activeTabId: active };
  } catch {
    return null;
  }
}

export default function App() {
  const initialRoute = useMemo(() => parseHashRoute(), []);

  const [theme, setTheme] = useState<CouncilTheme>(() => loadSavedTheme());
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [mobileRailOpen, setMobileRailOpen] = useState(false);

  // Browser-style multi-tab state
  const [tabs, setTabs] = useState<WorkspaceTab[]>(() => {
    const saved = loadSavedTabs();
    const baseTabs = saved?.tabs ?? [HOME_TAB];
    if (initialRoute.kind === 'library') {
      return baseTabs.some((t) => t.id === 'library') ? baseTabs : [...baseTabs, makeLibraryTab()];
    }
    if (initialRoute.kind === 'settings') {
      const sec = initialRoute.settingsSection ?? 'preferences';
      const st = makeSettingsTab(sec);
      return baseTabs.some((t) => t.id === st.id) ? baseTabs : [...baseTabs, st];
    }
    if (initialRoute.kind === 'session' && initialRoute.councilId) {
      const st = makeSessionTab(initialRoute.councilId);
      return baseTabs.some((t) => t.id === st.id) ? baseTabs : [...baseTabs, st];
    }
    return baseTabs;
  });

  const [activeTabId, setActiveTabId] = useState<string>(() => {
    if (initialRoute.kind === 'home') return 'home';
    if (initialRoute.kind === 'library') return 'library';
    if (initialRoute.kind === 'settings') {
      return `settings:${initialRoute.settingsSection ?? 'preferences'}`;
    }
    if (initialRoute.kind === 'session' && initialRoute.councilId) {
      return `session:${initialRoute.councilId}`;
    }
    const saved = loadSavedTabs();
    return saved?.activeTabId ?? 'home';
  });

  const lastNonSettingsTabRef = useRef<string>('home');

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? tabs[0] ?? HOME_TAB,
    [tabs, activeTabId],
  );

  useEffect(() => {
    if (activeTab.kind !== 'settings') {
      lastNonSettingsTabRef.current = activeTab.id;
    }
  }, [activeTab]);

  // Persist open tabs in localStorage
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(TABS_STORAGE_KEY, JSON.stringify({ tabs, activeTabId }));
    } catch {
      // Ignore quota errors
    }
  }, [tabs, activeTabId]);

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
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [mobileFocus, setMobileFocus] = useState<'chat' | 'workspace'>('chat');
  const [closedTabs, setClosedTabs] = useState<WorkspaceTab[]>([]);

  const [summaries, setSummaries] = useState<CouncilSummary[]>([]);
  const [activeId, setActiveId] = useState<string>(() => initialRoute.councilId ?? 'ai-grid-2026');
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

  // Global Library lifted state (shared across LeftNavigationRail, Home, Library Q&A & ChatPane)
  const [libraryDocuments, setLibraryDocuments] = useState<LibraryDocument[]>([]);
  const [libraryCollections, setLibraryCollections] = useState<LibraryCollection[]>([]);
  const [scopedDocIds, setScopedDocIds] = useState<string[]>([]);
  const [libraryDocCount, setLibraryDocCount] = useState<number>(0);
  const [focusCitation, setFocusCitation] = useState<LibraryPassageFocus | null>(null);
  const [vaultUploading, setVaultUploading] = useState(false);

  // Research Skills & Epistemic default preference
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

  const showToast = useCallback(
    (message: string, action?: { label: string; onClick: () => void }) => {
      toastIdRef.current += 1;
      setToastNotice({ id: toastIdRef.current, message, action });
    },
    [],
  );

  // Auto-dismiss floating toast after 4.5s (pauses on hover)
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

  // Helper to open or focus a tab
  const openOrFocusTab = useCallback((tab: WorkspaceTab) => {
    setTabs((prev) => {
      const idx = prev.findIndex((t) => t.id === tab.id);
      if (idx >= 0) {
        if (prev[idx].title !== tab.title) {
          return prev.map((t, i) => (i === idx ? { ...t, ...tab } : t));
        }
        return prev;
      }
      return [...prev, tab];
    });
    setActiveTabId(tab.id);
  }, []);

  const handleReopenClosedTab = useCallback(() => {
    setClosedTabs((prev) => {
      if (prev.length === 0) return prev;
      const [latest, ...rest] = prev;
      openOrFocusTab({ ...latest, pinned: false });
      return rest;
    });
  }, [openOrFocusTab]);

  const handleCloseTab = useCallback(
    (tabId: string, opts?: { force?: boolean; silent?: boolean }) => {
      let closedTab: WorkspaceTab | null = null;
      setTabs((prev) => {
        const idx = prev.findIndex((t) => t.id === tabId);
        if (idx < 0) return prev;
        const target = prev[idx];
        if (!opts?.force && (target.pinned || (target.kind === 'home' && prev.length === 1))) {
          return prev;
        }
        closedTab = target;
        const remaining = prev.filter((t) => t.id !== tabId);
        if (remaining.length === 0) {
          setActiveTabId(HOME_TAB.id);
          return [HOME_TAB];
        }
        if (activeTabId === tabId) {
          const nextTab = remaining[Math.max(0, idx - 1)] ?? remaining[0];
          setActiveTabId(nextTab.id);
        }
        return remaining;
      });
      if (closedTab && (closedTab as WorkspaceTab).kind !== 'home' && !opts?.silent) {
        const tabToRestore = closedTab as WorkspaceTab;
        setClosedTabs((prev) => [tabToRestore, ...prev.filter((t) => t.id !== tabToRestore.id)].slice(0, 20));
        showToast(`Closed tab "${tabToRestore.title}"`, {
          label: 'Undo',
          onClick: () => {
            setClosedTabs((prev) => prev.filter((t) => t.id !== tabToRestore.id));
            openOrFocusTab({ ...tabToRestore, pinned: false });
          },
        });
      }
    },
    [activeTabId, openOrFocusTab, showToast],
  );

  const handleTogglePinTab = useCallback((tabId: string) => {
    setTabs((prev) => {
      const toggled = prev.map((t) => (t.id === tabId ? { ...t, pinned: !t.pinned } : t));
      const pinnedList = toggled.filter((t) => t.pinned);
      const unpinnedList = toggled.filter((t) => !t.pinned);
      return [...pinnedList, ...unpinnedList];
    });
  }, []);

  const handleCloseOtherTabs = useCallback(
    (keepTabId: string) => {
      const removed: WorkspaceTab[] = [];
      setTabs((prev) => {
        const next = prev.filter((t) => {
          const keep = t.id === keepTabId || t.kind === 'home' || Boolean(t.pinned);
          if (!keep) removed.push(t);
          return keep;
        });
        if (next.length === 0) {
          setActiveTabId(HOME_TAB.id);
          return [HOME_TAB];
        }
        if (!next.some((t) => t.id === activeTabId)) {
          setActiveTabId(keepTabId);
        }
        return next;
      });
      if (removed.length > 0) {
        setClosedTabs((prev) => [...removed.reverse(), ...prev].slice(0, 20));
        showToast(
          `Closed ${removed.length} other tab${removed.length === 1 ? '' : 's'}`,
          {
            label: 'Undo',
            onClick: () => {
              setTabs((prev) => {
                const existing = new Set(prev.map((t) => t.id));
                const toAdd = removed.filter((r) => !existing.has(r.id));
                return [...prev, ...toAdd];
              });
              const removedIds = new Set(removed.map((r) => r.id));
              setClosedTabs((prev) => prev.filter((t) => !removedIds.has(t.id)));
            },
          },
        );
      }
    },
    [activeTabId, showToast],
  );

  const handleCloseTabsToRight = useCallback(
    (anchorTabId: string) => {
      const removed: WorkspaceTab[] = [];
      setTabs((prev) => {
        const anchorIdx = prev.findIndex((t) => t.id === anchorTabId);
        if (anchorIdx < 0) return prev;
        const next = prev.filter((t, idx) => {
          if (idx <= anchorIdx) return true;
          const keep = t.kind === 'home' || Boolean(t.pinned);
          if (!keep) removed.push(t);
          return keep;
        });
        if (!next.some((t) => t.id === activeTabId)) {
          setActiveTabId(anchorTabId);
        }
        return next;
      });
      if (removed.length > 0) {
        setClosedTabs((prev) => [...removed.reverse(), ...prev].slice(0, 20));
        showToast(
          `Closed ${removed.length} tab${removed.length === 1 ? '' : 's'} to the right`,
          {
            label: 'Undo',
            onClick: () => {
              setTabs((prev) => {
                const existing = new Set(prev.map((t) => t.id));
                const toAdd = removed.filter((r) => !existing.has(r.id));
                return [...prev, ...toAdd];
              });
              const removedIds = new Set(removed.map((r) => r.id));
              setClosedTabs((prev) => prev.filter((t) => !removedIds.has(t.id)));
            },
          },
        );
      }
    },
    [activeTabId, showToast],
  );

  const handleOpenHomeTab = useCallback(() => {
    setReadingMode(false);
    openOrFocusTab(HOME_TAB);
  }, [openOrFocusTab]);

  const handleOpenLibraryTab = useCallback(() => {
    setReadingMode(false);
    openOrFocusTab(makeLibraryTab());
  }, [openOrFocusTab]);

  const handleOpenSettingsSection = useCallback(
    (section: SettingsSectionId) => {
      setReadingMode(false);
      // Replace any existing settings tab or create one so settings stays clean
      const next = makeSettingsTab(section);
      setTabs((prev) => {
        const existingIdx = prev.findIndex((t) => t.kind === 'settings');
        if (existingIdx >= 0) {
          return prev.map((t, i) => (i === existingIdx ? next : t));
        }
        return [...prev, next];
      });
      setActiveTabId(next.id);
    },
    [],
  );

  const handleBackToApp = useCallback(() => {
    const fallbackId = tabs.some((t) => t.id === lastNonSettingsTabRef.current)
      ? lastNonSettingsTabRef.current
      : tabs.find((t) => t.kind !== 'settings')?.id ?? HOME_TAB.id;
    setActiveTabId(fallbackId);
  }, [tabs]);

  // Sync active session state when switching tabs
  useEffect(() => {
    if (activeTab.kind === 'session') {
      if (activeTab.councilId) {
        setIsDraftNewChat(false);
        if (activeTab.councilId !== activeId) {
          setActiveId(activeTab.councilId);
        }
      } else {
        setIsDraftNewChat(true);
      }
    } else if (activeTab.kind === 'pdf' && activeTab.docId) {
      setFocusCitation((prev) =>
        prev?.docId === activeTab.docId
          ? prev
          : { docId: activeTab.docId!, title: activeTab.title },
      );
    }
  }, [activeTab, activeId]);

  // Keep URL hash in sync with active tab
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let nextHash = '#/home';
    if (activeTab.kind === 'library') {
      nextHash = '#/library';
    } else if (activeTab.kind === 'pdf' && activeTab.docId) {
      nextHash = '#/library';
    } else if (activeTab.kind === 'settings') {
      nextHash = `#/settings/${activeTab.settingsSection ?? 'preferences'}`;
    } else if (activeTab.kind === 'session') {
      const mode: StudioMode =
        studioPanelMode === 'matrix'
          ? 'evidence'
          : studioPanelMode === 'trace'
            ? 'trace'
            : 'studio';
      nextHash = activeTab.councilId
        ? `#/${encodeURIComponent(activeTab.councilId)}/${mode}`
        : `#/${mode}`;
    }
    if (window.location.hash !== nextHash) {
      window.history.replaceState(null, '', nextHash);
    }
  }, [activeTab, studioPanelMode]);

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
    } catch {
      // Best-effort refresh
    }
  }, []);

  // Stable callback for KnowledgeVaultView to prevent infinite fetchLibrary re-render loops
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

  // Initial bootstrap: councils, providers, and global library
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
          const fromHash =
            initialRoute.councilId &&
            councilsRes.councils.some((c) => c.id === initialRoute.councilId)
              ? initialRoute.councilId
              : null;
          const preferred =
            fromHash ??
            councilsRes.councils.find((c) => c.id === 'ai-grid-2026')?.id ??
            councilsRes.councils[0].id;
          setActiveId(preferred);

          // Update any session tab titles with real titles
          setTabs((prev) =>
            prev.map((t) => {
              if (t.kind === 'session' && t.councilId) {
                const match = councilsRes.councils.find((c) => c.id === t.councilId);
                return match ? { ...t, title: match.title } : t;
              }
              return t;
            }),
          );
        }

        await refreshLibrary();
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Failed to connect to /council server.');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applyProvidersSnapshot, initialRoute.councilId, refreshLibrary]);

  // Active session load + SSE subscription
  useEffect(() => {
    if (!activeId || isDraftNewChat) {
      setSseStatus('idle');
      return;
    }
    let cancelled = false;

    councilClient
      .getCouncil(activeId)
      .then((data) => {
        if (!cancelled) {
          setSession(data);
          setSessionUsage(data.usageSummary ?? null);
          setSelectedModel(data.defaultModel || 'gemini-4-hydrogen');
          setSelectedThinking(data.defaultThinkingLevel || 'AUTO');
          setSelectedProvider(data.providerPolicy?.mode ?? 'auto');
          if (data.researchMode) {
            setSelectedResearchMode(data.researchMode);
          }
          setTabs((prev) =>
            prev.map((t) =>
              t.kind === 'session' && t.councilId === data.id && t.title !== data.title
                ? { ...t, title: data.title }
                : t,
            ),
          );
          setLoadError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Unable to load workspace.');
        }
      });

    councilClient
      .getUsage(activeId)
      .then((u) => {
        if (!cancelled) setSessionUsage(u);
      })
      .catch(() => {});

    const unsubscribe = councilClient.subscribeStream(
      activeId,
      (updated) => {
        if (!cancelled) {
          setSession(updated);
          if (updated.usageSummary) {
            setSessionUsage(updated.usageSummary);
          }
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
                    totalCostUsd: updated.usageSummary?.totalCostUsd ?? item.totalCostUsd,
                    totalTokens: updated.usageSummary?.totalTokens ?? item.totalTokens,
                    budgetCapUsd: updated.budgetCapUsd ?? item.budgetCapUsd,
                  }
                : item,
            ),
          );
        }
      },
      () => {
        if (!cancelled) setSseStatus('reconnecting');
      },
      () => {
        if (!cancelled) setSseStatus('connected');
      },
    );

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [activeId, isDraftNewChat]);

  // Reset quoted report excerpt when switching sessions
  useEffect(() => {
    setQuotedExcerpt(null);
  }, [activeId, isDraftNewChat]);

  // Split drag resizing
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

  const handleOpenDocumentTab = useCallback(
    (doc: LibraryDocument) => {
      setReadingMode(false);
      setFocusCitation({ docId: doc.id, title: doc.title || doc.filename });
      openOrFocusTab(makePdfTab(doc));
    },
    [openOrFocusTab],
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
    [session?.id, showToast],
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
    [activeId, refreshSummaries, handleCloseTab, showToast],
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
    (mode: StudioMode, opts?: { reportMode?: ReportSurfaceMode; traceSub?: CouncilTraceSubView }) => {
      if (mode === 'library') {
        handleOpenLibraryTab();
        return;
      }
      // Ensure we are on a session tab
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

  // Keyboard shortcuts: Cmd/Ctrl+K, Ctrl+T, Ctrl+W, 1-5, /, Esc
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen((prev) => !prev);
        return;
      }

      // Alt+1 through Alt+9 switches directly to open tab 1..9
      if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
        const digit = Number(e.key);
        if (Number.isInteger(digit) && digit >= 1 && digit <= 9) {
          const targetTab = tabs[digit - 1];
          if (targetTab) {
            e.preventDefault();
            setReadingMode(false);
            setActiveTabId(targetTab.id);
          }
          return;
        }
      }

      // Ctrl+Shift+T / Cmd+Shift+T reopens the most recently closed tab
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 't') {
        if (!isEditableTarget(e.target)) {
          e.preventDefault();
          handleReopenClosedTab();
          return;
        }
      }

      // Safe Ctrl+T (new Home tab) and Ctrl+W (close active tab) when not typing in an input
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && !isEditableTarget(e.target)) {
        const k = e.key.toLowerCase();
        if (k === 't') {
          e.preventDefault();
          handleOpenHomeTab();
          return;
        }
        if (k === 'w') {
          e.preventDefault();
          handleCloseTab(activeTabId);
          return;
        }
      }

      if (e.key === 'Escape') {
        if (shortcutsOpen) {
          setShortcutsOpen(false);
          return;
        }
        if (commandOpen) {
          setCommandOpen(false);
          return;
        }
        if (importModalOpen) {
          setImportModalOpen(false);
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

      if (commandOpen || importModalOpen || showSpawnModal || e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }

      if (isEditableTarget(e.target)) {
        return;
      }

      // `?` toggles Keyboard Shortcuts modal
      if (e.key === '?') {
        e.preventDefault();
        setShortcutsOpen((prev) => !prev);
        return;
      }

      if (shortcutsOpen) {
        return;
      }

      const shortcut = resolveViewShortcut(e.key);
      if (shortcut) {
        e.preventDefault();
        if (shortcut.view === 'report') {
          if (shortcut.reportMode === 'matrix') navigateToMode('evidence');
          else navigateToMode('studio', { reportMode: shortcut.reportMode });
        } else if (shortcut.view === 'vault') {
          navigateToMode('library');
        } else if (shortcut.view === 'overview') {
          navigateToMode('trace', { traceSub: 'overview' });
        } else if (shortcut.view === 'board') {
          navigateToMode('trace', { traceSub: 'board' });
        } else if (shortcut.view === 'sources') {
          handleOpenSettingsSection('providers');
        }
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
  }, [
    commandOpen,
    shortcutsOpen,
    importModalOpen,
    showSpawnModal,
    inspectedPieceName,
    readingMode,
    tabs,
    activeTabId,
    handleOpenHomeTab,
    handleCloseTab,
    handleReopenClosedTab,
    handleOpenSettingsSection,
    navigateToMode,
  ]);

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
    setStudioOpen(true);
    setStudioPanelMode('document');
    setReportSurfaceMode('document');
    setLayoutSize('split');
    setChatWidthPct(42);
    openOrFocusTab(makeDraftSessionTab());
    setMobileFocus('chat');
  }, [openOrFocusTab]);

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
  }, [openOrFocusTab, refreshSummaries, showToast]);

  const handleCreateCollection = useCallback(
    async (name: string) => {
      await councilClient.createLibraryCollection(name);
      await refreshLibrary();
      showToast(`Created folder "${name}".`);
    },
    [refreshLibrary, showToast],
  );

  const handleSendChatPrompt = useCallback(
    async (prompt: string, opts?: { forceNew?: boolean; scopedDocIds?: string[] }) => {
      setChatSubmitting(true);
      try {
        const effectiveScope = opts?.scopedDocIds ?? scopedDocIds;
        const scopePayload = effectiveScope.length > 0 ? effectiveScope : undefined;
        if (opts?.forceNew || isDraftNewChat || !session) {
          const created = await councilClient.startChatResearch({
            prompt,
            model: selectedModel,
            thinkingLevel: selectedThinking,
            providerMode: selectedProvider,
            researchMode: selectedResearchMode,
            scopedDocIds: scopePayload,
          });
          setIsDraftNewChat(false);
          setActiveId(created.id);
          setSession(created);
          setStudioOpen(true);
          setStudioPanelMode('document');
          setReportSurfaceMode('document');
          // Replace draft tab if open, otherwise open new session tab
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
          const updated = await councilClient.continueChat(session.id, {
            prompt,
            model: selectedModel,
            thinkingLevel: selectedThinking,
            providerMode: selectedProvider,
            researchMode: selectedResearchMode,
            scopedDocIds: scopePayload,
          });
          setSession(updated);
          openOrFocusTab(makeSessionTab(updated.id, updated.title));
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
      refreshSummaries,
      openOrFocusTab,
    ],
  );

  const handleLaunchFromHome = useCallback(
    async (prompt: string, opts?: { scopedDocIds?: string[] }) => {
      await handleSendChatPrompt(prompt, { forceNew: true, scopedDocIds: opts?.scopedDocIds });
    },
    [handleSendChatPrompt],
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
        void handleSendChatPrompt(skill.promptTemplate);
      } else {
        void handleSendChatPrompt(skill.promptTemplate, { forceNew: true });
      }
    },
    [activeTab.kind, session, isDraftNewChat, handleSendChatPrompt],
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
          setSession(res.session);
        } catch {
          // Best-effort sync to current session
        }
      }
      showToast(
        enabled
          ? 'Scholarly Tier-4 source guard enabled.'
          : 'Scholarly Tier-4 source guard disabled.',
      );
    },
    [session, isDraftNewChat, showToast],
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
      await refreshSummaries();
    },
    [session, selectedModel, selectedThinking, selectedProvider, selectedResearchMode, refreshSummaries],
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
      await refreshSummaries();
    },
    [session, selectedModel, selectedThinking, selectedProvider, selectedResearchMode, refreshSummaries],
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

  const handleSetBudget = useCallback(
    async (budgetUsd: number | null) => {
      if (!session) return;
      const res = await councilClient.setBudget(session.id, budgetUsd);
      if (res.usage) {
        setSessionUsage(res.usage);
      } else {
        setSessionUsage((prev) =>
          prev ? { ...prev, budgetCapUsd: budgetUsd, budgetUsd } : prev,
        );
      }
      setSession((prev) => (prev ? { ...prev, budgetCapUsd: budgetUsd } : prev));
      showToast(
        budgetUsd != null
          ? `Session budget cap set to $${budgetUsd.toFixed(2)}.`
          : 'Session budget cap cleared.',
      );
    },
    [session, showToast],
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
      void handleSendChatPrompt(prompt);
    },
    [handleSendChatPrompt],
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
      void handleSendChatPrompt(prompt);
    },
    [readingMode, layoutSize, handleLayoutSizeChange, showToast, handleSendChatPrompt],
  );

  const handleOpenLibraryPassage = useCallback(
    (focus: LibraryPassageFocus) => {
      setFocusCitation(focus);
      setReadingMode(false);
      openOrFocusTab(makePdfTab({ id: focus.docId, title: focus.title || 'Source Passage' }));
    },
    [openOrFocusTab],
  );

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
      showToast(`Spawned piece "${payload.name}" on #${payload.channels[0] ?? 'main'}.`);
    },
    [session, showToast],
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
      showToast(`Monitor tick: ${res.decision.reason}`);
    } finally {
      setMonitorBusy(false);
    }
  }, [session, showToast]);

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
      showToast(`Woke ${name} for a live turn.`);
    },
    [session, showToast],
  );

  const handleKillPiece = useCallback(
    async (name: string) => {
      if (!session) return;
      await councilClient.killPiece(session.id, name);
      const fresh = await councilClient.getCouncil(session.id);
      setSession(fresh);
      showToast(`Retired ${name} permanently.`);
    },
    [session, showToast],
  );

  const handleWakeAllPieces = useCallback(async () => {
    if (!session) return;
    setWakeAllBusy(true);
    try {
      const res = await councilClient.wakeAllPieces(session.id);
      setSession(res.session);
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
  }, [session, showToast]);

  const handleAllocateModels = useCallback(async () => {
    if (!session) return;
    setAllocateBusy(true);
    try {
      const res = await councilClient.allocateSubAgentModels(session.id, selectedModel);
      setSession(res.session);
      showToast(res.plan.summary);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Unable to allocate sub-agent models.',
      );
    } finally {
      setAllocateBusy(false);
    }
  }, [session, selectedModel, showToast]);

  const handleRunCitationAudit = useCallback(async () => {
    if (!session) return;
    setAuditBusy(true);
    try {
      const res = await councilClient.runCitationAuditPass(session.id);
      setSession(res.session);
      showToast(
        `Citation audit complete: ${res.verifiedCount}/${res.checkedCount} verified${res.flaggedCount > 0 ? `, ${res.flaggedCount} flagged for review` : ''}.`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Citation audit failed.');
    } finally {
      setAuditBusy(false);
    }
  }, [session, showToast]);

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
    [isDraftNewChat, session, refreshLibrary, showToast],
  );

  const handleToggleScopeDocument = useCallback((doc: LibraryDocument) => {
    setScopedDocIds((prev) => {
      if (prev.includes(doc.id)) {
        return prev.filter((id) => id !== doc.id);
      }
      return [...prev, doc.id];
    });
  }, []);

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
    [libraryDocuments],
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
    [isDraftNewChat, session, refreshLibrary, showToast],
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
    [refreshLibrary, showToast],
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

  const commandActions = useMemo<CommandPaletteAction[]>(() => {
    const list: CommandPaletteAction[] = [
      {
        id: 'tab-home',
        group: 'Navigation',
        icon: 'nav',
        label: 'Home · Research Launchpad',
        hint: 'Quick actions, recent reports & skills',
        active: activeTab.kind === 'home',
        onSelect: handleOpenHomeTab,
      },
      {
        id: 'mode-studio',
        group: 'Navigation',
        icon: 'nav',
        label: 'Studio · Manuscript & Review',
        hint: 'Editorial manuscript, figures & peer review',
        shortcut: '1',
        active: activeTab.kind === 'session' && studioPanelMode === 'document',
        onSelect: () => navigateToMode('studio', { reportMode: 'document' }),
      },
      {
        id: 'mode-evidence',
        group: 'Navigation',
        icon: 'nav',
        label: 'Evidence · Extraction Matrix & Audit',
        hint: 'Structured evidence ledger, academic sources & CSV',
        shortcut: '2',
        active: activeTab.kind === 'session' && studioPanelMode === 'matrix',
        onSelect: () => navigateToMode('evidence'),
      },
      {
        id: 'mode-review',
        group: 'Navigation',
        icon: 'nav',
        label: 'Studio · Peer Review Roundtable',
        hint: 'Multi-perspective adversarial audit',
        shortcut: '3',
        active: activeTab.kind === 'session' && studioPanelMode === 'review',
        onSelect: () => navigateToMode('studio', { reportMode: 'review' }),
      },
      {
        id: 'mode-library',
        group: 'Navigation',
        icon: 'nav',
        label: 'Global Library & PDF Reader',
        hint: `${libraryDocCount} indexed documents · Zotero / DOI / BibTeX`,
        shortcut: '4',
        active: activeTab.kind === 'library',
        onSelect: handleOpenLibraryTab,
      },
      {
        id: 'mode-trace',
        group: 'Navigation',
        icon: 'nav',
        label: 'Council Trace · Graph, Board & Cost',
        hint: session ? `#${session.boardSeq} transmissions · $${liveCostUsd.toFixed(2)}` : 'Live orchestration trace',
        shortcut: '5',
        active: activeTab.kind === 'session' && studioPanelMode === 'trace',
        onSelect: () => navigateToMode('trace', { traceSub: 'overview' }),
      },
      {
        id: 'open-shortcuts',
        group: 'Actions',
        icon: 'keyboard',
        label: 'Keyboard Shortcuts',
        hint: 'View all workspace hotkeys',
        shortcut: '?',
        onSelect: () => setShortcutsOpen(true),
      },
      ...(closedTabs.length > 0
        ? [
            {
              id: 'reopen-closed-tab',
              group: 'Actions' as const,
              icon: 'reopen' as const,
              label: `Reopen Closed Tab (${closedTabs[0].title})`,
              hint: `${closedTabs.length} closed`,
              shortcut: 'Ctrl+Shift+T',
              onSelect: handleReopenClosedTab,
            },
          ]
        : []),
      {
        id: 'open-settings',
        group: 'Actions',
        icon: 'action',
        label: 'Settings · Providers, Skills & Budget',
        hint: `${providers.length} search engines · ${models.length} models · Ollama / OpenAI / Claude`,
        shortcut: '7',
        onSelect: () => handleOpenSettingsSection('providers'),
      },
      {
        id: 'open-import',
        group: 'Actions',
        icon: 'action',
        label: 'Import DOI, Zotero, BibTeX or Files',
        hint: 'Add papers to Global Library',
        onSelect: () => setImportModalOpen(true),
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
        icon: 'action',
        label: 'Start New Research Session',
        hint: 'Open fresh multi-agent research studio',
        onSelect: handleStartNewChat,
      },
      {
        id: 'action-reading-mode',
        group: 'Layout',
        label: readingMode ? 'Exit Reading Mode' : 'Enter Distraction-Free Reading Mode',
        hint: 'Full archival paper focus',
        onSelect: () => {
          navigateToMode('studio', { reportMode: 'document' });
          setReadingMode((r) => !r);
        },
      },
    ];

    // Library Files: Read & Scope to Chat for every library document
    for (const doc of libraryDocuments) {
      const docTitle = doc.title || doc.filename;
      const isScoped = scopedDocIds.includes(doc.id);
      const ext = doc.filename.includes('.')
        ? doc.filename.slice(doc.filename.lastIndexOf('.') + 1).toUpperCase()
        : 'DOC';
      const docBadge = doc.year ? String(doc.year) : ext;
      const authorHint = Array.isArray(doc.authors)
        ? doc.authors.slice(0, 2).join(', ')
        : typeof doc.authors === 'string' && doc.authors.trim()
          ? doc.authors
          : doc.filename;
      list.push(
        {
          id: `lib-read-${doc.id}`,
          group: 'Library Files',
          icon: 'file',
          label: `Read: ${docTitle}`,
          hint: authorHint,
          badge: docBadge,
          onSelect: () => handleOpenDocumentTab(doc),
        },
        {
          id: `lib-scope-${doc.id}`,
          group: 'Library Files',
          icon: 'scope',
          label: `Scope to Chat: ${docTitle}`,
          hint: isScoped ? 'Currently scoped — click to remove' : 'Ground active chat in this document',
          badge: isScoped ? 'Scoped' : undefined,
          active: isScoped,
          onSelect: () => {
            handleToggleScopeDocument(doc);
            showToast(
              isScoped
                ? `Removed "${docTitle}" from chat scope.`
                : `Scoped "${docTitle}" to chat.`,
            );
          },
        },
      );
    }

    // Library Folders
    for (const col of libraryCollections) {
      const count = libraryDocuments.filter((d) => d.collectionIds?.includes(col.id)).length;
      list.push({
        id: `folder-${col.id}`,
        group: 'Folders',
        icon: 'folder',
        label: `Chat with folder: ${col.name}`,
        badge: `${count} doc${count === 1 ? '' : 's'}`,
        onSelect: () => handleChatWithFolder(col),
      });
    }

    // Recent Research Chats
    const sortedChats = [...summaries].sort(
      (a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || ''),
    );
    for (const s of sortedChats) {
      list.push({
        id: `chat-${s.id}`,
        group: 'Research Chats',
        icon: 'chat',
        label: `Open chat: ${s.title}`,
        hint: s.wordCount > 0 ? `${s.wordCount.toLocaleString()} words` : s.status,
        active: activeTab.kind === 'session' && activeTab.councilId === s.id,
        onSelect: () => handleSelectSession(s.id),
      });
    }

    // Research Skills
    for (const skill of researchSkills) {
      list.push({
        id: `skill-${skill.id}`,
        group: 'Research Skills',
        icon: 'skill',
        label: `Run /${skill.slug} — ${skill.title}`,
        hint: skill.description,
        badge: skill.badge,
        onSelect: () => handleUseSkill(skill),
      });
    }

    if (session) {
      list.push(
        {
          id: 'action-wake-all',
          group: 'Actions',
          icon: 'action',
          label: 'Wake All Council Pieces',
          hint: 'Run eligible specialists in parallel',
          onSelect: () => void handleWakeAllPieces(),
        },
        {
          id: 'action-citation-audit',
          group: 'Actions',
          icon: 'action',
          label: 'Run Citation Audit Pass',
          hint: 'Verify manuscript claims against sources',
          onSelect: () => void handleRunCitationAudit(),
        },
        {
          id: 'action-spawn-piece',
          group: 'Actions',
          icon: 'action',
          label: 'Spawn New Chess Piece',
          hint: 'Add Scout, Author, Auditor, or Pawn',
          onSelect: () => setShowSpawnModal(true),
        },
        {
          id: 'action-allocate-models',
          group: 'Actions',
          icon: 'action',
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
    }

    return list;
  }, [
    activeTab.kind,
    activeTab.councilId,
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
    providers.length,
    models.length,
    theme,
    readingMode,
    handleOpenHomeTab,
    handleOpenLibraryTab,
    handleOpenSettingsSection,
    handleOpenDocumentTab,
    handleToggleScopeDocument,
    handleChatWithFolder,
    handleSelectSession,
    handleUseSkill,
    handleReopenClosedTab,
    navigateToMode,
    handleStartNewChat,
    handleWakeAllPieces,
    handleRunCitationAudit,
    handleAllocateModels,
    showToast,
  ]);

  const effectiveFullWidth = layoutSize === 'full' || readingMode;

  return (
    <div className="min-h-screen h-screen flex bg-desk text-ink overflow-hidden">
      {/* Column 1: Collapsible Left Navigation Rail */}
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
          onCreateBlankReport={() => void handleCreateBlankReport()}
          onCreateCollection={handleCreateCollection}
          onUploadFiles={handleChatVaultUpload}
          onOpenImportModal={() => setImportModalOpen(true)}
          summaries={summaries}
          documents={libraryDocuments}
          collections={libraryCollections}
          onSelectSession={handleSelectSession}
          onRenameSession={handleRenameSession}
          onDeleteSession={handleDeleteSession}
          onOpenDocument={handleOpenDocumentTab}
          onChatWithFolder={handleChatWithFolder}
          scopedDocIds={scopedDocIds}
          onToggleScopeDocument={handleToggleScopeDocument}
          onToggleScopeFolder={handleToggleScopeFolder}
          liveCostUsd={liveCostUsd}
          liveBudgetCap={liveBudgetCap}
        />
      )}

      {/* Column 2+3: Top Browser Tab Bar + Active Workspace Canvas */}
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
            theme={theme}
            onChangeTheme={setTheme}
          />
        )}

        {/* Mobile Chat / Studio toggle when on a Session tab */}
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

        {/* Active Tab Canvas */}
        {activeTab.kind === 'home' ? (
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
            onChangeModel={handleModelChange}
            onChangeThinking={handleThinkingChange}
            onChangeProvider={handleProviderChange}
            onChangeResearchMode={setSelectedResearchMode}
            onOpenModelSettings={handleOpenProvidersSettings}
            scopedDocIds={scopedDocIds}
            onScopedDocIdsChange={setScopedDocIds}
            vaultUploading={vaultUploading}
            submitting={chatSubmitting}
            onLaunchPrompt={handleLaunchFromHome}
            onSelectSession={handleSelectSession}
            onUploadFiles={handleChatVaultUpload}
            onOpenLibrary={handleOpenLibraryTab}
            onOpenImportModal={() => setImportModalOpen(true)}
            onStartNewResearch={handleStartNewChat}
            onChatWithDocument={handleChatWithDocument}
            onChatWithFolder={handleChatWithFolder}
            onOpenDocument={handleOpenDocumentTab}
            onQuickImportIdentifier={handleQuickImportIdentifier}
          />
        ) : activeTab.kind === 'settings' ? (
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
            onSetBudget={handleSetBudget}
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
            libraryDocCount={libraryDocCount}
            onOpenImportModal={() => setImportModalOpen(true)}
            onOpenLibrary={handleOpenLibraryTab}
          />
        ) : activeTab.kind === 'library' || activeTab.kind === 'pdf' ? (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <Suspense fallback={<WorkspaceViewFallback label="Global Library" />}>
              <KnowledgeVaultView
                councilId={!isDraftNewChat && session ? session.id : null}
                scopedDocIds={scopedDocIds}
                onScopedDocIdsChange={setScopedDocIds}
                onAskInCouncilChat={handleAskInCouncilChat}
                focusCitation={focusCitation}
                onClearFocusCitation={() => setFocusCitation(null)}
                onLibraryChanged={handleLibraryChanged}
                onNotice={(msg) => showToast(msg)}
              />
            </Suspense>
          </div>
        ) : (
          /* ── Research Session Tab: ChatPane + Optional Right-Side Split Studio ── */
          <div
            ref={splitContainerRef}
            className={`flex-1 min-h-0 flex relative overflow-hidden ${
              isDraggingSplit ? 'select-none cursor-col-resize' : ''
            }`}
          >
            {!effectiveFullWidth && (
              <div
                style={
                  studioOpen
                    ? { ['--chat-w' as string]: `${chatWidthPct}%` }
                    : undefined
                }
                className={`print:hidden h-full min-w-0 shrink-0 ${
                  studioOpen
                    ? `w-full lg:w-[var(--chat-w)] ${
                        mobileFocus === 'chat' ? 'flex' : 'hidden lg:flex'
                      }`
                    : 'flex-1 flex'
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
                    onRenameSession={handleRenameSession}
                    onDeleteSession={handleDeleteSession}
                    onStartNewChat={handleStartNewChat}
                    onSendPrompt={(prompt) => handleSendChatPrompt(prompt)}
                    onStopRun={handleStopRun}
                    onEditMessage={handleEditMessage}
                    onRetryMessage={handleRetryMessage}
                    onOpenReport={handleOpenReport}
                    onOpenOverview={handleOpenTraceOverview}
                    onOpenSubAgentChat={handleOpenSubAgentChat}
                    onOpenBoard={handleOpenTraceBoard}
                    onOpenModelSettings={handleOpenProvidersSettings}
                    vaultDocumentCount={libraryDocCount}
                    vaultUploading={vaultUploading}
                    onUploadVaultFiles={handleChatVaultUpload}
                    onOpenVault={handleOpenLibraryTab}
                    scopedDocIds={scopedDocIds}
                    onScopedDocIdsChange={setScopedDocIds}
                    onClearScopedDocs={() => setScopedDocIds([])}
                    documents={libraryDocuments}
                    collections={libraryCollections}
                    onOpenDocument={handleOpenDocumentTab}
                    onQuickImportIdentifier={handleQuickImportIdentifier}
                    hideSessionDrawer
                    onOpenImportModal={() => setImportModalOpen(true)}
                    onRunCitationAudit={handleRunCitationAudit}
                    onExportReport={handleOpenReport}
                    onDeleteCurrentSession={
                      session ? () => handleDeleteSession(session.id) : undefined
                    }
                    onOpenShortcuts={() => setShortcutsOpen(true)}
                    researchSkills={chatPaneSkills}
                    quotedExcerpt={quotedExcerpt}
                    onClearQuotedExcerpt={() => setQuotedExcerpt(null)}
                  />
                </div>
              </div>
            )}

            {studioOpen && !effectiveFullWidth && (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize chat and studio panels"
                aria-valuenow={Math.round(chatWidthPct)}
                aria-valuemin={26}
                aria-valuemax={62}
                tabIndex={0}
                onPointerDown={(e) => {
                  e.preventDefault();
                  setIsDraggingSplit(true);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowLeft') setChatWidthPct((w) => Math.max(26, w - 3));
                  if (e.key === 'ArrowRight') setChatWidthPct((w) => Math.min(62, w + 3));
                }}
                className="print:hidden hidden lg:flex w-[5px] -mx-[2px] z-20 shrink-0 cursor-col-resize items-center justify-center group focus:outline-none"
              >
                <span className="w-[1px] h-full bg-hairline group-hover:w-[2px] group-hover:bg-accent/70 group-focus:w-[2px] group-focus:bg-accent transition-all" />
              </div>
            )}

            {studioOpen && (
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
                    <span className="text-[11.5px] text-ink-muted">Full-width studio mode</span>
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
                        Send a research brief on the left, or open the Global Library to import PDFs, DOIs, BibTeX, or Zotero collections.
                      </p>
                      <div className="pt-3 flex flex-wrap items-center justify-center gap-2">
                        <button
                          type="button"
                          onClick={handleOpenLibraryTab}
                          className="btn-subtle inline-flex items-center gap-2 px-4 py-2 text-[12.5px] font-medium rounded-xl"
                        >
                          Open Global Library ({libraryDocCount})
                        </button>
                        {summaries.length > 0 && (
                          <button
                            type="button"
                            onClick={() => handleSelectSession(summaries[0].id)}
                            className="btn-subtle inline-flex items-center gap-2 px-4 py-2 text-[12.5px] font-medium rounded-xl"
                          >
                            <span>
                              Latest: {summaries[0].title.slice(0, 32)}
                              {summaries[0].title.length > 32 ? '…' : ''}
                            </span>
                            <ArrowUpRight className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                          </button>
                        )}
                      </div>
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
                      key={studioPanelMode}
                      initial={COUNCIL_MOTION.viewTransition.initial}
                      animate={COUNCIL_MOTION.viewTransition.animate}
                      exit={COUNCIL_MOTION.viewTransition.exit}
                      transition={COUNCIL_MOTION.viewTransition.transition}
                      className="flex-1 min-h-0 flex flex-col overflow-hidden"
                    >
                      {studioPanelMode === 'trace' ? (
                        <Suspense fallback={<WorkspaceViewFallback label="Council Trace" />}>
                          <CouncilTraceView
                            session={session}
                            summaries={summaries}
                            models={models}
                            llmProviders={llmProviders}
                            apiKeys={apiKeys}
                            vaultDocumentCount={libraryDocCount}
                            subView={traceSubView}
                            onChangeSubView={setTraceSubView}
                            selectedChannel={selectedChannel}
                            highlightedSeq={highlightedSeq}
                            activeSubAgentMember={activeSubAgentMember}
                            usage={liveUsage}
                            onSetBudget={handleSetBudget}
                            onSelectSession={handleSelectSession}
                            onSelectChannel={setSelectedChannel}
                            onJumpToSeq={handleJumpToSeq}
                            onOpenPieceByName={handleOpenPieceByName}
                            onOpenSubAgentChat={handleOpenSubAgentChat}
                            onOpenSettings={handleOpenProvidersSettings}
                            onOpenReport={handleOpenReport}
                            onRelayFeedback={handleRelayFeedback}
                            onPostMessage={handlePostMessage}
                            onCreateChannel={handleCreateChannel}
                            onSendDirectSubAgentMessage={handleSendDirectSubAgentMessage}
                            onOpenSpawnModal={handleOpenSpawnModal}
                            onRunMonitorTick={handleRunMonitorTick}
                            onRunPieceTurn={handleRunTurn}
                            onSwitchPieceModel={handleSwitchModel}
                            onWakeAllPieces={handleWakeAllPieces}
                            onRunCitationAudit={handleRunCitationAudit}
                            onAllocateModels={handleAllocateModels}
                            monitorBusy={monitorBusy}
                            auditBusy={auditBusy}
                            wakeAllBusy={wakeAllBusy}
                            allocateBusy={allocateBusy}
                          />
                        </Suspense>
                      ) : (
                        <ReportStudioView
                          session={session}
                          models={models}
                          scopedDocIds={scopedDocIds}
                          layoutSize={layoutSize}
                          onChangeLayoutSize={handleLayoutSizeChange}
                          onSaveReport={handleSaveReport}
                          onSessionUpdated={setSession}
                          surfaceMode={
                            studioPanelMode === 'matrix'
                              ? 'matrix'
                              : studioPanelMode === 'review'
                                ? 'review'
                                : reportSurfaceMode
                          }
                          onChangeSurfaceMode={(nextMode) => {
                            setReportSurfaceMode(nextMode);
                            if (nextMode === 'matrix') setStudioPanelMode('matrix');
                            else if (nextMode === 'review') setStudioPanelMode('review');
                            else setStudioPanelMode('document');
                          }}
                          theme={theme}
                          onChangeTheme={setTheme}
                          readingMode={readingMode}
                          onChangeReadingMode={setReadingMode}
                          onRunCitationAudit={handleRunCitationAudit}
                          auditBusy={auditBusy}
                          onOpenOverview={handleOpenTraceOverview}
                          onOpenLibraryPassage={handleOpenLibraryPassage}
                          onAskChatWithExcerpt={handleAskChatWithExcerpt}
                        />
                      )}
                    </motion.div>
                  </AnimatePresence>
                )}
              </main>
            )}
          </div>
        )}
      </div>

      {importModalOpen && (
        <Suspense fallback={null}>
          <ImportSourcesModal
            open={importModalOpen}
            onClose={() => setImportModalOpen(false)}
            councilId={!isDraftNewChat && session ? session.id : null}
            collections={libraryCollections}
            onImported={handleImportedSources}
          />
        </Suspense>
      )}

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

      <KeyboardShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

      {/* Floating Non-Layout-Shifting Toast Notification */}
      <AnimatePresence>
        {toastNotice && (
          <motion.div
            key={toastNotice.id}
            role="status"
            aria-live="polite"
            data-testid="workspace-toast"
            initial={{ opacity: 0, y: 12, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.96 }}
            transition={COUNCIL_MOTION.springSnappy}
            onMouseEnter={() => setToastHovered(true)}
            onMouseLeave={() => setToastHovered(false)}
            className="print:hidden fixed bottom-5 right-5 z-50 max-w-sm bg-ink text-paper shadow-[var(--shadow-popover)] rounded-xl px-4 py-2.5 flex items-center gap-3 text-[12.5px]"
          >
            <span className="leading-snug flex-1">{toastNotice.message}</span>
            {toastNotice.action && (
              <button
                type="button"
                data-testid="workspace-toast-action"
                onClick={() => {
                  toastNotice.action?.onClick();
                  setToastNotice(null);
                }}
                className="px-2 py-0.5 rounded-md bg-paper/15 hover:bg-paper/25 text-paper font-semibold text-[11.5px] transition-colors shrink-0"
              >
                {toastNotice.action.label}
              </button>
            )}
            <button
              type="button"
              onClick={() => setToastNotice(null)}
              aria-label="Dismiss notification"
              className="opacity-70 hover:opacity-100 transition-opacity shrink-0"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
