import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMergedDocumentPreview,
  clearLibraryDuplicateCache,
  detectLibraryDuplicateClusters,
  jaccardTitleSimilarity,
  normalizeDoiForMatch,
  normalizeTitleForMatch,
  type DuplicateCandidateDoc,
} from './libraryDeduplicator';
import {
  formatQuickBibliographyPreview,
  normalizeDoiInput,
  parseAuthorsInput,
  pickHighestReadingStatus,
  validateLibraryDetailsForm,
} from '../../src/council/libraryReadingStatus';

function makeDoc(overrides: Partial<DuplicateCandidateDoc> & { id: string }): DuplicateCandidateDoc {
  return {
    id: overrides.id,
    sha256: overrides.sha256 ?? `sha-${overrides.id}-0000000000000000`,
    filename: overrides.filename ?? `${overrides.id}.pdf`,
    title: overrides.title ?? `Paper ${overrides.id}`,
    authors: overrides.authors ?? ['Elena Vance'],
    year: overrides.year !== undefined ? overrides.year : 2024,
    venue: overrides.venue ?? null,
    doi: overrides.doi ?? null,
    arxivId: overrides.arxivId ?? null,
    pmid: overrides.pmid ?? null,
    sourceUrl: overrides.sourceUrl ?? null,
    executiveSummary: overrides.executiveSummary ?? '',
    tags: overrides.tags ?? [],
    readingStatus: overrides.readingStatus ?? 'to_read',
    collectionIds: overrides.collectionIds ?? [],
    linkedCouncilIds: overrides.linkedCouncilIds ?? [],
    hasFile: overrides.hasFile ?? true,
    pageCount: overrides.pageCount ?? 10,
    wordCount: overrides.wordCount ?? 4200,
    chunkCount: overrides.chunkCount ?? 12,
    annotationCount: overrides.annotationCount ?? 0,
    createdAt: overrides.createdAt ?? '2026-01-01T00:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-01-01T00:00:00.000Z',
  };
}

test('reading status priority and bibliographic validation utilities', () => {
  assert.equal(pickHighestReadingStatus(['to_read', 'reading']), 'reading');
  assert.equal(pickHighestReadingStatus(['read', 'key_paper', 'to_read']), 'key_paper');
  assert.equal(pickHighestReadingStatus([undefined, null]), 'to_read');

  assert.deepEqual(parseAuthorsInput('Elena Vance, Marcus Chen, Elena Vance'), [
    'Elena Vance',
    'Marcus Chen',
  ]);
  assert.deepEqual(parseAuthorsInput('Vance, Elena; Chen, Marcus'), [
    'Vance, Elena',
    'Chen, Marcus',
  ]);

  assert.equal(normalizeDoiInput('https://doi.org/10.1038/s41586-024-00001-x'), '10.1038/s41586-024-00001-x');

  const invalid = validateLibraryDetailsForm({
    title: '   ',
    yearText: '99',
    doi: 'not-a-doi',
    sourceUrl: 'javascript:alert(1)',
  });
  assert.ok(invalid.title);
  assert.ok(invalid.year);
  assert.ok(invalid.doi);
  assert.ok(invalid.sourceUrl);

  const valid = validateLibraryDetailsForm({
    title: 'Solid-State Electrolytes at Scale',
    yearText: '2025',
    doi: '10.1038/s41586-025-00012-3',
    sourceUrl: 'https://nature.com/articles/s41586-025-00012-3',
  });
  assert.equal(valid.title, null);
  assert.equal(valid.year, null);
  assert.equal(valid.doi, null);
  assert.equal(valid.sourceUrl, null);

  const preview = formatQuickBibliographyPreview({
    title: 'Solid-State Electrolytes at Scale',
    authors: ['Elena Vance', 'Marcus Chen'],
    year: 2025,
    venue: 'Nature Energy',
    doi: 'https://doi.org/10.1038/s41586-025-00012-3',
  });
  assert.equal(
    preview,
    'Elena Vance & Marcus Chen (2025). Solid-State Electrolytes at Scale. Nature Energy. https://doi.org/10.1038/s41586-025-00012-3',
  );
});

test('detectLibraryDuplicateClusters matches by exact SHA-256, normalized DOI, and fuzzy title', () => {
  clearLibraryDuplicateCache();
  const docs: DuplicateCandidateDoc[] = [
    // Exact DOI cluster (one metadata-only import, one PDF with annotations)
    makeDoc({
      id: 'doc-doi-a',
      title: 'grid_scale_lfp_2024',
      filename: 'grid_scale_lfp_2024.pdf',
      doi: 'https://doi.org/10.1016/j.joule.2024.01.005',
      authors: ['Elena Vance'],
      year: 2024,
      hasFile: true,
      pageCount: 14,
      readingStatus: 'reading',
      tags: ['battery'],
      annotationCount: 3,
    }),
    makeDoc({
      id: 'doc-doi-b',
      title: 'Grid-Scale LFP Degradation Under High-Rate Cycling',
      filename: 'citation.bib',
      doi: '10.1016/J.JOULE.2024.01.005',
      authors: ['Elena Vance', 'Marcus Chen'],
      venue: 'Joule',
      year: 2024,
      hasFile: false,
      pageCount: 0,
      wordCount: 0,
      readingStatus: 'key_paper',
      tags: ['lfp', 'degradation'],
    }),
    // Fuzzy title + same year cluster
    makeDoc({
      id: 'doc-title-a',
      title: 'Attention Mechanisms in Longitudinal Clinical Forecasting Models',
      authors: ['S. Patel'],
      year: 2023,
    }),
    makeDoc({
      id: 'doc-title-b',
      title: 'Attention Mechanisms in Longitudinal Clinical Forecasting Models!',
      authors: ['Sonia Patel', 'K. Wu'],
      year: 2023,
    }),
    // Distinct paper with different DOI must NOT cluster even with similar title
    makeDoc({
      id: 'doc-distinct-a',
      title: 'Thermal Runaway Mitigation in Lithium Iron Phosphate Cells',
      doi: '10.1000/distinct-1',
      year: 2024,
    }),
    makeDoc({
      id: 'doc-distinct-b',
      title: 'Thermal Runaway Mitigation in Lithium Iron Phosphate Cells',
      doi: '10.1000/distinct-2',
      year: 2024,
    }),
  ];

  const scan = detectLibraryDuplicateClusters(docs);
  assert.equal(scan.clusters.length, 2);
  assert.equal(scan.totalDuplicateDocuments, 2);

  const doiCluster = scan.clusters.find((c) => c.matchReason === 'exact_doi');
  assert.ok(doiCluster, 'Expected exact_doi cluster');
  assert.equal(doiCluster.suggestedPrimaryId, 'doc-doi-a', 'Should prefer document with attached PDF');
  assert.equal(doiCluster.suggestedMerged.title, 'Grid-Scale LFP Degradation Under High-Rate Cycling');
  assert.deepEqual(doiCluster.suggestedMerged.authors, ['Elena Vance', 'Marcus Chen']);
  assert.equal(doiCluster.suggestedMerged.venue, 'Joule');
  assert.equal(doiCluster.suggestedMerged.readingStatus, 'key_paper');
  assert.deepEqual(doiCluster.suggestedMerged.tags, ['battery', 'degradation', 'lfp']);

  // Cache hit invariant: identical input returns identical cached object reference
  const cachedScan = detectLibraryDuplicateClusters(docs);
  assert.equal(cachedScan, scan);
  assert.equal(normalizeDoiForMatch('DOI: 10.1000/XYZ'), '10.1000/xyz');
  assert.equal(normalizeTitleForMatch('Café & Grid: 2025!'), 'cafe grid 2025');
  assert.ok(jaccardTitleSimilarity(['grid', 'scale', 'battery'], ['grid', 'scale', 'battery']) === 1);
});

test('buildMergedDocumentPreview merges collections, council links, and picks richest metadata', () => {
  const a = makeDoc({
    id: 'a',
    title: 'Short',
    authors: [],
    year: null,
    venue: null,
    hasFile: true,
    collectionIds: ['col-1'],
    linkedCouncilIds: ['c-1'],
    tags: ['methods'],
    readingStatus: 'to_read',
  });
  const b = makeDoc({
    id: 'b',
    title: 'Comprehensive Study of Solid-State Interfaces',
    authors: ['A. Lin', 'B. Ortiz'],
    year: 2025,
    venue: 'Science',
    doi: '10.1126/science.abc1234',
    hasFile: false,
    collectionIds: ['col-2'],
    linkedCouncilIds: ['c-2'],
    tags: ['solid-state'],
    readingStatus: 'read',
  });

  const preview = buildMergedDocumentPreview([a, b], 'a');
  assert.equal(preview.primaryId, 'a');
  assert.equal(preview.suggestedMerged.title, 'Comprehensive Study of Solid-State Interfaces');
  assert.deepEqual(preview.suggestedMerged.authors, ['A. Lin', 'B. Ortiz']);
  assert.equal(preview.suggestedMerged.year, 2025);
  assert.equal(preview.suggestedMerged.venue, 'Science');
  assert.equal(preview.suggestedMerged.readingStatus, 'read');
  assert.deepEqual(preview.suggestedMerged.tags, ['methods', 'solid-state']);
  assert.deepEqual(preview.suggestedMerged.collectionIds.sort(), ['col-1', 'col-2']);
  assert.deepEqual(preview.suggestedMerged.linkedCouncilIds.sort(), ['c-1', 'c-2']);

  const publishedVsPreprint = buildMergedDocumentPreview([
    makeDoc({
      id: 'pub',
      title: 'Solid-State Electrolytes for Grid-Scale Storage',
      authors: ['Elena Vance', 'Marcus Chen'],
      venue: 'Nature Energy',
      year: 2025,
      doi: '10.1038/s41560-025-01920-4',
    }),
    makeDoc({
      id: 'pre',
      title: 'Solid-State Electrolytes for Grid-Scale Storage (Preprint)',
      authors: ['Elena Vance'],
      venue: 'ChemRxiv',
      year: 2024,
      doi: '10.1038/s41560-025-01920-4',
    }),
  ]);
  assert.equal(publishedVsPreprint.primaryId, 'pub');
  assert.equal(
    publishedVsPreprint.suggestedMerged.title,
    'Solid-State Electrolytes for Grid-Scale Storage',
  );
});
