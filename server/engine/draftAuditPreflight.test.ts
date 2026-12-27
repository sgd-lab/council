import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { DraftAuditPreflightStreamEvent } from '../../src/council/draftAuditTypes';
import {
  PROJECTS_DB_MIGRATIONS,
  getSchemaUserVersion,
  rollbackMigrations,
  runMigrations,
} from '../dbMigrations';
import {
  deleteDraftAudit,
  getDraftAuditDetail,
  listDraftAuditItems,
  listDraftAuditSources,
} from '../draftAuditDb';
import type { LibraryDocumentFull } from '../libraryDb';
import { closeProjectsDb, setProjectsDbPathForTests } from '../projectsDb';
import { createDraftAuditRouter } from '../routes/draftAuditRoutes';
import {
  extractInlineIdentifiersNotInBibliography,
  parseBibliographyEntries,
  prepareDraftAudit,
  runOrResumeDraftAudit,
} from './draftAuditEngine';
import {
  matchAndIngestDroppedPdfs,
  recheckSingleDraftAuditSource,
  runDraftAuditSourcePreflight,
  type DraftAuditPreflightDeps,
} from './draftAuditPreflight';
import { FeatureRuntime } from './featureRuntime';

function withIsolatedProjectsDb<T>(fn: () => Promise<T> | T): Promise<T> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-preflight-test-'));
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

function makeFakeLibraryDoc(
  overrides: Partial<LibraryDocumentFull> & { id: string; title: string },
): LibraryDocumentFull {
  const now = new Date().toISOString();
  return {
    id: overrides.id,
    councilId: 'sess-preflight',
    title: overrides.title,
    authors: overrides.authors ?? ['Alice Chen'],
    year: overrides.year ?? 2023,
    doi: overrides.doi,
    arxivId: overrides.arxivId,
    pmid: overrides.pmid,
    kind: 'pdf',
    mimeType: 'application/pdf',
    filename: `${overrides.id}.pdf`,
    sizeBytes: 32_000,
    sha256: `sha-${overrides.id}`,
    pageCount: 10,
    chunkCount: overrides.chunkCount ?? 12,
    embeddedChunkCount: 0,
    tableCount: 0,
    metricCount: 0,
    wordCount: overrides.wordCount ?? 4500,
    executiveSummary: overrides.executiveSummary ?? '',
    keyPoints: [],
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
    linkedCouncilIds: ['sess-preflight'],
    hasFile: true,
  };
}

function makeMinimalPdfBuffer(bodyHint = 'Dummy PDF'): Buffer {
  return Buffer.from(`%PDF-1.4\n% ${bodyHint}\n1 0 obj <<>> endobj\ntrailer <<>>\n%%EOF\n`, 'utf8');
}

test('migration v11 draft_audit_sources round-trips cleanly and cascades on draft_audits delete', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  try {
    const up10 = runMigrations(db, PROJECTS_DB_MIGRATIONS, 10);
    assert.equal(up10.toVersion, 10);

    const now = Date.now();
    db.prepare(
      `INSERT INTO draft_audits (id, session_id, filename, content_hash, total_citations, completed_citations, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('aud-v10', 'sess-1', 'thesis.pdf', 'hash-1', 2, 0, 'pending', now, now);

    const up11 = runMigrations(db, PROJECTS_DB_MIGRATIONS, 11);
    assert.equal(up11.fromVersion, 10);
    assert.equal(up11.toVersion, 11);
    assert.equal(getSchemaUserVersion(db), 11);

    db.prepare(
      `INSERT INTO draft_audit_sources (
         id, audit_id, ref_index, ref_key, raw_reference,
         status, existence_verdict, existence_reason, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'src-1',
      'aud-v10',
      1,
      'num:1',
      '[1] Chen, A. (2023). Test.',
      'pending',
      'pending',
      '',
      new Date().toISOString(),
    );

    // Cascade delete check
    db.prepare(`DELETE FROM draft_audits WHERE id = ?`).run('aud-v10');
    const remaining = db
      .prepare(`SELECT COUNT(*) AS cnt FROM draft_audit_sources WHERE audit_id = ?`)
      .get('aud-v10') as { cnt: number };
    assert.equal(remaining.cnt, 0, 'Deleting draft_audits must cascade delete draft_audit_sources');

    // Rollback to v10 and re-apply to v11
    const rb = rollbackMigrations(db, PROJECTS_DB_MIGRATIONS, 10);
    assert.equal(rb.toVersion, 10);
    const reUp = runMigrations(db, PROJECTS_DB_MIGRATIONS, 11);
    assert.equal(reUp.toVersion, 11);
  } finally {
    db.close();
  }
});

test('hardened parseBibliographyEntries handles APA/IEEE/Vancouver/Chicago, PDF wraps, arXiv/DOI/PMID, inline IDs, and 500 cap', () => {
  const refsText = [
    'Chen, A. M., & Patel, D. (2023). Sleep restriction impairs pre-',
    '   frontal working memory across healthy adults. Nature Medicine,',
    '   29(4), 101–110. https://doi.org/10.1038/s41591-023-0001-x',
    'Page 12',
    '[2] A. Vaswani, N. Shazeer, and N. Parmar, "Attention is all you need," Advances in Neural Information Processing Systems, 2017. arXiv:1706.03762',
    '3. Gomez RL, Kim S. Neural biomarkers in clinical trials. Lancet Neurol. 2022;21(3):220-231. PMID: 35123456.',
    'Miller, Hannah. 2024. "Cortical Plasticity in Aging." Journal of Neuroscience 44 (2): 88-102. https://arxiv.org/abs/2401.12345',
  ].join('\n');

  const entries = parseBibliographyEntries(refsText);
  assert.equal(entries.length, 4);

  // Entry 1: APA hanging indent + de-hyphenated "pre-frontal" -> "prefrontal"
  assert.equal(entries[0].firstAuthorSurname, 'chen');
  assert.equal(entries[0].year, 2023);
  assert.ok(entries[0].title.includes('prefrontal working memory'));
  assert.equal(entries[0].doi, '10.1038/s41591-023-0001-x');
  assert.ok((entries[0].authors?.length ?? 0) >= 2);

  // Entry 2: IEEE quoted title + arXiv ID
  assert.equal(entries[1].refNumber, 2);
  assert.equal(entries[1].title, 'Attention is all you need');
  assert.equal(entries[1].arxivId, '1706.03762');
  assert.equal(entries[1].year, 2017);

  // Entry 3: Vancouver + PMID
  assert.equal(entries[2].refNumber, 3);
  assert.equal(entries[2].pmid, '35123456');
  assert.equal(entries[2].year, 2022);

  // Entry 4: Chicago + arXiv URL
  assert.equal(entries[3].firstAuthorSurname, 'miller');
  assert.equal(entries[3].title, 'Cortical Plasticity in Aging');
  assert.equal(entries[3].arxivId, '2401.12345');

  // Unreferenced inline identifiers in body
  const body =
    'See also 10.1126/science.abc1234, arXiv:2310.09876, and PMID: 38999111 (plus duplicate 10.1038/s41591-023-0001-x).';
  const extras = extractInlineIdentifiersNotInBibliography(body, entries);
  assert.equal(extras.length, 3);
  assert.ok(extras.some((e) => e.doi === '10.1126/science.abc1234'));
  assert.ok(extras.some((e) => e.arxivId === '2310.09876'));
  assert.ok(extras.some((e) => e.pmid === '38999111'));

  // 500-entry hard cap
  const hugeLines: string[] = [];
  for (let i = 1; i <= 540; i += 1) {
    hugeLines.push(`[${i}] Author${i}, A. (2023). Synthetic Reference Entry Number ${i}. Journal.`);
  }
  const capped = parseBibliographyEntries(hugeLines.join('\n'));
  assert.equal(capped.length, 500);
});

test('runDraftAuditSourcePreflight separates library, OA auto-fetched, paywalled missing PDFs, DOI mismatches, and nonexistent papers', async () => {
  await withIsolatedProjectsDb(async () => {
    const libraryDoc = makeFakeLibraryDoc({
      id: 'doc-in-lib-1',
      title: 'Sleep Restriction Impairs Prefrontal Working Memory',
      authors: ['Alice Chen', 'David Patel'],
      year: 2023,
      doi: '10.1038/s41591-023-0001-x',
    });

    const manuscript = [
      '# Systematic Review Draft',
      'Sleep restriction impairs prefrontal accuracy by 18.4% [1].',
      'Transformer self-attention improves translation quality [2] and [2].',
      'Paywalled clinical outcomes showed 12% improvement [3].',
      'Mismatched DOI paper claimed quantum superconductivity [4].',
      'Fabricated unicorn trial reported 99% cure rate [5].',
      '',
      '## References',
      '[1] Chen, A., & Patel, D. (2023). Sleep Restriction Impairs Prefrontal Working Memory. Nature Medicine. https://doi.org/10.1038/s41591-023-0001-x',
      '[2] Vaswani, A., Shazeer, N., & Parmar, N. (2017). Attention Is All You Need. NeurIPS. arXiv:1706.03762',
      '[3] Gomez, R. (2024). Paywalled Clinical Biomarkers in Cardiology. Lancet. https://doi.org/10.1016/j.lancet.2024.0001',
      '[4] FakeAuthor, Z. (2024). Room-Temperature Quantum Superconductivity in Plastic. Nature. https://doi.org/10.1000/wrong.doi.999',
      '[5] Phantom, Q. (2025). Completely Fabricated Nonexistent Unicorn Study. Imaginary Journal.',
    ].join('\n');

    const prepared = await prepareDraftAudit({
      sessionId: 'sess-preflight',
      filename: 'thesis-chapter.md',
      text: manuscript,
    });
    assert.equal(prepared.sources.length, 5);
    assert.equal(prepared.sources[1].citationCountInDraft, 1);

    const linkedCalls: Array<{ docId: string; councilId: string }> = [];
    const ingestedDocs: Array<{ title?: string; doi?: string; arxivId?: string }> = [];
    let crossrefLookups = 0;

    const runtime = new FeatureRuntime({
      namespace: 'test-preflight-classify',
      registerGlobally: false,
    });

    const deps: DraftAuditPreflightDeps = {
      getSession: () => null,
      listLibraryDocs: () => [libraryDoc],
      findLibraryDocByDoi: (doi) =>
        doi.toLowerCase() === libraryDoc.doi?.toLowerCase() ? libraryDoc : null,
      linkDocToCouncil: (docId, councilId) => {
        linkedCalls.push({ docId, councilId });
      },
      isAirGapActive: () => false,
      lookupCrossrefDoi: async (doi) => {
        crossrefLookups += 1;
        if (doi === '10.1016/j.lancet.2024.0001') {
          return {
            found: true,
            doi,
            title: 'Paywalled Clinical Biomarkers in Cardiology',
            authors: ['Rosa Gomez'],
            publicationYear: 2024,
            venue: 'The Lancet',
            url: `https://doi.org/${doi}`,
          };
        }
        if (doi === '10.1000/wrong.doi.999') {
          // Resolves to a completely unrelated paper -> must flag doi_mismatch!
          return {
            found: true,
            doi,
            title: 'Taxonomy of Deep-Sea Hydrothermal Vent Crustaceans',
            authors: ['Marine Biologist'],
            publicationYear: 2019,
            venue: 'Oceanography Letters',
            url: `https://doi.org/${doi}`,
          };
        }
        return null;
      },
      searchProvider: async (provider, query) => {
        if (provider === 'arxiv' && query.includes('1706.03762')) {
          return [
            {
              provider: 'arxiv',
              title: 'Attention Is All You Need',
              authors: ['Ashish Vaswani', 'Noam Shazeer'],
              publicationYear: 2017,
              venue: 'NeurIPS',
              abstract: 'The dominant sequence transduction models are based on complex recurrent or convolutional neural networks.',
              arxivId: '1706.03762',
              url: 'https://arxiv.org/abs/1706.03762',
            },
          ];
        }
        return [];
      },
      searchPubMedQuery: async () => [],
      resolveOpenAccess: async (params) => {
        if (params.arxivId === '1706.03762') {
          return {
            source: 'arxiv',
            pdfUrl: 'https://arxiv.org/pdf/1706.03762.pdf',
            landingUrl: 'https://arxiv.org/abs/1706.03762',
          };
        }
        // Paywalled paper returns no OA PDF
        return null;
      },
      fetchRemoteBuffer: async (url) => {
        if (url.includes('1706.03762')) {
          return {
            buffer: makeMinimalPdfBuffer('Attention Is All You Need'),
            contentType: 'application/pdf',
            finalUrl: url,
          };
        }
        return null;
      },
      ingestDocument: async (_file, opts) => {
        ingestedDocs.push({ title: opts.title, doi: opts.doi, arxivId: opts.arxivId });
        return {
          id: `doc-oa-${ingestedDocs.length}`,
          title: opts.title ?? 'OA Paper',
          authors: opts.authors ?? [],
          year: opts.year,
          doi: opts.doi,
        };
      },
      runtime,
    };

    const events: DraftAuditPreflightStreamEvent[] = [];
    const result = await runDraftAuditSourcePreflight(prepared.audit.id, {
      offlineOnly: false,
      autoFetchOa: true,
      onEvent: (ev) => events.push(ev),
      deps,
    });

    assert.equal(result.summary.total, 5);
    assert.equal(result.summary.inLibrary, 1);
    assert.equal(result.summary.oaFetched, 1);
    assert.equal(result.summary.readyCount, 2);
    assert.equal(result.summary.missingPdf, 1);
    assert.equal(result.summary.flaggedNonexistent, 2);
    assert.equal(result.summary.doiMismatch, 1);
    assert.equal(result.summary.notFound, 1);

    // Check individual statuses
    const byRef = new Map(result.sources.map((s) => [s.refIndex, s]));
    assert.equal(byRef.get(1)?.status, 'in_library');
    assert.equal(byRef.get(1)?.libraryDocId, 'doc-in-lib-1');
    assert.ok(linkedCalls.some((c) => c.docId === 'doc-in-lib-1' && c.councilId === 'sess-preflight'));

    assert.equal(byRef.get(2)?.status, 'oa_fetched');
    assert.equal(byRef.get(2)?.matchedVia, 'oa_pdf');
    assert.equal(byRef.get(2)?.oaSource, 'arxiv');
    assert.equal(ingestedDocs.length, 1);

    assert.equal(byRef.get(3)?.status, 'missing_pdf');
    assert.equal(byRef.get(3)?.existenceVerdict, 'verified_real');
    assert.equal(byRef.get(3)?.canonicalVenue, 'The Lancet');

    assert.equal(byRef.get(4)?.status, 'flagged_nonexistent');
    assert.equal(byRef.get(4)?.existenceVerdict, 'doi_mismatch');
    assert.ok(byRef.get(4)?.existenceReason.includes('Crustaceans'));

    assert.equal(byRef.get(5)?.status, 'flagged_nonexistent');
    assert.equal(byRef.get(5)?.existenceVerdict, 'not_found');

    assert.ok(events.some((e) => e.type === 'preflight_init'));
    assert.ok(events.some((e) => e.type === 'preflight_complete'));

    // Cache check: forceRecheck with same runtime MUST reuse cached Crossref lookups
    const prevLookups = crossrefLookups;
    await runDraftAuditSourcePreflight(prepared.audit.id, {
      offlineOnly: false,
      autoFetchOa: false,
      forceRecheck: true,
      deps,
    });
    assert.equal(crossrefLookups, prevLookups, 'Expected external existence lookups to hit FeatureRuntime cache');
  });
});

test('air-gap / offlineOnly skips external index lookups while matching local Library', async () => {
  await withIsolatedProjectsDb(async () => {
    const manuscript = [
      'Known finding (Chen, 2023) and unknown finding (Gomez, 2024).',
      '',
      '## References',
      'Chen, A. (2023). Sleep Restriction Study. Nature. https://doi.org/10.1000/chen.2023',
      'Gomez, R. (2024). Paywalled Study. Lancet. https://doi.org/10.1000/gomez.2024',
    ].join('\n');

    const prepared = await prepareDraftAudit({
      sessionId: 'sess-airgap',
      filename: 'airgap-draft.md',
      text: manuscript,
    });

    const localDoc = makeFakeLibraryDoc({
      id: 'doc-airgap-1',
      title: 'Sleep Restriction Study',
      authors: ['Alice Chen'],
      year: 2023,
      doi: '10.1000/chen.2023',
    });

    let externalCalled = false;
    const res = await runDraftAuditSourcePreflight(prepared.audit.id, {
      offlineOnly: false,
      deps: {
        getSession: () => null,
        listLibraryDocs: () => [localDoc],
        findLibraryDocByDoi: (doi) => (doi === localDoc.doi ? localDoc : null),
        linkDocToCouncil: () => {},
        isAirGapActive: () => true, // Air-gap forces offline!
        lookupCrossrefDoi: async () => {
          externalCalled = true;
          return null;
        },
        searchProvider: async () => {
          externalCalled = true;
          return [];
        },
        resolveOpenAccess: async () => {
          externalCalled = true;
          return null;
        },
      },
    });

    assert.equal(externalCalled, false, 'Air-gap mode must never trigger outbound lookups');
    assert.equal(res.summary.inLibrary, 1);
    assert.equal(res.summary.uncheckedOffline, 1);
  });
});

test('matchAndIngestDroppedPdfs matches by DOI, content, filename, rejects spoofed PDFs, and requeues source_unavailable claims', async () => {
  await withIsolatedProjectsDb(async () => {
    const manuscript = [
      '# Draft',
      'Cardiology biomarkers predicted risk accurately [1].',
      'Self-attention replaced recurrence in neural translation [2].',
      'Circadian lighting improved shift worker alertness [3].',
      '',
      '## References',
      '[1] Gomez, R. (2024). Paywalled Clinical Biomarkers in Cardiology. Lancet. https://doi.org/10.1016/j.lancet.2024.0001',
      '[2] Vaswani, A. (2017). Attention Is All You Need. NeurIPS.',
      '[3] Morales, E. (2022). Adaptive Circadian Lighting for Clinical Nurses. Sleep Health.',
    ].join('\n');

    const prepared = await prepareDraftAudit({
      sessionId: 'sess-drop',
      filename: 'drop-test.md',
      text: manuscript,
    });

    // Run claim audit BEFORE dropping PDFs -> all 3 items become source_unavailable
    const initialAudit = await runOrResumeDraftAudit(prepared.audit.id, {
      offlineOnly: true,
      deps: {
        getSession: () => null,
        listLibraryDocs: () => [],
        getLibraryDocDetail: () => null,
        findLibraryDocByDoi: () => null,
      },
    });
    assert.equal(initialAudit.summary.sourceUnavailable, 3);
    assert.equal(initialAudit.audit.status, 'completed');

    let ingestedSeq = 0;
    const dropDeps: DraftAuditPreflightDeps = {
      linkDocToCouncil: () => {},
      parsePdfBuffer: async (_buf, opts) => {
        if (opts.filename === 'random-download-1.pdf') {
          return {
            title: 'Cardiology Paper',
            pages: [{ pageNumber: 1, text: 'Published in The Lancet. DOI: 10.1016/j.lancet.2024.0001' }],
          };
        }
        if (opts.filename === 'paper-two.pdf') {
          return {
            title: 'Attention Is All You Need',
            pages: [{ pageNumber: 1, text: 'Attention Is All You Need\nAshish Vaswani, Noam Shazeer\n2017' }],
          };
        }
        if (opts.filename === 'Morales_2022_Circadian_Lighting.pdf') {
          // Simulate scanned PDF with sparse text -> must match via filename fallback!
          return {
            title: 'Scan001',
            pages: [{ pageNumber: 1, text: '' }],
          };
        }
        return {
          title: 'Unrelated Recipe Book',
          pages: [{ pageNumber: 1, text: 'Sourdough bread baking instructions and flour ratios.' }],
        };
      },
      ingestDocument: async (file, opts) => {
        ingestedSeq += 1;
        return {
          id: `doc-dropped-${ingestedSeq}`,
          title: opts.title ?? file.originalname,
          authors: opts.authors ?? [],
          year: opts.year,
          doi: opts.doi,
        };
      },
    };

    const batch = await matchAndIngestDroppedPdfs(
      prepared.audit.id,
      [
        { originalname: 'random-download-1.pdf', buffer: makeMinimalPdfBuffer('doi-hit') },
        { originalname: 'paper-two.pdf', buffer: makeMinimalPdfBuffer('title-hit') },
        { originalname: 'Morales_2022_Circadian_Lighting.pdf', buffer: makeMinimalPdfBuffer('scan') },
        { originalname: 'spoofed.pdf', buffer: Buffer.from('<html>Not a PDF</html>', 'utf8') },
        { originalname: 'sourdough.pdf', buffer: makeMinimalPdfBuffer('unrelated') },
      ],
      { deps: dropDeps },
    );

    assert.equal(batch.matchedCount, 3);
    assert.equal(batch.invalidCount, 1);
    assert.equal(batch.unmatchedCount, 1);
    assert.equal(batch.requeuedItemsCount, 3, 'All 3 previously unavailable claims must be requeued');
    assert.equal(batch.sourceSummary.matchedFromDrop, 3);
    assert.equal(batch.sourceSummary.missingPdf, 0);

    const doiResult = batch.results.find((r) => r.filename === 'random-download-1.pdf');
    assert.equal(doiResult?.matchMethod, 'doi');
    const titleResult = batch.results.find((r) => r.filename === 'paper-two.pdf');
    assert.equal(titleResult?.matchMethod, 'content_title_author');
    const fnResult = batch.results.find((r) => r.filename === 'Morales_2022_Circadian_Lighting.pdf');
    assert.equal(fnResult?.matchMethod, 'filename_fallback');
    const invalidResult = batch.results.find((r) => r.filename === 'spoofed.pdf');
    assert.equal(invalidResult?.outcome, 'invalid_file');

    // Verify SQLite items really got reset to processed=0 so Resume will re-verify them!
    const unprocessed = listDraftAuditItems(prepared.audit.id, { onlyUnprocessed: true });
    assert.equal(unprocessed.length, 3);
  });
});

test('Express preflight SSE, PDF drop multipart route, single-source recheck, and delete cascade work end-to-end', async () => {
  await withIsolatedProjectsDb(async () => {
    const preflightDeps: DraftAuditPreflightDeps = {
      getSession: () => null,
      listLibraryDocs: () => [],
      findLibraryDocByDoi: () => null,
      linkDocToCouncil: () => {},
      isAirGapActive: () => false,
      lookupCrossrefDoi: async (doi) => ({
        found: true,
        doi,
        title: 'Solid-State Electrolyte Interfaces',
        authors: ['Maria Lopez'],
        publicationYear: 2024,
        venue: 'Joule',
        url: `https://doi.org/${doi}`,
      }),
      searchProvider: async () => [],
      searchPubMedQuery: async () => [],
      resolveOpenAccess: async () => null,
      parsePdfBuffer: async () => ({
        title: 'Solid-State Electrolyte Interfaces',
        pages: [{ pageNumber: 1, text: 'DOI: 10.1000/ssb.2024.77 Solid-State Electrolyte Interfaces' }],
      }),
      ingestDocument: async (_file, opts) => ({
        id: 'doc-http-drop-1',
        title: opts.title ?? 'Solid-State Electrolyte Interfaces',
        authors: opts.authors ?? ['Maria Lopez'],
        year: opts.year ?? 2024,
        doi: opts.doi ?? '10.1000/ssb.2024.77',
      }),
      runtime: new FeatureRuntime({
        namespace: 'test-preflight-http',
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
        '# Batteries',
        'Solid electrolytes reached 12.5 mS/cm (Lopez, 2024).',
        '',
        '## References',
        'Lopez, M. (2024). Solid-State Electrolyte Interfaces. Joule. https://doi.org/10.1000/ssb.2024.77',
      ].join('\n');

      // 1. Start audit -> returns sources + sourceSummary
      const startRes = await fetch(`${baseUrl}/api/draft-audit/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'sess-http-pf',
          filename: 'battery.md',
          markdown: manuscript,
        }),
      });
      assert.equal(startRes.status, 201);
      const started = (await startRes.json()) as {
        ok: true;
        audit: { id: string };
        sources: Array<{ id: string }>;
        sourceSummary: { total: number };
      };
      assert.equal(started.sourceSummary.total, 1);

      // 2. Stream preflight SSE -> paywalled paper lands in missing_pdf
      const sseRes = await fetch(
        `${baseUrl}/api/draft-audit/${started.audit.id}/preflight/stream`,
      );
      assert.equal(sseRes.status, 200);
      const sseText = await sseRes.text();
      assert.ok(sseText.includes('"type":"preflight_init"'));
      assert.ok(sseText.includes('"type":"preflight_source"'));
      assert.ok(sseText.includes('"type":"preflight_complete"'));
      assert.ok(sseText.includes('"status":"missing_pdf"'));

      // 3. Single-source recheck route works cleanly
      const recheckRes = await fetch(
        `${baseUrl}/api/draft-audit/${started.audit.id}/sources/${started.sources[0].id}/recheck`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ offlineOnly: false, autoFetchOa: true }),
        },
      );
      assert.equal(recheckRes.status, 200);

      // 4. Drop PDF via multipart POST /sources/drop -> matches & clears missing_pdf!
      const form = new FormData();
      const pdfBytes = new Uint8Array(makeMinimalPdfBuffer('Lopez 2024'));
      form.append('files', new Blob([pdfBytes], { type: 'application/pdf' }), 'lopez-2024.pdf');
      const dropRes = await fetch(`${baseUrl}/api/draft-audit/${started.audit.id}/sources/drop`, {
        method: 'POST',
        body: form,
      });
      assert.equal(dropRes.status, 200);
      const dropped = (await dropRes.json()) as {
        ok: true;
        matchedCount: number;
        sourceSummary: { missingPdf: number; matchedFromDrop: number };
      };
      assert.equal(dropped.matchedCount, 1);
      assert.equal(dropped.sourceSummary.missingPdf, 0);
      assert.equal(dropped.sourceSummary.matchedFromDrop, 1);

      // 5. Verify detail endpoint includes sources & delete cascades cleanly
      const detail = getDraftAuditDetail(started.audit.id);
      assert.equal(detail?.sources?.length, 1);
      assert.equal(detail?.sources?.[0].status, 'matched_from_drop');

      assert.equal(deleteDraftAudit(started.audit.id), true);
      assert.equal(listDraftAuditSources(started.audit.id).length, 0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

test('recheckSingleDraftAuditSource upgrades a missing source once it appears in Library', async () => {
  await withIsolatedProjectsDb(async () => {
    const prepared = await prepareDraftAudit({
      sessionId: 'sess-recheck',
      filename: 'recheck.md',
      text: 'Claim (Doe, 2023).\n\n## References\nDoe, J. (2023). Deep Climate Modeling. Science. https://doi.org/10.1000/climate.2023',
    });
    const srcId = prepared.sources[0].id;

    // First check offline -> unchecked_offline
    const first = await recheckSingleDraftAuditSource(prepared.audit.id, srcId, {
      offlineOnly: true,
      deps: {
        getSession: () => null,
        listLibraryDocs: () => [],
        findLibraryDocByDoi: () => null,
        linkDocToCouncil: () => {},
        isAirGapActive: () => false,
      },
    });
    assert.equal(first.source.status, 'unchecked_offline');

    // Now simulate paper added to Library -> recheck upgrades to in_library
    const libDoc = makeFakeLibraryDoc({
      id: 'doc-climate-1',
      title: 'Deep Climate Modeling',
      authors: ['Jane Doe'],
      year: 2023,
      doi: '10.1000/climate.2023',
    });
    const second = await recheckSingleDraftAuditSource(prepared.audit.id, srcId, {
      offlineOnly: true,
      deps: {
        getSession: () => null,
        listLibraryDocs: () => [libDoc],
        findLibraryDocByDoi: (doi) => (doi === libDoc.doi ? libDoc : null),
        linkDocToCouncil: () => {},
        isAirGapActive: () => false,
      },
    });
    assert.equal(second.source.status, 'in_library');
    assert.equal(second.source.libraryDocId, 'doc-climate-1');
  });
});
