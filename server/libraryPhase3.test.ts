import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  batchUpdateLibraryDocuments,
  closeLibraryDb,
  createDocumentAnnotation,
  createLibraryCollection,
  getLibraryDocumentDetail,
  getLibraryReadingStatusCounts,
  listDocumentAnnotations,
  listLibraryDocuments,
  mergeLibraryDocuments,
  scanLibraryDuplicates,
  setLibraryDbPathForTests,
  storeRawLibraryFile,
  updateLibraryDocumentMetadata,
  upsertLibraryDocument,
} from './libraryDb';

function withTempLibraryDb(fn: (tmpDir: string) => void | Promise<void>): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-lib-phase3-'));
  const dbPath = path.join(tmpDir, 'library.db');
  setLibraryDbPathForTests(dbPath);
  return Promise.resolve()
    .then(() => fn(tmpDir))
    .finally(() => {
      closeLibraryDb();
      setLibraryDbPathForTests(null);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });
}

test('Phase 3 SQLite: reading status filtering, full bibliographic editing, and batch updates', async () => {
  await withTempLibraryDb(() => {
    const docA = upsertLibraryDocument({
      id: 'doc-a',
      sha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      filename: 'draft_scan.pdf',
      title: 'Wrong Scan Title',
      authors: ['Typo Author'],
      year: 2020,
      kind: 'pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1200,
      tags: ['raw'],
      readingStatus: 'to_read',
      pages: [{ pageNumber: 1, text: 'Page one text', wordCount: 3 }],
      chunks: [
        {
          id: 'doc-a#c01',
          docId: 'doc-a',
          docTitle: 'Wrong Scan Title',
          pageNumber: 1,
          sectionHeading: 'Intro',
          chunkIndex: 0,
          text: 'Page one text about thermal stability.',
          tokenEstimate: 8,
          charStart: 0,
          charEnd: 38,
        },
      ],
    });

    const docB = upsertLibraryDocument({
      id: 'doc-b',
      sha256: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      filename: 'methods.pdf',
      title: 'Methods for Electrochemical Impedance',
      authors: ['R. Gomez'],
      year: 2024,
      kind: 'pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1400,
      tags: ['methods'],
      readingStatus: 'reading',
      pages: [{ pageNumber: 1, text: 'Impedance spectroscopy', wordCount: 2 }],
      chunks: [],
    });

    assert.equal(docA.readingStatus, 'to_read');
    assert.equal(docB.readingStatus, 'reading');

    // Edit full bibliographic details on docA
    const edited = updateLibraryDocumentMetadata('doc-a', {
      title: 'Corrected Thermal Stability in LFP Batteries',
      authors: ['Elena Vance', 'Marcus Chen'],
      year: 2025,
      venue: 'Nature Energy',
      doi: 'https://doi.org/10.1038/s41560-025-00100-1',
      arxivId: '2501.00123',
      pmid: '39901234',
      sourceUrl: 'https://www.nature.com/articles/s41560-025-00100-1',
      executiveSummary: 'Demonstrates 30% cycle life improvement.',
      readingStatus: 'key_paper',
      tags: ['battery', 'key-study'],
    });
    assert.ok(edited);
    assert.equal(edited.title, 'Corrected Thermal Stability in LFP Batteries');
    assert.deepEqual(edited.authors, ['Elena Vance', 'Marcus Chen']);
    assert.equal(edited.year, 2025);
    assert.equal(edited.venue, 'Nature Energy');
    assert.equal(edited.doi, '10.1038/s41560-025-00100-1');
    assert.equal(edited.arxivId, '2501.00123');
    assert.equal(edited.pmid, '39901234');
    assert.equal(edited.sourceUrl, 'https://www.nature.com/articles/s41560-025-00100-1');
    assert.equal(edited.readingStatus, 'key_paper');
    assert.deepEqual(edited.tags, ['battery', 'key-study']);

    const counts = getLibraryReadingStatusCounts();
    assert.equal(counts.key_paper, 1);
    assert.equal(counts.reading, 1);
    assert.equal(counts.to_read, 0);

    // Filter by readingStatus
    const keyPapers = listLibraryDocuments({ readingStatus: 'key_paper' });
    assert.equal(keyPapers.length, 1);
    assert.equal(keyPapers[0]!.id, 'doc-a');

    // Batch update reading status and tags
    const batch = batchUpdateLibraryDocuments(['doc-a', 'doc-b'], {
      readingStatus: 'read',
      addTags: ['chapter-2'],
    });
    assert.equal(batch.length, 2);
    assert.ok(batch.every((d) => d.readingStatus === 'read'));
    assert.ok(batch.every((d) => d.tags.includes('chapter-2')));
  });
});

test('Phase 3 SQLite: atomic mergeLibraryDocuments preserves annotations, adopts binary file, and removes duplicates', async () => {
  await withTempLibraryDb(() => {
    const col1 = createLibraryCollection({ name: 'Chapter 1' });
    const col2 = createLibraryCollection({ name: 'Core Refs' });

    const storedBinary = storeRawLibraryFile(
      Buffer.from('%PDF-1.4\n% minimal pdf bytes\n'),
      'paper_real.pdf',
    );

    // Primary imported from BibTeX (no PDF file yet, has nice title & key_paper status)
    upsertLibraryDocument({
      id: 'doc-meta',
      sha256: '11111111111111111111111111111111',
      filename: 'import.bib',
      filePath: null,
      title: 'Solid-State Electrolytes for Next-Generation Grids',
      authors: ['Elena Vance', 'Marcus Chen'],
      year: 2025,
      venue: 'Nature Energy',
      doi: '10.1038/s41560-025-00999-9',
      kind: 'other',
      mimeType: 'text/plain',
      sizeBytes: 200,
      tags: ['solid-state'],
      readingStatus: 'key_paper',
      collectionIds: [col1.id],
      councilId: 'council-1',
      pages: [],
      chunks: [],
    });

    // Duplicate uploaded as raw PDF (bad title, has real PDF file + pages + highlight annotation)
    upsertLibraryDocument({
      id: 'doc-pdf',
      sha256: storedBinary.sha256,
      filename: 'paper_real.pdf',
      filePath: storedBinary.relativePath,
      title: 'paper_real.pdf',
      authors: ['Elena Vance'],
      year: 2025,
      doi: 'https://doi.org/10.1038/s41560-025-00999-9',
      kind: 'pdf',
      mimeType: 'application/pdf',
      sizeBytes: 32,
      tags: ['electrolytes'],
      readingStatus: 'reading',
      collectionIds: [col2.id],
      councilId: 'council-2',
      pages: [{ pageNumber: 1, text: 'Ionic conductivity reached 12 mS/cm.', wordCount: 5 }],
      chunks: [
        {
          id: 'doc-pdf#c01',
          docId: 'doc-pdf',
          docTitle: 'paper_real.pdf',
          pageNumber: 1,
          sectionHeading: 'Results',
          chunkIndex: 0,
          text: 'Ionic conductivity reached 12 mS/cm.',
          tokenEstimate: 9,
          charStart: 0,
          charEnd: 36,
        },
      ],
    });

    createDocumentAnnotation('doc-pdf', {
      page: 1,
      rects: [{ x: 0.1, y: 0.2, w: 0.4, h: 0.05, page: 1 }],
      quote: 'Ionic conductivity reached 12 mS/cm.',
      note: 'Key metric for Chapter 2',
    });

    const scanBefore = scanLibraryDuplicates({ bypassCache: true });
    assert.equal(scanBefore.clusters.length, 1);
    assert.equal(scanBefore.clusters[0]!.matchReason, 'exact_doi');

    // Merge doc-pdf into doc-meta (keeping doc-meta ID while adopting doc-pdf's PDF file & pages!)
    const merged = mergeLibraryDocuments({
      primaryId: 'doc-meta',
      duplicateIds: ['doc-pdf'],
    });

    assert.equal(merged.document.id, 'doc-meta');
    assert.deepEqual(merged.removedIds, ['doc-pdf']);
    assert.equal(merged.transferredAnnotations, 1);
    assert.equal(merged.adoptedContentFromId, 'doc-pdf');
    assert.equal(merged.document.hasFile, true);
    assert.equal(merged.document.pageCount, 1);
    assert.equal(merged.document.readingStatus, 'key_paper');
    assert.deepEqual(merged.document.tags.sort(), ['electrolytes', 'solid-state']);
    assert.deepEqual(merged.document.collectionIds.sort(), [col1.id, col2.id].sort());
    assert.deepEqual(merged.document.linkedCouncilIds.sort(), ['council-1', 'council-2']);

    // Verify PDF binary file still exists on disk because doc-meta adopted it!
    assert.equal(fs.existsSync(storedBinary.filePath), true);

    // Verify annotation moved cleanly to doc-meta
    const annotations = listDocumentAnnotations('doc-meta');
    assert.equal(annotations.length, 1);
    assert.equal(annotations[0]!.note, 'Key metric for Chapter 2');

    // Verify duplicate is gone and scan now reports 0 clusters
    assert.equal(getLibraryDocumentDetail('doc-pdf'), null);
    const detail = getLibraryDocumentDetail('doc-meta');
    assert.ok(detail);
    assert.equal(detail.pages.length, 1);
    assert.equal(detail.chunks.length, 1);

    const scanAfter = scanLibraryDuplicates();
    assert.equal(scanAfter.clusters.length, 0);
  });
});
