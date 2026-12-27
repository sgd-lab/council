import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chunkDocumentStructured,
  cosineSimilarity,
  formatVaultEvidenceForCouncil,
  hybridRetrieveChunks,
  parseCsvRows,
  parsePlainDocumentIntoPages,
  sanitizeDisplayFilename,
  scoreBm25,
  validateUploadedDocumentMeta,
  type VaultDocumentStored,
} from './ragCore';

test('validateUploadedDocumentMeta accepts allowed research formats and rejects unsafe files', () => {
  const pdf = validateUploadedDocumentMeta('Q3_FERC_Report.pdf', 'application/pdf', 1_250_000);
  assert.equal(pdf.ok, true);
  if (pdf.ok) {
    assert.equal(pdf.kind, 'pdf');
    assert.equal(pdf.needsMultimodalOcr, true);
    assert.equal(pdf.canonicalMime, 'application/pdf');
  }

  const xlsx = validateUploadedDocumentMeta(
    '../../etc/grid_telemetry.xlsx',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    42_000,
  );
  assert.equal(xlsx.ok, true);
  if (xlsx.ok) {
    assert.equal(xlsx.safeFilename, 'grid_telemetry.xlsx');
    assert.equal(xlsx.kind, 'xlsx');
    assert.equal(xlsx.needsMultimodalOcr, true);
  }

  const csv = validateUploadedDocumentMeta('smr_costs.csv', 'text/csv', 8_192);
  assert.equal(csv.ok, true);
  if (csv.ok) {
    assert.equal(csv.kind, 'csv');
    assert.equal(csv.needsMultimodalOcr, false);
  }

  const badExt = validateUploadedDocumentMeta('payload.html', 'text/html', 1200);
  assert.equal(badExt.ok, false);

  const badMime = validateUploadedDocumentMeta('paper.pdf', 'text/html', 5000);
  assert.equal(badMime.ok, false);

  const empty = validateUploadedDocumentMeta('notes.txt', 'text/plain', 0);
  assert.equal(empty.ok, false);

  const oversized = validateUploadedDocumentMeta('huge.pdf', 'application/pdf', 30 * 1024 * 1024);
  assert.equal(oversized.ok, false);
});

test('sanitizeDisplayFilename strips path traversal and control characters', () => {
  assert.equal(sanitizeDisplayFilename('..\\..\\secret\\report\x00.pdf'), 'report .pdf');
  assert.equal(sanitizeDisplayFilename('   '), 'untitled-document.txt');
});

test('parseCsvRows and parsePlainDocumentIntoPages preserve quoted commas and build structured tables', () => {
  const csv = [
    'Region,Queue Wait (Years),Notes',
    'PJM,4.8,"Transformer shortage, 345 kV"',
    'ERCOT,1.9,"Connect-and-manage flexible tariff"',
  ].join('\n');

  const rows = parseCsvRows(csv);
  assert.equal(rows.length, 3);
  assert.equal(rows[1][2], 'Transformer shortage, 345 kV');

  const parsed = parsePlainDocumentIntoPages(csv, 'csv', 'Grid Queue Metrics');
  assert.equal(parsed.pages.length, 1);
  assert.equal(parsed.tables.length, 1);
  assert.deepEqual(parsed.tables[0].headers, ['Region', 'Queue Wait (Years)', 'Notes']);
  assert.equal(parsed.tables[0].rows.length, 2);
});

test('chunkDocumentStructured preserves page provenance, headings, overlap, and dedicated table chunks', () => {
  const pages = [
    {
      pageNumber: 1,
      heading: 'Executive Summary',
      text: [
        '# Executive Summary',
        'North American transmission queues exceeded 2,600 GW in 2026, with PJM averaging 4.8 years from application to commercial operation.',
        '## Transformer Lead Times',
        'Large power transformers rated above 345 kV require 120 to 210 weeks for delivery due to grain-oriented electrical steel bottlenecks.',
      ].join('\n\n'),
      wordCount: 44,
    },
    {
      pageNumber: 2,
      heading: 'European Flexibility',
      text: 'ENTSO-E pilot deployments demonstrated 15% peak curtailment during winter scarcity windows without degrading training throughput.',
      wordCount: 16,
    },
  ];
  const tables = [
    {
      id: 'tbl-1',
      title: 'SMR Commissioning Timeline',
      pageNumber: 2,
      headers: ['Vendor', 'Output (MWe)', 'Target COD'],
      rows: [
        ['GE Hitachi BWRX-300', '300', '2029'],
        ['Kairos Power Hermes 2', '50', '2030'],
      ],
    },
  ];

  const chunks = chunkDocumentStructured('doc-1', 'Grid Filing 2026', pages, tables, {
    targetChars: 420,
    overlapChars: 80,
    minChunkChars: 90,
  });

  assert.ok(chunks.length >= 3);
  assert.equal(chunks[0].pageNumber, 1);
  assert.ok(chunks.some((c) => c.pageNumber === 2 && !c.isTableChunk));
  const tableChunk = chunks.find((c) => c.isTableChunk);
  assert.ok(tableChunk);
  assert.match(tableChunk!.text, /BWRX-300/);
  assert.equal(tableChunk!.pageNumber, 2);
});

test('cosineSimilarity handles orthogonal, parallel, and mismatched vectors safely', () => {
  assert.ok(Math.abs(cosineSimilarity([1, 0, 0], [1, 0, 0]) - 1) < 1e-6);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(cosineSimilarity([1, 2], [1, 2, 3]), 0);
  assert.equal(cosineSimilarity([], []), 0);
});

test('hybridRetrieveChunks fuses dense vector similarity and BM25 lexical scores via RRF and respects doc scoping', () => {
  const docA: VaultDocumentStored = {
    id: 'doc-a',
    councilId: 'test',
    filename: 'ferc_queue.pdf',
    title: 'FERC Queue Study 2026',
    kind: 'pdf',
    mimeType: 'application/pdf',
    sizeBytes: 1000,
    uploadedAt: '2026-01-01T00:00:00Z',
    status: 'ready',
    ocrEngine: 'gemini-4-hydrogen',
    embeddingModel: 'gemini-embedding-2',
    pageCount: 2,
    wordCount: 50,
    chunkCount: 2,
    embeddedChunkCount: 2,
    tableCount: 0,
    metricCount: 0,
    executiveSummary: 'FERC queue delays.',
    keyPoints: [],
    entities: [],
    tags: [],
    pages: [],
    tables: [],
    metrics: [],
    chunks: [
      {
        id: 'doc-a#c01',
        docId: 'doc-a',
        docTitle: 'FERC Queue Study 2026',
        pageNumber: 1,
        sectionHeading: 'Interconnection Backlog',
        chunkIndex: 0,
        text: 'PJM interconnection queue wait times reached 4.8 years in 2026 due to high-voltage transformer lead times.',
        tokenEstimate: 22,
        charStart: 0,
        charEnd: 105,
        embedding: [0.95, 0.05, 0.0],
      },
      {
        id: 'doc-a#c02',
        docId: 'doc-a',
        docTitle: 'FERC Queue Study 2026',
        pageNumber: 2,
        sectionHeading: 'Solar Curtailment',
        chunkIndex: 1,
        text: 'Midday solar curtailment in California peaked during spring shoulder months.',
        tokenEstimate: 14,
        charStart: 106,
        charEnd: 180,
        embedding: [0.1, 0.9, 0.0],
      },
    ],
  };

  const docB: VaultDocumentStored = {
    ...docA,
    id: 'doc-b',
    filename: 'smr_licensing.pdf',
    title: 'NRC SMR Licensing Brief',
    chunks: [
      {
        id: 'doc-b#c01',
        docId: 'doc-b',
        docTitle: 'NRC SMR Licensing Brief',
        pageNumber: 4,
        sectionHeading: 'BWRX-300 Licensing',
        chunkIndex: 0,
        text: 'Darlington BWRX-300 nuclear SMR unit targets grid synchronization in late 2029 under CNSC oversight.',
        tokenEstimate: 20,
        charStart: 0,
        charEnd: 100,
        embedding: [0.05, 0.05, 0.99],
      },
    ],
  };

  const hits = hybridRetrieveChunks(
    'PJM transformer queue wait times 2026',
    [docA, docB],
    [0.98, 0.02, 0.0],
    { topK: 3 },
  );
  assert.ok(hits.length >= 1);
  assert.equal(hits[0].chunkId, 'doc-a#c01');
  assert.ok(hits[0].vectorScore > 0.95);
  assert.ok(hits[0].lexicalScore > 0.5);
  assert.ok(hits[0].matchedTerms.includes('pjm'));

  const scoped = hybridRetrieveChunks('BWRX-300 Darlington SMR 2029', [docA, docB], undefined, {
    topK: 3,
    scopedDocIds: ['doc-b'],
  });
  assert.equal(scoped.length, 1);
  assert.equal(scoped[0].docId, 'doc-b');
  assert.equal(scoped[0].pageNumber, 4);

  const evs = formatVaultEvidenceForCouncil(hits.slice(0, 1), 'PJM queue delays', 12, '2026-05-01T00:00:00Z');
  assert.equal(evs.length, 1);
  assert.equal(evs[0].id, 'ev-12');
  assert.equal(evs[0].provider, 'vault_rag');
  assert.equal(evs[0].url, 'vault://doc-a#p1');
  assert.equal(evs[0].vaultDocId, 'doc-a');
  assert.equal(evs[0].vaultPageNumber, 1);
});

test('scoreBm25 boosts heading matches cleanly', () => {
  const bm25 = scoreBm25('flexible compute load shifting', [
    {
      id: 'c1',
      docId: 'd1',
      docTitle: 'ENTSO-E Flexible Compute Load Shifting',
      pageNumber: 1,
      sectionHeading: 'Flexible Compute Trials',
      chunkIndex: 0,
      text: 'Data centers curtailed 15% of load during peak grid events.',
      tokenEstimate: 15,
      charStart: 0,
      charEnd: 60,
    },
    {
      id: 'c2',
      docId: 'd1',
      docTitle: 'Appendix',
      pageNumber: 9,
      sectionHeading: 'Glossary',
      chunkIndex: 1,
      text: 'Compute clusters use liquid cooling.',
      tokenEstimate: 8,
      charStart: 61,
      charEnd: 100,
    },
  ]);

  assert.ok((bm25.get('c1')?.score ?? 0) > (bm25.get('c2')?.score ?? 0));
});

test('scoreBm25 WeakMap inverted index stays coherent on repeat queries and invalidates on chunk mutation', () => {
  const chunks = [
    {
      id: 'c1',
      docId: 'd1',
      docTitle: 'Battery Study',
      pageNumber: 1,
      sectionHeading: 'Sulfide Electrolytes',
      chunkIndex: 0,
      text: 'Sulfide solid-state electrolytes achieve high ionic conductivity.',
      tokenEstimate: 10,
      charStart: 0,
      charEnd: 64,
    },
    {
      id: 'c2',
      docId: 'd1',
      docTitle: 'Battery Study',
      pageNumber: 2,
      sectionHeading: 'Thermal Safety',
      chunkIndex: 1,
      text: 'Oxide separators resist dendrite penetration at elevated temperature.',
      tokenEstimate: 10,
      charStart: 65,
      charEnd: 133,
    },
  ];

  // Cold build + warm cache hit must produce identical scores and matched terms
  const cold = scoreBm25('sulfide ionic conductivity', chunks);
  const warm = scoreBm25('sulfide ionic conductivity', chunks);
  assert.equal(cold.get('c1')?.score, warm.get('c1')?.score);
  assert.deepEqual(cold.get('c1')?.matchedTerms, warm.get('c1')?.matchedTerms);
  assert.equal(warm.has('c2'), false);

  // In-place text mutation on first/last chunk must invalidate cached index
  chunks[1].text = 'Sulfide ionic conductivity measured in oxide composite separator.';
  const afterMut = scoreBm25('sulfide ionic conductivity', chunks);
  assert.ok((afterMut.get('c2')?.score ?? 0) > 0);

  // Pushing a new chunk must invalidate cached index
  chunks.push({
    id: 'c3',
    docId: 'd1',
    docTitle: 'Battery Study',
    pageNumber: 3,
    sectionHeading: 'Summary',
    chunkIndex: 2,
    text: 'Unique token zirconium garnet conductivity.',
    tokenEstimate: 8,
    charStart: 134,
    charEnd: 177,
  });
  const afterPush = scoreBm25('zirconium garnet', chunks);
  assert.ok((afterPush.get('c3')?.score ?? 0) > 0);
});
