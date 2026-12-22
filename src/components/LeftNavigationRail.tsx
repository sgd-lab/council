import { memo, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity, Archive, ArrowLeft, BookOpen, Check, Cpu, DollarSign, FilePlus2, FileText, Folder, FolderPlus, Home,
  Link2, Lock, MessageSquare, PanelLeftClose, PanelLeftOpen, Pencil, Plug, Plus, Search, Settings,
  ShieldOff, SlidersHorizontal, Sparkles, Trash2, Upload, X,
} from 'lucide-react';
import type { CouncilSummary } from '../council/types';
import type { LibraryCollection, LibraryDocument } from '../council/client';
import { VAULT_ACCEPT_ATTRIBUTE } from '../council/ragCore';
import { COUNCIL_MOTION } from '../design/motion';
import { LATEST_RELEASE_VERSION } from '../council/whatsNew';
import { CouncilLogo } from './CouncilLogo';
import { useVirtualRows } from './matrix/useVirtualRows';
import type { SettingsSectionId, WorkspaceTabKind } from './WorkspaceTabBar';

export interface LeftNavigationRailProps {
  collapsed: boolean;
  onToggleCollapsed: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  activeTabKind: WorkspaceTabKind;
  activeCouncilId: string | null;
  activeDocId: string | null;
  activeSettingsSection: SettingsSectionId;
  onOpenHome: () => void;
  onOpenLibrary: () => void;
  onOpenSearch: () => void;
  onOpenSettings: (section: SettingsSectionId) => void;
  onBackToApp: () => void;
  onCreateDeepResearch: () => void;
  onCreateBlankReport: () => void;
  onCreateCollection: (name: string) => Promise<void>;
  onUploadFiles: (files: File[]) => Promise<void>;
  onOpenImportModal: () => void;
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
  liveCostUsd: number;
  liveBudgetCap: number | null;
  airGapEnabled?: boolean;
  onOpenWhatsNew?: () => void;
  hasUnreadWhatsNew?: boolean;
}

const SETTINGS_NAV_GROUPS = [
  {
    title: 'General',
    items: [
      { id: 'preferences' as const, label: 'Preferences', icon: SlidersHorizontal },
      { id: 'skills' as const, label: 'Research Skills', icon: Sparkles },
      { id: 'usage' as const, label: 'Usage & Budget', icon: DollarSign },
    ],
  },
  {
    title: 'AI & Sources',
    items: [
      { id: 'providers' as const, label: 'Providers & Models', icon: Cpu },
      { id: 'connectors' as const, label: 'Connectors & Search', icon: Plug },
      { id: 'privacy' as const, label: 'Privacy & Air-Gap', icon: Lock },
      { id: 'backups' as const, label: 'Backup & Portability', icon: Archive },
      { id: 'diagnostics' as const, label: 'Diagnostics', icon: Activity },
    ],
  },
];

function formatRelativeTime(iso?: string): string {
  const ms = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(ms)) return '';
  const sec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (sec < 60) return 'now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  const day = Math.floor(hr / 24);
  return day < 30 ? `${day}d` : `${Math.floor(day / 30)}mo`;
}

const QuickScopeButton = memo(function QuickScopeButton({
  testId, scoped, ariaLabel, title, onClick,
}: { testId: string; scoped: boolean; ariaLabel: string; title: string; onClick: () => void }) {
  return (
    <button
      type="button" data-testid={testId} aria-label={ariaLabel} title={title}
      onClick={(e) => { e.stopPropagation(); onClick(); }}
      className={`w-5 h-5 rounded inline-flex items-center justify-center transition-all shrink-0 ${
        scoped ? 'text-accent bg-accent-tint opacity-100' : 'opacity-0 group-hover:opacity-100 text-ink-muted hover:text-ink hover:bg-recessed'
      }`}
    >
      {scoped ? <Check className="w-3 h-3" aria-hidden="true" /> : <Plus className="w-3 h-3" aria-hidden="true" />}
    </button>
  );
});

const FolderRow = memo(function FolderRow({
  col, count, allScoped, onSelect, onToggleScope,
}: { col: LibraryCollection; count: number; allScoped: boolean; onSelect: () => void; onToggleScope?: () => void }) {
  return (
    <div className="group flex items-center justify-between gap-1 px-2 py-1.5 rounded-lg hover:bg-desk/80 transition-colors">
      <button
        type="button" onClick={onSelect} title={`Scope "${col.name}" (${count} docs) to chat`}
        className="flex-1 min-w-0 flex items-center gap-2 text-left text-[12.5px] text-ink-secondary group-hover:text-ink"
      >
        <Folder className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
        <span className="truncate">{col.name}</span>
      </button>
      {onToggleScope && count > 0 && (
        <QuickScopeButton
          testId={`rail-quick-scope-folder-${col.id}`} scoped={allScoped}
          ariaLabel={allScoped ? `Remove folder ${col.name} from chat scope` : `Scope folder ${col.name} to active chat`}
          title={allScoped ? 'Scoped to chat (click to remove)' : 'Quick-scope folder to active chat'}
          onClick={onToggleScope}
        />
      )}
      <span className="font-mono text-[10px] text-ink-faint tabular-nums shrink-0">{count}</span>
    </div>
  );
});

const DocumentRow = memo(function DocumentRow({
  doc, active, isScoped, onOpen, onToggleScope,
}: { doc: LibraryDocument; active: boolean; isScoped: boolean; onOpen: () => void; onToggleScope?: () => void }) {
  const label = doc.title || doc.filename;
  return (
    <div className={`group flex items-center gap-1 px-2 py-1.5 rounded-lg transition-colors ${active ? 'bg-desk text-ink font-medium' : 'text-ink-secondary hover:text-ink hover:bg-desk/75'}`}>
      <button type="button" onClick={onOpen} title={label} className="flex-1 min-w-0 flex items-center gap-2 text-[12.5px] text-left">
        <FileText className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
        <span className="truncate flex-1">{label}</span>
      </button>
      {onToggleScope && (
        <QuickScopeButton
          testId={`rail-quick-scope-doc-${doc.id}`} scoped={isScoped}
          ariaLabel={isScoped ? `Remove ${label} from chat scope` : `Scope ${label} to active chat`}
          title={isScoped ? 'Scoped to chat (click to remove)' : 'Quick-scope file to active chat'}
          onClick={onToggleScope}
        />
      )}
    </div>
  );
});

const SessionRow = memo(function SessionRow({
  item, active, onSelect, onStartRename, onDelete,
}: { item: CouncilSummary; active: boolean; onSelect: () => void; onStartRename: () => void; onDelete: () => void }) {
  return (
    <div className={`group flex items-center gap-1.5 px-2 py-1.5 rounded-lg transition-colors ${active ? 'bg-desk text-ink font-medium' : 'text-ink-secondary hover:text-ink hover:bg-desk/75'}`}>
      <button
        type="button" onClick={onSelect} title={`${item.title} (double-click to rename)`}
        onDoubleClick={(e) => { e.stopPropagation(); onStartRename(); }}
        className="flex-1 min-w-0 flex items-center gap-2 text-left"
      >
        {item.status === 'active' ? (
          <motion.span
            animate={{ opacity: [1, 0.4, 1] }}
            transition={{ duration: 1.8, repeat: Infinity, ease: 'easeInOut' }}
            className="w-2 h-2 rounded-full bg-signal-active shrink-0"
            title="Research in progress"
          />
        ) : (
          <MessageSquare className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
        )}
        <span className="truncate text-[12.5px]">{item.title}</span>
      </button>
      <span className="font-mono text-[10px] text-ink-faint group-hover:hidden shrink-0">{formatRelativeTime(item.updatedAt)}</span>
      <div className="hidden group-hover:flex items-center gap-0.5 shrink-0">
        <button
          type="button" aria-label={`Rename ${item.title}`}
          onClick={(e) => { e.stopPropagation(); onStartRename(); }}
          className="w-5 h-5 rounded inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-recessed"
        >
          <Pencil className="w-3 h-3" aria-hidden="true" />
        </button>
        <button
          type="button" aria-label={`Delete ${item.title}`}
          onClick={(e) => { e.stopPropagation(); onDelete(); }}
          className="w-5 h-5 rounded inline-flex items-center justify-center text-ink-muted hover:text-signal-error hover:bg-error-tint"
        >
          <Trash2 className="w-3 h-3" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
});

export const LeftNavigationRail = memo(function LeftNavigationRail(props: LeftNavigationRailProps) {
  const {
    collapsed, onToggleCollapsed, mobileOpen, onCloseMobile, activeTabKind, activeCouncilId,
    activeDocId, activeSettingsSection, onOpenHome, onOpenLibrary, onOpenSearch, onOpenSettings,
    onBackToApp, onCreateDeepResearch, onCreateBlankReport, onCreateCollection, onUploadFiles,
    onOpenImportModal, summaries, documents, collections, onSelectSession, onRenameSession,
    onDeleteSession, onOpenDocument, onChatWithFolder, scopedDocIds = [], onToggleScopeDocument,
    onToggleScopeFolder, liveCostUsd, liveBudgetCap, airGapEnabled = false,
    onOpenWhatsNew, hasUnreadWhatsNew = false,
  } = props;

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
  const runAndClose = (fn: () => void) => () => { fn(); onCloseMobile(); };

  useEffect(() => {
    if (!createMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (createMenuRef.current && !createMenuRef.current.contains(e.target as Node)) setCreateMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') setCreateMenuOpen(false); };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [createMenuOpen]);

  const filteredSummaries = useMemo(() => {
    const q = chatQuery.trim().toLowerCase();
    const sorted = [...summaries].sort((a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || ''));
    return q ? sorted.filter((s) => s.title.toLowerCase().includes(q)) : sorted;
  }, [summaries, chatQuery]);

  const sessionsVirtual = useVirtualRows({
    totalCount: filteredSummaries.length,
    estimatedRowHeight: 34,
    overscan: 8,
    defaultViewportHeight: 420,
  });

  const visibleSummaries =
    filteredSummaries.length > 0 && sessionsVirtual.endIndex >= sessionsVirtual.startIndex
      ? filteredSummaries.slice(sessionsVirtual.startIndex, sessionsVirtual.endIndex + 1)
      : [];

  const sortedDocuments = useMemo(
    () =>
      [...documents].sort(
        (a, b) =>
          Date.parse(b.updatedAt || b.createdAt || b.addedAt || '') -
          Date.parse(a.updatedAt || a.createdAt || a.addedAt || ''),
      ),
    [documents],
  );

  const documentsVirtual = useVirtualRows({
    totalCount: sortedDocuments.length,
    estimatedRowHeight: 34,
    overscan: 8,
    defaultViewportHeight: 320,
  });

  const visibleDocuments =
    sortedDocuments.length > 0 && documentsVirtual.endIndex >= documentsVirtual.startIndex
      ? sortedDocuments.slice(documentsVirtual.startIndex, documentsVirtual.endIndex + 1)
      : [];

  const folderDocIdsById = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const d of documents) {
      for (const cid of d.collectionIds ?? []) {
        const list = map.get(cid);
        if (list) list.push(d.id);
        else map.set(cid, [d.id]);
      }
    }
    return map;
  }, [documents]);

  const handleSubmitRename = async (e: FormEvent, id: string) => {
    e.preventDefault();
    const next = renameDraft.trim();
    setRenamingId(null);
    if (next) await onRenameSession(id, next);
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

  const createMenuItems = [
    { key: 'deep', icon: Sparkles, accent: true, label: 'Deep Research Agent', subtitle: 'Multi-agent investigation', onClick: () => { setCreateMenuOpen(false); onCreateDeepResearch(); onCloseMobile(); } },
    { key: 'blank', icon: FilePlus2, label: 'Blank Report', subtitle: 'Open clean manuscript studio', onClick: () => { setCreateMenuOpen(false); onCreateBlankReport(); onCloseMobile(); } },
    { key: 'folder', icon: FolderPlus, label: 'New Folder / Collection', subtitle: 'Organize papers & docs', onClick: () => { setCreateMenuOpen(false); setSegment('files'); setCreatingFolder(true); if (collapsed) onToggleCollapsed(); } },
    { key: 'upload', dividerBefore: true, icon: Upload, label: 'File Upload (PDF, DOCX, CSV)', onClick: () => { setCreateMenuOpen(false); fileInputRef.current?.click(); } },
    { key: 'import', icon: Link2, label: 'Import DOI / Zotero / BibTeX', onClick: () => { setCreateMenuOpen(false); onOpenImportModal(); onCloseMobile(); } },
  ];

  const primaryNavItems = [
    { testId: 'rail-nav-home', label: 'Home', title: 'Home', icon: Home, active: activeTabKind === 'home', onClick: runAndClose(onOpenHome) },
    {
      testId: 'rail-nav-library', label: 'Library', title: 'Library', icon: BookOpen, active: activeTabKind === 'library',
      badge: documents.length > 0 ? <span className="font-mono text-[10.5px] text-ink-muted tabular-nums">{documents.length}</span> : null,
      onClick: runAndClose(onOpenLibrary),
    },
    { testId: 'rail-nav-search', label: 'Search', title: 'Search & Command Palette (⌘K)', icon: Search, active: false, badge: <kbd className="kbd-keycap text-[10px]">⌘K</kbd>, onClick: runAndClose(onOpenSearch) },
  ];

  const footerItems = [
    {
      section: 'usage' as const, testId: 'rail-footer-usage', label: 'Usage & Budget', icon: DollarSign,
      badge: liveCostUsd > 0 || liveBudgetCap != null ? <span className="font-mono text-[10.5px] text-ink-muted tabular-nums">${liveCostUsd.toFixed(2)}</span> : null,
    },
    { section: 'skills' as const, testId: 'rail-footer-skills', label: 'Research Skills', icon: Sparkles },
    { section: 'preferences' as const, testId: 'rail-footer-settings', label: 'Settings', icon: Settings },
  ];

  const railContent = (
    <aside
      data-testid="left-navigation-rail"
      aria-label={isSettingsMode ? 'Settings navigation' : 'Primary workspace navigation'}
      className={`h-full flex flex-col bg-paper border-r border-hairline select-none transition-[width] duration-200 safe-area-top safe-area-bottom ${
        collapsed ? 'w-[56px]' : 'w-[min(86vw,292px)] lg:w-[252px]'
      }`}
    >
      <input
        ref={fileInputRef} type="file" multiple accept={VAULT_ACCEPT_ATTRIBUTE} className="hidden"
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          if (files.length > 0) void onUploadFiles(files);
        }}
      />

      {isSettingsMode ? (
        <div className="flex-1 min-h-0 flex flex-col">
          <div className="h-10 shrink-0 px-2.5 border-b border-hairline flex items-center justify-between gap-1">
            <button
              type="button" onClick={runAndClose(onBackToApp)} data-testid="settings-back-to-app" title="Back to app"
              className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-[12.5px] font-medium text-ink-secondary hover:text-ink hover:bg-desk transition-colors truncate"
            >
              <ArrowLeft className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              {!collapsed && <span className="truncate">Back to app</span>}
            </button>
            <button
              type="button" onClick={onToggleCollapsed} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              className="hidden lg:inline-flex w-7 h-7 rounded-md items-center justify-center text-ink-muted hover:text-ink hover:bg-desk transition-colors shrink-0"
            >
              {collapsed ? <PanelLeftOpen className="w-3.5 h-3.5" aria-hidden="true" /> : <PanelLeftClose className="w-3.5 h-3.5" aria-hidden="true" />}
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-2 py-3 space-y-5">
            {SETTINGS_NAV_GROUPS.map((group) => (
              <div key={group.title} className="space-y-0.5">
                {!collapsed && (
                  <div className="px-2.5 pb-1 text-[10.5px] font-mono uppercase tracking-[0.07em] text-ink-faint">{group.title}</div>
                )}
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const active = activeSettingsSection === item.id;
                  return (
                    <button
                      key={item.id} type="button" onClick={runAndClose(() => onOpenSettings(item.id))}
                      data-testid={`settings-nav-${item.id}`} title={item.label}
                      className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] transition-colors ${collapsed ? 'justify-center' : ''} ${
                        active ? 'bg-desk text-ink font-medium border border-hairline shadow-2xs' : 'text-ink-secondary hover:text-ink hover:bg-desk/70 border border-transparent'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                      {!collapsed && <span className="truncate">{item.label}</span>}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      ) : (
        <>
          <div className="h-10 shrink-0 px-2.5 border-b border-hairline flex items-center justify-between gap-1">
            {!collapsed ? (
              <>
                <button
                  type="button" onClick={runAndClose(onOpenHome)}
                  className="inline-flex items-center rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                >
                  <CouncilLogo />
                </button>
                <button
                  type="button" onClick={onToggleCollapsed} aria-label="Collapse sidebar" title="Collapse sidebar" data-testid="rail-collapse-btn"
                  className="hidden lg:inline-flex w-7 h-7 rounded-md items-center justify-center text-ink-muted hover:text-ink hover:bg-desk transition-colors shrink-0"
                >
                  <PanelLeftClose className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button" onClick={onCloseMobile} aria-label="Close navigation menu" title="Close menu"
                  className="lg:hidden inline-flex w-8 h-8 rounded-lg items-center justify-center text-ink-muted hover:text-ink hover:bg-desk transition-colors shrink-0"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </>
            ) : (
              <button
                type="button" onClick={onToggleCollapsed} aria-label="Expand sidebar" title="Expand sidebar"
                className="w-full h-7 rounded-md inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-desk transition-colors"
              >
                <PanelLeftOpen className="w-4 h-4" aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="px-2 pt-2.5 pb-2 space-y-1 shrink-0">
            <div ref={createMenuRef} className="relative">
              <button
                type="button" onClick={() => setCreateMenuOpen((o) => !o)} data-testid="rail-create-btn"
                aria-expanded={createMenuOpen} aria-haspopup="menu" title="Create new research, report, folder, or import"
                className={`w-full btn-ink h-8.5 rounded-lg inline-flex items-center gap-2 text-[12.5px] font-medium transition-colors ${collapsed ? 'justify-center px-0' : 'px-3 justify-between'}`}
              >
                <span className="inline-flex items-center gap-2">
                  <Plus className="w-4 h-4 shrink-0" aria-hidden="true" />
                  {!collapsed && <span>Create</span>}
                </span>
              </button>

              <AnimatePresence>
                {createMenuOpen && (
                  <motion.div
                    role="menu" initial={{ opacity: 0, y: -4, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -4, scale: 0.98 }} transition={COUNCIL_MOTION.springSnappy}
                    data-testid="rail-create-popover"
                    className={`absolute z-50 mt-1.5 w-60 popover-surface rounded-xl border border-hairline bg-elevated p-1.5 shadow-[var(--shadow-popover)] ${collapsed ? 'left-full top-0 ml-2 mt-0' : 'left-0 right-0'}`}
                  >
                    {createMenuItems.map((item) => {
                      const Icon = item.icon;
                      return (
                        <div key={item.key}>
                          {item.dividerBefore && <div className="my-1.5 border-t border-hairline" />}
                          <button
                            type="button" role="menuitem" onClick={item.onClick}
                            className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[12.5px] text-ink hover:bg-desk transition-colors text-left"
                          >
                            <Icon className={`w-3.5 h-3.5 shrink-0 ${item.accent ? 'text-accent' : 'text-ink-muted'}`} aria-hidden="true" />
                            {item.subtitle ? (
                              <div className="min-w-0">
                                <div className="font-medium leading-tight">{item.label}</div>
                                <div className="text-[11px] text-ink-muted truncate">{item.subtitle}</div>
                              </div>
                            ) : (
                              <span>{item.label}</span>
                            )}
                          </button>
                        </div>
                      );
                    })}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {primaryNavItems.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.testId} type="button" onClick={item.onClick} data-testid={item.testId} title={item.title}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[13px] transition-colors ${collapsed ? 'justify-center' : ''} ${
                    item.active ? 'bg-desk text-ink font-medium' : 'text-ink-secondary hover:text-ink hover:bg-desk/70'
                  }`}
                >
                  <span className="inline-flex items-center gap-2.5 min-w-0">
                    <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                    {!collapsed && <span className="truncate">{item.label}</span>}
                  </span>
                  {!collapsed && item.badge}
                </button>
              );
            })}
          </div>

          {!collapsed ? (
            <div className="flex-1 min-h-0 flex flex-col px-2 pt-2 border-t border-hairline">
              <div role="tablist" aria-label="Sidebar explorer" className="grid grid-cols-2 p-0.5 rounded-lg bg-desk border border-hairline shrink-0">
                {(['files', 'chats'] as const).map((tab) => (
                  <button
                    key={tab} type="button" role="tab" aria-selected={segment === tab}
                    onClick={() => setSegment(tab)} data-testid={`rail-segment-${tab}`}
                    className={`py-1 rounded-md text-[11.5px] font-medium transition-colors capitalize ${
                      segment === tab ? 'bg-paper text-ink shadow-2xs' : 'text-ink-muted hover:text-ink'
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>

              {segment === 'files' ? (
                <div className="flex-1 min-h-0 overflow-y-auto py-2.5 space-y-3">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between px-1.5">
                      <span className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-faint">Folders</span>
                      <button
                        type="button" onClick={() => setCreatingFolder((v) => !v)} data-testid="rail-create-folder-btn"
                        className="inline-flex items-center gap-1 text-[11px] text-ink-muted hover:text-ink transition-colors"
                      >
                        <FolderPlus className="w-3 h-3" aria-hidden="true" />
                        <span>New</span>
                      </button>
                    </div>

                    {creatingFolder && (
                      <form onSubmit={handleSubmitFolder} className="px-1 flex items-center gap-1">
                        <input
                          type="text" value={folderDraft} onChange={(e) => setFolderDraft(e.target.value)} placeholder="Folder name…" autoFocus
                          className="flex-1 min-w-0 h-7 px-2 rounded-md bg-desk border border-hairline text-[12px] text-ink placeholder:text-ink-faint focus:outline-none focus:border-accent"
                        />
                        <button type="submit" disabled={folderBusy || !folderDraft.trim()} aria-label="Save folder" className="w-7 h-7 rounded-md bg-ink text-paper inline-flex items-center justify-center disabled:opacity-40">
                          <Check className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                        <button type="button" onClick={() => { setCreatingFolder(false); setFolderDraft(''); }} aria-label="Cancel folder" className="w-7 h-7 rounded-md hover:bg-desk text-ink-muted inline-flex items-center justify-center">
                          <X className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </form>
                    )}

                    {collections.length === 0 ? (
                      <p className="px-2 py-1 text-[11.5px] text-ink-faint">No folders yet.</p>
                    ) : (
                      collections.map((col) => {
                        const docIds = folderDocIdsById.get(col.id) ?? [];
                        return (
                          <FolderRow
                            key={col.id} col={col} count={docIds.length}
                            allScoped={docIds.length > 0 && docIds.every((id) => scopedSet.has(id))}
                            onSelect={runAndClose(() => onChatWithFolder(col))}
                            onToggleScope={onToggleScopeFolder ? () => onToggleScopeFolder(col) : undefined}
                          />
                        );
                      })
                    )}
                  </div>

                  <div className="space-y-1">
                    <div className="px-1.5 text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-faint">
                      Documents ({documents.length})
                    </div>
                    {sortedDocuments.length === 0 ? (
                      <button
                        type="button" onClick={() => fileInputRef.current?.click()}
                        className="w-full px-2.5 py-2 rounded-lg border border-dashed border-hairline text-[11.5px] text-ink-muted hover:text-ink hover:border-hairline-strong transition-colors text-left"
                      >
                        + Upload PDFs or notes…
                      </button>
                    ) : (
                      <div
                        ref={documentsVirtual.containerRef}
                        onScroll={documentsVirtual.onScroll}
                        className="virtualized-scroller max-h-[360px] overflow-y-auto"
                        data-testid="rail-documents-virtual-list"
                      >
                        {documentsVirtual.topSpacerHeight > 0 && (
                          <div style={{ height: documentsVirtual.topSpacerHeight }} aria-hidden="true" />
                        )}
                        {visibleDocuments.map((doc) => (
                          <div key={doc.id} className="pb-0.5">
                            <DocumentRow
                              doc={doc} active={activeTabKind === 'pdf' && activeDocId === doc.id}
                              isScoped={scopedSet.has(doc.id)} onOpen={runAndClose(() => onOpenDocument(doc))}
                              onToggleScope={onToggleScopeDocument ? () => onToggleScopeDocument(doc) : undefined}
                            />
                          </div>
                        ))}
                        {documentsVirtual.bottomSpacerHeight > 0 && (
                          <div style={{ height: documentsVirtual.bottomSpacerHeight }} aria-hidden="true" />
                        )}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="flex-1 min-h-0 flex flex-col pt-2">
                  <div className="relative mb-2 shrink-0">
                    <Search className="w-3.5 h-3.5 text-ink-faint absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
                    <input
                      type="text" value={chatQuery} onChange={(e) => setChatQuery(e.target.value)} placeholder="Filter chats…"
                      className="w-full h-7.5 pl-8 pr-2.5 rounded-lg bg-desk border border-hairline text-[12px] text-ink placeholder:text-ink-faint focus:outline-none focus:border-accent"
                    />
                  </div>

                  <div
                    ref={sessionsVirtual.containerRef}
                    onScroll={sessionsVirtual.onScroll}
                    className="virtualized-scroller flex-1 min-h-0 overflow-y-auto pb-2"
                  >
                    {filteredSummaries.length === 0 ? (
                      <p className="px-2 py-2 text-[11.5px] text-ink-faint">No matching sessions.</p>
                    ) : (
                      <>
                        {sessionsVirtual.topSpacerHeight > 0 && (
                          <div style={{ height: sessionsVirtual.topSpacerHeight }} aria-hidden="true" />
                        )}
                        {visibleSummaries.map((item) => (
                          <div key={item.id} className="pb-0.5">
                            {renamingId === item.id ? (
                              <form onSubmit={(e) => void handleSubmitRename(e, item.id)} className="px-1 py-0.5 flex items-center gap-1">
                                <input
                                  type="text" value={renameDraft} onChange={(e) => setRenameDraft(e.target.value)}
                                  onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); setRenamingId(null); } }}
                                  autoFocus onBlur={() => setRenamingId(null)}
                                  className="flex-1 min-w-0 h-7 px-2 rounded-md bg-desk border border-accent text-[12px] text-ink focus:outline-none"
                                />
                              </form>
                            ) : (
                              <SessionRow
                                item={item} active={activeTabKind === 'session' && activeCouncilId === item.id}
                                onSelect={runAndClose(() => onSelectSession(item.id))}
                                onStartRename={() => { setRenamingId(item.id); setRenameDraft(item.title); }}
                                onDelete={() => void onDeleteSession(item.id)}
                              />
                            )}
                          </div>
                        ))}
                        {sessionsVirtual.bottomSpacerHeight > 0 && (
                          <div style={{ height: sessionsVirtual.bottomSpacerHeight }} aria-hidden="true" />
                        )}
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="flex-1" />
          )}

          <div className="shrink-0 p-2 border-t border-hairline space-y-0.5">
            {airGapEnabled && (
              <button
                type="button"
                onClick={runAndClose(() => onOpenSettings('privacy'))}
                data-testid="rail-air-gap-badge"
                title="Offline / Air-Gap Mode active — open Privacy & Air-Gap settings"
                className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-warn-border bg-warn-tint text-signal-warn text-[11px] font-mono font-medium mb-1 hover:opacity-90 transition-opacity ${
                  collapsed ? 'justify-center' : ''
                }`}
              >
                <ShieldOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                {!collapsed && <span className="truncate">Offline / Air-Gap</span>}
              </button>
            )}
            {footerItems.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.testId} type="button" onClick={runAndClose(() => onOpenSettings(item.section))}
                  data-testid={item.testId} title={item.label}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[12.5px] text-ink-secondary hover:text-ink hover:bg-desk transition-colors ${collapsed ? 'justify-center' : ''}`}
                >
                  <span className="inline-flex items-center gap-2.5 min-w-0">
                    <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    {!collapsed && <span className="truncate">{item.label}</span>}
                  </span>
                  {!collapsed && item.badge}
                </button>
              );
            })}
            {onOpenWhatsNew && (
              <button
                type="button"
                onClick={runAndClose(onOpenWhatsNew)}
                data-testid="rail-whats-new-btn"
                title={`What's new in Council v${LATEST_RELEASE_VERSION}`}
                aria-label={`What's new in Council version ${LATEST_RELEASE_VERSION}${hasUnreadWhatsNew ? ' (unread updates)' : ''}`}
                className={`w-full flex items-center gap-2 px-2.5 py-1 rounded-lg text-[11px] font-mono tabular-nums text-ink-muted hover:text-ink hover:bg-desk transition-colors ${
                  collapsed ? 'justify-center' : 'justify-between'
                }`}
              >
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  {hasUnreadWhatsNew && (
                    <span
                      className="w-1.5 h-1.5 rounded-full bg-accent shrink-0"
                      aria-hidden="true"
                    />
                  )}
                  <span className="truncate">{collapsed ? 'New' : `v${LATEST_RELEASE_VERSION}`}</span>
                </span>
                {!collapsed && <span className="font-sans text-[11px]">What&apos;s New</span>}
              </button>
            )}
          </div>
        </>
      )}
    </aside>
  );

  return (
    <>
      <div className="print:hidden hidden lg:flex h-full shrink-0">{railContent}</div>
      <AnimatePresence>
        {mobileOpen && (
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.16 }}
            onClick={onCloseMobile}
            className="print:hidden lg:hidden fixed inset-0 z-50 bg-[var(--c-backdrop)] flex"
          >
            <motion.div
              initial={{ x: -260 }} animate={{ x: 0 }} exit={{ x: -260 }} transition={COUNCIL_MOTION.springSnappy}
              onClick={(e) => e.stopPropagation()} className="h-full"
            >
              {railContent}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
});
