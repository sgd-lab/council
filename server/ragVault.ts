import crypto from 'node:crypto';
import { Type } from './genaiTypes';
import type { EvidenceRecord, LibraryDocumentKind, PdfBbox } from '../src/council/types';
import {
  deriveDocumentTitleFromFilename,
  formatVaultEvidenceForCouncil,
  sanitizeDisplayFilename,
  validateUploadedDocumentMeta,
  type VaultAskMessage,
  type VaultCitation,
  type VaultDocumentDetail,
  type VaultWorkspaceState,
} from '../src/council/ragCore';
import { getGeminiClient, isProviderConfigured } from './researchMesh';
import { embedTexts, extractGeminiUsage, isLlmProviderConfigured } from './llmProviderClient';
import { executeManagedGeminiCall, parseJsonObjectSafely } from './engine/modelGateway';
import { activeTelemetryStorage } from './engine/engineUtils';
import { isAirGapEnabled } from './airGapGuard';
import { applyPreEgressPiiGuard, PiiBlockedError } from './engine/piiScanner';
import { recordSessionLlmUsage } from './costLedger';
import { TwoTierCache } from './engine/unifiedCache';
import {
  DEFAULT_MMR_LAMBDA,
  DEFAULT_RRF_K,
  fuseReciprocalRank,
  packContextWithBudget,
  rerankWithMmr,
  type ContextCandidateChunk,
  type ContextPackingTelemetry,
} from './engine/contextPacker';
import { parseDocumentBuffer, type ScannedPageOcrResult } from './documentParser';
import {
  computeSha256,
  findChunksMissingEmbeddings,
  findLibraryDocumentBySha256,
  getLibraryDocumentDetail,
  hybridSearchLibrary,
  listLibraryDocuments,
  listVaultQueryMessages,
  migrateLegacyCouncilVaultIfNeeded,
  saveChunkEmbeddings,
  saveVaultQueryMessage,
  setDocumentCouncilLink,
  storeRawLibraryFile,
  toVaultDocumentDetail,
  toVaultDocumentSummary,
  unlinkOrDeleteCouncilDocument,
  upsertLibraryDocument,
  type LibraryDocumentDetailFull,
  type LibrarySearchHit,
} from './libraryDb';

const OCR_MODEL = 'gemini-4-hydrogen';
const OCR_MODEL_CHAIN = [OCR_MODEL, 'gemini-3.1-flash-lite', 'gemini-2.5-flash'] as const;

function isQuotaOrTransientError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return (
    /429|RESOURCE_EXHAUSTED|quota|rate[- ]?limit|503|UNAVAILABLE|overloaded|NOT_FOUND|404/i.test(msg)
  );
}

async function generateContentWithFallback(
  ai: ReturnType<typeof getGeminiClient>,
  params: Omit<Parameters<ReturnType<typeof getGeminiClient>['models']['generateContent']>[0], 'model'>,
  meta?: { councilId?: string; stage?: string; agentName?: string; promptChars?: number },
): Promise<{
  response: Awaited<ReturnType<ReturnType<typeof getGeminiClient>['models']['generateContent']>>;
  modelUsed: string;
}> {
  let lastError: unknown = null;
  for (const model of OCR_MODEL_CHAIN) {
    try {
      const response = await executeManagedGeminiCall({
        model,
        agentName: meta?.agentName ?? 'vault-rag',
        stage: meta?.stage ?? 'vault_rag',
        promptChars: meta?.promptChars ?? 0,
        skipBudgetCheck: true,
        timeoutMs: 60_000,
        maxRetries: 1,
        label: `Vault RAG ${model}`,
        run: (attemptSignal) =>
          ai.models.generateContent({
            ...params,
            model,
            config: {
              ...(params.config ?? {}),
              abortSignal: attemptSignal,
            },
          }),
      });
      const activeTelemetry = activeTelemetryStorage.getStore();
      if (meta?.councilId && activeTelemetry?.session.id !== meta.councilId) {
        try {
          recordSessionLlmUsage({
            councilId: meta.councilId,
            provider: 'gemini',
            model,
            agentName: meta.agentName ?? 'vault-rag',
            stage: meta.stage ?? 'vault_rag',
            usage: extractGeminiUsage(response),
            promptChars: meta.promptChars ?? 0,
            completionChars: (response.text ?? '').length,
          });
        } catch {
          // Do not block vault RAG/OCR completion if telemetry write fails.
        }
      }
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

const vaultLocks = new Map<string, Promise<unknown>>();

export async function withVaultLock<T>(
  councilId: string,
  fn: () => Promise<T> | T,
): Promise<T> {
  const prev = vaultLocks.get(councilId) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => gate);
  vaultLocks.set(councilId, tail);

  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (vaultLocks.get(councilId) === tail) {
      vaultLocks.delete(councilId);
    }
  }
}

export interface CachedEmbeddingEntry {
  vector: number[];
  model: string;
  dimensions: number;
  cachedAt: string;
}

export const EMBEDDING_CACHE_TTL_MS = 30 * 24 * 60 * 60_000;

export const embeddingTwoTierCache = new TwoTierCache<CachedEmbeddingEntry>({
  namespace: 'embeddings',
  maxEntries: 5_000,
  maxBytes: 48 * 1024 * 1024,
  defaultTtlMs: EMBEDDING_CACHE_TTL_MS,
  persistToDisk: true,
  flushDebounceMs: 3_000,
  registerGlobally: true,
});

export function normalizeEmbeddingText(text: string): string {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 6000);
}

export function computeEmbeddingCacheKey(embeddingModel: string, text: string): string {
  const normalizedModel = String(embeddingModel || 'default:embedding').trim().toLowerCase();
  const normalizedText = normalizeEmbeddingText(text);
  return crypto
    .createHash('sha256')
    .update(`${normalizedModel}|${normalizedText}`, 'utf8')
    .digest('hex');
}

function resolveConfiguredEmbeddingModelHints(explicitModel?: string): string[] {
  if (explicitModel && explicitModel.trim()) return [explicitModel.trim()];
  const hints: string[] = [];
  if (isLlmProviderConfigured('openai')) hints.push('openai:text-embedding-3-small');
  if (isLlmProviderConfigured('gemini')) hints.push('gemini:gemini-embedding-001');
  if (isLlmProviderConfigured('openrouter')) hints.push('openrouter:openai/text-embedding-3-small');
  if (isLlmProviderConfigured('ollama')) {
    hints.push(`ollama:${process.env.OLLAMA_EMBED_MODEL?.trim() || 'nomic-embed-text'}`);
  }
  if (isLlmProviderConfigured('lmstudio')) {
    hints.push(`lmstudio:${process.env.LOCAL_EMBED_MODEL?.trim() || 'text-embedding-nomic-embed-text-v1.5'}`);
  }
  if (isLlmProviderConfigured('custom')) {
    hints.push(`custom:${process.env.LOCAL_EMBED_MODEL?.trim() || 'text-embedding-nomic-embed-text-v1.5'}`);
  }
  return hints.length > 0 ? hints : ['default:embedding'];
}

export async function embedTextsWithCache(
  texts: string[],
  options?: {
    model?: string;
    cache?: TwoTierCache<CachedEmbeddingEntry>;
    bypassCache?: boolean;
    signal?: AbortSignal;
    embedFn?: (
      missingTexts: string[],
    ) => Promise<{ vectors: number[][]; model: string }>;
  },
): Promise<{
  vectors: Array<number[] | undefined>;
  model: string | undefined;
  cacheHits: number;
  cacheMisses: number;
}> {
  if (texts.length === 0) {
    return { vectors: [], model: undefined, cacheHits: 0, cacheMisses: 0 };
  }

  const cache = options?.cache ?? embeddingTwoTierCache;
  const candidateHints = resolveConfiguredEmbeddingModelHints(options?.model);
  const modelHint = candidateHints[0];
  const vectors: Array<number[] | undefined> = new Array(texts.length).fill(undefined);
  let resolvedModel: string | undefined;
  let cacheHits = 0;

  // Deduplicate missing texts by content-addressed key within this batch
  const hitModels: Array<string | undefined> = new Array(texts.length).fill(undefined);
  const normalizedTexts: Array<string | undefined> = new Array(texts.length).fill(undefined);
  const missingOrder: Array<{ key: string; normalizedText: string; indices: number[] }> = [];
  const missingByKey = new Map<string, { key: string; normalizedText: string; indices: number[] }>();

  for (let i = 0; i < texts.length; i += 1) {
    const normalizedText = normalizeEmbeddingText(texts[i]);
    if (!normalizedText) continue;
    normalizedTexts[i] = normalizedText;
    const key = computeEmbeddingCacheKey(modelHint, normalizedText);
    if (!options?.bypassCache) {
      let cached: CachedEmbeddingEntry | undefined;
      const probeHints = resolvedModel ? [resolvedModel] : candidateHints;
      for (const hint of probeHints) {
        const probeKey = hint === modelHint ? key : computeEmbeddingCacheKey(hint, normalizedText);
        const hit = cache.get(probeKey);
        if (hit && Array.isArray(hit.vector) && hit.vector.length > 0) {
          cached = hit;
          break;
        }
      }
      if (cached) {
        vectors[i] = cached.vector;
        hitModels[i] = cached.model;
        resolvedModel = resolvedModel ?? cached.model;
        cacheHits += 1;
        continue;
      }
    }
    const existingMissing = missingByKey.get(key);
    if (existingMissing) {
      existingMissing.indices.push(i);
    } else {
      const bucket = { key, normalizedText, indices: [i] };
      missingByKey.set(key, bucket);
      missingOrder.push(bucket);
    }
  }

  if (missingOrder.length === 0) {
    return {
      vectors,
      model: resolvedModel ?? modelHint,
      cacheHits,
      cacheMisses: 0,
    };
  }

  const missingInputs = missingOrder.map((m) => m.normalizedText);
  const embedImpl =
    options?.embedFn ??
    (async (batch: string[]) => {
      const res = await embedTexts(batch, { signal: options?.signal });
      return {
        vectors: res.vectors,
        model: `${res.provider}:${res.model}`,
      };
    });

  const computed = await embedImpl(missingInputs);
  const actualModel = computed.model || modelHint;
  resolvedModel = actualModel;
  const nowIso = new Date().toISOString();

  for (let idx = 0; idx < missingOrder.length; idx += 1) {
    const bucket = missingOrder[idx];
    const vec = computed.vectors[idx];
    if (!Array.isArray(vec) || vec.length === 0) continue;
    for (const targetIndex of bucket.indices) {
      vectors[targetIndex] = vec;
    }
    const entry: CachedEmbeddingEntry = {
      vector: vec,
      model: actualModel,
      dimensions: vec.length,
      cachedAt: nowIso,
    };
    if (!options?.bypassCache) {
      const actualKey = computeEmbeddingCacheKey(actualModel, bucket.normalizedText);
      cache.set(actualKey, entry);
    }
  }

  const mismatchedOrder: Array<{ normalizedText: string; indices: number[] }> = [];
  const mismatchedByText = new Map<string, { normalizedText: string; indices: number[] }>();
  for (let i = 0; i < texts.length; i += 1) {
    if (hitModels[i] && hitModels[i] !== actualModel) {
      const norm = normalizedTexts[i];
      vectors[i] = undefined;
      cacheHits = Math.max(0, cacheHits - 1);
      if (!norm) continue;
      if (!options?.bypassCache) {
        const actualHit = cache.get(computeEmbeddingCacheKey(actualModel, norm));
        if (actualHit && Array.isArray(actualHit.vector) && actualHit.vector.length > 0) {
          vectors[i] = actualHit.vector;
          hitModels[i] = actualModel;
          cacheHits += 1;
          continue;
        }
      }
      const existing = mismatchedByText.get(norm);
      if (existing) {
        existing.indices.push(i);
      } else {
        const bucket = { normalizedText: norm, indices: [i] };
        mismatchedByText.set(norm, bucket);
        mismatchedOrder.push(bucket);
      }
    }
  }

  let recomputedMisses = 0;
  if (mismatchedOrder.length > 0) {
    const recomputed = await embedImpl(mismatchedOrder.map((m) => m.normalizedText));
    const recomputedModel = recomputed.model || actualModel;
    if (recomputedModel === actualModel) {
      recomputedMisses = mismatchedOrder.length;
      for (let idx = 0; idx < mismatchedOrder.length; idx += 1) {
        const bucket = mismatchedOrder[idx];
        const vec = recomputed.vectors[idx];
        if (!Array.isArray(vec) || vec.length === 0) continue;
        for (const targetIndex of bucket.indices) {
          vectors[targetIndex] = vec;
        }
        if (!options?.bypassCache) {
          cache.set(computeEmbeddingCacheKey(actualModel, bucket.normalizedText), {
            vector: vec,
            model: actualModel,
            dimensions: vec.length,
            cachedAt: nowIso,
          });
        }
      }
    } else {
      console.warn(
        `[ragVault] Embedding model switched during mismatch recompute (${actualModel} -> ${recomputedModel}); skipping mixed-space vectors for ${mismatchedOrder.length} item(s).`,
      );
      if (!options?.bypassCache && recomputedModel) {
        for (let idx = 0; idx < mismatchedOrder.length; idx += 1) {
          const bucket = mismatchedOrder[idx];
          const vec = recomputed.vectors[idx];
          if (!Array.isArray(vec) || vec.length === 0) continue;
          cache.set(computeEmbeddingCacheKey(recomputedModel, bucket.normalizedText), {
            vector: vec,
            model: recomputedModel,
            dimensions: vec.length,
            cachedAt: nowIso,
          });
        }
      }
    }
  }

  return {
    vectors,
    model: resolvedModel,
    cacheHits,
    cacheMisses: missingOrder.length + recomputedMisses,
  };
}

async function embedTextsUniversalSafe(
  texts: string[],
): Promise<{ vectors: Array<number[] | undefined>; model: string | undefined }> {
  if (texts.length === 0) return { vectors: [], model: undefined };
  try {
    const res = await embedTextsWithCache(texts);
    if (res.vectors.some((v) => Array.isArray(v) && v.length > 0)) {
      return {
        vectors: res.vectors,
        model: res.model,
      };
    }
  } catch {
    // Graceful offline / no-embedding-provider fallback to FTS5 BM25
  }
  return { vectors: texts.map(() => undefined), model: undefined };
}

async function embedSingleQuerySafe(query: string): Promise<number[] | undefined> {
  if (!query.trim()) return undefined;
  try {
    const res = await embedTextsWithCache([query.slice(0, 4000)]);
    const vec = res.vectors[0];
    return Array.isArray(vec) && vec.length > 0 ? vec : undefined;
  } catch {
    return undefined;
  }
}

const DEFAULT_OCR_BATCH_SIZE = 10;
const DEFAULT_OCR_MAX_PAGES = 200;
const MAX_GEMINI_INLINE_BYTES = 18 * 1024 * 1024;

function readPositiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export interface ScannedPagesOcrParams {
  buffer: Buffer;
  filename: string;
  mimeType: string;
  scannedPages: number[];
  councilId?: string;
}

export interface ScannedPagesOcrOptions {
  batchSize?: number;
  maxPages?: number;
  transcribeBatch?: (batchPages: number[]) => Promise<Map<number, string>>;
}

async function transcribeScannedPageBatchWithGemini(
  params: ScannedPagesOcrParams,
  batchPages: number[],
): Promise<Map<number, string>> {
  const ai = getGeminiClient();
  const promptText = `Transcribe ONLY the scanned/image pages [${batchPages.join(', ')}] of "${params.filename}" verbatim in clean Markdown. Return JSON with pages: [{ pageNumber, text }]. Never invent numbers or text.`;
  const { response } = await generateContentWithFallback(
    ai,
    {
      contents: [
        {
          role: 'user',
          parts: [
            {
              inlineData: {
                data: params.buffer.toString('base64'),
                mimeType: params.mimeType,
              },
            },
            {
              text: promptText,
            },
          ],
        },
      ],
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            pages: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  pageNumber: { type: Type.INTEGER },
                  text: { type: Type.STRING },
                },
                required: ['pageNumber', 'text'],
              },
            },
          },
          required: ['pages'],
        },
      },
    },
    {
      councilId: params.councilId,
      stage: 'vault_ocr',
      agentName: 'vault-rag',
      promptChars: promptText.length,
    },
  );

  const parsed = JSON.parse(response.text?.trim() || '{}') as {
    pages?: Array<{ pageNumber: number; text: string }>;
  };
  const batchOut = new Map<number, string>();
  for (const p of parsed.pages ?? []) {
    if (Number.isFinite(p.pageNumber) && typeof p.text === 'string' && p.text.trim()) {
      batchOut.set(Math.floor(p.pageNumber), p.text.trim());
    }
  }
  return batchOut;
}

export async function runGeminiScannedPagesOcr(
  params: ScannedPagesOcrParams,
  options: ScannedPagesOcrOptions = {},
): Promise<ScannedPageOcrResult> {
  const normalizedPages = Array.from(
    new Set(
      params.scannedPages
        .filter((p) => Number.isFinite(p) && p >= 1)
        .map((p) => Math.floor(p)),
    ),
  ).sort((a, b) => a - b);

  if (normalizedPages.length === 0) {
    return {
      pages: new Map<number, string>(),
      status: 'complete',
      warnings: [],
      processedPages: [],
      failedPages: [],
      skippedPages: [],
    };
  }

  const warnings: string[] = [];

  if (!options.transcribeBatch) {
    if (isAirGapEnabled()) {
      const warning = `Gemini OCR skipped for "${params.filename}": Air-Gap mode is enabled (${normalizedPages.length} scanned page(s) unprocessed).`;
      console.warn(`[vault-rag] ${warning}`);
      return {
        pages: new Map<number, string>(),
        status: 'failed',
        warnings: [warning],
        processedPages: [],
        failedPages: normalizedPages,
        skippedPages: [],
      };
    }

    if (!isProviderConfigured('google_search')) {
      const warning = `Gemini OCR skipped for "${params.filename}": google_search provider is not configured (${normalizedPages.length} scanned page(s) unprocessed).`;
      console.warn(`[vault-rag] ${warning}`);
      return {
        pages: new Map<number, string>(),
        status: 'failed',
        warnings: [warning],
        processedPages: [],
        failedPages: normalizedPages,
        skippedPages: [],
      };
    }

    if (params.buffer.byteLength > MAX_GEMINI_INLINE_BYTES) {
      const warning = `Gemini OCR skipped for "${params.filename}": file size ${(params.buffer.byteLength / (1024 * 1024)).toFixed(1)} MB exceeds 18 MB inline limit (${normalizedPages.length} scanned page(s) unprocessed).`;
      console.warn(`[vault-rag] ${warning}`);
      return {
        pages: new Map<number, string>(),
        status: 'failed',
        warnings: [warning],
        processedPages: [],
        failedPages: normalizedPages,
        skippedPages: [],
      };
    }
  }

  const effectiveBatchSize = Math.max(
    1,
    Math.floor(options.batchSize ?? readPositiveIntEnv('VAULT_OCR_BATCH_SIZE', DEFAULT_OCR_BATCH_SIZE)),
  );
  const effectiveMaxPages = Math.max(
    1,
    Math.floor(options.maxPages ?? readPositiveIntEnv('VAULT_OCR_MAX_PAGES', DEFAULT_OCR_MAX_PAGES)),
  );

  const pagesToProcess = normalizedPages.slice(0, effectiveMaxPages);
  const skippedPages = normalizedPages.slice(effectiveMaxPages);

  if (skippedPages.length > 0) {
    warnings.push(
      `OCR safety limit (${effectiveMaxPages} pages) reached for "${params.filename}"; ${skippedPages.length} page(s) skipped: [${skippedPages.join(', ')}].`,
    );
  }

  const out = new Map<number, string>();
  const processedPages: number[] = [];
  const failedPages: number[] = [];
  const runBatch = options.transcribeBatch ?? ((batch: number[]) => transcribeScannedPageBatchWithGemini(params, batch));

  for (let offset = 0; offset < pagesToProcess.length; offset += effectiveBatchSize) {
    const batchPages = pagesToProcess.slice(offset, offset + effectiveBatchSize);
    try {
      const batchResult = await runBatch(batchPages);
      const missingInBatch: number[] = [];
      for (const pageNum of batchPages) {
        const text = batchResult.get(pageNum)?.trim();
        if (text) {
          out.set(pageNum, text);
          processedPages.push(pageNum);
        } else {
          failedPages.push(pageNum);
          missingInBatch.push(pageNum);
        }
      }
      if (missingInBatch.length > 0) {
        warnings.push(
          `OCR batch [${batchPages[0]}..${batchPages[batchPages.length - 1]}] for "${params.filename}" returned no text for page(s): [${missingInBatch.join(', ')}].`,
        );
      }
    } catch (err) {
      failedPages.push(...batchPages);
      warnings.push(
        `OCR batch [${batchPages[0]}..${batchPages[batchPages.length - 1]}] failed for "${params.filename}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const status: ScannedPageOcrResult['status'] =
    failedPages.length === 0 && skippedPages.length === 0
      ? 'complete'
      : out.size === 0
        ? 'failed'
        : 'partial';

  if (warnings.length > 0) {
    console.warn(`[vault-rag] Scanned-page OCR ${status} for "${params.filename}": ${warnings.join(' | ')}`);
  }

  return {
    pages: out,
    status,
    warnings,
    processedPages,
    failedPages,
    skippedPages,
  };
}

async function runGeminiImageOcr(params: {
  buffer: Buffer;
  filename: string;
  mimeType: string;
  councilId?: string;
}): Promise<{ text: string; title?: string; summary?: string; engine: string } | null> {
  if (isAirGapEnabled() || !isProviderConfigured('google_search')) return null;
  if (params.buffer.byteLength > 18 * 1024 * 1024) return null;
  try {
    const ai = getGeminiClient();
    const promptText = `Transcribe all visible text, tables, axis labels, numbers, and legends from image "${params.filename}" verbatim in Markdown. Return JSON { title, text }.`;
    const { response, modelUsed } = await generateContentWithFallback(
      ai,
      {
        contents: [
          {
            role: 'user',
            parts: [
              {
                inlineData: {
                  data: params.buffer.toString('base64'),
                  mimeType: params.mimeType,
                },
              },
              {
                text: promptText,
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
              text: { type: Type.STRING },
            },
            required: ['text'],
          },
        },
      },
      {
        councilId: params.councilId,
        stage: 'vault_ocr',
        agentName: 'vault-rag',
        promptChars: promptText.length,
      },
    );
    const parsed = JSON.parse(response.text?.trim() || '{}') as { title?: string; text?: string };
    if (!parsed.text?.trim()) return null;
    return {
      title: parsed.title?.trim(),
      text: parsed.text.trim(),
      engine: modelUsed,
    };
  } catch {
    return null;
  }
}

export interface IngestUploadedFileInput {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

export interface IngestLibraryDocumentOptions {
  councilId?: string | null;
  collectionIds?: string[];
  title?: string;
  authors?: string[];
  year?: number;
  venue?: string;
  doi?: string;
  arxivId?: string;
  pmid?: string;
  sourceUrl?: string;
  tags?: string[];
  skipDedupe?: boolean;
}

export async function ingestLibraryDocument(
  file: IngestUploadedFileInput,
  options: IngestLibraryDocumentOptions = {},
): Promise<LibraryDocumentDetailFull> {
  if (options.councilId) {
    migrateLegacyCouncilVaultIfNeeded(options.councilId);
  }

  const validated = validateUploadedDocumentMeta(file.originalname, file.mimetype, file.size);
  const safeFilename = validated.ok
    ? validated.safeFilename
    : sanitizeDisplayFilename(file.originalname);
  const effectiveMime = validated.ok
    ? validated.canonicalMime
    : file.mimetype || 'application/octet-stream';

  const isHtmlFallback =
    safeFilename.toLowerCase().endsWith('.html') || safeFilename.toLowerCase().endsWith('.htm');
  if (!validated.ok && !isHtmlFallback) {
    throw new Error(validated.error);
  }
  if (isHtmlFallback) {
    const MAX_HTML_VAULT_BYTES = 25 * 1024 * 1024;
    if (!Number.isFinite(file.size) || file.size <= 0) {
      throw new Error('Uploaded HTML file is empty.');
    }
    if (file.size > MAX_HTML_VAULT_BYTES) {
      throw new Error(`Uploaded HTML file exceeds maximum size of ${MAX_HTML_VAULT_BYTES} bytes.`);
    }
  }

  const sha256 = computeSha256(file.buffer);
  if (!options.skipDedupe) {
    const existing = findLibraryDocumentBySha256(sha256);
    if (existing) {
      if (options.councilId) {
        setDocumentCouncilLink(existing.id, options.councilId, true);
      }
      if (options.collectionIds && options.collectionIds.length > 0) {
        const mergedColls = Array.from(new Set([...existing.collectionIds, ...options.collectionIds]));
        const { updateLibraryDocumentMetadata } = await import('./libraryDb');
        updateLibraryDocumentMetadata(existing.id, { collectionIds: mergedColls });
      }
      const detail = getLibraryDocumentDetail(existing.id, options.councilId ?? undefined);
      if (detail) return detail;
    }
  }

  const storedFile = storeRawLibraryFile(file.buffer, safeFilename);
  const docId = `doc-${crypto.randomBytes(5).toString('hex')}`;

  const parsed = await parseDocumentBuffer(file.buffer, {
    filename: safeFilename,
    mimeType: effectiveMime,
    docId,
    scannedPageOcrFallback:
      !isAirGapEnabled() && isProviderConfigured('google_search')
        ? (ocrParams) => runGeminiScannedPagesOcr({ ...ocrParams, councilId: options.councilId ?? undefined })
        : undefined,
    imageOcrFallback:
      !isAirGapEnabled() && isProviderConfigured('google_search')
        ? (ocrParams) => runGeminiImageOcr({ ...ocrParams, councilId: options.councilId ?? undefined })
        : undefined,
  });

  const finalTitle = options.title?.trim() || parsed.title || deriveDocumentTitleFromFilename(safeFilename);
  const finalAuthors = options.authors && options.authors.length > 0 ? options.authors : parsed.authors;
  const finalYear = options.year ?? parsed.year;
  const finalDoi = options.doi ?? parsed.doi;
  const finalArxivId = options.arxivId ?? parsed.arxivId;
  const finalPmid = options.pmid ?? parsed.pmid;
  const mergedTags = Array.from(new Set([...(parsed.tags ?? []), ...(options.tags ?? [])]));

  // Compute vector embeddings if any embedding provider is configured (Gemini, OpenAI, OpenRouter, Ollama, LM Studio)
  const chunkTexts = parsed.chunks.map((c) => `${finalTitle} | ${c.sectionHeading}\n${c.text}`);
  const { vectors, model: embeddingModelUsed } = await embedTextsUniversalSafe(chunkTexts);
  let embeddedCount = 0;
  parsed.chunks.forEach((chunk, idx) => {
    const vec = vectors[idx];
    if (vec && vec.length > 0) {
      chunk.embedding = vec;
      chunk.embeddingModel = embeddingModelUsed;
      embeddedCount += 1;
    }
  });

  const savedDetail = upsertLibraryDocument({
    id: docId,
    sha256: storedFile.sha256,
    filename: safeFilename,
    filePath: storedFile.relativePath,
    title: finalTitle,
    authors: finalAuthors,
    year: finalYear,
    venue: options.venue,
    doi: finalDoi,
    arxivId: finalArxivId,
    pmid: finalPmid,
    sourceUrl: options.sourceUrl,
    kind: parsed.kind as LibraryDocumentKind,
    mimeType: parsed.mimeType,
    sizeBytes: file.size,
    executiveSummary: parsed.executiveSummary,
    keyPoints: parsed.keyPoints,
    entities: parsed.entities,
    tags: mergedTags,
    ocrEngine: parsed.ocrEngine,
    embeddingModel: embeddedCount > 0 ? embeddingModelUsed ?? 'vector-embedded' : 'bm25-lexical',
    status: 'ready',
    pages: parsed.pages,
    chunks: parsed.chunks,
    tables: parsed.tables,
    metrics: parsed.metrics,
    collectionIds: options.collectionIds,
    councilId: options.councilId ?? null,
  });

  // Incremental zero-LLM winnowed 5-gram shingle indexing for Quote & Borrowed-Wording Guard
  try {
    const { indexLibraryDocumentShingles } = await import('./engine/quoteGuardIndex');
    indexLibraryDocumentShingles(savedDetail.id, savedDetail);
  } catch {
    // Non-fatal: quote guard can lazily index on first scan if projectsDb is unavailable
  }

  return savedDetail;
}

async function ensureLibraryEmbeddingsUpToDate(opts: {
  councilId?: string;
  scopedDocIds?: string[];
}): Promise<void> {
  const missing = findChunksMissingEmbeddings({
    councilId: opts.councilId,
    scopedDocIds: opts.scopedDocIds,
    limit: 36,
  });
  if (missing.length === 0) return;

  const { vectors, model } = await embedTextsUniversalSafe(
    missing.map((m) => `${m.docTitle} | ${m.sectionHeading}\n${m.text}`),
  );
  if (!model) return;

  const updates: Array<{ chunkId: string; docId: string; embedding: number[]; model: string }> = [];
  missing.forEach((item, idx) => {
    const vec = vectors[idx];
    if (vec && vec.length > 0) {
      updates.push({ chunkId: item.chunkId, docId: item.docId, embedding: vec, model });
    }
  });
  if (updates.length > 0) {
    saveChunkEmbeddings(updates);
  }
}

export function packLibrarySearchHits(params: {
  query: string;
  hits: LibrarySearchHit[];
  topK?: number;
  maxTokenBudget?: number;
  rrfK?: number;
  mmrLambda?: number;
  dropRedundant?: boolean;
  redundancyThreshold?: number;
}): {
  hits: LibrarySearchHit[];
  formattedContext: string;
  citationMap: Map<string, LibrarySearchHit>;
  telemetry: ContextPackingTelemetry;
} {
  type HitCandidate = ContextCandidateChunk & { _hit: LibrarySearchHit };
  const topK = Math.max(1, params.topK ?? params.hits.length);
  const candidates: HitCandidate[] = params.hits.map((hit) => ({
    id: hit.chunkId,
    evidenceId: hit.docId,
    text: hit.text,
    pageNumber: hit.pageNumber,
    sectionHeading: hit.sectionHeading,
    lexicalScore: hit.lexicalScore,
    ...(hit.vectorScore > 0 ? { denseScore: hit.vectorScore } : {}),
    isTableChunk: hit.isTableChunk,
    _hit: hit,
  }));

  if (typeof params.maxTokenBudget === 'number' && params.maxTokenBudget > 0) {
    // Assign deterministic citation keys [C1], [C2], ... after RRF + MMR ordering,
    // then pack strictly within maxTokenBudget with provenance headers.
    const rrf = fuseReciprocalRank({
      query: params.query,
      candidates,
      k: params.rrfK ?? DEFAULT_RRF_K,
    });
    const mmr = rerankWithMmr({
      candidates: rrf.items,
      topK,
      lambda: params.mmrLambda ?? DEFAULT_MMR_LAMBDA,
      dropRedundant: params.dropRedundant ?? true,
      redundancyThreshold: params.redundancyThreshold,
    });
    const keyedCandidates: HitCandidate[] = mmr.selected.map((sel, idx) => {
      const key = `C${idx + 1}`;
      return {
        ...sel.candidate,
        evidenceId: key,
        sectionHeading: `${sel.candidate._hit.docTitle.slice(0, 32)} · ${sel.candidate._hit.sectionHeading}`,
        lexicalRank: idx + 1,
        denseRank: undefined,
        denseScore: undefined,
      };
    });

    const packed = packContextWithBudget({
      query: params.query,
      chunks: keyedCandidates,
      maxTokenBudget: params.maxTokenBudget,
      maxChunks: keyedCandidates.length || 1,
      rrfK: params.rrfK ?? DEFAULT_RRF_K,
      mmrLambda: 1, // Preserve already MMR-ordered ranks while strictly enforcing token budget
      dropRedundant: false,
    });

    const citationMap = new Map<string, LibrarySearchHit>();
    const selectedHits = packed.selectedChunks.map((sel, idx) => {
      const key = sel.candidate.evidenceId || `C${idx + 1}`;
      citationMap.set(key, sel.candidate._hit);
      return {
        ...sel.candidate._hit,
        rrfRank: idx + 1,
      };
    });

    return {
      hits: selectedHits,
      formattedContext: packed.formattedContext,
      citationMap,
      telemetry: {
        ...packed.telemetry,
        candidateCount: params.hits.length,
        droppedForRedundancy: mmr.droppedForRedundancy.length,
        usedDenseVectors: rrf.usedDenseVectors,
        degradedToLexical: rrf.degradedToLexical,
        mmrLambda: mmr.lambda,
      },
    };
  }

  const rrf = fuseReciprocalRank({
    query: params.query,
    candidates,
    k: params.rrfK ?? DEFAULT_RRF_K,
  });
  const mmr = rerankWithMmr({
    candidates: rrf.items,
    topK,
    lambda: params.mmrLambda ?? DEFAULT_MMR_LAMBDA,
    dropRedundant: params.dropRedundant ?? true,
    redundancyThreshold: params.redundancyThreshold,
  });
  const citationMap = new Map<string, LibrarySearchHit>();
  const formattedBlocks: string[] = [];
  const selectedHits = mmr.selected.map((sel, idx) => {
    const key = `C${idx + 1}`;
    const hit = sel.candidate._hit;
    citationMap.set(key, hit);
    formattedBlocks.push(
      `[${key} | p.${hit.pageNumber} | ${hit.docTitle.slice(0, 32)} · ${hit.sectionHeading}]\n${hit.text}`,
    );
    return {
      ...hit,
      rrfRank: idx + 1,
    };
  });
  const formattedContext = formattedBlocks.join('\n\n');
  const estimatedTokensUsed = Math.max(0, Math.ceil(formattedContext.length / 4));

  return {
    hits: selectedHits,
    formattedContext,
    citationMap,
    telemetry: {
      candidateCount: params.hits.length,
      selectedCount: selectedHits.length,
      selectedChunkCount: selectedHits.length,
      selectedTableCount: 0,
      guaranteedTableRowIncluded: false,
      droppedForRedundancy: mmr.droppedForRedundancy.length,
      droppedForBudget: 0,
      estimatedTokensUsed,
      maxTokenBudget: Math.max(1, estimatedTokensUsed),
      budgetUtilization: estimatedTokensUsed > 0 ? 1 : 0,
      usedDenseVectors: rrf.usedDenseVectors,
      degradedToLexical: rrf.degradedToLexical,
      rrfK: rrf.k,
      mmrLambda: mmr.lambda,
    },
  };
}

export async function searchLibraryChunks(params: {
  query: string;
  topK?: number;
  scopedDocIds?: string[];
  councilId?: string;
  collectionId?: string;
  tag?: string;
  minScore?: number;
  rrfK?: number;
  mmrLambda?: number;
  dropRedundant?: boolean;
  redundancyThreshold?: number;
  skipPacking?: boolean;
}): Promise<{
  query: string;
  usedVectorSearch: boolean;
  totalIndexedChunks: number;
  hits: LibrarySearchHit[];
  packingTelemetry?: ContextPackingTelemetry;
}> {
  if (params.councilId) {
    migrateLegacyCouncilVaultIfNeeded(params.councilId);
  }
  const query = params.query.trim();
  if (!query) {
    return { query, usedVectorSearch: false, totalIndexedChunks: 0, hits: [] };
  }

  await ensureLibraryEmbeddingsUpToDate({
    councilId: params.councilId,
    scopedDocIds: params.scopedDocIds,
  });
  const queryEmbedding = await embedSingleQuerySafe(query);
  const requestedTopK = Math.max(1, params.topK ?? 8);
  const candidatePoolTopK = Math.min(30, Math.max(requestedTopK * 2, requestedTopK + 6));

  const result = hybridSearchLibrary({
    query,
    queryEmbedding,
    topK: candidatePoolTopK,
    councilId: params.councilId,
    scopedDocIds: params.scopedDocIds,
    collectionId: params.collectionId,
    tag: params.tag,
    minScore: params.minScore,
  });

  if (params.skipPacking || result.hits.length <= 1) {
    return {
      query,
      usedVectorSearch: result.usedVectorSearch,
      totalIndexedChunks: result.totalIndexedChunks,
      hits: params.skipPacking ? result.hits : result.hits.slice(0, requestedTopK),
    };
  }

  const diversified = packLibrarySearchHits({
    query,
    hits: result.hits,
    topK: requestedTopK,
    rrfK: params.rrfK,
    mmrLambda: params.mmrLambda,
    dropRedundant: params.dropRedundant ?? true,
    redundancyThreshold: params.redundancyThreshold,
  });

  return {
    query,
    usedVectorSearch: result.usedVectorSearch,
    totalIndexedChunks: result.totalIndexedChunks,
    hits: diversified.hits,
    packingTelemetry: diversified.telemetry,
  };
}

export interface LibraryCitationWithBbox extends VaultCitation {
  page: number;
  bboxes?: PdfBbox[];
  bbox?: PdfBbox;
}

export interface LibraryAskMessage extends Omit<VaultAskMessage, 'citations' | 'retrievedHits'> {
  citations: LibraryCitationWithBbox[];
  retrievedHits: LibrarySearchHit[];
  packingTelemetry?: ContextPackingTelemetry;
}

export async function askLibraryQuestion(params: {
  question: string;
  scopedDocIds?: string[];
  councilId?: string;
  topK?: number;
  maxTokenBudget?: number;
  extractiveOnly?: boolean;
}): Promise<LibraryAskMessage> {
  const startedAt = Date.now();
  const question = params.question.trim();
  if (!question) {
    throw new Error('Please enter a research question to ask the Library.');
  }

  if (params.councilId) {
    migrateLegacyCouncilVaultIfNeeded(params.councilId);
  }

  const searchRes = await searchLibraryChunks({
    query: question,
    topK: params.topK ?? 10,
    scopedDocIds: params.scopedDocIds,
    councilId: params.scopedDocIds && params.scopedDocIds.length > 0 ? undefined : params.councilId,
    minScore: 0.02,
    skipPacking: true,
  });

  if (searchRes.totalIndexedChunks === 0) {
    throw new Error('The Library has no indexed documents yet. Upload a PDF, DOCX, XLSX, CSV, or import a paper first.');
  }

  const rawHits = searchRes.hits;
  if (rawHits.length === 0) {
    throw new Error('No matching passages were found in the selected documents for that question.');
  }

  const packed = packLibrarySearchHits({
    query: question,
    hits: rawHits,
    topK: params.topK ?? 10,
    maxTokenBudget: Math.max(500, params.maxTokenBudget ?? 4000),
  });
  if (packed.hits.length === 0) {
    throw new Error('Matching passages exceeded the configured token budget and could not be packed safely.');
  }
  const hits = packed.hits;
  const hitByKey = packed.citationMap;
  const contextBlocks =
    packed.formattedContext.trim().length > 0
      ? [packed.formattedContext]
      : hits.map((hit, i) => {
          const key = `C${i + 1}`;
          hitByKey.set(key, hit);
          return `[${key} | p.${hit.pageNumber} | ${hit.sectionHeading}]\n${hit.text}`;
        });

  let parsed: {
    answer?: string;
    groundingSummary?: string;
    usedCitations?: Array<{ citationKey: string; quote: string }>;
  } = {};
  let modelUsed: string = OCR_MODEL;

  const keyByChunkId = new Map<string, string>();
  for (const [key, hit] of hitByKey.entries()) {
    if (!keyByChunkId.has(hit.chunkId)) {
      keyByChunkId.set(hit.chunkId, key);
    }
  }

  const buildExtractiveFallback = (reason: string) => {
    modelUsed = 'hybrid-rag-extractive';
    const topCited = hits.slice(0, 4);
    const resolvedEntries = topCited.map((h, i) => {
      const key = keyByChunkId.get(h.chunkId) ?? `C${i + 1}`;
      if (!hitByKey.has(key)) {
        hitByKey.set(key, h);
      }
      return { hit: h, key };
    });
    const lines = resolvedEntries.map(
      ({ hit: h, key }) =>
        `- **${h.docTitle} (p.${h.pageNumber} · ${h.sectionHeading}):** ${h.snippet} [${key}]`,
    );
    parsed = {
      answer: `**Direct Evidence Synthesis (Extractive RAG Mode):**\n\n${lines.join('\n\n')}`,
      groundingSummary: `Synthesized directly from ${topCited.length} top-ranked hybrid passages (${reason}).`,
      usedCitations: resolvedEntries.map(({ hit: h, key }) => ({
        citationKey: key,
        quote: h.snippet,
      })),
    };
  };

  if (params.extractiveOnly || isAirGapEnabled()) {
    buildExtractiveFallback(
      isAirGapEnabled()
        ? 'air-gap mode active — local offline SQLite FTS5 extractive synthesis'
        : 'extractive mode requested — local offline SQLite FTS5 synthesis',
    );
  } else if (!isProviderConfigured('google_search')) {
    buildExtractiveFallback('offline SQLite FTS5 hybrid mode — configure an LLM API key for neural synthesis');
  } else {
    const ai = getGeminiClient();
    const rawPromptText = [
      `You are a deep-research RAG synthesis analyst. Answer the researcher's question strictly using the retrieved document passages below.`,
      `Rules:`,
      `- Cite EVERY factual claim, metric, date, or comparison inline using its exact bracketed key like [C1], [C2], or [C1][C3].`,
      `- Never invent statistics or facts not present in the retrieved passages. If part of the question is not answered by the indexed documents, state that explicitly.`,
      `- Use concise, structured Markdown (short paragraphs, bold lead-ins, or a compact Markdown table when comparing figures).`,
      `- Return strictly valid JSON matching the schema.`,
      `\nRESEARCHER QUESTION:\n${question}`,
      `\nRETRIEVED LIBRARY PASSAGES:\n${contextBlocks.join('\n\n---\n\n')}`,
    ].join('\n');
    const piiOutcome = applyPreEgressPiiGuard({
      provider: 'gemini',
      model: OCR_MODEL,
      systemInstruction: '',
      contents: rawPromptText,
      councilId: params.councilId,
    });
    const promptText = piiOutcome.contents || rawPromptText;
    try {
      const result = await generateContentWithFallback(
        ai,
        {
          contents: [
            {
              role: 'user',
              parts: [{ text: promptText }],
            },
          ],
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                answer: { type: Type.STRING },
                groundingSummary: { type: Type.STRING },
                usedCitations: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      citationKey: { type: Type.STRING },
                      quote: { type: Type.STRING },
                    },
                    required: ['citationKey', 'quote'],
                  },
                },
              },
              required: ['answer', 'groundingSummary', 'usedCitations'],
            },
          },
        },
        {
          councilId: params.councilId,
          stage: 'vault_ask',
          agentName: 'vault-rag',
          promptChars: promptText.length,
        },
      );
      modelUsed = result.modelUsed;
      parsed = parseJsonObjectSafely<typeof parsed>(result.response.text ?? '') ?? {};
    } catch (err) {
      if (err instanceof PiiBlockedError) {
        throw err;
      }
      if (!isQuotaOrTransientError(err)) {
        buildExtractiveFallback(err instanceof Error ? err.message : 'LLM synthesis fallback');
      } else {
        buildExtractiveFallback('remote Gemini synthesis quota temporarily exhausted');
      }
    }
  }

  const answerText = parsed.answer?.trim();
  if (!answerText) {
    buildExtractiveFallback('empty synthesis fallback');
  }

  const citations: LibraryCitationWithBbox[] = [];
  const seenKeys = new Set<string>();
  const pushCitation = (key: string, hit: LibrarySearchHit, quote?: string) => {
    seenKeys.add(key);
    citations.push({
      citationKey: key,
      docId: hit.docId,
      docTitle: hit.docTitle,
      chunkId: hit.chunkId,
      pageNumber: hit.pageNumber,
      page: hit.pageNumber,
      sectionHeading: hit.sectionHeading,
      quote: String(quote || hit.snippet).trim().slice(0, 320),
      hybridScore: hit.hybridScore,
      bboxes: hit.bboxes,
      bbox: hit.bbox,
    });
  };

  for (const item of parsed.usedCitations ?? []) {
    const normKey = String(item.citationKey || '').replace(/^\[|\]$/g, '').trim().toUpperCase();
    if (!normKey || seenKeys.has(normKey)) continue;
    const hit = hitByKey.get(normKey);
    if (hit) pushCitation(normKey, hit, item.quote);
  }

  const inlineKeys = (parsed.answer ?? '').match(/\[C\d+\]/g) ?? [];
  for (const raw of inlineKeys) {
    const key = raw.slice(1, -1).toUpperCase();
    if (seenKeys.has(key)) continue;
    const hit = hitByKey.get(key);
    if (hit) pushCitation(key, hit);
  }

  const message: LibraryAskMessage = {
    id: `vq-${crypto.randomBytes(4).toString('hex')}`,
    question,
    answer: parsed.answer!.trim(),
    citations,
    retrievedHits: hits.slice(0, 6),
    model: modelUsed,
    scopedDocIds: params.scopedDocIds ?? [],
    latencyMs: Date.now() - startedAt,
    createdAt: new Date().toISOString(),
    groundingSummary:
      parsed.groundingSummary?.trim() ||
      `Grounded in ${citations.length} cited passage${citations.length === 1 ? '' : 's'} across ${new Set(citations.map((c) => c.docId)).size} document(s).`,
    packingTelemetry: packed.telemetry,
  };

  saveVaultQueryMessage(params.councilId ?? '__global__', message);
  return message;
}

// ── Backward-Compatible Per-Council Vault Facade (Backed by SQLite!) ──────────

export function getVaultWorkspaceState(councilId: string): VaultWorkspaceState {
  migrateLegacyCouncilVaultIfNeeded(councilId);
  const docs = listLibraryDocuments({ councilId });
  const summaries = docs.map((d) => toVaultDocumentSummary(d, councilId));
  return {
    councilId,
    documents: summaries,
    totalChunks: summaries.reduce((s, d) => s + d.chunkCount, 0),
    totalEmbeddedChunks: summaries.reduce((s, d) => s + d.embeddedChunkCount, 0),
    totalPages: summaries.reduce((s, d) => s + d.pageCount, 0),
    totalTables: summaries.reduce((s, d) => s + d.tableCount, 0),
    recentQueries: listVaultQueryMessages(councilId, 15),
  };
}

export function getVaultDocumentDetail(councilId: string, docId: string): VaultDocumentDetail | null {
  migrateLegacyCouncilVaultIfNeeded(councilId);
  const detail = getLibraryDocumentDetail(docId, councilId);
  if (!detail) return null;
  return toVaultDocumentDetail(detail, councilId);
}

export async function deleteVaultDocument(councilId: string, docId: string): Promise<boolean> {
  migrateLegacyCouncilVaultIfNeeded(councilId);
  const removed = unlinkOrDeleteCouncilDocument(councilId, docId);
  if (removed && !getLibraryDocumentDetail(docId)) {
    try {
      const { removeLibraryDocumentShingles } = await import('./engine/quoteGuardIndex');
      removeLibraryDocumentShingles(docId);
    } catch (shingleErr) {
      console.warn('[ragVault] Failed to remove quoteGuard shingles for deleted document:', docId, shingleErr);
    }
  }
  return removed;
}

export async function ingestUploadedDocument(
  councilId: string,
  file: IngestUploadedFileInput,
): Promise<VaultDocumentDetail> {
  const detail = await ingestLibraryDocument(file, { councilId });
  return toVaultDocumentDetail(detail, councilId);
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

export async function searchVaultChunks(
  councilId: string,
  params: { query: string; topK?: number; scopedDocIds?: string[] },
): Promise<{
  query: string;
  usedVectorSearch: boolean;
  totalIndexedChunks: number;
  hits: LibrarySearchHit[];
}> {
  return searchLibraryChunks({
    query: params.query,
    topK: params.topK,
    scopedDocIds: params.scopedDocIds,
    councilId,
  });
}

export async function askVaultQuestion(
  councilId: string,
  params: { question: string; scopedDocIds?: string[]; topK?: number },
): Promise<VaultAskMessage> {
  return askLibraryQuestion({
    question: params.question,
    scopedDocIds: params.scopedDocIds,
    councilId,
    topK: params.topK,
  });
}

export async function retrieveVaultEvidenceForCouncil(
  councilId: string,
  queries: string[],
  startingOrdinal: number,
  maxPassages = 6,
  scopedDocIds?: string[],
): Promise<EvidenceRecord[]> {
  try {
    migrateLegacyCouncilVaultIfNeeded(councilId);
    const combinedQuery = queries.filter(Boolean).join(' · ').slice(0, 1000);
    if (!combinedQuery) return [];

    const result = await searchLibraryChunks({
      query: combinedQuery,
      topK: maxPassages,
      councilId: scopedDocIds && scopedDocIds.length > 0 ? undefined : councilId,
      scopedDocIds,
      minScore: 0.18,
    });
    if (result.hits.length === 0) return [];

    const records = formatVaultEvidenceForCouncil(
      result.hits,
      combinedQuery,
      startingOrdinal,
      new Date().toISOString(),
    );
    // Attach normalized PDF bounding boxes for exact passage highlighting in Studio
    return records.map((rec, idx) => {
      const hit = result.hits[idx];
      if (hit?.bboxes && hit.bboxes.length > 0) {
        return { ...rec, vaultBboxes: hit.bboxes };
      }
      return rec;
    });
  } catch (err) {
    console.warn('[vault-rag] Council retrieval skipped:', err instanceof Error ? err.message : err);
    return [];
  }
}

export function getVaultDocumentCount(councilId: string): number {
  try {
    migrateLegacyCouncilVaultIfNeeded(councilId);
    return listLibraryDocuments({ councilId }).length;
  } catch {
    return 0;
  }
}
