import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ensureRootDir } from './workspaceStore';
import { atomicWriteFileSyncWithRetry } from './fsAtomic';

import type { LlmProviderId, LlmProviderProtocol } from '../src/council/types';

export type { LlmProviderId, LlmProviderProtocol };

export type SearchKeyProviderId =
  | 'tavily'
  | 'perplexity'
  | 'xai'
  | 'tinyfish'
  | 'brave'
  | 'exa'
  | 'firecrawl';

export type SpeechKeyProviderId = 'elevenlabs';

export type ApiKeyProviderId = LlmProviderId | SearchKeyProviderId | SpeechKeyProviderId;

export type ApiKeySource = 'vault' | 'env' | 'none';

export interface ProviderKeyDefinition {
  id: ApiKeyProviderId;
  name: string;
  category: 'llm' | 'search' | 'speech';
  envVar: string;
  baseUrlEnvVar?: string;
  baseUrl?: string;
  consoleUrl: string;
  defaultRpm: number;
  defaultConcurrency: number;
  description: string;
  protocol?: LlmProviderProtocol;
  requiresKey: boolean;
  isLocal: boolean;
  supportsCustomBaseUrl: boolean;
}

export interface ProviderLimits {
  rpmLimit: number;
  concurrencyLimit: number;
}

export interface ProviderKeySummary {
  id: ApiKeyProviderId;
  name: string;
  category: 'llm' | 'search' | 'speech';
  envVar: string;
  baseUrl?: string;
  defaultBaseUrl?: string;
  customBaseUrl?: string;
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
  requiresKey: boolean;
  isLocal: boolean;
  supportsCustomBaseUrl: boolean;
}

interface StoredProviderRecord {
  apiKey?: string;
  baseUrl?: string;
  rpmLimit?: number;
  concurrencyLimit?: number;
  updatedAt?: string;
}

interface StoredVaultFile {
  version: number;
  providers: Partial<Record<ApiKeyProviderId, StoredProviderRecord>>;
}

interface EncryptedVaultEnvelope {
  version: 2;
  encrypted: true;
  alg: 'aes-256-gcm';
  iv: string;
  tag: string;
  ciphertext: string;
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
    description: 'Native Gemini 4 / 3 / 2.5 models, embeddings & Google Search grounding',
    protocol: 'gemini',
    requiresKey: true,
    isLocal: false,
    supportsCustomBaseUrl: false,
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    category: 'llm',
    envVar: 'OPENAI_API_KEY',
    baseUrlEnvVar: 'OPENAI_BASE_URL',
    baseUrl: 'https://api.openai.com/v1',
    consoleUrl: 'https://platform.openai.com/api-keys',
    defaultRpm: 60,
    defaultConcurrency: 6,
    description: 'GPT-5, GPT-4o, o3/o4-mini reasoning models & text-embedding-3-small',
    protocol: 'openai_compat',
    requiresKey: true,
    isLocal: false,
    supportsCustomBaseUrl: true,
  },
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic (Claude)',
    category: 'llm',
    envVar: 'ANTHROPIC_API_KEY',
    baseUrlEnvVar: 'ANTHROPIC_BASE_URL',
    baseUrl: 'https://api.anthropic.com',
    consoleUrl: 'https://console.anthropic.com/settings/keys',
    defaultRpm: 40,
    defaultConcurrency: 4,
    description: 'Native Claude Opus, Sonnet & Haiku via Messages API with extended thinking',
    protocol: 'anthropic',
    requiresKey: true,
    isLocal: false,
    supportsCustomBaseUrl: true,
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter',
    category: 'llm',
    envVar: 'OPENROUTER_API_KEY',
    baseUrlEnvVar: 'OPENROUTER_BASE_URL',
    baseUrl: 'https://openrouter.ai/api/v1',
    consoleUrl: 'https://openrouter.ai/keys',
    defaultRpm: 40,
    defaultConcurrency: 5,
    description: 'Unified OpenAI-compatible gateway to 200+ frontier & open-weight models',
    protocol: 'openai_compat',
    requiresKey: true,
    isLocal: false,
    supportsCustomBaseUrl: true,
  },
  ollama: {
    id: 'ollama',
    name: 'Ollama (Local)',
    category: 'llm',
    envVar: 'OLLAMA_API_KEY',
    baseUrlEnvVar: 'OLLAMA_BASE_URL',
    baseUrl: 'http://127.0.0.1:11434',
    consoleUrl: 'https://ollama.com/library',
    defaultRpm: 120,
    defaultConcurrency: 4,
    description: '100% local private models & embeddings via Ollama (no API key required)',
    protocol: 'openai_compat',
    requiresKey: false,
    isLocal: true,
    supportsCustomBaseUrl: true,
  },
  lmstudio: {
    id: 'lmstudio',
    name: 'LM Studio (Local)',
    category: 'llm',
    envVar: 'LMSTUDIO_API_KEY',
    baseUrlEnvVar: 'LMSTUDIO_BASE_URL',
    baseUrl: 'http://127.0.0.1:1234/v1',
    consoleUrl: 'https://lmstudio.ai/',
    defaultRpm: 120,
    defaultConcurrency: 4,
    description: 'Local OpenAI-compatible inference server via LM Studio (no API key required)',
    protocol: 'openai_compat',
    requiresKey: false,
    isLocal: true,
    supportsCustomBaseUrl: true,
  },
  custom: {
    id: 'custom',
    name: 'Custom OpenAI-Compatible',
    category: 'llm',
    envVar: 'CUSTOM_LLM_API_KEY',
    baseUrlEnvVar: 'CUSTOM_LLM_BASE_URL',
    consoleUrl: 'https://platform.openai.com/docs/api-reference',
    defaultRpm: 60,
    defaultConcurrency: 4,
    description: 'Any OpenAI-compatible endpoint (vLLM, Together, Groq, DeepSeek, self-hosted) with optional key',
    protocol: 'openai_compat',
    requiresKey: false,
    isLocal: false,
    supportsCustomBaseUrl: true,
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
    protocol: 'openai_compat',
    requiresKey: true,
    isLocal: false,
    supportsCustomBaseUrl: false,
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
    protocol: 'openai_compat',
    requiresKey: true,
    isLocal: false,
    supportsCustomBaseUrl: false,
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
    protocol: 'openai_compat',
    requiresKey: true,
    isLocal: false,
    supportsCustomBaseUrl: false,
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
    requiresKey: true,
    isLocal: false,
    supportsCustomBaseUrl: false,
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
    requiresKey: true,
    isLocal: false,
    supportsCustomBaseUrl: false,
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
    requiresKey: true,
    isLocal: false,
    supportsCustomBaseUrl: false,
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
    requiresKey: true,
    isLocal: false,
    supportsCustomBaseUrl: false,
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
    requiresKey: true,
    isLocal: false,
    supportsCustomBaseUrl: false,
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
    requiresKey: true,
    isLocal: false,
    supportsCustomBaseUrl: false,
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
    requiresKey: true,
    isLocal: false,
    supportsCustomBaseUrl: false,
  },
  elevenlabs: {
    id: 'elevenlabs',
    name: 'ElevenLabs Scribe',
    category: 'speech',
    envVar: 'ELEVENLABS_API_KEY',
    baseUrlEnvVar: 'ELEVENLABS_BASE_URL',
    baseUrl: 'https://api.elevenlabs.io',
    consoleUrl: 'https://elevenlabs.io/app/settings/api-keys',
    defaultRpm: 30,
    defaultConcurrency: 4,
    description: 'Cloud speech-to-text transcription via ElevenLabs Scribe v3',
    requiresKey: true,
    isLocal: false,
    supportsCustomBaseUrl: true,
  },
};

export const LLM_PROVIDER_IDS: readonly LlmProviderId[] = [
  'gemini',
  'openai',
  'anthropic',
  'openrouter',
  'ollama',
  'lmstudio',
  'custom',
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
  vaultCache = null;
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

export function sanitizeBaseUrl(raw: string | undefined | null): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    return trimmed;
  } catch {
    return undefined;
  }
}

function clampPositiveInt(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const rounded = Math.round(value);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

function getVaultKeyPath(): string {
  return path.join(path.dirname(getVaultPath()), '.vault_key');
}

function resolveVaultMasterKey(): Buffer {
  const envKey = process.env.COUNCIL_MASTER_KEY?.trim();
  if (envKey) {
    if (/^[0-9a-f]{64}$/i.test(envKey)) {
      return Buffer.from(envKey, 'hex');
    }
    return crypto.createHash('sha256').update(envKey, 'utf8').digest();
  }

  const keyPath = getVaultKeyPath();
  const readExistingKey = (): Buffer | null => {
    try {
      const lstat = fs.lstatSync(keyPath);
      if (lstat.isSymbolicLink()) {
        throw new Error('Refusing to read symlinked vault master key.');
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
      throw err;
    }
    const raw = fs.readFileSync(keyPath, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(raw)) {
      return Buffer.from(raw, 'hex');
    }
    if (raw.length > 0) {
      return crypto.createHash('sha256').update(raw, 'utf8').digest();
    }
    return null;
  };

  const existing = readExistingKey();
  if (existing) return existing;

  const keyDir = path.dirname(keyPath);
  fs.mkdirSync(keyDir, { recursive: true });
  const generated = crypto.randomBytes(32);
  try {
    const fd = fs.openSync(keyPath, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, generated.toString('hex') + '\n', 'utf8');
    } finally {
      fs.closeSync(fd);
    }
    try {
      fs.chmodSync(keyPath, 0o600);
    } catch {
      // chmod may be a no-op on some Windows filesystems
    }
    return generated;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') {
      const raced = readExistingKey();
      if (raced) return raced;
    }
    throw err;
  }
}

function encryptVaultPayload(vault: StoredVaultFile): EncryptedVaultEnvelope {
  const key = resolveVaultMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(vault), 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return {
    version: 2,
    encrypted: true,
    alg: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
}

export class VaultKeyMismatchError extends Error {
  constructor(filePath: string, cause?: unknown) {
    super(
      `Failed to decrypt provider key vault at ${filePath}. ` +
        'The COUNCIL_MASTER_KEY or .vault_key may be missing, rotated, or invalid. ' +
        'Refusing to overwrite the existing vault file.',
    );
    this.name = 'VaultKeyMismatchError';
    if (cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = cause;
    }
  }
}

function readLocalVaultKeyIfExists(): Buffer | null {
  const keyPath = getVaultKeyPath();
  if (!fs.existsSync(keyPath)) return null;
  const raw = fs.readFileSync(keyPath, 'utf8').trim();
  if (/^[0-9a-f]{64}$/i.test(raw)) {
    return Buffer.from(raw, 'hex');
  }
  if (raw.length > 0) {
    return crypto.createHash('sha256').update(raw, 'utf8').digest();
  }
  return null;
}

function decryptVaultEnvelopeWithKey(env: EncryptedVaultEnvelope, key: Buffer): StoredVaultFile {
  const iv = Buffer.from(env.iv, 'base64');
  const tag = Buffer.from(env.tag, 'base64');
  const ciphertext = Buffer.from(env.ciphertext, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  const parsed = JSON.parse(plaintext) as Partial<StoredVaultFile>;
  if (parsed && typeof parsed === 'object' && parsed.providers && typeof parsed.providers === 'object') {
    return {
      version: typeof parsed.version === 'number' ? parsed.version : 1,
      providers: { ...parsed.providers },
    };
  }
  return { version: 1, providers: {} };
}

function decryptVaultEnvelope(env: EncryptedVaultEnvelope): StoredVaultFile {
  const key = resolveVaultMasterKey();
  try {
    return decryptVaultEnvelopeWithKey(env, key);
  } catch (err) {
    // Allow seamless migration when COUNCIL_MASTER_KEY is introduced over a vault
    // previously encrypted with the local .vault_key.
    if (process.env.COUNCIL_MASTER_KEY?.trim()) {
      const localKey = readLocalVaultKeyIfExists();
      if (localKey && !localKey.equals(key)) {
        return decryptVaultEnvelopeWithKey(env, localKey);
      }
    }
    throw err;
  }
}

function isEncryptedVaultEnvelope(raw: unknown): raw is EncryptedVaultEnvelope {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  return (
    obj.encrypted === true &&
    obj.alg === 'aes-256-gcm' &&
    typeof obj.iv === 'string' &&
    typeof obj.tag === 'string' &&
    typeof obj.ciphertext === 'string'
  );
}

let vaultCache: {
  filePath: string;
  mtimeMs: number;
  size: number;
  vault: StoredVaultFile;
} | null = null;

function cloneVault(vault: StoredVaultFile): StoredVaultFile {
  const providers: StoredVaultFile['providers'] = {};
  for (const [k, v] of Object.entries(vault.providers)) {
    if (v) providers[k as ApiKeyProviderId] = { ...v };
  }
  return { version: vault.version, providers };
}

function loadVault(): StoredVaultFile {
  const filePath = getVaultPath();
  try {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
    } catch {
      vaultCache = null;
      return { version: 1, providers: {} };
    }
    if (
      vaultCache &&
      vaultCache.filePath === filePath &&
      vaultCache.mtimeMs === stat.mtimeMs &&
      vaultCache.size === stat.size
    ) {
      return cloneVault(vaultCache.vault);
    }
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    if (isEncryptedVaultEnvelope(raw)) {
      let decrypted: StoredVaultFile;
      try {
        decrypted = decryptVaultEnvelope(raw);
      } catch (err) {
        vaultCache = null;
        throw new VaultKeyMismatchError(filePath, err);
      }
      vaultCache = { filePath, mtimeMs: stat.mtimeMs, size: stat.size, vault: cloneVault(decrypted) };
      return decrypted;
    }
    const legacy = raw as Partial<StoredVaultFile>;
    if (legacy && typeof legacy === 'object' && legacy.providers && typeof legacy.providers === 'object') {
      const migrated: StoredVaultFile = {
        version: typeof legacy.version === 'number' ? legacy.version : 1,
        providers: { ...legacy.providers },
      };
      // Seamlessly auto-migrate legacy plaintext provider_keys.json to AES-256-GCM at rest.
      try {
        saveVault(migrated);
      } catch {
        // Return loaded keys even if filesystem is temporarily read-only
      }
      return migrated;
    }
  } catch (err) {
    vaultCache = null;
    if (err instanceof VaultKeyMismatchError) {
      throw err;
    }
  }
  return { version: 1, providers: {} };
}

function saveVault(vault: StoredVaultFile): void {
  const filePath = getVaultPath();
  if (!vaultPathOverride) {
    ensureRootDir();
  }
  const envelope = encryptVaultPayload(vault);
  atomicWriteFileSyncWithRetry(filePath, JSON.stringify(envelope, null, 2), { mode: 0o600 });
  try {
    const stat = fs.statSync(filePath);
    vaultCache = { filePath, mtimeMs: stat.mtimeMs, size: stat.size, vault: cloneVault(vault) };
  } catch {
    vaultCache = null;
  }
}

function getEnvKey(id: ApiKeyProviderId): string | undefined {
  const def = PROVIDER_KEY_DEFINITIONS[id];
  return sanitizeKey(process.env[def.envVar]);
}

function getEnvBaseUrl(id: ApiKeyProviderId): string | undefined {
  const def = PROVIDER_KEY_DEFINITIONS[id];
  if (def.baseUrlEnvVar) {
    const val = sanitizeBaseUrl(process.env[def.baseUrlEnvVar]);
    if (val) return val;
  }
  if (id === 'ollama') {
    const host = sanitizeBaseUrl(process.env.OLLAMA_HOST);
    if (host) return host;
  }
  return undefined;
}

export function getResolvedProviderBaseUrl(id: ApiKeyProviderId): string | undefined {
  const def = PROVIDER_KEY_DEFINITIONS[id];
  const vault = loadVault();
  const vaultUrl = sanitizeBaseUrl(vault.providers[id]?.baseUrl);
  if (vaultUrl) return vaultUrl;
  const envUrl = getEnvBaseUrl(id);
  if (envUrl) return envUrl;
  return sanitizeBaseUrl(def.baseUrl);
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

export function isProviderConfiguredInStore(id: ApiKeyProviderId): boolean {
  const def = PROVIDER_KEY_DEFINITIONS[id];
  if (def.isLocal) {
    return Boolean(getResolvedProviderBaseUrl(id));
  }
  if (id === 'custom') {
    return Boolean(getResolvedProviderBaseUrl('custom'));
  }
  return Boolean(getResolvedApiKey(id));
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
    rpmLimit: clampPositiveInt(rec?.rpmLimit, 1, 10_000) ?? def.defaultRpm,
    concurrencyLimit: clampPositiveInt(rec?.concurrencyLimit, 1, 160) ?? def.defaultConcurrency,
  };
}

function buildSummary(id: ApiKeyProviderId, vault: StoredVaultFile): ProviderKeySummary {
  const def = PROVIDER_KEY_DEFINITIONS[id];
  const rec = vault.providers[id];
  const vaultKey = sanitizeKey(rec?.apiKey);
  const envKey = getEnvKey(id);
  const effectiveKey = vaultKey ?? envKey;
  const vaultBaseUrl = sanitizeBaseUrl(rec?.baseUrl);
  const envBaseUrl = getEnvBaseUrl(id);
  const effectiveBaseUrl = vaultBaseUrl ?? envBaseUrl ?? sanitizeBaseUrl(def.baseUrl);
  const source: ApiKeySource = vaultKey
    ? 'vault'
    : envKey
      ? 'env'
      : vaultBaseUrl
        ? 'vault'
        : envBaseUrl
          ? 'env'
          : 'none';

  const configured = def.isLocal
    ? Boolean(effectiveBaseUrl)
    : def.id === 'custom'
      ? Boolean(effectiveBaseUrl)
      : Boolean(effectiveKey);

  const rpmOverride = clampPositiveInt(rec?.rpmLimit, 1, 10_000);
  const concOverride = clampPositiveInt(rec?.concurrencyLimit, 1, 160);

  return {
    id: def.id,
    name: def.name,
    category: def.category,
    envVar: def.envVar,
    ...(effectiveBaseUrl ? { baseUrl: effectiveBaseUrl } : {}),
    ...(def.baseUrl ? { defaultBaseUrl: def.baseUrl } : {}),
    ...(vaultBaseUrl ? { customBaseUrl: vaultBaseUrl } : {}),
    consoleUrl: def.consoleUrl,
    description: def.description,
    configured,
    source,
    maskedKey: maskApiKey(effectiveKey),
    rpmLimit: rpmOverride ?? def.defaultRpm,
    concurrencyLimit: concOverride ?? def.defaultConcurrency,
    defaultRpm: def.defaultRpm,
    defaultConcurrency: def.defaultConcurrency,
    hasLimitOverride: rpmOverride !== undefined || concOverride !== undefined,
    ...(rec?.updatedAt ? { updatedAt: rec.updatedAt } : {}),
    requiresKey: def.requiresKey,
    isLocal: def.isLocal,
    supportsCustomBaseUrl: def.supportsCustomBaseUrl,
  };
}

export function setProviderKey(
  id: ApiKeyProviderId,
  input: {
    apiKey?: string;
    baseUrl?: string | null;
    rpmLimit?: number;
    concurrencyLimit?: number;
  },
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

  if (input.baseUrl !== undefined) {
    if (input.baseUrl === null || input.baseUrl.trim() === '') {
      delete next.baseUrl;
    } else {
      const cleanedUrl = sanitizeBaseUrl(input.baseUrl);
      if (!cleanedUrl) {
        throw new Error(`Invalid base URL for ${id}: must be http:// or https://`);
      }
      next.baseUrl = cleanedUrl;
    }
  }

  if (input.rpmLimit !== undefined) {
    const clamped = clampPositiveInt(input.rpmLimit, 1, 10_000);
    if (clamped !== undefined) {
      next.rpmLimit = clamped;
    }
  }

  if (input.concurrencyLimit !== undefined) {
    const clamped = clampPositiveInt(input.concurrencyLimit, 1, 160);
    if (clamped !== undefined) {
      next.concurrencyLimit = clamped;
    }
  }

  next.updatedAt = new Date().toISOString();
  vault.providers[id] = next;
  saveVault(vault);
  return buildSummary(id, vault);
}

export function setProviderBaseUrl(
  id: ApiKeyProviderId,
  baseUrl: string | null,
): ProviderKeySummary {
  return setProviderKey(id, { baseUrl });
}

export function deleteProviderKey(id: ApiKeyProviderId): ProviderKeySummary {
  const vault = loadVault();
  const current = vault.providers[id];
  if (current) {
    const next: StoredProviderRecord = { ...current };
    delete next.apiKey;
    if (
      !next.baseUrl &&
      next.rpmLimit === undefined &&
      next.concurrencyLimit === undefined
    ) {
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
    const clamped = clampPositiveInt(limits.rpmLimit, 1, 10_000);
    if (clamped !== undefined) {
      next.rpmLimit = clamped;
    }
  }

  if (limits.concurrencyLimit === null) {
    delete next.concurrencyLimit;
  } else if (limits.concurrencyLimit !== undefined) {
    const clamped = clampPositiveInt(limits.concurrencyLimit, 1, 160);
    if (clamped !== undefined) {
      next.concurrencyLimit = clamped;
    }
  }

  if (
    !next.apiKey &&
    !next.baseUrl &&
    next.rpmLimit === undefined &&
    next.concurrencyLimit === undefined
  ) {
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
