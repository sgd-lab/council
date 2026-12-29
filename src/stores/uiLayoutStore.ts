/**
 * Zustand store owning workspace layout, modal/drawer visibility, split widths,
 * right-panel tabs (`report` | `matrix` | `pdf` | `storm` | `review` | `subagents` | `runs` | `side-thread`),
 * open subagent side-thread / main-view state, timeline activity filter mode,
 * notifications, and async action busy flags.
 */

import { create } from 'zustand';
import type { ReportSurfaceMode, RightPaneLayoutSize } from '../components/ReportStudioView';
import type { StudioPanelMode } from '../components/WorkspaceTabBar';
import type { ToastNotice } from '../components/app/workspaceNavigation';
import type { ToastTone } from '../design/statusAndOptimisticHelpers';
import {
  loadSavedWorkGroupFilterMode,
  saveWorkGroupFilterMode,
  type WorkGroupFilterMode,
} from '../components/chat/TimelineWorkGroupRows.logic';
import { hasUnreadWhatsNew } from '../council/whatsNew';

type Updater<T> = T | ((prev: T) => T);
const resolveUpdater = <T,>(prev: T, next: Updater<T>): T =>
  typeof next === 'function' ? (next as (p: T) => T)(prev) : next;

export const DEFAULT_SIDEBAR_WIDTH = 256;
export const MIN_SIDEBAR_WIDTH = 208;
export const DEFAULT_CHAT_WIDTH_PCT = 42;

export type RightPanelTabId =
  | 'report'
  | 'matrix'
  | 'pdf'
  | 'storm'
  | 'review'
  | 'subagents'
  | 'runs'
  | 'side-thread';

let toastCounter = 0;

export interface UiLayoutStoreState {
  railCollapsed: boolean;
  sidebarWidth: number;
  mobileRailOpen: boolean;
  subagentTreeOpen: boolean;

  studioOpen: boolean;
  studioPanelMode: StudioPanelMode;
  reportSurfaceMode: ReportSurfaceMode;
  rightPanelTab: RightPanelTabId;

  openSideThreadId: string | null;
  openSideThreadTitle: string | null;
  openSideThreadTabs: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  mainViewSubagentId: string | null;

  readingMode: boolean;
  commandOpen: boolean;
  shortcutsOpen: boolean;
  whatsNewOpen: boolean;
  unreadWhatsNew: boolean;
  importModalOpen: boolean;
  showSpawnModal: boolean;

  mobileFocus: 'chat' | 'workspace';
  chatWidthPct: number;
  layoutSize: RightPaneLayoutSize;
  isDraggingSplit: boolean;

  workGroupFilterMode: WorkGroupFilterMode;

  monitorBusy: boolean;
  auditBusy: boolean;
  wakeAllBusy: boolean;
  allocateBusy: boolean;

  liveAnnouncement: string;
  toastNotice: ToastNotice | null;
  toastHovered: boolean;

  setRailCollapsed: (next: Updater<boolean>) => void;
  setSidebarWidth: (next: Updater<number>) => void;
  resetSidebarWidth: () => void;
  setMobileRailOpen: (next: Updater<boolean>) => void;
  setSubagentTreeOpen: (next: Updater<boolean>) => void;

  setStudioOpen: (next: Updater<boolean>) => void;
  setStudioPanelMode: (next: Updater<StudioPanelMode>) => void;
  setReportSurfaceMode: (next: Updater<ReportSurfaceMode>) => void;
  setRightPanelTab: (tab: RightPanelTabId) => void;

  openSubagentInSidePane: (subagentId: string, title?: string | null) => void;
  closeSideThread: (subagentId?: string) => void;
  openSubagentInMainView: (subagentId: string) => void;
  closeMainViewSubagent: () => void;

  setReadingMode: (next: Updater<boolean>) => void;
  setCommandOpen: (next: Updater<boolean>) => void;
  setShortcutsOpen: (next: Updater<boolean>) => void;
  setWhatsNewOpen: (next: Updater<boolean>) => void;
  setUnreadWhatsNew: (next: Updater<boolean>) => void;
  setImportModalOpen: (next: Updater<boolean>) => void;
  setShowSpawnModal: (next: Updater<boolean>) => void;

  setMobileFocus: (next: Updater<'chat' | 'workspace'>) => void;
  setChatWidthPct: (next: Updater<number>) => void;
  resetChatWidthPct: () => void;
  setLayoutSize: (next: Updater<RightPaneLayoutSize>) => void;
  setIsDraggingSplit: (next: Updater<boolean>) => void;

  setWorkGroupFilterMode: (mode: WorkGroupFilterMode) => void;

  setMonitorBusy: (next: Updater<boolean>) => void;
  setAuditBusy: (next: Updater<boolean>) => void;
  setWakeAllBusy: (next: Updater<boolean>) => void;
  setAllocateBusy: (next: Updater<boolean>) => void;

  setLiveAnnouncement: (message: string) => void;
  showToast: (
    message: string,
    action?: { label: string; onClick: () => void },
    tone?: ToastTone,
  ) => void;
  dismissToast: (id?: number) => void;
  setToastHovered: (hovered: boolean) => void;
}

const UI_LAYOUT_STORAGE_KEY = 'council.uiLayout.v1';

interface PersistedUiLayout {
  railCollapsed?: boolean;
  sidebarWidth?: number;
  chatWidthPct?: number;
  studioOpen?: boolean;
}

function loadPersistedUiLayout(): PersistedUiLayout {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(UI_LAYOUT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as PersistedUiLayout;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function savePersistedUiLayout(patchObj: PersistedUiLayout): void {
  if (typeof window === 'undefined') return;
  try {
    const next = { ...loadPersistedUiLayout(), ...patchObj };
    window.localStorage.setItem(UI_LAYOUT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota
  }
}

const initialLayout = loadPersistedUiLayout();

export const useUiLayoutStore = create<UiLayoutStoreState>((set) => ({
  railCollapsed: typeof initialLayout.railCollapsed === 'boolean' ? initialLayout.railCollapsed : false,
  sidebarWidth:
    typeof initialLayout.sidebarWidth === 'number' && Number.isFinite(initialLayout.sidebarWidth)
      ? Math.max(MIN_SIDEBAR_WIDTH, Math.min(420, Math.round(initialLayout.sidebarWidth)))
      : DEFAULT_SIDEBAR_WIDTH,
  mobileRailOpen: false,
  subagentTreeOpen: true,

  studioOpen: typeof initialLayout.studioOpen === 'boolean' ? initialLayout.studioOpen : true,
  studioPanelMode: 'document',
  reportSurfaceMode: 'document',
  rightPanelTab: 'report',

  openSideThreadId: null,
  openSideThreadTitle: null,
  openSideThreadTabs: [],
  mainViewSubagentId: null,

  readingMode: false,
  commandOpen: false,
  shortcutsOpen: false,
  whatsNewOpen: false,
  unreadWhatsNew: hasUnreadWhatsNew(),
  importModalOpen: false,
  showSpawnModal: false,

  mobileFocus: 'chat',
  chatWidthPct:
    typeof initialLayout.chatWidthPct === 'number' && Number.isFinite(initialLayout.chatWidthPct)
      ? Math.max(26, Math.min(62, Math.round(initialLayout.chatWidthPct)))
      : DEFAULT_CHAT_WIDTH_PCT,
  layoutSize: 'split',
  isDraggingSplit: false,

  workGroupFilterMode: loadSavedWorkGroupFilterMode(),

  monitorBusy: false,
  auditBusy: false,
  wakeAllBusy: false,
  allocateBusy: false,

  liveAnnouncement: '',
  toastNotice: null,
  toastHovered: false,

  setRailCollapsed: (next) =>
    set((s) => {
      const railCollapsed = resolveUpdater(s.railCollapsed, next);
      savePersistedUiLayout({ railCollapsed });
      return { railCollapsed };
    }),
  setSidebarWidth: (next) =>
    set((s) => {
      const maxWidth =
        typeof window !== 'undefined' ? Math.max(MIN_SIDEBAR_WIDTH, window.innerWidth - 640) : 420;
      const clamped = Math.round(
        Math.min(maxWidth, Math.max(MIN_SIDEBAR_WIDTH, resolveUpdater(s.sidebarWidth, next))),
      );
      savePersistedUiLayout({ sidebarWidth: clamped });
      return { sidebarWidth: clamped };
    }),
  resetSidebarWidth: () => {
    savePersistedUiLayout({ sidebarWidth: DEFAULT_SIDEBAR_WIDTH });
    set({ sidebarWidth: DEFAULT_SIDEBAR_WIDTH });
  },
  setMobileRailOpen: (next) =>
    set((s) => ({ mobileRailOpen: resolveUpdater(s.mobileRailOpen, next) })),
  setSubagentTreeOpen: (next) =>
    set((s) => ({ subagentTreeOpen: resolveUpdater(s.subagentTreeOpen, next) })),

  setStudioOpen: (next) =>
    set((s) => {
      const studioOpen = resolveUpdater(s.studioOpen, next);
      savePersistedUiLayout({ studioOpen });
      return { studioOpen };
    }),
  setStudioPanelMode: (next) =>
    set((s) => {
      const studioPanelMode = resolveUpdater(s.studioPanelMode, next);
      const rightPanelTab: RightPanelTabId =
        studioPanelMode === 'matrix'
          ? 'matrix'
          : studioPanelMode === 'review'
            ? 'review'
            : studioPanelMode === 'subagents'
              ? 'subagents'
              : 'report';
      const reportSurfaceMode: ReportSurfaceMode =
        studioPanelMode === 'matrix'
          ? 'matrix'
          : studioPanelMode === 'review'
            ? 'review'
            : studioPanelMode === 'document'
              ? 'document'
              : s.reportSurfaceMode;
      return { studioPanelMode, reportSurfaceMode, rightPanelTab };
    }),
  setReportSurfaceMode: (next) =>
    set((s) => {
      const reportSurfaceMode = resolveUpdater(s.reportSurfaceMode, next);
      const rightPanelTab: RightPanelTabId =
        reportSurfaceMode === 'matrix'
          ? 'matrix'
          : reportSurfaceMode === 'review'
            ? 'review'
            : 'report';
      const studioPanelMode =
        reportSurfaceMode === 'matrix'
          ? 'matrix'
          : reportSurfaceMode === 'review'
            ? 'review'
            : 'document';
      return { reportSurfaceMode, studioPanelMode, rightPanelTab };
    }),
  setRightPanelTab: (tab) =>
    set((s) => {
      if (tab === 'matrix') {
        return { rightPanelTab: tab, studioOpen: true, studioPanelMode: 'matrix', reportSurfaceMode: 'matrix' };
      }
      if (tab === 'storm') {
        return { rightPanelTab: tab, studioOpen: true, studioPanelMode: 'document' };
      }
      if (tab === 'review') {
        return { rightPanelTab: tab, studioOpen: true, studioPanelMode: 'review', reportSurfaceMode: 'review' };
      }
      if (tab === 'subagents') {
        return { rightPanelTab: tab, studioOpen: true, studioPanelMode: 'subagents' };
      }
      if (tab === 'runs') {
        return { rightPanelTab: tab, studioOpen: true };
      }
      if (tab === 'side-thread') {
        return {
          rightPanelTab: s.openSideThreadId ? 'side-thread' : 'subagents',
          studioOpen: true,
          studioPanelMode: 'subagents',
        };
      }
      if (tab === 'pdf') {
        return { rightPanelTab: tab, studioOpen: true };
      }
      return {
        rightPanelTab: 'report',
        studioOpen: true,
        studioPanelMode: 'document',
        reportSurfaceMode: 'document',
      };
    }),

  openSubagentInSidePane: (subagentId, title) =>
    set((s) => {
      const cleanTitle = (title && title.trim()) || s.openSideThreadTabs.find((t) => t.id === subagentId)?.title || subagentId;
      const existing = s.openSideThreadTabs.filter((t) => t.id !== subagentId);
      const nextTabs = [...existing, { id: subagentId, title: cleanTitle }].slice(-6);
      return {
        openSideThreadId: subagentId,
        openSideThreadTitle: cleanTitle,
        openSideThreadTabs: nextTabs,
        rightPanelTab: 'side-thread',
        studioOpen: true,
        studioPanelMode: 'subagents',
        mainViewSubagentId: null,
        mobileFocus: 'workspace',
      };
    }),

  closeSideThread: (targetId) =>
    set((s) => {
      const idToClose = targetId ?? s.openSideThreadId;
      if (!idToClose) {
        return {
          openSideThreadId: null,
          openSideThreadTitle: null,
          openSideThreadTabs: [],
          rightPanelTab: s.rightPanelTab === 'side-thread' ? 'subagents' : s.rightPanelTab,
        };
      }
      const nextTabs = s.openSideThreadTabs.filter((t) => t.id !== idToClose);
      const closingActive = s.openSideThreadId === idToClose;
      if (!closingActive) {
        return { openSideThreadTabs: nextTabs };
      }
      const fallback = nextTabs.at(-1) ?? null;
      return {
        openSideThreadId: fallback?.id ?? null,
        openSideThreadTitle: fallback?.title ?? null,
        openSideThreadTabs: nextTabs,
        rightPanelTab:
          fallback !== null
            ? s.rightPanelTab
            : s.rightPanelTab === 'side-thread'
              ? 'subagents'
              : s.rightPanelTab,
      };
    }),

  openSubagentInMainView: (subagentId) =>
    set(() => ({
      mainViewSubagentId: subagentId,
      readingMode: false,
    })),

  closeMainViewSubagent: () => set({ mainViewSubagentId: null }),

  setReadingMode: (next) => set((s) => ({ readingMode: resolveUpdater(s.readingMode, next) })),
  setCommandOpen: (next) => set((s) => ({ commandOpen: resolveUpdater(s.commandOpen, next) })),
  setShortcutsOpen: (next) =>
    set((s) => ({ shortcutsOpen: resolveUpdater(s.shortcutsOpen, next) })),
  setWhatsNewOpen: (next) => set((s) => ({ whatsNewOpen: resolveUpdater(s.whatsNewOpen, next) })),
  setUnreadWhatsNew: (next) =>
    set((s) => ({ unreadWhatsNew: resolveUpdater(s.unreadWhatsNew, next) })),
  setImportModalOpen: (next) =>
    set((s) => ({ importModalOpen: resolveUpdater(s.importModalOpen, next) })),
  setShowSpawnModal: (next) =>
    set((s) => ({ showSpawnModal: resolveUpdater(s.showSpawnModal, next) })),

  setMobileFocus: (next) => set((s) => ({ mobileFocus: resolveUpdater(s.mobileFocus, next) })),
  setChatWidthPct: (next) =>
    set((s) => {
      const chatWidthPct = Math.min(62, Math.max(26, resolveUpdater(s.chatWidthPct, next)));
      savePersistedUiLayout({ chatWidthPct });
      return { chatWidthPct };
    }),
  resetChatWidthPct: () => {
    savePersistedUiLayout({ chatWidthPct: DEFAULT_CHAT_WIDTH_PCT });
    set({ chatWidthPct: DEFAULT_CHAT_WIDTH_PCT });
  },
  setLayoutSize: (next) => set((s) => ({ layoutSize: resolveUpdater(s.layoutSize, next) })),
  setIsDraggingSplit: (next) =>
    set((s) => ({ isDraggingSplit: resolveUpdater(s.isDraggingSplit, next) })),

  setWorkGroupFilterMode: (mode) => {
    saveWorkGroupFilterMode(mode);
    set({ workGroupFilterMode: mode });
  },

  setMonitorBusy: (next) => set((s) => ({ monitorBusy: resolveUpdater(s.monitorBusy, next) })),
  setAuditBusy: (next) => set((s) => ({ auditBusy: resolveUpdater(s.auditBusy, next) })),
  setWakeAllBusy: (next) => set((s) => ({ wakeAllBusy: resolveUpdater(s.wakeAllBusy, next) })),
  setAllocateBusy: (next) => set((s) => ({ allocateBusy: resolveUpdater(s.allocateBusy, next) })),

  setLiveAnnouncement: (message) => set({ liveAnnouncement: message }),

  showToast: (message, action, tone) => {
    toastCounter += 1;
    set({ toastNotice: { id: toastCounter, message, action, tone } });
  },

  dismissToast: (id) =>
    set((s) => {
      if (id !== undefined && s.toastNotice?.id !== id) return s;
      return { toastNotice: null };
    }),

  setToastHovered: (hovered) => set({ toastHovered: hovered }),
}));
