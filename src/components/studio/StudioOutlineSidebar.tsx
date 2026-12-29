import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  GripVertical,
  ListTree,
  Search,
  X,
} from 'lucide-react';
import { BooksMethodIcon } from '../icons';
import type { TocNode } from '../../council/reportToc';
import { COUNCIL_MOTION } from '../../design/motion';

interface StudioOutlineSidebarProps {
  visible: boolean;
  isOverlayMode?: boolean;
  tree: TocNode[];
  flatNodes: TocNode[];
  activeHeadingId: string | null;
  readProgress: number;
  wordCount: number;
  readMinutes: number;
  onJumpToNode: (node: TocNode) => void;
  onReorderSection?: (sourceId: string, targetId: string, position: 'before' | 'after') => void;
  onClose: () => void;
}

function collectAncestorIds(flatNodes: TocNode[], activeId: string | null): Set<string> {
  const result = new Set<string>();
  if (!activeId) return result;
  const byId = new Map(flatNodes.map((n) => [n.id, n]));
  let curr = byId.get(activeId);
  while (curr?.parentId) {
    result.add(curr.parentId);
    curr = byId.get(curr.parentId);
  }
  return result;
}

function filterTocTree(nodes: TocNode[], query: string): TocNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return nodes;
  const filtered: TocNode[] = [];
  for (const node of nodes) {
    const matchingChildren = filterTocTree(node.children, q);
    const selfMatches = node.text.toLowerCase().includes(q);
    if (selfMatches || matchingChildren.length > 0) {
      filtered.push({
        ...node,
        children: selfMatches ? node.children : matchingChildren,
      });
    }
  }
  return filtered;
}

function formatCompactWords(words: number): string {
  if (words <= 0) return '';
  if (words >= 1000) return `${(words / 1000).toFixed(1)}k`;
  return `${words}w`;
}

export function StudioOutlineSidebar({
  visible,
  isOverlayMode = false,
  tree,
  flatNodes,
  activeHeadingId,
  readProgress,
  wordCount,
  readMinutes,
  onJumpToNode,
  onReorderSection,
  onClose,
}: StudioOutlineSidebarProps) {
  const [filterQuery, setFilterQuery] = useState('');
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const [dragSourceId, setDragSourceId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; position: 'before' | 'after' } | null>(null);
  const [isDesktopViewport, setIsDesktopViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 768px)').matches
      : true,
  );
  const activeItemRef = useRef<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 768px)');
    const sync = () => setIsDesktopViewport(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const activeAncestors = useMemo(
    () => collectAncestorIds(flatNodes, activeHeadingId),
    [flatNodes, activeHeadingId],
  );

  // Auto-expand ancestor branches when scroll-spy enters a nested subtopic
  useEffect(() => {
    if (activeAncestors.size === 0) return;
    setCollapsedIds((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const id of activeAncestors) {
        if (next.has(id)) {
          next.delete(id);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [activeAncestors]);

  // Keep active TOC entry softly scrolled into view inside the sidebar
  useEffect(() => {
    if (!visible || !activeHeadingId) return;
    activeItemRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [visible, activeHeadingId]);

  const displayedTree = useMemo(() => filterTocTree(tree, filterQuery), [tree, filterQuery]);

  const expandableIds = useMemo(
    () => flatNodes.filter((n) => n.children.length > 0).map((n) => n.id),
    [flatNodes],
  );
  const allCollapsed =
    expandableIds.length > 0 && expandableIds.every((id) => collapsedIds.has(id));

  const toggleCollapseNode = (id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleToggleAllBranches = () => {
    if (allCollapsed) {
      setCollapsedIds(new Set());
    } else {
      setCollapsedIds(new Set(expandableIds));
    }
  };

  const clampedProgress = Math.round(Math.min(100, Math.max(0, readProgress)));

  const canReorder = Boolean(onReorderSection) && filterQuery.trim().length === 0;

  const renderNode = (node: TocNode, depth: number, siblings: TocNode[], siblingIdx: number) => {
    const isActive = activeHeadingId === node.id;
    const isAncestor = activeAncestors.has(node.id);
    const hasChildren = node.children.length > 0;
    const isExpanded = filterQuery.trim().length > 0 || !collapsedIds.has(node.id);
    const wordsLabel = formatCompactWords(node.wordCount);
    const isDraggable = canReorder && !node.isReferences;
    const isDragging = dragSourceId === node.id;
    const isDropBefore = dropTarget?.id === node.id && dropTarget.position === 'before';
    const isDropAfter = dropTarget?.id === node.id && dropTarget.position === 'after';

    const prevSibling = siblingIdx > 0 ? siblings[siblingIdx - 1] : null;
    const nextSibling = siblingIdx < siblings.length - 1 ? siblings[siblingIdx + 1] : null;
    const canMoveUp = isDraggable && Boolean(prevSibling && !prevSibling.isReferences);
    const canMoveDown = isDraggable && Boolean(nextSibling && !nextSibling.isReferences);

    const indentPx = Math.min(depth, 3) * 12;
    const levelTextClass = node.isReferences
      ? 'text-[11.5px] font-medium'
      : node.level === 1
        ? 'text-[12.5px] font-semibold tracking-[-0.01em]'
        : node.level === 2
          ? 'text-[12px] font-medium'
          : node.level === 3
            ? 'text-[11.5px] font-normal'
            : 'text-[11px] font-normal text-ink-muted';

    return (
      <div key={node.id} className="relative">
        {isDropBefore && (
          <div
            aria-hidden="true"
            className="h-[2px] rounded-full bg-accent mx-2 mb-0.5 pointer-events-none"
          />
        )}
        <div
          draggable={isDraggable}
          onDragStart={(e) => {
            if (!isDraggable) return;
            setDragSourceId(node.id);
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', node.id);
          }}
          onDragEnd={() => {
            setDragSourceId(null);
            setDropTarget(null);
          }}
          onDragOver={(e) => {
            if (!isDraggable || !dragSourceId || dragSourceId === node.id) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            const rect = e.currentTarget.getBoundingClientRect();
            const position: 'before' | 'after' =
              e.clientY - rect.top < rect.height / 2 ? 'before' : 'after';
            setDropTarget((prev) =>
              prev && prev.id === node.id && prev.position === position ? prev : { id: node.id, position },
            );
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setDropTarget((prev) => (prev?.id === node.id ? null : prev));
            }
          }}
          onDrop={(e) => {
            if (!isDraggable || !onReorderSection) return;
            e.preventDefault();
            const sourceId = dragSourceId || e.dataTransfer.getData('text/plain');
            const rect = e.currentTarget.getBoundingClientRect();
            const position: 'before' | 'after' =
              e.clientY - rect.top < rect.height / 2 ? 'before' : 'after';
            setDragSourceId(null);
            setDropTarget(null);
            if (sourceId && sourceId !== node.id) {
              onReorderSection(sourceId, node.id, position);
            }
          }}
          className={`group relative flex items-center transition-opacity ${
            isDragging ? 'opacity-45' : ''
          }`}
          style={{ paddingLeft: `${indentPx}px` }}
        >
          {depth > 0 && (
            <span
              aria-hidden="true"
              className="absolute top-0 bottom-0 w-px bg-hairline"
              style={{ left: `${Math.max(4, indentPx - 6)}px` }}
            />
          )}

          {hasChildren ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                toggleCollapseNode(node.id);
              }}
              aria-label={isExpanded ? `Collapse ${node.text}` : `Expand ${node.text}`}
              aria-expanded={isExpanded}
              className="w-5 h-5 -ml-0.5 mr-0.5 shrink-0 inline-flex items-center justify-center rounded text-ink-faint hover:text-ink hover:bg-recessed transition-colors"
            >
              {isExpanded ? (
                <ChevronDown className="w-3 h-3" aria-hidden="true" />
              ) : (
                <ChevronRight className="w-3 h-3" aria-hidden="true" />
              )}
            </button>
          ) : isDraggable ? (
            <span
              title="Drag to reorder section"
              aria-hidden="true"
              className="w-4 h-5 shrink-0 inline-flex items-center justify-center text-ink-faint/50 opacity-0 group-hover:opacity-100 cursor-grab active:cursor-grabbing transition-opacity"
            >
              <GripVertical className="w-3 h-3" />
            </span>
          ) : (
            <span className="w-4 shrink-0" aria-hidden="true" />
          )}

          <button
            ref={isActive ? activeItemRef : undefined}
            type="button"
            data-testid={`toc-item-${node.id}`}
            aria-current={isActive ? 'location' : undefined}
            onClick={() => {
              onJumpToNode(node);
              if (isOverlayMode) onClose();
            }}
            className={`relative flex-1 min-w-0 text-left px-2 py-1.5 rounded-lg transition-colors flex items-center justify-between gap-1.5 ${
              isActive
                ? 'bg-accent-tint text-accent'
                : isAncestor
                  ? 'text-ink hover:bg-recessed'
                  : 'text-ink-secondary hover:text-ink hover:bg-recessed'
            }`}
          >
            {isActive && (
              <motion.span
                layoutId="toc-vernier-tick"
                transition={COUNCIL_MOTION.springSnappy}
                aria-hidden="true"
                className="absolute left-0 top-1.5 bottom-1.5 w-[2.5px] rounded-full bg-accent"
              />
            )}

            <span className={`truncate leading-snug inline-flex items-center gap-1.5 min-w-0 ${levelTextClass}`}>
              {node.isReferences && (
                <BooksMethodIcon className="w-3 h-3 shrink-0 opacity-75" aria-hidden="true" />
              )}
              <span className="truncate">{node.text}</span>
            </span>

            {(wordsLabel || node.citationCount > 0) && (
              <span className="shrink-0 inline-flex items-center gap-1 text-[10px] font-mono tabular-nums text-ink-faint group-hover:text-ink-muted">
                {node.citationCount > 0 && (
                  <span
                    title={
                      node.verifiedCount > 0
                        ? `${node.citationCount} sources (${node.verifiedCount} verified)`
                        : `${node.citationCount} sources`
                    }
                    className={`px-1 py-px rounded border ${
                      node.verifiedCount > 0
                        ? 'border-signal-done/30 text-signal-done bg-signal-done/5'
                        : 'border-hairline bg-desk text-ink-muted'
                    }`}
                  >
                    {node.citationCount}
                  </span>
                )}
                {wordsLabel && !node.isReferences && (
                  <span className="hidden xl:inline">{wordsLabel}</span>
                )}
              </span>
            )}
          </button>

          {(canMoveUp || canMoveDown) && (
            <div className="shrink-0 flex items-center opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity ml-0.5">
              {canMoveUp && prevSibling && (
                <button
                  type="button"
                  data-testid={`toc-move-up-${node.id}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onReorderSection?.(node.id, prevSibling.id, 'before');
                  }}
                  title={`Move "${node.text}" up`}
                  aria-label={`Move section ${node.text} up`}
                  className="p-0.5 rounded text-ink-faint hover:text-ink hover:bg-recessed transition-colors"
                >
                  <ArrowUp className="w-3 h-3" aria-hidden="true" />
                </button>
              )}
              {canMoveDown && nextSibling && (
                <button
                  type="button"
                  data-testid={`toc-move-down-${node.id}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onReorderSection?.(node.id, nextSibling.id, 'after');
                  }}
                  title={`Move "${node.text}" down`}
                  aria-label={`Move section ${node.text} down`}
                  className="p-0.5 rounded text-ink-faint hover:text-ink hover:bg-recessed transition-colors"
                >
                  <ArrowDown className="w-3 h-3" aria-hidden="true" />
                </button>
              )}
            </div>
          )}
        </div>
        {isDropAfter && (
          <div
            aria-hidden="true"
            className="h-[2px] rounded-full bg-accent mx-2 mt-0.5 pointer-events-none"
          />
        )}

        {hasChildren && isExpanded && (
          <div className="mt-0.5 space-y-0.5">
            {node.children.map((child, idx) => renderNode(child, depth + 1, node.children, idx))}
          </div>
        )}
      </div>
    );
  };

  useEffect(() => {
    if (!visible || flatNodes.length === 0 || !(isOverlayMode || !isDesktopViewport)) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visible, flatNodes.length, isOverlayMode, isDesktopViewport, onClose]);

  const panelBody = (
    <div className="h-full flex flex-col bg-paper select-none">
      {/* Header + Progress Gauge */}
      <div className="shrink-0 px-3.5 pt-3.5 pb-2.5 border-b border-hairline space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <ListTree className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
            <span className="font-editorial text-[13px] font-semibold text-ink tracking-[-0.01em] truncate">
              Contents
            </span>
            <span className="text-[10.5px] font-mono tabular-nums text-ink-faint">
              ({flatNodes.length})
            </span>
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            {expandableIds.length > 0 && (
              <button
                type="button"
                onClick={handleToggleAllBranches}
                title={allCollapsed ? 'Expand all subtopics' : 'Collapse all subtopics'}
                aria-label={allCollapsed ? 'Expand all subtopics' : 'Collapse all subtopics'}
                className="p-1 rounded-md text-ink-muted hover:text-ink hover:bg-recessed transition-colors"
              >
                {allCollapsed ? (
                  <ChevronsUpDown className="w-3.5 h-3.5" aria-hidden="true" />
                ) : (
                  <ChevronsDownUp className="w-3.5 h-3.5" aria-hidden="true" />
                )}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              title="Hide Table of Contents"
              aria-label="Hide Table of Contents"
              className="p-1 rounded-md text-ink-muted hover:text-ink hover:bg-recessed transition-colors"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Reading Progress Vernier Gauge */}
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[10.5px] font-mono tabular-nums text-ink-muted">
            <span>{clampedProgress}% read</span>
            <span>
              {wordCount.toLocaleString()}w · {readMinutes}m
            </span>
          </div>
          <div className="h-1 w-full rounded-full bg-recessed overflow-hidden">
            <div
              className="h-full rounded-full bg-accent transition-[width] duration-150"
              style={{ width: `${clampedProgress}%` }}
            />
          </div>
        </div>

        {/* Section Filter */}
        {flatNodes.length >= 4 && (
          <div className="relative">
            <Search
              className="w-3 h-3 text-ink-faint absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              ref={searchInputRef}
              type="text"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
              placeholder="Filter topics…"
              aria-label="Filter table of contents topics"
              data-search-input="true"
              data-testid="toc-filter-input"
              className="w-full pl-7 pr-6 py-1 rounded-lg bg-desk border border-hairline text-[11.5px] text-ink placeholder:text-ink-faint focus:outline-none focus:border-accent transition-colors"
            />
            {filterQuery && (
              <button
                type="button"
                onClick={() => setFilterQuery('')}
                aria-label="Clear topic filter"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-ink-faint hover:text-ink"
              >
                <X className="w-3 h-3" aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Hierarchical Topic Tree */}
      <nav
        aria-label="Table of contents"
        data-testid="report-toc-nav"
        className="flex-1 overflow-y-auto px-2.5 py-2.5 space-y-0.5"
      >
        {displayedTree.length === 0 ? (
          <div className="px-2.5 py-6 text-center text-[11.5px] text-ink-muted">
            No sections match &ldquo;{filterQuery}&rdquo;
          </div>
        ) : (
          displayedTree.map((node, idx) => renderNode(node, 0, displayedTree, idx))
        )}
      </nav>
    </div>
  );

  const isPortalOverlay = isOverlayMode || !isDesktopViewport;

  if (isPortalOverlay) {
    const overlayContent = (
      <AnimatePresence>
        {visible && flatNodes.length > 0 && (
          <div
            key={isOverlayMode ? 'toc-overlay-drawer' : 'toc-mobile-drawer'}
            className="print-hide fixed inset-0 z-[60] flex"
          >
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={onClose}
              className="absolute inset-0 bg-ink/20 backdrop-blur-[1px]"
              aria-hidden="true"
            />
            <motion.aside
              initial={{ opacity: 0, x: -24 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -24 }}
              transition={COUNCIL_MOTION.springDrawer}
              aria-label="Document table of contents"
              data-testid={isOverlayMode ? 'report-toc-drawer' : 'report-toc-mobile-drawer'}
              className="relative z-10 w-72 max-w-[82vw] h-full border-r border-hairline shadow-xl overflow-hidden"
            >
              {panelBody}
            </motion.aside>
          </div>
        )}
      </AnimatePresence>
    );
    return typeof document !== 'undefined'
      ? createPortal(overlayContent, document.body)
      : overlayContent;
  }

  return (
    <AnimatePresence>
      {visible && flatNodes.length > 0 && (
        /* Desktop docked rail */
        <motion.aside
          key="toc-desktop-rail"
          initial={{ opacity: 0, x: -16 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: -16 }}
          transition={COUNCIL_MOTION.springDrawer}
          aria-label="Document table of contents"
          data-testid="report-toc-sidebar"
          className="print-hide w-64 shrink-0 border-r border-hairline overflow-hidden"
        >
          {panelBody}
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
