import { useEffect } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import {
  isCommandPaletteShortcut,
  isEditableTarget,
  resolveTabShortcut,
  resolveViewShortcut,
} from '../../design/keyboard';
import type { CouncilTraceSubView } from '../CouncilTraceView';
import type { ReportSurfaceMode } from '../ReportStudioView';
import type { SettingsSectionId, WorkspaceTab } from '../WorkspaceTabBar';
import type { StudioMode } from './workspaceNavigation';

interface UseWorkspaceKeyboardShortcutsOptions {
  commandOpen: boolean;
  setCommandOpen: Dispatch<SetStateAction<boolean>>;
  shortcutsOpen: boolean;
  setShortcutsOpen: Dispatch<SetStateAction<boolean>>;
  importModalOpen: boolean;
  setImportModalOpen: Dispatch<SetStateAction<boolean>>;
  showSpawnModal: boolean;
  setShowSpawnModal: Dispatch<SetStateAction<boolean>>;
  inspectedPieceName: string | null;
  setInspectedPieceName: Dispatch<SetStateAction<string | null>>;
  readingMode: boolean;
  setReadingMode: Dispatch<SetStateAction<boolean>>;
  tabs: WorkspaceTab[];
  activeTabId: string;
  setActiveTabId: Dispatch<SetStateAction<string>>;
  handleOpenHomeTab: () => void;
  handleCloseTab: (tabId: string) => void;
  handleReopenClosedTab: () => void;
  handleOpenSettingsSection: (section: SettingsSectionId) => void;
  navigateToMode: (
    mode: StudioMode,
    opts?: { reportMode?: ReportSurfaceMode; traceSub?: CouncilTraceSubView },
  ) => void;
}

export function useWorkspaceKeyboardShortcuts({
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
}: UseWorkspaceKeyboardShortcutsOptions) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isCommandPaletteShortcut(e)) {
        e.preventDefault();
        setCommandOpen((prev) => !prev);
        return;
      }

      const tabShortcut = resolveTabShortcut(e);
      if (tabShortcut) {
        if (tabShortcut.action === 'switch_tab') {
          const targetTab = tabs[tabShortcut.tabIndex];
          if (targetTab) {
            e.preventDefault();
            setReadingMode(false);
            setActiveTabId(targetTab.id);
          }
          return;
        }
        if (!isEditableTarget(e.target)) {
          e.preventDefault();
          if (tabShortcut.action === 'new_tab') {
            handleOpenHomeTab();
          } else if (tabShortcut.action === 'close_tab') {
            handleCloseTab(activeTabId);
          } else if (tabShortcut.action === 'reopen_tab') {
            handleReopenClosedTab();
          }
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
  ]);
}
