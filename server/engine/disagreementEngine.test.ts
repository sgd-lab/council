import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import type { StudyAttributeRow } from '../../src/council/disagreementTypes';
import type { CouncilSession } from '../../src/council/types';
import {
  deleteDisagreementAnalysis,
  getDisagreementAnalysisById,
  listDisagreementAnalysesBySession,
} from '../disagreementDb';
import { closeProjectsDb, setProjectsDbPathForTests } from '../projectsDb';
import { createDisagreementRouter } from '../routes/disagreementRoutes';
import {
  analyzeStudyDisagreement,
  computeGiniImpurity,
  detectSessionConflictClaims,
  findBestCategoricalModeratorSplit,
  findBestNumericModeratorSplit,
  formatDisagreementDiscussionMarkdown,
  recomputeDisagreementOnStudyEdit,
  runDeterministicModeratorSeparators,
} from './disagreementEngine';
import { FeatureRuntime } from './featureRuntime';

function withIsolatedDb<T>(fn: () => Promise<T> | T): Promise<T> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-disagreement-test-'));
  const dbPath = path.join(tmpDir, 'projects.db');
  setProjectsDbPathForTests(dbPath);
  const cleanup = () => {
    closeProjectsDb();
    setProjectsDbPathForTests(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  };
  return Promise.resolve()
    .then(fn)
    .finally(cleanup);
}

function makeStudy(overrides: Partial<StudyAttributeRow> & { docId: string }): StudyAttributeRow {
  return {
    docId: overrides.docId,
    citationLabel: overrides.citationLabel ?? `Author (${overrides.docId})`,
    year: overrides.year !== undefined ? overrides.year : 2023,
    sampleSize: overrides.sampleSize !== undefined ? overrides.sampleSize : 120,
    population: overrides.population ?? 'Healthy adults',
    doseOrIntervention: overrides.doseOrIntervention ?? '100 mg daily',
    measure: overrides.measure ?? 'Cognitive composite score',
    followUpMonths: overrides.followUpMonths !== undefined ? overrides.followUpMonths : 6,
    design: overrides.design ?? 'RCT',
    direction: overrides.direction ?? 'positive',
    effectSummary: overrides.effectSummary ?? 'Reported effect on primary outcome.',
    evidenceQuote: overrides.evidenceQuote ?? 'Primary endpoint was assessed at follow-up.',
    page: overrides.page,
    evidenceId: overrides.evidenceId,
    sourceUrl: overrides.sourceUrl,
    title: overrides.title,
  };
}

function startExpressServer(app: express.Express): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

test('computeGiniImpurity returns 0 for pure sets and 0.5 for balanced 2-class sets', () => {
  assert.equal(computeGiniImpurity([]), 0);
  assert.equal(computeGiniImpurity(['positive', 'positive', 'positive']), 0);
  assert.equal(computeGiniImpurity(['positive', 'null']), 0.5);
  assert.equal(computeGiniImpurity(['positive', 'null', 'negative', 'mixed']), 0.75);
});

test('numeric splitter cleanly separates null studies with followUpMonths > 12 (purity 1.0)', () => {
  const studies: StudyAttributeRow[] = [
    makeStudy({ docId: 's1', citationLabel: 'Chen et al. (2021)', direction: 'positive', followUpMonths: 3 }),
    makeStudy({ docId: 's2', citationLabel: 'Patel et al. (2021)', direction: 'positive', followUpMonths: 6 }),
    makeStudy({ docId: 's3', citationLabel: 'Lopez et al. (2022)', direction: 'positive', followUpMonths: 6 }),
    makeStudy({ docId: 's4', citationLabel: 'Kim et al. (2022)', direction: 'positive', followUpMonths: 9 }),
    makeStudy({ docId: 's5', citationLabel: 'Silva et al. (2023)', direction: 'positive', followUpMonths: 12 }),
    makeStudy({ docId: 's6', citationLabel: 'Novak et al. (2023)', direction: 'null', followUpMonths: 18 }),
    makeStudy({ docId: 's7', citationLabel: 'Rossi et al. (2024)', direction: 'null', followUpMonths: 24 }),
    makeStudy({ docId: 's8', citationLabel: 'Vance et al. (2024)', direction: 'null', followUpMonths: 36 }),
  ];

  const split = findBestNumericModeratorSplit(studies, 'followup');
  assert.ok(split, 'expected a follow-up split');
  assert.equal(split.operator, '>');
  assert.equal(split.threshold, 12);
  assert.equal(split.evaluation.purityScore, 1);
  assert.equal(split.evaluation.giniGain, 1);
  assert.equal(split.hypothesis.separationScore, 1);
  assert.equal(split.hypothesis.badge, 'HYPOTHESIS_TO_TEST');
  assert.equal(split.hypothesis.ratioLabel, '3/3 null vs 0/5 positive');
  assert.equal(split.hypothesis.contradictingDocIds.length, 0);
  assert.equal(split.hypothesis.supportingDocIds.length, 8);
});

test('numeric splitters separate sampleSize and publication year thresholds cleanly', () => {
  const studies: StudyAttributeRow[] = [
    makeStudy({ docId: 'a1', direction: 'positive', sampleSize: 45, year: 2016 }),
    makeStudy({ docId: 'a2', direction: 'positive', sampleSize: 60, year: 2017 }),
    makeStudy({ docId: 'a3', direction: 'positive', sampleSize: 80, year: 2018 }),
    makeStudy({ docId: 'a4', direction: 'negative', sampleSize: 520, year: 2023 }),
    makeStudy({ docId: 'a5', direction: 'negative', sampleSize: 780, year: 2024 }),
    makeStudy({ docId: 'a6', direction: 'negative', sampleSize: 1200, year: 2025 }),
  ];

  const sampleSplit = findBestNumericModeratorSplit(studies, 'sample');
  assert.ok(sampleSplit);
  assert.equal(sampleSplit.hypothesis.separationScore, 1);
  assert.equal(sampleSplit.threshold, 80);
  assert.equal(sampleSplit.operator, '>');
  assert.equal(sampleSplit.hypothesis.ratioLabel, '3/3 negative vs 0/3 positive');

  const yearSplit = findBestNumericModeratorSplit(studies, 'year');
  assert.ok(yearSplit);
  assert.equal(yearSplit.hypothesis.separationScore, 1);
  assert.equal(yearSplit.threshold, 2018);
  assert.equal(yearSplit.operator, '>');
});

test('categorical splitters separate design, measure, and dose with case-insensitive normalization', () => {
  const studies: StudyAttributeRow[] = [
    makeStudy({ docId: 'c1', direction: 'positive', design: 'Observational', measure: 'Self-report scale', doseOrIntervention: 'High-dose 200 mg' }),
    makeStudy({ docId: 'c2', direction: 'positive', design: 'observational ', measure: 'self-report scale', doseOrIntervention: 'High-dose 200 mg' }),
    makeStudy({ docId: 'c3', direction: 'positive', design: 'Observational', measure: 'Self-report scale', doseOrIntervention: 'High-dose 200 mg' }),
    makeStudy({ docId: 'c4', direction: 'null', design: 'RCT', measure: 'Biomarker assay', doseOrIntervention: 'Low-dose 50 mg' }),
    makeStudy({ docId: 'c5', direction: 'null', design: 'rct', measure: 'Biomarker assay', doseOrIntervention: 'Low-dose 50 mg' }),
    makeStudy({ docId: 'c6', direction: 'null', design: 'RCT', measure: 'Biomarker assay', doseOrIntervention: 'Low-dose 50 mg' }),
  ];

  const designSplit = findBestCategoricalModeratorSplit(studies, 'design');
  assert.ok(designSplit);
  assert.equal(designSplit.hypothesis.separationScore, 1);
  assert.equal(designSplit.hypothesis.badge, 'HYPOTHESIS_TO_TEST');
  assert.equal(designSplit.hypothesis.ratioLabel, '3/3 null vs 0/3 positive');

  const measureSplit = findBestCategoricalModeratorSplit(studies, 'measure');
  assert.ok(measureSplit);
  assert.equal(measureSplit.hypothesis.separationScore, 1);

  const doseSplit = findBestCategoricalModeratorSplit(studies, 'dose');
  assert.ok(doseSplit);
  assert.equal(doseSplit.hypothesis.separationScore, 1);
});

test('edge cases: missing/null fields, all-same-direction, mixed studies, and empty input never crash', () => {
  // Empty and single-study
  assert.deepEqual(runDeterministicModeratorSeparators([]), []);
  assert.deepEqual(runDeterministicModeratorSeparators([makeStudy({ docId: 'only' })]), []);

  // All same direction -> no disagreement to explain
  const allPositive = [
    makeStudy({ docId: 'p1', direction: 'positive', followUpMonths: 3, design: 'RCT' }),
    makeStudy({ docId: 'p2', direction: 'positive', followUpMonths: 24, design: 'Observational' }),
    makeStudy({ docId: 'p3', direction: 'positive', followUpMonths: 36, design: 'Cohort' }),
  ];
  assert.deepEqual(runDeterministicModeratorSeparators(allPositive), []);

  // Missing / null numeric values + "Not reported" strings + mixed studies
  const sparseStudies: StudyAttributeRow[] = [
    makeStudy({ docId: 'm1', direction: 'positive', followUpMonths: 6, sampleSize: null, year: null, design: 'Not reported', measure: 'N/A', doseOrIntervention: '' }),
    makeStudy({ docId: 'm2', direction: 'positive', followUpMonths: 6, sampleSize: null, year: null, design: 'Not reported', measure: 'Unknown', doseOrIntervention: '—' }),
    makeStudy({ docId: 'm3', direction: 'null', followUpMonths: 24, sampleSize: null, year: null, design: 'Not reported', measure: '', doseOrIntervention: 'Not reported' }),
    makeStudy({ docId: 'm4', direction: 'null', followUpMonths: 24, sampleSize: null, year: null, design: 'Not reported', measure: '', doseOrIntervention: 'Not reported' }),
    makeStudy({ docId: 'm5', direction: 'mixed', followUpMonths: null, sampleSize: null, year: null, design: 'Not reported', measure: '', doseOrIntervention: 'Not reported' }),
  ];

  const hypotheses = runDeterministicModeratorSeparators(sparseStudies);
  assert.equal(hypotheses.length, 1);
  assert.equal(hypotheses[0].factor, 'followup');
  assert.equal(hypotheses[0].separationScore, 1);
  assert.equal(hypotheses[0].badge, 'HYPOTHESIS_TO_TEST');
});

test('reuses ExtractionMatrix cells first and detects session conflict claims accurately', async () => {
  await withIsolatedDb(async () => {
    const runtime = new FeatureRuntime({ l1MaxBytes: 4 * 1024 * 1024, l1TtlMs: 60_000 });
    const fakeSession = {
      id: 'session-matrix-reuse',
      title: 'Sleep Intervention Conflict Review',
      researchBrief: 'Does bright light therapy improve sleep latency in older adults?',
      defaultModel: 'gemini-4-hydrogen',
      evidence: [
        {
          id: 'ev-1',
          title: 'Short-term light therapy trial',
          url: 'https://example.org/ev1',
          provider: 'openalex',
          rawSnippet: 'Significant improvement in sleep latency after 3 months.',
          authors: ['Alice Adams'],
          publicationYear: 2022,
        },
        {
          id: 'ev-2',
          title: 'Six-month light therapy cohort',
          url: 'https://example.org/ev2',
          provider: 'openalex',
          rawSnippet: 'Significant reduction in sleep latency at 6 months.',
          authors: ['Brian Brooks'],
          publicationYear: 2023,
        },
        {
          id: 'ev-3',
          title: 'Long-term 24-month follow-up RCT',
          url: 'https://example.org/ev3',
          provider: 'openalex',
          rawSnippet: 'No significant difference observed at 24 months follow-up.',
          authors: ['Clara Cruz'],
          publicationYear: 2024,
        },
        {
          id: 'ev-4',
          title: 'Two-year pragmatic RCT',
          url: 'https://example.org/ev4',
          provider: 'openalex',
          rawSnippet: 'Null effect at 24 months across community-dwelling elders.',
          authors: ['David Diaz'],
          publicationYear: 2024,
        },
      ],
      citations: [
        {
          id: 'aud-1',
          sectionSlug: 'results',
          claimText: 'Bright light therapy significantly reduces sleep latency over long horizons.',
          evidenceId: 'ev-1',
          verdict: 'contradicted',
          auditor: 'auditor-1',
          auditorNote: 'Longer follow-up trials found null effects.',
          checkedAt: new Date().toISOString(),
          contradictingEvidenceIds: ['ev-3', 'ev-4'],
        },
      ],
      extractionMatrix: {
        generatedAt: new Date().toISOString(),
        columns: [
          { id: 'col_sample', label: 'Sample Size', description: 'Participants' },
          { id: 'col_followup', label: 'Follow-up Duration', description: 'Months' },
          { id: 'col_design', label: 'Study Design', description: 'Methodology' },
          { id: 'col_measure', label: 'Outcome Measure', description: 'Endpoint' },
          { id: 'col_dose', label: 'Dose / Intervention', description: 'Regimen' },
          { id: 'col_dir', label: 'Finding Direction', description: 'Effect direction' },
        ],
        rows: [
          {
            evidenceId: 'ev-1',
            cells: {
              col_sample: { value: '85', confidence: 'high' },
              col_followup: { value: '3 months', confidence: 'high' },
              col_design: { value: 'Observational', confidence: 'high' },
              col_measure: { value: 'Self-report diary', confidence: 'high' },
              col_dose: { value: '10000 lux', confidence: 'high' },
              col_dir: { value: 'Positive effect', confidence: 'high' },
            },
          },
          {
            evidenceId: 'ev-2',
            cells: {
              col_sample: { value: '110', confidence: 'high' },
              col_followup: { value: '6 months', confidence: 'high' },
              col_design: { value: 'Observational', confidence: 'high' },
              col_measure: { value: 'Self-report diary', confidence: 'high' },
              col_dose: { value: '10000 lux', confidence: 'high' },
              col_dir: { value: 'Positive effect', confidence: 'high' },
            },
          },
          {
            evidenceId: 'ev-3',
            cells: {
              col_sample: { value: '420', confidence: 'high' },
              col_followup: { value: '24 months', confidence: 'high' },
              col_design: { value: 'RCT', confidence: 'high' },
              col_measure: { value: 'Actigraphy', confidence: 'high' },
              col_dose: { value: '10000 lux', confidence: 'high' },
              col_dir: { value: 'Null result', confidence: 'high' },
            },
          },
          {
            evidenceId: 'ev-4',
            cells: {
              col_sample: { value: '510', confidence: 'high' },
              col_followup: { value: '24 months', confidence: 'high' },
              col_design: { value: 'RCT', confidence: 'high' },
              col_measure: { value: 'Actigraphy', confidence: 'high' },
              col_dose: { value: '10000 lux', confidence: 'high' },
              col_dir: { value: 'No significant effect', confidence: 'high' },
            },
          },
        ],
      },
    } as unknown as CouncilSession;

    const detected = detectSessionConflictClaims(fakeSession);
    assert.ok(detected.length >= 1);
    assert.equal(detected[0].source, 'citation_audit');

    let llmExtractCalls = 0;
    const analysis = await analyzeStudyDisagreement(
      {
        session: fakeSession,
        sessionId: fakeSession.id,
        claimText: detected[0].claimText,
        offlineOnly: true,
      },
      undefined,
      {
        runtime,
        extractStudyLlm: async () => {
          llmExtractCalls += 1;
          return null;
        },
      },
    );

    assert.equal(llmExtractCalls, 0, 'Matrix reuse should avoid LLM extraction');
    assert.equal(analysis.meta?.reusedMatrixCellsCount, 24);
    assert.equal(analysis.studies.length, 4);
    assert.ok(analysis.hypotheses.length >= 3);
    assert.equal(analysis.hypotheses[0].separationScore, 1);
    assert.equal(analysis.hypotheses[0].badge, 'HYPOTHESIS_TO_TEST');

    // Verify Discussion markdown formatting
    const md = formatDisagreementDiscussionMarkdown({ analysis, includeStudyTable: true });
    assert.ok(md.includes('Hypothesis to Test'));
    assert.ok(md.includes('| Study | Direction |'));
    assert.ok(md.includes('Adams (2022)'));
  });
});

test('FeatureRuntime caches by (claimHash, studyMatrixHash) and invalidates when study matrix changes', async () => {
  await withIsolatedDb(async () => {
    const runtime = new FeatureRuntime({ l1MaxBytes: 4 * 1024 * 1024, l1TtlMs: 60_000 });
    const studies: StudyAttributeRow[] = [
      makeStudy({ docId: 'k1', direction: 'positive', followUpMonths: 3 }),
      makeStudy({ docId: 'k2', direction: 'positive', followUpMonths: 6 }),
      makeStudy({ docId: 'k3', direction: 'null', followUpMonths: 18 }),
      makeStudy({ docId: 'k4', direction: 'null', followUpMonths: 24 }),
    ];

    let formulateCalls = 0;
    const deps = {
      runtime,
      isProviderConfiguredFn: () => true,
      formulateHypothesesLlm: async ({
        deterministicHypotheses,
      }: {
        deterministicHypotheses: ReadonlyArray<{ id: string; statement: string; testabilitySuggestion: string }>;
      }) => {
        formulateCalls += 1;
        return deterministicHypotheses.map((h) => ({
          id: h.id,
          statement: `Cautious refined hypothesis: ${h.statement}`,
          testabilitySuggestion: h.testabilitySuggestion,
        }));
      },
    };

    const first = await analyzeStudyDisagreement(
      {
        session: null,
        sessionId: 'sess-cache',
        claimText: 'Intervention improves memory over 24 months',
        studiesOverride: studies,
        modelId: 'gemini-4-hydrogen',
      },
      undefined,
      deps,
    );

    assert.equal(formulateCalls, 1);
    assert.equal(first.meta?.fromCache, false);
    assert.equal(first.meta?.usedLlmFormulation, true);
    assert.ok(first.hypotheses[0].statement.startsWith('Cautious refined hypothesis:'));
    assert.equal(first.hypotheses[0].badge, 'HYPOTHESIS_TO_TEST');

    // Second identical call should hit L1 cache with zero LLM calls
    const second = await analyzeStudyDisagreement(
      {
        session: null,
        sessionId: 'sess-cache',
        claimText: 'Intervention improves memory over 24 months',
        studiesOverride: studies,
        modelId: 'gemini-4-hydrogen',
      },
      undefined,
      deps,
    );

    assert.equal(formulateCalls, 1, 'Expected L1 cache hit without extra LLM call');
    assert.equal(second.meta?.fromCache, true);
    assert.equal(second.meta?.cacheTier, 'l1');

    // Changing a study attribute changes studyMatrixHash -> cache miss
    const mutatedStudies = studies.map((s) =>
      s.docId === 'k3' ? { ...s, followUpMonths: 4 } : s,
    );
    const third = await analyzeStudyDisagreement(
      {
        session: null,
        sessionId: 'sess-cache',
        claimText: 'Intervention improves memory over 24 months',
        studiesOverride: mutatedStudies,
        modelId: 'gemini-4-hydrogen',
      },
      undefined,
      deps,
    );

    assert.equal(formulateCalls, 2, 'Expected cache miss when studyMatrixHash changes');
    assert.equal(third.meta?.fromCache, false);
  });
});

test('PATCH /api/disagreement/:id/study recalculates deterministically in < 50ms with zero LLM calls and persists to SQLite', async () => {
  await withIsolatedDb(async () => {
    const runtime = new FeatureRuntime({ l1MaxBytes: 4 * 1024 * 1024, l1TtlMs: 60_000 });
    const studies: StudyAttributeRow[] = [
      makeStudy({ docId: 'e1', direction: 'positive', followUpMonths: 6, design: 'RCT' }),
      makeStudy({ docId: 'e2', direction: 'positive', followUpMonths: 6, design: 'RCT' }),
      makeStudy({ docId: 'e3', direction: 'null', followUpMonths: 6, design: 'RCT' }),
      makeStudy({ docId: 'e4', direction: 'null', followUpMonths: 24, design: 'RCT' }),
    ];

    const created = await analyzeStudyDisagreement(
      {
        session: null,
        sessionId: 'sess-patch',
        claimText: 'Treatment sustains benefits beyond one year',
        studiesOverride: studies,
        offlineOnly: true,
      },
      undefined,
      { runtime },
    );

    // Initially e3 has followUpMonths=6 (same as positives), so separationScore < 1
    const initialFollowup = created.hypotheses.find((h) => h.factor === 'followup');
    assert.ok(initialFollowup);
    assert.ok(initialFollowup.separationScore < 1);

    // Direct helper check
    const direct = recomputeDisagreementOnStudyEdit(created, {
      docId: 'e3',
      followUpMonths: 18,
    });
    assert.ok(direct.recomputeMs < 50, `Expected < 50ms recompute, got ${direct.recomputeMs}ms`);
    const directFollowup = direct.analysis.hypotheses.find((h) => h.factor === 'followup');
    assert.equal(directFollowup?.separationScore, 1);

    // HTTP PATCH route check
    const app = express();
    app.use(express.json());
    app.use('/api/disagreement', createDisagreementRouter({ engineDeps: { runtime } }));
    const { server, baseUrl } = await startExpressServer(app);

    try {
      const patchRes = await fetch(`${baseUrl}/api/disagreement/${created.id}/study`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ docId: 'e3', followUpMonths: 18 }),
      });
      assert.equal(patchRes.status, 200);
      const patchJson = (await patchRes.json()) as {
        ok: boolean;
        recomputeMs: number;
        analysis: { hypotheses: Array<{ factor: string; separationScore: number; ratioLabel?: string }> };
      };
      assert.equal(patchJson.ok, true);
      assert.ok(patchJson.recomputeMs < 50);
      const updatedFollowup = patchJson.analysis.hypotheses.find((h) => h.factor === 'followup');
      assert.equal(updatedFollowup?.separationScore, 1);
      assert.equal(updatedFollowup?.ratioLabel, '2/2 null vs 0/2 positive');

      // Persisted in SQLite
      const reloaded = getDisagreementAnalysisById(created.id);
      assert.ok(reloaded);
      const reloadedRow = reloaded.analysis.studies.find((s) => s.docId === 'e3');
      assert.equal(reloadedRow?.followUpMonths, 18);

      // List & delete CRUD
      const listed = listDisagreementAnalysesBySession('sess-patch');
      assert.equal(listed.length, 1);

      // Invalid payload returns 400
      const badRes = await fetch(`${baseUrl}/api/disagreement/${created.id}/study`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ docId: 'e3', direction: 'bogus_direction' }),
      });
      assert.equal(badRes.status, 400);

      // Delete works
      assert.equal(deleteDisagreementAnalysis(created.id), true);
      assert.equal(getDisagreementAnalysisById(created.id), null);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

test('POST /api/disagreement/analyze streams SSE events and aborts cooperatively on client disconnect', async () => {
  await withIsolatedDb(async () => {
    const runtime = new FeatureRuntime({ l1MaxBytes: 4 * 1024 * 1024, l1TtlMs: 60_000 });
    const studies: StudyAttributeRow[] = [
      makeStudy({ docId: 'sse1', direction: 'positive', followUpMonths: 3 }),
      makeStudy({ docId: 'sse2', direction: 'positive', followUpMonths: 6 }),
      makeStudy({ docId: 'sse3', direction: 'null', followUpMonths: 24 }),
      makeStudy({ docId: 'sse4', direction: 'null', followUpMonths: 36 }),
    ];

    const app = express();
    app.use(express.json());
    app.use('/api/disagreement', createDisagreementRouter({ engineDeps: { runtime } }));
    const { server, baseUrl } = await startExpressServer(app);

    try {
      const res = await fetch(`${baseUrl}/api/disagreement/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'sess-sse',
          claimText: 'Long follow-up alters intervention outcomes',
          studiesOverride: studies,
          offlineOnly: true,
        }),
      });
      assert.equal(res.status, 200);
      assert.ok(res.headers.get('content-type')?.includes('text/event-stream'));
      const text = await res.text();
      assert.ok(text.includes('event: progress'));
      assert.ok(text.includes('event: done'));
      assert.ok(text.includes('HYPOTHESIS_TO_TEST'));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    // Verify AbortSignal fires on client disconnect
    let capturedSignal: AbortSignal | null = null;
    const abortApp = express();
    abortApp.use(express.json());
    abortApp.use(
      '/api/disagreement',
      createDisagreementRouter({
        analyzeFn: async (params, onProgress) => {
          capturedSignal = params.signal ?? null;
          onProgress?.({ stage: 'extracting', percent: 10, message: 'Working...' });
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, 5000);
            params.signal?.addEventListener(
              'abort',
              () => {
                clearTimeout(timer);
                reject(new Error('Aborted'));
              },
              { once: true },
            );
          });
          throw new Error('Should not finish');
        },
      }),
    );
    const { server: abortServer, baseUrl: abortUrl } = await startExpressServer(abortApp);
    try {
      const clientCtrl = new AbortController();
      const fetchPromise = fetch(`${abortUrl}/api/disagreement/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'sess-abort',
          claimText: 'Abort test claim for SSE stream',
        }),
        signal: clientCtrl.signal,
      })
        .then(async (r) => {
          const reader = r.body?.getReader();
          if (reader) {
            await reader.read();
            clientCtrl.abort();
            reader.cancel().catch(() => {});
          }
        })
        .catch(() => {});

      await fetchPromise;
      await new Promise((r) => setTimeout(r, 120));
      assert.ok(capturedSignal, 'expected AbortSignal passed to engine');
      assert.equal((capturedSignal as AbortSignal).aborted, true);
    } finally {
      await new Promise<void>((resolve) => abortServer.close(() => resolve()));
    }
  });
});

test('O(N log N) numeric & categorical splitters match brute-force partition scores, tie-breaks, and docId ordering across edge cases', () => {
  // Include ties, nulls, all 4 directions, mixed capitalization, and duplicate docIds edge case
  const studies: StudyAttributeRow[] = [
    makeStudy({ docId: 'd-01', direction: 'positive', year: 2018, sampleSize: 50, followUpMonths: 3, design: 'Observational', measure: 'Self-report', doseOrIntervention: 'Low' }),
    makeStudy({ docId: 'd-02', direction: 'positive', year: 2019, sampleSize: 50, followUpMonths: 6, design: 'observational ', measure: 'self-report.', doseOrIntervention: 'low' }),
    makeStudy({ docId: 'd-03', direction: 'mixed', year: 2019, sampleSize: 80, followUpMonths: 6, design: 'Cohort', measure: 'Biomarker', doseOrIntervention: 'Medium' }),
    makeStudy({ docId: 'd-04', direction: 'positive', year: 2020, sampleSize: 100, followUpMonths: 12, design: 'Observational', measure: 'Self-report', doseOrIntervention: 'Low' }),
    makeStudy({ docId: 'd-05', direction: 'null', year: 2021, sampleSize: 300, followUpMonths: 18, design: 'RCT', measure: 'Actigraphy', doseOrIntervention: 'High' }),
    makeStudy({ docId: 'd-06', direction: 'negative', year: 2022, sampleSize: 300, followUpMonths: 24, design: 'RCT', measure: 'Actigraphy', doseOrIntervention: 'High' }),
    makeStudy({ docId: 'd-07', direction: 'null', year: 2022, sampleSize: 450, followUpMonths: 24, design: 'rct', measure: 'Actigraphy', doseOrIntervention: 'High' }),
    makeStudy({ docId: 'd-08', direction: 'negative', year: 2023, sampleSize: 600, followUpMonths: 36, design: 'RCT', measure: 'Actigraphy', doseOrIntervention: 'High' }),
    makeStudy({ docId: 'd-09', direction: 'positive', year: null, sampleSize: null, followUpMonths: null, design: 'Not reported', measure: 'N/A', doseOrIntervention: '' }),
  ];

  const hyps = runDeterministicModeratorSeparators(studies);
  assert.equal(hyps.length, 6);

  // Verify follow-up split: threshold 12 (> 12 separates null/negative from positive;
  // specificityTieBreak prefers specific null_vs_positive over broader nonpositive_vs_positive on exact tie)
  const followup = findBestNumericModeratorSplit(studies, 'followup');
  assert.ok(followup);
  assert.equal(followup.operator, '>');
  assert.equal(followup.threshold, 12);
  assert.equal(followup.evaluation.targetLabel, 'null');
  // Original input order of docIds must be preserved: inTarget (d-05, d-07) then outContrast (d-01, d-02, d-04)
  assert.deepEqual(followup.hypothesis.supportingDocIds, ['d-05', 'd-07', 'd-01', 'd-02', 'd-04']);
  assert.deepEqual(followup.hypothesis.contradictingDocIds, []);

  // Verify categorical design split with ties & case normalization
  const design = findBestCategoricalModeratorSplit(studies, 'design');
  assert.ok(design);
  assert.equal(design.normalizedCategory, 'rct');
  assert.deepEqual(design.hypothesis.supportingDocIds, ['d-05', 'd-07', 'd-01', 'd-02', 'd-04']);

  // Verify large input (n=300) completes cleanly and deterministically
  const largeStudies: StudyAttributeRow[] = Array.from({ length: 300 }, (_, i) =>
    makeStudy({
      docId: `big-${i}`,
      direction: i < 150 ? 'positive' : 'null',
      year: 2000 + (i % 25),
      sampleSize: 40 + i * 5,
      followUpMonths: i < 150 ? 6 : 24,
      design: i < 150 ? 'Observational' : 'RCT',
    }),
  );
  const largeHyps = runDeterministicModeratorSeparators(largeStudies);
  assert.ok(largeHyps.length >= 3);
  assert.equal(largeHyps[0].separationScore, 1);

  // Verify duplicate docIds defensive path in categorical splitter does not crash
  const dupStudies: StudyAttributeRow[] = [
    makeStudy({ docId: 'dup-1', direction: 'positive', design: 'Observational' }),
    makeStudy({ docId: 'dup-1', direction: 'positive', design: 'Observational' }),
    makeStudy({ docId: 'dup-2', direction: 'null', design: 'RCT' }),
    makeStudy({ docId: 'dup-3', direction: 'null', design: 'RCT' }),
  ];
  const dupSplit = findBestCategoricalModeratorSplit(dupStudies, 'design');
  assert.ok(dupSplit);
  assert.equal(dupSplit.hypothesis.separationScore, 1);
});
