import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  FileText,
  Folder,
  Search,
  X,
} from 'lucide-react';
import { BrainResearchIcon } from './icons';
import type { LibraryCollection, LibraryDocument } from '../council/client';

/* ── Shared Composer Power-Up Utilities ─────────────────────────────────────── */

export const DRAFT_STORAGE_PREFIX = 'council.composerDraft.v1:';
export const DRAFT_QUOTA_EVENT = 'council:storage-quota-exceeded';

let quotaWarnedOnce = false;

export interface SaveDraftResult {
  ok: boolean;
  quotaExceeded: boolean;
}

function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: number };
  return (
    e.name === 'QuotaExceededError' ||
    e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    e.code === 22 ||
    e.code === 1014
  );
}

export function loadComposerDraft(scopeKey: string): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(`${DRAFT_STORAGE_PREFIX}${scopeKey}`) ?? '';
  } catch {
    return '';
  }
}

export function saveComposerDraft(scopeKey: string, value: string): SaveDraftResult {
  if (typeof window === 'undefined') return { ok: true, quotaExceeded: false };
  try {
    const key = `${DRAFT_STORAGE_PREFIX}${scopeKey}`;
    if (!value) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, value);
    }
    return { ok: true, quotaExceeded: false };
  } catch (err) {
    const quotaExceeded = isQuotaExceededError(err);
    if (quotaExceeded && !quotaWarnedOnce) {
      quotaWarnedOnce = true;
      window.dispatchEvent(
        new CustomEvent(DRAFT_QUOTA_EVENT, {
          detail: { scopeKey, message: 'Browser storage is full — drafts may not persist after refresh.' },
        }),
      );
    }
    return { ok: false, quotaExceeded };
  }
}

export function removeComposerDraft(scopeKey: string): void {
  if (typeof window === 'undefined' || !scopeKey) return;
  try {
    window.localStorage.removeItem(`${DRAFT_STORAGE_PREFIX}${scopeKey}`);
  } catch {
    // Ignore storage removal errors
  }
}

export interface DetectedIdentifier {
  raw: string;
  label: string;
  kind: 'DOI' | 'arXiv';
}

const DOI_REGEX = /\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/;
const ARXIV_URL_REGEX =
  /(?:https?:\/\/)?arxiv\.org\/(?:abs|pdf)\/(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})/i;
const ARXIV_PREFIX_REGEX = /\barxiv:\s*(\d{4}\.\d{4,5}(?:v\d+)?)\b/i;

export function detectSmartIdentifier(text: string): DetectedIdentifier | null {
  if (!text || text.length < 7) return null;
  const doiMatch = text.match(DOI_REGEX);
  if (doiMatch?.[1]) {
    const cleaned = doiMatch[1].replace(/[.,;)\]]+$/, '');
    if (cleaned.length >= 8) {
      return { raw: cleaned, label: cleaned, kind: 'DOI' };
    }
  }
  const arxivUrlMatch = text.match(ARXIV_URL_REGEX);
  if (arxivUrlMatch?.[1]) {
    return { raw: `arXiv:${arxivUrlMatch[1]}`, label: arxivUrlMatch[1], kind: 'arXiv' };
  }
  const arxivPrefixMatch = text.match(ARXIV_PREFIX_REGEX);
  if (arxivPrefixMatch?.[1]) {
    return { raw: `arXiv:${arxivPrefixMatch[1]}`, label: arxivPrefixMatch[1], kind: 'arXiv' };
  }
  return null;
}

export interface ActiveAtMention {
  query: string;
  start: number;
  end: number;
}

export function findActiveAtMention(text: string, cursorPos: number): ActiveAtMention | null {
  if (!text || cursorPos <= 0) return null;
  const uptoCursor = text.slice(0, cursorPos);
  const match = uptoCursor.match(/(?:^|\s)@([^\s@]*)$/);
  if (!match) return null;
  const query = match[1] ?? '';
  const start = cursorPos - query.length - 1;
  if (start < 0 || text[start] !== '@') return null;
  return { query, start, end: cursorPos };
}

export function formatDocBadge(doc: LibraryDocument): string {
  const filename = (doc.filename || '').toLowerCase();
  const mime = (doc.mimeType || '').toLowerCase();
  const kind = (doc.kind || '').toLowerCase();
  if (filename.endsWith('.pdf') || mime.includes('pdf') || kind === 'pdf') return 'PDF';
  if (filename.endsWith('.xlsx') || filename.endsWith('.xls') || mime.includes('spreadsheet')) return 'XLSX';
  if (filename.endsWith('.csv') || mime.includes('csv')) return 'CSV';
  if (filename.endsWith('.docx') || filename.endsWith('.doc') || mime.includes('word')) return 'DOCX';
  if (filename.endsWith('.md') || filename.endsWith('.markdown') || mime.includes('markdown')) return 'MD';
  if (filename.endsWith('.json') || mime.includes('json')) return 'JSON';
  if (filename.endsWith('.txt') || mime.includes('text/plain')) return 'TXT';
  return kind ? kind.slice(0, 4).toUpperCase() : 'DOC';
}

export function matchesDocumentQuery(
  doc: LibraryDocument,
  query: string,
  collectionNameById: Map<string, string>,
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if ((doc.title || '').toLowerCase().includes(q)) return true;
  if ((doc.filename || '').toLowerCase().includes(q)) return true;
  if ((doc.doi || '').toLowerCase().includes(q)) return true;
  if ((doc.kind || '').toLowerCase().includes(q)) return true;
  if (Array.isArray(doc.tags) && doc.tags.some((t) => t.toLowerCase().includes(q))) return true;
  if (Array.isArray(doc.authors)) {
    if (doc.authors.some((a) => a.toLowerCase().includes(q))) return true;
  } else if (typeof doc.authors === 'string' && doc.authors.toLowerCase().includes(q)) {
    return true;
  }
  if (Array.isArray(doc.collectionIds)) {
    for (const cid of doc.collectionIds) {
      const cname = collectionNameById.get(cid);
      if (cname && cname.toLowerCase().includes(q)) return true;
    }
  }
  return false;
}

/* ── InlineLibraryScopePopover Component ────────────────────────────────────── */

export interface InlineLibraryScopePopoverProps {
  documents: LibraryDocument[];
  collections: LibraryCollection[];
  scopedDocIds: string[];
  onScopedDocIdsChange: (nextIds: string[]) => void;
  onBack?: () => void;
  onClose?: () => void;
  onOpenFullLibrary?: () => void;
  onOpenDocument?: (doc: LibraryDocument) => void;
  className?: string;
}

const PAGE_SIZE = 5;

export const InlineLibraryScopePopover = memo(function InlineLibraryScopePopover({
  documents,
  collections,
  scopedDocIds,
  onScopedDocIdsChange,
  onBack,
  onClose,
  onOpenFullLibrary,
  onOpenDocument,
  className = '',
}: InlineLibraryScopePopoverProps) {
  const [query, setQuery] = useState('');
  const [folderFilter, setFolderFilter] = useState<'all' | 'unfiled' | string>('all');
  const [page, setPage] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const id = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(id);
  }, []);

  useEffect(() => {
    setPage(0);
    setShowAll(false);
  }, [query, folderFilter]);

  const scopedSet = useMemo(() => new Set(scopedDocIds), [scopedDocIds]);

  const collectionNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const col of collections) {
      map.set(col.id, col.name);
    }
    return map;
  }, [collections]);

  const unfiledCount = useMemo(
    () => documents.filter((d) => !d.collectionIds || d.collectionIds.length === 0).length,
    [documents],
  );

  const folderDocIds = useMemo(() => {
    if (folderFilter === 'all' || folderFilter === 'unfiled') return [];
    return documents
      .filter((d) => d.collectionIds?.includes(folderFilter))
      .map((d) => d.id);
  }, [documents, folderFilter]);

  const allFolderDocsScoped =
    folderDocIds.length > 0 && folderDocIds.every((id) => scopedSet.has(id));

  const filteredDocs = useMemo(() => {
    return documents.filter((doc) => {
      if (folderFilter === 'unfiled') {
        if (doc.collectionIds && doc.collectionIds.length > 0) return false;
      } else if (folderFilter !== 'all') {
        if (!doc.collectionIds?.includes(folderFilter)) return false;
      }
      return matchesDocumentQuery(doc, query, collectionNameById);
    });
  }, [documents, folderFilter, query, collectionNameById]);

  const totalPages = Math.max(1, Math.ceil(filteredDocs.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const visibleDocs = useMemo(() => {
    if (showAll) return filteredDocs;
    const start = safePage * PAGE_SIZE;
    return filteredDocs.slice(start, start + PAGE_SIZE);
  }, [filteredDocs, safePage, showAll]);

  const toggleDoc = (docId: string) => {
    if (scopedSet.has(docId)) {
      onScopedDocIdsChange(scopedDocIds.filter((id) => id !== docId));
    } else {
      onScopedDocIdsChange([...scopedDocIds, docId]);
    }
  };

  const handleToggleFolderScope = () => {
    if (folderDocIds.length === 0) return;
    if (allFolderDocsScoped) {
      const removeSet = new Set(folderDocIds);
      onScopedDocIdsChange(scopedDocIds.filter((id) => !removeSet.has(id)));
    } else {
      onScopedDocIdsChange(Array.from(new Set([...scopedDocIds, ...folderDocIds])));
    }
  };

  const rangeStart = filteredDocs.length === 0 ? 0 : showAll ? 1 : safePage * PAGE_SIZE + 1;
  const rangeEnd = showAll
    ? filteredDocs.length
    : Math.min(filteredDocs.length, (safePage + 1) * PAGE_SIZE);

  return (
    <div
      data-testid="inline-library-scope-popover"
      className={`w-80 max-w-[92vw] popover-surface rounded-xl overflow-hidden flex flex-col ${className}`}
    >
      {/* Header */}
      <div className="px-2.5 py-2 border-b border-hairline flex items-center justify-between gap-2 bg-desk/60">
        <div className="flex items-center gap-1.5 min-w-0">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              aria-label="Back to attach menu"
              data-testid="inline-scope-back-btn"
              className="w-6 h-6 rounded-md inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-recessed transition-colors shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
          <span className="text-[12px] font-semibold text-ink truncate">
            Scope library docs
          </span>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close scope picker"
            className="w-6 h-6 rounded-md inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-recessed transition-colors shrink-0"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        )}
      </div>

      {/* Live Search Input */}
      <div className="px-2.5 pt-2 pb-1.5">
        <div className="relative flex items-center">
          <Search
            className="w-3.5 h-3.5 text-ink-faint absolute left-2.5 pointer-events-none"
            aria-hidden="true"
          />
          <input
            ref={searchInputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search files by name, tag, author, or keyword…"
            data-testid="inline-scope-search-input"
            className="w-full h-8 pl-8 pr-7 rounded-lg bg-desk border border-hairline text-[12px] text-ink placeholder:text-ink-faint focus:outline-none focus:border-accent transition-colors"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear search"
              className="absolute right-2 text-ink-faint hover:text-ink"
            >
              <X className="w-3 h-3" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Compact Folder Filter Pills */}
      <div className="px-2.5 pb-2 flex items-center gap-1 overflow-x-auto no-scrollbar">
        <button
          type="button"
          onClick={() => setFolderFilter('all')}
          className={`px-2 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap transition-colors shrink-0 border ${
            folderFilter === 'all'
              ? 'bg-ink text-paper border-ink'
              : 'bg-desk text-ink-muted border-hairline hover:text-ink'
          }`}
        >
          All ({documents.length})
        </button>

        {unfiledCount > 0 && (
          <button
            type="button"
            onClick={() => setFolderFilter('unfiled')}
            className={`px-2 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap transition-colors shrink-0 border ${
              folderFilter === 'unfiled'
                ? 'bg-ink text-paper border-ink'
                : 'bg-desk text-ink-muted border-hairline hover:text-ink'
            }`}
          >
            Unfiled ({unfiledCount})
          </button>
        )}

        {collections.map((col) => {
          const count = documents.filter((d) => d.collectionIds?.includes(col.id)).length;
          const active = folderFilter === col.id;
          return (
            <button
              key={col.id}
              type="button"
              onClick={() => setFolderFilter(col.id)}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap transition-colors shrink-0 border ${
                active
                  ? 'bg-ink text-paper border-ink'
                  : 'bg-desk text-ink-muted border-hairline hover:text-ink'
              }`}
            >
              <Folder className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
              <span className="max-w-[110px] truncate">{col.name}</span>
              <span className="opacity-70 font-mono text-[10px]">{count}</span>
            </button>
          );
        })}
      </div>

      {/* 1-Click Scope Folder Bar when a specific folder is selected */}
      {folderFilter !== 'all' && folderFilter !== 'unfiled' && folderDocIds.length > 0 && (
        <div className="px-2.5 pb-1.5">
          <button
            type="button"
            onClick={handleToggleFolderScope}
            data-testid="inline-scope-folder-all-btn"
            className={`w-full px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium flex items-center justify-between gap-2 border transition-colors ${
              allFolderDocsScoped
                ? 'bg-accent-tint border-accent/40 text-accent'
                : 'bg-desk border-hairline text-ink hover:border-hairline-strong'
            }`}
          >
            <span className="inline-flex items-center gap-1.5 truncate">
              <BrainResearchIcon className="w-3 h-3 shrink-0" aria-hidden="true" />
              <span className="truncate">
                {allFolderDocsScoped
                  ? `Unscope folder (${folderDocIds.length})`
                  : `Scope folder (${folderDocIds.length})`}
              </span>
            </span>
            {allFolderDocsScoped && <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
          </button>
        </div>
      )}

      {/* Document List (strictly 5 at a time by default) */}
      <div
        className={`px-1.5 pb-1.5 space-y-0.5 ${showAll ? 'max-h-60 overflow-y-auto' : ''}`}
        data-testid="inline-scope-doc-list"
      >
        {filteredDocs.length === 0 ? (
          <div className="px-3 py-5 text-center text-[11.5px] text-ink-muted">
            {documents.length === 0
              ? 'No files in your Library yet.'
              : 'No matching files found.'}
          </div>
        ) : (
          visibleDocs.map((doc) => {
            const isScoped = scopedSet.has(doc.id);
            const badge = formatDocBadge(doc);
            const isSheet = badge === 'XLSX' || badge === 'CSV';
            const firstTag =
              query.trim() && Array.isArray(doc.tags)
                ? doc.tags.find((t) => t.toLowerCase().includes(query.trim().toLowerCase())) ??
                  doc.tags[0]
                : doc.tags?.[0];

            return (
              <div
                key={doc.id}
                data-testid={`inline-scope-row-${doc.id}`}
                className={`group flex items-center gap-2 px-2 py-1.5 rounded-lg transition-colors cursor-pointer ${
                  isScoped
                    ? 'bg-accent-tint/70 text-ink'
                    : 'hover:bg-desk text-ink-secondary hover:text-ink'
                }`}
                onClick={() => toggleDoc(doc.id)}
              >
                <span
                  aria-hidden="true"
                  className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 transition-colors ${
                    isScoped
                      ? 'bg-accent border-accent text-white'
                      : 'border-hairline-strong bg-paper group-hover:border-ink-muted'
                  }`}
                >
                  {isScoped && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                </span>

                {isSheet ? (
                  <FileSpreadsheet className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                ) : (
                  <FileText className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                )}

                <div className="min-w-0 flex-1">
                  <div className="text-[12px] font-medium text-ink truncate leading-tight">
                    {doc.title || doc.filename}
                  </div>
                  <div className="flex items-center gap-1.5 mt-0.5">
                    <span className="font-mono text-[9.5px] px-1 py-px rounded bg-desk border border-hairline text-ink-muted">
                      {badge}
                    </span>
                    {firstTag && (
                      <span className="text-[10px] text-ink-faint truncate max-w-[120px]">
                        #{firstTag}
                      </span>
                    )}
                  </div>
                </div>

                {onOpenDocument && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenDocument(doc);
                      onClose?.();
                    }}
                    title="Open document"
                    aria-label={`Open ${doc.title || doc.filename}`}
                    className="opacity-0 group-hover:opacity-100 w-5 h-5 rounded inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-paper transition-opacity shrink-0"
                  >
                    <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Pagination Bar (shown when > 5 matches) */}
      {filteredDocs.length > PAGE_SIZE && (
        <div className="px-2.5 py-1.5 border-t border-hairline/70 bg-desk/40 flex items-center justify-between gap-2 text-[10.5px] font-mono text-ink-muted">
          <span>
            Showing {rangeStart}–{rangeEnd} of {filteredDocs.length}
          </span>
          <div className="flex items-center gap-1">
            {!showAll ? (
              <>
                <button
                  type="button"
                  disabled={safePage === 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  aria-label="Previous 5 files"
                  className="w-5 h-5 rounded inline-flex items-center justify-center hover:bg-recessed disabled:opacity-35"
                >
                  <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={safePage >= totalPages - 1}
                  onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                  aria-label="Next 5 files"
                  className="w-5 h-5 rounded inline-flex items-center justify-center hover:bg-recessed disabled:opacity-35"
                >
                  <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowAll(true)}
                  className="ml-1 text-accent hover:underline font-sans font-medium"
                >
                  All
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setShowAll(false)}
                className="text-accent hover:underline font-sans font-medium"
              >
                Show 5
              </button>
            )}
          </div>
        </div>
      )}

      {/* Footer Bar */}
      <div className="px-2.5 py-2 border-t border-hairline bg-desk/60 flex items-center justify-between gap-2 text-[11.5px]">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-mono text-[11px] text-ink-secondary tabular-nums">
            {scopedDocIds.length} scoped
          </span>
          {scopedDocIds.length > 0 && (
            <button
              type="button"
              onClick={() => onScopedDocIdsChange([])}
              className="text-[11px] text-ink-muted hover:text-signal-error transition-colors"
            >
              Clear
            </button>
          )}
        </div>

        {onOpenFullLibrary && (
          <button
            type="button"
            onClick={() => {
              onClose?.();
              onOpenFullLibrary();
            }}
            data-testid="inline-scope-open-library-btn"
            className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-muted hover:text-ink transition-colors whitespace-nowrap"
          >
            <span>Open full Library</span>
            <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
});
