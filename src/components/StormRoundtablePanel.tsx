import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Scale,
  Users,
} from 'lucide-react';
import type {
  CouncilSession,
  StormBlindSpot,
  StormRoundtableData,
} from '../council/types';
import { extractCitationOrdinal } from '../council/markdownBridge';
import { councilClient } from '../council/client';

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
  high: 'text-[#B91C1C]',
  medium: 'text-[#B45309]',
  low: 'text-[#525A6A]',
};

export function StormRoundtablePanel({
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

  const evidenceSet = useMemo(
    () => new Set(session.evidence.map((ev) => ev.id)),
    [session.evidence],
  );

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
    const validIds = ids.filter((id) => evidenceSet.has(id));
    if (validIds.length === 0) return null;
    return (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        {validIds.map((id) => (
          <button
            key={id}
            type="button"
            onClick={() => onInspectEvidence(id)}
            className="font-mono text-[11px] tabular-nums text-[#1D4ED8] hover:underline"
          >
            [{extractCitationOrdinal(id).padStart(2, '0')}]
          </button>
        ))}
      </span>
    );
  };

  if (!roundtable) {
    return (
      <div
        data-testid="storm-roundtable-empty"
        className="flex-1 min-w-0 h-full overflow-y-auto px-5 sm:px-8 py-8 bg-[#F5F6F8]"
      >
        <div className="max-w-lg mx-auto bg-white border border-[#E4E7EC] rounded-2xl p-8 text-center space-y-4">
          <div className="w-10 h-10 rounded-xl bg-[#F2F4F7] text-[#111317] flex items-center justify-center mx-auto">
            <Scale className="w-5 h-5" aria-hidden="true" />
          </div>
          <div className="space-y-1.5">
            <h2 className="font-editorial text-[21px] font-medium text-[#111317]">
              Multi-Perspective Peer Review
            </h2>
            <p className="text-[13px] text-[#525A6A] leading-relaxed">
              Convene 3 domain-calibrated expert critics to stress-test this investigation’s thesis, surface unresolved literature tensions, and identify blind spots with targeted follow-up queries.
            </p>
          </div>

          {errorMessage && (
            <div
              role="alert"
              className="text-[12px] text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-lg px-3 py-2 text-left"
            >
              {errorMessage}
            </div>
          )}

          <div className="pt-1">
            <button
              type="button"
              disabled={running || session.evidence.length === 0}
              onClick={() => void handleRunRoundtable()}
              className="btn-ink inline-flex items-center gap-2 px-4 py-2 text-[12.5px] font-medium rounded-lg disabled:opacity-50"
            >
              {running ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Users className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>{running ? 'Convening peer-review panel…' : 'Convene Peer-Review Panel'}</span>
            </button>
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
      className="flex-1 min-w-0 h-full overflow-y-auto px-4 sm:px-6 py-5 bg-[#F5F6F8]"
    >
      <div className="max-w-[1100px] mx-auto bg-white border border-[#E4E7EC] rounded-2xl overflow-hidden divide-y divide-[#E4E7EC]">
        {/* Header & Focus Re-run Form */}
        <div className="px-6 py-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <h2 className="font-editorial text-[20px] font-semibold text-[#111317] leading-snug">
                Multi-Perspective Peer Review
              </h2>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-[#6C7486] tabular-nums">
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
                    <span className="text-[#15803D] font-medium">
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
              type="text"
              value={focusPrompt}
              onChange={(e) => setFocusPrompt(e.target.value)}
              disabled={running}
              placeholder="Optional critique focus (e.g., scrutinize 2028 cost assumptions or regulatory barriers)…"
              className="flex-1 min-w-0 px-3 py-1.5 text-[12.5px] text-[#111317] placeholder:text-[#8A92A4] bg-[#F8F9FB] border border-[#E4E7EC] rounded-lg focus:outline-none focus:bg-white focus:border-[#111317]"
            />
            <button
              type="submit"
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
            </button>
          </form>

          {roundtable.focusPrompt && (
            <div className="text-[12px] text-[#525A6A]">
              <span className="font-medium text-[#111317]">Active focus:</span>{' '}
              {roundtable.focusPrompt}
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              className="text-[12px] text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-lg px-3 py-2"
            >
              {errorMessage}
            </div>
          )}
        </div>

        {/* Consensus vs. Unresolved Literature Tensions */}
        <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-[#E4E7EC]">
          <section aria-labelledby="storm-consensus-heading" className="p-6 space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <h3
                id="storm-consensus-heading"
                className="text-[12px] font-semibold uppercase tracking-[0.04em] text-[#525A6A]"
              >
                Cross-Panel Consensus
              </h3>
              <span className="font-mono text-[11px] text-[#8A92A4] tabular-nums">
                {roundtable.consensusPoints.length} points
              </span>
            </div>
            {roundtable.consensusPoints.length === 0 ? (
              <p className="text-[12.5px] text-[#6C7486]">
                No shared consensus points recorded yet.
              </p>
            ) : (
              <ul className="space-y-2.5">
                {roundtable.consensusPoints.map((point, idx) => (
                  <li
                    key={idx}
                    className="flex items-start gap-2.5 text-[13px] text-[#1F242F] leading-relaxed"
                  >
                    <CheckCircle2
                      className="w-4 h-4 text-[#15803D] shrink-0 mt-0.5"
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
                className="text-[12px] font-semibold uppercase tracking-[0.04em] text-[#525A6A]"
              >
                Unresolved Literature Tensions
              </h3>
              <span className="font-mono text-[11px] text-[#8A92A4] tabular-nums">
                {roundtable.unresolvedTensions.length} debates
              </span>
            </div>
            {roundtable.unresolvedTensions.length === 0 ? (
              <p className="text-[12.5px] text-[#6C7486]">
                No major unresolved contradictions identified across sources.
              </p>
            ) : (
              <div className="divide-y divide-[#EEF0F3]">
                {roundtable.unresolvedTensions.map((tension, idx) => (
                  <div key={idx} className="py-3 first:pt-0 last:pb-0 space-y-1.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="text-[13px] font-semibold text-[#111317]">
                        {tension.topic}
                      </span>
                      {renderEvidenceLinks(tension.evidenceIds)}
                    </div>
                    <div className="text-[12.5px] text-[#3F4654] leading-relaxed space-y-1">
                      <div>
                        <span className="font-medium text-[#111317]">Position A:</span>{' '}
                        {tension.positionA}
                      </div>
                      <div>
                        <span className="font-medium text-[#111317]">Position B:</span>{' '}
                        {tension.positionB}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Expert Reviewer Perspectives */}
        <section aria-labelledby="storm-reviewers-heading" className="p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3
              id="storm-reviewers-heading"
              className="text-[12px] font-semibold uppercase tracking-[0.04em] text-[#525A6A]"
            >
              Expert Reviewer Perspectives
            </h3>

            <div
              role="tablist"
              aria-label="Filter expert reviewers"
              className="inline-flex flex-wrap items-center p-0.5 rounded-lg bg-[#EEF0F3] border border-[#111317]/5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={selectedPersonaId === 'all'}
                onClick={() => setSelectedPersonaId('all')}
                className={`px-2.5 py-1 text-[11.5px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  selectedPersonaId === 'all'
                    ? 'bg-white text-[#111317] shadow-xs'
                    : 'text-[#6C7486] hover:text-[#111317]'
                }`}
              >
                All Reviewers
              </button>
              {roundtable.personas.map((persona) => (
                <button
                  key={persona.id}
                  type="button"
                  role="tab"
                  aria-selected={selectedPersonaId === persona.id}
                  onClick={() => setSelectedPersonaId(persona.id)}
                  className={`px-2.5 py-1 text-[11.5px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    selectedPersonaId === persona.id
                      ? 'bg-white text-[#111317] shadow-xs'
                      : 'text-[#6C7486] hover:text-[#111317]'
                  }`}
                >
                  {persona.personaName}
                </button>
              ))}
            </div>
          </div>

          <div className="divide-y divide-[#EEF0F3]">
            {visiblePersonas.map((persona) => (
              <article
                key={persona.id}
                data-testid={`storm-persona-${persona.id}`}
                className="py-5 first:pt-1 last:pb-0 space-y-3"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <h4 className="font-editorial text-[16.5px] font-semibold text-[#111317]">
                      {persona.personaName}
                    </h4>
                    <div className="text-[12px] text-[#6C7486]">
                      {persona.disciplineLens}
                    </div>
                  </div>
                  <span className="font-mono text-[11px] text-[#6C7486]">
                    {persona.model}
                  </span>
                </div>

                <p className="text-[13.5px] text-[#111317] font-editorial leading-relaxed bg-[#F8F9FB] px-4 py-3 rounded-xl">
                  “{persona.coreThesisChallenge}”
                </p>

                {persona.keyCritiques.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[#6C7486]">
                      Key Critiques
                    </div>
                    <ul className="space-y-2">
                      {persona.keyCritiques.map((critique, cIdx) => (
                        <li
                          key={cIdx}
                          className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-1.5 text-[12.5px] text-[#262B35] leading-relaxed"
                        >
                          <div className="min-w-0 flex-1">
                            <span>{critique.point}</span>{' '}
                            {renderEvidenceLinks(critique.citedEvidenceIds)}
                          </div>
                          <span
                            className={`font-mono text-[11px] font-medium shrink-0 ${SEVERITY_TONE[critique.severity]}`}
                          >
                            {SEVERITY_LABEL[critique.severity]}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {persona.probingQuestions.length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    <div className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[#6C7486]">
                      Probing Questions
                    </div>
                    <ul className="space-y-1 text-[12.5px] text-[#525A6A]">
                      {persona.probingQuestions.map((q, qIdx) => (
                        <li key={qIdx} className="leading-snug flex items-baseline gap-2">
                          <span className="font-mono text-[10.5px] text-[#8A92A4] tabular-nums shrink-0">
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
          </div>
        </section>

        {/* Ranked Blind Spots Ledger */}
        <section aria-labelledby="storm-blindspots-heading" className="p-6 space-y-3">
          <div className="flex items-baseline justify-between gap-2">
            <h3
              id="storm-blindspots-heading"
              className="text-[12px] font-semibold uppercase tracking-[0.04em] text-[#525A6A]"
            >
              Ranked Blind Spots &amp; Follow-Up Ledger
            </h3>
            <span className="font-mono text-[11px] text-[#8A92A4] tabular-nums">
              {roundtable.blindSpots.length} tracked
            </span>
          </div>

          {roundtable.blindSpots.length === 0 ? (
            <p className="text-[12.5px] text-[#6C7486]">
              No unaddressed blind spots logged for this session.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left min-w-[640px]">
                <thead>
                  <tr className="border-b border-[#E4E7EC] text-[11px] font-semibold uppercase tracking-[0.04em] text-[#6C7486]">
                    <th scope="col" className="py-2 pr-4">Blind Spot</th>
                    <th scope="col" className="py-2 px-3 whitespace-nowrap">Raised By</th>
                    <th scope="col" className="py-2 px-3 whitespace-nowrap">Priority</th>
                    <th scope="col" className="py-2 pl-3 whitespace-nowrap text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEF0F3]">
                  {roundtable.blindSpots.map((bs: StormBlindSpot) => (
                    <tr key={bs.id} className="align-top text-[12.5px]">
                      <td className="py-3 pr-4 space-y-1">
                        <div className="font-medium text-[#111317]">{bs.title}</div>
                        <p className="text-[#525A6A] leading-relaxed">{bs.description}</p>
                        {bs.suggestedQuery && (
                          <div className="font-mono text-[11px] text-[#6C7486]">
                            Query: {bs.suggestedQuery}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-[#525A6A] whitespace-nowrap">
                        {bs.raisedBy}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span className={`font-mono text-[11.5px] font-medium ${SEVERITY_TONE[bs.severity]}`}>
                          {SEVERITY_LABEL[bs.severity]}
                        </span>
                      </td>
                      <td className="py-3 pl-3 whitespace-nowrap text-right">
                        {bs.addressedInGapFill ? (
                          <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[#15803D]">
                            <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                            Verified in gap-fill
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[#B45309]">
                            <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                            Open
                          </span>
                        )}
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
}
