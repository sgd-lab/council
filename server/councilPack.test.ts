import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCouncilPack,
  REQUIRED_COUNCIL_PACK_FILES,
  RO_CRATE_CONTEXT,
  RO_CRATE_SPEC,
  verifyCouncilPack,
} from './councilPack';
import type { CouncilSession } from '../src/council/types';

function createSampleSession(): CouncilSession {
  return {
    id: 'council-pack-test-1',
    title: 'Reproducible Clinical Trial Synthesis',
    researchBrief: 'Evaluate effect sizes and reporting consistency across randomized trials.',
    status: 'done',
    orchestrationStage: 'done',
    createdAt: '2026-12-13T10:00:00.000Z',
    updatedAt: '2026-12-13T12:00:00.000Z',
    defaultModel: 'gemini-2.5-pro',
    defaultThinkingLevel: 'HIGH',
    boardSeq: 5,
    channels: [],
    members: [],
    board: [],
    sections: [],
    evidence: [
      {
        id: 'ev-1',
        provider: 'openalex',
        query: 'randomized trial intervention X effect size',
        title: 'Randomized Trial of Intervention X',
        url: 'https://example.org/trial-x',
        doi: '10.1000/trial.x',
        rawSnippet: 'Mean score M = 3.42, N = 12; t(20) = 2.845, p = .010.',
        extractedFacts: ['Sample size N = 12', 't(20) = 2.845, p = .010'],
        retrievedBy: 'scout-1',
        retrievedAt: '2026-12-13T10:05:00.000Z',
      },
    ],
    citations: [
      {
        id: 'cit-1',
        sectionSlug: 'results',
        claimText: 'Intervention X significantly improved scores (t(20) = 2.845, p = .010).',
        evidenceId: 'ev-1',
        verdict: 'verified',
        auditor: 'nli-verifier',
        auditorNote: 'Exact statistical match in abstract.',
        checkedAt: '2026-12-13T11:30:00.000Z',
      },
    ],
    chat: [],
    liveActivities: [
      {
        id: 'act-1',
        timestamp: '2026-12-13T10:01:00.000Z',
        agentName: 'scout-1',
        role: 'scout',
        model: 'gemini-2.5-pro',
        kind: 'search',
        status: 'done',
        title: 'Search OpenAlex',
        searchQuery: 'randomized trial intervention X effect size',
        provider: 'openalex',
        sources: [{ title: 'Randomized Trial of Intervention X', url: 'https://example.org/trial-x', domain: 'example.org' }],
      },
    ],
    report: {
      title: 'Reproducible Clinical Trial Synthesis',
      markdown: '# Findings\n\nTrial X reported M = 3.42, N = 12 with t(20) = 2.845, p = .010 and 14/50 (28.0%) response.\n',
      updatedAt: '2026-12-13T11:55:00.000Z',
      revision: 3,
      wordCount: 20,
    },
    extractionMatrix: {
      generatedAt: '2026-12-13T11:20:00.000Z',
      model: 'gemini-2.5-pro',
      columns: [
        { id: 'primary_metric', label: 'Primary Metric', description: 'Headline statistical result' },
      ],
      rows: [
        {
          evidenceId: 'ev-1',
          cells: {
            primary_metric: {
              value: 't(20) = 2.845, p = .010',
              quote: 't(20) = 2.845, p = .010',
              confidence: 'high',
              humanVerified: true,
              editedAt: '2026-12-13T11:25:00.000Z',
            },
          },
        },
      ],
    },
    view: {
      version: 1,
      as_of_seq: 5,
      updated_at: '2026-12-13T12:00:00.000Z',
      goal: { title: 'Synthesis', line: 'Complete' },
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
      enabledProviders: ['openalex'],
      fallbackToGoogleSearch: false,
    },
    usageSummary: {
      totalCalls: 1,
      promptTokens: 1200,
      completionTokens: 450,
      cachedTokens: 0,
      totalTokens: 1650,
      totalCostUsd: 0.0125,
      byProvider: {},
      byModel: {},
      byAgent: {},
      byStage: {},
      budgetCapUsd: null,
      budgetExceeded: false,
      budgetUsedFraction: null,
      updatedAt: '2026-12-13T11:55:00.000Z',
      recentRecords: [
        {
          id: 'u-1',
          timestamp: '2026-12-13T11:10:00.000Z',
          provider: 'gemini',
          model: 'gemini-2.5-pro',
          agentName: 'author-1',
          stage: 'synthesizing',
          promptTokens: 1200,
          completionTokens: 450,
          cachedTokens: 0,
          totalTokens: 1650,
          estimatedCostUsd: 0.0125,
          pricingSource: 'table',
        },
      ],
    },
    prismaScreening: {
      inclusionCriteria: 'Randomized controlled trials',
      exclusionCriteria: 'Animal studies',
      records: [
        {
          evidenceId: 'ev-1',
          decision: 'include',
          aiDecision: 'include',
          reason: 'Meets RCT inclusion criteria',
          confidence: 0.96,
          updatedAt: '2026-12-13T10:15:00.000Z',
        },
      ],
      counts: {
        identified: 10,
        deduplicated: 8,
        screened: 8,
        excluded: 7,
        maybe: 0,
        included: 1,
        unscreened: 0,
      },
      updatedAt: '2026-12-13T10:20:00.000Z',
    },
  };
}

test('buildCouncilPack produces RO-Crate 1.1 compliant bundle with all required audit files', () => {
  const session = createSampleSession();
  const bundle = buildCouncilPack({
    session,
    generatedAt: '2026-12-13T12:30:00.000Z',
  });

  assert.equal(bundle.format, 'councilpack');
  assert.equal(bundle.roCrateSpec, RO_CRATE_SPEC);

  for (const requiredFile of REQUIRED_COUNCIL_PACK_FILES) {
    assert.equal(typeof bundle.files[requiredFile], 'string', `Missing ${requiredFile}`);
  }

  const roCrate = JSON.parse(bundle.files['ro-crate-metadata.json']) as {
    '@context': string;
    '@graph': Array<Record<string, unknown>>;
  };
  assert.equal(roCrate['@context'], RO_CRATE_CONTEXT);

  const rootDataset = roCrate['@graph'].find((n) => n['@id'] === './');
  assert.ok(rootDataset);
  assert.equal(rootDataset['@type'], 'Dataset');
  assert.ok(Array.isArray(rootDataset.hasPart));
  assert.equal(rootDataset.hasPart.length, 9);
  assert.equal(typeof bundle.files['protocol/research-protocol.json'], 'string');
  assert.equal(typeof bundle.files['protocol/protocol-summary.md'], 'string');
  const protoJson = JSON.parse(bundle.files['protocol/research-protocol.json']) as {
    protocolSha256: string;
    protocol: { searchStrings: string[]; databases: string[]; honestyNote: string };
  };
  assert.equal(protoJson.protocolSha256.length, 64);
  assert.ok(protoJson.protocol.searchStrings.length >= 1);
  assert.ok(protoJson.protocol.databases.includes('openalex'));
  assert.ok(protoJson.protocol.honestyNote.toLowerCase().includes('non-deterministic'));

  const createAction = roCrate['@graph'].find((n) => n['@type'] === 'CreateAction');
  assert.ok(createAction);

  const verificationReport = JSON.parse(bundle.files['audit/verification-report.json']) as {
    nliClaimAudit: { totalClaims: number };
    statisticalForensics: { summary: { totalChecks: number; errorCount: number } };
  };
  assert.equal(verificationReport.nliClaimAudit.totalClaims, 1);
  assert.ok(verificationReport.statisticalForensics.summary.totalChecks >= 3);
  assert.equal(verificationReport.statisticalForensics.summary.errorCount, 0);

  const matrixPayload = JSON.parse(bundle.files['audit/extraction-matrix.json']) as {
    rows: Array<{ cells: Record<string, { humanVerified: boolean; quote: string }> }>;
  };
  assert.equal(matrixPayload.rows[0].cells.primary_metric.humanVerified, true);
  assert.equal(matrixPayload.rows[0].cells.primary_metric.quote, 't(20) = 2.845, p = .010');

  const check = verifyCouncilPack(bundle);
  assert.equal(check.valid, true);
  assert.equal(check.roCrateValid, true);
  assert.equal(check.integrityValid, true);
  assert.equal(check.checkedFiles, 10);
  assert.equal(check.errors.length, 0);
  assert.equal(check.rootDigest, bundle.rootDigest);
});

test('verifyCouncilPack detects tampering in manuscript, manifest, or RO-Crate metadata', () => {
  const session = createSampleSession();
  const bundle = buildCouncilPack({
    session,
    generatedAt: '2026-12-13T12:30:00.000Z',
  });

  const tamperedManuscript = structuredClone(bundle);
  tamperedManuscript.files['manuscript/report.md'] += '\nFabricated result: p < .001.\n';
  const manuscriptResult = verifyCouncilPack(tamperedManuscript);
  assert.equal(manuscriptResult.valid, false);
  assert.equal(manuscriptResult.integrityValid, false);
  assert.ok(manuscriptResult.errors.some((e) => e.includes('manuscript/report.md')));

  const tamperedRoCrate = structuredClone(bundle);
  const badRoCrate = JSON.parse(tamperedRoCrate.files['ro-crate-metadata.json']) as Record<string, unknown>;
  badRoCrate['@context'] = 'https://invalid.example/context';
  tamperedRoCrate.files['ro-crate-metadata.json'] = JSON.stringify(badRoCrate);
  const roCrateResult = verifyCouncilPack(tamperedRoCrate);
  assert.equal(roCrateResult.valid, false);
  assert.equal(roCrateResult.roCrateValid, false);
  assert.equal(roCrateResult.integrityValid, false);

  const injectedFile = structuredClone(bundle);
  injectedFile.files['audit/rogue.json'] = '{"injected":true}';
  const injectedResult = verifyCouncilPack(injectedFile);
  assert.equal(injectedResult.valid, false);
  assert.ok(injectedResult.errors.some((e) => e.includes('Unmanifested file')));
});
