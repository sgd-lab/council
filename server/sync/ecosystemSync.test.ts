import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import express from 'express';
import {
  closeLibraryDb,
  computeSha256,
  createDocumentAnnotation,
  listDocumentAnnotations,
  listLibraryDocuments,
  setLibraryDbPathForTests,
  setLibraryEncryptionKeyForTests,
  updateLibraryDocumentMetadata,
  upsertLibraryDocument,
} from '../libraryDb';
import {
  CanonicalIdentityRegistry,
  computeCanonicalKey,
  normalizeArxivId,
  normalizeDoi,
  normalizePmid,
} from './canonicalKey';
import {
  InMemoryZoteroApiClient,
  exportCouncilLibraryToZoteroSnapshot,
  runZoteroTwoWaySync,
  syncZoteroLocalSnapshotFile,
  type ZoteroSyncAnnotation,
  type ZoteroSyncItem,
} from './zoteroTwoWaySync';
import {
  parseObsidianLiteratureNote,
  syncObsidianVault,
  syncObsidianVaultAsync,
} from './obsidianVaultBridge';
import {
  parseBibtexFile,
  syncOverleafGitFolder,
  syncOverleafGitFolderAsync,
} from './overleafGitBridge';
import { createSyncRouter } from '../routes/syncRoutes';

let tmpRoot = '';

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'council-sync-test-'));
  setLibraryDbPathForTests(path.join(tmpRoot, 'library.db'));
});

afterEach(() => {
  closeLibraryDb();
  setLibraryDbPathForTests(null);
  if (tmpRoot && fs.existsSync(tmpRoot)) {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

describe('Canonical Identity & Dedup Engine', () => {
  it('enforces deterministic priority doi -> pmid -> arxiv -> zotero -> title|year', () => {
    assert.equal(normalizeDoi('https://doi.org/10.1038/Nature12345.'), '10.1038/nature12345');
    assert.equal(normalizePmid('https://pubmed.ncbi.nlm.nih.gov/38123456/'), '38123456');
    assert.equal(normalizeArxivId('https://arxiv.org/abs/2401.12345v3'), '2401.12345');

    assert.equal(
      computeCanonicalKey({
        doi: 'DOI:10.1000/xyz',
        pmid: '12345678',
        arxivId: '2401.00001v2',
        zoteroKey: 'ABC12345',
        title: 'Example Paper',
        year: 2024,
      }),
      'doi:10.1000/xyz',
    );
    assert.equal(
      computeCanonicalKey({
        pmid: 'PMID:12345678',
        arxivId: '2401.00001v2',
        zoteroKey: 'ABC12345',
        title: 'Example Paper',
        year: 2024,
      }),
      'pmid:12345678',
    );
    assert.equal(
      computeCanonicalKey({
        arxivId: 'arXiv:2401.00001v2',
        zoteroKey: 'ABC12345',
        title: 'Example Paper',
        year: 2024,
      }),
      'arxiv:2401.00001',
    );
    assert.equal(
      computeCanonicalKey({
        zoteroKey: 'zot_key_99',
        title: 'Example Paper',
        year: 2024,
      }),
      'zotero:ZOT_KEY_99',
    );
    assert.equal(
      computeCanonicalKey({
        title: 'Café & Neural-Nets: A Study!',
        year: 2024,
      }),
      'title:cafe neural nets a study|2024',
    );
  });

  it('merges aliases without duplicating keys when higher-priority identifiers arrive later', () => {
    const registry = new CanonicalIdentityRegistry();
    const first = registry.register(
      { zoteroKey: 'ZOTAA11', title: 'Adaptive Transformers', year: 2025 },
      'doc-1',
    );
    assert.equal(first.canonicalKey, 'zotero:ZOTAA11');
    assert.equal(registry.size(), 1);

    const second = registry.register({
      doi: '10.1145/999999',
      zoteroKey: 'ZOTAA11',
      title: 'Adaptive Transformers',
      year: 2025,
    });
    assert.equal(second.canonicalKey, 'doi:10.1145/999999');
    assert.deepEqual(second.mergedFromKeys, ['zotero:ZOTAA11']);
    assert.equal(registry.size(), 1);
    assert.equal(registry.hasDuplicates(), false);
    assert.equal(registry.resolveAlias('zotero:ZOTAA11'), 'doi:10.1145/999999');
    assert.equal(registry.getRecordId('zotero:ZOTAA11'), 'doc-1');
  });
});

describe('2-Way Zotero Sync', () => {
  it('syncs metadata and annotations bidirectionally, detects conflicts, and stays idempotent', async () => {
    const zoteroClient = new InMemoryZoteroApiClient({
      items: [
        {
          key: 'REMOTE01',
          version: 2,
          data: {
            itemType: 'journalArticle',
            title: 'Foundation Models in Clinical Medicine',
            creators: [{ firstName: 'Ada', lastName: 'Lovelace' }],
            date: '2024',
            publicationTitle: 'Nature Medicine',
            DOI: '10.1038/s41591-024-0001',
            abstractNote: 'Initial remote abstract.',
            tags: [{ tag: 'clinical' }, { tag: 'llm' }],
          },
        },
      ],
      annotations: [
        {
          key: 'RANN01',
          version: 2,
          parentItem: 'REMOTE01',
          data: {
            itemType: 'annotation',
            annotationType: 'highlight',
            annotationText: 'Sensitivity improved by 14.2%.',
            annotationComment: 'Key clinical gain',
            annotationColor: '#ffd400',
            annotationPageLabel: '4',
          },
        },
      ],
      libraryVersion: 2,
    });

    const localDoc = upsertLibraryDocument({
      sha256: computeSha256('local-paper-1'),
      filename: 'local-paper.pdf',
      title: 'Sparse Attention Mechanics',
      authors: ['Grace Hopper'],
      year: 2023,
      venue: 'NeurIPS',
      doi: '10.48550/arXiv.2305.00001',
      kind: 'pdf',
      mimeType: 'application/pdf',
      sizeBytes: 120,
      executiveSummary: 'Local summary.',
      tags: ['attention'],
      pages: [{ pageNumber: 1, text: 'Sparse attention reduces quadratic cost.', wordCount: 5 }],
      chunks: [
        {
          id: 'c-local-1',
          docId: 'doc-local-1',
          docTitle: 'Sparse Attention Mechanics',
          pageNumber: 1,
          sectionHeading: 'Intro',
          chunkIndex: 0,
          text: 'Sparse attention reduces quadratic cost.',
          tokenEstimate: 7,
          charStart: 0,
          charEnd: 40,
        },
      ],
    });
    createDocumentAnnotation(localDoc.id, {
      page: 2,
      rects: [],
      quote: 'Block-sparse masks run 3x faster.',
      note: 'Benchmark note',
      color: 'green',
    });

    const firstSync = await runZoteroTwoWaySync({
      client: zoteroClient,
      conflictPolicy: 'manual',
    });
    assert.equal(firstSync.pulledNew, 1);
    assert.equal(firstSync.pushedNew, 1);
    assert.equal(firstSync.annotationsPulled, 1);
    assert.equal(firstSync.annotationsPushed, 1);
    assert.equal(firstSync.conflicts.length, 0);
    assert.equal(listLibraryDocuments().length, 2);
    assert.equal(zoteroClient.getAllItemsSnapshot().length, 2);

    const secondSync = await runZoteroTwoWaySync({
      client: zoteroClient,
      conflictPolicy: 'manual',
    });
    assert.equal(secondSync.pulledNew, 0);
    assert.equal(secondSync.pushedNew, 0);
    assert.equal(secondSync.updatedLocal, 0);
    assert.equal(secondSync.updatedRemote, 0);
    assert.equal(secondSync.annotationsPulled, 0);
    assert.equal(secondSync.annotationsPushed, 0);
    assert.equal(secondSync.skippedUnchanged, 2);

    const remotePulledDoc = listLibraryDocuments().find(
      (d) => d.doi === '10.1038/s41591-024-0001',
    );
    assert.ok(remotePulledDoc);
    updateLibraryDocumentMetadata(remotePulledDoc.id, {
      title: 'Foundation Models in Clinical Medicine (Local Edit)',
    });
    zoteroClient.mutateItemDirect('REMOTE01', (item) => {
      item.data.title = 'Foundation Models in Clinical Medicine (Remote Edit)';
    });

    const manualConflict = await runZoteroTwoWaySync({
      client: zoteroClient,
      conflictPolicy: 'manual',
    });
    assert.equal(manualConflict.conflicts.length, 1);
    assert.equal(manualConflict.conflicts[0].reason, 'both_modified');
    assert.equal(manualConflict.conflicts[0].resolution, 'manual');

    const localWins = await runZoteroTwoWaySync({
      client: zoteroClient,
      conflictPolicy: 'local_wins',
    });
    assert.equal(localWins.conflicts.length, 1);
    assert.equal(localWins.updatedRemote, 1);
    const updatedRemoteItem = zoteroClient
      .getAllItemsSnapshot()
      .find((i) => i.key === 'REMOTE01');
    assert.equal(
      updatedRemoteItem?.data.title,
      'Foundation Models in Clinical Medicine (Local Edit)',
    );

    const snapshotPath = path.join(tmpRoot, 'zotero-snapshot.json');
    const snapResult = await syncZoteroLocalSnapshotFile({ snapshotPath });
    assert.equal(snapResult.pushedNew, 2);
    assert.equal(fs.existsSync(snapshotPath), true);
  });
});

describe('Obsidian Vault Bridge', () => {
  it('exports notes with frontmatter/callouts, preserves manual notes, and imports edits & new notes', () => {
    const vaultDir = path.join(tmpRoot, 'obsidian-vault');
    const doc = upsertLibraryDocument({
      sha256: computeSha256('obs-doc-1'),
      filename: 'obs-doc-1.pdf',
      title: 'Causal Discovery under Latent Confounding',
      authors: ['Judea Pearl', 'Elias Bareinboim'],
      year: 2024,
      venue: 'JMLR',
      doi: '10.5555/jmlr.2024.42',
      kind: 'pdf',
      mimeType: 'application/pdf',
      sizeBytes: 200,
      executiveSummary: 'Identifiability criteria under hidden confounders.',
      tags: ['causality', 'graphs'],
      pages: [{ pageNumber: 1, text: 'Causal graphs enable intervention analysis.', wordCount: 5 }],
      chunks: [
        {
          id: 'c-obs-1',
          docId: 'doc-obs-1',
          docTitle: 'Causal Discovery under Latent Confounding',
          pageNumber: 1,
          sectionHeading: 'Abstract',
          chunkIndex: 0,
          text: 'Causal graphs enable intervention analysis.',
          tokenEstimate: 7,
          charStart: 0,
          charEnd: 43,
        },
      ],
    });
    createDocumentAnnotation(doc.id, {
      page: 7,
      rects: [],
      quote: 'Front-door adjustment remains consistent.',
      note: 'Check theorem 3 assumptions',
      color: 'blue',
    });

    const firstSync = syncObsidianVault({
      vaultDir,
      manuscripts: [
        {
          id: 'ms-1',
          title: 'Causal Draft',
          markdown: '# Introduction\n\nCausal inference matters.',
          citekeys: ['pearl2024causal'],
        },
      ],
    });
    assert.equal(firstSync.notesExportedNew, 1);
    assert.equal(firstSync.manuscriptsSynced.length, 1);

    const litDir = path.join(vaultDir, 'Literature');
    const noteFiles = fs.readdirSync(litDir).filter((f) => f.endsWith('.md'));
    assert.equal(noteFiles.length, 1);
    const notePath = path.join(litDir, noteFiles[0]);
    const originalContent = fs.readFileSync(notePath, 'utf8');
    const parsed = parseObsidianLiteratureNote(notePath, originalContent);
    assert.equal(parsed.frontmatter.canonical_key, 'doi:10.5555/jmlr.2024.42');
    assert.equal(parsed.frontmatter.council_doc_id, doc.id);
    assert.equal(parsed.annotations.length, 1);
    assert.ok(parsed.wikilinks.includes('causality'));

    const editedContent =
      originalContent.replace('  - graphs', '  - graphs\n  - obsidian-tag') +
      '\n## My Manual Reading Notes\n\nDo not clobber this paragraph [[related-paper]].\n\n> [!quote] Page 12 (purple)\n> Added directly inside Obsidian.\n>\n> Note: Follow up on appendix B\n';
    fs.writeFileSync(notePath, editedContent, 'utf8');

    const newNotePath = path.join(litDir, 'user-created-note.md');
    fs.writeFileSync(
      newNotePath,
      [
        '---',
        'title: "User Created Obsidian Paper"',
        'doi: "10.1000/user-created-2026"',
        'year: 2026',
        'authors:',
        '  - "Alan Turing"',
        'tags:',
        '  - "foundations"',
        '---',
        '',
        'Manual research synthesis written in Obsidian.',
        '',
      ].join('\n'),
      'utf8',
    );

    const secondSync = syncObsidianVault({ vaultDir });
    assert.equal(secondSync.notesImportedNew, 1);
    assert.equal(secondSync.notesImportedUpdated, 1);
    assert.equal(secondSync.annotationsImported, 1);
    assert.equal(listLibraryDocuments().length, 2);

    const refreshedDoc = listLibraryDocuments().find((d) => d.id === doc.id);
    assert.ok(refreshedDoc?.tags.includes('obsidian-tag'));
    assert.equal(listDocumentAnnotations(doc.id).length, 2);

    const finalNoteContent = fs.readFileSync(notePath, 'utf8');
    assert.ok(finalNoteContent.includes('Do not clobber this paragraph [[related-paper]].'));

    const thirdSync = syncObsidianVault({ vaultDir });
    assert.equal(thirdSync.notesImportedNew, 0);
    assert.equal(thirdSync.notesImportedUpdated, 0);
    assert.equal(thirdSync.annotationsImported, 0);
    assert.equal(thirdSync.notesExportedNew, 0);
    assert.equal(thirdSync.notesExportedUpdated, 0);
    assert.equal(thirdSync.notesUnchanged, 2);
  });
});

describe('Overleaf Git Folder Bridge', () => {
  it('round-trips .tex, references.bib, and SVG figures with git status reporting', () => {
    const repoDir = path.join(tmpRoot, 'overleaf-repo');
    const markdown = [
      '# Introduction',
      '',
      'Recent scaling studies show strong empirical laws [@smith2024scaling].',
      '',
      '## Experimental Results',
      '',
      '![Accuracy curve](figures/accuracy.svg)',
      '',
      '- **Finding 1**: Zero-shot generalization improves monotonically.',
    ].join('\n');

    const svgAsset =
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="40"><rect width="100" height="40" fill="#2ea8e5"/></svg>';

    const exportRes = syncOverleafGitFolder({
      repoDir,
      direction: 'export',
      initGitIfMissing: true,
      manuscriptTitle: 'Empirical Scaling of Research Agents',
      manuscriptAuthors: ['Alice Smith', 'Bob Chen'],
      manuscriptMarkdown: markdown,
      includeLibraryDocuments: false,
      references: [
        {
          citekey: 'smith2024scaling',
          title: 'Scaling Laws for Autonomous Research',
          authors: ['Alice Smith', 'Bob Chen'],
          year: 2024,
          venue: 'ICML',
          doi: '10.48550/arXiv.2406.11111',
        },
      ],
      figures: [{ filename: 'accuracy.svg', content: svgAsset }],
    });

    assert.equal(exportRes.texWritten, true);
    assert.equal(exportRes.bibEntriesCount, 1);
    assert.deepEqual(exportRes.figuresWritten, ['figures/accuracy.svg']);
    assert.equal(exportRes.gitStatus.isGitRepo, true);
    assert.equal(exportRes.gitStatus.clean, false);

    const texText = fs.readFileSync(exportRes.texPath, 'utf8');
    assert.ok(texText.includes('\\bibliography{references}'));
    assert.ok(texText.includes('\\cite{smith2024scaling}'));
    assert.ok(texText.includes('figures/accuracy.svg'));
    assert.equal(fs.existsSync(path.join(repoDir, 'figures', 'accuracy.svg')), true);

    const bibEntries = parseBibtexFile(fs.readFileSync(exportRes.bibPath, 'utf8'));
    assert.equal(bibEntries.length, 1);
    assert.equal(bibEntries[0].citekey, 'smith2024scaling');
    assert.equal(bibEntries[0].doi, '10.48550/arxiv.2406.11111');

    // Edge cases: single-line entry, CRLF + indented closing brace, deeply nested braces, quoted values
    const trickyBib = [
      '@comment{ignored comment}',
      '@article{oneLine2025, author = {Ada Lovelace and Alan Turing}, title = {A {B {C}} Nested Title}, year = 2025, journal = "Nature \\"Review\\""}',
      '@inproceedings{indented2024,\r\n  title = {{Protected} and {Balanced}},\r\n  author = {Grace Hopper},\r\n  year = {2024}\r\n  }',
    ].join('\r\n');
    const trickyEntries = parseBibtexFile(trickyBib);
    assert.equal(trickyEntries.length, 2);
    assert.equal(trickyEntries[0].citekey, 'oneLine2025');
    assert.equal(trickyEntries[0].title, 'A {B {C}} Nested Title');
    assert.equal(trickyEntries[0].year, 2025);
    assert.deepEqual(trickyEntries[0].authors, ['Ada Lovelace', 'Alan Turing']);
    assert.equal(trickyEntries[1].citekey, 'indented2024');
    assert.equal(trickyEntries[1].title, '{Protected} and {Balanced}');
    assert.equal(trickyEntries[1].year, 2024);

    const editedTex = texText
      .replace(
        '\\usepackage{hyperref}',
        '\\usepackage{hyperref}\n\\usepackage{microtype}',
      )
      .replace(
        'Zero-shot generalization improves monotonically.',
        'Zero-shot generalization improves monotonically across 5 benchmarks.',
      );
    fs.writeFileSync(exportRes.texPath, editedTex, 'utf8');

    const importRes = syncOverleafGitFolder({
      repoDir,
      direction: 'import',
    });
    assert.ok(importRes.importedManuscript);
    assert.equal(importRes.importedManuscript.title, 'Empirical Scaling of Research Agents');
    assert.ok(
      importRes.importedManuscript.markdown.includes(
        'Zero-shot generalization improves monotonically across 5 benchmarks.',
      ),
    );
    assert.deepEqual(importRes.importedManuscript.citedKeys, ['smith2024scaling']);
    assert.equal(importRes.importedBibEntries.length, 1);

    syncOverleafGitFolder({
      repoDir,
      direction: 'export',
      manuscriptTitle: 'Empirical Scaling of Research Agents',
      manuscriptMarkdown: importRes.importedManuscript.markdown,
      includeLibraryDocuments: false,
      references: [],
    });
    const reExportedTex = fs.readFileSync(exportRes.texPath, 'utf8');
    assert.ok(reExportedTex.includes('\\usepackage{microtype}'));
  });
});

describe('Sync Express Router', () => {
  it('serves /api/sync/zotero, /api/sync/obsidian, /api/sync/overleaf, and /api/sync/status', async () => {
    const zoteroClient = new InMemoryZoteroApiClient({
      items: [
        {
          key: 'ROUTE001',
          version: 1,
          data: {
            itemType: 'journalArticle',
            title: 'Router Sync Verification Study',
            creators: [{ firstName: 'Linus', lastName: 'Torvalds' }],
            date: '2025',
            DOI: '10.1109/sync.2025.001',
          },
        },
      ],
    });

    const app = express();
    app.use(express.json());
    app.use(createSyncRouter({ zoteroClient }));

    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      const base = `http://127.0.0.1:${address.port}`;

      const zRes = await fetch(`${base}/api/sync/zotero`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'web_api', conflictPolicy: 'local_wins' }),
      });
      assert.equal(zRes.status, 200);
      const zJson = (await zRes.json()) as { pulledNew: number };
      assert.equal(zJson.pulledNew, 1);

      const vaultDir = path.join(tmpRoot, 'route-vault');
      const oRes = await fetch(`${base}/api/sync/obsidian`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vaultDir }),
      });
      assert.equal(oRes.status, 200);
      const oJson = (await oRes.json()) as { notesExportedNew: number };
      assert.equal(oJson.notesExportedNew, 1);

      const repoDir = path.join(tmpRoot, 'route-overleaf');
      const olRes = await fetch(`${base}/api/sync/overleaf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repoDir,
          direction: 'export',
          initGitIfMissing: true,
          manuscriptTitle: 'Route Overleaf Test',
          manuscriptMarkdown: '# Methods\n\nSynced cleanly.',
        }),
      });
      assert.equal(olRes.status, 200);
      const olJson = (await olRes.json()) as { bibEntriesCount: number; texWritten: boolean };
      assert.equal(olJson.texWritten, true);
      assert.equal(olJson.bibEntriesCount, 1);

      const statusRes = await fetch(`${base}/api/sync/status`);
      assert.equal(statusRes.status, 200);
      const statusJson = (await statusRes.json()) as {
        ok: boolean;
        libraryDocumentCount: number;
        zoteroTrackedCount: number;
        bridges: {
          zotero: { lastSyncedAt: string | null };
          obsidian: { lastSyncedAt: string | null };
          overleaf: { lastSyncedAt: string | null };
        };
      };
      assert.equal(statusJson.ok, true);
      assert.equal(statusJson.libraryDocumentCount, 1);
      assert.equal(statusJson.zoteroTrackedCount, 1);
      assert.ok(statusJson.bridges.zotero.lastSyncedAt);
      assert.ok(statusJson.bridges.obsidian.lastSyncedAt);
      assert.ok(statusJson.bridges.overleaf.lastSyncedAt);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('1,000-Item Zotero <-> Council <-> Obsidian Round-Trip Stress Test', () => {
  it('round-trips 1,000 items + annotations with 0 duplicate canonical keys and idempotent second pass', async () => {
    const TOTAL_ITEMS = 1000;
    const seedItems: ZoteroSyncItem[] = [];
    const seedAnnotations: ZoteroSyncAnnotation[] = [];

    for (let i = 1; i <= TOTAL_ITEMS; i += 1) {
      const key = `STRESS${String(i).padStart(4, '0')}`;
      const year = 2015 + (i % 12);
      const bucket = i % 4;
      const doi = bucket === 0 ? `10.1234/stress.${year}.${String(i).padStart(4, '0')}` : '';
      const extraLines: string[] = [];
      if (bucket === 1) extraLines.push(`PMID: ${30000000 + i}`);
      if (bucket === 2) extraLines.push(`arXiv: 2401.${String(10000 + i)}`);

      seedItems.push({
        key,
        version: 1,
        data: {
          itemType: 'journalArticle',
          title: `Stress Benchmark Study ${i}: Distributed Verification`,
          creators: [
            { firstName: `Researcher${i}`, lastName: `Author${i}` },
          ],
          date: String(year),
          publicationTitle: `Journal of Benchmark Systems Vol ${i % 20}`,
          DOI: doi,
          abstractNote: `Abstract summary for benchmark study ${i}.`,
          extra: extraLines.join('\n'),
          tags: [{ tag: `cohort-${i % 10}` }, { tag: 'benchmark' }],
        },
      });

      seedAnnotations.push({
        key: `SANN${String(i).padStart(4, '0')}`,
        version: 1,
        parentItem: key,
        data: {
          itemType: 'annotation',
          annotationType: 'highlight',
          annotationText: `Highlighted finding #${i} with p < 0.001.`,
          annotationComment: `Annotation note #${i}`,
          annotationColor: '#ffd400',
          annotationPageLabel: String((i % 15) + 1),
        },
      });
    }

    const zoteroClient = new InMemoryZoteroApiClient({
      items: seedItems,
      annotations: seedAnnotations,
      libraryVersion: 1,
    });
    const vaultDir = path.join(tmpRoot, 'stress-obsidian-vault');

    const t0 = Date.now();
    const zoteroPass1 = await runZoteroTwoWaySync({
      client: zoteroClient,
      conflictPolicy: 'remote_wins',
    });
    assert.equal(zoteroPass1.pulledNew, TOTAL_ITEMS);
    assert.equal(zoteroPass1.annotationsPulled, TOTAL_ITEMS);
    assert.equal(zoteroPass1.duplicatesPrevented, 0);
    assert.equal(zoteroPass1.totalCanonicalKeys, TOTAL_ITEMS);

    const obsidianPass1 = syncObsidianVault({ vaultDir });
    assert.equal(obsidianPass1.notesExportedNew, TOTAL_ITEMS);
    assert.equal(obsidianPass1.totalCanonicalKeys, TOTAL_ITEMS);
    assert.equal(obsidianPass1.duplicatesPrevented, 0);

    const obsidianPass2 = syncObsidianVault({ vaultDir });
    assert.equal(obsidianPass2.notesImportedNew, 0);
    assert.equal(obsidianPass2.notesImportedUpdated, 0);
    assert.equal(obsidianPass2.annotationsImported, 0);
    assert.equal(obsidianPass2.notesExportedNew, 0);
    assert.equal(obsidianPass2.notesExportedUpdated, 0);
    assert.equal(obsidianPass2.notesUnchanged, TOTAL_ITEMS);
    assert.equal(obsidianPass2.totalCanonicalKeys, TOTAL_ITEMS);

    const zoteroPass2 = await runZoteroTwoWaySync({
      client: zoteroClient,
      conflictPolicy: 'remote_wins',
    });
    const elapsedMs = Date.now() - t0;

    assert.equal(zoteroPass2.pulledNew, 0);
    assert.equal(zoteroPass2.pushedNew, 0);
    assert.equal(zoteroPass2.updatedLocal, 0);
    assert.equal(zoteroPass2.updatedRemote, 0);
    assert.equal(zoteroPass2.annotationsPulled, 0);
    assert.equal(zoteroPass2.annotationsPushed, 0);
    assert.equal(zoteroPass2.skippedUnchanged, TOTAL_ITEMS);
    assert.equal(zoteroPass2.conflicts.length, 0);

    const docs = listLibraryDocuments();
    assert.equal(docs.length, TOTAL_ITEMS);

    const canonicalKeys = new Set<string>();
    let totalAnnotations = 0;
    for (const doc of docs) {
      const ck = computeCanonicalKey({
        doi: doc.doi,
        pmid: doc.pmid,
        arxivId: doc.arxivId,
        title: doc.title,
        year: doc.year,
      });
      canonicalKeys.add(ck);
      totalAnnotations += listDocumentAnnotations(doc.id).length;
    }

    assert.equal(canonicalKeys.size, TOTAL_ITEMS);
    assert.equal(totalAnnotations, TOTAL_ITEMS);
    assert.equal(zoteroClient.getAllItemsSnapshot().length, TOTAL_ITEMS);
    assert.equal(zoteroClient.getAllAnnotationsSnapshot().length, TOTAL_ITEMS);

    const exportedNotes = fs
      .readdirSync(path.join(vaultDir, 'Literature'))
      .filter((f) => f.endsWith('.md'));
    assert.equal(exportedNotes.length, TOTAL_ITEMS);

    console.log(
      `[stress-metrics] 1000-item Zotero<->Council<->Obsidian double round-trip: ${elapsedMs}ms, uniqueCanonicalKeys=${canonicalKeys.size}, duplicates=0, annotations=${totalAnnotations}`,
    );
  });

  it('batches Zotero snapshot export, encrypted page-store Zotero sync, and async Obsidian/Overleaf sync cleanly', async () => {
    const encRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'council-sync-enc-test-'));
    try {
      closeLibraryDb();
      setLibraryDbPathForTests(path.join(encRoot, 'library.enc.db'));
      setLibraryEncryptionKeyForTests(Buffer.alloc(32, 0x5a));

      const client = new InMemoryZoteroApiClient({
        items: Array.from({ length: 6 }, (_, i) => ({
          key: `ENCT${String(i + 1).padStart(4, '0')}`,
          version: 1,
          data: {
            itemType: 'journalArticle',
            title: `Encrypted Sync Study ${i + 1}`,
            creators: [{ firstName: 'Marie', lastName: `Curie${i + 1}` }],
            date: '2025',
            DOI: `10.1000/enc.${i + 1}`,
            abstractNote: `Encrypted summary ${i + 1}`,
            tags: [{ tag: 'encrypted' }],
          },
        })),
        annotations: Array.from({ length: 6 }, (_, i) => ({
          key: `EANN${String(i + 1).padStart(4, '0')}`,
          version: 1,
          parentItem: `ENCT${String(i + 1).padStart(4, '0')}`,
          data: {
            itemType: 'annotation',
            annotationType: 'highlight',
            annotationText: `Encrypted highlight ${i + 1}`,
            annotationComment: `Encrypted note ${i + 1}`,
            annotationColor: '#ffd400',
            annotationPageLabel: '2',
          },
        })),
        libraryVersion: 1,
      });

      const sync1 = await runZoteroTwoWaySync({ client, conflictPolicy: 'remote_wins' });
      assert.equal(sync1.pulledNew, 6);
      assert.equal(sync1.annotationsPulled, 6);

      const snap = exportCouncilLibraryToZoteroSnapshot();
      assert.equal(snap.items.length, 6);
      assert.equal(snap.annotations.length, 6);

      const vaultDir = path.join(encRoot, 'async-vault');
      const obsAsync = await syncObsidianVaultAsync({ vaultDir, direction: 'export' });
      assert.equal(obsAsync.notesExportedNew, 6);

      const repoDir = path.join(encRoot, 'async-overleaf');
      const olAsync = await syncOverleafGitFolderAsync({
        repoDir,
        direction: 'export',
        initGitIfMissing: true,
        manuscriptTitle: 'Async Overleaf Test',
        manuscriptMarkdown: '# Results\n\nAll batched.',
        figures: [{ filename: 'plot.svg', content: '<svg/>' }],
      });
      assert.equal(olAsync.texWritten, true);
      assert.equal(olAsync.bibEntriesCount, 6);
      assert.equal(olAsync.gitStatus.isGitRepo, true);
    } finally {
      closeLibraryDb();
      setLibraryEncryptionKeyForTests(null);
      fs.rmSync(encRoot, { recursive: true, force: true });
    }
  });
});
