import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  Check,
  Coins,
  Loader2,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { DatabaseExportIcon } from '../icons';
import type {
  ModelCatalogEntry,
  RoutingPresetId,
  RoutingSettings,
  RoutingTaskKind,
  UnifiedCacheTelemetry,
} from '../../council/types';
import { councilClient } from '../../council/client';
import { COUNCIL_MOTION } from '../../design/motion';
import { ModelPicker } from '../ui/ModelPicker';

export interface CostRoutingPanelProps {
  models: ModelCatalogEntry[];
  councilId?: string;
}

const DEFAULT_SETTINGS: RoutingSettings = {
  enabled: true,
  preset: 'balanced',
  taskOverrides: {},
  downgradeThresholdPct: 0.8,
  cacheLlmEnabled: true,
  cachePolicy: 'deterministic',
};

const PRESET_CARDS: ReadonlyArray<{
  id: RoutingPresetId;
  label: string;
  tagline: string;
  description: string;
}> = [
  {
    id: 'fast',
    label: 'Fast',
    tagline: 'Lowest cost & latency',
    description: 'Uses budget, mini, or free/local models across every pipeline stage.',
  },
  {
    id: 'balanced',
    label: 'Balanced',
    tagline: 'Cheap scouts, strong synthesis',
    description:
      'Budget models for scouting, extraction & compaction; strong models for authoring, audit & synthesis; keeps your chosen model for chat.',
  },
  {
    id: 'max_rigor',
    label: 'Max rigor',
    tagline: 'Flagship verification',
    description: 'Strongest reasoning models across authoring, critique, audit & synthesis.',
  },
];

const TASK_ROWS: ReadonlyArray<{
  task: RoutingTaskKind;
  label: string;
  hint: string;
}> = [
  { task: 'scouting', label: 'Scouting', hint: 'Search planning & parallel track reads' },
  { task: 'extraction', label: 'Extraction', hint: 'Evidence matrix & structured JSON extraction' },
  { task: 'compaction', label: 'Compaction', hint: 'Context summarization & monitor loops' },
  { task: 'authoring', label: 'Authoring', hint: 'Section drafts & report edits' },
  { task: 'synthesis', label: 'Synthesis', hint: 'Full monograph integration & framing' },
  { task: 'audit', label: 'Audit', hint: 'Adversarial claim verification & NLI checks' },
  { task: 'chat', label: 'Chat', hint: 'Left-pane Q&A replies' },
];

const CACHE_POLICIES: ReadonlyArray<{
  id: RoutingSettings['cachePolicy'];
  label: string;
  hint: string;
}> = [
  { id: 'off', label: 'Off', hint: 'Always call upstream provider' },
  { id: 'deterministic', label: 'Deterministic', hint: 'Cache JSON, verification & temp ≤ 0.2' },
  { id: 'auto', label: 'Auto', hint: 'Cache all calls unless temp > 0.2' },
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

export const CostRoutingPanel = memo(function CostRoutingPanel({
  models,
  councilId,
}: CostRoutingPanelProps) {
  const [settings, setSettings] = useState<RoutingSettings>(DEFAULT_SETTINGS);
  const [cacheStats, setCacheStats] = useState<UnifiedCacheTelemetry | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [clearingCache, setClearingCache] = useState(false);
  const [refreshingStats, setRefreshingStats] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const loadAllReqIdRef = useRef(0);

  const loadAll = useCallback(async () => {
    const reqId = ++loadAllReqIdRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const [routingRes, statsRes] = await Promise.all([
        councilClient.getRoutingSettings(),
        councilClient.getCacheStats(councilId),
      ]);
      if (loadAllReqIdRef.current !== reqId) return;
      setSettings(routingRes.settings);
      setCacheStats({
        llmHits: statsRes.llmHits ?? 0,
        llmMisses: statsRes.llmMisses ?? 0,
        llmCoalesced: statsRes.llmCoalesced ?? 0,
        llmSavedUsd: statsRes.llmSavedUsd ?? statsRes.savings?.aggregate?.estimatedSavedUsd ?? 0,
        embeddingHits: statsRes.embeddingHits ?? 0,
        embeddingMisses: statsRes.embeddingMisses ?? 0,
        diskBytes: statsRes.diskBytes ?? statsRes.totals?.diskBytes ?? 0,
        entryCount: statsRes.entryCount ?? statsRes.totals?.entries ?? 0,
        diskEntryCount: statsRes.diskEntryCount ?? statsRes.totals?.diskEntries ?? 0,
        cacheLlmEnabled: statsRes.cacheLlmEnabled ?? routingRes.settings.cacheLlmEnabled,
        cachePolicy: statsRes.cachePolicy ?? routingRes.settings.cachePolicy,
      });
    } catch (err) {
      if (loadAllReqIdRef.current !== reqId) return;
      setLoadError(
        err instanceof Error ? err.message : 'Unable to load routing settings and cache stats.',
      );
    } finally {
      if (loadAllReqIdRef.current === reqId) {
        setLoading(false);
      }
    }
  }, [councilId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const uniqueModels = useMemo(() => {
    const seen = new Set<string>();
    const out: ModelCatalogEntry[] = [];
    for (const m of models) {
      if (!seen.has(m.id)) {
        seen.add(m.id);
        out.push(m);
      }
    }
    return out;
  }, [models]);

  const handleSave = async (nextPatch?: Partial<Omit<RoutingSettings, 'taskOverrides'>> & {
    taskOverrides?: Record<string, string | null | undefined>;
  }) => {
    setSaving(true);
    setBanner(null);
    try {
      const payload = nextPatch ?? {
        enabled: settings.enabled,
        preset: settings.preset,
        taskOverrides: settings.taskOverrides,
        downgradeThresholdPct: settings.downgradeThresholdPct,
        cacheLlmEnabled: settings.cacheLlmEnabled,
        cachePolicy: settings.cachePolicy,
      };
      const res = await councilClient.updateRoutingSettings(payload);
      setSettings(res.settings);
      setBanner({ kind: 'ok', text: 'Saved cost & quality routing settings.' });
    } catch (err) {
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Unable to save routing settings.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleRefreshCacheStats = async () => {
    setRefreshingStats(true);
    try {
      const statsRes = await councilClient.getCacheStats(councilId);
      setCacheStats({
        llmHits: statsRes.llmHits ?? 0,
        llmMisses: statsRes.llmMisses ?? 0,
        llmCoalesced: statsRes.llmCoalesced ?? 0,
        llmSavedUsd: statsRes.llmSavedUsd ?? statsRes.savings?.aggregate?.estimatedSavedUsd ?? 0,
        embeddingHits: statsRes.embeddingHits ?? 0,
        embeddingMisses: statsRes.embeddingMisses ?? 0,
        diskBytes: statsRes.diskBytes ?? statsRes.totals?.diskBytes ?? 0,
        entryCount: statsRes.entryCount ?? statsRes.totals?.entries ?? 0,
        diskEntryCount: statsRes.diskEntryCount ?? statsRes.totals?.diskEntries ?? 0,
        cacheLlmEnabled: statsRes.cacheLlmEnabled ?? settings.cacheLlmEnabled,
        cachePolicy: statsRes.cachePolicy ?? settings.cachePolicy,
      });
    } catch (err) {
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Unable to refresh cache statistics.',
      });
    } finally {
      setRefreshingStats(false);
    }
  };

  const handleClearCache = async () => {
    setClearingCache(true);
    setBanner(null);
    try {
      const res = await councilClient.clearCache();
      await handleRefreshCacheStats();
      setBanner({
        kind: 'ok',
        text: `Cleared ${res.cleared.length} cache namespace${res.cleared.length === 1 ? '' : 's'}.`,
      });
    } catch (err) {
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to clear cache.',
      });
    } finally {
      setClearingCache(false);
    }
  };

  if (loading) {
    return (
      <section
        data-testid="cost-routing-loading"
        className="paper-sheet rounded-2xl p-6 space-y-4"
        aria-busy="true"
        aria-label="Loading cost and quality routing settings"
      >
        <div className="h-5 w-56 rounded bg-recessed border border-hairline" />
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="h-24 rounded-xl bg-desk border border-hairline" />
          <div className="h-24 rounded-xl bg-desk border border-hairline" />
          <div className="h-24 rounded-xl bg-desk border border-hairline" />
        </div>
        <div className="h-28 rounded-xl bg-desk border border-hairline" />
      </section>
    );
  }

  if (loadError) {
    return (
      <section
        data-testid="cost-routing-error"
        role="alert"
        className="rounded-2xl border border-error-border bg-error-tint p-6 space-y-3"
      >
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-signal-error shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1">
            <h3 className="text-[14px] font-semibold text-ink">Unable to load routing settings</h3>
            <p className="text-[12.5px] text-ink-secondary">{loadError}</p>
            <p className="font-mono text-[11px] text-ink-muted">
              Code: ROUTING_LOAD_FAILED · Check that the local Council server is reachable.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-8.5 px-3.5 rounded-lg text-[12px] font-medium inline-flex items-center gap-1.5"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Retry</span>
        </button>
      </section>
    );
  }

  const thresholdPctLabel = Math.round(settings.downgradeThresholdPct * 100);
  const totalLlmLookups = (cacheStats?.llmHits ?? 0) + (cacheStats?.llmMisses ?? 0);
  const llmHitRatePct =
    totalLlmLookups > 0
      ? Math.round((((cacheStats?.llmHits ?? 0) + (cacheStats?.llmCoalesced ?? 0)) / totalLlmLookups) * 100)
      : 0;

  return (
    <section className="space-y-5" data-testid="cost-routing-panel">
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
              className="text-[11px] font-mono text-ink-muted hover:text-ink"
            >
              Dismiss
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Routing Presets */}
      <div className="paper-sheet rounded-2xl p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Coins className="w-4 h-4 text-accent" aria-hidden="true" />
              <h2 className="font-editorial text-[19px] font-medium text-ink tracking-[-0.018em]">
                Cost &amp; Quality Routing
              </h2>
            </div>
            <p className="text-[12.5px] text-ink-muted">
              Balance API spend against verification rigor by routing each pipeline stage to the right model tier.
            </p>
          </div>
          <label className="inline-flex items-center gap-2 text-[12.5px] font-medium text-ink cursor-pointer select-none">
            <input
              type="checkbox"
              checked={settings.enabled}
              data-testid="routing-enabled-toggle"
              onChange={(e) => {
                const enabled = e.target.checked;
                setSettings((prev) => ({ ...prev, enabled }));
                void handleSave({ enabled });
              }}
              className="w-4 h-4 accent-[var(--c-accent)]"
            />
            <span>Auto-route tasks</span>
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3" role="radiogroup" aria-label="Routing preset">
          {PRESET_CARDS.map((card) => {
            const active = settings.preset === card.id;
            return (
              <motion.button
                key={card.id}
                type="button"
                role="radio"
                aria-checked={active}
                whileTap={COUNCIL_MOTION.tactileTap}
                data-testid={`routing-preset-${card.id}`}
                onClick={() => {
                  setSettings((prev) => ({ ...prev, preset: card.id }));
                  void handleSave({ preset: card.id });
                }}
                className={`rounded-xl border p-4 text-left transition-colors flex flex-col gap-1.5 ${
                  active
                    ? 'border-accent bg-accent-tint/50 text-ink'
                    : 'border-hairline bg-desk/50 text-ink-secondary hover:border-hairline-strong'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[14px] font-semibold text-ink">{card.label}</span>
                  {active && (
                    <span className="inline-flex items-center gap-1 font-mono text-[10.5px] text-accent">
                      <Check className="w-3 h-3" aria-hidden="true" />
                      Active
                    </span>
                  )}
                </div>
                <span className="font-mono text-[11px] text-ink-muted">{card.tagline}</span>
                <p className="text-[12px] text-ink-secondary leading-snug mt-0.5">{card.description}</p>
              </motion.button>
            );
          })}
        </div>
      </div>

      {/* Per-Task Model Overrides & Burn-Down Threshold */}
      <div className="paper-sheet rounded-2xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="w-4 h-4 text-accent" aria-hidden="true" />
            <h3 className="text-[14px] font-semibold text-ink">Per-Task Model Overrides</h3>
          </div>
          <span className="font-mono text-[11px] text-ink-muted">
            {uniqueModels.length} model{uniqueModels.length === 1 ? '' : 's'} in catalog
          </span>
        </div>

        {uniqueModels.length === 0 ? (
          <div
            data-testid="cost-routing-empty-models"
            className="rounded-xl border border-hairline bg-desk p-5 text-center space-y-1.5"
          >
            <div className="text-[13px] font-medium text-ink">No models configured yet</div>
            <p className="text-[12px] text-ink-muted">
              Add an API key or connect local Ollama / LM Studio in API Vault to select per-task overrides.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-hairline">
            {TASK_ROWS.map((row) => {
              const selected = settings.taskOverrides[row.task] ?? '';
              return (
                <div
                  key={row.task}
                  className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-ink">{row.label}</div>
                    <div className="text-[11.5px] text-ink-muted">{row.hint}</div>
                  </div>
                  <ModelPicker
                    testId={`routing-override-${row.task}`}
                    ariaLabel={`${row.label} model override`}
                    value={selected}
                    models={uniqueModels}
                    defaultOption={{
                      value: '',
                      label: `Auto (${settings.preset})`,
                      description: 'Use active routing preset default',
                    }}
                    onChange={(val) => {
                      setSettings((prev) => {
                        const nextOverrides = { ...prev.taskOverrides };
                        if (!val) delete nextOverrides[row.task];
                        else nextOverrides[row.task] = val;
                        return { ...prev, taskOverrides: nextOverrides };
                      });
                    }}
                    size="sm"
                    align="right"
                    direction="down"
                    fullWidth
                    className="sm:w-72"
                  />
                </div>
              );
            })}
          </div>
        )}

        <div className="pt-4 border-t border-hairline space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <div>
              <label htmlFor="downgrade-threshold-range" className="text-[13px] font-medium text-ink">
                Soft burn-down warning threshold
              </label>
              <p className="text-[11.5px] text-ink-muted">
                Prompt to downgrade to Fast, raise cap, or stop before hitting 100% of your hard cap.
              </p>
            </div>
            <span
              data-testid="routing-threshold-label"
              className="font-mono tabular-nums text-[13px] font-semibold text-ink px-2 py-0.5 rounded-md bg-desk border border-hairline"
            >
              {thresholdPctLabel}%
            </span>
          </div>
          <input
            id="downgrade-threshold-range"
            type="range"
            min={50}
            max={99}
            step={1}
            value={thresholdPctLabel}
            data-testid="routing-threshold-slider"
            onChange={(e) => {
              const pct = Number(e.target.value);
              setSettings((prev) => ({
                ...prev,
                downgradeThresholdPct: Math.round(pct) / 100,
              }));
            }}
            className="w-full accent-[var(--c-accent)]"
          />
        </div>

        <div className="flex items-center justify-end gap-2 pt-2">
          <motion.button
            type="button"
            whileTap={COUNCIL_MOTION.tactileTap}
            disabled={saving}
            data-testid="routing-save-btn"
            onClick={() => void handleSave()}
            className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-9 px-4 rounded-lg text-[12.5px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            {saving && <Loader2 className="w-3.5 h-3.5 council-spinner-step" aria-hidden="true" />}
            <span>{saving ? 'Saving…' : 'Save routing rules'}</span>
          </motion.button>
        </div>
      </div>

      {/* Content-Hashed LLM & Embedding Cache */}
      <div className="paper-sheet rounded-2xl p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <DatabaseExportIcon className="w-4 h-4 text-accent" aria-hidden="true" />
              <h3 className="text-[14px] font-semibold text-ink">Content-Hashed Response &amp; Embedding Cache</h3>
            </div>
            <p className="text-[12px] text-ink-muted">
              SHA-256 content-addressed cache for deterministic LLM calls (temp &le; 0.2, including multi-turn messages) and document embeddings.
            </p>
          </div>
          <label className="inline-flex items-center gap-2 text-[12.5px] font-medium text-ink cursor-pointer select-none">
            <input
              type="checkbox"
              checked={settings.cacheLlmEnabled}
              data-testid="cache-llm-enabled-toggle"
              onChange={(e) => {
                const cacheLlmEnabled = e.target.checked;
                setSettings((prev) => ({ ...prev, cacheLlmEnabled }));
                void handleSave({ cacheLlmEnabled });
              }}
              className="w-4 h-4 accent-[var(--c-accent)]"
            />
            <span>Enable LLM cache</span>
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          {CACHE_POLICIES.map((pol) => {
            const active = settings.cachePolicy === pol.id;
            return (
              <button
                key={pol.id}
                type="button"
                data-testid={`cache-policy-${pol.id}`}
                onClick={() => {
                  setSettings((prev) => ({ ...prev, cachePolicy: pol.id }));
                  void handleSave({ cachePolicy: pol.id });
                }}
                className={`rounded-xl border px-3 py-2.5 text-left transition-colors ${
                  active
                    ? 'border-accent bg-accent-tint/40 text-ink'
                    : 'border-hairline bg-desk/50 text-ink-secondary hover:border-hairline-strong'
                }`}
              >
                <div className="text-[12.5px] font-semibold">{pol.label}</div>
                <div className="text-[11px] text-ink-muted mt-0.5">{pol.hint}</div>
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
          <div className="rounded-xl border border-hairline bg-desk px-3.5 py-2.5">
            <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-muted">
              LLM Hits / Misses
            </div>
            <div className="mt-1 font-mono tabular-nums text-[16px] font-semibold text-ink">
              {cacheStats?.llmHits ?? 0}{' '}
              <span className="text-[12px] font-normal text-ink-muted">
                / {cacheStats?.llmMisses ?? 0} ({llmHitRatePct}%)
              </span>
            </div>
          </div>
          <div className="rounded-xl border border-hairline bg-desk px-3.5 py-2.5">
            <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-muted">
              Estimated Saved
            </div>
            <div className="mt-1 font-mono tabular-nums text-[16px] font-semibold text-signal-done">
              ${(cacheStats?.llmSavedUsd ?? 0).toFixed(4)}
            </div>
          </div>
          <div className="rounded-xl border border-hairline bg-desk px-3.5 py-2.5">
            <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-muted">
              Embedding Hits
            </div>
            <div className="mt-1 font-mono tabular-nums text-[16px] font-semibold text-ink">
              {cacheStats?.embeddingHits ?? 0}{' '}
              <span className="text-[12px] font-normal text-ink-muted">
                / {cacheStats?.embeddingMisses ?? 0}
              </span>
            </div>
          </div>
          <div className="rounded-xl border border-hairline bg-desk px-3.5 py-2.5">
            <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-muted">
              Entries / Disk
            </div>
            <div className="mt-1 font-mono tabular-nums text-[16px] font-semibold text-ink">
              {cacheStats?.entryCount ?? 0}{' '}
              <span className="text-[12px] font-normal text-ink-muted">
                · {formatBytes(cacheStats?.diskBytes ?? 0)}
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={refreshingStats}
            onClick={() => void handleRefreshCacheStats()}
            className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-8.5 px-3 rounded-lg text-[12px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${refreshingStats ? 'council-spinner-step' : ''}`}
              aria-hidden="true"
            />
            <span>Refresh stats</span>
          </button>
          <motion.button
            type="button"
            whileTap={COUNCIL_MOTION.tactileTap}
            disabled={clearingCache}
            data-testid="clear-cache-btn"
            onClick={() => void handleClearCache()}
            className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent h-8.5 px-3 rounded-lg text-[12px] font-medium inline-flex items-center gap-1.5 text-signal-error disabled:opacity-50"
          >
            {clearingCache ? (
              <Loader2 className="w-3.5 h-3.5 council-spinner-step" aria-hidden="true" />
            ) : (
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span>Clear Cache</span>
          </motion.button>
        </div>
      </div>
    </section>
  );
});
