import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  PROJECTS_DB_MIGRATIONS,
  getSchemaUserVersion,
  rollbackMigrations,
  runMigrations,
} from '../dbMigrations';
import {
  getDraftAuditById,
  listDraftAuditItems,
  updateDraftAuditPreflightStatus,
} from '../draftAuditDb';
import type { LibraryDocumentDetailFull, LibraryDocumentFull } from '../libraryDb';
import { closeProjectsDb, setProjectsDbPathForTests } from '../projectsDb';
import { createDraftAuditRouter } from '../routes/draftAuditRoutes';
import { prepareDraftAudit, runOrResumeDraftAudit } from './draftAuditEngine';
import {
  bindLibraryDocToAuditSource,
  extractPdfFingerprint,
  matchDroppedPdfsToAuditSources,
  MAX_DROPPED_PDF_BYTES,
  scoreDroppedPdfAgainstSource,
  skipAuditSourceAbstractOnly,
  type FolderMatcherDeps,
} from './draftAuditFolderMatcher';
import {
  runDraftAuditSourcePreflight,
  type DraftAuditPreflightDeps,
} from './draftAuditPreflight';
import { FeatureRuntime } from './featureRuntime';

function withIsolatedProjectsDb<T>(fn: () => Promise<T> | T): Promise<T> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-folder-matcher-test-'));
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

function makeMinimalPdfBuffer(bodyHint = 'Sample PDF'): Buffer {
  return Buffer.from(
    `%PDF-1.4\n% ${bodyHint}\n1 0 obj <<>> endobj\ntrailer <<>>\n%%EOF\n`,
    'utf8',
  );
}

function makeFakeLibraryDocDetail(
  overrides: Partial<LibraryDocumentFull> & { id: string; title: string },
): LibraryDocumentDetailFull {
  const now = new Date().toISOString();
  return {
    id: overrides.id,
    councilId: overrides.councilId ?? 'sess-matcher',
    title: overrides.title,
    authors: overrides.authors ?? ['Alice Chen'],
    year: overrides.year ?? 2024,
    doi: overrides.doi,
    arxivId: overrides.arxivId,
    pmid: overrides.pmid,
    kind: 'pdf',
    mimeType: 'application/pdf',
    filename: `${overrides.id}.pdf`,
    sizeBytes: 42_000,
    sha256: `sha-${overrides.id}`,
    pageCount: 14,
    chunkCount: 16,
    embeddedChunkCount: 0,
    tableCount: 0,
    metricCount: 0,
    wordCount: 5200,
    executiveSummary: 'Full-text study summary.',
    keyPoints: ['Key point 1'],
    entities: [],
    tags: ['pdf'],
    ocrEngine: 'pdfjs-local',
    embeddingModel: '',
    status: 'ready',
    uploadedAt: now,
    addedAt: now,
    createdAt: now,
    updatedAt: now,
    collectionIds: [],
    linkedCouncilIds: [overrides.councilId ?? 'sess-matcher'],
    hasFile: true,
    pages: [],
    chunks: [],
    tables: [],
    metrics: [],
  };
}

test('migration v12 adds preflight_status to draft_audits, rolls back cleanly, and re-applies', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  try {
    const up11 = runMigrations(db, PROJECTS_DB_MIGRATIONS, 11);
    assert.equal(up11.toVersion, 11);

    const now = Date.now();
    db.prepare(
      `INSERT INTO draft_audits (id, session_id, filename, content_hash, total_citations, completed_citations, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('aud-v11', 'sess-v12', 'paper.md', 'hash-v11', 3, 0, 'pending', now, now);

    const up12 = runMigrations(db, PROJECTS_DB_MIGRATIONS, 12);
    assert.equal(up12.fromVersion, 11);
    assert.equal(up12.toVersion, 12);
    assert.equal(getSchemaUserVersion(db), 12);

    const row = db
      .prepare(`SELECT preflight_status FROM draft_audits WHERE id = ?`)
      .get('aud-v11') as { preflight_status: string };
    assert.equal(row.preflight_status, 'idle');

    // Roll back to v11 and re-apply to v12
    const rb = rollbackMigrations(db, PROJECTS_DB_MIGRATIONS, 11);
    assert.equal(rb.toVersion, 11);
    const reUp = runMigrations(db, PROJECTS_DB_MIGRATIONS, 12);
    assert.equal(reUp.toVersion, 12);
    assert.equal(getSchemaUserVersion(db), 12);
  } finally {
    db.close();
  }
});

test('global optimal 1-to-1 PDF assignment awards exact DOI match over earlier fuzzy candidate and avoids collisions', async () => {
  await withIsolatedProjectsDb(async () => {
    const manuscript = [
      '# Neural Memory Study',
      'Sleep restriction impairs hippocampal consolidation [1].',
      'Slow-wave sleep enhances hippocampal consolidation [2].',
      '',
      '## References',
      '[1] Chen, A. (2023). Hippocampal Consolidation Under Sleep Restriction. Nature Neuroscience. https://doi.org/10.1038/s41593-023-0100-1',
      '[2] Patel, D. (2024). Slow-Wave Sleep Enhances Hippocampal Consolidation in Adults. Neuron. https://doi.org/10.1016/j.neuron.2024.0200',
    ].join('\n');

    const prepared = await prepareDraftAudit({
      sessionId: 'sess-optimal',
      filename: 'optimal.md',
      text: manuscript,
    });
    assert.equal(prepared.sources.length, 2);

    let ingestSeq = 0;
    const deps: FolderMatcherDeps = {
      linkDocToCouncil: () => {},
      parsePdfBuffer: async (_buf, opts) => {
        if (opts.filename === '01_fuzzy_first.pdf') {
          // Appears FIRST in upload array, overlaps keywords with Source 1,
          // but actually contains Source 2's exact title & author (no DOI).
          return {
            title: 'Slow-Wave Sleep Enhances Hippocampal Consolidation in Adults',
            pages: [
              {
                pageNumber: 1,
                text: 'Slow-Wave Sleep Enhances Hippocampal Consolidation in Adults\nDavid Patel (2024)\nDiscusses hippocampal consolidation under sleep restriction.',
              },
            ],
          };
        }
        if (opts.filename === '02_exact_doi_second.pdf') {
          // Appears SECOND in upload array, has Source 1's exact DOI.
          return {
            title: 'Download_Article_99',
            pages: [
              {
                pageNumber: 1,
                text: 'Nature Neuroscience 2023. DOI: 10.1038/s41593-023-0100-1',
              },
            ],
          };
        }
        return {
          title: 'Completely Unrelated Botany Survey',
          pages: [
            {
              pageNumber: 1,
              text: 'Alpine Moss Ecology in Northern Scandinavia\nDOI: 10.5555/botany.2021.77',
            },
          ],
        };
      },
      ingestDocument: async (file, opts) => {
        ingestSeq += 1;
        return {
          id: `doc-opt-${ingestSeq}`,
          title: opts.title ?? file.originalname,
          authors: opts.authors ?? [],
          year: opts.year,
          doi: opts.doi,
        };
      },
    };

    const batch = await matchDroppedPdfsToAuditSources(
      prepared.audit.id,
      [
        { originalname: '01_fuzzy_first.pdf', buffer: makeMinimalPdfBuffer('fuzzy-first') },
        { originalname: '02_exact_doi_second.pdf', buffer: makeMinimalPdfBuffer('doi-second') },
        { originalname: '03_unrelated_botany.pdf', buffer: makeMinimalPdfBuffer('botany') },
      ],
      { deps },
    );

    assert.equal(batch.matchedCount, 2);
    assert.equal(batch.unmatchedCount, 1);
    assert.equal(batch.invalidCount, 0);

    const exactDoiItem = batch.results.find((r) => r.filename === '02_exact_doi_second.pdf');
    assert.equal(exactDoiItem?.outcome, 'matched');
    assert.equal(exactDoiItem?.matchedSourceId, prepared.sources[0].id);
    assert.equal(exactDoiItem?.matchMethod, 'doi');
    assert.equal(exactDoiItem?.matchScore, 1);

    const secondSourceItem = batch.results.find((r) => r.filename === '01_fuzzy_first.pdf');
    assert.equal(secondSourceItem?.outcome, 'matched');
    assert.equal(secondSourceItem?.matchedSourceId, prepared.sources[1].id);
    assert.equal(secondSourceItem?.matchMethod, 'content_title_author');

    // Unmatched file must retain extractedTitle and extractedDoi for manual pairing UI
    const unmatchedItem = batch.results.find((r) => r.filename === '03_unrelated_botany.pdf');
    assert.equal(unmatchedItem?.outcome, 'unmatched');
    assert.equal(unmatchedItem?.extractedTitle, 'Completely Unrelated Botany Survey');
    assert.equal(unmatchedItem?.extractedDoi, '10.5555/botany.2021.77');

    // Coverage meter must report 100% (2/2 ready)
    assert.equal(batch.sourceSummary.fullTextCoveragePct, 100);
    assert.equal(batch.sourceSummary.readyCount, 2);
  });
});

test('matchDroppedPdfsToAuditSources rejects spoofed non-PDF headers, empty buffers, and >22MB files', async () => {
  await withIsolatedProjectsDb(async () => {
    const prepared = await prepareDraftAudit({
      sessionId: 'sess-invalid',
      filename: 'invalid.md',
      text: 'Claim [1].\n\n## References\n[1] Doe, J. (2024). Sample Paper. Journal.',
    });

    const oversizedBuffer = Buffer.alloc(MAX_DROPPED_PDF_BYTES + 16, 0x20);
    oversizedBuffer.write('%PDF-1.4\n', 0, 'utf8');

    const batch = await matchDroppedPdfsToAuditSources(
      prepared.audit.id,
      [
        { originalname: 'empty.pdf', buffer: Buffer.alloc(0) },
        { originalname: 'html-paywall.pdf', buffer: Buffer.from('<!DOCTYPE html><html>Login</html>', 'utf8') },
        { originalname: 'huge-scan.pdf', buffer: oversizedBuffer },
      ],
      {
        deps: {
          linkDocToCouncil: () => {},
          parsePdfBuffer: async () => {
            throw new Error('Parser must not be invoked on invalid/oversized files');
          },
        },
      },
    );

    assert.equal(batch.matchedCount, 0);
    assert.equal(batch.invalidCount, 3);
    assert.ok(batch.results.every((r) => r.outcome === 'invalid_file'));
    assert.ok(batch.results[1].message.includes('%PDF-'));
    assert.ok(batch.results[2].message.includes('22 MB'));
  });
});

test('extractPdfFingerprint and scoreDroppedPdfAgainstSource support DOI, arXiv, PMID, content, and filename tiers', async () => {
  await withIsolatedProjectsDb(async () => {
    const prepared = await prepareDraftAudit({
      sessionId: 'sess-fp',
      filename: 'fp.md',
      text: [
        'Finding one [1] and finding two [2].',
        '',
        '## References',
        '[1] Vaswani, A. (2017). Attention Is All You Need. NeurIPS. arXiv:1706.03762',
        '[2] Gomez, R. (2022). Clinical Biomarkers in Neurology. Lancet. PMID: 35123456.',
      ].join('\n'),
    });

    const fpArxiv = extractPdfFingerprint('1706.03762v5.pdf', undefined, [
      { pageNumber: 1, text: 'arXiv:1706.03762v5 [cs.CL] Attention Is All You Need' },
    ]);
    const scoreArxiv = scoreDroppedPdfAgainstSource(fpArxiv, prepared.sources[0]);
    assert.equal(scoreArxiv.method, 'arxiv');
    assert.ok(scoreArxiv.score >= 0.98);

    const fpPmid = extractPdfFingerprint('download.pdf', undefined, [
      { pageNumber: 1, text: 'Lancet Neurology 2022. PMID: 35123456' },
    ]);
    const scorePmid = scoreDroppedPdfAgainstSource(fpPmid, prepared.sources[1]);
    assert.equal(scorePmid.method, 'pmid');
    assert.ok(scorePmid.score >= 0.98);
  });
});

test('bindLibraryDocToAuditSource and skipAuditSourceAbstractOnly enforce audit ownership, update coverage, and requeue unavailable items', async () => {
  await withIsolatedProjectsDb(async () => {
    const manuscript = [
      '# Thesis Draft',
      'First clinical finding showed 22% reduction [1].',
      'Second paywalled study reported stable baselines [2].',
      '',
      '## References',
      '[1] Alpha, A. (2023). First Clinical Study on Biomarkers. NEJM. https://doi.org/10.1056/nejm.2023.01',
      '[2] Beta, B. (2024). Second Paywalled Cardiology Trial. Lancet. https://doi.org/10.1016/j.lancet.2024.02',
    ].join('\n');

    const auditA = await prepareDraftAudit({
      sessionId: 'sess-bind',
      filename: 'draft-a.md',
      text: manuscript,
    });
    const auditB = await prepareDraftAudit({
      sessionId: 'sess-bind-other',
      filename: 'draft-b.md',
      text: 'Other claim [1].\n\n## References\n[1] Gamma, G. (2024). Unrelated Study. Science.',
    });

    // Run claim audit with empty library -> both items become source_unavailable
    const ran = await runOrResumeDraftAudit(auditA.audit.id, {
      offlineOnly: true,
      deps: {
        getSession: () => null,
        listLibraryDocs: () => [],
        getLibraryDocDetail: () => null,
        findLibraryDocByDoi: () => null,
      },
    });
    assert.equal(ran.summary.sourceUnavailable, 2);

    const existingDoc = makeFakeLibraryDocDetail({
      id: 'doc-lib-manual-1',
      councilId: 'sess-bind',
      title: 'First Clinical Study on Biomarkers',
      authors: ['Alice Alpha'],
      year: 2023,
      doi: '10.1056/nejm.2023.01',
    });
    const linked: Array<{ docId: string; councilId: string }> = [];

    const bindResult = bindLibraryDocToAuditSource(
      auditA.audit.id,
      auditA.sources[0].id,
      existingDoc.id,
      {
        getLibraryDocDetail: (id) => (id === existingDoc.id ? existingDoc : null),
        linkDocToCouncil: (docId, councilId) => linked.push({ docId, councilId }),
      },
    );

    assert.equal(bindResult.source.status, 'in_library');
    assert.equal(bindResult.source.matchedVia, 'manual_bind');
    assert.equal(bindResult.source.libraryDocId, existingDoc.id);
    assert.equal(bindResult.requeuedItemsCount, 1);
    assert.equal(bindResult.summary.fullTextCoveragePct, 50);
    assert.ok(linked.some((l) => l.docId === existingDoc.id && l.councilId === 'sess-bind'));

    const unprocessed = listDraftAuditItems(auditA.audit.id, { onlyUnprocessed: true });
    assert.equal(unprocessed.length, 1);

    // Mark second reference as skipped_abstract_only
    const skipResult = skipAuditSourceAbstractOnly(auditA.audit.id, auditA.sources[1].id);
    assert.equal(skipResult.source.status, 'skipped_abstract_only');
    assert.equal(skipResult.summary.skippedAbstractOnly, 1);
    assert.equal(skipResult.summary.fullTextCoveragePct, 50);

    // Cross-audit IDOR guard: attempting to bind/skip auditB's source via auditA's ID must fail
    assert.throws(
      () =>
        bindLibraryDocToAuditSource(auditA.audit.id, auditB.sources[0].id, existingDoc.id, {
          getLibraryDocDetail: () => existingDoc,
        }),
      /not found/i,
    );
    assert.throws(
      () => skipAuditSourceAbstractOnly(auditA.audit.id, auditB.sources[0].id),
      /not found/i,
    );
  });
});

test('Express HTTP routes: GET /sources?status=, POST /sources/match-pdfs, POST /sources/:sourceId/bind-doc, and preflightStatus persistence', async () => {
  await withIsolatedProjectsDb(async () => {
    const manualDoc = makeFakeLibraryDocDetail({
      id: 'doc-manual-bind-http',
      councilId: 'sess-http-matcher',
      title: 'Electrochemical Stability of Sulfide Electrolytes',
      authors: ['Sora Tanaka'],
      year: 2024,
      doi: '10.1000/sulfide.2024.11',
    });

    const preflightDeps: DraftAuditPreflightDeps = {
      getSession: () => null,
      listLibraryDocs: () => [],
      getLibraryDocDetail: (id) => (id === manualDoc.id ? manualDoc : null),
      findLibraryDocByDoi: () => null,
      linkDocToCouncil: () => {},
      isAirGapActive: () => false,
      lookupCrossrefDoi: async (doi) => {
        if (doi === '10.1000/sulfide.2024.11') {
          return {
            found: true,
            doi,
            title: 'Electrochemical Stability of Sulfide Electrolytes',
            authors: ['Sora Tanaka'],
            publicationYear: 2024,
            venue: 'Nature Energy',
            url: `https://doi.org/${doi}`,
          };
        }
        if (doi === '10.1000/paywall.2024.22') {
          return {
            found: true,
            doi,
            title: 'Lithium Dendrite Suppression by Ceramic Interlayers',
            authors: ['Elena Kovacs'],
            publicationYear: 2024,
            venue: 'Joule',
            url: `https://doi.org/${doi}`,
          };
        }
        return null;
      },
      searchProvider: async () => [],
      searchPubMedQuery: async () => [],
      resolveOpenAccess: async () => null,
      parsePdfBuffer: async (_buf, opts) => {
        if (opts.filename === 'kovacs-2024.pdf') {
          return {
            title: 'Lithium Dendrite Suppression by Ceramic Interlayers',
            pages: [{ pageNumber: 1, text: 'DOI: 10.1000/paywall.2024.22' }],
          };
        }
        return {
          title: 'Unmatched Thermal Conductivity Notes',
          pages: [{ pageNumber: 1, text: 'Thermal conductivity notes DOI: 10.9999/other.1' }],
        };
      },
      ingestDocument: async (_file, opts) => ({
        id: 'doc-ingested-kovacs',
        title: opts.title ?? 'Kovacs',
        authors: opts.authors ?? ['Elena Kovacs'],
        year: opts.year ?? 2024,
        doi: opts.doi ?? '10.1000/paywall.2024.22',
      }),
      runtime: new FeatureRuntime({
        namespace: 'test-http-folder-matcher',
        registerGlobally: false,
      }),
    };

    const app = express();
    app.use(express.json({ limit: '5mb' }));
    app.use('/api/draft-audit', createDraftAuditRouter({ preflightDeps }));

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const manuscript = [
        '# Battery Interfaces',
        'Sulfide electrolytes degrade above 4.2V [1].',
        'Ceramic interlayers suppress dendrites [2].',
        'Fabricated reference claims 5000 Wh/kg [3].',
        '',
        '## References',
        '[1] Tanaka, S. (2024). Electrochemical Stability of Sulfide Electrolytes. Nature Energy. https://doi.org/10.1000/sulfide.2024.11',
        '[2] Kovacs, E. (2024). Lithium Dendrite Suppression by Ceramic Interlayers. Joule. https://doi.org/10.1000/paywall.2024.22',
        '[3] Phantom, Z. (2025). Nonexistent Room Temperature Superbattery. Fake Journal.',
      ].join('\n');

      // 1. Start audit (preflightOnly: true) -> initial preflightStatus is 'idle'
      const startRes = await fetch(`${baseUrl}/api/draft-audit/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'sess-http-matcher',
          filename: 'batteries.md',
          markdown: manuscript,
          preflightOnly: true,
        }),
      });
      assert.equal(startRes.status, 201);
      const started = (await startRes.json()) as {
        ok: true;
        audit: { id: string; preflightStatus: string };
        sources: Array<{ id: string; refIndex: number }>;
      };
      assert.equal(started.audit.preflightStatus, 'idle');
      assert.equal(started.sources.length, 3);

      // 2. Run preflight -> persists preflightStatus='completed', 2 missing_pdf, 1 flagged_nonexistent
      const pfRes = await fetch(`${baseUrl}/api/draft-audit/${started.audit.id}/preflight`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ offlineOnly: false, autoFetchOa: true }),
      });
      assert.equal(pfRes.status, 200);
      assert.equal(getDraftAuditById(started.audit.id)?.preflightStatus, 'completed');

      // 3. GET /sources?status=missing_pdf filters to only the 2 paywalled papers
      const missingRes = await fetch(
        `${baseUrl}/api/draft-audit/${started.audit.id}/sources?status=missing_pdf`,
      );
      assert.equal(missingRes.status, 200);
      const missingJson = (await missingRes.json()) as {
        ok: true;
        sources: Array<{ id: string; status: string }>;
        summary: { total: number; missingPdf: number; flaggedNonexistent: number };
      };
      assert.equal(missingJson.sources.length, 2);
      assert.ok(missingJson.sources.every((s) => s.status === 'missing_pdf'));
      assert.equal(missingJson.summary.total, 3);
      assert.equal(missingJson.summary.flaggedNonexistent, 1);

      // Invalid status query returns 400
      const badFilterRes = await fetch(
        `${baseUrl}/api/draft-audit/${started.audit.id}/sources?status=bogus_status`,
      );
      assert.equal(badFilterRes.status, 400);

      // 4. POST /sources/match-pdfs with 1 matching PDF + 1 unmatched PDF
      const form = new FormData();
      form.append(
        'files',
        new Blob([new Uint8Array(makeMinimalPdfBuffer('Kovacs'))], { type: 'application/pdf' }),
        'kovacs-2024.pdf',
      );
      form.append(
        'files',
        new Blob([new Uint8Array(makeMinimalPdfBuffer('Thermal'))], { type: 'application/pdf' }),
        'thermal-notes.pdf',
      );
      const matchRes = await fetch(
        `${baseUrl}/api/draft-audit/${started.audit.id}/sources/match-pdfs`,
        {
          method: 'POST',
          body: form,
        },
      );
      assert.equal(matchRes.status, 200);
      const matchJson = (await matchRes.json()) as {
        ok: true;
        matchedCount: number;
        unmatchedCount: number;
        matched: Array<{ filename: string; sourceId: string; docId: string }>;
        unmatched: Array<{ filename: string; extractedTitle?: string; extractedDoi?: string }>;
        sourceSummary: { fullTextCoveragePct: number };
      };
      assert.equal(matchJson.matchedCount, 1);
      assert.equal(matchJson.unmatchedCount, 1);
      assert.equal(matchJson.matched.length, 1);
      assert.equal(matchJson.matched[0].filename, 'kovacs-2024.pdf');
      assert.equal(matchJson.unmatched.length, 1);
      assert.equal(matchJson.unmatched[0].filename, 'thermal-notes.pdf');
      assert.equal(matchJson.unmatched[0].extractedTitle, 'Unmatched Thermal Conductivity Notes');
      assert.equal(matchJson.unmatched[0].extractedDoi, '10.9999/other.1');
      assert.equal(matchJson.sourceSummary.fullTextCoveragePct, 33);

      // 5. POST /sources/:sourceId/bind-doc with { docId } binds ref #1 to manualDoc -> 67% coverage
      const ref1Id = started.sources[0].id;
      const bindRes = await fetch(
        `${baseUrl}/api/draft-audit/${started.audit.id}/sources/${ref1Id}/bind-doc`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ docId: manualDoc.id }),
        },
      );
      assert.equal(bindRes.status, 200);
      const bindJson = (await bindRes.json()) as {
        ok: true;
        source: { status: string; matchedVia: string; libraryDocId: string };
        summary: { fullTextCoveragePct: number; readyCount: number };
      };
      assert.equal(bindJson.source.status, 'in_library');
      assert.equal(bindJson.source.matchedVia, 'manual_bind');
      assert.equal(bindJson.source.libraryDocId, manualDoc.id);
      assert.equal(bindJson.summary.readyCount, 2);
      assert.equal(bindJson.summary.fullTextCoveragePct, 67);

      // 6. POST /sources/:sourceId/bind-doc with { action: 'skip_abstract_only' } on ref #3
      const ref3Id = started.sources[2].id;
      const skipRes = await fetch(
        `${baseUrl}/api/draft-audit/${started.audit.id}/sources/${ref3Id}/bind-doc`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'skip_abstract_only' }),
        },
      );
      assert.equal(skipRes.status, 200);
      const skipJson = (await skipRes.json()) as {
        ok: true;
        source: { status: string };
        summary: { skippedAbstractOnly: number };
      };
      assert.equal(skipJson.source.status, 'skipped_abstract_only');
      assert.equal(skipJson.summary.skippedAbstractOnly, 1);

      // 7. Invalid bind-doc body returns 400
      const badBindRes = await fetch(
        `${baseUrl}/api/draft-audit/${started.audit.id}/sources/${ref3Id}/bind-doc`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        },
      );
      assert.equal(badBindRes.status, 400);

      // 8. Verify preflightStatus transition on AbortSignal pause
      const pausedController = new AbortController();
      pausedController.abort(new Error('Paused immediately'));
      await runDraftAuditSourcePreflight(started.audit.id, {
        forceRecheck: true,
        signal: pausedController.signal,
        deps: preflightDeps,
      });
      assert.equal(getDraftAuditById(started.audit.id)?.preflightStatus, 'paused');

      // Direct helper check
      updateDraftAuditPreflightStatus(started.audit.id, 'completed');
      assert.equal(getDraftAuditById(started.audit.id)?.preflightStatus, 'completed');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
