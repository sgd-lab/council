import { createRequire } from 'node:module';
import type { GoogleGenAI } from '@google/genai';
import type {
  ProviderRoutingMode,
  ProviderRoutingPolicy,
  ResearchProviderId,
  ResearchProviderStatus,
  SearchQueryResult,
} from '../src/council/types';
import { isSafeExternalUrl, isValidPublicDomain } from '../src/council/protocol';
import {
  ProviderRateScheduler,
  parseRateLimitResetMs,
  parseRetryAfterMs,
} from '../src/council/rateLimiter';
import { isAcademicProvider, type AcademicProviderId } from '../src/council/academicGraph';
import { runAcademicSearchProvider } from './academicSearch';
import { FastCoalescingCache } from './fastCache';
import { getResolvedApiKey } from './providerKeyStore';
import { assertSafeResolvedUrl, safeFetchWithManualRedirects } from './ssrfGuard';
import { extractPdfTextForResearch } from './documentParser';
import {
  runIterativeDiscovery,
  type DiscoveredPaper,
  type IterativeDiscoveryOptions,
  type IterativeDiscoveryResult,
} from './iterativeDiscovery';
import {
  exportDiscoveryReplayManifest,
  replayDiscoveryRun,
  type DiscoveryReplayExecutor,
  type DiscoveryReplayManifest,
  type DiscoveryReplayVerificationResult,
} from './discoveryAuditLog';

const providerMetrics = new Map<
  ResearchProviderId,
  { lastLatencyMs?: number; lastError?: string }
>();

export const researchScheduler = new ProviderRateScheduler();

class ProviderRateLimitError extends Error {
  public readonly provider: ResearchProviderId;
  public readonly retryAfterMs: number;

  constructor(provider: ResearchProviderId, retryAfterMs: number, detail?: string) {
    super(detail || `${provider} HTTP 429 rate limit`);
    this.name = 'ProviderRateLimitError';
    this.provider = provider;
    this.retryAfterMs = retryAfterMs;
  }
}

class DailyQuotaExhaustedError extends Error {
  public readonly provider: ResearchProviderId;

  constructor(provider: ResearchProviderId, detail: string) {
    super(detail);
    this.name = 'DailyQuotaExhaustedError';
    this.provider = provider;
  }
}

const exhaustedGeminiModels = new Map<string, number>();

export function isDailyQuotaErrorMessage(msg: string): boolean {
  if (
    /PerDay|GenerateRequestsPerDay|daily.?quota|free_tier_requests.*limit:\s*20|limit:\s*0/i.test(
      msg,
    )
  ) {
    return true;
  }
  const retryMatch = msg.match(/retry in\s+(\d+(?:\.\d+)?)\s*(h|hr|hours?|m|min|s)/i);
  if (retryMatch) {
    const val = Number(retryMatch[1]);
    const unit = retryMatch[2].toLowerCase();
    if (unit.startsWith('h')) return true;
    if (unit.startsWith('m') && val >= 5) return true;
    if (unit.startsWith('s') && val >= 300) return true;
    // Explicit short retry window (< 5 min) without PerDay/limit:0 signals is an RPM/TPM
    // burst rather than daily exhaustion — do not ban the model for 30 minutes.
    return false;
  }
  if (/exceeded your current quota|check your plan and billing|billing details/i.test(msg)) {
    return true;
  }
  return false;
}

export function markGeminiModelExhausted(model: string, cooldownMs = 30 * 60_000): void {
  exhaustedGeminiModels.set(model, Date.now() + cooldownMs);
}

export function clearGeminiModelExhausted(model?: string): void {
  if (model) {
    exhaustedGeminiModels.delete(model);
  } else {
    exhaustedGeminiModels.clear();
  }
}

export function isGeminiModelExhausted(model: string): boolean {
  const until = exhaustedGeminiModels.get(model);
  if (!until) return false;
  if (Date.now() >= until) {
    exhaustedGeminiModels.delete(model);
    return false;
  }
  return true;
}

export function isCoarenaConfigured(): boolean {
  return Boolean(getResolvedApiKey('coarena'));
}

export function isSubqConfigured(): boolean {
  return Boolean(getResolvedApiKey('subq'));
}

export function isCrowllmConfigured(): boolean {
  return Boolean(getResolvedApiKey('crowllm'));
}

let sharedAiClient: GoogleGenAI | null = null;
let sharedAiClientKey: string | undefined;
let cachedGoogleGenAiCtor: (new (options: {
  apiKey: string;
  httpOptions?: { headers?: Record<string, string> };
}) => GoogleGenAI) | null = null;

function loadGoogleGenAiCtor(): NonNullable<typeof cachedGoogleGenAiCtor> {
  if (!cachedGoogleGenAiCtor) {
    const req = createRequire(import.meta.url);
    const mod = req('@google/genai') as { GoogleGenAI: NonNullable<typeof cachedGoogleGenAiCtor> };
    cachedGoogleGenAiCtor = mod.GoogleGenAI;
  }
  return cachedGoogleGenAiCtor;
}

export function getGeminiClient(): GoogleGenAI {
  const apiKey = getResolvedApiKey('gemini');
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in .env or Sources > API Vault.');
  }
  if (!sharedAiClient || sharedAiClientKey !== apiKey) {
    const GoogleGenAICtor = loadGoogleGenAiCtor();
    sharedAiClient = new GoogleGenAICtor({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    sharedAiClientKey = apiKey;
  }
  return sharedAiClient;
}

const PROVIDER_DEFS: Array<
  Omit<
    ResearchProviderStatus,
    'configured' | 'lastLatencyMs' | 'lastError' | 'rpmLimit' | 'rpmUsed' | 'concurrencyLimit' | 'cooldownUntil'
  >
> = [
  {
    id: 'google_search',
    name: 'Google Search Grounding',
    envVar: 'GEMINI_API_KEY',
    builtIn: true,
    endpoint: 'Gemini 4 native googleSearch + urlContext',
    specialty: 'Real-time grounded synthesis, live web citations, and multi-URL page context',
    capabilities: ['web_search', 'url_context', 'citation_chunks'],
  },
  {
    id: 'context_dev',
    name: 'Context.dev (Keyless)',
    envVar: 'FREE_OPEN_API',
    builtIn: true,
    endpoint: 'https://api.context.dev/v1/web/search · https://r.context.dev/<url>',
    specialty: 'Zero-key live web search and clean Markdown URL scraping with automatic rate-limit failover',
    capabilities: ['web_search', 'markdown_extract', 'keyless_free'],
  },
  {
    id: 'tavily',
    name: 'Tavily Research API',
    envVar: 'TAVILY_API_KEY',
    endpoint: 'https://api.tavily.com/search · /extract',
    specialty: 'Agent-optimized search ranking with structured raw content and direct URL extraction',
    capabilities: ['agent_search', 'url_extract', 'topic_filter'],
  },
  {
    id: 'perplexity',
    name: 'Perplexity Search & Sonar',
    envVar: 'PERPLEXITY_API_KEY',
    endpoint: 'https://api.perplexity.ai/search · /chat/completions',
    specialty: 'Ranked web retrieval & Sonar synthesis with verbatim citations and freshness dates',
    capabilities: ['web_search', 'ranked_snippets', 'sonar_citations'],
  },
  {
    id: 'xai',
    name: 'xAI Live Search',
    envVar: 'XAI_API_KEY',
    endpoint: 'https://api.x.ai/v1/responses (web_search)',
    specialty: 'Real-time web and breaking developments search via xAI agentic Responses API',
    capabilities: ['web_search', 'breaking_news', 'agentic_browse'],
  },
  {
    id: 'tinyfish',
    name: 'TinyFish Web Agent',
    envVar: 'TINYFISH_API_KEY',
    endpoint: 'https://api.search.tinyfish.ai · api.fetch.tinyfish.ai',
    specialty: 'Autonomous web research, browser-rendered extraction, and deep goal-driven scraping',
    capabilities: ['web_search', 'deep_research', 'browser_fetch'],
  },
  {
    id: 'brave',
    name: 'Brave Search API',
    envVar: 'BRAVE_SEARCH_API_KEY',
    endpoint: 'https://api.search.brave.com/res/v1/web/search',
    specialty: 'Independent 40B+ page web index with token-budgeted LLM context snippets',
    capabilities: ['independent_index', 'web_search', 'freshness_filter'],
  },
  {
    id: 'exa',
    name: 'Exa Neural Search',
    envVar: 'EXA_API_KEY',
    endpoint: 'https://api.exa.ai/search',
    specialty: 'Embedding-based semantic and intent search ideal for papers, reports, and similar sources',
    capabilities: ['neural_search', 'highlights', 'full_text'],
  },
  {
    id: 'firecrawl',
    name: 'Firecrawl Web Data',
    envVar: 'FIRECRAWL_API_KEY',
    endpoint: 'https://api.firecrawl.dev/v1/search · /v1/scrape',
    specialty: 'Search-to-Markdown pipeline converting dynamic web pages into clean citation-ready prose',
    capabilities: ['search_scrape', 'markdown_extract', 'site_crawl'],
  },
  {
    id: 'openalex',
    name: 'OpenAlex Scholarly Graph',
    envVar: 'FREE_OPEN_API',
    builtIn: true,
    endpoint: 'https://api.openalex.org/works',
    specialty: '250M+ peer-reviewed works, abstracts, citation counts, open-access URLs & 1-hop citation graph',
    capabilities: ['academic_papers', 'citation_graph', 'doi_metadata'],
  },
  {
    id: 'arxiv',
    name: 'arXiv Preprint Archive',
    envVar: 'FREE_OPEN_API',
    builtIn: true,
    endpoint: 'https://export.arxiv.org/api/query',
    specialty: 'Mathematics, Physics, Computer Science, AI & Quantitative Biology/Finance preprints',
    capabilities: ['math_physics_cs', 'preprints', 'latex_source'],
  },
  {
    id: 'pubmed',
    name: 'PubMed / NCBI E-utilities',
    envVar: 'FREE_OPEN_API',
    builtIn: true,
    endpoint: 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils',
    specialty: 'Biomedical literature, clinical trials, life sciences & pharmacology abstracts',
    capabilities: ['biomedical', 'clinical_trials', 'mesh_index'],
  },
  {
    id: 'crossref',
    name: 'Crossref DOI Registry',
    envVar: 'FREE_OPEN_API',
    builtIn: true,
    endpoint: 'https://api.crossref.org/works',
    specialty: 'Authoritative DOI resolution, publisher metadata, citation counts & retraction detection',
    capabilities: ['doi_verification', 'retraction_check', 'publisher_metadata'],
  },
];

export function isProviderConfigured(id: ResearchProviderId): boolean {
  switch (id) {
    case 'google_search':
      return Boolean(getResolvedApiKey('gemini'));
    case 'context_dev':
      return true;
    case 'tavily':
      return Boolean(getResolvedApiKey('tavily'));
    case 'perplexity':
      return Boolean(getResolvedApiKey('perplexity'));
    case 'xai':
      return Boolean(getResolvedApiKey('xai'));
    case 'tinyfish':
      return Boolean(getResolvedApiKey('tinyfish'));
    case 'brave':
      return Boolean(getResolvedApiKey('brave'));
    case 'exa':
      return Boolean(getResolvedApiKey('exa'));
    case 'firecrawl':
      return Boolean(getResolvedApiKey('firecrawl'));
    case 'openalex':
    case 'arxiv':
    case 'pubmed':
    case 'crossref':
      return true;
  }
}

export function getConfiguredProvidersMap(): Record<ResearchProviderId, boolean> {
  return {
    google_search: isProviderConfigured('google_search'),
    context_dev: true,
    tavily: isProviderConfigured('tavily'),
    perplexity: isProviderConfigured('perplexity'),
    xai: isProviderConfigured('xai'),
    tinyfish: isProviderConfigured('tinyfish'),
    brave: isProviderConfigured('brave'),
    exa: isProviderConfigured('exa'),
    firecrawl: isProviderConfigured('firecrawl'),
    openalex: true,
    arxiv: true,
    pubmed: true,
    crossref: true,
  };
}

export function getResearchProviderStatuses(): ResearchProviderStatus[] {
  const nowMs = Date.now();
  return PROVIDER_DEFS.map((def) => {
    const metrics = providerMetrics.get(def.id);
    const snap = researchScheduler.getSnapshot(def.id, nowMs);
    return {
      ...def,
      configured: isProviderConfigured(def.id),
      rpmLimit: snap.rpmLimit,
      rpmUsed: snap.rpmUsed,
      concurrencyLimit: snap.concurrencyLimit,
      cooldownUntil: snap.cooldownUntilMs ? new Date(snap.cooldownUntilMs).toISOString() : undefined,
      lastLatencyMs: metrics?.lastLatencyMs,
      lastError: metrics?.lastError,
    };
  });
}

export function selectAutoProvider(
  query: string,
  policy: ProviderRoutingPolicy,
  configuredMap: Record<ResearchProviderId, boolean>,
): ResearchProviderId {
  if (policy.mode !== 'auto') {
    if (configuredMap[policy.mode]) return policy.mode;
    if (policy.fallbackToGoogleSearch) return 'google_search';
    return policy.mode;
  }

  const lower = query.toLowerCase();
  const isEnabledAndReady = (id: ResearchProviderId) =>
    policy.enabledProviders.includes(id) && configuredMap[id];

  if (/(scrape|full page|tracker|table|dynamic|autonomous|deep research)/.test(lower) && isEnabledAndReady('tinyfish')) {
    return 'tinyfish';
  }
  if (/(paper|arxiv|study|semantic|similar|academic|benchmark)/.test(lower) && isEnabledAndReady('exa')) {
    return 'exa';
  }
  if (/(markdown|documentation|spec|docs|crawl)/.test(lower) && isEnabledAndReady('firecrawl')) {
    return 'firecrawl';
  }
  if (/(breaking|today|this week|announcement|twitter|x\.com|launch|real-time)/.test(lower) && isEnabledAndReady('xai')) {
    return 'xai';
  }
  if (/(compare|analysis|synthesis|overview|market|trend|outlook)/.test(lower) && isEnabledAndReady('perplexity')) {
    return 'perplexity';
  }
  if (/(news|filing|report|independent|queue|ferc)/.test(lower) && isEnabledAndReady('brave')) {
    return 'brave';
  }
  if (isEnabledAndReady('tavily')) {
    return 'tavily';
  }
  if (isEnabledAndReady('perplexity')) {
    return 'perplexity';
  }
  if (isEnabledAndReady('xai')) {
    return 'xai';
  }
  for (const id of policy.enabledProviders) {
    if (id !== 'google_search' && configuredMap[id]) {
      return id;
    }
  }
  return 'google_search';
}

export function getActiveParallelPool(
  policy: ProviderRoutingPolicy,
  configuredMap = getConfiguredProvidersMap(),
): ResearchProviderId[] {
  if (policy.mode !== 'auto') {
    if (configuredMap[policy.mode]) return [policy.mode];
    if (policy.fallbackToGoogleSearch && configuredMap.google_search) return ['google_search'];
    return [policy.mode];
  }

  const enabledConfigured = policy.enabledProviders.filter(
    (id) => configuredMap[id] && !isAcademicProvider(id),
  );
  if (enabledConfigured.length > 0) {

    const externals = enabledConfigured.filter((id) => id !== 'google_search');
    const hasGoogle = enabledConfigured.includes('google_search');
    return hasGoogle ? [...externals, 'google_search'] : externals;
  }

  if (policy.fallbackToGoogleSearch && configuredMap.google_search) {
    return ['google_search'];
  }
  return ['google_search'];
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 12_000,
  externalSignal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onAbort, { once: true });
  try {
    return await fetch(url, { redirect: 'manual', ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onAbort);
  }
}

function throwIfHttpError(provider: ResearchProviderId, res: Response): void {
  if (res.ok) return;
  if (res.status === 429) {
    const retryMs = parseRateLimitResetMs(
      res.headers.get('retry-after'),
      res.headers.get('x-ratelimit-reset'),
    );
    throw new ProviderRateLimitError(provider, retryMs, `${provider} HTTP 429 rate limit`);
  }
  throw new Error(`${provider} HTTP ${res.status}`);
}

async function runContextDevSearch(query: string, maxResults: number, signal?: AbortSignal) {
  const url = 'https://api.context.dev/v1/web/search';
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'User-Agent': 'CouncilResearchStudio/2.0',
  };
  const optionalKey = process.env.CONTEXT_DEV_API_KEY?.trim();
  const payload: Record<string, unknown> = { query };
  if (optionalKey) {
    headers.Authorization = `Bearer ${optionalKey}`;
    payload.limit = maxResults;
  }

  const res = await fetchWithTimeout(
    url,
    { method: 'POST', headers, body: JSON.stringify(payload) },
    12_000,
    signal,
  );

  const remainingHeader = res.headers.get('x-ratelimit-remaining');
  const resetHeader = res.headers.get('x-ratelimit-reset');
  const retryAfterHeader = res.headers.get('retry-after');

  if (res.status === 429) {
    const retryMs = parseRateLimitResetMs(retryAfterHeader, resetHeader);
    throw new ProviderRateLimitError(
      'context_dev',
      retryMs,
      `context_dev HTTP 429 rate limit (auto-fallback triggered)`,
    );
  }

  if (!res.ok) {
    const errSnippet = (await res.text().catch(() => '')).slice(0, 140);
    throw new Error(`context_dev HTTP ${res.status}${errSnippet ? `: ${errSnippet}` : ''}`);
  }

  if (remainingHeader !== null && Number(remainingHeader.trim()) === 0) {
    const cooldownMs = parseRateLimitResetMs(retryAfterHeader, resetHeader);
    researchScheduler.markRateLimited('context_dev', cooldownMs);
  }

  const data = (await res.json()) as Record<string, unknown>;
  const webObj = (data.web && typeof data.web === 'object' ? data.web : null) as Record<string, unknown> | null;
  const rawItems = (data.results ?? data.data ?? data.items ?? webObj?.results ?? []) as Array<
    Record<string, unknown>
  >;

  return rawItems
    .filter((item) => Boolean(item.url ?? item.link))
    .slice(0, maxResults)
    .map((item) => {
      const snippet = String(
        item.snippet ?? item.description ?? item.content ?? item.markdown ?? item.text ?? '',
      )
        .replace(/\s+/g, ' ')
        .trim();
      const rawTitle = String(item.title ?? item.name ?? '').trim();
      const published = item.published_date ?? item.publishedDate ?? item.date ?? item.age;
      return {
        title: rawTitle || 'Context.dev Source',
        url: String(item.url ?? item.link ?? ''),
        snippet: snippet.slice(0, 800),
        publishedDate: published ? String(published) : undefined,
        facts: snippet ? [snippet.slice(0, 280)] : [],
      };
    });
}

async function runTinyFishSearch(query: string, maxResults: number, signal?: AbortSignal) {
  const key = getResolvedApiKey('tinyfish')!;

  const url = `https://api.search.tinyfish.ai?query=${encodeURIComponent(query)}&language=en`;
  const res = await fetchWithTimeout(
    url,
    { method: 'GET', headers: { 'X-API-Key': key, Accept: 'application/json' } },
    14_000,
    signal,
  );
  if (!res.ok) {
    if (res.status === 429) {
      const retryMs = parseRetryAfterMs(res.headers.get('retry-after'));
      throw new ProviderRateLimitError('tinyfish', retryMs, 'tinyfish HTTP 429 rate limit');
    }
    const errSnippet = (await res.text().catch(() => '')).slice(0, 140);
    throw new Error(`tinyfish HTTP ${res.status}${errSnippet ? `: ${errSnippet}` : ''}`);
  }
  const data = (await res.json()) as Record<string, unknown>;
  const rawItems = (data.results ?? data.data ?? data.items ?? []) as Array<Record<string, unknown>>;
  return rawItems
    .filter((item) => Boolean(item.url ?? item.link))
    .slice(0, maxResults)
    .map((item) => {
      const snippet = String(item.snippet ?? item.content ?? item.description ?? '').trim();
      const siteName = item.site_name ? String(item.site_name).trim() : '';
      const rawTitle = String(item.title ?? item.name ?? '').trim();
      return {
        title: rawTitle || (siteName ? `${siteName} Source` : 'TinyFish Source'),
        url: String(item.url ?? item.link ?? ''),
        snippet: snippet.slice(0, 800),
        publishedDate: item.published_date ? String(item.published_date) : undefined,
        facts: snippet ? [snippet.slice(0, 280)] : [],
      };
    });
}

async function runBraveSearch(query: string, maxResults: number, signal?: AbortSignal) {
  const key = getResolvedApiKey('brave')!;
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${maxResults}`;
  const res = await fetchWithTimeout(
    url,
    {
      method: 'GET',
      headers: {
        'X-Subscription-Token': key,
        Accept: 'application/json',
      },
    },
    10_000,
    signal,
  );
  throwIfHttpError('brave', res);
  const data = (await res.json()) as {
    web?: { results?: Array<{ title?: string; url?: string; description?: string; age?: string }> };
  };
  return (data.web?.results ?? []).slice(0, maxResults).map((r) => ({
    title: r.title ?? 'Brave Search Result',
    url: r.url ?? '',
    snippet: (r.description ?? '').slice(0, 800),
    publishedDate: r.age,
    facts: r.description ? [r.description.slice(0, 280)] : [],
  }));
}

async function runTavilySearch(query: string, maxResults: number, signal?: AbortSignal) {
  const key = getResolvedApiKey('tavily')!;
  const res = await fetchWithTimeout(
    'https://api.tavily.com/search',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: key,
        query,
        search_depth: 'advanced',
        max_results: maxResults,
        include_answer: false,
      }),
    },
    12_000,
    signal,
  );
  throwIfHttpError('tavily', res);
  const data = (await res.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string; published_date?: string }>;
  };
  return (data.results ?? []).slice(0, maxResults).map((r) => ({
    title: r.title ?? 'Tavily Source',
    url: r.url ?? '',
    snippet: (r.content ?? '').slice(0, 800),
    publishedDate: r.published_date,
    facts: r.content ? [r.content.slice(0, 280)] : [],
  }));
}

async function runExaSearch(query: string, maxResults: number, signal?: AbortSignal) {
  const key = getResolvedApiKey('exa')!;
  const res = await fetchWithTimeout(
    'https://api.exa.ai/search',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': key,
      },
      body: JSON.stringify({
        query,
        numResults: maxResults,
        contents: {
          highlights: { numSentences: 4 },
        },
      }),
    },
    12_000,
    signal,
  );
  throwIfHttpError('exa', res);
  const data = (await res.json()) as {
    results?: Array<{
      title?: string;
      url?: string;
      publishedDate?: string;
      highlights?: string[];
      text?: string;
    }>;
  };
  return (data.results ?? []).slice(0, maxResults).map((r) => {
    const snippet = (r.highlights?.join(' ') ?? r.text ?? '').slice(0, 800);
    return {
      title: r.title ?? 'Exa Neural Result',
      url: r.url ?? '',
      snippet,
      publishedDate: r.publishedDate,
      facts: (r.highlights ?? []).slice(0, 3),
    };
  });
}

async function runFirecrawlSearch(query: string, maxResults: number, signal?: AbortSignal) {
  const key = getResolvedApiKey('firecrawl')!;
  const res = await fetchWithTimeout(
    'https://api.firecrawl.dev/v1/search',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        query,
        limit: maxResults,
        scrapeOptions: { formats: ['markdown'] },
      }),
    },
    14_000,
    signal,
  );
  throwIfHttpError('firecrawl', res);
  const data = (await res.json()) as {
    data?: Array<{ title?: string; url?: string; description?: string; markdown?: string }>;
  };
  return (data.data ?? []).slice(0, maxResults).map((r) => {
    const snippet = (r.description ?? r.markdown ?? '').replace(/\s+/g, ' ').slice(0, 800);
    return {
      title: r.title ?? 'Firecrawl Document',
      url: r.url ?? '',
      snippet,
      facts: snippet ? [snippet.slice(0, 280)] : [],
    };
  });
}

async function runPerplexitySearch(query: string, maxResults: number, signal?: AbortSignal) {
  const key = getResolvedApiKey('perplexity')!;
  const searchRes = await fetchWithTimeout(
    'https://api.perplexity.ai/search',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        query,
        max_results: maxResults,
      }),
    },
    12_000,
    signal,
  );

  if (searchRes.status === 429) {
    throwIfHttpError('perplexity', searchRes);
  }

  if (searchRes.ok) {
    const data = (await searchRes.json()) as {
      results?: Array<{ title?: string; url?: string; snippet?: string; date?: string }>;
    };
    const items = data.results ?? [];
    if (items.length > 0) {
      return items.slice(0, maxResults).map((r) => ({
        title: r.title ?? 'Perplexity Source',
        url: r.url ?? '',
        snippet: (r.snippet ?? '').slice(0, 800),
        publishedDate: r.date,
        facts: r.snippet ? [r.snippet.slice(0, 280)] : [],
      }));
    }
  }

  const sonarRes = await fetchWithTimeout(
    'https://api.perplexity.ai/chat/completions',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model: 'sonar',
        messages: [
          {
            role: 'system',
            content: 'Return concise verifiable factual findings with dates and concrete figures.',
          },
          { role: 'user', content: query },
        ],
      }),
    },
    14_000,
    signal,
  );
  throwIfHttpError('perplexity', sonarRes);
  const sonarData = (await sonarRes.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    citations?: string[];
  };
  const content = (sonarData.choices?.[0]?.message?.content ?? '').trim();
  const citations = sonarData.citations ?? [];
  const facts = content
    .split('\n')
    .map((l) => l.replace(/^[-*•\d.)\s]+/, '').trim())
    .filter((l) => l.length > 20)
    .slice(0, maxResults);

  if (citations.length > 0) {
    return citations.slice(0, maxResults).map((url, idx) => ({
      title: `Perplexity Sonar Citation ${idx + 1}`,
      url,
      snippet: facts[idx] ?? content.slice(0, 500),
      facts: facts[idx] ? [facts[idx]] : [],
    }));
  }

  return [
    {
      title: `Perplexity Sonar Synthesis: ${query.slice(0, 64)}`,
      url: 'https://www.perplexity.ai/search?q=' + encodeURIComponent(query),
      snippet: content.slice(0, 800),
      facts: facts.slice(0, 3),
    },
  ];
}

async function runXaiSearch(query: string, maxResults: number, signal?: AbortSignal) {
  const key = getResolvedApiKey('xai')!;
  const res = await fetchWithTimeout(
    'https://api.x.ai/v1/responses',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model: 'grok-4.7',
        input: `Conduct a concise factual web search for: "${query}". Provide ${maxResults} verifiable bullet points with dates and figures.`,
        tools: [{ type: 'web_search' }],
      }),
    },
    14_000,
    signal,
  );
  throwIfHttpError('xai', res);
  const data = (await res.json()) as {
    output_text?: string;
    output?: Array<{
      content?: Array<{
        text?: string;
        annotations?: Array<{ type?: string; url?: string; title?: string }>;
      }>;
    }>;
  };

  const annotations: Array<{ url: string; title: string }> = [];
  let collectedText = data.output_text ?? '';
  for (const item of data.output ?? []) {
    for (const part of item.content ?? []) {
      if (!collectedText && part.text) collectedText += part.text + '\n';
      for (const ann of part.annotations ?? []) {
        if (ann.url && !annotations.some((a) => a.url === ann.url)) {
          annotations.push({ url: ann.url, title: ann.title || ann.url });
        }
      }
    }
  }

  const facts = collectedText
    .split('\n')
    .map((l) => l.replace(/^[-*•\d.)\s]+/, '').trim())
    .filter((l) => l.length > 20)
    .slice(0, maxResults);

  if (annotations.length > 0) {
    return annotations.slice(0, maxResults).map((ann, idx) => ({
      title: ann.title,
      url: ann.url,
      snippet: facts[idx] ?? collectedText.slice(0, 500),
      facts: facts[idx] ? [facts[idx]] : [],
    }));
  }

  return [
    {
      title: `xAI Web Search Synthesis: ${query.slice(0, 64)}`,
      url: 'https://x.ai',
      snippet: collectedText.trim().slice(0, 800),
      facts: facts.slice(0, 3),
    },
  ];
}

const GROUNDING_MODEL_CASCADE = [
  'gemini-3.1-flash-lite',
  'gemini-2.5-flash',
  'gemini-4-hydrogen',
];

async function runGoogleSearchGrounding(
  query: string,
  maxResults: number,
  preferredModel?: string,
  signal?: AbortSignal,
) {
  if (!isProviderConfigured('google_search')) {
    throw new Error('GEMINI_API_KEY is not configured in server Secrets.');
  }
  const ai = getGeminiClient();

  const rawCandidates = [
    preferredModel && preferredModel.startsWith('gemini-') ? preferredModel : undefined,
    ...GROUNDING_MODEL_CASCADE,
  ].filter((m): m is string => Boolean(m));

  const deduped = Array.from(new Set(rawCandidates));
  const candidates = deduped.filter((m) => !isGeminiModelExhausted(m));
  if (candidates.length === 0) {
    throw new DailyQuotaExhaustedError(
      'google_search',
      'All Gemini grounding models reached daily quota; using configured external search providers.',
    );
  }

  let lastErr: unknown;
  let allDailyExhausted = true;

  for (const model of candidates) {
    if (signal?.aborted) {
      throw Object.assign(new Error('Google Search grounding aborted.'), { name: 'AbortError' });
    }
    try {
      const response = await ai.models.generateContent({
        model,
        contents: `Conduct a fast, concrete factual web search for: "${query}". Provide ${maxResults} distinct factual bullet points with concrete figures, years, and source institutions.`,
        config: {
          tools: [{ googleSearch: {} }],
          ...(signal ? { abortSignal: signal } : {}),
          systemInstruction:
            'You are a high-speed precision research retriever. Return concise, verifiable factual findings grounded strictly in Google Search results with concrete numbers and dates.',
        },
      });

      const text = (response.text ?? '').trim();
      const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];

      const facts = text
        .split('\n')
        .map((l) => l.replace(/^[-*•\d.)\s]+/, '').trim())
        .filter((l) => l.length > 20)
        .slice(0, maxResults);

      const webChunks = chunks
        .map((c) => c.web)
        .filter((w): w is { uri?: string; title?: string } => Boolean(w && w.uri));

      if (webChunks.length > 0) {
        return webChunks.slice(0, maxResults).map((w, idx) => ({
          title: w.title || `Grounded Source ${idx + 1}`,
          url: w.uri || '',
          snippet: facts[idx] ?? text.slice(0, 460),
          facts: facts[idx] ? [facts[idx]] : [],
        }));
      }

      return [
        {
          title: `Google Search Grounded Synthesis: ${query.slice(0, 64)}`,
          url: 'https://www.google.com/search?q=' + encodeURIComponent(query),
          snippet: text.slice(0, 800),
          facts: facts.slice(0, 3),
        },
      ];
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (isDailyQuotaErrorMessage(msg)) {
        markGeminiModelExhausted(model);
        continue;
      }
      allDailyExhausted = false;

      if (/429|404|403|400|not found|not supported|RESOURCE_EXHAUSTED/i.test(msg)) {
        continue;
      }
      throw err;
    }
  }

  if (allDailyExhausted) {
    throw new DailyQuotaExhaustedError(
      'google_search',
      'Gemini daily free-tier grounding quota exhausted across available models.',
    );
  }
  throw lastErr instanceof Error ? lastErr : new Error('Google Search Grounding failed.');
}

async function invokeProviderAdapter(
  id: ResearchProviderId,
  query: string,
  maxResults: number,
  signal?: AbortSignal,
  preferredGroundingModel?: string,
) {
  const start = Date.now();
  try {
    let results;
    switch (id) {
      case 'context_dev':
        results = await runContextDevSearch(query, maxResults, signal);
        break;
      case 'tavily':
        results = await runTavilySearch(query, maxResults, signal);
        break;
      case 'perplexity':
        results = await runPerplexitySearch(query, maxResults, signal);
        break;
      case 'xai':
        results = await runXaiSearch(query, maxResults, signal);
        break;
      case 'tinyfish':
        results = await runTinyFishSearch(query, maxResults, signal);
        break;
      case 'brave':
        results = await runBraveSearch(query, maxResults, signal);
        break;
      case 'exa':
        results = await runExaSearch(query, maxResults, signal);
        break;
      case 'firecrawl':
        results = await runFirecrawlSearch(query, maxResults, signal);
        break;
      case 'google_search':
        results = await runGoogleSearchGrounding(query, maxResults, preferredGroundingModel, signal);
        break;
      case 'openalex':
      case 'arxiv':
      case 'pubmed':
      case 'crossref': {
        const papers = await runAcademicSearchProvider(id as AcademicProviderId, query, maxResults, signal);
        results = papers.map((p) => ({
          title: p.title,
          url: p.url,
          snippet: p.abstract.slice(0, 900),
          publishedDate: p.publishedDate,
          facts: [
            `${p.authors.slice(0, 3).join(', ')}${p.authors.length > 3 ? ' et al.' : ''}${p.publicationYear ? ` (${p.publicationYear})` : ''}${p.venue ? ` · ${p.venue}` : ''}${typeof p.citationCount === 'number' && p.citationCount > 0 ? ` · ${p.citationCount} citations` : ''}${p.doi ? ` · DOI: ${p.doi}` : ''}`.trim(),
            p.abstract.slice(0, 340),
          ].filter(Boolean),
          doi: p.doi,
          authors: p.authors,
          venue: p.venue,
          publicationYear: p.publicationYear,
          citationCount: p.citationCount,
          openAlexId: p.openAlexId,
          arxivId: p.arxivId,
          pmid: p.pmid,
          isOpenAccess: p.isOpenAccess,
          isRetracted: p.isRetracted,
          referencedWorkIds: p.referencedWorkIds,
        }));
        break;
      }
    }
    const latencyMs = Date.now() - start;
    providerMetrics.set(id, { lastLatencyMs: latencyMs, lastError: undefined });
    return { results, latencyMs };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (err instanceof DailyQuotaExhaustedError) {

      providerMetrics.set(id, { lastLatencyMs: Date.now() - start, lastError: msg });
      throw err;
    }
    if (err instanceof ProviderRateLimitError) {
      researchScheduler.markRateLimited(id, err.retryAfterMs);
    } else if (/429|rate.?limit/i.test(msg) && !isDailyQuotaErrorMessage(msg)) {
      researchScheduler.markRateLimited(id, 60_000);
    }
    providerMetrics.set(id, { lastLatencyMs: Date.now() - start, lastError: msg });
    throw err;
  }
}

const searchQueryCache = new FastCoalescingCache<SearchQueryResult>({
  maxEntries: 300,
  ttlMs: 5 * 60_000,
});

export function clearSearchQueryCache(): void {
  searchQueryCache.clear();
}

function buildSearchCacheKey(
  provider: ProviderRoutingMode,
  query: string,
  maxResults: number,
): string {
  return `${provider}::${maxResults}::${query.toLowerCase().replace(/\s+/g, ' ').trim()}`;
}

function decodeDdgRedirectUrl(rawHref: string): string {
  const cleaned = decodeHtmlEntities(rawHref.trim());
  if (!cleaned) return '';
  try {
    const full = cleaned.startsWith('//') ? `https:${cleaned}` : cleaned;
    const parsed = new URL(full);
    if (parsed.hostname.includes('duckduckgo.com')) {
      const uddg = parsed.searchParams.get('uddg');
      if (uddg) return decodeURIComponent(uddg);
    }
    return parsed.toString();
  } catch {
    return '';
  }
}

function stripHtmlTags(raw: string): string {
  return decodeHtmlEntities(raw.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

export async function runKeylessWebFallbackSearch(
  query: string,
  maxResults: number,
  signal?: AbortSignal,
): Promise<SearchQueryResult['results']> {
  const collected: SearchQueryResult['results'] = [];
  const seenUrls = new Set<string>();

  const pushUnique = (item: SearchQueryResult['results'][number]) => {
    if (!item.url || !isSafeExternalUrl(item.url)) return;
    const key = item.url.replace(/\/+$/, '').toLowerCase();
    if (seenUrls.has(key)) return;
    seenUrls.add(key);
    collected.push(item);
  };

  try {
    const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    const res = await fetchWithTimeout(
      ddgUrl,
      {
        method: 'GET',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      },
      10_000,
      signal,
    );
    if (res.ok) {
      const html = await res.text();
      const blocks = html.split(/class="result\b[^"]*"/i).slice(1);
      for (const block of blocks) {
        if (collected.length >= maxResults) break;
        const linkMatch = block.match(/<a\b[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i)
          ?? block.match(/<a\b[^>]*href="([^"]+)"[^>]*class="[^"]*result__a[^"]*"[^>]*>([\s\S]*?)<\/a>/i);
        if (!linkMatch) continue;
        const resolvedUrl = decodeDdgRedirectUrl(linkMatch[1]);
        const title = stripHtmlTags(linkMatch[2]);
        const snipMatch = block.match(/class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|span)>/i);
        const snippet = snipMatch ? stripHtmlTags(snipMatch[1]).slice(0, 800) : '';
        if (resolvedUrl && title) {
          pushUnique({
            title,
            url: resolvedUrl,
            snippet: snippet || title,
            facts: snippet ? [snippet.slice(0, 280)] : [],
          });
        }
      }
    }
  } catch {
  }

  if (collected.length < maxResults) {
    try {
      const remaining = maxResults - collected.length;
      const wikiUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=${Math.min(remaining + 2, 8)}&utf8=1&format=json`;
      const res = await fetchWithTimeout(
        wikiUrl,
        {
          method: 'GET',
          headers: {
            'User-Agent': 'CouncilResearchStudio/2.0 (https://github.com/council-research)',
            Accept: 'application/json',
          },
        },
        9_000,
        signal,
      );
      if (res.ok) {
        const data = (await res.json()) as {
          query?: {
            search?: Array<{ title?: string; snippet?: string; timestamp?: string }>;
          };
        };
        for (const item of data.query?.search ?? []) {
          if (collected.length >= maxResults) break;
          const title = (item.title ?? '').trim();
          if (!title) continue;
          const url = `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`;
          const snippet = stripHtmlTags(item.snippet ?? '').slice(0, 800);
          pushUnique({
            title: `${title} — Wikipedia`,
            url,
            snippet: snippet || title,
            publishedDate: item.timestamp ? item.timestamp.slice(0, 10) : undefined,
            facts: snippet ? [snippet.slice(0, 280)] : [],
          });
        }
      }
    } catch {
    }
  }

  return collected.slice(0, maxResults);
}

export async function executeResearchSearch(params: {
  query: string;
  provider?: ProviderRoutingMode;
  policy?: ProviderRoutingPolicy;
  maxResults?: number;
  preferredGroundingModel?: string;
  signal?: AbortSignal;
  bypassCache?: boolean;
  onRateWait?: (info: { provider: ResearchProviderId; waitMs: number; reason: string }) => void;
}): Promise<SearchQueryResult> {
  const query = params.query.trim();
  if (!query) {
    throw new Error('Search query cannot be empty.');
  }
  const rawMax = Number(params.maxResults ?? 5);
  const maxResults = Math.min(Math.max(Number.isFinite(rawMax) ? Math.floor(rawMax) : 5, 1), 100);
  const policy: ProviderRoutingPolicy = params.policy ?? {
    mode: params.provider ?? 'auto',
    enabledProviders: [
      'google_search',
      'context_dev',
      'tavily',
      'perplexity',
      'xai',
      'tinyfish',
      'brave',
      'exa',
      'firecrawl',
    ],
    fallbackToGoogleSearch: true,
  };

  const configuredMap = getConfiguredProvidersMap();
  const requestedProvider: ProviderRoutingMode = params.provider ?? policy.mode;
  const cacheKey = buildSearchCacheKey(requestedProvider, query, maxResults);

  if (params.signal?.aborted) {
    const abortErr = new Error('Research search aborted.');
    abortErr.name = 'AbortError';
    throw abortErr;
  }

  const sharedPromise = searchQueryCache.getOrFetch(
    cacheKey,
    async (): Promise<SearchQueryResult> => {
      const pool =
        requestedProvider !== 'auto'
          ? configuredMap[requestedProvider]
            ? [requestedProvider]
            : policy.fallbackToGoogleSearch && configuredMap.google_search
              ? (['google_search'] as ResearchProviderId[])
              : [requestedProvider]
          : getActiveParallelPool(policy, configuredMap);

      const preferred =
        requestedProvider === 'auto'
          ? selectAutoProvider(query, policy, configuredMap)
          : requestedProvider;

      let fallbackUsed =
        requestedProvider !== 'auto' && !configuredMap[requestedProvider] && pool[0] === 'google_search';
      let fallbackReason = fallbackUsed
        ? `${requestedProvider} API key not set in Secrets; routed to Google Search Grounding.`
        : undefined;

      const failedThisQuery = new Set<ResearchProviderId>();
      let lastError: unknown;

      for (let attempt = 0; attempt < Math.max(2, pool.length + 1); attempt += 1) {
        const remainingCandidates = pool.filter((p) => !failedThisQuery.has(p));
        if (remainingCandidates.length === 0) {
          break;
        }

        const chosen = await researchScheduler.acquireWithWait(remainingCandidates, {
          preferred: failedThisQuery.has(preferred) ? undefined : preferred,
          preferExact: requestedProvider !== 'auto',
          onWait: params.onRateWait,
        });

        try {
          const { results, latencyMs } = await invokeProviderAdapter(
            chosen,
            query,
            maxResults,
            undefined,
            params.preferredGroundingModel,
          );
          const safeResults = results.filter((r) => !r.url || isSafeExternalUrl(r.url));
          if (safeResults.length === 0 && !isAcademicProvider(chosen)) {
            failedThisQuery.add(chosen);
            fallbackUsed = true;
            fallbackReason = `${chosen} returned 0 usable results; trying next engine.`;
            continue;
          }
          return {
            requestedProvider,
            usedProvider: chosen,
            fallbackUsed: fallbackUsed || (requestedProvider !== 'auto' && chosen !== requestedProvider),
            fallbackReason,
            latencyMs,
            query,
            results: safeResults,
          };
        } catch (err) {
          lastError = err;
          const isDailyExhausted = err instanceof DailyQuotaExhaustedError;
          const isRateErr =
            !isDailyExhausted &&
            (err instanceof ProviderRateLimitError ||
              (err instanceof Error &&
                /429|rate.?limit/i.test(err.message) &&
                !isDailyQuotaErrorMessage(err.message)));

          if (isRateErr) {
            const hasOtherProvider = pool.some((p) => p !== chosen && !failedThisQuery.has(p));
            if (hasOtherProvider) {
              failedThisQuery.add(chosen);
              fallbackUsed = true;
              fallbackReason = `${chosen} hit rate limit; spilled over in parallel.`;
              continue;
            }
            failedThisQuery.add(chosen);
            fallbackUsed = true;
            fallbackReason = `${chosen} hit rate limit; escalating to keyless web fallback.`;
            break;
          }

          failedThisQuery.add(chosen);
          fallbackUsed = true;
          fallbackReason = `${chosen} unavailable (${err instanceof Error ? err.message.slice(0, 140) : 'error'}); switched engine.`;

          if (failedThisQuery.size >= pool.length) {
            if (
              !pool.includes('google_search') &&
              policy.fallbackToGoogleSearch &&
              configuredMap.google_search
            ) {
              pool.push('google_search');
              continue;
            }
            break;
          }
        } finally {
          researchScheduler.release(chosen);
        }
      }

      if (!isAcademicProvider(requestedProvider)) {
        const fallbackStart = Date.now();
        const keylessResults = await runKeylessWebFallbackSearch(query, maxResults, undefined);
        if (keylessResults.length > 0) {
          return {
            requestedProvider,
            usedProvider: 'context_dev',
            fallbackUsed: true,
            fallbackReason:
              fallbackReason ||
              'Primary web search engines unavailable; grounded via built-in keyless web fallback (DuckDuckGo + Wikipedia).',
            latencyMs: Date.now() - fallbackStart,
            query,
            results: keylessResults,
          };
        }
      }

      throw lastError instanceof Error ? lastError : new Error('All research providers failed.');
    },
    { bypassCache: params.bypassCache },
  );

  const callerSignal = params.signal;
  if (!callerSignal) {
    return sharedPromise;
  }
  return new Promise<SearchQueryResult>((resolve, reject) => {
    if (callerSignal.aborted) {
      const abortErr = new Error('Research search aborted.');
      abortErr.name = 'AbortError';
      reject(abortErr);
      return;
    }
    const onAbort = () => {
      const abortErr = new Error('Research search aborted.');
      abortErr.name = 'AbortError';
      reject(abortErr);
    };
    callerSignal.addEventListener('abort', onAbort, { once: true });
    sharedPromise.then(
      (val) => {
        callerSignal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        callerSignal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

export interface ParallelBatchTask {
  id: string;
  query: string;
  branchId?: string;
  assignedScout?: string;
  preferredProvider?: ResearchProviderId;
  maxResults?: number;
}

export interface ParallelBatchOutcome {
  task: ParallelBatchTask;
  result?: SearchQueryResult;
  error?: string;
}

export async function executeParallelResearchBatch(params: {
  tasks: ParallelBatchTask[];
  policy: ProviderRoutingPolicy;
  preferredGroundingModel?: string;
  signal?: AbortSignal;
  maxConcurrency?: number;
  onTaskComplete?: (outcome: ParallelBatchOutcome, completedCount: number, totalCount: number) => void;
  onRateWait?: (info: { provider: ResearchProviderId; waitMs: number; reason: string }) => void;
}): Promise<ParallelBatchOutcome[]> {
  const { tasks, policy, signal, preferredGroundingModel } = params;
  if (tasks.length === 0) return [];

  const pool = getActiveParallelPool(policy);
  const totalPoolConcurrency = pool.reduce(
    (sum, id) => sum + researchScheduler.getPolicy(id).maxConcurrent,
    0,
  );
  const workerCount = Math.min(
    tasks.length,
    params.maxConcurrency ?? Math.max(4, Math.min(10, totalPoolConcurrency)),
  );

  const outcomes: ParallelBatchOutcome[] = new Array(tasks.length);
  let cursor = 0;
  let completed = 0;

  const worker = async () => {
    while (cursor < tasks.length) {
      if (signal?.aborted) return;
      const idx = cursor;
      cursor += 1;
      const task = tasks[idx];
      try {
        const taskProvider: ProviderRoutingMode =
          task.preferredProvider &&
          (isAcademicProvider(task.preferredProvider) || policy.mode === 'auto')
            ? task.preferredProvider
            : policy.mode === 'auto'
              ? 'auto'
              : policy.mode;
        const result = await executeResearchSearch({
          query: task.query,
          provider: taskProvider,
          policy,
          maxResults: task.maxResults ?? 5,
          preferredGroundingModel,
          signal,
          onRateWait: params.onRateWait,
        });
        outcomes[idx] = { task, result };
      } catch (err) {
        outcomes[idx] = {
          task,
          error: err instanceof Error ? err.message : String(err),
        };
      }
      completed += 1;
      params.onTaskComplete?.(outcomes[idx], completed, tasks.length);
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return outcomes.filter(Boolean);
}

export interface DeepPageInspection {
  url: string;
  fullTextExcerpt?: string;
  pageWordCount?: number;
  imageUrl?: string;
  imageCaption?: string;
}

const IMAGE_REJECT_PATTERN =
  /(logo|icon|favicon|avatar|sprite|badge|button|pixel|tracker|analytics|adserver|doubleclick|blank|spacer|placeholder|1x1|gravatar|emoji|social-share)/i;

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = Number(n);
      return Number.isFinite(code) && code > 31 && code < 127 ? String.fromCharCode(code) : ' ';
    });
}

function resolveCandidateImageUrl(rawSrc: string, baseUrl: string): string | null {
  const cleaned = decodeHtmlEntities(rawSrc.trim());
  if (!cleaned || cleaned.startsWith('data:') || cleaned.startsWith('blob:')) return null;
  try {
    const resolved = new URL(cleaned, baseUrl);
    if (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') return null;
    if (!isValidPublicDomain(resolved.hostname)) return null;
    const pathLower = resolved.pathname.toLowerCase();
    if (pathLower.endsWith('.svg') || pathLower.endsWith('.ico')) return null;
    if (IMAGE_REJECT_PATTERN.test(resolved.href)) return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

function extractAttr(tag: string, attrName: string): string | null {
  const re = new RegExp(`${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = tag.match(re);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '').trim() : null;
}

export async function deepReadPageAndImages(
  rawUrl: string,
  signal?: AbortSignal,
): Promise<DeepPageInspection> {
  if (!isSafeExternalUrl(rawUrl)) {
    return { url: rawUrl };
  }

  let currentUrl = rawUrl;
  let response: Response | null = null;

  try {
    const fetched = await safeFetchWithManualRedirects(rawUrl, {
      requirePublicDomain: true,
      maxRedirects: 3,
      timeoutMs: 6_500,
      signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; CouncilResearchBot/2.0)',
        Accept: 'text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.1',
      },
    });
    currentUrl = fetched.finalUrl;
    response = fetched.response;

    if (!response || !response.ok) {
      return { url: rawUrl };
    }

    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    const looksLikePdf =
      contentType.includes('application/pdf') ||
      /\.pdf(?:$|[?#])/i.test(currentUrl) ||
      /arxiv\.org\/pdf\//i.test(currentUrl);

    if (looksLikePdf) {
      const pdfReader = response.body?.getReader();
      if (!pdfReader) return { url: rawUrl };
      const pdfChunks: Uint8Array[] = [];
      let pdfBytes = 0;
      const MAX_PDF_BYTES = 8 * 1024 * 1024;
      while (pdfBytes < MAX_PDF_BYTES) {
        const { done, value } = await pdfReader.read();
        if (done || !value) break;
        pdfChunks.push(value);
        pdfBytes += value.byteLength;
      }
      try {
        await pdfReader.cancel();
      } catch {
        void 0;
      }
      const pdfBuf = Buffer.concat(pdfChunks.map((c) => Buffer.from(c)));
      if (pdfBuf.byteLength >= 5 && pdfBuf.subarray(0, 5).toString('ascii') === '%PDF-') {
        try {
          const extracted = await extractPdfTextForResearch(pdfBuf, 'research.pdf', 3_200);
          return {
            url: rawUrl,
            fullTextExcerpt: extracted.text.length >= 60 ? extracted.text : undefined,
            pageWordCount: extracted.wordCount > 0 ? extracted.wordCount : undefined,
          };
        } catch {
          return { url: rawUrl };
        }
      }
      return { url: rawUrl };
    }

    if (!contentType.includes('text/html') && !contentType.includes('application/xhtml')) {
      return { url: rawUrl };
    }

    const reader = response.body?.getReader();
    if (!reader) return { url: rawUrl };

    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    const MAX_BYTES = 350_000;
    while (totalBytes < MAX_BYTES) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      chunks.push(value);
      totalBytes += value.byteLength;
    }
    try {
      await reader.cancel();
    } catch {

    }

    const html = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');

    const candidates: Array<{ url: string; caption: string; score: number }> = [];

    const figureMatches = html.matchAll(/<figure\b[^>]*>([\s\S]{0,2200}?)<\/figure>/gi);
    for (const fm of figureMatches) {
      const block = fm[1];
      const imgMatch = block.match(/<img\b[^>]*>/i);
      if (!imgMatch) continue;
      const src = extractAttr(imgMatch[0], 'src') || extractAttr(imgMatch[0], 'data-src');
      if (!src) continue;
      const resolved = resolveCandidateImageUrl(src, currentUrl);
      if (!resolved) continue;
      const w = Number(extractAttr(imgMatch[0], 'width') ?? '0');
      const h = Number(extractAttr(imgMatch[0], 'height') ?? '0');
      if ((w > 0 && w < 220) || (h > 0 && h < 140)) continue;

      const capMatch = block.match(/<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/i);
      const capText = capMatch
        ? decodeHtmlEntities(capMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
        : '';
      const altText = decodeHtmlEntities(extractAttr(imgMatch[0], 'alt') ?? '').trim();
      const caption = (capText || altText).slice(0, 200);
      if (caption.length >= 12) {
        candidates.push({ url: resolved, caption, score: 100 });
      }
    }

    const metaTags = html.matchAll(/<meta\b[^>]*>/gi);
    let ogTitle = '';
    for (const mm of metaTags) {
      const tag = mm[0];
      const prop = (extractAttr(tag, 'property') || extractAttr(tag, 'name') || '').toLowerCase();
      const content = extractAttr(tag, 'content');
      if (!content) continue;
      if (prop === 'og:title' && !ogTitle) {
        ogTitle = decodeHtmlEntities(content).trim();
      }
      if (prop === 'og:image' || prop === 'twitter:image') {
        const resolved = resolveCandidateImageUrl(content, currentUrl);
        if (resolved) {
          candidates.push({
            url: resolved,
            caption: ogTitle || 'Published editorial figure from source document',
            score: 70,
          });
        }
      }
    }

    if (candidates.length === 0) {
      const imgTags = html.matchAll(/<img\b[^>]*>/gi);
      for (const im of imgTags) {
        const tag = im[0];
        const src = extractAttr(tag, 'src') || extractAttr(tag, 'data-src');
        const alt = decodeHtmlEntities(extractAttr(tag, 'alt') ?? '').trim();
        if (!src || alt.length < 24 || IMAGE_REJECT_PATTERN.test(alt)) continue;
        const w = Number(extractAttr(tag, 'width') ?? '0');
        const h = Number(extractAttr(tag, 'height') ?? '0');
        if ((w > 0 && w < 260) || (h > 0 && h < 150)) continue;
        const resolved = resolveCandidateImageUrl(src, currentUrl);
        if (resolved) {
          candidates.push({ url: resolved, caption: alt.slice(0, 180), score: 60 });
          if (candidates.length >= 2) break;
        }
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    const bestImage = candidates[0];

    const bodyOnly = html
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<(nav|footer|header|aside|svg|form)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');

    const mainMatch =
      bodyOnly.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i) ||
      bodyOnly.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
    const sourceSlice = mainMatch ? mainMatch[1] : bodyOnly;

    const plainText = decodeHtmlEntities(
      sourceSlice
        .replace(/<\/(p|h1|h2|h3|h4|li|tr|div|section)>/gi, '\n')
        .replace(/<[^>]+>/g, ' '),
    )
      .split('\n')
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .filter((line) => line.length >= 45 && !/^(cookie|privacy|subscribe|sign in|accept all)/i.test(line))
      .join(' ');

    const words = plainText ? plainText.split(/\s+/).filter(Boolean) : [];
    const fullTextExcerpt =
      plainText.length >= 120 ? plainText.slice(0, 1_650).trim() : undefined;

    return {
      url: rawUrl,
      fullTextExcerpt,
      pageWordCount: words.length > 0 ? words.length : undefined,
      imageUrl: bestImage?.url,
      imageCaption: bestImage?.caption,
    };
  } catch {
    return { url: rawUrl };
  }
}

export async function batchFetchPagesViaTinyFetch(
  rawUrls: string[],
  signal?: AbortSignal,
): Promise<Map<string, DeepPageInspection>> {
  const out = new Map<string, DeepPageInspection>();
  if (!isProviderConfigured('tinyfish') || rawUrls.length === 0) {
    return out;
  }

  const safeUrls = Array.from(new Set(rawUrls.filter((u) => isSafeExternalUrl(u)))).slice(0, 20);
  if (safeUrls.length === 0) return out;

  const key = getResolvedApiKey('tinyfish')!;
  const BATCH_SIZE = 8;

  for (let i = 0; i < safeUrls.length; i += BATCH_SIZE) {
    if (signal?.aborted) break;
    const batch = safeUrls.slice(i, i + BATCH_SIZE);
    try {
      const res = await fetchWithTimeout(
        'https://api.fetch.tinyfish.ai',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-API-Key': key,
          },
          body: JSON.stringify({ urls: batch }),
        },
        14_000,
        signal,
      );
      if (!res.ok) continue;
      const data = (await res.json()) as Record<string, unknown>;
      const items = (data.results ?? data.data ?? data.pages ?? []) as Array<Record<string, unknown>>;
      for (const item of items) {
        const u = String(item.url ?? '').trim();
        const text = String(item.markdown ?? item.text ?? item.content ?? '')
          .replace(/\s+/g, ' ')
          .trim();
        if (!u || text.length < 120) continue;
        const words = text.split(/\s+/).filter(Boolean);
        out.set(u, {
          url: u,
          fullTextExcerpt: text.slice(0, 1_850).trim(),
          pageWordCount: words.length,
        });
      }
    } catch {

    }
  }

  return out;
}

export async function executeUrlExtract(params: {
  url: string;
  provider?: ResearchProviderId;
}): Promise<{
  url: string;
  usedProvider: ResearchProviderId;
  title: string;
  markdown: string;
  latencyMs: number;
}> {
  await assertSafeResolvedUrl(params.url, { requirePublicDomain: true });
  const start = Date.now();

  if (params.provider === 'tinyfish' && isProviderConfigured('tinyfish')) {
    const res = await fetchWithTimeout('https://api.fetch.tinyfish.ai', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': getResolvedApiKey('tinyfish')!,
      },
      body: JSON.stringify({ urls: [params.url] }),
    });
    if (res.ok) {
      const data = (await res.json()) as Record<string, unknown>;
      const first = (
        Array.isArray(data.results) ? data.results[0] : data
      ) as Record<string, unknown> | undefined;
      if (first) {
        return {
          url: params.url,
          usedProvider: 'tinyfish',
          title: String(first.title ?? params.url),
          markdown: String(first.markdown ?? first.content ?? first.text ?? '').slice(0, 4000),
          latencyMs: Date.now() - start,
        };
      }
    }
  }

  if (params.provider === 'firecrawl' && isProviderConfigured('firecrawl')) {
    const res = await fetchWithTimeout('https://api.firecrawl.dev/v1/scrape', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${getResolvedApiKey('firecrawl')!}`,
      },
      body: JSON.stringify({ url: params.url, formats: ['markdown'] }),
    });
    if (res.ok) {
      const data = (await res.json()) as { data?: { markdown?: string; metadata?: { title?: string } } };
      return {
        url: params.url,
        usedProvider: 'firecrawl',
        title: data.data?.metadata?.title ?? params.url,
        markdown: (data.data?.markdown ?? '').slice(0, 4000),
        latencyMs: Date.now() - start,
      };
    }
  }

  if (params.provider === 'context_dev') {
    if (!isSafeExternalUrl(params.url)) {
      return {
        url: params.url,
        usedProvider: 'context_dev',
        title: params.url,
        markdown: '',
        latencyMs: 0,
      };
    }
    const readerUrl = `https://r.context.dev/${params.url}`;
    const headers: Record<string, string> = {
      Accept: 'text/markdown, text/plain, application/json;q=0.8',
      'User-Agent': 'CouncilResearchStudio/2.0',
    };
    const optionalKey = process.env.CONTEXT_DEV_API_KEY?.trim();
    if (optionalKey) {
      headers.Authorization = `Bearer ${optionalKey}`;
    }
    try {
      const res = await fetchWithTimeout(readerUrl, { method: 'GET', headers }, 12_000);
      if (res.status === 429) {
        const retryMs = parseRateLimitResetMs(
          res.headers.get('retry-after'),
          res.headers.get('x-ratelimit-reset'),
        );
        researchScheduler.markRateLimited('context_dev', retryMs);
      } else if (res.ok) {
        if (res.headers.get('x-ratelimit-remaining')?.trim() === '0') {
          researchScheduler.markRateLimited(
            'context_dev',
            parseRateLimitResetMs(res.headers.get('retry-after'), res.headers.get('x-ratelimit-reset')),
          );
        }
        const rawText = (await res.text()).trim();
        if (rawText.length > 0) {
          const headingMatch = rawText.match(/^#\s+(.+)$/m);
          return {
            url: params.url,
            usedProvider: 'context_dev',
            title: headingMatch?.[1]?.trim() || params.url,
            markdown: rawText.slice(0, 4000),
            latencyMs: Date.now() - start,
          };
        }
      }
    } catch {

    }
  }

  if (!isProviderConfigured('google_search')) {
    const inspected = await deepReadPageAndImages(params.url);
    if (inspected.fullTextExcerpt) {
      return {
        url: params.url,
        usedProvider: 'context_dev',
        title: params.url,
        markdown: inspected.fullTextExcerpt.slice(0, 4000),
        latencyMs: Date.now() - start,
      };
    }
    throw new Error('GEMINI_API_KEY is not configured and direct HTML extraction returned no readable text.');
  }

  const ai = getGeminiClient();
  const candidates = GROUNDING_MODEL_CASCADE.filter((m) => !isGeminiModelExhausted(m));
  const model = candidates[0] ?? 'gemini-3.1-flash-lite';
  const response = await ai.models.generateContent({
    model,
    contents: `Extract the key verifiable facts, dates, and primary claims from ${params.url} as clean structured bullet points.`,
    config: {
      tools: [{ urlContext: {} }],
    },
  });
  return {
    url: params.url,
    usedProvider: 'google_search',
    title: params.url,
    markdown: (response.text ?? '').slice(0, 4000),
    latencyMs: Date.now() - start,
  };
}

export interface IterativeDiscoveryMeshResult {
  discovery: IterativeDiscoveryResult;
  searchResult: SearchQueryResult;
}

function mapDiscoveredPaperToMeshItem(paper: DiscoveredPaper): SearchQueryResult['results'][number] {
  const bestPassages = paper.topPassages.map((p) => p.text.slice(0, 320));
  const snippetSource =
    bestPassages[0] || paper.abstract || `${paper.title} (${paper.venue ?? paper.primaryProvider})`;
  const facts = bestPassages.length > 0
    ? bestPassages.slice(0, 3)
    : paper.abstract
      ? [paper.abstract.slice(0, 320)]
      : [];

  return {
    title: paper.title,
    url: paper.openAccessUrl || paper.url,
    snippet: snippetSource.slice(0, 900),
    publishedDate:
      paper.publishedDate ?? (paper.publicationYear ? String(paper.publicationYear) : undefined),
    facts,
    doi: paper.doi,
    authors: paper.authors,
    venue: paper.venue,
    publicationYear: paper.publicationYear,
    citationCount: paper.citationCount,
    openAlexId: paper.openAlexId,
    arxivId: paper.arxivId,
    pmid: paper.pmid,
    isOpenAccess: paper.isOpenAccess,
    isRetracted: paper.isRetracted,
    referencedWorkIds: paper.referencedIds,
  };
}

export async function executeIterativeAcademicDiscovery(
  query: string,
  options: IterativeDiscoveryOptions = {},
): Promise<IterativeDiscoveryMeshResult> {
  const start = Date.now();
  const discovery = await runIterativeDiscovery(query, options);
  const latencyMs = Date.now() - start;

  const searchResult: SearchQueryResult = {
    requestedProvider: 'openalex',
    usedProvider: 'openalex',
    fallbackUsed: false,
    latencyMs,
    query: discovery.prompt,
    results: discovery.papers.map(mapDiscoveredPaperToMeshItem),
  };

  return {
    discovery,
    searchResult,
  };
}

export {
  exportDiscoveryReplayManifest,
  replayDiscoveryRun,
  type DiscoveryReplayExecutor,
  type DiscoveryReplayManifest,
  type DiscoveryReplayVerificationResult,
  type IterativeDiscoveryOptions,
  type IterativeDiscoveryResult,
};
