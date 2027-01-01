import { Type } from './genaiTypes';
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
  StormPersonaCritique,
  StormRoundtableData,
  ThinkingLevelOption,
} from '../src/council/types';
import { buildFallbackExtractionMatrix, DEFAULT_MATRIX_COLUMNS, normalizeExtractionMatrix } from '../src/council/scholarlyExport';
import { normalizeDoi } from '../src/council/academicGraph';
import { getLibraryDocumentDetail } from './libraryDb';
import { isTransientExtractionError, type ExtractionJobStatus, type ExtractionQueueStore, type PaperColumnExtractionOutput } from './extractionQueue';
import crypto from 'node:crypto';
import {
  sharedPromptPrefixCache,
  type CachedPromptPrefix,
  type PromptPrefixCache,
} from './engine/promptPrefixCache';
import { parseJsonObjectSafely } from './engine/modelGateway';
import {
  runStormStateMachine,
  type StormCatalogModelHint,
  type StormCheckpointSnapshot,
} from './engine/stormStateMachine';
import type { StormDagNodeTrace, StormStateTransition } from '../src/council/types';

export interface StructuredModelCallParams {
  model: string;
  thinkingLevel: ThinkingLevelOption;
  maxOutputTokens?: number;
  signal?: AbortSignal;
  systemInstruction: string;
  contents: string;
  responseMimeType?: string;
  responseSchema?: Record<string, unknown>;
  cachedPrefix?: Pick<CachedPromptPrefix, 'key' | 'content' | 'ttlSeconds'>;
  idempotencyKey?: string;
  stage?: string;
}

export interface StructuredModelCallResult {
  text: string;
  usedModel: string;
  durationMs: number;
  thinkingText?: string;
}

export type StructuredModelCaller = (params: StructuredModelCallParams) => Promise<StructuredModelCallResult>;
export type ExtractionCellStatus = 'extracted' | 'not_reported' | 'extraction_failed';
export interface AuditedExtractionMatrixCell extends ExtractionMatrixCell {
  status?: ExtractionCellStatus;
  error?: string;
}

export type StormReportingStandard = 'CONSORT' | 'STROBE' | 'PRISMA' | 'NEURIPS_REPRODUCIBILITY';
export interface StormReportingStandardSpec {
  id: StormReportingStandard;
  title: string;
  focus: string;
  requiredChecks: string[];
}

const mkStandard = (
  id: StormReportingStandard,
  title: string,
  focus: string,
  requiredChecks: string[],
): StormReportingStandardSpec => ({ id, title, focus, requiredChecks });

export const STORM_REPORTING_STANDARDS: Record<StormReportingStandard, StormReportingStandardSpec> = {
  CONSORT: mkStandard(
    'CONSORT',
    'CONSORT 2010/2025 (Randomized Trials)',
    'Randomization, allocation concealment, blinding, sample size power, intention-to-treat, and harms reporting.',
    [
      'CONSORT-7a Sample size determination',
      'CONSORT-8a Sequence generation & allocation concealment',
      'CONSORT-12a Statistical methods & primary endpoints',
      'CONSORT-16 Intention-to-treat denominator & attrition',
      'CONSORT-19 Harms and adverse events',
    ],
  ),
  STROBE: mkStandard(
    'STROBE',
    'STROBE (Observational Studies)',
    'Cohort/case-control eligibility, confounder adjustment, selection bias, missing data handling, and sensitivity analyses.',
    [
      'STROBE-6 Eligibility criteria & follow-up',
      'STROBE-9 Bias mitigation strategies',
      'STROBE-12 Confounding control & missing data',
      'STROBE-16 Unadjusted vs adjusted estimates with 95% CIs',
      'STROBE-19 Limitations & direction of potential bias',
    ],
  ),
  PRISMA: mkStandard(
    'PRISMA',
    'PRISMA 2020 (Systematic Reviews & Meta-Analyses)',
    'Search strategy reproducibility, deduplication, dual screening, risk-of-bias appraisal, heterogeneity, and publication bias.',
    [
      'PRISMA-7 Full search strategies & databases',
      'PRISMA-8 Selection process & dual-reviewer conflict resolution',
      'PRISMA-11 Study risk of bias assessment',
      'PRISMA-13 Synthesis methods & heterogeneity (I^2)',
      'PRISMA-16 Study selection flow & exclusion reasons',
    ],
  ),
  NEURIPS_REPRODUCIBILITY: mkStandard(
    'NEURIPS_REPRODUCIBILITY',
    'NeurIPS ML Reproducibility Checklist',
    'Compute budgets, hyperparameter search, random seeds & error bars, dataset leakage, ablation completeness, and code/artifact availability.',
    [
      'NEURIPS-1 Theoretical assumptions & proof limitations',
      'NEURIPS-2 Dataset splits, leakage checks & licensing',
      'NEURIPS-3 Hyperparameter tuning & compute budget',
      'NEURIPS-4 Statistical significance, seeds & variance bars',
      'NEURIPS-5 Code, weights & reproducible execution scripts',
    ],
  ),
};

export interface Storm20CritiqueItem {
  point: string;
  severity: 'high' | 'medium' | 'low';
  citedEvidenceIds: string[];
  manuscriptParagraphRef: string;
  counterEvidenceChunkRef: string;
  reportingStandard?: StormReportingStandard;
  checklistItem?: string;
}

export interface Storm20PersonaCritique extends StormPersonaCritique {
  reportingStandard?: StormReportingStandard;
  keyCritiques: Storm20CritiqueItem[];
}

export interface Storm20CustomPersona extends CustomStormPersona {
  reportingStandard?: StormReportingStandard;
}

export type StormExecutionStatus = 'completed' | 'partial_failure' | 'failed';
export interface StormFailedPersona {
  id: string;
  personaName: string;
  disciplineLens: string;
  model: string;
  reportingStandard?: StormReportingStandard;
  error: string;
}

export interface AuditedStormRoundtableData extends StormRoundtableData {
  personas: Storm20PersonaCritique[];
  reportingStandardsApplied?: StormReportingStandard[];
  status?: StormExecutionStatus;
  error?: string;
  failedPersonas?: StormFailedPersona[];
}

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

const S_STR = { type: Type.STRING };
const S_NUM = { type: Type.NUMBER };
const S_STR_ARR = { type: Type.ARRAY, items: S_STR };
const sObj = (properties: Record<string, unknown>, required?: string[]) => ({
  type: Type.OBJECT,
  properties,
  ...(required ? { required } : {}),
});
const sArr = (items: Record<string, unknown>) => ({ type: Type.ARRAY, items });

const errMsg = (err: unknown, max = 240) => (err instanceof Error ? err.message : String(err)).slice(0, max);
const isBudgetErr = (err: unknown) => (err as { code?: string })?.code === 'BUDGET_EXCEEDED';
const activeEvidenceOf = (ev: EvidenceRecord[]) => ev.filter((e) => !e.isRetracted && !e.tierBlocked);
const notReportedCell = (): ExtractionMatrixCell => ({ value: 'Not reported', confidence: 'not_reported' });

function failedCellsFor(columns: ExtractionMatrixColumn[], error: string): Record<string, AuditedExtractionMatrixCell> {
  const out: Record<string, AuditedExtractionMatrixCell> = {};
  for (const col of columns) {
    out[col.id] = { value: '', confidence: 'not_reported', status: 'extraction_failed', error };
  }
  return out;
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

        const scoredChunks = (detail.chunks ?? [])
          .map((chunk, idx) => {
            const lower = (chunk.text || '').toLowerCase();
            let score = idx < 3 ? 2 : 0;
            for (const kw of keywords) if (lower.includes(kw)) score += 1;
            return { chunk, idx, score };
          })
          .sort((a, b) => b.score - a.score || a.idx - b.idx);

        const parts: string[] = [];
        let used = 0;

        if (detail.tables?.length) {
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
          passages.push({ text: clean, pageNumber: chunk.pageNumber, bbox: chunk.bboxes?.[0] ?? chunk.bbox });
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
    } catch {}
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

  passages.push({ text: fullBody, pageNumber: ev.vaultPageNumber, bbox: ev.vaultBboxes?.[0] });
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
  const fallback = { sourcePage: resolved.defaultPage, sourceBbox: resolved.defaultBbox };
  if (!quote || resolved.passages.length === 0) return fallback;
  const probe = quote.toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 48);
  if (probe.length >= 12) {
    const exact = resolved.passages.find((p) => p.text.toLowerCase().includes(probe));
    if (exact) return { sourcePage: exact.pageNumber ?? resolved.defaultPage, sourceBbox: exact.bbox ?? resolved.defaultBbox };
  }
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
      return { sourcePage: best.pageNumber ?? resolved.defaultPage, sourceBbox: best.bbox ?? resolved.defaultBbox };
    }
  }
  return fallback;
}

function normalizeCellConfidence(rawConf: string | undefined, value: string): ExtractionMatrixCell['confidence'] {
  if (!value || /^(not reported|n\/a|none|unknown)$/i.test(value.trim())) return 'not_reported';
  const c = String(rawConf ?? '').toLowerCase();
  return c === 'high' || c === 'medium' || c === 'low' ? c : 'medium';
}

async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  workerFn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const count = Math.min(Math.max(1, concurrency), Math.max(1, items.length));
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (cursor < items.length) {
        const idx = cursor++;
        results[idx] = await workerFn(items[idx], idx);
      }
    }),
  );
  return results;
}

function waitBackoff(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Aborted'));
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const SINGLE_PAPER_SCHEMA = sObj(
  {
    cells: sArr(
      sObj({ columnId: S_STR, value: S_STR, quote: S_STR, confidence: S_STR }, ['columnId', 'value', 'confidence']),
    ),
  },
  ['cells'],
);

export async function extractColumnsForSinglePaper(params: {
  topic: string;
  mainThesis?: string;
  evidence: EvidenceRecord;
  columns: ExtractionMatrixColumn[];
  model: string;
  signal?: AbortSignal;
  callModel: StructuredModelCaller;
  maxRetries?: number;
  baseBackoffMs?: number;
  throwOnError?: boolean;
  cachedPrefix?: CachedPromptPrefix;
  prefixCache?: PromptPrefixCache;
}): Promise<Record<string, AuditedExtractionMatrixCell>> {
  const resolved = resolveFullTextForEvidence(params.evidence, params.columns, 12000);
  const columnsSpec = params.columns.map((c) => `- id="${c.id}" | Label: "${c.label}" | Extract: ${c.description}`).join('\n');
  const maxRetries = Math.max(0, Math.min(6, params.maxRetries ?? 2));
  const baseBackoffMs = Math.max(0, params.baseBackoffMs ?? 40);
  const prefixCache = params.prefixCache ?? sharedPromptPrefixCache;
  const activePrefix = params.cachedPrefix
    ? prefixCache.access(params.cachedPrefix).prefix
    : undefined;
  let attempt = 0;

  while (true) {
    try {
      const res = await params.callModel({
        model: params.model,
        thinkingLevel: 'LOW',
        maxOutputTokens: 2200,
        signal: params.signal,
        stage: 'matrix_extraction',
        ...(activePrefix ? { cachedPrefix: activePrefix } : {}),
        systemInstruction: `You are an Elicit-grade systematic review data extraction specialist.
Extract concise, high-precision empirical values for ONE paper across the requested columns using the full source text provided.
Rules:
1. NEVER invent numbers, sample sizes, or metrics not explicitly present in the source text. If absent, set value="Not reported" and confidence="not_reported".
2. Keep each cell value concise (5–28 words) with exact SI/financial units, sample sizes, and timeframes wherever stated.
3. Provide a verbatim supporting quote (<= 160 chars) copied directly from the source text whenever confidence is high or medium.
4. Use ONLY the exact \`columnId\` values listed.`,
        contents: activePrefix
          ? `Source: ${resolved.header}
Full Text / Indexed Passages:
${resolved.body}

Return JSON with extracted \`cells\` matching the requested column IDs from the shared extraction rubric.`
          : `Research Topic: ${params.topic}
${params.mainThesis ? `Central Thesis: ${params.mainThesis}\n` : ''}
Columns to Extract (${params.columns.length}):
${columnsSpec}

Source: ${resolved.header}
Full Text / Indexed Passages:
${resolved.body}

Return JSON with extracted \`cells\`.`,
        responseMimeType: 'application/json',
        responseSchema: SINGLE_PAPER_SCHEMA,
      });

      const parsed = parseJsonObjectSafely<{
        cells?: Array<{ columnId: string; value: string; quote?: string; confidence?: string }>;
      }>(res.text);
      if (!parsed) {
        throw new Error('Invalid JSON response from extraction model');
      }
      const out: Record<string, AuditedExtractionMatrixCell> = {};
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
          status: conf === 'not_reported' ? 'not_reported' : 'extracted',
        };
      }
      for (const col of params.columns) {
        if (!out[col.id]) out[col.id] = { ...notReportedCell(), status: 'not_reported' };
      }
      return out;
    } catch (err) {
      if (isBudgetErr(err) || params.throwOnError) throw err;
      if (!params.signal?.aborted && attempt < maxRetries && isTransientExtractionError(err)) {
        attempt += 1;
        try {
          await waitBackoff(Math.min(4000, baseBackoffMs * Math.pow(2, attempt - 1)), params.signal);
          continue;
        } catch {
          break;
        }
      }
      return failedCellsFor(params.columns, errMsg(err));
    }
  }
  return failedCellsFor(params.columns, 'Extraction aborted.');
}

function buildCompactEvidenceForAnalysis(evidence: EvidenceRecord[], maxItems = 20): string {
  return activeEvidenceOf(evidence)
    .slice(0, maxItems)
    .map((ev) => `${formatEvidenceHeader(ev)}\nExcerpt: ${(ev.fullTextExcerpt || ev.rawSnippet).slice(0, 900).replace(/\s+/g, ' ')}`)
    .join('\n\n');
}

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
  maxRetries?: number;
  baseBackoffMs?: number;
  queueStore?: ExtractionQueueStore;
  councilId?: string;
  jobId?: string;
  onProgress?: (status: ExtractionJobStatus) => void;
  prefixCache?: PromptPrefixCache;
}): Promise<EvidenceExtractionMatrix> {
  const activeEvidence = activeEvidenceOf(params.evidence);
  if (activeEvidence.length === 0) return buildFallbackExtractionMatrix([]);

  const scoreEv = (e: EvidenceRecord) =>
    (e.provider === 'vault_rag' ? 50 : 0) +
    (e.doi ? 30 : 0) +
    (e.fullTextExcerpt ? 20 : 0) +
    Math.min(25, Math.log10((e.citationCount ?? 0) + 1) * 10);
  const prioritized = [...activeEvidence].sort((a, b) => scoreEv(b) - scoreEv(a));
  const columns = params.columns?.length ? params.columns : [...DEFAULT_MATRIX_COLUMNS];
  const concurrency = Math.max(1, Math.min(16, params.concurrency ?? 4));
  const prefixCache = params.prefixCache ?? sharedPromptPrefixCache;
  const buildMatrixRubricPrefix = (cols: ExtractionMatrixColumn[]): CachedPromptPrefix => {
    const sortedCols = [...cols].sort((a, b) => a.id.localeCompare(b.id));
    const colLines = sortedCols
      .map((c) => `- id="${c.id}" | Label: "${c.label}" | Extract: ${c.description}`)
      .join('\n');
    const content = [
      '=== SHARED MATRIX EXTRACTION RUBRIC (CACHED PREFIX) ===',
      `Research Topic: ${params.topic.trim()}`,
      ...(params.mainThesis?.trim() ? [`Central Thesis: ${params.mainThesis.trim()}`] : []),
      `Columns to Extract (${sortedCols.length}):`,
      colLines,
      '=== END SHARED MATRIX EXTRACTION RUBRIC ===',
    ].join('\n');
    const contentHash = crypto.createHash('sha256').update(content, 'utf8').digest('hex');
    return {
      key: `matrix-rubric:${contentHash.slice(0, 24)}`,
      contentHash,
      content,
      tokenEstimate: Math.max(1, Math.ceil(content.length / 4)),
      ttlSeconds: 300,
    };
  };
  const sharedMatrixPrefix = buildMatrixRubricPrefix(columns);

  if (params.queueStore) {
    const jobId =
      params.jobId && params.queueStore.getJobRow(params.jobId)
        ? params.jobId
        : params.queueStore.createJob({
            id: params.jobId,
            councilId: params.councilId ?? 'default',
            evidence: prioritized,
            columns,
            existingMatrix: params.existingMatrix,
            model: params.model,
            concurrency,
            maxRetries: params.maxRetries ?? 3,
          }).id;

    await params.queueStore.runJob({
      jobId,
      evidence: prioritized,
      concurrency,
      maxRetries: params.maxRetries ?? 3,
      baseBackoffMs: params.baseBackoffMs ?? 40,
      signal: params.signal,
      onProgress: params.onProgress,
      extractor: async ({ evidence: ev, columns: cols, model, signal }) =>
        (await extractColumnsForSinglePaper({
          topic: params.topic,
          mainThesis: params.mainThesis,
          evidence: ev,
          columns: cols,
          model,
          signal,
          callModel: params.callModel,
          maxRetries: 0,
          throwOnError: true,
          cachedPrefix: sharedMatrixPrefix,
          prefixCache,
        })) as Record<string, PaperColumnExtractionOutput>,
    });

    const built = params.queueStore.buildMatrixFromJob(jobId, prioritized.map((e) => e.id));
    if (built) return built;
  }

  const existingRowMap = new Map((params.existingMatrix?.rows ?? []).map((r) => [r.evidenceId, r]));
  const rows = await runWithConcurrency(prioritized, concurrency, async (ev) => {
    const existingRow = existingRowMap.get(ev.id);
    const colsToExtract = columns.filter((col) => !existingRow?.cells[col.id]?.humanVerified);
    const extractedCells: Record<string, ExtractionMatrixCell> =
      colsToExtract.length > 0 && !params.signal?.aborted
        ? await extractColumnsForSinglePaper({
            topic: params.topic,
            mainThesis: params.mainThesis,
            evidence: ev,
            columns: colsToExtract,
            model: params.model,
            signal: params.signal,
            callModel: params.callModel,
            maxRetries: params.maxRetries ?? 2,
            baseBackoffMs: params.baseBackoffMs ?? 40,
            cachedPrefix: sharedMatrixPrefix,
            prefixCache,
          })
        : {};

    const abortedFallback = Boolean(params.signal?.aborted && colsToExtract.length > 0);
    const mergedCells: Record<string, ExtractionMatrixCell> = {};
    for (const col of columns) {
      const prev = existingRow?.cells[col.id];
      if (prev?.humanVerified) {
        mergedCells[col.id] = prev;
      } else if (extractedCells[col.id]) {
        mergedCells[col.id] = extractedCells[col.id];
      } else if (abortedFallback) {
        mergedCells[col.id] = {
          value: '',
          confidence: 'not_reported',
          status: 'extraction_failed',
          error: 'Extraction aborted before completion.',
        } as AuditedExtractionMatrixCell;
      } else {
        mergedCells[col.id] = notReportedCell();
      }
    }
    return { evidenceId: ev.id, cells: mergedCells };
  });

  const normalized = normalizeExtractionMatrix({ columns, rows }, activeEvidence, params.model);
  const richRowsByEvId = new Map(rows.map((r) => [r.evidenceId, r.cells]));
  return {
    ...normalized,
    rows: normalized.rows.map((row) => {
      const rich = richRowsByEvId.get(row.evidenceId);
      if (!rich) return row;
      const merged: Record<string, AuditedExtractionMatrixCell> = {};
      for (const col of normalized.columns) {
        const richCell = rich[col.id] as AuditedExtractionMatrixCell | undefined;
        merged[col.id] =
          richCell?.status === 'extraction_failed'
            ? { value: '', confidence: 'not_reported', status: 'extraction_failed', error: richCell.error }
            : {
                ...row.cells[col.id],
                humanVerified: richCell?.humanVerified,
                editedAt: richCell?.editedAt,
                sourcePage: richCell?.sourcePage,
                sourceBbox: richCell?.sourceBbox,
                ...(richCell?.status ? { status: richCell.status } : {}),
                ...(richCell?.error ? { error: richCell.error } : {}),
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
  const activeEvidence = activeEvidenceOf(params.evidence);
  const baseMatrix =
    params.existingMatrix?.rows.length ? params.existingMatrix : buildFallbackExtractionMatrix(activeEvidence);

  const cleanLabel = params.label.trim().slice(0, 64);
  const cleanDesc = (
    params.description || `Extract "${cleanLabel}" with exact values, units, or status reported by each source.`
  )
    .trim()
    .slice(0, 180);

  const baseId = cleanLabel.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || `custom_${baseMatrix.columns.length + 1}`;
  const existingIds = new Set(baseMatrix.columns.map((c) => c.id));
  const newColId = existingIds.has(baseId) ? `${baseId}_${baseMatrix.columns.length + 1}` : baseId;
  const newColumn: ExtractionMatrixColumn = { id: newColId, label: cleanLabel, description: cleanDesc, isCustom: true };

  const evidenceById = new Map(activeEvidence.map((e) => [e.id, e]));
  const targetRows = baseMatrix.rows.filter((r) => evidenceById.has(r.evidenceId));
  const extractedList = await runWithConcurrency(
    targetRows,
    Math.max(1, Math.min(5, params.concurrency ?? 3)),
    async (row) => {
      const cells = await extractColumnsForSinglePaper({
        topic: params.topic,
        evidence: evidenceById.get(row.evidenceId)!,
        columns: [newColumn],
        model: params.model,
        signal: params.signal,
        callModel: params.callModel,
      });
      return { evidenceId: row.evidenceId, cell: cells[newColId] ?? notReportedCell() };
    },
  );
  const extractedByEvId = new Map(extractedList.map((x) => [x.evidenceId, x.cell]));

  return {
    generatedAt: new Date().toISOString(),
    model: params.model,
    columns: [...baseMatrix.columns, newColumn],
    rows: baseMatrix.rows.map((row) => ({
      evidenceId: row.evidenceId,
      cells: { ...row.cells, [newColId]: extractedByEvId.get(row.evidenceId) ?? notReportedCell() },
    })),
  };
}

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

export function deleteMatrixColumn(matrix: EvidenceExtractionMatrix, columnId: string): EvidenceExtractionMatrix {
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

export function reorderMatrixColumns(matrix: EvidenceExtractionMatrix, columnIds: string[]): EvidenceExtractionMatrix {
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
  for (const col of matrix.columns) if (!seen.has(col.id)) ordered.push(col);
  return { ...matrix, generatedAt: new Date().toISOString(), columns: ordered };
}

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
  const evidenceById = new Map(activeEvidenceOf(params.evidence).map((e) => [e.id, e]));
  const targetCols = params.columnId
    ? params.existingMatrix.columns.filter((c) => c.id === params.columnId)
    : params.existingMatrix.columns;
  if (targetCols.length === 0) return params.existingMatrix;

  const targetRowIds = new Set(params.evidenceId ? [params.evidenceId] : params.existingMatrix.rows.map((r) => r.evidenceId));
  const singleCellMode = Boolean(params.evidenceId && params.columnId);
  const rowsToProcess = params.existingMatrix.rows.filter((r) => targetRowIds.has(r.evidenceId) && evidenceById.has(r.evidenceId));
  const updatedByEvId = new Map<string, Record<string, ExtractionMatrixCell>>();

  await runWithConcurrency(rowsToProcess, Math.max(1, Math.min(5, params.concurrency ?? 3)), async (row) => {
    const colsForThisRow = singleCellMode ? targetCols : targetCols.filter((c) => !row.cells[c.id]?.humanVerified);
    if (colsForThisRow.length === 0) return;
    updatedByEvId.set(
      row.evidenceId,
      await extractColumnsForSinglePaper({
        topic: params.topic,
        evidence: evidenceById.get(row.evidenceId)!,
        columns: colsForThisRow,
        model: params.model,
        signal: params.signal,
        callModel: params.callModel,
      }),
    );
  });

  return {
    ...params.existingMatrix,
    generatedAt: new Date().toISOString(),
    model: params.model,
    rows: params.existingMatrix.rows.map((row) => {
      const fresh = updatedByEvId.get(row.evidenceId);
      return fresh ? { ...row, cells: { ...row.cells, ...fresh } } : row;
    }),
  };
}

export function computePrismaCounts(evidence: EvidenceRecord[], records: PrismaScreeningRecord[]): PrismaCounts {
  const dedupKeys = new Set<string>();
  for (const ev of evidence) {
    const cleanDoi = ev.doi ? normalizeDoi(ev.doi) ?? ev.doi : '';
    dedupKeys.add(cleanDoi ? `doi:${cleanDoi.toLowerCase()}` : `title:${ev.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}`);
  }
  const byEvId = new Map(records.map((r) => [r.evidenceId, r]));
  let included = 0;
  let excluded = 0;
  let maybe = 0;
  let unscreened = 0;
  for (const ev of evidence) {
    const d = byEvId.get(ev.id)?.decision ?? 'unscreened';
    if (d === 'include') included += 1;
    else if (d === 'exclude') excluded += 1;
    else if (d === 'maybe') maybe += 1;
    else unscreened += 1;
  }
  return { identified: evidence.length, deduplicated: dedupKeys.size, screened: included + excluded + maybe, excluded, maybe, included, unscreened };
}

function normalizePrismaDecision(raw?: string): PrismaDecision {
  const d = String(raw || '').trim().toLowerCase();
  if (d === 'include' || d === 'included') return 'include';
  if (d === 'exclude' || d === 'excluded') return 'exclude';
  if (d === 'maybe' || d === 'uncertain') return 'maybe';
  return 'unscreened';
}

const PRISMA_SCHEMA = sObj(
  {
    decisions: sArr(
      sObj(
        { evidenceId: S_STR, decision: S_STR, reason: S_STR, confidence: S_NUM, criteriaMatched: S_STR_ARR },
        ['evidenceId', 'decision', 'reason'],
      ),
    ),
  },
  ['decisions'],
);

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
  const existingByEvId = new Map((params.existingState?.records ?? []).map((r) => [r.evidenceId, r]));
  const preserved: PrismaScreeningRecord[] = [];
  const toScreen: EvidenceRecord[] = [];

  for (const ev of params.evidence) {
    const prev = existingByEvId.get(ev.id);
    if (prev?.humanOverride) preserved.push(prev);
    else if (ev.isRetracted) {
      preserved.push({
        evidenceId: ev.id,
        decision: 'exclude',
        aiDecision: 'exclude',
        reason: `Automatically excluded: retracted publication${ev.retractionNote ? ` (${ev.retractionNote})` : ''}.`,
        confidence: 1,
        criteriaMatched: ['retracted'],
        updatedAt: now,
      });
    } else toScreen.push(ev);
  }

  const batches: EvidenceRecord[][] = [];
  for (let i = 0; i < toScreen.length; i += 10) batches.push(toScreen.slice(i, i + 10));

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
      .map((ev) => `${formatEvidenceHeader(ev)}\nExcerpt: ${(ev.fullTextExcerpt || ev.rawSnippet || '').slice(0, 750).replace(/\s+/g, ' ')}`)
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
        responseSchema: PRISMA_SCHEMA,
      });

      const parsed = parseJsonObjectSafely<{
        decisions?: Array<{ evidenceId: string; decision?: string; reason?: string; confidence?: number; criteriaMatched?: string[] }>;
      }>(res.text);
      if (!parsed) {
        throw new Error('Malformed JSON response from PRISMA screener.');
      }
      const byId = new Map(
        (parsed.decisions ?? [])
          .filter((d) => typeof d?.evidenceId === 'string' && d.evidenceId.trim().length > 0)
          .map((d) => [d.evidenceId.trim(), d]),
      );

      return batch.map<PrismaScreeningRecord>((ev) => {
        const item = byId.get(ev.id);
        if (!item) {
          return { evidenceId: ev.id, decision: 'unscreened', reason: 'Screener omitted this source; left unscreened.', updatedAt: now };
        }
        const decision = normalizePrismaDecision(item.decision);
        const conf = typeof item.confidence === 'number' && Number.isFinite(item.confidence) ? Math.max(0, Math.min(1, item.confidence)) : 0.75;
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
      if (isBudgetErr(err)) throw err;
      const msg = errMsg(err, 100);
      return batch.map<PrismaScreeningRecord>((ev) => ({
        evidenceId: ev.id,
        decision: 'unscreened',
        reason: `PRISMA screening call failed (${msg}).`,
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

export function overridePrismaDecision(
  existingState: PrismaScreeningState | undefined,
  evidence: EvidenceRecord[],
  params: { evidenceId: string; decision: PrismaDecision; reason?: string },
): PrismaScreeningState {
  const now = new Date().toISOString();
  const base: PrismaScreeningState = existingState ?? { inclusionCriteria: '', exclusionCriteria: '', records: [], updatedAt: now };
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
  return { ...base, records: nextRecords, counts: computePrismaCounts(evidence, nextRecords), updatedAt: now };
}

const STANDARD_MATCHERS: Array<[RegExp, StormReportingStandard]> = [
  [/\b(prisma|systematic review|meta-analysis|screening|literature synthesis|publication bias)\b/, 'PRISMA'],
  [/\b(rct|randomized|clinical trial|biostat|phase i|phase ii|phase iii|fda|ema|drug|patient|cancer|oncology|crispr|therapy)\b/, 'CONSORT'],
  [/\b(cohort|case-control|observational|epidemiolog|confound|registry|population|longitudinal)\b/, 'STROBE'],
  [/\b(neural|transformer|llm|benchmark|algorithm|ml|ai|compute|scaling|ablation|reproducib|model|theorem|optimization)\b/, 'NEURIPS_REPRODUCIBILITY'],
];
const STANDARD_ROTATION: StormReportingStandard[] = ['PRISMA', 'STROBE', 'NEURIPS_REPRODUCIBILITY', 'CONSORT'];

export function assignReportingStandardForPersona(
  persona: Pick<Storm20CustomPersona, 'disciplineLens' | 'mandate' | 'reportingStandard'>,
  topic: string,
  index: number,
): StormReportingStandard {
  if (persona.reportingStandard && STORM_REPORTING_STANDARDS[persona.reportingStandard]) return persona.reportingStandard;
  const combined = `${topic} ${persona.disciplineLens} ${persona.mandate}`.toLowerCase();
  for (const [re, std] of STANDARD_MATCHERS) if (re.test(combined)) return std;
  return STANDARD_ROTATION[index % STANDARD_ROTATION.length];
}

export async function runStormPeerReviewWithLLM(params: {
  runId?: string;
  topic: string;
  mainThesis: string;
  branches: Array<Pick<ResearchTopicBranch, 'topic' | 'subtopics'>>;
  scoutBriefsSummary?: string;
  reportExcerpt?: string;
  evidence: EvidenceRecord[];
  focusPrompt?: string;
  personaModels: string[];
  synthesisModel: string;
  smallModel?: string;
  frontierModel?: string;
  catalog?: StormCatalogModelHint[];
  customPersonas?: Storm20CustomPersona[];
  reportingStandards?: StormReportingStandard[];
  rookDependencies?: Record<string, string[]>;
  concurrency?: number;
  councilId?: string;
  parentThreadId?: string;
  wavePhase?: string;
  prefixCache?: PromptPrefixCache;
  resumeFromCheckpoint?: StormCheckpointSnapshot | null;
  onCheckpoint?: (snapshot: StormCheckpointSnapshot) => void;
  signal?: AbortSignal;
  callModel: StructuredModelCaller;
  onStateTransition?: (transition: StormStateTransition) => void;
  onNodeTransition?: (trace: StormDagNodeTrace) => void;
}): Promise<AuditedStormRoundtableData> {
  return runStormStateMachine({
    ...params,
    standardResolver: {
      assignStandard: assignReportingStandardForPersona,
      standards: STORM_REPORTING_STANDARDS,
    },
  });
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
    if (p.length >= 40) blocks.push({ heading: currentHeading, paragraph: p });
  };

  for (const line of markdown.split(/\r?\n/)) {
    const h = line.trim().match(/^#{1,4}\s+(.+)$/);
    if (h) {
      flush();
      currentHeading = h[1].trim();
    } else if (!line.trim()) flush();
    else buf.push(line);
  }
  flush();

  if (blocks.length === 0) return { heading: 'Manuscript', paragraph: markdown.slice(0, 800) };
  const critiqueTokens = critiquePoint.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4);
  let best = blocks[0];
  let bestScore = -1;

  for (const b of blocks) {
    const lower = b.paragraph.toLowerCase();
    let score = 0;
    for (const evId of citedEvidenceIds) if (lower.includes(evId.toLowerCase())) score += 8;
    for (const tok of critiqueTokens) if (lower.includes(tok)) score += 1;
    if (score > bestScore) {
      bestScore = score;
      best = b;
    }
  }
  return best;
}

const PATCH_SCHEMA = sObj(
  { proposedText: S_STR, rationale: S_STR, citationsUsed: S_STR_ARR },
  ['proposedText', 'rationale', 'citationsUsed'],
);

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
}): Promise<StormCritiquePatchProposal & { error?: string }> {
  const citedIds = params.citedEvidenceIds ?? [];
  const target = findBestTargetParagraph(params.reportMarkdown, params.critiquePoint, citedIds);
  const activeEvidence = activeEvidenceOf(params.evidence);
  const relevantEvidence = activeEvidence.filter(
    (e) => citedIds.length === 0 || citedIds.includes(e.id),
  );
  const evidenceContext = buildCompactEvidenceForAnalysis(
    relevantEvidence.length > 0 ? relevantEvidence : activeEvidence,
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
      responseSchema: PATCH_SCHEMA,
    });

    const parsed = parseJsonObjectSafely<{ proposedText?: string; rationale?: string; citationsUsed?: string[] }>(res.text);
    if (!parsed) {
      throw new Error('Invalid JSON response from critique patch model');
    }
    const validIds = new Set(activeEvidence.map((e) => e.id));
    return {
      personaName: params.personaName,
      targetSectionHeading: target.heading,
      originalText: target.paragraph,
      proposedText: (parsed.proposedText || '').trim() || target.paragraph,
      rationale: (parsed.rationale || '').trim() || `Addresses ${params.personaName}'s critique.`,
      citationsUsed: (parsed.citationsUsed ?? []).filter((id) => validIds.has(id)),
    };
  } catch (err) {
    if (isBudgetErr(err)) throw err;
    const error = errMsg(err, 100);
    return {
      personaName: params.personaName,
      targetSectionHeading: target.heading,
      originalText: target.paragraph,
      proposedText: target.paragraph,
      rationale: `Could not generate automated patch (${error}). Original prose preserved.`,
      citationsUsed: [],
      error,
    };
  }
}

export function updateStormBlindSpotStatus(
  storm: StormRoundtableData,
  blindSpotId: string,
  status: 'open' | 'resolved' | 'dismissed',
): { storm: StormRoundtableData; blindSpot: StormBlindSpot | null } {
  let updatedSpot: StormBlindSpot | null = null;
  const nextBlindSpots = storm.blindSpots.map((bs) => {
    if (bs.id !== blindSpotId) return bs;
    updatedSpot = { ...bs, status, addressedInGapFill: status === 'resolved' };
    return updatedSpot;
  });
  return { storm: { ...storm, blindSpots: nextBlindSpots }, blindSpot: updatedSpot };
}
