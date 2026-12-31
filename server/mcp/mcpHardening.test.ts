import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import express from 'express';
import type { CouncilSession } from '../../src/council/types';
import { isAirGapEnabled, resetAirGapGuardForTests } from '../airGapGuard';
import { closeChatsDb, loadCouncilSessionFromDb, saveCouncilSessionToDb, setAppSetting } from '../chatsDb';
import { PiiBlockedError } from '../engine/piiScanner';
import {
  closeLibraryDb,
  setLibraryDbPathForTests,
  storeRawLibraryFile,
  upsertLibraryDocument,
} from '../libraryDb';
import { PRIVACY_SETTING_KEYS } from '../privacySettings';
import { createMcpRouter, timingSafeBearerMatch } from '../routes/mcpRoutes';
import { setWorkspacesRootForTests } from '../workspaceStore';
import {
  CouncilMcpServer,
  createCouncilMcpServer,
  DEFAULT_MAX_FRAME_BYTES,
  formatStdioMessage,
  JsonRpcErrorCode,
  McpFrameTooLargeError,
  McpRateLimiter,
  McpRateLimitError,
  parseMcpCliArgs,
  startCouncilMcpStdioServer,
  StdioFrameDecoder,
  type JsonRpcResponse,
} from './index';

function withIsolatedEnv(fn: (tmpDir: string, workspacesDir: string) => Promise<void>) {
  return async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-mcp-hardening-'));
    const workspacesDir = path.join(tmpDir, 'workspaces');
    const prevAllowResearch = process.env.COUNCIL_MCP_ALLOW_RESEARCH;
    const prevMaxBudget = process.env.COUNCIL_MCP_MAX_BUDGET_USD;
    const prevHttp = process.env.COUNCIL_MCP_HTTP;
    const prevToken = process.env.COUNCIL_MCP_TOKEN;
    const prevApiToken = process.env.COUNCIL_API_TOKEN;
    delete process.env.COUNCIL_MCP_ALLOW_RESEARCH;
    delete process.env.COUNCIL_MCP_MAX_BUDGET_USD;
    delete process.env.COUNCIL_MCP_HTTP;
    delete process.env.COUNCIL_MCP_TOKEN;
    delete process.env.COUNCIL_API_TOKEN;

    setWorkspacesRootForTests(workspacesDir);
    setLibraryDbPathForTests(path.join(workspacesDir, 'library.db'));
    try {
      await fn(tmpDir, workspacesDir);
    } finally {
      if (prevAllowResearch === undefined) delete process.env.COUNCIL_MCP_ALLOW_RESEARCH;
      else process.env.COUNCIL_MCP_ALLOW_RESEARCH = prevAllowResearch;
      if (prevMaxBudget === undefined) delete process.env.COUNCIL_MCP_MAX_BUDGET_USD;
      else process.env.COUNCIL_MCP_MAX_BUDGET_USD = prevMaxBudget;
      if (prevHttp === undefined) delete process.env.COUNCIL_MCP_HTTP;
      else process.env.COUNCIL_MCP_HTTP = prevHttp;
      if (prevToken === undefined) delete process.env.COUNCIL_MCP_TOKEN;
      else process.env.COUNCIL_MCP_TOKEN = prevToken;
      if (prevApiToken === undefined) delete process.env.COUNCIL_API_TOKEN;
      else process.env.COUNCIL_API_TOKEN = prevApiToken;

      resetAirGapGuardForTests();
      closeChatsDb();
      closeLibraryDb();
      setLibraryDbPathForTests(null);
      setWorkspacesRootForTests(null);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };
}

function makeRichSession(sessionId: string): CouncilSession {
  const now = '2026-12-21T10:00:00.000Z';
  return {
    id: sessionId,
    title: 'Perovskite Durability Synthesis',
    researchBrief: 'Compare T80 lifetime benchmarks across encapsulation architectures.',
    status: 'active',
    orchestrationStage: 'done',
    createdAt: now,
    updatedAt: now,
    defaultModel: 'gemini-2.5-pro',
    defaultThinkingLevel: 'MEDIUM',
    researchMode: 'deep',
    budgetCapUsd: 2.5,
    boardSeq: 12,
    channels: [],
    members: [],
    board: [],
    sections: [
      {
        slug: 'findings',
        title: 'Findings',
        owner: 'author',
        order: 1,
        wordCount: 9,
        revision: 1,
        status: 'verified',
        content: 'Glass-glass encapsulation achieved T80 = 1,200 hours [ev-1].',
        updatedAt: now,
        evidenceIds: ['ev-1'],
      },
    ],
    evidence: [
      {
        id: 'ev-1',
        provider: 'openalex',
        query: 'perovskite T80 glass encapsulation',
        title: 'Glass-Glass Encapsulated Perovskites 2026',
        authors: ['Marie Curie'],
        publicationYear: 2026,
        venue: 'Joule',
        doi: '10.1016/j.joule.2026.01.001',
        url: 'https://doi.org/10.1016/j.joule.2026.01.001',
        rawSnippet: 'Glass-glass encapsulation achieved T80 lifetime of 1,200 hours under 85C/85% RH damp heat.',
        fullTextExcerpt: 'Glass-glass encapsulation achieved T80 lifetime of 1,200 hours under 85C/85% RH damp heat.',
        extractedFacts: ['T80 lifetime of 1,200 hours'],
        retrievedBy: 'scout',
        retrievedAt: now,
      },
      {
        id: 'ev-2',
        provider: 'openalex',
        query: 'retracted polymer study',
        title: 'Retracted Polymer Barrier Paper',
        authors: ['Alex Doe'],
        publicationYear: 2024,
        url: 'https://example.org/ev-2',
        rawSnippet: 'Claimed 5,000 hours stability.',
        extractedFacts: [],
        retrievedBy: 'scout',
        retrievedAt: now,
        isRetracted: true,
        retractionNote: 'Fabricated aging curves',
      },
    ],
    citations: [
      {
        id: 'c-1',
        sectionSlug: 'findings',
        claimText: 'T80 = 1,200 hours',
        evidenceId: 'ev-1',
        verdict: 'verified',
        auditor: 'auditor',
        auditorNote: 'Exact match',
        checkedAt: now,
      },
      {
        id: 'c-2',
        sectionSlug: 'findings',
        claimText: 'Achieved 5,000 hours',
        evidenceId: 'ev-2',
        verdict: 'verified',
        auditor: 'auditor',
        auditorNote: 'Linked to retracted source',
        checkedAt: now,
      },
      {
        id: 'c-3',
        sectionSlug: 'findings',
        claimText: 'Contradicted claim',
        evidenceId: 'ev-1',
        verdict: 'contradicted',
        auditor: 'auditor',
        auditorNote: 'Conflicts with table 2',
        checkedAt: now,
      },
      {
        id: 'c-4',
        sectionSlug: 'findings',
        claimText: 'Unsupported claim',
        evidenceId: 'ev-1',
        verdict: 'unsupported',
        auditor: 'auditor',
        auditorNote: 'Missing support',
        checkedAt: now,
      },
      {
        id: 'c-5',
        sectionSlug: 'findings',
        claimText: 'Uncited assertion',
        evidenceId: '',
        verdict: 'unsupported',
        auditor: 'auditor',
        auditorNote: 'No citation',
        checkedAt: now,
      },
      {
        id: 'c-6',
        sectionSlug: 'findings',
        claimText: 'Pending claim',
        evidenceId: 'ev-1',
        verdict: 'pending',
        auditor: 'auditor',
        auditorNote: 'Not yet checked',
        checkedAt: now,
      },
    ],
    chat: [],
    report: {
      title: 'Perovskite Durability Synthesis',
      markdown: '## Findings\nGlass-glass encapsulation achieved T80 = 1,200 hours [ev-1].',
      updatedAt: now,
      revision: 4,
      wordCount: 9,
      truncated: true,
      truncationWarning: 'Output reached max tokens during final appendix.',
    },
    view: {
      version: 1,
      as_of_seq: 12,
      updated_at: now,
      goal: { title: 'Perovskite Durability Synthesis', line: 'Compare T80 lifetime benchmarks.' },
      headline: 'Done',
      running_summary: 'Summary',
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
  };
}

function startTestHttpServer(app: express.Express): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise<void>((res, rej) => {
            server.close((err) => (err ? rej(err) : res()));
          }),
      });
    });
  });
}

describe('MCP Hardening, HTTP Auth, Rate Limits & New Tools (WS6)', () => {
  it('rejects oversized stdio frames (>16 MB) cleanly without OOM and recovers for subsequent frames', async () => {
    const decoder = new StdioFrameDecoder();
    assert.equal(decoder.maxFrameBytes, DEFAULT_MAX_FRAME_BYTES);

    // Declared Content-Length above 16 MB is rejected immediately without buffering the body.
    assert.throws(
      () => decoder.push(`Content-Length: ${DEFAULT_MAX_FRAME_BYTES + 1024}\r\n\r\n`),
      (err: unknown) => err instanceof McpFrameTooLargeError && err.code === JsonRpcErrorCode.FRAME_TOO_LARGE,
    );
    assert.equal(decoder.getBufferedBytes(), 0);

    // Actual chunk larger than 16 MB + header cap is rejected before Buffer.concat.
    const smallDecoder = new StdioFrameDecoder({ maxFrameBytes: 512, maxHeaderBytes: 256 });
    assert.throws(
      () => smallDecoder.push(Buffer.alloc(1024, 0x41)),
      (err: unknown) => err instanceof McpFrameTooLargeError && err.code === JsonRpcErrorCode.FRAME_TOO_LARGE,
    );
    assert.equal(smallDecoder.getBufferedBytes(), 0);

    // Oversized stream frame over attachStreams emits structured JSON-RPC error and stays alive.
    const server = new CouncilMcpServer({ maxFrameBytes: 512, maxHeaderBytes: 256 });
    const input = new PassThrough();
    const output = new PassThrough();
    const detach = server.attachStreams(input, output, { framing: 'ndjson' });

    const outChunks: string[] = [];
    output.on('data', (c) => outChunks.push(c.toString('utf8')));

    input.write(`${'x'.repeat(600)}\n`);
    input.write(formatStdioMessage({ jsonrpc: '2.0', id: 'after-dos', method: 'ping' }, 'ndjson'));
    await new Promise((r) => setTimeout(r, 40));

    detach();
    const lines = outChunks.join('').trim().split('\n').map((l) => JSON.parse(l) as JsonRpcResponse);
    assert.equal(lines.length, 2);
    assert.ok('error' in lines[0]);
    assert.equal(lines[0].error.code, JsonRpcErrorCode.FRAME_TOO_LARGE);
    assert.ok('result' in lines[1]);
    assert.equal(lines[1].id, 'after-dos');
  });

  it('enforces per-client RPM, per-tool RPM, and concurrency caps', async () => {
    let nowMs = 10_000;
    const limiter = new McpRateLimiter({
      maxRpm: 3,
      maxConcurrency: 2,
      toolMaxRpm: { council_run_research: 1 },
      windowMs: 60_000,
      now: () => nowMs,
    });

    const l1 = limiter.acquire('client-a', 'council_run_research');
    // Per-tool limit blocks second research call even though client RPM has headroom.
    assert.throws(
      () => limiter.acquire('client-a', 'council_run_research'),
      (err: unknown) => err instanceof McpRateLimitError && err.scope === 'tool',
    );
    const l2 = limiter.acquire('client-a', 'council_search_library');
    // Max concurrency (2) blocks third concurrent call.
    assert.throws(
      () => limiter.acquire('client-b', 'council_search_library'),
      (err: unknown) => err instanceof McpRateLimitError && err.scope === 'concurrency',
    );

    l1.release();
    l2.release();

    const l3 = limiter.acquire('client-a', 'council_search_library');
    l3.release();
    // Client RPM (3) exhausted on 4th call within window.
    assert.throws(
      () => limiter.acquire('client-a', 'council_search_library'),
      (err: unknown) => err instanceof McpRateLimitError && err.scope === 'client',
    );

    // After sliding window passes, client can call again.
    nowMs += 60_001;
    const l4 = limiter.acquire('client-a', 'council_search_library');
    l4.release();

    const stats = limiter.getStats();
    assert.equal(stats.totalAllowed, 4);
    assert.equal(stats.totalRejected, 3);
    assert.equal(stats.activeCalls, 0);
  });

  it(
    'enforces HTTP /api/mcp opt-in gating, fail-closed timing-safe Bearer auth, rate limits, and payload limits',
    withIsolatedEnv(async () => {
      assert.equal(timingSafeBearerMatch('secret-123', 'secret-123'), true);
      assert.equal(timingSafeBearerMatch('secret-124', 'secret-123'), false);
      assert.equal(timingSafeBearerMatch('short', 'secret-123'), false);
      assert.equal(timingSafeBearerMatch('', 'secret-123'), false);

      // 1) Disabled by default -> 403
      const disabledApp = express();
      disabledApp.use(express.json({ limit: '2mb' }));
      disabledApp.use(createMcpRouter({ httpEnabled: false, mcpToken: 'tok-xyz' }));
      const disabledSrv = await startTestHttpServer(disabledApp);
      try {
        const res = await fetch(`${disabledSrv.baseUrl}/api/mcp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-xyz' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
        });
        assert.equal(res.status, 403);
      } finally {
        await disabledSrv.close();
      }

      // 2) Enabled with NO token configured -> fail closed 401
      const noTokenApp = express();
      noTokenApp.use(express.json({ limit: '2mb' }));
      noTokenApp.use(createMcpRouter({ httpEnabled: true, mcpToken: '' }));
      const noTokenSrv = await startTestHttpServer(noTokenApp);
      try {
        const res = await fetch(`${noTokenSrv.baseUrl}/api/mcp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
        });
        assert.equal(res.status, 401);
        const statusRes = await fetch(`${noTokenSrv.baseUrl}/api/mcp/status`);
        assert.equal(statusRes.status, 200);
        const statusJson = (await statusRes.json()) as {
          httpEnabled: boolean;
          tokenConfigured: boolean;
          tools: Array<{ name: string }>;
          clientConfigs: { claudeDesktop: string; cursor: string; antigravity: string };
        };
        assert.equal(statusJson.httpEnabled, true);
        assert.equal(statusJson.tokenConfigured, false);
        assert.equal(statusJson.tools.length, 10);
        assert.ok(statusJson.clientConfigs.claudeDesktop.includes('mcpServers'));
        assert.ok(statusJson.clientConfigs.cursor.includes('council-http'));
        assert.ok(statusJson.clientConfigs.cursor.includes('Bearer ${env:COUNCIL_MCP_TOKEN}'));
        assert.ok(statusJson.clientConfigs.antigravity.includes('mcpServers'));
        // Never hardcode COUNCIL_AIR_GAP: "0" in generated client configs
        assert.equal(statusJson.clientConfigs.claudeDesktop.includes('"COUNCIL_AIR_GAP": "0"'), false);
        assert.equal(statusJson.clientConfigs.cursor.includes('"COUNCIL_AIR_GAP": "0"'), false);
        assert.equal(statusJson.clientConfigs.antigravity.includes('"COUNCIL_AIR_GAP": "0"'), false);
      } finally {
        await noTokenSrv.close();
      }

      // 3) Enabled with valid token -> 401 wrong token, 200 valid token, 429 rate limited, 413 oversized
      const secretToken = 'council-super-secret-mcp-token-2026';
      const app = express();
      app.use(express.json({ limit: '2mb' }));
      app.use(
        createMcpRouter({
          httpEnabled: true,
          mcpToken: secretToken,
          maxFrameBytes: 400,
          rateLimiterOptions: { maxRpm: 1, maxConcurrency: 2 },
        }),
      );
      const srv = await startTestHttpServer(app);
      try {
        const badAuth = await fetch(`${srv.baseUrl}/api/mcp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong-token' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
        });
        assert.equal(badAuth.status, 401);

        const getRes = await fetch(`${srv.baseUrl}/api/mcp`);
        assert.equal(getRes.status, 405);

        const okRes = await fetch(`${srv.baseUrl}/api/mcp`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${secretToken}`,
            'X-Mcp-Client-Id': 'cursor-1',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 'http-1', method: 'tools/list' }),
        });
        assert.equal(okRes.status, 200);
        const okBody = (await okRes.json()) as { result: { tools: Array<{ name: string }> } };
        assert.equal(okBody.result.tools.length, 10);

        // Rate limit on second tools/call from same client
        const firstTool = await fetch(`${srv.baseUrl}/api/mcp`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${secretToken}`,
            'X-Mcp-Client-Id': 'cursor-rl',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 'rl-1',
            method: 'tools/call',
            params: { name: 'council_search_library', arguments: { query: 'test' } },
          }),
        });
        assert.equal(firstTool.status, 200);

        const secondTool = await fetch(`${srv.baseUrl}/api/mcp`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${secretToken}`,
            'X-Mcp-Client-Id': 'cursor-rl',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 'rl-2',
            method: 'tools/call',
            params: { name: 'council_search_library', arguments: { query: 'test' } },
          }),
        });
        assert.equal(secondTool.status, 429);
        assert.ok(secondTool.headers.get('retry-after'));

        // Oversized payload rejected with 413
        const bigRes = await fetch(`${srv.baseUrl}/api/mcp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secretToken}` },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 'big-1',
            method: 'ping',
            params: { filler: 'a'.repeat(600) },
          }),
        });
        assert.equal(bigRes.status, 413);

        // Status endpoint must never leak the token
        const statusRes = await fetch(`${srv.baseUrl}/api/mcp/status`);
        const statusText = await statusRes.text();
        assert.equal(statusText.includes(secretToken), false);
      } finally {
        await srv.close();
      }
    }),
  );

  it(
    'executes council_ask_library, council_get_report (from chats.db), council_verify_claim, and gated council_run_research',
    withIsolatedEnv(async () => {
      const sessionId = 'db-authoritative-session';
      // Save directly to chats.db WITHOUT writing legacy flat files.
      saveCouncilSessionToDb(makeRichSession(sessionId));
      assert.ok(loadCouncilSessionFromDb(sessionId));

      // Seed library doc for council_ask_library.
      const bytes = Buffer.from('Glass-glass perovskite T80 lifetime 1200 hours damp heat.', 'utf8');
      const stored = storeRawLibraryFile(bytes, 'perovskite-2026.pdf');
      upsertLibraryDocument({
        sha256: stored.sha256,
        filename: 'perovskite-2026.pdf',
        filePath: stored.relativePath,
        title: 'Glass-Glass Encapsulated Perovskites 2026',
        authors: ['Marie Curie'],
        year: 2026,
        kind: 'pdf',
        mimeType: 'application/pdf',
        sizeBytes: bytes.length,
        tags: ['perovskite'],
        councilId: sessionId,
        pages: [
          {
            pageNumber: 1,
            heading: 'Stability',
            text: 'Glass-glass encapsulation achieved T80 lifetime of 1,200 hours under 85C/85% RH damp heat.',
            wordCount: 15,
            width: 612,
            height: 792,
          },
        ],
        chunks: [
          {
            id: 'chunk-perov-1',
            docId: 'pending',
            docTitle: 'Glass-Glass Encapsulated Perovskites 2026',
            pageNumber: 1,
            sectionHeading: 'Stability',
            chunkIndex: 0,
            text: 'Glass-glass encapsulation achieved T80 lifetime of 1,200 hours under 85C/85% RH damp heat.',
            tokenEstimate: 20,
            charStart: 0,
            charEnd: 88,
          },
        ],
      });

      // Read-only server first (default: allowResearch false)
      const roServer = createCouncilMcpServer();

      // 1) council_ask_library grounded extractive answer
      const askResp = await roServer.handleParsedMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'council_ask_library',
          arguments: { question: 'What T80 lifetime did glass-glass encapsulation achieve?', topK: 5 },
        },
      });
      assert.ok(askResp && 'result' in askResp);
      const askData = (askResp.result as { structuredContent: Record<string, unknown> }).structuredContent;
      assert.ok(String(askData.answer).includes('1,200 hours'));
      assert.ok(Array.isArray(askData.citations) && askData.citations.length >= 1);
      assert.ok(Array.isArray(askData.excerpts) && askData.excerpts.length >= 1);

      // 2) council_get_report reads straight from chats.db with full audit summary
      const reportResp = await roServer.handleParsedMessage({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'council_get_report',
          arguments: { sessionId, includeMarkdown: true, includeSections: true, includeCitations: true },
        },
      });
      assert.ok(reportResp && 'result' in reportResp);
      const reportData = (reportResp.result as {
        structuredContent: {
          truncated: boolean;
          report: { markdown: string; revision: number };
          sections: Array<{ slug: string }>;
          citationSummary: {
            total: number;
            supported: number;
            contradicted: number;
            unsupported: number;
            uncited: number;
            retracted: number;
            unaudited: number;
            retractedEvidenceCount: number;
          };
          provenance: { defaultModel: string; budgetCapUsd: number };
        };
      }).structuredContent;
      assert.equal(reportData.truncated, true);
      assert.equal(reportData.report.revision, 4);
      assert.ok(reportData.report.markdown.includes('T80 = 1,200 hours'));
      assert.equal(reportData.sections.length, 1);
      assert.equal(reportData.citationSummary.total, 6);
      assert.equal(reportData.citationSummary.supported, 1);
      assert.equal(reportData.citationSummary.retracted, 1);
      assert.equal(reportData.citationSummary.contradicted, 1);
      assert.equal(reportData.citationSummary.unsupported, 1);
      assert.equal(reportData.citationSummary.uncited, 1);
      assert.equal(reportData.citationSummary.unaudited, 1);
      assert.equal(reportData.citationSummary.retractedEvidenceCount, 1);
      assert.equal(reportData.provenance.defaultModel, 'gemini-2.5-pro');
      assert.equal(reportData.provenance.budgetCapUsd, 2.5);

      // 3) council_verify_claim returns verdict, confidence, supportingPassages, evidenceIds
      const verifyClaimResp = await roServer.handleParsedMessage({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'council_verify_claim',
          arguments: {
            claim: 'Glass-glass encapsulation achieved T80 lifetime of 1,200 hours under 85C/85% RH damp heat [ev-1].',
            sessionId,
          },
        },
      });
      assert.ok(verifyClaimResp && 'result' in verifyClaimResp);
      const vcData = (verifyClaimResp.result as {
        structuredContent: {
          verdict: string;
          granularVerdict: string;
          confidence: number;
          supportingPassages: Array<{ evidenceId: string }>;
          contradictingPassages: Array<unknown>;
          evidenceIds: string[];
        };
      }).structuredContent;
      assert.equal(vcData.granularVerdict, 'supported');
      assert.ok(vcData.confidence > 0);
      assert.equal(vcData.supportingPassages.length, 1);
      assert.equal(vcData.contradictingPassages.length, 0);
      assert.deepEqual(vcData.evidenceIds, ['ev-1']);

      // 4) council_run_research is BLOCKED by default
      const blockedResearch = await roServer.handleParsedMessage({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'council_run_research',
          arguments: { prompt: 'Test blocked run', maxBudgetUsd: 0.25 },
        },
      });
      assert.ok(blockedResearch && 'error' in blockedResearch);
      assert.equal(blockedResearch.error.code, JsonRpcErrorCode.FORBIDDEN);

      // 5) PII block surfaces cleanly without retrying in council_ask_library
      let piiCalls = 0;
      const piiServer = createCouncilMcpServer({
        toolContext: {
          askLibraryFn: async () => {
            piiCalls += 1;
            throw new PiiBlockedError({
              provider: 'gemini',
              model: 'gemini-2.5-flash',
              categories: { api_key: 1 },
              findingCount: 1,
              previewRedacted: 'Analyze key [REDACTED_API_KEY]',
            });
          },
        },
      });
      const piiResp = await piiServer.handleParsedMessage({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'council_ask_library',
          arguments: { question: 'Analyze key sk-test1234567890abcdef' },
        },
      });
      assert.ok(piiResp && 'result' in piiResp);
      const piiResult = piiResp.result as { isError?: boolean; structuredContent: { code: string } };
      assert.equal(piiResult.isError, true);
      assert.equal(piiResult.structuredContent.code, 'ERR_PII_BLOCKED');
      assert.equal(piiCalls, 1);

      // 6) Enabled council_run_research enforces mandatory budget cap & ceiling
      let startedArgs: unknown = null;
      const rwServer = createCouncilMcpServer({
        toolContext: {
          allowResearch: true,
          maxBudgetUsd: 0.75,
          startResearchFn: (params) => {
            startedArgs = params;
            const sess = makeRichSession('started-session-1');
            sess.orchestrationStage = 'planning';
            return { session: sess, runId: 'run-mcp-1' };
          },
        },
      });

      const overBudgetResp = await rwServer.handleParsedMessage({
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'council_run_research',
          arguments: { prompt: 'Expensive run', maxBudgetUsd: 5.0 },
        },
      });
      assert.ok(overBudgetResp && 'error' in overBudgetResp);
      assert.equal(overBudgetResp.error.code, JsonRpcErrorCode.INVALID_PARAMS);

      const zeroBudgetResp = await rwServer.handleParsedMessage({
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: {
          name: 'council_run_research',
          arguments: { prompt: 'Zero budget run', maxBudgetUsd: 0 },
        },
      });
      assert.ok(zeroBudgetResp && 'error' in zeroBudgetResp);
      assert.equal(zeroBudgetResp.error.code, JsonRpcErrorCode.INVALID_PARAMS);

      const okResearchResp = await rwServer.handleParsedMessage({
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: {
          name: 'council_run_research',
          arguments: { prompt: 'Allowed capped run', maxBudgetUsd: 0.5, researchMode: 'fast' },
        },
      });
      assert.ok(okResearchResp && 'result' in okResearchResp);
      const startedPayload = (okResearchResp.result as {
        structuredContent: { sessionId: string; runId: string; status: string; maxBudgetUsd: number };
      }).structuredContent;
      assert.equal(startedPayload.sessionId, 'started-session-1');
      assert.equal(startedPayload.runId, 'run-mcp-1');
      assert.equal(startedPayload.status, 'planning');
      assert.equal(startedPayload.maxBudgetUsd, 0.5);
      assert.ok(startedArgs);
    }),
  );

  it(
    'applies persisted privacy.airGapEnabled on stdioServer startup and parses new CLI flags',
    withIsolatedEnv(async (_tmpDir, workspacesDir) => {
      const parsed = parseMcpCliArgs([
        '--allow-research',
        '--max-budget-usd=0.40',
        '--max-rpm',
        '30',
        '--max-concurrency=4',
        '--max-frame-bytes',
        '1048576',
      ]);
      assert.equal(parsed.allowResearch, true);
      assert.equal(parsed.maxBudgetUsd, 0.4);
      assert.equal(parsed.maxRpm, 30);
      assert.equal(parsed.maxConcurrency, 4);
      assert.equal(parsed.maxFrameBytes, 1_048_576);

      // Persist air-gap true in chats.db app_settings before starting stdio server WITHOUT --air-gap flag.
      setAppSetting(PRIVACY_SETTING_KEYS.airGapEnabled, true);
      const input = new PassThrough();
      const output = new PassThrough();
      const started = startCouncilMcpStdioServer([`--workspace=${workspacesDir}`, '--framing=ndjson'], {
        input,
        output,
      });
      try {
        assert.equal(isAirGapEnabled(), true);
      } finally {
        started.detach();
        input.end();
        output.end();
      }
    }),
  );
});
