import { Type } from '@google/genai';
import type {
  CustomStormPersona,
  EvidenceExtractionMatrix,
  EvidenceRecord,
  ExtractionMatrixCell,
  ExtractionMatrixColumn,
  PdfBbox,
  PrismaCounts,
  PrismaDecision,
  PrismaScreeningRecord,
  PrismaScreeningState,
  ResearchTopicBranch,
  StormBlindSpot,
  StormCritiquePatchProposal,
  StormRoundtableData,
  ThinkingLevelOption,
} from '../src/council/types';
import {
  buildFallbackExtractionMatrix,
  DEFAULT_MATRIX_COLUMNS,
  normalizeExtractionMatrix,
} from '../src/council/scholarlyExport';
import {
  normalizeStormRoundtable,
  selectStormPersonasForTopic,
} from '../src/council/stormRoundtable';
import { normalizeDoi } from '../src/council/academicGraph';
import { getLibraryDocumentDetail } from './libraryDb';

export interface StructuredModelCallParams {
  model: string;
  thinkingLevel: ThinkingLevelOption;
  maxOutputTokens?: number;
  signal?: AbortSignal;
  systemInstruction: string;
  contents: string;
  responseMimeType?: string;
  responseSchema?: Record<string, unknown>;
}

export interface StructuredModelCallResult {
  text: string;
  usedModel: string;
  durationMs: number;
  thinkingText?: string;
}

export type StructuredModelCaller = (
  params: StructuredModelCallParams,
) => Promise<StructuredModelCallResult>;

interface ResolvedFullTextPassage {
  text: string;
  pageNumber?: number;
  bbox?: PdfBbox;
}

interface ResolvedEvidenceFullText {
  header: string;
  body: string;
  passages: ResolvedFullTextPassage[];
  defaultPage?: number;
  defaultBbox?: PdfBbox;
}

function formatEvidenceHeader(ev: EvidenceRecord): string {
  const meta = [
    ev.authors?.slice(0, 3).join(', '),
    ev.publicationYear ? `(${ev.publicationYear})` : ev.publishedDate,
    ev.venue,
    typeof ev.citationCount === 'number' ? `${ev.citationCount} cites` : '',
    ev.doi ? `DOI:${ev.doi}` : '',
    ev.epistemicTier ? `Tier ${ev.epistemicTier}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return `[${ev.id}] "${ev.title}"${meta ? ` (${meta})` : ''}`;
}

/**
 * Resolves full text for an evidence record:
 * - For vault_rag docs, loads full chunks/pages from SQLite `libraryDb` (preserving pageNumber + bbox).
 * - For web/OA papers, uses fullTextExcerpt + rawSnippet + extractedFacts (up to 12,000 chars, NOT 520 chars!).
 */
export function resolveFullTextForEvidence(
  ev: EvidenceRecord,
  columns: ExtractionMatrixColumn[] = [],
  maxChars = 12000,
): ResolvedEvidenceFullText {
  const header = formatEvidenceHeader(ev);
  const passages: ResolvedFullTextPassage[] = [];

  if (ev.vaultDocId) {
    try {
      const detail = getLibraryDocumentDetail(ev.vaultDocId);
      if (detail) {
        const keywords = columns
          .flatMap((c) => `${c.label} ${c.description}`.toLowerCase().split(/[^a-z0-9]+/))
          .filter((w) => w.length >= 4);

        const scoredChunks = (detail.chunks ?? []).map((chunk, idx) => {
          const lower = (chunk.text || '').toLowerCase();
          let score = idx < 3 ? 2 : 0; // slight boost for abstract/intro
          for (const kw of keywords) {
            if (lower.includes(kw)) score += 1;
          }
          return { chunk, idx, score };
        });

        scoredChunks.sort((a, b) => b.score - a.score || a.idx - b.idx);

        const parts: string[] = [];
        let used = 0;

        if (detail.tables && detail.tables.length > 0) {
          const tableText = detail.tables
            .slice(0, 4)
            .map((t) => {
              const headerRow = t.headers.length > 0 ? `| ${t.headers.join(' | ')} |` : '';
              const bodyRows = t.rows.slice(0, 12).map((r) => `| ${r.join(' | ')} |`).join('\n');
              return `Table (p.${t.pageNumber}): ${t.title}\n${headerRow}\n${bodyRows}`;
            })
            .join('\n\n')
            .slice(0, 2400);
          parts.push(tableText);
          used += tableText.length;
        }

        for (const { chunk } of scoredChunks) {
          if (used >= maxChars) break;
          const clean = (chunk.text || '').replace(/\s+/g, ' ').trim();
          if (!clean) continue;
          const pageTag = chunk.pageNumber ? `[p.${chunk.pageNumber}] ` : '';
          const slice = clean.slice(0, Math.min(1800, maxChars - used));
          parts.push(`${pageTag}${slice}`);
          used += slice.length + pageTag.length;
          passages.push({
            text: clean,
            pageNumber: chunk.pageNumber,
            bbox: chunk.bboxes?.[0] ?? chunk.bbox,
          });
        }

        if (parts.length > 0) {
          return {
            header,
            body: parts.join('\n\n'),
            passages,
            defaultPage: ev.vaultPageNumber ?? passages[0]?.pageNumber,
            defaultBbox: ev.vaultBboxes?.[0] ?? passages[0]?.bbox,
          };
        }
      }
    } catch {
      // Fall through to excerpt when libraryDb is unavailable in isolated unit tests
    }
  }

  const fullBody = [
    ev.fullTextExcerpt || '',
    ev.rawSnippet && (!ev.fullTextExcerpt || !ev.fullTextExcerpt.includes(ev.rawSnippet.slice(0, 80)))
      ? ev.rawSnippet
      : '',
    ev.extractedFacts?.length ? `Key Facts:\n- ${ev.extractedFacts.join('\n- ')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
    .slice(0, maxChars);

  passages.push({
    text: fullBody,
    pageNumber: ev.vaultPageNumber,
    bbox: ev.vaultBboxes?.[0],
  });

  return {
    header,
    body: fullBody || ev.rawSnippet || ev.title,
    passages,
    defaultPage: ev.vaultPageNumber,
    defaultBbox: ev.vaultBboxes?.[0],
  };
}

function locateQuotePassage(
  quote: string | undefined,
  resolved: ResolvedEvidenceFullText,
): { sourcePage?: number; sourceBbox?: PdfBbox } {
  if (!quote || resolved.passages.length === 0) {
    return { sourcePage: resolved.defaultPage, sourceBbox: resolved.defaultBbox };
  }
  const probe = quote.toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 48);
  if (probe.length >= 12) {
    const exact = resolved.passages.find((p) => p.text.toLowerCase().includes(probe));
    if (exact) {
      return {
        sourcePage: exact.pageNumber ?? resolved.defaultPage,
        sourceBbox: exact.bbox ?? resolved.defaultBbox,
      };
    }
  }
  // Token overlap fallback across passages
  const tokens = probe.split(/[^a-z0-9]+/).filter((t) => t.length >= 4);
  if (tokens.length > 0) {
    let best: ResolvedFullTextPassage | null = null;
    let bestHits = 0;
    for (const p of resolved.passages) {
      const lower = p.text.toLowerCase();
      const hits = tokens.filter((t) => lower.includes(t)).length;
      if (hits > bestHits) {
        bestHits = hits;
        best = p;
      }
    }
    if (best && bestHits >= Math.min(2, tokens.length)) {
      return {
        sourcePage: best.pageNumber ?? resolved.defaultPage,
        sourceBbox: best.bbox ?? resolved.defaultBbox,
      };
    }
  }
  return { sourcePage: resolved.defaultPage, sourceBbox: resolved.defaultBbox };
}

function normalizeCellConfidence(
  rawConf: string | undefined,
  value: string,
): ExtractionMatrixCell['confidence'] {
  if (!value || /^(not reported|n\/a|none|unknown)$/i.test(value.trim())) {
    return 'not_reported';
  }
  const c = String(rawConf ?? '').toLowerCase();
  if (c === 'high' || c === 'medium' || c === 'low') return c;
  return 'medium';
}

async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  workerFn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const count = Math.min(Math.max(1, concurrency), Math.max(1, items.length));

  async function worker() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await workerFn(items[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: count }, () => worker()));
  return results;
}

/**
 * Per-paper full-text extraction for a set of columns.
 */
async function extractColumnsForSinglePaper(params: {
  topic: string;
  mainThesis?: string;
  evidence: EvidenceRecord;
  columns: ExtractionMatrixColumn[];
  model: string;
  signal?: AbortSignal;
  callModel: StructuredModelCaller;
}): Promise<Record<string, ExtractionMatrixCell>> {
  const resolved = resolveFullTextForEvidence(params.evidence, params.columns, 12000);
  const columnsSpec = params.columns
    .map((c) => `- id="${c.id}" | Label: "${c.label}" | Extract: ${c.description}`)
    .join('\n');

  try {
    const res = await params.callModel({
      model: params.model,
      thinkingLevel: 'LOW',
      maxOutputTokens: 2200,
      signal: params.signal,
      systemInstruction: `You are an Elicit-grade systematic review data extraction specialist.
Extract concise, high-precision empirical values for ONE paper across the requested columns using the full source text provided.
Rules:
1. NEVER invent numbers, sample sizes, or metrics not explicitly present in the source text. If absent, set value="Not reported" and confidence="not_reported".
2. Keep each cell value concise (5–28 words) with exact SI/financial units, sample sizes, and timeframes wherever stated.
3. Provide a verbatim supporting quote (<= 160 chars) copied directly from the source text whenever confidence is high or medium.
4. Use ONLY the exact \`columnId\` values listed.`,
      contents: `Research Topic: ${params.topic}
${params.mainThesis ? `Central Thesis: ${params.mainThesis}\n` : ''}
Columns to Extract (${params.columns.length}):
${columnsSpec}

Source: ${resolved.header}
Full Text / Indexed Passages:
${resolved.body}

Return JSON with extracted \`cells\`.`,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          cells: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                columnId: { type: Type.STRING },
                value: { type: Type.STRING },
                quote: { type: Type.STRING },
                confidence: { type: Type.STRING },
              },
              required: ['columnId', 'value', 'confidence'],
            },
          },
        },
        required: ['cells'],
      },
    });

    const parsed = JSON.parse(res.text) as {
      cells?: Array<{ columnId: string; value: string; quote?: string; confidence?: string }>;
    };

    const out: Record<string, ExtractionMatrixCell> = {};
    for (const c of parsed.cells ?? []) {
      const colId = String(c.columnId || '').trim();
      if (!colId) continue;
      const val = String(c.value || '').trim() || 'Not reported';
      const conf = normalizeCellConfidence(c.confidence, val);
      const quote = c.quote?.trim().slice(0, 220) || undefined;
      const loc = locateQuotePassage(quote, resolved);
      out[colId] = {
        value: val,
        quote,
        confidence: conf,
        sourcePage: loc.sourcePage,
        sourceBbox: loc.sourceBbox,
      };
    }

    for (const col of params.columns) {
      if (!out[col.id]) {
        out[col.id] = { value: 'Not reported', confidence: 'not_reported' };
      }
    }
    return out;
  } catch {
    const fallback: Record<string, ExtractionMatrixCell> = {};
    for (const col of params.columns) {
      fallback[col.id] = { value: 'Not reported', confidence: 'not_reported' };
    }
    return fallback;
  }
}

function buildCompactEvidenceForAnalysis(evidence: EvidenceRecord[], maxItems = 20): string {
  return evidence
    .filter((e) => !e.isRetracted && !e.tierBlocked)
    .slice(0, maxItems)
    .map((ev) => {
      const body = (ev.fullTextExcerpt || ev.rawSnippet).slice(0, 900).replace(/\s+/g, ' ');
      return `${formatEvidenceHeader(ev)}\nExcerpt: ${body}`;
    })
    .join('\n\n');
}

/**
 * Elicit-Grade Full-Text Extraction Matrix:
 * Runs per-paper full-text targeted extraction with bounded concurrency of 3,
 * pulling full chunks from SQLite libraryDb for vault docs or fullTextExcerpt for OA/web papers.
 */
export async function extractEvidenceMatrixWithLLM(params: {
  topic: string;
  mainThesis?: string;
  evidence: EvidenceRecord[];
  columns?: ExtractionMatrixColumn[];
  existingMatrix?: EvidenceExtractionMatrix;
  model: string;
  signal?: AbortSignal;
  callModel: StructuredModelCaller;
  concurrency?: number;
}): Promise<EvidenceExtractionMatrix> {
  const activeEvidence = params.evidence.filter((e) => !e.isRetracted && !e.tierBlocked);
  if (activeEvidence.length === 0) {
    return buildFallbackExtractionMatrix([]);
  }

  const prioritized = [...activeEvidence]
    .sort((a, b) => {
      const score = (e: EvidenceRecord) =>
        (e.provider === 'vault_rag' ? 50 : 0) +
        (e.doi ? 30 : 0) +
        (e.fullTextExcerpt ? 20 : 0) +
        Math.min(25, Math.log10((e.citationCount ?? 0) + 1) * 10);
      return score(b) - score(a);
    })
    .slice(0, 20);

  const columns =
    params.columns && params.columns.length > 0 ? params.columns : [...DEFAULT_MATRIX_COLUMNS];

  const existingRowMap = new Map(
    (params.existingMatrix?.rows ?? []).map((r) => [r.evidenceId, r]),
  );

  const concurrency = Math.max(1, Math.min(5, params.concurrency ?? 3));

  const rows = await runWithConcurrency(prioritized, concurrency, async (ev) => {
    const existingRow = existingRowMap.get(ev.id);
    // Preserve human-verified cells so re-extraction never clobbers manual researcher edits
    const colsToExtract = columns.filter((col) => !existingRow?.cells[col.id]?.humanVerified);

    let extractedCells: Record<string, ExtractionMatrixCell> = {};
    if (colsToExtract.length > 0 && !params.signal?.aborted) {
      extractedCells = await extractColumnsForSinglePaper({
        topic: params.topic,
        mainThesis: params.mainThesis,
        evidence: ev,
        columns: colsToExtract,
        model: params.model,
        signal: params.signal,
        callModel: params.callModel,
      });
    }

    const mergedCells: Record<string, ExtractionMatrixCell> = {};
    for (const col of columns) {
      const prev = existingRow?.cells[col.id];
      if (prev?.humanVerified) {
        mergedCells[col.id] = prev;
      } else {
        mergedCells[col.id] = extractedCells[col.id] ?? {
          value: 'Not reported',
          confidence: 'not_reported',
        };
      }
    }

    return {
      evidenceId: ev.id,
      cells: mergedCells,
    };
  });

  // Preserve sourcePage/sourceBbox/humanVerified metadata cleanly
  const normalized = normalizeExtractionMatrix(
    { columns, rows },
    activeEvidence,
    params.model,
  );

  const richRowsByEvId = new Map(rows.map((r) => [r.evidenceId, r.cells]));
  return {
    ...normalized,
    rows: normalized.rows.map((row) => {
      const rich = richRowsByEvId.get(row.evidenceId);
      if (!rich) return row;
      const merged: Record<string, ExtractionMatrixCell> = {};
      for (const col of normalized.columns) {
        const baseCell = row.cells[col.id];
        const richCell = rich[col.id];
        merged[col.id] = {
          ...baseCell,
          humanVerified: richCell?.humanVerified,
          editedAt: richCell?.editedAt,
          sourcePage: richCell?.sourcePage,
          sourceBbox: richCell?.sourceBbox,
        };
      }
      return { evidenceId: row.evidenceId, cells: merged };
    }),
  };
}

export async function addCustomColumnWithLLM(params: {
  existingMatrix?: EvidenceExtractionMatrix;
  topic: string;
  evidence: EvidenceRecord[];
  label: string;
  description?: string;
  model: string;
  signal?: AbortSignal;
  callModel: StructuredModelCaller;
  concurrency?: number;
}): Promise<EvidenceExtractionMatrix> {
  const activeEvidence = params.evidence.filter((e) => !e.isRetracted && !e.tierBlocked);
  const baseMatrix =
    params.existingMatrix && params.existingMatrix.rows.length > 0
      ? params.existingMatrix
      : buildFallbackExtractionMatrix(activeEvidence);

  const cleanLabel = params.label.trim().slice(0, 64);
  const cleanDesc = (
    params.description ||
    `Extract "${cleanLabel}" with exact values, units, or status reported by each source.`
  )
    .trim()
    .slice(0, 180);

  const baseId =
    cleanLabel
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '') || `custom_${baseMatrix.columns.length + 1}`;
  const existingIds = new Set(baseMatrix.columns.map((c) => c.id));
  const newColId = existingIds.has(baseId) ? `${baseId}_${baseMatrix.columns.length + 1}` : baseId;

  const newColumn: ExtractionMatrixColumn = {
    id: newColId,
    label: cleanLabel,
    description: cleanDesc,
    isCustom: true,
  };

  const evidenceById = new Map(activeEvidence.map((e) => [e.id, e]));
  const targetRows = baseMatrix.rows.filter((r) => evidenceById.has(r.evidenceId));
  const concurrency = Math.max(1, Math.min(5, params.concurrency ?? 3));

  const extractedList = await runWithConcurrency(targetRows, concurrency, async (row) => {
    const ev = evidenceById.get(row.evidenceId)!;
    const cells = await extractColumnsForSinglePaper({
      topic: params.topic,
      evidence: ev,
      columns: [newColumn],
      model: params.model,
      signal: params.signal,
      callModel: params.callModel,
    });
    return {
      evidenceId: row.evidenceId,
      cell: cells[newColId] ?? { value: 'Not reported', confidence: 'not_reported' as const },
    };
  });

  const extractedByEvId = new Map(extractedList.map((x) => [x.evidenceId, x.cell]));

  return {
    generatedAt: new Date().toISOString(),
    model: params.model,
    columns: [...baseMatrix.columns, newColumn],
    rows: baseMatrix.rows.map((row) => ({
      evidenceId: row.evidenceId,
      cells: {
        ...row.cells,
        [newColId]: extractedByEvId.get(row.evidenceId) ?? {
          value: 'Not reported',
          confidence: 'not_reported',
        },
      },
    })),
  };
}

/**
 * Manual inline cell edit with humanVerified lock.
 */
export function editMatrixCell(
  matrix: EvidenceExtractionMatrix,
  params: {
    evidenceId: string;
    columnId: string;
    value: string;
    quote?: string;
    confidence?: ExtractionMatrixCell['confidence'];
    humanVerified?: boolean;
  },
): EvidenceExtractionMatrix {
  const editedAt = new Date().toISOString();
  const cleanValue = params.value.trim();
  return {
    ...matrix,
    generatedAt: editedAt,
    rows: matrix.rows.map((row) => {
      if (row.evidenceId !== params.evidenceId) return row;
      const prev = row.cells[params.columnId];
      const nextConfidence =
        params.confidence ??
        (cleanValue && !/^(not reported|n\/a)$/i.test(cleanValue)
          ? prev?.confidence && prev.confidence !== 'not_reported'
            ? prev.confidence
            : 'high'
          : 'not_reported');
      return {
        ...row,
        cells: {
          ...row.cells,
          [params.columnId]: {
            ...prev,
            value: cleanValue || 'Not reported',
            quote: params.quote !== undefined ? params.quote.trim() || undefined : prev?.quote,
            confidence: nextConfidence,
            humanVerified: params.humanVerified ?? true,
            editedAt,
          },
        },
      };
    }),
  };
}

/**
 * Deletes a column from the extraction matrix and removes its cells from all rows.
 */
export function deleteMatrixColumn(
  matrix: EvidenceExtractionMatrix,
  columnId: string,
): EvidenceExtractionMatrix {
  return {
    ...matrix,
    generatedAt: new Date().toISOString(),
    columns: matrix.columns.filter((c) => c.id !== columnId),
    rows: matrix.rows.map((row) => {
      const nextCells = { ...row.cells };
      delete nextCells[columnId];
      return { ...row, cells: nextCells };
    }),
  };
}

/**
 * Reorders extraction matrix columns according to the provided columnIds list.
 */
export function reorderMatrixColumns(
  matrix: EvidenceExtractionMatrix,
  columnIds: string[],
): EvidenceExtractionMatrix {
  const byId = new Map(matrix.columns.map((c) => [c.id, c]));
  const ordered: ExtractionMatrixColumn[] = [];
  const seen = new Set<string>();

  for (const id of columnIds) {
    const col = byId.get(id);
    if (col && !seen.has(id)) {
      ordered.push(col);
      seen.add(id);
    }
  }
  for (const col of matrix.columns) {
    if (!seen.has(col.id)) {
      ordered.push(col);
    }
  }

  return {
    ...matrix,
    generatedAt: new Date().toISOString(),
    columns: ordered,
  };
}

/**
 * Re-extracts a single cell (evidenceId + columnId), an entire row (evidenceId only),
 * or an entire column (columnId only) from full text.
 */
export async function reextractMatrixSliceWithLLM(params: {
  existingMatrix: EvidenceExtractionMatrix;
  topic: string;
  evidence: EvidenceRecord[];
  evidenceId?: string;
  columnId?: string;
  model: string;
  signal?: AbortSignal;
  callModel: StructuredModelCaller;
  concurrency?: number;
}): Promise<EvidenceExtractionMatrix> {
  const evidenceById = new Map(params.evidence.map((e) => [e.id, e]));
  const targetCols = params.columnId
    ? params.existingMatrix.columns.filter((c) => c.id === params.columnId)
    : params.existingMatrix.columns;

  if (targetCols.length === 0) return params.existingMatrix;

  const targetRowIds = new Set(
    params.evidenceId
      ? [params.evidenceId]
      : params.existingMatrix.rows.map((r) => r.evidenceId),
  );

  const singleCellMode = Boolean(params.evidenceId && params.columnId);
  const rowsToProcess = params.existingMatrix.rows.filter(
    (r) => targetRowIds.has(r.evidenceId) && evidenceById.has(r.evidenceId),
  );

  const concurrency = Math.max(1, Math.min(5, params.concurrency ?? 3));
  const updatedByEvId = new Map<string, Record<string, ExtractionMatrixCell>>();

  await runWithConcurrency(rowsToProcess, concurrency, async (row) => {
    const ev = evidenceById.get(row.evidenceId)!;
    const colsForThisRow = singleCellMode
      ? targetCols
      : targetCols.filter((c) => !row.cells[c.id]?.humanVerified);

    if (colsForThisRow.length === 0) return;

    const freshCells = await extractColumnsForSinglePaper({
      topic: params.topic,
      evidence: ev,
      columns: colsForThisRow,
      model: params.model,
      signal: params.signal,
      callModel: params.callModel,
    });
    updatedByEvId.set(row.evidenceId, freshCells);
  });

  return {
    ...params.existingMatrix,
    generatedAt: new Date().toISOString(),
    model: params.model,
    rows: params.existingMatrix.rows.map((row) => {
      const fresh = updatedByEvId.get(row.evidenceId);
      if (!fresh) return row;
      return {
        ...row,
        cells: {
          ...row.cells,
          ...fresh,
        },
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// PRISMA 2020 Systematic Review Screening
// ---------------------------------------------------------------------------

/**
 * Computes PRISMA 2020 flow counts: identified -> deduplicated -> screened -> excluded / maybe / included.
 */
export function computePrismaCounts(
  evidence: EvidenceRecord[],
  records: PrismaScreeningRecord[],
): PrismaCounts {
  const identified = evidence.length;
  const dedupKeys = new Set<string>();
  for (const ev of evidence) {
    const cleanDoi = ev.doi ? normalizeDoi(ev.doi) ?? ev.doi : '';
    const key = cleanDoi
      ? `doi:${cleanDoi.toLowerCase()}`
      : `title:${ev.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}`;
    dedupKeys.add(key);
  }
  const deduplicated = dedupKeys.size;

  const byEvId = new Map(records.map((r) => [r.evidenceId, r]));
  let included = 0;
  let excluded = 0;
  let maybe = 0;
  let unscreened = 0;

  for (const ev of evidence) {
    const rec = byEvId.get(ev.id);
    const decision = rec?.decision ?? 'unscreened';
    if (decision === 'include') included += 1;
    else if (decision === 'exclude') excluded += 1;
    else if (decision === 'maybe') maybe += 1;
    else unscreened += 1;
  }

  return {
    identified,
    deduplicated,
    screened: included + excluded + maybe,
    excluded,
    maybe,
    included,
    unscreened,
  };
}

function normalizePrismaDecision(raw?: string): PrismaDecision {
  const d = String(raw || '').trim().toLowerCase();
  if (d === 'include' || d === 'included') return 'include';
  if (d === 'exclude' || d === 'excluded') return 'exclude';
  if (d === 'maybe' || d === 'uncertain') return 'maybe';
  return 'unscreened';
}

/**
 * Screens all session evidence against user inclusion/exclusion criteria (PRISMA 2020).
 * Preserves any existing `humanOverride` decisions!
 */
export async function runPrismaScreeningWithLLM(params: {
  topic: string;
  evidence: EvidenceRecord[];
  inclusionCriteria: string;
  exclusionCriteria: string;
  existingState?: PrismaScreeningState;
  model: string;
  signal?: AbortSignal;
  callModel: StructuredModelCaller;
}): Promise<PrismaScreeningState> {
  const now = new Date().toISOString();
  const existingByEvId = new Map(
    (params.existingState?.records ?? []).map((r) => [r.evidenceId, r]),
  );

  const preserved: PrismaScreeningRecord[] = [];
  const toScreen: EvidenceRecord[] = [];

  for (const ev of params.evidence) {
    const prev = existingByEvId.get(ev.id);
    if (prev?.humanOverride) {
      preserved.push(prev);
    } else if (ev.isRetracted) {
      preserved.push({
        evidenceId: ev.id,
        decision: 'exclude',
        aiDecision: 'exclude',
        reason: `Automatically excluded: retracted publication${ev.retractionNote ? ` (${ev.retractionNote})` : ''}.`,
        confidence: 1,
        criteriaMatched: ['retracted'],
        updatedAt: now,
      });
    } else {
      toScreen.push(ev);
    }
  }

  const batchSize = 10;
  const batches: EvidenceRecord[][] = [];
  for (let i = 0; i < toScreen.length; i += batchSize) {
    batches.push(toScreen.slice(i, i + batchSize));
  }

  const screenedBatches = await runWithConcurrency(batches, 2, async (batch) => {
    if (params.signal?.aborted) {
      return batch.map<PrismaScreeningRecord>((ev) => ({
        evidenceId: ev.id,
        decision: 'unscreened',
        reason: 'Screening aborted before completion.',
        updatedAt: now,
      }));
    }

    const papersBlock = batch
      .map((ev) => {
        const snippet = (ev.fullTextExcerpt || ev.rawSnippet || '').slice(0, 750).replace(/\s+/g, ' ');
        return `${formatEvidenceHeader(ev)}\nExcerpt: ${snippet}`;
      })
      .join('\n\n');

    try {
      const res = await params.callModel({
        model: params.model,
        thinkingLevel: 'LOW',
        maxOutputTokens: 2400,
        signal: params.signal,
        systemInstruction: `You are a PRISMA 2020 systematic review screener.
Evaluate each source strictly against the user's Inclusion Criteria and Exclusion Criteria.
For each evidenceId return:
- decision: "include" | "exclude" | "maybe"
- reason: concise 1-sentence justification citing specific criteria
- confidence: number from 0.0 to 1.0
- criteriaMatched: short list of matched inclusion/exclusion criteria labels`,
        contents: `Review Topic: ${params.topic}
Inclusion Criteria: ${params.inclusionCriteria || 'Relevant primary/empirical studies on the topic.'}
Exclusion Criteria: ${params.exclusionCriteria || 'Off-topic, opinion-only, or non-empirical sources.'}

Sources to Screen (${batch.length}):
${papersBlock}

Return JSON with \`decisions\` array.`,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            decisions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  evidenceId: { type: Type.STRING },
                  decision: { type: Type.STRING },
                  reason: { type: Type.STRING },
                  confidence: { type: Type.NUMBER },
                  criteriaMatched: { type: Type.ARRAY, items: { type: Type.STRING } },
                },
                required: ['evidenceId', 'decision', 'reason'],
              },
            },
          },
          required: ['decisions'],
        },
      });

      const parsed = JSON.parse(res.text) as {
        decisions?: Array<{
          evidenceId: string;
          decision?: string;
          reason?: string;
          confidence?: number;
          criteriaMatched?: string[];
        }>;
      };
      const byId = new Map((parsed.decisions ?? []).map((d) => [d.evidenceId.trim(), d]));

      return batch.map<PrismaScreeningRecord>((ev) => {
        const item = byId.get(ev.id);
        if (!item) {
          return {
            evidenceId: ev.id,
            decision: 'unscreened',
            reason: 'Screener omitted this source; left unscreened.',
            updatedAt: now,
          };
        }
        const decision = normalizePrismaDecision(item.decision);
        const conf =
          typeof item.confidence === 'number' && Number.isFinite(item.confidence)
            ? Math.max(0, Math.min(1, item.confidence))
            : 0.75;
        return {
          evidenceId: ev.id,
          decision,
          aiDecision: decision,
          reason: (item.reason || '').trim() || 'Evaluated against PRISMA criteria.',
          confidence: conf,
          humanOverride: false,
          criteriaMatched: Array.isArray(item.criteriaMatched)
            ? item.criteriaMatched.map((s) => String(s).trim()).filter(Boolean).slice(0, 6)
            : [],
          updatedAt: now,
        };
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return batch.map<PrismaScreeningRecord>((ev) => ({
        evidenceId: ev.id,
        decision: 'unscreened',
        reason: `PRISMA screening call failed (${msg.slice(0, 100)}).`,
        updatedAt: now,
      }));
    }
  });

  const allRecords = [...preserved, ...screenedBatches.flat()];
  const orderIndex = new Map(params.evidence.map((e, i) => [e.id, i]));
  allRecords.sort((a, b) => (orderIndex.get(a.evidenceId) ?? 9999) - (orderIndex.get(b.evidenceId) ?? 9999));

  return {
    inclusionCriteria: params.inclusionCriteria,
    exclusionCriteria: params.exclusionCriteria,
    records: allRecords,
    counts: computePrismaCounts(params.evidence, allRecords),
    updatedAt: now,
  };
}

/**
 * Applies a human override to a PRISMA screening record and recomputes PRISMA 2020 counts.
 */
export function overridePrismaDecision(
  existingState: PrismaScreeningState | undefined,
  evidence: EvidenceRecord[],
  params: { evidenceId: string; decision: PrismaDecision; reason?: string },
): PrismaScreeningState {
  const now = new Date().toISOString();
  const base: PrismaScreeningState = existingState ?? {
    inclusionCriteria: '',
    exclusionCriteria: '',
    records: [],
    updatedAt: now,
  };

  let found = false;
  const nextRecords = base.records.map((rec) => {
    if (rec.evidenceId !== params.evidenceId) return rec;
    found = true;
    return {
      ...rec,
      decision: params.decision,
      reason: params.reason !== undefined ? params.reason.trim() : rec.reason,
      humanOverride: true,
      updatedAt: now,
    };
  });

  if (!found) {
    nextRecords.push({
      evidenceId: params.evidenceId,
      decision: params.decision,
      reason: params.reason?.trim() || 'Manual reviewer decision.',
      humanOverride: true,
      updatedAt: now,
    });
  }

  return {
    ...base,
    records: nextRecords,
    counts: computePrismaCounts(evidence, nextRecords),
    updatedAt: now,
  };
}

// ---------------------------------------------------------------------------
// Closed-Loop Multi-Model STORM Peer Review
// ---------------------------------------------------------------------------

export async function runStormPeerReviewWithLLM(params: {
  topic: string;
  mainThesis: string;
  branches: Array<Pick<ResearchTopicBranch, 'topic' | 'subtopics'>>;
  scoutBriefsSummary?: string;
  reportExcerpt?: string;
  evidence: EvidenceRecord[];
  focusPrompt?: string;
  personaModels: string[];
  synthesisModel: string;
  customPersonas?: CustomStormPersona[];
  signal?: AbortSignal;
  callModel: StructuredModelCaller;
}): Promise<StormRoundtableData> {
  const activeEvidence = params.evidence.filter((e) => !e.isRetracted && !e.tierBlocked);
  const validIds = new Set(activeEvidence.map((e) => e.id));

  const personaBlueprints: CustomStormPersona[] =
    params.customPersonas && params.customPersonas.length > 0
      ? params.customPersonas.map((p, idx) => ({
          id: p.id || `custom-persona-${idx + 1}`,
          personaName: p.personaName.trim() || `Reviewer ${idx + 1}`,
          disciplineLens: p.disciplineLens.trim() || 'Interdisciplinary Peer Review',
          mandate: p.mandate.trim() || 'Interrogate methodology, evidence grounding, and unstated assumptions.',
          model: p.model?.trim() || undefined,
        }))
      : selectStormPersonasForTopic(params.topic, params.branches);

  const evidenceBlock = buildCompactEvidenceForAnalysis(activeEvidence, 22);

  const personaCritiques = await Promise.all(
    personaBlueprints.map(async (bp, idx) => {
      const assignedModel =
        bp.model ||
        params.personaModels[idx % Math.max(1, params.personaModels.length)] ||
        params.synthesisModel;
      try {
        const res = await params.callModel({
          model: assignedModel,
          thinkingLevel: 'LOW',
          maxOutputTokens: 1600,
          signal: params.signal,
          systemInstruction: `You are ${bp.personaName}, an adversarial scientific peer reviewer specializing in "${bp.disciplineLens}".
Your strict review mandate: ${bp.mandate}
Critically interrogate the research thesis, scout briefs, and evidence ledger from your discipline's perspective.
Rules:
1. Be constructive, rigorous, and quantitative — cite ONLY real evidence IDs present in the ledger (e.g. ev-1, ev-4).
2. Surface unchallenged assumptions, unit/scope mismatches, direct contradictions between sources, methodological blind spots, or missing counter-evidence.
3. Propose 1–2 concrete web/academic search queries that would empirically test or close your biggest blind spot.`,
          contents: `Topic: ${params.topic}
Main Thesis Under Review: ${params.mainThesis}
${params.focusPrompt ? `Specific Review Focus Requested: ${params.focusPrompt}\n` : ''}
${params.scoutBriefsSummary ? `Scout Dossiers:\n${params.scoutBriefsSummary.slice(0, 3200)}\n` : ''}
${params.reportExcerpt ? `Current Manuscript Excerpt:\n${params.reportExcerpt.slice(0, 2400)}\n` : ''}
Evidence Ledger (${activeEvidence.length} sources):
${evidenceBlock}

Return structured JSON.`,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              coreThesisChallenge: { type: Type.STRING },
              keyCritiques: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    point: { type: Type.STRING },
                    severity: { type: Type.STRING },
                    citedEvidenceIds: { type: Type.ARRAY, items: { type: Type.STRING } },
                  },
                  required: ['point', 'severity', 'citedEvidenceIds'],
                },
              },
              probingQuestions: { type: Type.ARRAY, items: { type: Type.STRING } },
              recommendedQueries: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ['coreThesisChallenge', 'keyCritiques', 'probingQuestions', 'recommendedQueries'],
          },
        });

        const parsed = JSON.parse(res.text) as {
          coreThesisChallenge: string;
          keyCritiques: Array<{ point: string; severity: string; citedEvidenceIds: string[] }>;
          probingQuestions: string[];
          recommendedQueries: string[];
        };

        return {
          id: bp.id,
          personaName: bp.personaName,
          disciplineLens: bp.disciplineLens,
          model: res.usedModel || assignedModel,
          coreThesisChallenge: parsed.coreThesisChallenge,
          keyCritiques: parsed.keyCritiques ?? [],
          probingQuestions: parsed.probingQuestions ?? [],
          recommendedQueries: parsed.recommendedQueries ?? [],
        };
      } catch {
        return {
          id: bp.id,
          personaName: bp.personaName,
          disciplineLens: bp.disciplineLens,
          model: assignedModel,
          coreThesisChallenge: `Evaluate ${bp.disciplineLens.toLowerCase()} boundary conditions and verify primary-source assumptions for "${params.topic}".`,
          keyCritiques: [
            {
              point: `Cross-check quantitative projections against independent peer-reviewed baselines within ${bp.disciplineLens.toLowerCase()}.`,
              severity: 'medium',
              citedEvidenceIds: activeEvidence.slice(0, 2).map((e) => e.id),
            },
          ],
          probingQuestions: [`Which primary assumption breaks first under ${bp.disciplineLens.toLowerCase()} scrutiny?`],
          recommendedQueries: [`${params.topic.slice(0, 60)} critique limitations empirical study`],
        };
      }
    }),
  );

  const critiquesDigest = personaCritiques
    .map(
      (p) =>
        `Reviewer: ${p.personaName} (${p.disciplineLens} · ${p.model})\nCore Challenge: ${p.coreThesisChallenge}\nCritiques:\n${p.keyCritiques.map((c) => `- [${c.severity}] ${c.point} (${c.citedEvidenceIds.join(', ')})`).join('\n')}\nRecommended Queries: ${p.recommendedQueries.join(' | ')}`,
    )
    .join('\n\n');

  let normalized: StormRoundtableData;
  try {
    const synthRes = await params.callModel({
      model: params.synthesisModel,
      thinkingLevel: 'LOW',
      maxOutputTokens: 2000,
      signal: params.signal,
      systemInstruction: `You are the Peer-Review Panel Chair reconciling critiques from ${personaCritiques.length} independent scientific reviewers (Stanford STORM roundtable).
Synthesize:
1. \`consensusPoints\`: 2–4 high-confidence findings where the reviewers and evidence agree.
2. \`unresolvedTensions\`: 2–3 genuine disagreements in the literature or between reviewers (specifying Position A vs. Position B and valid evidenceIds).
3. \`blindSpots\`: 3–5 concrete evidence gaps or unchallenged assumptions, ranked by severity, each with a sharp \`suggestedQuery\` to investigate.`,
      contents: `Topic: ${params.topic}
Main Thesis: ${params.mainThesis}

Peer-Review Panel Critiques:
${critiquesDigest}

Return structured JSON.`,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          consensusPoints: { type: Type.ARRAY, items: { type: Type.STRING } },
          unresolvedTensions: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                topic: { type: Type.STRING },
                positionA: { type: Type.STRING },
                positionB: { type: Type.STRING },
                evidenceIds: { type: Type.ARRAY, items: { type: Type.STRING } },
              },
              required: ['topic', 'positionA', 'positionB', 'evidenceIds'],
            },
          },
          blindSpots: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                description: { type: Type.STRING },
                raisedBy: { type: Type.STRING },
                severity: { type: Type.STRING },
                suggestedQuery: { type: Type.STRING },
              },
              required: ['title', 'description', 'raisedBy', 'severity'],
            },
          },
          targetedFollowUpQueries: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
        required: ['consensusPoints', 'unresolvedTensions', 'blindSpots', 'targetedFollowUpQueries'],
      },
    });

    const parsedSynth = JSON.parse(synthRes.text) as {
      consensusPoints?: string[];
      unresolvedTensions?: Array<{
        topic: string;
        positionA: string;
        positionB: string;
        evidenceIds: string[];
      }>;
      blindSpots?: Array<{
        title: string;
        description: string;
        raisedBy: string;
        severity: string;
        suggestedQuery?: string;
      }>;
      targetedFollowUpQueries?: string[];
    };

    normalized = normalizeStormRoundtable(
      {
        focusPrompt: params.focusPrompt,
        personas: personaCritiques,
        consensusPoints: parsedSynth.consensusPoints,
        unresolvedTensions: parsedSynth.unresolvedTensions,
        blindSpots: parsedSynth.blindSpots,
        targetedFollowUpQueries: parsedSynth.targetedFollowUpQueries,
      },
      validIds,
    );
  } catch {
    normalized = normalizeStormRoundtable(
      {
        focusPrompt: params.focusPrompt,
        personas: personaCritiques,
        consensusPoints: [
          `Primary retrieved sources support the core structural framing of "${params.topic}".`,
        ],
        unresolvedTensions: [],
        blindSpots: personaCritiques.map((p, idx) => ({
          id: `bs-${idx + 1}`,
          title: `${p.disciplineLens} Verification Needed`,
          description: p.coreThesisChallenge,
          raisedBy: p.personaName,
          severity: 'medium',
          suggestedQuery: p.recommendedQueries[0],
        })),
      },
      validIds,
    );
  }

  return {
    ...normalized,
    blindSpots: normalized.blindSpots.map((bs) => ({
      ...bs,
      status: bs.status ?? 'open',
      dispatchedEvidenceIds: bs.dispatchedEvidenceIds ?? [],
    })),
  };
}

function findBestTargetParagraph(
  markdown: string,
  critiquePoint: string,
  citedEvidenceIds: string[],
): { heading: string; paragraph: string } {
  const blocks: Array<{ heading: string; paragraph: string }> = [];
  let currentHeading = 'Manuscript';
  let buf: string[] = [];

  const flush = () => {
    const p = buf.join('\n').trim();
    buf = [];
    if (p.length >= 40) {
      blocks.push({ heading: currentHeading, paragraph: p });
    }
  };

  for (const line of markdown.split(/\r?\n/)) {
    const h = line.trim().match(/^#{1,4}\s+(.+)$/);
    if (h) {
      flush();
      currentHeading = h[1].trim();
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    buf.push(line);
  }
  flush();

  if (blocks.length === 0) {
    return { heading: 'Manuscript', paragraph: markdown.slice(0, 800) };
  }

  const critiqueTokens = critiquePoint
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4);

  let best = blocks[0];
  let bestScore = -1;

  for (const b of blocks) {
    const lower = b.paragraph.toLowerCase();
    let score = 0;
    for (const evId of citedEvidenceIds) {
      if (lower.includes(evId.toLowerCase())) score += 8;
    }
    for (const tok of critiqueTokens) {
      if (lower.includes(tok)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = b;
    }
  }

  return best;
}

/**
 * Generates a targeted before/after Markdown replacement for a STORM critique
 * WITHOUT mutating report.md until the researcher accepts the diff.
 */
export async function proposeStormCritiquePatchWithLLM(params: {
  topic: string;
  reportMarkdown: string;
  personaName: string;
  critiquePoint: string;
  citedEvidenceIds?: string[];
  evidence: EvidenceRecord[];
  model: string;
  signal?: AbortSignal;
  callModel: StructuredModelCaller;
}): Promise<StormCritiquePatchProposal> {
  const citedIds = params.citedEvidenceIds ?? [];
  const target = findBestTargetParagraph(params.reportMarkdown, params.critiquePoint, citedIds);
  const relevantEvidence = params.evidence.filter(
    (e) => !e.isRetracted && !e.tierBlocked && (citedIds.length === 0 || citedIds.includes(e.id)),
  );
  const evidenceContext = buildCompactEvidenceForAnalysis(
    relevantEvidence.length > 0 ? relevantEvidence : params.evidence,
    10,
  );

  try {
    const res = await params.callModel({
      model: params.model,
      thinkingLevel: 'LOW',
      maxOutputTokens: 1600,
      signal: params.signal,
      systemInstruction: `You are an expert scholarly editor preparing a surgical Markdown patch to address a peer reviewer's critique.
Rules:
1. Revise ONLY the target paragraph to address the critique rigorously while preserving the author's tone and existing valid citations.
2. Cite ONLY real evidence IDs from the provided Evidence Ledger (e.g., [ev-1]).
3. Never invent statistics or references.`,
      contents: `Topic: ${params.topic}
Reviewer Persona: ${params.personaName}
Critique to Address: ${params.critiquePoint}
Target Section: ${target.heading}

Original Paragraph:
${target.paragraph}

Available Evidence:
${evidenceContext}

Return JSON with \`proposedText\`, \`rationale\`, and \`citationsUsed\`.`,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          proposedText: { type: Type.STRING },
          rationale: { type: Type.STRING },
          citationsUsed: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
        required: ['proposedText', 'rationale', 'citationsUsed'],
      },
    });

    const parsed = JSON.parse(res.text) as {
      proposedText?: string;
      rationale?: string;
      citationsUsed?: string[];
    };

    const validIds = new Set(params.evidence.map((e) => e.id));
    return {
      personaName: params.personaName,
      targetSectionHeading: target.heading,
      originalText: target.paragraph,
      proposedText: (parsed.proposedText || '').trim() || target.paragraph,
      rationale: (parsed.rationale || '').trim() || `Addresses ${params.personaName}'s critique.`,
      citationsUsed: (parsed.citationsUsed ?? []).filter((id) => validIds.has(id)),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      personaName: params.personaName,
      targetSectionHeading: target.heading,
      originalText: target.paragraph,
      proposedText: target.paragraph,
      rationale: `Could not generate automated patch (${msg.slice(0, 100)}). Original prose preserved.`,
      citationsUsed: [],
    };
  }
}

/**
 * Updates a STORM blind spot's resolution status (`open` | `resolved` | `dismissed`).
 */
export function updateStormBlindSpotStatus(
  storm: StormRoundtableData,
  blindSpotId: string,
  status: 'open' | 'resolved' | 'dismissed',
): { storm: StormRoundtableData; blindSpot: StormBlindSpot | null } {
  let updatedSpot: StormBlindSpot | null = null;
  const nextBlindSpots = storm.blindSpots.map((bs) => {
    if (bs.id !== blindSpotId) return bs;
    updatedSpot = {
      ...bs,
      status,
      addressedInGapFill: status === 'resolved' ? true : bs.addressedInGapFill,
    };
    return updatedSpot;
  });

  return {
    storm: {
      ...storm,
      blindSpots: nextBlindSpots,
    },
    blindSpot: updatedSpot,
  };
}
