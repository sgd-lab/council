import { memo, useMemo } from 'react';
import { motion } from 'motion/react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  GitCompare,
  Info,
  X,
} from 'lucide-react';
import { BrainResearchIcon } from './icons';
import type { CitationVerdict } from '../council/types';
import { getCitationStatusDisplay } from '../council/citationStatus';
import { COUNCIL_MOTION } from '../design/motion';

export interface DiffToken {
  type: 'equal' | 'add' | 'remove';
  text: string;
}

/**
 * Clean, deterministic word-level LCS diff suitable for inline tracked changes.
 * Falls back to block replacement for very long passages (>900 tokens) to keep UI snappy.
 */
export function computeWordDiff(original: string, proposed: string): DiffToken[] {
  const origTokens = original.split(/(\s+)/).filter((t) => t.length > 0);
  const propTokens = proposed.split(/(\s+)/).filter((t) => t.length > 0);

  if (origTokens.length === 0 && propTokens.length === 0) return [];
  if (origTokens.length === 0) return [{ type: 'add', text: proposed }];
  if (propTokens.length === 0) return [{ type: 'remove', text: original }];

  if (origTokens.length * propTokens.length > 180_000) {
    return [
      { type: 'remove', text: original },
      { type: 'add', text: proposed },
    ];
  }

  const m = origTokens.length;
  const n = propTokens.length;
  const dp = new Uint16Array((m + 1) * (n + 1));

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (origTokens[i] === propTokens[j]) {
        dp[i * (n + 1) + j] = dp[(i + 1) * (n + 1) + (j + 1)] + 1;
      } else {
        const down = dp[(i + 1) * (n + 1) + j];
        const right = dp[i * (n + 1) + (j + 1)];
        dp[i * (n + 1) + j] = down >= right ? down : right;
      }
    }
  }

  const raw: DiffToken[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (origTokens[i] === propTokens[j]) {
      raw.push({ type: 'equal', text: origTokens[i] });
      i++;
      j++;
    } else if (dp[(i + 1) * (n + 1) + j] >= dp[i * (n + 1) + (j + 1)]) {
      raw.push({ type: 'remove', text: origTokens[i] });
      i++;
    } else {
      raw.push({ type: 'add', text: propTokens[j] });
      j++;
    }
  }
  while (i < m) {
    raw.push({ type: 'remove', text: origTokens[i++] });
  }
  while (j < n) {
    raw.push({ type: 'add', text: propTokens[j++] });
  }

  const merged: DiffToken[] = [];
  for (const tok of raw) {
    const prev = merged[merged.length - 1];
    if (prev && prev.type === tok.type) {
      prev.text += tok.text;
    } else {
      merged.push({ ...tok });
    }
  }
  return merged;
}

export interface InlineDiffProposal {
  source: 'copilot' | 'storm';
  title: string;
  subtitle?: string;
  originalText: string;
  proposedText: string;
  rationale: string;
  citationsUsed?: string[];
  verdict?: CitationVerdict;
  supportingQuotes?: Array<{
    evidenceId?: string;
    docId?: string;
    title: string;
    quote: string;
    pageNumber?: number;
  }>;
}

interface InlineDiffBannerProps {
  proposal: InlineDiffProposal;
  onAccept: (proposal: InlineDiffProposal) => void;
  onReject: () => void;
  onInspectEvidence?: (evId: string) => void;
  acceptLabel?: string;
  className?: string;
}

export const InlineDiffBanner = memo(function InlineDiffBanner({
  proposal,
  onAccept,
  onReject,
  onInspectEvidence,
  acceptLabel = 'Accept Patch',
  className = '',
}: InlineDiffBannerProps) {
  const diffTokens = useMemo(
    () => computeWordDiff(proposal.originalText, proposal.proposedText),
    [proposal.originalText, proposal.proposedText],
  );

  const stats = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const tok of diffTokens) {
      const words = tok.text.trim() ? tok.text.trim().split(/\s+/).length : 0;
      if (tok.type === 'add') added += words;
      if (tok.type === 'remove') removed += words;
    }
    return { added, removed };
  }, [diffTokens]);

  const verdictDisplay = proposal.verdict
    ? getCitationStatusDisplay(proposal.verdict, true)
    : null;

  const hasTextChange =
    proposal.proposedText.trim().length > 0 &&
    proposal.proposedText.trim() !== proposal.originalText.trim();

  return (
    <motion.div
      initial={{ opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -8 }}
      transition={COUNCIL_MOTION.springSnappy}
      role="region"
      aria-label={`Proposed tracked diff: ${proposal.title}`}
      data-testid="inline-diff-banner"
      className={`rounded-2xl border border-hairline-strong bg-elevated shadow-[var(--shadow-popover)] overflow-hidden ${className}`}
    >
      <div className="px-4 py-3 border-b border-hairline bg-paper flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="inline-flex items-center justify-center w-6 h-6 rounded-lg bg-accent-tint text-accent shrink-0">
            {proposal.source === 'copilot' ? (
              <BrainResearchIcon className="w-3.5 h-3.5" aria-hidden="true" />
            ) : (
              <GitCompare className="w-3.5 h-3.5" aria-hidden="true" />
            )}
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[12.5px] font-semibold text-ink truncate">
                {proposal.title}
              </span>
              {verdictDisplay && (
                <span
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border font-mono text-[10px] font-medium ${verdictDisplay.bg}`}
                >
                  {verdictDisplay.icon === 'verified' ? (
                    <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                  ) : verdictDisplay.icon === 'partial' ? (
                    <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                  ) : verdictDisplay.icon === 'alert' ? (
                    <AlertCircle className="w-3 h-3" aria-hidden="true" />
                  ) : (
                    <Info className="w-3 h-3" aria-hidden="true" />
                  )}
                  {verdictDisplay.label}
                </span>
              )}
              <span className="font-mono text-[10.5px] tabular-nums text-ink-muted">
                <span className="text-signal-done">+{stats.added}</span>
                {' / '}
                <span className="text-signal-error">-{stats.removed}</span> words
              </span>
            </div>
            {proposal.subtitle && (
              <div className="text-[11px] text-ink-muted truncate">{proposal.subtitle}</div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            data-testid="inline-diff-reject-btn"
            onClick={onReject}
            className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] font-medium rounded-lg"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
            Reject
          </button>
          {hasTextChange && (
            <motion.button
              type="button"
              whileTap={COUNCIL_MOTION.tactileTap}
              data-testid="inline-diff-accept-btn"
              onClick={() => onAccept(proposal)}
              className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-3 py-1 text-[11.5px] font-medium rounded-lg"
            >
              <Check className="w-3.5 h-3.5" aria-hidden="true" />
              {acceptLabel}
            </motion.button>
          )}
        </div>
      </div>

      <div className="p-4 space-y-3">
        {proposal.rationale && (
          <p className="text-[12px] text-ink-secondary leading-relaxed">
            <span className="font-semibold text-ink">Rationale: </span>
            {proposal.rationale}
          </p>
        )}

        <div
          data-testid="inline-diff-content"
          className="rounded-xl border border-hairline bg-desk px-3.5 py-3 font-editorial text-[13.5px] leading-[1.7] text-ink whitespace-pre-wrap max-h-60 overflow-y-auto"
        >
          {diffTokens.map((tok, idx) => {
            if (tok.type === 'remove') {
              return (
                <del
                  key={idx}
                  className="bg-error-tint text-signal-error line-through decoration-signal-error/70 px-0.5 rounded-[3px]"
                >
                  {tok.text}
                </del>
              );
            }
            if (tok.type === 'add') {
              return (
                <ins
                  key={idx}
                  className="bg-done-tint text-signal-done no-underline font-medium px-0.5 rounded-[3px]"
                >
                  {tok.text}
                </ins>
              );
            }
            return <span key={idx}>{tok.text}</span>;
          })}
        </div>

        {proposal.citationsUsed && proposal.citationsUsed.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink-muted">
            <span className="font-medium text-ink-secondary">Grounded in:</span>
            {proposal.citationsUsed.map((evId) => (
              <button
                key={evId}
                type="button"
                onClick={() => onInspectEvidence?.(evId)}
                className="font-mono text-[10.5px] px-1.5 py-0.5 rounded bg-accent-tint text-accent border border-hairline hover:border-accent transition-colors"
              >
                [{evId}]
              </button>
            ))}
          </div>
        )}

        {proposal.supportingQuotes && proposal.supportingQuotes.length > 0 && (
          <div className="space-y-1.5 pt-1 border-t border-hairline">
            <div className="text-[10.5px] font-mono uppercase tracking-[0.05em] text-ink-muted">
              Supporting Excerpts
            </div>
            <div className="space-y-1.5 max-h-32 overflow-y-auto">
              {proposal.supportingQuotes.slice(0, 3).map((sq, idx) => (
                <div
                  key={idx}
                  className="rounded-lg border border-hairline bg-paper px-3 py-2 text-[11.5px] space-y-0.5"
                >
                  <div className="font-medium text-ink flex items-center justify-between gap-2">
                    <span className="truncate">{sq.title}</span>
                    {sq.pageNumber && (
                      <span className="font-mono text-[10px] text-ink-muted shrink-0">
                        p.{sq.pageNumber}
                      </span>
                    )}
                  </div>
                  <p className="font-editorial text-ink-secondary line-clamp-2">“{sq.quote}”</p>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </motion.div>
  );
});
