import type { LlmProviderId } from '../../src/council/types';
import {
  getAllChatMessagesForBranch,
  getArtifact,
  getBoardMessagesPage,
  getChatEmbeddings,
  listCompactionSummaries,
  listResearchLedger,
  searchChatFts,
  upsertChatEmbedding,
  type ChatFtsSearchHit,
} from '../chatsDb';
import { embedTextsWithCache } from '../ragVault';
import { rerankLocalSync } from '../reranker';
import {
  cosineSimilarity,
  fuseReciprocalRank,
  packContextWithBudget,
  tokenizeForContext,
  type ContextCandidateChunk,
} from './contextPacker';
import { estimateTextTokens } from './tokenCounter';

export type RecallScope = 'all' | 'chat' | 'board' | 'artifacts' | 'summaries' | 'ledger';

export interface RecallSnippet {
  itemId: string;
  itemType: ChatFtsSearchHit['itemType'];
  provenanceHeader: string;
  title: string;
  snippet: string;
  seq: number | null;
  branchId: string;
  score: number;
  lexicalScore: number;
  denseScore?: number;
  artifactId?: string;
  evId?: string;
}

export interface HybridRecallResult {
  query: string;
  snippets: RecallSnippet[];
  formattedContext: string;
  usedDenseVectors: boolean;
  degradedToLexical: boolean;
  totalTokensEstimate: number;
}

const BACK_REFERENCE_RE =
  /\b(?:earlier|before|previously|you said|we discussed|we decided|we agreed|remember|remind me|above|first turn|last time|originally|prior|history|previous)\b|#\d+|\bev-\d+\b|\bcit-\d+\b|\bart-[a-z0-9-]+\b|\[artifact:/i;

const SCOPE_TO_ITEM_TYPES: Record<RecallScope, Array<ChatFtsSearchHit['itemType']> | undefined> = {
  all: undefined,
  chat: ['message'],
  board: ['board'],
  artifacts: ['artifact'],
  summaries: ['summary'],
  ledger: ['ledger'],
};

function formatProvenanceLabel(hit: {
  itemId: string;
  itemType: ChatFtsSearchHit['itemType'];
  seq: number | null;
  title: string;
  createdAt?: string;
}): string {
  const datePart = hit.createdAt ? ` | ${hit.createdAt.slice(0, 10)}` : '';
  switch (hit.itemType) {
    case 'message':
      return `[msg #${hit.seq ?? '?'}${datePart}]`;
    case 'board': {
      const chMatch = hit.title.match(/#([^\s]+)/);
      const ch = chMatch ? ` | #${chMatch[1]}` : '';
      return `[board #${hit.seq ?? '?'}${ch}]`;
    }
    case 'artifact':
      return `[artifact:${hit.itemId} | ${hit.title.slice(0, 32)}]`;
    case 'summary':
      return `[summary #${hit.seq ?? '?'}${datePart}]`;
    case 'ledger': {
      const evPart = hit.itemId.includes(':') ? hit.itemId.split(':').slice(1).join(':') : hit.itemId;
      return `[${evPart}]`;
    }
  }
}

export function shouldAutoRecall(params: {
  query: string;
  hasCompactions: boolean;
  totalRawTurns: number;
  recentTailText: string;
}): boolean {
  const q = params.query.trim();
  if (!q) return false;
  if (!params.hasCompactions && params.totalRawTurns <= 12) return false;
  if (BACK_REFERENCE_RE.test(q)) return true;

  const qTokens = Array.from(new Set(tokenizeForContext(q)));
  if (qTokens.length < 2) return false;
  const tailTokens = new Set(tokenizeForContext(params.recentTailText));
  let overlap = 0;
  for (const tok of qTokens) {
    if (tailTokens.has(tok)) overlap += 1;
  }
  return overlap / qTokens.length < 0.25;
}

export async function indexChatItemEmbedding(params: {
  itemId: string;
  councilId: string;
  branchId?: string;
  itemType: ChatFtsSearchHit['itemType'];
  seq?: number | null;
  text: string;
  embedFn?: (texts: string[]) => Promise<{ vectors: number[][]; model: string }>;
}): Promise<boolean> {
  const clean = params.text?.trim();
  if (!clean) return false;
  try {
    const res = await embedTextsWithCache([clean.slice(0, 4000)], {
      embedFn: params.embedFn,
    });
    const vec = res.vectors[0];
    if (!Array.isArray(vec) || vec.length === 0) return false;
    upsertChatEmbedding({
      itemId: params.itemId,
      councilId: params.councilId,
      branchId: params.branchId,
      itemType: params.itemType,
      seq: params.seq ?? null,
      vector: Float32Array.from(vec),
      embeddingModel: res.model ?? 'default:embedding',
    });
    return true;
  } catch {
    // Graceful degradation: FTS5 BM25 remains authoritative when embeddings are unavailable.
    return false;
  }
}

function hydrateItemText(
  councilId: string,
  branchId: string,
  itemType: string,
  itemId: string,
  seq: number | null,
): { title: string; text: string; createdAt?: string } | null {
  if (itemType === 'artifact') {
    const art = getArtifact(councilId, itemId, { includeContent: true, offsetChars: 0, limitChars: 1200 });
    return art ? { title: art.title, text: art.content || art.preview, createdAt: art.createdAt } : null;
  }
  if (itemType === 'message') {
    const msgs = getAllChatMessagesForBranch(councilId, branchId);
    const hit = msgs.find((m) => m.id === itemId || (seq !== null && m.seq === seq));
    return hit
      ? { title: hit.role, text: (hit.text || hit.partialText || '').slice(0, 1200), createdAt: hit.timestamp }
      : null;
  }
  if (itemType === 'board') {
    if (seq === null) return null;
    let beforeSeq: number | null = null;
    while (true) {
      const page = getBoardMessagesPage(councilId, { limit: 500, beforeSeq });
      if (page.messages.length === 0) return null;
      const hit = page.messages.find((b) => b.seq === seq);
      if (hit) {
        return { title: `${hit.author} #${hit.channel}`, text: hit.text.slice(0, 1200), createdAt: hit.timestamp };
      }
      if (page.messages[0].seq <= seq || !page.hasMore || page.nextBeforeSeq === null) {
        return null;
      }
      beforeSeq = page.nextBeforeSeq;
    }
  }
  if (itemType === 'summary') {
    const sum = listCompactionSummaries(councilId, { branchId, includeSuperseded: true }).find((s) => s.id === itemId);
    return sum
      ? {
          title: `compaction ${sum.scope} #${sum.startSeq}-#${sum.endSeq}`,
          text: sum.renderedMarkdown.slice(0, 1200),
          createdAt: sum.createdAt,
        }
      : null;
  }
  if (itemType === 'ledger') {
    const evId = itemId.includes(':') ? itemId.split(':').slice(1).join(':') : itemId;
    const hit = listResearchLedger(councilId).find((e) => e.id === evId);
    return hit
      ? {
          title: `${hit.id} ${hit.title}`,
          text: `${hit.rawSnippet} ${hit.extractedFacts.join(' ')}`.slice(0, 1200),
          createdAt: hit.retrievedAt,
        }
      : null;
  }
  return null;
}

export async function hybridRecallChatContext(params: {
  councilId: string;
  branchId?: string;
  query: string;
  scope?: RecallScope;
  includeArtifacts?: boolean;
  seqRange?: [number, number];
  excludeSeqAfter?: number;
  topK?: number;
  maxTokens?: number;
  provider?: LlmProviderId;
  queryEmbedding?: number[];
  embedFn?: (texts: string[]) => Promise<{ vectors: number[][]; model: string }>;
}): Promise<HybridRecallResult> {
  const branchId = params.branchId ?? 'main';
  const scope = params.scope ?? 'all';
  const topK = Math.max(1, Math.min(12, Math.floor(params.topK ?? 6)));
  const maxTokens = Math.max(128, Math.floor(params.maxTokens ?? 2400));
  const provider = params.provider ?? 'gemini';

  let itemTypes = SCOPE_TO_ITEM_TYPES[scope];
  if (params.includeArtifacts === false) {
    const base: Array<ChatFtsSearchHit['itemType']> = itemTypes ?? [
      'message',
      'board',
      'summary',
      'ledger',
    ];
    itemTypes = base.filter((t) => t !== 'artifact');
  }

  // 1. Lexical pass via FTS5 BM25 (safe query escaping handled by chatsDb.searchChatFts)
  let ftsHits: ChatFtsSearchHit[] = [];
  try {
    ftsHits = searchChatFts({
      councilId: params.councilId,
      query: params.query,
      branchId,
      itemTypes,
      limit: Math.min(50, topK * 4),
    });
  } catch {
    ftsHits = [];
  }

  const candidateMap = new Map<
    string,
    ContextCandidateChunk & {
      itemType: ChatFtsSearchHit['itemType'];
      seq: number | null;
      branchId: string;
      title: string;
      createdAt?: string;
      lexicalScore: number;
      denseScore?: number;
    }
  >();

  const passesFilters = (seq: number | null, itemType: string): boolean => {
    if (params.excludeSeqAfter !== undefined && itemType === 'message' && seq !== null && seq > params.excludeSeqAfter) {
      return false;
    }
    if (params.seqRange) {
      const [lo, hi] = params.seqRange;
      if (seq === null || seq < lo || seq > hi) return false;
    }
    return true;
  };

  for (const hit of ftsHits) {
    if (!passesFilters(hit.seq, hit.itemType)) continue;
    // SQLite bm25() returns negative numbers where smaller (more negative) = better match.
    const positiveBm25 = Math.max(0.01, -hit.rank);
    candidateMap.set(hit.itemId, {
      id: hit.itemId,
      evidenceId: formatProvenanceLabel(hit),
      text: hit.snippet.replace(/\s+/g, ' ').trim(),
      lexicalScore: positiveBm25,
      itemType: hit.itemType,
      seq: hit.seq,
      branchId: hit.branchId,
      title: hit.title,
    });
  }

  // 2. Dense vector pass via chat_embeddings (gracefully degrades to BM25 if unavailable)
  let queryVec = params.queryEmbedding;
  let storedEmbeddings = getChatEmbeddings(params.councilId);
  if (storedEmbeddings.length > 0 && !queryVec) {
    try {
      const embedded = await embedTextsWithCache([params.query.slice(0, 4000)], {
        embedFn: params.embedFn,
      });
      if (Array.isArray(embedded.vectors[0]) && embedded.vectors[0].length > 0) {
        queryVec = embedded.vectors[0];
      }
    } catch {
      queryVec = undefined;
    }
  }

  let usedDenseVectors = false;
  if (queryVec && queryVec.length > 0 && storedEmbeddings.length > 0) {
    const typeFilter = itemTypes ? new Set(itemTypes) : null;
    const scoredDense: Array<{ itemId: string; sim: number; rec: (typeof storedEmbeddings)[number] }> = [];
    for (const rec of storedEmbeddings) {
      if (rec.embeddingDim !== queryVec.length) continue;
      if (typeFilter && !typeFilter.has(rec.itemType as ChatFtsSearchHit['itemType'])) continue;
      if (rec.itemType === 'message' && rec.branchId !== branchId) continue;
      if (!passesFilters(rec.seq, rec.itemType)) continue;
      const sim = cosineSimilarity(queryVec, Array.from(rec.vector));
      if (sim !== undefined && sim > 0) {
        scoredDense.push({ itemId: rec.itemId, sim, rec });
      }
    }
    scoredDense.sort((a, b) => b.sim - a.sim);
    const topDense = scoredDense.slice(0, topK * 3);
    if (topDense.length > 0) {
      usedDenseVectors = true;
      for (const d of topDense) {
        const existing = candidateMap.get(d.itemId);
        if (existing) {
          existing.denseScore = d.sim;
        } else {
          const hydrated = hydrateItemText(params.councilId, d.rec.branchId, d.rec.itemType, d.itemId, d.rec.seq);
          if (!hydrated) continue;
          const itemType = d.rec.itemType as ChatFtsSearchHit['itemType'];
          candidateMap.set(d.itemId, {
            id: d.itemId,
            evidenceId: formatProvenanceLabel({
              itemId: d.itemId,
              itemType,
              seq: d.rec.seq,
              title: hydrated.title,
              createdAt: hydrated.createdAt,
            }),
            text: hydrated.text,
            lexicalScore: 0,
            denseScore: d.sim,
            itemType,
            seq: d.rec.seq,
            branchId: d.rec.branchId,
            title: hydrated.title,
            createdAt: hydrated.createdAt,
          });
        }
      }
    }
  }

  const allCandidates = Array.from(candidateMap.values());
  if (allCandidates.length === 0) {
    return {
      query: params.query,
      snippets: [],
      formattedContext: '',
      usedDenseVectors: false,
      degradedToLexical: !usedDenseVectors,
      totalTokensEstimate: 0,
    };
  }

  // 3. RRF Fusion + local cross-feature reranking + MMR diversity + hard budget packing
  const rrf = fuseReciprocalRank({
    query: params.query,
    candidates: allCandidates,
    k: 60,
  });

  const reranked = rerankLocalSync(
    params.query,
    rrf.items.map((item) => ({
      id: item.candidate.id,
      text: item.candidate.text,
      title: item.candidate.title,
      baseScore: item.rrfScore,
      lexicalScore: item.lexicalScore,
      vectorScore: item.denseScore,
    })),
    { topK: Math.min(allCandidates.length, topK * 2) },
  );
  const scoreMap = new Map(reranked.items.map((it) => [it.id, it.finalScore]));
  const orderedCandidates = allCandidates.map((c) => ({
    ...c,
    lexicalScore: scoreMap.get(c.id) ?? c.lexicalScore,
  }));

  const packed = packContextWithBudget({
    query: params.query,
    chunks: orderedCandidates,
    maxTokenBudget: maxTokens,
    maxChunks: topK,
    dropRedundant: true,
  });

  const snippets: RecallSnippet[] = packed.selectedChunks.map((sel) => {
    const c = sel.candidate;
    const evId =
      c.itemType === 'ledger'
        ? c.id.includes(':')
          ? c.id.split(':').slice(1).join(':')
          : c.id
        : undefined;
    return {
      itemId: c.id,
      itemType: c.itemType,
      provenanceHeader: formatProvenanceLabel({
        itemId: c.id,
        itemType: c.itemType,
        seq: c.seq,
        title: c.title,
        createdAt: c.createdAt,
      }),
      title: c.title,
      snippet: c.text,
      seq: c.seq,
      branchId: c.branchId,
      score: Math.round(sel.rrfScore * 10_000) / 10_000,
      lexicalScore: Math.round(c.lexicalScore * 10_000) / 10_000,
      ...(c.denseScore !== undefined ? { denseScore: Math.round(c.denseScore * 10_000) / 10_000 } : {}),
      ...(c.itemType === 'artifact' ? { artifactId: c.id } : {}),
      ...(evId ? { evId } : {}),
    };
  });

  const formattedContext = snippets
    .map((s) => `${s.provenanceHeader}\n${s.snippet}`)
    .join('\n\n');

  return {
    query: params.query,
    snippets,
    formattedContext,
    usedDenseVectors: rrf.usedDenseVectors || usedDenseVectors,
    degradedToLexical: !usedDenseVectors && rrf.degradedToLexical,
    totalTokensEstimate: estimateTextTokens(formattedContext, provider),
  };
}

export function executeReadArtifactTool(
  councilId: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const artifactId = String(args.artifactId ?? args.id ?? '').trim();
  if (!artifactId) return { error: 'artifactId is required.' };
  const rawOffset = args.offsetChars ?? args.offset ?? 0;
  const rawLimit = args.limitChars ?? args.length ?? 8_000;
  const offsetChars = Math.max(0, Math.floor(Number(rawOffset) || 0));
  const limitChars = Math.max(1, Math.min(8_000, Math.floor(Number(rawLimit) || 8_000)));
  const art = getArtifact(councilId, artifactId, {
    includeContent: true,
    offsetChars,
    limitChars,
  });
  if (!art) return { error: `Artifact "${artifactId}" not found.` };
  return {
    artifactId: art.id,
    kind: art.kind,
    title: art.title,
    mimeType: art.mimeType,
    byteLength: art.byteLength,
    totalChars: art.totalChars ?? art.byteLength,
    offsetChars,
    limitChars,
    truncated: Boolean(art.truncated),
    content: art.content ?? '',
  };
}

export async function executeRecallTool(
  councilId: string,
  args: Record<string, unknown>,
  defaultBranchId = 'main',
): Promise<Record<string, unknown>> {
  // Direct artifact slice mode
  if (typeof args.artifactId === 'string' && args.artifactId.trim()) {
    return executeReadArtifactTool(councilId, args);
  }

  const query = String(args.query ?? '').trim();
  if (!query) return { error: 'query (or artifactId) is required.' };
  const rawScope = String(args.scope ?? 'all').trim().toLowerCase() as RecallScope;
  const validScopes = new Set<RecallScope>(['all', 'chat', 'board', 'artifacts', 'summaries', 'ledger']);
  const scope: RecallScope = validScopes.has(rawScope) ? rawScope : 'all';
  const topK = Math.max(1, Math.min(12, Math.floor(Number(args.topK ?? args.limit ?? 6) || 6)));
  const includeArtifacts = args.includeArtifacts !== false;
  let seqRange: [number, number] | undefined;
  if (Array.isArray(args.seqRange) && args.seqRange.length === 2) {
    const a = Number(args.seqRange[0]);
    const b = Number(args.seqRange[1]);
    if (Number.isFinite(a) && Number.isFinite(b)) {
      seqRange = [Math.min(Math.floor(a), Math.floor(b)), Math.max(Math.floor(a), Math.floor(b))];
    }
  }

  const recalled = await hybridRecallChatContext({
    councilId,
    branchId: defaultBranchId,
    query,
    scope,
    includeArtifacts,
    seqRange,
    topK,
    maxTokens: 2_400,
  });

  return {
    query,
    scope,
    usedDenseVectors: recalled.usedDenseVectors,
    degradedToLexical: recalled.degradedToLexical,
    count: recalled.snippets.length,
    results: recalled.snippets,
  };
}
