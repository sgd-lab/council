import { memo } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type {
  ApiKeyProviderId,
  KeyTestResult,
  LlmProviderId,
  LlmProviderStatus,
  ProviderKeySummary,
} from '../../council/types';
import { COUNCIL_MOTION } from '../../design/motion';
import { ProviderKeyCard } from './ProviderKeyCard';
import { LLM_PROVIDER_LABELS, type BannerMessage, type OllamaDiscoveryState } from './types';
import { Button } from '../ui';

export interface KeyVaultPanelProps {
  llmKeySummaries: ProviderKeySummary[];
  searchKeySummaries: ProviderKeySummary[];
  configuredLlmCount: number;
  llmProviderById: Map<LlmProviderId, LlmProviderStatus>;
  expandedKeyId: ApiKeyProviderId | null;
  keyDrafts: Record<string, string>;
  baseUrlDrafts: Record<string, string>;
  keyVisible: Record<string, boolean>;
  keyBusyId: string | null;
  keyTestingId: string | null;
  keyTestResults: Record<string, KeyTestResult>;
  ollamaDiscovery: OllamaDiscoveryState;
  vaultBanner: BannerMessage | null;
  onDismissBanner: () => void;
  onToggleExpand: (providerId: ApiKeyProviderId) => void;
  onDraftChange: (providerId: ApiKeyProviderId, value: string) => void;
  onBaseUrlChange: (providerId: ApiKeyProviderId, value: string) => void;
  onToggleSecretVisible: (providerId: ApiKeyProviderId) => void;
  onTestKey: (providerId: ApiKeyProviderId, entry: ProviderKeySummary) => void;
  onSaveKey: (providerId: ApiKeyProviderId, entry: ProviderKeySummary) => void;
  onDeleteKey: (providerId: ApiKeyProviderId, providerName: string) => void;
  onDiscoverOllama: (baseUrl?: string) => void;
}

export const KeyVaultPanel = memo(function KeyVaultPanel({
  llmKeySummaries,
  searchKeySummaries,
  configuredLlmCount,
  llmProviderById,
  expandedKeyId,
  keyDrafts,
  baseUrlDrafts,
  keyVisible,
  keyBusyId,
  keyTestingId,
  keyTestResults,
  ollamaDiscovery,
  vaultBanner,
  onDismissBanner,
  onToggleExpand,
  onDraftChange,
  onBaseUrlChange,
  onToggleSecretVisible,
  onTestKey,
  onSaveKey,
  onDeleteKey,
  onDiscoverOllama,
}: KeyVaultPanelProps) {
  const renderEntry = (entry: ProviderKeySummary) => {
    const isLlm = entry.category === 'llm';
    const llmStatus = isLlm ? llmProviderById.get(entry.id as LlmProviderId) : undefined;
    const baseUrlDraft =
      baseUrlDrafts[entry.id] ?? entry.customBaseUrl ?? entry.defaultBaseUrl ?? '';

    return (
      <ProviderKeyCard
        key={entry.id}
        entry={entry}
        llmStatus={llmStatus}
        isExpanded={expandedKeyId === entry.id}
        isBusy={keyBusyId === entry.id}
        isTesting={keyTestingId === entry.id}
        isShowingSecret={Boolean(keyVisible[entry.id])}
        draft={keyDrafts[entry.id] ?? ''}
        baseUrlDraft={baseUrlDraft}
        testResult={keyTestResults[entry.id]}
        ollamaDiscovery={ollamaDiscovery}
        onToggleExpand={onToggleExpand}
        onDraftChange={onDraftChange}
        onBaseUrlChange={onBaseUrlChange}
        onToggleSecretVisible={onToggleSecretVisible}
        onTestKey={onTestKey}
        onSaveKey={onSaveKey}
        onDeleteKey={onDeleteKey}
        onDiscoverOllama={onDiscoverOllama}
      />
    );
  };

  return (
    <>
      <AnimatePresence initial={false}>
        {vaultBanner && (
          <motion.div
            role="status"
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={COUNCIL_MOTION.springSnappy}
            className={`rounded-xl border px-4 py-3 text-[12.5px] flex items-center justify-between gap-3 ${
              vaultBanner.kind === 'ok'
                ? 'bg-done-tint border-done-border text-ink'
                : 'bg-error-tint border-error-border text-signal-error'
            }`}
          >
            <span>{vaultBanner.text}</span>
            <Button variant="ghost" size="micro" onClick={onDismissBanner}>
              Dismiss
            </Button>
          </motion.div>
        )}
      </AnimatePresence>

      <section className="rounded-xl border border-border bg-surface-raised/50 overflow-hidden">
        <div className="px-4 py-3.5 border-b border-border flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="text-[13.5px] font-semibold text-foreground">LLM Inference Providers</h2>
            <p className="text-[12px] text-muted-foreground mt-0.5">
              Keys saved here activate immediately without restarting the server and override{' '}
              <code className="font-mono text-[11px] text-foreground">.env</code>.
            </p>
          </div>
          <span className="font-mono tabular-nums text-[11px] text-muted-foreground">
            {configuredLlmCount} of {llmKeySummaries.length || Object.keys(LLM_PROVIDER_LABELS).length} configured
          </span>
        </div>
        <div>{llmKeySummaries.map(renderEntry)}</div>
      </section>

      <section className="rounded-xl border border-border bg-surface-raised/50 overflow-hidden">
        <div className="px-4 py-3.5 border-b border-border flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="text-[13.5px] font-semibold text-foreground">
              Search &amp; Web Extraction Keys
            </h2>
            <p className="text-[12px] text-muted-foreground mt-0.5">
              Optional high-throughput web search and scraping keys (OpenAlex, arXiv, PubMed,
              Crossref, and Context.dev require no key).
            </p>
          </div>
          <span className="font-mono tabular-nums text-[11px] text-muted-foreground">
            {searchKeySummaries.filter((k) => k.configured).length} of {searchKeySummaries.length}{' '}
            configured
          </span>
        </div>
        <div>{searchKeySummaries.map(renderEntry)}</div>
      </section>
    </>
  );
});
