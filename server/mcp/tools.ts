import type {
  CouncilSession,
  EvidenceRecord,
  ExtractionMatrixRow,
  ProviderRoutingMode,
  ResearchMode,
  ThinkingLevelOption,
} from '../../src/council/types';
import { isAirGapEnabled } from '../airGapGuard';
import { getAppSetting, loadCouncilSessionFromDb } from '../chatsDb';
import { getActiveRunsSnapshot, startChatResearchCouncil, updateCouncilBudgetCap } from '../councilEngine';
import { callGeminiWithThinkingFallback } from '../engine/modelGateway';
import { applyPreEgressPiiGuard, isStrictlyLocalLlmTarget, PiiBlockedError } from '../engine/piiScanner';
import { getProviderFromModelId } from '../../src/council/modelCapabilities';
import { classifyEpistemicTier } from '../epistemicEngine';
import {
  exportDocumentAnnotations,
  getLibraryDocumentDetail,
  hasLibraryDocument,
  hybridSearchLibraryAsync,
  listDocumentAnnotations,
} from '../libraryDb';
import {
  computePrisma2020Counts,
  deduplicatePrismaRecords,
  type PrismaStageDecisionRecord,
} from '../prismaEngine';
import { askLibraryQuestion, type LibraryAskMessage } from '../ragVault';
import type { StructuredModelCaller } from '../scholarlyPipeline';
import { runStatisticalForensics } from '../statisticalForensics';
import {
  createLibraryChunkLoader,
  extractClaimsFromMarkdown,
  runHybridClaimVerification,
  type GranularCitationCheck,
  type GranularVerdict,
} from '../verification';
import { loadCouncilSession } from '../workspaceStore';
import {
  JsonRpcErrorCode,
  McpRpcError,
  type McpToolCallResult,
  type McpToolHandler,
} from './protocol';

export const DEFAULT_MCP_MAX_BUDGET_USD = 0.5;
export const MCP_SETTING_KEYS = {
  httpEnabled: 'mcp.httpEnabled',
  allowResearch: 'mcp.allowResearch',
  maxBudgetUsd: 'mcp.maxBudgetUsd',
} as const;

export interface CouncilMcpStartResearchParams {
  prompt: string;
  model?: string;
  thinkingLevel?: ThinkingLevelOption;
  providerMode?: ProviderRoutingMode;
  researchMode?: ResearchMode;
  scopedDocIds?: string[];
  chatMode?: 'auto' | 'research' | 'chat';
  budgetCapUsd: number;
}

export interface CouncilMcpToolContext {
  callModel?: StructuredModelCaller;
  defaultModel?: string;
  allowResearch?: boolean;
  maxBudgetUsd?: number;
  askLibraryFn?: (params: {
    question: string;
    scopedDocIds?: string[];
    councilId?: string;
    topK?: number;
    maxTokenBudget?: number;
    extractiveOnly?: boolean;
  }) => Promise<LibraryAskMessage>;
  startResearchFn?: (params: CouncilMcpStartResearchParams) => {
    session: CouncilSession;
    runId: string | null;
  };
}

function loadSessionAuthoritative(sessionId: string): CouncilSession | null {
  try {
    const fromDb = loadCouncilSessionFromDb(sessionId);
    if (fromDb) return fromDb;
  } catch {
    // Fall through to legacy/workspace loader if chats.db isn't initialized for this workspace yet.
  }
  return loadCouncilSession(sessionId);
}

export function resolveMcpAllowResearch(context: CouncilMcpToolContext = {}): boolean {
  if (typeof context.allowResearch === 'boolean') return context.allowResearch;
  const envVal = (process.env.COUNCIL_MCP_ALLOW_RESEARCH ?? '').trim().toLowerCase();
  if (envVal === '1' || envVal === 'true' || envVal === 'yes') return true;
  if (envVal === '0' || envVal === 'false' || envVal === 'no') return false;
  try {
    return getAppSetting<boolean>(MCP_SETTING_KEYS.allowResearch) === true;
  } catch {
    return false;
  }
}

export function resolveMcpMaxBudgetUsd(context: CouncilMcpToolContext = {}): number {
  if (
    typeof context.maxBudgetUsd === 'number' &&
    Number.isFinite(context.maxBudgetUsd) &&
    context.maxBudgetUsd > 0
  ) {
    return context.maxBudgetUsd;
  }
  const envRaw = process.env.COUNCIL_MCP_MAX_BUDGET_USD?.trim();
  if (envRaw) {
    const parsed = Number(envRaw);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  try {
    const stored = getAppSetting<number>(MCP_SETTING_KEYS.maxBudgetUsd);
    if (typeof stored === 'number' && Number.isFinite(stored) && stored > 0) {
      return stored;
    }
  } catch {
    // Ignore DB fallback errors.
  }
  return DEFAULT_MCP_MAX_BUDGET_USD;
}

export function createLiveStructuredModelCaller(options?: {
  defaultModel?: string;
}): StructuredModelCaller {
  return async (params) => {
    if (isAirGapEnabled()) {
      const offlineFallback = createOfflineFallbackModelCaller(
        params.model || options?.defaultModel || 'local-nli',
      );
      return offlineFallback(params);
    }
    const result = await callGeminiWithThinkingFallback({
      model: params.model || options?.defaultModel || 'gemini-2.5-flash',
      thinkingLevel: params.thinkingLevel,
      maxOutputTokens: params.maxOutputTokens,
      signal: params.signal,
      systemInstruction: params.systemInstruction,
      contents: params.contents,
      responseMimeType: params.responseMimeType,
      responseSchema: params.responseSchema,
      cachedPrefix: params.cachedPrefix,
      idempotencyKey: params.idempotencyKey,
      stage: params.stage ?? 'mcp_verify',
      isSubAgent: true,
      agentName: 'council-mcp',
    });
    return {
      text: result.text,
      usedModel: result.usedModel,
      durationMs: result.durationMs,
      thinkingText: result.thinkingText,
    };
  };
}

function toJsonToolResult(payload: Record<string, unknown>, isError = false): McpToolCallResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
    ...(isError ? { isError: true } : {}),
  };
}

function requireString(args: Record<string, unknown>, key: string): string {
  const val = args[key];
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new McpRpcError(
      JsonRpcErrorCode.INVALID_PARAMS,
      `Invalid params: "${key}" must be a non-empty string`,
    );
  }
  return val.trim();
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const val = args[key];
  if (val === undefined || val === null) return undefined;
  if (typeof val !== 'string') {
    throw new McpRpcError(
      JsonRpcErrorCode.INVALID_PARAMS,
      `Invalid params: "${key}" must be a string`,
    );
  }
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function optionalNumber(args: Record<string, unknown>, key: string): number | undefined {
  const val = args[key];
  if (val === undefined || val === null) return undefined;
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new McpRpcError(
      JsonRpcErrorCode.INVALID_PARAMS,
      `Invalid params: "${key}" must be a finite number`,
    );
  }
  return val;
}

function optionalBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
  const val = args[key];
  if (val === undefined || val === null) return undefined;
  if (typeof val !== 'boolean') {
    throw new McpRpcError(
      JsonRpcErrorCode.INVALID_PARAMS,
      `Invalid params: "${key}" must be a boolean`,
    );
  }
  return val;
}

function optionalStringArray(args: Record<string, unknown>, key: string): string[] | undefined {
  const val = args[key];
  if (val === undefined || val === null) return undefined;
  if (!Array.isArray(val) || !val.every((item) => typeof item === 'string')) {
    throw new McpRpcError(
      JsonRpcErrorCode.INVALID_PARAMS,
      `Invalid params: "${key}" must be an array of strings`,
    );
  }
  return val.map((item) => item.trim()).filter((item) => item.length > 0);
}

function createOfflineFallbackModelCaller(model: string): StructuredModelCaller {
  return async (params) => {
    const claimMatches = params.contents.match(/^\d+:\s+\[ev-/gm) ?? [];
    const results = claimMatches.map((_, idx) => ({
      claimIndex: idx,
      verdict: 'unaudited',
      auditorNote:
        'Escalated beyond local NLI fast-path; no frontier LLM caller configured in MCP server.',
    }));
    return {
      text: JSON.stringify({ results }),
      usedModel: `${model}:offline-fallback`,
      durationMs: 0,
    };
  };
}

function summarizeGranularChecks(
  checks: GranularCitationCheck[],
  fastPathResolved: number,
  llmEscalated: number,
): Record<string, number> {
  const counts: Record<GranularVerdict, number> = {
    supported: 0,
    numeric_mismatch: 0,
    scope_overclaim: 0,
    contradicted: 0,
    unsupported: 0,
    uncited_claim: 0,
    retracted: 0,
    unaudited: 0,
  };
  for (const check of checks) {
    const verdict = check.granularVerdict ?? 'unaudited';
    counts[verdict] += 1;
  }
  return {
    totalClaims: checks.length,
    ...counts,
    fastPathResolved,
    llmEscalated,
  };
}

function normalizeInlineEvidence(rawList: unknown): EvidenceRecord[] {
  if (rawList === undefined || rawList === null) return [];
  if (!Array.isArray(rawList)) {
    throw new McpRpcError(
      JsonRpcErrorCode.INVALID_PARAMS,
      'Invalid params: "evidence" must be an array',
    );
  }
  const now = new Date().toISOString();
  const out: EvidenceRecord[] = [];
  for (const item of rawList) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new McpRpcError(
        JsonRpcErrorCode.INVALID_PARAMS,
        'Invalid params: each evidence item must be an object',
      );
    }
    const rec = item as Record<string, unknown>;
    const id = requireString(rec, 'id');
    const title = requireString(rec, 'title');
    const authors =
      Array.isArray(rec.authors) && rec.authors.every((a) => typeof a === 'string')
        ? (rec.authors as string[])
        : [];
    const snippet = typeof rec.snippet === 'string' ? rec.snippet : '';
    const url = typeof rec.url === 'string' ? rec.url : '';
    const doi = typeof rec.doi === 'string' ? rec.doi : undefined;
    const year = typeof rec.year === 'number' && Number.isFinite(rec.year) ? rec.year : undefined;
    const isRetracted =
      typeof rec.isRetracted === 'boolean'
        ? rec.isRetracted
        : typeof rec.retracted === 'boolean'
          ? rec.retracted
          : undefined;
    const retractionNote =
      typeof rec.retractionNote === 'string' ? rec.retractionNote : undefined;
    const epistemicTier =
      rec.epistemicTier === 1 ||
      rec.epistemicTier === 2 ||
      rec.epistemicTier === 3 ||
      rec.epistemicTier === 4
        ? rec.epistemicTier
        : undefined;

    out.push({
      id,
      provider: 'vault_rag',
      query: title,
      title,
      authors,
      publicationYear: year,
      doi,
      url,
      rawSnippet: snippet,
      fullTextExcerpt: snippet,
      extractedFacts: [],
      retrievedBy: 'mcp-client',
      retrievedAt: now,
      isRetracted,
      retractionNote,
      epistemicTier,
    });
  }
  return out;
}

export function createCouncilMcpTools(context: CouncilMcpToolContext = {}): McpToolHandler[] {
  const searchLibraryTool: McpToolHandler = {
    definition: {
      name: 'council_search_library',
      description:
        'Run hybrid BM25 + vector + reranked search over the local Council SQLite document library.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search query text.' },
          topK: { type: 'integer', minimum: 1, maximum: 30, description: 'Maximum hits to return.' },
          councilId: { type: 'string', description: 'Optional council session scope.' },
          collectionId: { type: 'string', description: 'Optional library collection filter.' },
          tag: { type: 'string', description: 'Optional document tag filter.' },
          scopedDocIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional explicit document IDs to scope search.',
          },
          minScore: { type: 'number', description: 'Optional minimum relevance score threshold.' },
          rerank: {
            type: 'boolean',
            description: 'Whether to apply local cross-feature reranking (default true).',
          },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
    execute: async (args) => {
      const query = requireString(args, 'query');
      const topK = optionalNumber(args, 'topK');
      const councilId = optionalString(args, 'councilId');
      const collectionId = optionalString(args, 'collectionId');
      const tag = optionalString(args, 'tag');
      const scopedDocIds = optionalStringArray(args, 'scopedDocIds');
      const minScore = optionalNumber(args, 'minScore');
      const rerank = optionalBoolean(args, 'rerank');

      const result = await hybridSearchLibraryAsync({
        query,
        topK: topK !== undefined ? Math.round(topK) : undefined,
        councilId,
        collectionId,
        tag,
        scopedDocIds,
        minScore,
        rerank,
      });

      return toJsonToolResult({
        query,
        hitCount: result.hits.length,
        usedVectorSearch: result.usedVectorSearch,
        totalIndexedChunks: result.totalIndexedChunks,
        reranked: Boolean(result.reranked),
        rerankerProvider: result.rerankerProvider,
        rerankerModel: result.rerankerModel,
        hits: result.hits,
      });
    },
  };

  const getDocumentTool: McpToolHandler = {
    definition: {
      name: 'council_get_document',
      description:
        'Fetch full document metadata, OCR/parsed pages, indexed chunks, extracted tables, and persistent PDF annotations from the Council library.',
      inputSchema: {
        type: 'object',
        properties: {
          docId: { type: 'string', description: 'Library document ID.' },
          councilId: { type: 'string', description: 'Optional preferred council session ID.' },
          includePages: { type: 'boolean', description: 'Include page records (default true).' },
          includeChunks: { type: 'boolean', description: 'Include chunk records (default true).' },
          includeAnnotations: {
            type: 'boolean',
            description: 'Include persistent PDF annotations (default true).',
          },
        },
        required: ['docId'],
        additionalProperties: false,
      },
    },
    execute: async (args) => {
      const docId = requireString(args, 'docId');
      const councilId = optionalString(args, 'councilId');
      const includePages = optionalBoolean(args, 'includePages') ?? true;
      const includeChunks = optionalBoolean(args, 'includeChunks') ?? true;
      const includeAnnotations = optionalBoolean(args, 'includeAnnotations') ?? true;

      const detail = getLibraryDocumentDetail(docId, councilId);
      if (!detail) {
        return toJsonToolResult({ error: `Document not found: ${docId}`, docId }, true);
      }

      const annotations = includeAnnotations ? listDocumentAnnotations(docId) : [];
      const { pages, chunks, ...metadata } = detail;

      return toJsonToolResult({
        document: metadata,
        pages: includePages ? pages : [],
        chunks: includeChunks ? chunks : [],
        annotations,
      });
    },
  };

  const listAnnotationsTool: McpToolHandler = {
    definition: {
      name: 'council_list_annotations',
      description:
        'Retrieve persistent highlights and margin notes for a document, optionally formatted as Markdown or Zotero JSON export.',
      inputSchema: {
        type: 'object',
        properties: {
          docId: { type: 'string', description: 'Library document ID.' },
          format: {
            type: 'string',
            enum: ['json', 'markdown', 'zotero'],
            description: 'Output format: json (default), markdown, or zotero.',
          },
        },
        required: ['docId'],
        additionalProperties: false,
      },
    },
    execute: async (args) => {
      const docId = requireString(args, 'docId');
      const formatRaw = optionalString(args, 'format') ?? 'json';
      if (formatRaw !== 'json' && formatRaw !== 'markdown' && formatRaw !== 'zotero') {
        throw new McpRpcError(
          JsonRpcErrorCode.INVALID_PARAMS,
          'Invalid params: "format" must be one of "json", "markdown", or "zotero"',
        );
      }

      if (!hasLibraryDocument(docId)) {
        return toJsonToolResult({ error: `Document not found: ${docId}`, docId }, true);
      }

      const annotations = listDocumentAnnotations(docId);
      if (formatRaw === 'json') {
        return toJsonToolResult({
          docId,
          format: 'json',
          count: annotations.length,
          annotations,
        });
      }

      const exported = exportDocumentAnnotations(docId, formatRaw);
      if (!exported) {
        return toJsonToolResult({ error: `Document not found: ${docId}`, docId }, true);
      }

      return toJsonToolResult({
        docId,
        format: exported.format,
        filename: exported.filename,
        contentType: exported.contentType,
        count: annotations.length,
        content: exported.content,
        annotations,
      });
    },
  };

  const getMatrixTool: McpToolHandler = {
    definition: {
      name: 'council_get_matrix',
      description:
        'Read verified evidence extraction matrices and PRISMA 2020 screening counts for a Council research session.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Council session ID.' },
          verifiedOnly: {
            type: 'boolean',
            description: 'When true, include only human-verified cells in returned matrix rows.',
          },
        },
        required: ['sessionId'],
        additionalProperties: false,
      },
    },
    execute: async (args) => {
      const sessionId = requireString(args, 'sessionId');
      const verifiedOnly = optionalBoolean(args, 'verifiedOnly') ?? false;

      const session = loadSessionAuthoritative(sessionId);
      if (!session) {
        return toJsonToolResult({ error: `Council session not found: ${sessionId}`, sessionId }, true);
      }

      const rawMatrix = session.extractionMatrix;
      let totalCellCount = 0;
      let verifiedCellCount = 0;
      let filteredRows: ExtractionMatrixRow[] = [];

      if (rawMatrix) {
        for (const row of rawMatrix.rows) {
          const nextCells: ExtractionMatrixRow['cells'] = {};
          for (const [colId, cell] of Object.entries(row.cells)) {
            totalCellCount += 1;
            if (cell.humanVerified) {
              verifiedCellCount += 1;
            }
            if (!verifiedOnly || cell.humanVerified) {
              nextCells[colId] = cell;
            }
          }
          if (!verifiedOnly || Object.keys(nextCells).length > 0) {
            filteredRows.push({
              evidenceId: row.evidenceId,
              cells: nextCells,
            });
          }
        }
      }

      const deduplication = deduplicatePrismaRecords(session.evidence);
      const screeningRecordsMap: Record<string, PrismaStageDecisionRecord> = {};
      if (session.prismaScreening?.records) {
        for (const rec of session.prismaScreening.records) {
          const decidedAt = rec.updatedAt || session.prismaScreening.updatedAt;
          const decision = rec.decision;
          screeningRecordsMap[rec.evidenceId] = {
            evidenceId: rec.evidenceId,
            titleAbstract: {
              decision,
              reason: rec.reason || undefined,
              votes: {},
              updatedAt: decidedAt,
            },
            fullText: {
              decision: decision === 'include' ? 'include' : 'unscreened',
              votes: {},
              updatedAt: decidedAt,
            },
          };
        }
      }
      const computedPrismaCounts = computePrisma2020Counts(deduplication, screeningRecordsMap);

      return toJsonToolResult({
        sessionId: session.id,
        title: session.title,
        verifiedOnly,
        totalCellCount,
        verifiedCellCount,
        matrix: rawMatrix
          ? {
              generatedAt: rawMatrix.generatedAt,
              model: rawMatrix.model,
              columns: rawMatrix.columns,
              rows: filteredRows,
            }
          : null,
        prisma: {
          storedCounts: session.prismaScreening?.counts ?? null,
          computedCounts: computedPrismaCounts,
          inclusionCriteria: session.prismaScreening?.inclusionCriteria ?? null,
          exclusionCriteria: session.prismaScreening?.exclusionCriteria ?? null,
        },
      });
    },
  };

  const verifyClaimsTool: McpToolHandler = {
    definition: {
      name: 'council_verify_claims',
      description:
        'Run Council 3-stage NLI claim and uncited-assertion verification against session evidence, inline evidence records, and the local SQLite library.',
      inputSchema: {
        type: 'object',
        properties: {
          markdown: { type: 'string', description: 'Manuscript or claim text in Markdown.' },
          sessionId: {
            type: 'string',
            description: 'Optional Council session ID whose evidence corpus is loaded.',
          },
          evidence: {
            type: 'array',
            description: 'Optional inline evidence records keyed by id (e.g. ev-1).',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                title: { type: 'string' },
                authors: { type: 'array', items: { type: 'string' } },
                year: { type: 'number' },
                doi: { type: 'string' },
                url: { type: 'string' },
                snippet: { type: 'string' },
                retracted: { type: 'boolean' },
                retractionNote: { type: 'string' },
                epistemicTier: { type: 'integer', minimum: 1, maximum: 4 },
              },
              required: ['id', 'title'],
            },
          },
          includeUncited: {
            type: 'boolean',
            description: 'Detect and flag uncited empirical assertions (default true).',
          },
          blockTier4Sources: {
            type: 'boolean',
            description: 'Reject Tier-4 unverified/social sources deterministically (default false).',
          },
          enableLocalFastPath: {
            type: 'boolean',
            description: 'Enable deterministic local NLI fast-path before LLM escalation (default true).',
          },
          model: { type: 'string', description: 'Optional model identifier for frontier escalation.' },
        },
        required: ['markdown'],
        additionalProperties: false,
      },
    },
    execute: async (args) => {
      const markdown = requireString(args, 'markdown');
      const sessionId = optionalString(args, 'sessionId');
      const includeUncited = optionalBoolean(args, 'includeUncited') ?? true;
      const blockTier4Sources = optionalBoolean(args, 'blockTier4Sources') ?? false;
      const enableLocalFastPath = optionalBoolean(args, 'enableLocalFastPath') ?? true;
      const model = optionalString(args, 'model') ?? context.defaultModel ?? 'local-nli';

      const evidenceById = new Map<string, EvidenceRecord>();
      if (sessionId) {
        const session = loadSessionAuthoritative(sessionId);
        if (!session) {
          return toJsonToolResult(
            { error: `Council session not found: ${sessionId}`, sessionId },
            true,
          );
        }
        for (const ev of session.evidence) {
          evidenceById.set(ev.id.toLowerCase(), ev);
        }
      }

      const inlineEvidence = normalizeInlineEvidence(args.evidence);
      for (const ev of inlineEvidence) {
        evidenceById.set(ev.id.toLowerCase(), ev);
      }

      const claims = extractClaimsFromMarkdown(markdown, { includeUncited });
      const checkedAt = new Date().toISOString();

      if (claims.length === 0) {
        return toJsonToolResult({
          usedModel: model,
          summary: summarizeGranularChecks([], 0, 0),
          checks: [],
        });
      }

      const callModel = context.callModel ?? createOfflineFallbackModelCaller(model);
      const result = await runHybridClaimVerification({
        claims,
        evidenceById,
        model,
        callModel,
        auditorName: 'council-mcp-verifier',
        checkedAt,
        blockTier4Sources,
        classifyTier: (ev) => classifyEpistemicTier(ev).tier,
        chunkLoader: createLibraryChunkLoader(),
        enableLocalFastPath,
      });

      return toJsonToolResult({
        usedModel: result.usedModel,
        summary: summarizeGranularChecks(
          result.checks,
          result.fastPathResolved,
          result.llmEscalated,
        ),
        checks: result.checks,
      });
    },
  };

  const runForensicsTool: McpToolHandler = {
    definition: {
      name: 'council_run_forensics',
      description:
        'Run deterministic GRIM, Statcheck (t, F, chi2, r, z p-value recalculation), and percentage consistency forensics on manuscript text or a Council session.',
      inputSchema: {
        type: 'object',
        properties: {
          markdown: { type: 'string', description: 'Manuscript or statistical results text.' },
          sessionId: {
            type: 'string',
            description: 'Optional Council session ID to audit its report and extraction matrix.',
          },
          alpha: { type: 'number', description: 'Significance threshold alpha (default 0.05).' },
          grimItems: { type: 'integer', minimum: 1, description: 'Number of scale items for GRIM.' },
          grimTolerance: { type: 'number', description: 'GRIM rounding tolerance.' },
          pValueTolerance: { type: 'number', description: 'Statcheck p-value tolerance.' },
          percentageTolerance: { type: 'number', description: 'Percentage mismatch tolerance.' },
        },
        additionalProperties: false,
      },
    },
    execute: async (args) => {
      const markdownArg = optionalString(args, 'markdown');
      const sessionId = optionalString(args, 'sessionId');
      if (!markdownArg && !sessionId) {
        throw new McpRpcError(
          JsonRpcErrorCode.INVALID_PARAMS,
          'Invalid params: either "markdown" or "sessionId" must be provided',
        );
      }

      let markdown = markdownArg;
      let matrix = undefined;

      if (sessionId) {
        const session = loadSessionAuthoritative(sessionId);
        if (!session) {
          return toJsonToolResult(
            { error: `Council session not found: ${sessionId}`, sessionId },
            true,
          );
        }
        if (!markdown) {
          markdown = session.report?.markdown ?? '';
        }
        matrix = session.extractionMatrix;
      }

      const report = runStatisticalForensics({
        markdown,
        matrix,
        alpha: optionalNumber(args, 'alpha'),
        grimItems: optionalNumber(args, 'grimItems'),
        grimTolerance: optionalNumber(args, 'grimTolerance'),
        pValueTolerance: optionalNumber(args, 'pValueTolerance'),
        percentageTolerance: optionalNumber(args, 'percentageTolerance'),
      });

      return toJsonToolResult(report as unknown as Record<string, unknown>);
    },
  };

  const askLibraryTool: McpToolHandler = {
    definition: {
      name: 'council_ask_library',
      description:
        'Ask a grounded question over the local Council SQLite document library, returning an answer with citations and verbatim excerpts. Automatically switches to offline extractive synthesis when Air-Gap mode is active.',
      inputSchema: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'Research question to answer from indexed documents.' },
          topK: { type: 'integer', minimum: 1, maximum: 30, description: 'Maximum candidate passages to retrieve.' },
          councilId: { type: 'string', description: 'Optional council session scope.' },
          scopedDocIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional explicit document IDs to restrict retrieval.',
          },
          maxTokenBudget: {
            type: 'integer',
            minimum: 500,
            maximum: 24000,
            description: 'Context packing token budget (default 4000).',
          },
        },
        required: ['question'],
        additionalProperties: false,
      },
    },
    execute: async (args) => {
      const question = requireString(args, 'question');
      const topK = optionalNumber(args, 'topK');
      const councilId = optionalString(args, 'councilId');
      const scopedDocIds = optionalStringArray(args, 'scopedDocIds');
      const maxTokenBudget = optionalNumber(args, 'maxTokenBudget');
      const airGapActive = isAirGapEnabled();

      const askFn = context.askLibraryFn ?? askLibraryQuestion;
      const message = await askFn({
        question,
        topK: topK !== undefined ? Math.round(topK) : undefined,
        councilId,
        scopedDocIds,
        maxTokenBudget: maxTokenBudget !== undefined ? Math.round(maxTokenBudget) : undefined,
        extractiveOnly: airGapActive,
      });

      const excerpts = message.citations.map((c) => ({
        citationKey: c.citationKey,
        docId: c.docId,
        docTitle: c.docTitle,
        pageNumber: c.pageNumber,
        sectionHeading: c.sectionHeading,
        excerpt: c.quote,
        hybridScore: c.hybridScore,
      }));

      return toJsonToolResult({
        question: message.question,
        answer: message.answer,
        groundingSummary: message.groundingSummary,
        model: message.model,
        latencyMs: message.latencyMs,
        airGapActive,
        citations: message.citations,
        excerpts,
        retrievedHits: message.retrievedHits,
        packingTelemetry: message.packingTelemetry ?? null,
      });
    },
  };

  const runResearchTool: McpToolHandler = {
    definition: {
      name: 'council_run_research',
      description:
        'Start a Council research run with a mandatory USD budget cap. Disabled by default (read-only MCP mode); requires --allow-research, COUNCIL_MCP_ALLOW_RESEARCH=1, or mcp.allowResearch=true.',
      inputSchema: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'Research topic or question.' },
          maxBudgetUsd: {
            type: 'number',
            exclusiveMinimum: 0,
            description: 'Mandatory hard USD budget cap for this run (must not exceed configured MCP ceiling).',
          },
          model: { type: 'string', description: 'Optional preferred model identifier.' },
          researchMode: {
            type: 'string',
            enum: ['fast', 'deep'],
            description: 'Optional research depth mode (fast or deep).',
          },
          thinkingLevel: {
            type: 'string',
            enum: ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH'],
            description: 'Optional reasoning/thinking level.',
          },
          providerMode: {
            type: 'string',
            enum: ['auto', 'free_only', 'paid_allowed', 'local_only', 'search_mesh_only'],
            description: 'Optional search/provider routing mode.',
          },
          scopedDocIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional document IDs to scope the run.',
          },
          chatMode: {
            type: 'string',
            enum: ['auto', 'research', 'chat'],
            description: 'Optional chat routing override.',
          },
        },
        required: ['prompt', 'maxBudgetUsd'],
        additionalProperties: false,
      },
    },
    execute: async (args) => {
      if (!resolveMcpAllowResearch(context)) {
        throw new McpRpcError(
          JsonRpcErrorCode.FORBIDDEN,
          'council_run_research is disabled in read-only MCP mode. Enable via --allow-research, COUNCIL_MCP_ALLOW_RESEARCH=1, or app_settings mcp.allowResearch=true.',
          { code: 'ERR_MCP_RESEARCH_DISABLED' },
        );
      }

      const prompt = requireString(args, 'prompt');
      const maxBudgetUsd = optionalNumber(args, 'maxBudgetUsd');
      if (maxBudgetUsd === undefined || maxBudgetUsd <= 0) {
        throw new McpRpcError(
          JsonRpcErrorCode.INVALID_PARAMS,
          'Invalid params: "maxBudgetUsd" is required and must be a finite number greater than 0.',
        );
      }

      const ceiling = resolveMcpMaxBudgetUsd(context);
      if (maxBudgetUsd > ceiling) {
        throw new McpRpcError(
          JsonRpcErrorCode.INVALID_PARAMS,
          `Invalid params: "maxBudgetUsd" (${maxBudgetUsd}) exceeds the configured MCP budget ceiling (${ceiling}). Raise COUNCIL_MCP_MAX_BUDGET_USD or lower maxBudgetUsd.`,
          { code: 'ERR_MCP_BUDGET_CEILING_EXCEEDED', maxBudgetUsd, ceilingUsd: ceiling },
        );
      }

      const model = optionalString(args, 'model');
      const researchModeRaw = optionalString(args, 'researchMode');
      if (researchModeRaw !== undefined && researchModeRaw !== 'fast' && researchModeRaw !== 'deep') {
        throw new McpRpcError(
          JsonRpcErrorCode.INVALID_PARAMS,
          'Invalid params: "researchMode" must be "fast" or "deep"',
        );
      }
      const thinkingRaw = optionalString(args, 'thinkingLevel');
      const validThinking = new Set(['MINIMAL', 'LOW', 'MEDIUM', 'HIGH']);
      if (thinkingRaw !== undefined && !validThinking.has(thinkingRaw)) {
        throw new McpRpcError(
          JsonRpcErrorCode.INVALID_PARAMS,
          'Invalid params: "thinkingLevel" must be one of MINIMAL, LOW, MEDIUM, HIGH',
        );
      }
      const providerModeRaw = optionalString(args, 'providerMode');
      const validProviderModes = new Set([
        'auto',
        'free_only',
        'paid_allowed',
        'local_only',
        'search_mesh_only',
      ]);
      if (providerModeRaw !== undefined && !validProviderModes.has(providerModeRaw)) {
        throw new McpRpcError(
          JsonRpcErrorCode.INVALID_PARAMS,
          'Invalid params: unsupported "providerMode"',
        );
      }
      const chatModeRaw = optionalString(args, 'chatMode');
      if (
        chatModeRaw !== undefined &&
        chatModeRaw !== 'auto' &&
        chatModeRaw !== 'research' &&
        chatModeRaw !== 'chat'
      ) {
        throw new McpRpcError(
          JsonRpcErrorCode.INVALID_PARAMS,
          'Invalid params: "chatMode" must be "auto", "research", or "chat"',
        );
      }
      const scopedDocIds = optionalStringArray(args, 'scopedDocIds');

      const targetModel = model || context.defaultModel || 'gemini-2.5-flash';
      const targetProvider = getProviderFromModelId(targetModel);
      const targetIsStrictlyLocal = isStrictlyLocalLlmTarget(targetProvider);
      if (providerModeRaw === 'local_only' && model && !targetIsStrictlyLocal) {
        throw new McpRpcError(
          JsonRpcErrorCode.INVALID_PARAMS,
          `providerMode="local_only" cannot be combined with cloud model "${targetModel}" (${targetProvider}).`,
        );
      }
      const isLocalTarget = targetIsStrictlyLocal;

      if (isAirGapEnabled() && !isLocalTarget) {
        throw new McpRpcError(
          JsonRpcErrorCode.FORBIDDEN,
          `Air-Gap Mode is enabled and blocks cloud research model "${targetModel}" (${targetProvider}). Pass providerMode="local_only" with a local Ollama/LM Studio model or disable Air-Gap Mode.`,
          { code: 'ERR_AIR_GAP_VIOLATION', model: targetModel, provider: targetProvider },
        );
      }

      let safePrompt = prompt;
      if (!isLocalTarget) {
        try {
          const guard = applyPreEgressPiiGuard({
            provider: targetProvider,
            model: targetModel,
            systemInstruction: '',
            contents: prompt,
          });
          if (typeof guard.contents === 'string') {
            safePrompt = guard.contents;
          }
        } catch (err) {
          if (err instanceof PiiBlockedError) {
            throw new McpRpcError(JsonRpcErrorCode.FORBIDDEN, err.message, {
              code: err.code,
              statusCode: err.statusCode,
              categories: err.categories,
              findingCount: err.findingCount,
              fixHint: err.fixHint,
            });
          }
          throw err;
        }
      }

      const startParams: CouncilMcpStartResearchParams = {
        prompt: safePrompt,
        model,
        researchMode: researchModeRaw as ResearchMode | undefined,
        thinkingLevel: thinkingRaw as ThinkingLevelOption | undefined,
        providerMode: providerModeRaw as ProviderRoutingMode | undefined,
        scopedDocIds,
        chatMode: chatModeRaw as 'auto' | 'research' | 'chat' | undefined,
        budgetCapUsd: maxBudgetUsd,
      };

      const started = context.startResearchFn
        ? context.startResearchFn(startParams)
        : (() => {
            const session = startChatResearchCouncil({
              prompt: startParams.prompt,
              model: startParams.model,
              thinkingLevel: startParams.thinkingLevel,
              providerMode: startParams.providerMode,
              researchMode: startParams.researchMode,
              scopedDocIds: startParams.scopedDocIds,
              chatMode: startParams.chatMode,
              budgetCapUsd: startParams.budgetCapUsd,
            });
            updateCouncilBudgetCap(session.id, startParams.budgetCapUsd);
            const active = getActiveRunsSnapshot().find((entry) => entry.councilId === session.id);
            return { session, runId: active?.runId ?? null };
          })();

      return toJsonToolResult({
        sessionId: started.session.id,
        runId: started.runId,
        status: started.session.orchestrationStage,
        title: started.session.title,
        maxBudgetUsd,
        researchMode: started.session.researchMode ?? 'deep',
        model: started.session.defaultModel,
      });
    },
  };

  const getReportTool: McpToolHandler = {
    definition: {
      name: 'council_get_report',
      description:
        'Retrieve a Council research session report markdown, sections, citation audit status summary counts, truncation flag, and provenance metadata directly from chats.db.',
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Council session ID.' },
          includeMarkdown: { type: 'boolean', description: 'Include full report markdown (default true).' },
          includeSections: { type: 'boolean', description: 'Include structured sections (default true).' },
          includeCitations: {
            type: 'boolean',
            description: 'Include full citation check entries (default false).',
          },
        },
        required: ['sessionId'],
        additionalProperties: false,
      },
    },
    execute: async (args) => {
      const sessionId = requireString(args, 'sessionId');
      const includeMarkdown = optionalBoolean(args, 'includeMarkdown') ?? true;
      const includeSections = optionalBoolean(args, 'includeSections') ?? true;
      const includeCitations = optionalBoolean(args, 'includeCitations') ?? false;

      const session = loadSessionAuthoritative(sessionId);
      if (!session) {
        return toJsonToolResult({ error: `Council session not found: ${sessionId}`, sessionId }, true);
      }

      const evidenceById = new Map<string, EvidenceRecord>();
      let retractedEvidenceCount = 0;
      for (const ev of session.evidence) {
        evidenceById.set(ev.id.toLowerCase(), ev);
        if (ev.isRetracted) retractedEvidenceCount += 1;
      }

      const citationCounts = {
        total: session.citations.length,
        supported: 0,
        contradicted: 0,
        unsupported: 0,
        uncited: 0,
        retracted: 0,
        unaudited: 0,
      };

      for (const check of session.citations) {
        const granular = (check as Partial<GranularCitationCheck>).granularVerdict;
        const linkedEv = check.evidenceId
          ? evidenceById.get(check.evidenceId.toLowerCase())
          : undefined;
        if (granular === 'retracted' || linkedEv?.isRetracted) {
          citationCounts.retracted += 1;
          continue;
        }
        if (granular === 'uncited_claim' || !check.evidenceId) {
          citationCounts.uncited += 1;
          continue;
        }
        if (granular === 'supported' || check.verdict === 'verified') {
          citationCounts.supported += 1;
        } else if (granular === 'contradicted' || check.verdict === 'contradicted') {
          citationCounts.contradicted += 1;
        } else if (
          granular === 'unsupported' ||
          granular === 'numeric_mismatch' ||
          granular === 'scope_overclaim' ||
          check.verdict === 'unsupported' ||
          check.verdict === 'partially_supported'
        ) {
          citationCounts.unsupported += 1;
        } else {
          citationCounts.unaudited += 1;
        }
      }

      return toJsonToolResult({
        sessionId: session.id,
        title: session.title,
        status: session.status,
        orchestrationStage: session.orchestrationStage,
        truncated: Boolean(session.report?.truncated),
        truncationWarning: session.report?.truncationWarning ?? null,
        report: {
          title: session.report?.title ?? session.title,
          ...(includeMarkdown ? { markdown: session.report?.markdown ?? '' } : {}),
          wordCount: session.report?.wordCount ?? 0,
          revision: session.report?.revision ?? 0,
          updatedAt: session.report?.updatedAt ?? session.updatedAt,
          editedByUser: Boolean(session.report?.editedByUser),
          truncated: Boolean(session.report?.truncated),
          truncationWarning: session.report?.truncationWarning ?? null,
        },
        ...(includeSections ? { sections: session.sections } : {}),
        citationSummary: {
          ...citationCounts,
          retractedEvidenceCount,
          evidenceCount: session.evidence.length,
        },
        ...(includeCitations ? { citations: session.citations } : {}),
        provenance: {
          defaultModel: session.defaultModel,
          defaultThinkingLevel: session.defaultThinkingLevel,
          researchMode: session.researchMode ?? 'deep',
          providerPolicy: session.providerPolicy,
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
          boardSeq: session.boardSeq,
          evidenceCount: session.evidence.length,
          citationCount: session.citations.length,
          budgetCapUsd: session.budgetCapUsd ?? null,
          totalCostUsd: session.usageSummary?.totalCostUsd ?? null,
        },
      });
    },
  };

  const verifyClaimTool: McpToolHandler = {
    definition: {
      name: 'council_verify_claim',
      description:
        'Verify a single factual claim against session evidence, inline evidence records, and the local SQLite library, returning verdict, confidence, supporting passages, contradicting passages, and evidence IDs.',
      inputSchema: {
        type: 'object',
        properties: {
          claim: { type: 'string', description: 'Single factual claim (optionally containing [ev-N] citations).' },
          sessionId: {
            type: 'string',
            description: 'Optional Council session ID whose evidence corpus is loaded from chats.db.',
          },
          evidence: {
            type: 'array',
            description: 'Optional inline evidence records keyed by id (e.g. ev-1).',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                title: { type: 'string' },
                authors: { type: 'array', items: { type: 'string' } },
                year: { type: 'number' },
                doi: { type: 'string' },
                url: { type: 'string' },
                snippet: { type: 'string' },
                retracted: { type: 'boolean' },
                retractionNote: { type: 'string' },
                epistemicTier: { type: 'integer', minimum: 1, maximum: 4 },
              },
              required: ['id', 'title'],
            },
          },
          blockTier4Sources: {
            type: 'boolean',
            description: 'Reject Tier-4 unverified/social sources deterministically (default false).',
          },
          enableLocalFastPath: {
            type: 'boolean',
            description: 'Enable deterministic local NLI fast-path before LLM escalation (default true).',
          },
          model: { type: 'string', description: 'Optional model identifier for escalation.' },
        },
        required: ['claim'],
        additionalProperties: false,
      },
    },
    execute: async (args) => {
      const claim = requireString(args, 'claim');
      const sessionId = optionalString(args, 'sessionId');
      const blockTier4Sources = optionalBoolean(args, 'blockTier4Sources') ?? false;
      const enableLocalFastPath = optionalBoolean(args, 'enableLocalFastPath') ?? true;
      const model = optionalString(args, 'model') ?? context.defaultModel ?? 'local-nli';

      const evidenceById = new Map<string, EvidenceRecord>();
      if (sessionId) {
        const session = loadSessionAuthoritative(sessionId);
        if (!session) {
          return toJsonToolResult(
            { error: `Council session not found: ${sessionId}`, sessionId },
            true,
          );
        }
        for (const ev of session.evidence) {
          evidenceById.set(ev.id.toLowerCase(), ev);
        }
      }

      const inlineEvidence = normalizeInlineEvidence(args.evidence);
      for (const ev of inlineEvidence) {
        evidenceById.set(ev.id.toLowerCase(), ev);
      }

      let candidateMarkdown = claim;
      let extracted = extractClaimsFromMarkdown(candidateMarkdown, { includeUncited: true });
      const hasCited = extracted.some((c) => c.cited && c.evidenceId);
      if (!hasCited && evidenceById.size > 0) {
        const evTags = Array.from(evidenceById.values())
          .slice(0, 6)
          .map((ev) => `[${ev.id}]`)
          .join(' ');
        candidateMarkdown = `${claim.replace(/\s*$/, '')} ${evTags}`;
        extracted = extractClaimsFromMarkdown(candidateMarkdown, { includeUncited: false });
      }

      const checkedAt = new Date().toISOString();
      const callModel = context.callModel ?? createOfflineFallbackModelCaller(model);
      const result = await runHybridClaimVerification({
        claims: extracted,
        evidenceById,
        model,
        callModel,
        auditorName: 'council-mcp-verifier',
        checkedAt,
        blockTier4Sources,
        classifyTier: (ev) => classifyEpistemicTier(ev).tier,
        chunkLoader: createLibraryChunkLoader(),
        enableLocalFastPath,
      });

      const supportingPassages: Array<{
        evidenceId: string;
        title: string;
        excerpt: string;
        verdict: string;
        note: string;
      }> = [];
      const contradictingPassages: Array<{
        evidenceId: string;
        title: string;
        excerpt: string;
        verdict: string;
        note: string;
      }> = [];
      const matchedEvidenceIds = new Set<string>();

      for (const check of result.checks) {
        if (check.evidenceId) matchedEvidenceIds.add(check.evidenceId);
        const ev = check.evidenceId
          ? evidenceById.get(check.evidenceId.toLowerCase())
          : undefined;
        const passage = {
          evidenceId: check.evidenceId,
          title: ev?.title ?? '',
          excerpt: (ev?.fullTextExcerpt || ev?.rawSnippet || '').slice(0, 400),
          verdict: check.granularVerdict,
          note: check.auditorNote,
        };
        if (check.granularVerdict === 'supported') {
          supportingPassages.push(passage);
        } else if (
          check.granularVerdict === 'contradicted' ||
          check.granularVerdict === 'numeric_mismatch' ||
          check.granularVerdict === 'scope_overclaim'
        ) {
          contradictingPassages.push(passage);
        }
      }

      const severityOrder: Record<GranularVerdict, number> = {
        retracted: 7,
        contradicted: 6,
        numeric_mismatch: 5,
        scope_overclaim: 4,
        unsupported: 3,
        uncited_claim: 2,
        unaudited: 1,
        supported: 0,
      };
      const primaryCheck =
        result.checks.length === 0
          ? null
          : result.checks.reduce((best, current) =>
              severityOrder[current.granularVerdict] > severityOrder[best.granularVerdict]
                ? current
                : best,
            );

      return toJsonToolResult({
        claim,
        verdict: primaryCheck?.verdict ?? 'unaudited',
        granularVerdict: primaryCheck?.granularVerdict ?? 'unaudited',
        confidence: primaryCheck?.confidence ?? 0,
        verificationPath: primaryCheck?.verificationPath ?? null,
        supportingPassages,
        contradictingPassages,
        evidenceIds: Array.from(matchedEvidenceIds),
        usedModel: result.usedModel,
        checks: result.checks,
      });
    },
  };

  return [
    searchLibraryTool,
    askLibraryTool,
    getDocumentTool,
    listAnnotationsTool,
    getMatrixTool,
    getReportTool,
    verifyClaimTool,
    verifyClaimsTool,
    runForensicsTool,
    runResearchTool,
  ];
}
