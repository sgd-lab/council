import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {
  buildTermMatcherRegex,
  buildTermVariants,
  extractCitationTokensFromSentence,
  scanDraftForTermDrift,
  segmentMarkdownSentences,
  suggestConstructTermsFromMarkdown,
} from '../../src/council/termDriftScanner';
import type {
  TermSourceDefinition,
  TrackedTerm,
  TrackedTermWithSources,
} from '../../src/council/termDriftTypes';
import type { CouncilSession, EvidenceRecord } from '../../src/council/types';
import { closeProjectsDb, setProjectsDbPathForTests } from '../projectsDb';
import { createTermDriftRouter } from '../routes/termDriftRoutes';
import {
  deleteTrackedTerm,
  getTrackedTermById,
  listTermSourceDefinitions,
  listTrackedTermsBySession,
  replaceTermSourceDefinitions,
  upsertTrackedTerm,
} from '../termDriftDb';
import { FeatureRuntime } from './featureRuntime';
import {
  classifyCompatibility,
  classifyCompatibilityDeterministic,
  extractMeasurementInstrumentHeuristic,
  extractSourceDefinitionDeterministic,
  extractTermDefinitions,
  retrieveTermPassagesForSession,
  updateCanonicalDefinitionAndReclassify,
} from './termDriftEngine';

function withIsolatedDb<T>(fn: () => Promise<T> | T): Promise<T> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-termdrift-test-'));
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

function startExpressServer(app: express.Express): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

function makeTrackedTerm(overrides: Partial<TrackedTerm> = {}): TrackedTerm {
  return {
    id: overrides.id ?? 'term-resilience',
    sessionId: overrides.sessionId ?? 'sess-1',
    term: overrides.term ?? 'resilience',
    canonicalDefinition:
      overrides.canonicalDefinition ??
      'Resilience is defined as a stable dispositional trait enabling positive adaptation under chronic adversity, measured via the Connor-Davidson Resilience Scale (CD-RISC-25).',
    canonicalMeasure: overrides.canonicalMeasure ?? 'CD-RISC-25',
    lockedSourceDocId: overrides.lockedSourceDocId ?? 'ev-1',
    updatedAt: overrides.updatedAt ?? Date.now(),
  };
}

function makeSourceDef(
  overrides: Partial<TermSourceDefinition> & { id: string; docId: string; citationLabel: string },
): TermSourceDefinition {
  return {
    id: overrides.id,
    termId: overrides.termId ?? 'term-resilience',
    docId: overrides.docId,
    citationLabel: overrides.citationLabel,
    definitionText: overrides.definitionText ?? '',
    measurementInstrument: overrides.measurementInstrument ?? '',
    compatibility: overrides.compatibility ?? 'unclear',
    quote: overrides.quote ?? '',
    page: overrides.page ?? null,
  };
}

function makeEvidenceRecord(
  id: string,
  authors: string[],
  year: number,
  title: string,
  rawSnippet: string,
  vaultDocId?: string,
): EvidenceRecord {
  return {
    id,
    provider: 'vault_rag',
    query: 'resilience',
    title,
    url: `https://example.org/${id}`,
    authors,
    publishedDate: `${year}-01-01`,
    venue: 'Journal of Behavioral Methods',
    rawSnippet,
    extractedFacts: [],
    retrievedBy: 'test-scout',
    retrievedAt: new Date().toISOString(),
    vaultDocId,
  };
}

function makeMinimalSession(
  id: string,
  markdown: string,
  evidence: EvidenceRecord[],
): CouncilSession {
  return {
    id,
    title: 'Construct Consistency Test Session',
    researchBrief: 'Testing construct drift across resilience studies.',
    defaultModel: 'mock-model',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    report: {
      markdown,
      updatedAt: new Date().toISOString(),
      citations: [],
    },
    evidence,
    members: [],
    messages: [],
  } as unknown as CouncilSession;
}

// ── 1. Deterministic Draft Scanner Tests ────────────────────────────────────

test('scanDraftForTermDrift matches [n], [1, 3], [1-3], [ev-n], (Author, Year), and narrative Author (Year) with exact offsets', () => {
  const term = makeTrackedTerm();
  const evidence: Array<
    Pick<EvidenceRecord, 'id' | 'title' | 'authors' | 'publishedDate' | 'vaultDocId'>
  > = [
    { id: 'ev-1', title: 'Trait Resilience Study', authors: ['Smith, A.'], publishedDate: '2021-03-01' },
    { id: 'ev-2', title: 'Rapid Bounce-Back Scale', authors: ['Jones, B.'], publishedDate: '2022-05-01' },
    { id: 'ev-3', title: 'Physiological Cortisol Recovery', authors: ['Chen, L.'], publishedDate: '2023-07-01' },
    { id: 'ev-4', title: 'Umbrella Well-Being Model', authors: ['Patel, R.'], publishedDate: '2024-02-01' },
  ];

  const sourceDefs: TermSourceDefinition[] = [
    makeSourceDef({
      id: 'sd-1',
      docId: 'ev-1',
      citationLabel: 'Smith et al. (2021) [1]',
      definitionText: 'Stable dispositional trait enabling adaptation under chronic adversity.',
      measurementInstrument: 'CD-RISC-25',
      compatibility: 'aligned',
      page: 4,
    }),
    makeSourceDef({
      id: 'sd-2',
      docId: 'ev-2',
      citationLabel: 'Jones et al. (2022) [2]',
      definitionText: 'Narrow capacity to bounce back rapidly from acute stressors.',
      measurementInstrument: 'BRS',
      compatibility: 'narrower',
      page: 7,
    }),
    makeSourceDef({
      id: 'sd-3',
      docId: 'ev-3',
      citationLabel: 'Chen et al. (2023) [3]',
      definitionText: 'Salivary cortisol recovery slope following an acute Trier social stress test.',
      measurementInstrument: 'Salivary Cortisol Assay',
      compatibility: 'incompatible',
      page: 12,
    }),
    makeSourceDef({
      id: 'sd-4',
      docId: 'ev-4',
      citationLabel: 'Patel et al. (2024) [4]',
      definitionText: 'Broad psychosocial well-being, grit, and organizational engagement.',
      measurementInstrument: 'WHO-5',
      compatibility: 'broader',
      page: 2,
    }),
  ];

  const draft = [
    'Trait resilience predicts lower burnout in longitudinal cohorts [1].',
    'Hospital staff showed higher resilience after brief coaching [2].',
    'Participants who appeared more resilient exhibited steeper biomarker shifts [ev-3].',
    'Combined interventions improved resiliency across clinical sites [1-3].',
    'Earlier reviews framed Resilience as immediate recovery (Jones, 2022).',
    'Multi-study summaries noted divergent resilience metrics (Smith et al., 2021; Patel et al., 2024).',
    'Chen et al. (2023) operationalized resilience purely through physiological recovery.',
  ].join('\n\n');

  const warnings = scanDraftForTermDrift(draft, [term], sourceDefs, { evidence });

  // Sentence 1 cites ONLY aligned [1] -> MUST produce zero warnings!
  assert.equal(
    warnings.some((w) => w.docId === 'ev-1'),
    false,
    'Aligned source [1] must never produce a drift warning',
  );

  // Expect warnings for:
  // S2: [2] -> ev-2 (narrower)
  // S3: [ev-3] + "resilient" -> ev-3 (incompatible)
  // S4: [1-3] + "resiliency" -> ev-2 AND ev-3 (not ev-1!)
  // S5: (Jones, 2022) + "Resilience" -> ev-2
  // S6: (Smith et al., 2021; Patel et al., 2024) -> ev-4 only (broader)
  // S7: Chen et al. (2023) -> ev-3 (incompatible)
  assert.equal(warnings.length, 7, `Expected 7 drift warnings, got ${warnings.length}`);

  // Verify every single offset slice matches the actual draft substring exactly!
  for (const w of warnings) {
    assert.ok(w.from >= 0 && w.to > w.from && w.to <= draft.length);
    assert.ok(w.termFrom >= w.from && w.termTo <= w.to);
    assert.ok(w.citationFrom >= w.from && w.citationTo <= w.to);
    assert.equal(draft.slice(w.termFrom, w.termTo), w.matchedTermText);
    assert.equal(draft.slice(w.citationFrom, w.citationTo), w.citationToken);
    assert.ok(w.suggestedClarifyingPhrase.trim().length > 10);
  }

  // Verify morphological variants were matched accurately
  assert.ok(warnings.some((w) => w.matchedTermText === 'resilient' && w.citationToken === '[ev-3]'));
  assert.ok(warnings.some((w) => w.matchedTermText === 'resiliency' && w.citationToken === '[1-3]' && w.docId === 'ev-2'));
  assert.ok(warnings.some((w) => w.matchedTermText === 'resiliency' && w.citationToken === '[1-3]' && w.docId === 'ev-3'));
  assert.ok(warnings.some((w) => w.matchedTermText === 'Resilience' && w.citationToken === '(Jones, 2022)'));
  assert.ok(warnings.some((w) => w.docId === 'ev-4' && w.compatibility === 'broader'));
  assert.ok(warnings.some((w) => w.citationToken === 'Chen et al. (2023)' && w.docId === 'ev-3'));

  // Regression: vault labels formatted as "Author Et Al. (Year) — Paper Title" must also resolve cleanly
  const vaultStyleWarnings = scanDraftForTermDrift(
    'Physicians who appeared more resilient showed cortisol shifts (Chen, 2023).',
    [term],
    [
      makeSourceDef({
        id: 'sd-vault-sub',
        docId: 'doc-vault-chen',
        citationLabel: 'Chen Et Al. (2023) — Salivary Cortisol Stress Recovery',
        definitionText: 'Salivary cortisol recovery slope.',
        measurementInstrument: 'Cortisol assay',
        compatibility: 'incompatible',
      }),
    ],
  );
  assert.equal(vaultStyleWarnings.length, 1);
  assert.equal(vaultStyleWarnings[0].docId, 'doc-vault-chen');
  assert.equal(vaultStyleWarnings[0].citationToken, '(Chen, 2023)');
});

test('scanDraftForTermDrift produces zero false positives on aligned/unclear sources, code blocks, uncited sentences, and ignored sentence keys', () => {
  const term = makeTrackedTerm({
    id: 'term-wellbeing',
    term: 'well-being',
    canonicalDefinition: 'Subjective life satisfaction measured via SWLS.',
    canonicalMeasure: 'SWLS',
  });

  const sourceDefs: TermSourceDefinition[] = [
    makeSourceDef({
      id: 'sd-aligned',
      termId: 'term-wellbeing',
      docId: 'ev-1',
      citationLabel: 'Alpha (2021) [1]',
      compatibility: 'aligned',
      measurementInstrument: 'SWLS',
    }),
    makeSourceDef({
      id: 'sd-unclear',
      termId: 'term-wellbeing',
      docId: 'ev-2',
      citationLabel: 'Beta (2022) [2]',
      compatibility: 'unclear',
    }),
    makeSourceDef({
      id: 'sd-incompat',
      termId: 'term-wellbeing',
      docId: 'ev-3',
      citationLabel: 'Gamma (2023) [3]',
      definitionText: 'Objective cardiovascular fitness index.',
      measurementInstrument: 'VO2max',
      compatibility: 'incompatible',
    }),
  ];

  const draft = [
    'Subjective well-being remained stable across the cohort [1].',
    'Overall wellbeing was mentioned without a formal scale [2].',
    'General well-being is discussed here with no citation attached.',
    '```ts\n// wellbeing inside code fence should never trigger [3]\nconst wellbeing = 3;\n```',
    'Clinicians reported higher wellbeing after exercise [3].',
  ].join('\n\n');

  const warnings = scanDraftForTermDrift(draft, [term], sourceDefs);
  assert.equal(warnings.length, 1, 'Only the final sentence citing incompatible [3] should trigger');
  assert.equal(warnings[0].docId, 'ev-3');
  assert.equal(warnings[0].matchedTermText, 'wellbeing');

  // Re-run with that sentenceKey ignored -> zero warnings
  const afterIgnore = scanDraftForTermDrift(draft, [term], sourceDefs, {
    ignoredSentenceKeys: [warnings[0].sentenceKey],
  });
  assert.equal(afterIgnore.length, 0, 'Ignored sentenceKey must suppress the warning cleanly');
});

test('buildTermVariants and sentence segmentation handle plurals, hyphenation, and scholarly abbreviations', () => {
  const variants = buildTermVariants('well-being');
  assert.ok(variants.includes('well-being'));
  assert.ok(variants.includes('wellbeing'));
  assert.ok(variants.includes('well being'));

  const resRegex = buildTermMatcherRegex('resilience', true);
  assert.ok(resRegex);
  assert.equal(resRegex.test('resilient'), true);
  resRegex.lastIndex = 0;
  assert.equal(resRegex.test('Resiliency'), true);
  resRegex.lastIndex = 0;
  assert.equal(resRegex.test('unresilientness'), false, 'Word boundaries must prevent substring false positives');

  const text = 'Smith et al. (2021) measured resilience (see Fig. 2, p. 14). Next sentence starts cleanly.';
  const sentences = segmentMarkdownSentences(text);
  assert.equal(sentences.length, 2, 'et al., Fig., and p. must not split the first sentence');

  const tokens = extractCitationTokensFromSentence(
    'Combined results [1, 3] aligned with (Jones & Lee, 2022; Patel et al., 2024).',
  );
  assert.equal(tokens.length, 2);
  assert.deepEqual(tokens[0].lookupKeys.includes('1'), true);
  assert.deepEqual(tokens[0].lookupKeys.includes('3'), true);
  assert.deepEqual(tokens[1].lookupKeys.includes('jones|2022'), true);
  assert.deepEqual(tokens[1].lookupKeys.includes('patel|2024'), true);

  const suggested = suggestConstructTermsFromMarkdown(
    'Resilience is defined as adaptation. Burnout was operationalized via MBI. Burnout increased over time.',
    ['resilience'],
  );
  assert.ok(suggested.some((s) => s.toLowerCase() === 'burnout'));
  assert.equal(suggested.some((s) => s.toLowerCase() === 'resilience'), false);
});

// ── 2. Deterministic Extraction, Instrument Detection & Compatibility Cache ──

test('extractMeasurementInstrumentHeuristic and extractSourceDefinitionDeterministic extract scales and grounded quotes', () => {
  const passageText =
    'In this randomized study, resilience was defined as the dispositional capacity to thrive under chronic workplace adversity and was assessed using the Connor-Davidson Resilience Scale (CD-RISC-25) at baseline.';
  const scale = extractMeasurementInstrumentHeuristic(passageText);
  assert.ok(scale.includes('CD-RISC-25'), `Expected CD-RISC-25, got "${scale}"`);

  const extracted = extractSourceDefinitionDeterministic('resilience', [
    {
      docId: 'doc-1',
      citationLabel: 'Smith et al. (2021)',
      text: passageText,
      page: 5,
      score: 1,
      sourceKind: 'vault',
    },
  ]);

  assert.ok(extracted.definitionText.toLowerCase().includes('dispositional capacity'));
  assert.ok(extracted.measurementInstrument.includes('CD-RISC-25'));
  assert.ok(extracted.quote.length > 20);
  assert.equal(extracted.page, 5);
});

test('retrieveTermPassagesForSession uses BM25 + regex pre-filter and ignores unrelated chunks', () => {
  const evidence: EvidenceRecord[] = [
    makeEvidenceRecord(
      'ev-1',
      ['Smith, A.'],
      2021,
      'Workplace Resilience Trait Study',
      'Resilience is defined as a stable trait measured via CD-RISC-25.',
    ),
    makeEvidenceRecord(
      'ev-2',
      ['Unrelated, Z.'],
      2022,
      'Solar Grid Voltage Study',
      'Inverter impedance curves under 60 Hz load variation.',
    ),
  ];
  const session = makeMinimalSession('sess-filter', 'Draft text', evidence);

  const grouped = retrieveTermPassagesForSession({
    sessionId: 'sess-filter',
    term: 'resilience',
    session,
    deps: {
      listLibraryDocs: () => [
        {
          id: 'vault-doc-1',
          title: 'Jones Bounce-Back Paper',
          authors: ['Jones, B.'],
          year: 2022,
        } as ReturnType<typeof import('../libraryDb').listLibraryDocuments>[number],
      ],
      searchLibrary: () => ({
        hits: [
          {
            chunkId: 'c1',
            docId: 'vault-doc-1',
            docTitle: 'Jones Bounce-Back Paper',
            pageNumber: 3,
            text: 'Resilience is operationalized as rapid bounce-back from acute stress measured by the Brief Resilience Scale (BRS).',
            score: 0.92,
          },
          {
            chunkId: 'c2',
            docId: 'vault-doc-unrelated',
            docTitle: 'Unrelated Noise',
            pageNumber: 1,
            text: 'Completely unrelated passage about lithium batteries.',
            score: 0.4,
          },
        ] as unknown as ReturnType<typeof import('../libraryDb').hybridSearchLibrary>['hits'],
        usedVectorSearch: false,
        totalIndexedChunks: 2,
      }),
      getLibraryDoc: () => ({
        id: 'vault-doc-1',
        title: 'Jones Bounce-Back Paper',
        authors: ['Jones, B.'],
        year: 2022,
      }) as ReturnType<typeof import('../libraryDb').getLibraryDocumentDetail>,
    },
  });

  assert.equal(grouped.has('ev-1'), true);
  assert.equal(grouped.has('vault-doc-1'), true);
  assert.equal(grouped.has('ev-2'), false, 'Unrelated evidence must be pre-filtered out');
  assert.equal(grouped.has('vault-doc-unrelated'), false, 'Chunks without term regex match must be dropped');
});

test('classifyCompatibility distinguishes aligned/narrower/broader/incompatible and hits FeatureRuntime L1/L2 cache', async () => {
  await withIsolatedDb(async () => {
    const runtime = new FeatureRuntime({ l1MaxBytes: 4 * 1024 * 1024, l1TtlMs: 60_000 });
    const canonicalDefinition =
      'Resilience is defined as a stable dispositional psychological trait enabling positive adaptation under chronic adversity, measured via CD-RISC-25.';
    const canonicalMeasure = 'CD-RISC-25';

    const sourceDefs: TermSourceDefinition[] = [
      makeSourceDef({
        id: 'sd-1',
        docId: 'ev-1',
        citationLabel: 'Smith et al. (2021)',
        definitionText: canonicalDefinition,
        measurementInstrument: 'CD-RISC-25',
      }),
      makeSourceDef({
        id: 'sd-2',
        docId: 'ev-2',
        citationLabel: 'Jones et al. (2022)',
        definitionText: 'Resilience is operationalized narrowly as rapid recovery and bounce-back after an acute stressor using the BRS.',
        measurementInstrument: 'BRS',
      }),
      makeSourceDef({
        id: 'sd-3',
        docId: 'ev-3',
        citationLabel: 'Chen et al. (2023)',
        definitionText: 'Resilience is defined as salivary cortisol biomarker recovery slope and heart-rate variability.',
        measurementInstrument: 'Salivary Cortisol Assay',
      }),
      makeSourceDef({
        id: 'sd-4',
        docId: 'ev-4',
        citationLabel: 'Patel et al. (2024)',
        definitionText: 'Resilience is treated as a broad multidimensional umbrella encompassing grit, coping, social support, well-being, and career satisfaction.',
        measurementInstrument: 'Multidimensional Psychosocial Index',
      }),
      makeSourceDef({
        id: 'sd-5',
        docId: 'ev-5',
        citationLabel: 'Empty (2020)',
        definitionText: '',
        measurementInstrument: '',
      }),
    ];

    // Quick sanity check on pure deterministic helper
    assert.equal(
      classifyCompatibilityDeterministic({
        canonicalDefinition,
        canonicalMeasure,
        sourceDef: sourceDefs[0],
        lockedSourceDocId: 'ev-1',
      }),
      'aligned',
    );
    assert.equal(
      classifyCompatibilityDeterministic({
        canonicalDefinition,
        canonicalMeasure,
        sourceDef: sourceDefs[4],
        lockedSourceDocId: 'ev-1',
      }),
      'unclear',
    );

    // First run -> populates FeatureRuntime cache (0 hits)
    const first = await classifyCompatibility(
      sourceDefs,
      {
        term: 'resilience',
        canonicalDefinition,
        canonicalMeasure,
        lockedSourceDocId: 'ev-1',
        offlineOnly: true,
      },
      { runtime },
    );
    assert.equal(first.cacheHits, 0);
    assert.equal(first.compatibilities.get('sd-1'), 'aligned');
    assert.equal(first.compatibilities.get('sd-2'), 'narrower');
    assert.equal(first.compatibilities.get('sd-3'), 'incompatible');
    assert.equal(first.compatibilities.get('sd-4'), 'broader');
    assert.equal(first.compatibilities.get('sd-5'), 'unclear');

    // Second run with identical (canonicalHash, sourceDefHash) -> 100% cache hits for non-locked entries
    const second = await classifyCompatibility(
      sourceDefs,
      {
        term: 'resilience',
        canonicalDefinition,
        canonicalMeasure,
        lockedSourceDocId: 'ev-1',
        offlineOnly: true,
      },
      { runtime },
    );
    // Locked source (sd-1) and empty source (sd-5) short-circuit before cache; the other 3 (sd-2, sd-3, sd-4) hit cache!
    assert.equal(second.cacheHits, 3);
    assert.deepEqual(Array.from(second.compatibilities.entries()), Array.from(first.compatibilities.entries()));

    // Changing canonical definition -> cache miss (new canonicalHash)
    const third = await classifyCompatibility(
      sourceDefs,
      {
        term: 'resilience',
        canonicalDefinition: 'Resilience defined strictly as acute biomarker cortisol recovery.',
        canonicalMeasure: 'Salivary Cortisol Assay',
        lockedSourceDocId: 'ev-3',
        offlineOnly: true,
      },
      { runtime },
    );
    assert.equal(third.cacheHits, 0);
    assert.equal(third.compatibilities.get('sd-3'), 'aligned');
  });
});

// ── 3. End-to-End Engine + SQLite + Express API Integration Tests ───────────

test('extractTermDefinitions + updateCanonicalDefinitionAndReclassify + SQLite cascade persistence & cache hit', async () => {
  await withIsolatedDb(async () => {
    const runtime = new FeatureRuntime({ l1MaxBytes: 4 * 1024 * 1024, l1TtlMs: 60_000 });
    const evidence: EvidenceRecord[] = [
      makeEvidenceRecord(
        'ev-1',
        ['Smith, A.', 'Lee, K.'],
        2021,
        'Dispositional Resilience in Clinicians',
        'Resilience is defined as a stable dispositional trait enabling positive adaptation under chronic adversity, measured via the Connor-Davidson Resilience Scale (CD-RISC-25).',
      ),
      makeEvidenceRecord(
        'ev-2',
        ['Jones, B.'],
        2022,
        'Brief Acute Recovery in Nurses',
        'Resilience is operationalized as narrow rapid bounce-back from acute shifts, measured with the Brief Resilience Scale (BRS).',
      ),
      makeEvidenceRecord(
        'ev-3',
        ['Chen, L.'],
        2023,
        'Cortisol Dynamics Under Stress',
        'Resilience is defined as objective salivary cortisol recovery slope and autonomic heart-rate variability following acute stress.',
      ),
    ];

    const draft = [
      'Trait resilience protected clinicians from exhaustion [1].',
      'Nurses showed rapid resilience gains after brief workshops [2].',
      'Physiological resilience varied significantly across shifts (Chen, 2023).',
    ].join('\n\n');

    const session = makeMinimalSession('sess-e2e', draft, evidence);

    const extracted1 = await extractTermDefinitions(
      {
        sessionId: session.id,
        session,
        term: 'resilience',
        offlineOnly: true,
      },
      { runtime, listLibraryDocs: () => [] },
    );

    assert.equal(extracted1.term.sourceDefinitions.length, 3);
    assert.equal(extracted1.retrievedPassageCount, 3);
    assert.equal(extracted1.cacheHit, false);

    // Repeat extraction hits L1/L2 cache for all 3 sources
    const extracted2 = await extractTermDefinitions(
      {
        sessionId: session.id,
        session,
        term: 'resilience',
        offlineOnly: true,
      },
      { runtime, listLibraryDocs: () => [] },
    );
    assert.equal(extracted2.cacheHit, true);
    assert.equal(extracted2.term.id, extracted1.term.id, 'Upsert must preserve existing term id');

    // Lock canonical definition to Smith et al. (ev-1)
    const smithDef = extracted1.term.sourceDefinitions.find((s) => s.docId === 'ev-1');
    assert.ok(smithDef);

    const locked = await updateCanonicalDefinitionAndReclassify(
      {
        termId: extracted1.term.id,
        canonicalDefinition: smithDef.definitionText,
        canonicalMeasure: smithDef.measurementInstrument,
        lockedSourceDocId: smithDef.docId,
        session,
        offlineOnly: true,
      },
      { runtime },
    );
    assert.ok(locked);
    assert.equal(locked.term.lockedSourceDocId, 'ev-1');

    const smithAfter = locked.term.sourceDefinitions.find((s) => s.docId === 'ev-1');
    const jonesAfter = locked.term.sourceDefinitions.find((s) => s.docId === 'ev-2');
    const chenAfter = locked.term.sourceDefinitions.find((s) => s.docId === 'ev-3');
    assert.equal(smithAfter?.compatibility, 'aligned');
    assert.ok(jonesAfter && ['narrower', 'incompatible'].includes(jonesAfter.compatibility));
    assert.equal(chenAfter?.compatibility, 'incompatible');

    // Draft warnings must flag [2] and (Chen, 2023) but NOT aligned [1]
    assert.equal(locked.warnings.length, 2);
    assert.equal(locked.warnings.some((w) => w.docId === 'ev-1'), false);
    assert.equal(locked.warnings.some((w) => w.docId === 'ev-2'), true);
    assert.equal(locked.warnings.some((w) => w.docId === 'ev-3'), true);

    // Delete cascades to term_source_definitions
    assert.equal(deleteTrackedTerm(extracted1.term.id), true);
    assert.equal(getTrackedTermById(extracted1.term.id), null);
    assert.equal(listTermSourceDefinitions(extracted1.term.id).length, 0);
  });
});

test('Express /api/terms routes validate Zod schemas and round-trip extract, list, canonical update, scan-draft, and delete', async () => {
  await withIsolatedDb(async () => {
    const runtime = new FeatureRuntime({ l1MaxBytes: 4 * 1024 * 1024, l1TtlMs: 60_000 });
    const app = express();
    app.use(express.json());
    app.use(
      '/api/terms',
      createTermDriftRouter({
        engineDeps: {
          runtime,
          listLibraryDocs: () => [],
        },
      }),
    );

    const { server, baseUrl } = await startExpressServer(app);
    try {
      // 1. Zod validation rejects too-short term with 400
      const badRes = await fetch(`${baseUrl}/api/terms/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'sess-http', term: 'a' }),
      });
      assert.equal(badRes.status, 400);

      // 2. Seed a tracked term + 2 sources directly so scan-draft can test HTTP round-trip
      const term = upsertTrackedTerm({
        sessionId: 'sess-http',
        term: 'burnout',
        canonicalDefinition: 'Emotional exhaustion and depersonalization measured via MBI.',
        canonicalMeasure: 'MBI',
        lockedSourceDocId: 'ev-1',
      });
      replaceTermSourceDefinitions(term.id, [
        makeSourceDef({
          id: 'sd-http-1',
          termId: term.id,
          docId: 'ev-1',
          citationLabel: 'Maslach (2016) [1]',
          definitionText: 'Emotional exhaustion and depersonalization measured via MBI.',
          measurementInstrument: 'MBI',
          compatibility: 'aligned',
          page: 1,
        }),
        makeSourceDef({
          id: 'sd-http-2',
          termId: term.id,
          docId: 'ev-2',
          citationLabel: 'Dolan (2022) [2]',
          definitionText: 'Single-item physical fatigue score after night shifts.',
          measurementInstrument: 'Single-Item Fatigue Scale',
          compatibility: 'incompatible',
          page: 6,
        }),
      ]);

      // 3. GET /api/terms/:sessionId
      const listRes = await fetch(`${baseUrl}/api/terms/sess-http`);
      assert.equal(listRes.status, 200);
      const listJson = (await listRes.json()) as {
        ok: boolean;
        terms: TrackedTermWithSources[];
      };
      assert.equal(listJson.ok, true);
      assert.equal(listJson.terms.length, 1);
      assert.equal(listJson.terms[0].sourceDefinitions.length, 2);

      // 4. POST /api/terms/:sessionId/scan-draft
      const scanRes = await fetch(`${baseUrl}/api/terms/sess-http/scan-draft`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          draftMarkdown:
            'Clinician burnout followed MBI norms [1]. Night-shift burnout rose sharply [2].',
        }),
      });
      assert.equal(scanRes.status, 200);
      const scanJson = (await scanRes.json()) as {
        ok: boolean;
        warningCount: number;
        warnings: Array<{ docId: string; citationToken: string }>;
      };
      assert.equal(scanJson.ok, true);
      assert.equal(scanJson.warningCount, 1);
      assert.equal(scanJson.warnings[0].docId, 'ev-2');
      assert.equal(scanJson.warnings[0].citationToken, '[2]');

      // 5. PUT /api/terms/:termId/canonical
      const putRes = await fetch(`${baseUrl}/api/terms/${encodeURIComponent(term.id)}/canonical`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          canonicalDefinition: 'Single-item physical fatigue score after night shifts.',
          canonicalMeasure: 'Single-Item Fatigue Scale',
          lockedSourceDocId: 'ev-2',
          offlineOnly: true,
        }),
      });
      assert.equal(putRes.status, 200);
      const putJson = (await putRes.json()) as {
        ok: boolean;
        term: TrackedTermWithSources;
        reclassifiedCount: number;
      };
      assert.equal(putJson.ok, true);
      assert.equal(putJson.reclassifiedCount, 2);
      assert.equal(
        putJson.term.sourceDefinitions.find((s) => s.docId === 'ev-2')?.compatibility,
        'aligned',
      );

      // 6. DELETE /api/terms/:termId
      const delRes = await fetch(`${baseUrl}/api/terms/${encodeURIComponent(term.id)}`, {
        method: 'DELETE',
      });
      assert.equal(delRes.status, 200);
      assert.equal(listTrackedTermsBySession('sess-http').length, 0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
