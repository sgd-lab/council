import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Check,
  Loader2,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { HeartbeatIcon } from '../icons';
import type {
  ModelCatalogEntry,
  ProviderHealthEntry,
  ProviderHealthReport,
  ProviderProbeResult,
  ReliabilitySettings,
} from '../../council/types';
import { councilClient } from '../../council/client';
import { COUNCIL_MOTION } from '../../design/motion';
import { ModelPicker } from '../ui/ModelPicker';

export interface ProviderHealthPanelProps {
  models: ModelCatalogEntry[];
  onRefreshCatalog?: () => Promise<void> | void;
}

const DEFAULT_DRAFT: ReliabilitySettings = {
  autoFallbackEnabled: true,
  providerFallbackChain: [],
  fallbackChains: {},
  streamStallTimeoutMs: 25_000,
  streamStallEnabled: true,
  providerTimeoutMs: {},
  structuredRepairMaxAttempts: 1,
};

function statusBadgeFor(entry: ProviderHealthEntry): { label: string; cls: string } {
  switch (entry.status) {
    case 'circuit_open':
      return { label: 'Circuit Open', cls: 'bg-error-tint text-signal-error border-error-border' };
    case 'cooldown':
      return { label: 'Cooldown', cls: 'bg-warn-tint text-signal-warn border-warn-border' };
    case 'degraded':
      return { label: 'Degraded', cls: 'bg-warn-tint text-signal-warn border-warn-border' };
    case 'healthy':
      return { label: 'Healthy', cls: 'bg-done-tint text-signal-done border-done-border' };
    case 'unconfigured':
    default:
      return { label: 'Unconfigured', cls: 'bg-recessed text-ink-muted border-hairline' };
  }
}

function formatErrorTime(iso?: string): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

export const ProviderHealthPanel = memo(function ProviderHealthPanel({
  models,
  onRefreshCatalog,
}: ProviderHealthPanelProps) {
  const [report, setReport] = useState<ProviderHealthReport | null>(null);
  const [draft, setDraft] = useState<ReliabilitySettings>(DEFAULT_DRAFT);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);
  const [probeResults, setProbeResults] = useState<ProviderProbeResult[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [selectedModelToAdd, setSelectedModelToAdd] = useState('');
  const [customModelId, setCustomModelId] = useState('');

  const loadHealth = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const next = await councilClient.getProvidersHealth();
      setReport(next);
      setDraft(next.settings);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load provider health telemetry.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHealth();
  }, [loadHealth]);

  const availableModelIds = useMemo(() => {
    const seen = new Set<string>();
    const list: ModelCatalogEntry[] = [];
    for (const m of models) {
      if (!seen.has(m.id)) {
        seen.add(m.id);
        list.push(m);
      }
    }
    return list;
  }, [models]);

  const handleProbeAll = async () => {
    setProbing(true);
    setBanner(null);
    try {
      const res = await councilClient.probeProvidersHealth();
      setProbeResults(res.results);
      setReport(res.report);
      const okCount = res.results.filter((r) => r.ok).length;
      const airGapSkipped = res.results.filter((r) => r.skippedAirGap).length;
      const failCount = res.results.filter((r) => !r.ok && !r.skipped).length;
      if (airGapSkipped > 0 && okCount === 0 && failCount === 0) {
        setBanner({
          kind: 'err',
          text: `Air-Gap mode skipped ${airGapSkipped} cloud provider probe(s). Local loopback endpoints remain reachable.`,
        });
      } else {
        setBanner({
          kind: failCount > 0 ? 'err' : 'ok',
          text: `Probed ${res.results.length} provider(s): ${okCount} healthy${failCount > 0 ? `, ${failCount} failed` : ''}${airGapSkipped > 0 ? `, ${airGapSkipped} skipped (Air-Gap)` : ''}.`,
        });
      }
      await onRefreshCatalog?.();
    } catch (err) {
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Provider health probe failed.',
      });
    } finally {
      setProbing(false);
    }
  };

  const addFallbackModel = (rawId: string) => {
    const clean = rawId.trim();
    if (!clean) return;
    setDraft((prev) => {
      if (prev.providerFallbackChain.includes(clean)) return prev;
      return {
        ...prev,
        providerFallbackChain: [...prev.providerFallbackChain, clean],
      };
    });
    setSelectedModelToAdd('');
    setCustomModelId('');
  };

  const moveFallbackModel = (index: number, delta: -1 | 1) => {
    setDraft((prev) => {
      const nextIdx = index + delta;
      if (nextIdx < 0 || nextIdx >= prev.providerFallbackChain.length) return prev;
      const copy = [...prev.providerFallbackChain];
      const [item] = copy.splice(index, 1);
      copy.splice(nextIdx, 0, item);
      return { ...prev, providerFallbackChain: copy };
    });
  };

  const removeFallbackModel = (index: number) => {
    setDraft((prev) => ({
      ...prev,
      providerFallbackChain: prev.providerFallbackChain.filter((_, i) => i !== index),
    }));
  };

  const handleSaveSettings = async () => {
    setSaving(true);
    setBanner(null);
    const boundedStallMs = Math.min(120_000, Math.max(5_000, Math.round(draft.streamStallTimeoutMs)));
    try {
      const nextFallbackChains = { ...draft.fallbackChains };
      if (draft.providerFallbackChain.length > 0) {
        nextFallbackChains.default = draft.providerFallbackChain;
      } else {
        delete nextFallbackChains.default;
      }
      const res = await councilClient.updateReliabilitySettings({
        autoFallbackEnabled: draft.autoFallbackEnabled,
        providerFallbackChain: draft.providerFallbackChain,
        fallbackChains: nextFallbackChains,
        streamStallEnabled: draft.streamStallEnabled,
        streamStallTimeoutMs: boundedStallMs,
        structuredRepairMaxAttempts: draft.structuredRepairMaxAttempts,
      });
      setReport(res.report);
      setDraft(res.settings);
      setBanner({
        kind: 'ok',
        text: 'Saved reliability policy, fallback chain, and stream-stall watchdog settings.',
      });
    } catch (err) {
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Unable to save reliability settings.',
      });
    } finally {
      setSaving(false);
    }
  };

  const probeById = useMemo(() => {
    const map = new Map<string, ProviderProbeResult>();
    if (probeResults) {
      for (const r of probeResults) map.set(r.providerId, r);
    }
    return map;
  }, [probeResults]);

  const configuredProviders = useMemo(
    () => (report?.providers ?? []).filter((p) => p.configured),
    [report],
  );
  const unconfiguredProviders = useMemo(
    () => (report?.providers ?? []).filter((p) => !p.configured),
    [report],
  );

  if (loading && !report) {
    return (
      <section
        data-testid="provider-health-loading"
        className="paper-sheet rounded-2xl p-6 space-y-4"
        aria-busy="true"
        aria-label="Loading provider health telemetry"
      >
        <div className="h-5 w-48 rounded bg-recessed" />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} className="h-24 rounded-xl border border-hairline bg-desk/60" />
          ))}
        </div>
      </section>
    );
  }

  if (loadError && !report) {
    return (
      <section
        data-testid="provider-health-error"
        className="rounded-2xl border border-error-border bg-error-tint p-6 space-y-3"
        role="alert"
      >
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-signal-error shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1">
            <h3 className="text-[14px] font-semibold text-ink">Unable to load provider health</h3>
            <p className="text-[12.5px] text-ink-secondary">{loadError}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadHealth()}
          className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-8 px-3 rounded-lg text-[12px] inline-flex items-center gap-1.5"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Retry</span>
        </button>
      </section>
    );
  }

  return (
    <section className="space-y-5" data-testid="provider-health-panel">
      <AnimatePresence initial={false}>
        {banner && (
          <motion.div
            role="status"
            aria-live="polite"
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={COUNCIL_MOTION.springSnappy}
            className={`rounded-xl border px-4 py-3 text-[12.5px] flex items-center justify-between gap-3 ${
              banner.kind === 'ok'
                ? 'bg-done-tint border-done-border text-ink'
                : 'bg-error-tint border-error-border text-signal-error'
            }`}
          >
            <span>{banner.text}</span>
            <button
              type="button"
              onClick={() => setBanner(null)}
              className="text-[11px] font-mono text-ink-muted hover:text-ink shrink-0"
            >
              Dismiss
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Live Health & Circuit Breakers */}
      <div className="paper-sheet rounded-2xl p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <HeartbeatIcon className="w-4 h-4 text-accent" aria-hidden="true" />
              <h2 className="font-editorial text-[19px] font-medium text-ink tracking-[-0.015em]">
                Provider Health &amp; Circuit Breakers
              </h2>
              {report?.airGapEnabled && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-warn-border bg-warn-tint text-signal-warn font-mono text-[10.5px]">
                  <ShieldAlert className="w-3 h-3" aria-hidden="true" />
                  Air-Gap Active
                </span>
              )}
            </div>
            <p className="text-[12.5px] text-ink-muted">
              Rolling p50/p95 latency, success rate, and generalized circuit-breaker status (trips on HTTP 429, 5xx, timeouts, network errors, and stream stalls).
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void loadHealth()}
              disabled={loading}
              className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-8.5 px-3 rounded-lg text-[12px] inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'council-spinner-step' : ''}`} aria-hidden="true" />
              <span>Refresh</span>
            </button>
            <motion.button
              type="button"
              whileTap={COUNCIL_MOTION.tactileTap}
              onClick={() => void handleProbeAll()}
              disabled={probing || configuredProviders.length === 0}
              data-testid="probe-providers-health-btn"
              className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-8.5 px-3.5 rounded-lg text-[12px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              {probing ? (
                <Loader2 className="w-3.5 h-3.5 council-spinner-step" aria-hidden="true" />
              ) : (
                <HeartbeatIcon className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>{probing ? 'Probing…' : 'Probe health'}</span>
            </motion.button>
          </div>
        </div>

        {configuredProviders.length === 0 ? (
          <div
            data-testid="provider-health-empty"
            className="rounded-xl border border-hairline bg-desk/50 p-6 text-center space-y-2"
          >
            <HeartbeatIcon className="w-5 h-5 text-ink-muted mx-auto" aria-hidden="true" />
            <div className="text-[13.5px] font-medium text-ink">No LLM providers configured yet</div>
            <p className="text-[12.5px] text-ink-muted">
              Add an API key in API Vault &amp; Providers or start local Ollama / LM Studio to track live latency and circuit health.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {configuredProviders.map((entry) => {
              const badge = statusBadgeFor(entry);
              const probe = probeById.get(entry.id);
              const pctOk = entry.sampleCount > 0 ? Math.round(entry.successRate * 100) : null;
              return (
                <div
                  key={entry.id}
                  data-health-provider={entry.id}
                  className="rounded-xl border border-hairline bg-desk/45 p-4 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[13.5px] font-semibold text-ink">{entry.name}</span>
                        <span className={`inline-flex items-center px-1.5 py-0.5 rounded border font-mono text-[10.5px] font-medium ${badge.cls}`}>
                          {badge.label}
                        </span>
                      </div>
                      <div className="font-mono tabular-nums text-[11px] text-ink-muted mt-0.5">
                        Breaker: {entry.circuitState}
                        {entry.consecutiveFailures > 0 ? ` · ${entry.consecutiveFailures} fail` : ''}
                        {entry.isLocal ? ' · local' : ''}
                      </div>
                    </div>
                    <div className="text-right font-mono tabular-nums text-[11px] text-ink-secondary shrink-0">
                      <div>{pctOk !== null ? `${pctOk}% ok` : 'No calls yet'}</div>
                      <div className="text-ink-faint">{entry.sampleCount} samples</div>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2 font-mono tabular-nums text-[11px]">
                    <div className="rounded-lg border border-hairline bg-paper px-2.5 py-1.5">
                      <div className="text-[10px] text-ink-faint uppercase">p50</div>
                      <div className="text-ink font-medium">
                        {typeof entry.p50LatencyMs === 'number' ? `${entry.p50LatencyMs}ms` : '—'}
                      </div>
                    </div>
                    <div className="rounded-lg border border-hairline bg-paper px-2.5 py-1.5">
                      <div className="text-[10px] text-ink-faint uppercase">p95</div>
                      <div className="text-ink font-medium">
                        {typeof entry.p95LatencyMs === 'number' ? `${entry.p95LatencyMs}ms` : '—'}
                      </div>
                    </div>
                    <div className="rounded-lg border border-hairline bg-paper px-2.5 py-1.5">
                      <div className="text-[10px] text-ink-faint uppercase">Timeout</div>
                      <div className="text-ink font-medium">
                        {Math.round(entry.effectiveTimeoutMs / 1000)}s
                      </div>
                    </div>
                  </div>

                  {entry.lastError && (
                    <div className="rounded-lg border border-error-border bg-error-tint px-2.5 py-1.5 font-mono text-[11px] text-signal-error">
                      <div className="truncate">{entry.lastError}</div>
                      {entry.lastErrorAt && (
                        <div className="text-[10px] text-ink-muted mt-0.5 tabular-nums">
                          Last error · {formatErrorTime(entry.lastErrorAt)}
                        </div>
                      )}
                    </div>
                  )}

                  {probe && (
                    <div
                      className={`rounded-lg border px-2.5 py-1 font-mono text-[11px] ${
                        probe.ok
                          ? 'border-done-border bg-done-tint text-signal-done'
                          : probe.skippedAirGap
                            ? 'border-warn-border bg-warn-tint text-signal-warn'
                            : 'border-error-border bg-error-tint text-signal-error'
                      }`}
                    >
                      Probe: {probe.message}
                      {!probe.skipped && probe.latencyMs > 0 ? ` (${probe.latencyMs}ms)` : ''}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {unconfiguredProviders.length > 0 && (
          <div className="pt-2 border-t border-hairline flex flex-wrap items-center gap-1.5 text-[11px] text-ink-muted">
            <span className="font-mono uppercase tracking-[0.05em] mr-1">Unconfigured:</span>
            {unconfiguredProviders.map((p) => (
              <span
                key={p.id}
                className="px-2 py-0.5 rounded border border-hairline bg-recessed font-mono text-[10.5px] text-ink-muted"
              >
                {p.name}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Fallback Chain & Stream Reliability Controls */}
      <div className="paper-sheet rounded-2xl p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="font-editorial text-[18px] font-medium text-ink tracking-[-0.015em]">
              Fallback Chain &amp; Stream Watchdog
            </h3>
            <p className="text-[12.5px] text-ink-muted mt-0.5">
              Define an explicit failover sequence (e.g., Primary → Secondary → Local Ollama) persisted across restarts. Streaming failover only triggers before the first emitted token.
            </p>
          </div>
          <motion.button
            type="button"
            whileTap={COUNCIL_MOTION.tactileTap}
            onClick={() => void handleSaveSettings()}
            disabled={saving}
            data-testid="save-reliability-settings-btn"
            className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-8.5 px-4 rounded-lg text-[12.5px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 council-spinner-step" aria-hidden="true" /> : <Check className="w-3.5 h-3.5" aria-hidden="true" />}
            <span>{saving ? 'Saving…' : 'Save policy'}</span>
          </motion.button>
        </div>

        <div className="divide-y divide-hairline rounded-xl border border-hairline bg-desk/35">
          <div className="p-4 flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <div className="text-[13px] font-medium text-ink">Automatic fallback chain</div>
              <p className="text-[12px] text-ink-muted">
                Automatically try configured fallback models when the primary hits rate limits, 5xx outages, open circuits, or pre-token stalls.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={draft.autoFallbackEnabled}
              data-testid="toggle-auto-fallback"
              onClick={() => setDraft((prev) => ({ ...prev, autoFallbackEnabled: !prev.autoFallbackEnabled }))}
              className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ${
                draft.autoFallbackEnabled ? 'bg-accent' : 'bg-recessed border border-hairline'
              }`}
            >
              <span
                className={`block w-4.5 h-4.5 rounded-full bg-paper shadow transition-transform ${
                  draft.autoFallbackEnabled ? 'translate-x-5.5' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>

          <div className="p-4 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-0.5 flex-1 min-w-[220px]">
              <div className="text-[13px] font-medium text-ink">Stream-stall watchdog</div>
              <p className="text-[12px] text-ink-muted">
                Abort stalled SSE streams if no chunk arrives within the idle timeout, preserving any partial text verbatim.
              </p>
            </div>
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-1.5 font-mono tabular-nums text-[12px] text-ink-muted">
                <input
                  type="number"
                  min={5}
                  max={120}
                  disabled={!draft.streamStallEnabled}
                  value={Math.round(draft.streamStallTimeoutMs / 1000)}
                  data-testid="stream-stall-seconds-input"
                  onChange={(e) => {
                    const secs = Number(e.target.value);
                    if (Number.isFinite(secs)) {
                      setDraft((prev) => ({
                        ...prev,
                        streamStallTimeoutMs: Math.round(secs * 1000),
                      }));
                    }
                  }}
                  className="w-16 h-8 px-2 rounded-lg bg-paper border border-hairline text-ink text-right focus:outline-none focus:border-accent disabled:opacity-50"
                />
                <span>sec</span>
              </label>
              <button
                type="button"
                role="switch"
                aria-checked={draft.streamStallEnabled}
                data-testid="toggle-stream-stall"
                onClick={() => setDraft((prev) => ({ ...prev, streamStallEnabled: !prev.streamStallEnabled }))}
                className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ${
                  draft.streamStallEnabled ? 'bg-accent' : 'bg-recessed border border-hairline'
                }`}
              >
                <span
                  className={`block w-4.5 h-4.5 rounded-full bg-paper shadow transition-transform ${
                    draft.streamStallEnabled ? 'translate-x-5.5' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>
          </div>

          <div className="p-4 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-0.5">
              <div className="text-[13px] font-medium text-ink">Structured JSON repair retries</div>
              <p className="text-[12px] text-ink-muted">
                Maximum bounded LLM repair prompts when JSON output still fails Zod schema validation after deterministic syntax repair.
              </p>
            </div>
            <div className="inline-flex items-center gap-1 p-0.5 rounded-lg border border-hairline bg-paper font-mono tabular-nums text-[12px]">
              {[0, 1, 2].map((count) => {
                const active = draft.structuredRepairMaxAttempts === count;
                return (
                  <button
                    key={count}
                    type="button"
                    onClick={() => setDraft((prev) => ({ ...prev, structuredRepairMaxAttempts: count }))}
                    className={`px-2.5 py-1 rounded-md transition-colors ${
                      active ? 'bg-accent text-paper font-medium' : 'text-ink-muted hover:text-ink'
                    }`}
                  >
                    {count}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Ordered Fallback Chain Editor */}
        <div className="space-y-3">
          <div className="text-[11px] font-mono uppercase tracking-[0.06em] text-ink-muted">
            Ordered Fallback Models
          </div>

          {draft.providerFallbackChain.length === 0 ? (
            <div className="rounded-xl border border-dashed border-hairline-strong bg-desk/35 px-4 py-3 text-[12.5px] text-ink-muted">
              No explicit chain set — Council will use its automatic healthy-provider order. Add models below (e.g., secondary cloud model → <span className="font-mono text-ink">ollama:llama3</span>).
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono text-ink-muted pb-1">
                <span className="px-2 py-0.5 rounded bg-recessed border border-hairline text-ink">Primary model</span>
                {draft.providerFallbackChain.map((id) => (
                  <span key={`flow-${id}`} className="inline-flex items-center gap-1.5">
                    <ArrowRight className="w-3 h-3 text-ink-faint" aria-hidden="true" />
                    <span className="px-2 py-0.5 rounded bg-paper border border-hairline text-ink">{id}</span>
                  </span>
                ))}
              </div>

              {draft.providerFallbackChain.map((modelId, idx) => (
                <div
                  key={`${modelId}-${idx}`}
                  data-fallback-item={modelId}
                  className="flex items-center justify-between gap-2 rounded-xl border border-hairline bg-paper px-3 py-2"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="font-mono tabular-nums text-[11px] text-ink-faint w-5">
                      {idx + 1}.
                    </span>
                    <span className="font-mono text-[12.5px] text-ink truncate">{modelId}</span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => moveFallbackModel(idx, -1)}
                      disabled={idx === 0}
                      aria-label={`Move ${modelId} up`}
                      className="h-7 w-7 rounded-lg inline-flex items-center justify-center border border-hairline bg-desk text-ink-muted hover:text-ink disabled:opacity-40"
                    >
                      <ArrowUp className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => moveFallbackModel(idx, 1)}
                      disabled={idx === draft.providerFallbackChain.length - 1}
                      aria-label={`Move ${modelId} down`}
                      className="h-7 w-7 rounded-lg inline-flex items-center justify-center border border-hairline bg-desk text-ink-muted hover:text-ink disabled:opacity-40"
                    >
                      <ArrowDown className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeFallbackModel(idx)}
                      aria-label={`Remove ${modelId} from fallback chain`}
                      className="h-7 w-7 rounded-lg inline-flex items-center justify-center border border-hairline bg-desk text-ink-muted hover:text-signal-error hover:bg-error-tint"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
            <div className="flex items-center gap-2">
              <ModelPicker
                ariaLabel="Choose model to add to fallback chain"
                value={selectedModelToAdd}
                models={availableModelIds}
                defaultOption={{
                  value: '',
                  label: 'Select discovered model…',
                  description: 'Pick a model to append to the fallback chain',
                }}
                onChange={setSelectedModelToAdd}
                size="md"
                direction="down"
                fullWidth
                className="flex-1 min-w-0"
              />
              <button
                type="button"
                onClick={() => addFallbackModel(selectedModelToAdd)}
                disabled={!selectedModelToAdd}
                className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-9 px-3 rounded-lg text-[12px] inline-flex items-center gap-1 shrink-0 disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Add</span>
              </button>
            </div>

            <div className="flex items-center gap-2">
              <input
                type="text"
                value={customModelId}
                onChange={(e) => setCustomModelId(e.target.value)}
                placeholder="e.g. ollama:llama3.2"
                aria-label="Custom fallback model ID"
                data-testid="custom-fallback-model-input"
                className="flex-1 h-9 px-3 rounded-lg bg-desk border border-hairline font-mono text-[12.5px] text-ink focus:outline-none focus:border-accent min-w-0"
              />
              <button
                type="button"
                onClick={() => addFallbackModel(customModelId)}
                disabled={!customModelId.trim()}
                data-testid="add-custom-fallback-btn"
                className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-9 px-3 rounded-lg text-[12px] inline-flex items-center gap-1 shrink-0 disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Add ID</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
});
