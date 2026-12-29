import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { useToastManager } from '../ui';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Edit3,
  Loader2,
  RefreshCw,
  ShieldAlert,
  X,
  XCircle,
} from 'lucide-react';
import { SealCheckIcon } from '../icons';
import { useVirtualRows } from '../matrix/useVirtualRows';
import type {
  ReportProvenanceResponse,
  SentenceProvenanceRecord,
} from '../../council/types';

export type ReviewerFilterKind =
  | 'all'
  | 'disagreements'
  | 'needs_check'
  | 'approved'
  | 'rejected'
  | 'needs_revision';

interface ReviewerModeSurfaceProps {
  provenance: ReportProvenanceResponse | null;
  loading: boolean;
  error: string | null;
  filter: ReviewerFilterKind;
  onChangeFilter: (next: ReviewerFilterKind) => void;
  selectedClaimId: string | null;
  onSelectClaim: (claim: SentenceProvenanceRecord) => void;
  onRefresh: () => void;
  onExitReviewerMode: () => void;
  onNavigateClaim: (direction: 'prev' | 'next') => void;
  onQuickCycleDecision?: (
    claim: SentenceProvenanceRecord,
    nextDecision: 'approved' | 'needs_revision' | 'rejected',
  ) => void;
}

function getSentenceTrustChip(claim: SentenceProvenanceRecord): {
  label: string;
  chipClass: string;
  highlightClass: string;
  icon: 'approved' | 'rejected' | 'revision' | 'disagreement' | 'supported' | 'warn' | 'unaudited';
} {
  if (claim.review && !claim.reviewStale) {
    if (claim.review.decision === 'approved') {
      return {
        label: 'Approved',
        chipClass: 'bg-done-tint border-done-border text-signal-done',
        highlightClass: 'border-done-border bg-done-tint/40',
        icon: 'approved',
      };
    }
    if (claim.review.decision === 'rejected') {
      return {
        label: 'Rejected',
        chipClass: 'bg-error-tint border-error-border text-signal-error',
        highlightClass: 'border-error-border bg-error-tint/45',
        icon: 'rejected',
      };
    }
    if (claim.review.decision === 'needs_revision') {
      return {
        label: 'Needs revision',
        chipClass: 'bg-warn-tint border-warn-border text-signal-warn',
        highlightClass: 'border-warn-border bg-warn-tint/45',
        icon: 'revision',
      };
    }
  }

  if (claim.hasDisagreement || claim.auditVerdict === 'contradicted' || claim.auditVerdict === 'retracted') {
    return {
      label: 'Disagreement',
      chipClass: 'bg-error-tint border-error-border text-signal-error',
      highlightClass: 'border-error-border bg-error-tint/35',
      icon: 'disagreement',
    };
  }

  if (claim.auditVerdict === 'supported') {
    return {
      label: 'Supported',
      chipClass: 'bg-done-tint border-done-border text-signal-done',
      highlightClass: 'border-hairline hover:border-done-border bg-paper',
      icon: 'supported',
    };
  }

  if (
    claim.auditVerdict === 'numeric_mismatch' ||
    claim.auditVerdict === 'scope_overclaim' ||
    claim.auditVerdict === 'unsupported' ||
    claim.auditVerdict === 'uncited_claim'
  ) {
    return {
      label: 'Needs check',
      chipClass: 'bg-warn-tint border-warn-border text-signal-warn',
      highlightClass: 'border-warn-border bg-warn-tint/30',
      icon: 'warn',
    };
  }

  return {
    label: 'Needs check',
    chipClass: 'bg-desk border-hairline text-ink-secondary',
    highlightClass: 'border-hairline bg-paper',
    icon: 'unaudited',
  };
}

export function filterProvenanceClaims(
  sentences: SentenceProvenanceRecord[],
  filter: ReviewerFilterKind,
): SentenceProvenanceRecord[] {
  switch (filter) {
    case 'disagreements':
      return sentences.filter((s) => s.hasDisagreement);
    case 'needs_check':
      return sentences.filter(
        (s) =>
          s.auditVerdict !== 'supported' ||
          s.hasDisagreement ||
          (!s.reviewStale && s.review?.decision === 'needs_revision'),
      );
    case 'approved':
      return sentences.filter((s) => !s.reviewStale && s.review?.decision === 'approved');
    case 'rejected':
      return sentences.filter((s) => !s.reviewStale && s.review?.decision === 'rejected');
    case 'needs_revision':
      return sentences.filter((s) => !s.reviewStale && s.review?.decision === 'needs_revision');
    case 'all':
    default:
      return sentences;
  }
}

type ReviewerVirtualRow =
  | { kind: 'section'; key: string; sectionSlug: string; sectionTitle: string }
  | { kind: 'claim'; key: string; claim: SentenceProvenanceRecord };

export const ReviewerModeSurface = memo(function ReviewerModeSurface({
  provenance,
  loading,
  error,
  filter,
  onChangeFilter,
  selectedClaimId,
  onSelectClaim,
  onRefresh,
  onExitReviewerMode,
  onNavigateClaim,
  onQuickCycleDecision,
}: ReviewerModeSurfaceProps) {
  const toastManager = useToastManager();
  const [optimisticDecisions, setOptimisticDecisions] = useState<
    Record<string, 'approved' | 'needs_revision' | 'rejected'>
  >({});

  const cycleTrustDecision = useCallback(
    (claim: SentenceProvenanceRecord) => {
      const current = optimisticDecisions[claim.claimId] ?? claim.review?.decision;
      const next: 'approved' | 'needs_revision' | 'rejected' =
        current === 'approved'
          ? 'needs_revision'
          : current === 'needs_revision'
            ? 'rejected'
            : 'approved';
      const prev = optimisticDecisions[claim.claimId];
      setOptimisticDecisions((map) => ({ ...map, [claim.claimId]: next }));
      onQuickCycleDecision?.(claim, next);
      const label =
        next === 'approved' ? 'Approved' : next === 'needs_revision' ? 'Needs Edit' : 'Rejected';
      toastManager.add({
        title: `Claim marked ${label}`,
        description: claim.sentenceText.slice(0, 72),
        timeout: 4500,
        data: {
          status: 'success',
          undoLabel: 'Undo',
          undoDurationMs: 4500,
          onUndo: () => {
            setOptimisticDecisions((map) => {
              const copy = { ...map };
              if (prev) copy[claim.claimId] = prev;
              else delete copy[claim.claimId];
              return copy;
            });
          },
        },
      });
    },
    [onQuickCycleDecision, optimisticDecisions, toastManager],
  );
  const allSentences = provenance?.sentences ?? [];
  const filteredSentences = useMemo(
    () => filterProvenanceClaims(allSentences, filter),
    [allSentences, filter],
  );

  const flatRows = useMemo<ReviewerVirtualRow[]>(() => {
    const map = new Map<
      string,
      { sectionSlug: string; sectionTitle: string; claims: SentenceProvenanceRecord[] }
    >();
    for (const claim of filteredSentences) {
      const existing = map.get(claim.sectionSlug);
      if (existing) {
        existing.claims.push(claim);
      } else {
        map.set(claim.sectionSlug, {
          sectionSlug: claim.sectionSlug,
          sectionTitle: claim.sectionTitle,
          claims: [claim],
        });
      }
    }
    const rows: ReviewerVirtualRow[] = [];
    for (const group of map.values()) {
      rows.push({
        kind: 'section',
        key: `sec:${group.sectionSlug}`,
        sectionSlug: group.sectionSlug,
        sectionTitle: group.sectionTitle,
      });
      for (const claim of group.claims) {
        rows.push({
          kind: 'claim',
          key: `claim:${claim.claimId}`,
          claim,
        });
      }
    }
    return rows;
  }, [filteredSentences]);

  const virtual = useVirtualRows({
    totalCount: flatRows.length,
    estimatedRowHeight: 112,
    overscan: 5,
    defaultViewportHeight: 640,
  });

  const handleMeasureRow = useCallback(
    (index: number, el: HTMLDivElement | null) => {
      if (!el) return;
      const height = el.offsetHeight;
      if (height > 0) {
        virtual.measureRowHeight(index, height);
      }
    },
    [virtual.measureRowHeight],
  );

  useEffect(() => {
    if (!selectedClaimId) return;
    const idx = flatRows.findIndex(
      (r) => r.kind === 'claim' && r.claim.claimId === selectedClaimId,
    );
    if (idx >= 0) {
      virtual.scrollToRow(idx, 'center');
    }
  }, [selectedClaimId, flatRows, virtual.scrollToRow]);

  const summary = provenance?.summary;

  const needsCheckCount = useMemo(
    () =>
      allSentences.reduce(
        (acc, s) => acc + (s.auditVerdict !== 'supported' || s.hasDisagreement ? 1 : 0),
        0,
      ),
    [allSentences],
  );

  const filterButtons = useMemo<
    Array<{ id: ReviewerFilterKind; label: string; count: number }>
  >(
    () => [
      { id: 'all', label: 'All', count: allSentences.length },
      { id: 'disagreements', label: 'Disagreements', count: summary?.disagreementCount ?? 0 },
      { id: 'needs_check', label: 'Needs check', count: needsCheckCount },
      { id: 'approved', label: 'Approved', count: summary?.approvedCount ?? 0 },
      { id: 'needs_revision', label: 'Revisions', count: summary?.needsRevisionCount ?? 0 },
      { id: 'rejected', label: 'Rejected', count: summary?.rejectedCount ?? 0 },
    ],
    [
      allSentences.length,
      needsCheckCount,
      summary?.disagreementCount,
      summary?.approvedCount,
      summary?.needsRevisionCount,
      summary?.rejectedCount,
    ],
  );

  return (
    <div data-testid="reviewer-mode-surface" className="space-y-5">
      {/* Sticky Summary Bar */}
      <div className="sticky top-0 z-10 -mx-2 px-3 py-2.5 rounded-xl bg-desk/95 backdrop-blur-xs border border-hairline-strong space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px]">
            <span className="inline-flex items-center gap-1.5 font-semibold text-ink">
              <SealCheckIcon className="w-4 h-4 text-accent" aria-hidden="true" />
              Reviewer Mode
            </span>
            {summary && (
              <span
                data-testid="reviewer-summary-stats"
                className="font-mono text-[11px] tabular-nums text-ink-muted"
              >
                {summary.approvedCount} approved · {summary.rejectedCount} rejected ·{' '}
                {summary.disagreementCount} disagreement{summary.disagreementCount === 1 ? '' : 's'}
                {summary.needsRevisionCount > 0 ? ` · ${summary.needsRevisionCount} revision` : ''}
                {summary.staleReviewCount > 0 ? ` · ${summary.staleReviewCount} stale` : ''}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1">
            {filteredSentences.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => onNavigateClaim('prev')}
                  aria-label="Previous claim in reviewer queue"
                  className="p-1 rounded-md border border-hairline bg-paper text-ink-secondary hover:text-ink hover:border-hairline-strong transition-colors"
                >
                  <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => onNavigateClaim('next')}
                  aria-label="Next claim in reviewer queue"
                  className="p-1 rounded-md border border-hairline bg-paper text-ink-secondary hover:text-ink hover:border-hairline-strong transition-colors"
                >
                  <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              aria-label="Refresh claim provenance"
              className="p-1 rounded-md border border-hairline bg-paper text-ink-secondary hover:text-ink hover:border-hairline-strong transition-colors disabled:opacity-60"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loading ? 'council-spinner-step' : ''}`}
                aria-hidden="true"
              />
            </button>
            <button
              type="button"
              onClick={onExitReviewerMode}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-hairline bg-paper text-[11px] font-medium text-ink-secondary hover:text-ink hover:border-hairline-strong transition-colors"
            >
              <X className="w-3 h-3" aria-hidden="true" />
              Exit
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {filterButtons.map((btn) => {
            const active = filter === btn.id;
            return (
              <button
                key={btn.id}
                type="button"
                aria-pressed={active}
                data-testid={`reviewer-filter-${btn.id}`}
                onClick={() => onChangeFilter(btn.id)}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-medium transition-colors ${
                  active
                    ? 'bg-ink text-paper border-ink'
                    : 'bg-paper text-ink-secondary border-hairline hover:text-ink hover:border-hairline-strong'
                }`}
              >
                <span>{btn.label}</span>
                <span
                  className={`font-mono text-[10px] tabular-nums ${
                    active ? 'text-paper/80' : 'text-ink-muted'
                  }`}
                >
                  {btn.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Explicit Loading / Error / Empty / Success States */}
      {loading && !provenance ? (
        <div
          data-testid="reviewer-loading-state"
          className="rounded-xl border border-hairline bg-desk px-4 py-8 text-center space-y-2"
        >
          <Loader2 className="w-5 h-5 council-spinner-step text-accent mx-auto" aria-hidden="true" />
          <div className="text-[12.5px] font-medium text-ink">
            Linking sentences to sources, verdicts, and models…
          </div>
          <p className="text-[11.5px] text-ink-muted">
            Computing deterministic claim IDs and cross-source conflict signals.
          </p>
        </div>
      ) : error ? (
        <div
          role="alert"
          data-testid="reviewer-error-state"
          className="rounded-xl border border-error-border bg-error-tint px-4 py-4 space-y-2.5"
        >
          <div className="text-[12.5px] font-semibold text-signal-error">
            Unable to load claim provenance
          </div>
          <p className="text-[12px] text-ink-secondary">{error}</p>
          <button
            type="button"
            onClick={onRefresh}
            className="px-3 py-1.5 rounded-lg border border-error-border bg-paper text-ink text-[11.5px] font-medium hover:bg-recessed transition-colors"
          >
            Retry
          </button>
        </div>
      ) : allSentences.length === 0 ? (
        <div
          data-testid="reviewer-empty-state"
          className="rounded-xl border border-hairline bg-desk px-4 py-8 text-center space-y-2"
        >
          <div className="text-[13px] font-semibold text-ink">No factual claims to review yet</div>
          <p className="text-[12px] text-ink-muted max-w-md mx-auto">
            Draft or generate a research report with factual sentences and citations, then re-open Reviewer Mode to inspect provenance.
          </p>
        </div>
      ) : filteredSentences.length === 0 ? (
        <div className="rounded-xl border border-hairline bg-desk px-4 py-6 text-center space-y-2">
          <div className="text-[12.5px] font-medium text-ink">
            No claims match the &ldquo;{filter.replace('_', ' ')}&rdquo; filter
          </div>
          <button
            type="button"
            onClick={() => onChangeFilter('all')}
            className="px-3 py-1 rounded-lg border border-hairline bg-paper text-ink text-[11.5px] font-medium hover:bg-recessed transition-colors"
          >
            Show all claims
          </button>
        </div>
      ) : (
        <div
          ref={virtual.containerRef}
          onScroll={virtual.onScroll}
          className="max-h-[calc(100vh-220px)] min-h-[320px] overflow-y-auto pr-1"
          style={{ overflowAnchor: 'none' }}
        >
          {virtual.topSpacerHeight > 0 && (
            <div style={{ height: virtual.topSpacerHeight }} aria-hidden="true" />
          )}
          <div>
            {virtual.visibleCount > 0 &&
              flatRows.slice(virtual.startIndex, virtual.endIndex + 1).map((row, offset) => {
                const rowIndex = virtual.startIndex + offset;
                if (row.kind === 'section') {
                  return (
                    <div
                      key={row.key}
                      ref={(el) => handleMeasureRow(rowIndex, el)}
                      className={rowIndex === 0 ? 'pb-2.5' : 'pt-4 pb-2.5'}
                    >
                      <h2 className="font-editorial text-[19px] font-medium text-ink border-b border-hairline pb-1.5">
                        {row.sectionTitle}
                      </h2>
                    </div>
                  );
                }

                const { claim } = row;
                const effectiveClaim = optimisticDecisions[claim.claimId]
                ? {
                    ...claim,
                    reviewStale: false,
                    review: {
                      ...(claim.review ?? {
                        id: `opt-${claim.claimId}`,
                        councilId: '',
                        claimId: claim.claimId,
                        sentenceHash: claim.sentenceHash,
                        sentenceText: claim.sentenceText,
                        note: null,
                        reviewer: 'user',
                        evidenceIds: claim.evidenceIds,
                        createdAt: new Date().toISOString(),
                        updatedAt: new Date().toISOString(),
                      }),
                      decision: optimisticDecisions[claim.claimId],
                    },
                  }
                : claim;
              const chip = getSentenceTrustChip(effectiveClaim);
                const isSelected = selectedClaimId === claim.claimId;
                const confidencePct = Math.round(
                  Math.max(0, Math.min(1, claim.confidence)) * 100,
                );
                return (
                  <div
                    key={row.key}
                    ref={(el) => handleMeasureRow(rowIndex, el)}
                    className="pb-2"
                  >
                    <button
                      type="button"
                      data-testid={`reviewer-claim-${claim.claimId}`}
                      onClick={(e) => {
                if (e.altKey) {
                  e.preventDefault();
                  e.stopPropagation();
                  cycleTrustDecision(claim);
                  return;
                }
                onSelectClaim(claim);
              }}
                      aria-pressed={isSelected}
                      className={`w-full text-left rounded-xl border px-3.5 py-2.5 transition-colors space-y-1.5 ${
                        chip.highlightClass
                      } ${isSelected ? 'ring-2 ring-accent border-accent' : ''}`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10.5px] font-medium ${chip.chipClass}`}
                          >
                            {chip.icon === 'approved' || chip.icon === 'supported' ? (
                              <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                            ) : chip.icon === 'rejected' ? (
                              <XCircle className="w-3 h-3" aria-hidden="true" />
                            ) : chip.icon === 'revision' ? (
                              <Edit3 className="w-3 h-3" aria-hidden="true" />
                            ) : chip.icon === 'disagreement' ? (
                              <ShieldAlert className="w-3 h-3" aria-hidden="true" />
                            ) : (
                              <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                            )}
                            {chip.label}
                          </span>

                          {claim.evidenceIds.length > 0 && (
                            <span className="font-mono text-[10px] tabular-nums text-accent">
                              {claim.evidenceIds.slice(0, 3).map((id) => `[${id}]`).join(' ')}
                              {claim.evidenceIds.length > 3 ? ` +${claim.evidenceIds.length - 3}` : ''}
                            </span>
                          )}

                          {claim.reviewStale && (
                            <span className="font-mono text-[9.5px] px-1.5 py-0.5 rounded border bg-warn-tint border-warn-border text-signal-warn">
                              Stale
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-2 font-mono text-[10px] tabular-nums text-ink-muted">
                          {claim.auditVerdict !== 'unaudited' && <span>{confidencePct}%</span>}
                          <span className="truncate max-w-[130px]" title={claim.producingModel}>
                            {claim.producingModel}
                          </span>
                        </div>
                      </div>

                      <p className="font-editorial text-[14.5px] text-ink leading-relaxed">
                        {claim.sentenceText}
                      </p>

                      {claim.hasDisagreement && claim.disagreementSummary && (
                        <div className="text-[11px] text-signal-error font-medium">
                          {claim.disagreementSummary}
                        </div>
                      )}
                    </button>
                  </div>
                );
              })}
          </div>
          {virtual.bottomSpacerHeight > 0 && (
            <div style={{ height: virtual.bottomSpacerHeight }} aria-hidden="true" />
          )}
        </div>
      )}
    </div>
  );
});
