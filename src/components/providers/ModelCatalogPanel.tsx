import { memo, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Search } from 'lucide-react';
import type {
  LlmProviderId,
  ModelCatalogEntry,
  ModelCatalogMeta,
  ReasoningOverrideMode,
} from '../../council/types';
import { councilClient } from '../../council/client';
import { COUNCIL_MOTION } from '../../design/motion';
import { CustomSelect } from '../CustomSelect';
import {
  formatContextWindow,
  formatReasoningSummary,
  LLM_PROVIDER_LABELS,
  MODEL_PROVIDER_FILTERS,
  REASONING_OVERRIDE_OPTIONS,
  REASONING_SOURCE_LABEL,
  stripProviderPrefix,
  type ProviderFilter,
} from './types';

export interface ModelCatalogPanelProps {
  models: ModelCatalogEntry[];
  maxVisible: number;
  visibleModelIds: string[];
  visibleModelSet: Set<string>;
  modelsDevBadge: string;
  onUpdateVisibleModels: (visibleModelIds: string[]) => Promise<void>;
  onModelsUpdated?: (models: ModelCatalogEntry[], meta: ModelCatalogMeta) => void;
}

export const ModelCatalogPanel = memo(function ModelCatalogPanel({
  models,
  maxVisible,
  visibleModelIds,
  visibleModelSet,
  modelsDevBadge,
  onUpdateVisibleModels,
  onModelsUpdated,
}: ModelCatalogPanelProps) {
  const [modelQuery, setModelQuery] = useState('');
  const [providerFilter, setProviderFilter] = useState<ProviderFilter>('all');
  const [freeOnly, setFreeOnly] = useState(false);
  const [reasoningOnly, setReasoningOnly] = useState(false);
  const [chatVisibleOnly, setChatVisibleOnly] = useState(false);
  const [modelPrefsSaving, setModelPrefsSaving] = useState(false);
  const [modelPrefsError, setModelPrefsError] = useState<string | null>(null);
  const [overrideBusyModelId, setOverrideBusyModelId] = useState<string | null>(null);

  const filteredModels = useMemo(() => {
    const q = modelQuery.trim().toLowerCase();
    return models.filter((m) => {
      const prov: LlmProviderId = m.provider ?? 'gemini';
      if (providerFilter !== 'all' && prov !== providerFilter) return false;
      if (freeOnly && !m.isFree) return false;
      if (reasoningOnly && (!m.reasoningSupport?.supported || m.reasoningSupport.mode === 'none')) {
        return false;
      }
      if (chatVisibleOnly && !visibleModelSet.has(m.id)) return false;
      if (q) {
        const hay = `${m.shortLabel} ${m.label} ${m.id} ${prov} ${m.description ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [models, providerFilter, freeOnly, reasoningOnly, chatVisibleOnly, visibleModelSet, modelQuery]);

  const handleToggleVisibleModel = async (modelId: string) => {
    setModelPrefsError(null);
    const currentlyVisible = visibleModelSet.has(modelId);
    let next: string[];
    if (currentlyVisible) {
      if (visibleModelIds.length <= 1) {
        setModelPrefsError('Keep at least 1 model visible in the Chat selector.');
        return;
      }
      next = visibleModelIds.filter((id) => id !== modelId);
    } else {
      if (visibleModelIds.length >= maxVisible) {
        setModelPrefsError(
          `Maximum ${maxVisible} models can appear in Chat. Uncheck another model first.`,
        );
        return;
      }
      next = [...visibleModelIds, modelId];
    }

    setModelPrefsSaving(true);
    try {
      await onUpdateVisibleModels(next);
    } catch (err) {
      setModelPrefsError(err instanceof Error ? err.message : 'Unable to save visible models.');
    } finally {
      setModelPrefsSaving(false);
    }
  };

  const handleReasoningOverrideChange = async (
    modelId: string,
    mode: ReasoningOverrideMode,
  ) => {
    setModelPrefsError(null);
    setOverrideBusyModelId(modelId);
    try {
      const res = await councilClient.updateModelReasoningOverride({
        modelId,
        mode,
        ...(mode === 'effort' ? { levels: ['low', 'medium', 'high'] } : {}),
      });
      onModelsUpdated?.(res.models, res.catalogMeta);
    } catch (err) {
      setModelPrefsError(
        err instanceof Error ? err.message : 'Unable to update reasoning override.',
      );
    } finally {
      setOverrideBusyModelId(null);
    }
  };

  return (
    <section
      aria-labelledby="models-heading"
      className="paper-sheet rounded-2xl overflow-hidden"
    >
      <div className="px-5 py-4 border-b border-hairline space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 id="models-heading" className="text-[14.5px] font-semibold text-ink">
              Model Registry &amp; Reasoning Support
            </h2>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 mt-0.5 text-[11.5px] font-mono tabular-nums text-ink-muted">
              <span className="text-ink font-medium">
                {visibleModelIds.length} / {maxVisible} shown in Chat
              </span>
              <span aria-hidden="true">·</span>
              <span>{filteredModels.length} matching models</span>
              <span aria-hidden="true">·</span>
              <span>{modelsDevBadge}</span>
              {(modelPrefsSaving || overrideBusyModelId) && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-accent">Saving…</span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search
                className="w-3.5 h-3.5 text-ink-faint absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="text"
                data-search-input="true"
                value={modelQuery}
                onChange={(e) => setModelQuery(e.target.value)}
                placeholder="Filter models or IDs…"
                aria-label="Filter models"
                className="w-56 bg-desk focus:bg-paper border border-hairline focus:border-accent rounded-lg pl-8 pr-3 py-1.5 text-[12.5px] text-ink placeholder:text-ink-faint focus:outline-none transition-colors"
              />
            </div>

            <div
              role="group"
              aria-label="Filter by provider"
              className="inline-flex flex-wrap items-center p-0.5 rounded-lg bg-desk border border-hairline"
            >
              {MODEL_PROVIDER_FILTERS.map((opt) => {
                const active = providerFilter === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setProviderFilter(opt.id)}
                    className={`relative px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-colors ${
                      active ? 'text-ink' : 'text-ink-muted hover:text-ink'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="model-provider-filter"
                        transition={COUNCIL_MOTION.springSnappy}
                        className="absolute inset-0 rounded-md bg-elevated border border-hairline-strong shadow-xs"
                        aria-hidden="true"
                      />
                    )}
                    <span className="relative z-10">{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {[
              {
                label: 'Free only',
                active: freeOnly,
                toggle: () => setFreeOnly((v) => !v),
              },
              {
                label: 'Reasoning only',
                active: reasoningOnly,
                toggle: () => setReasoningOnly((v) => !v),
              },
              {
                label: 'Chat visible',
                active: chatVisibleOnly,
                toggle: () => setChatVisibleOnly((v) => !v),
              },
            ].map((chip) => (
              <button
                key={chip.label}
                type="button"
                aria-pressed={chip.active}
                onClick={chip.toggle}
                className={`px-2.5 py-1 rounded-lg border text-[11.5px] font-medium transition-colors ${
                  chip.active
                    ? 'bg-ink text-paper border-ink'
                    : 'bg-desk text-ink-secondary border-hairline hover:border-hairline-strong hover:text-ink'
                }`}
              >
                {chip.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <AnimatePresence initial={false}>
        {modelPrefsError && (
          <motion.div
            role="alert"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={COUNCIL_MOTION.springSnappy}
            className="overflow-hidden"
          >
            <div className="px-5 py-2.5 border-b border-error-border bg-error-tint text-[12px] text-signal-error">
              {modelPrefsError}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-[12.5px]">
          <thead>
            <tr className="border-b border-hairline bg-desk text-[11px] font-mono uppercase tracking-[0.04em] text-ink-muted">
              <th className="py-2.5 pl-5 pr-3 font-medium whitespace-nowrap">Chat</th>
              <th className="py-2.5 px-3 font-medium">Model</th>
              <th className="py-2.5 px-3 font-medium whitespace-nowrap">Provider</th>
              <th className="py-2.5 px-3 font-medium whitespace-nowrap">Reasoning Support</th>
              <th className="py-2.5 pl-3 pr-5 font-medium whitespace-nowrap">Override</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
            {filteredModels.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-10 text-center text-[13px] text-ink-muted">
                  No models match the active filters.
                </td>
              </tr>
            ) : (
              filteredModels.map((m) => {
                const isVisible = visibleModelSet.has(m.id);
                const atLimit = !isVisible && visibleModelIds.length >= maxVisible;
                const prov: LlmProviderId = m.provider ?? 'gemini';
                const reasoningInfo = formatReasoningSummary(m);
                const ctxLabel = formatContextWindow(m.inputTokenLimit);
                const currentOverride: ReasoningOverrideMode =
                  m.reasoningOverride?.mode ?? 'auto';
                const provenance = m.reasoningSupport?.source ?? 'unknown';

                return (
                  <tr
                    key={m.id}
                    className={`transition-colors ${
                      isVisible
                        ? 'bg-paper hover:bg-desk/70'
                        : 'bg-desk/40 hover:bg-recessed/50'
                    }`}
                  >
                    <td className="py-3 pl-5 pr-3 whitespace-nowrap">
                      <label className="inline-flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={isVisible}
                          disabled={modelPrefsSaving || atLimit}
                          onChange={() => void handleToggleVisibleModel(m.id)}
                          aria-label={`Show ${m.shortLabel} in chat model dropdown`}
                          title={
                            atLimit
                              ? `Maximum ${maxVisible} models shown in Chat — uncheck another first`
                              : isVisible
                                ? 'Visible in Chat dropdown'
                                : 'Hidden from Chat dropdown'
                          }
                          className="rounded border-hairline-strong accent-ink disabled:opacity-40"
                        />
                        <span
                          className={`font-mono text-[11px] ${
                            isVisible ? 'text-ink font-medium' : 'text-ink-faint'
                          }`}
                        >
                          {isVisible ? 'Shown' : 'Hidden'}
                        </span>
                      </label>
                    </td>

                    <td className="py-3 px-3 min-w-[200px]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-ink">{m.shortLabel}</span>
                        {m.isFree && (
                          <span className="px-1.5 py-0.5 rounded border border-done-border bg-done-tint font-mono text-[10px] font-medium text-signal-done">
                            Free
                          </span>
                        )}
                        {ctxLabel && (
                          <span className="font-mono tabular-nums text-[10.5px] text-ink-faint">
                            {ctxLabel}
                          </span>
                        )}
                      </div>
                      <div className="font-mono text-[11px] text-ink-muted truncate max-w-[280px]">
                        {stripProviderPrefix(m.id)}
                      </div>
                    </td>

                    <td className="py-3 px-3 font-mono text-[11.5px] whitespace-nowrap">
                      <span
                        className={
                          prov === 'gemini' ? 'text-ink-secondary' : 'text-accent font-medium'
                        }
                      >
                        {LLM_PROVIDER_LABELS[prov]}
                      </span>
                    </td>

                    <td className="py-3 px-3 whitespace-nowrap">
                      <div className={`font-mono text-[11.5px] ${reasoningInfo.toneClass}`}>
                        {reasoningInfo.label}
                      </div>
                      <div className="font-mono text-[10px] text-ink-faint mt-0.5">
                        source: {REASONING_SOURCE_LABEL[provenance]}
                      </div>
                    </td>

                    <td className="py-3 pl-3 pr-5 whitespace-nowrap">
                      <CustomSelect
                        ariaLabel={`Reasoning override for ${m.shortLabel}`}
                        value={currentOverride}
                        options={REASONING_OVERRIDE_OPTIONS}
                        size="sm"
                        align="right"
                        minMenuWidth="w-56"
                        disabled={overrideBusyModelId === m.id}
                        onChange={(mode) => void handleReasoningOverrideChange(m.id, mode)}
                      />
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
});
