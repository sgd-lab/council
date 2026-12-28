import { estimateTokensFromChars } from '../costLedger';

export const DEFAULT_RRF_K = 60;
export const DEFAULT_MMR_LAMBDA = 0.72;
export const DEFAULT_REDUNDANCY_THRESHOLD = 0.82;

const STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'been',
  'being',
  'by',
  'for',
  'from',
  'had',
  'has',
  'have',
  'in',
  'into',
  'is',
  'it',
  'its',
  'of',
  'on',
  'or',
  'that',
  'the',
  'their',
  'there',
  'these',
  'this',
  'those',
  'to',
  'was',
  'were',
  'which',
  'while',
  'with',
  'would',
  'could',
  'should',
  'also',
  'than',
  'then',
  'when',
  'where',
  'both',
  'between',
  'among',
  'through',
  'during',
  'after',
  'before',
  'about',
  'over',
  'under',
]);

const EXISTING_PROVENANCE_HEADER_RE =
  /^\[[^\]\n|]+(?:\s*\|\s*(?:p\.|page\s*)\d+|\s*\|[^\]\n]+)\]/i;

const NUMERIC_CLAIM_PATTERN =
  /(?:\bp\s*[<=>≤≥]\s*0?\.\d+\b|\b[nN]\s*=\s*\d+|\$\s*\d+|\b\d+(?:,\d{3})*(?:\.\d+)?\s*(?:%|percent|ms\/cm|wh\/kg|kwh|mwh|gwh|gw|mw|kw|mg\/dl|mg\/kg|mmhg|mmol\/l|mg|kg|km|ms|hz|ghz|mhz|nm|°c|ppm|ppb|mt|gt|fold|x)\b|\b\d+(?:,\d{3})*\.\d+\b|\b\d{2,}(?:,\d{3})*\s+(?:patients|participants|subjects|samples|trials|studies|cycles|cases|cohorts|units|records)\b)/i;

export interface ContextCandidateChunk {
  id: string;
  evidenceId?: string;
  text: string;
  pageNumber?: number;
  sectionHeading?: string;
  /** Lexical relevance score (e.g. BM25 / FTS5 / token overlap). Higher is better. */
  lexicalScore?: number;
  /** Optional explicit 1-based lexical rank (overrides lexicalScore ranking if provided). */
  lexicalRank?: number;
  /** Optional dense semantic similarity score. Higher is better. */
  denseScore?: number;
  /** Optional explicit 1-based dense rank (overrides denseScore/embedding ranking if provided). */
  denseRank?: number;
  /** Optional dense vector embedding for this chunk. */
  embedding?: number[];
  isTableChunk?: boolean;
  /** Original order tie-breaker. */
  charStart?: number;
}

export interface ContextCandidateTable {
  id: string;
  evidenceId?: string;
  title: string;
  pageNumber?: number;
  headers: string[];
  rows: string[][];
  score?: number;
  linearizedText?: string;
}

export interface RrfFusedCandidate<T extends ContextCandidateChunk = ContextCandidateChunk> {
  candidate: T;
  lexicalRank?: number;
  denseRank?: number;
  lexicalScore: number;
  denseScore?: number;
  rrfScore: number;
}

export interface RrfFusionResult<T extends ContextCandidateChunk = ContextCandidateChunk> {
  items: RrfFusedCandidate<T>[];
  usedDenseVectors: boolean;
  degradedToLexical: boolean;
  k: number;
}

export interface MmrSelectedCandidate<T extends ContextCandidateChunk = ContextCandidateChunk>
  extends RrfFusedCandidate<T> {
  mmrScore: number;
  maxSimilarityToSelected: number;
  enrichedText: string;
  provenanceHeader: string;
}

export interface MmrRerankResult<T extends ContextCandidateChunk = ContextCandidateChunk> {
  selected: MmrSelectedCandidate<T>[];
  droppedForRedundancy: MmrSelectedCandidate<T>[];
  lambda: number;
  redundancyThreshold: number;
}

export interface PackedTableEntry<T extends ContextCandidateTable = ContextCandidateTable> {
  table: T;
  formattedText: string;
  includedRows: number;
  guaranteedNumericRow: boolean;
  estimatedTokens: number;
}

export interface ContextPackingTelemetry {
  candidateCount: number;
  selectedCount: number;
  selectedChunkCount: number;
  selectedTableCount: number;
  guaranteedTableRowIncluded: boolean;
  droppedForRedundancy: number;
  droppedForBudget: number;
  estimatedTokensUsed: number;
  maxTokenBudget: number;
  budgetUtilization: number;
  usedDenseVectors: boolean;
  degradedToLexical: boolean;
  rrfK: number;
  mmrLambda: number;
}

export interface PackContextParams<
  TChunk extends ContextCandidateChunk = ContextCandidateChunk,
  TTable extends ContextCandidateTable = ContextCandidateTable,
> {
  query: string;
  queryEmbedding?: number[];
  chunks: TChunk[];
  tables?: TTable[];
  maxTokenBudget: number;
  maxChunks?: number;
  maxTables?: number;
  rrfK?: number;
  mmrLambda?: number;
  similarityMetric?: 'auto' | 'jaccard' | 'cosine';
  /** When true (default), chunks with similarity >= redundancyThreshold to an already selected chunk are dropped. */
  dropRedundant?: boolean;
  redundancyThreshold?: number;
  /** Optional header prepended at the very top of formattedContext (accounted for in maxTokenBudget). */
  documentHeader?: string;
  /** Optional extracted facts appended at the end if budget remains. */
  extractedFacts?: string[];
  /** Override numeric-claim detection for table-row reservation. */
  forceNumericTableGuarantee?: boolean;
  /** Optional precomputed token sets keyed by chunk.id to avoid redundant tokenization across batch calls. */
  precomputedChunkTokens?: Map<string, Set<string>>;
}

export interface PackContextResult<
  TChunk extends ContextCandidateChunk = ContextCandidateChunk,
  TTable extends ContextCandidateTable = ContextCandidateTable,
> {
  selectedChunks: MmrSelectedCandidate<TChunk>[];
  selectedTables: PackedTableEntry<TTable>[];
  includedFacts: string[];
  formattedContext: string;
  /** Exact unclipped sections joined by `\\n\\n` to form `formattedContext` (omitted if hard-clipped). */
  formattedSections?: string[];
  telemetry: ContextPackingTelemetry;
}

/**
 * Deterministic token estimator aligned with `costLedger.estimateTokensFromChars`.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return estimateTokensFromChars(text.length);
}

function stemToken(token: string): string {
  if (token.length <= 4 || /^\d/.test(token)) return token;
  if (token.endsWith('ies') && token.length > 5) return `${token.slice(0, -3)}y`;
  if (token.endsWith('ing') && token.length > 6) return `${token.slice(0, -3)}`;
  if (token.endsWith('ed') && token.length > 5) return `${token.slice(0, -2)}`;
  if (token.endsWith('es') && token.length > 5) return `${token.slice(0, -2)}`;
  if (token.endsWith('ly') && token.length > 5) return `${token.slice(0, -2)}`;
  if (token.endsWith('s') && !token.endsWith('ss') && token.length > 4) return token.slice(0, -1);
  return token;
}

export function tokenizeForContext(text: string): string[] {
  const cleaned = String(text ?? '')
    .toLowerCase()
    .replace(/\[ev-\d+(?:\s*[,;]\s*ev-\d+)*\]/gi, ' ')
    .replace(/[^a-z0-9.%/-]+/g, ' ');
  const rawTokens = cleaned.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  for (const tok of rawTokens) {
    const trimmed = tok.replace(/^[.%/-]+|[.%/-]+$/g, '');
    if (!trimmed) continue;
    if (trimmed.length === 1 && !/\d/.test(trimmed)) continue;
    if (STOPWORDS.has(trimmed)) continue;
    out.push(stemToken(trimmed));
  }
  return out;
}

export function hasNumericClaimSignal(text: string): boolean {
  if (!text || !text.trim()) return false;
  return NUMERIC_CLAIM_PATTERN.test(text);
}

export function cosineSimilarity(a?: number[], b?: number[]): number | undefined {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) {
    return undefined;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const va = a[i];
    const vb = b[i];
    if (!Number.isFinite(va) || !Number.isFinite(vb)) return undefined;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  if (normA <= 0 || normB <= 0) return 0;
  const sim = dot / (Math.sqrt(normA) * Math.sqrt(normB));
  return Number.isFinite(sim) ? Math.max(-1, Math.min(1, sim)) : 0;
}

export function tokenJaccardSimilarity(tokensA: Set<string>, tokensB: Set<string>): number {
  if (tokensA.size === 0 && tokensB.size === 0) return 1;
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  const [smaller, larger] = tokensA.size <= tokensB.size ? [tokensA, tokensB] : [tokensB, tokensA];
  let intersection = 0;
  for (const tok of smaller) {
    if (larger.has(tok)) intersection += 1;
  }
  const union = tokensA.size + tokensB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

/**
 * Computes BM25-style lexical relevance scores for candidates that do not already carry
 * an explicit `lexicalScore` or `lexicalRank`.
 */
function computeFallbackLexicalScores(
  query: string,
  candidates: ContextCandidateChunk[],
): Map<string, number> {
  const scores = new Map<string, number>();
  const queryTokens = tokenizeForContext(query);
  const uniqueQuery = Array.from(new Set(queryTokens));
  if (uniqueQuery.length === 0 || candidates.length === 0) {
    for (const c of candidates) scores.set(c.id, 0);
    return scores;
  }

  const docTokenLists = candidates.map((c) => tokenizeForContext(c.text));
  const df = new Map<string, number>();
  let totalLen = 0;
  for (const toks of docTokenLists) {
    totalLen += toks.length;
    const seen = new Set(toks);
    for (const t of seen) {
      df.set(t, (df.get(t) ?? 0) + 1);
    }
  }
  const avgLen = Math.max(1, totalLen / candidates.length);
  const nDocs = candidates.length;
  const k1 = 1.2;
  const b = 0.75;

  for (let i = 0; i < candidates.length; i += 1) {
    const toks = docTokenLists[i];
    const tf = new Map<string, number>();
    for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);

    const norm = 1 - b + b * (toks.length / avgLen);
    let bm25 = 0;
    let matched = 0;
    for (const qt of uniqueQuery) {
      const freq = tf.get(qt) ?? 0;
      if (freq > 0) {
        matched += 1;
        const docFreq = df.get(qt) ?? 0;
        const idf = Math.log((nDocs - docFreq + 0.5) / (docFreq + 0.5) + 1);
        bm25 += idf * ((freq * (k1 + 1)) / (freq + k1 * norm));
      }
    }
    const coverage = matched / uniqueQuery.length;
    scores.set(candidates[i].id, bm25 + coverage * 2.0);
  }
  return scores;
}

/**
 * Reciprocal Rank Fusion (RRF):
 *   score = sum_i( 1 / (k + rank_i) ), default k = 60.
 *
 * Gracefully degrades to pure lexical ranking when dense vectors / dense ranks are unavailable.
 */
export function fuseReciprocalRank<T extends ContextCandidateChunk>(params: {
  query: string;
  candidates: T[];
  queryEmbedding?: number[];
  k?: number;
}): RrfFusionResult<T> {
  const k = Math.max(1, Math.floor(params.k ?? DEFAULT_RRF_K));
  const candidates = params.candidates;
  if (candidates.length === 0) {
    return {
      items: [],
      usedDenseVectors: false,
      degradedToLexical: true,
      k,
    };
  }

  const needsFallbackLexical = candidates.some(
    (c) => typeof c.lexicalScore !== 'number' && typeof c.lexicalRank !== 'number',
  );
  const fallbackLexical = needsFallbackLexical
    ? computeFallbackLexicalScores(params.query, candidates)
    : new Map<string, number>();

  const lexicalScores = new Map<string, number>();
  const denseScores = new Map<string, number>();
  const hasQueryEmbedding =
    Array.isArray(params.queryEmbedding) &&
    params.queryEmbedding.length > 0 &&
    params.queryEmbedding.every((v) => Number.isFinite(v));

  let denseAvailableCount = 0;
  for (const c of candidates) {
    const lex =
      typeof c.lexicalScore === 'number' && Number.isFinite(c.lexicalScore)
        ? c.lexicalScore
        : (fallbackLexical.get(c.id) ?? 0);
    lexicalScores.set(c.id, lex);

    if (typeof c.denseRank === 'number' && Number.isFinite(c.denseRank) && c.denseRank >= 1) {
      denseAvailableCount += 1;
      if (typeof c.denseScore === 'number' && Number.isFinite(c.denseScore)) {
        denseScores.set(c.id, c.denseScore);
      }
    } else if (typeof c.denseScore === 'number' && Number.isFinite(c.denseScore)) {
      denseScores.set(c.id, c.denseScore);
      denseAvailableCount += 1;
    } else if (hasQueryEmbedding && Array.isArray(c.embedding) && c.embedding.length > 0) {
      const sim = cosineSimilarity(params.queryEmbedding, c.embedding);
      if (sim !== undefined) {
        denseScores.set(c.id, sim);
        denseAvailableCount += 1;
      }
    }
  }

  const usedDenseVectors = denseAvailableCount > 0;
  const degradedToLexical = !usedDenseVectors;

  // Assign 1-based lexical ranks
  const lexicalRankMap = new Map<string, number>();
  const lexSortable = candidates.map((c, idx) => ({
    id: c.id,
    idx,
    explicitRank:
      typeof c.lexicalRank === 'number' && Number.isFinite(c.lexicalRank) && c.lexicalRank >= 1
        ? Math.floor(c.lexicalRank)
        : undefined,
    score: lexicalScores.get(c.id) ?? 0,
  }));

  lexSortable.sort((a, b) => {
    if (a.explicitRank !== undefined && b.explicitRank !== undefined) {
      return a.explicitRank - b.explicitRank || a.idx - b.idx;
    }
    if (a.explicitRank !== undefined) return -1;
    if (b.explicitRank !== undefined) return 1;
    return b.score - a.score || a.idx - b.idx;
  });

  const usedLexRanks = new Set<number>();
  for (const entry of lexSortable) {
    if (entry.explicitRank !== undefined) usedLexRanks.add(entry.explicitRank);
  }
  let nextLexRank = 1;
  for (const entry of lexSortable) {
    if (entry.explicitRank !== undefined) {
      lexicalRankMap.set(entry.id, entry.explicitRank);
    } else {
      while (usedLexRanks.has(nextLexRank)) nextLexRank += 1;
      lexicalRankMap.set(entry.id, nextLexRank);
      usedLexRanks.add(nextLexRank);
      nextLexRank += 1;
    }
  }

  // Assign 1-based dense ranks (only for candidates with dense signal)
  const denseRankMap = new Map<string, number>();
  if (usedDenseVectors) {
    const denseSortable = candidates
      .map((c, idx) => ({
        id: c.id,
        idx,
        explicitRank:
          typeof c.denseRank === 'number' && Number.isFinite(c.denseRank) && c.denseRank >= 1
            ? Math.floor(c.denseRank)
            : undefined,
        score: denseScores.get(c.id),
      }))
      .filter((entry) => entry.explicitRank !== undefined || entry.score !== undefined);

    denseSortable.sort((a, b) => {
      if (a.explicitRank !== undefined && b.explicitRank !== undefined) {
        return a.explicitRank - b.explicitRank || a.idx - b.idx;
      }
      if (a.explicitRank !== undefined) return -1;
      if (b.explicitRank !== undefined) return 1;
      return (b.score ?? -Infinity) - (a.score ?? -Infinity) || a.idx - b.idx;
    });

    const usedDenseRanks = new Set<number>();
    for (const entry of denseSortable) {
      if (entry.explicitRank !== undefined) usedDenseRanks.add(entry.explicitRank);
    }
    let nextDenseRank = 1;
    for (const entry of denseSortable) {
      if (entry.explicitRank !== undefined) {
        denseRankMap.set(entry.id, entry.explicitRank);
      } else {
        while (usedDenseRanks.has(nextDenseRank)) nextDenseRank += 1;
        denseRankMap.set(entry.id, nextDenseRank);
        usedDenseRanks.add(nextDenseRank);
        nextDenseRank += 1;
      }
    }
  }

  const fused: Array<RrfFusedCandidate<T> & { _idx: number }> = candidates.map((candidate, idx) => {
    const lexicalRank = lexicalRankMap.get(candidate.id);
    const denseRank = usedDenseVectors ? denseRankMap.get(candidate.id) : undefined;
    const lexTerm = lexicalRank !== undefined ? 1 / (k + lexicalRank) : 0;
    const denseTerm = denseRank !== undefined ? 1 / (k + denseRank) : 0;
    return {
      candidate,
      lexicalRank,
      denseRank,
      lexicalScore: lexicalScores.get(candidate.id) ?? 0,
      ...(denseScores.has(candidate.id) ? { denseScore: denseScores.get(candidate.id) } : {}),
      rrfScore: lexTerm + denseTerm,
      _idx: idx,
    };
  });

  fused.sort(
    (a, b) =>
      b.rrfScore - a.rrfScore ||
      b.lexicalScore - a.lexicalScore ||
      (b.denseScore ?? -Infinity) - (a.denseScore ?? -Infinity) ||
      a._idx - b._idx,
  );

  return {
    items: fused.map(({ _idx: _ignored, ...rest }) => rest),
    usedDenseVectors,
    degradedToLexical,
    k,
  };
}

/**
 * Formats a compact deterministic provenance header: `[ev-id | p.N | Section]`.
 */
export function buildProvenanceHeader(
  chunk: Pick<ContextCandidateChunk, 'id' | 'evidenceId' | 'pageNumber' | 'sectionHeading'>,
): string {
  const sourceId = (chunk.evidenceId || chunk.id || 'source').trim();
  const parts: string[] = [sourceId];
  if (typeof chunk.pageNumber === 'number' && Number.isFinite(chunk.pageNumber) && chunk.pageNumber > 0) {
    parts.push(`p.${Math.floor(chunk.pageNumber)}`);
  }
  const cleanSection = String(chunk.sectionHeading ?? '')
    .replace(/\s+/g, ' ')
    .replace(/[\[\]|]/g, '')
    .trim()
    .slice(0, 64);
  if (cleanSection) {
    parts.push(cleanSection);
  }
  return `[${parts.join(' | ')}]`;
}

/**
 * Prepends `[ev-id | p.N | Section]` deterministically without duplicating a header
 * that is already present at the start of the chunk text.
 */
export function enrichChunkWithProvenanceHeader(
  chunk: Pick<ContextCandidateChunk, 'id' | 'evidenceId' | 'pageNumber' | 'sectionHeading' | 'text'>,
): { header: string; enrichedText: string; alreadyHadHeader: boolean } {
  const header = buildProvenanceHeader(chunk);
  const trimmed = String(chunk.text ?? '').trim();
  if (!trimmed) {
    return { header, enrichedText: header, alreadyHadHeader: false };
  }
  if (trimmed.startsWith(header) || EXISTING_PROVENANCE_HEADER_RE.test(trimmed)) {
    const firstLine = trimmed.split('\n', 1)[0].trim();
    return {
      header: EXISTING_PROVENANCE_HEADER_RE.test(firstLine) ? firstLine : header,
      enrichedText: trimmed,
      alreadyHadHeader: true,
    };
  }
  return {
    header,
    enrichedText: `${header}\n${trimmed}`,
    alreadyHadHeader: false,
  };
}

interface MmrWorkingEntry<T extends ContextCandidateChunk> {
  item: RrfFusedCandidate<T>;
  normRel: number;
  maxSim: number;
  tokenSet: Set<string> | null;
  tokenList: string[] | null;
  embeddingNorm: number | null; // -1 = invalid/missing, 0 = zero vector, >0 = L2 norm
}

function ensureEntryTokens<T extends ContextCandidateChunk>(
  entry: MmrWorkingEntry<T>,
  precomputed?: Map<string, Set<string>>,
): { set: Set<string>; list: string[] } {
  if (entry.tokenSet && entry.tokenList) {
    return { set: entry.tokenSet, list: entry.tokenList };
  }
  const existing = precomputed?.get(entry.item.candidate.id);
  const set = existing ?? new Set(tokenizeForContext(entry.item.candidate.text));
  const list = Array.from(set);
  entry.tokenSet = set;
  entry.tokenList = list;
  return { set, list };
}

function ensureEmbeddingNorm<T extends ContextCandidateChunk>(entry: MmrWorkingEntry<T>): number {
  if (entry.embeddingNorm !== null) return entry.embeddingNorm;
  const emb = entry.item.candidate.embedding;
  if (!Array.isArray(emb) || emb.length === 0) {
    entry.embeddingNorm = -1;
    return -1;
  }
  let sumSq = 0;
  for (let i = 0; i < emb.length; i += 1) {
    const v = emb[i];
    if (!Number.isFinite(v)) {
      entry.embeddingNorm = -1;
      return -1;
    }
    sumSq += v * v;
  }
  const norm = sumSq > 0 ? Math.sqrt(sumSq) : 0;
  entry.embeddingNorm = norm;
  return norm;
}

function fastCosineEntries<T extends ContextCandidateChunk>(
  a: MmrWorkingEntry<T>,
  b: MmrWorkingEntry<T>,
): number | undefined {
  const embA = a.item.candidate.embedding;
  const embB = b.item.candidate.embedding;
  if (!Array.isArray(embA) || !Array.isArray(embB) || embA.length === 0 || embA.length !== embB.length) {
    return undefined;
  }
  const normA = ensureEmbeddingNorm(a);
  const normB = ensureEmbeddingNorm(b);
  if (normA < 0 || normB < 0) return undefined;
  if (normA === 0 || normB === 0) return 0;
  let dot = 0;
  for (let i = 0; i < embA.length; i += 1) {
    dot += embA[i] * embB[i];
  }
  const sim = dot / (normA * normB);
  return Number.isFinite(sim) ? Math.max(-1, Math.min(1, sim)) : 0;
}

function fastJaccardEntries<T extends ContextCandidateChunk>(
  a: MmrWorkingEntry<T>,
  b: MmrWorkingEntry<T>,
  precomputed?: Map<string, Set<string>>,
): number {
  const ta = ensureEntryTokens(a, precomputed);
  const tb = ensureEntryTokens(b, precomputed);
  const sizeA = ta.list.length;
  const sizeB = tb.list.length;
  if (sizeA === 0 && sizeB === 0) return 1;
  if (sizeA === 0 || sizeB === 0) return 0;
  const smallerList = sizeA <= sizeB ? ta.list : tb.list;
  const largerSet = sizeA <= sizeB ? tb.set : ta.set;
  let intersection = 0;
  for (let i = 0; i < smallerList.length; i += 1) {
    if (largerSet.has(smallerList[i])) intersection += 1;
  }
  const union = sizeA + sizeB - intersection;
  return union > 0 ? intersection / union : 0;
}

function computeWorkingPairSimilarity<T extends ContextCandidateChunk>(
  a: MmrWorkingEntry<T>,
  b: MmrWorkingEntry<T>,
  metric: 'auto' | 'jaccard' | 'cosine',
  precomputed?: Map<string, Set<string>>,
): number {
  if (metric === 'cosine' || metric === 'auto') {
    const cos = fastCosineEntries(a, b);
    if (cos !== undefined) {
      const normalizedCos = Math.max(0, Math.min(1, cos));
      if (metric === 'cosine') return normalizedCos;
      const jac = fastJaccardEntries(a, b, precomputed);
      return Math.max(normalizedCos, jac);
    }
  }
  return fastJaccardEntries(a, b, precomputed);
}

/**
 * Maximal Marginal Relevance (MMR) reranking:
 *   MMR(c) = lambda * normRelevance(c) - (1 - lambda) * max_{s in Selected} sim(c, s)
 *
 * Uses incremental `maxSimToSelected` tracking in O(K*N) instead of O(K^2*N).
 * When `dropRedundant` is true, candidates whose similarity to any already-selected chunk is
 * >= `redundancyThreshold` are dropped and reported in `droppedForRedundancy`.
 */
export function rerankWithMmr<T extends ContextCandidateChunk>(params: {
  candidates: RrfFusedCandidate<T>[];
  topK?: number;
  lambda?: number;
  similarityMetric?: 'auto' | 'jaccard' | 'cosine';
  dropRedundant?: boolean;
  redundancyThreshold?: number;
  precomputedChunkTokens?: Map<string, Set<string>>;
}): MmrRerankResult<T> {
  const lambda = Math.max(0, Math.min(1, params.lambda ?? DEFAULT_MMR_LAMBDA));
  const oneMinusLambda = 1 - lambda;
  const redundancyThreshold = Math.max(
    0.1,
    Math.min(1, params.redundancyThreshold ?? DEFAULT_REDUNDANCY_THRESHOLD),
  );
  const dropRedundant = params.dropRedundant ?? true;
  const metric = params.similarityMetric ?? 'auto';
  const limit = Math.max(1, params.topK ?? params.candidates.length);
  const precomputed = params.precomputedChunkTokens;

  if (params.candidates.length === 0) {
    return {
      selected: [],
      droppedForRedundancy: [],
      lambda,
      redundancyThreshold,
    };
  }

  // Normalize relevance scores to [0, 1] by max relevance so RRF ratios are preserved
  // (avoids artificially collapsing the lowest-ranked candidate in small pools to ~0).
  let maxRel = 0;
  for (const item of params.candidates) {
    if (item.rrfScore > maxRel) maxRel = item.rrfScore;
  }
  const normalizeRel = (score: number): number => {
    if (maxRel <= 0 || score <= 0) return 0;
    return Math.min(1, score / maxRel);
  };

  const remaining: MmrWorkingEntry<T>[] = params.candidates.map((item) => ({
    item,
    normRel: normalizeRel(item.rrfScore),
    maxSim: 0,
    tokenSet: null,
    tokenList: null,
    embeddingNorm: null,
  }));
  let remainingCount = remaining.length;

  const selected: MmrSelectedCandidate<T>[] = [];
  const droppedForRedundancy: MmrSelectedCandidate<T>[] = [];

  // Select the first (highest RRF) item immediately
  const firstEntry = remaining[0];
  for (let k = 0; k < remainingCount - 1; k += 1) {
    remaining[k] = remaining[k + 1];
  }
  remainingCount -= 1;

  const firstEnriched = enrichChunkWithProvenanceHeader(firstEntry.item.candidate);
  selected.push({
    ...firstEntry.item,
    mmrScore: lambda * firstEntry.normRel,
    maxSimilarityToSelected: 0,
    enrichedText: firstEnriched.enrichedText,
    provenanceHeader: firstEnriched.header,
  });

  let lastSelectedEntry = firstEntry;

  while (remainingCount > 0 && selected.length < limit) {
    let write = 0;
    const stepDropped: MmrSelectedCandidate<T>[] = [];
    let bestPos = -1;
    let bestMmr = -Infinity;
    let bestMaxSim = 0;
    let bestRrf = -Infinity;

    for (let i = 0; i < remainingCount; i += 1) {
      const entry = remaining[i];
      const simToLast = computeWorkingPairSimilarity(
        entry,
        lastSelectedEntry,
        metric,
        precomputed,
      );

      if (dropRedundant && simToLast >= redundancyThreshold) {
        const enriched = enrichChunkWithProvenanceHeader(entry.item.candidate);
        stepDropped.push({
          ...entry.item,
          mmrScore: lambda * entry.normRel - oneMinusLambda * simToLast,
          maxSimilarityToSelected: simToLast,
          enrichedText: enriched.enrichedText,
          provenanceHeader: enriched.header,
        });
        continue;
      }

      const maxSim = simToLast > entry.maxSim ? simToLast : entry.maxSim;
      entry.maxSim = maxSim;
      remaining[write] = entry;

      const mmrScore = lambda * entry.normRel - oneMinusLambda * maxSim;
      if (
        bestPos === -1 ||
        mmrScore > bestMmr + 1e-12 ||
        (Math.abs(mmrScore - bestMmr) <= 1e-12 && entry.item.rrfScore > bestRrf)
      ) {
        bestMmr = mmrScore;
        bestPos = write;
        bestMaxSim = maxSim;
        bestRrf = entry.item.rrfScore;
      }
      write += 1;
    }

    // Preserve exact backwards-scan drop ordering for deterministic parity
    for (let d = stepDropped.length - 1; d >= 0; d -= 1) {
      droppedForRedundancy.push(stepDropped[d]);
    }

    remainingCount = write;
    if (remainingCount === 0 || bestPos < 0) break;

    const chosen = remaining[bestPos];
    for (let k = bestPos; k < remainingCount - 1; k += 1) {
      remaining[k] = remaining[k + 1];
    }
    remainingCount -= 1;

    const enriched = enrichChunkWithProvenanceHeader(chosen.item.candidate);
    selected.push({
      ...chosen.item,
      mmrScore: bestMmr,
      maxSimilarityToSelected: bestMaxSim,
      enrichedText: enriched.enrichedText,
      provenanceHeader: enriched.header,
    });
    lastSelectedEntry = chosen;
  }

  return {
    selected,
    droppedForRedundancy,
    lambda,
    redundancyThreshold,
  };
}

function formatTableRowLine(headers: string[], row: string[]): string {
  if (headers.length > 0) {
    return row.map((cell, idx) => `${headers[idx] || `Col${idx + 1}`}: ${cell}`).join('; ');
  }
  return row.join(' | ');
}

function scoreTableRowAgainstQuery(
  queryTokens: Set<string>,
  queryNumbers: string[],
  rowText: string,
): number {
  const rowTokens = new Set(tokenizeForContext(rowText));
  let overlap = 0;
  for (const qt of queryTokens) {
    if (rowTokens.has(qt)) overlap += 1;
  }
  let numBoost = 0;
  if (queryNumbers.length > 0) {
    const lower = rowText.toLowerCase();
    for (const num of queryNumbers) {
      const bare = num.replace(/%$/, '');
      if (lower.includes(num) || lower.includes(bare)) {
        numBoost += 3;
      }
    }
  }
  return overlap + numBoost;
}

interface RankedTableRows {
  titleHeader: string;
  colsHeader: string;
  sortedRows: Array<{ line: string; score: number; idx: number }>;
}

function rankTableRowsForQuery(
  table: ContextCandidateTable,
  queryTokens: Set<string>,
  queryNumbers: string[],
): RankedTableRows {
  const pageSuffix =
    typeof table.pageNumber === 'number' && table.pageNumber > 0
      ? ` (Page ${Math.floor(table.pageNumber)})`
      : '';
  const titleHeader = `[Table: ${table.title || table.id}${pageSuffix}]`;
  const colsHeader = table.headers.length > 0 ? `| ${table.headers.join(' | ')} |` : '';

  const rankedRows = (table.rows ?? []).map((row, idx) => {
    const line = formatTableRowLine(table.headers ?? [], row);
    const score = scoreTableRowAgainstQuery(queryTokens, queryNumbers, line);
    return { line, score, idx };
  });
  const sortedRows = [...rankedRows].sort((a, b) => b.score - a.score || a.idx - b.idx);
  return { titleHeader, colsHeader, sortedRows };
}

function buildCompactTableBlock(
  table: ContextCandidateTable,
  query: string,
  maxChars: number,
  guaranteeAtLeastOneRow: boolean,
  preRanked?: RankedTableRows,
  preQueryTokens?: Set<string>,
  preQueryNumbers?: string[],
): { text: string; includedRows: number } | null {
  if (maxChars < 24) return null;
  const ranked =
    preRanked ??
    rankTableRowsForQuery(
      table,
      preQueryTokens ?? new Set(tokenizeForContext(query)),
      preQueryNumbers ??
        (query.match(/\b\d+(?:,\d{3})*(?:\.\d+)?%?/g) ?? []).map((m) =>
          m.replace(/,/g, '').toLowerCase(),
        ),
    );
  const { titleHeader, colsHeader, sortedRows } = ranked;

  if (sortedRows.length === 0) {
    const fallback = (table.linearizedText || titleHeader).trim();
    if (!fallback) return null;
    if (fallback.length <= maxChars) return { text: fallback, includedRows: 0 };
    return { text: fallback.slice(0, maxChars).trimEnd(), includedRows: 0 };
  }

  const lines: string[] = [titleHeader];
  let usedChars = titleHeader.length;
  if (colsHeader && usedChars + 1 + colsHeader.length <= maxChars) {
    lines.push(colsHeader);
    usedChars += 1 + colsHeader.length;
  }

  let includedRows = 0;
  for (const row of sortedRows) {
    const addition = 1 + row.line.length;
    if (usedChars + addition <= maxChars) {
      lines.push(row.line);
      usedChars += addition;
      includedRows += 1;
    } else if (includedRows === 0 && guaranteeAtLeastOneRow) {
      // Strictly fit at least 1 row inside maxChars
      const minimalPrefix = `${titleHeader}\n`;
      const availForRow = maxChars - minimalPrefix.length;
      if (availForRow >= 16) {
        return {
          text: `${minimalPrefix}${row.line.slice(0, availForRow).trimEnd()}`,
          includedRows: 1,
        };
      }
      if (maxChars <= titleHeader.length + 1) {
        return null;
      }
      return {
        text: `${titleHeader} ${row.line}`.slice(0, maxChars).trimEnd(),
        includedRows: 1,
      };
    } else {
      break;
    }
  }

  if (includedRows === 0) return null;
  return { text: lines.join('\n'), includedRows };
}

function clipPreservingProvenanceHeader(
  enrichedText: string,
  provenanceHeader: string,
  maxChars: number,
): string | null {
  if (maxChars <= 0) return null;
  if (enrichedText.length <= maxChars) return enrichedText;
  if (maxChars <= provenanceHeader.length) {
    return provenanceHeader.slice(0, maxChars);
  }
  const prefix = enrichedText.startsWith(provenanceHeader)
    ? `${provenanceHeader}\n`
    : `${provenanceHeader}\n`;
  const body = enrichedText.startsWith(provenanceHeader)
    ? enrichedText.slice(provenanceHeader.length).replace(/^\n+/, '')
    : enrichedText;
  const remaining = maxChars - prefix.length;
  if (remaining < 16) return null;
  return `${prefix}${body.slice(0, remaining).trimEnd()}`;
}

/**
 * End-to-end Hybrid Retrieval & Token-Budgeted Context Packing:
 * 1. Hybrid RRF (lexical + dense vectors, gracefully degrading to pure lexical when vectors absent)
 * 2. MMR diversification (lambda default 0.72) with optional near-duplicate pruning
 * 3. Deterministic provenance header enrichment (`[ev-id | p.N | Section]`, no duplication)
 * 4. Strict token-budgeted packing (`estimatedTokensUsed <= maxTokenBudget`) with guaranteed
 *    >= 1 top-ranked table row whenever numeric claims and tables are present.
 */
export function packContextWithBudget<
  TChunk extends ContextCandidateChunk = ContextCandidateChunk,
  TTable extends ContextCandidateTable = ContextCandidateTable,
>(params: PackContextParams<TChunk, TTable>): PackContextResult<TChunk, TTable> {
  const maxTokenBudget = Math.max(1, Math.floor(params.maxTokenBudget));
  const maxTotalChars = maxTokenBudget * 4;
  const rrfK = Math.max(1, Math.floor(params.rrfK ?? DEFAULT_RRF_K));
  const mmrLambda = Math.max(0, Math.min(1, params.mmrLambda ?? DEFAULT_MMR_LAMBDA));
  const dropRedundant = params.dropRedundant ?? true;
  const redundancyThreshold = params.redundancyThreshold ?? DEFAULT_REDUNDANCY_THRESHOLD;

  const chunks = params.chunks ?? [];
  const tables = params.tables ?? [];
  const maxChunks = params.maxChunks ? Math.max(1, params.maxChunks) : chunks.length || 1;
  const maxTables = params.maxTables ? Math.max(1, params.maxTables) : tables.length || 1;

  // Step 1: Hybrid RRF Fusion
  const rrf = fuseReciprocalRank({
    query: params.query,
    candidates: chunks,
    queryEmbedding: params.queryEmbedding,
    k: rrfK,
  });

  // Step 2: MMR Diversification + Provenance Enrichment
  // Pre-cap RRF candidate pool cleanly for massive pools without altering top-K accuracy
  // (falls back to full pool if aggressive redundancy pruning ever underfills maxChunks).
  const mmrPoolCap = Math.max(maxChunks * 6, 256);
  const mmrPool =
    rrf.items.length > mmrPoolCap && maxChunks < rrf.items.length
      ? rrf.items.slice(0, mmrPoolCap)
      : rrf.items;
  let mmr = rerankWithMmr({
    candidates: mmrPool,
    topK: maxChunks,
    lambda: mmrLambda,
    similarityMetric: params.similarityMetric ?? 'auto',
    dropRedundant,
    redundancyThreshold,
    precomputedChunkTokens: params.precomputedChunkTokens,
  });
  if (mmrPool.length < rrf.items.length && mmr.selected.length < maxChunks) {
    mmr = rerankWithMmr({
      candidates: rrf.items,
      topK: maxChunks,
      lambda: mmrLambda,
      similarityMetric: params.similarityMetric ?? 'auto',
      dropRedundant,
      redundancyThreshold,
      precomputedChunkTokens: params.precomputedChunkTokens,
    });
  }

  // Step 3: Rank candidate tables
  const queryTokens = new Set(tokenizeForContext(params.query));
  const queryNumbers = (params.query.match(/\b\d+(?:,\d{3})*(?:\.\d+)?%?/g) ?? []).map((m) =>
    m.replace(/,/g, '').toLowerCase(),
  );
  const rankedTables = [...tables]
    .map((table, idx) => {
      const explicitScore =
        typeof table.score === 'number' && Number.isFinite(table.score) ? table.score : undefined;
      const computedScore =
        explicitScore ??
        (table.rows ?? []).reduce(
          (best, row) =>
            Math.max(
              best,
              scoreTableRowAgainstQuery(
                queryTokens,
                queryNumbers,
                `${table.title} ${formatTableRowLine(table.headers ?? [], row)}`,
              ),
            ),
          0,
        );
      return { table, score: computedScore, idx };
    })
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .slice(0, maxTables)
    .map((x) => x.table);

  const hasNumericClaim =
    params.forceNumericTableGuarantee === true || hasNumericClaimSignal(params.query);
  const needsGuaranteedTable =
    hasNumericClaim && rankedTables.length > 0 && (rankedTables[0].rows?.length ?? 0) > 0;

  const separator = '\n\n';
  const sections: string[] = [];
  let usedChars = 0;

  // Optional document header (strictly budgeted)
  if (params.documentHeader && params.documentHeader.trim().length > 0) {
    const cleanDocHeader = params.documentHeader.trim();
    const headerMax = Math.min(cleanDocHeader.length, Math.max(24, Math.floor(maxTotalChars * 0.25)));
    if (headerMax > 0 && headerMax <= maxTotalChars) {
      const clippedHeader = cleanDocHeader.slice(0, headerMax).trimEnd();
      sections.push(clippedHeader);
      usedChars = clippedHeader.length;
    }
  }

  // Reserve space for at least 1 top-ranked table row when numeric claims are present
  let reservedTableBlock: { table: TTable; text: string; includedRows: number } | null = null;
  let reservedTableRanked: RankedTableRows | undefined;
  let reservedTableChars = 0;
  if (needsGuaranteedTable) {
    const topTable = rankedTables[0];
    const remainingAfterHeader = Math.max(0, maxTotalChars - usedChars - (sections.length > 0 ? separator.length : 0));
    // Reserve up to 35% of remaining budget (or full remaining budget if tight) for the guaranteed table row
    const guaranteedBudget = Math.min(
      remainingAfterHeader,
      Math.max(Math.min(remainingAfterHeader, 420), Math.floor(remainingAfterHeader * 0.35)),
    );
    reservedTableRanked = rankTableRowsForQuery(topTable, queryTokens, queryNumbers);
    const built = buildCompactTableBlock(
      topTable,
      params.query,
      guaranteedBudget,
      true,
      reservedTableRanked,
      queryTokens,
      queryNumbers,
    );
    if (built && built.includedRows >= 1) {
      reservedTableBlock = { table: topTable, text: built.text, includedRows: built.includedRows };
      // Reserve separator whenever either a header is present OR chunks will precede the table
      const willPrecedeTable = sections.length > 0 || mmr.selected.length > 0;
      reservedTableChars = built.text.length + (willPrecedeTable ? separator.length : 0);
    }
  }

  // Step 4: Pack MMR-selected chunks strictly within budget (respecting table reservation)
  const selectedChunks: MmrSelectedCandidate<TChunk>[] = [];
  let droppedForBudget = 0;

  const effectiveChunkCharCap = Math.max(0, maxTotalChars - reservedTableChars);

  for (const item of mmr.selected) {
    const sepCost = sections.length > 0 ? separator.length : 0;
    const avail = effectiveChunkCharCap - usedChars - sepCost;
    if (avail <= 0) {
      droppedForBudget += 1;
      continue;
    }

    if (item.enrichedText.length <= avail) {
      sections.push(item.enrichedText);
      usedChars += sepCost + item.enrichedText.length;
      selectedChunks.push(item);
      continue;
    }

    // If the chunk doesn't fit whole, allow a bounded prefix clip only if enough space remains for header + prose
    const minUsefulChars = item.provenanceHeader.length + 48;
    if (avail >= minUsefulChars) {
      const clipped = clipPreservingProvenanceHeader(
        item.enrichedText,
        item.provenanceHeader,
        avail,
      );
      if (clipped && clipped.length <= avail) {
        sections.push(clipped);
        usedChars += sepCost + clipped.length;
        selectedChunks.push({
          ...item,
          enrichedText: clipped,
        });
        continue;
      }
    }

    droppedForBudget += 1;
  }

  // Step 5: Pack structured tables (including guaranteed numeric table first)
  const selectedTables: PackedTableEntry<TTable>[] = [];
  let guaranteedTableRowIncluded = false;

  if (reservedTableBlock) {
    const sepCost = sections.length > 0 ? separator.length : 0;
    const avail = maxTotalChars - usedChars - sepCost;
    // Try expanding the top table if extra room remains after packing chunks
    const expanded =
      avail > reservedTableBlock.text.length
        ? buildCompactTableBlock(
            reservedTableBlock.table,
            params.query,
            avail,
            true,
            reservedTableRanked,
            queryTokens,
            queryNumbers,
          )
        : null;
    const finalTopTable =
      expanded && expanded.includedRows >= 1 && expanded.text.length <= avail
        ? expanded
        : reservedTableBlock.text.length <= avail
          ? { text: reservedTableBlock.text, includedRows: reservedTableBlock.includedRows }
          : buildCompactTableBlock(
              reservedTableBlock.table,
              params.query,
              avail,
              true,
              reservedTableRanked,
              queryTokens,
              queryNumbers,
            );

    if (finalTopTable && finalTopTable.text.length <= avail) {
      sections.push(finalTopTable.text);
      usedChars += sepCost + finalTopTable.text.length;
      guaranteedTableRowIncluded = finalTopTable.includedRows >= 1;
      selectedTables.push({
        table: reservedTableBlock.table,
        formattedText: finalTopTable.text,
        includedRows: finalTopTable.includedRows,
        guaranteedNumericRow: guaranteedTableRowIncluded,
        estimatedTokens: estimateTokens(finalTopTable.text),
      });
    }
  }

  const startTableIdx = reservedTableBlock ? 1 : 0;
  for (let i = startTableIdx; i < rankedTables.length; i += 1) {
    const tbl = rankedTables[i];
    const sepCost = sections.length > 0 ? separator.length : 0;
    const avail = maxTotalChars - usedChars - sepCost;
    if (avail < 48) {
      droppedForBudget += 1;
      continue;
    }
    const built = buildCompactTableBlock(
      tbl,
      params.query,
      avail,
      false,
      undefined,
      queryTokens,
      queryNumbers,
    );
    if (built && built.text.length <= avail) {
      sections.push(built.text);
      usedChars += sepCost + built.text.length;
      selectedTables.push({
        table: tbl,
        formattedText: built.text,
        includedRows: built.includedRows,
        guaranteedNumericRow: false,
        estimatedTokens: estimateTokens(built.text),
      });
    } else {
      droppedForBudget += 1;
    }
  }

  // Step 6: Append extracted facts if budget remains
  const includedFacts: string[] = [];
  const candidateFacts = (params.extractedFacts ?? []).map((f) => f.trim()).filter(Boolean);
  if (candidateFacts.length > 0) {
    const sepCost = sections.length > 0 ? separator.length : 0;
    const avail = maxTotalChars - usedChars - sepCost;
    const prefix = 'Key Facts: ';
    if (avail > prefix.length + 20) {
      let line = prefix;
      for (const fact of candidateFacts) {
        const piece = includedFacts.length === 0 ? fact : ` | ${fact}`;
        if (line.length + piece.length <= avail) {
          line += piece;
          includedFacts.push(fact);
        } else {
          break;
        }
      }
      if (includedFacts.length > 0) {
        sections.push(line);
        usedChars += sepCost + line.length;
      }
    }
  }

  let formattedContext = sections.join(separator);
  let hardClipped = false;
  // Final hard invariant guard: NEVER exceed maxTokenBudget
  if (estimateTokens(formattedContext) > maxTokenBudget) {
    formattedContext = formattedContext.slice(0, maxTotalChars).trimEnd();
    hardClipped = true;
  }

  const estimatedTokensUsed = estimateTokens(formattedContext);
  const budgetUtilization =
    maxTokenBudget > 0 ? Number(Math.min(1, estimatedTokensUsed / maxTokenBudget).toFixed(4)) : 0;

  const candidateCount = chunks.length + tables.length;
  const selectedCount = selectedChunks.length + selectedTables.length;

  return {
    selectedChunks,
    selectedTables,
    includedFacts,
    formattedContext,
    ...(hardClipped ? {} : { formattedSections: sections }),
    telemetry: {
      candidateCount,
      selectedCount,
      selectedChunkCount: selectedChunks.length,
      selectedTableCount: selectedTables.length,
      guaranteedTableRowIncluded,
      droppedForRedundancy: mmr.droppedForRedundancy.length,
      droppedForBudget,
      estimatedTokensUsed,
      maxTokenBudget,
      budgetUtilization,
      usedDenseVectors: rrf.usedDenseVectors,
      degradedToLexical: rrf.degradedToLexical,
      rrfK,
      mmrLambda,
    },
  };
}
