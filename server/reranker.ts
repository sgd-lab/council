import { tokenizeForBm25 } from '../src/council/ragCore';

export type RerankerProviderId = 'auto' | 'cohere' | 'jina' | 'voyage' | 'onnx' | 'local';

export interface RerankCandidate {
  id: string;
  text: string;
  title?: string;
  sectionHeading?: string;
  baseScore?: number;
  vectorScore?: number;
  lexicalScore?: number;
}

export interface RerankScoredItem {
  id: string;
  index: number;
  rerankScore: number;
  finalScore: number;
}

export interface RerankOptions {
  provider?: RerankerProviderId;
  model?: string;
  apiKey?: string;
  topK?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  blendWeight?: number;
  fetchImpl?: typeof fetch;
}

export interface RerankResult {
  provider: Exclude<RerankerProviderId, 'auto'>;
  model: string;
  items: RerankScoredItem[];
  fallbackUsed: boolean;
}

const DEFAULT_MODELS: Record<'cohere' | 'jina' | 'voyage' | 'onnx' | 'local', string> = {
  cohere: 'rerank-v3.5',
  jina: 'jina-reranker-v2-base-multilingual',
  voyage: 'rerank-2',
  onnx: 'Xenova/ms-marco-MiniLM-L-6-v2',
  local: 'local-cross-feature-v1',
};

function normalizeText(raw: string): string {
  return raw.toLowerCase().replace(/\s+/g, ' ').trim();
}

function extractNumericTokens(raw: string): string[] {
  const matches = raw.toLowerCase().match(/\b\d+(?:\.\d+)?(?:%|ms\/cm|kwh|mwh|gw|mw|kg|mg|nm|mm|cm|km|usd|\$)?\b/g);
  return matches ? Array.from(new Set(matches)) : [];
}

function extractBigrams(tokens: string[]): string[] {
  if (tokens.length < 2) return [];
  const out: string[] = [];
  for (let i = 0; i < tokens.length - 1; i += 1) {
    out.push(`${tokens[i]} ${tokens[i + 1]}`);
  }
  return out;
}

function computeProximityScore(queryTokens: string[], docTokens: string[]): number {
  if (queryTokens.length < 2 || docTokens.length === 0) return 0;
  const querySet = new Set(queryTokens);
  const positions = new Map<string, number[]>();
  for (let i = 0; i < docTokens.length; i += 1) {
    const tok = docTokens[i];
    if (querySet.has(tok)) {
      let arr = positions.get(tok);
      if (!arr) {
        arr = [];
        positions.set(tok, arr);
      }
      if (arr.length < 16) arr.push(i);
    }
  }
  const presentKeys = Array.from(positions.keys());
  if (presentKeys.length < 2) return 0;

  let minPairDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < presentKeys.length; i += 1) {
    const posA = positions.get(presentKeys[i])!;
    for (let j = i + 1; j < presentKeys.length; j += 1) {
      const posB = positions.get(presentKeys[j])!;
      let a = 0;
      let b = 0;
      while (a < posA.length && b < posB.length) {
        const d = Math.abs(posA[a] - posB[b]);
        if (d < minPairDist) minPairDist = d;
        if (posA[a] < posB[b]) a += 1;
        else b += 1;
      }
    }
  }

  if (!Number.isFinite(minPairDist) || minPairDist <= 0) return 0;
  return 1 / (1 + Math.log2(minPairDist));
}

export function rerankLocalSync(
  query: string,
  candidates: RerankCandidate[],
  options: { topK?: number; blendWeight?: number } = {},
): RerankResult {
  if (candidates.length === 0) {
    return {
      provider: 'local',
      model: DEFAULT_MODELS.local,
      items: [],
      fallbackUsed: false,
    };
  }

  const blendWeight = Math.min(1, Math.max(0, options.blendWeight ?? 0.55));
  const topK = options.topK ? Math.max(1, Math.min(candidates.length, options.topK)) : candidates.length;

  const queryNorm = normalizeText(query);
  const queryTokens = tokenizeForBm25(query);
  const uniqueQueryTokens = Array.from(new Set(queryTokens));
  const queryBigrams = extractBigrams(queryTokens);
  const queryNumbers = extractNumericTokens(query);

  const df = new Map<string, number>();
  const docTokenLists: string[][] = new Array(candidates.length);
  const docTokenSets: Set<string>[] = new Array(candidates.length);
  const headerTokenSets: Set<string>[] = new Array(candidates.length);
  const normalizedTexts: string[] = new Array(candidates.length);

  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i];
    const combined = `${c.title ?? ''} ${c.sectionHeading ?? ''} ${c.text}`;
    normalizedTexts[i] = normalizeText(combined);
    const toks = tokenizeForBm25(combined);
    docTokenLists[i] = toks;
    const set = new Set(toks);
    docTokenSets[i] = set;
    headerTokenSets[i] = new Set(tokenizeForBm25(`${c.title ?? ''} ${c.sectionHeading ?? ''}`));
    for (const qt of uniqueQueryTokens) {
      if (set.has(qt)) {
        df.set(qt, (df.get(qt) ?? 0) + 1);
      }
    }
  }

  const nDocs = candidates.length;
  let totalIdf = 0;
  const idfWeights = new Map<string, number>();
  for (const qt of uniqueQueryTokens) {
    const freq = df.get(qt) ?? 0;
    const idf = Math.log(1 + (nDocs - freq + 0.5) / (freq + 0.5)) + 0.25;
    idfWeights.set(qt, idf);
    totalIdf += idf;
  }

  const scored: RerankScoredItem[] = new Array(candidates.length);

  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i];
    const tokSet = docTokenSets[i];
    const headSet = headerTokenSets[i];
    const normText = normalizedTexts[i];

    let matchedIdf = 0;
    let headerMatches = 0;
    for (const qt of uniqueQueryTokens) {
      if (tokSet.has(qt)) {
        matchedIdf += idfWeights.get(qt) ?? 1;
      }
      if (headSet.has(qt)) {
        headerMatches += 1;
      }
    }
    const idfCoverage = totalIdf > 0 ? matchedIdf / totalIdf : 0;
    const headerCoverage = uniqueQueryTokens.length > 0 ? headerMatches / uniqueQueryTokens.length : 0;

    let bigramHits = 0;
    for (const bg of queryBigrams) {
      if (normText.includes(bg)) bigramHits += 1;
    }
    const bigramScore = queryBigrams.length > 0 ? bigramHits / queryBigrams.length : 0;

    const proximityScore = computeProximityScore(uniqueQueryTokens, docTokenLists[i]);

    const phraseBonus = queryNorm.length >= 6 && normText.includes(queryNorm) ? 1 : 0;

    let numberScore = 0;
    if (queryNumbers.length > 0) {
      let numHits = 0;
      for (const num of queryNumbers) {
        if (normText.includes(num)) numHits += 1;
      }
      numberScore = numHits / queryNumbers.length;
    }

    const biEncoderScore = c.vectorScore ?? 0;
    const crossFeatureRaw =
      0.34 * idfCoverage +
      0.18 * bigramScore +
      0.16 * proximityScore +
      0.12 * headerCoverage +
      0.10 * phraseBonus +
      0.10 * (queryNumbers.length > 0 ? numberScore : biEncoderScore);

    const rerankScore = Number(Math.min(1, Math.max(0, crossFeatureRaw)).toFixed(4));
    const baseScore = c.baseScore ?? Math.max(c.vectorScore ?? 0, c.lexicalScore ?? 0);
    const finalScore = Number(
      Math.min(1, Math.max(0, blendWeight * rerankScore + (1 - blendWeight) * baseScore)).toFixed(4),
    );

    scored[i] = {
      id: c.id,
      index: i,
      rerankScore,
      finalScore,
    };
  }

  scored.sort((a, b) => b.finalScore - a.finalScore || b.rerankScore - a.rerankScore || a.index - b.index);

  return {
    provider: 'local',
    model: DEFAULT_MODELS.local,
    items: scored.slice(0, topK),
    fallbackUsed: false,
  };
}

function resolveApiKey(provider: 'cohere' | 'jina' | 'voyage', explicit?: string): string | undefined {
  if (explicit && explicit.trim()) return explicit.trim();
  if (provider === 'cohere') return process.env.COHERE_API_KEY?.trim() || undefined;
  if (provider === 'jina') return process.env.JINA_API_KEY?.trim() || undefined;
  return process.env.VOYAGE_API_KEY?.trim() || undefined;
}

export function detectConfiguredRerankerProvider(explicit?: RerankerProviderId): Exclude<RerankerProviderId, 'auto'> {
  const envPref = (process.env.RERANKER_PROVIDER?.trim().toLowerCase() ?? '') as RerankerProviderId;
  const requested = explicit && explicit !== 'auto' ? explicit : envPref && envPref !== 'auto' ? envPref : 'auto';
  if (requested !== 'auto') return requested;
  if (process.env.COHERE_API_KEY?.trim()) return 'cohere';
  if (process.env.JINA_API_KEY?.trim()) return 'jina';
  if (process.env.VOYAGE_API_KEY?.trim()) return 'voyage';
  return 'local';
}

async function fetchJsonWithAbort<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParentAbort = () => controller.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });
  try {
    const res = await fetchImpl(url, { ...init, signal: controller.signal });
    if (!res.ok) {
      throw new Error(`Reranker HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

function buildFinalItemsFromScores(
  candidates: RerankCandidate[],
  scoreByIndex: Map<number, number>,
  topK: number,
  blendWeight: number,
): RerankScoredItem[] {
  const out: RerankScoredItem[] = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i];
    const rawRerank = scoreByIndex.get(i);
    if (rawRerank === undefined) continue;
    const rerankScore = Number(Math.min(1, Math.max(0, rawRerank)).toFixed(4));
    const baseScore = c.baseScore ?? Math.max(c.vectorScore ?? 0, c.lexicalScore ?? 0);
    const finalScore = Number(
      Math.min(1, Math.max(0, blendWeight * rerankScore + (1 - blendWeight) * baseScore)).toFixed(4),
    );
    out.push({
      id: c.id,
      index: i,
      rerankScore,
      finalScore,
    });
  }
  out.sort((a, b) => b.finalScore - a.finalScore || b.rerankScore - a.rerankScore || a.index - b.index);
  return out.slice(0, topK);
}

async function rerankViaCohere(
  query: string,
  candidates: RerankCandidate[],
  apiKey: string,
  model: string,
  topK: number,
  timeoutMs: number,
  blendWeight: number,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<RerankResult> {
  const documents = candidates.map((c) => `${c.title ? `${c.title}\n` : ''}${c.sectionHeading ? `${c.sectionHeading}\n` : ''}${c.text}`.slice(0, 4000));
  const data = await fetchJsonWithAbort<{
    results?: Array<{ index: number; relevance_score: number }>;
  }>(
    'https://api.cohere.com/v2/rerank',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        query,
        documents,
        top_n: Math.min(candidates.length, topK),
      }),
    },
    timeoutMs,
    fetchImpl,
    signal,
  );

  const scoreMap = new Map<number, number>();
  for (const r of data.results ?? []) {
    if (Number.isInteger(r.index) && r.index >= 0 && r.index < candidates.length) {
      scoreMap.set(r.index, Number(r.relevance_score) || 0);
    }
  }
  if (scoreMap.size === 0) {
    throw new Error('Cohere rerank returned empty results');
  }
  return {
    provider: 'cohere',
    model,
    items: buildFinalItemsFromScores(candidates, scoreMap, topK, blendWeight),
    fallbackUsed: false,
  };
}

async function rerankViaJina(
  query: string,
  candidates: RerankCandidate[],
  apiKey: string,
  model: string,
  topK: number,
  timeoutMs: number,
  blendWeight: number,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<RerankResult> {
  const documents = candidates.map((c) => `${c.title ? `${c.title}\n` : ''}${c.sectionHeading ? `${c.sectionHeading}\n` : ''}${c.text}`.slice(0, 4000));
  const data = await fetchJsonWithAbort<{
    results?: Array<{ index: number; relevance_score: number }>;
  }>(
    'https://api.jina.ai/v1/rerank',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        query,
        documents,
        top_n: Math.min(candidates.length, topK),
      }),
    },
    timeoutMs,
    fetchImpl,
    signal,
  );

  const scoreMap = new Map<number, number>();
  for (const r of data.results ?? []) {
    if (Number.isInteger(r.index) && r.index >= 0 && r.index < candidates.length) {
      scoreMap.set(r.index, Number(r.relevance_score) || 0);
    }
  }
  if (scoreMap.size === 0) {
    throw new Error('Jina rerank returned empty results');
  }
  return {
    provider: 'jina',
    model,
    items: buildFinalItemsFromScores(candidates, scoreMap, topK, blendWeight),
    fallbackUsed: false,
  };
}

async function rerankViaVoyage(
  query: string,
  candidates: RerankCandidate[],
  apiKey: string,
  model: string,
  topK: number,
  timeoutMs: number,
  blendWeight: number,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<RerankResult> {
  const documents = candidates.map((c) => `${c.title ? `${c.title}\n` : ''}${c.sectionHeading ? `${c.sectionHeading}\n` : ''}${c.text}`.slice(0, 4000));
  const data = await fetchJsonWithAbort<{
    data?: Array<{ index: number; relevance_score: number }>;
  }>(
    'https://api.voyageai.com/v1/rerank',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        query,
        documents,
        top_k: Math.min(candidates.length, topK),
      }),
    },
    timeoutMs,
    fetchImpl,
    signal,
  );

  const scoreMap = new Map<number, number>();
  for (const r of data.data ?? []) {
    if (Number.isInteger(r.index) && r.index >= 0 && r.index < candidates.length) {
      scoreMap.set(r.index, Number(r.relevance_score) || 0);
    }
  }
  if (scoreMap.size === 0) {
    throw new Error('Voyage rerank returned empty results');
  }
  return {
    provider: 'voyage',
    model,
    items: buildFinalItemsFromScores(candidates, scoreMap, topK, blendWeight),
    fallbackUsed: false,
  };
}

let cachedOnnxClassifier: ((inputs: Array<{ text: string; text_pair: string }>) => Promise<Array<{ score?: number }>>) | null = null;
let cachedOnnxModelName: string | null = null;

async function rerankViaOnnx(
  query: string,
  candidates: RerankCandidate[],
  model: string,
  topK: number,
  blendWeight: number,
): Promise<RerankResult> {
  if (!cachedOnnxClassifier || cachedOnnxModelName !== model) {
    const moduleName = '@huggingface/transformers';
    const mod = (await import(moduleName)) as {
      pipeline?: (task: string, modelName: string) => Promise<(inputs: Array<{ text: string; text_pair: string }>) => Promise<Array<{ score?: number }>>>;
    };
    if (typeof mod.pipeline !== 'function') {
      throw new Error('ONNX transformers pipeline unavailable');
    }
    cachedOnnxClassifier = await mod.pipeline('text-classification', model);
    cachedOnnxModelName = model;
  }

  const pairs = candidates.map((c) => ({
    text: query.slice(0, 512),
    text_pair: `${c.title ? `${c.title} ` : ''}${c.text}`.slice(0, 1500),
  }));
  const rawOutputs = await cachedOnnxClassifier(pairs);
  const scoreMap = new Map<number, number>();
  for (let i = 0; i < candidates.length; i += 1) {
    const score = Number(rawOutputs[i]?.score ?? 0);
    scoreMap.set(i, Number.isFinite(score) ? score : 0);
  }
  return {
    provider: 'onnx',
    model,
    items: buildFinalItemsFromScores(candidates, scoreMap, topK, blendWeight),
    fallbackUsed: false,
  };
}

export async function rerankCandidates(
  query: string,
  candidates: RerankCandidate[],
  options: RerankOptions = {},
): Promise<RerankResult> {
  if (candidates.length === 0) {
    return {
      provider: 'local',
      model: DEFAULT_MODELS.local,
      items: [],
      fallbackUsed: false,
    };
  }

  const provider = detectConfiguredRerankerProvider(options.provider);
  const topK = options.topK ? Math.max(1, Math.min(candidates.length, options.topK)) : candidates.length;
  const timeoutMs = options.timeoutMs ?? 8_000;
  const blendWeight = Math.min(1, Math.max(0, options.blendWeight ?? 0.65));
  const fetchImpl = options.fetchImpl ?? fetch;

  if (provider === 'local') {
    return rerankLocalSync(query, candidates, { topK, blendWeight });
  }

  try {
    if (provider === 'cohere') {
      const apiKey = resolveApiKey('cohere', options.apiKey);
      if (!apiKey) throw new Error('COHERE_API_KEY missing');
      return await rerankViaCohere(
        query,
        candidates,
        apiKey,
        options.model || DEFAULT_MODELS.cohere,
        topK,
        timeoutMs,
        blendWeight,
        fetchImpl,
        options.signal,
      );
    }
    if (provider === 'jina') {
      const apiKey = resolveApiKey('jina', options.apiKey);
      if (!apiKey) throw new Error('JINA_API_KEY missing');
      return await rerankViaJina(
        query,
        candidates,
        apiKey,
        options.model || DEFAULT_MODELS.jina,
        topK,
        timeoutMs,
        blendWeight,
        fetchImpl,
        options.signal,
      );
    }
    if (provider === 'voyage') {
      const apiKey = resolveApiKey('voyage', options.apiKey);
      if (!apiKey) throw new Error('VOYAGE_API_KEY missing');
      return await rerankViaVoyage(
        query,
        candidates,
        apiKey,
        options.model || DEFAULT_MODELS.voyage,
        topK,
        timeoutMs,
        blendWeight,
        fetchImpl,
        options.signal,
      );
    }
    if (provider === 'onnx') {
      return await rerankViaOnnx(
        query,
        candidates,
        options.model || DEFAULT_MODELS.onnx,
        topK,
        blendWeight,
      );
    }
  } catch {
    const fallback = rerankLocalSync(query, candidates, { topK, blendWeight });
    return {
      ...fallback,
      fallbackUsed: true,
    };
  }

  return rerankLocalSync(query, candidates, { topK, blendWeight });
}
