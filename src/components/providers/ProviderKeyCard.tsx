import { memo, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUpRight,
  Check,
  CheckCircle2,
  EyeOff,
  Loader2,
  Trash2,
  XCircle,
} from 'lucide-react';
import { HeartbeatIcon, SentinelEyeIcon } from '../icons';
import type {
  ApiKeyProviderId,
  KeyTestResult,
  LlmProviderId,
  LlmProviderStatus,
  ProviderKeySummary,
} from '../../council/types';
import { COUNCIL_MOTION } from '../../design/motion';
import {
  LLM_PROVIDER_TIER_HINT,
  type OllamaDiscoveryState,
} from './types';
import {
  LocalOllamaDiscoveryButton,
  LocalOllamaDiscoveryResults,
} from './LocalOllamaDiscovery';

export interface ProviderKeyCardProps {
  entry: ProviderKeySummary;
  llmStatus?: LlmProviderStatus;
  isExpanded: boolean;
  isBusy: boolean;
  isTesting: boolean;
  isShowingSecret: boolean;
  draft: string;
  baseUrlDraft: string;
  testResult?: KeyTestResult;
  ollamaDiscovery: OllamaDiscoveryState;
  onToggleExpand: (providerId: ApiKeyProviderId) => void;
  onDraftChange: (providerId: ApiKeyProviderId, value: string) => void;
  onBaseUrlChange: (providerId: ApiKeyProviderId, value: string) => void;
  onToggleSecretVisible: (providerId: ApiKeyProviderId) => void;
  onTestKey: (providerId: ApiKeyProviderId, entry: ProviderKeySummary) => void;
  onSaveKey: (providerId: ApiKeyProviderId, entry: ProviderKeySummary) => void;
  onDeleteKey: (providerId: ApiKeyProviderId, providerName: string) => void;
  onDiscoverOllama: (baseUrl?: string) => void;
}

export const ProviderKeyCard = memo(function ProviderKeyCard({
  entry,
  llmStatus,
  isExpanded,
  isBusy,
  isTesting,
  isShowingSecret,
  draft,
  baseUrlDraft,
  testResult,
  ollamaDiscovery,
  onToggleExpand,
  onDraftChange,
  onBaseUrlChange,
  onToggleSecretVisible,
  onTestKey,
  onSaveKey,
  onDeleteKey,
  onDiscoverOllama,
}: ProviderKeyCardProps) {
  const isLlm = entry.category === 'llm';
  const [armedDelete, setArmedDelete] = useState(false);
  const armedDeleteTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isExpanded) {
      setArmedDelete(false);
      if (armedDeleteTimerRef.current !== null) {
        window.clearTimeout(armedDeleteTimerRef.current);
        armedDeleteTimerRef.current = null;
      }
    }
    return () => {
      if (armedDeleteTimerRef.current !== null) {
        window.clearTimeout(armedDeleteTimerRef.current);
        armedDeleteTimerRef.current = null;
      }
    };
  }, [isExpanded]);

  const handleDeleteClick = () => {
    if (!armedDelete) {
      setArmedDelete(true);
      if (armedDeleteTimerRef.current !== null) window.clearTimeout(armedDeleteTimerRef.current);
      armedDeleteTimerRef.current = window.setTimeout(() => {
        armedDeleteTimerRef.current = null;
        setArmedDelete(false);
      }, 3500);
      return;
    }
    if (armedDeleteTimerRef.current !== null) {
      window.clearTimeout(armedDeleteTimerRef.current);
      armedDeleteTimerRef.current = null;
    }
    setArmedDelete(false);
    onDeleteKey(entry.id, entry.name);
  };

  const sourceBadge = entry.isLocal
    ? { label: 'Local', cls: 'text-signal-done' }
    : entry.source === 'vault'
      ? { label: 'Vault', cls: 'text-signal-done' }
      : entry.source === 'env'
        ? { label: '.env', cls: 'text-accent' }
        : { label: 'Not set', cls: 'text-muted-foreground' };

  return (
    <div
      data-key-provider={entry.id}
      className="border-b border-hairline last:border-b-0 transition-colors"
    >
      <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-3 hover:bg-desk/50 transition-colors">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13.5px] font-semibold text-ink">{entry.name}</span>
            <span
              className={`inline-flex items-center font-mono text-[11px] font-medium ${sourceBadge.cls}`}
            >
              {sourceBadge.label}
            </span>
            {isLlm && llmStatus && llmStatus.modelCount > 0 && (
              <span className="font-mono tabular-nums text-[11px] text-ink-muted">
                {llmStatus.modelCount} models
                {llmStatus.freeModelCount > 0 ? ` (${llmStatus.freeModelCount} free)` : ''}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12px] text-ink-secondary">
            <span>
              {isLlm
                ? LLM_PROVIDER_TIER_HINT[entry.id as LlmProviderId] || entry.description
                : entry.description}
            </span>
            <span aria-hidden="true" className="text-ink-faint">
              ·
            </span>
            <code className="font-mono text-[11px] text-ink-muted">{entry.envVar}</code>
            {entry.maskedKey && (
              <>
                <span aria-hidden="true" className="text-ink-faint">
                  ·
                </span>
                <span className="font-mono tabular-nums text-[11px] text-ink">
                  {entry.maskedKey}
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <a
            href={entry.consoleUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium text-ink-muted hover:text-accent hover:bg-desk transition-colors"
          >
            <span>Console</span>
            <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
          </a>

          <motion.button
            type="button"
            whileTap={COUNCIL_MOTION.tactileTap}
            onClick={() => onToggleExpand(entry.id)}
            aria-expanded={isExpanded}
            data-testid={`configure-key-${entry.id}`}
            className={`px-3 py-1.5 rounded-lg text-[12px] font-medium transition-colors ${
              isExpanded ? 'border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent' : 'surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent'
            }`}
          >
            {isExpanded ? 'Close' : entry.configured ? 'Manage Key' : 'Add Key'}
          </motion.button>
        </div>
      </div>

      <AnimatePresence initial={false}>
        {isExpanded && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={COUNCIL_MOTION.springDrawer}
            className="overflow-hidden bg-desk border-t border-hairline"
          >
            <div className="px-5 py-4 space-y-3">
              {entry.supportsCustomBaseUrl && (
                <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-center">
                  <div className="flex-1">
                    <label
                      htmlFor={`baseurl-input-${entry.id}`}
                      className="block text-xs font-medium text-muted-foreground mb-1"
                    >
                      Endpoint base URL {entry.isLocal ? '(local server)' : '(optional override)'}
                    </label>
                    <input
                      id={`baseurl-input-${entry.id}`}
                      type="url"
                      spellCheck={false}
                      value={baseUrlDraft}
                      onChange={(e) => onBaseUrlChange(entry.id, e.target.value)}
                      placeholder={entry.defaultBaseUrl || 'http://localhost:11434/v1'}
                      className="w-full bg-paper border border-hairline-strong focus:border-accent rounded-xl px-3.5 py-2 font-mono text-[12px] text-ink placeholder:text-ink-faint focus:outline-none transition-colors"
                    />
                  </div>
                  {entry.id === 'ollama' && (
                    <LocalOllamaDiscoveryButton
                      loading={ollamaDiscovery.loading}
                      baseUrl={baseUrlDraft}
                      onDiscover={onDiscoverOllama}
                    />
                  )}
                </div>
              )}

              {entry.id === 'ollama' && (
                <LocalOllamaDiscoveryResults discovery={ollamaDiscovery} />
              )}

              <div className="flex flex-col sm:flex-row gap-2">
                <div className="relative flex-1">
                  <label htmlFor={`key-input-${entry.id}`} className="sr-only">
                    {entry.name} API Key
                  </label>
                  <input
                    id={`key-input-${entry.id}`}
                    type={isShowingSecret ? 'text' : 'password'}
                    autoComplete="off"
                    spellCheck={false}
                    value={draft}
                    onChange={(e) => onDraftChange(entry.id, e.target.value)}
                    placeholder={
                      entry.requiresKey === false
                        ? 'API key optional for local / custom server…'
                        : entry.configured
                          ? `Paste new ${entry.envVar} to rotate vault key…`
                          : `Paste ${entry.envVar}…`
                    }
                    className="w-full bg-paper border border-hairline-strong focus:border-accent rounded-xl pl-3.5 pr-10 py-2 font-mono text-[12.5px] text-ink placeholder:text-ink-faint focus:outline-none transition-colors"
                  />
                  <button
                    type="button"
                    onClick={() => onToggleSecretVisible(entry.id)}
                    aria-label={isShowingSecret ? 'Hide API key' : 'Show API key'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-ink-muted hover:text-ink transition-colors"
                  >
                    {isShowingSecret ? (
                      <EyeOff className="w-3.5 h-3.5" aria-hidden="true" />
                    ) : (
                      <SentinelEyeIcon className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                  </button>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <motion.button
                    type="button"
                    whileTap={COUNCIL_MOTION.tactileTap}
                    disabled={
                      isTesting ||
                      (!draft.trim() &&
                        !entry.configured &&
                        entry.requiresKey !== false &&
                        !baseUrlDraft.trim())
                    }
                    onClick={() => onTestKey(entry.id, entry)}
                    className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-[12px] font-medium disabled:opacity-45"
                  >
                    {isTesting ? (
                      <Loader2
                        className="w-3.5 h-3.5 council-spinner-step text-accent"
                        aria-hidden="true"
                      />
                    ) : (
                      <HeartbeatIcon className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                    )}
                    <span>Test Connection</span>
                  </motion.button>

                  <motion.button
                    type="button"
                    whileTap={COUNCIL_MOTION.tactileTap}
                    disabled={
                      isBusy ||
                      (!draft.trim() && !(entry.supportsCustomBaseUrl && baseUrlDraft.trim()))
                    }
                    onClick={() => onSaveKey(entry.id, entry)}
                    className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-[12px] font-medium disabled:opacity-45"
                  >
                    {isBusy ? (
                      <Loader2 className="w-3.5 h-3.5 council-spinner-step" aria-hidden="true" />
                    ) : (
                      <Check className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    <span>{entry.requiresKey === false ? 'Save Endpoint' : 'Save Key'}</span>
                  </motion.button>

                  {entry.source === 'vault' && (
                    <motion.button
                      type="button"
                      whileTap={COUNCIL_MOTION.tactileTap}
                      disabled={isBusy}
                      onClick={handleDeleteClick}
                      title={armedDelete ? 'Click again to remove vault key' : 'Remove vault key'}
                      aria-label={
                        armedDelete
                          ? `Confirm remove ${entry.name} vault key`
                          : `Remove ${entry.name} vault key`
                      }
                      className={`inline-flex items-center gap-1.5 rounded-xl border border-error-border bg-error-tint text-signal-error hover:opacity-90 transition-all disabled:opacity-45 ${
                        armedDelete ? 'px-3 py-2 text-[12px] font-semibold' : 'p-2'
                      }`}
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      {armedDelete && <span>Confirm?</span>}
                    </motion.button>
                  )}
                </div>
              </div>

              {testResult && (
                <div
                  role="status"
                  className={`rounded-xl border px-3.5 py-2.5 text-[12px] space-y-1 ${
                    testResult.ok
                      ? 'bg-done-tint border-done-border text-ink'
                      : 'bg-error-tint border-error-border text-signal-error'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      {testResult.ok ? (
                        <CheckCircle2
                          className="w-3.5 h-3.5 text-signal-done shrink-0"
                          aria-hidden="true"
                        />
                      ) : (
                        <XCircle
                          className="w-3.5 h-3.5 text-signal-error shrink-0"
                          aria-hidden="true"
                        />
                      )}
                      {testResult.message}
                    </span>
                    <span className="font-mono tabular-nums text-[11px] text-ink-muted">
                      {testResult.latencyMs}ms
                      {typeof testResult.discoveredModels === 'number'
                        ? ` · ${testResult.discoveredModels} models`
                        : ''}
                      {typeof testResult.detectedRpmLimit === 'number'
                        ? ` · ${testResult.detectedRpmLimit} RPM`
                        : ''}
                    </span>
                  </div>
                  {testResult.sampleModels && testResult.sampleModels.length > 0 && (
                    <div className="font-mono text-[11px] text-ink-secondary truncate">
                      Sample: {testResult.sampleModels.slice(0, 5).join(', ')}
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-ink-muted">
                <span>
                  Stored server-side in{' '}
                  <code className="text-ink">.council-workspaces/provider_keys.json</code>{' '}
                  (gitignored)
                </span>
                {entry.baseUrl && <span className="truncate">{entry.baseUrl}</span>}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});
