import { memo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  History,
} from 'lucide-react';
import { councilClient } from '../../council/client';
import type {
  CompactionExpandedMessages,
  CompactionSummaryItem,
} from '../../council/longChatTypes';
import { COUNCIL_MOTION } from '../../design/motion';
import { ResponsiveDrawer, Skeleton } from '../ui';
import { formatTokenCount } from './longChatHelpers';

export interface CompactedMarkerProps {
  councilId: string;
  summary: CompactionSummaryItem;
  onJumpToSeq?: (seq: number) => void;
}

export const CompactedMarker = memo(function CompactedMarker({
  councilId,
  summary,
  onJumpToSeq,
}: CompactedMarkerProps) {
  const [expanded, setExpanded] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [loadingOriginals, setLoadingOriginals] = useState(false);
  const [originals, setOriginals] = useState<CompactionExpandedMessages | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const isFallback = summary.verificationStatus === 'fallback_window';
  const structured = summary.structured ?? {};

  const handleOpenOriginals = async () => {
    setDrawerOpen(true);
    if (originals || loadingOriginals) return;
    setLoadingOriginals(true);
    setLoadError(null);
    try {
      const data = await councilClient.getCompactionMessages(councilId, summary.id);
      setOriginals(data);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load archived turns.');
    } finally {
      setLoadingOriginals(false);
    }
  };

  return (
    <div className="py-2" data-testid={`compacted-marker-${summary.id}`}>
      {/* Hairline horizontal folio rule — intentionally light, not a heavy card */}
      <div className="relative flex items-center">
        <div className="flex-1 border-t border-hairline" aria-hidden="true" />
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="mx-3 inline-flex items-center gap-2 px-3 py-1 rounded-full border border-hairline bg-paper hover:bg-desk transition-colors text-[11px] max-w-full"
        >
          {expanded ? (
            <ChevronDown className="w-3 h-3 text-ink-muted shrink-0" aria-hidden="true" />
          ) : (
            <ChevronRight className="w-3 h-3 text-ink-muted shrink-0" aria-hidden="true" />
          )}
          <span className="font-mono tabular-nums font-medium text-ink whitespace-nowrap">
            Turns #{summary.startSeq}–#{summary.endSeq} compacted
          </span>
          <span className="hidden sm:inline font-mono tabular-nums text-ink-muted whitespace-nowrap">
            −{formatTokenCount(summary.rawTokensReplaced)} tok → {formatTokenCount(summary.tokenEstimate)}
          </span>
          <span
            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-mono text-[10px] shrink-0 ${
              isFallback
                ? 'bg-warn-tint text-signal-warn border border-warn-border'
                : 'bg-done-tint text-signal-done border border-done-border'
            }`}
          >
            {isFallback ? (
              <AlertTriangle className="w-2.5 h-2.5" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="w-2.5 h-2.5" aria-hidden="true" />
            )}
            <span>
              {isFallback
                ? 'Fallback window'
                : summary.verificationStatus === 'retried_verified'
                  ? 'Verified*'
                  : 'Verified'}
            </span>
          </span>
        </button>
        <div className="flex-1 border-t border-hairline" aria-hidden="true" />
      </div>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={COUNCIL_MOTION.springTactile}
            className="overflow-hidden"
          >
            <div className="mt-3 rounded-xl border border-hairline bg-desk/60 px-4 py-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-mono tabular-nums text-[10.5px] text-ink-muted">
                  Level {summary.level} summary · {summary.summarizerModel}
                </div>
                <button
                  type="button"
                  onClick={() => void handleOpenOriginals()}
                  data-testid={`inspect-compaction-${summary.id}`}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-hairline-strong bg-paper hover:bg-recessed text-[11px] font-medium text-ink transition-colors"
                >
                  <History className="w-3 h-3 text-accent" aria-hidden="true" />
                  <span>Inspect original turns</span>
                </button>
              </div>

              {structured.goal ? (
                <div className="space-y-2.5 font-editorial text-[13.5px] leading-[1.6] text-ink-secondary">
                  <div>
                    <div className="font-mono uppercase tracking-[0.06em] text-[10px] text-ink-muted mb-0.5">
                      Goal
                    </div>
                    <p className="text-ink">{structured.goal}</p>
                  </div>

                  {structured.decisions && structured.decisions.length > 0 && (
                    <div>
                      <div className="font-mono uppercase tracking-[0.06em] text-[10px] text-ink-muted mb-1">
                        Decisions
                      </div>
                      <ul className="list-disc pl-4 space-y-1">
                        {structured.decisions.map((d, idx) => (
                          <li key={idx}>
                            <span>{d.text}</span>
                            {d.seqRefs && d.seqRefs.length > 0 && (
                              <span className="ml-1.5 font-mono tabular-nums text-[10.5px] text-ink-faint">
                                {d.seqRefs.map((r) => `#${r}`).join(', ')}
                              </span>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {structured.facts && structured.facts.length > 0 && (
                    <div>
                      <div className="font-mono uppercase tracking-[0.06em] text-[10px] text-ink-muted mb-1">
                        Key Facts &amp; Sources
                      </div>
                      <ul className="list-disc pl-4 space-y-1">
                        {structured.facts.map((f, idx) => (
                          <li key={idx}>
                            <span>{f.text}</span>
                            {f.citations && f.citations.length > 0 && (
                              <span className="ml-1.5 font-mono text-[10.5px] text-accent">
                                [{f.citations.join(', ')}]
                              </span>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {structured.open_items && structured.open_items.length > 0 && (
                    <div>
                      <div className="font-mono uppercase tracking-[0.06em] text-[10px] text-ink-muted mb-1">
                        Open Items
                      </div>
                      <ul className="list-disc pl-4 space-y-1">
                        {structured.open_items.map((item, idx) => (
                          <li key={idx}>{item.text}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {structured.rejected_ideas && structured.rejected_ideas.length > 0 && (
                    <div>
                      <div className="font-mono uppercase tracking-[0.06em] text-[10px] text-ink-muted mb-1">
                        Rejected Ideas
                      </div>
                      <ul className="list-disc pl-4 space-y-1">
                        {structured.rejected_ideas.map((r, idx) => (
                          <li key={idx}>
                            {r.text}
                            {r.reason ? ` — ${r.reason}` : ''}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {structured.user_prefs && structured.user_prefs.length > 0 && (
                    <div>
                      <div className="font-mono uppercase tracking-[0.06em] text-[10px] text-ink-muted mb-1">
                        Preferences
                      </div>
                      <p>{structured.user_prefs.join(' · ')}</p>
                    </div>
                  )}
                </div>
              ) : (
                <p className="font-editorial text-[13.5px] leading-[1.6] text-ink-secondary whitespace-pre-wrap">
                  {summary.renderedMarkdown}
                </p>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <ResponsiveDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        size="lg"
        ariaLabel={`Original turns ${summary.startSeq} to ${summary.endSeq}`}
        data-testid="compaction-originals-drawer"
        icon={<History className="w-4 h-4 text-accent" aria-hidden="true" />}
        title={`Archived Turns #${summary.startSeq}–#${summary.endSeq}`}
        subtitle={`Read-only snapshot from SQLite · −${formatTokenCount(summary.rawTokensReplaced)} tok replaced`}
        bodyClassName="p-5 space-y-4"
      >
        {loadingOriginals ? (
          <div role="status" aria-busy="true" aria-label="Loading archived turns" className="space-y-3">
            {Array.from({ length: 4 }).map((_, idx) => (
              <div key={idx} className="rounded-xl border border-hairline bg-desk/60 px-4 py-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <Skeleton className="h-3.5 w-24" />
                  <Skeleton className="h-3 w-28" />
                </div>
                <Skeleton className="h-3.5 w-[92%]" />
                <Skeleton className="h-3.5 w-[78%]" />
              </div>
            ))}
          </div>
        ) : loadError ? (
          <div className="rounded-xl border border-error-border bg-error-tint px-4 py-3 text-[12.5px] text-signal-error">
            {loadError}
          </div>
        ) : originals && originals.messages.length > 0 ? (
          originals.messages.map((m) => (
            <article
              key={m.id}
              className="rounded-xl border border-hairline bg-desk/70 px-4 py-3 space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-ink">
                    {m.role === 'user' ? 'You' : 'Council Chair'}
                  </span>
                  {typeof m.seq === 'number' && (
                    <button
                      type="button"
                      onClick={() => onJumpToSeq?.(m.seq!)}
                      className="font-mono tabular-nums text-accent hover:underline"
                    >
                      #{m.seq}
                    </button>
                  )}
                </div>
                <time className="font-mono tabular-nums text-ink-faint">
                  {m.timestamp?.slice(0, 19).replace('T', ' ')}
                </time>
              </div>
              <p className="text-[13px] text-ink-secondary leading-[1.6] whitespace-pre-wrap break-words">
                {m.text || m.partialText || '(empty turn)'}
              </p>
            </article>
          ))
        ) : (
          <p className="text-[13px] text-ink-muted py-8 text-center">
            No archived messages found in this range.
          </p>
        )}
      </ResponsiveDrawer>
    </div>
  );
});
