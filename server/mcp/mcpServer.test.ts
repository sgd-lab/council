import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import type { CouncilSession } from '../../src/council/types';
import { isAirGapEnabled, resetAirGapGuardForTests } from '../airGapGuard';
import {
  closeLibraryDb,
  createDocumentAnnotation,
  setLibraryDbPathForTests,
  storeRawLibraryFile,
  upsertLibraryDocument,
} from '../libraryDb';
import { saveCouncilSession, setWorkspacesRootForTests } from '../workspaceStore';
import {
  COUNCIL_LIBRARY_DOCUMENTS_URI,
  COUNCIL_SESSIONS_URI,
  createCouncilMcpServer,
  formatStdioMessage,
  JsonRpcErrorCode,
  MCP_PROTOCOL_VERSION,
  parseMcpCliArgs,
  startCouncilMcpStdioServer,
  StdioFrameDecoder,
  type JsonRpcErrorResponse,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type JsonRpcSuccessResponse,
  type StdioFramingMode,
} from './index';

interface PipedMcpClient {
  request: (
    method: string,
    params?: Record<string, unknown>,
    id?: string | number,
  ) => Promise<JsonRpcResponse>;
  notify: (method: string, params?: Record<string, unknown>) => void;
  sendRaw: (raw: string) => Promise<JsonRpcResponse>;
  close: () => void;
}

function createPipedMcpClient(
  serverInput: PassThrough,
  serverOutput: PassThrough,
  mode: StdioFramingMode = 'content-length',
): PipedMcpClient {
  const decoder = new StdioFrameDecoder();
  const queue: JsonRpcResponse[] = [];
  const waiters: Array<(resp: JsonRpcResponse) => void> = [];
  let seq = 1;

  const onOutputData = (chunk: Buffer | string) => {
    const frames = decoder.push(chunk);
    for (const frame of frames) {
      const parsed = JSON.parse(frame.raw) as JsonRpcResponse;
      const waiter = waiters.shift();
      if (waiter) {
        waiter(parsed);
      } else {
        queue.push(parsed);
      }
    }
  };

  serverOutput.on('data', onOutputData);

  const nextResponse = (): Promise<JsonRpcResponse> => {
    const queued = queue.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('Timed out waiting for MCP JSON-RPC response'));
      }, 5000);
      waiters.push((resp) => {
        clearTimeout(timer);
        resolve(resp);
      });
    });
  };

  return {
    request: async (method, params, explicitId) => {
      const id = explicitId ?? seq++;
      const req: JsonRpcRequest = {
        jsonrpc: '2.0',
        id,
        method,
        ...(params !== undefined ? { params } : {}),
      };
      const pending = nextResponse();
      serverInput.write(formatStdioMessage(req, mode));
      return pending;
    },
    notify: (method, params) => {
      serverInput.write(
        formatStdioMessage(
          {
            jsonrpc: '2.0',
            method,
            ...(params !== undefined ? { params } : {}),
          },
          mode,
        ),
      );
    },
    sendRaw: async (raw) => {
      const pending = nextResponse();
      if (mode === 'content-length') {
        const bytes = Buffer.byteLength(raw, 'utf8');
        serverInput.write(`Content-Length: ${bytes}\r\n\r\n${raw}`);
      } else {
        serverInput.write(`${raw}\n`);
      }
      return pending;
    },
    close: () => {
      serverOutput.off('data', onOutputData);
      serverInput.end();
      serverOutput.end();
    },
  };
}

function makeFixtureSession(sessionId: string): CouncilSession {
  const now = '2026-12-13T12:00:00.000Z';
  return {
    id: sessionId,
    title: 'Solid-State Electrolyte Meta-Review',
    researchBrief: 'Evaluate ionic conductivity and clinical trial statistical integrity.',
    status: 'active',
    orchestrationStage: 'done',
    createdAt: now,
    updatedAt: now,
    defaultModel: 'gemini-2.5-pro',
    defaultThinkingLevel: 'MEDIUM',
    boardSeq: 3,
    channels: [],
    members: [],
    board: [],
    sections: [],
    evidence: [
      {
        id: 'ev-1',
        provider: 'openalex',
        query: 'sulfide solid state electrolytes',
        title: 'Sulfide Solid-State Electrolytes 2026',
        authors: ['Ada Lovelace', 'Grace Hopper'],
        publicationYear: 2026,
        venue: 'Nature Energy',
        doi: '10.1038/s41560-026-00001-x',
        url: 'https://doi.org/10.1038/s41560-026-00001-x',
        rawSnippet:
          'Sulfide electrolytes achieved 25 mS/cm room-temperature ionic conductivity with zero dendrite penetration across 500 cycles.',
        fullTextExcerpt:
          'Sulfide electrolytes achieved 25 mS/cm room-temperature ionic conductivity with zero dendrite penetration across 500 cycles.',
        extractedFacts: ['25 mS/cm room-temperature ionic conductivity'],
        retrievedBy: 'scout',
        retrievedAt: now,
      },
      {
        id: 'ev-2',
        provider: 'openalex',
        query: 'retracted battery claims',
        title: 'Retracted Battery Claims Study',
        authors: ['John Doe'],
        publicationYear: 2024,
        venue: 'Journal of Example Science',
        doi: '10.1000/retracted-2024',
        url: 'https://doi.org/10.1000/retracted-2024',
        rawSnippet: 'Claimed 99% efficiency under unverified conditions.',
        extractedFacts: [],
        retrievedBy: 'scout',
        retrievedAt: now,
        isRetracted: true,
        retractionNote: 'Data fabrication confirmed by editorial board',
      },
    ],
    citations: [],
    chat: [],
    report: {
      title: 'Solid-State Electrolyte Meta-Review',
      markdown:
        'In the randomized trial (N = 10, M = 3.45), the group difference was significant, t(28) = 2.45, p = 0.001.',
      updatedAt: now,
      revision: 1,
      wordCount: 20,
    },
    extractionMatrix: {
      generatedAt: now,
      model: 'gemini-2.5-pro',
      columns: [
        { id: 'conductivity', label: 'Ionic Conductivity', description: 'Room temp conductivity' },
        { id: 'sample_size', label: 'Sample Size', description: 'Cycles or N' },
      ],
      rows: [
        {
          evidenceId: 'ev-1',
          cells: {
            conductivity: {
              value: '25 mS/cm',
              quote: 'achieved 25 mS/cm room-temperature ionic conductivity',
              confidence: 'high',
              humanVerified: true,
              sourcePage: 1,
            },
            sample_size: {
              value: '500 cycles',
              confidence: 'medium',
              humanVerified: false,
            },
          },
        },
      ],
    },
    view: {
      version: 1,
      as_of_seq: 3,
      updated_at: now,
      goal: {
        title: 'Solid-State Electrolyte Meta-Review',
        line: 'Evaluate ionic conductivity and clinical trial statistical integrity.',
      },
      headline: 'Ready',
      running_summary: 'Review complete.',
      phase: { label: 'Done', index: 4, total: 4 },
      threads: [],
      workstreams: [],
      attention: [],
      milestones: [],
      risks: [],
      now: {},
    },
    prefs: [],
    monitor: {
      cronActive: false,
      dormant: true,
      intervalSeconds: 30,
      tickCount: 0,
      quietTicks: 0,
      lastTickAt: null,
      lastStallSignature: null,
      alertsForCurrentStall: 0,
      ticksSinceLastAlert: 0,
      repingedMembers: [],
    },
    providerPolicy: {
      mode: 'auto',
      enabledProviders: ['openalex'],
      fallbackToGoogleSearch: false,
    },
    prismaScreening: {
      inclusionCriteria: 'Peer-reviewed solid-state battery studies',
      exclusionCriteria: 'Retracted or non-empirical reports',
      records: [
        {
          evidenceId: 'ev-1',
          decision: 'include',
          reason: 'Meets inclusion criteria',
          updatedAt: now,
        },
        {
          evidenceId: 'ev-2',
          decision: 'exclude',
          reason: 'Retracted study',
          updatedAt: now,
        },
      ],
      counts: {
        identified: 2,
        deduplicated: 2,
        screened: 2,
        excluded: 1,
        included: 1,
        maybe: 0,
        unscreened: 0,
      },
      updatedAt: now,
    },
  };
}

function withIsolatedCouncilEnv(fn: (tmpDir: string) => Promise<void>) {
  return async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-mcp-test-'));
    const workspacesDir = path.join(tmpDir, 'workspaces');
    const dbPath = path.join(workspacesDir, 'library.db');
    setWorkspacesRootForTests(workspacesDir);
    setLibraryDbPathForTests(dbPath);
    try {
      await fn(tmpDir);
    } finally {
      resetAirGapGuardForTests();
      closeLibraryDb();
      setLibraryDbPathForTests(null);
      setWorkspacesRootForTests(null);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };
}

function assertSuccess(resp: JsonRpcResponse): JsonRpcSuccessResponse {
  assert.equal(resp.jsonrpc, '2.0');
  assert.ok('result' in resp, `Expected success response, got error: ${JSON.stringify(resp)}`);
  return resp;
}

function assertError(resp: JsonRpcResponse, expectedCode: number): JsonRpcErrorResponse {
  assert.equal(resp.jsonrpc, '2.0');
  assert.ok('error' in resp, `Expected error response, got result: ${JSON.stringify(resp)}`);
  assert.equal(resp.error.code, expectedCode);
  return resp;
}

describe('Council MCP JSON-RPC 2.0 Server', () => {
  it(
    'completes Content-Length handshake, tools/list, all 6 tools/call, and resources/list+read end-to-end',
    withIsolatedCouncilEnv(async () => {
      const sessionId = 'mcp-e2e-session';
      saveCouncilSession(makeFixtureSession(sessionId));

      const rawBytes = Buffer.from('Sulfide solid-state electrolyte dataset', 'utf8');
      const stored = storeRawLibraryFile(rawBytes, 'sulfide-2026.pdf');
      const doc = upsertLibraryDocument({
        sha256: stored.sha256,
        filename: 'sulfide-2026.pdf',
        filePath: stored.relativePath,
        title: 'Sulfide Solid-State Electrolytes 2026',
        authors: ['Ada Lovelace', 'Grace Hopper'],
        year: 2026,
        venue: 'Nature Energy',
        doi: '10.1038/s41560-026-00001-x',
        kind: 'pdf',
        mimeType: 'application/pdf',
        sizeBytes: rawBytes.length,
        tags: ['solid-state', 'electrolytes'],
        councilId: sessionId,
        pages: [
          {
            pageNumber: 1,
            heading: 'Ionic Conductivity',
            text: 'Sulfide electrolytes achieved 25 mS/cm room-temperature ionic conductivity with zero dendrite penetration across 500 cycles.',
            wordCount: 16,
            width: 612,
            height: 792,
          },
        ],
        chunks: [
          {
            id: 'chunk-sulfide-1',
            docId: 'pending',
            docTitle: 'Sulfide Solid-State Electrolytes 2026',
            pageNumber: 1,
            sectionHeading: 'Ionic Conductivity',
            chunkIndex: 0,
            text: 'Sulfide electrolytes achieved 25 mS/cm room-temperature ionic conductivity with zero dendrite penetration across 500 cycles.',
            tokenEstimate: 22,
            charStart: 0,
            charEnd: 125,
          },
        ],
      });

      createDocumentAnnotation(doc.id, {
        page: 1,
        rects: [{ x: 0.1, y: 0.2, w: 0.6, h: 0.05, page: 1 }],
        quote: 'achieved 25 mS/cm room-temperature ionic conductivity',
        note: 'Key benchmark value for solid-state cells',
        color: 'yellow',
        tags: ['benchmark'],
      });

      const server = createCouncilMcpServer();
      const input = new PassThrough();
      const output = new PassThrough();
      const detach = server.attachStreams(input, output);
      const client = createPipedMcpClient(input, output, 'content-length');

      try {
        const initResp = assertSuccess(
          await client.request('initialize', {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: {},
            clientInfo: { name: 'claude-desktop-test', version: '1.0.0' },
          }),
        );
        const initResult = initResp.result as {
          protocolVersion: string;
          capabilities: { tools?: unknown; resources?: unknown };
          serverInfo: { name: string; version: string };
        };
        assert.equal(initResult.protocolVersion, MCP_PROTOCOL_VERSION);
        assert.equal(initResult.serverInfo.name, 'council-mcp');
        assert.ok(initResult.capabilities.tools);
        assert.ok(initResult.capabilities.resources);

        client.notify('notifications/initialized');
        const pingResp = assertSuccess(await client.request('ping'));
        assert.deepEqual(pingResp.result, {});
        assert.equal(server.isInitialized(), true);
        assert.equal(server.getClientInfo()?.name, 'claude-desktop-test');

        const toolsListResp = assertSuccess(await client.request('tools/list'));
        const listedTools = (toolsListResp.result as { tools: Array<{ name: string }> }).tools;
        const toolNames = listedTools.map((t) => t.name).sort();
        assert.deepEqual(toolNames, [
          'council_ask_library',
          'council_get_document',
          'council_get_matrix',
          'council_get_report',
          'council_list_annotations',
          'council_run_forensics',
          'council_run_research',
          'council_search_library',
          'council_verify_claim',
          'council_verify_claims',
        ]);

        const searchResp = assertSuccess(
          await client.request('tools/call', {
            name: 'council_search_library',
            arguments: { query: 'sulfide ionic conductivity 25 mS/cm', topK: 5 },
          }),
        );
        const searchPayload = JSON.parse(
          (searchResp.result as { content: Array<{ text: string }> }).content[0].text,
        ) as { hitCount: number; hits: Array<{ docId: string; text: string }> };
        assert.ok(searchPayload.hitCount >= 1);
        assert.equal(searchPayload.hits[0].docId, doc.id);

        const docResp = assertSuccess(
          await client.request('tools/call', {
            name: 'council_get_document',
            arguments: { docId: doc.id },
          }),
        );
        const docPayload = JSON.parse(
          (docResp.result as { content: Array<{ text: string }> }).content[0].text,
        ) as {
          document: { id: string; title: string };
          pages: Array<{ pageNumber: number }>;
          chunks: Array<{ id: string }>;
          annotations: Array<{ quote: string }>;
        };
        assert.equal(docPayload.document.id, doc.id);
        assert.equal(docPayload.pages.length, 1);
        assert.equal(docPayload.chunks.length, 1);
        assert.equal(docPayload.annotations.length, 1);
        assert.match(docPayload.annotations[0].quote, /25 mS\/cm/);

        const annMdResp = assertSuccess(
          await client.request('tools/call', {
            name: 'council_list_annotations',
            arguments: { docId: doc.id, format: 'markdown' },
          }),
        );
        const annMdPayload = JSON.parse(
          (annMdResp.result as { content: Array<{ text: string }> }).content[0].text,
        ) as { format: string; count: number; content: string };
        assert.equal(annMdPayload.format, 'markdown');
        assert.equal(annMdPayload.count, 1);
        assert.match(annMdPayload.content, /Key benchmark value/);

        const annZoteroResp = assertSuccess(
          await client.request('tools/call', {
            name: 'council_list_annotations',
            arguments: { docId: doc.id, format: 'zotero' },
          }),
        );
        const annZoteroPayload = JSON.parse(
          (annZoteroResp.result as { content: Array<{ text: string }> }).content[0].text,
        ) as { format: string; content: string };
        assert.equal(annZoteroPayload.format, 'zotero');
        const zoteroExport = JSON.parse(annZoteroPayload.content) as {
          format: string;
          items: Array<{ itemType: string }>;
        };
        assert.equal(zoteroExport.format, 'zotero');
        assert.equal(zoteroExport.items.length, 1);
        assert.equal(zoteroExport.items[0].itemType, 'annotation');

        const matrixResp = assertSuccess(
          await client.request('tools/call', {
            name: 'council_get_matrix',
            arguments: { sessionId, verifiedOnly: true },
          }),
        );
        const matrixPayload = JSON.parse(
          (matrixResp.result as { content: Array<{ text: string }> }).content[0].text,
        ) as {
          totalCellCount: number;
          verifiedCellCount: number;
          matrix: { rows: Array<{ cells: Record<string, { value: string }> }> };
          prisma: {
            computedCounts: {
              identified: number;
              duplicatesRemoved: number;
              unscreenedCount: number;
              recordsScreened: number;
              studiesIncluded: number;
              recordsExcludedTitleAbstract: number;
            };
          };
        };
        assert.equal(matrixPayload.totalCellCount, 2);
        assert.equal(matrixPayload.verifiedCellCount, 1);
        assert.deepEqual(Object.keys(matrixPayload.matrix.rows[0].cells), ['conductivity']);
        assert.equal(matrixPayload.prisma.computedCounts.identified, 2);
        assert.equal(matrixPayload.prisma.computedCounts.duplicatesRemoved, 0);
        assert.equal(matrixPayload.prisma.computedCounts.unscreenedCount, 0);
        assert.equal(matrixPayload.prisma.computedCounts.recordsScreened, 2);
        assert.equal(matrixPayload.prisma.computedCounts.studiesIncluded, 1);
        assert.equal(matrixPayload.prisma.computedCounts.recordsExcludedTitleAbstract, 1);

        const verifyMarkdown = [
          '## Findings',
          'Sulfide electrolytes achieved 25 mS/cm room-temperature ionic conductivity with zero dendrite penetration across 500 cycles [ev-1].',
          'Retracted study claimed 99% efficiency [ev-2].',
          'Global lithium demand increased by 42% in 2025 across major grid markets.',
        ].join('\n\n');

        const verifyResp = assertSuccess(
          await client.request('tools/call', {
            name: 'council_verify_claims',
            arguments: {
              markdown: verifyMarkdown,
              sessionId,
              includeUncited: true,
            },
          }),
        );
        const verifyPayload = JSON.parse(
          (verifyResp.result as { content: Array<{ text: string }> }).content[0].text,
        ) as {
          summary: {
            totalClaims: number;
            supported: number;
            retracted: number;
            uncited_claim: number;
          };
          checks: Array<{ evidenceId: string; granularVerdict: string }>;
        };
        assert.equal(verifyPayload.summary.totalClaims, 3);
        assert.equal(verifyPayload.summary.supported, 1);
        assert.equal(verifyPayload.summary.retracted, 1);
        assert.equal(verifyPayload.summary.uncited_claim, 1);

        const forensicsResp = assertSuccess(
          await client.request('tools/call', {
            name: 'council_run_forensics',
            arguments: { sessionId },
          }),
        );
        const forensicsPayload = JSON.parse(
          (forensicsResp.result as { content: Array<{ text: string }> }).content[0].text,
        ) as {
          summary: {
            grimChecks: number;
            grimInconsistencies: number;
            statcheckTests: number;
            statcheckPMismatches: number;
          };
        };
        assert.ok(forensicsPayload.summary.grimChecks >= 1);
        assert.ok(forensicsPayload.summary.grimInconsistencies >= 1);
        assert.ok(forensicsPayload.summary.statcheckTests >= 1);
        assert.ok(forensicsPayload.summary.statcheckPMismatches >= 1);

        const resourcesListResp = assertSuccess(await client.request('resources/list'));
        const resources = (
          resourcesListResp.result as { resources: Array<{ uri: string }> }
        ).resources;
        assert.deepEqual(
          resources.map((r) => r.uri),
          [COUNCIL_LIBRARY_DOCUMENTS_URI, COUNCIL_SESSIONS_URI],
        );

        const docsResResp = assertSuccess(
          await client.request('resources/read', { uri: COUNCIL_LIBRARY_DOCUMENTS_URI }),
        );
        const docsResText = (
          docsResResp.result as { contents: Array<{ uri: string; text: string }> }
        ).contents[0].text;
        const docsResJson = JSON.parse(docsResText) as {
          totalCount: number;
          documents: Array<{ id: string }>;
        };
        assert.equal(docsResJson.totalCount, 1);
        assert.equal(docsResJson.documents[0].id, doc.id);

        const sessionsResResp = assertSuccess(
          await client.request('resources/read', { uri: COUNCIL_SESSIONS_URI }),
        );
        const sessionsResText = (
          sessionsResResp.result as { contents: Array<{ uri: string; text: string }> }
        ).contents[0].text;
        const sessionsResJson = JSON.parse(sessionsResText) as {
          totalCount: number;
          sessions: Array<{ id: string }>;
        };
        assert.equal(sessionsResJson.totalCount, 1);
        assert.equal(sessionsResJson.sessions[0].id, sessionId);
      } finally {
        client.close();
        detach();
      }
    }),
  );

  it(
    'supports NDJSON framing, chunked Content-Length streams, and structured JSON-RPC 2.0 error codes',
    withIsolatedCouncilEnv(async () => {
      const server = createCouncilMcpServer();
      const input = new PassThrough();
      const output = new PassThrough();
      const detach = server.attachStreams(input, output);
      const client = createPipedMcpClient(input, output, 'ndjson');

      try {
        const parseErr = assertError(await client.sendRaw('{not-valid-json'), JsonRpcErrorCode.PARSE_ERROR);
        assert.equal(parseErr.id, null);

        const invalidReq = assertError(
          await client.sendRaw(JSON.stringify({ jsonrpc: '1.0', id: 10, method: 'ping' })),
          JsonRpcErrorCode.INVALID_REQUEST,
        );
        assert.equal(invalidReq.id, 10);

        const methodNotFound = assertError(
          await client.request('nonexistent/method', {}, 11),
          JsonRpcErrorCode.METHOD_NOT_FOUND,
        );
        assert.equal(methodNotFound.id, 11);

        assertError(
          await client.request('tools/call', { name: 'unknown_tool', arguments: {} }, 12),
          JsonRpcErrorCode.INVALID_PARAMS,
        );

        assertError(
          await client.request('tools/call', { name: 'council_search_library', arguments: {} }, 13),
          JsonRpcErrorCode.INVALID_PARAMS,
        );

        assertError(
          await client.request('resources/read', { uri: 'council://unknown/resource' }, 14),
          JsonRpcErrorCode.INVALID_PARAMS,
        );

        const chunkedPing = formatStdioMessage(
          { jsonrpc: '2.0', id: 'chunked-1', method: 'ping' },
          'content-length',
        );
        const half = Math.floor(chunkedPing.length / 2);
        const decoder = new StdioFrameDecoder();
        const firstHalf = decoder.push(chunkedPing.slice(0, half));
        assert.equal(firstHalf.length, 0);
        const secondHalf = decoder.push(chunkedPing.slice(half));
        assert.equal(secondHalf.length, 1);
        assert.equal(secondHalf[0].mode, 'content-length');
        const parsedChunked = await server.handleRawMessage(secondHalf[0].raw);
        assert.ok(parsedChunked && 'result' in parsedChunked);
        assert.equal(parsedChunked.id, 'chunked-1');
      } finally {
        client.close();
        detach();
      }
    }),
  );

  it(
    'parses CLI flags and boots startCouncilMcpStdioServer with --workspace and --air-gap',
    withIsolatedCouncilEnv(async (tmpDir) => {
      const wsDir = path.join(tmpDir, 'cli-ws');
      const parsed = parseMcpCliArgs(['--air-gap', '--workspace', wsDir, '--framing=ndjson']);
      assert.equal(parsed.airGap, true);
      assert.equal(parsed.workspacePath, path.resolve(wsDir));
      assert.equal(parsed.framing, 'ndjson');

      const input = new PassThrough();
      const output = new PassThrough();
      const started = startCouncilMcpStdioServer(
        ['--air-gap', `--workspace=${wsDir}`, '--framing=ndjson'],
        { input, output },
      );
      const client = createPipedMcpClient(input, output, 'ndjson');

      try {
        assert.equal(isAirGapEnabled(), true);
        const resp = assertSuccess(await client.request('ping', {}, 'cli-1'));
        assert.deepEqual(resp.result, {});
      } finally {
        client.close();
        started.detach();
      }
    }),
  );

  it('decodes multi-chunk NDJSON, split Content-Length headers, multi-byte UTF-8, and mixed frames in O(N)', () => {
    const decoder = new StdioFrameDecoder({ maxFrameBytes: 2 * 1024 * 1024 });

    // 1. Split Content-Length prefix ("Content-" + "Length: ...") and split \r\n\r\n separator + multi-byte UTF-8
    const utf8Body = JSON.stringify({
      jsonrpc: '2.0',
      id: 'utf8-1',
      method: 'ping',
      params: { text: '🔬 研究データ naïve café '.repeat(200) },
    });
    const utf8ByteLen = Buffer.byteLength(utf8Body, 'utf8');
    const clBuf = Buffer.from(`Content-Length: ${utf8ByteLen}\r\n\r\n${utf8Body}`, 'utf8');

    const clFrames = [];
    // Feed in 7-byte slices to split header keyword, CRLF separator, and multi-byte UTF-8 codepoints
    for (let off = 0; off < clBuf.length; off += 7) {
      clFrames.push(...decoder.push(clBuf.subarray(off, off + 7)));
    }
    assert.equal(clFrames.length, 1);
    assert.equal(clFrames[0].mode, 'content-length');
    assert.equal(clFrames[0].raw, utf8Body);
    assert.equal(decoder.getBufferedBytes(), 0);

    // 2. Leading blank lines + multiple NDJSON frames in a single chunk + trailing partial flushed
    const nd1 = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' });
    const nd2 = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping', params: { big: 'x'.repeat(32_768) } });
    const nd3 = JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'ping' });
    const ndStream = Buffer.from(`\r\n\n${nd1}\r\n${nd2}\n${nd3}`, 'utf8');

    const ndFrames = [];
    for (let off = 0; off < ndStream.length; off += 257) {
      ndFrames.push(...decoder.push(ndStream.subarray(off, off + 257)));
    }
    ndFrames.push(...decoder.flushRemaining());

    assert.equal(ndFrames.length, 3);
    assert.equal(ndFrames[0].mode, 'ndjson');
    assert.equal(ndFrames[0].raw, nd1);
    assert.equal(ndFrames[1].raw, nd2);
    assert.equal(ndFrames[2].raw, nd3);
    assert.equal(decoder.getBufferedBytes(), 0);
  });
});
