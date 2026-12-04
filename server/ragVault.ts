import crypto from 'node:crypto';
import fs from 'node:fs';
import { Type } from '@google/genai';
import type { EvidenceRecord } from '../src/council/types';
import {
  chunkDocumentStructured,
  countWords,
  deriveDocumentTitleFromFilename,
  formatVaultEvidenceForCouncil,
  hybridRetrieveChunks,
  parsePlainDocumentIntoPages,
  sanitizeDisplayFilename,
  toPublicDocumentDetail,
  toPublicDocumentSummary,
  validateUploadedDocumentMeta,
  type VaultAskMessage,
  type VaultCitation,
  type VaultDocumentDetail,
  type VaultDocumentKind,
  type VaultDocumentStored,
  type VaultDocumentSummary,
  type VaultExtractedMetric,
  type VaultExtractedTable,
  type VaultOcrPage,
  type VaultSearchHit,
  type VaultWorkspaceState,
} from '../src/council/ragCore';
import { getGeminiClient, isProviderConfigured } from './researchMesh';
import { atomicWriteFile, getCouncilDir, resolveSafeChildPath } from './workspaceStore';

const OCR_MODEL = 'gemini-4-hydrogen';
const OCR_MODEL_CHAIN = [OCR_MODEL, 'gemini-3.1-flash-lite', 'gemini-2.5-flash'] as const;
const EMBEDDING_MODEL = 'gemini-embedding-2';
const INLINE_DATA_MAX_BYTES = 18 * 1024 * 1024; // 18 MB inline threshold; larger files use Files API

function isQuotaOrTransientError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return (
    /429|RESOURCE_EXHAUSTED|quota|rate[- ]?limit|503|UNAVAILABLE|overloaded|NOT_FOUND|404/i.test(msg)
  );
}

async function generateContentWithFallback(
  ai: ReturnType<typeof getGeminiClient>,
  params: Omit<Parameters<ReturnType<typeof getGeminiClient>['models']['generateContent']>[0], 'model'>,
): Promise<{ response: Awaited<ReturnType<ReturnType<typeof getGeminiClient>['models']['generateContent']>>; modelUsed: string }> {
  let lastError: unknown = null;
  for (const model of OCR_MODEL_CHAIN) {
    try {
      const response = await ai.models.generateContent({
        ...params,
        model,
      });
      return { response, modelUsed: model };
    } catch (err) {
      lastError = err;
      if (!isQuotaOrTransientError(err)) {
        throw err;
      }
      console.warn(`[vault-rag] Model ${model} unavailable/quota-limited, trying fallback...`);
    }
  }
  throw lastError instanceof Error ? lastError : new Error('All Gemini models are currently quota-limited.');
}

interface PersistedVaultIndex {
  version: 1;
  councilId: string;
  updatedAt: string;
  documents: VaultDocumentStored[];
  recentQueries: VaultAskMessage[];
}

function getVaultIndexPath(councilId: string): string {
  const councilDir = getCouncilDir(councilId);
  return resolveSafeChildPath(councilDir, 'vault', 'index.json');
}

function buildSeedVaultForAiGrid(councilId: string): PersistedVaultIndex {
  const now = '2026-04-12T09:15:00.000Z';

  const fercPages: VaultOcrPage[] = [
    {
      pageNumber: 1,
      heading: 'Regional Interconnection Queue Bottlenecks (2026 Filing)',
      text: [
        '# Regional Interconnection Queue Bottlenecks (2026 Filing)',
        'Federal Energy Regulatory Commission (FERC) Order 2023 cluster-study telemetry across seven US ISOs confirms 2,640 GW of active generation and large-load requests entering Q1 2026. Median time from interconnection request to commercial operation reached 4.8 years in PJM and 5.1 years in MISO, compared to 1.9 years in ERCOT under Texas connect-and-manage procedures.',
        'Hyperscale AI training campuses requesting 300 MW to 1,200 MW of firm capacity represent 38% of net new high-voltage substation upgrade obligations in Northern Virginia (Dominion Zone), Central Ohio (AEP), and Phoenix (APS).',
      ].join('\n\n'),
      wordCount: 95,
      hasTables: true,
    },
    {
      pageNumber: 2,
      heading: 'High-Voltage Transformer Supply Chain Constraints',
      text: [
        '## High-Voltage Transformer Supply Chain Constraints',
        'Procurement lead times for 345 kV and 500 kV Large Power Transformers (LPTs) expanded from 55 weeks in 2021 to 145–210 weeks in 2026 due to global deficits in Grain-Oriented Electrical Steel (GOES) and skilled winding capacity.',
        'Utilities report that 68% of substation delay notices cite LPT and high-voltage SF6-free circuit breaker delivery schedules as the primary critical-path constraint, outweighing siting permits by 2.4×.',
      ].join('\n\n'),
      wordCount: 73,
      hasTables: false,
    },
    {
      pageNumber: 3,
      heading: 'Commercial SMR & Brownfield Nuclear Licensing Milestones',
      text: [
        '## Commercial SMR & Brownfield Nuclear Licensing Milestones',
        'Near-term firm nuclear capacity before 2029 is dominated by brownfield restarts: Three Mile Island Unit 1 (835 MWe, Constellation / Microsoft PPA targeting late 2027) and Palisades (800 MWe, Holtec targeting late 2026).',
        'First-of-a-kind North American commercial SMRs remain weighted toward 2029–2031: Ontario Power Generation’s Darlington BWRX-300 (300 MWe) leads grid synchronization in late 2029, followed by Kairos Power Hermes 2 (50 MWe, 2030) and TerraPower Natrium (345 MWe, 2030–2031).',
      ].join('\n\n'),
      wordCount: 76,
      hasTables: true,
    },
  ];

  const fercTables: VaultExtractedTable[] = [
    {
      id: 'tbl-1',
      title: 'US ISO Large-Load Interconnection Queue Timelines (Q1 2026)',
      pageNumber: 1,
      headers: ['ISO / Region', 'Median Queue Wait', 'Active Queue (GW)', 'Primary Bottleneck'],
      rows: [
        ['PJM (Mid-Atlantic)', '4.8 years', '412 GW', '500 kV LPT & Dominion substation upgrades'],
        ['MISO (Midwest)', '5.1 years', '388 GW', 'Regional transmission backbone approval'],
        ['ERCOT (Texas)', '1.9 years', '345 GW', 'Connect-and-manage curtailment limits'],
        ['CAISO (California)', '4.4 years', '523 GW', 'Deliverability studies & storage co-location'],
      ],
    },
    {
      id: 'tbl-2',
      title: 'Verified Nuclear Restart & Commercial SMR Timeline (2026–2031)',
      pageNumber: 3,
      headers: ['Project', 'Type', 'Net Capacity', 'Target COD', 'Regulatory Authority'],
      rows: [
        ['Palisades Restart', 'Brownfield PWR', '800 MWe', 'Q4 2026', 'US NRC'],
        ['TMI Unit 1 (Crane)', 'Brownfield PWR', '835 MWe', 'Q4 2027', 'US NRC'],
        ['Darlington BWRX-300', 'Commercial SMR', '300 MWe', 'Q4 2029', 'CNSC (Canada)'],
        ['Kairos Hermes 2', 'Fluoride Salt SMR', '50 MWe', '2030', 'US NRC'],
        ['TerraPower Natrium', 'Sodium Fast SMR', '345 MWe', '2030–2031', 'US NRC'],
      ],
    },
  ];

  const fercMetrics: VaultExtractedMetric[] = [
    { label: 'Active US Queue Volume', value: '2,640', unit: 'GW', pageNumber: 1, context: 'Across 7 US ISOs in Q1 2026' },
    { label: 'PJM Median Wait', value: '4.8', unit: 'years', pageNumber: 1, context: 'Request to commercial operation' },
    { label: 'ERCOT Median Wait', value: '1.9', unit: 'years', pageNumber: 1, context: 'Connect-and-manage regime' },
    { label: '345–500 kV LPT Lead Time', value: '145–210', unit: 'weeks', pageNumber: 2, context: 'GOES steel & winding bottleneck' },
    { label: 'Darlington BWRX-300 COD', value: 'Late 2029', unit: '300 MWe', pageNumber: 3, context: 'First commercial North American SMR' },
  ];

  const fercChunks = chunkDocumentStructured(
    'doc-ferc2026',
    'FERC 2026 Regional Interconnection & Nuclear Readiness Filing',
    fercPages,
    fercTables,
  );

  const entsoePages: VaultOcrPage[] = [
    {
      pageNumber: 1,
      heading: 'ENTSO-E Flexible AI Compute Load-Shifting Telemetry (2026)',
      text: [
        '# ENTSO-E Flexible AI Compute Load-Shifting Telemetry (2026)',
        'European transmission operators (EirGrid, TenneT, Fingrid, Svenska kraftnät) evaluated 14 hyperscale data center flexibility pilots totaling 1.85 GW across Dublin, Frankfurt (FLAP-D), Amsterdam, and Nordic hydro zones.',
        'By deferring non-urgent checkpointed pre-training jobs and pausing batch inference during top-80 annual scarcity hours (typically 17:00–20:00 winter peaks), participating AI clusters reduced peak substation demand by 12% to 18% with less than 1.4% annualized GPU utilization loss.',
      ].join('\n\n'),
      wordCount: 83,
      hasTables: true,
    },
    {
      pageNumber: 2,
      heading: 'Grid Tariff Incentives & Battery Co-Location Economics',
      text: [
        '## Grid Tariff Incentives & Battery Co-Location Economics',
        'EirGrid’s 2026 Large Energy User Connection Policy requires new Dublin campuses above 50 MVA to pair at least 20% dispatchable on-site backup or flexible curtailment contracts, shortening connection lead times from 6.0 years to 2.6 years.',
        'Co-locating 4-hour LFP battery storage sized at 15% of IT load shaved peak network tariff charges by €28–€41/MWh while supplying sub-second frequency containment reserves (FCR) in TenneT Germany and Fingrid Finland.',
      ].join('\n\n'),
      wordCount: 78,
      hasTables: false,
    },
  ];

  const entsoeTables: VaultExtractedTable[] = [
    {
      id: 'tbl-1',
      title: 'European Flexible Compute Pilot Results by Grid Zone (2026)',
      pageNumber: 1,
      headers: ['Grid Operator', 'Hub', 'Pilot MW', 'Peak Relief (%)', 'Standard Queue', 'Flexible Queue'],
      rows: [
        ['EirGrid', 'Dublin', '480 MW', '16.5%', '6.0 yrs', '2.6 yrs'],
        ['TenneT', 'Frankfurt / NL', '620 MW', '13.8%', '5.4 yrs', '2.9 yrs'],
        ['Fingrid', 'Southern Finland', '410 MW', '18.2%', '2.4 yrs', '1.3 yrs'],
        ['Svenska kraftnät', 'Stockholm / Luleå', '340 MW', '14.9%', '3.1 yrs', '1.6 yrs'],
      ],
    },
  ];

  const entsoeMetrics: VaultExtractedMetric[] = [
    { label: 'Total Pilot Capacity', value: '1.85', unit: 'GW', pageNumber: 1, context: '14 European AI clusters' },
    { label: 'Peak Substation Relief', value: '12–18', unit: '%', pageNumber: 1, context: 'Top-80 annual scarcity hours' },
    { label: 'GPU Utilization Impact', value: '< 1.4', unit: '%', pageNumber: 1, context: 'Checkpointed training deferral' },
    { label: 'Dublin Flexible Queue', value: '2.6', unit: 'years', pageNumber: 2, context: 'Down from 6.0 years standard' },
    { label: 'Peak Tariff Savings', value: '€28–€41', unit: '/MWh', pageNumber: 2, context: 'With 15% 4-hr LFP co-location' },
  ];

  const entsoeChunks = chunkDocumentStructured(
    'doc-entsoe26',
    'ENTSO-E 2026 Flexible AI Load-Shifting Telemetry Sheet',
    entsoePages,
    entsoeTables,
  );

  const fercDoc: VaultDocumentStored = {
    id: 'doc-ferc2026',
    councilId,
    filename: 'FERC_2026_Interconnection_Queue_Filing.pdf',
    title: 'FERC 2026 Regional Interconnection & Nuclear Readiness Filing',
    kind: 'pdf',
    mimeType: 'application/pdf',
    sizeBytes: 1_842_300,
    uploadedAt: now,
    status: 'ready',
    ocrEngine: OCR_MODEL,
    embeddingModel: EMBEDDING_MODEL,
    pageCount: fercPages.length,
    wordCount: fercPages.reduce((s, p) => s + p.wordCount, 0),
    chunkCount: fercChunks.length,
    embeddedChunkCount: 0,
    tableCount: fercTables.length,
    metricCount: fercMetrics.length,
    executiveSummary:
      'Primary regulatory extract quantifying 2,640 GW of active US interconnection requests, 145–210 week high-voltage transformer lead times, and verified 2026–2031 timelines for brownfield nuclear restarts versus commercial SMRs.',
    keyPoints: [
      'PJM (4.8 yr) and MISO (5.1 yr) queue delays are over 2.5× longer than ERCOT (1.9 yr) connect-and-manage timelines.',
      '345–500 kV transformer lead times hit 145–210 weeks, driving 68% of critical-path substation delays.',
      'Brownfield restarts (Palisades 800 MWe, TMI-1 835 MWe) supply pre-2029 firm nuclear power while Darlington BWRX-300 leads commercial SMRs in late 2029.',
    ],
    entities: ['FERC', 'PJM', 'MISO', 'ERCOT', 'US NRC', 'CNSC', 'GE Hitachi BWRX-300', 'Kairos Power', 'TerraPower'],
    tags: ['interconnection', 'transformers', 'SMR', 'North America'],
    pages: fercPages,
    tables: fercTables,
    metrics: fercMetrics,
    chunks: fercChunks,
  };

  const entsoeDoc: VaultDocumentStored = {
    id: 'doc-entsoe26',
    councilId,
    filename: 'ENTSOE_Flexible_AI_Load_Telemetry_2026.xlsx',
    title: 'ENTSO-E 2026 Flexible AI Load-Shifting Telemetry Sheet',
    kind: 'xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    sizeBytes: 428_900,
    uploadedAt: now,
    status: 'ready',
    ocrEngine: OCR_MODEL,
    embeddingModel: EMBEDDING_MODEL,
    pageCount: entsoePages.length,
    wordCount: entsoePages.reduce((s, p) => s + p.wordCount, 0),
    chunkCount: entsoeChunks.length,
    embeddedChunkCount: 0,
    tableCount: entsoeTables.length,
    metricCount: entsoeMetrics.length,
    executiveSummary:
      'Operational telemetry from 14 European hyperscale AI flexibility trials (1.85 GW) demonstrating 12–18% peak substation load relief and 50%+ connection queue acceleration via curtailment tariffs and 4-hour LFP storage.',
    keyPoints: [
      'Deferring checkpointed AI training during top-80 annual scarcity hours trims peak load 12–18% with <1.4% utilization penalty.',
      'EirGrid flexible connection contracts cut Dublin queue wait times from 6.0 years to 2.6 years.',
      'Co-located 4-hour LFP batteries (15% of IT load) save €28–€41/MWh in peak network tariffs.',
    ],
    entities: ['ENTSO-E', 'EirGrid', 'TenneT', 'Fingrid', 'Svenska kraftnät', 'FLAP-D'],
    tags: ['Europe', 'flexible-compute', 'load-shifting', 'LFP-storage'],
    pages: entsoePages,
    tables: entsoeTables,
    metrics: entsoeMetrics,
    chunks: entsoeChunks,
  };

  return {
    version: 1,
    councilId,
    updatedAt: now,
    documents: [fercDoc, entsoeDoc],
    recentQueries: [],
  };
}

function loadVaultIndex(councilId: string): PersistedVaultIndex {
  const indexPath = getVaultIndexPath(councilId);
  if (fs.existsSync(indexPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(indexPath, 'utf8')) as PersistedVaultIndex;
      if (parsed && Array.isArray(parsed.documents)) {
        return {
          version: 1,
          councilId,
          updatedAt: parsed.updatedAt || new Date().toISOString(),
          documents: parsed.documents,
          recentQueries: Array.isArray(parsed.recentQueries) ? parsed.recentQueries : [],
        };
      }
    } catch {
      // Fall through to fresh index if corrupted
    }
  }

  if (councilId === 'ai-grid-2026') {
    const seeded = buildSeedVaultForAiGrid(councilId);
    saveVaultIndex(seeded);
    return seeded;
  }

  return {
    version: 1,
    councilId,
    updatedAt: new Date().toISOString(),
    documents: [],
    recentQueries: [],
  };
}

function saveVaultIndex(index: PersistedVaultIndex): void {
  const indexPath = getVaultIndexPath(index.councilId);
  index.updatedAt = new Date().toISOString();
  atomicWriteFile(indexPath, JSON.stringify(index, null, 2));
}

export function getVaultWorkspaceState(councilId: string): VaultWorkspaceState {
  const index = loadVaultIndex(councilId);
  const summaries = index.documents.map(toPublicDocumentSummary);
  return {
    councilId,
    documents: summaries,
    totalChunks: summaries.reduce((s, d) => s + d.chunkCount, 0),
    totalEmbeddedChunks: summaries.reduce((s, d) => s + d.embeddedChunkCount, 0),
    totalPages: summaries.reduce((s, d) => s + d.pageCount, 0),
    totalTables: summaries.reduce((s, d) => s + d.tableCount, 0),
    recentQueries: index.recentQueries.slice(0, 15),
  };
}

export function getVaultDocumentDetail(councilId: string, docId: string): VaultDocumentDetail | null {
  const index = loadVaultIndex(councilId);
  const found = index.documents.find((d) => d.id === docId);
  return found ? toPublicDocumentDetail(found) : null;
}

export function deleteVaultDocument(councilId: string, docId: string): boolean {
  const index = loadVaultIndex(councilId);
  const before = index.documents.length;
  index.documents = index.documents.filter((d) => d.id !== docId);
  if (index.documents.length === before) return false;
  saveVaultIndex(index);
  return true;
}

/**
 * Generate dense semantic embeddings using gemini-embedding-2 in clean batches.
 * Gracefully returns null vectors if GEMINI_API_KEY is missing or an embedding batch fails.
 */
async function embedTextsWithGemini(texts: string[]): Promise<Array<number[] | undefined>> {
  if (texts.length === 0 || !isProviderConfigured('google_search')) {
    return texts.map(() => undefined);
  }

  const ai = getGeminiClient();
  const results: Array<number[] | undefined> = new Array(texts.length).fill(undefined);
  const concurrency = 6;

  for (let start = 0; start < texts.length; start += concurrency) {
    const slice = texts.slice(start, start + concurrency).map((t) => t.slice(0, 6000));
    let batchFailedAll = true;
    await Promise.all(
      slice.map(async (text, idx) => {
        try {
          const single = await ai.models.embedContent({
            model: EMBEDDING_MODEL,
            contents: text,
          });
          const vals = single.embeddings?.[0]?.values;
          if (Array.isArray(vals) && vals.length > 0) {
            results[start + idx] = vals;
            batchFailedAll = false;
          }
        } catch (err) {
          console.warn(
            '[vault-rag] Chunk embedding skipped:',
            err instanceof Error ? err.message : err,
          );
        }
      }),
    );
    if (batchFailedAll) {
      break;
    }
  }

  return results;
}

async function embedSingleQuery(query: string): Promise<number[] | undefined> {
  if (!query.trim() || !isProviderConfigured('google_search')) return undefined;
  try {
    const ai = getGeminiClient();
    const res = await ai.models.embedContent({
      model: EMBEDDING_MODEL,
      contents: query.slice(0, 4000),
    });
    const vals = res.embeddings?.[0]?.values;
    return Array.isArray(vals) && vals.length > 0 ? vals : undefined;
  } catch {
    return undefined;
  }
}

interface StructuredExtractionResult {
  title: string;
  executiveSummary: string;
  keyPoints: string[];
  entities: string[];
  tags: string[];
  metrics: VaultExtractedMetric[];
  tables: VaultExtractedTable[];
  pages: VaultOcrPage[];
  ocrEngine: string;
}

const MULTIMODAL_OCR_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING, description: 'Accurate, concise document title' },
    executiveSummary: {
      type: Type.STRING,
      description: 'Dense 2-4 sentence researcher abstract summarizing scope, methodology, and headline conclusions',
    },
    keyPoints: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: '4 to 8 concrete, evidence-backed findings with exact figures and dates',
    },
    entities: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Key organizations, standards, technologies, datasets, or geographies mentioned',
    },
    tags: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: '3 to 5 concise lowercase research tags',
    },
    metrics: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          label: { type: Type.STRING },
          value: { type: Type.STRING },
          unit: { type: Type.STRING },
          pageNumber: { type: Type.INTEGER },
          context: { type: Type.STRING },
        },
        required: ['label', 'value'],
      },
      description: 'Up to 12 headline quantitative metrics extracted verbatim from the document',
    },
    tables: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          pageNumber: { type: Type.INTEGER },
          headers: { type: Type.ARRAY, items: { type: Type.STRING } },
          rows: {
            type: Type.ARRAY,
            items: { type: Type.ARRAY, items: { type: Type.STRING } },
          },
        },
        required: ['title', 'pageNumber', 'headers', 'rows'],
      },
      description: 'Structured tables extracted accurately with headers and rows',
    },
    pages: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          pageNumber: { type: Type.INTEGER },
          heading: { type: Type.STRING },
          text: {
            type: Type.STRING,
            description: 'Verbatim OCR Markdown preserving headings, paragraphs, numbers, footnotes, and tables',
          },
          hasTables: { type: Type.BOOLEAN },
          hasFigures: { type: Type.BOOLEAN },
        },
        required: ['pageNumber', 'text'],
      },
      description: 'Complete page-by-page (or sheet/slide-by-slide) OCR text extraction',
    },
  },
  required: ['title', 'executiveSummary', 'keyPoints', 'entities', 'tags', 'metrics', 'tables', 'pages'],
};

async function analyzeBinaryDocumentWithGemini(
  buffer: Buffer,
  filename: string,
  canonicalMime: string,
  kind: VaultDocumentKind,
): Promise<StructuredExtractionResult> {
  if (!isProviderConfigured('google_search')) {
    throw new Error(
      `GEMINI_API_KEY is required on the server to perform multimodal OCR on ${kind.toUpperCase()} files ("${filename}").`,
    );
  }

  const ai = getGeminiClient();
  const promptText = [
    `You are a precision scientific OCR and document-intelligence parser for deep researchers.`,
    `Analyze the attached ${kind.toUpperCase()} document ("${filename}") thoroughly and return strictly valid JSON matching the schema.`,
    `OCR & Extraction Rules:`,
    `1. Perform faithful, complete page-by-page (or sheet/slide-by-slide) text transcription in clean Markdown. Preserve all section headings, numbers, currencies, units, footnotes, equations, and figure captions verbatim.`,
    `2. Extract every quantitative table into the structured "tables" array with accurate column headers and row cells.`,
    `3. Extract up to 12 headline quantitative figures into "metrics" with exact values, units, and page numbers.`,
    `4. Never invent, extrapolate, or alter numbers not present in the document. If a scanned section is illegible, mark it as "[illegible]".`,
    `5. For images or scanned charts/diagrams, transcribe all visible text, axis labels, legends, data points, and structural relationships.`,
  ].join('\n');

  let uploadedFileName: string | null = null;
  try {
    let mediaPart:
      | { inlineData: { data: string; mimeType: string } }
      | { fileData: { fileUri: string; mimeType: string } };

    if (buffer.byteLength <= INLINE_DATA_MAX_BYTES) {
      mediaPart = {
        inlineData: {
          data: buffer.toString('base64'),
          mimeType: canonicalMime,
        },
      };
    } else {
      const blob = new Blob([new Uint8Array(buffer)], { type: canonicalMime });
      const uploaded = await ai.files.upload({
        file: blob,
        config: { mimeType: canonicalMime, displayName: filename },
      });
      if (!uploaded.uri) {
        throw new Error('Gemini Files API did not return a file URI.');
      }
      uploadedFileName = uploaded.name ?? null;
      mediaPart = {
        fileData: {
          fileUri: uploaded.uri,
          mimeType: uploaded.mimeType || canonicalMime,
        },
      };
    }

    const { response, modelUsed } = await generateContentWithFallback(ai, {
      contents: [
        {
          role: 'user',
          parts: [mediaPart, { text: promptText }],
        },
      ],
      config: {
        responseMimeType: 'application/json',
        responseSchema: MULTIMODAL_OCR_SCHEMA,
      },
    });

    const rawJson = response.text?.trim();
    if (!rawJson) {
      throw new Error('Gemini OCR returned an empty response.');
    }
    const parsed = JSON.parse(rawJson) as {
      title?: string;
      executiveSummary?: string;
      keyPoints?: string[];
      entities?: string[];
      tags?: string[];
      metrics?: VaultExtractedMetric[];
      tables?: Array<{ title: string; pageNumber: number; headers: string[]; rows: string[][] }>;
      pages?: Array<{ pageNumber: number; heading?: string; text: string; hasTables?: boolean; hasFigures?: boolean }>;
    };

    const pages: VaultOcrPage[] = (parsed.pages ?? [])
      .filter((p) => typeof p.text === 'string' && p.text.trim().length > 0)
      .map((p, idx) => ({
        pageNumber: Number.isFinite(p.pageNumber) && p.pageNumber > 0 ? Math.floor(p.pageNumber) : idx + 1,
        heading: p.heading?.trim() || `Page ${idx + 1}`,
        text: p.text.trim(),
        wordCount: countWords(p.text),
        hasTables: Boolean(p.hasTables),
        hasFigures: Boolean(p.hasFigures),
      }));

    if (pages.length === 0) {
      throw new Error('OCR completed but no readable text or visual content could be extracted.');
    }

    const tables: VaultExtractedTable[] = (parsed.tables ?? [])
      .filter((t) => Array.isArray(t.headers) && t.headers.length > 0 && Array.isArray(t.rows))
      .map((t, idx) => ({
        id: `tbl-${idx + 1}`,
        title: (t.title || `Table ${idx + 1}`).trim(),
        pageNumber: Number.isFinite(t.pageNumber) && t.pageNumber > 0 ? Math.floor(t.pageNumber) : 1,
        headers: t.headers.map((h) => String(h ?? '')),
        rows: t.rows.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? '')) : [])),
      }));

    const metrics: VaultExtractedMetric[] = (parsed.metrics ?? [])
      .filter((m) => m && m.label && m.value)
      .slice(0, 12)
      .map((m) => ({
        label: String(m.label).trim(),
        value: String(m.value).trim(),
        unit: m.unit ? String(m.unit).trim() : undefined,
        pageNumber: Number.isFinite(m.pageNumber) ? Number(m.pageNumber) : undefined,
        context: m.context ? String(m.context).trim() : undefined,
      }));

    return {
      title: parsed.title?.trim() || deriveDocumentTitleFromFilename(filename),
      executiveSummary:
        parsed.executiveSummary?.trim() ||
        pages[0].text.replace(/\s+/g, ' ').slice(0, 320),
      keyPoints: (parsed.keyPoints ?? []).map((k) => String(k).trim()).filter(Boolean).slice(0, 8),
      entities: (parsed.entities ?? []).map((e) => String(e).trim()).filter(Boolean).slice(0, 14),
      tags: (parsed.tags ?? []).map((t) => String(t).trim().toLowerCase()).filter(Boolean).slice(0, 6),
      metrics,
      tables,
      pages,
      ocrEngine: modelUsed,
    };
  } finally {
    if (uploadedFileName) {
      try {
        await ai.files.delete({ name: uploadedFileName });
      } catch {
        // Ignore cleanup failure
      }
    }
  }
}

async function enrichPlainTextWithGemini(
  rawText: string,
  fallbackTitle: string,
  kind: VaultDocumentKind,
): Promise<{
  title: string;
  executiveSummary: string;
  keyPoints: string[];
  entities: string[];
  tags: string[];
  metrics: VaultExtractedMetric[];
  engine: string;
}> {
  const excerpt = rawText.slice(0, 32_000);
  if (!isProviderConfigured('google_search') || excerpt.trim().length < 30) {
    const cleanText = rawText.replace(/\s+/g, ' ').trim();
    const sentences = cleanText
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 20);
    return {
      title: fallbackTitle,
      executiveSummary: sentences.slice(0, 2).join(' ') || cleanText.slice(0, 280),
      keyPoints: sentences.slice(0, 4),
      entities: [],
      tags: [kind, 'uploaded-data'],
      metrics: [],
      engine: 'structured-text-parser',
    };
  }

  try {
    const ai = getGeminiClient();
    const { response, modelUsed } = await generateContentWithFallback(ai, {
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: [
                `Analyze this ${kind.toUpperCase()} research document ("${fallbackTitle}") and extract structured intelligence for deep researchers.`,
                `Return strictly valid JSON with title, executiveSummary, keyPoints (4-7 concrete points), entities, tags, and up to 10 quantitative metrics with exact values and units.`,
                `\n--- DOCUMENT EXCERPT ---\n${excerpt}`,
              ].join('\n'),
            },
          ],
        },
      ],
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            executiveSummary: { type: Type.STRING },
            keyPoints: { type: Type.ARRAY, items: { type: Type.STRING } },
            entities: { type: Type.ARRAY, items: { type: Type.STRING } },
            tags: { type: Type.ARRAY, items: { type: Type.STRING } },
            metrics: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  label: { type: Type.STRING },
                  value: { type: Type.STRING },
                  unit: { type: Type.STRING },
                  pageNumber: { type: Type.INTEGER },
                  context: { type: Type.STRING },
                },
                required: ['label', 'value'],
              },
            },
          },
          required: ['title', 'executiveSummary', 'keyPoints', 'entities', 'tags', 'metrics'],
        },
      },
    });

    const parsed = JSON.parse(response.text?.trim() || '{}') as {
      title?: string;
      executiveSummary?: string;
      keyPoints?: string[];
      entities?: string[];
      tags?: string[];
      metrics?: VaultExtractedMetric[];
    };

    return {
      title: parsed.title?.trim() || fallbackTitle,
      executiveSummary: parsed.executiveSummary?.trim() || rawText.slice(0, 280),
      keyPoints: (parsed.keyPoints ?? []).map((k) => String(k).trim()).filter(Boolean).slice(0, 7),
      entities: (parsed.entities ?? []).map((e) => String(e).trim()).filter(Boolean).slice(0, 12),
      tags: (parsed.tags ?? []).map((t) => String(t).trim().toLowerCase()).filter(Boolean).slice(0, 6),
      metrics: (parsed.metrics ?? []).filter((m) => m?.label && m?.value).slice(0, 10),
      engine: modelUsed,
    };
  } catch {
    const cleanText = rawText.replace(/\s+/g, ' ').trim();
    const sentences = cleanText
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 20);
    return {
      title: fallbackTitle,
      executiveSummary: sentences.slice(0, 2).join(' ') || cleanText.slice(0, 280),
      keyPoints: sentences.slice(0, 4),
      entities: [],
      tags: [kind, 'uploaded-data'],
      metrics: [],
      engine: 'structured-text-parser',
    };
  }
}

export interface IngestUploadedFileInput {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

export async function ingestUploadedDocument(
  councilId: string,
  file: IngestUploadedFileInput,
): Promise<VaultDocumentDetail> {
  const validated = validateUploadedDocumentMeta(file.originalname, file.mimetype, file.size);
  if (!validated.ok) {
    throw new Error(validated.error);
  }

  const docId = `doc-${crypto.randomBytes(5).toString('hex')}`;
  const fallbackTitle = deriveDocumentTitleFromFilename(validated.safeFilename);

  let extraction: StructuredExtractionResult;
  if (validated.needsMultimodalOcr) {
    extraction = await analyzeBinaryDocumentWithGemini(
      file.buffer,
      validated.safeFilename,
      validated.canonicalMime,
      validated.kind,
    );
  } else {
    const textContent = file.buffer.toString('utf8');
    const parsed = parsePlainDocumentIntoPages(textContent, validated.kind, fallbackTitle);
    const enriched = await enrichPlainTextWithGemini(textContent, fallbackTitle, validated.kind);
    extraction = {
      title: enriched.title,
      executiveSummary: enriched.executiveSummary,
      keyPoints: enriched.keyPoints,
      entities: enriched.entities,
      tags: enriched.tags,
      metrics: enriched.metrics,
      tables: parsed.tables,
      pages: parsed.pages,
      ocrEngine: enriched.engine,
    };
  }

  // Structure-aware semantic chunking
  const chunks = chunkDocumentStructured(docId, extraction.title, extraction.pages, extraction.tables);

  // Dense semantic vector embeddings via gemini-embedding-2
  const vectors = await embedTextsWithGemini(
    chunks.map((c) => `${c.docTitle} | ${c.sectionHeading}\n${c.text}`),
  );
  let embeddedCount = 0;
  chunks.forEach((chunk, idx) => {
    const vec = vectors[idx];
    if (vec && vec.length > 0) {
      chunk.embedding = vec;
      chunk.embeddingModel = EMBEDDING_MODEL;
      embeddedCount += 1;
    }
  });

  const stored: VaultDocumentStored = {
    id: docId,
    councilId,
    filename: validated.safeFilename,
    title: extraction.title,
    kind: validated.kind,
    mimeType: validated.canonicalMime,
    sizeBytes: file.size,
    uploadedAt: new Date().toISOString(),
    status: 'ready',
    ocrEngine: extraction.ocrEngine,
    embeddingModel: embeddedCount > 0 ? EMBEDDING_MODEL : 'bm25-lexical',
    pageCount: extraction.pages.length,
    wordCount: extraction.pages.reduce((s, p) => s + p.wordCount, 0),
    chunkCount: chunks.length,
    embeddedChunkCount: embeddedCount,
    tableCount: extraction.tables.length,
    metricCount: extraction.metrics.length,
    executiveSummary: extraction.executiveSummary,
    keyPoints: extraction.keyPoints,
    entities: extraction.entities,
    tags: extraction.tags,
    pages: extraction.pages,
    tables: extraction.tables,
    metrics: extraction.metrics,
    chunks,
  };

  const index = loadVaultIndex(councilId);
  index.documents.unshift(stored);
  saveVaultIndex(index);

  return toPublicDocumentDetail(stored);
}

export async function ingestPastedDocument(
  councilId: string,
  params: { title: string; content: string; format?: 'markdown' | 'csv' | 'json' | 'text' },
): Promise<VaultDocumentDetail> {
  const format = params.format ?? 'markdown';
  const extMap = { markdown: '.md', csv: '.csv', json: '.json', text: '.txt' } as const;
  const mimeMap = {
    markdown: 'text/markdown',
    csv: 'text/csv',
    json: 'application/json',
    text: 'text/plain',
  } as const;

  const cleanTitle = params.title.trim() || 'Pasted Research Note';
  const safeBase = sanitizeDisplayFilename(cleanTitle.replace(/\s+/g, '_'));
  const filename = safeBase.endsWith(extMap[format]) ? safeBase : `${safeBase}${extMap[format]}`;
  const buffer = Buffer.from(params.content, 'utf8');

  return ingestUploadedDocument(councilId, {
    originalname: filename,
    mimetype: mimeMap[format],
    size: buffer.byteLength,
    buffer,
  });
}

/**
 * Ensures any unembedded chunks in the scoped documents get embedded lazily when Gemini is available
 * (e.g., seeded primary documents on first semantic search).
 */
async function ensureEmbeddingsUpToDate(
  index: PersistedVaultIndex,
  scopedDocIds?: string[],
): Promise<void> {
  if (!isProviderConfigured('google_search')) return;
  const scopeSet = scopedDocIds && scopedDocIds.length > 0 ? new Set(scopedDocIds) : null;

  const missing: Array<{ doc: VaultDocumentStored; chunkIdx: number; text: string }> = [];
  for (const doc of index.documents) {
    if (doc.status !== 'ready') continue;
    if (scopeSet && !scopeSet.has(doc.id)) continue;
    doc.chunks.forEach((chunk, idx) => {
      if (!chunk.embedding || chunk.embedding.length === 0) {
        missing.push({
          doc,
          chunkIdx: idx,
          text: `${chunk.docTitle} | ${chunk.sectionHeading}\n${chunk.text}`,
        });
      }
    });
  }

  if (missing.length === 0) return;

  // Embed up to 36 missing chunks per request to stay snappy
  const batch = missing.slice(0, 36);
  const vectors = await embedTextsWithGemini(batch.map((m) => m.text));
  let updatedAny = false;

  batch.forEach((item, i) => {
    const vec = vectors[i];
    if (vec && vec.length > 0) {
      item.doc.chunks[item.chunkIdx].embedding = vec;
      item.doc.chunks[item.chunkIdx].embeddingModel = EMBEDDING_MODEL;
      updatedAny = true;
    }
  });

  if (updatedAny) {
    for (const doc of index.documents) {
      const embedded = doc.chunks.filter((c) => Array.isArray(c.embedding) && c.embedding.length > 0).length;
      doc.embeddedChunkCount = embedded;
      if (embedded > 0) doc.embeddingModel = EMBEDDING_MODEL;
    }
    saveVaultIndex(index);
  }
}

export async function searchVaultChunks(
  councilId: string,
  params: { query: string; topK?: number; scopedDocIds?: string[] },
): Promise<{
  query: string;
  usedVectorSearch: boolean;
  totalIndexedChunks: number;
  hits: VaultSearchHit[];
}> {
  const query = params.query.trim();
  const index = loadVaultIndex(councilId);
  if (!query || index.documents.length === 0) {
    return {
      query,
      usedVectorSearch: false,
      totalIndexedChunks: index.documents.reduce((s, d) => s + d.chunkCount, 0),
      hits: [],
    };
  }

  await ensureEmbeddingsUpToDate(index, params.scopedDocIds);
  const queryEmbedding = await embedSingleQuery(query);
  const hits = hybridRetrieveChunks(query, index.documents, queryEmbedding, {
    topK: params.topK ?? 8,
    scopedDocIds: params.scopedDocIds,
  });

  return {
    query,
    usedVectorSearch: Boolean(queryEmbedding && hits.some((h) => h.vectorScore > 0)),
    totalIndexedChunks: index.documents.reduce((s, d) => s + d.chunkCount, 0),
    hits,
  };
}

export async function askVaultQuestion(
  councilId: string,
  params: { question: string; scopedDocIds?: string[]; topK?: number },
): Promise<VaultAskMessage> {
  const startedAt = Date.now();
  const question = params.question.trim();
  if (!question) {
    throw new Error('Please enter a research question to ask the Knowledge Vault.');
  }
  if (!isProviderConfigured('google_search')) {
    throw new Error('GEMINI_API_KEY is not configured on the server. Add it in Settings > Secrets to run grounded RAG synthesis.');
  }

  const index = loadVaultIndex(councilId);
  if (index.documents.length === 0) {
    throw new Error('The Knowledge Vault has no documents yet. Upload a PDF, DOCX, XLSX, PPTX, image, or dataset first.');
  }

  await ensureEmbeddingsUpToDate(index, params.scopedDocIds);
  const queryEmbedding = await embedSingleQuery(question);
  const hits = hybridRetrieveChunks(question, index.documents, queryEmbedding, {
    topK: params.topK ?? 10,
    scopedDocIds: params.scopedDocIds,
  });

  if (hits.length === 0) {
    throw new Error('No matching passages were found in the selected documents for that question.');
  }

  const hitByKey = new Map<string, VaultSearchHit>();
  const contextBlocks = hits.map((hit, i) => {
    const key = `C${i + 1}`;
    hitByKey.set(key, hit);
    return [
      `[${key}] Document: "${hit.docTitle}" (${hit.filename}) · Page ${hit.pageNumber} · Section: ${hit.sectionHeading} · Relevance: ${(hit.hybridScore * 100).toFixed(0)}%`,
      hit.text,
    ].join('\n');
  });

  const ai = getGeminiClient();
  let parsed: {
    answer?: string;
    groundingSummary?: string;
    usedCitations?: Array<{ citationKey: string; quote: string }>;
  } = {};
  let modelUsed: string = OCR_MODEL;

  try {
    const result = await generateContentWithFallback(ai, {
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: [
                `You are a deep-research RAG synthesis analyst. Answer the researcher's question strictly using the retrieved document passages below.`,
                `Rules:`,
                `- Cite EVERY factual claim, metric, date, or comparison inline using its exact bracketed key like [C1], [C2], or [C1][C3].`,
                `- Never invent statistics or facts not present in the retrieved passages. If part of the question is not answered by the uploaded documents, state that explicitly.`,
                `- Use concise, structured Markdown (short paragraphs, bold lead-ins, or a compact Markdown table when comparing figures).`,
                `- Return strictly valid JSON matching the schema.`,
                `\nRESEARCHER QUESTION:\n${question}`,
                `\nRETRIEVED KNOWLEDGE VAULT PASSAGES:\n${contextBlocks.join('\n\n---\n\n')}`,
              ].join('\n'),
            },
          ],
        },
      ],
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            answer: {
              type: Type.STRING,
              description: 'Grounded Markdown answer citing passages inline with [C1], [C2], etc.',
            },
            groundingSummary: {
              type: Type.STRING,
              description: 'One concise sentence summarizing evidence coverage and any remaining gaps',
            },
            usedCitations: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  citationKey: { type: Type.STRING, description: 'Exact key such as C1, C2' },
                  quote: { type: Type.STRING, description: 'Short verbatim supporting quote from that passage' },
                },
                required: ['citationKey', 'quote'],
              },
            },
          },
          required: ['answer', 'groundingSummary', 'usedCitations'],
        },
      },
    });
    modelUsed = result.modelUsed;
    parsed = JSON.parse(result.response.text?.trim() || '{}') as typeof parsed;
  } catch (err) {
    if (!isQuotaOrTransientError(err)) {
      throw err;
    }
    // Extractive grounded synthesis fallback when remote LLM quota is temporarily exhausted
    modelUsed = 'hybrid-rag-extractive';
    const topCited = hits.slice(0, 4);
    const lines = topCited.map((h, i) => {
      const key = `C${i + 1}`;
      return `- **${h.docTitle} (p.${h.pageNumber} · ${h.sectionHeading}):** ${h.snippet} [${key}]`;
    });
    parsed = {
      answer: `**Direct Evidence Synthesis (Extractive RAG Mode):**\n\n${lines.join('\n\n')}`,
      groundingSummary: `Synthesized directly from ${topCited.length} top-ranked hybrid vector + BM25 passages while remote Gemini synthesis quota resets.`,
      usedCitations: topCited.map((h, i) => ({
        citationKey: `C${i + 1}`,
        quote: h.snippet,
      })),
    };
  }

  const answerText = parsed.answer?.trim();
  if (!answerText) {
    throw new Error('Gemini returned an empty synthesis response.');
  }

  const citations: VaultCitation[] = [];
  const seenKeys = new Set<string>();
  for (const item of parsed.usedCitations ?? []) {
    const normKey = String(item.citationKey || '').replace(/^\[|\]$/g, '').trim().toUpperCase();
    if (!normKey || seenKeys.has(normKey)) continue;
    const hit = hitByKey.get(normKey);
    if (!hit) continue;
    seenKeys.add(normKey);
    citations.push({
      citationKey: normKey,
      docId: hit.docId,
      docTitle: hit.docTitle,
      chunkId: hit.chunkId,
      pageNumber: hit.pageNumber,
      sectionHeading: hit.sectionHeading,
      quote: String(item.quote || hit.snippet).trim().slice(0, 320),
      hybridScore: hit.hybridScore,
    });
  }

  // Fallback: detect any inline [C#] keys mentioned in answer that weren't in usedCitations
  const inlineKeys = answerText.match(/\[C\d+\]/g) ?? [];
  for (const raw of inlineKeys) {
    const key = raw.slice(1, -1).toUpperCase();
    if (seenKeys.has(key)) continue;
    const hit = hitByKey.get(key);
    if (!hit) continue;
    seenKeys.add(key);
    citations.push({
      citationKey: key,
      docId: hit.docId,
      docTitle: hit.docTitle,
      chunkId: hit.chunkId,
      pageNumber: hit.pageNumber,
      sectionHeading: hit.sectionHeading,
      quote: hit.snippet,
      hybridScore: hit.hybridScore,
    });
  }

  const message: VaultAskMessage = {
    id: `vq-${crypto.randomBytes(4).toString('hex')}`,
    question,
    answer: answerText,
    citations,
    retrievedHits: hits.slice(0, 6),
    model: modelUsed,
    scopedDocIds: params.scopedDocIds ?? [],
    latencyMs: Date.now() - startedAt,
    createdAt: new Date().toISOString(),
    groundingSummary:
      parsed.groundingSummary?.trim() ||
      `Grounded in ${citations.length} cited passage${citations.length === 1 ? '' : 's'} across ${new Set(citations.map((c) => c.docId)).size} document(s).`,
  };

  index.recentQueries.unshift(message);
  index.recentQueries = index.recentQueries.slice(0, 20);
  saveVaultIndex(index);

  return message;
}

/**
 * Queries the council's Knowledge Vault during Deep Research runs so uploaded
 * PDFs/XLSX/DOCX/reports become first-class EvidenceRecord entries ([ev-N])
 * cited by Council Scouts and Lead Authors alongside live web sources.
 */
export async function retrieveVaultEvidenceForCouncil(
  councilId: string,
  queries: string[],
  startingOrdinal: number,
  maxPassages = 6,
): Promise<EvidenceRecord[]> {
  try {
    const index = loadVaultIndex(councilId);
    if (index.documents.length === 0) return [];

    await ensureEmbeddingsUpToDate(index);
    const combinedQuery = queries.filter(Boolean).join(' · ').slice(0, 1000);
    if (!combinedQuery) return [];

    const queryEmbedding = await embedSingleQuery(combinedQuery);
    const hits = hybridRetrieveChunks(combinedQuery, index.documents, queryEmbedding, {
      topK: maxPassages,
      minScore: 0.22,
    });
    if (hits.length === 0) return [];

    return formatVaultEvidenceForCouncil(
      hits,
      combinedQuery,
      startingOrdinal,
      new Date().toISOString(),
    );
  } catch (err) {
    console.warn('[vault-rag] Council retrieval skipped:', err instanceof Error ? err.message : err);
    return [];
  }
}

export function getVaultDocumentCount(councilId: string): number {
  try {
    return loadVaultIndex(councilId).documents.length;
  } catch {
    return 0;
  }
}
