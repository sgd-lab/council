import type { EvidenceRecord } from '../../src/council/types';
import type { VaultExtractedTable } from '../../src/council/ragCore';
import { estimateTokensFromChars } from '../costLedger';
import {
  DEFAULT_MMR_LAMBDA,
  DEFAULT_RRF_K,
  packContextWithBudget,
  type ContextCandidateChunk,
  type ContextCandidateTable,
} from '../engine/contextPacker';
import { findLibraryDocumentByDoi, getLibraryDocumentDetail } from '../libraryDb';
import type {
  EvidenceChunkLoader,
  LoadedDocumentSource,
  RetrievedChunk,
  RetrievedEvidenceContext,
  RetrievedTable,
} from './types';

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

export function stemToken(token: string): string {
  if (token.length <= 4 || /^\d/.test(token)) return token;
  if (token.endsWith('ies') && token.length > 5) return `${token.slice(0, -3)}y`;
  if (token.endsWith('ing') && token.length > 6) return token.slice(0, -3);
  if (token.endsWith('ed') && token.length > 5) return token.slice(0, -2);
  if (token.endsWith('es') && token.length > 5) return token.slice(0, -2);
  if (token.endsWith('ly') && token.length > 5) return token.slice(0, -2);
  if (token.endsWith('s') && !token.endsWith('ss') && token.length > 4) return token.slice(0, -1);
  return token;
}

export function tokenizeForRetrieval(text: string): string[] {
  const cleaned = text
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

export function extractNumericStrings(text: string): string[] {
  const cleaned = text.replace(/\[ev-\d+(?:\s*[,;]\s*ev-\d+)*\]/gi, ' ');
  const matches = cleaned.match(/\b\d+(?:,\d{3})*(?:\.\d+)?%?/g) ?? [];
  return matches.map((m) => m.replace(/,/g, ''));
}

export function linearizeTable(table: VaultExtractedTable): string {
  const headerLine = table.headers.length > 0 ? `| ${table.headers.join(' | ')} |` : '';
  const rowLines: string[] = [];
  for (const row of table.rows) {
    if (table.headers.length > 0) {
      const pairs = row.map((cell, idx) => {
        const h = table.headers[idx] || `Col${idx + 1}`;
        return `${h}: ${cell}`;
      });
      rowLines.push(pairs.join('; '));
    } else {
      rowLines.push(row.join(' | '));
    }
  }
  return [
    `[Table: ${table.title || table.id} (Page ${table.pageNumber})]`,
    headerLine,
    ...rowLines,
  ]
    .filter(Boolean)
    .join('\n');
}

export function parseMarkdownTablesFromText(text: string, baseId = 'md-tbl'): VaultExtractedTable[] {
  const lines = text.split(/\r?\n/);
  const tables: VaultExtractedTable[] = [];
  let i = 0;
  let tableIdx = 0;
  let currentPage = 1;

  while (i < lines.length) {
    const pageMarker = lines[i].match(/(?:^|\s)(?:page|p\.)\s*(\d{1,4})\b/i);
    if (pageMarker && lines[i].trim().length < 48) {
      currentPage = Number(pageMarker[1]) || currentPage;
    }

    const line = lines[i].trim();
    const nextLine = i + 1 < lines.length ? lines[i + 1].trim() : '';
    if (
      line.includes('|') &&
      /^\|?[\s:-]+\|[\s:|-]+$/.test(nextLine)
    ) {
      const parseRow = (r: string) =>
        r
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());

      const headers = parseRow(line).filter((c) => c.length > 0);
      const rows: string[][] = [];
      let j = i + 2;
      while (j < lines.length && lines[j].trim().includes('|') && lines[j].trim().length > 0) {
        const parsed = parseRow(lines[j].trim());
        if (parsed.some((c) => c.length > 0)) {
          rows.push(parsed);
        }
        j += 1;
      }

      if (headers.length >= 2 && rows.length >= 1) {
        tableIdx += 1;
        const prevLine = i > 0 ? lines[i - 1].trim() : '';
        const title =
          prevLine && prevLine.length < 120 && !prevLine.includes('|')
            ? prevLine.replace(/^#+\s*/, '')
            : `Table ${tableIdx}`;
        tables.push({
          id: `${baseId}-${tableIdx}`,
          title,
          pageNumber: currentPage,
          headers,
          rows,
        });
      }
      i = j;
      continue;
    }
    i += 1;
  }

  return tables;
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

export function parseCsvTablesFromText(text: string, baseId = 'csv-tbl'): VaultExtractedTable[] {
  const lines = text.split(/\r?\n/);
  const tables: VaultExtractedTable[] = [];
  let i = 0;
  let tableIdx = 0;
  let currentPage = 1;

  while (i < lines.length) {
    const pageMarker = lines[i].match(/(?:^|\s)(?:page|p\.)\s*(\d{1,4})\b/i);
    if (pageMarker && lines[i].trim().length < 48) {
      currentPage = Number(pageMarker[1]) || currentPage;
    }

    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.includes('|') || !trimmed.includes(',')) {
      i += 1;
      continue;
    }

    const firstCols = parseCsvLine(trimmed);
    if (firstCols.length < 3 || firstCols.some((c) => c.length > 64)) {
      i += 1;
      continue;
    }

    const blockRows: string[][] = [firstCols];
    let j = i + 1;
    while (j < lines.length) {
      const nextTrimmed = lines[j].trim();
      if (!nextTrimmed || !nextTrimmed.includes(',') || nextTrimmed.includes('|')) break;
      const cols = parseCsvLine(nextTrimmed);
      if (cols.length !== firstCols.length) break;
      blockRows.push(cols);
      j += 1;
    }

    if (blockRows.length >= 3) {
      const hasNumericData = blockRows
        .slice(1)
        .some((r) => r.some((cell) => /\d/.test(cell)));
      if (hasNumericData) {
        tableIdx += 1;
        const prevLine = i > 0 ? lines[i - 1].trim() : '';
        const title =
          prevLine && prevLine.length < 120 && !prevLine.includes(',')
            ? prevLine.replace(/^#+\s*/, '')
            : `CSV Table ${tableIdx}`;
        tables.push({
          id: `${baseId}-${tableIdx}`,
          title,
          pageNumber: currentPage,
          headers: blockRows[0],
          rows: blockRows.slice(1),
        });
      }
      i = j;
      continue;
    }
    i += 1;
  }

  return tables;
}

export function chunkFullTextForRetrieval(
  fullText: string,
  docId: string,
  chunkSize = 1350,
  overlap = 180,
): LoadedDocumentSource['chunks'] {
  const trimmed = fullText.trim();
  if (!trimmed) return [];

  const chunks: LoadedDocumentSource['chunks'] = [];
  let cursor = 0;
  let idx = 0;
  let currentPage = 1;
  let currentHeading = 'Body';

  while (cursor < trimmed.length) {
    let end = Math.min(trimmed.length, cursor + chunkSize);
    if (end < trimmed.length) {
      const paraBreak = trimmed.lastIndexOf('\n\n', end);
      if (paraBreak > cursor + Math.floor(chunkSize * 0.55)) {
        end = paraBreak;
      } else {
        const sentenceBreak = trimmed.lastIndexOf('. ', end);
        if (sentenceBreak > cursor + Math.floor(chunkSize * 0.6)) {
          end = sentenceBreak + 1;
        }
      }
    }

    const slice = trimmed.slice(cursor, end).trim();
    if (slice) {
      const pageMatch = slice.match(/(?:^|\n)\s*(?:---+\s*)?(?:page|p\.)\s*(\d{1,4})\b/i);
      if (pageMatch) {
        currentPage = Number(pageMatch[1]) || currentPage;
      } else {
        currentPage = Math.max(currentPage, Math.floor(cursor / 2800) + 1);
      }
      const headingMatch = slice.match(/(?:^|\n)#{1,4}\s+([^\n]{3,90})/);
      if (headingMatch) {
        currentHeading = headingMatch[1].trim();
      }
      idx += 1;
      chunks.push({
        id: `${docId}-chunk-${idx}`,
        pageNumber: currentPage,
        sectionHeading: currentHeading,
        text: slice,
        charStart: cursor,
        charEnd: end,
        isTableChunk: slice.includes('|') && /\|\s*---/.test(slice),
      });
    }

    if (end >= trimmed.length) break;
    cursor = Math.max(cursor + 1, end - overlap);
  }

  return chunks;
}

export function createLibraryChunkLoader(): EvidenceChunkLoader {
  return (evidence: EvidenceRecord): LoadedDocumentSource | null => {
    try {
      let detail = evidence.vaultDocId ? getLibraryDocumentDetail(evidence.vaultDocId) : null;
      if (!detail && evidence.doi) {
        const byDoi = findLibraryDocumentByDoi(evidence.doi);
        if (byDoi) {
          detail = getLibraryDocumentDetail(byDoi.id);
        }
      }
      if (!detail) return null;

      return {
        docId: detail.id,
        title: detail.title,
        chunks: detail.chunks.map((c) => ({
          id: c.id,
          pageNumber: c.pageNumber,
          sectionHeading: c.sectionHeading,
          text: c.text,
          charStart: c.charStart,
          charEnd: c.charEnd,
          isTableChunk: c.isTableChunk,
        })),
        tables: detail.tables,
        fullText: detail.pages.map((p) => `[Page ${p.pageNumber}]\n${p.text}`).join('\n\n'),
      };
    } catch {
      return null;
    }
  };
}

export interface PreparedDocTokens {
  length: number;
  tf: Map<string, number>;
  tokenSet: Set<string>;
  rawText: string;
  numericStrings: Set<string> | null;
}

export interface PreparedEvidenceIndex {
  evidenceId: string;
  loaded: LoadedDocumentSource | null;
  candidateChunks: LoadedDocumentSource['chunks'];
  allTables: VaultExtractedTable[];
  linearizedTables: string[];
  chunkTokens: PreparedDocTokens[];
  tableTokens: PreparedDocTokens[];
  chunkTokenMap: Map<string, Set<string>>;
  idfMap: Map<string, number>;
  avgDocLen: number;
  chunkSentencesCache: Map<
    string,
    Array<{ text: string; tokenSet: Set<string>; isComposite: boolean }>
  >;
  tableRowsCache: Map<string, Array<{ text: string; tokenSet: Set<string> }>>;
  sectionTokenCache: Map<string, Set<string>>;
  sectionNumbersCache: Map<string, unknown[]>;
  factsTokenCache: Map<string, Set<string>>;
}

function buildPreparedDocTokens(text: string): PreparedDocTokens {
  if (!text.trim()) {
    return {
      length: 0,
      tf: new Map(),
      tokenSet: new Set(),
      rawText: text,
      numericStrings: null,
    };
  }
  const docTokens = tokenizeForRetrieval(text);
  const tf = new Map<string, number>();
  for (let i = 0; i < docTokens.length; i += 1) {
    const tok = docTokens[i];
    tf.set(tok, (tf.get(tok) ?? 0) + 1);
  }
  return {
    length: docTokens.length,
    tf,
    tokenSet: new Set(tf.keys()),
    rawText: text,
    numericStrings: null,
  };
}

function getPreparedNumericStrings(doc: PreparedDocTokens): Set<string> {
  if (doc.numericStrings === null) {
    doc.numericStrings = new Set(extractNumericStrings(doc.rawText));
  }
  return doc.numericStrings;
}

export async function prepareEvidenceIndex(
  evidence: EvidenceRecord,
  loader: EvidenceChunkLoader,
): Promise<PreparedEvidenceIndex> {
  const loaded = await loader(evidence);
  const rawFullText = [
    loaded?.fullText || '',
    evidence.fullTextExcerpt || '',
    evidence.rawSnippet || '',
  ]
    .filter((s) => s.trim().length > 0)
    .join('\n\n');

  let candidateChunks: LoadedDocumentSource['chunks'] = [];
  if (loaded && loaded.chunks.length > 0) {
    candidateChunks = [...loaded.chunks];
  } else if (rawFullText.trim().length > 0) {
    candidateChunks = chunkFullTextForRetrieval(rawFullText, evidence.id, 1350, 180);
  }

  if (evidence.fullTextExcerpt && loaded && loaded.chunks.length > 0) {
    const excerptLen = evidence.fullTextExcerpt.length;
    const loadedChars = loaded.chunks.reduce((sum, c) => sum + c.text.length, 0);
    if (excerptLen > loadedChars + 500) {
      candidateChunks.push(
        ...chunkFullTextForRetrieval(evidence.fullTextExcerpt, `${evidence.id}-ext`, 1350, 180),
      );
    }
  }

  const parsedTablesMap = new Map<string, VaultExtractedTable>();
  for (const tbl of loaded?.tables ?? []) {
    parsedTablesMap.set(tbl.id, tbl);
  }
  for (const tbl of parseMarkdownTablesFromText(rawFullText, `${evidence.id}-mdtbl`)) {
    parsedTablesMap.set(tbl.id, tbl);
  }
  for (const tbl of parseCsvTablesFromText(rawFullText, `${evidence.id}-csvtbl`)) {
    parsedTablesMap.set(tbl.id, tbl);
  }
  const allTables = Array.from(parsedTablesMap.values());
  const linearizedTables = allTables.map((t) => linearizeTable(t));

  // Single-pass tokenization for both IDF and BM25 scoring + MMR token reuse
  const dfMap = new Map<string, number>();
  let totalDocLen = 0;
  const chunkTokens: PreparedDocTokens[] = new Array(candidateChunks.length);
  const chunkTokenMap = new Map<string, Set<string>>();

  for (let i = 0; i < candidateChunks.length; i += 1) {
    const chunk = candidateChunks[i];
    const prepared = buildPreparedDocTokens(chunk.text);
    chunkTokens[i] = prepared;
    chunkTokenMap.set(chunk.id, prepared.tokenSet);
    totalDocLen += prepared.length;
    for (const tok of prepared.tokenSet) {
      dfMap.set(tok, (dfMap.get(tok) ?? 0) + 1);
    }
  }

  const tableTokens: PreparedDocTokens[] = new Array(linearizedTables.length);
  for (let i = 0; i < linearizedTables.length; i += 1) {
    const prepared = buildPreparedDocTokens(linearizedTables[i]);
    tableTokens[i] = prepared;
    totalDocLen += prepared.length;
    for (const tok of prepared.tokenSet) {
      dfMap.set(tok, (dfMap.get(tok) ?? 0) + 1);
    }
  }

  const docCount = Math.max(1, candidateChunks.length + allTables.length);
  const avgDocLen = totalDocLen / docCount;
  const idfMap = new Map<string, number>();
  for (const [tok, df] of dfMap.entries()) {
    idfMap.set(tok, Math.log((docCount - df + 0.5) / (df + 0.5) + 1));
  }

  return {
    evidenceId: evidence.id,
    loaded,
    candidateChunks,
    allTables,
    linearizedTables,
    chunkTokens,
    tableTokens,
    chunkTokenMap,
    idfMap,
    avgDocLen,
    chunkSentencesCache: new Map(),
    tableRowsCache: new Map(),
    sectionTokenCache: new Map(),
    sectionNumbersCache: new Map(),
    factsTokenCache: new Map(),
  };
}

function scorePreparedDocAgainstClaim(
  uniqueClaimTokens: string[],
  claimNumberForms: Array<{ raw: string; bare: string; pct: string }>,
  doc: PreparedDocTokens,
  idfMap: Map<string, number>,
  avgDocLen: number,
): number {
  if (doc.length === 0) return 0;

  const k1 = 1.2;
  const b = 0.75;
  const norm = 1 - b + b * (doc.length / Math.max(1, avgDocLen));

  let bm25 = 0;
  let matchedUnique = 0;

  for (let i = 0; i < uniqueClaimTokens.length; i += 1) {
    const tok = uniqueClaimTokens[i];
    const freq = doc.tf.get(tok) ?? 0;
    if (freq > 0) {
      matchedUnique += 1;
      const idf = idfMap.get(tok) ?? 1.0;
      bm25 += idf * ((freq * (k1 + 1)) / (freq + k1 * norm));
    }
  }

  const coverageRatio = uniqueClaimTokens.length > 0 ? matchedUnique / uniqueClaimTokens.length : 0;

  let numberBoost = 0;
  if (claimNumberForms.length > 0) {
    const docNumbers = getPreparedNumericStrings(doc);
    for (let i = 0; i < claimNumberForms.length; i += 1) {
      const form = claimNumberForms[i];
      if (docNumbers.has(form.raw) || docNumbers.has(form.bare) || docNumbers.has(form.pct)) {
        numberBoost += 2.5;
      }
    }
  }

  return bm25 + coverageRatio * 3.0 + numberBoost;
}

export interface RetrieveEvidenceOptions {
  chunkLoader?: EvidenceChunkLoader;
  /** Optional per-batch cache of prepared evidence indices keyed by lowercased evidence.id. */
  evidenceCache?: Map<string, PreparedEvidenceIndex>;
  topKChunks?: number;
  maxTables?: number;
  maxContextChars?: number;
  /** Optional strict token budget for context packing (takes precedence over maxContextChars when set). */
  maxTokenBudget?: number;
  /** Optional dense query embedding for Hybrid RRF fusion (gracefully degrades to lexical when omitted). */
  queryEmbedding?: number[];
  /** RRF constant k (default 60). */
  rrfK?: number;
  /** MMR trade-off lambda in [0, 1] (default 0.72). */
  mmrLambda?: number;
  /** Drop near-duplicate chunks above redundancyThreshold (defaults to true when maxTokenBudget is set). */
  dropRedundant?: boolean;
  /** Similarity threshold above which near-duplicate chunks are dropped (default 0.82). */
  redundancyThreshold?: number;
}

const RETRIEVED_CONTEXT_SECTIONS = new WeakMap<RetrievedEvidenceContext, string[]>();

export function getRetrievedContextSections(
  context: RetrievedEvidenceContext,
): string[] | undefined {
  return RETRIEVED_CONTEXT_SECTIONS.get(context);
}

export async function retrieveEvidenceContextForClaim(
  claimText: string,
  evidence: EvidenceRecord,
  options?: RetrieveEvidenceOptions,
): Promise<RetrievedEvidenceContext> {
  const topKChunks = Math.max(1, options?.topKChunks ?? 5);
  const maxTables = Math.max(1, options?.maxTables ?? 4);
  const hasExplicitTokenBudget =
    typeof options?.maxTokenBudget === 'number' &&
    Number.isFinite(options.maxTokenBudget) &&
    options.maxTokenBudget > 0;
  const maxContextChars = Math.max(6000, options?.maxContextChars ?? 8000);
  const maxTokenBudget = hasExplicitTokenBudget
    ? Math.max(1, Math.floor(options!.maxTokenBudget!))
    : estimateTokensFromChars(maxContextChars);
  const dropRedundant = options?.dropRedundant ?? hasExplicitTokenBudget;
  const loader = options?.chunkLoader ?? createLibraryChunkLoader();

  const cacheKey = evidence.id.toLowerCase();
  let prepared = options?.evidenceCache?.get(cacheKey);
  if (!prepared) {
    prepared = await prepareEvidenceIndex(evidence, loader);
    options?.evidenceCache?.set(cacheKey, prepared);
  }

  const claimTokens = tokenizeForRetrieval(claimText);
  const uniqueClaimTokens = Array.from(new Set(claimTokens));
  const claimNumbers = extractNumericStrings(claimText);
  const claimNumberForms = claimNumbers.map((num) => {
    const bare = num.replace(/%$/, '');
    return { raw: num, bare, pct: `${bare}%` };
  });

  type EnrichedChunkCandidate = ContextCandidateChunk & LoadedDocumentSource['chunks'][number];

  const chunkCandidates: EnrichedChunkCandidate[] = prepared.candidateChunks.map((chunk, idx) => ({
    ...chunk,
    evidenceId: evidence.id,
    lexicalScore: scorePreparedDocAgainstClaim(
      uniqueClaimTokens,
      claimNumberForms,
      prepared.chunkTokens[idx],
      prepared.idfMap,
      prepared.avgDocLen,
    ),
  }));

  type EnrichedTableCandidate = ContextCandidateTable & RetrievedTable;

  const tableCandidates: EnrichedTableCandidate[] = prepared.allTables.map((table, idx) => {
    const linearizedText = prepared.linearizedTables[idx];
    const score = scorePreparedDocAgainstClaim(
      uniqueClaimTokens,
      claimNumberForms,
      prepared.tableTokens[idx],
      prepared.idfMap,
      prepared.avgDocLen,
    );
    return {
      ...table,
      evidenceId: evidence.id,
      linearizedText,
      score,
    };
  });

  const facts = (evidence.extractedFacts ?? []).slice(0, 12);
  const header = `[${evidence.id}] "${evidence.title}" (${evidence.venue || evidence.url})`;

  const packed = packContextWithBudget({
    query: claimText,
    queryEmbedding: options?.queryEmbedding,
    chunks: chunkCandidates,
    tables: tableCandidates,
    maxTokenBudget,
    maxChunks: topKChunks,
    maxTables,
    rrfK: options?.rrfK ?? DEFAULT_RRF_K,
    mmrLambda: options?.mmrLambda ?? DEFAULT_MMR_LAMBDA,
    dropRedundant,
    redundancyThreshold: options?.redundancyThreshold,
    documentHeader: header,
    extractedFacts: facts,
    precomputedChunkTokens: prepared.chunkTokenMap,
  });

  const scoredChunks: RetrievedChunk[] = packed.selectedChunks.map((sel) => ({
    id: sel.candidate.id,
    pageNumber: sel.candidate.pageNumber,
    sectionHeading: sel.candidate.sectionHeading,
    text: sel.candidate.text,
    charStart: sel.candidate.charStart,
    charEnd: sel.candidate.charEnd,
    score: sel.lexicalScore,
    isTableChunk: sel.candidate.isTableChunk,
    ...(sel.candidate.embedding ? { embedding: sel.candidate.embedding } : {}),
    rrfScore: sel.rrfScore,
    mmrScore: sel.mmrScore,
    enrichedText: sel.enrichedText,
  }));

  const scoredTables: RetrievedTable[] = packed.selectedTables.map((entry) => ({
    id: entry.table.id,
    title: entry.table.title,
    pageNumber: entry.table.pageNumber,
    headers: entry.table.headers,
    rows: entry.table.rows,
    linearizedText: entry.table.linearizedText,
    score: entry.table.score,
  }));

  const result: RetrievedEvidenceContext = {
    evidenceId: evidence.id,
    title: evidence.title,
    chunks: scoredChunks,
    tables: scoredTables,
    extractedFacts: facts,
    formattedContext: packed.formattedContext,
    totalChars: packed.formattedContext.length,
    packingTelemetry: packed.telemetry,
  };
  if (packed.formattedSections) {
    RETRIEVED_CONTEXT_SECTIONS.set(result, packed.formattedSections);
  }
  return result;
}
