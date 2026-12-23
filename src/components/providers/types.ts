import type React from 'react';
import { Search } from 'lucide-react';
import {
  HeartbeatIcon,
  ModelStackIcon,
  ReceiptLedgerIcon,
  SecretMaskBarIcon,
  SpeedometerIcon,
} from '../icons';
import type {
  CouncilSession,
  LlmProviderId,
  LlmProviderStatus,
  ModelCatalogEntry,
  ModelCatalogMeta,
  ProviderKeySummary,
  ProviderRoutingPolicy,
  ReasoningOverrideMode,
  ReasoningSource,
  ResearchProviderStatus,
} from '../../council/types';
import type { ProvidersSnapshotResponse } from '../../council/client';
import { formatEffortLabel } from '../../council/reasoningSupport';
import type { SelectOption } from '../ui/option-select';

export interface ProvidersViewProps {
  session?: CouncilSession | null;
  providers: ResearchProviderStatus[];
  llmProviders?: LlmProviderStatus[];
  apiKeys?: ProviderKeySummary[];
  models: ModelCatalogEntry[];
  catalogMeta: ModelCatalogMeta | null;
  catalogRefreshing: boolean;
  onRefreshCatalog: (force?: boolean) => Promise<void>;
  onSnapshotUpdated?: (snapshot: ProvidersSnapshotResponse) => void;
  onModelsUpdated?: (models: ModelCatalogEntry[], meta: ModelCatalogMeta) => void;
  onUpdateVisibleModels: (visibleModelIds: string[]) => Promise<void>;
  onUpdatePolicy: (policy: ProviderRoutingPolicy) => Promise<void>;
}

export type SourcesSubTab = 'vault' | 'models' | 'limits' | 'routing' | 'health' | 'search';
export type ProviderFilter = 'all' | LlmProviderId;

export interface BannerMessage {
  kind: 'ok' | 'err';
  text: string;
}

export interface OllamaDiscoveredModel {
  id: string;
  name?: string;
  sizeBytes?: number;
  parameterSize?: string;
}

export interface OllamaDiscoveryState {
  loading: boolean;
  reachable?: boolean;
  models: OllamaDiscoveredModel[];
  error?: string;
}

export interface ProviderLimitDraft {
  rpmLimit: string;
  concurrencyLimit: string;
}

export const SUB_TABS: Array<{ id: SourcesSubTab; label: string; icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }> }> = [
  { id: 'vault', label: 'API Vault & Providers', icon: SecretMaskBarIcon },
  { id: 'models', label: 'Model Registry & Reasoning', icon: ModelStackIcon },
  { id: 'limits', label: 'Rate Limits & Pool', icon: SpeedometerIcon },
  { id: 'routing', label: 'Cost & Routing', icon: ReceiptLedgerIcon },
  { id: 'health', label: 'Health & Fallbacks', icon: HeartbeatIcon },
  { id: 'search', label: 'Search Mesh & Sandbox', icon: Search },
];

export const LLM_PROVIDER_LABELS: Record<LlmProviderId, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  gemini: 'Gemini',
  openrouter: 'OpenRouter',
  ollama: 'Ollama (Local)',
  lmstudio: 'LM Studio (Local)',
  custom: 'Custom Endpoint',
  subq: 'SubQ.AI',
  coarena: 'Coarena.ai',
  crowllm: 'CrowLLM',
};

export const LLM_PROVIDER_TIER_HINT: Record<LlmProviderId, string> = {
  openai: 'OpenAI API · GPT-4o, o3, o4-mini',
  anthropic: 'Anthropic Messages API · Claude 3.7 / 4',
  gemini: 'Google AI Studio · Native SDK',
  openrouter: 'OpenRouter · 300+ frontier & open models',
  ollama: 'Local Runtime · Zero-cost private models (no key required)',
  lmstudio: 'Local OpenAI-Compatible Server · Private on-device',
  custom: 'Any OpenAI-Compatible Endpoint (vLLM, Groq, DeepSeek, Azure)',
  subq: 'SubQ Credits · Savant & Snap',
  coarena: 'Free Tier + Multi-Model Mesh',
  crowllm: 'Free + Aggregator Endpoint',
};

export const MODEL_PROVIDER_FILTERS: Array<{ id: ProviderFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'openai', label: 'OpenAI' },
  { id: 'anthropic', label: 'Anthropic' },
  { id: 'gemini', label: 'Gemini' },
  { id: 'openrouter', label: 'OpenRouter' },
  { id: 'ollama', label: 'Ollama' },
  { id: 'lmstudio', label: 'LM Studio' },
  { id: 'custom', label: 'Custom' },
  { id: 'subq', label: 'SubQ' },
  { id: 'coarena', label: 'Coarena' },
  { id: 'crowllm', label: 'CrowLLM' },
];

export const REASONING_OVERRIDE_OPTIONS: Array<SelectOption<ReasoningOverrideMode>> = [
  { value: 'auto', label: 'Auto-detect', description: 'Use live API / models.dev metadata' },
  { value: 'effort', label: 'Effort', description: 'Expose effort levels (low / med / high)' },
  { value: 'toggle', label: 'Toggle', description: 'Expose On / Off thinking switch' },
  { value: 'fixed', label: 'Fixed', description: 'Always-on internal thinking badge' },
  { value: 'none', label: 'Off', description: 'Hide thinking controls for this model' },
];

export const REASONING_SOURCE_LABEL: Record<ReasoningSource, string> = {
  user_override: 'override',
  provider_api: 'provider api',
  models_dev: 'models.dev',
  snapshot: 'snapshot',
  unknown: 'unknown',
};

export function formatSyncTime(iso?: string | null): string {
  if (!iso) return 'Not synced yet';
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

export function formatContextWindow(tokens?: number): string | null {
  if (!tokens || !Number.isFinite(tokens) || tokens <= 0) return null;
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M ctx`;
  }
  if (tokens >= 1_000) {
    return `${Math.round(tokens / 1_000)}k ctx`;
  }
  return `${tokens} ctx`;
}

export function stripProviderPrefix(modelId: string): string {
  return modelId.replace(/^(subq|coarena|crowllm):/i, '');
}

export function formatReasoningSummary(model: ModelCatalogEntry): {
  label: string;
  toneClass: string;
} {
  const rs = model.reasoningSupport;
  if (!rs || !rs.supported || rs.mode === 'none') {
    return { label: 'None', toneClass: 'text-ink-faint' };
  }
  if (rs.mode === 'fixed') {
    return { label: 'Fixed', toneClass: 'text-ink-secondary' };
  }
  if (rs.mode === 'toggle') {
    return { label: 'Toggle: Off · On', toneClass: 'text-accent' };
  }
  const levels = rs.levels.length > 0 ? rs.levels.map(formatEffortLabel).join(' · ') : 'Auto';
  return { label: `Effort: ${levels}`, toneClass: 'text-ink' };
}

export function formatModelsDevBadge(catalogMeta: ModelCatalogMeta | null): string {
  if (catalogMeta?.modelsDevSource === 'live_cache') return 'models.dev · Live Cache';
  if (catalogMeta?.modelsDevSource === 'snapshot') return 'models.dev · Bundled Snapshot';
  return 'models.dev · Offline';
}
