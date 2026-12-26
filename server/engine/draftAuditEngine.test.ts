import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import * as XLSX from 'xlsx';
import {
  CouncilWordBridge,
  type WordBibliographyBlock,
  type WordCitationControlRecord,
  type WordHostAdapter,
} from '../../extensions/word-addin/wordBridge';
import type { DraftAuditStreamEvent } from '../../src/council/draftAuditTypes';
import { getDraftAuditDetail, listDraftAuditItems } from '../draftAuditDb';
import type { LibraryDocumentDetailFull, LibraryDocumentFull } from '../libraryDb';
import { closeProjectsDb, setProjectsDbPathForTests } from '../projectsDb';
import { createDraftAuditRouter } from '../routes/draftAuditRoutes';
import { createWordAddinRouter } from '../routes/wordAddinRoutes';
import { RetractionWatchIndex } from '../verification/retractionIndex';
import {
  computeMetadataDiffs,
  createDraftAuditLocalIndex,
  detectSecondaryCitation,
  exportAuditSheet,
  extractDraftCitations,
  prepareDraftAudit,
  resolveDraftCitation,
  runOrResumeDraftAudit,
  sanitizeSpreadsheetCell,
  type DraftAuditEngineDeps,
  type ExtractedDraftCitation,
} from './draftAuditEngine';
import { FeatureRuntime } from './featureRuntime';

function withIsolatedProjectsDb<T>(fn: () => Promise<T> | T): Promise<T> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-draft-audit-'));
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

function makeFakeLibraryDoc(overrides: Partial<LibraryDocumentFull> & { id: string; title: string }): LibraryDocumentFull {
  const now = new Date().toISOString();
  return {
    id: overrides.id,
    councilId: 'sess-audit-test',
    title: overrides.title,
    authors: overrides.authors ?? ['Alice Chen', 'David Patel'],
    year: overrides.year ?? 2023,
    doi: overrides.doi,
    arxivId: overrides.arxivId,
    pmid: overrides.pmid,
    kind: 'pdf',
    mimeType: 'application/pdf',
    filename: `${overrides.id}.pdf`,
    sizeBytes: 24_000,
    sha256: `sha-${overrides.id}`,
    pageCount: 12,
    chunkCount: 1,
    embeddedChunkCount: 0,
    tableCount: 0,
    metricCount: 0,
    wordCount: 4200,
    executiveSummary: overrides.executiveSummary ?? '',
    keyPoints: overrides.keyPoints ?? [],
    entities: [],
    tags: overrides.tags ?? ['pdf'],
    ocrEngine: 'pdfjs-local',
    embeddingModel: '',
    status: 'ready',
    uploadedAt: now,
    addedAt: now,
    createdAt: now,
    updatedAt: now,
    collectionIds: [],
    linkedCouncilIds: ['sess-audit-test'],
    hasFile: false,
  };
}

function makeFakeDocDetail(
  doc: LibraryDocumentFull,
  passageText: string,
  pageNumber = 4,
): LibraryDocumentDetailFull {
  return {
    ...doc,
    tables: [],
    metrics: [],
    pages: [
      {
        pageNumber,
        heading: 'Results',
        text: passageText,
        wordCount: passageText.split(/\s+/).length,
        hasTables: false,
        hasFigures: false,
      },
    ],
    chunks: [
      {
        id: `${doc.id}-c1`,
        docId: doc.id,
        docTitle: doc.title,
        chunkIndex: 0,
        pageNumber,
        sectionHeading: 'Results',
        text: passageText,
        charStart: 0,
        charEnd: passageText.length,
        tokenEstimate: Math.ceil(passageText.length / 4),
        hasEmbedding: false,
        embeddingDim: 0,
      },
    ],
  };
}

test('anti-false-positive: minor year/punctuation/middle-initial diffs never flip supported claim to not_supported', async () => {
  await withIsolatedProjectsDb(async () => {
    const primaryDoc = makeFakeLibraryDoc({
      id: 'doc-chen-2023',
      title: 'Sleep Restriction Impairs Prefrontal Working Memory: A Randomized Controlled Trial',
      authors: ['Alice M. Chen', 'David Patel'],
      year: 2023,
      doi: '10.1038/s41591-023-0001-x',
      executiveSummary:
        'Chronic sleep restriction of 5 hours per night reduced prefrontal working memory accuracy by 18.4% (p = 0.002, n = 120 healthy adults).',
    });
    const primaryPassage =
      'Across 120 healthy adults, five nights of sleep restriction to 5 hours per night reduced prefrontal working memory accuracy by 18.4% (p = 0.002) compared with 8-hour controls.';
    const primaryDetail = makeFakeDocDetail(primaryDoc, primaryPassage, 6);

    // Draft cites preprint year (2022) and omits subtitle + middle initial
    const manuscript = [
      '# Cognitive Effects of Sleep Restriction',
      '',
      'Five nights of sleep restriction to 5 hours per night reduced prefrontal working memory accuracy by 18.4% in healthy adults (Chen & Patel, 2022).',
      '',
      '## References',
      'Chen, A., & Patel, D. (2022). Sleep restriction impairs prefrontal working memory. Nature Medicine. https://doi.org/10.1038/s41591-023-0001-x',
    ].join('\n');

    const runtime = new FeatureRuntime({
      namespace: 'test-draft-audit-antifp',
      registerGlobally: false,
    });

    const deps: DraftAuditEngineDeps = {
      getSession: () => null,
      listLibraryDocs: () => [primaryDoc],
      getLibraryDocDetail: (id) => (id === primaryDoc.id ? primaryDetail : null),
      findLibraryDocByDoi: (doi) =>
        doi.toLowerCase() === primaryDoc.doi?.toLowerCase() ? primaryDoc : null,
      chunkLoader: async (ev) =>
        ev.vaultDocId === primaryDoc.id
          ? {
              docId: primaryDoc.id,
              title: primaryDoc.title,
              chunks: primaryDetail.chunks.map((c) => ({
                id: c.id,
                pageNumber: c.pageNumber,
                sectionHeading: c.sectionHeading,
                text: c.text,
                charStart: c.charStart,
                charEnd: c.charEnd,
              })),
              tables: [],
            }
          : null,
      runtime,
    };

    const prepared = await prepareDraftAudit({
      sessionId: 'sess-audit-test',
      filename: 'sleep-draft.md',
      text: manuscript,
    });
    assert.equal(prepared.items.length, 1);

    const detail = await runOrResumeDraftAudit(prepared.audit.id, {
      offlineOnly: true,
      deps,
    });

    assert.equal(detail.audit.status, 'completed');
    assert.equal(detail.items.length, 1);
    const item = detail.items[0];
    // Claim support MUST remain 'supported' despite year/title diffs!
    assert.equal(item.verdict, 'supported');
    assert.equal(item.resolutionConfidence, 1.0);
    assert.equal(item.resolvedDocId, primaryDoc.id);
    assert.equal(item.sourcePage, 6);
    assert.ok(item.sourcePassage.includes('18.4%'));

    // Metadata diffs are surfaced transparently as minor diffs
    const yearDiff = item.metadataDiffs.find((d) => d.field === 'year');
    assert.ok(yearDiff, 'Expected year metadata diff to be surfaced');
    assert.equal(yearDiff.draftValue, '2022');
    assert.equal(yearDiff.sourceValue, '2023');
    assert.equal(yearDiff.severity, 'minor');

    const titleDiff = item.metadataDiffs.find((d) => d.field === 'title');
    assert.ok(titleDiff, 'Expected subtitle difference to be surfaced as minor');
    assert.equal(titleDiff.severity, 'minor');

    // Pure punctuation-only title diff should NOT emit any title diff at all
    const purePunctDiffs = computeMetadataDiffs({
      bibliographyEntry: {
        key: 'b1',
        authorsText: 'Chen, A., & Patel, D.',
        firstAuthorSurname: 'chen',
        year: 2023,
        title: 'Sleep Restriction Impairs Prefrontal Working Memory — A Randomized Controlled Trial.',
        rawText: '',
      },
      resolvedTitle: 'Sleep Restriction Impairs Prefrontal Working Memory: A Randomized Controlled Trial',
      resolvedAuthors: ['Alice M. Chen', 'David Patel'],
      resolvedYear: 2023,
    });
    assert.equal(purePunctDiffs.length, 0);
  });
});

test('secondary-review detector flags cites_review_not_original with originalSourceHint and detects Retraction Watch entries', async () => {
  await withIsolatedProjectsDb(async () => {
    const reviewDoc = makeFakeLibraryDoc({
      id: 'doc-miller-review',
      title: 'Neuroplasticity in Adult Sleep Deprivation: A Systematic Review and Meta-Analysis',
      authors: ['Hannah Miller', 'Jonas Klein'],
      year: 2024,
      doi: '10.1000/rev.2024.99',
      executiveSummary:
        'This systematic review synthesizes 34 experimental studies on sleep deprivation and cortical plasticity.',
    });
    const reviewPassage =
      'As reported by Ramirez et al. (2018), acute 24-hour sleep deprivation reduced hippocampal LTP amplitude by 31% in young adults.';
    const reviewDetail = makeFakeDocDetail(reviewDoc, reviewPassage, 9);

    const retractedIndex = new RetractionWatchIndex([
      {
        doi: '10.1000/rev.2024.99',
        retractionNature: 'Retraction',
        reason: 'Data fabrication',
        retractionDate: '2025-01-15',
      },
    ]);

    const directDetection = detectSecondaryCitation({
      draftSentence: 'Acute 24-hour sleep deprivation reduced hippocampal LTP amplitude by 31% (Miller & Klein, 2024).',
      resolvedTitle: reviewDoc.title,
      resolvedAuthors: reviewDoc.authors,
      resolvedYear: reviewDoc.year,
      sourcePassage: reviewPassage,
    });
    assert.equal(directDetection.isSecondary, true);
    assert.ok(directDetection.originalSourceHint?.includes('Ramirez et al. (2018)'));

    const manuscript = [
      '# Background',
      'Acute 24-hour sleep deprivation reduced hippocampal LTP amplitude by 31% in young adults (Miller & Klein, 2024).',
      '',
      '## References',
      'Miller, H., & Klein, J. (2024). Neuroplasticity in Adult Sleep Deprivation: A Systematic Review and Meta-Analysis. Sleep Medicine Reviews. https://doi.org/10.1000/rev.2024.99',
    ].join('\n');

    const runtime = new FeatureRuntime({
      namespace: 'test-draft-audit-secondary',
      registerGlobally: false,
    });

    const prepared = await prepareDraftAudit({
      sessionId: 'sess-review-test',
      filename: 'review-cite.md',
      text: manuscript,
    });

    const detail = await runOrResumeDraftAudit(prepared.audit.id, {
      offlineOnly: true,
      deps: {
        getSession: () => null,
        listLibraryDocs: () => [reviewDoc],
        getLibraryDocDetail: (id) => (id === reviewDoc.id ? reviewDetail : null),
        findLibraryDocByDoi: (doi) =>
          doi === reviewDoc.doi ? reviewDoc : null,
        retractionIndex: retractedIndex,
        chunkLoader: async () => ({
          docId: reviewDoc.id,
          title: reviewDoc.title,
          chunks: reviewDetail.chunks.map((c) => ({
            id: c.id,
            pageNumber: c.pageNumber,
            sectionHeading: c.sectionHeading,
            text: c.text,
            charStart: c.charStart,
            charEnd: c.charEnd,
          })),
          tables: [],
        }),
        runtime,
      },
    });

    assert.equal(detail.items.length, 1);
    const item = detail.items[0];
    assert.equal(item.verdict, 'cites_review_not_original');
    assert.ok(item.originalSourceHint?.includes('Ramirez et al. (2018)'));
    const retractionDiff = item.metadataDiffs.find((d) => d.field === 'retraction');
    assert.ok(retractionDiff, 'Expected Retraction Watch notice in metadataDiffs');
    assert.equal(retractionDiff.severity, 'critical');
  });
});

test('checkpoint resume after abort preserves completed batches, resumes remaining items only, and reuses L1/L2 cache', async () => {
  await withIsolatedProjectsDb(async () => {
    const doc = makeFakeLibraryDoc({
      id: 'doc-batch-1',
      title: 'Solar Perovskite Efficiency Benchmarks',
      authors: ['Sora Takahashi'],
      year: 2024,
      doi: '10.1000/solar.2024.01',
    });
    const passage =
      'Perovskite tandem solar cells achieved 33.9% power conversion efficiency across 14 laboratory trials with negligible hysteresis.';
    const detailDoc = makeFakeDocDetail(doc, passage, 2);

    // Build 14 distinct cited sentences
    const bodyLines = ['# Experimental Results', ''];
    for (let i = 1; i <= 14; i += 1) {
      bodyLines.push(
        `Trial group ${i} confirmed that perovskite tandem solar cells achieved 33.9% power conversion efficiency [1].`,
      );
    }
    bodyLines.push(
      '',
      '## References',
      '[1] Takahashi, S. (2024). Solar Perovskite Efficiency Benchmarks. Nature Energy. https://doi.org/10.1000/solar.2024.01',
    );
    const manuscript = bodyLines.join('\n');

    const extracted = extractDraftCitations(manuscript);
    assert.equal(extracted.citations.length, 14);

    const prepared = await prepareDraftAudit({
      sessionId: 'sess-resume-test',
      filename: 'solar-manuscript.md',
      text: manuscript,
    });
    assert.equal(prepared.audit.totalCitations, 14);

    const runtime = new FeatureRuntime({
      namespace: 'test-draft-audit-checkpoint',
      registerGlobally: false,
    });

    let verifyCalls = 0;
    const processedOrderIndicesFirstRun: number[] = [];
    const controller = new AbortController();

    const baseDeps: DraftAuditEngineDeps = {
      getSession: () => null,
      listLibraryDocs: () => [doc],
      getLibraryDocDetail: () => detailDoc,
      findLibraryDocByDoi: () => doc,
      chunkLoader: async () => ({
        docId: doc.id,
        title: doc.title,
        chunks: detailDoc.chunks.map((c) => ({
          id: c.id,
          pageNumber: c.pageNumber,
          sectionHeading: c.sectionHeading,
          text: c.text,
          charStart: c.charStart,
          charEnd: c.charEnd,
        })),
        tables: [],
      }),
      runtime,
      checkpointSize: 5,
      concurrency: 2,
      verifyClaimOverride: async () => {
        verifyCalls += 1;
        return {
          granularVerdict: 'supported',
          rationale: 'Direct numeric match confirmed.',
          sourcePassage: passage,
          sourcePage: 2,
        };
      },
    };

    const eventsRun1: DraftAuditStreamEvent[] = [];
    const pausedDetail = await runOrResumeDraftAudit(prepared.audit.id, {
      signal: controller.signal,
      offlineOnly: true,
      onEvent: (ev) => eventsRun1.push(ev),
      deps: {
        ...baseDeps,
        onBeforeItem: (item, idx) => {
          processedOrderIndicesFirstRun.push(item.orderIndex);
          // Abort right after the first 5-item checkpoint (when batch 2 starts at idx=5)
          if (idx >= 5 && !controller.signal.aborted) {
            controller.abort(new Error('Simulated disconnect at checkpoint 1'));
          }
        },
      },
    });

    assert.equal(pausedDetail.audit.status, 'paused');
    assert.equal(pausedDetail.audit.completedCitations, 5);
    assert.ok(eventsRun1.some((e) => e.type === 'checkpoint' && e.completedCitations === 5));
    assert.ok(eventsRun1.some((e) => e.type === 'paused'));

    // Verify SQLite really persisted 5 processed + 9 unprocessed
    const remainingBeforeResume = listDraftAuditItems(prepared.audit.id, { onlyUnprocessed: true });
    assert.equal(remainingBeforeResume.length, 9);

    // Resume from checkpoint: MUST process ONLY the remaining 9 items
    const processedOrderIndicesResume: number[] = [];
    const resumedDetail = await runOrResumeDraftAudit(prepared.audit.id, {
      offlineOnly: true,
      deps: {
        ...baseDeps,
        onBeforeItem: (item) => {
          processedOrderIndicesResume.push(item.orderIndex);
        },
      },
    });

    assert.equal(resumedDetail.audit.status, 'completed');
    assert.equal(resumedDetail.audit.completedCitations, 14);
    assert.equal(resumedDetail.summary.supported, 14);
    assert.equal(processedOrderIndicesResume.length, 9);
    assert.deepEqual(
      processedOrderIndicesResume.sort((a, b) => a - b),
      [5, 6, 7, 8, 9, 10, 11, 12, 13],
    );
    assert.equal(verifyCalls, 14);

    // Re-running a second audit of the exact same manuscript MUST hit L1/L2 cache (0 new verifyCalls!)
    const preparedDup = await prepareDraftAudit({
      sessionId: 'sess-resume-test',
      filename: 'solar-manuscript-copy.md',
      text: manuscript,
    });
    const dupDetail = await runOrResumeDraftAudit(preparedDup.audit.id, {
      offlineOnly: true,
      deps: baseDeps,
    });
    assert.equal(dupDetail.audit.status, 'completed');
    assert.equal(dupDetail.summary.supported, 14);
    assert.equal(verifyCalls, 14, 'Expected all 14 items in duplicate manuscript to reuse L1/L2 cache');
  });
});

test('exportAuditSheet produces valid XLSX/CSV/MD with spreadsheet formula-injection neutralization', async () => {
  await withIsolatedProjectsDb(async () => {
    assert.equal(sanitizeSpreadsheetCell('=SUM(A1:A2)'), "'=SUM(A1:A2)");
    assert.equal(sanitizeSpreadsheetCell('+1+2'), "'+1+2");
    assert.equal(sanitizeSpreadsheetCell('-10'), "'-10");
    assert.equal(sanitizeSpreadsheetCell('@cmd'), "'@cmd");
    assert.equal(sanitizeSpreadsheetCell('Normal text'), 'Normal text');

    const manuscript = [
      '# Security Check',
      '=HYPERLINK("http://evil.example","Click") was cited in error (Ghost, 2020).',
    ].join('\n');

    const prepared = await prepareDraftAudit({
      sessionId: 'sess-export-test',
      filename: 'factcheck-test.md',
      text: manuscript,
    });

    await runOrResumeDraftAudit(prepared.audit.id, {
      offlineOnly: true,
      deps: {
        getSession: () => null,
        listLibraryDocs: () => [],
        getLibraryDocDetail: () => null,
        findLibraryDocByDoi: () => null,
      },
    });

    // XLSX round-trip check
    const xlsxExport = exportAuditSheet(prepared.audit.id, 'xlsx');
    assert.ok(Buffer.isBuffer(xlsxExport.content));
    assert.ok(xlsxExport.filename.endsWith('.xlsx'));
    const wb = XLSX.read(xlsxExport.content, { type: 'buffer' });
    assert.deepEqual(wb.SheetNames, ['Summary', 'Citation Audit']);
    const auditRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets['Citation Audit']);
    assert.equal(auditRows.length, 1);
    assert.equal(auditRows[0]['Verdict'], 'Source Unavailable');
    assert.ok(
      String(auditRows[0]['Draft Sentence']).startsWith("'="),
      'Formula-like draft sentence must be sanitized in XLSX export',
    );

    // CSV export check
    const csvExport = exportAuditSheet(prepared.audit.id, 'csv');
    assert.equal(typeof csvExport.content, 'string');
    const csvText = String(csvExport.content);
    assert.ok(csvText.includes('Location,Citation Marker,Verdict'));
    assert.ok(csvText.includes("'=HYPERLINK"), 'CSV must neutralize leading = formula');

    // Markdown export check
    const mdExport = exportAuditSheet(prepared.audit.id, 'md');
    const mdText = String(mdExport.content);
    assert.ok(mdText.includes('# Citation Fact-Check Audit: factcheck-test.md'));
    assert.ok(mdText.includes('Source Unavailable'));
  });
});

test('Express /api/draft-audit routes and Word Add-in auditWholeDocument work end-to-end', async () => {
  await withIsolatedProjectsDb(async () => {
    const doc = makeFakeLibraryDoc({
      id: 'doc-http-1',
      title: 'Electrolyte Conductivity in Solid-State Batteries',
      authors: ['Maria Lopez'],
      year: 2024,
      doi: '10.1000/ssb.2024.77',
    });
    const passage =
      'Sulfide solid electrolytes demonstrated ionic conductivity of 12.5 mS/cm at 25 C across 30 tested pellets.';
    const detailDoc = makeFakeDocDetail(doc, passage, 3);

    const engineDeps: DraftAuditEngineDeps = {
      getSession: () => null,
      listLibraryDocs: () => [doc],
      getLibraryDocDetail: (id) => (id === doc.id ? detailDoc : null),
      findLibraryDocByDoi: (doi) => (doi === doc.doi ? doc : null),
      chunkLoader: async () => ({
        docId: doc.id,
        title: doc.title,
        chunks: detailDoc.chunks.map((c) => ({
          id: c.id,
          pageNumber: c.pageNumber,
          sectionHeading: c.sectionHeading,
          text: c.text,
          charStart: c.charStart,
          charEnd: c.charEnd,
        })),
        tables: [],
      }),
      runtime: new FeatureRuntime({
        namespace: 'test-draft-audit-http',
        registerGlobally: false,
      }),
    };

    const app = express();
    app.use(express.json({ limit: '5mb' }));
    app.use('/api/draft-audit', createDraftAuditRouter({ engineDeps }));
    app.use(
      createWordAddinRouter({
        listDocuments: () => [doc],
        getDocumentDetail: (id) => (id === doc.id ? detailDoc : null),
        getSession: () => null,
        draftAuditDeps: engineDeps,
      }),
    );

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const manuscriptText = [
        '# Materials',
        'Sulfide solid electrolytes demonstrated ionic conductivity of 12.5 mS/cm at 25 C (Lopez, 2024).',
        '',
        '## References',
        'Lopez, M. (2024). Electrolyte Conductivity in Solid-State Batteries. Joule. https://doi.org/10.1000/ssb.2024.77',
      ].join('\n');

      // 1. POST /api/draft-audit/start
      const startRes = await fetch(`${baseUrl}/api/draft-audit/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'sess-http-1',
          filename: 'battery-draft.md',
          markdown: manuscriptText,
          offlineOnly: true,
        }),
      });
      assert.equal(startRes.status, 201);
      const started = (await startRes.json()) as {
        ok: true;
        audit: { id: string; totalCitations: number };
        items: Array<{ id: string }>;
      };
      assert.equal(started.ok, true);
      assert.equal(started.audit.totalCitations, 1);

      // 2. GET /api/draft-audit/:auditId/stream (SSE)
      const streamRes = await fetch(
        `${baseUrl}/api/draft-audit/${started.audit.id}/stream?offlineOnly=1`,
      );
      assert.equal(streamRes.status, 200);
      assert.ok(streamRes.headers.get('content-type')?.includes('text/event-stream'));
      const sseText = await streamRes.text();
      assert.ok(sseText.includes('"type":"init"'));
      assert.ok(sseText.includes('"type":"item"'));
      assert.ok(sseText.includes('"type":"complete"'));

      // 3. PATCH /api/draft-audit/item/:itemId
      const itemId = started.items[0].id;
      const patchRes = await fetch(`${baseUrl}/api/draft-audit/item/${itemId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userDecision: 'dismissed',
          userNote: 'Verified against Table 2 in original PDF.',
        }),
      });
      assert.equal(patchRes.status, 200);
      const patched = (await patchRes.json()) as {
        ok: true;
        item: { userDecision: string; userNote: string };
      };
      assert.equal(patched.item.userDecision, 'dismissed');
      assert.equal(patched.item.userNote, 'Verified against Table 2 in original PDF.');

      // 4. GET /api/draft-audit/:auditId/export?format=xlsx
      const exportRes = await fetch(
        `${baseUrl}/api/draft-audit/${started.audit.id}/export?format=xlsx`,
      );
      assert.equal(exportRes.status, 200);
      assert.ok(
        exportRes.headers
          .get('content-type')
          ?.includes('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
      );
      const xlsxBuf = Buffer.from(await exportRes.arrayBuffer());
      const wb = XLSX.read(xlsxBuf, { type: 'buffer' });
      assert.ok(wb.SheetNames.includes('Citation Audit'));

      // 5. Word Add-in whole-document audit via CouncilWordBridge.auditWholeDocument()
      const fakeHost: WordHostAdapter = {
        getSelectedText: async () => '',
        getFullDocumentText: async () => manuscriptText,
        insertCitationControl: async () => {},
        listCitationControls: async (): Promise<WordCitationControlRecord[]> => [],
        updateCitationControl: async () => false,
        upsertBibliographyControl: async () => {},
        getBibliographyControl: async (): Promise<WordBibliographyBlock | null> => null,
      };
      const bridge = new CouncilWordBridge({
        baseUrl,
        councilId: 'sess-http-1',
        host: fakeHost,
      });
      const wordResult = await bridge.auditWholeDocument({
        filename: 'chapter-3.docx',
        offlineOnly: true,
      });
      assert.equal(wordResult.ok, true);
      assert.equal(wordResult.audit.status, 'completed');
      assert.equal(wordResult.summary.supported, 1);

      // 6. DELETE /api/draft-audit/:auditId
      const delRes = await fetch(`${baseUrl}/api/draft-audit/${started.audit.id}`, {
        method: 'DELETE',
      });
      assert.equal(delRes.status, 200);
      assert.equal(getDraftAuditDetail(started.audit.id), null);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

test('pre-indexed resolveDraftCitation matches unindexed tie-breaks/scores identically and caches getLibraryDocDetail per run', async () => {
  await withIsolatedProjectsDb(async () => {
    const docA = makeFakeLibraryDoc({
      id: 'doc-tie-1',
      title: 'Adaptive Circadian Lighting for Clinical Nurses',
      authors: ['Elena Morales', 'Chris Wong'],
      year: 2022,
    });
    const docB = makeFakeLibraryDoc({
      id: 'doc-tie-2',
      title: 'Adaptive Circadian Lighting for Clinical Nurses',
      authors: ['Elena Morales', 'Chris Wong'],
      year: 2022,
    });
    const docCoauthor = makeFakeLibraryDoc({
      id: 'doc-coauthor-1',
      title: 'Metabolic Biomarkers in Overnight Hospital Shifts',
      authors: ['First Author', 'Nadia Okafor'],
      year: 2023,
    });
    const docs = [docA, docB, docCoauthor];
    const details = new Map([
      [docA.id, makeFakeDocDetail(docA, 'Circadian lighting reduced fatigue by 21% across shift nurses.', 2)],
      [docB.id, makeFakeDocDetail(docB, 'Duplicate title document should lose tie-break to earlier docA.', 3)],
      [docCoauthor.id, makeFakeDocDetail(docCoauthor, 'Metabolic biomarkers stabilized over 6 weeks.', 4)],
    ]);

    const citations: ExtractedDraftCitation[] = [
      {
        orderIndex: 0,
        locationLabel: 'Intro · ¶1',
        draftSentence: 'Adaptive circadian lighting reduced fatigue (Morales et al., 2022).',
        rawCitationText: '(Morales et al., 2022)',
        citationKind: 'author_year',
        citedSurname: 'morales',
        citedYear: 2022,
      },
      {
        orderIndex: 1,
        locationLabel: 'Intro · ¶2',
        draftSentence: 'Co-author surname match works without first-author hit (Okafor, 2023).',
        rawCitationText: '(Okafor, 2023)',
        citationKind: 'author_year',
        citedSurname: 'okafor',
        citedYear: 2023,
      },
      {
        orderIndex: 2,
        locationLabel: 'Intro · ¶3',
        draftSentence: 'Fuzzy title match resolves cleanly [1].',
        rawCitationText: '[1]',
        citationKind: 'numbered',
        refNumber: 1,
        bibliographyEntry: {
          key: 'num:1',
          refNumber: 1,
          firstAuthorSurname: 'morales',
          authorsText: 'Morales, E., & Wong, C.',
          year: 2021, // +/- 1 year preprint offset
          title: 'Adaptive Circadian Lighting for Nurses',
          rawText: '[1] Morales, E. (2021). Adaptive Circadian Lighting for Nurses.',
        },
      },
    ];

    const baseDeps = {
      getLibraryDocDetail: (id: string) => details.get(id) ?? null,
      findLibraryDocByDoi: () => null,
      lookupCrossrefDoi: async () => null,
      searchAcademic: async () => [],
      retractionIndex: new RetractionWatchIndex([]),
    };

    const localIndex = createDraftAuditLocalIndex(null, docs, baseDeps.getLibraryDocDetail);
    for (const c of citations) {
      const unindexed = await resolveDraftCitation(c, {
        session: null,
        libraryDocs: docs,
        offlineOnly: true,
        deps: baseDeps,
      });
      const indexed = await resolveDraftCitation(c, {
        session: null,
        libraryDocs: docs,
        localIndex,
        offlineOnly: true,
        deps: baseDeps,
      });
      assert.ok(unindexed && indexed, `Expected both paths to resolve citation #${c.orderIndex}`);
      assert.equal(indexed.docId, unindexed.docId);
      assert.equal(indexed.confidence, unindexed.confidence);
      assert.equal(indexed.source, unindexed.source);
      assert.deepEqual(indexed.metadataDiffs, unindexed.metadataDiffs);
    }

    // Verify per-run getLibraryDocDetail cache in runOrResumeDraftAudit: 5 citations to docA -> 1 fetch!
    const manuscript = [
      '# Repeated Citations',
      'Sentence 1 confirms circadian lighting reduced fatigue by 21% [1].',
      'Sentence 2 confirms circadian lighting reduced fatigue by 21% [1].',
      'Sentence 3 confirms circadian lighting reduced fatigue by 21% [1].',
      'Sentence 4 confirms circadian lighting reduced fatigue by 21% [1].',
      'Sentence 5 confirms circadian lighting reduced fatigue by 21% [1].',
      '',
      '## References',
      '[1] Morales, E., & Wong, C. (2022). Adaptive Circadian Lighting for Clinical Nurses. Sleep Health.',
    ].join('\n');

    let detailFetches = 0;
    const prepared = await prepareDraftAudit({
      sessionId: 'sess-cache-test',
      filename: 'repeated.md',
      text: manuscript,
    });
    const detail = await runOrResumeDraftAudit(prepared.audit.id, {
      offlineOnly: true,
      deps: {
        getSession: () => null,
        listLibraryDocs: () => docs,
        getLibraryDocDetail: (id) => {
          detailFetches += 1;
          return details.get(id) ?? null;
        },
        findLibraryDocByDoi: () => null,
        chunkLoader: async (ev) => {
          const d = ev.vaultDocId ? details.get(ev.vaultDocId) : null;
          return d ? { docId: d.id, title: d.title, chunks: d.chunks, tables: [] } : null;
        },
        runtime: new FeatureRuntime({ namespace: 'test-draft-detail-cache', registerGlobally: false }),
        verifyClaimOverride: async () => ({
          granularVerdict: 'supported',
          rationale: 'Matched',
          sourcePassage: 'Circadian lighting reduced fatigue by 21% across shift nurses.',
          sourcePage: 2,
        }),
      },
    });
    assert.equal(detail.items.length, 5);
    assert.equal(detailFetches, 1, 'Expected getLibraryDocDetail to be called once and cached per run');
  });
});
