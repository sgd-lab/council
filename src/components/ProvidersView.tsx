import { memo, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import type { LlmProviderId, LlmProviderStatus } from '../council/types';
import { COUNCIL_MOTION } from '../design/motion';
import { AnimatedCounter } from './AnimatedCounter';
import { CostRoutingPanel } from './providers/CostRoutingPanel';
import { KeyVaultPanel } from './providers/KeyVaultPanel';
import { ModelCatalogPanel } from './providers/ModelCatalogPanel';
import { ProviderHealthPanel } from './providers/ProviderHealthPanel';
import { RateLimitsPanel } from './providers/RateLimitsPanel';
import { SearchMeshPanel } from './providers/SearchMeshPanel';
import {
  formatModelsDevBadge,
  formatSyncTime,
  SUB_TABS,
  type ProvidersViewProps,
  type SourcesSubTab,
} from './providers/types';
import { useProvidersVault } from './providers/useProvidersVault';

export const ProvidersView = memo(function ProvidersView({
  session,
  providers,
  llmProviders = [],
  apiKeys = [],
  models,
  catalogMeta,
  catalogRefreshing,
  onRefreshCatalog,
  onSnapshotUpdated,
  onModelsUpdated,
  onUpdateVisibleModels,
  onUpdatePolicy,
}: ProvidersViewProps) {
  const [activeSubTab, setActiveSubTab] = useState<SourcesSubTab>('vault');

  const vault = useProvidersVault({
    onRefreshCatalog,
    onSnapshotUpdated,
  });

  useEffect(() => {
    void onRefreshCatalog(true);
  }, [onRefreshCatalog]);

  const policy = session.providerPolicy;
  const maxVisible = catalogMeta?.maxVisibleModels ?? 6;
  const visibleModelIds = useMemo(() => {
    const flagged = models.filter((m) => m.visibleInChat).map((m) => m.id);
    return flagged.length > 0 ? flagged : models.slice(0, maxVisible).map((m) => m.id);
  }, [models, maxVisible]);

  const visibleModelSet = useMemo(() => new Set(visibleModelIds), [visibleModelIds]);

  const configuredSearchCount = useMemo(
    () => providers.reduce((count, p) => count + (p.configured ? 1 : 0), 0),
    [providers],
  );
  const configuredLlmCount = useMemo(
    () => llmProviders.reduce((count, p) => count + (p.configured ? 1 : 0), 0),
    [llmProviders],
  );
  const freeModelsCount = useMemo(
    () => models.reduce((count, m) => count + (m.isFree ? 1 : 0), 0),
    [models],
  );

  const llmKeySummaries = useMemo(
    () => apiKeys.filter((k) => k.category === 'llm'),
    [apiKeys],
  );
  const searchKeySummaries = useMemo(
    () => apiKeys.filter((k) => k.category === 'search'),
    [apiKeys],
  );
  const llmProviderById = useMemo(() => {
    const map = new Map<LlmProviderId, LlmProviderStatus>();
    for (const lp of llmProviders) map.set(lp.id, lp);
    return map;
  }, [llmProviders]);

  const modelsDevBadge = formatModelsDevBadge(catalogMeta);

  return (
    <div className="max-w-5xl mx-auto px-5 sm:px-8 py-7 space-y-6" data-testid="providers-view">
      <section className="paper-sheet rounded-2xl p-6 sm:p-7 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5 max-w-2xl">
            <div className="inline-flex items-center gap-2 text-[11px] font-mono uppercase tracking-[0.07em] text-ink-muted">
              <ShieldCheck className="w-3.5 h-3.5 text-signal-done" aria-hidden="true" />
              <span>Local Server Vault · Live Reasoning Registry</span>
            </div>
            <h1 className="font-editorial text-[26px] sm:text-[28px] font-medium tracking-[-0.025em] text-ink leading-tight">
              Sources &amp; Model Catalog
            </h1>
            <p className="text-[13px] text-ink-secondary leading-relaxed">
              Manage API keys for <strong className="text-ink font-semibold">SubQ.AI</strong>,{' '}
              <strong className="text-ink font-semibold">Coarena.ai</strong>,{' '}
              <strong className="text-ink font-semibold">CrowLLM</strong>, and{' '}
              <strong className="text-ink font-semibold">Gemini</strong> alongside retrieval
              engines, backend-verified reasoning capabilities, and live parallel rate limits.
            </p>
          </div>

          <motion.button
            type="button"
            whileTap={COUNCIL_MOTION.tactileTap}
            disabled={catalogRefreshing}
            onClick={() => void onRefreshCatalog(true)}
            aria-label="Sync live model catalog"
            data-testid="sync-live-catalog-btn"
            className="btn-subtle inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-[12.5px] font-medium shrink-0 disabled:opacity-50"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 text-ink-muted ${catalogRefreshing ? 'animate-spin text-accent' : ''}`}
              aria-hidden="true"
            />
            <span>{catalogRefreshing ? 'Syncing…' : 'Sync Live Catalog'}</span>
          </motion.button>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-4 border-t border-hairline">
          <div className="rounded-xl border border-hairline bg-desk px-3.5 py-2.5">
            <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-muted">
              LLM Providers
            </div>
            <div className="mt-1 flex items-baseline gap-1 font-mono text-[18px] font-semibold text-ink tabular-nums">
              <AnimatedCounter value={configuredLlmCount} />
              <span className="text-[12px] font-normal text-ink-muted">
                / {llmProviders.length || 4} ready
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-hairline bg-desk px-3.5 py-2.5">
            <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-muted">
              Discovered Models
            </div>
            <div className="mt-1 flex items-baseline gap-1.5 font-mono text-[18px] font-semibold text-ink tabular-nums">
              <AnimatedCounter value={models.length} />
              <span className="text-[11.5px] font-normal text-ink-muted">
                ({freeModelsCount} free)
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-hairline bg-desk px-3.5 py-2.5">
            <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-muted">
              Search Engines
            </div>
            <div className="mt-1 flex items-baseline gap-1 font-mono text-[18px] font-semibold text-ink tabular-nums">
              <AnimatedCounter value={configuredSearchCount} />
              <span className="text-[12px] font-normal text-ink-muted">
                / {providers.length} active
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-hairline bg-desk px-3.5 py-2.5">
            <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-muted">
              Reasoning Metadata
            </div>
            <div className="mt-1.5 text-[12px] font-mono font-medium text-ink truncate">
              {modelsDevBadge}
            </div>
            <div className="text-[10.5px] font-mono tabular-nums text-ink-faint mt-0.5 truncate">
              Synced {formatSyncTime(catalogMeta?.lastRefreshedAt)}
            </div>
          </div>
        </div>

        <div
          role="tablist"
          aria-label="Sources workspace sections"
          className="flex items-center gap-1 p-1 rounded-xl bg-desk border border-hairline overflow-x-auto"
        >
          {SUB_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeSubTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`sources-subtab-${tab.id}`}
                onClick={() => setActiveSubTab(tab.id)}
                className={`relative inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12.5px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                  active ? 'text-ink' : 'text-ink-muted hover:text-ink'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="sources-subtab-pill"
                    transition={COUNCIL_MOTION.springSnappy}
                    className="absolute inset-0 rounded-lg bg-elevated border border-hairline-strong shadow-xs"
                    aria-hidden="true"
                  />
                )}
                <Icon className="w-3.5 h-3.5 relative z-10" aria-hidden="true" />
                <span className="relative z-10">{tab.label}</span>
              </button>
            );
          })}
        </div>
      </section>

      <AnimatePresence mode="wait">
        <motion.div
          key={activeSubTab}
          initial={COUNCIL_MOTION.panelTransition.initial}
          animate={COUNCIL_MOTION.panelTransition.animate}
          exit={COUNCIL_MOTION.panelTransition.exit}
          transition={COUNCIL_MOTION.panelTransition.transition}
          className="space-y-6"
        >
          {activeSubTab === 'vault' && (
            <KeyVaultPanel
              llmKeySummaries={llmKeySummaries}
              searchKeySummaries={searchKeySummaries}
              configuredLlmCount={configuredLlmCount}
              llmProviderById={llmProviderById}
              expandedKeyId={vault.expandedKeyId}
              keyDrafts={vault.keyDrafts}
              baseUrlDrafts={vault.baseUrlDrafts}
              keyVisible={vault.keyVisible}
              keyBusyId={vault.keyBusyId}
              keyTestingId={vault.keyTestingId}
              keyTestResults={vault.keyTestResults}
              ollamaDiscovery={vault.ollamaDiscovery}
              vaultBanner={vault.vaultBanner}
              onDismissBanner={vault.dismissVaultBanner}
              onToggleExpand={vault.toggleExpandedKey}
              onDraftChange={vault.setKeyDraft}
              onBaseUrlChange={vault.setBaseUrlDraft}
              onToggleSecretVisible={vault.toggleKeyVisible}
              onTestKey={(id, entry) => void vault.handleTestKey(id, entry)}
              onSaveKey={(id, entry) => void vault.handleSaveKey(id, entry)}
              onDeleteKey={(id, name) => void vault.handleDeleteKey(id, name)}
              onDiscoverOllama={(url) => void vault.handleDiscoverOllama(url)}
            />
          )}

          {activeSubTab === 'models' && (
            <ModelCatalogPanel
              models={models}
              maxVisible={maxVisible}
              visibleModelIds={visibleModelIds}
              visibleModelSet={visibleModelSet}
              modelsDevBadge={modelsDevBadge}
              onUpdateVisibleModels={onUpdateVisibleModels}
              onModelsUpdated={onModelsUpdated}
            />
          )}

          {activeSubTab === 'limits' && (
            <RateLimitsPanel
              llmProviders={llmProviders}
              onSnapshotUpdated={onSnapshotUpdated}
            />
          )}

          {activeSubTab === 'routing' && (
            <CostRoutingPanel models={models} councilId={session.id} />
          )}

          {activeSubTab === 'health' && (
            <ProviderHealthPanel
              models={models}
              onRefreshCatalog={() => onRefreshCatalog(false)}
            />
          )}

          {activeSubTab === 'search' && (
            <SearchMeshPanel
              providers={providers}
              policy={policy}
              configuredSearchCount={configuredSearchCount}
              onUpdatePolicy={onUpdatePolicy}
            />
          )}
        </motion.div>
      </AnimatePresence>
    </div>
  );
});
