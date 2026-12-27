import type { LlmProviderId } from '../../src/council/types';
import {
  getAllChatMessagesForBranch,
  getArtifact,
  getChatsDb,
  searchChatFts,
  upsertChatEmbedding,
  type ChatFtsSearchHit,
} from '../chatsDb';
import { embedTextsWithCache } from '../ragVault';
import { rerankLocalSync } from '../reranker';
import {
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

interface DenseCandidateRec {
  itemId: string;
  branchId: string;
  itemType: string;
  seq: number | null;
}

interface HydratedRecallItem {
  title: string;
  text: string;
  createdAt?: string;
}

function normalizeQueryVector(queryVec: number[]): Float32Array | null {
  const dim = queryVec.length;
  if (dim === 0) return null;
  const qNorm = new Float32Array(dim);
  let normSq = 0;
  for (let i = 0; i < dim; i += 1) {
    const v = queryVec[i];
    if (!Number.isFinite(v)) return null;
    qNorm[i] = v;
    normSq += v * v;
  }
  if (normSq <= 0) return null;
  const invNorm = 1 / Math.sqrt(normSq);
  for (let i = 0; i < dim; i += 1) {
    qNorm[i] *= invNorm;
  }
  return qNorm;
}

function cosineWithUnitQueryBlob(qNorm: Float32Array, blob: Uint8Array | null): number | undefined {
  const dim = qNorm.length;
  const expectedBytes = dim * 4;
  if (!blob || blob.byteLength !== expectedBytes) return undefined;
  let dot = 0;
  let normBSq = 0;
  if ((blob.byteOffset & 3) === 0) {
    const vec = new Float32Array(blob.buffer, blob.byteOffset, dim);
    const dim4 = dim - (dim & 3);
    let i = 0;
    for (; i < dim4; i += 4) {
      const b0 = vec[i];
      const b1 = vec[i + 1];
      const b2 = vec[i + 2];
      const b3 = vec[i + 3];
      dot += qNorm[i] * b0 + qNorm[i + 1] * b1 + qNorm[i + 2] * b2 + qNorm[i + 3] * b3;
      normBSq += b0 * b0 + b1 * b1 + b2 * b2 + b3 * b3;
    }
    for (; i < dim; i += 1) {
      const b = vec[i];
      dot += qNorm[i] * b;
      normBSq += b * b;
    }
  } else {
    const dv = new DataView(blob.buffer, blob.byteOffset, expectedBytes);
    for (let i = 0; i < dim; i += 1) {
      const b = dv.getFloat32(i * 4, true);
      dot += qNorm[i] * b;
      normBSq += b * b;
    }
  }
  if (!Number.isFinite(dot) || !Number.isFinite(normBSq)) return undefined;
  if (normBSq <= 0) return 0;
  const sim = dot / Math.sqrt(normBSq);
  return Number.isFinite(sim) ? Math.max(-1, Math.min(1, sim)) : 0;
}

function batchHydrateItems(
  councilId: string,
  items: DenseCandidateRec[],
): Map<string, HydratedRecallItem> {
  const out = new Map<string, HydratedRecallItem>();
  if (items.length === 0) return out;

  const db = getChatsDb();
  const messageItems: DenseCandidateRec[] = [];
  const boardItems: DenseCandidateRec[] = [];
  const summaryItems: DenseCandidateRec[] = [];
  const ledgerItems: DenseCandidateRec[] = [];
  const artifactItems: DenseCandidateRec[] = [];

  for (const item of items) {
    if (item.itemType === 'message') messageItems.push(item);
    else if (item.itemType === 'board') boardItems.push(item);
    else if (item.itemType === 'summary') summaryItems.push(item);
    else if (item.itemType === 'ledger') ledgerItems.push(item);
    else if (item.itemType === 'artifact') artifactItems.push(item);
  }

  // 1. Messages: single PK-indexed IN(...) query; rare seq-only fallback cached per branch
  if (messageItems.length > 0) {
    const ids = Array.from(new Set(messageItems.map((m) => m.itemId)));
    const placeholders = ids.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT id, role, text, partial_text, created_at
         FROM chat_messages
         WHERE council_id = ? AND id IN (${placeholders})`,
      )
      .all(councilId, ...ids) as Array<{
      id: string;
      role: string;
      text: string;
      partial_text: string;
      created_at: string;
    }>;
    for (const row of rows) {
      out.set(row.id, {
        title: row.role,
        text: (row.text || row.partial_text || '').slice(0, 1200),
        createdAt: row.created_at,
      });
    }

    const unmatched = messageItems.filter((m) => !out.has(m.itemId) && m.seq !== null);
    if (unmatched.length > 0) {
      const branchCache = new Map<string, ReturnType<typeof getAllChatMessagesForBranch>>();
      for (const m of unmatched) {
        let branchMsgs = branchCache.get(m.branchId);
        if (!branchMsgs) {
          branchMsgs = getAllChatMessagesForBranch(councilId, m.branchId);
          branchCache.set(m.branchId, branchMsgs);
        }
        const hit = branchMsgs.find((msg) => msg.id === m.itemId || (m.seq !== null && msg.seq === m.seq));
        if (hit) {
          out.set(m.itemId, {
            title: hit.role,
            text: (hit.text || hit.partialText || '').slice(0, 1200),
            createdAt: hit.timestamp,
          });
        }
      }
    }
  }

  // 2. Board messages: single PK-indexed (council_id, seq) IN(...) query
  if (boardItems.length > 0) {
    const seqs = Array.from(
      new Set(boardItems.map((b) => b.seq).filter((s): s is number => s !== null)),
    );
    if (seqs.length > 0) {
      const placeholders = seqs.map(() => '?').join(',');
      const rows = db
        .prepare(
          `SELECT seq, author, channel, text, created_at
           FROM chat_board_messages
           WHERE council_id = ? AND seq IN (${placeholders})`,
        )
        .all(councilId, ...seqs) as Array<{
        seq: number;
        author: string;
        channel: string;
        text: string;
        created_at: string;
      }>;
      const bySeq = new Map(rows.map((r) => [Number(r.seq), r]));
      for (const b of boardItems) {
        if (b.seq === null) continue;
        const hit = bySeq.get(b.seq);
        if (hit) {
          out.set(b.itemId, {
            title: `${hit.author} #${hit.channel}`,
            text: hit.text.slice(0, 1200),
            createdAt: hit.created_at,
          });
        }
      }
    }
  }

  // 3. Compaction summaries: single PK-indexed IN(...) query
  if (summaryItems.length > 0) {
    const ids = Array.from(new Set(summaryItems.map((s) => s.itemId)));
    const placeholders = ids.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT id, scope, start_seq, end_seq, rendered_markdown, created_at
         FROM compaction_summaries
         WHERE council_id = ? AND id IN (${placeholders})`,
      )
      .all(councilId, ...ids) as Array<{
      id: string;
      scope: string;
      start_seq: number;
      end_seq: number;
      rendered_markdown: string;
      created_at: string;
    }>;
    for (const row of rows) {
      out.set(row.id, {
        title: `compaction ${row.scope} #${row.start_seq}-#${row.end_seq}`,
        text: row.rendered_markdown.slice(0, 1200),
        createdAt: row.created_at,
      });
    }
  }

  // 4. Research ledger: single PK-indexed (council_id, ev_id) IN(...) query
  if (ledgerItems.length > 0) {
    const evPairs = ledgerItems.map((item) => ({
      itemId: item.itemId,
      evId: item.itemId.includes(':') ? item.itemId.split(':').slice(1).join(':') : item.itemId,
    }));
    const evIds = Array.from(new Set(evPairs.map((p) => p.evId)));
    const placeholders = evIds.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT ev_id, title, snippet, extracted_facts_json, retrieved_at
         FROM research_ledger
         WHERE council_id = ? AND ev_id IN (${placeholders})`,
      )
      .all(councilId, ...evIds) as Array<{
      ev_id: string;
      title: string;
      snippet: string;
      extracted_facts_json: string;
      retrieved_at: string;
    }>;
    const byEvId = new Map(rows.map((r) => [r.ev_id, r]));
    for (const pair of evPairs) {
      const hit = byEvId.get(pair.evId);
      if (!hit) continue;
      let facts: string[] = [];
      try {
        const parsed = JSON.parse(hit.extracted_facts_json) as unknown;
        if (Array.isArray(parsed)) facts = parsed.map(String);
      } catch {
        facts = [];
      }
      out.set(pair.itemId, {
        title: `${hit.ev_id} ${hit.title}`,
        text: `${hit.snippet} ${facts.join(' ')}`.slice(0, 1200),
        createdAt: hit.retrieved_at,
      });
    }
  }

  // 5. Artifacts: PK lookup via getArtifact (handles disk-spilled blobs safely)
  for (const a of artifactItems) {
    const art = getArtifact(councilId, a.itemId, { includeContent: true, offsetChars: 0, limitChars: 1200 });
    if (art) {
      out.set(a.itemId, {
        title: art.title,
        text: art.content || art.preview,
        createdAt: art.createdAt,
      });
    }
  }

  return out;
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
  const db = getChatsDb();
  let queryVec = params.queryEmbedding;
  if (!queryVec) {
    const hasAnyEmbedding = db
      .prepare('SELECT 1 AS ok FROM chat_embeddings WHERE council_id = ? LIMIT 1')
      .get(params.councilId) as { ok?: number } | undefined;
    if (hasAnyEmbedding?.ok) {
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
  }

  let usedDenseVectors = false;
  const qNorm = queryVec ? normalizeQueryVector(queryVec) : null;
  if (qNorm) {
    const typeFilter = itemTypes ? new Set(itemTypes) : null;
    const denseLimit = topK * 3;
    const topDense: Array<{ itemId: string; sim: number; rec: DenseCandidateRec }> = [];
    let minTopSim = 0;
    let minTopIdx = 0;

    const branchRows = db
      .prepare(
        `SELECT branch_id, parent_branch_id, fork_after_seq
         FROM chat_branches
         WHERE council_id = ?`,
      )
      .all(params.councilId) as Array<{
      branch_id: string;
      parent_branch_id: string | null;
      fork_after_seq: number;
    }>;
    const branchById = new Map(branchRows.map((r) => [r.branch_id, r]));
    const lineageSegments: Array<{
      branchId: string;
      minSeqExclusive: number;
      maxSeqInclusive: number;
    }> = [];
    let curBranch = branchById.get(branchId);
    if (!curBranch) {
      lineageSegments.push({ branchId, minSeqExclusive: -1, maxSeqInclusive: Number.MAX_SAFE_INTEGER });
    } else {
      let upper = Number.MAX_SAFE_INTEGER;
      const seenBranches = new Set<string>();
      while (curBranch && !seenBranches.has(curBranch.branch_id)) {
        seenBranches.add(curBranch.branch_id);
        const forkAfter = curBranch.parent_branch_id ? Number(curBranch.fork_after_seq) : -1;
        if (upper > forkAfter) {
          lineageSegments.push({
            branchId: curBranch.branch_id,
            minSeqExclusive: forkAfter,
            maxSeqInclusive: upper,
          });
        }
        upper = Math.min(upper, forkAfter);
        curBranch = curBranch.parent_branch_id
          ? branchById.get(curBranch.parent_branch_id)
          : undefined;
      }
    }
    const isMessageInLineage = (msgBranchId: string, seqNum: number | null): boolean => {
      if (msgBranchId === branchId) return true;
      if (seqNum === null) return false;
      return lineageSegments.some(
        (seg) =>
          seg.branchId === msgBranchId &&
          seqNum > seg.minSeqExclusive &&
          seqNum <= seg.maxSeqInclusive,
      );
    };

    const embStmt = db.prepare(
      `SELECT item_id, branch_id, item_type, seq, embedding_blob
       FROM chat_embeddings
       WHERE council_id = ? AND embedding_dim = ?`,
    );
    for (const rawRow of embStmt.iterate(params.councilId, qNorm.length)) {
      const row = rawRow as {
        item_id: string;
        branch_id: string;
        item_type: string;
        seq: number | null;
        embedding_blob: Uint8Array | null;
      };
      if (typeFilter && !typeFilter.has(row.item_type as ChatFtsSearchHit['itemType'])) continue;
      const seqNum = row.seq === null ? null : Number(row.seq);
      if (row.item_type === 'message' && !isMessageInLineage(row.branch_id, seqNum)) continue;
      if (!passesFilters(seqNum, row.item_type)) continue;

      const sim = cosineWithUnitQueryBlob(qNorm, row.embedding_blob);
      if (sim === undefined || sim <= minTopSim) continue;

      const entry = {
        itemId: row.item_id,
        sim,
        rec: {
          itemId: row.item_id,
          branchId: row.branch_id,
          itemType: row.item_type,
          seq: seqNum,
        },
      };

      if (topDense.length < denseLimit) {
        topDense.push(entry);
        if (topDense.length === denseLimit) {
          minTopSim = topDense[0].sim;
          minTopIdx = 0;
          for (let k = 1; k < denseLimit; k += 1) {
            if (topDense[k].sim < minTopSim) {
              minTopSim = topDense[k].sim;
              minTopIdx = k;
            }
          }
        }
      } else {
        topDense[minTopIdx] = entry;
        minTopSim = topDense[0].sim;
        minTopIdx = 0;
        for (let k = 1; k < denseLimit; k += 1) {
          if (topDense[k].sim < minTopSim) {
            minTopSim = topDense[k].sim;
            minTopIdx = k;
          }
        }
      }
    }

    if (topDense.length > 0) {
      topDense.sort((a, b) => b.sim - a.sim);
      usedDenseVectors = true;
      const missingRecs: DenseCandidateRec[] = [];
      for (const d of topDense) {
        const existing = candidateMap.get(d.itemId);
        if (existing) {
          existing.denseScore = d.sim;
        } else {
          missingRecs.push(d.rec);
        }
      }

      if (missingRecs.length > 0) {
        const hydratedMap = batchHydrateItems(params.councilId, missingRecs);
        for (const d of topDense) {
          if (candidateMap.has(d.itemId)) continue;
          const hydrated = hydratedMap.get(d.itemId);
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
