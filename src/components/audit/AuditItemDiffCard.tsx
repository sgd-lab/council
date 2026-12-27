import { memo, useEffect, useState, type ReactNode } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  ExternalLink,
  EyeOff,
  FileWarning,
  GitBranch,
  HelpCircle,
  MessageSquare,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import {
  getDraftAuditItemCoverageLevel,
  getDraftAuditVerdictLabel,
  getMetadataDiffFieldLabel,
  type DraftAuditItem,
  type DraftAuditUserDecision,
  type DraftAuditVerdict,
} from '../../council/draftAuditTypes';
import type { LibraryPassageFocus } from '../KnowledgeVaultView';
import { Button, Input } from '../ui';

export interface AuditItemDiffCardProps {
  item: DraftAuditItem;
  busy?: boolean;
  onDecisionChange: (
    itemId: string,
    decision: DraftAuditUserDecision,
    userNote?: string,
  ) => Promise<void> | void;
  onOpenLibraryPassage?: (focus: LibraryPassageFocus) => void;
}

const VERDICT_META: Record<
  DraftAuditVerdict,
  {
    bg: string;
    text: string;
    border: string;
    icon: ReactNode;
  }
> = {
  supported: {
    bg: 'bg-done-tint',
    text: 'text-signal-done',
    border: 'border-done-border',
    icon: <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />,
  },
  stretched: {
    bg: 'bg-warn-tint',
    text: 'text-signal-warn',
    border: 'border-warn-border',
    icon: <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />,
  },
  not_supported: {
    bg: 'bg-error-tint',
    text: 'text-signal-error',
    border: 'border-error-border',
    icon: <XCircle className="size-3.5 shrink-0" aria-hidden="true" />,
  },
  cites_review_not_original: {
    bg: 'bg-accent-tint',
    text: 'text-accent',
    border: 'border-accent/30',
    icon: <GitBranch className="size-3.5 shrink-0" aria-hidden="true" />,
  },
  source_unavailable: {
    bg: 'bg-desk',
    text: 'text-ink-muted',
    border: 'border-hairline',
    icon: <HelpCircle className="size-3.5 shrink-0" aria-hidden="true" />,
  },
};

function formatResolutionLabel(source: DraftAuditItem['resolutionSource'], confidence: number): string {
  const pct = Math.round(confidence * 100);
  if (source === 'unresolved' || confidence <= 0) return 'Unresolved reference';
  const origin =
    source === 'library'
      ? 'Library'
      : source === 'session_evidence'
        ? 'Session Evidence'
        : source === 'crossref'
          ? 'CrossRef'
          : 'OpenAlex';
  const matchKind = confidence >= 0.99 ? 'Exact' : confidence >= 0.8 ? 'High-conf' : 'Fuzzy';
  return `${origin} · ${matchKind} (${pct}%)`;
}

function renderHighlightedSentence(sentence: string, rawCitation: string): ReactNode {
  if (!rawCitation) return sentence;
  const idx = sentence.indexOf(rawCitation);
  if (idx === -1) return sentence;
  return (
    <>
      {sentence.slice(0, idx)}
      <mark className="rounded px-1 py-0.5 bg-accent-tint text-accent font-medium">
        {rawCitation}
      </mark>
      {sentence.slice(idx + rawCitation.length)}
    </>
  );
}

export const AuditItemDiffCard = memo(function AuditItemDiffCard({
  item,
  busy = false,
  onDecisionChange,
  onOpenLibraryPassage,
}: AuditItemDiffCardProps) {
  const [noteOpen, setNoteOpen] = useState(Boolean(item.userNote));
  const [noteDraft, setNoteDraft] = useState(item.userNote);

  useEffect(() => {
    setNoteDraft(item.userNote);
    if (item.userNote) {
      setNoteOpen(true);
    }
  }, [item.id, item.userNote]);

  const verdictStyle = VERDICT_META[item.verdict];
  const hasMetadataDiffs = item.metadataDiffs.length > 0;
  const hasCriticalRetraction = item.metadataDiffs.some((d) => d.field === 'retraction');

  const handleToggleDecision = (target: DraftAuditUserDecision) => {
    const next: DraftAuditUserDecision = item.userDecision === target ? 'pending' : target;
    void onDecisionChange(item.id, next, noteDraft);
  };

  const handleSaveNote = () => {
    void onDecisionChange(item.id, item.userDecision, noteDraft.trim());
  };

  const handleOpenSource = () => {
    if (!item.resolvedDocId || !onOpenLibraryPassage) return;
    onOpenLibraryPassage({
      docId: item.resolvedDocId,
      page: item.sourcePage ?? 1,
      text: item.sourcePassage.slice(0, 260) || item.draftSentence.slice(0, 180),
      title: item.resolvedTitle || item.rawCitationText,
    });
  };

  const isDimmed = item.userDecision === 'dismissed' || item.userDecision === 'fixed';

  return (
    <article
      data-testid={`audit-item-card-${item.orderIndex}`}
      data-verdict={item.verdict}
      data-user-decision={item.userDecision}
      className={`mx-3 my-2 rounded-lg border border-hairline bg-surface transition-colors ${
        isDimmed ? 'opacity-75' : ''
      }`}
    >
      {/* Top Bar: Location, Citation Marker, Claim Support Verdict (separate from Reference Resolution) */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-hairline bg-desk/50 rounded-t-lg">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="font-mono text-[11px] tabular-nums text-ink-faint">
            #{item.orderIndex + 1}
          </span>
          <span className="text-[11px] font-medium text-ink-muted truncate max-w-[200px]">
            {item.locationLabel}
          </span>
          <span className="font-mono text-[11px] px-1.5 py-0.5 rounded border border-hairline bg-surface text-ink">
            {item.rawCitationText}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {/* Coverage transparency badge: full-text vs abstract-only vs missing source */}
          {(() => {
            const coverage = getDraftAuditItemCoverageLevel(item);
            if (coverage === 'full_text') {
              return (
                <span
                  data-testid={`audit-coverage-badge-${item.orderIndex}`}
                  className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium border border-done-border/70 bg-done-tint/50 text-signal-done"
                  title="Verified against full-text Library document passages"
                >
                  Full text
                </span>
              );
            }
            if (coverage === 'abstract_only') {
              return (
                <span
                  data-testid={`audit-coverage-badge-${item.orderIndex}`}
                  className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium border border-warn-border/70 bg-warn-tint/50 text-signal-warn"
                  title="Checked against abstract/metadata only — upload the PDF in Sources Preflight for full-text verification"
                >
                  Abstract only
                </span>
              );
            }
            return (
              <span
                data-testid={`audit-coverage-badge-${item.orderIndex}`}
                className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium border border-hairline bg-desk text-ink-muted"
                title="No source PDF or abstract available yet"
              >
                Missing source
              </span>
            );
          })()}

          {/* (a) Reference Resolution Confidence — explicitly separated from Claim Support */}
          <span
            data-testid={`audit-resolution-badge-${item.orderIndex}`}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-mono tabular-nums border border-hairline bg-surface text-ink-muted"
            title="Reference resolution confidence is tracked independently from claim support"
          >
            {formatResolutionLabel(item.resolutionSource, item.resolutionConfidence)}
          </span>

          {/* (b) Claim Support Verdict — explicit icon + text label */}
          {item.processed ? (
            <span
              data-testid={`audit-verdict-badge-${item.orderIndex}`}
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium border ${verdictStyle.bg} ${verdictStyle.text} ${verdictStyle.border}`}
            >
              {verdictStyle.icon}
              <span>{getDraftAuditVerdictLabel(item.verdict)}</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium border border-hairline bg-desk text-ink-faint">
              Queued
            </span>
          )}
        </div>
      </div>

      {/* Separate Field-Level Metadata Diff Strip (Never auto-fails claim support) */}
      {hasMetadataDiffs && (
        <div
          data-testid={`audit-metadata-diffs-${item.orderIndex}`}
          className={`px-3 py-2 border-b border-hairline text-[11.5px] ${
            hasCriticalRetraction ? 'bg-error-tint/70' : 'bg-warn-tint/50'
          }`}
        >
          <div className="flex items-center gap-1.5 font-medium text-ink mb-1">
            {hasCriticalRetraction ? (
              <ShieldAlert className="size-3.5 text-signal-error shrink-0" aria-hidden="true" />
            ) : (
              <FileWarning className="size-3.5 text-signal-warn shrink-0" aria-hidden="true" />
            )}
            <span>
              {hasCriticalRetraction
                ? 'Retraction / Bibliographic Alert'
                : 'Bibliographic Metadata Difference (tracked separately from claim support)'}
            </span>
          </div>
          <div className="space-y-1">
            {item.metadataDiffs.map((diff, idx) => (
              <div
                key={`${diff.field}-${idx}`}
                className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[11px]"
              >
                <span className="font-mono font-semibold text-ink">
                  {getMetadataDiffFieldLabel(diff.field)}:
                </span>
                <span className="text-ink-muted line-through decoration-ink-faint/70">
                  {diff.draftValue}
                </span>
                <span className="text-ink-faint" aria-hidden="true">
                  →
                </span>
                <span className="text-ink font-medium">{diff.sourceValue}</span>
                {diff.note && <span className="text-ink-muted">({diff.note})</span>}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Side-by-Side Comparison: Draft Sentence vs. Retrieved Source Passage */}
      <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-hairline">
        {/* Left: Draft Sentence */}
        <div className="p-3 space-y-1.5">
          <div className="text-[10.5px] font-semibold uppercase tracking-wide text-ink-faint">
            Your Draft Sentence
          </div>
          <p className="text-[12.5px] leading-relaxed text-ink">
            {renderHighlightedSentence(item.draftSentence, item.rawCitationText)}
          </p>
        </div>

        {/* Right: Matched Source Passage */}
        <div className="p-3 space-y-1.5 bg-desk/25">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10.5px] font-semibold uppercase tracking-wide text-ink-faint">
              Matched Source Passage
            </span>
            <div className="flex items-center gap-1.5">
              {item.sourcePage !== null && (
                <span className="font-mono text-[10.5px] tabular-nums text-ink-muted">
                  p. {item.sourcePage}
                </span>
              )}
              {item.resolvedDocId && onOpenLibraryPassage && (
                <Button
                  type="button"
                  variant="ghost"
                  size="micro"
                  onClick={handleOpenSource}
                  className="text-accent hover:text-accent"
                  title="Open source passage in Library PDF viewer"
                >
                  <BookOpen className="size-3" aria-hidden="true" />
                  <span>Open PDF</span>
                </Button>
              )}
              {!item.resolvedDocId && item.resolvedUrl && /^https?:\/\//i.test(item.resolvedUrl) && (
                <a
                  href={item.resolvedUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] text-accent hover:underline"
                >
                  <span>DOI / Source</span>
                  <ExternalLink className="size-3" aria-hidden="true" />
                </a>
              )}
            </div>
          </div>

          {item.resolvedTitle && (
            <div className="text-[11.5px] font-medium text-ink truncate" title={item.resolvedTitle}>
              {item.resolvedTitle}
              {item.resolvedDoi ? (
                <span className="ml-1.5 font-mono text-[10.5px] text-ink-faint">
                  {item.resolvedDoi}
                </span>
              ) : null}
            </div>
          )}

          {item.sourcePassage ? (
            <blockquote className="text-[12px] leading-relaxed text-ink-muted bg-surface/80 rounded px-2.5 py-1.5 border border-hairline">
              “{item.sourcePassage}”
            </blockquote>
          ) : (
            <p className="text-[12px] italic text-ink-faint">
              No source passage available locally. Upload the cited PDF to your Library and click
              Resume Audit to verify this sentence against full text.
            </p>
          )}
        </div>
      </div>

      {/* Original Source Hint (for secondary review citations) */}
      {item.originalSourceHint && (
        <div
          data-testid={`audit-original-hint-${item.orderIndex}`}
          className="px-3 py-2 border-t border-hairline bg-accent-tint/45 flex items-start gap-2 text-[11.5px] text-ink"
        >
          <GitBranch className="size-3.5 text-accent mt-0.5 shrink-0" aria-hidden="true" />
          <div>
            <span className="font-semibold text-accent">Original source hint: </span>
            <span>{item.originalSourceHint}</span>
          </div>
        </div>
      )}

      {/* Auditor Rationale */}
      {item.processed && item.mismatchExplanation && (
        <div className="px-3 py-1.5 border-t border-hairline text-[11.5px] text-ink-muted flex items-start gap-1.5">
          <AlertCircle className="size-3.5 text-ink-faint mt-0.5 shrink-0" aria-hidden="true" />
          <span>{item.mismatchExplanation}</span>
        </div>
      )}

      {/* User Override Actions + Note */}
      <div className="px-3 py-2 border-t border-hairline bg-desk/35 rounded-b-lg space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant={item.userDecision === 'confirmed_issue' ? 'default' : 'outline'}
              disabled={busy}
              data-testid={`audit-confirm-btn-${item.orderIndex}`}
              onClick={() => handleToggleDecision('confirmed_issue')}
              className={
                item.userDecision === 'confirmed_issue'
                  ? 'bg-signal-error text-white border-signal-error hover:bg-signal-error/90'
                  : ''
              }
            >
              <AlertTriangle className="size-3" aria-hidden="true" />
              <span>Confirm Issue</span>
            </Button>

            <Button
              type="button"
              size="xs"
              variant={item.userDecision === 'dismissed' ? 'default' : 'outline'}
              disabled={busy}
              data-testid={`audit-dismiss-btn-${item.orderIndex}`}
              onClick={() => handleToggleDecision('dismissed')}
            >
              <EyeOff className="size-3" aria-hidden="true" />
              <span>Dismiss (False Alarm)</span>
            </Button>

            <Button
              type="button"
              size="xs"
              variant={item.userDecision === 'fixed' ? 'default' : 'outline'}
              disabled={busy}
              data-testid={`audit-fixed-btn-${item.orderIndex}`}
              onClick={() => handleToggleDecision('fixed')}
              className={
                item.userDecision === 'fixed'
                  ? 'bg-signal-done text-white border-signal-done hover:bg-signal-done/90'
                  : ''
              }
            >
              <Check className="size-3" aria-hidden="true" />
              <span>Mark Fixed</span>
            </Button>
          </div>

          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => setNoteOpen((prev) => !prev)}
            className="text-ink-muted"
          >
            <MessageSquare className="size-3" aria-hidden="true" />
            <span>{item.userNote ? 'Edit Note' : 'Add Note'}</span>
          </Button>
        </div>

        {noteOpen && (
          <div className="flex items-center gap-1.5">
            <Input
              type="text"
              size="sm"
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleSaveNote();
                }
              }}
              placeholder="Record verification note or revision plan..."
              aria-label={`Reviewer note for citation ${item.orderIndex + 1}`}
              className="h-7 text-[11.5px] flex-1"
            />
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busy || noteDraft.trim() === item.userNote}
              onClick={handleSaveNote}
            >
              Save
            </Button>
          </div>
        )}
      </div>
    </article>
  );
});
