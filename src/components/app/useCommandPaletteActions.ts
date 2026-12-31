import { useMemo } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { LibraryCollection, LibraryDocument } from '../../council/client';
import type { ResearchSkill } from '../../council/researchSkills';
import type { CouncilSession, CouncilSummary } from '../../council/types';
import { formatShortcutKeys, KEYBOARD_SHORTCUTS } from '../../design/keyboard';
import { COUNCIL_THEMES, type CouncilTheme } from '../../design/theme';
import { useUiLayoutStore } from '../../stores/uiLayoutStore';
import type { CommandPaletteAction } from '../CommandPalette';
import type { ReportSurfaceMode } from '../ReportStudioView';
import type {
  SettingsSectionId,
  StudioPanelMode,
  WorkspaceTab,
} from '../WorkspaceTabBar';
import type { StudioMode } from './workspaceNavigation';
import {
  requestOpenStudioFeature,
  useStudioFeatures,
} from '../studio/featurePanelRegistry';

const EMPTY_COMMAND_ACTIONS: CommandPaletteAction[] = [];

export interface UseCommandPaletteActionsOptions {
  commandOpen?: boolean;
  activeTab: WorkspaceTab;
  studioPanelMode: StudioPanelMode;
  libraryDocCount: number;
  libraryDocuments: LibraryDocument[];
  libraryCollections: LibraryCollection[];
  scopedDocIds: string[];
  summaries: CouncilSummary[];
  researchSkills: ResearchSkill[];
  closedTabs: WorkspaceTab[];
  session: CouncilSession | null;
  liveCostUsd: number;
  providerCount: number;
  modelCount: number;
  theme: CouncilTheme;
  readingMode: boolean;
  setTheme: Dispatch<SetStateAction<CouncilTheme>>;
  setReadingMode: Dispatch<SetStateAction<boolean>>;
  setShortcutsOpen: Dispatch<SetStateAction<boolean>>;
  setImportModalOpen: Dispatch<SetStateAction<boolean>>;
  setShowSpawnModal: Dispatch<SetStateAction<boolean>>;
  setInspectedPieceName: Dispatch<SetStateAction<string | null>>;
  handleOpenHomeTab: () => void;
  handleOpenLibraryTab: () => void;
  handleOpenSettingsSection: (section: SettingsSectionId) => void;
  handleOpenDocumentTab: (doc: LibraryDocument) => void;
  handleToggleScopeDocument: (doc: LibraryDocument) => void;
  handleChatWithFolder: (collection: LibraryCollection) => void;
  handleSelectSession: (id: string) => void;
  handleUseSkill: (skill: ResearchSkill) => void;
  handleReopenClosedTab: () => void;
  navigateToMode: (
    mode: StudioMode,
    opts?: { reportMode?: ReportSurfaceMode },
  ) => void;
  handleStartNewChat: () => void;
  handleCreateBlankDocument?: () => void;
  onOpenImportManuscript?: () => void;
  onOpenWholeThesisExport?: () => void;
  handleWakeAllPieces: () => Promise<void>;
  handleRunCitationAudit: () => Promise<void>;
  handleAllocateModels: () => Promise<void>;
  showToast: (message: string, action?: { label: string; onClick: () => void }) => void;
}

export function buildCommandPaletteActions({
  commandOpen = true,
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
  providerCount,
  modelCount,
  theme,
  readingMode,
  studioFeatures,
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
  handleToggleScopeDocument,
  handleChatWithFolder,
  handleSelectSession,
  handleUseSkill,
  handleReopenClosedTab,
  navigateToMode,
  handleStartNewChat,
  handleCreateBlankDocument,
  onOpenImportManuscript,
  onOpenWholeThesisExport,
  handleWakeAllPieces,
  handleRunCitationAudit,
  handleAllocateModels,
  showToast,
}: UseCommandPaletteActionsOptions & {
  studioFeatures: ReturnType<typeof useStudioFeatures>;
}): CommandPaletteAction[] {
  if (!commandOpen) {
    return EMPTY_COMMAND_ACTIONS;
  }

  const list: CommandPaletteAction[] = [
    ...(handleCreateBlankDocument
      ? [
          {
            id: 'authoring-new-document',
            group: 'Actions' as const,
            icon: 'action' as const,
            label: 'New Document · Blank Manuscript',
            hint: 'Open full-width draft editor with starter templates',
            shortcut: 'Alt+Shift+N',
            onSelect: handleCreateBlankDocument,
          },
        ]
      : []),
    ...(onOpenImportManuscript
      ? [
          {
            id: 'authoring-import-manuscript',
            group: 'Actions' as const,
            icon: 'action' as const,
            label: 'Import Manuscript (.docx, .md, .tex)',
            hint: 'Continue writing an existing Word, Markdown, or LaTeX paper',
            onSelect: onOpenImportManuscript,
          },
        ]
      : []),
    ...(onOpenWholeThesisExport
      ? [
          {
            id: 'authoring-export-whole-thesis',
            group: 'Actions' as const,
            icon: 'action' as const,
            label: 'Export Whole Thesis (Multi-Chapter)',
            hint: 'Compile ordered chapters, title page, TOC & unified bibliography',
            onSelect: onOpenWholeThesisExport,
          },
        ]
      : []),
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
      label: 'Studio · Claim Review & Verification',
      hint: 'Claim provenance review and citation verification',
      shortcut: 'R',
      active: activeTab.kind === 'session' && studioPanelMode === 'review',
      onSelect: () => navigateToMode('studio', { reportMode: 'review' }),
    },
    {
      id: 'mode-library',
      group: 'Navigation',
      icon: 'nav',
      label: 'Global Library & PDF Reader',
      hint: `${libraryDocCount} indexed documents · Zotero / DOI / BibTeX`,
      shortcut: '6',
      active: activeTab.kind === 'library',
      onSelect: handleOpenLibraryTab,
    },
    {
      id: 'mode-subagents',
      group: 'Navigation',
      icon: 'nav',
      label: 'Subagents · Live Activity & Steering',
      hint: session
        ? `${Math.max(0, session.members.filter((m) => m.name !== 'coordinator' && m.state !== 'killed').length)} subagents · $${liveCostUsd.toFixed(2)}`
        : 'Virtualized subagent list',
      shortcut: '5',
      active: activeTab.kind === 'session' && studioPanelMode === 'subagents',
      onSelect: () => navigateToMode('subagents'),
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
            shortcut: formatShortcutKeys(
              KEYBOARD_SHORTCUTS.find((s) => s.action === 'reopen_tab')?.keys ?? ['Alt+Shift+T'],
            ),
            onSelect: handleReopenClosedTab,
          },
        ]
      : []),
    {
      id: 'open-settings',
      group: 'Actions',
      icon: 'action',
      label: 'Settings · Providers, Skills & Budget',
      hint: `${providerCount} search engines · ${modelCount} models · Ollama / OpenAI / Claude`,
      shortcut: '7',
      onSelect: () => handleOpenSettingsSection('providers'),
    },
    {
      id: 'open-speech-settings',
      group: 'Actions',
      icon: 'action',
      label: 'Settings · Voice & Speech-to-Text',
      hint: 'Telegram TinyASR (34 MB local), Cohere Transcribe 2.0 Nano, or Cloud API keys',
      onSelect: () => handleOpenSettingsSection('speech'),
    },
    {
      id: 'open-diagnostics',
      group: 'Actions',
      icon: 'action',
      label: 'System Diagnostics & Feature Cache',
      hint: 'Inspect RAM, SQLite tables, L1/L2 feature cache hit rate, and prune cache',
      onSelect: () => handleOpenSettingsSection('diagnostics'),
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
    ...studioFeatures.map((feat) => ({
      id: `studio-feature-${feat.id}`,
      group: 'Views' as const,
      icon: 'action' as const,
      label: `Studio · ${feat.label}`,
      hint: feat.description,
      badge: feat.id === 'meta-analysis' ? 'Stats' : feat.category ?? 'Studio',
      shortcut: feat.shortcut,
      onSelect: () => {
        navigateToMode('studio', { reportMode: 'document' });
        window.setTimeout(() => requestOpenStudioFeature(feat.id), 40);
      },
    })),
  ];

  // O(1) scoped lookups + single-pass O(D) collection count pre-aggregation
  const scopedSet = new Set<string>(scopedDocIds);
  const collectionCounts = new Map<string, number>();

  for (let i = 0; i < libraryDocuments.length; i += 1) {
    const doc = libraryDocuments[i]!;
    const cids = doc.collectionIds;
    if (cids) {
      for (let j = 0; j < cids.length; j += 1) {
        const cid = cids[j]!;
        collectionCounts.set(cid, (collectionCounts.get(cid) ?? 0) + 1);
      }
    }

    const docTitle = doc.title || doc.filename;
    const isScoped = scopedSet.has(doc.id);
    const dotIdx = doc.filename.lastIndexOf('.');
    const ext = dotIdx >= 0 ? doc.filename.slice(dotIdx + 1).toUpperCase() : 'DOC';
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
        hint: isScoped
          ? 'Currently scoped — click to remove'
          : 'Ground active chat in this document',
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

  for (let i = 0; i < libraryCollections.length; i += 1) {
    const col = libraryCollections[i]!;
    const count = collectionCounts.get(col.id) ?? 0;
    list.push({
      id: `folder-${col.id}`,
      group: 'Folders',
      icon: 'folder',
      label: `Chat with folder: ${col.name}`,
      badge: `${count} doc${count === 1 ? '' : 's'}`,
      onSelect: () => handleChatWithFolder(col),
    });
  }

  // Schwartzian transform: parse updatedAt once per summary instead of O(M log M) inside sort
  const summariesWithTime = summaries.map((s) => {
    const ts = s.updatedAt ? Date.parse(s.updatedAt) : 0;
    return { s, ts: Number.isFinite(ts) ? ts : 0 };
  });
  summariesWithTime.sort((a, b) => b.ts - a.ts);
  for (let i = 0; i < summariesWithTime.length; i += 1) {
    const s = summariesWithTime[i]!.s;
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

  for (let i = 0; i < researchSkills.length; i += 1) {
    const skill = researchSkills[i]!;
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

    for (let i = 0; i < session.members.length; i += 1) {
      const m = session.members[i]!;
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
}

export function useCommandPaletteActions(
  options: UseCommandPaletteActionsOptions,
): CommandPaletteAction[] {
  const storeCommandOpen = useUiLayoutStore((s) => s.commandOpen);
  const commandOpen = options.commandOpen ?? storeCommandOpen;
  const studioFeatures = useStudioFeatures();

  const {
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
    providerCount,
    modelCount,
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
    handleToggleScopeDocument,
    handleChatWithFolder,
    handleSelectSession,
    handleUseSkill,
    handleReopenClosedTab,
    navigateToMode,
    handleStartNewChat,
    handleCreateBlankDocument,
    onOpenImportManuscript,
    onOpenWholeThesisExport,
    handleWakeAllPieces,
    handleRunCitationAudit,
    handleAllocateModels,
    showToast,
  } = options;

  return useMemo<CommandPaletteAction[]>(() => {
    if (!commandOpen) return EMPTY_COMMAND_ACTIONS;
    return buildCommandPaletteActions({
      commandOpen,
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
      providerCount,
      modelCount,
      theme,
      readingMode,
      studioFeatures,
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
      handleToggleScopeDocument,
      handleChatWithFolder,
      handleSelectSession,
      handleUseSkill,
      handleReopenClosedTab,
      navigateToMode,
      handleStartNewChat,
      handleCreateBlankDocument,
      onOpenImportManuscript,
      onOpenWholeThesisExport,
      handleWakeAllPieces,
      handleRunCitationAudit,
      handleAllocateModels,
      showToast,
    });
  }, [
    commandOpen,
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
    providerCount,
    modelCount,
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
    handleToggleScopeDocument,
    handleChatWithFolder,
    handleSelectSession,
    handleUseSkill,
    handleReopenClosedTab,
    navigateToMode,
    handleStartNewChat,
    handleCreateBlankDocument,
    onOpenImportManuscript,
    onOpenWholeThesisExport,
    handleWakeAllPieces,
    handleRunCitationAudit,
    handleAllocateModels,
    showToast,
    studioFeatures,
  ]);
}
