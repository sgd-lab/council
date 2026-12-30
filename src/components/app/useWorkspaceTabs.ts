import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LibraryDocument } from '../../council/client';
import {
  clearTabFocusCitation,
  ensurePdfTabFocus,
  removeTabFocusCitation,
  removeTabFocusCitations,
  setTabFocusCitation,
  type PdfTabFocusMap,
} from '../../council/pdfTabState';
import type { LibraryPassageFocus } from '../KnowledgeVaultView';
import type {
  SettingsSectionId,
  StudioPanelMode,
  WorkspaceTab,
} from '../WorkspaceTabBar';
import {
  buildHashForTab,
  HOME_TAB,
  loadSavedTabs,
  makeLibraryTab,
  makePdfTab,
  makeSessionTab,
  makeSettingsTab,
  TABS_STORAGE_KEY,
  type ParsedHashRoute,
} from './workspaceNavigation';

interface UseWorkspaceTabsOptions {
  initialRoute: ParsedHashRoute;
  studioPanelMode: StudioPanelMode;
  activeId: string;
  setActiveId: (id: string) => void;
  setIsDraftNewChat: (draft: boolean) => void;
  setReadingMode: (reading: boolean) => void;
  showToast: (message: string, action?: { label: string; onClick: () => void }) => void;
}

export function useWorkspaceTabs({
  initialRoute,
  studioPanelMode,
  activeId,
  setActiveId,
  setIsDraftNewChat,
  setReadingMode,
  showToast,
}: UseWorkspaceTabsOptions) {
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

  const [closedTabs, setClosedTabs] = useState<WorkspaceTab[]>([]);
  const [focusCitationsByTab, setFocusCitationsByTab] = useState<PdfTabFocusMap>({});
  const lastNonSettingsTabRef = useRef<string>('home');
  const tabsRef = useRef<WorkspaceTab[]>(tabs);
  tabsRef.current = tabs;

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? tabs[0] ?? HOME_TAB,
    [tabs, activeTabId],
  );

  useEffect(() => {
    if (activeTab.kind !== 'settings') {
      lastNonSettingsTabRef.current = activeTab.id;
    }
  }, [activeTab]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(TABS_STORAGE_KEY, JSON.stringify({ tabs, activeTabId }));
    } catch {}
  }, [tabs, activeTabId]);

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
      setFocusCitationsByTab((prev) => ensurePdfTabFocus(prev, activeTab));
    }
  }, [activeTab, activeId, setActiveId, setIsDraftNewChat]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const nextHash = buildHashForTab(activeTab, studioPanelMode);
    if (window.location.hash !== nextHash) {
      window.history.replaceState(null, '', nextHash);
    }
  }, [activeTab, studioPanelMode]);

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

  const closedTabsRef = useRef(closedTabs);
  closedTabsRef.current = closedTabs;

  const handleReopenClosedTab = useCallback(() => {
    const current = closedTabsRef.current;
    if (current.length === 0) return;
    const [latest, ...rest] = current;
    setClosedTabs(rest);
    openOrFocusTab({ ...latest, pinned: false });
  }, [openOrFocusTab]);

  const handleCloseTab = useCallback(
    (tabId: string, opts?: { force?: boolean; silent?: boolean }) => {
      const current = tabsRef.current;
      const idx = current.findIndex((t) => t.id === tabId);
      if (idx < 0) return;
      const target = current[idx];
      if (!opts?.force && (target.pinned || (target.kind === 'home' && current.length === 1))) {
        return;
      }
      const remaining = current.filter((t) => t.id !== tabId);
      const nextTabs = remaining.length === 0 ? [HOME_TAB] : remaining;
      tabsRef.current = nextTabs;
      setTabs(nextTabs);
      if (remaining.length === 0) {
        setActiveTabId(HOME_TAB.id);
      } else if (activeTabId === tabId) {
        const nextTab = remaining[Math.max(0, idx - 1)] ?? remaining[0];
        setActiveTabId(nextTab.id);
      }
      setFocusCitationsByTab((prev) => removeTabFocusCitation(prev, target.id));
      if (target.kind !== 'home' && !opts?.silent) {
        const tabToRestore = target;
        setClosedTabs((prev) =>
          [tabToRestore, ...prev.filter((t) => t.id !== tabToRestore.id)].slice(0, 20),
        );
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
      const current = tabsRef.current;
      const removed: WorkspaceTab[] = [];
      const kept = current.filter((t) => {
        const keep = t.id === keepTabId || t.kind === 'home' || Boolean(t.pinned);
        if (!keep) removed.push(t);
        return keep;
      });
      const nextTabs = kept.length === 0 ? [HOME_TAB] : kept;
      tabsRef.current = nextTabs;
      setTabs(nextTabs);
      if (kept.length === 0) {
        setActiveTabId(HOME_TAB.id);
      } else if (!kept.some((t) => t.id === activeTabId)) {
        setActiveTabId(keepTabId);
      }
      if (removed.length > 0) {
        const removedReversed = [...removed].reverse();
        setFocusCitationsByTab((prev) =>
          removeTabFocusCitations(
            prev,
            removed.map((r) => r.id),
          ),
        );
        setClosedTabs((prev) => [...removedReversed, ...prev].slice(0, 20));
        showToast(`Closed ${removed.length} other tab${removed.length === 1 ? '' : 's'}`, {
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
        });
      }
    },
    [activeTabId, showToast],
  );

  const handleCloseTabsToRight = useCallback(
    (anchorTabId: string) => {
      const current = tabsRef.current;
      const anchorIdx = current.findIndex((t) => t.id === anchorTabId);
      if (anchorIdx < 0) return;
      const removed: WorkspaceTab[] = [];
      const next = current.filter((t, idx) => {
        if (idx <= anchorIdx) return true;
        const keep = t.kind === 'home' || Boolean(t.pinned);
        if (!keep) removed.push(t);
        return keep;
      });
      tabsRef.current = next;
      setTabs(next);
      if (!next.some((t) => t.id === activeTabId)) {
        setActiveTabId(anchorTabId);
      }
      if (removed.length > 0) {
        const removedReversed = [...removed].reverse();
        setFocusCitationsByTab((prev) =>
          removeTabFocusCitations(
            prev,
            removed.map((r) => r.id),
          ),
        );
        setClosedTabs((prev) => [...removedReversed, ...prev].slice(0, 20));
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
  }, [openOrFocusTab, setReadingMode]);

  const handleOpenLibraryTab = useCallback(() => {
    setReadingMode(false);
    openOrFocusTab(makeLibraryTab());
  }, [openOrFocusTab, setReadingMode]);

  const handleOpenSettingsSection = useCallback(
    (section: SettingsSectionId) => {
      setReadingMode(false);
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
    [setReadingMode],
  );

  const handleBackToApp = useCallback(() => {
    const fallbackId = tabs.some((t) => t.id === lastNonSettingsTabRef.current)
      ? lastNonSettingsTabRef.current
      : tabs.find((t) => t.kind !== 'settings')?.id ?? HOME_TAB.id;
    setActiveTabId(fallbackId);
  }, [tabs]);

  const handleOpenDocumentTab = useCallback(
    (doc: LibraryDocument) => {
      setReadingMode(false);
      const pdfTab = makePdfTab(doc);
      setFocusCitationsByTab((prev) =>
        setTabFocusCitation(prev, pdfTab.id, {
          docId: doc.id,
          title: doc.title || doc.filename,
        }),
      );
      openOrFocusTab(pdfTab);
    },
    [openOrFocusTab, setReadingMode],
  );

  const handleOpenLibraryPassage = useCallback(
    (focus: LibraryPassageFocus) => {
      const pdfTab = makePdfTab({ id: focus.docId, title: focus.title || 'Source Passage' });
      setFocusCitationsByTab((prev) => setTabFocusCitation(prev, pdfTab.id, focus));
      setReadingMode(false);
      openOrFocusTab(pdfTab);
    },
    [openOrFocusTab, setReadingMode],
  );

  const clearActiveTabFocusCitation = useCallback(() => {
    setFocusCitationsByTab((prev) => clearTabFocusCitation(prev, activeTab.id));
  }, [activeTab.id]);

  return {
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
  };
}
