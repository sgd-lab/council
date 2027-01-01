import { lazy, memo, Suspense, useEffect, useState } from 'react';
import { BookOpen, ChevronDown, MessageSquare, X } from 'lucide-react';
import {
  councilClient,
  type LibraryDocument,
  type LibraryDocumentDetail,
} from '../../council/client';
import type { LibraryReadingStatus } from '../../council/types';
import { normalizeReadingStatus } from '../../council/libraryReadingStatus';
import type { CitedPdfQuotePayload, PdfHighlight } from '../PdfPassageViewer';
import { WorkspaceViewFallback } from '../app/WorkspaceViewFallback';
import {
  Button,
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuTrigger,
} from '../ui';

const PdfPassageViewer = lazy(() =>
  import('../PdfPassageViewer').then((m) => ({ default: m.PdfPassageViewer })),
);

export interface PdfBesideDraftPaneProps {
  doc: LibraryDocument;
  page?: number;
  highlight?: PdfHighlight | null;
  textFallback?: string | null;
  libraryDocuments: ReadonlyArray<LibraryDocument>;
  onSelectDoc: (doc: LibraryDocument) => void;
  onShowChat: () => void;
  onClose: () => void;
  onInsertCitedQuote?: (payload: CitedPdfQuotePayload) => void;
  onAskAboutSelection?: (excerpt: string, docTitle: string) => void;
  onReadingStatusUpdated?: (docId: string, status: LibraryReadingStatus) => void;
}

export const PdfBesideDraftPane = memo(function PdfBesideDraftPane({
  doc,
  page = 1,
  highlight = null,
  textFallback = null,
  libraryDocuments,
  onSelectDoc,
  onShowChat,
  onClose,
  onInsertCitedQuote,
  onAskAboutSelection,
  onReadingStatusUpdated,
}: PdfBesideDraftPaneProps) {
  const [detail, setDetail] = useState<LibraryDocumentDetail | null>(null);
  const [statusOverride, setStatusOverride] = useState<LibraryReadingStatus | null>(null);

  useEffect(() => {
    setStatusOverride(null);
    setDetail(null);
    let active = true;
    void councilClient
      .getLibraryDocument(doc.id)
      .then((loaded) => {
        if (active) setDetail(loaded);
      })
      .catch(() => {
        if (active) setDetail(null);
      });
    return () => {
      active = false;
    };
  }, [doc.id]);

  const effectiveStatus = statusOverride ?? normalizeReadingStatus(doc.readingStatus);

  const handleStatusChange = async (nextStatus: LibraryReadingStatus) => {
    setStatusOverride(nextStatus);
    try {
      await councilClient.updateLibraryDocument(doc.id, { readingStatus: nextStatus });
      onReadingStatusUpdated?.(doc.id, nextStatus);
    } catch {
      setStatusOverride(null);
    }
  };

  return (
    <aside
      aria-label="Reference paper beside draft"
      data-testid="pdf-beside-draft-pane"
      className="h-full w-full min-w-0 flex flex-col bg-surface border-r border-border overflow-hidden"
    >
      <div className="shrink-0 h-10 px-3 flex items-center justify-between gap-2 border-b border-border bg-desk/70">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <BookOpen className="size-3.5 text-accent shrink-0" aria-hidden="true" />
          <Menu>
            <MenuTrigger
              render={
                <button
                  type="button"
                  data-testid="pdf-beside-doc-switcher"
                  className="inline-flex items-center gap-1.5 min-w-0 max-w-full text-left text-[12.5px] font-medium text-ink hover:text-accent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded px-1 py-0.5"
                  title="Switch reference paper"
                >
                  <span className="truncate">{doc.title || doc.filename}</span>
                  <ChevronDown className="size-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                </button>
              }
            />
            <MenuPopup align="start" className="w-72 max-h-72 overflow-y-auto">
              <MenuGroup>
                <MenuGroupLabel>Switch paper beside draft</MenuGroupLabel>
                {libraryDocuments.length === 0 ? (
                  <div className="px-2.5 py-2 text-[11.5px] text-ink-muted">
                    No other papers in Library yet.
                  </div>
                ) : (
                  libraryDocuments.slice(0, 40).map((candidate) => (
                    <MenuItem
                      key={candidate.id}
                      onClick={() => onSelectDoc(candidate)}
                      className={candidate.id === doc.id ? 'bg-accent-tint/60 text-accent font-medium' : ''}
                    >
                      <span className="truncate flex-1">{candidate.title || candidate.filename}</span>
                      {candidate.year && (
                        <span className="font-mono text-[10.5px] tabular-nums text-ink-muted shrink-0">
                          {candidate.year}
                        </span>
                      )}
                    </MenuItem>
                  ))
                )}
              </MenuGroup>
            </MenuPopup>
          </Menu>
        </div>

        <div className="hidden lg:flex items-center gap-1 shrink-0">
          <Button
            variant="ghost"
            size="xs"
            data-testid="pdf-beside-show-chat-btn"
            onClick={onShowChat}
            title="Switch left pane back to Research Chat"
            className="gap-1 text-ink-secondary hover:text-ink"
          >
            <MessageSquare className="size-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Chat</span>
          </Button>
          <Button
            variant="ghost"
            size="xs"
            data-testid="pdf-beside-close-btn"
            onClick={onClose}
            aria-label="Close paper beside draft"
            title="Close paper beside draft"
            className="px-1.5 text-ink-muted hover:text-ink"
          >
            <X className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </div>

      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        <Suspense fallback={<WorkspaceViewFallback label="PDF Reader" compact />}>
          <PdfPassageViewer
            docId={doc.id}
            page={page}
            highlight={highlight}
            targetBbox={highlight?.bbox ?? null}
            highlightCellText={highlight?.text ?? null}
            textFallback={textFallback ?? undefined}
            title={doc.title || doc.filename}
            docKind={doc.kind ?? detail?.kind}
            hasBinaryFile={doc.hasFile ?? detail?.hasFile}
            filename={doc.filename ?? detail?.filename}
            pages={detail?.pages}
            chunks={detail?.chunks}
            wordCount={doc.wordCount ?? detail?.wordCount}
            readingStatus={effectiveStatus}
            onChangeReadingStatus={(nextStatus) => void handleStatusChange(nextStatus)}
            onInsertCitedQuote={onInsertCitedQuote}
            onAskAboutSelection={
              onAskAboutSelection
                ? (excerpt) => onAskAboutSelection(excerpt, doc.title || doc.filename)
                : undefined
            }
            className="flex-1 min-h-0 border-0"
          />
        </Suspense>
      </div>
    </aside>
  );
});
