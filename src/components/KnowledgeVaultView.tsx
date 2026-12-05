import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
} from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUpRight,
  BookOpen,
  Check,
  ClipboardCopy,
  Database,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Layers,
  Loader2,
  Plus,
  Search,
  Send,
  Table2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { councilClient } from '../council/client';
import {
  VAULT_ACCEPT_ATTRIBUTE,
  type VaultAskMessage,
  type VaultCitation,
  type VaultDocumentDetail,
  type VaultDocumentKind,
  type VaultDocumentSummary,
  type VaultSearchHit,
  type VaultWorkspaceState,
} from '../council/ragCore';
import { COUNCIL_MOTION } from '../design/motion';

interface KnowledgeVaultViewProps {
  councilId: string;
  vault: VaultWorkspaceState | null;
  onVaultUpdated: (vault: VaultWorkspaceState) => void;
  onAskInCouncilChat?: (prompt: string) => void;
}

type InspectorTab = 'rag' | 'ocr' | 'chunks';
type RagQueryMode = 'ask' | 'search';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getKindLabel(kind: VaultDocumentKind): string {
  switch (kind) {
    case 'pdf':
      return 'PDF';
    case 'docx':
      return 'DOCX';
    case 'xlsx':
      return 'XLSX';
    case 'pptx':
      return 'PPTX';
    case 'image':
      return 'IMG';
    case 'csv':
      return 'CSV';
    case 'json':
      return 'JSON';
    case 'markdown':
      return 'MD';
    default:
      return 'TXT';
  }
}

function DocumentKindIcon({
  kind,
  className = 'w-4 h-4',
}: {
  kind: VaultDocumentKind;
  className?: string;
}) {
  if (kind === 'xlsx' || kind === 'csv') {
    return <FileSpreadsheet className={className} aria-hidden="true" />;
  }
  if (kind === 'image') return <ImageIcon className={className} aria-hidden="true" />;
  return <FileText className={className} aria-hidden="true" />;
}

/**
 * Safely highlights matched query terms in plain text using React <mark> nodes (no raw HTML).
 */
function HighlightedText({ text, terms }: { text: string; terms: string[] }) {
  if (!terms.length) return <>{text}</>;
  const escaped = terms
    .filter((t) => t.length >= 2)
    .slice(0, 10)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!escaped.length) return <>{text}</>;
  const regex = new RegExp(`(${escaped.join('|')})`, 'gi');
  const parts = text.split(regex);
  return (
    <>
      {parts.map((part, idx) =>
        idx % 2 === 1 ? (
          <mark
            key={idx}
            className="bg-warn-tint text-ink px-0.5 rounded-xs font-medium border border-warn-border/60"
          >
            {part}
          </mark>
        ) : (
          <span key={idx}>{part}</span>
        ),
      )}
    </>
  );
}

/**
 * Renders grounded RAG answer Markdown cleanly with clickable [C1], [C2] citation buttons.
 */
const GroundedAnswerProse = memo(function GroundedAnswerProse({
  answer,
  citations,
  onSelectCitation,
}: {
  answer: string;
  citations: VaultCitation[];
  onSelectCitation: (citation: VaultCitation) => void;
}) {
  const citationByKey = useMemo(
    () => new Map(citations.map((c) => [c.citationKey.toUpperCase(), c])),
    [citations],
  );

  const renderInline = (line: string) => {
    const tokens = line.split(/(\[C\d+\]|\*\*[^*]+\*\*|`[^`]+`)/g);
    return tokens.map((tok, i) => {
      if (/^\[C\d+\]$/i.test(tok)) {
        const key = tok.slice(1, -1).toUpperCase();
        const cit = citationByKey.get(key);
        if (!cit) {
          return (
            <span key={i} className="font-mono text-[11px] text-ink-muted">
              {tok}
            </span>
          );
        }
        return (
          <button
            key={i}
            type="button"
            onClick={() => onSelectCitation(cit)}
            title={`${cit.docTitle} · Page ${cit.pageNumber}`}
            className="inline-flex items-baseline mx-0.5 px-1.5 py-0.5 rounded bg-accent-tint hover:bg-ink hover:text-paper text-accent border border-hairline font-mono text-[11px] font-semibold transition-colors cursor-pointer"
          >
            {key} · p.{cit.pageNumber}
          </button>
        );
      }
      if (tok.startsWith('**') && tok.endsWith('**')) {
        return (
          <strong key={i} className="font-semibold text-ink">
            {tok.slice(2, -2)}
          </strong>
        );
      }
      if (tok.startsWith('`') && tok.endsWith('`')) {
        return (
          <code key={i} className="font-mono text-[12px] bg-recessed px-1 py-0.5 rounded text-ink">
            {tok.slice(1, -1)}
          </code>
        );
      }
      return <span key={i}>{tok}</span>;
    });
  };

  const blocks = answer.split(/\n{2,}/).filter((b) => b.trim().length > 0);
  return (
    <div className="space-y-3 text-[13.5px] leading-[1.7] text-ink-secondary">
      {blocks.map((block, idx) => {
        const trimmed = block.trim();
        const lines = trimmed.split('\n');
        // Render bullet list blocks cleanly
        if (lines.every((l) => /^[-*•]\s+/.test(l.trim()))) {
          return (
            <ul key={idx} className="list-disc pl-5 space-y-1.5">
              {lines.map((l, li) => (
                <li key={li}>{renderInline(l.trim().replace(/^[-*•]\s+/, ''))}</li>
              ))}
            </ul>
          );
        }
        // Render compact Markdown tables safely
        if (
          lines.length >= 2 &&
          lines[0].trim().startsWith('|') &&
          /^\|[\s:|-]+\|$/.test(lines[1].trim())
        ) {
          const parseRow = (row: string) =>
            row
              .trim()
              .replace(/^\|/, '')
              .replace(/\|$/, '')
              .split('|')
              .map((c) => c.trim());
          const headers = parseRow(lines[0]);
          const bodyRows = lines
            .slice(2)
            .filter((l) => l.trim().startsWith('|'))
            .map(parseRow);
          return (
            <div key={idx} className="overflow-x-auto border border-hairline rounded-xl bg-paper">
              <table className="w-full text-left border-collapse text-[12.5px]">
                <thead>
                  <tr className="border-b border-hairline bg-desk">
                    {headers.map((h, hi) => (
                      <th key={hi} className="px-3 py-2 font-semibold text-ink whitespace-nowrap">
                        {renderInline(h)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {bodyRows.map((row, ri) => (
                    <tr key={ri}>
                      {headers.map((_, ci) => (
                        <td
                          key={ci}
                          className="px-3 py-2 text-ink-secondary font-mono tabular-nums text-[12px]"
                        >
                          {renderInline(row[ci] ?? '')}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        return (
          <p key={idx} className="whitespace-pre-wrap">
            {renderInline(trimmed)}
          </p>
        );
      })}
    </div>
  );
});

export const KnowledgeVaultView = memo(function KnowledgeVaultView({
  councilId,
  vault,
  onVaultUpdated,
  onAskInCouncilChat,
}: KnowledgeVaultViewProps) {
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('rag');
  const [queryMode, setQueryMode] = useState<RagQueryMode>('ask');
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [activeDocDetail, setActiveDocDetail] = useState<VaultDocumentDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [activePageNumber, setActivePageNumber] = useState<number>(1);
  const [ocrFilter, setOcrFilter] = useState('');

  // Document scoping checkboxes (empty = all documents)
  const [scopedDocIds, setScopedDocIds] = useState<string[]>([]);

  // Upload & Paste states
  const [isDragging, setIsDragging] = useState(false);
  const [uploadingFiles, setUploadingFiles] = useState<string[]>([]);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [showPastePanel, setShowPastePanel] = useState(false);
  const [pasteTitle, setPasteTitle] = useState('');
  const [pasteFormat, setPasteFormat] = useState<'markdown' | 'csv' | 'json' | 'text'>('markdown');
  const [pasteContent, setPasteContent] = useState('');
  const [pasteSubmitting, setPasteSubmitting] = useState(false);

  // RAG Q&A & Hybrid Search state
  const [queryText, setQueryText] = useState('');
  const [queryBusy, setQueryBusy] = useState(false);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<{
    query: string;
    usedVectorSearch: boolean;
    totalIndexedChunks: number;
    hits: VaultSearchHit[];
  } | null>(null);
  const [activeAskMessage, setActiveAskMessage] = useState<VaultAskMessage | null>(null);
  const [copiedTableId, setCopiedTableId] = useState<string | null>(null);
  const [deletingDocId, setDeletingDocId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const documents = vault?.documents ?? [];
  const scopedDocSet = useMemo(() => new Set(scopedDocIds), [scopedDocIds]);

  // Select first document by default when documents load
  useEffect(() => {
    if (documents.length === 0) {
      setSelectedDocId(null);
      setActiveDocDetail(null);
      return;
    }
    if (!selectedDocId || !documents.some((d) => d.id === selectedDocId)) {
      setSelectedDocId(documents[0].id);
    }
  }, [documents, selectedDocId]);

  // Sync latest saved Q&A when switching council
  useEffect(() => {
    setScopedDocIds([]);
    setSearchResults(null);
    setActiveAskMessage(vault?.recentQueries?.[0] ?? null);
  }, [councilId]);

  // Load full OCR + chunks detail whenever selectedDocId changes
  useEffect(() => {
    if (!selectedDocId) return;
    let cancelled = false;
    setLoadingDetail(true);
    councilClient
      .getVaultDocument(councilId, selectedDocId)
      .then((detail) => {
        if (!cancelled) {
          setActiveDocDetail(detail);
          setActivePageNumber((prev) =>
            detail.pages.some((p) => p.pageNumber === prev)
              ? prev
              : detail.pages[0]?.pageNumber ?? 1,
          );
        }
      })
      .catch(() => {
        if (!cancelled) setActiveDocDetail(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });
    return () => {
      cancelled = true;
    };
  }, [councilId, selectedDocId]);

  const handleFilesSelected = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;

      setUploadError(null);
      setUploadNotice(null);
      setUploadingFiles(files.map((f) => f.name));

      try {
        const res = await councilClient.uploadVaultFiles(councilId, files);
        onVaultUpdated(res.vault);
        if (res.documents.length > 0) {
          const newest = res.documents[0];
          setSelectedDocId(newest.id);
          setActiveDocDetail(newest);
          setActivePageNumber(newest.pages[0]?.pageNumber ?? 1);
          setInspectorTab('ocr');
          setUploadNotice(
            `Indexed ${res.documents.length} document${res.documents.length === 1 ? '' : 's'} (${res.documents.reduce((s, d) => s + d.chunkCount, 0)} semantic chunks, ${res.documents.reduce((s, d) => s + d.tableCount, 0)} tables).`,
          );
        }
        if (res.errors.length > 0) {
          setUploadError(res.errors.map((e) => `${e.filename}: ${e.error}`).join(' · '));
        }
      } catch (err) {
        setUploadError(err instanceof Error ? err.message : 'Upload failed.');
      } finally {
        setUploadingFiles([]);
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    },
    [councilId, onVaultUpdated],
  );

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files?.length) {
      void handleFilesSelected(e.dataTransfer.files);
    }
  };

  const handlePasteSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!pasteContent.trim()) {
      setUploadError('Paste report text, CSV rows, or JSON data before indexing.');
      return;
    }
    setUploadError(null);
    setUploadNotice(null);
    setPasteSubmitting(true);
    try {
      const res = await councilClient.pasteVaultDocument(councilId, {
        title: pasteTitle.trim() || 'Pasted Research Note',
        content: pasteContent.trim(),
        format: pasteFormat,
      });
      onVaultUpdated(res.vault);
      setSelectedDocId(res.document.id);
      setActiveDocDetail(res.document);
      setInspectorTab('ocr');
      setPasteTitle('');
      setPasteContent('');
      setShowPastePanel(false);
      setUploadNotice(
        `Indexed "${res.document.title}" (${res.document.chunkCount} chunks · ${res.document.tableCount} tables).`,
      );
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Unable to index pasted data.');
    } finally {
      setPasteSubmitting(false);
    }
  };

  const handleDeleteDoc = async (doc: VaultDocumentSummary) => {
    setDeletingDocId(doc.id);
    setUploadError(null);
    try {
      const res = await councilClient.deleteVaultDocument(councilId, doc.id);
      onVaultUpdated(res.vault);
      setScopedDocIds((prev) => prev.filter((id) => id !== doc.id));
      if (selectedDocId === doc.id) {
        setSelectedDocId(res.vault.documents[0]?.id ?? null);
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Unable to delete document.');
    } finally {
      setDeletingDocId(null);
    }
  };

  const toggleScopeDoc = (docId: string) => {
    setScopedDocIds((prev) =>
      prev.includes(docId) ? prev.filter((id) => id !== docId) : [...prev, docId],
    );
  };

  const handleRunQuery = async (e?: FormEvent, overrideQuery?: string) => {
    e?.preventDefault();
    const cleaned = (overrideQuery ?? queryText).trim();
    if (!cleaned) {
      setQueryError('Enter a question or semantic search query first.');
      return;
    }
    setQueryText(cleaned);
    setQueryError(null);
    setQueryBusy(true);
    try {
      if (queryMode === 'search') {
        const res = await councilClient.searchVault(councilId, {
          query: cleaned,
          topK: 10,
          scopedDocIds: scopedDocIds.length > 0 ? scopedDocIds : undefined,
        });
        setSearchResults(res);
      } else {
        const res = await councilClient.askVault(councilId, {
          question: cleaned,
          topK: 10,
          scopedDocIds: scopedDocIds.length > 0 ? scopedDocIds : undefined,
        });
        setActiveAskMessage(res.message);
        onVaultUpdated(res.vault);
      }
    } catch (err) {
      setQueryError(err instanceof Error ? err.message : 'Query failed.');
    } finally {
      setQueryBusy(false);
    }
  };

  const handleJumpToCitation = useCallback((docId: string, pageNumber: number) => {
    setSelectedDocId(docId);
    setActivePageNumber(pageNumber);
    setInspectorTab('ocr');
  }, []);

  const handleCopyTableCsv = async (tableId: string, headers: string[], rows: string[][]) => {
    const csvCell = (val: string) => `"${String(val ?? '').replace(/"/g, '""')}"`;
    const csv = [
      headers.map(csvCell).join(','),
      ...rows.map((r) => r.map(csvCell).join(',')),
    ].join('\n');
    try {
      await navigator.clipboard.writeText(csv);
      setCopiedTableId(tableId);
      window.setTimeout(
        () => setCopiedTableId((prev) => (prev === tableId ? null : prev)),
        1800,
      );
    } catch {
      // Ignore clipboard restriction
    }
  };

  const suggestedQuestions = useMemo(() => {
    if (documents.length === 0) return [];
    if (
      documents.some((d) => d.id === 'doc-ferc2026') &&
      documents.some((d) => d.id === 'doc-entsoe26')
    ) {
      return [
        'Compare US ISO queue waits (PJM, MISO, ERCOT) against European flexible AI connection timelines.',
        'What transformer lead-time bottlenecks and SMR commissioning dates are verified in the filings?',
        'How much peak substation relief and tariff savings did ENTSO-E pilots achieve?',
      ];
    }
    const first = documents[0];
    return [
      `Summarize the headline quantitative metrics and key conclusions in "${first.title}".`,
      `Extract all methodological limitations, risks, or caveats across the uploaded documents.`,
      `Cross-compare every numerical table and date indexed in the Knowledge Vault.`,
    ];
  }, [documents]);

  const activePage = useMemo(() => {
    if (!activeDocDetail) return null;
    return (
      activeDocDetail.pages.find((p) => p.pageNumber === activePageNumber) ??
      activeDocDetail.pages[0] ??
      null
    );
  }, [activeDocDetail, activePageNumber]);

  const historyQueries = vault?.recentQueries ?? [];

  return (
    <div className="max-w-6xl mx-auto px-5 sm:px-8 py-7 space-y-6" data-testid="knowledge-vault-view">
      {/* Masthead & Primary Upload Controls */}
      <section className="paper-sheet rounded-2xl p-6 sm:p-7 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="min-w-0 space-y-1.5">
            <div className="text-[11.5px] font-mono text-ink-muted flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span>Multimodal OCR · Gemini 4 Hydrogen</span>
              <span aria-hidden="true">·</span>
              <span>Hybrid Vector + BM25 RAG · Gemini Embedding 2</span>
            </div>
            <h1 className="font-editorial text-[26px] sm:text-[30px] font-medium tracking-[-0.025em] text-ink leading-[1.16]">
              Research Knowledge Vault
            </h1>
            <p className="text-[13.5px] text-ink-secondary leading-relaxed max-w-2xl">
              Upload PDFs, Word reports, Excel sheets, PowerPoint decks, scanned figures, or
              structured datasets. Every document is OCR-parsed, table-extracted, semantically
              indexed, and automatically cited during Council research.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={VAULT_ACCEPT_ATTRIBUTE}
              onChange={(e) => {
                if (e.target.files?.length) void handleFilesSelected(e.target.files);
              }}
              className="hidden"
              data-testid="vault-file-input"
            />
            <motion.button
              type="button"
              whileTap={COUNCIL_MOTION.tactileTap}
              onClick={() => setShowPastePanel((v) => !v)}
              className="btn-subtle inline-flex items-center gap-1.5 px-3.5 py-2 text-[12.5px] font-medium rounded-xl whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              Paste Data
            </motion.button>
            <motion.button
              type="button"
              whileTap={COUNCIL_MOTION.tactileTap}
              onClick={() => fileInputRef.current?.click()}
              disabled={uploadingFiles.length > 0}
              className="btn-ink inline-flex items-center gap-1.5 px-4 py-2 text-[12.5px] font-medium rounded-xl whitespace-nowrap disabled:opacity-50"
              data-testid="vault-upload-btn"
            >
              {uploadingFiles.length > 0 ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Upload className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              {uploadingFiles.length > 0 ? 'Parsing & Indexing…' : 'Upload Files'}
            </motion.button>
          </div>
        </div>

        {/* Clean Unboxed Hairline KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-4 border-t border-hairline">
          <div>
            <div className="text-[12px] text-ink-muted">Indexed Documents</div>
            <div className="font-mono tabular-nums text-[22px] font-semibold text-ink mt-0.5">
              {documents.length}
            </div>
          </div>
          <div>
            <div className="text-[12px] text-ink-muted">OCR Pages Parsed</div>
            <div className="font-mono tabular-nums text-[22px] font-semibold text-ink mt-0.5">
              {vault?.totalPages ?? 0}
            </div>
          </div>
          <div>
            <div className="text-[12px] text-ink-muted">Semantic Chunks</div>
            <div className="font-mono tabular-nums text-[22px] font-semibold text-ink mt-0.5">
              {vault?.totalChunks ?? 0}
              {(vault?.totalEmbeddedChunks ?? 0) > 0 && (
                <span className="text-[12px] font-normal text-signal-done ml-1.5">
                  ({vault?.totalEmbeddedChunks} vector)
                </span>
              )}
            </div>
          </div>
          <div>
            <div className="text-[12px] text-ink-muted">Extracted Tables</div>
            <div className="font-mono tabular-nums text-[22px] font-semibold text-ink mt-0.5">
              {vault?.totalTables ?? 0}
            </div>
          </div>
        </div>

        {/* Drag-and-Drop Ingestion Strip */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          onClick={() => {
            if (uploadingFiles.length === 0) fileInputRef.current?.click();
          }}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          className={`rounded-xl border border-dashed px-5 py-4 transition-colors cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
            isDragging
              ? 'border-accent bg-accent-tint/70'
              : 'border-hairline-strong bg-desk hover:border-ink/40 hover:bg-paper'
          }`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <Upload className="w-4 h-4 text-ink-secondary shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-ink">
                {uploadingFiles.length > 0
                  ? `Running Gemini 4 Hydrogen OCR & semantic chunking on ${uploadingFiles.join(', ')}…`
                  : 'Drop research files here or click to browse'}
              </div>
              <div className="text-[12px] text-ink-muted">
                PDF · DOCX · XLSX · PPTX · PNG/JPG/WEBP · Markdown · CSV · JSON · TXT (up to 25 MB,
                5 files per batch)
              </div>
            </div>
          </div>
          {uploadingFiles.length > 0 && (
            <Loader2 className="w-4 h-4 text-accent animate-spin shrink-0" aria-hidden="true" />
          )}
        </div>

        {/* Feedback Alerts */}
        <AnimatePresence initial={false}>
          {uploadNotice && (
            <motion.div
              key="upload-notice"
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={COUNCIL_MOTION.springSnappy}
              className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-xl bg-done-tint border border-done-border text-[12.5px] text-signal-done"
            >
              <span>{uploadNotice}</span>
              <button
                type="button"
                onClick={() => setUploadNotice(null)}
                aria-label="Dismiss notice"
                className="hover:opacity-75 transition-opacity"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </motion.div>
          )}
          {uploadError && (
            <motion.div
              key="upload-error"
              role="alert"
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={COUNCIL_MOTION.springSnappy}
              className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-xl bg-error-tint border border-error-border text-[12.5px] text-signal-error"
            >
              <span>{uploadError}</span>
              <button
                type="button"
                onClick={() => setUploadError(null)}
                aria-label="Dismiss error"
                className="hover:opacity-75 transition-opacity"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Inline Paste Data Form */}
        <AnimatePresence initial={false}>
          {showPastePanel && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={COUNCIL_MOTION.springDrawer}
              className="overflow-hidden"
            >
              <form onSubmit={handlePasteSubmit} className="pt-4 border-t border-hairline space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-[13.5px] font-semibold text-ink">
                    Ingest Pasted Report, CSV Table, or Dataset
                  </h2>
                  <div className="flex items-center gap-0.5 p-0.5 bg-recessed rounded-lg border border-hairline">
                    {(['markdown', 'csv', 'json', 'text'] as const).map((fmt) => {
                      const active = pasteFormat === fmt;
                      return (
                        <button
                          key={fmt}
                          type="button"
                          onClick={() => setPasteFormat(fmt)}
                          className={`relative px-2.5 py-1 text-[11.5px] font-mono rounded-md transition-colors ${
                            active ? 'text-ink font-semibold' : 'text-ink-muted hover:text-ink'
                          }`}
                        >
                          {active && (
                            <motion.span
                              layoutId="vault-paste-fmt-pill"
                              transition={COUNCIL_MOTION.springSnappy}
                              className="absolute inset-0 rounded-md bg-paper shadow-xs"
                              aria-hidden="true"
                            />
                          )}
                          <span className="relative z-10">
                            .{fmt === 'markdown' ? 'md' : fmt}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
                <input
                  type="text"
                  value={pasteTitle}
                  onChange={(e) => setPasteTitle(e.target.value)}
                  placeholder="Document title (e.g. Q2 2026 Substation Capex Benchmarks)"
                  aria-label="Pasted document title"
                  className="w-full bg-desk focus:bg-paper border border-hairline focus:border-ink/40 rounded-xl px-3.5 py-2 text-[13px] text-ink placeholder:text-ink-faint focus:outline-none transition-colors"
                />
                <textarea
                  rows={5}
                  value={pasteContent}
                  onChange={(e) => setPasteContent(e.target.value)}
                  placeholder="Paste raw report excerpts, CSV rows, JSON telemetry, or field interview notes…"
                  aria-label="Pasted document content"
                  className="w-full bg-desk focus:bg-paper border border-hairline focus:border-ink/40 rounded-xl px-3.5 py-2.5 text-[12.5px] font-mono text-ink placeholder:text-ink-faint focus:outline-none leading-relaxed transition-colors"
                />
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowPastePanel(false)}
                    className="px-3 py-1.5 text-[12.5px] text-ink-muted hover:text-ink transition-colors"
                  >
                    Cancel
                  </button>
                  <motion.button
                    type="submit"
                    whileTap={COUNCIL_MOTION.tactileTap}
                    disabled={pasteSubmitting}
                    className="btn-ink inline-flex items-center gap-1.5 px-4 py-1.5 text-[12.5px] font-medium rounded-xl disabled:opacity-50"
                  >
                    {pasteSubmitting && (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    )}
                    Index into Vault
                  </motion.button>
                </div>
              </form>
            </motion.div>
          )}
        </AnimatePresence>
      </section>

      {/* Main 2-Column Researcher Split: Left Corpus | Right RAG + OCR + Chunk Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left 4 Cols: Indexed Document Corpus & RAG Scope Selector */}
        <aside className="lg:col-span-4 paper-sheet rounded-2xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-hairline flex items-center justify-between gap-2">
            <div>
              <h2 className="text-[13.5px] font-semibold text-ink">Document Library</h2>
              <p className="text-[11.5px] text-ink-muted">
                {scopedDocIds.length === 0
                  ? 'RAG scoped to all documents'
                  : `RAG scoped to ${scopedDocIds.length} selected`}
              </p>
            </div>
            {scopedDocIds.length > 0 && (
              <button
                type="button"
                onClick={() => setScopedDocIds([])}
                className="text-[11.5px] font-medium text-accent hover:underline"
              >
                Reset scope
              </button>
            )}
          </div>

          {documents.length === 0 ? (
            <div className="p-7 text-center space-y-3">
              <Database className="w-6 h-6 text-ink-faint mx-auto" aria-hidden="true" />
              <div className="space-y-1">
                <div className="text-[13.5px] font-medium text-ink">No documents indexed yet</div>
                <p className="text-[12.5px] text-ink-muted leading-relaxed">
                  Upload PDFs, spreadsheets, slides, or images to run Gemini OCR and unlock grounded
                  RAG queries.
                </p>
              </div>
              <div className="flex items-center justify-center gap-2 pt-1">
                <motion.button
                  type="button"
                  whileTap={COUNCIL_MOTION.tactileTap}
                  onClick={() => fileInputRef.current?.click()}
                  className="btn-ink inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium rounded-lg"
                >
                  <Upload className="w-3 h-3" aria-hidden="true" />
                  Upload
                </motion.button>
                <motion.button
                  type="button"
                  whileTap={COUNCIL_MOTION.tactileTap}
                  onClick={() => setShowPastePanel(true)}
                  className="btn-subtle inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium rounded-lg"
                >
                  <Plus className="w-3 h-3" aria-hidden="true" />
                  Paste
                </motion.button>
              </div>
            </div>
          ) : (
            <ul className="divide-y divide-hairline" data-testid="vault-doc-list">
              {documents.map((doc) => {
                const isSelected = selectedDocId === doc.id;
                const isScoped = scopedDocSet.has(doc.id);
                return (
                  <li
                    key={doc.id}
                    className={`px-4 py-3.5 transition-colors ${
                      isSelected ? 'bg-accent-tint/55' : 'hover:bg-desk/70'
                    }`}
                  >
                    <div className="flex items-start gap-2.5">
                      <input
                        type="checkbox"
                        checked={isScoped}
                        onChange={() => toggleScopeDoc(doc.id)}
                        aria-label={`Scope RAG queries to ${doc.title}`}
                        title="Check to restrict RAG retrieval to specific files"
                        className="mt-1 rounded border-hairline-strong accent-ink cursor-pointer shrink-0"
                      />
                      <button
                        type="button"
                        onClick={() => setSelectedDocId(doc.id)}
                        className="flex-1 min-w-0 text-left space-y-1"
                      >
                        <div className="flex items-center gap-1.5 text-[11px] font-mono tabular-nums text-ink-muted whitespace-nowrap overflow-hidden">
                          <DocumentKindIcon
                            kind={doc.kind}
                            className="w-3.5 h-3.5 text-ink-secondary shrink-0"
                          />
                          <span className="font-semibold text-ink">{getKindLabel(doc.kind)}</span>
                          <span aria-hidden="true">·</span>
                          <span>{doc.pageCount}p</span>
                          <span aria-hidden="true">·</span>
                          <span className="truncate">{formatBytes(doc.sizeBytes)}</span>
                        </div>
                        <div
                          className={`text-[13px] font-semibold leading-snug line-clamp-2 ${
                            isSelected ? 'text-accent' : 'text-ink'
                          }`}
                        >
                          {doc.title}
                        </div>
                        <div className="text-[11px] text-ink-muted truncate">{doc.filename}</div>
                        <div className="flex items-center justify-between gap-2 pt-0.5 text-[10.5px] font-mono tabular-nums text-ink-muted">
                          <span className="truncate">
                            {doc.chunkCount} chunks · {doc.tableCount} tbl · {doc.metricCount} met
                          </span>
                          <span
                            className={`shrink-0 ${
                              doc.embeddedChunkCount > 0 ? 'text-signal-done' : 'text-ink-muted'
                            }`}
                          >
                            {doc.embeddedChunkCount > 0 ? 'Vector' : 'BM25'}
                          </span>
                        </div>
                      </button>

                      <button
                        type="button"
                        disabled={deletingDocId === doc.id}
                        onClick={() => void handleDeleteDoc(doc)}
                        aria-label={`Delete ${doc.title}`}
                        className="p-1 text-ink-faint hover:text-signal-error rounded-lg transition-colors shrink-0 disabled:opacity-40"
                      >
                        {deletingDocId === doc.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>

        {/* Right 8 Cols: Grounded RAG Q&A, OCR Data Reader, and Chunk Index Inspector */}
        <section className="lg:col-span-8 paper-sheet rounded-2xl overflow-hidden min-w-0">
          {/* Segmented Inspector Sub-Nav with shared layoutId indicator */}
          <div className="px-4 py-2.5 border-b border-hairline flex items-center justify-between gap-2 bg-paper">
            <div className="flex items-center gap-0.5 p-0.5 bg-recessed rounded-xl border border-hairline">
              {(
                [
                  { id: 'rag' as const, label: 'Ask & Retrieve', Icon: Search, testId: 'vault-tab-rag' },
                  { id: 'ocr' as const, label: 'OCR & Data', Icon: BookOpen, testId: 'vault-tab-ocr' },
                  { id: 'chunks' as const, label: 'Chunks & Index', Icon: Layers, testId: 'vault-tab-chunks' },
                ] as const
              ).map(({ id, label, Icon, testId }) => {
                const active = inspectorTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setInspectorTab(id)}
                    data-testid={testId}
                    className={`relative inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium rounded-lg transition-colors whitespace-nowrap ${
                      active ? 'text-ink' : 'text-ink-secondary hover:text-ink'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="vault-inspector-tab"
                        transition={COUNCIL_MOTION.springSnappy}
                        className="absolute inset-0 rounded-lg bg-paper shadow-xs"
                        aria-hidden="true"
                      />
                    )}
                    <Icon className="w-3.5 h-3.5 relative z-10" aria-hidden="true" />
                    <span className="relative z-10">{label}</span>
                  </button>
                );
              })}
            </div>

            {onAskInCouncilChat && documents.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  onAskInCouncilChat(
                    `Synthesize our Knowledge Vault documents (${documents
                      .slice(0, 3)
                      .map((d) => `"${d.title}"`)
                      .join(', ')}) alongside live 2026 web research and cross-verify every key figure.`,
                  )
                }
                className="inline-flex items-center gap-1 text-[12px] font-medium text-accent hover:text-accent-bright hover:underline whitespace-nowrap shrink-0"
              >
                <span>Ask Council</span>
                <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          {/* SUB-TAB 1: ASK & HYBRID RETRIEVE (RAG) */}
          {inspectorTab === 'rag' && (
            <div className="p-6 space-y-6">
              <form onSubmit={(e) => void handleRunQuery(e)} className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-0.5 p-0.5 bg-recessed rounded-lg border border-hairline">
                    {(
                      [
                        { id: 'ask' as const, label: 'Cited RAG Q&A', testId: 'vault-mode-ask' },
                        { id: 'search' as const, label: 'Hybrid Chunk Search', testId: 'vault-mode-search' },
                      ] as const
                    ).map(({ id, label, testId }) => {
                      const active = queryMode === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setQueryMode(id)}
                          data-testid={testId}
                          className={`relative px-3 py-1 text-[12px] font-medium rounded-md transition-colors ${
                            active ? 'text-ink' : 'text-ink-muted hover:text-ink'
                          }`}
                        >
                          {active && (
                            <motion.span
                              layoutId="vault-query-mode-pill"
                              transition={COUNCIL_MOTION.springSnappy}
                              className="absolute inset-0 rounded-md bg-paper shadow-xs"
                              aria-hidden="true"
                            />
                          )}
                          <span className="relative z-10">{label}</span>
                        </button>
                      );
                    })}
                  </div>
                  <span className="text-[11.5px] font-mono text-ink-muted">
                    {queryMode === 'ask'
                      ? 'Gemini 4 Hydrogen · Strict passage citations'
                      : 'RRF Fusion (Vector Cosine + BM25)'}
                  </span>
                </div>

                <div className="flex flex-col sm:flex-row gap-2">
                  <label htmlFor="vault-rag-input" className="sr-only">
                    Ask or search your Knowledge Vault
                  </label>
                  <input
                    id="vault-rag-input"
                    data-search-input="true"
                    type="text"
                    value={queryText}
                    onChange={(e) => {
                      setQueryText(e.target.value);
                      if (queryError) setQueryError(null);
                    }}
                    placeholder={
                      queryMode === 'ask'
                        ? 'Ask a precise question grounded in your uploaded reports and data…'
                        : 'Search terms, figures, tables, or concepts across all chunks…'
                    }
                    className="flex-1 bg-desk focus:bg-paper border border-hairline focus:border-ink/40 rounded-xl px-4 py-2.5 text-[13.5px] text-ink placeholder:text-ink-faint focus:outline-none transition-colors"
                  />
                  <motion.button
                    type="submit"
                    whileTap={COUNCIL_MOTION.tactileTap}
                    disabled={queryBusy || documents.length === 0}
                    data-testid="vault-query-submit"
                    className="btn-ink inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-[12.5px] font-medium rounded-xl whitespace-nowrap disabled:opacity-50"
                  >
                    {queryBusy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    ) : queryMode === 'ask' ? (
                      <Send className="w-3.5 h-3.5" aria-hidden="true" />
                    ) : (
                      <Search className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    <span>{queryMode === 'ask' ? 'Ask Vault' : 'Retrieve Chunks'}</span>
                  </motion.button>
                </div>

                {queryError && (
                  <div role="alert" className="text-[12.5px] text-signal-error">
                    {queryError}
                  </div>
                )}

                {suggestedQuestions.length > 0 && (
                  <div className="space-y-1 pt-0.5">
                    {suggestedQuestions.map((sq, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => void handleRunQuery(undefined, sq)}
                        className="w-full flex items-center gap-2 text-left text-[12px] text-ink-secondary hover:text-accent hover:bg-desk rounded-lg px-2 py-1 transition-colors"
                      >
                        <span className="font-mono text-[10.5px] text-ink-faint shrink-0">
                          0{idx + 1}
                        </span>
                        <span className="truncate">{sq}</span>
                      </button>
                    ))}
                  </div>
                )}
              </form>

              {/* Results: Cited RAG Answer View */}
              {queryMode === 'ask' && activeAskMessage && (
                <motion.div
                  key={activeAskMessage.id}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={COUNCIL_MOTION.springSnappy}
                  className="pt-5 border-t border-hairline space-y-4"
                  data-testid="vault-ask-result"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="font-editorial text-[18px] font-medium text-ink leading-snug">
                      {activeAskMessage.question}
                    </h3>
                    <span className="font-mono tabular-nums text-[11px] text-ink-muted">
                      {activeAskMessage.model} · {(activeAskMessage.latencyMs / 1000).toFixed(1)}s
                    </span>
                  </div>

                  <GroundedAnswerProse
                    answer={activeAskMessage.answer}
                    citations={activeAskMessage.citations}
                    onSelectCitation={(cit) => handleJumpToCitation(cit.docId, cit.pageNumber)}
                  />

                  <div className="text-[12px] text-ink-muted pt-2 border-t border-hairline">
                    {activeAskMessage.groundingSummary}
                  </div>

                  {activeAskMessage.citations.length > 0 && (
                    <div className="space-y-2 pt-2">
                      <div className="text-[12px] font-semibold text-ink">
                        Cited Source Passages ({activeAskMessage.citations.length})
                      </div>
                      <div className="divide-y divide-hairline border border-hairline rounded-xl bg-desk">
                        {activeAskMessage.citations.map((cit) => (
                          <div
                            key={`${cit.citationKey}-${cit.chunkId}`}
                            className="px-4 py-3 flex flex-col sm:flex-row sm:items-start justify-between gap-3"
                          >
                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-x-2 text-[11.5px] font-mono tabular-nums">
                                <span className="font-semibold text-accent">{cit.citationKey}</span>
                                <span className="text-ink font-sans font-medium">
                                  {cit.docTitle}
                                </span>
                                <span aria-hidden="true" className="text-hairline-strong">
                                  ·
                                </span>
                                <span className="text-ink-muted">Page {cit.pageNumber}</span>
                                <span aria-hidden="true" className="text-hairline-strong">
                                  ·
                                </span>
                                <span className="text-signal-done">
                                  {Math.round(cit.hybridScore * 100)}% match
                                </span>
                              </div>
                              <p className="text-[12.5px] text-ink-secondary leading-relaxed font-editorial">
                                “{cit.quote}”
                              </p>
                            </div>
                            <motion.button
                              type="button"
                              whileTap={COUNCIL_MOTION.tactileTap}
                              onClick={() => handleJumpToCitation(cit.docId, cit.pageNumber)}
                              className="btn-subtle inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] font-medium rounded-lg whitespace-nowrap shrink-0"
                            >
                              Inspect p.{cit.pageNumber}
                              <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                            </motion.button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {historyQueries.length > 1 && (
                    <div className="pt-3 border-t border-hairline space-y-1.5">
                      <div className="text-[11.5px] font-medium text-ink-muted">
                        Recent Vault Queries
                      </div>
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px]">
                        {historyQueries.slice(0, 5).map((hq) => (
                          <button
                            key={hq.id}
                            type="button"
                            onClick={() => setActiveAskMessage(hq)}
                            className={`transition-colors ${
                              hq.id === activeAskMessage.id
                                ? 'font-semibold text-ink'
                                : 'text-ink-muted hover:text-ink'
                            }`}
                          >
                            {hq.question.length > 52 ? `${hq.question.slice(0, 52)}…` : hq.question}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </motion.div>
              )}

              {/* Results: Hybrid Chunk Search View */}
              {queryMode === 'search' && searchResults && (
                <motion.div
                  key={searchResults.query}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={COUNCIL_MOTION.springSnappy}
                  className="pt-5 border-t border-hairline space-y-3"
                  data-testid="vault-search-results"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-ink-muted font-mono tabular-nums">
                    <span>
                      {searchResults.hits.length} passage
                      {searchResults.hits.length === 1 ? '' : 's'} ranked from{' '}
                      {searchResults.totalIndexedChunks} chunks
                    </span>
                    <span>
                      Mode:{' '}
                      {searchResults.usedVectorSearch ? 'Hybrid Vector + BM25 (RRF)' : 'BM25 Lexical'}
                    </span>
                  </div>

                  {searchResults.hits.length === 0 ? (
                    <div className="py-8 text-center text-[13px] text-ink-muted">
                      No passages matched “{searchResults.query}”. Try broader technical keywords or
                      reset the document scope.
                    </div>
                  ) : (
                    <div className="divide-y divide-hairline border border-hairline rounded-xl overflow-hidden bg-paper">
                      {searchResults.hits.map((hit) => (
                        <article
                          key={hit.chunkId}
                          className="p-4 space-y-2 hover:bg-desk/70 transition-colors"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-x-2 text-[12px]">
                              <span className="font-mono tabular-nums text-ink-faint">
                                #{hit.rrfRank}
                              </span>
                              <span className="font-semibold text-ink">{hit.docTitle}</span>
                              <span aria-hidden="true" className="text-hairline-strong">
                                ·
                              </span>
                              <span className="text-ink-secondary">{hit.sectionHeading}</span>
                              <span aria-hidden="true" className="text-hairline-strong">
                                ·
                              </span>
                              <span className="font-mono text-ink-muted">
                                Page {hit.pageNumber}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleJumpToCitation(hit.docId, hit.pageNumber)}
                              className="inline-flex items-center gap-1 text-[11.5px] font-medium text-accent hover:underline shrink-0"
                            >
                              Open OCR p.{hit.pageNumber}
                              <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                            </button>
                          </div>

                          <p className="text-[13px] text-ink-secondary leading-relaxed">
                            <HighlightedText text={hit.snippet} terms={hit.matchedTerms} />
                          </p>

                          <div className="flex flex-wrap items-center gap-x-3 text-[11px] font-mono tabular-nums text-ink-muted">
                            <span className="text-ink font-semibold">
                              RRF {(hit.hybridScore * 100).toFixed(1)}%
                            </span>
                            <span>Vector {(hit.vectorScore * 100).toFixed(1)}%</span>
                            <span>BM25 {(hit.lexicalScore * 100).toFixed(1)}%</span>
                            <span>~{hit.tokenEstimate} tokens</span>
                            {hit.isTableChunk && <span className="text-accent">Table chunk</span>}
                          </div>
                        </article>
                      ))}
                    </div>
                  )}
                </motion.div>
              )}
            </div>
          )}

          {/* SUB-TAB 2: OCR & EXTRACTED DATA */}
          {inspectorTab === 'ocr' && (
            <div className="p-6 space-y-6" data-testid="vault-ocr-view">
              {loadingDetail ? (
                <div className="py-12 flex flex-col items-center justify-center gap-2.5 text-center">
                  <Loader2 className="w-5 h-5 text-accent animate-spin" aria-hidden="true" />
                  <span className="font-mono text-[11.5px] text-ink-muted">
                    Loading OCR transcript &amp; extracted tables…
                  </span>
                </div>
              ) : !activeDocDetail ? (
                <div className="py-12 text-center space-y-3">
                  <p className="text-[13.5px] text-ink-muted">
                    Select a document from the library on the left to inspect its OCR transcription,
                    metrics, and extracted tables.
                  </p>
                  {documents.length === 0 && (
                    <motion.button
                      type="button"
                      whileTap={COUNCIL_MOTION.tactileTap}
                      onClick={() => fileInputRef.current?.click()}
                      className="btn-ink inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[12px] font-medium rounded-lg"
                    >
                      <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                      Upload First Document
                    </motion.button>
                  )}
                </div>
              ) : (
                <>
                  {/* Document Header & Abstract */}
                  <div className="space-y-2.5 pb-5 border-b border-hairline">
                    <div className="flex flex-wrap items-center gap-x-2 text-[11.5px] font-mono tabular-nums text-ink-muted">
                      <span className="font-semibold text-ink">
                        {getKindLabel(activeDocDetail.kind)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{activeDocDetail.filename}</span>
                      <span aria-hidden="true">·</span>
                      <span>OCR: {activeDocDetail.ocrEngine}</span>
                      <span aria-hidden="true">·</span>
                      <span>{activeDocDetail.wordCount.toLocaleString()} words</span>
                    </div>
                    <h2 className="font-editorial text-[22px] font-medium text-ink leading-snug">
                      {activeDocDetail.title}
                    </h2>
                    <p className="text-[13.5px] text-ink-secondary leading-relaxed">
                      {activeDocDetail.executiveSummary}
                    </p>
                  </div>

                  {/* Extracted Key Metrics */}
                  {activeDocDetail.metrics.length > 0 && (
                    <div className="space-y-2.5">
                      <h3 className="text-[13px] font-semibold text-ink">
                        Extracted Quantitative Metrics ({activeDocDetail.metrics.length})
                      </h3>
                      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                        {activeDocDetail.metrics.map((m, idx) => (
                          <div
                            key={idx}
                            className="rounded-xl border border-hairline bg-desk px-3.5 py-3 space-y-0.5"
                          >
                            <div className="text-[11.5px] text-ink-muted truncate">{m.label}</div>
                            <div className="font-mono tabular-nums text-[17px] font-semibold text-ink">
                              {m.value}
                              {m.unit ? (
                                <span className="text-[12px] font-normal text-ink-secondary ml-1">
                                  {m.unit}
                                </span>
                              ) : null}
                            </div>
                            <div className="text-[11px] text-ink-muted flex items-center justify-between gap-2">
                              <span className="truncate">{m.context || 'Verified in source'}</span>
                              {m.pageNumber && (
                                <button
                                  type="button"
                                  onClick={() => setActivePageNumber(m.pageNumber!)}
                                  className="font-mono text-accent hover:underline shrink-0"
                                >
                                  p.{m.pageNumber}
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Key Findings */}
                  {activeDocDetail.keyPoints.length > 0 && (
                    <div className="space-y-2">
                      <h3 className="text-[13px] font-semibold text-ink">Key Takeaways</h3>
                      <ul className="space-y-1.5 text-[13px] text-ink-secondary list-disc pl-5 leading-relaxed">
                        {activeDocDetail.keyPoints.map((kp, i) => (
                          <li key={i}>{kp}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Extracted Structured Tables */}
                  {activeDocDetail.tables.length > 0 && (
                    <div className="space-y-4">
                      <h3 className="text-[13px] font-semibold text-ink flex items-center gap-1.5">
                        <Table2 className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
                        Extracted Tables ({activeDocDetail.tables.length})
                      </h3>
                      {activeDocDetail.tables.map((tbl) => (
                        <div
                          key={tbl.id}
                          className="border border-hairline rounded-xl overflow-hidden bg-paper"
                        >
                          <div className="px-4 py-2.5 bg-desk border-b border-hairline flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <span className="text-[12.5px] font-semibold text-ink">
                                {tbl.title}
                              </span>
                              <span className="ml-2 font-mono text-[11px] text-ink-muted">
                                Page {tbl.pageNumber} · {tbl.rows.length} rows
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => void handleCopyTableCsv(tbl.id, tbl.headers, tbl.rows)}
                              className="inline-flex items-center gap-1 text-[11.5px] font-medium text-ink-secondary hover:text-ink shrink-0 transition-colors"
                            >
                              {copiedTableId === tbl.id ? (
                                <>
                                  <Check className="w-3.5 h-3.5 text-signal-done" aria-hidden="true" />
                                  <span className="text-signal-done">Copied CSV</span>
                                </>
                              ) : (
                                <>
                                  <ClipboardCopy className="w-3.5 h-3.5" aria-hidden="true" />
                                  <span>Copy CSV</span>
                                </>
                              )}
                            </button>
                          </div>
                          <div className="overflow-x-auto">
                            <table className="w-full text-left border-collapse text-[12.5px]">
                              <thead>
                                <tr className="border-b border-hairline">
                                  {tbl.headers.map((h, hi) => (
                                    <th
                                      key={hi}
                                      className="px-3.5 py-2 font-semibold text-ink whitespace-nowrap"
                                    >
                                      {h}
                                    </th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-hairline">
                                {tbl.rows.slice(0, 40).map((row, ri) => (
                                  <tr key={ri} className="hover:bg-desk/70 transition-colors">
                                    {tbl.headers.map((_, ci) => (
                                      <td
                                        key={ci}
                                        className="px-3.5 py-2 text-ink-secondary font-mono tabular-nums text-[12px]"
                                      >
                                        {row[ci] ?? ''}
                                      </td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Page-by-Page Verbatim OCR Reader */}
                  <div className="space-y-3 pt-2 border-t border-hairline">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[13px] font-semibold text-ink mr-1">OCR Pages</span>
                        {activeDocDetail.pages.map((pg) => (
                          <button
                            key={pg.pageNumber}
                            type="button"
                            onClick={() => setActivePageNumber(pg.pageNumber)}
                            className={`px-2.5 py-1 rounded-lg font-mono tabular-nums text-[11.5px] transition-colors ${
                              activePage?.pageNumber === pg.pageNumber
                                ? 'bg-ink text-paper font-semibold'
                                : 'bg-recessed text-ink-secondary hover:text-ink'
                            }`}
                          >
                            p.{pg.pageNumber}
                          </button>
                        ))}
                      </div>

                      <input
                        type="search"
                        value={ocrFilter}
                        onChange={(e) => setOcrFilter(e.target.value)}
                        placeholder="Highlight term on page…"
                        aria-label="Highlight term in OCR page"
                        className="w-48 bg-desk border border-hairline rounded-lg px-2.5 py-1 text-[12px] text-ink placeholder:text-ink-faint focus:outline-none focus:bg-paper focus:border-ink/35 transition-colors"
                      />
                    </div>

                    {activePage && (
                      <div className="rounded-xl border border-hairline bg-desk p-5 space-y-2.5">
                        <div className="flex items-center justify-between gap-2 text-[11.5px] font-mono tabular-nums text-ink-muted">
                          <span className="font-semibold text-ink">
                            Page {activePage.pageNumber} ·{' '}
                            {activePage.heading || activeDocDetail.title}
                          </span>
                          <span>{activePage.wordCount} words</span>
                        </div>
                        <div className="text-[13px] text-ink-secondary leading-[1.75] whitespace-pre-wrap">
                          <HighlightedText
                            text={activePage.text}
                            terms={ocrFilter.trim() ? ocrFilter.trim().split(/\s+/) : []}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {/* SUB-TAB 3: SEMANTIC CHUNKS & VECTOR INDEX AUDIT */}
          {inspectorTab === 'chunks' && (
            <div className="p-6 space-y-4" data-testid="vault-chunks-view">
              {!activeDocDetail ? (
                <div className="py-12 text-center text-[13.5px] text-ink-muted">
                  Select a document on the left to audit its semantic chunks and vector embedding
                  index.
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-ink-secondary">
                    <span>
                      <strong className="text-ink">{activeDocDetail.title}</strong> ·{' '}
                      {activeDocDetail.chunks.length} indexed chunks
                    </span>
                    <span className="font-mono tabular-nums text-[11.5px] text-ink-muted">
                      {activeDocDetail.embeddedChunkCount}/{activeDocDetail.chunks.length} dense
                      vectors ({activeDocDetail.embeddingModel})
                    </span>
                  </div>

                  <div className="divide-y divide-hairline border border-hairline rounded-xl overflow-hidden bg-paper">
                    {activeDocDetail.chunks.map((chunk) => (
                      <div key={chunk.id} className="p-4 space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] font-mono tabular-nums">
                          <div className="flex items-center gap-2 text-ink">
                            <span className="font-semibold">{chunk.id}</span>
                            <span className="text-ink-muted">· Page {chunk.pageNumber}</span>
                            <span className="text-ink-secondary font-sans font-medium">
                              · {chunk.sectionHeading}
                            </span>
                          </div>
                          <div className="flex items-center gap-2.5 text-ink-muted">
                            <span>~{chunk.tokenEstimate} tok</span>
                            <span
                              className={
                                chunk.hasEmbedding ? 'text-signal-done' : 'text-ink-muted'
                              }
                            >
                              {chunk.hasEmbedding ? `${chunk.embeddingDim}d vector` : 'BM25 lexical'}
                            </span>
                          </div>
                        </div>
                        <p className="text-[12.5px] text-ink-secondary leading-relaxed whitespace-pre-wrap">
                          {chunk.text}
                        </p>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
});
