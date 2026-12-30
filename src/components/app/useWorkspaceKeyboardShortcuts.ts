import { useEffect } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import {
  isCommandPaletteShortcut,
  isEditableTarget,
  resolveTabShortcut,
  resolveViewShortcut,
} from '../../design/keyboard';
import {
  loadSavedKeybindingsConfig,
  resolveShortcutCommand,
  type ShortcutMatchContext,
} from '../../lib/keybindings';
import { moveWorkspaceFocus } from '../../lib/workspaceFocus';
import { useUiLayoutStore } from '../../stores/uiLayoutStore';
import type { ReportSurfaceMode } from '../ReportStudioView';
import { requestOpenStudioFeature } from '../studio/featurePanelRegistry';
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
    opts?: { reportMode?: ReportSurfaceMode },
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
    let keybindingsConfig = loadSavedKeybindingsConfig();
    const onKeybindingsRefresh = () => {
      keybindingsConfig = loadSavedKeybindingsConfig();
    };
    window.addEventListener('storage', onKeybindingsRefresh);
    const onKeyDown = (e: KeyboardEvent) => {
      const editable = isEditableTarget(e.target);
      const modalOpen = commandOpen || shortcutsOpen || importModalOpen || showSpawnModal;
      const context: ShortcutMatchContext = {
        editableFocus: editable,
        modalOpen,
        composerFocus:
          e.target instanceof Element && Boolean(e.target.closest('[data-chat-composer-form]')),
      };

      const resolvedCmd = resolveShortcutCommand(e, keybindingsConfig, context);
      if (resolvedCmd === 'workspace.focusNext') {
        e.preventDefault();
        moveWorkspaceFocus(1);
        return;
      }
      if (resolvedCmd === 'workspace.focusPrevious') {
        e.preventDefault();
        moveWorkspaceFocus(-1);
        return;
      }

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
        if (e.defaultPrevented) return;
        if (shortcutsOpen) {
          setShortcutsOpen(false);
          return;
        }
        if (commandOpen) {
          // CommandPalette handles Escape internally (popping viewStack before closing)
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
          // Let ReportStudioView handle Escape when mounted so open studio drawers/overlays consume Escape first.
          if (typeof document === 'undefined' || !document.querySelector('[data-testid="report-studio-root"]')) {
            setReadingMode(false);
          }
          return;
        }
        return;
      }

      if (e.altKey && !e.metaKey && !e.ctrlKey && !isEditableTarget(e.target)) {
        const lowerKey = e.key.toLowerCase();
        if (lowerKey === 'r') {
          e.preventDefault();
          setReadingMode(!readingMode);
          return;
        }
        if (e.shiftKey && lowerKey === 'n') {
          e.preventDefault();
          requestOpenStudioFeature('novelty-grid', undefined, undefined, { toggle: true });
          return;
        }
        if (lowerKey === 'd') {
          e.preventDefault();
          requestOpenStudioFeature('disagreement-analyzer', undefined, undefined, { toggle: true });
          return;
        }
        if (lowerKey === 't') {
          e.preventDefault();
          requestOpenStudioFeature('term-drift', undefined, undefined, { toggle: true });
          return;
        }
        if (lowerKey === 'a') {
          e.preventDefault();
          requestOpenStudioFeature('draft-audit', undefined, undefined, { toggle: true });
          return;
        }
        if (lowerKey === 'q') {
          e.preventDefault();
          requestOpenStudioFeature('quote-guard', undefined, undefined, { toggle: true });
          return;
        }
        if (lowerKey === 'c') {
          e.preventDefault();
          requestOpenStudioFeature('argument-coherence', undefined, undefined, { toggle: true });
          return;
        }
        if (e.shiftKey && lowerKey === 'w') {
          e.preventDefault();
          requestOpenStudioFeature('supervisor-roundtrip', undefined, undefined, { toggle: true });
          return;
        }
        if (lowerKey === 'h') {
          e.preventDefault();
          requestOpenStudioFeature('writing-record', undefined, undefined, { toggle: true });
          return;
        }
        if (lowerKey === 'm') {
          e.preventDefault();
          requestOpenStudioFeature('meta-analysis', undefined, undefined, { toggle: true });
          return;
        }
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
        const layout = useUiLayoutStore.getState();
        if (shortcut.view === 'report') {
          if (shortcut.reportMode === 'matrix') {
            navigateToMode('evidence');
          } else {
            navigateToMode('studio', { reportMode: shortcut.reportMode });
          }
        } else if (shortcut.view === 'pdf') {
          navigateToMode('studio', { reportMode: 'document' });
          layout.setRightPanelTab('pdf');
        } else if (shortcut.view === 'storm') {
          navigateToMode('studio', { reportMode: 'document' });
          layout.setRightPanelTab('storm');
        } else if (shortcut.view === 'subagents') {
          navigateToMode('subagents');
        } else if (shortcut.view === 'vault') {
          navigateToMode('library');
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
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('storage', onKeybindingsRefresh);
    };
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
