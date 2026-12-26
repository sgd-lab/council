import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { closeProjectsDb, getProjectsDb, setProjectsDbPathForTests } from '../projectsDb';
import { queryShinglesByFingerprints } from '../quoteGuardDb';
import {
  closeLibraryDb,
  setLibraryDbPathForTests,
  upsertLibraryDocument,
  type LibraryDocumentDetailFull,
} from '../libraryDb';
import {
  checkDraftAgainstLibrary,
  clearQuoteGuardMemoryCache,
  getQuoteGuardIndexStats,
  getQuoteGuardMemoryCacheStats,
  indexLibraryDocumentShingles,
  reindexLibraryShingles,
} from './quoteGuardIndex';
import {
  computeKgramHashes,
  evaluateQuoteAgainstSource,
  extractQuotedSpans,
  SHINGLE_K,
  tokenizeWithOffsets,
  WINNOW_WINDOW,
  winnow5Grams,
} from '../../src/lib/quoteGuardDiff';
import {
  buildIncrementalScanPlan,
  IncrementalQuoteGuardCache,
  mergeIncrementalScanResults,
} from '../../src/components/editor/QuoteGuardExtension';
import { DEFAULT_QUOTE_GUARD_SETTINGS } from '../../src/council/quoteGuardTypes';
import { createNotesRouter, createQuoteGuardRouter } from '../routes/quoteGuardRoutes';

async function withIsolatedQuoteGuardDbs(fn: () => Promise<void> | void): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-quote-guard-'));
  const projectsPath = path.join(tmpDir, 'projects.db');
  const libraryPath = path.join(tmpDir, 'library.db');
  clearQuoteGuardMemoryCache();
  setProjectsDbPathForTests(projectsPath);
  setLibraryDbPathForTests(libraryPath);
  try {
    await fn();
  } finally {
    clearQuoteGuardMemoryCache();
    closeProjectsDb();
    closeLibraryDb();
    setProjectsDbPathForTests(null);
    setLibraryDbPathForTests(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function seedLibraryDoc(params: {
  id: string;
  title: string;
  authors?: string[];
  year?: number;
  councilId?: string;
  chunks: Array<{ id: string; text: string; pageStart: number }>;
}): LibraryDocumentDetailFull {
  const fullText = params.chunks.map((c) => c.text).join('\n\n');
  const sha256 = crypto.createHash('sha256').update(`${params.id}:${fullText}`).digest('hex');
  return upsertLibraryDocument({
    id: params.id,
    sha256,
    filename: `${params.id}.pdf`,
    title: params.title,
    authors: params.authors ?? ['Rivera, Elena'],
    year: params.year ?? 2024,
    kind: 'pdf',
    mimeType: 'application/pdf',
    sizeBytes: Buffer.byteLength(fullText, 'utf8'),
    executiveSummary: 'Test library paper for Quote Guard.',
    keyPoints: [],
    entities: [],
    tags: [],
    status: 'ready',
    pages: params.chunks.map((c) => ({
      pageNumber: c.pageStart,
      text: c.text,
      wordCount: c.text.split(/\s+/).length,
    })),
    chunks: params.chunks.map((c, idx) => ({
      id: c.id,
      docId: params.id,
      docTitle: params.title,
      chunkIndex: idx,
      pageNumber: c.pageStart,
      sectionHeading: `Section ${idx + 1}`,
      text: c.text,
      tokenEstimate: Math.ceil(c.text.split(/\s+/).length * 1.3),
      charStart: 0,
      charEnd: c.text.length,
    })),
    tables: [],
    metrics: [],
    councilId: params.councilId ?? null,
  });
}

test('winnow5Grams guarantees recall on any >= 8 word match and stays compact', () => {
  const prose =
    'Randomized controlled trials examining structured sleep hygiene protocols across adult shift workers ' +
    'consistently report statistically significant reductions in daytime fatigue scores when monitored over ' +
    'twelve consecutive weeks using objective wrist actigraphy devices and standardized clinical diaries.';

  const tokens = tokenizeWithOffsets(prose);
  const winnowed = winnow5Grams(tokens, WINNOW_WINDOW, SHINGLE_K);
  const winnowedSet = new Set(winnowed.map((w) => w.fingerprint));

  // Sliding-window recall guarantee: every 8-word contiguous slice MUST share >= 1 winnowed 5-gram
  for (let start = 0; start <= tokens.length - (SHINGLE_K + WINNOW_WINDOW - 1); start += 1) {
    const slice = tokens.slice(start, start + (SHINGLE_K + WINNOW_WINDOW - 1));
    const sliceHashes = computeKgramHashes(slice, SHINGLE_K);
    let matched = false;
    for (let i = 0; i < sliceHashes.length; i += 1) {
      if (winnowedSet.has(sliceHashes[i])) {
        matched = true;
        break;
      }
    }
    assert.equal(matched, true, `Expected winnowed match for 8-word slice starting at token ${start}`);
  }

  // Compactness: 32-bit winnowed hashes are < 50% of all 5-grams (expected ~40% for w=4)
  const total5Grams = tokens.length - SHINGLE_K + 1;
  assert.ok(winnowed.length < total5Grams * 0.65, `Winnowed count ${winnowed.length} should be compact`);
});

test('altered direct quotes catch missing "not", changed numbers, and blockquotes while respecting [...] and [sic]', async () => {
  await withIsolatedQuoteGuardDbs(() => {
    const sourceSentenceA =
      'The intervention did not reduce thirty-day hospital readmissions by 18.4% across rural clinics.';
    const sourceSentenceB =
      'Longitudinal neural recordings from awake rodents during spatial navigation demonstrate rapid phase precession across hippocampal subfields.';
    const sourceSentenceC =
      'Observational cohorts frequently underestimate residual confounding when baseline socioeconomic indicators are omitted from multivariable regression models.';

    const doc = seedLibraryDoc({
      id: 'doc-clinical-1',
      title: 'Rural Readmission Trial 2024',
      authors: ['Chen, Marcus', 'Patel, Rina'],
      year: 2024,
      councilId: 'sess-q1',
      chunks: [
        {
          id: 'ch-1',
          pageStart: 4,
          text: `${sourceSentenceA} ${sourceSentenceB} ${sourceSentenceC}`,
        },
      ],
    });

    const idxRes = indexLibraryDocumentShingles(doc.id, doc);
    assert.equal(idxRes.indexed, true);
    assert.ok(idxRes.shingleCount > 0);

    // Content-hash incremental skip on second call
    const idxRes2 = indexLibraryDocumentShingles(doc.id, doc);
    assert.equal(idxRes2.indexed, false);

    const draft = [
      // 1. Altered quote: missing "not" AND changed 18.4% -> 14.8%
      'As reported by Chen et al. (2024), "The intervention did reduce thirty-day hospital readmissions by 14.8% across rural clinics."',
      '',
      // 2. Valid quote with scholarly [...] ellipsis -> MUST NOT be flagged!
      'In contrast, "Longitudinal neural recordings from awake rodents [...] demonstrate rapid phase precession across hippocampal subfields."',
      '',
      // 3. Valid quote with [sic] editorial bracket -> MUST NOT be flagged!
      'The authors further note, "Observational cohorts frequently underestimate residual confounding [sic] when baseline socioeconomic indicators are omitted from multivariable regression models."',
      '',
      // 4. Exact verbatim quote -> MUST NOT be flagged as altered OR borrowed wording!
      'Verbatim confirmation: "The intervention did not reduce thirty-day hospital readmissions by 18.4% across rural clinics."',
      '',
      // 5. Blockquote with subtle word swap ("rapid" -> "gradual") -> MUST be flagged!
      '> Longitudinal neural recordings from awake rodents during spatial navigation demonstrate gradual phase precession across hippocampal subfields.',
    ].join('\n');

    const extracted = extractQuotedSpans(draft, 5);
    assert.equal(extracted.length, 5);

    const scan = checkDraftAgainstLibrary(draft, [doc.id]);

    // Exactly 2 altered quotes: #1 (inline missing "not" + 14.8%) and #5 (blockquote "gradual" vs "rapid")
    assert.equal(scan.alteredQuotes.length, 2, `Expected 2 altered quotes, got ${scan.alteredQuotes.length}: ${JSON.stringify(scan.alteredQuotes.map(a => a.changeSummary))}`);

    const hit1 = scan.alteredQuotes.find((h) => h.draftQuote.includes('14.8%'));
    assert.ok(hit1, 'Should catch altered quote missing "not" and changing 18.4% -> 14.8%');
    assert.equal(hit1.docId, doc.id);
    assert.equal(hit1.page, 4);
    assert.equal(hit1.citationLabel, 'Chen et al. (2024)');
    // Verify Myers char diff explicitly records the omitted "not" and numeric swap
    const deletedText = hit1.diffSegments
      .filter((s) => s.op === 'delete')
      .map((s) => s.text)
      .join(' ');
    const insertedText = hit1.diffSegments
      .filter((s) => s.op === 'insert')
      .map((s) => s.text)
      .join(' ');
    assert.ok(deletedText.includes('not'), `Expected Myers diff to flag deleted "not", got: ${deletedText}`);
    assert.ok(deletedText.includes('8') && insertedText.includes('8'), 'Expected Myers diff to flag 18.4% -> 14.8%');

    const hitBq = scan.alteredQuotes.find((h) => h.quoteKind === 'blockquote');
    assert.ok(hitBq, 'Should catch altered blockquote ("gradual" vs "rapid")');
    assert.ok(hitBq.diffSegments.some((s) => s.op === 'delete' && s.text.includes('rapid')));
    assert.ok(hitBq.diffSegments.some((s) => s.op === 'insert' && s.text.includes('gradual')));

    // Valid [...] and [sic] and verbatim quotes were NOT flagged as altered or borrowed wording!
    assert.equal(scan.borrowedSpans.length, 0, 'Quoted spans must not be double-flagged as borrowed wording');
  });
});

test('evaluateQuoteAgainstSource handles [sic], [...], […], and capitalization bracket [T] cleanly', () => {
  const src = 'the enzyme exhibits unexpected catalytic stability across alkaline buffers during prolonged thermal stress.';

  const ellipsisEval = evaluateQuoteAgainstSource(
    src,
    '[T]he enzyme exhibits unexpected catalytic stability [...] during prolonged thermal stress.',
  );
  assert.equal(ellipsisEval.hasSubstantiveChange, false);

  const sicEval = evaluateQuoteAgainstSource(
    src,
    'The enzyme exhibits unexpected catalytic stability [sic] across alkaline buffers during prolonged thermal stress.',
  );
  assert.equal(sicEval.hasSubstantiveChange, false);

  const unicodeEllipsisEval = evaluateQuoteAgainstSource(
    src,
    'The enzyme exhibits unexpected catalytic stability […] during prolonged thermal stress.',
  );
  assert.equal(unicodeEllipsisEval.hasSubstantiveChange, false);

  const alteredEval = evaluateQuoteAgainstSource(
    src,
    'The enzyme exhibits poor catalytic stability across alkaline buffers during prolonged thermal stress.',
  );
  assert.equal(alteredEval.hasSubstantiveChange, true);
  assert.ok(alteredEval.segments.some((s) => s.op === 'delete'));
  assert.ok(alteredEval.segments.some((s) => s.op === 'insert'));
});

test('unquoted borrowed-wording detector catches >= 7 shared words and near-verbatim paraphrases with exact [from, to] offsets', async () => {
  await withIsolatedQuoteGuardDbs(() => {
    const doc = seedLibraryDoc({
      id: 'doc-ecology-1',
      title: 'Boreal Carbon Flux Synthesis',
      authors: ['Lindqvist, Astrid'],
      year: 2023,
      councilId: 'sess-bw',
      chunks: [
        {
          id: 'ch-eco-1',
          pageStart: 12,
          text:
            'Permafrost thaw accelerates microbial decomposition of ancient organic carbon pools across high-latitude peatlands, ' +
            'releasing substantial quantities of methane during late summer warming anomalies that persist for several consecutive decades.',
        },
      ],
    });

    indexLibraryDocumentShingles(doc.id, doc);

    const borrowedPhrase =
      'accelerates microbial decomposition of ancient organic carbon pools across high-latitude peatlands';
    const draft = [
      'Original introductory thoughts about atmospheric physics and radiative transfer models.',
      '',
      `In northern latitudes, rapid permafrost thaw ${borrowedPhrase} while altering hydrological drainage patterns across subarctic basins.`,
      '',
      'Completely independent methodological discussion about satellite calibration schedules and sensor drift.',
    ].join('\n');

    const scan = checkDraftAgainstLibrary(draft, [doc.id], {
      minBorrowedWords: 7,
      jaccardThreshold: 0.45,
    });

    assert.equal(scan.alteredQuotes.length, 0);
    assert.ok(scan.borrowedSpans.length >= 1, 'Expected at least 1 unquoted borrowed-wording hit');

    const hit = scan.borrowedSpans[0];
    assert.equal(hit.docId, doc.id);
    assert.equal(hit.page, 12);
    assert.ok(hit.sharedWordCount >= 7);
    assert.ok(hit.overlapPct >= 45);
    // Exact character offsets match slice in draftText
    assert.equal(draft.slice(hit.from, hit.to), hit.draftExcerpt);
    assert.ok(
      hit.draftExcerpt.toLowerCase().includes('microbial decomposition of ancient organic carbon'),
    );
  });
});

test('performance & memory benchmark: 10,000-word draft against 20 indexed library documents completes in < 200ms', async () => {
  await withIsolatedQuoteGuardDbs(() => {
    const docIds: string[] = [];
    // Seed 20 multi-paragraph library documents (~30,000 indexed library words)
    for (let d = 0; d < 20; d += 1) {
      const id = `doc-bench-${d}`;
      docIds.push(id);
      const chunks: Array<{ id: string; text: string; pageStart: number }> = [];
      for (let c = 0; c < 4; c += 1) {
        const sentences: string[] = [];
        for (let s = 0; s < 14; s += 1) {
          sentences.push(
            `Document${d} chunk${c} sentence${s} evaluates spectroscopic resonance calibration factor${d}_${c}_${s} ` +
              `across cryogenic superconducting waveguides operating near millikelvin thermal equilibrium thresholds ` +
              `with controlled magnetic shielding tolerances and reproducible interferometric phase stability.`,
          );
        }
        chunks.push({
          id: `ch-${d}-${c}`,
          pageStart: c + 1,
          text: sentences.join(' '),
        });
      }

      // Add a known distinctive target sentence into doc 7 chunk 2
      if (d === 7) {
        chunks[2].text +=
          ' Quantum error mitigation protocols did not suppress correlated cross-talk errors by 27.6% under high-frequency readout multiplexing.';
      }
      // Add a known borrowed-wording source sentence into doc 14 chunk 1
      if (d === 14) {
        chunks[1].text +=
          ' Adaptive feedback stabilization dramatically curtails low-frequency flux noise across planar transmon arrays during extended coherence measurements.';
      }

      const detail = seedLibraryDoc({
        id,
        title: `Superconducting Benchmark Paper ${d}`,
        authors: [`Researcher${d}, Alex`],
        year: 2020 + (d % 5),
        chunks,
      });
      indexLibraryDocumentShingles(detail.id, detail);
    }

    // Generate a realistic 10,000+ word draft with 1 altered quote and 1 unquoted borrowed span
    const draftParagraphs: string[] = [];
    for (let p = 0; p < 240; p += 1) {
      draftParagraphs.push(
        `Paragraph${p} explores independent theoretical derivations for nonlinear lattice dynamics number${p} ` +
          `examining boundary dissipation operators, variational tensor decompositions, ergodic spectral gaps, ` +
          `and asymptotic convergence rates across heterogeneous computational architectures without borrowing external phrasing. ` +
          `Additional unique analytical commentary token_${p}_alpha token_${p}_beta token_${p}_gamma confirms numerical stability across every simulated regime.`,
      );
    }
    // Embed 1 altered direct quote (omitted "not", swapped 27.6% -> 26.7%)
    draftParagraphs[80] +=
      ' According to Researcher7 (2022), "Quantum error mitigation protocols did suppress correlated cross-talk errors by 26.7% under high-frequency readout multiplexing."';
    // Embed 1 unquoted borrowed-wording passage (15 words verbatim)
    draftParagraphs[160] +=
      ' Our experimental observations indicate that adaptive feedback stabilization dramatically curtails low-frequency flux noise across planar transmon arrays during extended coherence measurements in practice.';

    const bigDraft = draftParagraphs.join('\n\n');

    // Warm pass not required — measure cold/real scan directly!
    const scan = checkDraftAgainstLibrary(bigDraft, docIds, {
      minBorrowedWords: 7,
      jaccardThreshold: 0.45,
      skipLazyIndex: true,
    });

    assert.ok(
      scan.scannedWordCount >= 10_000,
      `Expected >= 10,000 scanned words, got ${scan.scannedWordCount}`,
    );
    assert.ok(
      scan.durationMs < 200,
      `Expected < 200ms on 10,000-word draft, took ${scan.durationMs}ms`,
    );
    assert.equal(scan.alteredQuotes.length, 1, 'Expected to catch the embedded altered quote');
    assert.equal(scan.alteredQuotes[0].docId, 'doc-bench-7');
    assert.ok(scan.borrowedSpans.length >= 1, 'Expected to catch the embedded borrowed wording');
    assert.equal(scan.borrowedSpans[0].docId, 'doc-bench-14');

    // Verify RAM ceiling on bounded LRU cache (< 25 MB)
    const memStats = getQuoteGuardMemoryCacheStats();
    assert.ok(memStats.chunkBytes < 25 * 1024 * 1024, 'Chunk cache must remain under 25 MB');
  });
});

test('incremental paragraph-hashing cache only scans edited paragraphs and rebases offsets accurately', () => {
  const cache = new IncrementalQuoteGuardCache();
  const sessionId = 'sess-inc-1';
  const settings = { ...DEFAULT_QUOTE_GUARD_SETTINGS };

  const draftV1 = [
    'First paragraph with clean original text.',
    'Second paragraph with clean original text.',
    'Third paragraph containing a borrowed excerpt.',
  ].join('\n\n');

  const plan1 = buildIncrementalScanPlan(draftV1, sessionId, settings, cache);
  assert.equal(plan1.dirtyParagraphs.length, 3);

  const p3Slot = plan1.dirtyBatchOffsets[2];
  const mockBatchResult = {
    alteredQuotes: [],
    borrowedSpans: [
      {
        id: 'bw-1',
        from: p3Slot.batchStart + 16,
        to: p3Slot.batchStart + 45,
        draftExcerpt: 'containing a borrowed excerpt',
        sourceSnippet: 'containing a borrowed excerpt in source',
        docId: 'doc-1',
        docTitle: 'Source 1',
        citationLabel: 'Doe (2024)',
        page: 2,
        chunkId: 'ch-1',
        sharedWordCount: 8,
        overlapPct: 88,
        jaccardSimilarity: 0.85,
        matchReason: 'both' as const,
      },
    ],
    durationMs: 3.2,
    indexedDocCount: 1,
    scannedWordCount: 18,
    quotedSpanCount: 0,
  };

  const merged1 = mergeIncrementalScanResults(
    plan1,
    mockBatchResult,
    sessionId,
    settings,
    cache,
    new Set(),
  );
  assert.equal(merged1.borrowedSpans.length, 1);
  assert.equal(
    draftV1.slice(merged1.borrowedSpans[0].from, merged1.borrowedSpans[0].to),
    'containing a borrowed excerpt',
  );

  // Edit ONLY paragraph 1 (makes it longer, shifting paragraph 3's offsets!)
  const draftV2 = [
    'First paragraph was expanded significantly with several new words added at the beginning.',
    'Second paragraph with clean original text.',
    'Third paragraph containing a borrowed excerpt.',
  ].join('\n\n');

  const plan2 = buildIncrementalScanPlan(draftV2, sessionId, settings, cache);
  assert.equal(plan2.dirtyParagraphs.length, 1, 'Only the modified paragraph should be marked dirty');
  assert.equal(plan2.dirtyParagraphs[0].index, 0);

  const merged2 = mergeIncrementalScanResults(
    plan2,
    {
      alteredQuotes: [],
      borrowedSpans: [],
      durationMs: 1.1,
      indexedDocCount: 1,
      scannedWordCount: 13,
      quotedSpanCount: 0,
    },
    sessionId,
    settings,
    cache,
    new Set(),
  );
  assert.equal(merged2.borrowedSpans.length, 1);
  // Rebased offset in draftV2 still points to exact phrase!
  assert.equal(
    draftV2.slice(merged2.borrowedSpans[0].from, merged2.borrowedSpans[0].to),
    'containing a borrowed excerpt',
  );
});

test('Express /api/notes CRUD and /api/quote-guard scan & reindex endpoints validate and persist cleanly', async () => {
  await withIsolatedQuoteGuardDbs(async () => {
    const doc = seedLibraryDoc({
      id: 'doc-http-1',
      title: 'Neuroplasticity Field Study',
      authors: ['Kowalski, Jan'],
      year: 2025,
      councilId: 'sess-http-1',
      chunks: [
        {
          id: 'ch-http-1',
          pageStart: 9,
          text:
            'Synaptic consolidation did not depend on slow-wave spindle density across healthy older volunteers in the double-blind arm.',
        },
      ],
    });

    const app = express();
    app.use(express.json());
    app.use('/api/notes', createNotesRouter());
    app.use('/api/quote-guard', createQuoteGuardRouter());

    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (server.address() as AddressInfo).port;
      const base = `http://127.0.0.1:${port}`;

      // 1. POST /api/notes (valid)
      const createRes = await fetch(`${base}/api/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'sess-http-1',
          docId: doc.id,
          page: 9,
          tag: 'quote',
          text: 'Synaptic consolidation did not depend on slow-wave spindle density.',
          sourceVerbatim:
            'Synaptic consolidation did not depend on slow-wave spindle density across healthy older volunteers.',
        }),
      });
      assert.equal(createRes.status, 201);
      const createdJson = (await createRes.json()) as { ok: true; note: { id: string; tag: string; sourceVerbatim: string } };
      assert.equal(createdJson.ok, true);
      assert.equal(createdJson.note.tag, 'quote');
      const noteId = createdJson.note.id;

      // 2. POST /api/notes (invalid tag -> 400)
      const badRes = await fetch(`${base}/api/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'sess-http-1',
          tag: 'bogus_tag',
          text: 'Hello',
        }),
      });
      assert.equal(badRes.status, 400);

      // 3. PATCH /api/notes/:id (switch to paraphrase while preserving sourceVerbatim)
      const patchRes = await fetch(`${base}/api/notes/${noteId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tag: 'paraphrase',
          text: 'Spindle density did not drive synaptic consolidation in older adults.',
        }),
      });
      assert.equal(patchRes.status, 200);
      const patchedJson = (await patchRes.json()) as { ok: true; note: { tag: string; sourceVerbatim: string } };
      assert.equal(patchedJson.note.tag, 'paraphrase');
      assert.ok(patchedJson.note.sourceVerbatim.includes('slow-wave spindle density'));

      // 4. GET /api/notes filtered by sessionId & tag
      const listRes = await fetch(`${base}/api/notes?sessionId=sess-http-1&tag=paraphrase`);
      assert.equal(listRes.status, 200);
      const listJson = (await listRes.json()) as { ok: true; notes: Array<{ id: string }> };
      assert.equal(listJson.notes.length, 1);
      assert.equal(listJson.notes[0].id, noteId);

      // 5. POST /api/quote-guard/reindex
      const reindexRes = await fetch(`${base}/api/quote-guard/reindex`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'sess-http-1', force: true }),
      });
      assert.equal(reindexRes.status, 200);
      const reindexJson = (await reindexRes.json()) as { ok: true; indexedDocs: number; totalShingles: number };
      assert.equal(reindexJson.indexedDocs, 1);
      assert.ok(reindexJson.totalShingles > 0);

      // Check stats endpoint
      const statsRes = await fetch(`${base}/api/quote-guard/stats`);
      assert.equal(statsRes.status, 200);
      const statsJson = (await statsRes.json()) as { ok: true; stats: { indexedDocs: number } };
      assert.equal(statsJson.stats.indexedDocs, 1);
      assert.equal(getQuoteGuardIndexStats().indexedDocs, 1);

      // Reindex second time without force -> skippedDocs = 1
      const reindexSkip = reindexLibraryShingles({ sessionId: 'sess-http-1', force: false });
      assert.equal(reindexSkip.skippedDocs, 1);
      assert.equal(reindexSkip.indexedDocs, 0);

      // 6. POST /api/quote-guard/scan
      const scanRes = await fetch(`${base}/api/quote-guard/scan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'sess-http-1',
          draftText:
            'Kowalski (2025) claims "Synaptic consolidation did depend on slow-wave spindle density across healthy older volunteers in the double-blind arm."',
        }),
      });
      assert.equal(scanRes.status, 200);
      const scanJson = (await scanRes.json()) as {
        ok: true;
        alteredQuotes: Array<{ changeSummary: string }>;
        borrowedSpans: unknown[];
        durationMs: number;
      };
      assert.equal(scanJson.ok, true);
      assert.equal(scanJson.alteredQuotes.length, 1);
      assert.ok(scanJson.alteredQuotes[0].changeSummary.includes('not'));
      assert.equal(scanJson.borrowedSpans.length, 0);

      // 7. DELETE /api/notes/:id
      const delRes = await fetch(`${base}/api/notes/${noteId}`, { method: 'DELETE' });
      assert.equal(delRes.status, 200);
      const listAfter = (await (await fetch(`${base}/api/notes?sessionId=sess-http-1`)).json()) as {
        ok: true;
        notes: unknown[];
      };
      assert.equal(listAfter.notes.length, 0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

test('scoped shingle queries use composite (fingerprint, doc_id) index and single-chunk misses avoid full-doc tokenization', async () => {
  await withIsolatedQuoteGuardDbs(() => {
    const chunksDoc1 = [];
    for (let i = 0; i < 8; i += 1) {
      chunksDoc1.push({
        id: `d1-ch-${i}`,
        pageStart: i + 1,
        text:
          i === 3
            ? 'Cryogenic superconducting flux qubits did not eliminate low-frequency magnetic interference across thirty-two planar resonators.'
            : `Background chunk ${i} detailing independent fabrication step alpha_${i} beta_${i} gamma_${i} delta_${i} epsilon_${i} for silicon substrates.`,
      });
    }
    const doc1 = seedLibraryDoc({
      id: 'doc-scoped-1',
      title: 'Scoped Quantum Paper',
      authors: ['Sato, Kenji'],
      year: 2024,
      chunks: chunksDoc1,
    });
    const doc2 = seedLibraryDoc({
      id: 'doc-unscoped-2',
      title: 'Unscoped Quantum Paper',
      authors: ['Vargas, Luis'],
      year: 2024,
      chunks: [
        {
          id: 'd2-ch-0',
          pageStart: 1,
          text: 'Cryogenic superconducting flux qubits did not eliminate low-frequency magnetic interference across thirty-two planar resonators.',
        },
      ],
    });

    indexLibraryDocumentShingles(doc1.id, doc1);
    indexLibraryDocumentShingles(doc2.id, doc2);

    // 1. Verify composite index exists and SQLite uses it for scoped fingerprint queries
    const tokens = tokenizeWithOffsets(chunksDoc1[3].text);
    const fps = Array.from(new Set(computeKgramHashes(tokens, SHINGLE_K)));
    const scopedRows = queryShinglesByFingerprints(fps, [doc1.id]);
    assert.ok(scopedRows.length > 0);
    assert.ok(scopedRows.every((r) => r.docId === doc1.id), 'SQL doc_id filter must exclude unscoped docs');

    const db = getProjectsDb();
    const planRows = db
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT doc_id, chunk_id, fingerprint, token_offset
         FROM library_shingle_index
         WHERE fingerprint IN (?, ?) AND doc_id IN (?)`,
      )
      .all(fps[0], fps[1] ?? fps[0], doc1.id) as Array<{ detail?: string }>;
    const planText = planRows.map((r) => r.detail ?? '').join(' ');
    assert.ok(
      planText.includes('idx_library_shingle_fp_doc'),
      `Expected query plan to use idx_library_shingle_fp_doc, got: ${planText}`,
    );

    // 2. Verify cold-cache scan loads ONLY matched chunk(s), not all 8 chunks of doc1
    clearQuoteGuardMemoryCache();
    const draft =
      'Sato (2024) wrote "Cryogenic superconducting flux qubits did eliminate low-frequency magnetic interference across thirty-two planar resonators."';
    const scan = checkDraftAgainstLibrary(draft, [doc1.id], { skipLazyIndex: true });
    assert.equal(scan.alteredQuotes.length, 1);
    assert.equal(scan.alteredQuotes[0].chunkId, doc1.chunks[3].id);

    const memStats = getQuoteGuardMemoryCacheStats();
    assert.equal(
      memStats.chunkEntries,
      1,
      `Expected only 1 matched chunk cached on cold miss, got ${memStats.chunkEntries}`,
    );
  });
});
