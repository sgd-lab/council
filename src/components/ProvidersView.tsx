import { memo, useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { SealCheckIcon } from './icons';
import type { LlmProviderId, LlmProviderStatus } from '../council/types';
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
  LLM_PROVIDER_LABELS,
  SUB_TABS,
  type ProvidersViewProps,
  type SourcesSubTab,
} from './providers/types';
import { useProvidersVault } from './providers/useProvidersVault';
import { Button, Spinner } from './ui';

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
  const totalLlmProviderCount = llmProviders.length || Object.keys(LLM_PROVIDER_LABELS).length;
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
    <div className="space-y-5" data-testid="providers-view">
      {/* Compact hairline status bar + unified metrics strip (zero boxy KPI bloat) */}
      <section className="space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center gap-2 text-[11.5px] text-muted-foreground">
            <SealCheckIcon className="w-3.5 h-3.5 text-signal-done shrink-0" aria-hidden="true" />
            <span>
              Local server vault · {totalLlmProviderCount} providers · {modelsDevBadge}
            </span>
          </div>

          <Button
            variant="outline"
            size="xs"
            disabled={catalogRefreshing}
            onClick={() => void onRefreshCatalog(true)}
            aria-label="Sync live model catalog"
            data-testid="sync-live-catalog-btn"
          >
            {catalogRefreshing ? (
              <Spinner size="xs" />
            ) : (
              <RefreshCw className="w-3 h-3 text-muted-foreground" aria-hidden="true" />
            )}
            <span>{catalogRefreshing ? 'Syncing…' : 'Sync Catalog'}</span>
          </Button>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-border rounded-xl border border-border bg-surface">
          <div className="px-3.5 py-2.5">
            <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-muted-foreground">
              LLM Providers
            </div>
            <div className="mt-0.5 flex items-baseline gap-1 font-mono text-[15px] font-semibold text-foreground tabular-nums">
              <AnimatedCounter value={configuredLlmCount} />
              <span className="text-[11.5px] font-normal text-muted-foreground">
                / {totalLlmProviderCount} ready
              </span>
            </div>
          </div>

          <div className="px-3.5 py-2.5">
            <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-muted-foreground">
              Models
            </div>
            <div className="mt-0.5 flex items-baseline gap-1.5 font-mono text-[15px] font-semibold text-foreground tabular-nums">
              <AnimatedCounter value={models.length} />
              <span className="text-[11.5px] font-normal text-muted-foreground">
                ({freeModelsCount} free)
              </span>
            </div>
          </div>

          <div className="px-3.5 py-2.5">
            <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-muted-foreground">
              Search Engines
            </div>
            <div className="mt-0.5 flex items-baseline gap-1 font-mono text-[15px] font-semibold text-foreground tabular-nums">
              <AnimatedCounter value={configuredSearchCount} />
              <span className="text-[11.5px] font-normal text-muted-foreground">
                / {providers.length} active
              </span>
            </div>
          </div>

          <div className="px-3.5 py-2.5">
            <div className="text-[10.5px] font-mono uppercase tracking-[0.06em] text-muted-foreground">
              Last Sync
            </div>
            <div className="mt-0.5 text-[12.5px] font-mono font-medium text-foreground tabular-nums truncate">
              {formatSyncTime(catalogMeta?.lastRefreshedAt)}
            </div>
          </div>
        </div>

        {/* Clean underline sub-tab bar — fits cleanly without horizontal scrollbar cutoff */}
        <div
          role="tablist"
          aria-label="Provider settings sections"
          className="flex flex-wrap items-center gap-1 border-b border-border"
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
                className={`relative inline-flex items-center gap-1.5 px-3 py-2 text-[12.5px] font-medium transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${
                  active
                    ? 'text-foreground'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Icon
                  className={`w-3.5 h-3.5 ${active ? 'text-accent' : 'opacity-70'}`}
                  aria-hidden="true"
                />
                <span>{tab.label}</span>
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute left-2 right-2 bottom-0 h-[2px] rounded-full bg-accent"
                  />
                )}
              </button>
            );
          })}
        </div>
      </section>

      <div className="space-y-5">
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
          <CostRoutingPanel
            models={models}
            councilId={session?.id}
          />
        )}

        {activeSubTab === 'health' && (
          <ProviderHealthPanel
            models={models}
            onRefreshCatalog={() => onRefreshCatalog(false)}
          />
        )}

        {activeSubTab === 'search' && (
          session?.providerPolicy ? (
            <SearchMeshPanel
              providers={providers}
              policy={session.providerPolicy}
              configuredSearchCount={configuredSearchCount}
              onUpdatePolicy={onUpdatePolicy}
            />
          ) : (
            <section className="rounded-xl border border-border bg-surface overflow-hidden">
              <div className="px-4 py-3 border-b border-border flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-[13px] font-semibold text-foreground">Live Search Mesh Status</h2>
                <span className="text-[11.5px] text-muted-foreground">
                  Open a session to customize per-session routing
                </span>
              </div>
              <div className="divide-y divide-border">
                {providers.map((p) => {
                  const ready = p.configured || p.builtIn;
                  return (
                    <div
                      key={p.id}
                      className="px-4 py-2.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-medium text-foreground truncate">{p.name}</div>
                        <div className="text-[11px] text-muted-foreground truncate">{p.specialty}</div>
                      </div>
                      <span
                        className={`inline-flex items-center gap-1.5 text-[11.5px] font-mono shrink-0 ${
                          ready ? 'text-signal-done' : 'text-muted-foreground'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`size-1.5 rounded-full ${ready ? 'bg-signal-done' : 'bg-border-strong'}`}
                        />
                        {ready ? 'Ready' : 'Off'}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>
          )
        )}
      </div>
    </div>
  );
});
