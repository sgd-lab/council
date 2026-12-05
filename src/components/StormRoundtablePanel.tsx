import { memo, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Scale,
  Users,
} from 'lucide-react';
import type {
  CitationCheck,
  CitationVerdict,
  CouncilSession,
  EvidenceRecord,
  StormBlindSpot,
  StormRoundtableData,
} from '../council/types';
import { councilClient } from '../council/client';
import { COUNCIL_MOTION } from '../design/motion';
import { CitationBadge } from './CitationBadge';

interface StormRoundtablePanelProps {
  session: CouncilSession;
  onInspectEvidence: (evidenceId: string) => void;
}

const SEVERITY_LABEL: Record<'high' | 'medium' | 'low', string> = {
  high: 'High priority',
  medium: 'Medium priority',
  low: 'Low priority',
};

const SEVERITY_TONE: Record<'high' | 'medium' | 'low', string> = {
  high: 'text-signal-error',
  medium: 'text-signal-warn',
  low: 'text-ink-muted',
};

export const StormRoundtablePanel = memo(function StormRoundtablePanel({
  session,
  onInspectEvidence,
}: StormRoundtablePanelProps) {
  const [roundtable, setRoundtable] = useState<StormRoundtableData | null>(
    session.stormRoundtable ?? null,
  );
  const [selectedPersonaId, setSelectedPersonaId] = useState<string>('all');
  const [focusPrompt, setFocusPrompt] = useState('');
  const [running, setRunning] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    setRoundtable(session.stormRoundtable ?? null);
  }, [session.id, session.stormRoundtable]);

  useEffect(() => {
    setSelectedPersonaId('all');
    setFocusPrompt('');
    setErrorMessage(null);
  }, [session.id]);

  const { evidenceMap, citationMap, verdictMap } = useMemo(() => {
    const evMap = new Map<string, EvidenceRecord>();
    for (const ev of session.evidence) evMap.set(ev.id, ev);
    const citMap = new Map<string, CitationCheck>();
    const vMap = new Map<string, CitationVerdict>();
    for (const c of session.citations) {
      if (!citMap.has(c.evidenceId)) citMap.set(c.evidenceId, c);
      if (!vMap.has(c.evidenceId)) vMap.set(c.evidenceId, c.verdict);
    }
    return { evidenceMap: evMap, citationMap: citMap, verdictMap: vMap };
  }, [session.evidence, session.citations]);

  const visiblePersonas = useMemo(() => {
    if (!roundtable) return [];
    if (selectedPersonaId === 'all') return roundtable.personas;
    return roundtable.personas.filter((p) => p.id === selectedPersonaId);
  }, [roundtable, selectedPersonaId]);

  const handleRunRoundtable = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (running) return;
    setRunning(true);
    setErrorMessage(null);
    try {
      const res = await councilClient.runStormRoundtable(session.id, {
        focusPrompt: focusPrompt.trim() || undefined,
      });
      setRoundtable(res.roundtable);
      setSelectedPersonaId('all');
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to convene the peer-review panel.',
      );
    } finally {
      setRunning(false);
    }
  };

  const renderEvidenceLinks = (ids: string[]) => {
    const validIds = ids.filter((id) => evidenceMap.has(id));
    if (validIds.length === 0) return null;
    return (
      <span className="inline-flex flex-wrap items-center gap-1">
        {validIds.map((id) => (
          <CitationBadge
            key={id}
            evId={id}
            variant="compact"
            record={evidenceMap.get(id)}
            citationCheck={citationMap.get(id)}
            verdict={verdictMap.get(id)}
            onInspect={onInspectEvidence}
          />
        ))}
      </span>
    );
  };

  if (!roundtable) {
    return (
      <div
        data-testid="storm-roundtable-empty"
        className="flex-1 min-w-0 h-full overflow-y-auto px-5 sm:px-8 py-10 bg-desk"
      >
        <div className="max-w-lg mx-auto paper-sheet rounded-2xl p-9 text-center space-y-4">
          <div className="w-11 h-11 rounded-xl bg-recessed border border-hairline text-ink flex items-center justify-center mx-auto">
            <Scale className="w-5 h-5" aria-hidden="true" />
          </div>
          <div className="space-y-1.5">
            <div className="font-mono text-[10.5px] uppercase tracking-[0.07em] text-ink-muted">
              Adversarial Editorial Board
            </div>
            <h2 className="font-editorial text-[22px] font-medium text-ink">
              Multi-Perspective Peer Review
            </h2>
            <p className="text-[13px] text-ink-secondary leading-relaxed">
              Convene 3 domain-calibrated expert critics to stress-test this investigation’s thesis, surface unresolved literature tensions, and identify blind spots with targeted follow-up queries.
            </p>
          </div>

          {errorMessage && (
            <div
              role="alert"
              className="text-[12px] text-signal-error bg-error-tint border border-error-border rounded-lg px-3 py-2 text-left"
            >
              {errorMessage}
            </div>
          )}

          <div className="pt-1">
            <motion.button
              type="button"
              whileTap={COUNCIL_MOTION.tactileTap}
              disabled={running || session.evidence.length === 0}
              onClick={() => void handleRunRoundtable()}
              className="btn-ink inline-flex items-center gap-2 px-4 py-2 text-[12.5px] font-medium rounded-xl disabled:opacity-50"
            >
              {running ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Users className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>{running ? 'Convening peer-review panel…' : 'Convene Peer-Review Panel'}</span>
            </motion.button>
          </div>
        </div>
      </div>
    );
  }

  const highPriorityCount = roundtable.blindSpots.filter((b) => b.severity === 'high').length;
  const verifiedBlindSpots = roundtable.blindSpots.filter((b) => b.addressedInGapFill).length;

  return (
    <div
      data-testid="storm-roundtable-panel"
      className="flex-1 min-w-0 h-full overflow-y-auto px-4 sm:px-6 py-5 bg-desk"
    >
      <div className="max-w-[1100px] mx-auto paper-sheet rounded-2xl overflow-hidden divide-y divide-hairline">
        {/* Header & Focus Re-run Form */}
        <div className="px-6 py-5 space-y-4 bg-paper">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <h2 className="font-editorial text-[20px] font-semibold text-ink leading-snug">
                Multi-Perspective Peer Review
              </h2>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-ink-muted tabular-nums">
                <span>{roundtable.personas.length} expert critics</span>
                <span aria-hidden="true">·</span>
                <span>{roundtable.unresolvedTensions.length} literature tensions</span>
                <span aria-hidden="true">·</span>
                <span>
                  {roundtable.blindSpots.length} blind spots
                  {highPriorityCount > 0 ? ` (${highPriorityCount} high priority)` : ''}
                </span>
                {verifiedBlindSpots > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-signal-done font-medium">
                      {verifiedBlindSpots} verified in gap-fill
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          <form
            onSubmit={handleRunRoundtable}
            className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2"
          >
            <label htmlFor="storm-focus-input" className="sr-only">
              Optional peer-review focus prompt
            </label>
            <input
              id="storm-focus-input"
              data-search-input="true"
              type="text"
              value={focusPrompt}
              onChange={(e) => setFocusPrompt(e.target.value)}
              disabled={running}
              placeholder="Optional critique focus (e.g., scrutinize 2028 cost assumptions or regulatory barriers)…"
              className="flex-1 min-w-0 px-3 py-1.5 text-[12.5px] text-ink placeholder:text-ink-faint bg-desk border border-hairline rounded-lg focus:outline-none focus:bg-paper focus:border-accent transition-colors"
            />
            <motion.button
              type="submit"
              whileTap={COUNCIL_MOTION.tactileTap}
              disabled={running}
              data-testid="storm-rerun-btn"
              className="btn-ink inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 text-[12px] font-medium rounded-lg disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {running ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>{running ? 'Reviewing…' : 'Run Peer Review'}</span>
            </motion.button>
          </form>

          {roundtable.focusPrompt && (
            <div className="text-[12px] text-ink-secondary">
              <span className="font-medium text-ink">Active focus:</span>{' '}
              {roundtable.focusPrompt}
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              className="text-[12px] text-signal-error bg-error-tint border border-error-border rounded-lg px-3 py-2"
            >
              {errorMessage}
            </div>
          )}
        </div>

        {/* Consensus vs. Unresolved Literature Tensions */}
        <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-hairline bg-paper">
          <section aria-labelledby="storm-consensus-heading" className="p-6 space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <h3
                id="storm-consensus-heading"
                className="text-[11.5px] font-semibold uppercase tracking-[0.05em] text-ink-muted"
              >
                Cross-Panel Consensus
              </h3>
              <span className="font-mono text-[11px] text-ink-faint tabular-nums">
                {roundtable.consensusPoints.length} points
              </span>
            </div>
            {roundtable.consensusPoints.length === 0 ? (
              <p className="text-[12.5px] text-ink-muted">
                No shared consensus points recorded yet.
              </p>
            ) : (
              <ul className="space-y-2.5">
                {roundtable.consensusPoints.map((point, idx) => (
                  <li
                    key={idx}
                    className="flex items-start gap-2.5 text-[13px] text-ink-secondary leading-relaxed"
                  >
                    <CheckCircle2
                      className="w-4 h-4 text-signal-done shrink-0 mt-0.5"
                      aria-hidden="true"
                    />
                    <span>{point}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="storm-tensions-heading" className="p-6 space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <h3
                id="storm-tensions-heading"
                className="text-[11.5px] font-semibold uppercase tracking-[0.05em] text-ink-muted"
              >
                Unresolved Literature Tensions
              </h3>
              <span className="font-mono text-[11px] text-ink-faint tabular-nums">
                {roundtable.unresolvedTensions.length} debates
              </span>
            </div>
            {roundtable.unresolvedTensions.length === 0 ? (
              <p className="text-[12.5px] text-ink-muted">
                No major unresolved contradictions identified across sources.
              </p>
            ) : (
              <div className="divide-y divide-hairline">
                {roundtable.unresolvedTensions.map((tension, idx) => (
                  <div key={idx} className="py-3 first:pt-0 last:pb-0 space-y-1.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="text-[13px] font-semibold text-ink">
                        {tension.topic}
                      </span>
                      {renderEvidenceLinks(tension.evidenceIds)}
                    </div>
                    <div className="text-[12.5px] text-ink-secondary leading-relaxed space-y-1">
                      <div>
                        <span className="font-medium text-ink">Position A:</span>{' '}
                        {tension.positionA}
                      </div>
                      <div>
                        <span className="font-medium text-ink">Position B:</span>{' '}
                        {tension.positionB}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Expert Reviewer Perspectives with Shared-Element layoutId Tabs */}
        <section aria-labelledby="storm-reviewers-heading" className="p-6 space-y-4 bg-paper">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3
              id="storm-reviewers-heading"
              className="text-[11.5px] font-semibold uppercase tracking-[0.05em] text-ink-muted"
            >
              Expert Reviewer Perspectives
            </h3>

            <div
              role="tablist"
              aria-label="Filter expert reviewers"
              className="inline-flex flex-wrap items-center p-1 rounded-xl bg-desk border border-hairline"
            >
              {[
                { id: 'all', label: 'All Reviewers' },
                ...roundtable.personas.map((p) => ({ id: p.id, label: p.personaName })),
              ].map((tab) => {
                const active = selectedPersonaId === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setSelectedPersonaId(tab.id)}
                    className={`relative px-2.5 py-1 text-[11.5px] font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                      active ? 'text-ink' : 'text-ink-muted hover:text-ink'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="storm-reviewer-tab"
                        transition={COUNCIL_MOTION.springSnappy}
                        className="absolute inset-0 rounded-lg bg-elevated border border-hairline-strong shadow-xs"
                        aria-hidden="true"
                      />
                    )}
                    <span className="relative z-10">{tab.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <AnimatePresence mode="wait">
            <motion.div
              key={selectedPersonaId}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.18, ease: COUNCIL_MOTION.easeEditorial }}
              className="divide-y divide-hairline"
            >
              {visiblePersonas.map((persona) => (
                <article
                  key={persona.id}
                  data-testid={`storm-persona-${persona.id}`}
                  className="py-5 first:pt-1 last:pb-0 space-y-3.5"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div>
                      <h4 className="font-editorial text-[17px] font-semibold text-ink">
                        {persona.personaName}
                      </h4>
                      <div className="text-[12px] text-ink-muted">{persona.disciplineLens}</div>
                    </div>
                    <span className="font-mono text-[11px] text-ink-muted">{persona.model}</span>
                  </div>

                  {/* Editorial Thesis Pull-Quote in Fraunces */}
                  <blockquote className="font-editorial text-[15px] text-ink leading-[1.65] bg-desk border border-hairline px-4.5 py-3.5 rounded-xl">
                    “{persona.coreThesisChallenge}”
                  </blockquote>

                  {persona.keyCritiques.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-[11px] font-semibold uppercase tracking-[0.05em] text-ink-muted">
                        Key Critiques
                      </div>
                      <ul className="space-y-2">
                        {persona.keyCritiques.map((critique, cIdx) => (
                          <li
                            key={cIdx}
                            className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2 text-[12.5px] text-ink-secondary leading-relaxed"
                          >
                            <div className="min-w-0 flex-1 space-x-1.5">
                              <span>{critique.point}</span>
                              {renderEvidenceLinks(critique.citedEvidenceIds)}
                            </div>
                            <motion.span
                              layout
                              className={`font-mono text-[11px] font-medium shrink-0 ${SEVERITY_TONE[critique.severity]}`}
                            >
                              {SEVERITY_LABEL[critique.severity]}
                            </motion.span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {persona.probingQuestions.length > 0 && (
                    <div className="space-y-1.5 pt-1">
                      <div className="text-[11px] font-semibold uppercase tracking-[0.05em] text-ink-muted">
                        Probing Questions
                      </div>
                      <ul className="space-y-1 text-[12.5px] text-ink-secondary">
                        {persona.probingQuestions.map((q, qIdx) => (
                          <li key={qIdx} className="leading-snug flex items-baseline gap-2">
                            <span className="font-mono text-[10.5px] text-ink-faint tabular-nums shrink-0">
                              Q{qIdx + 1}
                            </span>
                            <span>{q}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </article>
              ))}
            </motion.div>
          </AnimatePresence>
        </section>

        {/* Ranked Blind Spots Ledger */}
        <section aria-labelledby="storm-blindspots-heading" className="p-6 space-y-3 bg-paper">
          <div className="flex items-baseline justify-between gap-2">
            <h3
              id="storm-blindspots-heading"
              className="text-[11.5px] font-semibold uppercase tracking-[0.05em] text-ink-muted"
            >
              Ranked Blind Spots &amp; Follow-Up Ledger
            </h3>
            <span className="font-mono text-[11px] text-ink-faint tabular-nums">
              {roundtable.blindSpots.length} tracked
            </span>
          </div>

          {roundtable.blindSpots.length === 0 ? (
            <p className="text-[12.5px] text-ink-muted">
              No unaddressed blind spots logged for this session.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left min-w-[640px]">
                <thead>
                  <tr className="border-b border-hairline text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-muted">
                    <th scope="col" className="py-2 pr-4">Blind Spot</th>
                    <th scope="col" className="py-2 px-3 whitespace-nowrap">Raised By</th>
                    <th scope="col" className="py-2 px-3 whitespace-nowrap">Priority</th>
                    <th scope="col" className="py-2 pl-3 whitespace-nowrap text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {roundtable.blindSpots.map((bs: StormBlindSpot) => (
                    <tr key={bs.id} className="align-top text-[12.5px]">
                      <td className="py-3 pr-4 space-y-1">
                        <div className="font-medium text-ink">{bs.title}</div>
                        <p className="text-ink-secondary leading-relaxed">{bs.description}</p>
                        {bs.suggestedQuery && (
                          <div className="font-mono text-[11px] text-ink-muted">
                            Query: {bs.suggestedQuery}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-ink-secondary whitespace-nowrap">
                        {bs.raisedBy}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span
                          className={`font-mono text-[11.5px] font-medium ${SEVERITY_TONE[bs.severity]}`}
                        >
                          {SEVERITY_LABEL[bs.severity]}
                        </span>
                      </td>
                      <td className="py-3 pl-3 whitespace-nowrap text-right">
                        <motion.span
                          key={bs.addressedInGapFill ? 'verified' : 'open'}
                          initial={{ opacity: 0.4, y: -2 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={COUNCIL_MOTION.springSnappy}
                          className={`inline-flex items-center gap-1 text-[11.5px] font-medium ${
                            bs.addressedInGapFill ? 'text-signal-done' : 'text-signal-warn'
                          }`}
                        >
                          {bs.addressedInGapFill ? (
                            <>
                              <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                              Verified in gap-fill
                            </>
                          ) : (
                            <>
                              <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                              Open
                            </>
                          )}
                        </motion.span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
});
