import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {
  IDEA_FACETS,
  type DecomposedFacets,
  type NoveltyCandidatePaper,
  type NoveltyCell,
  type NoveltyCellsRecord,
  type NoveltyProgressEvent,
} from '../../src/council/noveltyTypes';
import {
  deleteNoveltyAnalysis,
  getNoveltyAnalysisById,
  listNoveltyAnalysesBySession,
} from '../noveltyDb';
import { closeProjectsDb, setProjectsDbPathForTests } from '../projectsDb';
import { createNoveltyRouter } from '../routes/noveltyRoutes';
import { FeatureRuntime, isAbortError } from './featureRuntime';
import {
  analyzeIdeaNovelty,
  computeOverallOverlapScore,
  computeResidualNoveltyCombinations,
  deduplicateCandidatePapers,
  enforceCellGrounding,
  normalizeDoiForDedup,
  normalizeTitleFingerprint,
  rankCandidatesByOverlap,
  verifyVerbatimPassageGrounding,
  type NoveltyEngineDependencies,
  type RawNoveltyCandidate,
} from './noveltyEngine';

async function withIsolatedProjectsDb(fn: () => Promise<void> | void): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-novelty-test-'));
  const dbPath = path.join(tmpDir, 'projects.db');
  setProjectsDbPathForTests(dbPath);
  try {
    await fn();
  } finally {
    closeProjectsDb();
    setProjectsDbPathForTests(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function makeCells(statuses: Record<(typeof IDEA_FACETS)[number], NoveltyCell['status']>): NoveltyCellsRecord {
  const out = {} as NoveltyCellsRecord;
  for (const facet of IDEA_FACETS) {
    out[facet] = {
      status: statuses[facet],
      explanation: `Assessment for ${facet}`,
      verbatimPassage: 'Verbatim source passage supporting this facet rating.',
      confidence: 0.85,
      grounded: true,
    };
  }
  return out;
}

test('DOI and normalized title fingerprint deduplication merges metadata, vaultDocId, and passages', () => {
  assert.equal(normalizeDoiForDedup('https://doi.org/10.1038/S41586-024-00001-X'), '10.1038/s41586-024-00001-x');
  assert.equal(
    normalizeTitleFingerprint('Café-Style Stepped–Wedge Trials: A Meta-Analysis!'),
    'cafe style stepped wedge trials a meta analysis',
  );

  const raw: RawNoveltyCandidate[] = [
    {
      paperId: 'vault:doc-1',
      title: 'Structured Napping in Night-Shift ICU Nurses',
      authors: ['Alice Rivera'],
      year: 2023,
      venue: 'Local Library',
      doi: null,
      citationCount: null,
      url: '',
      abstract: 'Short local abstract.',
      passages: [{ text: 'Nurses took a 20-minute nap at 02:30 during 12-hour ICU night shifts.', page: 4 }],
      vaultDocId: 'doc-1',
      sourceChannel: 'vault',
      citationRelation: 'vault',
    },
    {
      paperId: 'W99887766',
      title: 'Structured napping in night shift ICU nurses!',
      authors: ['Alice Rivera', 'Bob Chen'],
      year: 2023,
      venue: 'Critical Care Medicine',
      doi: 'https://doi.org/10.1097/CCM.0000000000001234',
      citationCount: 84,
      url: 'https://doi.org/10.1097/ccm.0000000000001234',
      abstract:
        'A much longer authoritative abstract describing the stepped-wedge nap protocol in tertiary hospital ICU wards.',
      passages: [{ text: 'A much longer authoritative abstract describing the stepped-wedge nap protocol.' }],
      openAlexId: 'W99887766',
      sourceChannel: 'openalex',
      citationRelation: 'seed',
    },
    {
      paperId: 's2-dup-by-doi',
      title: 'Slightly Renamed Title Sharing Same DOI',
      authors: ['Alice Rivera', 'Bob Chen', 'Carol Wu'],
      year: 2023,
      venue: 'Critical Care Medicine',
      doi: '10.1097/ccm.0000000000001234',
      citationCount: 112,
      url: 'https://semanticscholar.org/paper/xyz',
      abstract: 'Short s2 snippet.',
      passages: [{ text: 'Additional S2 passage.' }],
      sourceChannel: 'semantic_scholar',
      citationRelation: 'cited_by',
    },
    {
      paperId: 'W11223344',
      title: 'Distinct Outpatient Burnout Survey',
      authors: ['Dana Kim'],
      year: 2021,
      venue: 'BMJ Open',
      doi: '10.1136/bmjopen-2021-000111',
      citationCount: 19,
      url: 'https://doi.org/10.1136/bmjopen-2021-000111',
      abstract: 'Cross-sectional survey of outpatient clinicians.',
      passages: [],
      openAlexId: 'W11223344',
      sourceChannel: 'openalex',
      citationRelation: 'reference',
    },
  ];

  const deduped = deduplicateCandidatePapers(raw);
  assert.equal(deduped.length, 2);

  const merged = deduped[0];
  assert.equal(merged.vaultDocId, 'doc-1');
  assert.equal(merged.openAlexId, 'W99887766');
  assert.equal(merged.doi, '10.1097/ccm.0000000000001234');
  assert.equal(merged.citationCount, 112);
  assert.equal(merged.authors.length, 3);
  assert.equal(merged.citationRelation, 'vault');
  assert.ok(merged.abstract.includes('authoritative abstract'));
  assert.ok(merged.passages.some((p) => p.page === 4));
});

test('verbatim passage grounding verifies exact/normalized quotes and downgrades hallucinated cells', () => {
  const sourceText =
    'We conducted a stepped-wedge cluster randomized trial across six tertiary hospital ICUs. ' +
    'Early-career nurses assigned to a 20-minute structured nap protocol exhibited lower emotional exhaustion scores.';
  const passages = [
    {
      text: 'Early-career nurses assigned to a 20-minute structured nap protocol exhibited lower emotional exhaustion scores.',
      page: 7,
    },
  ];

  // Exact match
  const exact = verifyVerbatimPassageGrounding(
    'stepped-wedge cluster randomized trial across six tertiary hospital ICUs',
    sourceText,
    passages,
  );
  assert.equal(exact.grounded, true);
  assert.equal(exact.matchKind, 'exact');

  // Whitespace & curly-quote normalized match + page resolution
  const normalized = verifyVerbatimPassageGrounding(
    '“Early-career   nurses assigned to a 20–minute structured nap protocol exhibited lower emotional exhaustion scores.”',
    sourceText,
    passages,
  );
  assert.equal(normalized.grounded, true);
  assert.equal(normalized.matchKind, 'normalized');
  assert.equal(normalized.sourcePage, 7);

  // Hallucinated / paraphrased quote must be rejected and downgraded
  const fabricatedCell: NoveltyCell = {
    status: 'same',
    explanation: 'Uses identical wearable EEG headbands during day shifts.',
    verbatimPassage: 'Nurses wore wireless EEG headbands during 8-hour daytime outpatient shifts.',
    confidence: 0.94,
  };
  const enforced = enforceCellGrounding(fabricatedCell, sourceText, passages);
  assert.equal(enforced.status, 'unknown');
  assert.equal(enforced.grounded, false);
  assert.equal(enforced.verbatimPassage, '');
  assert.ok(enforced.confidence <= 0.2);
  assert.match(enforced.explanation, /downgraded to unknown/i);

  // Too-short quote (< 3 words) must also be rejected
  const shortQuoteCell: NoveltyCell = {
    status: 'partly_same',
    explanation: 'Matches ICU setting.',
    verbatimPassage: 'hospital ICUs',
    confidence: 0.7,
  };
  const enforcedShort = enforceCellGrounding(shortQuoteCell, sourceText, passages);
  assert.equal(enforcedShort.status, 'unknown');
  assert.equal(enforcedShort.grounded, false);
});

test('overlap score calculation, descending ranking, and residual novelty combinations', () => {
  const highCells = makeCells({
    question: 'same',
    population: 'same',
    method: 'partly_same',
    setting: 'different',
    outcome: 'same',
  });
  const midCells = makeCells({
    question: 'partly_same',
    population: 'different',
    method: 'same',
    setting: 'different',
    outcome: 'partly_same',
  });
  const lowCells = makeCells({
    question: 'different',
    population: 'different',
    method: 'different',
    setting: 'different',
    outcome: 'different',
  });

  const highScore = computeOverallOverlapScore(highCells);
  const midScore = computeOverallOverlapScore(midCells);
  const lowScore = computeOverallOverlapScore(lowCells);

  assert.ok(highScore > midScore);
  assert.ok(midScore > lowScore);
  assert.equal(lowScore, 0);

  const candidates: NoveltyCandidatePaper[] = [
    {
      paperId: 'low',
      title: 'Low Overlap Study',
      authors: ['Author C'],
      year: 2020,
      venue: 'Journal C',
      doi: null,
      citationCount: 500,
      url: '',
      cells: lowCells,
      overallOverlapScore: lowScore,
    },
    {
      paperId: 'high',
      title: 'High Overlap Study',
      authors: ['Author A'],
      year: 2024,
      venue: 'Journal A',
      doi: '10.1000/high',
      citationCount: 25,
      url: '',
      cells: highCells,
      overallOverlapScore: highScore,
    },
    {
      paperId: 'mid',
      title: 'Mid Overlap Study',
      authors: ['Author B'],
      year: 2022,
      venue: 'Journal B',
      doi: '10.1000/mid',
      citationCount: 90,
      url: '',
      cells: midCells,
      overallOverlapScore: midScore,
    },
  ];

  const ranked = rankCandidatesByOverlap(candidates);
  assert.deepEqual(
    ranked.map((p) => p.paperId),
    ['high', 'mid', 'low'],
  );

  const facets: DecomposedFacets = {
    question: 'Does a 20-minute nap reduce burnout?',
    population: 'Early-career ICU nurses',
    method: 'Stepped-wedge cluster RCT with actigraphy',
    setting: 'Public tertiary hospital night shifts',
    outcome: 'Emotional exhaustion and medication errors',
  };

  const residual = computeResidualNoveltyCombinations(facets, ranked);
  assert.deepEqual(residual.zeroSameFacets, ['setting']);
  // No single paper has BOTH question=same AND method=same
  assert.ok(
    residual.zeroSamePairs.some(([a, b]) => a === 'question' && b === 'method'),
    'Expected question+method pair to have zero joint same overlaps',
  );
  assert.ok(residual.residualNoveltyBullets.length >= 2);
  assert.ok(residual.suggestedContributionWording.length > 40);
});

test('analyzeIdeaNovelty streams stages, enforces grounding, persists to SQLite, and reuses L1/L2 cache', async () => {
  await withIsolatedProjectsDb(async () => {
    const runtime = new FeatureRuntime({
      namespace: 'test-novelty-runtime',
      registerGlobally: false,
    });

    let decomposeCalls = 0;
    let searchCalls = 0;
    let expandCalls = 0;
    let scoreCalls = 0;
    let libRevision = 'rev-1';

    const paper1Abstract =
      'This stepped-wedge cluster randomized trial tested 20-minute scheduled naps among early-career ICU nurses in public tertiary hospitals to measure Maslach Burnout Inventory scores.';
    const paper2Abstract =
      'Observational cross-sectional survey of shift fatigue among emergency department physicians in private outpatient clinics using self-reported sleep diaries.';

    const deps: NoveltyEngineDependencies = {
      runtime,
      isAirGap: () => false,
      isLlmConfigured: () => true,
      listLibraryDocs: () => [
        {
          id: 'vault-doc-99',
          title: 'Local ICU Nap Protocol Study',
          filename: 'icu-nap.pdf',
          authors: ['Dr. Maya Patel'],
          year: 2024,
          venue: 'Intensive Care Nursing',
          doi: '10.1000/icu-nap-2024',
          sha256: `sha-${libRevision}`,
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      decomposeWithLlm: async () => {
        decomposeCalls += 1;
        return {
          decomposedFacets: {
            question: 'Does a 20-minute nap reduce burnout in ICU night shifts?',
            population: 'Early-career ICU nurses',
            method: 'Stepped-wedge cluster randomized trial with actigraphy',
            setting: 'Public tertiary hospitals during night shifts',
            outcome: 'Emotional exhaustion and medication error rate',
          },
          searchQueries: ['ICU nurses scheduled nap burnout trial', 'stepped wedge night shift nap'],
        };
      },
      searchVault: async () => {
        searchCalls += 1;
        return [
          {
            paperId: 'vault:vault-doc-99',
            title: 'Local ICU Nap Protocol Study',
            authors: ['Dr. Maya Patel'],
            year: 2024,
            venue: 'Intensive Care Nursing',
            doi: '10.1000/icu-nap-2024',
            citationCount: 40,
            url: 'https://doi.org/10.1000/icu-nap-2024',
            abstract: paper1Abstract,
            passages: [{ text: paper1Abstract, page: 3 }],
            vaultDocId: 'vault-doc-99',
            openAlexId: 'W10000001',
            sourceChannel: 'vault',
            citationRelation: 'vault',
          },
        ];
      },
      searchAcademic: async () => {
        searchCalls += 1;
        return [
          {
            paperId: 'W10000001',
            title: 'Local ICU Nap Protocol Study',
            authors: ['Dr. Maya Patel', 'Dr. Liam Brooks'],
            year: 2024,
            venue: 'Intensive Care Nursing',
            doi: '10.1000/icu-nap-2024',
            citationCount: 48,
            url: 'https://doi.org/10.1000/icu-nap-2024',
            abstract: paper1Abstract,
            passages: [],
            openAlexId: 'W10000001',
            sourceChannel: 'openalex',
            citationRelation: 'seed',
          },
        ];
      },
      expandCitationGraphSeed: async () => {
        expandCalls += 1;
        return [
          {
            paperId: 'W20000002',
            title: 'Emergency Physician Shift Fatigue Survey',
            authors: ['Dr. Sofia Alvarez'],
            year: 2022,
            venue: 'Annals of Emergency Medicine',
            doi: '10.1000/ed-fatigue-2022',
            citationCount: 15,
            url: 'https://doi.org/10.1000/ed-fatigue-2022',
            abstract: paper2Abstract,
            passages: [{ text: paper2Abstract }],
            openAlexId: 'W20000002',
            sourceChannel: 'citation_graph',
            citationRelation: 'cited_by',
          },
        ];
      },
      scorePaperWithLlm: async ({ candidate }) => {
        scoreCalls += 1;
        if (candidate.doi === '10.1000/icu-nap-2024') {
          return {
            cells: {
              question: {
                status: 'same',
                explanation: 'Tests 20-minute naps for burnout.',
                verbatimPassage: 'tested 20-minute scheduled naps among early-career ICU nurses',
                confidence: 0.92,
              },
              population: {
                status: 'same',
                explanation: 'Same nurse cohort.',
                verbatimPassage: 'among early-career ICU nurses in public tertiary hospitals',
                confidence: 0.9,
              },
              method: {
                status: 'same',
                explanation: 'Hallucinated actigraphy quote that does NOT exist in sourceText.',
                verbatimPassage: 'participants wore wrist actigraphy accelerometers for 14 nights',
                confidence: 0.95,
              },
              setting: {
                status: 'same',
                explanation: 'Public tertiary hospitals.',
                verbatimPassage: 'in public tertiary hospitals to measure Maslach Burnout',
                confidence: 0.88,
              },
              outcome: {
                status: 'partly_same',
                explanation: 'Measures burnout but not medication errors.',
                verbatimPassage: 'to measure Maslach Burnout Inventory scores',
                confidence: 0.84,
              },
            },
          };
        }
        return {
          cells: {
            question: {
              status: 'partly_same',
              explanation: 'Studies shift fatigue rather than nap intervention.',
              verbatimPassage: 'Observational cross-sectional survey of shift fatigue',
              confidence: 0.78,
            },
            population: {
              status: 'different',
              explanation: 'Emergency physicians rather than ICU nurses.',
              verbatimPassage: 'among emergency department physicians in private outpatient clinics',
              confidence: 0.91,
            },
            method: {
              status: 'different',
              explanation: 'Cross-sectional survey with sleep diaries.',
              verbatimPassage: 'Observational cross-sectional survey of shift fatigue among emergency',
              confidence: 0.89,
            },
            setting: {
              status: 'different',
              explanation: 'Private outpatient clinics.',
              verbatimPassage: 'in private outpatient clinics using self-reported sleep diaries',
              confidence: 0.88,
            },
            outcome: {
              status: 'different',
              explanation: 'Self-reported sleep diaries.',
              verbatimPassage: 'using self-reported sleep diaries',
              confidence: 0.8,
            },
          },
        };
      },
      synthesizeWithLlm: async ({ deterministic }) => ({
        residualNoveltyBullets: deterministic.residualNoveltyBullets,
        suggestedContributionWording:
          'Unlike Patel (2024), our stepped-wedge trial integrates objective wrist actigraphy and tracks medication administration errors alongside emotional exhaustion.',
      }),
    };

    const events: NoveltyProgressEvent[] = [];
    const report1 = await analyzeIdeaNovelty(
      {
        sessionId: 'session-alpha',
        rawIdea: 'Does a 20-minute nap protocol reduce ICU nurse burnout and medication errors?',
        modelId: 'test-model-v1',
      },
      (evt) => events.push(evt),
      deps,
    );

    const stages = events.map((e) => e.stage);
    assert.ok(stages.includes('decomposing'));
    assert.ok(stages.includes('searching'));
    assert.ok(stages.includes('expanding_graph'));
    assert.ok(stages.includes('scoring_papers'));
    assert.ok(stages.includes('synthesizing'));
    assert.equal(stages[stages.length - 1], 'done');

    assert.equal(report1.candidates.length, 2);
    assert.equal(expandCalls, 1);

    // Closest paper must be ranked first (ICU Nap Protocol Study)
    const top = report1.candidates[0];
    assert.equal(top.doi, '10.1000/icu-nap-2024');
    assert.equal(top.vaultDocId, 'vault-doc-99');
    // Grounded cell keeps status and resolves page 3 from vault passage
    assert.equal(top.cells.question.status, 'same');
    assert.equal(top.cells.question.sourcePage, 3);
    // Hallucinated actigraphy quote on `method` MUST be downgraded to `unknown`
    assert.equal(top.cells.method.status, 'unknown');
    assert.equal(top.cells.method.grounded, false);
    assert.equal(top.cells.method.verbatimPassage, '');

    // Verify SQLite persistence
    const savedList = listNoveltyAnalysesBySession('session-alpha');
    assert.equal(savedList.length, 1);
    assert.equal(savedList[0].id, report1.id);
    assert.equal(getNoveltyAnalysisById(report1.id)?.report.candidates.length, 2);

    // Second identical call MUST hit L1 cache with zero extra LLM/search calls
    const prevDecompose = decomposeCalls;
    const prevSearch = searchCalls;
    const prevScore = scoreCalls;
    const report2 = await analyzeIdeaNovelty(
      {
        sessionId: 'session-alpha',
        rawIdea: 'Does a 20-minute nap protocol reduce ICU nurse burnout and medication errors?',
        modelId: 'test-model-v1',
      },
      undefined,
      deps,
    );
    assert.equal(report2.meta?.fromCache, true);
    assert.equal(report2.meta?.cacheTier, 'l1');
    assert.equal(decomposeCalls, prevDecompose);
    assert.equal(searchCalls, prevSearch);
    assert.equal(scoreCalls, prevScore);

    // Fresh runtime instance (empty L1) MUST hit L2 SQLite cache
    const runtime2 = new FeatureRuntime({
      namespace: 'test-novelty-runtime-2',
      registerGlobally: false,
    });
    const report3 = await analyzeIdeaNovelty(
      {
        sessionId: 'session-alpha',
        rawIdea: 'Does a 20-minute nap protocol reduce ICU nurse burnout and medication errors?',
        modelId: 'test-model-v1',
      },
      undefined,
      { ...deps, runtime: runtime2 },
    );
    assert.equal(report3.meta?.fromCache, true);
    assert.equal(report3.meta?.cacheTier, 'l2');
    assert.equal(decomposeCalls, prevDecompose);

    // Changing libraryHash MUST invalidate cache and recompute
    libRevision = 'rev-2';
    const report4 = await analyzeIdeaNovelty(
      {
        sessionId: 'session-alpha',
        rawIdea: 'Does a 20-minute nap protocol reduce ICU nurse burnout and medication errors?',
        modelId: 'test-model-v1',
      },
      undefined,
      deps,
    );
    assert.equal(report4.meta?.fromCache, false);
    assert.equal(decomposeCalls, prevDecompose + 1);

    // Cleanup persistence check
    assert.equal(deleteNoveltyAnalysis(report1.id), true);
  });
});

test('POST /api/novelty/analyze aborts in-flight engine cleanly when SSE client disconnects', async () => {
  let receivedSignal: AbortSignal | undefined;
  let abortedObserved = false;
  let startedResolve: (() => void) | null = null;
  const startedPromise = new Promise<void>((resolve) => {
    startedResolve = resolve;
  });

  const app = express();
  app.use(express.json());
  app.use(
    '/api/novelty',
    createNoveltyRouter({
      analyzeFn: async (params, onProgress) => {
        receivedSignal = params.signal;
        onProgress?.({
          stage: 'decomposing',
          percent: 12,
          message: 'Decomposing research idea…',
        });
        startedResolve?.();

        return new Promise((_resolve, reject) => {
          const timer = setTimeout(() => {
            reject(new Error('Expected SSE abort before timeout.'));
          }, 5_000);

          params.signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              abortedObserved = true;
              const abortErr = new Error('Client aborted SSE');
              abortErr.name = 'AbortError';
              reject(abortErr);
            },
            { once: true },
          );
        });
      },
    }),
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  try {
    const req = http.request({
      hostname: '127.0.0.1',
      port: address.port,
      path: '/api/novelty/analyze',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
    });

    req.on('error', () => {
      // Expected ECONNRESET when client destroys socket
    });

    const firstChunkReceived = new Promise<string>((resolve) => {
      req.on('response', (res) => {
        res.once('data', (chunk: Buffer) => {
          resolve(chunk.toString('utf8'));
        });
      });
    });

    req.write(
      JSON.stringify({
        sessionId: 'sse-abort-test',
        rawIdea: 'Testing cooperative AbortController cancellation when SSE client disconnects.',
      }),
    );
    req.end();

    await startedPromise;
    const chunk = await firstChunkReceived;
    assert.match(chunk, /event: progress/);
    assert.match(chunk, /decomposing/);

    // Simulate user pressing Cancel / closing tab
    req.destroy();

    // Poll briefly for server close handler to propagate AbortSignal
    const deadline = Date.now() + 1_500;
    while (!abortedObserved && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }

    assert.equal(receivedSignal?.aborted, true);
    assert.equal(abortedObserved, true);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('analyzeIdeaNovelty respects caller AbortSignal directly before/during execution', async () => {
  await withIsolatedProjectsDb(async () => {
    const runtime = new FeatureRuntime({
      namespace: 'test-novelty-abort-direct',
      registerGlobally: false,
    });
    const controller = new AbortController();
    controller.abort();

    await assert.rejects(
      () =>
        analyzeIdeaNovelty(
          {
            sessionId: 'aborted-session',
            rawIdea: 'Does intermittent sleep extension reduce emotional exhaustion in ICU nurses?',
            signal: controller.signal,
          },
          undefined,
          { runtime },
        ),
      (err: unknown) => isAbortError(err),
    );
  });
});
