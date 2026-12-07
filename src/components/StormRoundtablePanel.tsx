import { memo, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  GitCompare,
  Loader2,
  Plus,
  Radar,
  RefreshCw,
  Scale,
  SlidersHorizontal,
  Trash2,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import type {
  CouncilSession,
  CustomStormPersona,
  EvidenceRecord,
  ModelCatalogEntry,
  StormBlindSpot,
  StormCritiquePatchProposal,
  StormRoundtableData,
} from '../council/types';
import { buildCitationStatusMaps } from '../council/citationStatus';
import { councilClient } from '../council/client';
import { COUNCIL_MOTION } from '../design/motion';
import { CitationBadge } from './CitationBadge';
import { InlineDiffBanner, type InlineDiffProposal } from './InlineDiffBanner';
import { CustomSelect } from './CustomSelect';

interface StormRoundtablePanelProps {
  session: CouncilSession;
  models?: ModelCatalogEntry[];
  onInspectEvidence: (evidenceId: string) => void;
  onApplyManuscriptPatch?: (originalText: string, proposedText: string) => void;
  onSessionUpdated?: (session: CouncilSession) => void;
}

const SEVERITY_LABEL: Record<'high' | 'medium' | 'low', string> = {
  high: 'High priority',
  medium: 'Medium priority',
  low: 'Low priority',
};

const SEVERITY_BORDER: Record<'high' | 'medium' | 'low', string> = {
  high: 'border-l-signal-error',
  medium: 'border-l-signal-warn',
  low: 'border-l-hairline-strong',
};

const SEVERITY_TONE: Record<'high' | 'medium' | 'low', string> = {
  high: 'text-signal-error',
  medium: 'text-signal-warn',
  low: 'text-ink-muted',
};

const PERSONA_PRESETS: Array<Omit<CustomStormPersona, 'id' | 'model'>> = [
  {
    personaName: 'Hostile Statistician',
    disciplineLens: 'Methodology, Power & Causal Inference',
    mandate:
      'Audit sample sizes, confidence intervals, selection bias, p-hacking, and unstated confounding variables.',
  },
  {
    personaName: 'Regulatory Reviewer',
    disciplineLens: 'Compliance, Safety & Policy Feasibility',
    mandate:
      'Stress-test legal, clinical, or regulatory bottlenecks, approval timelines, and jurisdictional scope.',
  },
  {
    personaName: 'Competing Lab PI',
    disciplineLens: 'Adversarial Domain Counter-Evidence',
    mandate:
      'Challenge core assumptions with rival paradigms, replication failures, and alternative mechanistic explanations.',
  },
];

export const StormRoundtablePanel = memo(function StormRoundtablePanel({
  session,
  models = [],
  onInspectEvidence,
  onApplyManuscriptPatch,
  onSessionUpdated,
}: StormRoundtablePanelProps) {
  const [roundtable, setRoundtable] = useState<StormRoundtableData | null>(
    session.stormRoundtable ?? null,
  );
  const [customPersonas, setCustomPersonas] = useState<CustomStormPersona[]>(
    session.customStormPersonas ?? [],
  );
  const [showPersonaManager, setShowPersonaManager] = useState(false);
  const [savingPersonas, setSavingPersonas] = useState(false);
  const [newPersonaName, setNewPersonaName] = useState('');
  const [newPersonaLens, setNewPersonaLens] = useState('');
  const [newPersonaMandate, setNewPersonaMandate] = useState('');
  const [newPersonaModel, setNewPersonaModel] = useState('');

  const [selectedPersonaId, setSelectedPersonaId] = useState<string>('all');
  const [focusPrompt, setFocusPrompt] = useState('');
  const [running, setRunning] = useState(false);
  const [dispatchingId, setDispatchingId] = useState<string | null>(null);
  const [updatingBlindSpotId, setUpdatingBlindSpotId] = useState<string | null>(null);
  const [proposingKey, setProposingKey] = useState<string | null>(null);
  const [activeProposal, setActiveProposal] = useState<InlineDiffProposal | null>(null);
  const [patchToast, setPatchToast] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    setRoundtable(session.stormRoundtable ?? null);
  }, [session.id, session.stormRoundtable]);

  useEffect(() => {
    setCustomPersonas(session.customStormPersonas ?? []);
  }, [session.id, session.customStormPersonas]);

  useEffect(() => {
    setSelectedPersonaId('all');
    setFocusPrompt('');
    setActiveProposal(null);
    setPatchToast(null);
    setErrorMessage(null);
  }, [session.id]);

  const { evidenceMap, citationMap, verdictMap } = useMemo(() => {
    const evMap = new Map<string, EvidenceRecord>();
    for (const ev of session.evidence) evMap.set(ev.id, ev);
    const { citationMap: citMap, verdictMap: vMap } = buildCitationStatusMaps(session.citations);
    return { evidenceMap: evMap, citationMap: citMap, verdictMap: vMap };
  }, [session.evidence, session.citations]);

  const visiblePersonas = useMemo(() => {
    if (!roundtable) return [];
    if (selectedPersonaId === 'all') return roundtable.personas;
    return roundtable.personas.filter((p) => p.id === selectedPersonaId);
  }, [roundtable, selectedPersonaId]);

  const persistPersonas = async (next: CustomStormPersona[]) => {
    setSavingPersonas(true);
    setErrorMessage(null);
    try {
      const res = await councilClient.saveStormPersonas(session.id, next);
      setCustomPersonas(res.customStormPersonas);
      onSessionUpdated?.(res.session);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to save custom reviewer personas.',
      );
    } finally {
      setSavingPersonas(false);
    }
  };

  const handleAddPersona = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newPersonaName.trim();
    if (!name) return;
    const nextPersona: CustomStormPersona = {
      id: `persona-${Date.now().toString(36)}`,
      personaName: name,
      disciplineLens: newPersonaLens.trim() || 'Independent Domain Critic',
      mandate:
        newPersonaMandate.trim() ||
        'Identify methodological weaknesses, missing controls, and unverified claims.',
      model: newPersonaModel || undefined,
    };
    const next = [...customPersonas, nextPersona];
    setCustomPersonas(next);
    setNewPersonaName('');
    setNewPersonaLens('');
    setNewPersonaMandate('');
    setNewPersonaModel('');
    await persistPersonas(next);
  };

  const handleAddPreset = async (preset: Omit<CustomStormPersona, 'id' | 'model'>) => {
    if (customPersonas.some((p) => p.personaName.toLowerCase() === preset.personaName.toLowerCase())) {
      return;
    }
    const next: CustomStormPersona[] = [
      ...customPersonas,
      {
        id: `persona-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        ...preset,
      },
    ];
    setCustomPersonas(next);
    await persistPersonas(next);
  };

  const handleUpdatePersonaModel = async (personaId: string, model: string) => {
    const next = customPersonas.map((p) =>
      p.id === personaId ? { ...p, model: model || undefined } : p,
    );
    setCustomPersonas(next);
    await persistPersonas(next);
  };

  const handleDeletePersona = async (personaId: string) => {
    const next = customPersonas.filter((p) => p.id !== personaId);
    setCustomPersonas(next);
    await persistPersonas(next);
  };

  const handleRunRoundtable = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (running) return;
    setRunning(true);
    setErrorMessage(null);
    try {
      const res = await councilClient.runStormRoundtable(session.id, {
        focusPrompt: focusPrompt.trim() || undefined,
        customPersonas: customPersonas.length > 0 ? customPersonas : undefined,
      });
      setRoundtable(res.roundtable);
      onSessionUpdated?.(res.session);
      setSelectedPersonaId('all');
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to convene the peer-review panel.',
      );
    } finally {
      setRunning(false);
    }
  };

  const handleDispatchScout = async (bs: StormBlindSpot) => {
    if (dispatchingId) return;
    setDispatchingId(bs.id);
    setErrorMessage(null);
    try {
      const res = await councilClient.dispatchStormScout(session.id, {
        blindSpotId: bs.id,
        query: bs.suggestedQuery || bs.title,
      });
      if (res.session.stormRoundtable) {
        setRoundtable(res.session.stormRoundtable);
      }
      onSessionUpdated?.(res.session);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Scout dispatch failed for this blind spot.',
      );
    } finally {
      setDispatchingId(null);
    }
  };

  const handleBlindSpotStatus = async (
    bs: StormBlindSpot,
    status: 'open' | 'resolved' | 'dismissed',
  ) => {
    if (updatingBlindSpotId) return;
    setUpdatingBlindSpotId(bs.id);
    setErrorMessage(null);
    try {
      const res = await councilClient.updateStormBlindSpotStatus(session.id, bs.id, status);
      if (res.session.stormRoundtable) {
        setRoundtable(res.session.stormRoundtable);
      }
      onSessionUpdated?.(res.session);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to update blind spot status.',
      );
    } finally {
      setUpdatingBlindSpotId(null);
    }
  };

  const handleProposePatch = async (
    personaName: string,
    critiquePoint: string,
    citedEvidenceIds: string[],
    key: string,
  ) => {
    if (proposingKey) return;
    setProposingKey(key);
    setErrorMessage(null);
    try {
      const res = await councilClient.proposeStormPatch(session.id, {
        personaName,
        critiquePoint,
        citedEvidenceIds,
      });
      const p: StormCritiquePatchProposal = res.proposal;
      setActiveProposal({
        source: 'storm',
        title: `STORM Patch · ${p.personaName}`,
        subtitle: p.targetSectionHeading
          ? `Target section: ${p.targetSectionHeading}`
          : critiquePoint.slice(0, 96),
        originalText: p.originalText,
        proposedText: p.proposedText,
        rationale: p.rationale,
        citationsUsed: p.citationsUsed,
      });
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to generate manuscript patch for critique.',
      );
    } finally {
      setProposingKey(null);
    }
  };

  const handleAcceptProposal = (proposal: InlineDiffProposal) => {
    onApplyManuscriptPatch?.(proposal.originalText, proposal.proposedText);
    setActiveProposal(null);
    setPatchToast('Patch applied to active manuscript draft. Review & save in Document view.');
    setTimeout(() => setPatchToast(null), 4000);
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

  const renderPersonaManager = () => (
    <AnimatePresence initial={false}>
      {showPersonaManager && (
        <motion.div
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: 'auto' }}
          exit={{ opacity: 0, height: 0 }}
          transition={{ duration: 0.18, ease: COUNCIL_MOTION.easeEditorial }}
          data-testid="storm-persona-manager"
          className="overflow-hidden"
        >
          <div className="pt-4 mt-3 border-t border-hairline space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-[12px] font-semibold text-ink">
                  Model Council · Custom Reviewer Personas
                </div>
                <p className="text-[11.5px] text-ink-muted">
                  Assign a distinct LLM from your catalog to each reviewer persona for true multi-model adversarial cross-examination.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {PERSONA_PRESETS.map((preset) => (
                  <button
                    key={preset.personaName}
                    type="button"
                    disabled={savingPersonas}
                    onClick={() => void handleAddPreset(preset)}
                    className="btn-subtle px-2 py-1 text-[11px] font-medium rounded-md"
                  >
                    + {preset.personaName}
                  </button>
                ))}
              </div>
            </div>

            {customPersonas.length > 0 && (
              <div className="space-y-2">
                {customPersonas.map((p) => (
                  <div
                    key={p.id}
                    data-testid={`storm-custom-persona-${p.id}`}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3 rounded-xl border border-hairline bg-desk"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[12.5px] font-semibold text-ink">{p.personaName}</div>
                      <div className="text-[11px] text-ink-muted">{p.disciplineLens}</div>
                      <div className="text-[11.5px] text-ink-secondary line-clamp-1 mt-0.5">
                        {p.mandate}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <CustomSelect
                        ariaLabel={`Model for ${p.personaName}`}
                        value={p.model ?? ''}
                        onChange={(val) => void handleUpdatePersonaModel(p.id, val)}
                        size="sm"
                        align="right"
                        minMenuWidth="w-64"
                        searchable={models.length > 6}
                        searchPlaceholder="Filter models…"
                        options={[
                          { value: '', label: 'Session default model' },
                          ...models.map((m) => ({
                            value: m.id,
                            label: m.label,
                            meta: m.provider ?? 'llm',
                          })),
                        ]}
                      />
                      <button
                        type="button"
                        onClick={() => void handleDeletePersona(p.id)}
                        aria-label={`Remove ${p.personaName}`}
                        className="p-1.5 text-ink-muted hover:text-signal-error rounded-lg hover:bg-recessed transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <form
              onSubmit={handleAddPersona}
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 pt-1"
            >
              <input
                type="text"
                value={newPersonaName}
                onChange={(e) => setNewPersonaName(e.target.value)}
                placeholder="Persona name (e.g., FDA Reviewer)"
                className="px-3 py-1.5 text-[12px] bg-desk border border-hairline rounded-lg text-ink placeholder:text-ink-faint focus:outline-none focus:bg-paper focus:border-accent"
              />
              <input
                type="text"
                value={newPersonaLens}
                onChange={(e) => setNewPersonaLens(e.target.value)}
                placeholder="Discipline lens"
                className="px-3 py-1.5 text-[12px] bg-desk border border-hairline rounded-lg text-ink placeholder:text-ink-faint focus:outline-none focus:bg-paper focus:border-accent"
              />
              <input
                type="text"
                value={newPersonaMandate}
                onChange={(e) => setNewPersonaMandate(e.target.value)}
                placeholder="Critique mandate"
                className="px-3 py-1.5 text-[12px] bg-desk border border-hairline rounded-lg text-ink placeholder:text-ink-faint focus:outline-none focus:bg-paper focus:border-accent"
              />
              <div className="flex items-center gap-1.5">
                <CustomSelect
                  ariaLabel="New persona model"
                  value={newPersonaModel}
                  onChange={setNewPersonaModel}
                  size="sm"
                  fullWidth
                  align="right"
                  minMenuWidth="w-60"
                  searchable={models.length > 6}
                  searchPlaceholder="Filter models…"
                  className="flex-1 min-w-0"
                  options={[
                    { value: '', label: 'Default model' },
                    ...models.map((m) => ({
                      value: m.id,
                      label: m.shortLabel || m.label,
                      meta: m.provider ?? 'llm',
                    })),
                  ]}
                />
                <button
                  type="submit"
                  disabled={!newPersonaName.trim() || savingPersonas}
                  data-testid="storm-add-persona-btn"
                  className="btn-ink inline-flex items-center gap-1 px-3 py-1.5 text-[12px] font-medium rounded-lg disabled:opacity-50 whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  Add
                </button>
              </div>
            </form>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  if (!roundtable) {
    return (
      <div
        data-testid="storm-roundtable-empty"
        className="flex-1 min-w-0 h-full overflow-y-auto px-5 sm:px-8 py-10 bg-desk"
      >
        <div className="max-w-2xl mx-auto paper-sheet rounded-2xl p-9 space-y-5">
          <div className="text-center space-y-4">
            <div className="w-11 h-11 rounded-xl bg-recessed border border-hairline text-ink flex items-center justify-center mx-auto">
              <Scale className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="space-y-1.5">
              <div className="font-mono text-[10.5px] uppercase tracking-[0.07em] text-ink-muted">
                Closed-Loop Multi-Model Editorial Board
              </div>
              <h2 className="font-editorial text-[22px] font-medium text-ink">
                Multi-Perspective Peer Review
              </h2>
              <p className="text-[13px] text-ink-secondary leading-relaxed max-w-lg mx-auto">
                Convene domain-calibrated expert critics—each backed by your choice of LLM—to stress-test this manuscript, dispatch scouts on blind spots, and propose tracked diff patches.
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

            <div className="pt-1 flex flex-wrap items-center justify-center gap-2">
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
              <button
                type="button"
                onClick={() => setShowPersonaManager((v) => !v)}
                className="btn-subtle inline-flex items-center gap-1.5 px-3.5 py-2 text-[12.5px] font-medium rounded-xl"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Personas &amp; Models ({customPersonas.length || 3})</span>
              </button>
            </div>
          </div>
          {renderPersonaManager()}
        </div>
      </div>
    );
  }

  const highPriorityCount = roundtable.blindSpots.filter((b) => b.severity === 'high').length;
  const resolvedCount = roundtable.blindSpots.filter(
    (b) => b.status === 'resolved' || b.addressedInGapFill,
  ).length;

  return (
    <div
      data-testid="storm-roundtable-panel"
      className="flex-1 min-w-0 h-full overflow-y-auto px-4 sm:px-6 py-5 bg-desk"
    >
      <div className="max-w-[1140px] mx-auto paper-sheet rounded-2xl overflow-hidden divide-y divide-hairline">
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
                {resolvedCount > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-signal-done font-medium">{resolvedCount} resolved</span>
                  </>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowPersonaManager((v) => !v)}
              aria-expanded={showPersonaManager}
              data-testid="storm-persona-manager-toggle"
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium rounded-lg border transition-colors whitespace-nowrap ${
                showPersonaManager
                  ? 'bg-ink text-paper border-ink'
                  : 'btn-subtle'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Personas &amp; Models ({customPersonas.length || roundtable.personas.length})</span>
            </button>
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

          {renderPersonaManager()}

          {patchToast && (
            <div className="rounded-lg border border-done-border bg-done-tint px-3 py-2 text-[12px] text-signal-done flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5">
                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                {patchToast}
              </span>
              <button
                type="button"
                onClick={() => setPatchToast(null)}
                className="opacity-75 hover:opacity-100"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <AnimatePresence>
            {activeProposal && (
              <InlineDiffBanner
                proposal={activeProposal}
                onAccept={handleAcceptProposal}
                onReject={() => setActiveProposal(null)}
                onInspectEvidence={onInspectEvidence}
                acceptLabel="Apply Patch to Draft"
              />
            )}
          </AnimatePresence>

          {roundtable.focusPrompt && (
            <div className="text-[12px] text-ink-secondary">
              <span className="font-medium text-ink">Active focus:</span> {roundtable.focusPrompt}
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

        {/* Consensus & Tensions */}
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
                      <span className="text-[13px] font-semibold text-ink">{tension.topic}</span>
                      {renderEvidenceLinks(tension.evidenceIds)}
                    </div>
                    <div className="text-[12.5px] text-ink-secondary leading-relaxed space-y-1">
                      <div>
                        <span className="font-medium text-ink">Position A:</span> {tension.positionA}
                      </div>
                      <div>
                        <span className="font-medium text-ink">Position B:</span> {tension.positionB}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Expert Reviewers with Actionable Propose Patch (Diff) */}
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
                    <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-desk border border-hairline text-ink-secondary">
                      {persona.model}
                    </span>
                  </div>

                  <blockquote className="font-editorial text-[15px] text-ink leading-[1.65] bg-desk border border-hairline px-4.5 py-3.5 rounded-xl">
                    “{persona.coreThesisChallenge}”
                  </blockquote>

                  {persona.keyCritiques.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-[11px] font-semibold uppercase tracking-[0.05em] text-ink-muted">
                        Key Critiques
                      </div>
                      <ul className="space-y-2.5">
                        {persona.keyCritiques.map((critique, cIdx) => {
                          const key = `${persona.id}:${cIdx}`;
                          const isProposing = proposingKey === key;
                          return (
                            <li
                              key={cIdx}
                              className={`pl-3 border-l-2 ${SEVERITY_BORDER[critique.severity]} flex flex-col sm:flex-row sm:items-start justify-between gap-2 text-[12.5px] text-ink-secondary leading-relaxed`}
                            >
                              <div className="min-w-0 flex-1 space-x-1.5">
                                <span>{critique.point}</span>
                                {renderEvidenceLinks(critique.citedEvidenceIds)}
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                <span
                                  className={`font-mono text-[11px] font-medium ${SEVERITY_TONE[critique.severity]}`}
                                >
                                  {SEVERITY_LABEL[critique.severity]}
                                </span>
                                <button
                                  type="button"
                                  disabled={Boolean(proposingKey)}
                                  data-testid={`storm-propose-patch-${persona.id}-${cIdx}`}
                                  onClick={() =>
                                    void handleProposePatch(
                                      persona.personaName,
                                      critique.point,
                                      critique.citedEvidenceIds,
                                      key,
                                    )
                                  }
                                  className="btn-subtle inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md disabled:opacity-50 whitespace-nowrap"
                                >
                                  {isProposing ? (
                                    <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                                  ) : (
                                    <GitCompare className="w-3 h-3" aria-hidden="true" />
                                  )}
                                  <span>{isProposing ? 'Drafting…' : 'Propose Patch (Diff)'}</span>
                                </button>
                              </div>
                            </li>
                          );
                        })}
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

        {/* Actionable Blind Spots */}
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
              <table className="w-full border-collapse text-left min-w-[700px]">
                <thead>
                  <tr className="border-b border-hairline text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-muted">
                    <th scope="col" className="py-2 pr-4">Blind Spot &amp; Scout Action</th>
                    <th scope="col" className="py-2 px-3 whitespace-nowrap">Raised By</th>
                    <th scope="col" className="py-2 px-3 whitespace-nowrap">Priority</th>
                    <th scope="col" className="py-2 pl-3 whitespace-nowrap text-right">Status &amp; Triage</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {roundtable.blindSpots.map((bs: StormBlindSpot) => {
                    const effectiveStatus =
                      bs.status ?? (bs.addressedInGapFill ? 'resolved' : 'open');
                    const isDispatching = dispatchingId === bs.id;
                    const isUpdating = updatingBlindSpotId === bs.id;
                    const dispatchedIds = bs.dispatchedEvidenceIds ?? [];

                    return (
                      <tr
                        key={bs.id}
                        data-testid={`storm-blindspot-${bs.id}`}
                        className={`align-top text-[12.5px] ${
                          effectiveStatus === 'dismissed' ? 'opacity-60' : ''
                        }`}
                      >
                        <td className="py-3 pr-4 space-y-1.5">
                          <div className="font-medium text-ink">{bs.title}</div>
                          <p className="text-ink-secondary leading-relaxed">{bs.description}</p>
                          {bs.suggestedQuery && (
                            <div className="flex flex-wrap items-center gap-2 pt-0.5">
                              <span className="font-mono text-[11px] text-ink-muted bg-desk border border-hairline px-2 py-0.5 rounded">
                                Query: {bs.suggestedQuery}
                              </span>
                              <button
                                type="button"
                                disabled={Boolean(dispatchingId)}
                                data-testid={`storm-dispatch-scout-${bs.id}`}
                                onClick={() => void handleDispatchScout(bs)}
                                className="btn-ink inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-md disabled:opacity-50"
                              >
                                {isDispatching ? (
                                  <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                                ) : (
                                  <Radar className="w-3 h-3" aria-hidden="true" />
                                )}
                                <span>{isDispatching ? 'Scouting…' : 'Dispatch Scout'}</span>
                              </button>
                            </div>
                          )}
                          {dispatchedIds.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[11px] text-signal-done">
                              <span className="font-medium">Indexed evidence:</span>
                              {renderEvidenceLinks(dispatchedIds)}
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
                        <td className="py-3 pl-3 whitespace-nowrap text-right space-y-1.5">
                          <div>
                            <span
                              className={`inline-flex items-center gap-1 text-[11.5px] font-medium ${
                                effectiveStatus === 'resolved'
                                  ? 'text-signal-done'
                                  : effectiveStatus === 'dismissed'
                                    ? 'text-ink-muted'
                                    : 'text-signal-warn'
                              }`}
                            >
                              {effectiveStatus === 'resolved' ? (
                                <>
                                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                                  Resolved
                                </>
                              ) : effectiveStatus === 'dismissed' ? (
                                <>
                                  <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                                  Dismissed
                                </>
                              ) : (
                                <>
                                  <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                                  Open
                                </>
                              )}
                            </span>
                          </div>
                          <div className="inline-flex items-center gap-1">
                            {effectiveStatus !== 'resolved' && (
                              <button
                                type="button"
                                disabled={isUpdating}
                                data-testid={`storm-resolve-${bs.id}`}
                                onClick={() => void handleBlindSpotStatus(bs, 'resolved')}
                                className="btn-subtle px-2 py-0.5 text-[10.5px] font-medium rounded"
                              >
                                Resolve
                              </button>
                            )}
                            {effectiveStatus !== 'dismissed' && (
                              <button
                                type="button"
                                disabled={isUpdating}
                                data-testid={`storm-dismiss-${bs.id}`}
                                onClick={() => void handleBlindSpotStatus(bs, 'dismissed')}
                                className="btn-subtle px-2 py-0.5 text-[10.5px] font-medium rounded"
                              >
                                Dismiss
                              </button>
                            )}
                            {effectiveStatus !== 'open' && (
                              <button
                                type="button"
                                disabled={isUpdating}
                                onClick={() => void handleBlindSpotStatus(bs, 'open')}
                                className="btn-subtle px-2 py-0.5 text-[10.5px] font-medium rounded"
                              >
                                Reopen
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
});
