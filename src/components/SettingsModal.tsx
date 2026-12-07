import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { DollarSign, Loader2, SlidersHorizontal, X } from 'lucide-react';
import type {
  CouncilSession,
  LlmProviderStatus,
  ModelCatalogEntry,
  ModelCatalogMeta,
  ProviderKeySummary,
  ProviderRoutingPolicy,
  ResearchProviderStatus,
} from '../council/types';
import type { ProvidersSnapshotResponse } from '../council/client';
import { COUNCIL_MOTION } from '../design/motion';

const ProvidersView = lazy(() =>
  import('./ProvidersView').then((m) => ({ default: m.ProvidersView })),
);

export interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  session: CouncilSession | null;
  providers: ResearchProviderStatus[];
  llmProviders: LlmProviderStatus[];
  apiKeys: ProviderKeySummary[];
  models: ModelCatalogEntry[];
  catalogMeta: ModelCatalogMeta | null;
  catalogRefreshing: boolean;
  onRefreshCatalog: (force?: boolean) => Promise<void>;
  onSnapshotUpdated: (snapshot: ProvidersSnapshotResponse) => void;
  onModelsUpdated: (models: ModelCatalogEntry[], meta: ModelCatalogMeta) => void;
  onUpdateVisibleModels: (visibleModelIds: string[]) => Promise<void>;
  onUpdatePolicy: (policy: ProviderRoutingPolicy) => Promise<void>;
  budgetUsd: number | null;
  currentCostUsd?: number;
  onSetBudget: (budgetUsd: number | null) => Promise<void> | void;
}

export function SettingsModal({
  open,
  onClose,
  session,
  providers,
  llmProviders,
  apiKeys,
  models,
  catalogMeta,
  catalogRefreshing,
  onRefreshCatalog,
  onSnapshotUpdated,
  onModelsUpdated,
  onUpdateVisibleModels,
  onUpdatePolicy,
  budgetUsd,
  currentCostUsd = 0,
  onSetBudget,
}: SettingsModalProps) {
  const [budgetDraft, setBudgetDraft] = useState(budgetUsd != null ? String(budgetUsd) : '');
  const [savingBudget, setSavingBudget] = useState(false);

  useEffect(() => {
    setBudgetDraft(budgetUsd != null ? String(budgetUsd) : '');
  }, [budgetUsd, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const handleSaveBudget = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = budgetDraft.trim();
    const parsed = trimmed === '' ? null : Number(trimmed);
    if (parsed !== null && (!Number.isFinite(parsed) || parsed < 0)) return;
    setSavingBudget(true);
    try {
      await onSetBudget(parsed);
    } finally {
      setSavingBudget(false);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="settings-modal-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: COUNCIL_MOTION.durations.exit }}
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--c-backdrop)] backdrop-blur-[2px] p-3 sm:p-6"
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby="settings-modal-title"
            initial={{ opacity: 0, scale: 0.97, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: 8 }}
            transition={COUNCIL_MOTION.springSnappy}
            className="w-full max-w-6xl h-[90vh] popover-surface rounded-2xl overflow-hidden flex flex-col bg-desk border border-hairline shadow-2xl"
          >
            {/* Header */}
            <div className="shrink-0 px-6 py-4 bg-paper border-b border-hairline flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-desk border border-hairline flex items-center justify-center text-ink">
                  <SlidersHorizontal className="w-4 h-4" aria-hidden="true" />
                </div>
                <div>
                  <h2
                    id="settings-modal-title"
                    className="font-editorial text-[18px] font-semibold text-ink leading-tight"
                  >
                    Settings · Providers, Keys &amp; Models
                  </h2>
                  <p className="text-[11.5px] text-ink-muted">
                    OpenAI, Anthropic, Gemini, OpenRouter, Ollama local discovery, LM Studio &amp; Custom OpenAI-compatible endpoints
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-3">
                {session && (
                  <form
                    onSubmit={handleSaveBudget}
                    className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-desk border border-hairline"
                  >
                    <DollarSign className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                    <span className="text-[11px] font-mono text-ink-muted">
                      Session Cap (${currentCostUsd.toFixed(2)} spent)
                    </span>
                    <input
                      type="number"
                      step="0.25"
                      min="0"
                      value={budgetDraft}
                      onChange={(e) => setBudgetDraft(e.target.value)}
                      placeholder="∞"
                      aria-label="Session budget cap in USD"
                      className="w-16 px-2 py-0.5 rounded-md bg-paper border border-hairline text-[12px] font-mono tabular-nums text-ink focus:outline-none focus:border-ink"
                    />
                    <button
                      type="submit"
                      disabled={savingBudget}
                      className="btn-subtle px-2 py-0.5 rounded-md text-[11px] font-medium disabled:opacity-50"
                    >
                      {savingBudget ? '…' : 'Save'}
                    </button>
                  </form>
                )}

                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close settings"
                  className="p-2 rounded-lg text-ink-muted hover:text-ink hover:bg-recessed transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Body */}
            <div className="flex-1 min-h-0 overflow-y-auto bg-desk">
              <Suspense
                fallback={
                  <div className="flex items-center justify-center h-64 gap-2 text-ink-muted font-mono text-xs">
                    <Loader2 className="w-4 h-4 animate-spin text-accent" />
                    Loading provider settings…
                  </div>
                }
              >
                {session ? (
                  <ProvidersView
                    session={session}
                    providers={providers}
                    llmProviders={llmProviders}
                    apiKeys={apiKeys}
                    models={models}
                    catalogMeta={catalogMeta}
                    catalogRefreshing={catalogRefreshing}
                    onRefreshCatalog={onRefreshCatalog}
                    onSnapshotUpdated={onSnapshotUpdated}
                    onModelsUpdated={onModelsUpdated}
                    onUpdateVisibleModels={onUpdateVisibleModels}
                    onUpdatePolicy={onUpdatePolicy}
                  />
                ) : (
                  <div className="p-10 text-center text-[13px] text-ink-muted">
                    Select or create a workspace to configure session routing policies.
                  </div>
                )}
              </Suspense>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export default SettingsModal;
