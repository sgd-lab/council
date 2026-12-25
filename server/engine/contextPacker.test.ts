import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CouncilSession, EvidenceRecord } from '../../src/council/types';
import type { LibrarySearchHit } from '../libraryDb';
import {
  BudgetExceededError,
  getSessionUsageSummary,
  setCostLedgerRootDirForTests,
  setSessionBudgetCap,
} from '../costLedger';
import { setProviderKey, setProviderKeyStorePathForTests } from '../providerKeyStore';
import { retrieveEvidenceContextForClaim } from '../verification/passageRetriever';
import { packLibrarySearchHits } from '../ragVault';
import {
  cosineSimilarity,
  DEFAULT_MMR_LAMBDA,
  DEFAULT_RRF_K,
  enrichChunkWithProvenanceHeader,
  estimateTokens,
  fuseReciprocalRank,
  packContextWithBudget,
  rerankWithMmr,
  tokenJaccardSimilarity,
  tokenizeForContext,
  type ContextCandidateChunk,
  type ContextCandidateTable,
  type RrfFusedCandidate,
} from './contextPacker';
import { executeCascadingModelRoute } from './cascadingRouter';
import {
  callWithCascadingModelRouting,
  type ModelGenerationParams,
  type ModelGenerationResult,
} from './modelGateway';
import { runWithTelemetryContext } from './engineUtils';
import { createLlmResponseCache } from './llmResponseCache';
import { ProviderCircuitBreaker } from './providerCircuitBreaker';

function withTempDir<T>(prefix: string, fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });
}

async function withTempProviderAndLedger(
  fn: (dirs: { dir: string; ledgerDir: string; cacheDir: string }) => Promise<void>,
): Promise<void> {
  await withTempDir('council-cascade-', async (dir) => {
    const ledgerDir = path.join(dir, 'ledger');
    const cacheDir = path.join(dir, 'cache');
    const vaultPath = path.join(dir, 'provider-keys.json');
    fs.mkdirSync(ledgerDir, { recursive: true });
    fs.mkdirSync(cacheDir, { recursive: true });
    setProviderKeyStorePathForTests(vaultPath);
    setCostLedgerRootDirForTests(ledgerDir);
    try {
      await fn({ dir, ledgerDir, cacheDir });
    } finally {
      setProviderKeyStorePathForTests(null);
      setCostLedgerRootDirForTests(null);
    }
  });
}

function makeMinimalSession(id: string, budgetCapUsd?: number | null): CouncilSession {
  const now = new Date().toISOString();
  return {
    id,
    title: 'Context Packer & Cascading Router Test Session',
    researchBrief: 'Test retrieval packing and cascading model routing.',
    mode: 'chat',
    status: 'active',
    createdAt: now,
    updatedAt: now,
    budgetCapUsd: budgetCapUsd ?? null,
    modelSettings: {
      defaultModel: 'openai:gpt-4o',
      thinkingLevel: 'LOW',
      subAgentCount: 2,
    },
    members: [],
    messages: [],
    evidence: [],
    report: {
      title: 'Test',
      markdown: '',
      updatedAt: now,
    },
    activity: [],
  } as unknown as CouncilSession;
}

// ===========================================================================
// 1. Hybrid Reciprocal Rank Fusion (RRF, k = 60)
// ===========================================================================

test('RRF fusion (k=60) lifts a chunk ranked #2 lexically and #2 semantically above single-signal #1 outliers', () => {
  const queryEmbedding = [1, 0, 0];
  const candidates: ContextCandidateChunk[] = [
    // #1 lexically, but #4 semantically (orthogonal vector) -> 1/61 + 1/64 = 0.032018
    {
      id: 'lex-outlier',
      evidenceId: 'ev-1',
      pageNumber: 2,
      sectionHeading: 'Introduction',
      text: 'Exact keyword match for solid-state lithium sulfide conductivity in introductory remarks.',
      lexicalScore: 10.0,
      embedding: [0.05, 0.99, 0],
    },
    // #2 lexically AND #2 semantically -> 1/62 + 1/62 = 0.032258 (MUST beat both single-signal #1 outliers!)
    {
      id: 'dual-consensus',
      evidenceId: 'ev-2',
      pageNumber: 5,
      sectionHeading: 'Results',
      text: 'Solid-state lithium sulfide electrolyte achieved 14.2 mS/cm ionic conductivity at 25 C.',
      lexicalScore: 8.5,
      embedding: [0.92, 0.39, 0],
    },
    // #4 lexically, but #1 semantically -> 1/64 + 1/61 = 0.032018
    {
      id: 'sem-outlier',
      evidenceId: 'ev-3',
      pageNumber: 7,
      sectionHeading: 'Discussion',
      text: 'Superionic crystalline ceramic transport channels reduce activation barriers at room temperature.',
      lexicalScore: 1.0,
      embedding: [0.99, 0.14, 0],
    },
    // #3 lexically, #3 semantically -> 1/63 + 1/63 = 0.031746
    {
      id: 'mid-tier',
      evidenceId: 'ev-4',
      pageNumber: 4,
      sectionHeading: 'Methods',
      text: 'Electrochemical impedance spectroscopy measured lithium electrolyte conductivity.',
      lexicalScore: 5.0,
      embedding: [0.6, 0.8, 0],
    },
  ];

  const fused = fuseReciprocalRank({
    query: 'solid-state lithium sulfide ionic conductivity',
    candidates,
    queryEmbedding,
    k: DEFAULT_RRF_K,
  });

  assert.equal(fused.k, 60);
  assert.equal(fused.usedDenseVectors, true);
  assert.equal(fused.degradedToLexical, false);
  assert.equal(fused.items[0].candidate.id, 'dual-consensus', 'Consensus #2+#2 chunk must outrank #1+#4 outliers');
  assert.equal(fused.items[0].lexicalRank, 2);
  assert.equal(fused.items[0].denseRank, 2);
  assert.ok(
    Math.abs(fused.items[0].rrfScore - (1 / 62 + 1 / 62)) < 1e-12,
    'RRF score must equal exact 1/(60+2) + 1/(60+2)',
  );
  assert.ok(fused.items[0].rrfScore > fused.items[1].rrfScore);
});

// ===========================================================================
// 2. MMR Diversification & Near-Duplicate Deduplication
// ===========================================================================

test('MMR deduplicates 4 near-identical chunks from the same paragraph and surfaces a contradicting/diverse chunk in top-K', () => {
  const candidates: ContextCandidateChunk[] = [
    {
      id: 'dup-1',
      evidenceId: 'ev-10',
      pageNumber: 3,
      sectionHeading: 'Clinical Efficacy',
      text: 'In the multicenter trial, Drug-X reduced systolic blood pressure by 14.2 mmHg across 420 adult patients with hypertension.',
      lexicalScore: 9.8,
    },
    {
      id: 'dup-2',
      evidenceId: 'ev-10',
      pageNumber: 3,
      sectionHeading: 'Clinical Efficacy',
      text: 'In the multicenter trial, Drug-X reduced systolic blood pressure by 14.2 mmHg across 420 adult patients diagnosed with hypertension.',
      lexicalScore: 9.6,
    },
    {
      id: 'dup-3',
      evidenceId: 'ev-10',
      pageNumber: 3,
      sectionHeading: 'Clinical Efficacy',
      text: 'In this multicenter trial, Drug-X reduced systolic blood pressure by 14.2 mmHg across 420 adult patients with hypertension.',
      lexicalScore: 9.4,
    },
    {
      id: 'dup-4',
      evidenceId: 'ev-10',
      pageNumber: 3,
      sectionHeading: 'Clinical Efficacy',
      text: 'In the multicenter trial, Drug-X reduced systolic blood pressure by 14.2 mmHg across 420 adult patients for hypertension.',
      lexicalScore: 9.2,
    },
    {
      id: 'contradicting-diverse',
      evidenceId: 'ev-11',
      pageNumber: 9,
      sectionHeading: 'Adverse Events & Replication',
      text: 'However, an independent European replication cohort observed no statistically significant reduction in blood pressure and reported elevated dizziness rates.',
      lexicalScore: 6.5,
    },
  ];

  const rrf = fuseReciprocalRank({
    query: 'Drug-X systolic blood pressure trial outcomes',
    candidates,
    k: 60,
  });

  // Mode A: MMR with default redundancy pruning (dropRedundant: true)
  const mmrPruned = rerankWithMmr({
    candidates: rrf.items,
    topK: 3,
    lambda: DEFAULT_MMR_LAMBDA,
    dropRedundant: true,
    redundancyThreshold: 0.82,
  });

  assert.equal(mmrPruned.selected.length, 2, '4 near-identical chunks must collapse to 1 plus the contradicting chunk');
  assert.equal(mmrPruned.droppedForRedundancy.length, 3, '3 near-duplicate chunks must be counted as droppedForRedundancy');
  assert.equal(mmrPruned.selected[0].candidate.id, 'dup-1');
  assert.equal(mmrPruned.selected[1].candidate.id, 'contradicting-diverse');

  // Mode B: Pure MMR reordering without hard-dropping still places the contradicting chunk in top-2
  const mmrReordered = rerankWithMmr({
    candidates: rrf.items,
    topK: 2,
    lambda: DEFAULT_MMR_LAMBDA,
    dropRedundant: false,
  });
  assert.equal(mmrReordered.selected.length, 2);
  assert.equal(mmrReordered.selected[0].candidate.id, 'dup-1');
  assert.equal(
    mmrReordered.selected[1].candidate.id,
    'contradicting-diverse',
    'Even without hard-dropping, MMR must surface the contradicting/diverse chunk at rank #2 ahead of dup-2..dup-4',
  );
});

// ===========================================================================
// 3. Contextual Chunk Enrichment, Strict Token Budget & Numeric Table Guarantee
// ===========================================================================

test('Provenance header enrichment is deterministic and idempotent (never duplicates headers)', () => {
  const first = enrichChunkWithProvenanceHeader({
    id: 'c1',
    evidenceId: 'ev-7',
    pageNumber: 4,
    sectionHeading: 'Methods & Protocol',
    text: 'All subjects underwent randomized double-blind allocation.',
  });
  assert.equal(first.header, '[ev-7 | p.4 | Methods & Protocol]');
  assert.equal(first.alreadyHadHeader, false);
  assert.equal(
    first.enrichedText,
    '[ev-7 | p.4 | Methods & Protocol]\nAll subjects underwent randomized double-blind allocation.',
  );

  // Re-enriching already enriched text must NOT duplicate header
  const second = enrichChunkWithProvenanceHeader({
    id: 'c1',
    evidenceId: 'ev-7',
    pageNumber: 4,
    sectionHeading: 'Methods & Protocol',
    text: first.enrichedText,
  });
  assert.equal(second.alreadyHadHeader, true);
  assert.equal(second.enrichedText, first.enrichedText);
  assert.equal(second.enrichedText.split('[ev-7 | p.4 | Methods & Protocol]').length - 1, 1);
});

test('Token-Budgeted Context Packing strictly obeys maxTokenBudget, preserves provenance headers, guarantees >=1 numeric table row, and emits telemetry', () => {
  const alphaProse =
    'Perovskite-silicon monolithic tandem solar modules demonstrated 33.7% power conversion efficiency under AM1.5G illumination with sputtered tin-oxide recombination junctions and conformal glass-glass encapsulation barriers across 1,500 continuous hours. '.repeat(
      3,
    );
  const betaProse =
    'Accelerated damp-heat chamber diagnostics at 85 degrees Celsius and 85 percent relative humidity identified halide phase segregation along grain boundaries, requiring fluorinated ammonium passivators to prevent open-circuit voltage decay. '.repeat(
      3,
    );
  const gammaProse =
    'Techno-economic levelized cost modeling across gigawatt factories shows roll-to-roll slot-die coating reduces capital expenditure by 28 dollars per kilowatt while silver-free copper metallization mitigates supply chain bottlenecks. '.repeat(
      3,
    );

  const chunks: ContextCandidateChunk[] = [
    {
      id: 'c1',
      evidenceId: 'ev-1',
      pageNumber: 3,
      sectionHeading: 'Device Performance',
      text: alphaProse,
      lexicalScore: 9.5,
    },
    {
      id: 'c1-dup',
      evidenceId: 'ev-1',
      pageNumber: 3,
      sectionHeading: 'Device Performance',
      text: alphaProse,
      lexicalScore: 9.4,
    },
    {
      id: 'c2',
      evidenceId: 'ev-2',
      pageNumber: 6,
      sectionHeading: 'Thermal Cycling',
      text: betaProse,
      lexicalScore: 8.2,
    },
    {
      id: 'c3',
      evidenceId: 'ev-3',
      pageNumber: 8,
      sectionHeading: 'Cost Breakdown',
      text: gammaProse,
      lexicalScore: 7.1,
    },
  ];

  const tables: ContextCandidateTable[] = [
    {
      id: 'tbl-1',
      evidenceId: 'ev-1',
      title: 'Perovskite Tandem Efficiency Benchmarks',
      pageNumber: 5,
      headers: ['Architecture', 'Efficiency', 'StabilityHours'],
      rows: [
        ['Baseline Silicon', '26.1%', '2000'],
        ['Perovskite-Si Tandem', '33.7%', '1500'],
        ['All-Perovskite', '28.4%', '900'],
      ],
      score: 9.0,
    },
  ];

  const maxTokenBudget = 220;
  const packed = packContextWithBudget({
    query: 'Perovskite-Si Tandem achieved 33.7% efficiency across 1500 hours',
    chunks,
    tables,
    maxTokenBudget,
    maxChunks: 4,
    maxTables: 2,
    dropRedundant: true,
  });

  // Strict token budget invariant
  const actualTokens = estimateTokens(packed.formattedContext);
  assert.ok(
    actualTokens <= maxTokenBudget,
    `actual tokens (${actualTokens}) must NEVER exceed maxTokenBudget (${maxTokenBudget})`,
  );
  assert.equal(packed.telemetry.estimatedTokensUsed, actualTokens);
  assert.ok(packed.telemetry.budgetUtilization > 0 && packed.telemetry.budgetUtilization <= 1);

  // Provenance header preserved
  assert.ok(
    packed.formattedContext.includes('[ev-1 | p.3 | Device Performance]'),
    'Packed context must preserve compact provenance header',
  );

  // Numeric claim table guarantee: at least 1 top-ranked table row MUST be included
  assert.equal(packed.telemetry.guaranteedTableRowIncluded, true);
  assert.ok(packed.selectedTables.length >= 1);
  assert.ok(packed.selectedTables[0].includedRows >= 1);
  assert.ok(
    packed.formattedContext.includes('33.7%'),
    'Top-ranked numeric table row (33.7%) must be prioritized and included inside budget',
  );

  // Accurate telemetry accounting
  assert.equal(packed.telemetry.candidateCount, 5); // 4 chunks + 1 table
  assert.equal(packed.telemetry.droppedForRedundancy, 1); // c1-dup
  assert.ok(packed.telemetry.droppedForBudget >= 1, 'Overflowing chunks must be tracked in droppedForBudget');
  assert.equal(
    packed.telemetry.selectedCount,
    packed.selectedChunks.length + packed.selectedTables.length,
  );
});

test('passageRetriever and ragVault integrations preserve provenance headers, MMR deduplication, and strict token budget', async () => {
  const ev: EvidenceRecord = {
    id: 'ev-int-1',
    title: 'Grid Battery Durability Study',
    url: 'https://example.org/grid-battery',
    provider: 'openalex',
    query: 'sodium-ion cycle retention',
    rawSnippet: 'Sodium-ion grid battery achieved 91.2% retention.',
    fullTextExcerpt: '',
    extractedFacts: ['91.2% cycle retention at 2,000 cycles'],
    retrievedBy: 'scout-1',
    retrievedAt: new Date().toISOString(),
  };

  const retrieved = await retrieveEvidenceContextForClaim(
    'Sodium-ion battery reached 91.2% retention across 2000 cycles',
    ev,
    {
      maxTokenBudget: 180,
      topKChunks: 4,
      chunkLoader: () => ({
        docId: 'doc-1',
        title: ev.title,
        chunks: [
          {
            id: 'c1',
            pageNumber: 4,
            sectionHeading: 'Cycle Life',
            text: 'Sodium-ion battery cells maintained 91.2% capacity retention across 2000 charge-discharge cycles at 25 C.',
            charStart: 0,
            charEnd: 110,
          },
          {
            id: 'c2',
            pageNumber: 4,
            sectionHeading: 'Cycle Life',
            text: 'Sodium-ion battery cells maintained 91.2% capacity retention over 2000 charge-discharge cycles at 25 C.',
            charStart: 110,
            charEnd: 220,
          },
          {
            id: 'c3',
            pageNumber: 8,
            sectionHeading: 'Cold-Weather Limitations',
            text: 'At sub-zero temperatures (-20 C), internal impedance rose sharply and retention dropped to 74.5%, contradicting ambient-temperature projections.',
            charStart: 220,
            charEnd: 370,
          },
        ],
        tables: [
          {
            id: 't1',
            title: 'Temperature Cycle Retention',
            pageNumber: 5,
            headers: ['Temp', 'Cycles', 'Retention'],
            rows: [
              ['25 C', '2000', '91.2%'],
              ['-20 C', '2000', '74.5%'],
            ],
          },
        ],
      }),
    },
  );

  assert.ok(retrieved.packingTelemetry);
  assert.ok(retrieved.packingTelemetry!.estimatedTokensUsed <= 180);
  assert.equal(retrieved.packingTelemetry!.droppedForRedundancy, 1);
  assert.equal(retrieved.packingTelemetry!.guaranteedTableRowIncluded, true);
  assert.ok(retrieved.formattedContext.includes('[ev-int-1 | p.4 | Cycle Life]'));
  assert.ok(retrieved.chunks.some((c) => c.id === 'c3'), 'Diverse cold-weather chunk must be surfaced');

  // Verify ragVault packLibrarySearchHits deduplication & budget adherence
  const makeHit = (chunkId: string, pageNumber: number, section: string, text: string, lex: number, vec: number): LibrarySearchHit => ({
    chunkId,
    docId: 'doc-v1',
    docTitle: 'Electrochemistry Review',
    filename: 'review.pdf',
    kind: 'pdf',
    pageNumber,
    page: pageNumber,
    sectionHeading: section,
    text,
    snippet: text.slice(0, 120),
    hybridScore: Math.max(lex, vec),
    score: Math.max(lex, vec),
    vectorScore: vec,
    lexicalScore: lex,
    rrfRank: 1,
    matchedTerms: ['sodium', 'retention'],
    tokenEstimate: estimateTokens(text),
    isTableChunk: false,
  });

  const vaultPacked = packLibrarySearchHits({
    query: 'sodium-ion retention',
    maxTokenBudget: 120,
    hits: [
      makeHit('h1', 2, 'Results', 'Sodium-ion cathodes retained 91.2% capacity over 2000 cycles in laboratory cells.', 0.95, 0.91),
      makeHit('h2', 2, 'Results', 'Sodium-ion cathodes retained 91.2% capacity over 2000 cycles in laboratory cells.', 0.93, 0.90),
      makeHit('h3', 7, 'Failure Modes', 'Hard-carbon anodes exhibited irreversible sodium plating under rapid 4C charging rates.', 0.65, 0.88),
    ],
  });

  assert.equal(vaultPacked.telemetry.droppedForRedundancy, 1);
  assert.ok(vaultPacked.telemetry.estimatedTokensUsed <= 120);
  assert.ok(vaultPacked.hits.some((h) => h.chunkId === 'h3'));
  assert.ok(vaultPacked.citationMap.has('C1'));
});

// ===========================================================================
// 4. Confidence-Gated Cascading Model Routing
// ===========================================================================

test('Cascading router resolves high-confidence calls on fastModel with 0 frontier calls', async () => {
  const calledModels: string[] = [];
  const mockCaller = async (p: ModelGenerationParams): Promise<ModelGenerationResult> => {
    calledModels.push(p.model);
    return {
      text: JSON.stringify({ verdict: 'supported', confidence: 0.94 }),
      usedModel: p.model,
      durationMs: 12,
      truncated: false,
      finishReason: 'stop',
    };
  };

  const res = await executeCascadingModelRoute({
    fastModel: 'openai:gpt-4o-mini',
    frontierModel: 'openai:gpt-4o',
    thinkingLevel: 'LOW',
    systemInstruction: 'Return JSON verdict.',
    contents: 'Check claim C1.',
    responseMimeType: 'application/json',
    minConfidence: 0.8,
    callModel: mockCaller,
    validator: (r) => {
      const parsed = JSON.parse(r.text) as { confidence: number };
      return { ok: true, confidence: parsed.confidence };
    },
  });

  assert.deepEqual(calledModels, ['openai:gpt-4o-mini'], 'Frontier model must NEVER be called when fast tier passes');
  assert.equal(res.tierUsed, 'fast');
  assert.equal(res.escalated, false);
  assert.equal(res.escalationReason, undefined);
  assert.equal(res.fastConfidence, 0.94);
  assert.deepEqual(res.parsedJson, { verdict: 'supported', confidence: 0.94 });
});

test('Cascading router automatically escalates low-confidence, validator-rejected, truncated, and invalid-JSON fast outputs to frontierModel', async () => {
  const scenarios: Array<{
    name: string;
    fastResp: ModelGenerationResult;
    validator?: (r: ModelGenerationResult) => { ok: boolean; confidence: number; reason?: string };
    expectedReasonPattern: RegExp;
  }> = [
    {
      name: 'low confidence (< 0.8)',
      fastResp: {
        text: JSON.stringify({ verdict: 'supported', confidence: 0.52 }),
        usedModel: 'fast-model',
        durationMs: 10,
        truncated: false,
        finishReason: 'stop',
      },
      validator: () => ({ ok: true, confidence: 0.52, reason: 'ambiguous entailment' }),
      expectedReasonPattern: /ambiguous entailment/i,
    },
    {
      name: 'validator ok === false',
      fastResp: {
        text: JSON.stringify({ verdict: 'invalid_enum' }),
        usedModel: 'fast-model',
        durationMs: 10,
        truncated: false,
        finishReason: 'stop',
      },
      validator: () => ({ ok: false, confidence: 0.95, reason: 'schema enum violation' }),
      expectedReasonPattern: /schema enum violation/i,
    },
    {
      name: 'truncated === true',
      fastResp: {
        text: JSON.stringify({ verdict: 'supported' }),
        usedModel: 'fast-model',
        durationMs: 10,
        truncated: true,
        finishReason: 'length',
      },
      validator: () => ({ ok: true, confidence: 0.99 }),
      expectedReasonPattern: /truncated_output/i,
    },
    {
      name: 'invalid JSON parse failure',
      fastResp: {
        text: '{"verdict": "supported", "broken": [1, 2',
        usedModel: 'fast-model',
        durationMs: 10,
        truncated: false,
        finishReason: 'stop',
      },
      validator: () => ({ ok: true, confidence: 0.99 }),
      expectedReasonPattern: /json_parse_failed/i,
    },
  ];

  for (const scenario of scenarios) {
    const called: Array<{ model: string; idempotencyKey?: string }> = [];
    let escalationHookCalled = false;

    const res = await executeCascadingModelRoute({
      fastModel: 'fast-model',
      frontierModel: 'frontier-model',
      thinkingLevel: 'LOW',
      systemInstruction: 'Audit claim.',
      contents: `Scenario: ${scenario.name}`,
      responseMimeType: 'application/json',
      idempotencyKey: `idem-${scenario.name}`,
      minConfidence: 0.8,
      validator: scenario.validator,
      onEscalation: () => {
        escalationHookCalled = true;
      },
      callModel: async (p) => {
        called.push({ model: p.model, idempotencyKey: p.idempotencyKey });
        if (p.model === 'fast-model') return scenario.fastResp;
        return {
          text: JSON.stringify({ verdict: 'contradicted', resolvedBy: 'frontier' }),
          usedModel: 'frontier-model',
          durationMs: 45,
          truncated: false,
          finishReason: 'stop',
        };
      },
    });

    assert.equal(called.length, 2, `[${scenario.name}] must call fast then frontier`);
    assert.equal(called[0].model, 'fast-model');
    assert.equal(called[1].model, 'frontier-model');
    assert.notEqual(
      called[0].idempotencyKey,
      called[1].idempotencyKey,
      'Fast and frontier tiers must receive distinct scoped idempotency keys',
    );
    assert.equal(escalationHookCalled, true);
    assert.equal(res.tierUsed, 'frontier', `[${scenario.name}] must report tierUsed=frontier`);
    assert.equal(res.escalated, true);
    assert.match(res.escalationReason ?? '', scenario.expectedReasonPattern);
    assert.equal(res.usedModel, 'frontier-model');
    assert.deepEqual(res.parsedJson, { verdict: 'contradicted', resolvedBy: 'frontier' });
  }
});

test('callWithCascadingModelRouting integrates with modelGateway unifiedCache, costLedger conservation, AbortSignal, and BudgetExceededError', async () => {
  await withTempProviderAndLedger(async ({ cacheDir }) => {
    setProviderKey('openai', { apiKey: 'sk-openai-cascade-test-1234567890' });
    const session = makeMinimalSession('cascade-gateway-session');
    const breaker = new ProviderCircuitBreaker();
    const isolatedCache = createLlmResponseCache({
      namespace: 'cascade-test-cache',
      diskDir: cacheDir,
      registerGlobally: false,
    });

    const requestedModels: string[] = [];
    const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
      const model = body.model ?? 'unknown';
      requestedModels.push(model);

      if (model === 'gpt-4o-mini') {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: { content: JSON.stringify({ verdict: 'uncertain', score: 0.45 }) },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 10_000, completion_tokens: 1_000, total_tokens: 11_000 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response(
        JSON.stringify({
          choices: [
            {
              message: { content: JSON.stringify({ verdict: 'supported', score: 0.96 }) },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 10_000, completion_tokens: 1_000, total_tokens: 11_000 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    // 1. First run: fastModel returns low confidence -> escalates to frontierModel; both calls accounted cleanly in costLedger
    const escalatedRes = await runWithTelemetryContext(
      { session, agentName: 'nli-auditor', stage: 'nli_verification' },
      () =>
        callWithCascadingModelRouting({
          fastModel: 'openai:gpt-4o-mini',
          frontierModel: 'openai:gpt-4o',
          thinkingLevel: 'LOW',
          systemInstruction: 'Return JSON verdict.',
          contents: 'Evaluate claim X against ev-1.',
          responseMimeType: 'application/json',
          stage: 'nli_verification',
          idempotencyKey: 'cascade-claim-x',
          minConfidence: 0.8,
          circuitBreaker: breaker,
          fetchImpl: mockFetch,
          responseCache: isolatedCache,
          validator: (r) => {
            const p = JSON.parse(r.text) as { score: number };
            return { ok: true, confidence: p.score };
          },
        }),
    );

    assert.equal(escalatedRes.tierUsed, 'frontier');
    assert.equal(escalatedRes.escalated, true);
    assert.deepEqual(requestedModels, ['gpt-4o-mini', 'gpt-4o']);

    const summaryAfterFirst = getSessionUsageSummary(session.id);
    assert.equal(summaryAfterFirst.totalCalls, 2);
    const providerSum = Object.values(summaryAfterFirst.byProvider).reduce((s, b) => s + b.costUsd, 0);
    assert.ok(
      Math.abs(providerSum - summaryAfterFirst.totalCostUsd) < 1e-6,
      'costLedger conservation invariant must hold after cascade escalation',
    );

    // 2. Second identical run hits unifiedCache for both fast and frontier -> 0 additional upstream calls, totalCostUsd unchanged
    const cachedRes = await runWithTelemetryContext(
      { session, agentName: 'nli-auditor', stage: 'nli_verification' },
      () =>
        callWithCascadingModelRouting({
          fastModel: 'openai:gpt-4o-mini',
          frontierModel: 'openai:gpt-4o',
          thinkingLevel: 'LOW',
          systemInstruction: 'Return JSON verdict.',
          contents: 'Evaluate claim X against ev-1.',
          responseMimeType: 'application/json',
          stage: 'nli_verification',
          idempotencyKey: 'cascade-claim-x',
          minConfidence: 0.8,
          circuitBreaker: breaker,
          fetchImpl: mockFetch,
          responseCache: isolatedCache,
          validator: (r) => {
            const p = JSON.parse(r.text) as { score: number };
            return { ok: true, confidence: p.score };
          },
        }),
    );
    assert.equal(requestedModels.length, 2, 'Cached replay must make 0 additional upstream calls');
    assert.equal(cachedRes.cacheHit, true);
    assert.equal(getSessionUsageSummary(session.id).totalCostUsd, summaryAfterFirst.totalCostUsd);

    // 3. AbortSignal prevents any model invocation
    const abortedCtrl = new AbortController();
    abortedCtrl.abort();
    await assert.rejects(
      () =>
        callWithCascadingModelRouting({
          fastModel: 'openai:gpt-4o-mini',
          frontierModel: 'openai:gpt-4o',
          thinkingLevel: 'LOW',
          systemInstruction: 'Test abort.',
          contents: 'Aborted call.',
          signal: abortedCtrl.signal,
          circuitBreaker: breaker,
          fetchImpl: mockFetch,
          responseCache: isolatedCache,
        }),
      (err: unknown) => err instanceof Error && err.name === 'AbortError',
    );
    assert.equal(requestedModels.length, 2);

    // 4. BudgetExceededError stops execution before calling either tier
    setSessionBudgetCap(session.id, 0.0001);
    session.budgetCapUsd = 0.0001;
    await assert.rejects(
      () =>
        runWithTelemetryContext({ session, agentName: 'nli-auditor', stage: 'nli_verification' }, () =>
          callWithCascadingModelRouting({
            fastModel: 'openai:gpt-4o-mini',
            frontierModel: 'openai:gpt-4o',
            thinkingLevel: 'LOW',
            systemInstruction: 'Budget test.',
            contents: 'New uncached prompt.',
            bypassCache: true,
            circuitBreaker: breaker,
            fetchImpl: mockFetch,
            responseCache: isolatedCache,
          }),
        ),
      (err: unknown) => err instanceof BudgetExceededError,
    );
    assert.equal(requestedModels.length, 2, 'BudgetExceededError must prevent all upstream calls');
  });
});

// ===========================================================================
// 5. Graceful Degradation When Dense Vectors Are Empty or Missing
// ===========================================================================

test('Graceful degradation falls back cleanly to pure lexical ranking when dense vectors are empty, missing, or mismatched', () => {
  const candidates: ContextCandidateChunk[] = [
    {
      id: 'c-high-lex',
      evidenceId: 'ev-20',
      pageNumber: 1,
      sectionHeading: 'Abstract',
      text: 'Cryogenic niobium superconducting resonator quality factor reached 2.4e10 at 1.5 K.',
      embedding: [], // empty vector
    },
    {
      id: 'c-low-lex',
      evidenceId: 'ev-20',
      pageNumber: 2,
      sectionHeading: 'Acknowledgements',
      text: 'The authors thank the administrative office and funding agency for travel grants.',
      embedding: undefined, // missing vector
    },
  ];

  // Case A: queryEmbedding is empty array []
  const resEmptyQuery = packContextWithBudget({
    query: 'niobium superconducting resonator quality factor',
    queryEmbedding: [],
    chunks: candidates,
    maxTokenBudget: 400,
  });
  assert.equal(resEmptyQuery.telemetry.usedDenseVectors, false);
  assert.equal(resEmptyQuery.telemetry.degradedToLexical, true);
  assert.equal(resEmptyQuery.selectedChunks[0].candidate.id, 'c-high-lex');
  assert.ok(Number.isFinite(resEmptyQuery.selectedChunks[0].rrfScore));

  // Case B: queryEmbedding is undefined and chunk embeddings are mismatched dimensions
  const resMismatch = fuseReciprocalRank({
    query: 'niobium superconducting resonator quality factor',
    queryEmbedding: [0.5, 0.5, 0.5],
    candidates: [
      { ...candidates[0], embedding: [1, 0] }, // wrong dimension
      { ...candidates[1], embedding: [0, 1] }, // wrong dimension
    ],
  });
  assert.equal(resMismatch.usedDenseVectors, false);
  assert.equal(resMismatch.degradedToLexical, true);
  assert.equal(resMismatch.items[0].candidate.id, 'c-high-lex');
  assert.equal(resMismatch.items[0].denseRank, undefined);
  assert.ok(
    Math.abs(resMismatch.items[0].rrfScore - 1 / (DEFAULT_RRF_K + 1)) < 1e-12,
    'Degraded lexical-only RRF score must equal exact 1/(60+1)',
  );
});

test('Incremental O(K*N) rerankWithMmr matches naive O(K^2*N) MMR bit-for-bit across large pools, embeddings, and redundancy pruning', () => {
  const candidates: ContextCandidateChunk[] = [];
  const topics = [
    'solid-state lithium sulfide electrolyte ionic conductivity cycling',
    'perovskite tandem photovoltaic stability moisture barrier',
    'multicenter sepsis biomarker sensitivity clinical cohort',
    'carbon capture amine sorbent desorption enthalpy',
  ];
  for (let i = 0; i < 120; i += 1) {
    const base = topics[i % topics.length];
    const angle = (i * 0.17) % (Math.PI * 2);
    candidates.push({
      id: `mmr-c-${i + 1}`,
      evidenceId: `ev-${(i % 10) + 1}`,
      pageNumber: (i % 8) + 1,
      sectionHeading: `Sec ${(i % 5) + 1}`,
      text:
        i % 7 === 0
          ? `${base} identical duplicate paragraph for redundancy testing`
          : `${base} variant-${Math.floor(i / 4)} trial-${i} observed ${40 + (i % 50)}% efficiency`,
      lexicalScore: 15 - i * 0.08,
      embedding: [Math.cos(angle), Math.sin(angle), ((i % 5) - 2) * 0.25],
    });
  }

  const rrf = fuseReciprocalRank({
    query: 'solid-state lithium sulfide electrolyte conductivity',
    queryEmbedding: [1, 0, 0],
    candidates,
  });

  // Naive reference O(K^2*N) implementation
  const naiveMmr = (
    items: RrfFusedCandidate<ContextCandidateChunk>[],
    topK: number,
    dropRedundant: boolean,
    metric: 'auto' | 'jaccard' | 'cosine',
  ) => {
    const lambda = DEFAULT_MMR_LAMBDA;
    const threshold = 0.82;
    let maxRel = 0;
    for (const it of items) if (it.rrfScore > maxRel) maxRel = it.rrfScore;
    const normRel = (s: number) => (maxRel <= 0 || s <= 0 ? 0 : Math.min(1, s / maxRel));
    const tokSets = new Map<string, Set<string>>();
    const getTok = (c: ContextCandidateChunk) => {
      let s = tokSets.get(c.id);
      if (!s) {
        s = new Set(tokenizeForContext(c.text));
        tokSets.set(c.id, s);
      }
      return s;
    };
    const pairSim = (a: ContextCandidateChunk, b: ContextCandidateChunk) => {
      if (metric === 'cosine' || metric === 'auto') {
        const cos = cosineSimilarity(a.embedding, b.embedding);
        if (cos !== undefined) {
          const nc = Math.max(0, Math.min(1, cos));
          if (metric === 'cosine') return nc;
          return Math.max(nc, tokenJaccardSimilarity(getTok(a), getTok(b)));
        }
      }
      return tokenJaccardSimilarity(getTok(a), getTok(b));
    };

    const rem = [...items];
    const sel: Array<{ id: string; mmrScore: number; maxSim: number }> = [];
    const dropped: string[] = [];

    while (rem.length > 0 && sel.length < topK) {
      if (sel.length === 0) {
        const first = rem.shift()!;
        sel.push({ id: first.candidate.id, mmrScore: lambda * normRel(first.rrfScore), maxSim: 0 });
        continue;
      }
      if (dropRedundant) {
        const lastCand = items.find((x) => x.candidate.id === sel[sel.length - 1].id)!.candidate;
        for (let i = rem.length - 1; i >= 0; i -= 1) {
          if (pairSim(rem[i].candidate, lastCand) >= threshold) {
            dropped.push(rem[i].candidate.id);
            rem.splice(i, 1);
          }
        }
        if (rem.length === 0) break;
      }
      let bestPos = 0;
      let bestMmr = -Infinity;
      let bestMaxSim = 0;
      for (let i = 0; i < rem.length; i += 1) {
        let maxSim = 0;
        for (const s of sel) {
          const sCand = items.find((x) => x.candidate.id === s.id)!.candidate;
          const sim = pairSim(rem[i].candidate, sCand);
          if (sim > maxSim) maxSim = sim;
        }
        const score = lambda * normRel(rem[i].rrfScore) - (1 - lambda) * maxSim;
        if (
          score > bestMmr + 1e-12 ||
          (Math.abs(score - bestMmr) <= 1e-12 && rem[i].rrfScore > rem[bestPos].rrfScore)
        ) {
          bestMmr = score;
          bestPos = i;
          bestMaxSim = maxSim;
        }
      }
      const chosen = rem.splice(bestPos, 1)[0];
      sel.push({ id: chosen.candidate.id, mmrScore: bestMmr, maxSim: bestMaxSim });
    }
    return { sel, dropped };
  };

  for (const metric of ['auto', 'jaccard', 'cosine'] as const) {
    for (const dropRedundant of [true, false]) {
      const fast = rerankWithMmr({
        candidates: rrf.items,
        topK: 35,
        dropRedundant,
        similarityMetric: metric,
      });
      const ref = naiveMmr(rrf.items, 35, dropRedundant, metric);

      assert.deepEqual(
        fast.selected.map((s) => s.candidate.id),
        ref.sel.map((s) => s.id),
        `Selected IDs must match naive MMR for metric=${metric}, dropRedundant=${dropRedundant}`,
      );
      assert.deepEqual(
        fast.droppedForRedundancy.map((d) => d.candidate.id),
        ref.dropped,
        `Dropped redundancy IDs & order must match naive MMR for metric=${metric}, dropRedundant=${dropRedundant}`,
      );
      for (let i = 0; i < ref.sel.length; i += 1) {
        assert.ok(
          Math.abs(fast.selected[i].mmrScore - ref.sel[i].mmrScore) < 1e-12,
          `mmrScore mismatch at index ${i} for metric=${metric}`,
        );
        assert.ok(
          Math.abs(fast.selected[i].maxSimilarityToSelected - ref.sel[i].maxSim) < 1e-12,
          `maxSim mismatch at index ${i} for metric=${metric}`,
        );
      }
    }
  }

  // Verify RRF pre-cap fallback fills maxChunks even when the first 280 candidates are all near-duplicates
  const dupFlood: ContextCandidateChunk[] = [];
  for (let i = 0; i < 280; i += 1) {
    dupFlood.push({
      id: `dup-flood-${i}`,
      text: 'Identical repeated boilerplate paragraph about solid-state electrolyte performance.',
      lexicalScore: 100 - i * 0.01,
    });
  }
  for (let i = 0; i < 6; i += 1) {
    dupFlood.push({
      id: `unique-tail-${i}`,
      text: `Distinct tail finding number ${i} covering domain alpha${i} beta${i} gamma${i} delta${i}.`,
      lexicalScore: 10 - i * 0.1,
    });
  }
  const packedFlood = packContextWithBudget({
    query: 'solid-state electrolyte performance',
    chunks: dupFlood,
    maxTokenBudget: 4000,
    maxChunks: 5,
    dropRedundant: true,
  });
  assert.equal(packedFlood.selectedChunks.length, 5, 'RRF pre-cap fallback must still fill maxChunks=5 past duplicate flood');
  assert.ok(packedFlood.selectedChunks.some((c) => c.candidate.id.startsWith('unique-tail-')));
});
