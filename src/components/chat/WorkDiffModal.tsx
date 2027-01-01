/**
 * WorkDiffModal: dedicated side-by-side & unified diff inspector for subagent
 * `file_edit` / `draft_write` work items, with Copy Diff and optional Propose Patch
 * into the active Council Report Manuscript.
 */

import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Columns2,
  Copy,
  GitCompare,
  Rows3,
  X,
} from 'lucide-react';
import { FileDiffIcon } from '../icons';
import { cn } from '../../lib/utils';
import type { TimelineWorkEntry } from './TimelineWorkGroupRows.logic';

export interface WorkDiffModalProps {
  entry: TimelineWorkEntry | null;
  onClose: () => void;
  onProposeToManuscript?: (entry: TimelineWorkEntry) => void;
}

interface ParsedDiffRow {
  readonly kind: 'hunk' | 'context' | 'add' | 'del' | 'meta';
  readonly leftNo: number | null;
  readonly rightNo: number | null;
  readonly text: string;
}

export function parseUnifiedDiffLines(diff: string): ParsedDiffRow[] {
  const rows: ParsedDiffRow[] = [];
  let left = 0;
  let right = 0;
  for (const rawLine of diff.split('\n')) {
    if (rawLine.startsWith('@@')) {
      const m = /@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(rawLine);
      if (m) {
        left = Number(m[1]) || 1;
        right = Number(m[2]) || 1;
      }
      rows.push({ kind: 'hunk', leftNo: null, rightNo: null, text: rawLine });
      continue;
    }
    if (rawLine.startsWith('--- ') || rawLine.startsWith('+++ ')) {
      rows.push({ kind: 'meta', leftNo: null, rightNo: null, text: rawLine });
      continue;
    }
    if (rawLine.startsWith('+')) {
      rows.push({ kind: 'add', leftNo: null, rightNo: right || null, text: rawLine.slice(1) });
      if (right > 0) right += 1;
      continue;
    }
    if (rawLine.startsWith('-')) {
      rows.push({ kind: 'del', leftNo: left || null, rightNo: null, text: rawLine.slice(1) });
      if (left > 0) left += 1;
      continue;
    }
    rows.push({
      kind: 'context',
      leftNo: left || null,
      rightNo: right || null,
      text: rawLine.startsWith(' ') ? rawLine.slice(1) : rawLine,
    });
    if (left > 0) left += 1;
    if (right > 0) right += 1;
  }
  return rows;
}

export const WorkDiffModal = memo(function WorkDiffModal({
  entry,
  onClose,
  onProposeToManuscript,
}: WorkDiffModalProps) {
  const [viewMode, setViewMode] = useState<'unified' | 'split'>(() =>
    typeof window !== 'undefined' && window.innerWidth < 768 ? 'unified' : 'split',
  );
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!entry) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [entry, onClose]);

  const parsedRows = useMemo(
    () => (entry?.diff ? parseUnifiedDiffLines(entry.diff) : []),
    [entry?.diff],
  );

  const splitPairs = useMemo(() => {
    const pairs: Array<{ left: ParsedDiffRow | null; right: ParsedDiffRow | null }> = [];
    let i = 0;
    while (i < parsedRows.length) {
      const row = parsedRows[i]!;
      if (row.kind === 'del') {
        const dels: ParsedDiffRow[] = [];
        const adds: ParsedDiffRow[] = [];
        while (i < parsedRows.length && parsedRows[i]!.kind === 'del') {
          dels.push(parsedRows[i]!);
          i += 1;
        }
        while (i < parsedRows.length && parsedRows[i]!.kind === 'add') {
          adds.push(parsedRows[i]!);
          i += 1;
        }
        const max = Math.max(dels.length, adds.length);
        for (let k = 0; k < max; k++) {
          pairs.push({ left: dels[k] ?? null, right: adds[k] ?? null });
        }
        continue;
      }
      if (row.kind === 'add') {
        pairs.push({ left: null, right: row });
      } else {
        pairs.push({ left: row, right: row });
      }
      i += 1;
    }
    return pairs;
  }, [parsedRows]);

  if (!entry) return null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(entry.diff || entry.afterSnippet || entry.snippet || '');
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  const modal = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Diff viewer: ${entry.title}`}
      data-testid="work-diff-modal"
      onClick={onClose}
      className="fixed inset-0 z-[80] bg-[var(--c-backdrop)] backdrop-blur-[2px] flex items-center justify-center p-4 sm:p-6"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-5xl max-h-[90dvh] rounded-2xl border border-hairline-strong bg-paper shadow-[var(--shadow-popover)] flex flex-col overflow-hidden"
      >
        <header className="shrink-0 px-3 sm:px-4 py-2.5 border-b border-hairline bg-desk/80 flex flex-wrap items-center justify-between gap-2 sm:gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <FileDiffIcon className="size-4 text-accent shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-ink truncate">
                {entry.sectionTitle || entry.targetPath || entry.title}
              </div>
              <div className="flex items-center gap-2 font-mono text-[10.5px] text-ink-muted">
                {entry.targetPath && <span className="truncate">{entry.targetPath}</span>}
                {typeof entry.additions === 'number' && (
                  <span className="text-signal-done">+{entry.additions}</span>
                )}
                {typeof entry.deletions === 'number' && (
                  <span className="text-signal-error">−{entry.deletions}</span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <div className="inline-flex rounded-lg border border-hairline bg-paper p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setViewMode('split')}
                className={cn(
                  'inline-flex items-center gap-1 px-2 py-0.5 rounded-md transition-colors',
                  viewMode === 'split' ? 'bg-accent-tint text-accent font-medium' : 'text-ink-muted hover:text-ink',
                )}
              >
                <Columns2 className="size-3" aria-hidden="true" />
                <span>Split</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('unified')}
                className={cn(
                  'inline-flex items-center gap-1 px-2 py-0.5 rounded-md transition-colors',
                  viewMode === 'unified' ? 'bg-accent-tint text-accent font-medium' : 'text-ink-muted hover:text-ink',
                )}
              >
                <Rows3 className="size-3" aria-hidden="true" />
                <span>Unified</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => void handleCopy()}
              className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium"
            >
              {copied ? <Check className="size-3 text-signal-done" /> : <Copy className="size-3" />}
              <span>{copied ? 'Copied' : 'Copy diff'}</span>
            </button>

            {onProposeToManuscript && (entry.afterSnippet || entry.snippet) && (
              <button
                type="button"
                onClick={() => {
                  onProposeToManuscript(entry);
                  onClose();
                }}
                data-testid="diff-modal-propose-patch"
                className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium"
              >
                <GitCompare className="size-3" aria-hidden="true" />
                <span>Propose to Manuscript</span>
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label="Close diff viewer"
              className="size-7 rounded-lg inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-recessed transition-colors"
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          </div>
        </header>

        <div className="flex-1 min-h-0 overflow-auto bg-paper font-mono text-[11.5px] leading-[1.55]">
          {parsedRows.length === 0 ? (
            <div className="p-6 text-center text-ink-muted font-sans text-[12.5px]">
              {entry.afterSnippet || entry.snippet || 'No diff lines available for this entry.'}
            </div>
          ) : viewMode === 'unified' ? (
            <div className="min-w-full">
              {parsedRows.map((row, idx) => (
                <div
                  key={idx}
                  className={cn(
                    'grid grid-cols-[44px_44px_18px_1fr] border-b border-hairline/25',
                    row.kind === 'add' && 'bg-done-tint/55 text-signal-done',
                    row.kind === 'del' && 'bg-error-tint/55 text-signal-error',
                    row.kind === 'hunk' && 'bg-accent-tint/45 text-accent font-medium',
                    row.kind === 'meta' && 'bg-desk/60 text-ink-faint',
                  )}
                >
                  <span className="px-2 py-0.5 text-right text-[10px] text-ink-faint select-none border-r border-hairline/40">
                    {row.leftNo ?? ''}
                  </span>
                  <span className="px-2 py-0.5 text-right text-[10px] text-ink-faint select-none border-r border-hairline/40">
                    {row.rightNo ?? ''}
                  </span>
                  <span className="text-center py-0.5 select-none">
                    {row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ' '}
                  </span>
                  <span className="px-2 py-0.5 whitespace-pre-wrap break-words select-text">
                    {row.text || ' '}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="min-w-full">
              {splitPairs.map((pair, idx) => {
                if (pair.left?.kind === 'hunk' || pair.left?.kind === 'meta') {
                  return (
                    <div
                      key={idx}
                      className={cn(
                        'px-3 py-0.5 border-b border-hairline/30',
                        pair.left.kind === 'hunk'
                          ? 'bg-accent-tint/45 text-accent font-medium'
                          : 'bg-desk/60 text-ink-faint',
                      )}
                    >
                      {pair.left.text}
                    </div>
                  );
                }
                return (
                  <div key={idx} className="grid grid-cols-2 border-b border-hairline/25">
                    <div
                      className={cn(
                        'grid grid-cols-[42px_1fr] border-r border-hairline/50',
                        pair.left?.kind === 'del' && 'bg-error-tint/55 text-signal-error',
                        !pair.left && 'bg-desk/35',
                      )}
                    >
                      <span className="px-2 py-0.5 text-right text-[10px] text-ink-faint select-none border-r border-hairline/30">
                        {pair.left?.leftNo ?? ''}
                      </span>
                      <span className="px-2 py-0.5 whitespace-pre-wrap break-words select-text">
                        {pair.left?.text ?? ''}
                      </span>
                    </div>
                    <div
                      className={cn(
                        'grid grid-cols-[42px_1fr]',
                        pair.right?.kind === 'add' && 'bg-done-tint/55 text-signal-done',
                        !pair.right && 'bg-desk/35',
                      )}
                    >
                      <span className="px-2 py-0.5 text-right text-[10px] text-ink-faint select-none border-r border-hairline/30">
                        {pair.right?.rightNo ?? ''}
                      </span>
                      <span className="px-2 py-0.5 whitespace-pre-wrap break-words select-text">
                        {pair.right?.text ?? ''}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal;
});
