import type { EvidenceRecord, ExtractionMatrixRow } from '../../src/council/types';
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

export interface CouncilMcpToolContext {
  callModel?: StructuredModelCaller;
  defaultModel?: string;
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

      const session = loadCouncilSession(sessionId);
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
        const session = loadCouncilSession(sessionId);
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
        const session = loadCouncilSession(sessionId);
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

  return [
    searchLibraryTool,
    getDocumentTool,
    listAnnotationsTool,
    getMatrixTool,
    verifyClaimsTool,
    runForensicsTool,
  ];
}
