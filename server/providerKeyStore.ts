import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFile, ensureRootDir } from './workspaceStore';

export type LlmProviderId = 'gemini' | 'subq' | 'coarena' | 'crowllm';

export type SearchKeyProviderId =
  | 'tavily'
  | 'perplexity'
  | 'xai'
  | 'tinyfish'
  | 'brave'
  | 'exa'
  | 'firecrawl';

export type ApiKeyProviderId = LlmProviderId | SearchKeyProviderId;

export type ApiKeySource = 'vault' | 'env' | 'none';

export interface ProviderKeyDefinition {
  id: ApiKeyProviderId;
  name: string;
  category: 'llm' | 'search';
  envVar: string;
  baseUrl?: string;
  consoleUrl: string;
  defaultRpm: number;
  defaultConcurrency: number;
  description: string;
}

export interface ProviderLimits {
  rpmLimit: number;
  concurrencyLimit: number;
}

export interface ProviderKeySummary {
  id: ApiKeyProviderId;
  name: string;
  category: 'llm' | 'search';
  envVar: string;
  baseUrl?: string;
  consoleUrl: string;
  description: string;
  configured: boolean;
  source: ApiKeySource;
  maskedKey: string | null;
  rpmLimit: number;
  concurrencyLimit: number;
  defaultRpm: number;
  defaultConcurrency: number;
  hasLimitOverride: boolean;
  updatedAt?: string;
}

interface StoredProviderRecord {
  apiKey?: string;
  rpmLimit?: number;
  concurrencyLimit?: number;
  updatedAt?: string;
}

interface StoredVaultFile {
  version: number;
  providers: Partial<Record<ApiKeyProviderId, StoredProviderRecord>>;
}

const DEFAULT_VAULT_PATH = path.resolve(
  process.cwd(),
  '.council-workspaces',
  'provider_keys.json',
);

let vaultPathOverride: string | null = null;

const PLACEHOLDER_KEYS = new Set(['MY_GEMINI_API_KEY', 'YOUR_API_KEY', 'REPLACE_ME']);

export const PROVIDER_KEY_DEFINITIONS: Record<ApiKeyProviderId, ProviderKeyDefinition> = {
  gemini: {
    id: 'gemini',
    name: 'Gemini (Google AI)',
    category: 'llm',
    envVar: 'GEMINI_API_KEY',
    consoleUrl: 'https://aistudio.google.com/apikey',
    defaultRpm: 15,
    defaultConcurrency: 4,
    description: 'Native Gemini 4 / 3 / 2.5 models & Google Search grounding',
  },
  subq: {
    id: 'subq',
    name: 'SubQ.AI',
    category: 'llm',
    envVar: 'SUBQ_API_KEY',
    baseUrl: 'https://api.subq.ai/v1',
    consoleUrl: 'https://console.subq.ai/',
    defaultRpm: 30,
    defaultConcurrency: 4,
    description: 'SubQ Savant reasoning & SubQ Snap fast OpenAI-compatible models',
  },
  coarena: {
    id: 'coarena',
    name: 'Coarena.ai',
    category: 'llm',
    envVar: 'COARENA_API_KEY',
    baseUrl: 'https://coarena.ai/api/v1',
    consoleUrl: 'https://coarena.ai/account/api/keys',
    defaultRpm: 20,
    defaultConcurrency: 3,
    description: 'Coarena.ai multi-model OpenAI-compatible router',
  },
  crowllm: {
    id: 'crowllm',
    name: 'CrowLLM',
    category: 'llm',
    envVar: 'CROWLLM_API_KEY',
    baseUrl: 'https://crowllm.com/v1',
    consoleUrl: 'https://crowllm.com/models',
    defaultRpm: 20,
    defaultConcurrency: 3,
    description: 'CrowLLM OpenAI-compatible model catalog',
  },
  tavily: {
    id: 'tavily',
    name: 'Tavily Research API',
    category: 'search',
    envVar: 'TAVILY_API_KEY',
    baseUrl: 'https://api.tavily.com',
    consoleUrl: 'https://app.tavily.com/home',
    defaultRpm: 30,
    defaultConcurrency: 4,
    description: 'Agent-optimized web search and direct URL extraction',
  },
  perplexity: {
    id: 'perplexity',
    name: 'Perplexity Search & Sonar',
    category: 'search',
    envVar: 'PERPLEXITY_API_KEY',
    baseUrl: 'https://api.perplexity.ai',
    consoleUrl: 'https://www.perplexity.ai/settings/api',
    defaultRpm: 20,
    defaultConcurrency: 3,
    description: 'Ranked web retrieval and Sonar synthesis with citations',
  },
  xai: {
    id: 'xai',
    name: 'xAI Live Search',
    category: 'search',
    envVar: 'XAI_API_KEY',
    baseUrl: 'https://api.x.ai/v1',
    consoleUrl: 'https://console.x.ai/',
    defaultRpm: 20,
    defaultConcurrency: 3,
    description: 'Real-time web and breaking developments search via xAI',
  },
  tinyfish: {
    id: 'tinyfish',
    name: 'TinyFish Web Agent',
    category: 'search',
    envVar: 'TINYFISH_API_KEY',
    baseUrl: 'https://api.search.tinyfish.ai',
    consoleUrl: 'https://tinyfish.ai/',
    defaultRpm: 15,
    defaultConcurrency: 2,
    description: 'Autonomous web research and browser-rendered extraction',
  },
  brave: {
    id: 'brave',
    name: 'Brave Search API',
    category: 'search',
    envVar: 'BRAVE_SEARCH_API_KEY',
    baseUrl: 'https://api.search.brave.com/res/v1',
    consoleUrl: 'https://api.search.brave.com/app/keys',
    defaultRpm: 30,
    defaultConcurrency: 4,
    description: 'Independent 40B+ page web index with LLM context snippets',
  },
  exa: {
    id: 'exa',
    name: 'Exa Neural Search',
    category: 'search',
    envVar: 'EXA_API_KEY',
    baseUrl: 'https://api.exa.ai',
    consoleUrl: 'https://dashboard.exa.ai/api-keys',
    defaultRpm: 30,
    defaultConcurrency: 4,
    description: 'Embedding-based semantic and intent search for papers and reports',
  },
  firecrawl: {
    id: 'firecrawl',
    name: 'Firecrawl Web Data',
    category: 'search',
    envVar: 'FIRECRAWL_API_KEY',
    baseUrl: 'https://api.firecrawl.dev/v1',
    consoleUrl: 'https://www.firecrawl.dev/app/api-keys',
    defaultRpm: 20,
    defaultConcurrency: 3,
    description: 'Search-to-Markdown scraping for dynamic web pages',
  },
};

export const LLM_PROVIDER_IDS: readonly LlmProviderId[] = [
  'gemini',
  'subq',
  'coarena',
  'crowllm',
];

export const ALL_API_KEY_PROVIDER_IDS: readonly ApiKeyProviderId[] = Object.keys(
  PROVIDER_KEY_DEFINITIONS,
) as ApiKeyProviderId[];

export function isApiKeyProviderId(value: string): value is ApiKeyProviderId {
  return Object.prototype.hasOwnProperty.call(PROVIDER_KEY_DEFINITIONS, value);
}

export function isLlmProviderId(value: string): value is LlmProviderId {
  return (LLM_PROVIDER_IDS as readonly string[]).includes(value);
}

export function getProviderKeyDefinition(id: ApiKeyProviderId): ProviderKeyDefinition {
  return PROVIDER_KEY_DEFINITIONS[id];
}

export function setProviderKeyStorePathForTests(customPath: string | null): void {
  vaultPathOverride = customPath;
}

function getVaultPath(): string {
  return vaultPathOverride ?? DEFAULT_VAULT_PATH;
}

function sanitizeKey(raw: string | undefined | null): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || PLACEHOLDER_KEYS.has(trimmed)) return undefined;
  return trimmed;
}

function clampPositiveInt(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const rounded = Math.round(value);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

function loadVault(): StoredVaultFile {
  const filePath = getVaultPath();
  try {
    if (!fs.existsSync(filePath)) {
      return { version: 1, providers: {} };
    }
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<StoredVaultFile>;
    if (raw && typeof raw === 'object' && raw.providers && typeof raw.providers === 'object') {
      return {
        version: typeof raw.version === 'number' ? raw.version : 1,
        providers: { ...raw.providers },
      };
    }
  } catch {
    // ignore corrupt vault file and fall back to empty vault
  }
  return { version: 1, providers: {} };
}

function saveVault(vault: StoredVaultFile): void {
  const filePath = getVaultPath();
  if (!vaultPathOverride) {
    ensureRootDir();
  }
  atomicWriteFile(filePath, JSON.stringify(vault, null, 2));
}

function getEnvKey(id: ApiKeyProviderId): string | undefined {
  const def = PROVIDER_KEY_DEFINITIONS[id];
  return sanitizeKey(process.env[def.envVar]);
}

export function getResolvedApiKey(id: ApiKeyProviderId): string | undefined {
  const vault = loadVault();
  const vaultKey = sanitizeKey(vault.providers[id]?.apiKey);
  if (vaultKey) return vaultKey;
  return getEnvKey(id);
}

export function getApiKeySource(id: ApiKeyProviderId): ApiKeySource {
  const vault = loadVault();
  if (sanitizeKey(vault.providers[id]?.apiKey)) return 'vault';
  if (getEnvKey(id)) return 'env';
  return 'none';
}

export function maskApiKey(key: string | undefined | null): string | null {
  const trimmed = typeof key === 'string' ? key.trim() : '';
  if (!trimmed) return null;
  if (trimmed.length <= 4) {
    return '••••';
  }
  if (trimmed.length <= 8) {
    return `••••${trimmed.slice(-2)}`;
  }
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

export function getProviderLimits(id: ApiKeyProviderId): ProviderLimits {
  const def = PROVIDER_KEY_DEFINITIONS[id];
  const vault = loadVault();
  const rec = vault.providers[id];
  return {
    rpmLimit: clampPositiveInt(rec?.rpmLimit, 1, 1000) ?? def.defaultRpm,
    concurrencyLimit: clampPositiveInt(rec?.concurrencyLimit, 1, 64) ?? def.defaultConcurrency,
  };
}

function buildSummary(id: ApiKeyProviderId, vault: StoredVaultFile): ProviderKeySummary {
  const def = PROVIDER_KEY_DEFINITIONS[id];
  const rec = vault.providers[id];
  const vaultKey = sanitizeKey(rec?.apiKey);
  const envKey = getEnvKey(id);
  const effectiveKey = vaultKey ?? envKey;
  const source: ApiKeySource = vaultKey ? 'vault' : envKey ? 'env' : 'none';

  const rpmOverride = clampPositiveInt(rec?.rpmLimit, 1, 1000);
  const concOverride = clampPositiveInt(rec?.concurrencyLimit, 1, 64);

  return {
    id: def.id,
    name: def.name,
    category: def.category,
    envVar: def.envVar,
    ...(def.baseUrl ? { baseUrl: def.baseUrl } : {}),
    consoleUrl: def.consoleUrl,
    description: def.description,
    configured: Boolean(effectiveKey),
    source,
    maskedKey: maskApiKey(effectiveKey),
    rpmLimit: rpmOverride ?? def.defaultRpm,
    concurrencyLimit: concOverride ?? def.defaultConcurrency,
    defaultRpm: def.defaultRpm,
    defaultConcurrency: def.defaultConcurrency,
    hasLimitOverride: rpmOverride !== undefined || concOverride !== undefined,
    ...(rec?.updatedAt ? { updatedAt: rec.updatedAt } : {}),
  };
}

export function setProviderKey(
  id: ApiKeyProviderId,
  input: { apiKey?: string; rpmLimit?: number; concurrencyLimit?: number },
): ProviderKeySummary {
  const vault = loadVault();
  const current = vault.providers[id] ?? {};
  const next: StoredProviderRecord = { ...current };

  if (input.apiKey !== undefined) {
    const cleaned = sanitizeKey(input.apiKey);
    if (cleaned) {
      next.apiKey = cleaned;
    } else {
      delete next.apiKey;
    }
  }

  if (input.rpmLimit !== undefined) {
    const clamped = clampPositiveInt(input.rpmLimit, 1, 1000);
    if (clamped !== undefined) {
      next.rpmLimit = clamped;
    }
  }

  if (input.concurrencyLimit !== undefined) {
    const clamped = clampPositiveInt(input.concurrencyLimit, 1, 64);
    if (clamped !== undefined) {
      next.concurrencyLimit = clamped;
    }
  }

  next.updatedAt = new Date().toISOString();
  vault.providers[id] = next;
  saveVault(vault);
  return buildSummary(id, vault);
}

export function deleteProviderKey(id: ApiKeyProviderId): ProviderKeySummary {
  const vault = loadVault();
  const current = vault.providers[id];
  if (current) {
    const next: StoredProviderRecord = { ...current };
    delete next.apiKey;
    if (next.rpmLimit === undefined && next.concurrencyLimit === undefined) {
      delete vault.providers[id];
    } else {
      next.updatedAt = new Date().toISOString();
      vault.providers[id] = next;
    }
    saveVault(vault);
  }
  return buildSummary(id, vault);
}

export function setProviderLimits(
  id: ApiKeyProviderId,
  limits: { rpmLimit?: number | null; concurrencyLimit?: number | null },
): ProviderKeySummary {
  const vault = loadVault();
  const current = vault.providers[id] ?? {};
  const next: StoredProviderRecord = { ...current };

  if (limits.rpmLimit === null) {
    delete next.rpmLimit;
  } else if (limits.rpmLimit !== undefined) {
    const clamped = clampPositiveInt(limits.rpmLimit, 1, 1000);
    if (clamped !== undefined) {
      next.rpmLimit = clamped;
    }
  }

  if (limits.concurrencyLimit === null) {
    delete next.concurrencyLimit;
  } else if (limits.concurrencyLimit !== undefined) {
    const clamped = clampPositiveInt(limits.concurrencyLimit, 1, 64);
    if (clamped !== undefined) {
      next.concurrencyLimit = clamped;
    }
  }

  if (!next.apiKey && next.rpmLimit === undefined && next.concurrencyLimit === undefined) {
    delete vault.providers[id];
  } else {
    next.updatedAt = new Date().toISOString();
    vault.providers[id] = next;
  }

  saveVault(vault);
  return buildSummary(id, vault);
}

export function listProviderKeySummaries(): ProviderKeySummary[] {
  const vault = loadVault();
  return ALL_API_KEY_PROVIDER_IDS.map((id) => buildSummary(id, vault));
}
