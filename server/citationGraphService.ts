import {
  type AcademicPaperResult,
  normalizeDoi,
  normalizeOpenAlexId,
} from '../src/council/academicGraph';
import { isSafeExternalUrl } from '../src/council/protocol';
import { ProviderRateScheduler } from '../src/council/rateLimiter';
import type {
  CitationGraphCluster,
  CitationGraphEdge,
  CitationGraphEdgeRelation,
  CitationGraphNode,
  CitationGraphPayload,
  CouncilSession,
  EvidenceRecord,
  MissingKeyPaper,
  PrismaScreeningRecord,
  SnowballCandidateResult,
  SnowballToPrismaResponse,
} from '../src/council/types';
import {
  fetchOpenAlexCitingWorks,
  fetchOpenAlexWorkByIdentifier,
  fetchOpenAlexWorksByIds,
  lookupCrossrefDoiMetadata,
} from './academicSearch';
import { AirGapViolationError, isAirGapEnabled } from './airGapGuard';
import {
  allocateSessionEvidenceId,
  loadPrisma2020State,
  savePrisma2020State,
} from './chatsDb';
import {
  getCouncilSession,
  persistAndBroadcastSession,
} from './councilEngine';
import {
  findLibraryDocumentByDoi,
  getLibraryDb,
  listLibraryDocuments,
  runLibraryTransaction,
} from './libraryDb';
import {
  computePrisma2020Counts,
  createInitialPrisma2020State,
  deduplicatePrismaRecords,
  type Prisma2020State,
} from './prismaEngine';
import { assertSafeResolvedUrl } from './ssrfGuard';

interface NodeMetadata {
  url?: string;
  abstract?: string;
  councilIds?: string[];
  seedForCouncilIds?: string[];
  identificationSource?: string;
  providers?: string[];
}

interface StoredNodeRow {
  paper_key: string;
  doi: string | null;
  openalex_id: string | null;
  title: string;
  authors_json: string;
  year: number | null;
  venue: string | null;
  citation_count: number;
  influential_score: number;
  is_seminal: number;
  cluster_id: number | null;
  in_library_doc_id: string | null;
  metadata_json: string;
  updated_at: string;
}

interface StoredEdgeRow {
  source_key: string;
  target_key: string;
  relation: CitationGraphEdgeRelation;
  weight: number;
  provider: string;
  created_at: string;
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'over', 'under', 'via',
  'using', 'based', 'towards', 'toward', 'study', 'analysis', 'review', 'survey', 'method',
  'methods', 'approach', 'model', 'models', 'system', 'systems', 'effect', 'effects',
  'new', 'novel', 'high', 'low', 'large', 'scale', 'data', 'based', 'learning', 'through',
  'between', 'among', 'results', 'evidence', 'framework', 'evaluation', 'empirical',
  'systematic', 'meta', 'case', 'report', 'role', 'impact', 'performance', 'state',
]);

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const NON_ASCII_RE = /[^\x00-\x7f]/;

export function normalizeTitleForKey(title?: string | null): string {
  const raw = String(title ?? '');
  if (!raw) return '';
  const lower = raw.toLowerCase();
  const normalized = NON_ASCII_RE.test(lower)
    ? lower.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    : lower;
  return normalized.replace(/[^a-z0-9]+/g, ' ').trim();
}

export function computePaperKey(input: {
  doi?: string | null;
  openAlexId?: string | null;
  title?: string | null;
  year?: number | null;
}): string {
  const doi = normalizeDoi(input.doi);
  if (doi) return `doi:${doi}`;
  const oa = normalizeOpenAlexId(input.openAlexId);
  if (oa) return `oa:${oa}`;
  const slug = normalizeTitleForKey(input.title).replace(/\s+/g, '-').slice(0, 64) || 'untitled';
  const yr = typeof input.year === 'number' && Number.isFinite(input.year) ? String(Math.trunc(input.year)) : 'na';
  return `ty:${slug}:${yr}`;
}

function titleYearSignature(title?: string | null, year?: number | null): string {
  const norm = normalizeTitleForKey(title);
  if (!norm) return '';
  const yr = typeof year === 'number' && Number.isFinite(year) ? String(Math.trunc(year)) : '';
  return `${norm}::${yr}`;
}

function mergeUniqueStrings(a: string[] = [], b: string[] = []): string[] {
  return Array.from(new Set([...a, ...b].filter((s) => Boolean(s && s.trim()))));
}

function findMatchingLibraryDocId(
  doi?: string | null,
  title?: string | null,
  libraryByDoi?: Map<string, string>,
  libraryByTitle?: Map<string, string>,
): string | null {
  const cleanDoi = normalizeDoi(doi);
  if (cleanDoi) {
    if (libraryByDoi?.has(cleanDoi)) return libraryByDoi.get(cleanDoi) ?? null;
    if (!libraryByDoi) {
      const hit = findLibraryDocumentByDoi(cleanDoi);
      if (hit) return hit.id;
    }
  }
  const normTitle = normalizeTitleForKey(title);
  if (normTitle && libraryByTitle?.has(normTitle)) {
    return libraryByTitle.get(normTitle) ?? null;
  }
  return null;
}

const SQL_IN_CHUNK_SIZE = 400;
const CITATION_FETCH_CONCURRENCY = 4;
const initializedCitationDbs = new WeakSet<object>();

function ensureCitationGraphIndexes(db: ReturnType<typeof getLibraryDb>): void {
  if (initializedCitationDbs.has(db)) return;

  db.exec(`
    CREATE TABLE IF NOT EXISTS citation_graph_council_nodes (
      council_id TEXT NOT NULL,
      paper_key TEXT NOT NULL,
      is_seed INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (council_id, paper_key)
    );
    CREATE INDEX IF NOT EXISTS idx_citation_council_nodes_paper
      ON citation_graph_council_nodes(paper_key);
    CREATE INDEX IF NOT EXISTS idx_citation_edges_rel_source
      ON citation_graph_edges(relation, source_key);
    CREATE INDEX IF NOT EXISTS idx_citation_edges_rel_target
      ON citation_graph_edges(relation, target_key);
    CREATE TABLE IF NOT EXISTS citation_graph_index_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  const backfilled = db
    .prepare("SELECT value FROM citation_graph_index_meta WHERE key = 'council_nodes_backfilled_v1'")
    .get() as { value?: string } | undefined;

  if (!backfilled) {
    db.exec('SAVEPOINT sp_cit_graph_backfill');
    try {
      const rows = db
        .prepare("SELECT paper_key, metadata_json FROM citation_graph_nodes WHERE metadata_json LIKE '%councilIds%'")
        .all() as Array<{ paper_key: string; metadata_json: string }>;
      if (rows.length > 0) {
        const ins = db.prepare(
          `INSERT INTO citation_graph_council_nodes (council_id, paper_key, is_seed)
           VALUES (?, ?, ?)
           ON CONFLICT(council_id, paper_key)
           DO UPDATE SET is_seed = MAX(is_seed, excluded.is_seed)`,
        );
        for (const row of rows) {
          const meta = safeJsonParse<NodeMetadata>(row.metadata_json, {});
          const cids = meta.councilIds;
          if (!Array.isArray(cids) || cids.length === 0) continue;
          const seedSet = new Set(meta.seedForCouncilIds ?? []);
          for (const cid of cids) {
            if (cid && cid.trim()) {
              ins.run(cid, row.paper_key, seedSet.has(cid) ? 1 : 0);
            }
          }
        }
      }
      db.prepare(
        "INSERT OR REPLACE INTO citation_graph_index_meta (key, value) VALUES ('council_nodes_backfilled_v1', '1')",
      ).run();
      db.exec('RELEASE SAVEPOINT sp_cit_graph_backfill');
    } catch (err) {
      try {
        db.exec('ROLLBACK TO SAVEPOINT sp_cit_graph_backfill');
        db.exec('RELEASE SAVEPOINT sp_cit_graph_backfill');
      } catch {
        // ignore savepoint cleanup failure
      }
      throw err;
    }
  }

  initializedCitationDbs.add(db);
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  const limit = Math.max(1, Math.min(concurrency, items.length));
  let cursor = 0;
  const runWorker = async () => {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  };
  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

function buildLibraryLookupMaps(): {
  byDoi: Map<string, string>;
  byTitle: Map<string, string>;
} {
  const db = getLibraryDb();
  const rows = db
    .prepare('SELECT id, doi, title FROM documents')
    .all() as Array<{ id: string; doi: string | null; title: string }>;
  const byDoi = new Map<string, string>();
  const byTitle = new Map<string, string>();
  for (const doc of rows) {
    const cleanDoi = normalizeDoi(doc.doi);
    if (cleanDoi && !byDoi.has(cleanDoi)) byDoi.set(cleanDoi, doc.id);
    const normTitle = normalizeTitleForKey(doc.title);
    if (normTitle && !byTitle.has(normTitle)) byTitle.set(normTitle, doc.id);
  }
  return { byDoi, byTitle };
}

function buildEvidenceLookupMaps(evidence: EvidenceRecord[]): {
  byDoi: Map<string, EvidenceRecord[]>;
  byOa: Map<string, EvidenceRecord[]>;
  byUrl: Map<string, EvidenceRecord[]>;
  byTitleYear: Map<string, EvidenceRecord[]>;
} {
  const byDoi = new Map<string, EvidenceRecord[]>();
  const byOa = new Map<string, EvidenceRecord[]>();
  const byUrl = new Map<string, EvidenceRecord[]>();
  const byTitleYear = new Map<string, EvidenceRecord[]>();

  const push = (map: Map<string, EvidenceRecord[]>, key: string, ev: EvidenceRecord) => {
    if (!key) return;
    const list = map.get(key);
    if (list) list.push(ev);
    else map.set(key, [ev]);
  };

  for (const ev of evidence) {
    const doi = normalizeDoi(ev.doi);
    if (doi) push(byDoi, doi, ev);
    const oa = normalizeOpenAlexId(ev.openAlexId);
    if (oa) push(byOa, oa, ev);
    if (ev.url) push(byUrl, ev.url.trim().toLowerCase(), ev);
    const ty = titleYearSignature(ev.title, ev.publicationYear);
    if (ty) push(byTitleYear, ty, ev);
  }

  return { byDoi, byOa, byUrl, byTitleYear };
}

interface UpsertNodeInput {
  paperKey?: string;
  doi?: string | null;
  openAlexId?: string | null;
  title: string;
  authors?: string[];
  year?: number | null;
  venue?: string | null;
  citationCount?: number;
  inLibraryDocId?: string | null;
  url?: string | null;
  abstract?: string | null;
  councilId?: string | null;
  isSeed?: boolean;
  provider?: string;
}

function upsertNodeIntoDb(db: ReturnType<typeof getLibraryDb>, input: UpsertNodeInput): string {
  ensureCitationGraphIndexes(db);
  const now = new Date().toISOString();
  const cleanDoi = normalizeDoi(input.doi) ?? null;
  const cleanOa = normalizeOpenAlexId(input.openAlexId) ?? null;
  const computedKey = input.paperKey || computePaperKey({
    doi: cleanDoi,
    openAlexId: cleanOa,
    title: input.title,
    year: input.year,
  });

  // Check if an existing node matches by paper_key, DOI, or OpenAlex ID to prevent split duplicates.
  let existing = db
    .prepare('SELECT * FROM citation_graph_nodes WHERE paper_key = ?')
    .get(computedKey) as StoredNodeRow | undefined;

  if (!existing && cleanDoi) {
    existing = db
      .prepare('SELECT * FROM citation_graph_nodes WHERE doi = ? LIMIT 1')
      .get(cleanDoi) as StoredNodeRow | undefined;
  }
  if (!existing && cleanOa) {
    existing = db
      .prepare('SELECT * FROM citation_graph_nodes WHERE openalex_id = ? LIMIT 1')
      .get(cleanOa) as StoredNodeRow | undefined;
  }

  const targetKey = existing ? existing.paper_key : computedKey;
  const prevMeta = safeJsonParse<NodeMetadata>(existing?.metadata_json, {});
  const nextMeta: NodeMetadata = {
    ...prevMeta,
    url: input.url || prevMeta.url || (cleanDoi ? `https://doi.org/${cleanDoi}` : cleanOa ? `https://openalex.org/${cleanOa}` : undefined),
    abstract: input.abstract || prevMeta.abstract || undefined,
    councilIds: input.councilId
      ? mergeUniqueStrings(prevMeta.councilIds, [input.councilId])
      : prevMeta.councilIds,
    seedForCouncilIds:
      input.councilId && input.isSeed
        ? mergeUniqueStrings(prevMeta.seedForCouncilIds, [input.councilId])
        : prevMeta.seedForCouncilIds,
    providers: input.provider
      ? mergeUniqueStrings(prevMeta.providers, [input.provider])
      : prevMeta.providers,
  };

  const prevAuthors = safeJsonParse<string[]>(existing?.authors_json, []);
  const authors = input.authors && input.authors.length >= prevAuthors.length ? input.authors : prevAuthors;
  const title =
    input.title && input.title.trim().length > 2 && (!existing || existing.title.startsWith('DOI ') || input.title.length >= existing.title.length)
      ? input.title.trim()
      : existing?.title || input.title.trim();

  if (existing) {
    db.prepare(
      `UPDATE citation_graph_nodes
       SET doi = ?, openalex_id = ?, title = ?, authors_json = ?, year = ?, venue = ?,
           citation_count = ?, in_library_doc_id = ?, metadata_json = ?, updated_at = ?
       WHERE paper_key = ?`,
    ).run(
      cleanDoi ?? existing.doi,
      cleanOa ?? existing.openalex_id,
      title,
      JSON.stringify(authors.slice(0, 12)),
      input.year ?? existing.year ?? null,
      input.venue ?? existing.venue ?? null,
      Math.max(existing.citation_count ?? 0, input.citationCount ?? 0),
      input.inLibraryDocId ?? existing.in_library_doc_id ?? null,
      JSON.stringify(nextMeta),
      now,
      targetKey,
    );
  } else {
    db.prepare(
      `INSERT INTO citation_graph_nodes (
        paper_key, doi, openalex_id, title, authors_json, year, venue,
        citation_count, influential_score, is_seminal, cluster_id,
        in_library_doc_id, metadata_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, NULL, ?, ?, ?)`,
    ).run(
      targetKey,
      cleanDoi,
      cleanOa,
      title,
      JSON.stringify(authors.slice(0, 12)),
      input.year ?? null,
      input.venue ?? null,
      input.citationCount ?? 0,
      input.inLibraryDocId ?? null,
      JSON.stringify(nextMeta),
      now,
    );
  }

  if (input.councilId && input.councilId.trim()) {
    db.prepare(
      `INSERT INTO citation_graph_council_nodes (council_id, paper_key, is_seed)
       VALUES (?, ?, ?)
       ON CONFLICT(council_id, paper_key)
       DO UPDATE SET is_seed = MAX(is_seed, excluded.is_seed)`,
    ).run(input.councilId, targetKey, input.isSeed ? 1 : 0);
  }

  return targetKey;
}

function upsertEdgeIntoDb(
  db: ReturnType<typeof getLibraryDb>,
  sourceKey: string,
  targetKey: string,
  relation: CitationGraphEdgeRelation,
  weight: number,
  provider: string,
): void {
  if (!sourceKey || !targetKey || sourceKey === targetKey) return;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO citation_graph_edges (source_key, target_key, relation, weight, provider, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(source_key, target_key, relation)
     DO UPDATE SET weight = MAX(weight, excluded.weight)`,
  ).run(sourceKey, targetKey, relation, Number.isFinite(weight) ? weight : 1.0, provider, now);
}

function mapStoredNode(
  row: StoredNodeRow,
  councilId?: string | null,
  evMaps?: ReturnType<typeof buildEvidenceLookupMaps>,
  libraryMaps?: ReturnType<typeof buildLibraryLookupMaps>,
): CitationGraphNode {
  const meta = safeJsonParse<NodeMetadata>(row.metadata_json, {});
  const inEvSet = new Set<string>();
  if (evMaps) {
    const cleanDoi = normalizeDoi(row.doi);
    const cleanOa = normalizeOpenAlexId(row.openalex_id);
    const ty = titleYearSignature(row.title, row.year);
    for (const ev of cleanDoi ? evMaps.byDoi.get(cleanDoi) ?? [] : []) inEvSet.add(ev.id);
    for (const ev of cleanOa ? evMaps.byOa.get(cleanOa) ?? [] : []) inEvSet.add(ev.id);
    for (const ev of ty ? evMaps.byTitleYear.get(ty) ?? [] : []) inEvSet.add(ev.id);
  }
  const resolvedLibDocId =
    row.in_library_doc_id ||
    findMatchingLibraryDocId(row.doi, row.title, libraryMaps?.byDoi, libraryMaps?.byTitle);

  return {
    paperKey: row.paper_key,
    doi: row.doi,
    openAlexId: row.openalex_id,
    title: row.title,
    authors: safeJsonParse<string[]>(row.authors_json, []),
    year: row.year,
    venue: row.venue,
    citationCount: Number(row.citation_count ?? 0),
    influentialScore: Number(row.influential_score ?? 0),
    isSeminal: Boolean(row.is_seminal),
    clusterId: row.cluster_id,
    inLibraryDocId: resolvedLibDocId,
    inEvidenceIds: Array.from(inEvSet),
    isSeed: Boolean(councilId && meta.seedForCouncilIds?.includes(councilId)),
    url: meta.url ?? (row.doi ? `https://doi.org/${row.doi}` : row.openalex_id ? `https://openalex.org/${row.openalex_id}` : null),
    abstract: meta.abstract ?? null,
    updatedAt: row.updated_at,
  };
}

function buildClusterLabel(titles: string[]): string {
  const counts = new Map<string, number>();
  for (const title of titles) {
    const tokens = normalizeTitleForKey(title)
      .split(' ')
      .filter((t) => t.length >= 4 && !STOPWORDS.has(t) && !/^\d+$/.test(t));
    const unique = new Set(tokens);
    for (const tok of unique) {
      counts.set(tok, (counts.get(tok) ?? 0) + 1);
    }
  }
  const top = Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 2)
    .map(([w]) => w.charAt(0).toUpperCase() + w.slice(1));
  return top.length > 0 ? top.join(' · ') : 'Cluster';
}

export interface GraphAnalysisResult {
  nodes: CitationGraphNode[];
  edges: CitationGraphEdge[];
  coCitedEdges: CitationGraphEdge[];
  clusters: CitationGraphCluster[];
  seminalPapers: CitationGraphNode[];
}

/**
 * Computes co-citation/bibliographic coupling edges, deterministic label-propagation clusters,
 * and seminal-paper influence scores over an in-memory graph snapshot.
 */
export function analyzeCitationGraph(
  inputNodes: CitationGraphNode[],
  directEdges: CitationGraphEdge[],
  options?: { currentYear?: number },
): GraphAnalysisResult {
  const currentYear = options?.currentYear ?? new Date().getFullYear();
  const nodeMap = new Map<string, CitationGraphNode>();
  for (const n of inputNodes) {
    nodeMap.set(n.paperKey, { ...n });
  }

  // Canonical citation adjacency: citer -> set of cited references
  const referencesByPaper = new Map<string, Set<string>>();
  const citersByPaper = new Map<string, Set<string>>();

  const addCitationLink = (citer: string, cited: string) => {
    if (!citer || !cited || citer === cited) return;
    if (!nodeMap.has(citer) || !nodeMap.has(cited)) return;
    let refs = referencesByPaper.get(citer);
    if (!refs) {
      refs = new Set();
      referencesByPaper.set(citer, refs);
    }
    refs.add(cited);
    let citers = citersByPaper.get(cited);
    if (!citers) {
      citers = new Set();
      citersByPaper.set(cited, citers);
    }
    citers.add(citer);
  };

  for (const edge of directEdges) {
    if (edge.relation === 'cites') {
      addCitationLink(edge.sourceKey, edge.targetKey);
    } else if (edge.relation === 'cited_by') {
      // sourceKey is cited by targetKey -> targetKey cites sourceKey
      addCitationLink(edge.targetKey, edge.sourceKey);
    }
  }

  // Compute co-citation (shared citers) + bibliographic coupling (shared references)
  const pairWeights = new Map<string, number>();
  const bumpPair = (a: string, b: string, delta: number) => {
    if (a === b) return;
    const [u, v] = a < b ? [a, b] : [b, a];
    const key = `${u}\0${v}`;
    pairWeights.set(key, (pairWeights.get(key) ?? 0) + delta);
  };

  // Shared citers (true co-citation)
  for (const refs of referencesByPaper.values()) {
    const arr = Array.from(refs).sort();
    for (let i = 0; i < arr.length; i += 1) {
      for (let j = i + 1; j < arr.length; j += 1) {
        bumpPair(arr[i], arr[j], 1);
      }
    }
  }

  // Shared references (bibliographic coupling)
  for (const citers of citersByPaper.values()) {
    const arr = Array.from(citers).sort();
    for (let i = 0; i < arr.length; i += 1) {
      for (let j = i + 1; j < arr.length; j += 1) {
        bumpPair(arr[i], arr[j], 1);
      }
    }
  }

  const now = new Date().toISOString();
  const coCitedEdges: CitationGraphEdge[] = Array.from(pairWeights.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, Math.max(80, nodeMap.size * 6))
    .map(([key, weight]) => {
      const [sourceKey, targetKey] = key.split('\0');
      return {
        sourceKey,
        targetKey,
        relation: 'co_cited' as const,
        weight,
        provider: 'local_cocitation',
        createdAt: now,
      };
    });

  // Undirected weighted adjacency for Label Propagation clustering
  const weightedAdj = new Map<string, Map<string, number>>();
  const addUndirected = (a: string, b: string, w: number) => {
    if (a === b || !nodeMap.has(a) || !nodeMap.has(b)) return;
    let ma = weightedAdj.get(a);
    if (!ma) {
      ma = new Map();
      weightedAdj.set(a, ma);
    }
    ma.set(b, (ma.get(b) ?? 0) + w);
    let mb = weightedAdj.get(b);
    if (!mb) {
      mb = new Map();
      weightedAdj.set(b, mb);
    }
    mb.set(a, (mb.get(a) ?? 0) + w);
  };

  for (const edge of directEdges) {
    if (edge.relation === 'co_cited') continue;
    addUndirected(edge.sourceKey, edge.targetKey, edge.relation === 'related' ? 1 : 1.5);
  }
  for (const edge of coCitedEdges) {
    addUndirected(edge.sourceKey, edge.targetKey, Math.max(1, edge.weight) * 2);
  }

  const sortedKeys = Array.from(nodeMap.keys()).sort();
  const labels = new Map<string, string>();
  for (const k of sortedKeys) labels.set(k, k);

  for (let iter = 0; iter < 20; iter += 1) {
    let changed = false;
    for (const k of sortedKeys) {
      const neighbors = weightedAdj.get(k);
      if (!neighbors || neighbors.size === 0) continue;
      const tally = new Map<string, number>();
      for (const [nb, weight] of neighbors.entries()) {
        const nbLabel = labels.get(nb) ?? nb;
        tally.set(nbLabel, (tally.get(nbLabel) ?? 0) + weight);
      }
      let bestLabel = labels.get(k) ?? k;
      let bestScore = -1;
      for (const [lbl, score] of tally.entries()) {
        if (score > bestScore || (score === bestScore && lbl < bestLabel)) {
          bestLabel = lbl;
          bestScore = score;
        }
      }
      if (bestLabel !== labels.get(k)) {
        labels.set(k, bestLabel);
        changed = true;
      }
    }
    if (!changed) break;
  }

  // Renumber clusters deterministically by size descending
  const membersByRawLabel = new Map<string, string[]>();
  for (const k of sortedKeys) {
    const lbl = labels.get(k) ?? k;
    const list = membersByRawLabel.get(lbl);
    if (list) list.push(k);
    else membersByRawLabel.set(lbl, [k]);
  }
  const orderedGroups = Array.from(membersByRawLabel.values()).sort(
    (a, b) => b.length - a.length || a[0].localeCompare(b[0]),
  );

  orderedGroups.forEach((group, clusterIdx) => {
    for (const key of group) {
      const node = nodeMap.get(key);
      if (node) node.clusterId = clusterIdx;
    }
  });

  // Compute local damped PageRank (12 power iterations) + seminal influence score
  const prDamping = 0.85;
  const prN = Math.max(1, sortedKeys.length);
  let pageRank = new Map<string, number>();
  for (const k of sortedKeys) pageRank.set(k, 1 / prN);
  for (let iter = 0; iter < 12; iter += 1) {
    const nextPr = new Map<string, number>();
    let danglingSum = 0;
    for (const k of sortedKeys) {
      if ((referencesByPaper.get(k)?.size ?? 0) === 0) {
        danglingSum += pageRank.get(k) ?? 0;
      }
    }
    const base = (1 - prDamping) / prN + (prDamping * danglingSum) / prN;
    for (const k of sortedKeys) {
      let incoming = 0;
      for (const citer of citersByPaper.get(k) ?? []) {
        const out = referencesByPaper.get(citer)?.size ?? 1;
        incoming += (pageRank.get(citer) ?? 0) / Math.max(1, out);
      }
      nextPr.set(k, base + prDamping * incoming);
    }
    pageRank = nextPr;
  }
  const maxPageRank = Math.max(1e-9, ...Array.from(pageRank.values()));

  const coCitSum = new Map<string, number>();
  for (const edge of coCitedEdges) {
    coCitSum.set(edge.sourceKey, (coCitSum.get(edge.sourceKey) ?? 0) + edge.weight);
    coCitSum.set(edge.targetKey, (coCitSum.get(edge.targetKey) ?? 0) + edge.weight);
  }

  const maxIn = Math.max(1, ...sortedKeys.map((k) => citersByPaper.get(k)?.size ?? 0));
  const maxCitLog = Math.max(1, ...sortedKeys.map((k) => Math.log10((nodeMap.get(k)?.citationCount ?? 0) + 1)));
  const maxVel = Math.max(
    1,
    ...sortedKeys.map((k) => {
      const n = nodeMap.get(k)!;
      const age = Math.max(1, currentYear - (n.year ?? currentYear) + 1);
      return (n.citationCount ?? 0) / age;
    }),
  );
  const maxCoCit = Math.max(1, ...sortedKeys.map((k) => coCitSum.get(k) ?? 0));
  const maxBridge = Math.max(1, orderedGroups.length - 1);

  for (const k of sortedKeys) {
    const node = nodeMap.get(k)!;
    const inDeg = citersByPaper.get(k)?.size ?? 0;
    const outDeg = referencesByPaper.get(k)?.size ?? 0;
    const coWeight = coCitSum.get(k) ?? 0;
    const age = Math.max(1, currentYear - (node.year ?? currentYear) + 1);
    const vel = (node.citationCount ?? 0) / age;
    const prNorm = (pageRank.get(k) ?? 0) / maxPageRank;

    const neighborClusters = new Set<number>();
    for (const nb of weightedAdj.get(k)?.keys() ?? []) {
      const cid = nodeMap.get(nb)?.clusterId;
      if (typeof cid === 'number' && cid !== node.clusterId) {
        neighborClusters.add(cid);
      }
    }

    const score =
      (inDeg / maxIn) * 24 +
      prNorm * 14 +
      (Math.log10((node.citationCount ?? 0) + 1) / maxCitLog) * 22 +
      (vel / maxVel) * 16 +
      (coWeight / maxCoCit) * 14 +
      (neighborClusters.size / maxBridge) * 10;

    node.inDegree = inDeg;
    node.outDegree = outDeg;
    node.coCitationWeight = coWeight;
    node.influentialScore = Math.round(Math.min(100, Math.max(0, score)) * 10) / 10;
    node.isSeminal = false;
  }

  const rankedByInfluence = Array.from(nodeMap.values()).sort(
    (a, b) => b.influentialScore - a.influentialScore || b.citationCount - a.citationCount,
  );
  const seminalCap = Math.max(1, Math.min(8, Math.ceil(rankedByInfluence.length * 0.25)));
  rankedByInfluence.forEach((n, idx) => {
    const qualifiesThreshold = n.influentialScore >= 55;
    const qualifiesTop = idx < seminalCap && ((n.inDegree ?? 0) >= 1 || n.citationCount >= 50);
    if (rankedByInfluence.length >= 2 && (qualifiesThreshold || qualifiesTop)) {
      n.isSeminal = true;
    } else if (rankedByInfluence.length === 1 && n.citationCount >= 50) {
      n.isSeminal = true;
    }
  });

  const clusters: CitationGraphCluster[] = orderedGroups.map((group, clusterIdx) => {
    const members = group
      .map((k) => nodeMap.get(k)!)
      .sort((a, b) => b.influentialScore - a.influentialScore || b.citationCount - a.citationCount);
    return {
      clusterId: clusterIdx,
      label: buildClusterLabel(members.map((m) => m.title)),
      nodeCount: members.length,
      seminalCount: members.filter((m) => m.isSeminal).length,
      topPaperKeys: members.slice(0, 3).map((m) => m.paperKey),
    };
  });

  const allNonCoEdges = directEdges.filter((e) => e.relation !== 'co_cited');
  const mergedEdges = [...allNonCoEdges, ...coCitedEdges];

  return {
    nodes: rankedByInfluence,
    edges: mergedEdges,
    coCitedEdges,
    clusters,
    seminalPapers: rankedByInfluence.filter((n) => n.isSeminal),
  };
}

export function findMissingKeyPapers(
  nodes: CitationGraphNode[],
  edges: CitationGraphEdge[],
  limit = 15,
): MissingKeyPaper[] {
  const seedKeys = new Set(
    nodes
      .filter((n) => n.isSeed || (n.inEvidenceIds && n.inEvidenceIds.length > 0))
      .map((n) => n.paperKey),
  );
  const citedBySeeds = new Map<string, Set<string>>();
  const coCitCounts = new Map<string, number>();

  for (const e of edges) {
    if (e.relation === 'cites' && seedKeys.has(e.sourceKey)) {
      let set = citedBySeeds.get(e.targetKey);
      if (!set) {
        set = new Set();
        citedBySeeds.set(e.targetKey, set);
      }
      set.add(e.sourceKey);
    } else if (e.relation === 'cited_by' && seedKeys.has(e.targetKey)) {
      let set = citedBySeeds.get(e.sourceKey);
      if (!set) {
        set = new Set();
        citedBySeeds.set(e.sourceKey, set);
      }
      set.add(e.targetKey);
    } else if (e.relation === 'co_cited') {
      if (seedKeys.has(e.sourceKey)) {
        coCitCounts.set(e.targetKey, (coCitCounts.get(e.targetKey) ?? 0) + e.weight);
      }
      if (seedKeys.has(e.targetKey)) {
        coCitCounts.set(e.sourceKey, (coCitCounts.get(e.sourceKey) ?? 0) + e.weight);
      }
    }
  }

  const missing: Array<MissingKeyPaper & { _rank: number }> = [];
  for (const n of nodes) {
    const inEv = Boolean(n.inEvidenceIds && n.inEvidenceIds.length > 0);
    const inLib = Boolean(n.inLibraryDocId);
    if (inEv || inLib) continue;

    const bySeeds = citedBySeeds.get(n.paperKey)?.size ?? 0;
    const coCit = coCitCounts.get(n.paperKey) ?? 0;
    const inDeg = n.inDegree ?? 0;

    // Prioritize papers cited/co-cited by corpus papers or influential/seminal discoveries.
    const reasons: string[] = [];
    if (bySeeds >= 2) reasons.push(`Cited by ${bySeeds} corpus papers`);
    else if (bySeeds === 1) reasons.push('Referenced by a corpus paper');
    else if (inDeg >= 2) reasons.push(`Cited by ${inDeg} papers in network`);
    if (coCit > 0) reasons.push(`co-citation weight ${coCit}`);
    if (n.citationCount > 0) reasons.push(`${n.citationCount.toLocaleString('en-US')} global citations`);
    if (n.isSeminal) reasons.push('seminal hub');
    if (reasons.length === 0) reasons.push('Discovered adjacent work absent from library & evidence');

    const rank =
      bySeeds * 32 +
      coCit * 16 +
      inDeg * 10 +
      n.influentialScore * 0.7 +
      Math.min(20, Math.log10((n.citationCount ?? 0) + 1) * 5) +
      (n.isSeminal ? 15 : 0);

    missing.push({
      paperKey: n.paperKey,
      doi: n.doi,
      openAlexId: n.openAlexId,
      title: n.title,
      authors: n.authors,
      year: n.year,
      venue: n.venue,
      url: n.url,
      citationCount: n.citationCount,
      influentialScore: n.influentialScore,
      isSeminal: n.isSeminal,
      citedBySeedCount: bySeeds,
      coCitationCount: coCit,
      rationale: reasons.join(' · '),
      _rank: rank,
    });
  }

  // Filter out 0-ref disconnected noise; strictly prioritize >=2 corpus-referenced papers first.
  const referencedMissing = missing
    .filter((m) => m.citedBySeedCount >= 1 || m.coCitationCount >= 1 || m.isSeminal)
    .sort((a, b) => {
      const aMulti = a.citedBySeedCount >= 2 || a.coCitationCount >= 2 ? 1 : 0;
      const bMulti = b.citedBySeedCount >= 2 || b.coCitationCount >= 2 ? 1 : 0;
      return bMulti - aMulti || b._rank - a._rank || b.citationCount - a.citationCount;
    });
  return referencedMissing
    .slice(0, Math.max(1, limit))
    .map(({ _rank: _drop, ...item }) => item);
}

function buildPayloadFromAnalysis(
  councilId: string | null | undefined,
  analysis: GraphAnalysisResult,
): CitationGraphPayload {
  const missingKeyPapers = findMissingKeyPapers(analysis.nodes, analysis.edges, 20);
  const edgeCountsByRelation: Record<CitationGraphEdgeRelation, number> = {
    cites: 0,
    cited_by: 0,
    related: 0,
    co_cited: 0,
  };
  for (const e of analysis.edges) {
    edgeCountsByRelation[e.relation] = (edgeCountsByRelation[e.relation] ?? 0) + 1;
  }

  return {
    councilId: councilId ?? null,
    nodes: analysis.nodes,
    edges: analysis.edges,
    clusters: analysis.clusters,
    seminalPapers: analysis.seminalPapers,
    missingKeyPapers,
    stats: {
      nodeCount: analysis.nodes.length,
      edgeCount: analysis.edges.length,
      clusterCount: analysis.clusters.length,
      seminalCount: analysis.seminalPapers.length,
      missingCount: missingKeyPapers.length,
      inLibraryCount: analysis.nodes.filter((n) => Boolean(n.inLibraryDocId)).length,
      inEvidenceCount: analysis.nodes.filter((n) => Boolean(n.inEvidenceIds?.length)).length,
      edgeCountsByRelation,
    },
    airGapEnabled: isAirGapEnabled(),
  };
}

function persistAnalysisToDb(analysis: GraphAnalysisResult, councilId?: string | null): void {
  runLibraryTransaction((db) => {
    ensureCitationGraphIndexes(db);
    const updateNode = db.prepare(
      `UPDATE citation_graph_nodes
       SET influential_score = ?, is_seminal = ?, cluster_id = ?
       WHERE paper_key = ?`,
    );
    for (const node of analysis.nodes) {
      updateNode.run(
        node.influentialScore,
        node.isSeminal ? 1 : 0,
        node.clusterId ?? null,
        node.paperKey,
      );
    }

    // Replace stale co_cited edges strictly within this subgraph so edges belonging to other councils are preserved
    const nodeKeys = analysis.nodes.map((n) => n.paperKey);
    for (let i = 0; i < nodeKeys.length; i += SQL_IN_CHUNK_SIZE) {
      const srcChunk = nodeKeys.slice(i, i + SQL_IN_CHUNK_SIZE);
      const srcPlaceholders = srcChunk.map(() => '?').join(',');
      for (let j = 0; j < nodeKeys.length; j += SQL_IN_CHUNK_SIZE) {
        const tgtChunk = nodeKeys.slice(j, j + SQL_IN_CHUNK_SIZE);
        const tgtPlaceholders = tgtChunk.map(() => '?').join(',');
        if (councilId) {
          db.prepare(
            `DELETE FROM citation_graph_edges
             WHERE relation = 'co_cited'
               AND source_key IN (${srcPlaceholders})
               AND target_key IN (${tgtPlaceholders})
               AND NOT EXISTS (
                 SELECT 1
                 FROM citation_graph_council_nodes c1
                 JOIN citation_graph_council_nodes c2 ON c1.council_id = c2.council_id
                 WHERE c1.paper_key = citation_graph_edges.source_key
                   AND c2.paper_key = citation_graph_edges.target_key
                   AND c1.council_id != ?
               )`,
          ).run(...srcChunk, ...tgtChunk, councilId);
        } else {
          db.prepare(
            `DELETE FROM citation_graph_edges
             WHERE relation = 'co_cited'
               AND source_key IN (${srcPlaceholders})
               AND target_key IN (${tgtPlaceholders})`,
          ).run(...srcChunk, ...tgtChunk);
        }
      }
    }

    if (analysis.coCitedEdges.length > 0) {
      const now = new Date().toISOString();
      const upsertCoEdge = db.prepare(
        `INSERT INTO citation_graph_edges (source_key, target_key, relation, weight, provider, created_at)
         VALUES (?, ?, 'co_cited', ?, ?, ?)
         ON CONFLICT(source_key, target_key, relation)
         DO UPDATE SET weight = MAX(weight, excluded.weight)`,
      );
      for (const e of analysis.coCitedEdges) {
        if (!e.sourceKey || !e.targetKey || e.sourceKey === e.targetKey) continue;
        upsertCoEdge.run(
          e.sourceKey,
          e.targetKey,
          Number.isFinite(e.weight) ? e.weight : 1.0,
          e.provider,
          now,
        );
      }
    }
  });
}

function loadCouncilSubgraphRows(
  councilId?: string | null,
  seedKeysInput?: string[],
): { nodes: StoredNodeRow[]; edges: StoredEdgeRow[] } {
  const db = getLibraryDb();
  ensureCitationGraphIndexes(db);

  if (!councilId && (!seedKeysInput || seedKeysInput.length === 0)) {
    const allNodes = db.prepare('SELECT * FROM citation_graph_nodes').all() as unknown as StoredNodeRow[];
    const allEdges = db.prepare('SELECT * FROM citation_graph_edges').all() as unknown as StoredEdgeRow[];
    return { nodes: allNodes, edges: allEdges };
  }

  const includedKeys = new Set<string>(seedKeysInput ?? []);

  if (councilId) {
    const councilRows = db
      .prepare('SELECT paper_key FROM citation_graph_council_nodes WHERE council_id = ?')
      .all(councilId) as Array<{ paper_key: string }>;
    for (const row of councilRows) {
      includedKeys.add(row.paper_key);
    }

    const session = getCouncilSession(councilId);
    const evDois = new Set<string>();
    const evOas = new Set<string>();
    for (const ev of session?.evidence ?? []) {
      const d = normalizeDoi(ev.doi);
      if (d) evDois.add(d);
      const oa = normalizeOpenAlexId(ev.openAlexId);
      if (oa) evOas.add(oa);
    }

    const doiArr = Array.from(evDois);
    for (let offset = 0; offset < doiArr.length; offset += SQL_IN_CHUNK_SIZE) {
      const chunk = doiArr.slice(offset, offset + SQL_IN_CHUNK_SIZE);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = db
        .prepare(`SELECT paper_key FROM citation_graph_nodes WHERE doi IN (${placeholders})`)
        .all(...chunk) as Array<{ paper_key: string }>;
      for (const r of rows) includedKeys.add(r.paper_key);
    }

    const oaArr = Array.from(evOas);
    for (let offset = 0; offset < oaArr.length; offset += SQL_IN_CHUNK_SIZE) {
      const chunk = oaArr.slice(offset, offset + SQL_IN_CHUNK_SIZE);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = db
        .prepare(`SELECT paper_key FROM citation_graph_nodes WHERE openalex_id IN (${placeholders})`)
        .all(...chunk) as Array<{ paper_key: string }>;
      for (const r of rows) includedKeys.add(r.paper_key);
    }
  }

  if (includedKeys.size === 0) {
    return { nodes: [], edges: [] };
  }

  // Pull 1-hop connected neighbors via indexed source_key / target_key lookups.
  const includedArr = Array.from(includedKeys);
  const neighborKeys = new Set<string>(includedKeys);
  for (let offset = 0; offset < includedArr.length; offset += SQL_IN_CHUNK_SIZE) {
    const chunk = includedArr.slice(offset, offset + SQL_IN_CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(',');
    const outRows = db
      .prepare(`SELECT target_key FROM citation_graph_edges WHERE source_key IN (${placeholders})`)
      .all(...chunk) as Array<{ target_key: string }>;
    for (const r of outRows) neighborKeys.add(r.target_key);
    const inRows = db
      .prepare(`SELECT source_key FROM citation_graph_edges WHERE target_key IN (${placeholders})`)
      .all(...chunk) as Array<{ source_key: string }>;
    for (const r of inRows) neighborKeys.add(r.source_key);
  }

  const neighborArr = Array.from(neighborKeys);
  const nodes: StoredNodeRow[] = [];
  const edges: StoredEdgeRow[] = [];

  for (let offset = 0; offset < neighborArr.length; offset += SQL_IN_CHUNK_SIZE) {
    const chunk = neighborArr.slice(offset, offset + SQL_IN_CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(',');
    const nodeBatch = db
      .prepare(`SELECT * FROM citation_graph_nodes WHERE paper_key IN (${placeholders})`)
      .all(...chunk) as unknown as StoredNodeRow[];
    for (const n of nodeBatch) nodes.push(n);

    // Every edge with both endpoints in neighborKeys has source_key IN neighborKeys.
    const edgeBatch = db
      .prepare(`SELECT * FROM citation_graph_edges WHERE source_key IN (${placeholders})`)
      .all(...chunk) as unknown as StoredEdgeRow[];
    for (const e of edgeBatch) {
      if (neighborKeys.has(e.target_key)) {
        edges.push(e);
      }
    }
  }

  return { nodes, edges };
}

export function getCitationGraphForCouncil(councilId: string): CitationGraphPayload {
  const { nodes: nodeRows, edges: edgeRows } = loadCouncilSubgraphRows(councilId);
  const session = getCouncilSession(councilId);
  const evMaps = buildEvidenceLookupMaps(session?.evidence ?? []);
  const libraryMaps = nodeRows.some((r) => !r.in_library_doc_id)
    ? buildLibraryLookupMaps()
    : { byDoi: new Map<string, string>(), byTitle: new Map<string, string>() };

  const mappedNodes = nodeRows.map((row) => mapStoredNode(row, councilId, evMaps, libraryMaps));
  const mappedEdges: CitationGraphEdge[] = edgeRows.map((row) => ({
    sourceKey: row.source_key,
    targetKey: row.target_key,
    relation: row.relation,
    weight: Number(row.weight ?? 1),
    provider: row.provider,
    createdAt: row.created_at,
  }));

  const analysis = analyzeCitationGraph(mappedNodes, mappedEdges);
  return buildPayloadFromAnalysis(councilId, analysis);
}

async function assertNetworkUrlAllowed(url: string, fetchImpl: typeof fetch): Promise<void> {
  if (isAirGapEnabled()) {
    throw new AirGapViolationError('fetch', url, 'Outbound citation-graph lookup blocked by air-gap mode.');
  }
  if (!isSafeExternalUrl(url)) {
    throw new Error(`Blocked unsafe external URL: ${url}`);
  }
  if (fetchImpl === fetch) {
    await assertSafeResolvedUrl(url, { requirePublicDomain: true });
  }
}

export interface BuildCitationGraphParams {
  councilId?: string;
  seedDois?: string[];
  seedOpenAlexIds?: string[];
  seedEvidence?: EvidenceRecord[];
  maxSeeds?: number;
  maxHops?: 1 | 2;
  includeRelated?: boolean;
  includeForward?: boolean;
  offlineOnly?: boolean;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

export async function buildOrExpandCitationGraph(
  params: BuildCitationGraphParams,
): Promise<{
  graph: CitationGraphPayload;
  builtAt: string;
  offlineOnly: boolean;
  airGapEnabled: boolean;
  seedsProcessed: number;
  fetchedCount: number;
}> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const offlineOnly = Boolean(params.offlineOnly);
  const airGap = isAirGapEnabled();

  if (!offlineOnly && airGap) {
    throw new AirGapViolationError(
      'fetch',
      'https://api.openalex.org/works',
      'Air-gap mode is active. Use offlineOnly: true to build from cached library and evidence data.',
    );
  }

  const councilId = params.councilId?.trim() || undefined;
  const session = councilId ? getCouncilSession(councilId) : null;
  const evidence = params.seedEvidence ?? session?.evidence ?? [];
  const evMaps = buildEvidenceLookupMaps(evidence);
  const libraryMaps = buildLibraryLookupMaps();
  const maxSeeds = Math.min(20, Math.max(1, Math.floor(params.maxSeeds ?? 8)));
  const maxHops: 1 | 2 = params.maxHops === 2 ? 2 : 1;
  const includeRelated = params.includeRelated !== false;
  const includeForward = params.includeForward !== false;
  const rateScheduler = fetchImpl === fetch ? new ProviderRateScheduler() : null;
  const scheduleFetch = async <T>(provider: string, fn: () => Promise<T>): Promise<T> => {
    if (!rateScheduler) return fn();
    const providerId = (provider === 'openalex' || provider === 'crossref' || provider === 'pubmed' || provider === 'arxiv'
      ? provider
      : 'openalex') as 'openalex' | 'crossref' | 'pubmed' | 'arxiv';
    const waitMs = rateScheduler.getWaitMs(providerId);
    if (waitMs > 0) {
      await new Promise((r) => setTimeout(r, Math.min(waitMs, 500)));
    }
    return fn();
  };

  // Gather seed identifiers
  interface SeedCandidate {
    doi?: string;
    openAlexId?: string;
    title: string;
    authors?: string[];
    year?: number | null;
    venue?: string | null;
    citationCount?: number;
    url?: string;
    abstract?: string;
  }

  const seedList: SeedCandidate[] = [];
  const seenSeedTokens = new Set<string>();
  const addSeed = (seed: SeedCandidate) => {
    const cleanDoi = normalizeDoi(seed.doi);
    const cleanOa = normalizeOpenAlexId(seed.openAlexId);
    const token = cleanDoi ? `doi:${cleanDoi}` : cleanOa ? `oa:${cleanOa}` : `t:${normalizeTitleForKey(seed.title)}`;
    if (!token || token === 't:' || seenSeedTokens.has(token)) return;
    seenSeedTokens.add(token);
    seedList.push({ ...seed, doi: cleanDoi, openAlexId: cleanOa });
  };

  for (const rawDoi of params.seedDois ?? []) {
    const d = normalizeDoi(rawDoi);
    if (d) addSeed({ doi: d, title: `DOI ${d}` });
  }
  for (const rawOa of params.seedOpenAlexIds ?? []) {
    const oa = normalizeOpenAlexId(rawOa);
    if (oa) addSeed({ openAlexId: oa, title: `OpenAlex ${oa}` });
  }
  for (const ev of evidence) {
    if (ev.doi || ev.openAlexId || ev.title) {
      addSeed({
        doi: ev.doi,
        openAlexId: ev.openAlexId,
        title: ev.title,
        authors: ev.authors,
        year: ev.publicationYear ?? null,
        venue: ev.venue ?? null,
        citationCount: ev.citationCount ?? 0,
        url: ev.url,
        abstract: ev.rawSnippet,
      });
    }
  }
  if (seedList.length === 0) {
    const libDocs = listLibraryDocuments(councilId ? { councilId } : {}).slice(0, maxSeeds);
    for (const doc of libDocs) {
      addSeed({
        doi: doc.doi,
        title: doc.title,
        authors: doc.authors,
        year: doc.year ?? null,
        venue: doc.venue ?? null,
        url: doc.sourceUrl ?? undefined,
        abstract: doc.executiveSummary,
      });
    }
  }

  const activeSeeds = seedList.slice(0, maxSeeds);
  const touchedKeys: string[] = [];

  // Persist initial seed nodes locally first
  if (activeSeeds.length > 0) {
    runLibraryTransaction((db) => {
      for (const seed of activeSeeds) {
        const libId = findMatchingLibraryDocId(seed.doi, seed.title, libraryMaps.byDoi, libraryMaps.byTitle);
        const key = upsertNodeIntoDb(db, {
          doi: seed.doi,
          openAlexId: seed.openAlexId,
          title: seed.title,
          authors: seed.authors,
          year: seed.year,
          venue: seed.venue,
          citationCount: seed.citationCount,
          inLibraryDocId: libId,
          url: seed.url,
          abstract: seed.abstract,
          councilId,
          isSeed: true,
          provider: 'seed',
        });
        touchedKeys.push(key);
      }
    });
  }

  let fetchedCount = 0;

  if (!offlineOnly && activeSeeds.length > 0 && !params.signal?.aborted) {
    await assertNetworkUrlAllowed('https://api.openalex.org/works', fetchImpl);

    const seedBatchResults = await mapWithConcurrency(
      activeSeeds,
      CITATION_FETCH_CONCURRENCY,
      async (seed, sIdx) => {
        if (params.signal?.aborted) {
          return { seedKey: touchedKeys[sIdx], extraKeys: [] as string[], fetched: 0 };
        }
        let seedKey = touchedKeys[sIdx];
        const extraKeys: string[] = [];
        let localFetched = 0;

        let oaWork: AcademicPaperResult | null = null;
        if (seed.openAlexId || seed.doi) {
          oaWork = await scheduleFetch('openalex', () =>
            fetchOpenAlexWorkByIdentifier(seed.openAlexId ?? seed.doi!, {
              signal: params.signal,
              fetchImpl,
            }),
          );
        }

        if (oaWork && !params.signal?.aborted) {
          localFetched += 1;
          const refIds = (oaWork.referencedWorkIds ?? []).slice(0, 16);
          const relIds = includeRelated ? (oaWork.relatedWorkIds ?? []).slice(0, 10) : [];

          const [refPapers, citingPapers, relatedPapers] = await Promise.all([
            refIds.length > 0
              ? fetchOpenAlexWorksByIds(refIds, {
                  relation: 'reference',
                  hop: 1,
                  signal: params.signal,
                  fetchImpl,
                })
              : Promise.resolve<AcademicPaperResult[]>([]),
            includeForward && oaWork.openAlexId
              ? fetchOpenAlexCitingWorks(oaWork.openAlexId, {
                  limit: 12,
                  hop: 1,
                  signal: params.signal,
                  fetchImpl,
                })
              : Promise.resolve<AcademicPaperResult[]>([]),
            relIds.length > 0
              ? fetchOpenAlexWorksByIds(relIds, {
                  relation: 'related',
                  hop: 1,
                  signal: params.signal,
                  fetchImpl,
                })
              : Promise.resolve<AcademicPaperResult[]>([]),
          ]);

          localFetched += refPapers.length + citingPapers.length + relatedPapers.length;

          runLibraryTransaction((db) => {
            seedKey = upsertNodeIntoDb(db, {
              paperKey: seedKey,
              doi: oaWork!.doi ?? seed.doi,
              openAlexId: oaWork!.openAlexId ?? seed.openAlexId,
              title: oaWork!.title,
              authors: oaWork!.authors,
              year: oaWork!.publicationYear ?? seed.year,
              venue: oaWork!.venue ?? seed.venue,
              citationCount: oaWork!.citationCount ?? seed.citationCount,
              inLibraryDocId: findMatchingLibraryDocId(
                oaWork!.doi ?? seed.doi,
                oaWork!.title,
                libraryMaps.byDoi,
                libraryMaps.byTitle,
              ),
              url: oaWork!.url,
              abstract: oaWork!.abstract,
              councilId,
              isSeed: true,
              provider: 'openalex',
            });

            for (const ref of refPapers) {
              const refKey = upsertNodeIntoDb(db, {
                doi: ref.doi,
                openAlexId: ref.openAlexId,
                title: ref.title,
                authors: ref.authors,
                year: ref.publicationYear ?? null,
                venue: ref.venue ?? null,
                citationCount: ref.citationCount ?? 0,
                inLibraryDocId: findMatchingLibraryDocId(
                  ref.doi,
                  ref.title,
                  libraryMaps.byDoi,
                  libraryMaps.byTitle,
                ),
                url: ref.url,
                abstract: ref.abstract,
                councilId,
                isSeed: false,
                provider: 'openalex',
              });
              upsertEdgeIntoDb(db, seedKey, refKey, 'cites', 1.0, 'openalex');
              extraKeys.push(refKey);
            }

            for (const citing of citingPapers) {
              const citingKey = upsertNodeIntoDb(db, {
                doi: citing.doi,
                openAlexId: citing.openAlexId,
                title: citing.title,
                authors: citing.authors,
                year: citing.publicationYear ?? null,
                venue: citing.venue ?? null,
                citationCount: citing.citationCount ?? 0,
                inLibraryDocId: findMatchingLibraryDocId(
                  citing.doi,
                  citing.title,
                  libraryMaps.byDoi,
                  libraryMaps.byTitle,
                ),
                url: citing.url,
                abstract: citing.abstract,
                councilId,
                isSeed: false,
                provider: 'openalex',
              });
              upsertEdgeIntoDb(db, seedKey, citingKey, 'cited_by', 1.0, 'openalex');
              extraKeys.push(citingKey);
            }

            for (const rel of relatedPapers) {
              const relKey = upsertNodeIntoDb(db, {
                doi: rel.doi,
                openAlexId: rel.openAlexId,
                title: rel.title,
                authors: rel.authors,
                year: rel.publicationYear ?? null,
                venue: rel.venue ?? null,
                citationCount: rel.citationCount ?? 0,
                inLibraryDocId: findMatchingLibraryDocId(
                  rel.doi,
                  rel.title,
                  libraryMaps.byDoi,
                  libraryMaps.byTitle,
                ),
                url: rel.url,
                abstract: rel.abstract,
                councilId,
                isSeed: false,
                provider: 'openalex',
              });
              upsertEdgeIntoDb(db, seedKey, relKey, 'related', 0.8, 'openalex');
              extraKeys.push(relKey);
            }
          });
        }

        // Crossref DOI reference enrichment (fills references when OpenAlex misses them or lacks DOI edges)
        if (!params.signal?.aborted && seed.doi && (!oaWork || (oaWork.referencedWorkIds?.length ?? 0) === 0)) {
          await assertNetworkUrlAllowed(`https://api.crossref.org/works/${encodeURIComponent(seed.doi)}`, fetchImpl);
          const crMeta = await scheduleFetch('crossref', () =>
            lookupCrossrefDoiMetadata(seed.doi!, {
              signal: params.signal,
              fetchImpl,
              bypassCache: fetchImpl !== fetch,
            }),
          );
          if (crMeta?.found) {
            localFetched += 1;
            runLibraryTransaction((db) => {
              seedKey = upsertNodeIntoDb(db, {
                paperKey: seedKey,
                doi: crMeta.doi,
                title: crMeta.title ?? seed.title,
                authors: crMeta.authors ?? seed.authors,
                year: crMeta.publicationYear ?? seed.year,
                venue: crMeta.venue ?? seed.venue,
                citationCount: crMeta.citationCount ?? seed.citationCount,
                url: crMeta.url ?? seed.url,
                abstract: crMeta.abstract ?? seed.abstract,
                councilId,
                isSeed: true,
                provider: 'crossref',
              });
              for (const refDoi of (crMeta.referencedDois ?? []).slice(0, 20)) {
                const refKey = upsertNodeIntoDb(db, {
                  doi: refDoi,
                  title: `DOI ${refDoi}`,
                  inLibraryDocId: findMatchingLibraryDocId(refDoi, undefined, libraryMaps.byDoi),
                  councilId,
                  isSeed: false,
                  provider: 'crossref',
                });
                upsertEdgeIntoDb(db, seedKey, refKey, 'cites', 1.0, 'crossref');
                extraKeys.push(refKey);
              }
            });
          }
        }

        return { seedKey, extraKeys, fetched: localFetched };
      },
    );

    for (let sIdx = 0; sIdx < seedBatchResults.length; sIdx += 1) {
      const res = seedBatchResults[sIdx];
      touchedKeys[sIdx] = res.seedKey;
      fetchedCount += res.fetched;
      for (const k of res.extraKeys) touchedKeys.push(k);
    }

    // Optional Hop-2 expansion over top newly discovered 1-hop neighbors when maxHops === 2.
    if (maxHops >= 2 && !params.signal?.aborted) {
      const hop1Db = getLibraryDb();
      const seedKeySet = new Set(touchedKeys.slice(0, activeSeeds.length));
      const hop1Unique = Array.from(new Set(touchedKeys)).filter((k) => !seedKeySet.has(k));
      const scoreByKey = new Map<string, { influentialScore: number; citationCount: number }>();
      for (let offset = 0; offset < hop1Unique.length; offset += SQL_IN_CHUNK_SIZE) {
        const chunk = hop1Unique.slice(offset, offset + SQL_IN_CHUNK_SIZE);
        const placeholders = chunk.map(() => '?').join(',');
        const scoreRows = hop1Db
          .prepare(
            `SELECT paper_key, influential_score, citation_count
             FROM citation_graph_nodes
             WHERE paper_key IN (${placeholders})`,
          )
          .all(...chunk) as Array<{
          paper_key: string;
          influential_score: number | null;
          citation_count: number | null;
        }>;
        for (const r of scoreRows) {
          scoreByKey.set(r.paper_key, {
            influentialScore: Number(r.influential_score ?? 0),
            citationCount: Number(r.citation_count ?? 0),
          });
        }
      }
      const hop1Candidates = hop1Unique
        .sort((a, b) => {
          const sa = scoreByKey.get(a) ?? { influentialScore: 0, citationCount: 0 };
          const sb = scoreByKey.get(b) ?? { influentialScore: 0, citationCount: 0 };
          if (sb.influentialScore !== sa.influentialScore) {
            return sb.influentialScore - sa.influentialScore;
          }
          return sb.citationCount - sa.citationCount;
        })
        .slice(0, Math.min(maxSeeds, 6));

      const hop2Results = await mapWithConcurrency(
        hop1Candidates,
        CITATION_FETCH_CONCURRENCY,
        async (hopKey) => {
          if (params.signal?.aborted) return { extraKeys: [] as string[], fetched: 0 };
          const row = hop1Db
            .prepare('SELECT openalex_id, doi FROM citation_graph_nodes WHERE paper_key = ?')
            .get(hopKey) as { openalex_id: string | null; doi: string | null } | undefined;
          const lookupId = row?.openalex_id || row?.doi;
          if (!lookupId) return { extraKeys: [] as string[], fetched: 0 };
          const hopWork = await scheduleFetch('openalex', () =>
            fetchOpenAlexWorkByIdentifier(lookupId, {
              signal: params.signal,
              fetchImpl,
            }),
          );
          if (!hopWork || params.signal?.aborted) return { extraKeys: [] as string[], fetched: 0 };
          let localFetched = 1;
          const extraKeys: string[] = [];
          const hop2RefIds = (hopWork.referencedWorkIds ?? []).slice(0, 10);
          if (hop2RefIds.length > 0) {
            const hop2Refs = await scheduleFetch('openalex', () =>
              fetchOpenAlexWorksByIds(hop2RefIds, {
                signal: params.signal,
                fetchImpl,
              }),
            );
            localFetched += hop2Refs.length;
            runLibraryTransaction((db) => {
              for (const ref of hop2Refs) {
                const refKey = upsertNodeIntoDb(db, {
                  doi: ref.doi,
                  openAlexId: ref.openAlexId,
                  title: ref.title,
                  authors: ref.authors,
                  year: ref.publicationYear ?? null,
                  venue: ref.venue ?? null,
                  citationCount: ref.citationCount ?? 0,
                  inLibraryDocId: findMatchingLibraryDocId(ref.doi, ref.title, libraryMaps.byDoi, libraryMaps.byTitle),
                  url: ref.url,
                  abstract: ref.abstract,
                  councilId,
                  isSeed: false,
                  provider: 'openalex',
                });
                upsertEdgeIntoDb(db, hopKey, refKey, 'cites', 0.85, 'openalex');
                extraKeys.push(refKey);
              }
            });
          }
          return { extraKeys, fetched: localFetched };
        },
      );

      for (const r of hop2Results) {
        fetchedCount += r.fetched;
        for (const k of r.extraKeys) touchedKeys.push(k);
      }
    }
  }

  // Load subgraph, analyze clusters/seminal scores/co-citations, persist analysis
  const { nodes: nodeRows, edges: edgeRows } = loadCouncilSubgraphRows(councilId, touchedKeys);
  const mappedNodes = nodeRows.map((r) => mapStoredNode(r, councilId, evMaps, libraryMaps));
  const mappedEdges: CitationGraphEdge[] = edgeRows.map((r) => ({
    sourceKey: r.source_key,
    targetKey: r.target_key,
    relation: r.relation,
    weight: Number(r.weight ?? 1),
    provider: r.provider,
    createdAt: r.created_at,
  }));

  const analysis = analyzeCitationGraph(mappedNodes, mappedEdges);
  persistAnalysisToDb(analysis, councilId);

  return {
    graph: buildPayloadFromAnalysis(councilId, analysis),
    builtAt: new Date().toISOString(),
    offlineOnly,
    airGapEnabled: isAirGapEnabled(),
    seedsProcessed: activeSeeds.length,
    fetchedCount,
  };
}

export interface EnqueueCandidateInput {
  paperKey: string;
  doi?: string | null;
  openAlexId?: string | null;
  title: string;
  authors?: string[];
  year?: number | null;
  venue?: string | null;
  url?: string | null;
  abstract?: string | null;
  citationCount?: number;
  citationRelation?: 'reference' | 'cited_by' | 'related';
  identificationSource: 'citation_snowballing_backward' | 'citation_snowballing_forward' | 'research_alert';
  citedFromEvidenceId?: string;
  queryLabel: string;
}

function getOrInitPrismaStateForSession(session: CouncilSession): Prisma2020State {
  const existing = loadPrisma2020State<Prisma2020State>(session.id);
  if (existing) return existing;
  const fresh = createInitialPrisma2020State(session.evidence, session.prismaScreening);
  savePrisma2020State(session.id, fresh);
  return fresh;
}

function isCandidateDuplicateInEvidence(
  candidate: EnqueueCandidateInput,
  evMaps: ReturnType<typeof buildEvidenceLookupMaps>,
  seenKeys: Set<string>,
): boolean {
  const cleanDoi = normalizeDoi(candidate.doi);
  const cleanOa = normalizeOpenAlexId(candidate.openAlexId);
  const urlKey = candidate.url ? candidate.url.trim().toLowerCase() : '';
  const ty = titleYearSignature(candidate.title, candidate.year);
  const pKey = candidate.paperKey;

  if (seenKeys.has(pKey)) return true;
  if (cleanDoi && evMaps.byDoi.has(cleanDoi)) return true;
  if (cleanOa && evMaps.byOa.has(cleanOa)) return true;
  if (urlKey && evMaps.byUrl.has(urlKey)) return true;
  if (ty && evMaps.byTitleYear.has(ty)) return true;
  return false;
}

/**
 * Adds deduplicated candidate papers into a council's evidence ledger & PRISMA 2020 screening queue.
 * Shared by both citation snowballing and research alert hit imports.
 */
export function enqueueCandidatesToCouncilPrisma(
  councilId: string,
  candidates: EnqueueCandidateInput[],
): {
  session: CouncilSession | null;
  added: Array<{ candidate: EnqueueCandidateInput; evidenceId: string }>;
  skippedDuplicates: number;
  prismaState: Prisma2020State | null;
} {
  const session = getCouncilSession(councilId);
  if (!session) {
    return { session: null, added: [], skippedDuplicates: 0, prismaState: null };
  }

  const evMaps = buildEvidenceLookupMaps(session.evidence);
  const seenKeys = new Set<string>();
  const now = new Date().toISOString();
  const added: Array<{ candidate: EnqueueCandidateInput; evidenceId: string }> = [];
  let skippedDuplicates = 0;

  const prevPrisma = getOrInitPrismaStateForSession(session);
  const existingPrismaRecords = { ...prevPrisma.records };

  for (const cand of candidates) {
    if (isCandidateDuplicateInEvidence(cand, evMaps, seenKeys)) {
      skippedDuplicates += 1;
      continue;
    }
    seenKeys.add(cand.paperKey);

    const evId = allocateSessionEvidenceId(session);
    const cleanDoi = normalizeDoi(cand.doi);
    const cleanOa = normalizeOpenAlexId(cand.openAlexId);
    const url =
      cand.url && /^https?:\/\//i.test(cand.url)
        ? cand.url
        : cleanDoi
          ? `https://doi.org/${cleanDoi}`
          : cleanOa
            ? `https://openalex.org/${cleanOa}`
            : `https://scholar.google.com/scholar?q=${encodeURIComponent(cand.title)}`;

    const record: EvidenceRecord = {
      id: evId,
      provider: cleanOa ? 'openalex' : 'crossref',
      requestedProvider: cleanOa ? 'openalex' : 'crossref',
      query: cand.queryLabel,
      url,
      title: cand.title,
      rawSnippet: (cand.abstract || `${cand.title}${cand.venue ? ` (${cand.venue})` : ''}.`).slice(0, 900),
      extractedFacts: [
        `${(cand.authors ?? []).slice(0, 3).join(', ')}${cand.year ? ` (${cand.year})` : ''}${cand.venue ? ` · ${cand.venue}` : ''}${cand.citationCount ? ` · ${cand.citationCount} citations` : ''}${cleanDoi ? ` · DOI: ${cleanDoi}` : ''} · via ${cand.identificationSource}`,
      ],
      retrievedBy: 'citation-graph',
      retrievedAt: now,
      publishedDate: cand.year ? String(cand.year) : undefined,
      doi: cleanDoi,
      authors: cand.authors ?? [],
      venue: cand.venue ?? undefined,
      publicationYear: cand.year ?? undefined,
      citationCount: cand.citationCount ?? 0,
      openAlexId: cleanOa,
      citationHop: cand.identificationSource === 'research_alert' ? 0 : 1,
      citationRelation: cand.citationRelation,
      citedFromEvidenceId: cand.citedFromEvidenceId,
      identificationSource: cand.identificationSource,
    };

    session.evidence.push(record);
    // Update lookup maps immediately so within-batch duplicates are skipped cleanly.
    if (cleanDoi) evMaps.byDoi.set(cleanDoi, [record]);
    if (cleanOa) evMaps.byOa.set(cleanOa, [record]);
    evMaps.byUrl.set(url.trim().toLowerCase(), [record]);
    const ty = titleYearSignature(cand.title, cand.year);
    if (ty) evMaps.byTitleYear.set(ty, [record]);

    existingPrismaRecords[evId] = {
      evidenceId: evId,
      identificationSource: cand.identificationSource,
      titleAbstract: {
        decision: 'unscreened',
        reason: `Queued via ${cand.identificationSource.replace(/_/g, ' ')}`,
        votes: {},
        updatedAt: now,
      },
      fullText: {
        decision: 'unscreened',
        votes: {},
        updatedAt: now,
      },
    };

    added.push({ candidate: cand, evidenceId: evId });
  }

  // Re-run canonical PRISMA deduplication and counts across the updated evidence array.
  const deduplication = deduplicatePrismaRecords(session.evidence);
  const nextPrisma: Prisma2020State = {
    deduplication,
    records: existingPrismaRecords,
    counts: computePrisma2020Counts(deduplication, existingPrismaRecords),
    updatedAt: now,
  };
  savePrisma2020State(session.id, nextPrisma);

  // Keep legacy prismaScreening.records aligned with unscreened queue additions.
  const existingScreening = session.prismaScreening?.records ?? [];
  const legacyById = new Map<string, PrismaScreeningRecord>(
    existingScreening.map((r) => [r.evidenceId, r]),
  );
  for (const item of added) {
    if (!legacyById.has(item.evidenceId)) {
      legacyById.set(item.evidenceId, {
        evidenceId: item.evidenceId,
        decision: 'unscreened',
        reason: `Queued via ${item.candidate.identificationSource.replace(/_/g, ' ')}`,
        updatedAt: now,
      });
    }
  }
  const mergedLegacy = Array.from(legacyById.values());
  session.prismaScreening = {
    inclusionCriteria: session.prismaScreening?.inclusionCriteria ?? '',
    exclusionCriteria: session.prismaScreening?.exclusionCriteria ?? '',
    records: mergedLegacy,
    counts: {
      identified: nextPrisma.counts.identified,
      deduplicated: deduplication.uniqueCount,
      screened: nextPrisma.counts.recordsScreened,
      excluded: nextPrisma.counts.recordsExcludedTitleAbstract + nextPrisma.counts.reportsExcludedFullText,
      maybe: nextPrisma.counts.maybeCount,
      included: nextPrisma.counts.studiesIncluded,
      unscreened: nextPrisma.counts.unscreenedCount,
    },
    updatedAt: now,
  };

  persistAndBroadcastSession(session, true);
  return { session, added, skippedDuplicates, prismaState: nextPrisma };
}

export async function snowballCouncilToPrisma(params: {
  councilId: string;
  direction: 'backward' | 'forward' | 'both';
  seedKeys?: string[];
  paperKeys?: string[];
  limit?: number;
  offlineOnly?: boolean;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}): Promise<SnowballToPrismaResponse> {
  const session = getCouncilSession(params.councilId);
  if (!session) {
    throw new Error(`Council session not found: ${params.councilId}`);
  }
  const limit = Math.min(100, Math.max(1, Math.floor(params.limit ?? 25)));
  let graph = getCitationGraphForCouncil(params.councilId);

  // If online and graph is empty, build it first from session seeds.
  if (graph.nodes.length === 0 && !params.offlineOnly && !isAirGapEnabled()) {
    const built = await buildOrExpandCitationGraph({
      councilId: params.councilId,
      offlineOnly: false,
      fetchImpl: params.fetchImpl,
      signal: params.signal,
    });
    graph = built.graph;
  }

  const nodeByKey = new Map(graph.nodes.map((n) => [n.paperKey, n]));
  const explicitSeedSet =
    params.seedKeys && params.seedKeys.length > 0 ? new Set(params.seedKeys) : null;
  const seedKeys = explicitSeedSet
    ? explicitSeedSet
    : new Set(
        graph.nodes
          .filter((n) => n.isSeed || (n.inEvidenceIds && n.inEvidenceIds.length > 0))
          .map((n) => n.paperKey),
      );

  const selectedCandidates = new Map<
    string,
    { node: CitationGraphNode; dir: 'backward' | 'forward'; fromEvidenceId?: string; score: number }
  >();

  const consider = (
    node: CitationGraphNode | undefined,
    dir: 'backward' | 'forward',
    seedNode: CitationGraphNode | undefined,
  ) => {
    if (!node) return;
    if (explicitSeedSet && explicitSeedSet.has(node.paperKey)) return;
    const prev = selectedCandidates.get(node.paperKey);
    const score = node.influentialScore + Math.log10((node.citationCount ?? 0) + 1) * 5 + (node.isSeminal ? 15 : 0);
    if (!prev || score > prev.score) {
      selectedCandidates.set(node.paperKey, {
        node,
        dir,
        fromEvidenceId: seedNode?.inEvidenceIds?.[0],
        score,
      });
    }
  };

  if (params.paperKeys && params.paperKeys.length > 0) {
    const dirFallback: 'backward' | 'forward' = params.direction === 'forward' ? 'forward' : 'backward';
    for (const key of params.paperKeys) {
      const node = nodeByKey.get(key);
      if (!node) continue;
      const incoming = graph.edges.find((e) => e.relation === 'cites' && e.targetKey === key);
      const outgoing = graph.edges.find((e) => e.relation === 'cited_by' && e.targetKey === key);
      const dir: 'backward' | 'forward' = outgoing && !incoming ? 'forward' : dirFallback;
      selectedCandidates.set(key, {
        node,
        dir,
        fromEvidenceId: incoming
          ? nodeByKey.get(incoming.sourceKey)?.inEvidenceIds?.[0]
          : outgoing
            ? nodeByKey.get(outgoing.sourceKey)?.inEvidenceIds?.[0]
            : undefined,
        score: node.influentialScore + 100,
      });
    }
  } else {
    for (const edge of graph.edges) {
      if (
        (params.direction === 'backward' || params.direction === 'both') &&
        edge.relation === 'cites' &&
        (seedKeys.size === 0 || seedKeys.has(edge.sourceKey))
      ) {
        consider(nodeByKey.get(edge.targetKey), 'backward', nodeByKey.get(edge.sourceKey));
      }
      if (
        (params.direction === 'forward' || params.direction === 'both') &&
        edge.relation === 'cited_by' &&
        (seedKeys.size === 0 || seedKeys.has(edge.sourceKey))
      ) {
        consider(nodeByKey.get(edge.targetKey), 'forward', nodeByKey.get(edge.sourceKey));
      }
    }
  }

  const ordered = Array.from(selectedCandidates.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  const enqueueInputs: EnqueueCandidateInput[] = ordered.map(({ node, dir, fromEvidenceId }) => ({
    paperKey: node.paperKey,
    doi: node.doi,
    openAlexId: node.openAlexId,
    title: node.title,
    authors: node.authors,
    year: node.year,
    venue: node.venue,
    url: node.url,
    abstract: node.abstract,
    citationCount: node.citationCount,
    citationRelation: dir === 'backward' ? 'reference' : 'cited_by',
    identificationSource:
      dir === 'backward' ? 'citation_snowballing_backward' : 'citation_snowballing_forward',
    citedFromEvidenceId: fromEvidenceId,
    queryLabel: `citation-snowball:${dir}`,
  }));

  const result = enqueueCandidatesToCouncilPrisma(params.councilId, enqueueInputs);
  const candidates: SnowballCandidateResult[] = result.added.map(({ candidate, evidenceId }) => ({
    paperKey: candidate.paperKey,
    evidenceId,
    title: candidate.title,
    doi: candidate.doi,
    year: candidate.year,
    direction:
      candidate.identificationSource === 'citation_snowballing_forward' ? 'forward' : 'backward',
    identificationSource:
      candidate.identificationSource === 'citation_snowballing_forward'
        ? 'citation_snowballing_forward'
        : 'citation_snowballing_backward',
  }));

  return {
    addedCount: candidates.length,
    skippedDuplicates: result.skippedDuplicates,
    backwardAdded: candidates.filter((c) => c.direction === 'backward').length,
    forwardAdded: candidates.filter((c) => c.direction === 'forward').length,
    candidates,
    prismaCounts: result.prismaState
      ? {
          identified: result.prismaState.counts.identified,
          duplicatesRemoved: result.prismaState.counts.duplicatesRemoved,
          recordsScreened: result.prismaState.counts.recordsScreened,
          unscreenedCount: result.prismaState.counts.unscreenedCount,
          studiesIncluded: result.prismaState.counts.studiesIncluded,
        }
      : undefined,
    session: result.session ?? undefined,
  };
}
