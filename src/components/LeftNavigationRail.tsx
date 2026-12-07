import { memo, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeft,
  BookOpen,
  Check,
  Cpu,
  DollarSign,
  FilePlus2,
  FileText,
  Folder,
  FolderPlus,
  Home,
  Link2,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plug,
  Plus,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { CouncilSummary } from '../council/types';
import type { LibraryCollection, LibraryDocument } from '../council/client';
import { VAULT_ACCEPT_ATTRIBUTE } from '../council/ragCore';
import { COUNCIL_MOTION } from '../design/motion';
import { CouncilLogo } from './CouncilLogo';
import type { SettingsSectionId, WorkspaceTabKind } from './WorkspaceTabBar';

export interface LeftNavigationRailProps {
  collapsed: boolean;
  onToggleCollapsed: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  // Navigation state
  activeTabKind: WorkspaceTabKind;
  activeCouncilId: string | null;
  activeDocId: string | null;
  activeSettingsSection: SettingsSectionId;
  // Mode switching
  onOpenHome: () => void;
  onOpenLibrary: () => void;
  onOpenSearch: () => void;
  onOpenSettings: (section: SettingsSectionId) => void;
  onBackToApp: () => void;
  // Create menu actions
  onCreateDeepResearch: () => void;
  onCreateBlankReport: () => void;
  onCreateCollection: (name: string) => Promise<void>;
  onUploadFiles: (files: File[]) => Promise<void>;
  onOpenImportModal: () => void;
  // Files & Chats data
  summaries: CouncilSummary[];
  documents: LibraryDocument[];
  collections: LibraryCollection[];
  onSelectSession: (councilId: string) => void;
  onRenameSession: (councilId: string, title: string) => Promise<void>;
  onDeleteSession: (councilId: string) => Promise<void>;
  onOpenDocument: (doc: LibraryDocument) => void;
  onChatWithFolder: (collection: LibraryCollection) => void;
  scopedDocIds?: string[];
  onToggleScopeDocument?: (doc: LibraryDocument) => void;
  onToggleScopeFolder?: (collection: LibraryCollection) => void;
  // Footer telemetry
  liveCostUsd: number;
  liveBudgetCap: number | null;
}

function formatRelativeTime(iso?: string): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return 'now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d`;
  return `${Math.floor(diffDay / 30)}mo`;
}

export const LeftNavigationRail = memo(function LeftNavigationRail({
  collapsed,
  onToggleCollapsed,
  mobileOpen,
  onCloseMobile,
  activeTabKind,
  activeCouncilId,
  activeDocId,
  activeSettingsSection,
  onOpenHome,
  onOpenLibrary,
  onOpenSearch,
  onOpenSettings,
  onBackToApp,
  onCreateDeepResearch,
  onCreateBlankReport,
  onCreateCollection,
  onUploadFiles,
  onOpenImportModal,
  summaries,
  documents,
  collections,
  onSelectSession,
  onRenameSession,
  onDeleteSession,
  onOpenDocument,
  onChatWithFolder,
  scopedDocIds = [],
  onToggleScopeDocument,
  onToggleScopeFolder,
  liveCostUsd,
  liveBudgetCap,
}: LeftNavigationRailProps) {
  const scopedSet = useMemo(() => new Set(scopedDocIds), [scopedDocIds]);
  const isSettingsMode = activeTabKind === 'settings';
  const [segment, setSegment] = useState<'files' | 'chats'>('chats');
  const [createMenuOpen, setCreateMenuOpen] = useState(false);
  const [chatQuery, setChatQuery] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [folderDraft, setFolderDraft] = useState('');
  const [folderBusy, setFolderBusy] = useState(false);

  const createMenuRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!createMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (createMenuRef.current && !createMenuRef.current.contains(e.target as Node)) {
        setCreateMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCreateMenuOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [createMenuOpen]);

  const filteredSummaries = useMemo(() => {
    const q = chatQuery.trim().toLowerCase();
    const sorted = [...summaries].sort(
      (a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || ''),
    );
    if (!q) return sorted;
    return sorted.filter((s) => s.title.toLowerCase().includes(q));
  }, [summaries, chatQuery]);

  const sortedDocuments = useMemo(() => {
    return [...documents]
      .sort(
        (a, b) =>
          Date.parse(b.updatedAt || b.createdAt || b.addedAt || '') -
          Date.parse(a.updatedAt || a.createdAt || a.addedAt || ''),
      )
      .slice(0, 40);
  }, [documents]);

  const handleSubmitRename = async (e: FormEvent, id: string) => {
    e.preventDefault();
    const next = renameDraft.trim();
    setRenamingId(null);
    if (!next) return;
    await onRenameSession(id, next);
  };

  const handleSubmitFolder = async (e: FormEvent) => {
    e.preventDefault();
    const name = folderDraft.trim();
    if (!name || folderBusy) return;
    setFolderBusy(true);
    try {
      await onCreateCollection(name);
      setFolderDraft('');
      setCreatingFolder(false);
    } finally {
      setFolderBusy(false);
    }
  };

  const railContent = (
    <aside
      data-testid="left-navigation-rail"
      aria-label={isSettingsMode ? 'Settings navigation' : 'Primary workspace navigation'}
      className={`h-full flex flex-col bg-paper border-r border-hairline select-none transition-[width] duration-200 ${
        collapsed ? 'w-[56px]' : 'w-[252px]'
      }`}
    >
      {/* Hidden file input for + Create -> File Upload */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={VAULT_ACCEPT_ATTRIBUTE}
        className="hidden"
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          if (files.length > 0) {
            void onUploadFiles(files);
          }
        }}
      />

      {isSettingsMode ? (
        /* ── Settings Rail Mode (Anara-style < Back to app) ── */
        <div className="flex-1 min-h-0 flex flex-col">
          <div className="h-10 shrink-0 px-2.5 border-b border-hairline flex items-center justify-between gap-1">
            <button
              type="button"
              onClick={() => {
                onBackToApp();
                onCloseMobile();
              }}
              data-testid="settings-back-to-app"
              className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-[12.5px] font-medium text-ink-secondary hover:text-ink hover:bg-desk transition-colors truncate"
              title="Back to app"
            >
              <ArrowLeft className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              {!collapsed && <span className="truncate">Back to app</span>}
            </button>
            <button
              type="button"
              onClick={onToggleCollapsed}
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              className="hidden lg:inline-flex w-7 h-7 rounded-md items-center justify-center text-ink-muted hover:text-ink hover:bg-desk transition-colors shrink-0"
            >
              {collapsed ? (
                <PanelLeftOpen className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <PanelLeftClose className="w-3.5 h-3.5" aria-hidden="true" />
              )}
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-2 py-3 space-y-5">
            {/* Group 1: General */}
            <div className="space-y-0.5">
              {!collapsed && (
                <div className="px-2.5 pb-1 text-[10.5px] font-mono uppercase tracking-[0.07em] text-ink-faint">
                  General
                </div>
              )}
              {(
                [
                  { id: 'preferences', label: 'Preferences', icon: SlidersHorizontal },
                  { id: 'skills', label: 'Research Skills', icon: Sparkles },
                  { id: 'usage', label: 'Usage & Budget', icon: DollarSign },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = activeSettingsSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      onOpenSettings(item.id);
                      onCloseMobile();
                    }}
                    data-testid={`settings-nav-${item.id}`}
                    title={item.label}
                    className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] transition-colors ${
                      collapsed ? 'justify-center' : ''
                    } ${
                      active
                        ? 'bg-desk text-ink font-medium border border-hairline shadow-2xs'
                        : 'text-ink-secondary hover:text-ink hover:bg-desk/70 border border-transparent'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                    {!collapsed && <span className="truncate">{item.label}</span>}
                  </button>
                );
              })}
            </div>

            {/* Group 2: AI & Sources */}
            <div className="space-y-0.5">
              {!collapsed && (
                <div className="px-2.5 pb-1 text-[10.5px] font-mono uppercase tracking-[0.07em] text-ink-faint">
                  AI &amp; Sources
                </div>
              )}
              {(
                [
                  { id: 'providers', label: 'Providers & Models', icon: Cpu },
                  { id: 'connectors', label: 'Connectors & Search', icon: Plug },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = activeSettingsSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      onOpenSettings(item.id);
                      onCloseMobile();
                    }}
                    data-testid={`settings-nav-${item.id}`}
                    title={item.label}
                    className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] transition-colors ${
                      collapsed ? 'justify-center' : ''
                    } ${
                      active
                        ? 'bg-desk text-ink font-medium border border-hairline shadow-2xs'
                        : 'text-ink-secondary hover:text-ink hover:bg-desk/70 border border-transparent'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                    {!collapsed && <span className="truncate">{item.label}</span>}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      ) : (
        /* ── App Mode Rail ── */
        <>
          {/* Top Brand + Collapse */}
          <div className="h-10 shrink-0 px-2.5 border-b border-hairline flex items-center justify-between gap-1">
            {!collapsed ? (
              <button
                type="button"
                onClick={() => {
                  onOpenHome();
                  onCloseMobile();
                }}
                className="inline-flex items-center rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              >
                <CouncilLogo />
              </button>
            ) : (
              <button
                type="button"
                onClick={onToggleCollapsed}
                aria-label="Expand sidebar"
                title="Expand sidebar"
                className="w-full h-7 rounded-md inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-desk transition-colors"
              >
                <PanelLeftOpen className="w-4 h-4" aria-hidden="true" />
              </button>
            )}

            {!collapsed && (
              <button
                type="button"
                onClick={onToggleCollapsed}
                aria-label="Collapse sidebar"
                title="Collapse sidebar"
                data-testid="rail-collapse-btn"
                className="hidden lg:inline-flex w-7 h-7 rounded-md items-center justify-center text-ink-muted hover:text-ink hover:bg-desk transition-colors shrink-0"
              >
                <PanelLeftClose className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          {/* Primary Nav Stack: + Create, Home, Library, Search */}
          <div className="px-2 pt-2.5 pb-2 space-y-1 shrink-0">
            {/* + Create Popover Trigger */}
            <div ref={createMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setCreateMenuOpen((o) => !o)}
                data-testid="rail-create-btn"
                aria-expanded={createMenuOpen}
                aria-haspopup="menu"
                title="Create new research, report, folder, or import"
                className={`w-full btn-ink h-8.5 rounded-lg inline-flex items-center gap-2 text-[12.5px] font-medium transition-colors ${
                  collapsed ? 'justify-center px-0' : 'px-3 justify-between'
                }`}
              >
                <span className="inline-flex items-center gap-2">
                  <Plus className="w-4 h-4 shrink-0" aria-hidden="true" />
                  {!collapsed && <span>Create</span>}
                </span>
              </button>

              <AnimatePresence>
                {createMenuOpen && (
                  <motion.div
                    role="menu"
                    initial={{ opacity: 0, y: -4, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -4, scale: 0.98 }}
                    transition={COUNCIL_MOTION.springSnappy}
                    data-testid="rail-create-popover"
                    className={`absolute z-50 mt-1.5 w-60 popover-surface rounded-xl border border-hairline bg-elevated p-1.5 shadow-[var(--shadow-popover)] ${
                      collapsed ? 'left-full top-0 ml-2 mt-0' : 'left-0 right-0'
                    }`}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setCreateMenuOpen(false);
                        onCreateDeepResearch();
                        onCloseMobile();
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-desk transition-colors text-left"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
                      <div className="min-w-0">
                        <div className="font-medium leading-tight">Deep Research Agent</div>
                        <div className="text-[11px] text-ink-muted truncate">
                          Multi-agent investigation
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setCreateMenuOpen(false);
                        onCreateBlankReport();
                        onCloseMobile();
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-desk transition-colors text-left"
                    >
                      <FilePlus2 className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                      <div className="min-w-0">
                        <div className="font-medium leading-tight">Blank Report</div>
                        <div className="text-[11px] text-ink-muted truncate">
                          Open clean manuscript studio
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setCreateMenuOpen(false);
                        setSegment('files');
                        setCreatingFolder(true);
                        if (collapsed) onToggleCollapsed();
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-desk transition-colors text-left"
                    >
                      <FolderPlus className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                      <div className="min-w-0">
                        <div className="font-medium leading-tight">New Folder / Collection</div>
                        <div className="text-[11px] text-ink-muted truncate">
                          Organize papers &amp; docs
                        </div>
                      </div>
                    </button>

                    <div className="my-1.5 border-t border-hairline" />

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setCreateMenuOpen(false);
                        fileInputRef.current?.click();
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-desk transition-colors text-left"
                    >
                      <Upload className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                      <span>File Upload (PDF, DOCX, CSV)</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setCreateMenuOpen(false);
                        onOpenImportModal();
                        onCloseMobile();
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-desk transition-colors text-left"
                    >
                      <Link2 className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                      <span>Import DOI / Zotero / BibTeX</span>
                    </button>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* Home */}
            <button
              type="button"
              onClick={() => {
                onOpenHome();
                onCloseMobile();
              }}
              data-testid="rail-nav-home"
              title="Home"
              className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-[13px] transition-colors ${
                collapsed ? 'justify-center' : ''
              } ${
                activeTabKind === 'home'
                  ? 'bg-desk text-ink font-medium'
                  : 'text-ink-secondary hover:text-ink hover:bg-desk/70'
              }`}
            >
              <Home className="w-4 h-4 shrink-0" aria-hidden="true" />
              {!collapsed && <span className="truncate">Home</span>}
            </button>

            {/* Library */}
            <button
              type="button"
              onClick={() => {
                onOpenLibrary();
                onCloseMobile();
              }}
              data-testid="rail-nav-library"
              title="Library"
              className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[13px] transition-colors ${
                collapsed ? 'justify-center' : ''
              } ${
                activeTabKind === 'library'
                  ? 'bg-desk text-ink font-medium'
                  : 'text-ink-secondary hover:text-ink hover:bg-desk/70'
              }`}
            >
              <span className="inline-flex items-center gap-2.5 min-w-0">
                <BookOpen className="w-4 h-4 shrink-0" aria-hidden="true" />
                {!collapsed && <span className="truncate">Library</span>}
              </span>
              {!collapsed && documents.length > 0 && (
                <span className="font-mono text-[10.5px] text-ink-muted tabular-nums">
                  {documents.length}
                </span>
              )}
            </button>

            {/* Search (Command Palette) */}
            <button
              type="button"
              onClick={() => {
                onOpenSearch();
                onCloseMobile();
              }}
              data-testid="rail-nav-search"
              title="Search & Command Palette (⌘K)"
              className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[13px] text-ink-secondary hover:text-ink hover:bg-desk/70 transition-colors ${
                collapsed ? 'justify-center' : ''
              }`}
            >
              <span className="inline-flex items-center gap-2.5 min-w-0">
                <Search className="w-4 h-4 shrink-0" aria-hidden="true" />
                {!collapsed && <span className="truncate">Search</span>}
              </span>
              {!collapsed && <kbd className="kbd-keycap text-[10px]">⌘K</kbd>}
            </button>
          </div>

          {/* Middle Section: Segmented Files | Chats */}
          {!collapsed ? (
            <div className="flex-1 min-h-0 flex flex-col px-2 pt-2 border-t border-hairline">
              <div
                role="tablist"
                aria-label="Sidebar explorer"
                className="grid grid-cols-2 p-0.5 rounded-lg bg-desk border border-hairline shrink-0"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={segment === 'files'}
                  onClick={() => setSegment('files')}
                  data-testid="rail-segment-files"
                  className={`py-1 rounded-md text-[11.5px] font-medium transition-colors ${
                    segment === 'files'
                      ? 'bg-paper text-ink shadow-2xs'
                      : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  Files
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={segment === 'chats'}
                  onClick={() => setSegment('chats')}
                  data-testid="rail-segment-chats"
                  className={`py-1 rounded-md text-[11.5px] font-medium transition-colors ${
                    segment === 'chats'
                      ? 'bg-paper text-ink shadow-2xs'
                      : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  Chats
                </button>
              </div>

              {segment === 'files' ? (
                <div className="flex-1 min-h-0 overflow-y-auto py-2.5 space-y-3">
                  {/* Collections */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between px-1.5">
                      <span className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-faint">
                        Folders
                      </span>
                      <button
                        type="button"
                        onClick={() => setCreatingFolder((v) => !v)}
                        data-testid="rail-create-folder-btn"
                        className="inline-flex items-center gap-1 text-[11px] text-ink-muted hover:text-ink transition-colors"
                      >
                        <FolderPlus className="w-3 h-3" aria-hidden="true" />
                        <span>New</span>
                      </button>
                    </div>

                    {creatingFolder && (
                      <form onSubmit={handleSubmitFolder} className="px-1 flex items-center gap-1">
                        <input
                          type="text"
                          value={folderDraft}
                          onChange={(e) => setFolderDraft(e.target.value)}
                          placeholder="Folder name…"
                          autoFocus
                          className="flex-1 min-w-0 h-7 px-2 rounded-md bg-desk border border-hairline text-[12px] text-ink placeholder:text-ink-faint focus:outline-none focus:border-accent"
                        />
                        <button
                          type="submit"
                          disabled={folderBusy || !folderDraft.trim()}
                          aria-label="Save folder"
                          className="w-7 h-7 rounded-md bg-ink text-paper inline-flex items-center justify-center disabled:opacity-40"
                        >
                          <Check className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCreatingFolder(false);
                            setFolderDraft('');
                          }}
                          aria-label="Cancel folder"
                          className="w-7 h-7 rounded-md hover:bg-desk text-ink-muted inline-flex items-center justify-center"
                        >
                          <X className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </form>
                    )}

                    {collections.length === 0 ? (
                      <p className="px-2 py-1 text-[11.5px] text-ink-faint">
                        No folders yet.
                      </p>
                    ) : (
                      collections.map((col) => {
                        const folderDocs = documents.filter((d) =>
                          d.collectionIds?.includes(col.id),
                        );
                        const count = folderDocs.length;
                        const allScoped =
                          count > 0 && folderDocs.every((d) => scopedSet.has(d.id));
                        return (
                          <div
                            key={col.id}
                            className="group flex items-center justify-between gap-1 px-2 py-1.5 rounded-lg hover:bg-desk/80 transition-colors"
                          >
                            <button
                              type="button"
                              onClick={() => {
                                onChatWithFolder(col);
                                onCloseMobile();
                              }}
                              className="flex-1 min-w-0 flex items-center gap-2 text-left text-[12.5px] text-ink-secondary group-hover:text-ink"
                              title={`Scope "${col.name}" (${count} docs) to chat`}
                            >
                              <Folder className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                              <span className="truncate">{col.name}</span>
                            </button>
                            {onToggleScopeFolder && count > 0 && (
                              <button
                                type="button"
                                data-testid={`rail-quick-scope-folder-${col.id}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onToggleScopeFolder(col);
                                }}
                                aria-label={
                                  allScoped
                                    ? `Remove folder ${col.name} from chat scope`
                                    : `Scope folder ${col.name} to active chat`
                                }
                                title={
                                  allScoped
                                    ? 'Scoped to chat (click to remove)'
                                    : 'Quick-scope folder to active chat'
                                }
                                className={`w-5 h-5 rounded inline-flex items-center justify-center transition-all shrink-0 ${
                                  allScoped
                                    ? 'text-accent bg-accent-tint opacity-100'
                                    : 'opacity-0 group-hover:opacity-100 text-ink-muted hover:text-ink hover:bg-recessed'
                                }`}
                              >
                                {allScoped ? (
                                  <Check className="w-3 h-3" aria-hidden="true" />
                                ) : (
                                  <Plus className="w-3 h-3" aria-hidden="true" />
                                )}
                              </button>
                            )}
                            <span className="font-mono text-[10px] text-ink-faint tabular-nums shrink-0">
                              {count}
                            </span>
                          </div>
                        );
                      })
                    )}
                  </div>

                  {/* Documents */}
                  <div className="space-y-1">
                    <div className="px-1.5 text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-faint">
                      Documents ({documents.length})
                    </div>
                    {sortedDocuments.length === 0 ? (
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="w-full px-2.5 py-2 rounded-lg border border-dashed border-hairline text-[11.5px] text-ink-muted hover:text-ink hover:border-hairline-strong transition-colors text-left"
                      >
                        + Upload PDFs or notes…
                      </button>
                    ) : (
                      sortedDocuments.map((doc) => {
                        const active = activeTabKind === 'pdf' && activeDocId === doc.id;
                        const isScoped = scopedSet.has(doc.id);
                        return (
                          <div
                            key={doc.id}
                            className={`group flex items-center gap-1 px-2 py-1.5 rounded-lg transition-colors ${
                              active
                                ? 'bg-desk text-ink font-medium'
                                : 'text-ink-secondary hover:text-ink hover:bg-desk/75'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                onOpenDocument(doc);
                                onCloseMobile();
                              }}
                              title={doc.title || doc.filename}
                              className="flex-1 min-w-0 flex items-center gap-2 text-[12.5px] text-left"
                            >
                              <FileText className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                              <span className="truncate flex-1">{doc.title || doc.filename}</span>
                            </button>
                            {onToggleScopeDocument && (
                              <button
                                type="button"
                                data-testid={`rail-quick-scope-doc-${doc.id}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onToggleScopeDocument(doc);
                                }}
                                aria-label={
                                  isScoped
                                    ? `Remove ${doc.title || doc.filename} from chat scope`
                                    : `Scope ${doc.title || doc.filename} to active chat`
                                }
                                title={
                                  isScoped
                                    ? 'Scoped to chat (click to remove)'
                                    : 'Quick-scope file to active chat'
                                }
                                className={`w-5 h-5 rounded inline-flex items-center justify-center transition-all shrink-0 ${
                                  isScoped
                                    ? 'text-accent bg-accent-tint opacity-100'
                                    : 'opacity-0 group-hover:opacity-100 text-ink-muted hover:text-ink hover:bg-recessed'
                                }`}
                              >
                                {isScoped ? (
                                  <Check className="w-3 h-3" aria-hidden="true" />
                                ) : (
                                  <Plus className="w-3 h-3" aria-hidden="true" />
                                )}
                              </button>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              ) : (
                <div className="flex-1 min-h-0 flex flex-col pt-2">
                  {/* Inline chat filter */}
                  <div className="relative mb-2 shrink-0">
                    <Search
                      className="w-3.5 h-3.5 text-ink-faint absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                      aria-hidden="true"
                    />
                    <input
                      type="text"
                      value={chatQuery}
                      onChange={(e) => setChatQuery(e.target.value)}
                      placeholder="Filter chats…"
                      className="w-full h-7.5 pl-8 pr-2.5 rounded-lg bg-desk border border-hairline text-[12px] text-ink placeholder:text-ink-faint focus:outline-none focus:border-accent"
                    />
                  </div>

                  <div className="flex-1 min-h-0 overflow-y-auto space-y-0.5 pb-2">
                    {filteredSummaries.length === 0 ? (
                      <p className="px-2 py-2 text-[11.5px] text-ink-faint">
                        No matching sessions.
                      </p>
                    ) : (
                      filteredSummaries.map((item) => {
                        const active =
                          activeTabKind === 'session' && activeCouncilId === item.id;
                        const isRunning = item.status === 'active';
                        const isRenaming = renamingId === item.id;

                        if (isRenaming) {
                          return (
                            <form
                              key={item.id}
                              onSubmit={(e) => void handleSubmitRename(e, item.id)}
                              className="px-1 py-0.5 flex items-center gap-1"
                            >
                              <input
                                type="text"
                                value={renameDraft}
                                onChange={(e) => setRenameDraft(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Escape') {
                                    e.preventDefault();
                                    setRenamingId(null);
                                  }
                                }}
                                autoFocus
                                onBlur={() => setRenamingId(null)}
                                className="flex-1 min-w-0 h-7 px-2 rounded-md bg-desk border border-accent text-[12px] text-ink focus:outline-none"
                              />
                            </form>
                          );
                        }

                        return (
                          <div
                            key={item.id}
                            className={`group flex items-center gap-1.5 px-2 py-1.5 rounded-lg transition-colors ${
                              active
                                ? 'bg-desk text-ink font-medium'
                                : 'text-ink-secondary hover:text-ink hover:bg-desk/75'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                onSelectSession(item.id);
                                onCloseMobile();
                              }}
                              onDoubleClick={(e) => {
                                e.stopPropagation();
                                setRenamingId(item.id);
                                setRenameDraft(item.title);
                              }}
                              title={`${item.title} (double-click to rename)`}
                              className="flex-1 min-w-0 flex items-center gap-2 text-left"
                            >
                              {isRunning ? (
                                <span
                                  className="w-2 h-2 rounded-full bg-signal-active animate-pulse shrink-0"
                                  title="Research in progress"
                                />
                              ) : (
                                <MessageSquare
                                  className="w-3.5 h-3.5 text-ink-muted shrink-0"
                                  aria-hidden="true"
                                />
                              )}
                              <span className="truncate text-[12.5px]">{item.title}</span>
                            </button>

                            <span className="font-mono text-[10px] text-ink-faint group-hover:hidden shrink-0">
                              {formatRelativeTime(item.updatedAt)}
                            </span>

                            <div className="hidden group-hover:flex items-center gap-0.5 shrink-0">
                              <button
                                type="button"
                                aria-label={`Rename ${item.title}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setRenamingId(item.id);
                                  setRenameDraft(item.title);
                                }}
                                className="w-5 h-5 rounded inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-recessed"
                              >
                                <Pencil className="w-3 h-3" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                aria-label={`Delete ${item.title}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void onDeleteSession(item.id);
                                }}
                                className="w-5 h-5 rounded inline-flex items-center justify-center text-ink-muted hover:text-signal-error hover:bg-error-tint"
                              >
                                <Trash2 className="w-3 h-3" aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="flex-1" />
          )}

          {/* Bottom Utility Footer: Usage & Budget, Research Skills, Settings */}
          <div className="shrink-0 p-2 border-t border-hairline space-y-0.5">
            <button
              type="button"
              onClick={() => {
                onOpenSettings('usage');
                onCloseMobile();
              }}
              data-testid="rail-footer-usage"
              title="Usage & Budget"
              className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[12.5px] text-ink-secondary hover:text-ink hover:bg-desk transition-colors ${
                collapsed ? 'justify-center' : ''
              }`}
            >
              <span className="inline-flex items-center gap-2.5 min-w-0">
                <DollarSign className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                {!collapsed && <span className="truncate">Usage &amp; Budget</span>}
              </span>
              {!collapsed && (liveCostUsd > 0 || liveBudgetCap != null) && (
                <span className="font-mono text-[10.5px] text-ink-muted tabular-nums">
                  ${liveCostUsd.toFixed(2)}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                onOpenSettings('skills');
                onCloseMobile();
              }}
              data-testid="rail-footer-skills"
              title="Research Skills"
              className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-[12.5px] text-ink-secondary hover:text-ink hover:bg-desk transition-colors ${
                collapsed ? 'justify-center' : ''
              }`}
            >
              <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              {!collapsed && <span className="truncate">Research Skills</span>}
            </button>

            <button
              type="button"
              onClick={() => {
                onOpenSettings('preferences');
                onCloseMobile();
              }}
              data-testid="rail-footer-settings"
              title="Settings"
              className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-[12.5px] text-ink-secondary hover:text-ink hover:bg-desk transition-colors ${
                collapsed ? 'justify-center' : ''
              }`}
            >
              <Settings className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              {!collapsed && <span className="truncate">Settings</span>}
            </button>
          </div>
        </>
      )}
    </aside>
  );

  return (
    <>
      {/* Desktop rail */}
      <div className="print:hidden hidden lg:flex h-full shrink-0">{railContent}</div>

      {/* Mobile slide-over drawer */}
      <AnimatePresence>
        {mobileOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={onCloseMobile}
            className="print:hidden lg:hidden fixed inset-0 z-50 bg-[var(--c-backdrop)] flex"
          >
            <motion.div
              initial={{ x: -260 }}
              animate={{ x: 0 }}
              exit={{ x: -260 }}
              transition={COUNCIL_MOTION.springSnappy}
              onClick={(e) => e.stopPropagation()}
              className="h-full"
            >
              {railContent}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
});
