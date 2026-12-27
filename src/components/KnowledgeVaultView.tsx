import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent, type ReactNode } from 'react';
import {
  Bell,
  Check,
  CheckSquare,
  Edit3,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderPlus,
  MoreHorizontal,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Send,
  Square,
  Tag,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { BooksMethodIcon, BrainResearchIcon, BridgeIcon, MessageAiIcon, TopologyStarIcon } from './icons';
import { councilClient, type LibraryCollection, type LibraryDocument, type LibraryDocumentDetail, type LibraryImportResult } from '../council/client';
import type { PdfBbox } from '../council/types';
import type { VaultAskMessage, VaultCitation } from '../council/ragCore';
import {
  Button, Input, Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuSeparator, MenuTrigger, OptionSelect, Spinner,
} from './ui';
import { ActionableErrorBanner } from './ActionableErrorBanner';
import { useVirtualRows } from './matrix/useVirtualRows';

const PdfPassageViewer = lazy(() => import('./PdfPassageViewer').then((m) => ({ default: m.PdfPassageViewer })));
const ImportSourcesModal = lazy(() => import('./ImportSourcesModal').then((m) => ({ default: m.ImportSourcesModal })));
const CitationGraphView = lazy(() => import('./citationGraph/CitationGraphView').then((m) => ({ default: m.CitationGraphView })));
const ResearchAlertsPanel = lazy(() => import('./citationGraph/ResearchAlertsPanel').then((m) => ({ default: m.ResearchAlertsPanel })));

export interface LibraryPassageFocus {
  docId: string;
  page?: number;
  bbox?: PdfBbox | [number, number, number, number];
  bboxes?: PdfBbox[];
  text?: string;
  title?: string;
}

export interface KnowledgeVaultViewProps {
  councilId: string | null;
  scopedDocIds: string[];
  onScopedDocIdsChange: (ids: string[]) => void;
  onAskInCouncilChat: (prompt: string) => void;
  focusCitation?: LibraryPassageFocus | null;
  onClearFocusCitation?: () => void;
  onLibraryChanged?: (docCount: number) => void;
  onNotice?: (msg: string) => void;
}

type CollectionFilter = 'all' | 'linked' | 'unfiled' | string;
type SortKey = 'recent' | 'title' | 'year' | 'pages';
type KindFilter = 'all' | 'pdf' | 'office' | 'text';
type CenterMode = 'documents' | 'qa' | 'graph' | 'alerts';
type CitationWithBbox = VaultCitation & { page?: number; bbox?: PdfBbox | [number, number, number, number]; bboxes?: PdfBbox[] };
type SelectOpt = { value: string; label: string; icon?: ReactNode };

const COUNCIL_DOC_DRAG_MIME = 'application/x-council-doc-id';
const OFFICE_EXT_RE = /\.(docx|xlsx|pptx)$/i;
const OFFICE_KINDS = new Set(['docx', 'xlsx', 'pptx']);
const KIND_PILLS: ReadonlyArray<{ id: KindFilter; label: string }> = [
  { id: 'all', label: 'All' }, { id: 'pdf', label: 'PDF' }, { id: 'office', label: 'Office' }, { id: 'text', label: 'Text' },
];
const SORT_OPTIONS: Array<{ value: SortKey; label: string }> = [
  { value: 'recent', label: 'Recent' }, { value: 'title', label: 'Title A–Z' }, { value: 'year', label: 'Year' }, { value: 'pages', label: 'Pages' },
];
const CENTER_TABS: ReadonlyArray<{ id: CenterMode; label: string; spark?: boolean; graph?: boolean; alerts?: boolean }> = [
  { id: 'documents', label: 'Documents' },
  { id: 'qa', label: 'Library Q&A', spark: true },
  { id: 'graph', label: 'Citation Graph', graph: true },
  { id: 'alerts', label: 'Alerts', alerts: true },
];

const VAULT_TITLE_COLLATOR = new Intl.Collator();
const isInternalDocDrag = (e: DragEvent): boolean => Array.from(e.dataTransfer.types).includes(COUNCIL_DOC_DRAG_MIME);
const formatAuthors = (authors?: string[] | string): string =>
  !authors ? '' : typeof authors === 'string' ? authors : authors.length <= 2 ? authors.join(', ') : `${authors[0]} et al.`;
const docDateMs = (doc: LibraryDocument): number => {
  const raw = doc.updatedAt || doc.createdAt || doc.addedAt;
  const parsed = raw ? Date.parse(raw) : 0;
  return Number.isFinite(parsed) ? parsed : 0;
};
const normalizeKindBucket = (doc: LibraryDocument): 'pdf' | 'office' | 'text' => {
  const k = (doc.kind || '').toLowerCase();
  const fn = (doc.filename || '').toLowerCase();
  if (k === 'pdf' || fn.endsWith('.pdf')) return 'pdf';
  return OFFICE_KINDS.has(k) || OFFICE_EXT_RE.test(fn) ? 'office' : 'text';
};

export interface IndexedVaultDocument {
  readonly doc: LibraryDocument;
  readonly dateMs: number;
  readonly yearNum: number;
  readonly pageCount: number;
  readonly kindBucket: 'pdf' | 'office' | 'text';
  readonly searchHaystack: string;
}

export function indexVaultDocuments(documents: ReadonlyArray<LibraryDocument>): IndexedVaultDocument[] {
  const indexed = new Array<IndexedVaultDocument>(documents.length);
  for (let i = 0; i < documents.length; i += 1) {
    const doc = documents[i]!;
    indexed[i] = {
      doc,
      dateMs: docDateMs(doc),
      yearNum: Number(doc.year ?? 0),
      pageCount: doc.pageCount ?? 0,
      kindBucket: normalizeKindBucket(doc),
      searchHaystack: [
        doc.title,
        doc.filename,
        doc.doi ?? '',
        formatAuthors(doc.authors),
        ...(doc.tags ?? []),
      ]
        .join(' ')
        .toLowerCase(),
    };
  }
  return indexed;
}

export function filterAndSortVaultDocuments(
  indexedDocs: ReadonlyArray<IndexedVaultDocument>,
  opts: {
    collectionFilter: CollectionFilter;
    councilId: string | null;
    activeTag: string;
    kindFilter: KindFilter;
    searchQuery: string;
    sortBy: SortKey;
  },
): LibraryDocument[] {
  const q = opts.searchQuery.trim().toLowerCase();
  const matched: IndexedVaultDocument[] = [];
  for (let i = 0; i < indexedDocs.length; i += 1) {
    const item = indexedDocs[i]!;
    const doc = item.doc;
    if (opts.collectionFilter === 'linked') {
      if (!opts.councilId || !(doc.linkedCouncilIds ?? []).includes(opts.councilId)) continue;
    } else if (opts.collectionFilter === 'unfiled') {
      if ((doc.collectionIds ?? []).length > 0) continue;
    } else if (opts.collectionFilter !== 'all') {
      if (!(doc.collectionIds ?? []).includes(opts.collectionFilter)) continue;
    }
    if (opts.activeTag && !(doc.tags ?? []).includes(opts.activeTag)) continue;
    if (opts.kindFilter !== 'all' && item.kindBucket !== opts.kindFilter) continue;
    if (q && !item.searchHaystack.includes(q)) continue;
    matched.push(item);
  }

  if (opts.sortBy === 'title') {
    matched.sort((a, b) => VAULT_TITLE_COLLATOR.compare(a.doc.title, b.doc.title));
  } else if (opts.sortBy === 'year') {
    matched.sort((a, b) => b.yearNum - a.yearNum);
  } else if (opts.sortBy === 'pages') {
    matched.sort((a, b) => b.pageCount - a.pageCount);
  } else {
    matched.sort((a, b) => b.dateMs - a.dateMs);
  }

  const out = new Array<LibraryDocument>(matched.length);
  for (let i = 0; i < matched.length; i += 1) {
    out[i] = matched[i]!.doc;
  }
  return out;
}

interface DocRowActions {
  onOpenReader: (doc: LibraryDocument) => void;
  onToggleSelect: (docId: string) => void;
  onToggleScope: (docId: string) => void;
  onToggleLink: (doc: LibraryDocument) => void;
  onRemoveTag: (doc: LibraryDocument, tag: string) => void;
  onStartAddTag: (docId: string | null) => void;
  onNewTagChange: (val: string) => void;
  onCommitAddTag: (doc: LibraryDocument, raw: string) => void;
  onAssignCollection: (doc: LibraryDocument, colId: string) => void;
  onRequestDelete: (docId: string | null) => void;
  onConfirmDelete: (docId: string) => void;
}

const DocumentRow = memo(function DocumentRow({
  doc, councilId, isSelected, isScoped, isLinked, isActiveReader,
  isAddingTag, newTagValue, isConfirmDelete, collections, actions,
}: {
  doc: LibraryDocument; councilId: string | null; isSelected: boolean; isScoped: boolean; isLinked: boolean;
  isActiveReader: boolean; isAddingTag: boolean; newTagValue: string;
  isConfirmDelete: boolean; collections: LibraryCollection[]; actions: DocRowActions;
}) {
  const bucket = normalizeKindBucket(doc);
  const authors = formatAuthors(doc.authors);
  const currentCollectionId = doc.collectionIds?.[0] ?? '';

  return (
    <article
      aria-label={doc.title}
      draggable={true}
      onDragStart={(e) => {
        e.dataTransfer.setData(COUNCIL_DOC_DRAG_MIME, doc.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest('button, input, select, a, form, [role="menu"], [data-slot="button"]')) {
          actions.onOpenReader(doc);
        }
      }}
      className={`group px-4 py-3 transition-colors cursor-pointer ${
        isActiveReader
          ? 'bg-accent-tint/40'
          : 'hover:bg-surface-raised/70'
      }`}
    >
      <div className="flex items-start gap-2.5">
        <button
          type="button"
          onClick={() => actions.onToggleSelect(doc.id)}
          aria-label={`Select ${doc.title}`}
          className="mt-0.5 text-muted-foreground hover:text-foreground shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded"
        >
          {isSelected ? <CheckSquare className="w-4 h-4 text-accent" /> : <Square className="w-4 h-4" />}
        </button>

        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => actions.onOpenReader(doc)}
              className="text-left text-[13.5px] font-medium text-foreground hover:text-accent transition-colors truncate max-w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded"
            >
              {doc.title}
            </button>
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-recessed border border-border font-mono text-[10px] uppercase text-muted-foreground shrink-0">
              {bucket === 'office' ? <FileSpreadsheet className="w-2.5 h-2.5" /> : <FileText className="w-2.5 h-2.5" />}
              {doc.kind || bucket}
            </span>
            {isScoped && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-warn-tint border border-warn-border text-[10px] font-mono text-signal-warn shrink-0">
                <Pin className="w-2.5 h-2.5" aria-hidden="true" />
                Scoped
              </span>
            )}
            {councilId && isLinked && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-done-tint border border-done-border text-[10px] font-mono text-signal-done shrink-0">
                <BridgeIcon className="w-2.5 h-2.5" aria-hidden="true" />
                Linked
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-muted-foreground">
            {authors && <span className="truncate max-w-[260px]">{authors}</span>}
            {doc.year && <span className="font-mono tabular-nums">{doc.year}</span>}
            {doc.doi && <span className="font-mono text-[10.5px]">DOI:{doc.doi}</span>}
            {doc.pageCount != null && doc.pageCount > 0 && <span className="font-mono tabular-nums">{doc.pageCount} pp</span>}
            {doc.chunkCount != null && doc.chunkCount > 0 && <span className="font-mono tabular-nums">{doc.chunkCount} chunks</span>}
          </div>

          {((doc.tags && doc.tags.length > 0) || isAddingTag) && (
            <div className="flex flex-wrap items-center gap-1 pt-0.5">
              {(doc.tags ?? []).map((tag) => (
                <span key={tag} className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-surface-raised border border-border text-[10.5px] text-muted-foreground">
                  {tag}
                  <button
                    type="button"
                    onClick={() => actions.onRemoveTag(doc, tag)}
                    aria-label={`Remove tag ${tag}`}
                    className="text-muted-foreground hover:text-signal-error"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                </span>
              ))}

              {isAddingTag && (
                <form
                  onSubmit={(e) => { e.preventDefault(); actions.onCommitAddTag(doc, newTagValue); }}
                  className="inline-flex items-center gap-1"
                >
                  <Input
                    size="sm"
                    type="text"
                    autoFocus
                    value={newTagValue}
                    onChange={(e) => actions.onNewTagChange(e.target.value)}
                    onBlur={() => { if (!newTagValue.trim()) actions.onStartAddTag(null); }}
                    placeholder="tag…"
                    className="w-24 h-6 px-1.5 text-[11px]"
                  />
                  <Button type="submit" size="micro">Add</Button>
                </form>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {isConfirmDelete ? (
            <div className="inline-flex items-center gap-1">
              <Button variant="destructive" size="xs" onClick={() => actions.onConfirmDelete(doc.id)}>
                Delete
              </Button>
              <Button variant="ghost" size="xs" onClick={() => actions.onRequestDelete(null)}>
                Cancel
              </Button>
            </div>
          ) : (
            <>
              <Button variant="outline" size="xs" onClick={() => actions.onOpenReader(doc)}>
                Read
              </Button>
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`More actions for ${doc.title}`}
                      className="text-muted-foreground hover:text-foreground opacity-70 group-hover:opacity-100 group-focus-within:opacity-100"
                    />
                  }
                >
                  <MoreHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                </MenuTrigger>
                <MenuPopup align="end">
                  <MenuItem onClick={() => actions.onToggleScope(doc.id)}>
                    <Pin className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{isScoped ? 'Remove from Chat Scope' : 'Scope to Chat & Q&A'}</span>
                  </MenuItem>
                  {councilId && (
                    <MenuItem onClick={() => actions.onToggleLink(doc)}>
                      <BridgeIcon className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{isLinked ? 'Unlink from Project' : 'Link to Current Project'}</span>
                    </MenuItem>
                  )}
                  <MenuItem onClick={() => actions.onStartAddTag(doc.id)}>
                    <Tag className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Add tag…</span>
                  </MenuItem>
                  {collections.length > 0 && (
                    <>
                      <MenuSeparator />
                      <MenuGroup>
                        <MenuGroupLabel>Move to Collection</MenuGroupLabel>
                        <MenuItem onClick={() => actions.onAssignCollection(doc, '')}>
                          <Folder className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Unfiled {currentCollectionId === '' ? '✓' : ''}</span>
                        </MenuItem>
                        {collections.map((col) => (
                          <MenuItem key={col.id} onClick={() => actions.onAssignCollection(doc, col.id)}>
                            <Folder className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>{col.name} {currentCollectionId === col.id ? '✓' : ''}</span>
                          </MenuItem>
                        ))}
                      </MenuGroup>
                    </>
                  )}
                  <MenuSeparator />
                  <MenuItem variant="destructive" onClick={() => actions.onRequestDelete(doc.id)}>
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Delete document</span>
                  </MenuItem>
                </MenuPopup>
              </Menu>
            </>
          )}
        </div>
      </div>
    </article>
  );
});

const QaMessageCard = memo(function QaMessageCard({
  msg, onOpenCitation, onAskInCouncilChat,
}: { msg: VaultAskMessage; onOpenCitation: (cite: CitationWithBbox) => void; onAskInCouncilChat: (prompt: string) => void }) {
  return (
    <div className="rounded-xl border border-border bg-surface-raised/50 p-4 space-y-3">
      <div className="text-[13px] font-semibold text-foreground">{msg.question}</div>
      <div className="text-[13px] text-foreground/90 whitespace-pre-wrap leading-relaxed">{msg.answer}</div>
      {msg.citations && msg.citations.length > 0 && (
        <div className="pt-2 border-t border-border flex flex-wrap gap-1.5">
          {msg.citations.map((cite) => (
            <button
              key={`${msg.id}-${cite.citationKey}-${cite.chunkId}`}
              type="button"
              onClick={() => onOpenCitation(cite)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-warn-tint hover:bg-warn-tint/80 border border-warn-border text-[11.5px] font-mono text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              title={`${cite.docTitle} — ${cite.quote.slice(0, 120)}`}
            >
              <span className="font-semibold text-signal-warn">[{cite.citationKey}]</span>
              <span>· p.{cite.pageNumber}</span>
              <span className="text-muted-foreground truncate max-w-[140px]">{cite.docTitle}</span>
            </button>
          ))}
        </div>
      )}
      <div className="flex justify-end">
        <Button
          variant="ghost"
          size="xs"
          onClick={() => onAskInCouncilChat(`Expand on this library finding with deep research: ${msg.question}`)}
          className="text-accent hover:text-accent"
        >
          Send to Council Research Chat →
        </Button>
      </div>
    </div>
  );
});

export const KnowledgeVaultView = memo(function KnowledgeVaultView({
  councilId, scopedDocIds, onScopedDocIdsChange, onAskInCouncilChat,
  focusCitation, onClearFocusCitation, onLibraryChanged, onNotice,
}: KnowledgeVaultViewProps) {
  const [documents, setDocuments] = useState<LibraryDocument[]>([]);
  const [collections, setCollections] = useState<LibraryCollection[]>([]);
  const [allTags, setAllTags] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [collectionFilter, setCollectionFilter] = useState<CollectionFilter>('all');
  const [activeTag, setActiveTag] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [sortBy, setSortBy] = useState<SortKey>('recent');
  const [centerMode, setCenterMode] = useState<CenterMode>('documents');

  const [newColOpen, setNewColOpen] = useState(false);
  const [newColName, setNewColName] = useState('');
  const [renamingColId, setRenamingColId] = useState<string | null>(null);
  const [renamingColName, setRenamingColName] = useState('');

  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);
  const [batchDeleting, setBatchDeleting] = useState(false);
  const [confirmDeleteDocId, setConfirmDeleteDocId] = useState<string | null>(null);
  const [addingTagDocId, setAddingTagDocId] = useState<string | null>(null);
  const [newTagValue, setNewTagValue] = useState('');

  const [importOpen, setImportOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [dragOverColId, setDragOverColId] = useState<string | null>(null);
  const [uploadingDrop, setUploadingDrop] = useState(false);

  const [readerFocus, setReaderFocus] = useState<LibraryPassageFocus | null>(null);
  const [readerDetail, setReaderDetail] = useState<LibraryDocumentDetail | null>(null);

  const [qaMessages, setQaMessages] = useState<VaultAskMessage[]>([]);
  const [qaInput, setQaInput] = useState('');
  const [qaAsking, setQaAsking] = useState(false);
  const [qaError, setQaError] = useState<string | null>(null);
  const [unreadAlertCount, setUnreadAlertCount] = useState(0);

  useEffect(() => {
    let cancelled = false;
    councilClient
      .listResearchAlerts(councilId ?? undefined)
      .then((res) => {
        if (!cancelled) setUnreadAlertCount(res.unreadCount ?? 0);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [councilId]);

  const activeCouncilIdRef = useRef(councilId ?? null);
  activeCouncilIdRef.current = councilId ?? null;

  useEffect(() => {
    setQaAsking(false);
    setQaError(null);
    if (!councilId) {
      setQaMessages([]);
      return;
    }
    let cancelled = false;
    councilClient
      .getVault(councilId)
      .then((vault) => {
        if (!cancelled && Array.isArray(vault.recentQueries)) {
          setQaMessages(vault.recentQueries.slice(-25));
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [councilId]);

  const hasLoadedOnceRef = useRef(false);
  const refs = useRef({ onLibraryChanged, onNotice, scopedDocIds, onScopedDocIdsChange, renamingColName, docCount: 0, onClearFocusCitation });
  refs.current = { onLibraryChanged, onNotice, scopedDocIds, onScopedDocIdsChange, renamingColName, docCount: documents.length, onClearFocusCitation };

  const scopedSet = useMemo(() => new Set(scopedDocIds), [scopedDocIds]);
  const activeCollectionId = collectionFilter !== 'all' && collectionFilter !== 'linked' && collectionFilter !== 'unfiled' ? collectionFilter : null;

  const notifyErr = useCallback((err: unknown, fallback: string) => {
    refs.current.onNotice?.(err instanceof Error ? err.message : fallback);
  }, []);

  const replaceDoc = useCallback((updated: LibraryDocument, notifyCount = false) => {
    setDocuments((prev) => {
      const next = prev.map((d) => (d.id === updated.id ? updated : d));
      if (notifyCount) refs.current.onLibraryChanged?.(next.length);
      return next;
    });
  }, []);

  const fetchLibrary = useCallback(async (silent = false, notifyParent = false) => {
    if (!hasLoadedOnceRef.current && !silent) setLoading(true);
    else setRefreshing(true);
    setLoadError(null);
    try {
      const snap = await councilClient.getLibrary();
      const docs = snap.documents ?? [];
      setDocuments(docs);
      setCollections(snap.collections ?? []);
      const tagSet = new Set<string>(snap.tags ?? []);
      for (const d of docs) for (const t of d.tags ?? []) tagSet.add(t);
      setAllTags(Array.from(tagSet).sort((a, b) => a.localeCompare(b)));
      hasLoadedOnceRef.current = true;
      if (notifyParent) refs.current.onLibraryChanged?.(docs.length);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load Global Library.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { void fetchLibrary(false, false); }, [fetchLibrary]);
  useEffect(() => { if (focusCitation?.docId) setReaderFocus(focusCitation); }, [focusCitation]);

  useEffect(() => {
    if (!readerFocus?.docId) { setReaderDetail(null); return; }
    let cancelled = false;
    councilClient.getLibraryDocument(readerFocus.docId)
      .then((detail) => { if (!cancelled) setReaderDetail(detail); })
      .catch(() => { if (!cancelled) setReaderDetail(null); });
    return () => { cancelled = true; };
  }, [readerFocus?.docId]);

  const docById = useMemo(() => new Map(documents.map((d) => [d.id, d])), [documents]);

  const { linkedCount, unfiledCount, collectionCounts } = useMemo(() => {
    let linked = 0;
    let unfiled = 0;
    const colMap = new Map<string, number>();
    for (const d of documents) {
      if (councilId && (d.linkedCouncilIds ?? []).includes(councilId)) linked++;
      const cids = d.collectionIds ?? [];
      if (cids.length === 0) unfiled++;
      else for (const cid of cids) colMap.set(cid, (colMap.get(cid) ?? 0) + 1);
    }
    return { linkedCount: linked, unfiledCount: unfiled, collectionCounts: colMap };
  }, [documents, councilId]);

  const indexedDocs = useMemo(() => indexVaultDocuments(documents), [documents]);

  const filteredDocs = useMemo(
    () =>
      filterAndSortVaultDocuments(indexedDocs, {
        collectionFilter,
        councilId,
        activeTag,
        kindFilter,
        searchQuery,
        sortBy,
      }),
    [indexedDocs, collectionFilter, councilId, activeTag, kindFilter, searchQuery, sortBy],
  );

  const docsVirtual = useVirtualRows({
    totalCount: filteredDocs.length,
    estimatedRowHeight: 78,
    overscan: 6,
    defaultViewportHeight: 640,
  });
  const visibleFilteredDocs =
    filteredDocs.length > 0 && docsVirtual.endIndex >= docsVirtual.startIndex
      ? filteredDocs.slice(docsVirtual.startIndex, docsVirtual.endIndex + 1)
      : [];

  const handleToggleScope = useCallback((docId: string) => {
    const cur = refs.current.scopedDocIds;
    refs.current.onScopedDocIdsChange(cur.includes(docId) ? cur.filter((id) => id !== docId) : [...cur, docId]);
  }, []);

  const handleAssignCollection = useCallback(async (doc: LibraryDocument, nextColId: string) => {
    try {
      const res = await councilClient.updateLibraryDocument(doc.id, { collectionIds: nextColId ? [nextColId] : [] });
      replaceDoc(res.document, true);
    } catch (err) { notifyErr(err, 'Unable to move document.'); }
  }, [replaceDoc, notifyErr]);

  const docActions = useMemo<DocRowActions>(() => ({
    onOpenReader: (doc) => setReaderFocus({ docId: doc.id, page: 1, title: doc.title }),
    onToggleSelect: (docId) => setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(docId)) next.delete(docId); else next.add(docId);
      return next;
    }),
    onToggleScope: handleToggleScope,
    onToggleLink: (doc) => {
      if (!councilId) return;
      void councilClient.linkLibraryDocument(doc.id, councilId, !(doc.linkedCouncilIds ?? []).includes(councilId))
        .then((res) => replaceDoc(res.document))
        .catch((err) => notifyErr(err, 'Unable to update project link.'));
    },
    onRemoveTag: (doc, tag) => {
      void councilClient.updateLibraryDocument(doc.id, { tags: (doc.tags ?? []).filter((t) => t !== tag) })
        .then((res) => replaceDoc(res.document))
        .catch((err) => notifyErr(err, 'Unable to remove tag.'));
    },
    onStartAddTag: (docId) => { setAddingTagDocId(docId); setNewTagValue(''); },
    onNewTagChange: setNewTagValue,
    onCommitAddTag: (doc, rawTag) => {
      const clean = rawTag.trim();
      if (!clean) return;
      void councilClient.updateLibraryDocument(doc.id, { tags: Array.from(new Set([...(doc.tags ?? []), clean])) })
        .then((res) => {
          replaceDoc(res.document);
          setAllTags((prev) => Array.from(new Set([...prev, clean])).sort((a, b) => a.localeCompare(b)));
          setAddingTagDocId(null); setNewTagValue('');
        })
        .catch((err) => notifyErr(err, 'Unable to add tag.'));
    },
    onAssignCollection: (doc, val) => void handleAssignCollection(doc, val),
    onRequestDelete: setConfirmDeleteDocId,
    onConfirmDelete: (docId) => {
      void councilClient.deleteLibraryDocument(docId)
        .then(() => {
          setDocuments((prev) => { const next = prev.filter((d) => d.id !== docId); refs.current.onLibraryChanged?.(next.length); return next; });
          setSelectedIds((prev) => { if (!prev.has(docId)) return prev; const next = new Set(prev); next.delete(docId); return next; });
          if (refs.current.scopedDocIds.includes(docId)) refs.current.onScopedDocIdsChange(refs.current.scopedDocIds.filter((id) => id !== docId));
          setReaderFocus((prev) => { if (prev?.docId === docId) { refs.current.onClearFocusCitation?.(); return null; } return prev; });
          setConfirmDeleteDocId(null);
        })
        .catch((err) => notifyErr(err, 'Unable to delete document.'));
    },
  }), [councilId, handleToggleScope, handleAssignCollection, replaceDoc, notifyErr]);

  const handleCreateCollection = async (e: FormEvent) => {
    e.preventDefault();
    const name = newColName.trim();
    if (!name) return;
    try {
      const res = await councilClient.createLibraryCollection(name);
      setCollections((prev) => [...prev, res.collection]);
      setCollectionFilter(res.collection.id);
      setNewColName(''); setNewColOpen(false);
      refs.current.onLibraryChanged?.(documents.length);
    } catch (err) { notifyErr(err, 'Unable to create collection.'); }
  };

  const handleRenameActiveCollection = async (e: FormEvent) => {
    e.preventDefault();
    if (!renamingColId) return;
    const name = renamingColName.trim();
    if (!name) { setRenamingColId(null); return; }
    try {
      const res = await councilClient.renameLibraryCollection(renamingColId, name);
      setCollections((prev) => prev.map((c) => (c.id === renamingColId ? res.collection : c)));
      setRenamingColId(null);
      refs.current.onLibraryChanged?.(documents.length);
    } catch (err) { notifyErr(err, 'Unable to rename collection.'); }
  };

  const handleDeleteActiveCollection = async (id: string) => {
    try {
      await councilClient.deleteLibraryCollection(id);
      setCollections((prev) => prev.filter((c) => c.id !== id));
      setCollectionFilter((prev) => (prev === id ? 'all' : prev));
      await fetchLibrary(true, true);
    } catch (err) { notifyErr(err, 'Unable to delete collection.'); }
  };

  const handleBatchDelete = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setBatchDeleting(true);
    try {
      await councilClient.batchDeleteLibraryDocuments(ids);
      const idSet = new Set(ids);
      setDocuments((prev) => { const next = prev.filter((d) => !idSet.has(d.id)); refs.current.onLibraryChanged?.(next.length); return next; });
      setSelectedIds(new Set());
      onScopedDocIdsChange(scopedDocIds.filter((id) => !idSet.has(id)));
      if (readerFocus && idSet.has(readerFocus.docId)) { setReaderFocus(null); onClearFocusCitation?.(); }
      setConfirmBatchDelete(false);
      onNotice?.(`Deleted ${ids.length} document${ids.length === 1 ? '' : 's'} from Global Library.`);
    } catch (err) { notifyErr(err, 'Batch delete failed.'); }
    finally { setBatchDeleting(false); }
  };

  const handleDropFiles = async (e: DragEvent) => {
    if (isInternalDocDrag(e)) return;
    e.preventDefault(); setDragOver(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) return;
    setUploadingDrop(true);
    try {
      const res = await councilClient.uploadLibraryFiles(files, { councilId: councilId ?? undefined, collectionId: activeCollectionId ?? undefined });
      await fetchLibrary(true, true);
      onNotice?.(`Uploaded ${res.documents.length} file${res.documents.length === 1 ? '' : 's'} to Global Library.`);
    } catch (err) { notifyErr(err, 'File upload failed.'); }
    finally { setUploadingDrop(false); }
  };

  const handleImported = useCallback((_result: LibraryImportResult, summary: string) => {
    refs.current.onNotice?.(summary);
    void fetchLibrary(true, true);
  }, [fetchLibrary]);

  const handleAskLibrary = async (e: FormEvent) => {
    e.preventDefault();
    const q = qaInput.trim();
    if (!q || qaAsking) return;
    const targetCouncilId = councilId ?? null;
    setQaAsking(true); setQaError(null);
    try {
      const res = await councilClient.askLibrary({
        question: q, scopedDocIds: scopedDocIds.length > 0 ? scopedDocIds : undefined, councilId: targetCouncilId ?? undefined, topK: 8,
      });
      if (activeCouncilIdRef.current !== targetCouncilId) return;
      setQaMessages((prev) => [...prev, res.message].slice(-25));
      setQaInput('');
    } catch (err) {
      if (activeCouncilIdRef.current === targetCouncilId) {
        setQaError(err instanceof Error ? err.message : 'Library Q&A failed.');
      }
    } finally {
      if (activeCouncilIdRef.current === targetCouncilId) {
        setQaAsking(false);
      }
    }
  };

  const openCitationInReader = useCallback((cite: CitationWithBbox) => {
    const doc = docById.get(cite.docId);
    setReaderFocus({ docId: cite.docId, page: cite.pageNumber || cite.page || 1, bbox: cite.bbox, bboxes: cite.bboxes, text: cite.quote, title: doc?.title || cite.docTitle });
  }, [docById]);

  const ensureScopedAndAsk = useCallback((docId: string, prompt: string) => {
    if (!refs.current.scopedDocIds.includes(docId)) refs.current.onScopedDocIdsChange([...refs.current.scopedDocIds, docId]);
    onAskInCouncilChat(prompt);
  }, [onAskInCouncilChat]);

  const readerFallbackText = useMemo(() => {
    if (!readerDetail?.pages?.length) return readerFocus?.text;
    return [...readerDetail.pages].sort((a, b) => a.pageNumber - b.pageNumber).map((p) => p.text).join('\n\n');
  }, [readerDetail, readerFocus?.text]);

  const activeReaderDoc = readerFocus ? docById.get(readerFocus.docId) : null;
  const activeCollection = useMemo(() => collections.find((c) => c.id === collectionFilter) ?? null, [collections, collectionFilter]);

  const collectionFilterOptions = useMemo<SelectOpt[]>(() => [
    { value: 'all', label: `All Documents (${documents.length})`, icon: <BooksMethodIcon className="w-3 h-3" /> },
    ...(councilId ? [{ value: 'linked', label: `Linked to Project (${linkedCount})`, icon: <BridgeIcon className="w-3 h-3" /> }] : []),
    { value: 'unfiled', label: `Unfiled (${unfiledCount})`, icon: <Folder className="w-3 h-3" /> },
    ...collections.map((c) => ({
      value: c.id,
      label: `${c.name} (${c.documentCount ?? collectionCounts.get(c.id) ?? 0})`,
      icon: <Folder className="w-3 h-3" />,
    })),
  ], [documents.length, councilId, linkedCount, unfiledCount, collections, collectionCounts]);

  const tagFilterOptions = useMemo<SelectOpt[]>(() => [
    { value: '', label: 'All tags', icon: <Tag className="w-3 h-3" /> },
    ...allTags.map((t) => ({ value: t, label: t, icon: <Tag className="w-3 h-3" /> })),
  ], [allTags]);

  const readerHighlight = useMemo(() => {
    if (!readerFocus || !(readerFocus.page || readerFocus.bbox || readerFocus.bboxes || readerFocus.text)) return null;
    return { page: readerFocus.page ?? 1, bbox: readerFocus.bbox, bboxes: readerFocus.bboxes, text: readerFocus.text };
  }, [readerFocus]);

  const hasActiveFilters = Boolean(
    searchQuery.trim() || collectionFilter !== 'all' || activeTag !== '' || kindFilter !== 'all',
  );
  const isEmptyFolder = Boolean(activeCollection && !searchQuery.trim() && !activeTag && kindFilter === 'all');

  const handleClearFilters = () => {
    setSearchQuery('');
    setCollectionFilter('all');
    setActiveTag('');
    setKindFilter('all');
  };

  return (
    <div
      data-testid="global-library-view"
      onDragOver={(e) => { if (!isInternalDocDrag(e)) { e.preventDefault(); setDragOver(true); } }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => void handleDropFiles(e)}
      className={`flex-1 min-h-0 h-full flex bg-surface overflow-hidden relative ${dragOver ? 'ring-2 ring-inset ring-accent' : ''}`}
    >
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        <div className="shrink-0 border-b border-border bg-surface px-4 sm:px-5 py-2.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <h1 className="font-editorial text-[18px] font-semibold tracking-[-0.015em] text-foreground truncate">
                Knowledge Library
              </h1>
              <span className="font-mono text-[11px] text-muted-foreground tabular-nums shrink-0">
                {documents.length} source{documents.length === 1 ? '' : 's'}
              </span>
              {scopedDocIds.length > 0 && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-accent-tint border border-accent/30 text-[11px] font-mono text-accent shrink-0">
                  {scopedDocIds.length} scoped
                  <button
                    type="button"
                    onClick={() => onScopedDocIdsChange([])}
                    aria-label="Clear scoped documents"
                    className="hover:text-signal-error transition-colors"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <div className="inline-flex p-0.5 rounded-lg bg-recessed border border-border">
                {CENTER_TABS.map((tab) => {
                  const active = centerMode === tab.id;
                  return (
                    <Button
                      key={tab.id}
                      variant={active ? 'outline' : 'ghost'}
                      size="xs"
                      onClick={() => setCenterMode(tab.id)}
                      className={active ? 'bg-surface shadow-xs text-foreground' : 'text-muted-foreground hover:text-foreground'}
                    >
                      {tab.spark && <BrainResearchIcon className="w-3 h-3" aria-hidden="true" />}
                      {tab.graph && <TopologyStarIcon className="w-3 h-3" aria-hidden="true" />}
                      {tab.alerts && <Bell className="w-3 h-3" aria-hidden="true" />}
                      <span>{tab.label}</span>
                      {tab.alerts && unreadAlertCount > 0 && (
                        <span className="ml-0.5 px-1 rounded bg-accent-tint text-accent font-mono tabular-nums text-[10px]">
                          {unreadAlertCount}
                        </span>
                      )}
                    </Button>
                  );
                })}
              </div>
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={() => void fetchLibrary(true, false)}
                title="Refresh library"
                aria-label="Refresh library"
              >
                {loading || refreshing ? <Spinner size="xs" /> : <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />}
              </Button>
              <Button size="sm" onClick={() => setImportOpen(true)} data-testid="library-import-btn">
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Import</span>
              </Button>
            </div>
          </div>

          {centerMode === 'documents' && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[180px]">
                <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none z-10" aria-hidden="true" />
                <Input
                  size="sm"
                  type="text"
                  data-search-input="true"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search title, author, DOI, or tag…"
                  className="pl-8 pr-7"
                />
                {searchQuery && (
                  <Button
                    variant="ghost"
                    size="icon-micro"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear search"
                    className="absolute right-1 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    <X className="w-3 h-3" />
                  </Button>
                )}
              </div>

              <OptionSelect<string>
                ariaLabel="Filter by collection"
                value={collectionFilter}
                onChange={setCollectionFilter}
                size="sm"
                minMenuWidth="w-48"
                options={collectionFilterOptions}
              />

              <Button
                variant="outline"
                size="icon-sm"
                onClick={() => setNewColOpen((v) => !v)}
                title="New Collection"
                aria-label="New Collection"
              >
                <FolderPlus className="w-3.5 h-3.5" aria-hidden="true" />
              </Button>

              {activeCollection && (
                <Menu>
                  <MenuTrigger
                    render={
                      <Button variant="ghost" size="icon-sm" aria-label={`Manage ${activeCollection.name}`} />
                    }
                  >
                    <MoreHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                  </MenuTrigger>
                  <MenuPopup align="end">
                    <MenuItem onClick={() => { setRenamingColId(activeCollection.id); setRenamingColName(activeCollection.name); }}>
                      <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Rename “{activeCollection.name}”</span>
                    </MenuItem>
                    <MenuItem variant="destructive" onClick={() => void handleDeleteActiveCollection(activeCollection.id)}>
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Delete collection</span>
                    </MenuItem>
                  </MenuPopup>
                </Menu>
              )}

              {allTags.length > 0 && (
                <OptionSelect<string>
                  ariaLabel="Filter by tag"
                  value={activeTag}
                  onChange={setActiveTag}
                  size="sm"
                  minMenuWidth="w-40"
                  options={tagFilterOptions}
                />
              )}

              <div role="group" aria-label="Filter by document type" className="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-recessed border border-border">
                {KIND_PILLS.map((pill) => {
                  const active = kindFilter === pill.id;
                  return (
                    <Button
                      key={pill.id}
                      variant={active ? 'outline' : 'ghost'}
                      size="micro"
                      onClick={() => setKindFilter(pill.id)}
                      className={active ? 'bg-surface shadow-xs text-foreground' : 'text-muted-foreground hover:text-foreground'}
                    >
                      {pill.label}
                    </Button>
                  );
                })}
              </div>

              <OptionSelect<SortKey>
                ariaLabel="Sort documents"
                value={sortBy}
                onChange={setSortBy}
                size="sm"
                align="right"
                minMenuWidth="w-36"
                options={SORT_OPTIONS}
              />
            </div>
          )}

          {centerMode === 'documents' && collections.length > 0 && (
            <div
              role="group"
              aria-label="Collections (drop a document onto a folder to move it)"
              className="flex flex-wrap items-center gap-1.5 pt-0.5"
            >
              {collections.map((col) => {
                const isActive = collectionFilter === col.id;
                const isDropTarget = dragOverColId === col.id;
                const count = col.documentCount ?? collectionCounts.get(col.id) ?? 0;
                return (
                  <button
                    key={col.id}
                    type="button"
                    onClick={() => setCollectionFilter(isActive ? 'all' : col.id)}
                    onDragOver={(e) => {
                      if (!isInternalDocDrag(e)) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      if (dragOverColId !== col.id) setDragOverColId(col.id);
                    }}
                    onDragLeave={() => {
                      if (dragOverColId === col.id) setDragOverColId(null);
                    }}
                    onDrop={(e) => {
                      if (!isInternalDocDrag(e)) return;
                      e.preventDefault();
                      e.stopPropagation();
                      setDragOverColId(null);
                      const draggedId = e.dataTransfer.getData(COUNCIL_DOC_DRAG_MIME);
                      const doc = documents.find((d) => d.id === draggedId);
                      if (doc) {
                        void handleAssignCollection(doc, col.id);
                      }
                    }}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11.5px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                      isDropTarget
                        ? 'border-accent bg-accent-tint text-accent ring-1 ring-accent'
                        : isActive
                          ? 'border-border-strong bg-surface text-foreground shadow-xs font-medium'
                          : 'border-border bg-recessed/60 text-muted-foreground hover:text-foreground hover:bg-surface-raised'
                    }`}
                  >
                    <Folder className="w-3 h-3 shrink-0" aria-hidden="true" />
                    <span className="truncate max-w-[160px]">{col.name}</span>
                    <span className="font-mono text-[10px] opacity-70 tabular-nums">{count}</span>
                  </button>
                );
              })}
            </div>
          )}

          {newColOpen && centerMode === 'documents' && (
            <form onSubmit={handleCreateCollection} className="flex items-center gap-2 pt-0.5">
              <Input
                size="sm"
                type="text"
                autoFocus
                value={newColName}
                onChange={(e) => setNewColName(e.target.value)}
                placeholder="New collection name…"
                className="max-w-xs"
              />
              <Button type="submit" size="xs">
                <Check className="w-3 h-3" aria-hidden="true" />
                <span>Create</span>
              </Button>
              <Button variant="ghost" size="xs" onClick={() => { setNewColOpen(false); setNewColName(''); }}>
                Cancel
              </Button>
            </form>
          )}

          {renamingColId && centerMode === 'documents' && (
            <form onSubmit={handleRenameActiveCollection} className="flex items-center gap-2 pt-0.5">
              <Input
                size="sm"
                type="text"
                autoFocus
                value={renamingColName}
                onChange={(e) => setRenamingColName(e.target.value)}
                placeholder="Rename collection…"
                className="max-w-xs"
              />
              <Button type="submit" size="xs">Save</Button>
              <Button variant="ghost" size="xs" onClick={() => setRenamingColId(null)}>Cancel</Button>
            </form>
          )}

          {centerMode === 'documents' && selectedIds.size > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-surface-raised border border-border-strong text-[12px]">
              <span className="font-mono text-foreground tabular-nums">{selectedIds.size} selected</span>
              <div className="flex items-center gap-1.5">
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => {
                    onScopedDocIdsChange(Array.from(new Set([...scopedDocIds, ...Array.from(selectedIds)])));
                    setSelectedIds(new Set());
                  }}
                >
                  Scope to Chat &amp; Q&amp;A
                </Button>
                {confirmBatchDelete ? (
                  <div className="flex items-center gap-1.5">
                    <span className="text-signal-error text-[11.5px] font-medium">Delete {selectedIds.size} permanently?</span>
                    <Button variant="destructive" size="xs" disabled={batchDeleting} onClick={() => void handleBatchDelete()}>
                      {batchDeleting ? 'Deleting…' : 'Confirm'}
                    </Button>
                    <Button variant="outline" size="xs" onClick={() => setConfirmBatchDelete(false)}>
                      Cancel
                    </Button>
                  </div>
                ) : (
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => setConfirmBatchDelete(true)}
                    className="border-error-border bg-error-tint text-signal-error hover:bg-error-tint/80"
                  >
                    <Trash2 className="w-3 h-3" aria-hidden="true" />
                    <span>Delete Selected</span>
                  </Button>
                )}
                <Button variant="ghost" size="xs" onClick={() => setSelectedIds(new Set())}>
                  Clear
                </Button>
              </div>
            </div>
          )}
        </div>

        {centerMode === 'graph' ? (
          <Suspense fallback={<div className="flex-1 flex items-center justify-center gap-2 text-xs font-mono text-muted-foreground bg-surface" aria-busy="true"><Spinner size="xs" />Loading citation graph…</div>}>
            <CitationGraphView councilId={councilId} onNotice={onNotice} />
          </Suspense>
        ) : centerMode === 'alerts' ? (
          <Suspense fallback={<div className="flex-1 flex items-center justify-center gap-2 text-xs font-mono text-muted-foreground bg-surface" aria-busy="true"><Spinner size="xs" />Loading research alerts…</div>}>
            <ResearchAlertsPanel councilId={councilId} onNotice={onNotice} onUnreadCountChange={setUnreadAlertCount} />
          </Suspense>
        ) : centerMode === 'documents' ? (
          <div
            ref={docsVirtual.containerRef}
            onScroll={docsVirtual.onScroll}
            className="virtualized-scroller flex-1 min-h-0 overflow-y-auto"
          >
            {uploadingDrop && (
              <div className="mx-4 mt-3 p-3 rounded-lg bg-surface-raised border border-border flex items-center gap-2 text-[12px] text-foreground" aria-busy="true">
                <Spinner size="xs" />
                <span>Indexing dropped files into Global Library…</span>
              </div>
            )}
            {loadError && (
              <div className="px-4 pt-3">
                <ActionableErrorBanner
                  error={loadError}
                  fallbackMessage="Unable to load Global Library."
                  handlers={{ retry: () => void fetchLibrary(false, false) }}
                  onDismiss={() => setLoadError(null)}
                  testId="library-load-error"
                />
              </div>
            )}

            {!loading && filteredDocs.length === 0 ? (
              <div className="p-10 text-center space-y-3 max-w-md mx-auto mt-8">
                {isEmptyFolder ? (
                  <Folder className="w-7 h-7 mx-auto text-muted-foreground" aria-hidden="true" />
                ) : (
                  <BooksMethodIcon className="w-7 h-7 mx-auto text-muted-foreground" aria-hidden="true" />
                )}
                <h2 className="font-editorial text-[18px] font-medium text-foreground">
                  {isEmptyFolder
                    ? `“${activeCollection?.name}” is empty`
                    : documents.length === 0
                      ? 'Your Global Library is empty'
                      : 'No matching documents'}
                </h2>
                <p className="text-[13px] text-muted-foreground">
                  {isEmptyFolder
                    ? 'Drag files here, click Import, or assign existing documents to this collection.'
                    : documents.length === 0
                      ? 'Drop PDFs, DOCX, XLSX, or Markdown files here, or click Import to pull papers by DOI, arXiv, PMID, BibTeX, RIS, or Zotero.'
                      : 'No sources match your current search or filters.'}
                </p>
                <div className="pt-1 flex items-center justify-center gap-2">
                  {documents.length > 0 && hasActiveFilters && !isEmptyFolder ? (
                    <Button size="sm" onClick={handleClearFilters} data-testid="library-clear-filters-btn">
                      Clear filters
                    </Button>
                  ) : (
                    <>
                      <Button size="sm" onClick={() => setImportOpen(true)}>
                        <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{isEmptyFolder ? 'Import into Collection' : 'Import Sources'}</span>
                      </Button>
                      {isEmptyFolder && (
                        <Button variant="outline" size="sm" onClick={() => setCollectionFilter('all')}>
                          Browse All
                        </Button>
                      )}
                    </>
                  )}
                </div>
              </div>
            ) : (
              <div>
                {docsVirtual.topSpacerHeight > 0 && (
                  <div style={{ height: docsVirtual.topSpacerHeight }} aria-hidden="true" />
                )}
                <div className="divide-y divide-border">
                  {visibleFilteredDocs.map((doc) => (
                    <DocumentRow
                      key={doc.id}
                      doc={doc}
                      councilId={councilId}
                      isSelected={selectedIds.has(doc.id)}
                      isScoped={scopedSet.has(doc.id)}
                      isLinked={Boolean(councilId && (doc.linkedCouncilIds ?? []).includes(councilId))}
                      isActiveReader={readerFocus?.docId === doc.id}
                      isAddingTag={addingTagDocId === doc.id}
                      newTagValue={addingTagDocId === doc.id ? newTagValue : ''}
                      isConfirmDelete={confirmDeleteDocId === doc.id}
                      collections={collections}
                      actions={docActions}
                    />
                  ))}
                </div>
                {docsVirtual.bottomSpacerHeight > 0 && (
                  <div style={{ height: docsVirtual.bottomSpacerHeight }} aria-hidden="true" />
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3">
              {qaMessages.length === 0 ? (
                <div className="p-8 text-center space-y-2 max-w-md mx-auto mt-8">
                  <MessageAiIcon className="w-6 h-6 mx-auto text-muted-foreground" aria-hidden="true" />
                  <h2 className="font-editorial text-[17px] font-medium text-foreground">Ask your Global Library</h2>
                  <p className="text-[12.5px] text-muted-foreground">
                    Ask questions grounded in {scopedDocIds.length > 0 ? `${scopedDocIds.length} scoped documents` : `all ${documents.length} library documents`}. Click any{' '}
                    <span className="font-mono text-foreground">[C1] · p.4</span> citation chip to jump directly to the highlighted passage in the PDF reader.
                  </p>
                </div>
              ) : (
                qaMessages.map((msg) => (
                  <QaMessageCard
                    key={msg.id}
                    msg={msg}
                    onOpenCitation={openCitationInReader}
                    onAskInCouncilChat={onAskInCouncilChat}
                  />
                ))
              )}
              {qaError && (
                <ActionableErrorBanner
                  error={qaError}
                  fallbackMessage="Library Q&A failed."
                  onDismiss={() => setQaError(null)}
                  testId="library-qa-error"
                />
              )}
            </div>

            <form onSubmit={handleAskLibrary} className="shrink-0 p-3 border-t border-border bg-surface flex items-center gap-2">
              <Input
                type="text"
                value={qaInput}
                onChange={(e) => setQaInput(e.target.value)}
                placeholder={scopedDocIds.length > 0 ? `Ask across ${scopedDocIds.length} scoped docs…` : 'Ask a grounded question across your library…'}
                className="flex-1"
              />
              <Button type="submit" size="sm" disabled={qaAsking || !qaInput.trim()}>
                {qaAsking ? <Spinner size="xs" /> : <Send className="w-3.5 h-3.5" aria-hidden="true" />}
                <span>Ask</span>
              </Button>
            </form>
          </div>
        )}
      </div>

      {readerFocus && (
        <div data-testid="library-pdf-split-pane" className="w-full lg:w-[48%] xl:w-[50%] shrink-0 h-full min-h-0 flex flex-col border-l border-border bg-surface">
          <Suspense fallback={<div className="flex-1 flex items-center justify-center gap-2 text-xs font-mono text-muted-foreground" aria-busy="true"><Spinner size="xs" />Loading PDF viewer…</div>}>
            <PdfPassageViewer
              docId={readerFocus.docId}
              page={readerFocus.page ?? 1}
              highlight={readerHighlight}
              targetBbox={readerFocus.bbox ?? null}
              highlightCellText={readerFocus.text ?? null}
              textFallback={readerFallbackText}
              title={readerFocus.title || activeReaderDoc?.title || 'Document Reader'}
              docKind={activeReaderDoc?.kind ?? readerDetail?.kind}
              hasBinaryFile={activeReaderDoc?.hasFile ?? readerDetail?.hasFile}
              filename={activeReaderDoc?.filename ?? readerDetail?.filename}
              pages={readerDetail?.pages}
              chunks={readerDetail?.chunks}
              wordCount={activeReaderDoc?.wordCount ?? readerDetail?.wordCount}
              isScoped={Boolean(activeReaderDoc && scopedSet.has(activeReaderDoc.id))}
              onToggleScope={activeReaderDoc ? () => handleToggleScope(activeReaderDoc.id) : undefined}
              onChatWithDoc={activeReaderDoc ? () => ensureScopedAndAsk(activeReaderDoc.id, `Analyze and summarize "${activeReaderDoc.title}" with grounded citations.`) : undefined}
              onAskAboutSelection={activeReaderDoc ? (excerpt) => ensureScopedAndAsk(activeReaderDoc.id, `Regarding "${activeReaderDoc.title}":\n\n> ${excerpt}\n\nAnalyze this passage and verify its claims with grounded citations.`) : undefined}
              onClose={() => { setReaderFocus(null); onClearFocusCitation?.(); }}
              className="flex-1 min-h-0 border-0"
            />
          </Suspense>
        </div>
      )}

      <Suspense fallback={null}>
        <ImportSourcesModal
          open={importOpen}
          onClose={() => setImportOpen(false)}
          councilId={councilId}
          collections={collections}
          defaultCollectionId={activeCollectionId}
          onImported={handleImported}
        />
      </Suspense>
    </div>
  );
});

export default KnowledgeVaultView;
