import { memo, useEffect, useRef, useState } from 'react';
import {
  Check,
  ExternalLink,
  FileText,
  GitBranch,
  Quote,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  IDEA_FACET_META,
  OVERLAP_STATUS_META,
  type IdeaFacet,
  type NoveltyCandidatePaper,
  type NoveltyCell,
  type OverlapStatus,
} from '../../council/noveltyTypes';
import { councilClient } from '../../council/client';
import type { LibraryPassageFocus } from '../KnowledgeVaultView';
import { Button, Spinner } from '../ui';

export interface NoveltyCellPopoverProps {
  sessionId: string;
  paper: NoveltyCandidatePaper;
  facet: IdeaFacet;
  cell: NoveltyCell;
  onClose: () => void;
  onOpenLibraryPassage?: (focus: LibraryPassageFocus) => void;
  onShowToast?: (message: string, durationMs?: number) => void;
}

export function getSafeHttpUrl(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function getOverlapStatusStyles(status: OverlapStatus): {
  badge: string;
  cell: string;
  dot: string;
} {
  switch (status) {
    case 'same':
      return {
        badge: 'bg-error-tint text-signal-error border-error-border',
        cell: 'bg-error-tint text-signal-error border-error-border hover:brightness-95',
        dot: 'bg-signal-error',
      };
    case 'partly_same':
      return {
        badge: 'bg-warn-tint text-signal-warn border-warn-border',
        cell: 'bg-warn-tint text-signal-warn border-warn-border hover:brightness-95',
        dot: 'bg-signal-warn',
      };
    case 'different':
      return {
        badge: 'bg-done-tint text-signal-done border-done-border',
        cell: 'bg-done-tint text-signal-done border-done-border hover:brightness-95',
        dot: 'bg-signal-done',
      };
    case 'unknown':
      return {
        badge: 'bg-recessed text-ink-muted border-hairline',
        cell: 'bg-recessed/70 text-ink-muted border-hairline hover:bg-recessed',
        dot: 'bg-ink-muted',
      };
  }
}

export const NoveltyCellPopover = memo(function NoveltyCellPopover({
  sessionId,
  paper,
  facet,
  cell,
  onClose,
  onOpenLibraryPassage,
  onShowToast,
}: NoveltyCellPopoverProps) {
  const [addingToGraph, setAddingToGraph] = useState(false);
  const [addedToGraph, setAddedToGraph] = useState(false);
  const [graphError, setGraphError] = useState<string | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setAddingToGraph(false);
    setAddedToGraph(false);
    setGraphError(null);
    closeBtnRef.current?.focus();
  }, [paper.paperId, facet]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [onClose]);

  const facetMeta = IDEA_FACET_META[facet];
  const statusMeta = OVERLAP_STATUS_META[cell.status];
  const styles = getOverlapStatusStyles(cell.status);

  const doiHref = paper.doi ? getSafeHttpUrl(`https://doi.org/${paper.doi}`) : null;
  const externalHref = doiHref ?? getSafeHttpUrl(paper.url);
  const canOpenPdf = Boolean(paper.vaultDocId && onOpenLibraryPassage);
  const canAddGraph = Boolean(paper.doi || paper.openAlexId);
  const isGrounded = cell.grounded !== false && cell.verbatimPassage.trim().length > 0;

  const formattedAuthors =
    paper.authors.length === 0
      ? 'Unknown authors'
      : paper.authors.length <= 3
        ? paper.authors.join(', ')
        : `${paper.authors.slice(0, 3).join(', ')} et al.`;

  const handleOpenPdf = () => {
    if (!paper.vaultDocId || !onOpenLibraryPassage) return;
    onOpenLibraryPassage({
      docId: paper.vaultDocId,
      title: paper.title,
      page: cell.sourcePage,
      text: cell.verbatimPassage || undefined,
    });
    onShowToast?.(`Opened "${paper.title.slice(0, 48)}" in PDF Viewer.`, 2600);
  };

  const handleAddToCitationGraph = async () => {
    if (!canAddGraph || addingToGraph) return;
    setAddingToGraph(true);
    setGraphError(null);
    try {
      const res = await councilClient.buildCitationGraph({
        councilId: sessionId,
        seedDois: paper.doi ? [paper.doi] : undefined,
        seedOpenAlexIds: !paper.doi && paper.openAlexId ? [paper.openAlexId] : undefined,
        maxHops: 1,
        includeForward: true,
        includeRelated: false,
      });
      setAddedToGraph(true);
      onShowToast?.(
        `Added to Citation Graph (${res.graph.nodes.length} nodes, ${res.graph.edges.length} edges).`,
        3200,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to add paper to Citation Graph.';
      setGraphError(msg);
    } finally {
      setAddingToGraph(false);
    }
  };

  return (
    <div
      data-testid="novelty-cell-popover"
      role="dialog"
      aria-modal="false"
      aria-label={`Overlap details for ${paper.title} — ${facetMeta.label}`}
      className="border-t border-hairline bg-desk px-4 py-3.5 space-y-3 shadow-[var(--shadow-popover)]"
    >
      {/* Header row */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-mono uppercase tracking-[0.05em] text-ink-muted">
              {facetMeta.label}
            </span>
            <span
              data-testid="novelty-popover-status"
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[11px] font-medium ${styles.badge}`}
            >
              <span className={`size-1.5 rounded-full ${styles.dot}`} aria-hidden="true" />
              {statusMeta.label}
            </span>
            <span className="font-mono text-[11px] text-ink-muted tabular-nums">
              {Math.round(cell.confidence * 100)}% conf.
            </span>
            <span
              className={`inline-flex items-center gap-1 text-[11px] ${
                isGrounded ? 'text-signal-done' : 'text-ink-muted'
              }`}
            >
              {isGrounded ? (
                <>
                  <ShieldCheck className="size-3.5" aria-hidden="true" />
                  Verbatim verified
                </>
              ) : (
                <>
                  <ShieldAlert className="size-3.5" aria-hidden="true" />
                  No verbatim quote
                </>
              )}
            </span>
          </div>

          <h4 className="text-[13px] font-semibold text-ink leading-snug">
            {paper.title}
          </h4>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-ink-muted">
            <span className="truncate max-w-[300px]">{formattedAuthors}</span>
            {paper.year && <span className="font-mono tabular-nums">{paper.year}</span>}
            {paper.venue && <span className="truncate max-w-[200px]">{paper.venue}</span>}
            {paper.citationCount !== null && (
              <span className="font-mono tabular-nums">
                {paper.citationCount.toLocaleString()} citations
              </span>
            )}
          </div>
        </div>

        <Button
          ref={closeBtnRef}
          variant="ghost"
          size="icon-xs"
          onClick={onClose}
          aria-label="Close cell details"
          data-testid="novelty-popover-close"
          className="shrink-0"
        >
          <X className="size-3.5" aria-hidden="true" />
        </Button>
      </div>

      {/* Assessment explanation */}
      <p className="text-[12.5px] text-ink leading-relaxed">
        {cell.explanation}
      </p>

      {/* Verbatim grounded quote */}
      <div className="rounded-lg border border-hairline bg-surface p-3 space-y-1.5">
        <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono uppercase tracking-[0.05em] text-ink-muted">
          <span className="inline-flex items-center gap-1.5">
            <Quote className="size-3" aria-hidden="true" />
            Verbatim Source Passage
          </span>
          <div className="flex items-center gap-2 tabular-nums">
            {cell.sourcePage !== undefined && <span>Page {cell.sourcePage}</span>}
            {paper.doi && <span className="truncate max-w-[180px]">DOI: {paper.doi}</span>}
          </div>
        </div>
        {cell.verbatimPassage.trim() ? (
          <blockquote
            data-testid="novelty-popover-verbatim"
            className="text-[12px] text-ink leading-relaxed border-l-2 border-accent pl-2.5 font-editorial"
          >
            “{cell.verbatimPassage}”
          </blockquote>
        ) : (
          <p
            data-testid="novelty-popover-verbatim"
            className="text-[12px] text-ink-muted italic"
          >
            No literal matching passage was found in the retrieved text for this facet.
          </p>
        )}
      </div>

      {graphError && (
        <p role="alert" className="text-[11.5px] text-signal-error">
          {graphError}
        </p>
      )}

      {/* Action bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={!canOpenPdf}
            onClick={handleOpenPdf}
            data-testid="novelty-open-pdf-btn"
            title={
              canOpenPdf
                ? 'Jump to this passage in Council PDF Viewer'
                : 'Import this paper into your local Library to inspect its PDF'
            }
          >
            <FileText className="size-3.5" aria-hidden="true" />
            <span>Open in PDF Viewer</span>
          </Button>

          <Button
            type="button"
            variant={addedToGraph ? 'secondary' : 'outline'}
            size="xs"
            disabled={!canAddGraph || addingToGraph}
            onClick={() => void handleAddToCitationGraph()}
            data-testid="novelty-add-graph-btn"
            title={
              canAddGraph
                ? 'Seed this paper in the session Citation Graph'
                : 'Paper has no DOI or OpenAlex identifier for graph expansion'
            }
          >
            {addingToGraph ? (
              <Spinner size="xs" />
            ) : addedToGraph ? (
              <Check className="size-3.5 text-signal-done" aria-hidden="true" />
            ) : (
              <GitBranch className="size-3.5" aria-hidden="true" />
            )}
            <span>{addedToGraph ? 'Added to Citation Graph' : 'Add to Citation Graph'}</span>
          </Button>
        </div>

        {externalHref && (
          <a
            href={externalHref}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="novelty-external-link"
            className="inline-flex items-center gap-1 text-[11.5px] font-medium text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded px-1 py-0.5"
          >
            <span>{paper.doi ? 'Open DOI' : 'View Source'}</span>
            <ExternalLink className="size-3" aria-hidden="true" />
          </a>
        )}
      </div>
    </div>
  );
});
