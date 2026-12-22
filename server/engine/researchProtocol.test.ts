import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { CouncilSession } from '../../src/council/types';
import {
  closeChatsDb,
  deleteCouncilSessionFromDb,
  getChatsDb,
  listProtocolRuns,
  listResearchProtocols,
  saveCouncilSessionToDb,
  setChatsDbPathForTests,
} from '../chatsDb';
import {
  closeDiscoveryAuditDb,
  createDiscoveryRun,
  appendDiscoveryQueryLog,
  setDiscoveryAuditDbPathForTests,
} from '../discoveryAuditLog';
import { buildCouncilPack, verifyCouncilPack } from '../councilPack';
import { exportReportToDocxBuffer } from '../docxExporter';
import {
  buildAuditManifest,
  exportAuditProofBundleHtml,
  exportReportToLaTeX,
  exportReportToTypst,
} from '../../src/council/scholarlyExport';
import { createProtocolRouter } from '../routes/protocolRoutes';
import {
  buildProtocolRunSnapshot,
  captureResearchProtocol,
  computeProtocolRunDiff,
  formatProtocolSummaryMarkdown,
  redactPromptText,
  serializeProtocolToYaml,
  toProtocolManifestEntry,
  updateResearchProtocolVersion,
} from './researchProtocol';

function createTempDbEnv(prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const chatsPath = path.join(dir, 'chats.db');
  const discPath = path.join(dir, 'discovery-audit.db');
  closeChatsDb();
  closeDiscoveryAuditDb();
  setChatsDbPathForTests(chatsPath);
  setDiscoveryAuditDbPathForTests(discPath);
  getChatsDb();
  return {
    dir,
    cleanup() {
      closeChatsDb();
      closeDiscoveryAuditDb();
      setChatsDbPathForTests(null);
      setDiscoveryAuditDbPathForTests(null);
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function makeSampleSession(id = 'proto-test-1', overrides?: Partial<CouncilSession>): CouncilSession {
  const base: CouncilSession = {
    id,
    title: 'Solid-State Electrolyte Safety Review',
    researchBrief: 'Evaluate thermal runaway thresholds for sulfide vs oxide solid-state batteries.',
    status: 'done',
    orchestrationStage: 'done',
    createdAt: '2026-12-20T09:00:00.000Z',
    updatedAt: '2026-12-20T10:00:00.000Z',
    defaultModel: 'gemini-2.5-pro',
    defaultThinkingLevel: 'HIGH',
    researchMode: 'deep',
    blockTier4Sources: true,
    boardSeq: 4,
    channels: [],
    members: [
      {
        name: 'scout-1',
        role: 'scout',
        model: 'openai:gpt-4o-mini',
        thinkingLevel: 'LOW',
        state: 'waiting',
        joinedAt: '2026-12-20T09:00:00.000Z',
        channels: ['main'],
        conversation: [],
      } as unknown as CouncilSession['members'][number],
    ],
    board: [],
    sections: [
      {
        slug: 'findings',
        title: 'Key Findings',
        owner: 'author-1',
        order: 1,
        wordCount: 22,
        updatedAt: '2026-12-20T09:05:00.000Z',
        revision: 1,
        content:
          'Sulfide solid electrolytes exhibit lower thermal runaway onset temperatures than oxide ceramics [ev-1]. Cycle life exceeded 1,000 cycles at 25C [ev-2].',
        evidenceIds: ['ev-1', 'ev-2'],
        status: 'verified',
      },
    ],
    evidence: [
      {
        id: 'ev-1',
        provider: 'openalex',
        query: 'sulfide oxide solid state battery thermal runaway',
        title: 'Thermal Stability of Sulfide Electrolytes',
        url: 'https://doi.org/10.1000/sulfide.2025',
        doi: '10.1000/sulfide.2025',
        authors: ['Ada Lovelace'],
        publicationYear: 2025,
        venue: 'Nature Energy',
        epistemicTier: 1,
        rawSnippet: 'Sulfide solid electrolytes exhibited thermal runaway onset around 210C vs 340C for garnet oxides.',
        extractedFacts: [],
        retrievedBy: 'scout-1',
        retrievedAt: '2026-12-20T09:05:00.000Z',
      },
      {
        id: 'ev-2',
        provider: 'crossref',
        query: 'solid state electrolyte cycle life',
        title: 'Oxide Ceramic Durability Benchmark',
        url: 'https://doi.org/10.1000/oxide.2025',
        doi: '10.1000/oxide.2025',
        authors: ['Grace Hopper'],
        publicationYear: 2025,
        venue: 'Joule',
        epistemicTier: 2,
        rawSnippet: 'Cells retained 88% capacity after 1,000 cycles at 25C.',
        extractedFacts: [],
        retrievedBy: 'scout-1',
        retrievedAt: '2026-12-20T09:06:00.000Z',
      },
    ],
    citations: [
      {
        id: 'cit-1',
        sectionSlug: 'findings',
        claimText: 'Sulfide solid electrolytes exhibit lower thermal runaway onset temperatures than oxide ceramics.',
        evidenceId: 'ev-1',
        verdict: 'verified',
        granularVerdict: 'supported',
        auditor: 'auditor-1',
        auditorNote: 'Direct numerical match.',
        checkedAt: '2026-12-20T09:50:00.000Z',
      },
      {
        id: 'cit-2',
        sectionSlug: 'findings',
        claimText: 'Cycle life exceeded 1,000 cycles at 25C.',
        evidenceId: 'ev-2',
        verdict: 'partially_supported',
        granularVerdict: 'scope_overclaim',
        auditor: 'auditor-1',
        auditorNote: 'Retention figure omitted.',
        checkedAt: '2026-12-20T09:51:00.000Z',
      },
    ],
    chat: [],
    liveActivities: [
      {
        id: 'act-1',
        timestamp: '2026-12-20T09:04:00.000Z',
        agentName: 'scout-1',
        role: 'scout',
        model: 'openai:gpt-4o-mini',
        kind: 'search',
        status: 'done',
        title: 'OpenAlex search',
        searchQuery: 'sulfide vs oxide solid-state battery thermal runaway',
        provider: 'openalex',
      },
    ],
    report: {
      title: 'Solid-State Electrolyte Safety Review',
      markdown:
        '## Key Findings\n\nSulfide solid electrolytes exhibit lower thermal runaway onset temperatures than oxide ceramics [ev-1]. Cycle life exceeded 1,000 cycles at 25C [ev-2].\n',
      updatedAt: '2026-12-20T09:55:00.000Z',
      revision: 1,
      wordCount: 25,
    },
    view: {
      version: 1,
      as_of_seq: 4,
      updated_at: '2026-12-20T10:00:00.000Z',
      goal: { title: 'Review', line: 'Complete' },
      headline: 'Complete',
      running_summary: 'Done',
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
      intervalSeconds: 60,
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
      enabledProviders: ['openalex', 'crossref', 'pubmed'],
      fallbackToGoogleSearch: false,
    },
    prismaScreening: {
      inclusionCriteria: 'Peer-reviewed experimental studies\nPublished 2020 or later',
      exclusionCriteria: 'Purely theoretical simulations',
      records: [],
      counts: {
        identified: 2,
        deduplicated: 2,
        screened: 2,
        excluded: 0,
        maybe: 0,
        included: 2,
        unscreened: 0,
      },
      updatedAt: '2026-12-20T09:30:00.000Z',
    },
    usageSummary: {
      totalCalls: 2,
      promptTokens: 2000,
      completionTokens: 800,
      cachedTokens: 0,
      totalTokens: 2800,
      totalCostUsd: 0.042,
      byProvider: {},
      byModel: {},
      byAgent: {},
      byStage: {},
      budgetCapUsd: null,
      budgetExceeded: false,
      budgetUsedFraction: null,
      updatedAt: '2026-12-20T09:55:00.000Z',
      recentRecords: [],
    },
  };
  return { ...base, ...overrides };
}

describe('WS11: Research Protocol Recorder, Redaction, Versioning, Diff & Exports', () => {
  it('captures a canonical SHA-256 protocol with discovery-audit queries and enforces zero secret/PII leakage', () => {
    const env = createTempDbEnv('council-ws11-cap-');
    try {
      const secretKey = 'sk-proj-supersecretkey1234567890abcdef';
      const geminiKey = 'AIzaSyFakeSecretKey1234567890ABCDEFGH';
      const email = 'alice.researcher@example.edu';
      const session = makeSampleSession('ws11-cap', {
        researchBrief: `Investigate battery safety; key=${secretKey} ${geminiKey} contact ${email}`,
      });
      saveCouncilSessionToDb(session);

      const discRun = createDiscoveryRun({
        runId: 'disc-ws11-1',
        initialPrompt: 'Solid-state electrolyte thermal safety',
        decomposedSubQueries: ['"garnet oxide" thermal runaway onset'],
        providers: ['openalex', 'arxiv'],
        config: {
          councilId: session.id,
          fromDate: '2020-01-01',
          toDate: '2026-12-01',
        },
      });
      appendDiscoveryQueryLog({
        runId: discRun.runId,
        sequenceIndex: 0,
        roundNumber: 1,
        operationType: 'provider_search',
        providerName: 'openalex',
        subQuery: 'sulfide argyrodite DSC exotherm',
        queryParams: { limit: 25 },
        rawHitCount: 12,
        newlyDiscoveredPaperIds: ['p-1'],
        cumulativeUniqueCount: 1,
        saturationMetrics: {
          roundNumber: 1,
          newUniquePapersThisStep: 1,
          cumulativeUniquePapers: 1,
          marginalGainRatio: 1,
          constraintCoverageRatio: 0.5,
          uncoveredConstraintIds: [],
          saturated: false,
        },
      });

      // Default: hashes only (no prompt bodies stored)
      const defaultCapture = captureResearchProtocol(session, { latencyMs: 1250 });
      assert.equal(defaultCapture.protocol.version, 1);
      assert.equal(defaultCapture.protocol.protocolSha256.length, 64);
      assert.equal(defaultCapture.protocol.protocol.prompts.includeRedactedPrompts, false);
      assert.equal(defaultCapture.protocol.protocol.prompts.researchPromptRedacted, undefined);
      assert.equal(defaultCapture.protocol.protocol.prompts.systemPromptRedacted, undefined);
      assert.ok(defaultCapture.protocol.protocol.searchStrings.includes('sulfide argyrodite DSC exotherm'));
      assert.ok(defaultCapture.protocol.protocol.databases.includes('openalex'));
      assert.ok(defaultCapture.protocol.protocol.databases.includes('arxiv'));
      assert.equal(defaultCapture.protocol.protocol.dateWindow.fromDate, '2020-01-01');
      assert.equal(defaultCapture.protocol.protocol.dateWindow.toDate, '2026-12-01');
      assert.ok(
        defaultCapture.protocol.protocol.exclusionCriteria.some((c) => c.toLowerCase().includes('tier-4')),
      );
      assert.ok(
        defaultCapture.protocol.protocol.honestyNote.toLowerCase().includes('non-deterministic'),
      );
      assert.ok(defaultCapture.baselineRun);
      assert.equal(defaultCapture.baselineRun!.status, 'completed');

      // Opt-in redacted prompts must strip all secrets and PII
      const redactedCapture = captureResearchProtocol(session, {
        includeRedactedPrompts: true,
        captureBaselineRun: false,
      });
      assert.equal(redactedCapture.protocol.version, 2);
      const serialized = JSON.stringify(redactedCapture.protocol);
      assert.equal(serialized.includes(secretKey), false, 'OpenAI secret leaked');
      assert.equal(serialized.includes(geminiKey), false, 'Gemini secret leaked');
      assert.equal(serialized.includes(email), false, 'Email PII leaked');
      assert.ok(
        redactedCapture.protocol.protocol.prompts.researchPromptRedacted?.includes('[REDACTED'),
      );

      // Direct redactor check with Bearer header
      const cleaned = redactPromptText('Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9');
      assert.equal(cleaned.includes('eyJhbGciOiJIUzI1NiIs'), false);

      // YAML export check
      const yaml = serializeProtocolToYaml(defaultCapture.protocol);
      assert.ok(yaml.includes('protocolSha256:'));
      assert.ok(yaml.includes('sulfide argyrodite DSC exotherm'));
      assert.equal(yaml.includes(secretKey), false);
    } finally {
      env.cleanup();
    }
  });

  it('versions edits to inclusion/exclusion criteria and computes rich drift diffs across runs', () => {
    const env = createTempDbEnv('council-ws11-diff-');
    try {
      const baseSession = makeSampleSession('ws11-diff');
      saveCouncilSessionToDb(baseSession);

      const { protocol: v1 } = captureResearchProtocol(baseSession, { latencyMs: 1000 });
      const v2 = updateResearchProtocolVersion(baseSession, {
        inclusionCriteria: ['Randomized or controlled lab calorimetry studies'],
        exclusionCriteria: ['Non-English abstracts', 'Block Tier-4 non-scholarly sources'],
        dateWindow: { fromDate: '2022-01-01', toDate: '2026-12-20' },
      });

      assert.equal(v1.version, 1);
      assert.equal(v2.version, 2);
      assert.notEqual(v1.protocolSha256, v2.protocolSha256);
      assert.equal(v2.protocol.dateWindow.fromDate, '2022-01-01');
      assert.deepEqual(v2.protocol.inclusionCriteria, [
        'Randomized or controlled lab calorimetry studies',
      ]);

      // Build modified rerun session for drift diff
      const rerunSession = makeSampleSession('ws11-diff', {
        evidence: [
          baseSession.evidence[0],
          {
            id: 'ev-3',
            provider: 'pubmed',
            query: 'halide solid electrolyte stability',
            title: 'Halide Electrolyte Safety Profile',
            url: 'https://doi.org/10.1000/halide.2026',
            doi: '10.1000/halide.2026',
            epistemicTier: 1,
            rawSnippet: 'Halide electrolytes maintained stability above 300C.',
            extractedFacts: [],
            retrievedBy: 'scout-1',
            retrievedAt: '2026-12-20T11:00:00.000Z',
          },
        ],
        citations: [
          {
            ...baseSession.citations[0],
            verdict: 'contradicted',
            granularVerdict: 'contradicted',
          },
        ],
        sections: [
          {
            slug: 'findings',
            title: 'Key Findings',
            owner: 'author-1',
            order: 1,
            wordCount: 24,
            updatedAt: '2026-12-20T11:05:00.000Z',
            revision: 2,
            content:
              'Sulfide solid electrolytes exhibit lower thermal runaway onset temperatures than oxide ceramics [ev-1]. Halide electrolytes remained stable above 300C [ev-3].',
            evidenceIds: ['ev-1', 'ev-3'],
            status: 'in_audit',
          },
          {
            slug: 'limitations',
            title: 'Limitations',
            owner: 'author-1',
            order: 2,
            wordCount: 7,
            updatedAt: '2026-12-20T11:05:00.000Z',
            revision: 1,
            content: 'Only laboratory-scale pouch cells were evaluated.',
            evidenceIds: [],
            status: 'verified',
          },
        ],
        report: {
          title: 'Solid-State Electrolyte Safety Review',
          markdown:
            '## Key Findings\n\nSulfide solid electrolytes exhibit lower thermal runaway onset temperatures than oxide ceramics [ev-1]. Halide electrolytes remained stable above 300C [ev-3].\n\n## Limitations\n\nOnly laboratory-scale pouch cells were evaluated.\n',
          updatedAt: '2026-12-20T11:05:00.000Z',
          revision: 2,
          wordCount: 34,
        },
        usageSummary: {
          ...baseSession.usageSummary!,
          totalCostUsd: 0.068,
        },
      });

      const baseSnap = buildProtocolRunSnapshot(baseSession, v1, { runId: 'run-base', latencyMs: 1000 });
      const rerunSnap = buildProtocolRunSnapshot(rerunSession, v2, { runId: 'run-next', latencyMs: 1450 });
      const diff = computeProtocolRunDiff(baseSnap, rerunSnap);

      assert.equal(diff.label, 'drift_vs_baseline');
      assert.equal(diff.evidence.added.length, 1);
      assert.equal(diff.evidence.added[0].doi, '10.1000/halide.2026');
      assert.equal(diff.evidence.removed.length, 1);
      assert.equal(diff.evidence.removed[0].doi, '10.1000/oxide.2025');
      assert.equal(diff.evidence.unchangedCount, 1);
      assert.ok(diff.verdictShifts.some((s) => s.before === 'supported' && s.after === 'contradicted'));
      assert.equal(diff.tierMixDelta['1'], 1);
      assert.equal(diff.tierMixDelta['2'], -1);
      assert.equal(diff.costDeltaUsd, 0.026);
      assert.equal(diff.latencyDeltaMs, 450);
      assert.ok(diff.sections.some((s) => s.slug === 'findings' && s.status === 'modified'));
      assert.ok(diff.sections.some((s) => s.slug === 'limitations' && s.status === 'added'));
    } finally {
      env.cleanup();
    }
  });

  it('embeds protocol into CouncilPack, Markdown, HTML, JSON, LaTeX, Typst, and DOCX exports without breaking absent-protocol exports', async () => {
    const env = createTempDbEnv('council-ws11-exp-');
    try {
      const session = makeSampleSession('ws11-exp');
      saveCouncilSessionToDb(session);
      const { protocol } = captureResearchProtocol(session, { latencyMs: 800 });
      const manifestEntry = toProtocolManifestEntry(protocol);

      // RO-Crate CouncilPack embedding + verification + tamper detection
      const bundle = buildCouncilPack({
        session,
        protocol,
        generatedAt: '2026-12-20T12:00:00.000Z',
      });
      assert.equal(typeof bundle.files['protocol/research-protocol.json'], 'string');
      assert.equal(typeof bundle.files['protocol/protocol-summary.md'], 'string');
      assert.ok(bundle.manifest.files['protocol/research-protocol.json']);
      assert.ok(bundle.manifest.files['protocol/protocol-summary.md']);
      const verifyOk = verifyCouncilPack(bundle);
      assert.equal(verifyOk.valid, true);
      assert.equal(verifyOk.errors.length, 0);

      const tampered = structuredClone(bundle);
      tampered.files['protocol/research-protocol.json'] += '\n// tampered';
      const verifyBad = verifyCouncilPack(tampered);
      assert.equal(verifyBad.valid, false);
      assert.ok(verifyBad.errors.some((e) => e.includes('protocol/research-protocol.json')));

      // Audit manifest & HTML Proof Bundle
      const manifestWith = buildAuditManifest(session, { protocol: manifestEntry });
      assert.equal(manifestWith.protocol?.sha256, protocol.protocolSha256);
      const manifestWithout = buildAuditManifest(session);
      assert.equal(manifestWithout.protocol, undefined);

      const htmlWith = exportAuditProofBundleHtml(session, 'apa', { protocol: manifestEntry });
      assert.ok(htmlWith.includes('Research Protocol &amp; Reproducibility Appendix'));
      assert.ok(htmlWith.includes(protocol.protocolSha256));
      const htmlWithout = exportAuditProofBundleHtml(session, 'apa');
      assert.equal(htmlWithout.includes('protocol-appendix'), false);

      // LaTeX, Typst, Markdown, DOCX
      const texWith = exportReportToLaTeX(session, 'ieee', { protocol: manifestEntry });
      assert.ok(texWith.includes('Appendix: Research Protocol'));
      const texWithout = exportReportToLaTeX(session, 'ieee');
      assert.equal(texWithout.includes('Appendix: Research Protocol'), false);

      const typWith = exportReportToTypst(session, 'ieee', { protocol: manifestEntry });
      assert.ok(typWith.includes('Appendix: Research Protocol'));

      const mdSummary = formatProtocolSummaryMarkdown(protocol);
      assert.ok(mdSummary.includes('## Research Protocol & Reproducibility Appendix'));
      assert.ok(mdSummary.includes(protocol.protocolSha256));

      const docxWith = await exportReportToDocxBuffer(session, 'apa', { protocol: manifestEntry });
      assert.ok(Buffer.isBuffer(docxWith) && docxWith.length > 500);
      const docxWithout = await exportReportToDocxBuffer(session, 'apa');
      assert.ok(Buffer.isBuffer(docxWithout) && docxWithout.length > 500);
      assert.ok(docxWith.length >= docxWithout.length);
    } finally {
      env.cleanup();
    }
  });

  it('serves full REST API round-trip and cascades protocol deletion on session delete', async () => {
    const env = createTempDbEnv('council-ws11-http-');
    const session = makeSampleSession('ws11-http');
    saveCouncilSessionToDb(session);

    const app = express();
    app.use(express.json());
    app.use(
      createProtocolRouter({
        sessionResolver: (id) => (id === session.id ? session : null),
        rerunExecutor: (_proto, s) => ({
          session: {
            ...s,
            evidence: [
              ...s.evidence,
              {
                id: 'ev-9',
                provider: 'arxiv',
                query: 'solid state battery review',
                title: 'New arXiv Preprint on Sulfides',
                url: 'https://arxiv.org/abs/2612.00001',
                epistemicTier: 2,
                rawSnippet: 'Recent calorimeter tests confirm threshold shifts.',
                extractedFacts: [],
                retrievedBy: 'scout-1',
                retrievedAt: '2026-12-20T12:10:00.000Z',
              },
            ],
            usageSummary: {
              ...s.usageSummary!,
              totalCostUsd: 0.055,
            },
          },
          runId: 'run-api-rerun-1',
          latencyMs: 640,
        }),
      }),
    );

    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const { port } = server.address() as AddressInfo;
      const base = `http://127.0.0.1:${port}`;

      // 1. Initial GET (empty)
      const r0 = await fetch(`${base}/api/councils/${session.id}/protocol`);
      assert.equal(r0.status, 200);
      const d0 = (await r0.json()) as { latest: unknown; versions: unknown[]; runs: unknown[] };
      assert.equal(d0.latest, null);
      assert.equal(d0.versions.length, 0);

      // 2. Capture v1
      const r1 = await fetch(`${base}/api/councils/${session.id}/protocol/capture`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ captureBaselineRun: true, latencyMs: 500 }),
      });
      assert.equal(r1.status, 201);
      const d1 = (await r1.json()) as {
        protocol: { id: string; version: number; protocolSha256: string };
        baselineRun: { id: string };
      };
      assert.equal(d1.protocol.version, 1);
      assert.ok(d1.baselineRun?.id);

      // 3. Edit criteria -> v2
      const r2 = await fetch(`${base}/api/councils/${session.id}/protocol`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          inclusionCriteria: ['Peer-reviewed DSC calorimetry'],
          dateWindow: { fromDate: '2021-01-01', toDate: '2026-12-20' },
        }),
      });
      assert.equal(r2.status, 200);
      const d2 = (await r2.json()) as { protocol: { id: string; version: number; protocolSha256: string } };
      assert.equal(d2.protocol.version, 2);
      assert.notEqual(d2.protocol.protocolSha256, d1.protocol.protocolSha256);

      // 4. YAML export + round-trip YAML import + malformed YAML rejection
      const rYaml = await fetch(`${base}/api/councils/${session.id}/protocol?format=yaml`);
      assert.equal(rYaml.status, 200);
      const yamlText = await rYaml.text();
      assert.ok(yamlText.includes('Peer-reviewed DSC calorimetry'));

      const rImportBad = await fetch(`${base}/api/councils/${session.id}/protocol/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ yaml: 'not_valid_yaml_without_colon' }),
      });
      assert.equal(rImportBad.status, 400);

      const rImportOk = await fetch(`${base}/api/councils/${session.id}/protocol/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ yaml: yamlText }),
      });
      assert.equal(rImportOk.status, 201);
      const dImported = (await rImportOk.json()) as {
        protocol: { version: number; protocol: { inclusionCriteria: string[] } };
      };
      assert.equal(dImported.protocol.version, 3);
      assert.ok(dImported.protocol.protocol.inclusionCriteria.includes('Peer-reviewed DSC calorimetry'));

      // 5. Re-run protocol v2
      const r3 = await fetch(`${base}/api/councils/${session.id}/protocol/${d2.protocol.id}/rerun`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baselineRunId: d1.baselineRun.id }),
      });
      assert.equal(r3.status, 201);
      const d3 = (await r3.json()) as {
        protocolRun: { id: string; status: string };
        diff: { evidence: { added: unknown[] }; costDeltaUsd: number; latencyDeltaMs: number };
      };
      assert.equal(d3.protocolRun.status, 'completed');
      assert.equal(d3.diff.evidence.added.length, 1);
      assert.equal(d3.diff.costDeltaUsd, 0.013);

      // 6. Diff endpoint
      const r4 = await fetch(`${base}/api/councils/${session.id}/protocol/runs/${d3.protocolRun.id}/diff`);
      assert.equal(r4.status, 200);
      const d4 = (await r4.json()) as { diff: { evidence: { added: unknown[] } } };
      assert.equal(d4.diff.evidence.added.length, 1);

      // 7. Cascade deletion check
      assert.equal(listResearchProtocols(session.id).length, 3);
      assert.equal(listProtocolRuns(session.id).length, 2);
      assert.equal(deleteCouncilSessionFromDb(session.id), true);
      assert.equal(listResearchProtocols(session.id).length, 0);
      assert.equal(listProtocolRuns(session.id).length, 0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      env.cleanup();
    }
  });
});
