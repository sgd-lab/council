import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Edit3,
  Info,
  Loader2,
  ShieldAlert,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { BooksMethodIcon, ModelStackIcon, SealCheckIcon } from '../icons';
import type {
  ClaimAuditVerdict,
  ClaimContradictionsResponse,
  ClaimReviewDecision,
  ContradictionKind,
  SentenceProvenanceRecord,
} from '../../council/types';
import { getEpistemicTierDisplay } from '../../council/citationStatus';
import { councilClient } from '../../council/client';
import { extractSourceLabel } from '../../council/markdownBridge';
import { isSafeExternalUrl } from '../../council/protocol';
import { COUNCIL_MOTION } from '../../design/motion';
import type { LibraryPassageFocus } from '../KnowledgeVaultView';
import { SiteLogo } from '../SiteLogo';

interface ClaimProvenanceDrawerProps {
  councilId: string;
  claim: SentenceProvenanceRecord | null;
  claimIndex: number;
  totalClaims: number;
  onClose: () => void;
  onNavigateClaim: (direction: 'prev' | 'next') => void;
  onInspectEvidence: (evId: string) => void;
  onOpenLibraryPassage?: (focus: LibraryPassageFocus) => void;
  onSaveReview: (params: {
    claim: SentenceProvenanceRecord;
    decision: ClaimReviewDecision;
    note: string;
  }) => Promise<void>;
  onDeleteReview: (claimId: string) => Promise<void>;
}

function getAuditVerdictMeta(verdict: ClaimAuditVerdict): {
  label: string;
  tone: string;
  badgeClass: string;
  barClass: string;
  icon: 'supported' | 'warn' | 'error' | 'neutral';
} {
  switch (verdict) {
    case 'supported':
      return {
        label: 'Supported',
        tone: 'text-signal-done',
        badgeClass: 'bg-done-tint border-done-border text-signal-done',
        barClass: 'bg-signal-done',
        icon: 'supported',
      };
    case 'scope_overclaim':
      return {
        label: 'Scope overclaim',
        tone: 'text-signal-warn',
        badgeClass: 'bg-warn-tint border-warn-border text-signal-warn',
        barClass: 'bg-signal-warn',
        icon: 'warn',
      };
    case 'numeric_mismatch':
      return {
        label: 'Numeric mismatch',
        tone: 'text-signal-error',
        badgeClass: 'bg-error-tint border-error-border text-signal-error',
        barClass: 'bg-signal-error',
        icon: 'error',
      };
    case 'contradicted':
      return {
        label: 'Contradicted',
        tone: 'text-signal-error',
        badgeClass: 'bg-error-tint border-error-border text-signal-error',
        barClass: 'bg-signal-error',
        icon: 'error',
      };
    case 'retracted':
      return {
        label: 'Retracted source',
        tone: 'text-signal-error',
        badgeClass: 'bg-error-tint border-error-border text-signal-error',
        barClass: 'bg-signal-error',
        icon: 'error',
      };
    case 'unsupported':
      return {
        label: 'Unsupported',
        tone: 'text-signal-warn',
        badgeClass: 'bg-warn-tint border-warn-border text-signal-warn',
        barClass: 'bg-signal-warn',
        icon: 'warn',
      };
    case 'uncited_claim':
      return {
        label: 'Uncited claim',
        tone: 'text-signal-warn',
        badgeClass: 'bg-warn-tint border-warn-border text-signal-warn',
        barClass: 'bg-signal-warn',
        icon: 'warn',
      };
    case 'unaudited':
    default:
      return {
        label: 'Unaudited',
        tone: 'text-ink-muted',
        badgeClass: 'bg-desk border-hairline text-ink-secondary',
        barClass: 'bg-hairline-strong',
        icon: 'neutral',
      };
  }
}

function getContradictionKindLabel(kind: ContradictionKind): string {
  switch (kind) {
    case 'nli_contradicted':
      return 'Audit Contradiction';
    case 'citation_stance':
      return 'Contrasting Stance';
    case 'numeric_conflict':
      return 'Numeric Conflict';
    case 'directional_conflict':
      return 'Directional Conflict';
    case 'storm_tension':
      return 'Unresolved Tension';
    case 'retracted':
      return 'Retracted Source';
  }
}

function formatVerificationPath(path?: SentenceProvenanceRecord['verificationPath']): string {
  switch (path) {
    case 'deterministic_retraction':
      return 'Retraction check';
    case 'deterministic_uncited':
      return 'Citation check';
    case 'deterministic_missing':
      return 'Ledger lookup';
    case 'deterministic_blocked':
      return 'Tier policy';
    case 'local_fast_path':
      return 'Local NLI fast path';
    case 'llm_frontier':
      return 'LLM NLI audit';
    default:
      return 'Pending audit';
  }
}

const DECISION_OPTIONS: ReadonlyArray<{
  value: ClaimReviewDecision;
  label: string;
  activeClass: string;
  icon: typeof CheckCircle2;
}> = [
  {
    value: 'approved',
    label: 'Approve',
    activeClass: 'bg-done-tint border-done-border text-signal-done',
    icon: CheckCircle2,
  },
  {
    value: 'needs_revision',
    label: 'Needs revision',
    activeClass: 'bg-warn-tint border-warn-border text-signal-warn',
    icon: Edit3,
  },
  {
    value: 'rejected',
    label: 'Reject',
    activeClass: 'bg-error-tint border-error-border text-signal-error',
    icon: XCircle,
  },
];

export function ClaimProvenanceDrawer({
  councilId,
  claim,
  claimIndex,
  totalClaims,
  onClose,
  onNavigateClaim,
  onInspectEvidence,
  onOpenLibraryPassage,
  onSaveReview,
  onDeleteReview,
}: ClaimProvenanceDrawerProps) {
  const [selectedDecision, setSelectedDecision] = useState<ClaimReviewDecision>('approved');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewSavedMsg, setReviewSavedMsg] = useState<string | null>(null);

  const [showContradictions, setShowContradictions] = useState(false);
  const [contradictionLoading, setContradictionLoading] = useState(false);
  const [contradictionError, setContradictionError] = useState<string | null>(null);
  const [contradictionData, setContradictionData] =
    useState<ClaimContradictionsResponse | null>(null);

  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!claim) return;
    setSelectedDecision(claim.review?.decision ?? 'approved');
    setNote(claim.review?.note ?? '');
    setReviewError(null);
    setReviewSavedMsg(null);
    setShowContradictions(claim.hasDisagreement);
    setContradictionData(null);
    setContradictionError(null);
  }, [claim?.claimId, claim?.review?.decision, claim?.review?.note, claim?.hasDisagreement]);

  useEffect(() => {
    if (!claim) return;
    closeBtnRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [claim?.claimId, onClose]);

  const contradictionReqIdRef = useRef(0);

  const loadContradictions = async () => {
    if (!claim) return;
    const reqId = ++contradictionReqIdRef.current;
    setContradictionLoading(true);
    setContradictionError(null);
    try {
      const res = await councilClient.getClaimContradictions(councilId, claim.claimId);
      if (contradictionReqIdRef.current !== reqId) return;
      setContradictionData(res);
    } catch (err) {
      if (contradictionReqIdRef.current !== reqId) return;
      setContradictionError(
        err instanceof Error ? err.message : 'Unable to load contradicting evidence.',
      );
    } finally {
      if (contradictionReqIdRef.current === reqId) {
        setContradictionLoading(false);
      }
    }
  };

  useEffect(() => {
    if (claim && showContradictions && !contradictionData) {
      void loadContradictions();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [claim?.claimId, showContradictions]);

  const handleSave = async () => {
    if (!claim || saving) return;
    setSaving(true);
    setReviewError(null);
    setReviewSavedMsg(null);
    try {
      await onSaveReview({ claim, decision: selectedDecision, note });
      const label =
        selectedDecision === 'approved'
          ? 'Approved — wording preserved for future drafts.'
          : selectedDecision === 'rejected'
            ? 'Rejected — later drafts will drop or re-ground this claim.'
            : 'Marked needs revision — later drafts will follow your note.';
      setReviewSavedMsg(label);
    } catch (err) {
      setReviewError(
        err instanceof Error ? err.message : 'Failed to save reviewer decision.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!claim || deleting || !claim.review) return;
    setDeleting(true);
    setReviewError(null);
    setReviewSavedMsg(null);
    try {
      await onDeleteReview(claim.claimId);
      setNote('');
      setReviewSavedMsg('Review decision cleared.');
    } catch (err) {
      setReviewError(
        err instanceof Error ? err.message : 'Failed to clear reviewer decision.',
      );
    } finally {
      setDeleting(false);
    }
  };

  const verdictMeta = claim ? getAuditVerdictMeta(claim.auditVerdict) : null;
  const confidencePct = claim ? Math.round(Math.max(0, Math.min(1, claim.confidence)) * 100) : 0;
  const displayedContradictions =
    contradictionData?.contradictingEvidence ?? claim?.contradictingEvidence ?? [];

  return (
    <AnimatePresence>
      {claim && verdictMeta && (
        <motion.aside
          key="claim-provenance-drawer"
          role="dialog"
          aria-modal="false"
          aria-label="Why do you believe this? Claim provenance inspector"
          data-testid="claim-provenance-drawer"
          initial={{ x: '100%', opacity: 0.6 }}
          animate={{ x: 0, opacity: 1 }}
          exit={{ x: '100%', opacity: 0.6 }}
          transition={COUNCIL_MOTION.springDrawer}
          className="print-hide absolute right-0 top-0 bottom-0 z-30 w-[400px] max-w-[94%] bg-elevated border-l border-hairline-strong shadow-[var(--shadow-popover)] flex flex-col"
        >
          <div className="px-5 py-3.5 border-b border-hairline flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <SealCheckIcon className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <div className="text-[12.5px] font-semibold text-ink truncate">
                  Why do you believe this?
                </div>
                <div className="font-mono text-[10px] tabular-nums text-ink-muted truncate">
                  {claim.claimId}
                  {totalClaims > 0 && claimIndex >= 0
                    ? ` · ${claimIndex + 1} / ${totalClaims}`
                    : ''}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {totalClaims > 1 && (
                <>
                  <button
                    type="button"
                    onClick={() => onNavigateClaim('prev')}
                    aria-label="Previous claim"
                    className="p-1 text-ink-muted hover:text-ink rounded-md hover:bg-recessed transition-colors"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigateClaim('next')}
                    aria-label="Next claim"
                    className="p-1 text-ink-muted hover:text-ink rounded-md hover:bg-recessed transition-colors"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </>
              )}
              <button
                ref={closeBtnRef}
                type="button"
                onClick={onClose}
                aria-label="Close claim provenance panel"
                className="p-1 text-ink-muted hover:text-ink rounded-md hover:bg-recessed transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-5 space-y-5">
            {/* Claim Sentence & Verdict */}
            <section className="space-y-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  data-testid="provenance-verdict-pill"
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-medium ${verdictMeta.badgeClass}`}
                >
                  {verdictMeta.icon === 'supported' ? (
                    <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : verdictMeta.icon === 'warn' ? (
                    <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : verdictMeta.icon === 'error' ? (
                    <AlertCircle className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <Info className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  {verdictMeta.label}
                </span>

                {claim.hasDisagreement && (
                  <span
                    data-testid="provenance-disagreement-pill"
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border bg-error-tint border-error-border text-signal-error text-[11px] font-medium"
                  >
                    <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
                    Disagreement ({claim.contradictingEvidence.length})
                  </span>
                )}

                {claim.reviewStale && (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-md border bg-warn-tint border-warn-border text-signal-warn text-[10.5px] font-mono">
                    Stale review
                  </span>
                )}
              </div>

              <div className="text-[11px] font-mono text-ink-muted truncate">
                Section: {claim.sectionTitle}
              </div>

              <blockquote className="bg-paper border border-hairline rounded-xl p-3.5 font-editorial text-[14.5px] text-ink leading-relaxed">
                “{claim.sentenceText}”
              </blockquote>

              {/* Confidence meter */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-ink-muted font-medium">Audit confidence</span>
                  <span className={`font-mono tabular-nums font-semibold ${verdictMeta.tone}`}>
                    {claim.auditVerdict === 'unaudited' ? '—' : `${confidencePct}%`}
                  </span>
                </div>
                <div
                  role="meter"
                  aria-label="Audit confidence"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={confidencePct}
                  className="h-1.5 w-full rounded-full bg-recessed overflow-hidden border border-hairline"
                >
                  <div
                    className={`h-full transition-[width] duration-200 ${verdictMeta.barClass}`}
                    style={{ width: `${claim.auditVerdict === 'unaudited' ? 0 : confidencePct}%` }}
                  />
                </div>
                <p className="text-[12px] text-ink-secondary leading-relaxed">{claim.rationale}</p>
              </div>
            </section>

            {/* Producing & Auditor Model Chain */}
            <section className="rounded-xl border border-hairline bg-desk p-3.5 space-y-2.5">
              <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-muted">
                Model &amp; Audit Chain
              </div>
              <div className="grid grid-cols-1 gap-2">
                <div className="flex items-center justify-between gap-2 text-[11.5px]">
                  <span className="inline-flex items-center gap-1.5 text-ink-muted">
                    <ModelStackIcon className="w-3.5 h-3.5" aria-hidden="true" />
                    Producing model
                  </span>
                  <span
                    data-testid="provenance-producing-model"
                    className="font-mono text-[10.5px] px-2 py-0.5 rounded-md bg-paper border border-hairline text-ink truncate max-w-[190px]"
                    title={claim.producingModel}
                  >
                    {claim.producingModel}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-[11.5px]">
                  <span className="inline-flex items-center gap-1.5 text-ink-muted">
                    <SealCheckIcon className="w-3.5 h-3.5" aria-hidden="true" />
                    Auditor model
                  </span>
                  <span
                    data-testid="provenance-auditor-model"
                    className="font-mono text-[10.5px] px-2 py-0.5 rounded-md bg-paper border border-hairline text-ink truncate max-w-[190px]"
                    title={claim.auditorModel}
                  >
                    {claim.auditorModel}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted pt-1 border-t border-hairline">
                  <span>{formatVerificationPath(claim.verificationPath)}</span>
                  <span className="font-mono tabular-nums">
                    {claim.checkedAt
                      ? new Date(claim.checkedAt).toLocaleDateString()
                      : `Hash ${claim.sentenceHash.slice(0, 8)}`}
                  </span>
                </div>
              </div>
            </section>

            {/* Contradicting Evidence Toggle & Panel */}
            <section className="space-y-2">
              <button
                type="button"
                data-testid="toggle-contradictions-btn"
                onClick={() => setShowContradictions((v) => !v)}
                aria-expanded={showContradictions}
                className={`w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl border text-[12px] font-medium transition-colors ${
                  claim.hasDisagreement
                    ? 'bg-error-tint border-error-border text-signal-error hover:opacity-95'
                    : 'bg-desk border-hairline text-ink-secondary hover:text-ink hover:border-hairline-strong'
                }`}
              >
                <span className="inline-flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>
                    {claim.hasDisagreement
                      ? `Show contradicting evidence (${claim.contradictingEvidence.length})`
                      : 'Show contradicting evidence'}
                  </span>
                </span>
                {showContradictions ? (
                  <ChevronUp className="w-4 h-4 shrink-0" aria-hidden="true" />
                ) : (
                  <ChevronDown className="w-4 h-4 shrink-0" aria-hidden="true" />
                )}
              </button>

              {showContradictions && (
                <div
                  data-testid="contradicting-evidence-panel"
                  className="rounded-xl border border-hairline bg-paper p-3 space-y-2.5"
                >
                  {contradictionLoading ? (
                    <div className="flex items-center gap-2 text-[12px] text-ink-muted py-2">
                      <Loader2 className="w-3.5 h-3.5 council-spinner-step text-accent" aria-hidden="true" />
                      <span>Checking corpus for contradicting passages…</span>
                    </div>
                  ) : contradictionError ? (
                    <div className="rounded-lg border border-error-border bg-error-tint p-2.5 space-y-2 text-[12px] text-signal-error">
                      <p>{contradictionError}</p>
                      <button
                        type="button"
                        onClick={() => void loadContradictions()}
                        className="px-2.5 py-1 rounded-md border border-error-border bg-paper text-ink text-[11px] font-medium hover:bg-recessed"
                      >
                        Retry check
                      </button>
                    </div>
                  ) : displayedContradictions.length === 0 ? (
                    <p className="text-[12px] text-ink-muted py-1">
                      No contradicting passages or cross-source conflicts detected for this claim in the current corpus.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {(contradictionData?.disagreementSummary || claim.disagreementSummary) && (
                        <p className="text-[11.5px] font-medium text-signal-error">
                          {contradictionData?.disagreementSummary || claim.disagreementSummary}
                        </p>
                      )}
                      {displayedContradictions.map((item, idx) => (
                        <div
                          key={`${item.kind}-${item.evidenceId}-${idx}`}
                          className="rounded-lg border border-error-border bg-error-tint/50 p-2.5 space-y-1.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.04em] text-signal-error">
                              {getContradictionKindLabel(item.kind)}
                            </span>
                            <span className="font-mono text-[10px] tabular-nums text-ink-muted">
                              {item.evidenceId}
                              {item.pageNumber !== undefined ? ` · p.${item.pageNumber}` : ''}
                            </span>
                          </div>
                          <div className="text-[12px] font-semibold text-ink leading-snug">
                            {item.title}
                          </div>
                          <p className="text-[11.5px] text-ink-secondary">{item.reason}</p>
                          <blockquote className="text-[12px] font-editorial text-ink bg-paper border border-hairline rounded-md px-2.5 py-1.5 leading-relaxed">
                            “{item.passage}”
                          </blockquote>
                          {item.url && isSafeExternalUrl(item.url) && (
                            <a
                              href={item.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-0.5 text-[11px] text-accent hover:underline"
                            >
                              Open source
                              <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                            </a>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Linked Source Passage Cards */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-ink-muted">
                  Linked Source Passages
                </span>
                <span className="font-mono text-[10.5px] tabular-nums text-ink-muted">
                  {claim.sources.length} source{claim.sources.length === 1 ? '' : 's'}
                </span>
              </div>

              {claim.sources.length === 0 ? (
                <div className="rounded-xl border border-hairline bg-desk p-3.5 text-[12px] text-ink-muted">
                  No inline <span className="font-mono">[ev-N]</span> source is linked to this sentence yet.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {claim.sources.map((src) => {
                    const tierDisplay = getEpistemicTierDisplay(src.tier);
                    const label = extractSourceLabel(src.url, src.title, src.provider);
                    return (
                      <div
                        key={src.id}
                        className="rounded-xl border border-hairline bg-paper p-3.5 space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <SiteLogo url={src.url} label={label} size="sm" />
                            <span className="font-mono text-[10.5px] tabular-nums font-semibold text-accent">
                              {src.id}
                            </span>
                            {tierDisplay && (
                              <span
                                className={`inline-flex items-center px-1.5 py-0.5 rounded border font-mono text-[9.5px] font-medium ${tierDisplay.bg}`}
                              >
                                {tierDisplay.code}
                              </span>
                            )}
                            {src.isRetracted && (
                              <span className="px-1.5 py-0.5 rounded border bg-error-tint border-error-border text-signal-error font-mono text-[9.5px] font-semibold">
                                Retracted
                              </span>
                            )}
                          </div>
                          {src.pageNumber !== undefined && (
                            <span className="font-mono text-[10px] tabular-nums text-ink-muted">
                              p.{src.pageNumber}
                            </span>
                          )}
                        </div>
                        <div className="text-[12.5px] font-semibold text-ink leading-snug">
                          {src.title}
                        </div>
                        <blockquote className="bg-recessed border border-hairline rounded-lg px-3 py-2 font-editorial text-[12.5px] text-ink leading-relaxed line-clamp-4">
                          “{src.passage}”
                        </blockquote>
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px]">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => onInspectEvidence(src.id)}
                              className="inline-flex items-center gap-1 font-medium text-ink hover:text-accent transition-colors"
                            >
                              <BooksMethodIcon className="w-3.5 h-3.5" aria-hidden="true" />
                              Dossier
                            </button>
                            {src.vaultDocId && onOpenLibraryPassage && (
                              <button
                                type="button"
                                onClick={() =>
                                  onOpenLibraryPassage({
                                    docId: src.vaultDocId!,
                                    page: src.pageNumber ?? 1,
                                    bboxes: src.vaultBboxes,
                                    text: src.passage,
                                    title: src.title,
                                  })
                                }
                                className="inline-flex items-center gap-1 text-accent hover:underline font-medium"
                              >
                                Jump to PDF
                              </button>
                            )}
                          </div>
                          {src.url && isSafeExternalUrl(src.url) && (
                            <a
                              href={src.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-0.5 text-accent hover:underline font-medium"
                            >
                              Source
                              <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                            </a>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Inline Reviewer Decision Controls */}
            <section className="rounded-xl border border-hairline-strong bg-desk p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-semibold text-ink">Reviewer Decision</span>
                {claim.review && (
                  <span className="font-mono text-[10px] tabular-nums text-ink-muted">
                    Saved · {claim.review.decision.replace('_', ' ')}
                  </span>
                )}
              </div>

              <div
                role="radiogroup"
                aria-label="Claim review decision"
                className="grid grid-cols-3 gap-1.5"
              >
                {DECISION_OPTIONS.map((opt) => {
                  const Icon = opt.icon;
                  const active = selectedDecision === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      data-testid={`review-decision-${opt.value}`}
                      onClick={() => setSelectedDecision(opt.value)}
                      className={`inline-flex flex-col items-center justify-center gap-1 px-2 py-2 rounded-lg border text-[11px] font-medium transition-colors ${
                        active
                          ? opt.activeClass
                          : 'bg-paper border-hairline text-ink-secondary hover:text-ink hover:border-hairline-strong'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                      <span className="leading-tight text-center">{opt.label}</span>
                    </button>
                  );
                })}
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="claim-review-note"
                  className="text-[11px] text-ink-muted font-medium"
                >
                  Optional note for later drafts
                </label>
                <textarea
                  id="claim-review-note"
                  data-testid="claim-review-note-input"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  rows={2}
                  maxLength={2000}
                  placeholder="Explain why to keep, remove, or revise this claim…"
                  className="w-full rounded-lg border border-hairline bg-paper px-2.5 py-2 text-[12px] text-ink placeholder:text-ink-faint focus:outline-none focus:border-accent resize-y"
                />
              </div>

              <p className="text-[11px] text-ink-muted leading-snug">
                Saved decisions are injected into later synthesis, remediation, and report edits.
              </p>

              <div aria-live="polite" className="min-h-[16px]">
                {reviewError && (
                  <div
                    role="alert"
                    className="rounded-lg border border-error-border bg-error-tint px-2.5 py-1.5 text-[11.5px] text-signal-error"
                  >
                    {reviewError}
                  </div>
                )}
                {reviewSavedMsg && !reviewError && (
                  <div className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-signal-done">
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{reviewSavedMsg}</span>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="save-claim-review-btn"
                  disabled={saving}
                  onClick={() => void handleSave()}
                  className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-[12px] font-medium disabled:opacity-60"
                >
                  {saving ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 council-spinner-step" aria-hidden="true" />
                      <span>Saving…</span>
                    </>
                  ) : (
                    <span>Save Decision</span>
                  )}
                </button>
                {claim.review && (
                  <button
                    type="button"
                    data-testid="clear-claim-review-btn"
                    disabled={deleting}
                    onClick={() => void handleDelete()}
                    aria-label="Clear saved review decision"
                    className="p-2 rounded-lg border border-hairline bg-paper text-ink-muted hover:text-signal-error hover:border-error-border transition-colors disabled:opacity-60"
                  >
                    {deleting ? (
                      <Loader2 className="w-3.5 h-3.5 council-spinner-step" aria-hidden="true" />
                    ) : (
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                  </button>
                )}
              </div>
            </section>
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
