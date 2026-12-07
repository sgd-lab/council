import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
} from 'react';
import {
  BookOpen,
  Check,
  CheckSquare,
  Edit3,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderPlus,
  Link2,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Square,
  Tag,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  councilClient,
  type LibraryCollection,
  type LibraryDocument,
  type LibraryDocumentDetail,
  type LibraryImportResult,
} from '../council/client';
import type { PdfBbox } from '../council/types';
import type { VaultAskMessage, VaultCitation } from '../council/ragCore';
import { CustomSelect } from './CustomSelect';

const PdfPassageViewer = lazy(() =>
  import('./PdfPassageViewer').then((m) => ({ default: m.PdfPassageViewer })),
);
const ImportSourcesModal = lazy(() =>
  import('./ImportSourcesModal').then((m) => ({ default: m.ImportSourcesModal })),
);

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
type CenterMode = 'documents' | 'qa';

const COUNCIL_DOC_DRAG_MIME = 'application/x-council-doc-id';
const UNFILED_DROP_KEY = '__unfiled__';

function isInternalDocDrag(e: DragEvent): boolean {
  return Array.from(e.dataTransfer.types).includes(COUNCIL_DOC_DRAG_MIME);
}

function formatAuthors(authors?: string[] | string): string {
  if (!authors) return '';
  if (typeof authors === 'string') return authors;
  if (authors.length === 0) return '';
  if (authors.length <= 2) return authors.join(', ');
  return `${authors[0]} et al.`;
}

function docDateMs(doc: LibraryDocument): number {
  const raw = doc.updatedAt || doc.createdAt || doc.addedAt;
  const parsed = raw ? Date.parse(raw) : 0;
  return Number.isFinite(parsed) ? parsed : 0;
}

function normalizeKindBucket(doc: LibraryDocument): 'pdf' | 'office' | 'text' {
  const k = (doc.kind || '').toLowerCase();
  const fn = (doc.filename || '').toLowerCase();
  if (k === 'pdf' || fn.endsWith('.pdf')) return 'pdf';
  if (
    k === 'docx' ||
    k === 'xlsx' ||
    k === 'pptx' ||
    fn.endsWith('.docx') ||
    fn.endsWith('.xlsx') ||
    fn.endsWith('.pptx')
  ) {
    return 'office';
  }
  return 'text';
}

export const KnowledgeVaultView = memo(function KnowledgeVaultView({
  councilId,
  scopedDocIds,
  onScopedDocIdsChange,
  onAskInCouncilChat,
  focusCitation,
  onClearFocusCitation,
  onLibraryChanged,
  onNotice,
}: KnowledgeVaultViewProps) {
  const [documents, setDocuments] = useState<LibraryDocument[]>([]);
  const [collections, setCollections] = useState<LibraryCollection[]>([]);
  const [allTags, setAllTags] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const hasLoadedOnceRef = useRef(false);
  const onLibraryChangedRef = useRef(onLibraryChanged);
  onLibraryChangedRef.current = onLibraryChanged;

  // Filters & sorting
  const [collectionFilter, setCollectionFilter] = useState<CollectionFilter>('all');
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [sortBy, setSortBy] = useState<SortKey>('recent');
  const [centerMode, setCenterMode] = useState<CenterMode>('documents');

  // Collections CRUD state
  const [newColOpen, setNewColOpen] = useState(false);
  const [newColName, setNewColName] = useState('');
  const [renamingColId, setRenamingColId] = useState<string | null>(null);
  const [renamingColName, setRenamingColName] = useState('');
  const [confirmDeleteColId, setConfirmDeleteColId] = useState<string | null>(null);

  // Selection & batch delete
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);
  const [batchDeleting, setBatchDeleting] = useState(false);
  const [confirmDeleteDocId, setConfirmDeleteDocId] = useState<string | null>(null);

  // Inline tag editor
  const [addingTagDocId, setAddingTagDocId] = useState<string | null>(null);
  const [newTagValue, setNewTagValue] = useState('');

  // Import modal & drag-drop upload
  const [importOpen, setImportOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [uploadingDrop, setUploadingDrop] = useState(false);

  // Internal card-to-folder drag-and-drop state
  const [draggingDocId, setDraggingDocId] = useState<string | null>(null);
  const [dropTargetColId, setDropTargetColId] = useState<string | null>(null);

  // Split-pane PDF / Passage Reader
  const [readerFocus, setReaderFocus] = useState<LibraryPassageFocus | null>(null);
  const [readerDetail, setReaderDetail] = useState<LibraryDocumentDetail | null>(null);

  // Library Q&A state
  const [qaMessages, setQaMessages] = useState<VaultAskMessage[]>([]);
  const [qaInput, setQaInput] = useState('');
  const [qaAsking, setQaAsking] = useState(false);
  const [qaError, setQaError] = useState<string | null>(null);

  const scopedSet = useMemo(() => new Set(scopedDocIds), [scopedDocIds]);

  const fetchLibrary = useCallback(async (silent = false, notifyParent = false) => {
    const isInitial = !hasLoadedOnceRef.current && !silent;
    if (isInitial) {
      setLoading(true);
    } else {
      setRefreshing(true);
    }
    setLoadError(null);
    try {
      const snap = await councilClient.getLibrary();
      const docs = snap.documents ?? [];
      setDocuments(docs);
      setCollections(snap.collections ?? []);
      const tagSet = new Set<string>(snap.tags ?? []);
      for (const d of docs) {
        for (const t of d.tags ?? []) tagSet.add(t);
      }
      setAllTags(Array.from(tagSet).sort((a, b) => a.localeCompare(b)));
      hasLoadedOnceRef.current = true;
      if (notifyParent) {
        onLibraryChangedRef.current?.(docs.length);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load Global Library.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void fetchLibrary(false, false);
  }, [fetchLibrary]);

  // React to external focusCitation (e.g. clicked from Report Studio)
  useEffect(() => {
    if (focusCitation && focusCitation.docId) {
      setReaderFocus(focusCitation);
    }
  }, [focusCitation]);

  // Load document detail for fallback text whenever readerFocus.docId changes
  useEffect(() => {
    if (!readerFocus?.docId) {
      setReaderDetail(null);
      return;
    }
    let cancelled = false;
    councilClient
      .getLibraryDocument(readerFocus.docId)
      .then((detail) => {
        if (!cancelled) setReaderDetail(detail);
      })
      .catch(() => {
        if (!cancelled) setReaderDetail(null);
      });
    return () => {
      cancelled = true;
    };
  }, [readerFocus?.docId]);

  const docById = useMemo(() => {
    const map = new Map<string, LibraryDocument>();
    for (const d of documents) map.set(d.id, d);
    return map;
  }, [documents]);

  const filteredDocs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return documents
      .filter((doc) => {
        if (collectionFilter === 'linked') {
          if (!councilId || !(doc.linkedCouncilIds ?? []).includes(councilId)) return false;
        } else if (collectionFilter === 'unfiled') {
          if ((doc.collectionIds ?? []).length > 0) return false;
        } else if (collectionFilter !== 'all') {
          if (!(doc.collectionIds ?? []).includes(collectionFilter)) return false;
        }
        if (activeTag && !(doc.tags ?? []).includes(activeTag)) return false;
        if (kindFilter !== 'all' && normalizeKindBucket(doc) !== kindFilter) return false;
        if (q) {
          const hay = [
            doc.title,
            doc.filename,
            doc.doi ?? '',
            formatAuthors(doc.authors),
            ...(doc.tags ?? []),
          ]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'title') return a.title.localeCompare(b.title);
        if (sortBy === 'year') return Number(b.year ?? 0) - Number(a.year ?? 0);
        if (sortBy === 'pages') return (b.pageCount ?? 0) - (a.pageCount ?? 0);
        return docDateMs(b) - docDateMs(a);
      });
  }, [documents, collectionFilter, councilId, activeTag, kindFilter, searchQuery, sortBy]);

  const linkedCount = useMemo(
    () =>
      councilId
        ? documents.filter((d) => (d.linkedCouncilIds ?? []).includes(councilId)).length
        : 0,
    [documents, councilId],
  );

  const unfiledCount = useMemo(
    () => documents.filter((d) => (d.collectionIds ?? []).length === 0).length,
    [documents],
  );

  const handleToggleScope = (docId: string) => {
    if (scopedSet.has(docId)) {
      onScopedDocIdsChange(scopedDocIds.filter((id) => id !== docId));
    } else {
      onScopedDocIdsChange([...scopedDocIds, docId]);
    }
  };

  const handleToggleLink = async (doc: LibraryDocument) => {
    if (!councilId) return;
    const isLinked = (doc.linkedCouncilIds ?? []).includes(councilId);
    try {
      const res = await councilClient.linkLibraryDocument(doc.id, councilId, !isLinked);
      setDocuments((prev) => prev.map((d) => (d.id === doc.id ? res.document : d)));
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : 'Unable to update project link.');
    }
  };

  const handleAddTag = async (doc: LibraryDocument, rawTag: string) => {
    const clean = rawTag.trim();
    if (!clean) return;
    const nextTags = Array.from(new Set([...(doc.tags ?? []), clean]));
    try {
      const res = await councilClient.updateLibraryDocument(doc.id, { tags: nextTags });
      setDocuments((prev) => prev.map((d) => (d.id === doc.id ? res.document : d)));
      setAllTags((prev) => Array.from(new Set([...prev, clean])).sort((a, b) => a.localeCompare(b)));
      setAddingTagDocId(null);
      setNewTagValue('');
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : 'Unable to add tag.');
    }
  };

  const handleRemoveTag = async (doc: LibraryDocument, tag: string) => {
    const nextTags = (doc.tags ?? []).filter((t) => t !== tag);
    try {
      const res = await councilClient.updateLibraryDocument(doc.id, { tags: nextTags });
      setDocuments((prev) => prev.map((d) => (d.id === doc.id ? res.document : d)));
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : 'Unable to remove tag.');
    }
  };

  const handleAssignCollection = async (
    doc: LibraryDocument,
    nextColId: string,
    folderLabel?: string,
  ) => {
    const nextIds = nextColId ? [nextColId] : [];
    try {
      const res = await councilClient.updateLibraryDocument(doc.id, { collectionIds: nextIds });
      setDocuments((prev) => {
        const next = prev.map((d) => (d.id === doc.id ? res.document : d));
        onLibraryChangedRef.current?.(next.length);
        return next;
      });
      if (folderLabel) {
        onNotice?.(`Moved "${doc.title}" to "${folderLabel}"`);
      }
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : 'Unable to move document.');
    }
  };

  const handleFolderDrop = (e: DragEvent, nextColId: string, folderLabel: string) => {
    if (!isInternalDocDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    setDropTargetColId(null);
    setDraggingDocId(null);
    const docId = e.dataTransfer.getData(COUNCIL_DOC_DRAG_MIME);
    if (!docId) return;
    const doc = docById.get(docId);
    if (!doc) return;
    void handleAssignCollection(doc, nextColId, folderLabel);
  };

  const handleCreateCollection = async (e: FormEvent) => {
    e.preventDefault();
    const name = newColName.trim();
    if (!name) return;
    try {
      const res = await councilClient.createLibraryCollection(name);
      setCollections((prev) => [...prev, res.collection]);
      setNewColName('');
      setNewColOpen(false);
      onLibraryChangedRef.current?.(documents.length);
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : 'Unable to create collection.');
    }
  };

  const handleRenameCollection = async (id: string) => {
    const name = renamingColName.trim();
    if (!name) {
      setRenamingColId(null);
      return;
    }
    try {
      const res = await councilClient.renameLibraryCollection(id, name);
      setCollections((prev) => prev.map((c) => (c.id === id ? res.collection : c)));
      setRenamingColId(null);
      onLibraryChangedRef.current?.(documents.length);
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : 'Unable to rename collection.');
    }
  };

  const handleDeleteCollection = async (id: string) => {
    try {
      await councilClient.deleteLibraryCollection(id);
      setCollections((prev) => prev.filter((c) => c.id !== id));
      if (collectionFilter === id) setCollectionFilter('all');
      setConfirmDeleteColId(null);
      await fetchLibrary(true, true);
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : 'Unable to delete collection.');
    }
  };

  const handleDeleteSingle = async (docId: string) => {
    try {
      await councilClient.deleteLibraryDocument(docId);
      setDocuments((prev) => {
        const next = prev.filter((d) => d.id !== docId);
        onLibraryChangedRef.current?.(next.length);
        return next;
      });
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(docId);
        return next;
      });
      if (scopedSet.has(docId)) {
        onScopedDocIdsChange(scopedDocIds.filter((id) => id !== docId));
      }
      if (readerFocus?.docId === docId) {
        setReaderFocus(null);
        onClearFocusCitation?.();
      }
      setConfirmDeleteDocId(null);
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : 'Unable to delete document.');
    }
  };

  const handleBatchDelete = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setBatchDeleting(true);
    try {
      await councilClient.batchDeleteLibraryDocuments(ids);
      const idSet = new Set(ids);
      setDocuments((prev) => {
        const next = prev.filter((d) => !idSet.has(d.id));
        onLibraryChangedRef.current?.(next.length);
        return next;
      });
      setSelectedIds(new Set());
      onScopedDocIdsChange(scopedDocIds.filter((id) => !idSet.has(id)));
      if (readerFocus && idSet.has(readerFocus.docId)) {
        setReaderFocus(null);
        onClearFocusCitation?.();
      }
      setConfirmBatchDelete(false);
      onNotice?.(`Deleted ${ids.length} document${ids.length === 1 ? '' : 's'} from Global Library.`);
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : 'Batch delete failed.');
    } finally {
      setBatchDeleting(false);
    }
  };

  const handleDropFiles = async (e: DragEvent) => {
    if (isInternalDocDrag(e)) return;
    e.preventDefault();
    setDragOver(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) return;
    setUploadingDrop(true);
    try {
      const res = await councilClient.uploadLibraryFiles(files, {
        councilId: councilId ?? undefined,
        collectionId:
          collectionFilter !== 'all' &&
          collectionFilter !== 'linked' &&
          collectionFilter !== 'unfiled'
            ? collectionFilter
            : undefined,
      });
      await fetchLibrary(true, true);
      onNotice?.(
        `Uploaded ${res.documents.length} file${res.documents.length === 1 ? '' : 's'} to Global Library.`,
      );
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : 'File upload failed.');
    } finally {
      setUploadingDrop(false);
    }
  };

  const handleImported = (_result: LibraryImportResult, summary: string) => {
    onNotice?.(summary);
    void fetchLibrary(true, true);
  };

  const handleAskLibrary = async (e: FormEvent) => {
    e.preventDefault();
    const q = qaInput.trim();
    if (!q || qaAsking) return;
    setQaAsking(true);
    setQaError(null);
    try {
      const res = await councilClient.askLibrary({
        question: q,
        scopedDocIds: scopedDocIds.length > 0 ? scopedDocIds : undefined,
        councilId: councilId ?? undefined,
        topK: 8,
      });
      setQaMessages((prev) => [...prev, res.message]);
      setQaInput('');
    } catch (err) {
      setQaError(err instanceof Error ? err.message : 'Library Q&A failed.');
    } finally {
      setQaAsking(false);
    }
  };

  const openCitationInReader = (
    cite: VaultCitation & {
      page?: number;
      bbox?: PdfBbox | [number, number, number, number];
      bboxes?: PdfBbox[];
    },
  ) => {
    const doc = docById.get(cite.docId);
    setReaderFocus({
      docId: cite.docId,
      page: cite.pageNumber || cite.page || 1,
      bbox: cite.bbox,
      bboxes: cite.bboxes,
      text: cite.quote,
      title: doc?.title || cite.docTitle,
    });
  };

  const readerFallbackText = useMemo(() => {
    if (!readerDetail?.pages?.length) return readerFocus?.text;
    return [...readerDetail.pages]
      .sort((a, b) => a.pageNumber - b.pageNumber)
      .map((p) => p.text)
      .join('\n\n');
  }, [readerDetail, readerFocus?.text]);

  const activeReaderDoc = readerFocus ? docById.get(readerFocus.docId) : null;
  const activeCollection = useMemo(
    () => collections.find((c) => c.id === collectionFilter) ?? null,
    [collections, collectionFilter],
  );
  const collectionSelectOptions = useMemo(
    () => [
      { value: '', label: 'Unfiled', icon: <Folder className="w-3 h-3" /> },
      ...collections.map((c) => ({
        value: c.id,
        label: c.name,
        icon: <Folder className="w-3 h-3" />,
      })),
    ],
    [collections],
  );

  return (
    <div
      data-testid="global-library-view"
      onDragOver={(e) => {
        if (isInternalDocDrag(e)) return;
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => void handleDropFiles(e)}
      className={`flex-1 min-h-0 h-full flex bg-desk overflow-hidden relative ${
        dragOver ? 'ring-2 ring-inset ring-accent' : ''
      }`}
    >
      {/* Left Collections & Tags Rail */}
      <aside className="hidden md:flex w-52 shrink-0 flex-col border-r border-hairline bg-paper overflow-y-auto p-3 space-y-4">
        <div className="space-y-1">
          <div className="flex items-center justify-between px-2 pb-1">
            <span className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-ink-muted">
              Library
            </span>
            <button
              type="button"
              onClick={() => setNewColOpen((v) => !v)}
              title="New Collection"
              className="p-1 rounded text-ink-muted hover:text-ink hover:bg-desk transition-colors"
            >
              <FolderPlus className="w-3.5 h-3.5" />
            </button>
          </div>

          {(
            [
              { id: 'all', label: 'All Documents', count: documents.length },
              ...(councilId
                ? [{ id: 'linked', label: 'Linked to Project', count: linkedCount }]
                : []),
              { id: 'unfiled', label: 'Unfiled', count: unfiledCount },
            ] as Array<{ id: CollectionFilter; label: string; count: number }>
          ).map((item) => {
            const active = collectionFilter === item.id;
            const isUnfiledTarget = item.id === 'unfiled';
            const isDropHover = isUnfiledTarget && dropTargetColId === UNFILED_DROP_KEY;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setCollectionFilter(item.id)}
                onDragOver={
                  isUnfiledTarget
                    ? (e) => {
                        if (!isInternalDocDrag(e)) return;
                        e.preventDefault();
                        e.stopPropagation();
                        e.dataTransfer.dropEffect = 'move';
                        setDropTargetColId(UNFILED_DROP_KEY);
                      }
                    : undefined
                }
                onDragLeave={
                  isUnfiledTarget
                    ? () =>
                        setDropTargetColId((prev) =>
                          prev === UNFILED_DROP_KEY ? null : prev,
                        )
                    : undefined
                }
                onDrop={
                  isUnfiledTarget ? (e) => handleFolderDrop(e, '', 'Unfiled') : undefined
                }
                className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-[12px] transition-all ${
                  isDropHover
                    ? 'ring-2 ring-accent bg-accent-tint/40 text-ink font-medium border border-transparent'
                    : active
                      ? 'bg-elevated text-ink font-medium border border-hairline-strong'
                      : 'text-ink-secondary hover:bg-desk hover:text-ink border border-transparent'
                }`}
              >
                <span className="truncate">{item.label}</span>
                <span className="font-mono tabular-nums text-[10.5px] text-ink-muted">
                  {item.count}
                </span>
              </button>
            );
          })}
        </div>

        {/* User Collections */}
        <div className="space-y-1">
          <div className="px-2 pb-0.5 font-mono text-[10.5px] uppercase tracking-[0.08em] text-ink-muted">
            Collections
          </div>

          {newColOpen && (
            <form onSubmit={handleCreateCollection} className="px-1 pb-1.5 flex items-center gap-1">
              <input
                type="text"
                autoFocus
                value={newColName}
                onChange={(e) => setNewColName(e.target.value)}
                placeholder="Collection name…"
                className="flex-1 min-w-0 px-2 py-1 text-[12px] rounded-md bg-desk border border-hairline-strong text-ink focus:outline-none focus:border-accent"
              />
              <button
                type="submit"
                aria-label="Create collection"
                className="p-1 rounded bg-ink text-paper"
              >
                <Check className="w-3 h-3" />
              </button>
            </form>
          )}

          {collections.length === 0 ? (
            <p className="px-2 text-[11.5px] text-ink-muted">No collections yet.</p>
          ) : (
            collections.map((col) => {
              const active = collectionFilter === col.id;
              const isDropHover = dropTargetColId === col.id;
              const count =
                col.documentCount ??
                documents.filter((d) => (d.collectionIds ?? []).includes(col.id)).length;
              return (
                <div
                  key={col.id}
                  onDragOver={(e) => {
                    if (!isInternalDocDrag(e)) return;
                    e.preventDefault();
                    e.stopPropagation();
                    e.dataTransfer.dropEffect = 'move';
                    setDropTargetColId(col.id);
                  }}
                  onDragLeave={() =>
                    setDropTargetColId((prev) => (prev === col.id ? null : prev))
                  }
                  onDrop={(e) => handleFolderDrop(e, col.id, col.name)}
                  className={`group flex items-center gap-1 px-2 py-1.5 rounded-lg text-[12px] transition-all ${
                    isDropHover
                      ? 'ring-2 ring-accent bg-accent-tint/40 text-ink font-medium border border-transparent'
                      : active
                        ? 'bg-elevated text-ink font-medium border border-hairline-strong'
                        : 'text-ink-secondary hover:bg-desk hover:text-ink border border-transparent'
                  }`}
                >
                  {renamingColId === col.id ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleRenameCollection(col.id);
                      }}
                      className="flex-1 flex items-center gap-1 min-w-0"
                    >
                      <input
                        type="text"
                        autoFocus
                        value={renamingColName}
                        onChange={(e) => setRenamingColName(e.target.value)}
                        onBlur={() => void handleRenameCollection(col.id)}
                        className="flex-1 min-w-0 px-1.5 py-0.5 text-[11.5px] rounded bg-paper border border-accent text-ink"
                      />
                    </form>
                  ) : confirmDeleteColId === col.id ? (
                    <div className="flex-1 flex items-center justify-between gap-1 text-[11px]">
                      <span className="text-signal-error truncate">Delete?</span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void handleDeleteCollection(col.id)}
                          className="px-1.5 py-0.5 rounded bg-signal-error text-white text-[10px]"
                        >
                          Yes
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteColId(null)}
                          className="px-1 py-0.5 text-ink-muted hover:text-ink text-[10px]"
                        >
                          No
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => setCollectionFilter(col.id)}
                        className="flex-1 min-w-0 flex items-center gap-1.5 text-left"
                      >
                        <Folder className="w-3.5 h-3.5 text-ink-muted shrink-0" />
                        <span className="truncate">{col.name}</span>
                      </button>
                      <span className="font-mono tabular-nums text-[10.5px] text-ink-muted group-hover:hidden">
                        {count}
                      </span>
                      <div className="hidden group-hover:flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setRenamingColId(col.id);
                            setRenamingColName(col.name);
                          }}
                          aria-label={`Rename ${col.name}`}
                          className="p-0.5 text-ink-muted hover:text-ink"
                        >
                          <Edit3 className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteColId(col.id)}
                          aria-label={`Delete ${col.name}`}
                          className="p-0.5 text-ink-muted hover:text-signal-error"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Tag Filter Cloud */}
        {allTags.length > 0 && (
          <div className="space-y-1.5 pt-2 border-t border-hairline">
            <div className="flex items-center justify-between px-2">
              <span className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-ink-muted">
                Tags
              </span>
              {activeTag && (
                <button
                  type="button"
                  onClick={() => setActiveTag(null)}
                  className="text-[10.5px] text-accent hover:underline"
                >
                  Clear
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-1 px-1">
              {allTags.map((tag) => {
                const active = activeTag === tag;
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setActiveTag(active ? null : tag)}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] border transition-colors ${
                      active
                        ? 'bg-ink text-paper border-ink'
                        : 'bg-desk text-ink-secondary border-hairline hover:border-ink-muted'
                    }`}
                  >
                    <Tag className="w-2.5 h-2.5" />
                    <span className="truncate max-w-[110px]">{tag}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </aside>

      {/* Center Library List / Q&A Pane */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {/* Clean Single-Hierarchy Top Library Bar */}
        <div className="shrink-0 border-b border-hairline bg-paper px-5 py-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <h2 className="font-editorial text-[18px] font-semibold tracking-[-0.015em] text-ink truncate">
                Knowledge Library
              </h2>
              <span className="font-mono text-[11px] text-ink-muted tabular-nums shrink-0">
                {documents.length} source{documents.length === 1 ? '' : 's'}
              </span>
              {scopedDocIds.length > 0 && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-accent-tint border border-accent/30 text-[11px] font-mono text-accent shrink-0">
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

            <div className="flex items-center gap-2 shrink-0">
              <div className="inline-flex p-0.5 rounded-lg bg-desk border border-hairline">
                <button
                  type="button"
                  onClick={() => setCenterMode('documents')}
                  className={`px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-colors ${
                    centerMode === 'documents'
                      ? 'bg-elevated text-ink shadow-xs'
                      : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  Documents
                </button>
                <button
                  type="button"
                  onClick={() => setCenterMode('qa')}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-colors ${
                    centerMode === 'qa'
                      ? 'bg-elevated text-ink shadow-xs'
                      : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  <Sparkles className="w-3 h-3" />
                  Library Q&amp;A
                </button>
              </div>

              <button
                type="button"
                onClick={() => void fetchLibrary(true, false)}
                title="Refresh library"
                aria-label="Refresh library"
                className="p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-recessed transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading || refreshing ? 'animate-spin' : ''}`} />
              </button>

              <button
                type="button"
                onClick={() => setImportOpen(true)}
                data-testid="library-import-btn"
                className="btn-ink inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-[12px] font-medium"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Import</span>
              </button>
            </div>
          </div>

          {centerMode === 'documents' && (
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-3.5 h-3.5 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  data-search-input="true"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search title, author, DOI, or tag…"
                  className="w-full pl-9 pr-8 py-1.5 rounded-xl bg-desk border border-hairline text-[12.5px] text-ink placeholder:text-ink-muted focus:outline-none focus:border-accent transition-colors"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear search"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-muted hover:text-ink"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {/* Subtle kind filter pills */}
              <div
                role="group"
                aria-label="Filter by document type"
                className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-desk border border-hairline"
              >
                {(
                  [
                    { id: 'all' as const, label: 'All' },
                    { id: 'pdf' as const, label: 'PDF' },
                    { id: 'office' as const, label: 'Office' },
                    { id: 'text' as const, label: 'Text' },
                  ] as const
                ).map((pill) => {
                  const active = kindFilter === pill.id;
                  return (
                    <button
                      key={pill.id}
                      type="button"
                      onClick={() => setKindFilter(pill.id)}
                      className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors ${
                        active
                          ? 'bg-elevated text-ink shadow-xs'
                          : 'text-ink-muted hover:text-ink'
                      }`}
                    >
                      {pill.label}
                    </button>
                  );
                })}
              </div>

              <CustomSelect<SortKey>
                ariaLabel="Sort documents"
                value={sortBy}
                onChange={setSortBy}
                size="sm"
                align="right"
                minMenuWidth="w-36"
                options={[
                  { value: 'recent', label: 'Recent' },
                  { value: 'title', label: 'Title A–Z' },
                  { value: 'year', label: 'Year' },
                  { value: 'pages', label: 'Pages' },
                ]}
              />
            </div>
          )}

          {/* Batch select bar */}
          {centerMode === 'documents' && selectedIds.size > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-elevated border border-hairline-strong text-[12px]">
              <span className="font-mono text-ink">
                {selectedIds.size} selected
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onScopedDocIdsChange(
                      Array.from(new Set([...scopedDocIds, ...Array.from(selectedIds)])),
                    );
                    setSelectedIds(new Set());
                  }}
                  className="btn-subtle px-2.5 py-1 rounded-md text-[11.5px]"
                >
                  Scope to Chat &amp; Q&amp;A
                </button>
                {confirmBatchDelete ? (
                  <div className="flex items-center gap-1.5">
                    <span className="text-signal-error text-[11.5px] font-medium">
                      Delete {selectedIds.size} permanently?
                    </span>
                    <button
                      type="button"
                      disabled={batchDeleting}
                      onClick={() => void handleBatchDelete()}
                      className="px-2.5 py-1 rounded-md bg-signal-error text-white text-[11.5px] font-medium"
                    >
                      {batchDeleting ? 'Deleting…' : 'Confirm'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmBatchDelete(false)}
                      className="btn-subtle px-2 py-1 rounded-md text-[11.5px]"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmBatchDelete(true)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-error-border bg-error-tint text-signal-error text-[11.5px] font-medium"
                  >
                    <Trash2 className="w-3 h-3" />
                    Delete Selected
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="text-ink-muted hover:text-ink text-[11.5px]"
                >
                  Clear
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Main Center Content */}
        {centerMode === 'documents' ? (
          <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-3">
            {uploadingDrop && (
              <div className="p-3 rounded-xl bg-elevated border border-hairline flex items-center gap-2 text-[12px] text-ink">
                <Loader2 className="w-4 h-4 animate-spin text-accent" />
                Indexing dropped files into Global Library…
              </div>
            )}

            {loadError && (
              <div className="p-3 rounded-xl bg-error-tint border border-error-border text-[12px] text-signal-error">
                {loadError}
              </div>
            )}

            {!loading && filteredDocs.length === 0 ? (
              <div className="paper-sheet rounded-2xl p-10 text-center space-y-3 max-w-lg mx-auto mt-6">
                {activeCollection && !searchQuery.trim() && !activeTag && kindFilter === 'all' ? (
                  <>
                    <Folder className="w-7 h-7 mx-auto text-ink-muted" />
                    <h3 className="font-editorial text-[18px] font-medium text-ink">
                      &ldquo;{activeCollection.name}&rdquo; is empty
                    </h3>
                    <p className="text-[13px] text-ink-secondary">
                      Drag files here, click Import, or assign existing documents to this folder from All Documents.
                    </p>
                    <div className="pt-2 flex items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => setImportOpen(true)}
                        className="btn-ink inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-[12.5px] font-medium"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        Import into Folder
                      </button>
                      <button
                        type="button"
                        onClick={() => setCollectionFilter('all')}
                        className="btn-subtle px-3.5 py-2 rounded-xl text-[12.5px] font-medium"
                      >
                        Browse All
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <BookOpen className="w-7 h-7 mx-auto text-ink-muted" />
                    <h3 className="font-editorial text-[18px] font-medium text-ink">
                      {documents.length === 0 ? 'Your Global Library is empty' : 'No matching documents'}
                    </h3>
                    <p className="text-[13px] text-ink-secondary">
                      {documents.length === 0
                        ? 'Drop PDFs, DOCX, XLSX, or Markdown files here, or click Import to pull papers by DOI, arXiv, PMID, BibTeX, RIS, or Zotero.'
                        : 'Try clearing your search query, collection filter, or active tag.'}
                    </p>
                    <div className="pt-2">
                      <button
                        type="button"
                        onClick={() => setImportOpen(true)}
                        className="btn-ink inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-[12.5px] font-medium"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        Import Sources
                      </button>
                    </div>
                  </>
                )}
              </div>
            ) : (
              filteredDocs.map((doc) => {
                const isSelected = selectedIds.has(doc.id);
                const isScoped = scopedSet.has(doc.id);
                const isLinked = Boolean(councilId && (doc.linkedCouncilIds ?? []).includes(councilId));
                const isActiveReader = readerFocus?.docId === doc.id;
                const bucket = normalizeKindBucket(doc);

                const isDragging = draggingDocId === doc.id;

                return (
                  <div
                    key={doc.id}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData(COUNCIL_DOC_DRAG_MIME, doc.id);
                      e.dataTransfer.effectAllowed = 'move';
                      setDraggingDocId(doc.id);
                    }}
                    onDragEnd={() => {
                      setDraggingDocId(null);
                      setDropTargetColId(null);
                    }}
                    onClick={(e) => {
                      const target = e.target as HTMLElement;
                      if (target.closest('button, input, select, a, form, [data-custom-select="true"]')) return;
                      setReaderFocus({
                        docId: doc.id,
                        page: 1,
                        title: doc.title,
                      });
                    }}
                    className={`rounded-2xl border p-4 bg-paper transition-all space-y-2 cursor-pointer ${
                      isDragging ? 'opacity-50 ring-1 ring-accent/50' : ''
                    } ${
                      isActiveReader
                        ? 'border-accent bg-accent-tint/20 shadow-xs'
                        : 'border-hairline hover:border-hairline-strong hover:bg-elevated/60'
                    }`}
                  >
                    <div className="flex items-start gap-2.5">
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedIds((prev) => {
                            const next = new Set(prev);
                            if (next.has(doc.id)) next.delete(doc.id);
                            else next.add(doc.id);
                            return next;
                          })
                        }
                        aria-label={`Select ${doc.title}`}
                        className="mt-0.5 text-ink-muted hover:text-ink shrink-0"
                      >
                        {isSelected ? (
                          <CheckSquare className="w-4 h-4 text-accent" />
                        ) : (
                          <Square className="w-4 h-4" />
                        )}
                      </button>

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setReaderFocus({
                                docId: doc.id,
                                page: 1,
                                title: doc.title,
                              })
                            }
                            className="text-left text-[13.5px] font-semibold text-ink hover:text-accent transition-colors truncate max-w-full"
                          >
                            {doc.title}
                          </button>
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-desk border border-hairline font-mono text-[10px] uppercase text-ink-muted">
                            {bucket === 'office' ? (
                              <FileSpreadsheet className="w-2.5 h-2.5" />
                            ) : (
                              <FileText className="w-2.5 h-2.5" />
                            )}
                            {doc.kind || bucket}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-ink-muted">
                          {formatAuthors(doc.authors) && <span>{formatAuthors(doc.authors)}</span>}
                          {doc.year && <span className="font-mono">{doc.year}</span>}
                          {doc.doi && <span className="font-mono text-[10.5px]">DOI:{doc.doi}</span>}
                          {doc.pageCount != null && doc.pageCount > 0 && (
                            <span className="font-mono tabular-nums">{doc.pageCount} pp</span>
                          )}
                          {doc.chunkCount != null && doc.chunkCount > 0 && (
                            <span className="font-mono tabular-nums">{doc.chunkCount} chunks</span>
                          )}
                        </div>

                        {/* Tags row */}
                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                          {(doc.tags ?? []).map((tag) => (
                            <span
                              key={tag}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-desk border border-hairline text-[10.5px] text-ink-secondary"
                            >
                              {tag}
                              <button
                                type="button"
                                onClick={() => void handleRemoveTag(doc, tag)}
                                aria-label={`Remove tag ${tag}`}
                                className="text-ink-muted hover:text-signal-error"
                              >
                                <X className="w-2.5 h-2.5" />
                              </button>
                            </span>
                          ))}

                          {addingTagDocId === doc.id ? (
                            <form
                              onSubmit={(e) => {
                                e.preventDefault();
                                void handleAddTag(doc, newTagValue);
                              }}
                              className="inline-flex items-center gap-1"
                            >
                              <input
                                type="text"
                                autoFocus
                                value={newTagValue}
                                onChange={(e) => setNewTagValue(e.target.value)}
                                onBlur={() => {
                                  if (!newTagValue.trim()) setAddingTagDocId(null);
                                }}
                                placeholder="tag…"
                                className="w-20 px-1.5 py-0.5 rounded bg-desk border border-accent text-[10.5px] text-ink focus:outline-none"
                              />
                              <button
                                type="submit"
                                className="text-[10px] px-1.5 py-0.5 rounded bg-ink text-paper"
                              >
                                Add
                              </button>
                            </form>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setAddingTagDocId(doc.id);
                                setNewTagValue('');
                              }}
                              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full border border-dashed border-hairline text-[10.5px] text-ink-muted hover:text-ink hover:border-ink-muted"
                            >
                              <Plus className="w-2.5 h-2.5" />
                              tag
                            </button>
                          )}

                          {collections.length > 0 && (
                            <CustomSelect
                              ariaLabel={`Collection for ${doc.title}`}
                              value={doc.collectionIds?.[0] ?? ''}
                              onChange={(val) => void handleAssignCollection(doc, val)}
                              options={collectionSelectOptions}
                              leadingIcon={<Folder className="w-3 h-3" />}
                              size="xs"
                              align="right"
                              minMenuWidth="w-44"
                              className="ml-auto"
                            />
                          )}
                        </div>
                      </div>

                      {/* Row actions */}
                      <div className="flex flex-wrap items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            setReaderFocus({
                              docId: doc.id,
                              page: 1,
                              title: doc.title,
                            })
                          }
                          className="btn-subtle px-2 py-1 rounded-md text-[11px] font-medium"
                        >
                          Read
                        </button>

                        <button
                          type="button"
                          onClick={() => handleToggleScope(doc.id)}
                          className={`px-2 py-1 rounded-md text-[11px] font-medium border transition-colors ${
                            isScoped
                              ? 'bg-amber-500/20 border-amber-500 text-ink'
                              : 'bg-desk border-hairline text-ink-muted hover:text-ink'
                          }`}
                          title="Scope this document to Chat & Library Q&A"
                        >
                          {isScoped ? 'Scoped' : 'Scope'}
                        </button>

                        {councilId && (
                          <button
                            type="button"
                            onClick={() => void handleToggleLink(doc)}
                            className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium border transition-colors ${
                              isLinked
                                ? 'bg-done-tint border-done-border text-signal-done'
                                : 'bg-desk border-hairline text-ink-muted hover:text-ink'
                            }`}
                            title="Link to current research project"
                          >
                            <Link2 className="w-3 h-3" />
                            <span>{isLinked ? 'Linked' : 'Link'}</span>
                          </button>
                        )}

                        {confirmDeleteDocId === doc.id ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void handleDeleteSingle(doc.id)}
                              className="px-2 py-1 rounded-md bg-signal-error text-white text-[11px]"
                            >
                              Delete
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteDocId(null)}
                              className="px-1.5 py-1 text-[11px] text-ink-muted"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteDocId(doc.id)}
                            aria-label={`Delete ${doc.title}`}
                            className="p-1 rounded-md text-ink-muted hover:text-signal-error transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        ) : (
          /* Grounded Library Q&A with clickable [C1] · p.4 amber bbox jumps */
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
              {qaMessages.length === 0 ? (
                <div className="paper-sheet rounded-2xl p-8 text-center space-y-2 max-w-lg mx-auto mt-6">
                  <MessageSquare className="w-6 h-6 mx-auto text-ink-muted" />
                  <h3 className="font-editorial text-[17px] font-medium text-ink">
                    Ask your Global Library
                  </h3>
                  <p className="text-[12.5px] text-ink-secondary">
                    Ask questions grounded in {scopedDocIds.length > 0 ? `${scopedDocIds.length} scoped documents` : `all ${documents.length} library documents`}. Click any <span className="font-mono text-ink">[C1] · p.4</span> citation chip to jump directly to the amber-highlighted passage in the PDF reader.
                  </p>
                </div>
              ) : (
                qaMessages.map((msg) => (
                  <div key={msg.id} className="paper-sheet rounded-2xl p-4 space-y-3">
                    <div className="text-[13px] font-semibold text-ink">{msg.question}</div>
                    <div className="text-[13px] text-ink-secondary whitespace-pre-wrap leading-relaxed">
                      {msg.answer}
                    </div>
                    {msg.citations && msg.citations.length > 0 && (
                      <div className="pt-2 border-t border-hairline flex flex-wrap gap-1.5">
                        {msg.citations.map((cite) => (
                          <button
                            key={`${msg.id}-${cite.citationKey}-${cite.chunkId}`}
                            type="button"
                            onClick={() => openCitationInReader(cite)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-[11.5px] font-mono text-ink transition-colors"
                            title={`${cite.docTitle} — ${cite.quote.slice(0, 120)}`}
                          >
                            <span className="font-semibold">[{cite.citationKey}]</span>
                            <span>· p.{cite.pageNumber}</span>
                            <span className="text-ink-muted truncate max-w-[140px]">
                              {cite.docTitle}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() =>
                          onAskInCouncilChat(
                            `Expand on this library finding with deep research: ${msg.question}`,
                          )
                        }
                        className="text-[11.5px] text-accent hover:underline"
                      >
                        Send to Council Research Chat →
                      </button>
                    </div>
                  </div>
                ))
              )}

              {qaError && (
                <div className="p-3 rounded-xl bg-error-tint border border-error-border text-[12px] text-signal-error">
                  {qaError}
                </div>
              )}
            </div>

            <form
              onSubmit={handleAskLibrary}
              className="shrink-0 p-3 border-t border-hairline bg-paper flex items-center gap-2"
            >
              <input
                type="text"
                value={qaInput}
                onChange={(e) => setQaInput(e.target.value)}
                placeholder={
                  scopedDocIds.length > 0
                    ? `Ask across ${scopedDocIds.length} scoped docs…`
                    : 'Ask a grounded question across your library…'
                }
                className="flex-1 px-3 py-2 rounded-xl bg-desk border border-hairline text-[13px] text-ink placeholder:text-ink-muted focus:outline-none focus:border-accent"
              />
              <button
                type="submit"
                disabled={qaAsking || !qaInput.trim()}
                className="btn-ink inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-[12.5px] font-medium disabled:opacity-50"
              >
                {qaAsking ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
                <span>Ask</span>
              </button>
            </form>
          </div>
        )}
      </div>

      {/* Right Split-Pane Interactive pdf.js Reader */}
      {readerFocus && (
        <div
          data-testid="library-pdf-split-pane"
          className="w-full lg:w-[48%] xl:w-[50%] shrink-0 h-full min-h-0 flex flex-col border-l border-hairline bg-desk"
        >
          <Suspense
            fallback={
              <div className="flex-1 flex items-center justify-center gap-2 text-xs font-mono text-ink-muted">
                <Loader2 className="w-4 h-4 animate-spin text-accent" />
                Loading PDF viewer…
              </div>
            }
          >
            <PdfPassageViewer
              docId={readerFocus.docId}
              page={readerFocus.page ?? 1}
              highlight={
                readerFocus.page || readerFocus.bbox || readerFocus.bboxes || readerFocus.text
                  ? {
                      page: readerFocus.page ?? 1,
                      bbox: readerFocus.bbox,
                      bboxes: readerFocus.bboxes,
                      text: readerFocus.text,
                    }
                  : null
              }
              textFallback={readerFallbackText}
              title={readerFocus.title || activeReaderDoc?.title || 'Document Reader'}
              docKind={activeReaderDoc?.kind ?? readerDetail?.kind}
              hasBinaryFile={activeReaderDoc?.hasFile ?? readerDetail?.hasFile}
              filename={activeReaderDoc?.filename ?? readerDetail?.filename}
              pages={readerDetail?.pages}
              chunks={readerDetail?.chunks}
              wordCount={activeReaderDoc?.wordCount ?? readerDetail?.wordCount}
              isScoped={Boolean(activeReaderDoc && scopedSet.has(activeReaderDoc.id))}
              onToggleScope={
                activeReaderDoc ? () => handleToggleScope(activeReaderDoc.id) : undefined
              }
              onChatWithDoc={
                activeReaderDoc
                  ? () => {
                      if (!scopedSet.has(activeReaderDoc.id)) {
                        onScopedDocIdsChange([...scopedDocIds, activeReaderDoc.id]);
                      }
                      onAskInCouncilChat(
                        `Analyze and summarize "${activeReaderDoc.title}" with grounded citations.`,
                      );
                    }
                  : undefined
              }
              onAskAboutSelection={
                activeReaderDoc
                  ? (excerpt) => {
                      if (!scopedSet.has(activeReaderDoc.id)) {
                        onScopedDocIdsChange([...scopedDocIds, activeReaderDoc.id]);
                      }
                      onAskInCouncilChat(
                        `Regarding "${activeReaderDoc.title}":\n\n> ${excerpt}\n\nAnalyze this passage and verify its claims with grounded citations.`,
                      );
                    }
                  : undefined
              }
              onClose={() => {
                setReaderFocus(null);
                onClearFocusCitation?.();
              }}
              className="flex-1 min-h-0 border-0"
            />
          </Suspense>
        </div>
      )}

      {/* 1-Click Multi-Source Import Modal */}
      <Suspense fallback={null}>
        <ImportSourcesModal
          open={importOpen}
          onClose={() => setImportOpen(false)}
          councilId={councilId}
          collections={collections}
          defaultCollectionId={
            collectionFilter !== 'all' &&
            collectionFilter !== 'linked' &&
            collectionFilter !== 'unfiled'
              ? collectionFilter
              : null
          }
          onImported={handleImported}
        />
      </Suspense>
    </div>
  );
});

export default KnowledgeVaultView;
