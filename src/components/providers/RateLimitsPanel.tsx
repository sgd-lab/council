import { memo, useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { SlidersHorizontal } from 'lucide-react';
import type { LlmProviderId, LlmProviderStatus } from '../../council/types';
import { councilClient, type ProvidersSnapshotResponse } from '../../council/client';
import { COUNCIL_MOTION } from '../../design/motion';
import type { BannerMessage, ProviderLimitDraft } from './types';

export interface RateLimitsPanelProps {
  llmProviders: LlmProviderStatus[];
  onSnapshotUpdated?: (snapshot: ProvidersSnapshotResponse) => void;
}

export const RateLimitsPanel = memo(function RateLimitsPanel({
  llmProviders,
  onSnapshotUpdated,
}: RateLimitsPanelProps) {
  const [limitDrafts, setLimitDrafts] = useState<Record<string, ProviderLimitDraft>>({});
  const [limitSavingId, setLimitSavingId] = useState<string | null>(null);
  const [limitBanner, setLimitBanner] = useState<BannerMessage | null>(null);

  useEffect(() => {
    setLimitDrafts((prev) => {
      const next = { ...prev };
      for (const lp of llmProviders) {
        if (!next[lp.id]) {
          next[lp.id] = {
            rpmLimit: String(lp.rpmLimit),
            concurrencyLimit: String(lp.concurrencyLimit),
          };
        }
      }
      return next;
    });
  }, [llmProviders]);

  const handleSaveProviderLimits = async (providerId: LlmProviderId, providerName: string) => {
    const draft = limitDrafts[providerId];
    if (!draft) return;
    const rpmLimit = Number(draft.rpmLimit);
    const concurrencyLimit = Number(draft.concurrencyLimit);
    if (
      !Number.isFinite(rpmLimit) ||
      rpmLimit < 1 ||
      !Number.isFinite(concurrencyLimit) ||
      concurrencyLimit < 1
    ) {
      setLimitBanner({ kind: 'err', text: 'RPM and max concurrency must be positive numbers.' });
      return;
    }
    setLimitBanner(null);
    setLimitSavingId(providerId);
    try {
      const snapshot = await councilClient.updateProviderLimits(providerId, {
        rpmLimit: Math.round(rpmLimit),
        concurrencyLimit: Math.round(concurrencyLimit),
      });
      onSnapshotUpdated?.(snapshot);
      setLimitBanner({
        kind: 'ok',
        text: `Updated ${providerName} pool caps (${Math.round(rpmLimit)} req/min · ${Math.round(concurrencyLimit)}x parallel).`,
      });
    } catch (err) {
      setLimitBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Unable to update provider limits.',
      });
    } finally {
      setLimitSavingId(null);
    }
  };

  return (
    <section className="space-y-4">
      <AnimatePresence initial={false}>
        {limitBanner && (
          <motion.div
            role="status"
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={COUNCIL_MOTION.springSnappy}
            className={`rounded-xl border px-4 py-3 text-[12.5px] flex items-center justify-between gap-3 ${
              limitBanner.kind === 'ok'
                ? 'bg-done-tint border-done-border text-ink'
                : 'bg-error-tint border-error-border text-signal-error'
            }`}
          >
            <span>{limitBanner.text}</span>
            <button
              type="button"
              onClick={() => setLimitBanner(null)}
              className="text-[11px] font-mono text-ink-muted hover:text-ink"
            >
              Dismiss
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {llmProviders.map((lp) => {
          const pct =
            lp.rpmLimit > 0 ? Math.min(100, Math.round((lp.rpmUsed / lp.rpmLimit) * 100)) : 0;
          const barColor =
            pct >= 95 ? 'bg-signal-error' : pct >= 75 ? 'bg-signal-warn' : 'bg-accent';
          const cooldownSecs = lp.cooldownUntil
            ? Math.max(0, Math.ceil((Date.parse(lp.cooldownUntil) - Date.now()) / 1000))
            : 0;
          const draft = limitDrafts[lp.id] ?? {
            rpmLimit: String(lp.rpmLimit),
            concurrencyLimit: String(lp.concurrencyLimit),
          };
          const slots = Math.min(10, Math.max(1, lp.concurrencyLimit));
          const provenanceLabel =
            lp.limitSource === 'headers'
              ? 'Live headers'
              : lp.limitSource === 'custom'
                ? 'Custom cap'
                : 'Default';

          const healthBadge =
            lp.health === 'circuit_open' || lp.circuitState === 'OPEN'
              ? {
                  label: 'Circuit Open',
                  cls: 'bg-error-tint text-signal-error border-error-border',
                }
              : cooldownSecs > 0 || lp.health === 'cooldown'
                ? {
                    label: cooldownSecs > 0 ? `Cooldown ${cooldownSecs}s` : 'Cooldown',
                    cls: 'bg-warn-tint text-signal-warn border-warn-border',
                  }
                : !lp.configured || lp.health === 'unconfigured'
                  ? {
                      label: 'Unconfigured',
                      cls: 'bg-recessed text-ink-muted border-hairline',
                    }
                  : lp.health === 'degraded'
                    ? {
                        label: 'Degraded',
                        cls: 'bg-error-tint text-signal-error border-error-border',
                      }
                    : {
                        label: 'Healthy',
                        cls: 'bg-done-tint text-signal-done border-done-border',
                      };

          return (
            <div
              key={lp.id}
              data-limit-provider={lp.id}
              className="paper-sheet rounded-2xl p-5 flex flex-col justify-between gap-4"
            >
              <div className="space-y-3.5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-[14.5px] font-semibold text-ink">{lp.name}</h3>
                      <span
                        className={`inline-flex items-center px-1.5 py-0.5 rounded border font-mono text-[10.5px] font-medium ${healthBadge.cls}`}
                      >
                        {healthBadge.label}
                      </span>
                    </div>
                    <div className="font-mono tabular-nums text-[11px] text-ink-muted mt-0.5">
                      {lp.modelCount} models · {provenanceLabel}
                      {lp.circuitState ? ` · ${lp.circuitState}` : ''}
                      {typeof lp.p50LatencyMs === 'number' ? ` · p50 ${lp.p50LatencyMs}ms` : typeof lp.lastLatencyMs === 'number' ? ` · ${lp.lastLatencyMs}ms` : ''}
                      {typeof lp.p95LatencyMs === 'number' ? ` · p95 ${lp.p95LatencyMs}ms` : ''}
                      {typeof lp.sampleCount === 'number' && lp.sampleCount > 0 && typeof lp.successRate === 'number'
                        ? ` · ${Math.round(lp.successRate * 100)}% ok`
                        : ''}
                    </div>
                  </div>
                  <SlidersHorizontal
                    className="w-4 h-4 text-ink-faint shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between font-mono tabular-nums text-[11.5px]">
                    <span className="text-ink-muted">Requests / min</span>
                    <span className="text-ink font-medium">
                      {lp.rpmUsed} / {lp.rpmLimit} RPM
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-recessed overflow-hidden border border-hairline">
                    <motion.div
                      initial={false}
                      animate={{ width: `${pct}%` }}
                      transition={COUNCIL_MOTION.springTactile}
                      className={`h-full rounded-full ${barColor}`}
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between font-mono tabular-nums text-[11.5px]">
                    <span className="text-ink-muted">Parallel slots</span>
                    <span className="text-ink font-medium">
                      {lp.inFlight} / {lp.concurrencyLimit} active
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    {Array.from({ length: slots }).map((_, idx) => {
                      const occupied = idx < lp.inFlight;
                      return (
                        <span
                          key={idx}
                          className={`h-2 flex-1 rounded-sm border transition-colors ${
                            occupied
                              ? 'bg-signal-active border-signal-active'
                              : 'bg-desk border-hairline'
                          }`}
                        />
                      );
                    })}
                  </div>
                </div>

                {lp.lastError && (
                  <div className="rounded-lg border border-error-border bg-error-tint px-3 py-1.5 font-mono text-[11px] text-signal-error truncate">
                    {lp.lastError}
                  </div>
                )}
              </div>

              <div className="pt-3.5 border-t border-hairline flex flex-wrap items-end gap-2.5">
                <label className="flex-1 min-w-[92px] space-y-1">
                  <span className="block text-[10.5px] font-mono uppercase tracking-[0.05em] text-ink-muted">
                    RPM Cap
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={2000}
                    value={draft.rpmLimit}
                    onChange={(e) =>
                      setLimitDrafts((prev) => ({
                        ...prev,
                        [lp.id]: { ...(prev[lp.id] ?? draft), rpmLimit: e.target.value },
                      }))
                    }
                    className="w-full bg-desk focus:bg-paper border border-hairline focus:border-accent rounded-lg px-2.5 py-1.5 font-mono tabular-nums text-[12.5px] text-ink focus:outline-none"
                  />
                </label>

                <label className="flex-1 min-w-[92px] space-y-1">
                  <span className="block text-[10.5px] font-mono uppercase tracking-[0.05em] text-ink-muted">
                    Max Parallel
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={64}
                    value={draft.concurrencyLimit}
                    onChange={(e) =>
                      setLimitDrafts((prev) => ({
                        ...prev,
                        [lp.id]: { ...(prev[lp.id] ?? draft), concurrencyLimit: e.target.value },
                      }))
                    }
                    className="w-full bg-desk focus:bg-paper border border-hairline focus:border-accent rounded-lg px-2.5 py-1.5 font-mono tabular-nums text-[12.5px] text-ink focus:outline-none"
                  />
                </label>

                <motion.button
                  type="button"
                  whileTap={COUNCIL_MOTION.tactileTap}
                  disabled={limitSavingId === lp.id}
                  onClick={() => void handleSaveProviderLimits(lp.id, lp.name)}
                  className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent px-3 py-1.5 rounded-lg text-[12px] font-medium h-[34px] disabled:opacity-45"
                >
                  {limitSavingId === lp.id ? 'Saving…' : 'Save Caps'}
                </motion.button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
});
