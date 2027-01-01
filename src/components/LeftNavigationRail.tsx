import { memo, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  FilePlus2,
  FileText,
  Folder,
  FolderPlus,
  Home,
  Moon,
  PanelLeftClose,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Search,
  Sun,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  BooksMethodIcon,
  BrainResearchIcon,
  BridgeIcon,
  GearRefinedIcon,
  MessageAiIcon,
  ReceiptLedgerIcon,
} from './icons';
import { NestedSubagentTree } from './layout/AppSidebarLayout';
import type { SubagentTreeNode } from '../stores/orchestrationTypes';
import type { CouncilSummary } from '../council/types';
import type { LibraryCollection, LibraryDocument } from '../council/client';
import { VAULT_ACCEPT_ATTRIBUTE } from '../council/ragCore';
import { COUNCIL_MOTION } from '../design/motion';
import { isAgentLiveStatus } from '../design/agentSidebarHelpers';
import { COUNCIL_THEMES, type CouncilTheme } from '../design/theme';
import { applyOptimisticUpdate } from '../design/statusAndOptimisticHelpers';
import { cn, formatUsd } from '../lib/utils';
import { CouncilLogo } from './CouncilLogo';
import { ProjectChapterSwitcher } from './studio/ProjectChapterSwitcher';
import { useVirtualRows } from './matrix/useVirtualRows';
import type { SettingsSectionId, WorkspaceTabKind } from './WorkspaceTabBar';
import {
  Button,
  EmptyState,
  Input,
  Kbd,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  SegmentedControl,
  Spinner,
  Tooltip,
} from './ui';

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
  onOpenImportManuscript?: () => void;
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
  subagentTree?: ReadonlyArray<SubagentTreeNode>;
  activeSubagentThreadId?: string | null;
  onSelectSubagent?: (node: SubagentTreeNode) => void;
  onOpenFullAgentsView?: () => void;
  theme?: CouncilTheme;
  onChangeTheme?: (theme: CouncilTheme) => void;
}

const PINNED_SESSIONS_KEY = 'council:pinned-sessions:v1';

function loadPinnedSessionIds(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(PINNED_SESSIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function savePinnedSessionIds(ids: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PINNED_SESSIONS_KEY, JSON.stringify(ids));
  } catch {
    // ignore storage failures
  }
}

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
  testId,
  scoped,
  ariaLabel,
  title,
  onClick,
}: {
  testId: string;
  scoped: boolean;
  ariaLabel: string;
  title: string;
  onClick: () => void;
}) {
  return (
    <Button
      variant="ghost"
      size="icon-tiny"
      data-testid={testId}
      aria-label={ariaLabel}
      title={title}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className={cn(
        'shrink-0 transition-opacity',
        scoped
          ? 'text-accent bg-accent-tint opacity-100'
          : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 text-muted-foreground hover:text-foreground',
      )}
    >
      {scoped ? <Check className="size-3" aria-hidden="true" /> : <Plus className="size-3" aria-hidden="true" />}
    </Button>
  );
});

const FolderRow = memo(function FolderRow({
  col,
  count,
  allScoped,
  onSelect,
  onToggleScope,
}: {
  col: LibraryCollection;
  count: number;
  allScoped: boolean;
  onSelect: () => void;
  onToggleScope?: () => void;
}) {
  return (
    <div className="group flex items-center justify-between gap-1 h-7 px-2 rounded-md hover:bg-sidebar-row-active/65 transition-colors">
      <button
        type="button"
        onClick={onSelect}
        title={`Scope "${col.name}" (${count} docs) to chat`}
        className="flex-1 min-w-0 flex items-center gap-2 text-left text-xs text-ink-secondary group-hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent rounded"
      >
        <Folder className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
        <span className="truncate">{col.name}</span>
      </button>
      {onToggleScope && count > 0 && (
        <QuickScopeButton
          testId={`rail-quick-scope-folder-${col.id}`}
          scoped={allScoped}
          ariaLabel={allScoped ? `Remove folder ${col.name} from chat scope` : `Scope folder ${col.name} to active chat`}
          title={allScoped ? 'Scoped to chat (click to remove)' : 'Quick-scope folder to active chat'}
          onClick={onToggleScope}
        />
      )}
      <span className="font-mono text-[10px] text-muted-foreground tabular-nums shrink-0">{count}</span>
    </div>
  );
});

const DocumentRow = memo(function DocumentRow({
  doc,
  active,
  isScoped,
  onOpen,
  onToggleScope,
}: {
  doc: LibraryDocument;
  active: boolean;
  isScoped: boolean;
  onOpen: () => void;
  onToggleScope?: () => void;
}) {
  const label = doc.title || doc.filename;
  return (
    <div
      className={cn(
        'group flex items-center gap-1 h-7 px-2 rounded-md transition-colors',
        active
          ? 'bg-sidebar-row-active text-foreground font-medium light:ring-1 light:ring-inset light:ring-sidebar-border/70'
          : 'text-ink-secondary hover:text-foreground hover:bg-sidebar-row-active/65',
      )}
    >
      <button
        type="button"
        onClick={onOpen}
        title={label}
        className="flex-1 min-w-0 flex items-center gap-2 text-xs text-left rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
      >
        <FileText className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
        <span className="truncate flex-1">{label}</span>
      </button>
      {onToggleScope && (
        <QuickScopeButton
          testId={`rail-quick-scope-doc-${doc.id}`}
          scoped={isScoped}
          ariaLabel={isScoped ? `Remove ${label} from chat scope` : `Scope ${label} to active chat`}
          title={isScoped ? 'Scoped to chat (click to remove)' : 'Quick-scope file to active chat'}
          onClick={onToggleScope}
        />
      )}
    </div>
  );
});

function isSessionActivelyRunning(item: CouncilSummary): boolean {
  return (
    item.orchestrationStage === 'planning' ||
    item.orchestrationStage === 'researching' ||
    item.orchestrationStage === 'synthesizing' ||
    item.orchestrationStage === 'auditing'
  );
}

const SessionRow = memo(function SessionRow({
  item,
  active,
  pinned,
  onSelect,
  onTogglePin,
  onStartRename,
  onDelete,
}: {
  item: CouncilSummary;
  active: boolean;
  pinned: boolean;
  onSelect: () => void;
  onTogglePin: () => void;
  onStartRename: () => void;
  onDelete: () => void;
}) {
  const running = isSessionActivelyRunning(item);
  return (
    <div
      className={cn(
        'group relative flex items-center gap-1.5 h-7.5 px-2 rounded-md transition-colors',
        active
          ? 'bg-sidebar-row-active text-foreground font-medium'
          : 'text-ink-secondary hover:text-foreground hover:bg-hover',
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-current={active ? 'page' : undefined}
        title={`${item.title} (double-click to rename)`}
        onDoubleClick={(e) => {
          e.stopPropagation();
          onStartRename();
        }}
        className="flex-1 min-w-0 flex items-center gap-2 text-left rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
      >
        {running ? (
          <Spinner size="xs" className="text-accent shrink-0" aria-label="Research in progress" />
        ) : pinned ? (
          <Pin className="size-3 text-muted-foreground shrink-0" aria-hidden="true" />
        ) : (
          <MessageAiIcon className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
        )}
        <span className="truncate text-xs">{item.title}</span>
      </button>

      {/* Relative timestamp fades smoothly out on hover/focus-within */}
      <span className="font-mono text-[10px] text-muted-foreground tabular-nums shrink-0 transition-opacity group-hover:opacity-0 group-focus-within:opacity-0">
        {formatRelativeTime(item.updatedAt)}
      </span>

      {/* Keyboard-accessible hover/focus-within row actions */}
      <div className="pointer-events-none group-hover:pointer-events-auto group-focus-within:pointer-events-auto opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity absolute right-1 inset-y-0 flex items-center gap-0.5 pl-4 bg-gradient-to-l from-sidebar via-sidebar/95 to-transparent">
        <Button
          variant="ghost"
          size="icon-tiny"
          aria-label={pinned ? `Unpin ${item.title}` : `Pin ${item.title}`}
          title={pinned ? 'Unpin session' : 'Pin session'}
          onClick={(e) => {
            e.stopPropagation();
            onTogglePin();
          }}
        >
          {pinned ? <PinOff className="size-3" aria-hidden="true" /> : <Pin className="size-3" aria-hidden="true" />}
        </Button>
        <Button
          variant="ghost"
          size="icon-tiny"
          aria-label={`Rename ${item.title}`}
          title="Rename session"
          onClick={(e) => {
            e.stopPropagation();
            onStartRename();
          }}
        >
          <Pencil className="size-3" aria-hidden="true" />
        </Button>
        <Button
          variant="ghost"
          size="icon-tiny"
          aria-label={`Delete ${item.title}`}
          title="Delete session"
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
          className="hover:text-destructive hover:bg-error-tint"
        >
          <Trash2 className="size-3" aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
});

type ShelfId = 'pinned' | 'running' | 'active' | 'archived';

interface PendingDeleteState {
  id: string;
  title: string;
  timerId: number;
}

export const LeftNavigationRail = memo(function LeftNavigationRail(props: LeftNavigationRailProps) {
  const {
    collapsed,
    onToggleCollapsed,
    mobileOpen,
    onCloseMobile,
    activeTabKind,
    activeCouncilId,
    activeDocId,
    onOpenHome,
    onOpenLibrary,
    onOpenSearch,
    onOpenSettings,
    onCreateDeepResearch,
    onCreateBlankReport,
    onOpenImportManuscript,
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
    subagentTree = [],
    activeSubagentThreadId = null,
    onSelectSubagent,
    onOpenFullAgentsView,
    theme = 'light',
    onChangeTheme,
  } = props;

  const scopedSet = useMemo(() => new Set(scopedDocIds), [scopedDocIds]);
  const [segment, setSegment] = useState<'chats' | 'files' | 'agents'>('chats');
  const activeLeafAgentCount = useMemo(() => {
    let count = 0;
    const walk = (list: ReadonlyArray<SubagentTreeNode>) => {
      for (const n of list) {
        if (isAgentLiveStatus(n.status)) {
          count += 1;
        }
        walk(n.children);
      }
    };
    walk(subagentTree);
    return count;
  }, [subagentTree]);
  const hasAgents = subagentTree.length > 0;
  useEffect(() => {
    if (!hasAgents && segment === 'agents') {
      setSegment('chats');
    }
  }, [hasAgents, segment]);
  const [chatQuery, setChatQuery] = useState('');
  const chatFilterInputRef = useRef<HTMLInputElement>(null);
  const [peekOpen, setPeekOpen] = useState(false);
  const peekLeaveTimerRef = useRef<number | null>(null);
  const [selectedSessionIds, setSelectedSessionIds] = useState<string[]>([]);
  const lastClickedSessionIdxRef = useRef<number | null>(null);
  const [hoveredSession, setHoveredSession] = useState<{
    summary: CouncilSummary;
    x: number;
    y: number;
  } | null>(null);
  const sessionHoverTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (chatFilterInputRef.current) {
        e.preventDefault();
        chatFilterInputRef.current.focus();
        chatFilterInputRef.current.select();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    return () => {
      if (peekLeaveTimerRef.current !== null) window.clearTimeout(peekLeaveTimerRef.current);
      if (sessionHoverTimerRef.current !== null) window.clearTimeout(sessionHoverTimerRef.current);
    };
  }, []);
  const [pinnedIds, setPinnedIds] = useState<string[]>(() => loadPinnedSessionIds());
  const [collapsedShelves, setCollapsedShelves] = useState<Record<ShelfId, boolean>>({
    pinned: false,
    running: false,
    active: false,
    archived: true,
  });

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [optimisticTitles, setOptimisticTitles] = useState<Record<string, string>>({});
  const renameCanceledRef = useRef(false);

  const [creatingFolder, setCreatingFolder] = useState(false);
  const [folderDraft, setFolderDraft] = useState('');
  const [folderBusy, setFolderBusy] = useState(false);

  const [pendingDelete, setPendingDelete] = useState<PendingDeleteState | null>(null);
  const pendingDeleteRef = useRef<PendingDeleteState | null>(null);
  pendingDeleteRef.current = pendingDelete;

  const fileInputRef = useRef<HTMLInputElement>(null);
  const runAndClose = (fn: () => void) => () => {
    fn();
    onCloseMobile();
  };

  const togglePin = useCallback((id: string) => {
    setPinnedIds((prev) => {
      const next = prev.includes(id) ? prev.filter((item) => item !== id) : [id, ...prev];
      savePinnedSessionIds(next);
      return next;
    });
  }, []);

  const toggleShelf = useCallback((shelf: ShelfId) => {
    setCollapsedShelves((prev) => ({ ...prev, [shelf]: !prev[shelf] }));
  }, []);

  // 5-second undoable delete with Cmd/Ctrl+Z intercept
  const scheduleDeleteSession = useCallback(
    (item: CouncilSummary) => {
      if (pendingDeleteRef.current) {
        window.clearTimeout(pendingDeleteRef.current.timerId);
        void onDeleteSession(pendingDeleteRef.current.id);
      }
      const timerId = window.setTimeout(() => {
        setPendingDelete(null);
        void onDeleteSession(item.id);
      }, 5000);
      setPendingDelete({ id: item.id, title: item.title, timerId });
    },
    [onDeleteSession],
  );

  const undoPendingDelete = useCallback(() => {
    if (!pendingDeleteRef.current) return;
    window.clearTimeout(pendingDeleteRef.current.timerId);
    setPendingDelete(null);
  }, []);

  useEffect(() => {
    if (!pendingDelete) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        const target = e.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.isContentEditable)
        ) {
          return;
        }
        e.preventDefault();
        undoPendingDelete();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingDelete, undoPendingDelete]);

  useEffect(() => {
    return () => {
      if (pendingDeleteRef.current) {
        window.clearTimeout(pendingDeleteRef.current.timerId);
      }
    };
  }, []);

  const pinnedSet = useMemo(() => new Set(pinnedIds), [pinnedIds]);

  const { shelves, totalVisibleSessions } = useMemo(() => {
    const q = chatQuery.trim().toLowerCase();
    const visible = summaries
      .filter((s) => s.id !== pendingDelete?.id)
      .map((s) => (optimisticTitles[s.id] ? { ...s, title: optimisticTitles[s.id]! } : s))
      .filter((s) => (!q ? true : s.title.toLowerCase().includes(q)))
      .sort((a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || ''));

    const pinned: CouncilSummary[] = [];
    const running: CouncilSummary[] = [];
    const active: CouncilSummary[] = [];
    const archived: CouncilSummary[] = [];

    for (const s of visible) {
      if (pinnedSet.has(s.id)) {
        pinned.push(s);
      } else if (isSessionActivelyRunning(s)) {
        running.push(s);
      } else if ((s.status as string) === 'archived') {
        archived.push(s);
      } else {
        active.push(s);
      }
    }

    const list: Array<{ id: ShelfId; label: string; items: CouncilSummary[] }> = [];
    if (pinned.length > 0) list.push({ id: 'pinned', label: 'Pinned', items: pinned });
    if (running.length > 0) list.push({ id: 'running', label: 'Running', items: running });
    list.push({ id: 'active', label: 'Sessions', items: active });
    if (archived.length > 0) list.push({ id: 'archived', label: 'Archived', items: archived });

    return { shelves: list, totalVisibleSessions: visible.length };
  }, [summaries, chatQuery, pinnedSet, pendingDelete?.id, optimisticTitles]);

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
    estimatedRowHeight: 30,
    overscan: 10,
    defaultViewportHeight: 360,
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

  const commitRename = useCallback(
    async (id: string, originalTitle: string) => {
      if (renameCanceledRef.current) {
        renameCanceledRef.current = false;
        setRenamingId(null);
        return;
      }
      const next = renameDraft.trim();
      setRenamingId(null);
      if (next && next !== originalTitle) {
        await applyOptimisticUpdate({
          captureSnapshot: () => optimisticTitles,
          applyOptimistic: () => setOptimisticTitles((prev) => ({ ...prev, [id]: next })),
          rollback: (snapshot) => setOptimisticTitles(snapshot),
          commit: () => onRenameSession(id, next),
          onSuccess: () => {
            setOptimisticTitles((prev) => {
              if (!(id in prev)) return prev;
              const copy = { ...prev };
              delete copy[id];
              return copy;
            });
          },
        });
      }
    },
    [renameDraft, onRenameSession, optimisticTitles],
  );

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

  const footerItems = [
    {
      section: 'usage' as const,
      testId: 'rail-footer-usage',
      label: 'Usage & Budget',
      icon: ReceiptLedgerIcon,
      badge:
        liveCostUsd > 0 || liveBudgetCap != null ? (
          <span className="font-mono text-[10.5px] text-muted-foreground tabular-nums">
            {formatUsd(liveCostUsd)}
          </span>
        ) : null,
    },
    {
      section: 'skills' as const,
      testId: 'rail-footer-skills',
      label: 'Research Skills',
      icon: BooksMethodIcon,
      badge: null,
    },
    {
      section: 'preferences' as const,
      testId: 'rail-footer-settings',
      label: 'Settings',
      icon: GearRefinedIcon,
      badge: null,
    },
  ];

  const railContent = (
    <aside
      data-testid="left-navigation-rail"
      aria-label="Primary workspace navigation"
      className="h-full w-full flex flex-col bg-sidebar select-none safe-area-top safe-area-bottom overflow-hidden"
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={VAULT_ACCEPT_ATTRIBUTE}
        className="hidden"
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          if (files.length > 0) void onUploadFiles(files);
        }}
      />

      {/* Top 46px header aligned cleanly with WorkspaceTabBar */}
      <div className="h-[46px] shrink-0 px-3 border-b border-sidebar-border flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={runAndClose(onOpenHome)}
          className="inline-flex items-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
        >
          <CouncilLogo />
        </button>
        <Tooltip content="Collapse sidebar">
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onToggleCollapsed}
            aria-label="Collapse sidebar"
            data-testid="rail-collapse-btn"
            className="hidden lg:inline-flex text-muted-foreground hover:text-foreground shrink-0"
          >
            <PanelLeftClose className="size-3.5" aria-hidden="true" />
          </Button>
        </Tooltip>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onCloseMobile}
          aria-label="Close navigation menu"
          className="lg:hidden text-muted-foreground hover:text-foreground shrink-0"
        >
          <X className="size-4" aria-hidden="true" />
        </Button>
      </div>

      {/* Single h-8 Search + New Session row */}
      <div className="px-2.5 pt-2.5 pb-1.5 flex items-center gap-1.5 shrink-0">
        <Button
          variant="outline"
          size="sm"
          onClick={runAndClose(onOpenSearch)}
          data-testid="rail-nav-search"
          className="flex-1 justify-between h-8 px-2.5 text-muted-foreground hover:text-foreground bg-surface/75 font-normal"
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            <Search className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate text-xs">Search…</span>
          </span>
          <Kbd className="text-[10px]">⌘K</Kbd>
        </Button>

        <Menu>
          <MenuTrigger
            render={
              <Button
                variant="outline"
                size="icon-sm"
                data-testid="rail-create-btn"
                aria-label="Create new research, report, folder, or import"
                title="New research, report, folder, or import"
                className="h-8 w-8 shrink-0"
              >
                <Plus className="size-4" aria-hidden="true" />
              </Button>
            }
          />
          <MenuPopup align="end" sideOffset={6} data-testid="rail-create-popover" className="w-56">
            <MenuItem
              onClick={() => {
                onCreateDeepResearch();
                onCloseMobile();
              }}
            >
              <BrainResearchIcon className="size-3.5 text-accent shrink-0" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <div className="font-medium leading-tight">New Research Session</div>
                <div className="text-[11px] text-muted-foreground truncate">Multi-agent investigation</div>
              </div>
            </MenuItem>
            <MenuItem
              onClick={() => {
                onCreateBlankReport();
                onCloseMobile();
              }}
            >
              <FilePlus2 className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <div className="font-medium leading-tight">New Document</div>
                <div className="text-[11px] text-muted-foreground truncate">Full-width draft + templates</div>
              </div>
            </MenuItem>
            {onOpenImportManuscript && (
              <MenuItem
                onClick={() => {
                  onOpenImportManuscript();
                  onCloseMobile();
                }}
              >
                <Upload className="size-3.5 text-accent shrink-0" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <div className="font-medium leading-tight">Import Manuscript</div>
                  <div className="text-[11px] text-muted-foreground truncate">Open .docx, .md, or .tex</div>
                </div>
              </MenuItem>
            )}
            <MenuItem
              onClick={() => {
                setSegment('files');
                setCreatingFolder(true);
              }}
            >
              <FolderPlus className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
              <span>New Folder</span>
            </MenuItem>
            <MenuSeparator />
            <MenuItem onClick={() => fileInputRef.current?.click()}>
              <Upload className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
              <span>Upload Files (PDF, DOCX)</span>
            </MenuItem>
            <MenuItem
              onClick={() => {
                onOpenImportModal();
                onCloseMobile();
              }}
            >
              <BridgeIcon className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
              <span>Import DOI / Zotero / BibTeX</span>
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>

      {/* Primary Workspace Nav */}
      <nav aria-label="Workspace sections" className="px-2.5 pb-2 space-y-0.5 shrink-0">
        <button
          type="button"
          onClick={runAndClose(onOpenHome)}
          aria-current={activeTabKind === 'home' ? 'page' : undefined}
          data-testid="rail-nav-home"
          className={cn(
            'w-full h-7.5 flex items-center justify-between gap-2 px-2 rounded-md text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
            activeTabKind === 'home'
              ? 'bg-sidebar-row-active text-foreground font-medium'
              : 'text-ink-secondary hover:text-foreground hover:bg-hover',
          )}
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            <Home className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">Home</span>
          </span>
        </button>

        <button
          type="button"
          onClick={runAndClose(onOpenLibrary)}
          aria-current={activeTabKind === 'library' ? 'page' : undefined}
          data-testid="rail-nav-library"
          className={cn(
            'w-full h-7.5 flex items-center justify-between gap-2 px-2 rounded-md text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
            activeTabKind === 'library'
              ? 'bg-sidebar-row-active text-foreground font-medium'
              : 'text-ink-secondary hover:text-foreground hover:bg-hover',
          )}
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            <BooksMethodIcon className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">Library</span>
          </span>
          {documents.length > 0 && (
            <span className="font-mono text-[10.5px] text-muted-foreground tabular-nums">
              {documents.length}
            </span>
          )}
        </button>
      </nav>

      {/* Multi-chapter Project / Chapters Switcher */}
      <ProjectChapterSwitcher
        variant="rail"
        activeSessionId={activeCouncilId}
        activeSessionTitle={summaries.find((s) => s.id === activeCouncilId)?.title}
        onSelectSession={(councilId) => {
          onSelectSession(councilId);
          onCloseMobile();
        }}
      />

      {/* Sessions / Files Flat Editorial Underline Switcher & Scrollable Explorer */}
      <div className="flex-1 min-h-0 flex flex-col px-2.5 pt-1.5 border-t border-sidebar-border overflow-hidden">
        <div
          role="tablist"
          aria-label="Sidebar explorer"
          className={cn(
            'grid border-b border-sidebar-border shrink-0',
            hasAgents ? 'grid-cols-3' : 'grid-cols-2',
          )}
        >
          {((hasAgents ? ['chats', 'files', 'agents'] : ['chats', 'files']) as ReadonlyArray<'chats' | 'files' | 'agents'>).map((tab) => {
            const active = segment === tab;
            return (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSegment(tab)}
                data-testid={`rail-segment-${tab}`}
                className={cn(
                  'relative h-7 text-[11.5px] font-medium transition-colors inline-flex items-center justify-center gap-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
                  active
                    ? 'text-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <span className="inline-flex items-center gap-1">
                  <span>{tab === 'chats' ? 'Sessions' : tab === 'files' ? 'Files' : 'Agents'}</span>
                  {tab === 'agents' && activeLeafAgentCount > 0 && (
                    <span
                      data-testid="rail-agents-live-count"
                      className="font-mono text-[10px] text-signal-active tabular-nums"
                    >
                      {activeLeafAgentCount}
                    </span>
                  )}
                </span>
                {active && (
                  <motion.span
                    layoutId="rail-explorer-segment-underline"
                    transition={COUNCIL_MOTION.springSnappy}
                    aria-hidden="true"
                    className="absolute inset-x-2 bottom-0 h-[1.5px] rounded-full bg-foreground"
                  />
                )}
              </button>
            );
          })}
        </div>

        {segment === 'agents' ? (
          <div className="flex-1 min-h-0 flex flex-col pt-2.5 overflow-hidden">
            <NestedSubagentTree
              nodes={subagentTree}
              activeThreadId={activeSubagentThreadId}
              onSelectNode={(node) => {
                onSelectSubagent?.(node);
                onCloseMobile();
              }}
              onOpenFullAgentsView={
                onOpenFullAgentsView
                  ? () => {
                      onOpenFullAgentsView();
                      onCloseMobile();
                    }
                  : undefined
              }
              className="flex-1 min-h-0"
            />
          </div>
        ) : segment === 'chats' ? (
          <div className="flex-1 min-h-0 flex flex-col pt-2 overflow-hidden">
            {summaries.length > 6 && (
              <div className="relative mb-2 shrink-0">
                <Search
                  className="size-3 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <Input
                  ref={chatFilterInputRef}
                  size="sm"
                  value={chatQuery}
                  onChange={(e) => setChatQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      if (chatQuery.trim()) {
                        setChatQuery('');
                      } else {
                        e.currentTarget.blur();
                      }
                    }
                  }}
                  placeholder="Filter sessions… (/)"
                  aria-label="Filter sessions"
                  className="pl-7 h-7 text-xs bg-surface/80"
                />
              </div>
            )}

            <div className="flex-1 min-h-0 overflow-y-auto pb-2 space-y-1">
              {totalVisibleSessions === 0 ? (
                <EmptyState
                  compact
                  data-testid="rail-sessions-empty"
                  title={chatQuery.trim() ? 'No matching sessions' : 'No research sessions yet'}
                  description={
                    chatQuery.trim()
                      ? `Nothing matched “${chatQuery.trim()}”.`
                      : 'Launch a multi-agent investigation or start a clean manuscript.'
                  }
                  action={
                    chatQuery.trim() ? (
                      <Button variant="outline" size="xs" onClick={() => setChatQuery('')}>
                        Clear filter
                      </Button>
                    ) : (
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => {
                          onCreateDeepResearch();
                          onCloseMobile();
                        }}
                      >
                        <Plus className="size-3" aria-hidden="true" />
                        <span>New research</span>
                      </Button>
                    )
                  }
                />
              ) : (
                shelves.map((shelf) => {
                  const isCollapsed = collapsedShelves[shelf.id];
                  return (
                    <div key={shelf.id} className="space-y-0.5">
                      <button
                        type="button"
                        onClick={() => toggleShelf(shelf.id)}
                        aria-expanded={!isCollapsed}
                        data-testid={`rail-shelf-${shelf.id}`}
                        className="w-full h-8 px-1.5 flex items-center justify-between gap-1.5 rounded-md text-[11px] font-medium text-muted-foreground hover:text-foreground hover:bg-sidebar-row-active/45 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
                      >
                        <span className="inline-flex items-center gap-1 min-w-0">
                          {isCollapsed ? (
                            <ChevronRight className="size-3 shrink-0" aria-hidden="true" />
                          ) : (
                            <ChevronDown className="size-3 shrink-0" aria-hidden="true" />
                          )}
                          <span className="truncate">{shelf.label}</span>
                        </span>
                        <span className="font-mono text-[10px] tabular-nums text-muted-foreground/80">
                          {shelf.items.length}
                        </span>
                      </button>

                      {!isCollapsed && (
                        <div className="space-y-0.5">
                          {shelf.items.length === 0 ? (
                            <p className="px-2.5 py-1 text-[11px] text-muted-foreground">
                              No {shelf.label.toLowerCase()} sessions.
                            </p>
                          ) : (
                            shelf.items.map((item) => (
                              <div key={item.id}>
                                {renamingId === item.id ? (
                                  <form
                                    onSubmit={(e) => {
                                      e.preventDefault();
                                      void commitRename(item.id, item.title);
                                    }}
                                    className="px-1 py-0.5"
                                  >
                                    <Input
                                      size="sm"
                                      value={renameDraft}
                                      onChange={(e) => setRenameDraft(e.target.value)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Escape') {
                                          e.preventDefault();
                                          renameCanceledRef.current = true;
                                          setRenamingId(null);
                                        }
                                      }}
                                      autoFocus
                                      onBlur={() => void commitRename(item.id, item.title)}
                                      aria-label={`Rename ${item.title}`}
                                      className="h-7 text-xs bg-surface border-accent"
                                    />
                                  </form>
                                ) : (
                                  <SessionRow
                                    item={item}
                                    active={activeTabKind === 'session' && activeCouncilId === item.id}
                                    pinned={pinnedSet.has(item.id)}
                                    onSelect={runAndClose(() => onSelectSession(item.id))}
                                    onTogglePin={() => togglePin(item.id)}
                                    onStartRename={() => {
                                      renameCanceledRef.current = false;
                                      setRenamingId(item.id);
                                      setRenameDraft(item.title);
                                    }}
                                    onDelete={() => scheduleDeleteSession(item)}
                                  />
                                )}
                              </div>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        ) : (
          /* Files explorer — flat flex column with single virtualized scroll area (no nested scroll trap) */
          <div className="flex-1 min-h-0 flex flex-col pt-2 overflow-hidden">
            <div className="shrink-0 space-y-1 pb-2 border-b border-sidebar-border/70">
              <div className="flex items-center justify-between h-6 px-1.5">
                <span className="text-[11px] font-medium text-muted-foreground">
                  Folders <span className="font-mono tabular-nums text-[10px]">({collections.length})</span>
                </span>
                <Button
                  variant="ghost"
                  size="micro"
                  onClick={() => setCreatingFolder((v) => !v)}
                  data-testid="rail-create-folder-btn"
                  className="text-muted-foreground hover:text-foreground px-1.5"
                >
                  <FolderPlus className="size-3" aria-hidden="true" />
                  <span>New</span>
                </Button>
              </div>

              {creatingFolder && (
                <form onSubmit={handleSubmitFolder} className="px-1 flex items-center gap-1">
                  <Input
                    size="sm"
                    value={folderDraft}
                    onChange={(e) => setFolderDraft(e.target.value)}
                    placeholder="Folder name…"
                    autoFocus
                    className="flex-1 min-w-0 h-7 text-xs bg-surface"
                  />
                  <Button
                    type="submit"
                    variant="primary"
                    size="icon-xs"
                    disabled={folderBusy || !folderDraft.trim()}
                    aria-label="Save folder"
                  >
                    <Check className="size-3" aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    onClick={() => {
                      setCreatingFolder(false);
                      setFolderDraft('');
                    }}
                    aria-label="Cancel folder"
                  >
                    <X className="size-3" aria-hidden="true" />
                  </Button>
                </form>
              )}

              {collections.length === 0 ? (
                <p className="px-2 py-0.5 text-[11px] text-muted-foreground">No folders yet.</p>
              ) : (
                <div className="max-h-32 overflow-y-auto space-y-0.5">
                  {collections.map((col) => {
                    const docIds = folderDocIdsById.get(col.id) ?? [];
                    return (
                      <FolderRow
                        key={col.id}
                        col={col}
                        count={docIds.length}
                        allScoped={docIds.length > 0 && docIds.every((id) => scopedSet.has(id))}
                        onSelect={runAndClose(() => onChatWithFolder(col))}
                        onToggleScope={onToggleScopeFolder ? () => onToggleScopeFolder(col) : undefined}
                      />
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flex-1 min-h-0 flex flex-col pt-2 overflow-hidden">
              <div className="flex items-center justify-between h-6 px-1.5 shrink-0">
                <span className="text-[11px] font-medium text-muted-foreground">
                  Documents{' '}
                  <span className="font-mono tabular-nums text-[10px]">({documents.length})</span>
                </span>
                <Button
                  variant="ghost"
                  size="micro"
                  onClick={() => fileInputRef.current?.click()}
                  className="text-muted-foreground hover:text-foreground px-1.5"
                >
                  <Upload className="size-3" aria-hidden="true" />
                  <span>Upload</span>
                </Button>
              </div>
              {sortedDocuments.length === 0 ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                  className="mt-1 w-full justify-start border-dashed text-muted-foreground font-normal"
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  Upload PDFs or notes…
                </Button>
              ) : (
                <div
                  ref={documentsVirtual.containerRef}
                  onScroll={documentsVirtual.onScroll}
                  className="virtualized-scroller flex-1 min-h-0 overflow-y-auto pt-1 pb-2"
                  data-testid="rail-documents-virtual-list"
                >
                  {documentsVirtual.topSpacerHeight > 0 && (
                    <div style={{ height: documentsVirtual.topSpacerHeight }} aria-hidden="true" />
                  )}
                  {visibleDocuments.map((doc) => (
                    <div key={doc.id} className="pb-0.5">
                      <DocumentRow
                        doc={doc}
                        active={activeTabKind === 'pdf' && activeDocId === doc.id}
                        isScoped={scopedSet.has(doc.id)}
                        onOpen={runAndClose(() => onOpenDocument(doc))}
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
        )}
      </div>

      {/* 5-second Undoable Session Delete Notice */}
      <AnimatePresence>
        {pendingDelete && (
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
            transition={{ duration: 0.14 }}
            data-testid="sidebar-thread-undo-notice"
            role="status"
            aria-live="polite"
            className="mx-2.5 mb-2 px-2.5 py-2 rounded-lg border border-border bg-surface-raised shadow-xs flex items-center justify-between gap-2 text-xs shrink-0"
          >
            <span className="truncate text-foreground">
              Deleted “{pendingDelete.title}”
            </span>
            <Button
              variant="outline"
              size="micro"
              onClick={undoPendingDelete}
              data-testid="sidebar-thread-undo-btn"
              className="shrink-0 gap-1"
            >
              <RotateCcw className="size-2.5" aria-hidden="true" />
              Undo
            </Button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Compact mt-auto Footer: utility rows + Paper Theme Switcher */}
      <div className="mt-auto shrink-0 px-2 pt-2 pb-2.5 border-t border-sidebar-border space-y-1.5">
        <div className="space-y-0.5">
          {footerItems.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.testId}
                type="button"
                onClick={runAndClose(() => onOpenSettings(item.section))}
                data-testid={item.testId}
                title={item.label}
                className="w-full h-7 flex items-center justify-between gap-2 px-2 rounded-md text-xs text-ink-secondary hover:text-foreground hover:bg-sidebar-row-active/65 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
              >
                <span className="inline-flex items-center gap-2 min-w-0">
                  <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.badge}
              </button>
            );
          })}
        </div>

        {onChangeTheme && (
          <div className="pt-1.5 border-t border-sidebar-border/70">
            <SegmentedControl<CouncilTheme>
              value={theme}
              onChange={onChangeTheme}
              ariaLabel="Paper tone"
              layoutId="rail-theme-thumb"
              size="xs"
              data-testid="theme-switcher"
              className="w-full grid grid-cols-3"
              options={COUNCIL_THEMES.map((t) => ({
                value: t.id,
                label: t.label,
                ariaLabel: `${t.label} paper tone (${t.folioName})`,
                tooltip: `${t.label} — ${t.folioName}`,
                testId: `theme-btn-${t.id}`,
                icon:
                  t.id === 'light' ? (
                    <Sun className="size-3" aria-hidden="true" />
                  ) : t.id === 'sepia' ? (
                    <BooksMethodIcon className="size-3" aria-hidden="true" />
                  ) : (
                    <Moon className="size-3" aria-hidden="true" />
                  ),
              }))}
            />
          </div>
        )}
      </div>
    </aside>
  );

  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        onCloseMobile();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen, onCloseMobile]);

  const mobileOverlay = (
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
            initial={{ x: -280 }}
            animate={{ x: 0 }}
            exit={{ x: -280 }}
            transition={COUNCIL_MOTION.springSnappy}
            onClick={(e) => e.stopPropagation()}
            className="h-full w-[min(86vw,292px)] border-r border-sidebar-border shadow-xl"
          >
            {railContent}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  const edgeHoverPeek = collapsed ? (
    <>
      <div
        data-testid="rail-edge-hover-zone"
        onPointerEnter={(e) => {
          if (e.pointerType !== 'mouse') return;
          if (peekLeaveTimerRef.current !== null) {
            window.clearTimeout(peekLeaveTimerRef.current);
            peekLeaveTimerRef.current = null;
          }
          setPeekOpen(true);
        }}
        className="print:hidden hidden lg:block fixed inset-y-0 left-0 w-1.5 z-[64]"
        aria-hidden="true"
      />
      <AnimatePresence>
        {peekOpen && (
          <motion.div
            data-testid="rail-edge-peek-overlay"
            initial={{ x: -272, opacity: 0.92 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: -272, opacity: 0.92 }}
            transition={COUNCIL_MOTION.springSnappy}
            onPointerEnter={() => {
              if (peekLeaveTimerRef.current !== null) {
                window.clearTimeout(peekLeaveTimerRef.current);
                peekLeaveTimerRef.current = null;
              }
            }}
            onPointerLeave={() => {
              peekLeaveTimerRef.current = window.setTimeout(() => setPeekOpen(false), 180);
            }}
            className="print:hidden hidden lg:flex fixed inset-y-0 left-0 z-[72] w-[272px] shadow-2xl border-r border-sidebar-border bg-sidebar"
          >
            {railContent}
          </motion.div>
        )}
      </AnimatePresence>
    </>
  ) : null;

  const sessionHoverCard = (
    <AnimatePresence>
      {hoveredSession && (
        <motion.div
          data-testid="rail-session-hover-preview"
          initial={{ opacity: 0, x: -4, scale: 0.98 }}
          animate={{ opacity: 1, x: 0, scale: 1 }}
          exit={{ opacity: 0, x: -4, scale: 0.98 }}
          transition={{ duration: 0.14 }}
          style={{ left: hoveredSession.x, top: hoveredSession.y }}
          className="pointer-events-none fixed z-[88] w-[256px] rounded-xl popover-surface border border-hairline-strong px-3 py-2 text-left shadow-[var(--shadow-popover)]"
        >
          <div className="text-[12px] font-semibold text-ink leading-snug line-clamp-2">
            {hoveredSession.summary.title}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10.5px] font-mono tabular-nums text-ink-muted">
            <span>{(hoveredSession.summary.wordCount ?? 0).toLocaleString()} words</span>
            <span>
              {hoveredSession.summary.verifiedCitations ?? 0}/{hoveredSession.summary.totalCitations ?? 0} verified
            </span>
            <span className="text-accent capitalize">{hoveredSession.summary.orchestrationStage}</span>
            <span>{formatRelativeTime(hoveredSession.summary.updatedAt)}</span>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  const railBatchBar = selectedSessionIds.length > 0 ? (
    <div
      data-testid="rail-batch-action-bar"
      className="fixed bottom-4 left-4 z-[85] flex items-center gap-2 rounded-xl border border-hairline-strong bg-ink text-paper px-3 py-1.5 text-[11.5px] shadow-[var(--shadow-popover)]"
    >
      <span className="font-mono tabular-nums font-medium">{selectedSessionIds.length} selected</span>
      <button
        type="button"
        onClick={async () => {
          for (const id of selectedSessionIds) {
            await onDeleteSession(id);
          }
          setSelectedSessionIds([]);
        }}
        className="rounded-md bg-paper/12 hover:bg-red-500/80 px-2 py-0.5 text-[11px] font-medium transition-colors"
      >
        Delete
      </button>
      <button
        type="button"
        onClick={() => setSelectedSessionIds([])}
        className="text-paper/75 hover:text-paper text-[11px]"
      >
        Clear
      </button>
    </div>
  ) : null;

  return (
    <>
      <div className="print:hidden hidden lg:flex h-full w-full shrink-0">
        {!collapsed && railContent}
      </div>
      {typeof document !== 'undefined' ? createPortal(edgeHoverPeek, document.body) : edgeHoverPeek}
      {typeof document !== 'undefined' ? createPortal(sessionHoverCard, document.body) : sessionHoverCard}
      {typeof document !== 'undefined' ? createPortal(railBatchBar, document.body) : railBatchBar}
      {typeof document !== 'undefined' ? createPortal(mobileOverlay, document.body) : mobileOverlay}
    </>
  );
});
