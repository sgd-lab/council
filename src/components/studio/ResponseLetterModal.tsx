import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Download, FileText, Loader2, RefreshCw, X } from 'lucide-react';
import { councilClient } from '../../council/client';
import { triggerBlobDownload } from '../../council/downloadHelper';
import type { RoundTripImportRecord } from '../../council/roundTripTypes';
import { GitMergeAiIcon } from '../icons';
import { Skeleton } from '../ui';

export interface ResponseLetterModalProps {
  open: boolean;
  importRecord: RoundTripImportRecord;
  manuscriptTitle: string;
  onClose: () => void;
  onShowToast?: (message: string, durationMs?: number) => void;
}

/**
 * Safe, zero-HTML-injection Markdown preview renderer for the Point-by-Point
 * Response Letter modal. Renders headings, blockquotes, bullets, bold labels,
 * and paragraphs using escaped React nodes.
 */
function renderSafeMarkdownPreview(markdown: string) {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: Array<{ key: string; node: React.ReactNode }> = [];

  const renderInlineBoldItalic = (text: string, prefixKey: string): React.ReactNode[] => {
    const tokens = text.split(/(\*\*[^*]+\*\*|\*[^*]+\*)/g);
    return tokens.map((tok, idx) => {
      if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
        return (
          <strong key={`${prefixKey}-${idx}`} className="font-semibold text-ink">
            {tok.slice(2, -2)}
          </strong>
        );
      }
      if (tok.startsWith('*') && tok.endsWith('*') && tok.length > 2) {
        return (
          <em key={`${prefixKey}-${idx}`} className="italic text-ink-secondary">
            {tok.slice(1, -1)}
          </em>
        );
      }
      return <span key={`${prefixKey}-${idx}`}>{tok}</span>;
    });
  };

  lines.forEach((rawLine, idx) => {
    const line = rawLine.trim();
    if (!line) return;
    if (/^---+$/.test(line)) {
      blocks.push({
        key: `hr-${idx}`,
        node: <hr key={`hr-${idx}`} className="border-hairline my-3" />,
      });
      return;
    }
    if (line.startsWith('# ')) {
      blocks.push({
        key: `h1-${idx}`,
        node: (
          <h2 key={`h1-${idx}`} className="text-lg font-serif font-semibold text-ink tracking-tight">
            {line.slice(2)}
          </h2>
        ),
      });
      return;
    }
    if (line.startsWith('## ')) {
      blocks.push({
        key: `h2-${idx}`,
        node: (
          <h3
            key={`h2-${idx}`}
            className="text-sm font-semibold text-ink border-b border-hairline pb-1 pt-3"
          >
            {line.slice(3)}
          </h3>
        ),
      });
      return;
    }
    if (line.startsWith('### ')) {
      blocks.push({
        key: `h3-${idx}`,
        node: (
          <h4 key={`h3-${idx}`} className="text-xs font-semibold text-accent pt-2">
            {line.slice(4)}
          </h4>
        ),
      });
      return;
    }
    if (line.startsWith('> ')) {
      blocks.push({
        key: `bq-${idx}`,
        node: (
          <blockquote
            key={`bq-${idx}`}
            className="border-l-2 border-accent/60 bg-desk/70 pl-3 py-1.5 pr-2 rounded-r text-xs text-ink leading-relaxed"
          >
            {renderInlineBoldItalic(line.slice(2), `bq-${idx}`)}
          </blockquote>
        ),
      });
      return;
    }
    if (line.startsWith('- ')) {
      blocks.push({
        key: `li-${idx}`,
        node: (
          <div key={`li-${idx}`} className="flex gap-2 pl-2 text-xs text-ink leading-relaxed">
            <span className="text-ink-muted select-none">•</span>
            <span>{renderInlineBoldItalic(line.slice(2), `li-${idx}`)}</span>
          </div>
        ),
      });
      return;
    }
    blocks.push({
      key: `p-${idx}`,
      node: (
        <p key={`p-${idx}`} className="text-xs text-ink leading-relaxed">
          {renderInlineBoldItalic(line, `p-${idx}`)}
        </p>
      ),
    });
  });

  return blocks.map((b) => b.node);
}

export const ResponseLetterModal = memo(function ResponseLetterModal({
  open,
  importRecord,
  manuscriptTitle,
  onClose,
  onShowToast,
}: ResponseLetterModalProps) {
  const [addressee, setAddressee] = useState(
    importRecord.reviewerName ? `Dear ${importRecord.reviewerName},` : 'Dear Supervisor,',
  );
  const [openingNote, setOpeningNote] = useState('');
  const [includeUnresolved, setIncludeUnresolved] = useState(true);
  const [viewMode, setViewMode] = useState<'preview' | 'raw'>('preview');

  const [loading, setLoading] = useState(false);
  const [downloadingDocx, setDownloadingDocx] = useState(false);
  const [copied, setCopied] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [markdown, setMarkdown] = useState('');
  const [filename, setFilename] = useState('response-letter.md');
  const [itemCount, setItemCount] = useState(0);

  const abortRef = useRef<AbortController | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setAddressee(
      importRecord.reviewerName ? `Dear ${importRecord.reviewerName},` : 'Dear Supervisor,',
    );
  }, [importRecord.id, importRecord.reviewerName]);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    };
  }, []);

  const fetchPreview = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setErrorMessage(null);

    try {
      const res = await councilClient.generateRoundTripResponseLetter(
        importRecord.id,
        {
          addressee: addressee.trim() || undefined,
          manuscriptTitle: manuscriptTitle.trim() || undefined,
          openingNote: openingNote.trim() || undefined,
          includeUnresolved,
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setMarkdown(res.markdown);
      setFilename(res.filename);
      setItemCount(res.itemCount);
    } catch (err) {
      if (controller.signal.aborted || (err as Error)?.name === 'AbortError') return;
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to generate Response Letter preview.',
      );
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [addressee, importRecord.id, includeUnresolved, manuscriptTitle, openingNote]);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      void fetchPreview();
    }, 300);
    return () => {
      clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, [open, fetchPreview]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  const handleCopyMarkdown = useCallback(async () => {
    if (!markdown) return;
    try {
      await navigator.clipboard.writeText(markdown);
      setCopied(true);
      onShowToast?.('Response Letter Markdown copied to clipboard.');
      if (copiedTimerRef.current !== null) {
        clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = setTimeout(() => {
        copiedTimerRef.current = null;
        setCopied(false);
      }, 2_000);
    } catch {
      setErrorMessage('Clipboard access denied by browser.');
    }
  }, [markdown, onShowToast]);

  const handleDownloadMd = useCallback(() => {
    if (!markdown) return;
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    triggerBlobDownload(blob, filename.endsWith('.md') ? filename : `${filename}.md`);
    onShowToast?.('Downloaded Response Letter (.md).');
  }, [filename, markdown, onShowToast]);

  const handleDownloadDocx = useCallback(async () => {
    setDownloadingDocx(true);
    setErrorMessage(null);
    try {
      const { blob, filename: docxFilename } =
        await councilClient.downloadRoundTripResponseLetterDocx(importRecord.id, {
          addressee: addressee.trim() || undefined,
          manuscriptTitle: manuscriptTitle.trim() || undefined,
          openingNote: openingNote.trim() || undefined,
          includeUnresolved,
        });
      triggerBlobDownload(blob, docxFilename);
      onShowToast?.(`Downloaded ${docxFilename}`);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to export Response Letter (.docx).',
      );
    } finally {
      setDownloadingDocx(false);
    }
  }, [addressee, importRecord.id, includeUnresolved, manuscriptTitle, onShowToast, openingNote]);

  if (!open) return null;

  const modal = (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="Point-by-Point Response Letter"
      data-testid="response-letter-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-hairline bg-surface shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-hairline bg-desk/60 px-5 py-3.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-hairline bg-surface text-accent">
              <GitMergeAiIcon className="h-4 w-4" aria-hidden />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-ink truncate">
                Point-by-Point Response Letter
              </h2>
              <p className="text-[11px] text-ink-muted truncate tabular-nums">
                {importRecord.filename} · {itemCount} point{itemCount === 1 ? '' : 's'} ·{' '}
                {importRecord.summary.citationPreservationPct}% citation links preserved
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <div className="inline-flex rounded-lg border border-hairline bg-surface p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setViewMode('preview')}
                className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                  viewMode === 'preview'
                    ? 'bg-accent/15 text-ink'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                Preview
              </button>
              <button
                type="button"
                onClick={() => setViewMode('raw')}
                className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                  viewMode === 'raw'
                    ? 'bg-accent/15 text-ink'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                Markdown
              </button>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Response Letter"
              className="rounded-lg p-1.5 text-ink-muted hover:bg-desk hover:text-ink transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Letter Options Strip */}
        <div className="grid grid-cols-1 gap-2.5 border-b border-hairline bg-desk/35 px-5 py-3 sm:grid-cols-12">
          <div className="sm:col-span-4">
            <label className="block text-[10px] font-medium uppercase tracking-wider text-ink-muted mb-1">
              Addressee
            </label>
            <input
              type="text"
              value={addressee}
              onChange={(e) => setAddressee(e.target.value)}
              placeholder="Dear Dr. Rivera,"
              className="w-full rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-xs text-ink focus:outline-none focus:border-accent"
            />
          </div>
          <div className="sm:col-span-5">
            <label className="block text-[10px] font-medium uppercase tracking-wider text-ink-muted mb-1">
              Custom Opening Note (Optional)
            </label>
            <input
              type="text"
              value={openingNote}
              onChange={(e) => setOpeningNote(e.target.value)}
              placeholder="Leave blank for publication-ready default intro..."
              className="w-full rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-xs text-ink focus:outline-none focus:border-accent"
            />
          </div>
          <div className="sm:col-span-3 flex items-end justify-between gap-2">
            <label className="flex items-center gap-1.5 text-[11px] text-ink-muted cursor-pointer select-none pb-1.5">
              <input
                type="checkbox"
                checked={includeUnresolved}
                onChange={(e) => setIncludeUnresolved(e.target.checked)}
                className="rounded border-hairline accent-accent"
              />
              <span>Include open</span>
            </label>
            <button
              type="button"
              onClick={() => void fetchPreview()}
              disabled={loading}
              className="inline-flex items-center gap-1 rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-desk transition-colors disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5 bg-surface">
          {errorMessage && (
            <div className="mb-4 rounded-xl border border-error-border bg-error-tint px-3.5 py-2.5 text-xs text-signal-error">
              {errorMessage}
            </div>
          )}

          {loading ? (
            <div
              role="status"
              aria-busy="true"
              aria-label="Formatting point-by-point response letter"
              className="mx-auto max-w-3xl space-y-4 rounded-xl border border-hairline bg-paper p-6 shadow-xs"
            >
              <Skeleton className="h-6 w-2/3" />
              <Skeleton className="h-3.5 w-1/3" />
              <div className="space-y-2.5 pt-2">
                <Skeleton className="h-3.5 w-full" />
                <Skeleton className="h-3.5 w-[94%]" />
                <Skeleton className="h-3.5 w-[82%]" />
              </div>
              <div className="rounded-lg border border-hairline bg-desk/50 p-4 space-y-2">
                <Skeleton className="h-3.5 w-1/2" />
                <Skeleton className="h-3 w-full" />
                <Skeleton className="h-3 w-[88%]" />
              </div>
            </div>
          ) : viewMode === 'preview' ? (
            <div
              data-testid="response-letter-preview"
              className="mx-auto max-w-3xl space-y-2.5 rounded-xl border border-hairline bg-paper p-6 shadow-xs"
            >
              {renderSafeMarkdownPreview(markdown)}
            </div>
          ) : (
            <pre
              data-testid="response-letter-raw"
              className="mx-auto max-w-3xl whitespace-pre-wrap break-words rounded-xl border border-hairline bg-desk p-4 font-mono text-[11px] text-ink leading-relaxed"
            >
              {markdown}
            </pre>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline bg-desk/60 px-5 py-3">
          <span className="text-[11px] text-ink-muted">
            Grouped by page & section · Quotes reviewer verbatim · Cites linked Vault evidence
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCopyMarkdown()}
              disabled={!markdown || loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-desk transition-colors disabled:opacity-50"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-signal-done" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copied ? 'Copied' : 'Copy Markdown'}</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadMd}
              disabled={!markdown || loading}
              data-testid="response-letter-download-md"
              className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-desk transition-colors disabled:opacity-50"
            >
              <FileText className="h-3.5 w-3.5" />
              <span>Download .md</span>
            </button>
            <button
              type="button"
              onClick={() => void handleDownloadDocx()}
              disabled={downloadingDocx || loading}
              data-testid="response-letter-download-docx"
              className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-xs font-medium text-white hover:opacity-95 transition-opacity disabled:opacity-50"
            >
              {downloadingDocx ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              <span>Download .docx</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal;
});
