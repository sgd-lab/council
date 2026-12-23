import { memo } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import type { OllamaDiscoveryState } from './types';

interface LocalOllamaDiscoveryButtonProps {
  loading: boolean;
  baseUrl?: string;
  onDiscover: (baseUrl?: string) => void;
}

export const LocalOllamaDiscoveryButton = memo(function LocalOllamaDiscoveryButton({
  loading,
  baseUrl,
  onDiscover,
}: LocalOllamaDiscoveryButtonProps) {
  return (
    <button
      type="button"
      disabled={loading}
      onClick={() => onDiscover(baseUrl || undefined)}
      className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent sm:mt-5 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-[12px] font-medium shrink-0 disabled:opacity-50"
    >
      {loading ? (
        <Loader2 className="w-3.5 h-3.5 council-spinner-step text-accent" />
      ) : (
        <RefreshCw className="w-3.5 h-3.5 text-ink-muted" />
      )}
      <span>Discover Local Models</span>
    </button>
  );
});

interface LocalOllamaDiscoveryResultsProps {
  discovery: OllamaDiscoveryState;
}

export const LocalOllamaDiscoveryResults = memo(function LocalOllamaDiscoveryResults({
  discovery,
}: LocalOllamaDiscoveryResultsProps) {
  if (discovery.models.length === 0 && !discovery.error) {
    return null;
  }

  return (
    <div className="rounded-xl border border-hairline bg-paper p-3 space-y-2">
      {discovery.error ? (
        <p className="text-[11.5px] text-signal-error">{discovery.error}</p>
      ) : (
        <>
          <div className="text-[11px] font-mono text-ink-muted">
            Discovered {discovery.models.length} local Ollama model
            {discovery.models.length === 1 ? '' : 's'}:
          </div>
          <div className="flex flex-wrap gap-1.5">
            {discovery.models.map((m) => (
              <span
                key={m.id}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-desk border border-hairline font-mono text-[11px] text-ink"
              >
                <span>{m.name || m.id}</span>
                {m.parameterSize && (
                  <span className="text-ink-muted text-[10px]">{m.parameterSize}</span>
                )}
              </span>
            ))}
          </div>
        </>
      )}
    </div>
  );
});
