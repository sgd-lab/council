import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  classifyImportIdentifier,
  detectReferenceFormat,
  importFromLocalZoteroSqlite,
  parseBibtexEntries,
  parseIdentifierLines,
  parseRisEntries,
} from './importers';
import { parseJatsXmlToMarkdown } from './academicSearch';
import {
  closeLibraryDb,
  listLibraryCollections,
  listLibraryDocuments,
  setLibraryDbPathForTests,
} from './libraryDb';

test('classifyImportIdentifier detects DOI, arXiv, PMID, and URL variants accurately', () => {
  assert.deepEqual(classifyImportIdentifier('10.1038/s41586-024-07487-w')?.kind, 'doi');
  assert.equal(
    classifyImportIdentifier('https://doi.org/10.1126/science.abc1234')?.doi,
    '10.1126/science.abc1234',
  );
  assert.equal(classifyImportIdentifier('doi:10.48550/arXiv.2401.12345')?.kind, 'doi');

  const ax1 = classifyImportIdentifier('2401.12345v2');
  assert.equal(ax1?.kind, 'arxiv');
  assert.equal(ax1?.arxivId, '2401.12345v2');

  const ax2 = classifyImportIdentifier('https://arxiv.org/pdf/2502.09876.pdf');
  assert.equal(ax2?.kind, 'arxiv');
  assert.equal(ax2?.arxivId, '2502.09876');

  const pm1 = classifyImportIdentifier('PMID: 38123456');
  assert.equal(pm1?.kind, 'pmid');
  assert.equal(pm1?.pmid, '38123456');

  const pm2 = classifyImportIdentifier('https://pubmed.ncbi.nlm.nih.gov/39001122/');
  assert.equal(pm2?.kind, 'pmid');
  assert.equal(pm2?.pmid, '39001122');

  const url = classifyImportIdentifier('https://www.ferc.gov/reports/grid-2026.pdf');
  assert.equal(url?.kind, 'url');
  assert.equal(url?.url, 'https://www.ferc.gov/reports/grid-2026.pdf');

  const multi = parseIdentifierLines(`
    # comment line ignored
    10.1038/s41586-024-07487-w
    https://doi.org/10.1038/s41586-024-07487-w
    arXiv:2405.00001
    PMID: 38123456
  `);
  assert.equal(multi.length, 3, 'Duplicate DOI lines should be deduplicated');
});

test('parseBibtexEntries extracts nested braces, authors, DOI, arXiv, and tags', () => {
  const bib = `
    @comment{ignored block}
    @article{vaswani2017attention,
      title = {{Attention Is All You Need}},
      author = {Vaswani, Ashish and Shazeer, Noam and Parmar, Niki},
      journal = {Advances in Neural Information Processing Systems},
      year = {2017},
      eprint = {1706.03762},
      archivePrefix = {arXiv},
      doi = {10.48550/arXiv.1706.03762},
      keywords = {transformers, deep learning, NLP},
      abstract = {We propose a new simple network architecture based solely on attention mechanisms.}
    }
    @inproceedings{smith2026grid,
      title = "Grid \\& Storage Economics in 2026",
      author = "Jane Smith and Carlos M\\'endez",
      booktitle = "IEEE Power Systems Conference",
      year = 2026
    }
  `;

  assert.equal(detectReferenceFormat(bib), 'bibtex');
  const entries = parseBibtexEntries(bib);
  assert.equal(entries.length, 2);

  assert.equal(entries[0].title, 'Attention Is All You Need');
  assert.deepEqual(entries[0].authors, ['Ashish Vaswani', 'Noam Shazeer', 'Niki Parmar']);
  assert.equal(entries[0].year, 2017);
  assert.equal(entries[0].arxivId, '1706.03762');
  assert.equal(entries[0].doi, '10.48550/arxiv.1706.03762');
  assert.deepEqual(entries[0].tags, ['transformers', 'deep learning', 'nlp']);

  assert.equal(entries[1].title, 'Grid & Storage Economics in 2026');
  assert.deepEqual(entries[1].authors, ['Jane Smith', 'Carlos Mendez']);
  assert.equal(entries[1].venue, 'IEEE Power Systems Conference');
  assert.equal(entries[1].year, 2026);
});

test('parseRisEntries extracts multi-record RIS metadata and auto-detects RIS format', () => {
  const ris = [
    'TY  - JOUR',
    'TI  - Perovskite-Silicon Tandem Stability Beyond 2000 Hours',
    'AU  - Chen, Wei',
    'AU  - Patel, Ananya',
    'JO  - Science',
    'PY  - 2026',
    'DO  - 10.1126/science.xyz9876',
    'KW  - photovoltaics',
    'KW  - perovskite',
    'AB  - Encapsulated tandem cells retained 96% of initial power conversion efficiency',
    '    after 2,000 hours of damp-heat testing.',
    'ER  - ',
    '',
    'TY  - CONF',
    'T1  - Local-First Scientific RAG Architectures',
    'A1  - Turing, Alan',
    'Y1  - 2025/11/01',
    'ER  - ',
  ].join('\n');

  assert.equal(detectReferenceFormat(ris), 'ris');
  const records = parseRisEntries(ris);
  assert.equal(records.length, 2);
  assert.equal(records[0].title, 'Perovskite-Silicon Tandem Stability Beyond 2000 Hours');
  assert.deepEqual(records[0].authors, ['Wei Chen', 'Ananya Patel']);
  assert.equal(records[0].year, 2026);
  assert.equal(records[0].doi, '10.1126/science.xyz9876');
  assert.deepEqual(records[0].tags, ['photovoltaics', 'perovskite']);
  assert.match(records[0].abstract ?? '', /2,000 hours/);
  assert.equal(records[1].year, 2025);
});

test('parseJatsXmlToMarkdown converts EuropePMC JATS full-text XML into structured Markdown', () => {
  const jats = `
    <article>
      <front>
        <article-meta>
          <title-group><article-title>CRISPR Base Editing Clinical Outcomes</article-title></title-group>
          <abstract><p>Base editing achieved 78% durable LDL cholesterol reduction across 24 patients.</p></abstract>
        </article-meta>
      </front>
      <body>
        <sec>
          <title>Methods</title>
          <p>Participants received a single lipid nanoparticle infusion targeting PCSK9 in liver hepatocytes.</p>
        </sec>
        <sec>
          <title>Results</title>
          <p>Mean PCSK9 protein fell by 84% at day 28 with no grade 3 adverse events observed.</p>
        </sec>
      </body>
    </article>
  `;
  const parsed = parseJatsXmlToMarkdown(jats);
  assert.equal(parsed.title, 'CRISPR Base Editing Clinical Outcomes');
  assert.match(parsed.markdown, /## Methods/);
  assert.match(parsed.markdown, /84% at day 28/);
});

test('importFromLocalZoteroSqlite copies zotero.sqlite read-only and imports collections, items, and local PDF attachments', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.homedir(), '.council-zotero-e2e-'));
  const zoteroDir = path.join(tmpRoot, 'Zotero');
  const libDbPath = path.join(tmpRoot, 'library.db');
  fs.mkdirSync(path.join(zoteroDir, 'storage', 'ATTKEY01'), { recursive: true });

  // Build a tiny valid PDF inside Zotero storage
  const stream = 'BT /F1 12 Tf 1 0 0 1 72 700 Tm (Zotero local PDF attachment full text verified 2026.) Tj ET';
  const pdfStr =
    '%PDF-1.4\n' +
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n' +
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n' +
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n' +
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n' +
    `5 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n` +
    'trailer\n<< /Root 1 0 R >>\n%%EOF\n';
  fs.writeFileSync(path.join(zoteroDir, 'storage', 'ATTKEY01', 'zotero_paper.pdf'), pdfStr, 'ascii');

  // Create realistic Zotero SQLite schema
  const zoteroDbPath = path.join(zoteroDir, 'zotero.sqlite');
  const zdb = new DatabaseSync(zoteroDbPath);
  zdb.exec(`
    CREATE TABLE collections (collectionID INTEGER PRIMARY KEY, collectionName TEXT, parentCollectionID INTEGER);
    CREATE TABLE itemTypes (itemTypeID INTEGER PRIMARY KEY, typeName TEXT);
    CREATE TABLE items (itemID INTEGER PRIMARY KEY, itemTypeID INTEGER, key TEXT, dateAdded TEXT);
    CREATE TABLE deletedItems (itemID INTEGER PRIMARY KEY);
    CREATE TABLE fields (fieldID INTEGER PRIMARY KEY, fieldName TEXT);
    CREATE TABLE itemDataValues (valueID INTEGER PRIMARY KEY, value TEXT);
    CREATE TABLE itemData (itemID INTEGER, fieldID INTEGER, valueID INTEGER);
    CREATE TABLE creators (creatorID INTEGER PRIMARY KEY, firstName TEXT, lastName TEXT);
    CREATE TABLE itemCreators (itemID INTEGER, creatorID INTEGER, orderIndex INTEGER);
    CREATE TABLE tags (tagID INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE itemTags (itemID INTEGER, tagID INTEGER);
    CREATE TABLE collectionItems (collectionID INTEGER, itemID INTEGER);
    CREATE TABLE itemAttachments (itemID INTEGER PRIMARY KEY, parentItemID INTEGER, contentType TEXT, path TEXT);

    INSERT INTO collections VALUES (1, 'Zotero Battery Papers', NULL);
    INSERT INTO itemTypes VALUES (1, 'journalArticle'), (2, 'attachment');
    INSERT INTO items VALUES (10, 1, 'ITEMKEY1', '2026-05-01'), (11, 2, 'ATTKEY01', '2026-05-01');
    INSERT INTO fields VALUES (1, 'title'), (2, 'date'), (3, 'DOI'), (4, 'publicationTitle');
    INSERT INTO itemDataValues VALUES (1, 'Zotero Synced Solid-State Review'), (2, '2026'), (3, '10.1000/zotero.2026'), (4, 'Joule');
    INSERT INTO itemData VALUES (10, 1, 1), (10, 2, 2), (10, 3, 3), (10, 4, 4);
    INSERT INTO creators VALUES (1, 'Marie', 'Curie');
    INSERT INTO itemCreators VALUES (10, 1, 0);
    INSERT INTO tags VALUES (1, 'electrochemistry');
    INSERT INTO itemTags VALUES (10, 1);
    INSERT INTO collectionItems VALUES (1, 10);
    INSERT INTO itemAttachments VALUES (11, 10, 'application/pdf', 'storage:zotero_paper.pdf');
  `);
  zdb.close();

  setLibraryDbPathForTests(libDbPath);
  try {
    const res = await importFromLocalZoteroSqlite({
      sqlitePath: zoteroDbPath,
      councilId: 'zotero-council',
    });

    assert.equal(res.errors.length, 0);
    assert.equal(res.documents.length, 1);
    const doc = res.documents[0];
    assert.equal(doc.title, 'Zotero Synced Solid-State Review');
    assert.deepEqual(doc.authors, ['Marie Curie']);
    assert.equal(doc.year, 2026);
    assert.equal(doc.doi, '10.1000/zotero.2026');
    assert.equal(doc.hasFile, true);
    assert.equal(doc.tags.includes('electrochemistry'), true);
    assert.equal(doc.tags.includes('zotero'), true);
    assert.match(doc.pages[0].text, /Zotero local PDF attachment full text verified 2026/);

    const colls = listLibraryCollections();
    assert.equal(colls.some((c) => c.name === 'Zotero Battery Papers' && c.documentCount === 1), true);
    assert.equal(listLibraryDocuments({ councilId: 'zotero-council' }).length, 1);
  } finally {
    closeLibraryDb();
    setLibraryDbPathForTests(null);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
