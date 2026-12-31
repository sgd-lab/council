import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseCustomCslXml } from './customCslParser';
import {
  clearCustomCslStyles,
  formatBibliography,
  formatCitationGroup,
  getAllCslStyles,
  registerCustomCslStyle,
} from '../../src/council/cslFormatter';
import type { CslStyleId, EvidenceRecord } from '../../src/council/types';
import { PROJECTS_DB_MIGRATIONS, runMigrations } from '../dbMigrations';

const SAMPLE_EVIDENCE: EvidenceRecord[] = [
  {
    id: 'ev-1',
    provider: 'crossref',
    query: 'archival methodologies',
    title: 'Archival Methodologies in Early Modern Europe',
    url: 'https://doi.org/10.1000/hist.2024.01',
    doi: '10.1000/hist.2024.01',
    authors: ['Clara Lindqvist', 'Arthur Pendelton', 'Nadia Al-Mansoor'],
    publicationYear: 2024,
    venue: 'Historical Review Quarterly',
    rawSnippet: 'Archival evidence.',
    extractedFacts: [],
    retrievedBy: 'library',
    retrievedAt: '2025-01-01T00:00:00.000Z',
    citationCount: 18,
  },
];

test('parseCustomCslXml parses valid author-date and numeric CSL 1.0.2 stylesheets', () => {
  const authorDateXml = `<?xml version="1.0" encoding="utf-8"?>
  <style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0">
    <info>
      <title>Journal of Archival Critique</title>
      <title-short>JAC</title-short>
      <category citation-format="author-date"/>
      <category field="history"/>
    </info>
    <citation et-al-min="3" et-al-use-first="1">
      <layout prefix="[" suffix="]" delimiter="; ">
        <group delimiter=", ">
          <names variable="author"/>
          <date variable="issued"/>
        </group>
      </layout>
    </citation>
    <bibliography>
      <sort><key macro="author"/></sort>
      <layout>
        <text variable="title" quotes="true"/>
        <text variable="container-title" font-style="italic"/>
      </layout>
    </bibliography>
  </style>`;

  const parsed = parseCustomCslXml(authorDateXml, 'jac.csl');
  assert.equal(parsed.title, 'Journal of Archival Critique');
  assert.equal(parsed.shortTitle, 'JAC');
  assert.equal(parsed.category, 'history');
  assert.equal(parsed.citationMode, 'author-date');
  assert.equal(parsed.rules.citationMode, 'author-date');
  assert.equal(parsed.rules.inlinePrefix, '[');
  assert.equal(parsed.rules.inlineSuffix, ']');
  assert.equal(parsed.rules.authorYearDelimiter, ', ');
  assert.equal(parsed.rules.sortBibliography, 'alpha');
  assert.equal(parsed.rules.titleQuotes, 'double');

  clearCustomCslStyles();
  const styleId = parsed.id as CslStyleId;
  const record = {
    id: parsed.id,
    title: parsed.title,
    shortTitle: parsed.shortTitle,
    category: parsed.category,
    citationMode: parsed.citationMode,
    contentHash: parsed.contentHash,
    rules: parsed.rules,
    createdAt: Date.now(),
  };
  registerCustomCslStyle(record);

  assert.ok(getAllCslStyles().some((s) => s.id === styleId && s.isCustom));
  const inline = formatCitationGroup([{ ev: SAMPLE_EVIDENCE[0]!, refNum: 1 }], styleId);
  assert.equal(inline, '[Lindqvist et al., 2024]');

  const bib = formatBibliography(SAMPLE_EVIDENCE, styleId, ['ev-1']);
  assert.equal(bib.length, 1);
  assert.ok(bib[0]?.formatted.includes('"Archival Methodologies in Early Modern Europe."'));
  clearCustomCslStyles();
});

test('parseCustomCslXml rejects XXE DOCTYPE/ENTITY declarations and embedded scripts', () => {
  const xxeXml = `<?xml version="1.0"?>
  <!DOCTYPE style [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]>
  <style xmlns="http://purl.org/net/xbiblio/csl"><info><title>&xxe;</title></info></style>`;

  assert.throws(() => parseCustomCslXml(xxeXml), /DOCTYPE|ENTITY/i);

  const scriptXml = `<style xmlns="http://purl.org/net/xbiblio/csl">
    <info><title>Evil Style</title></info>
    <script>alert(1)</script>
  </style>`;
  assert.throws(() => parseCustomCslXml(scriptXml), /disallowed script/i);

  assert.throws(() => parseCustomCslXml('<notstyle></notstyle>'), /<style>/i);
});

test('parseCustomCslXml decodes XML entities in a single pass including hex numeric entities', () => {
  const xml = `<?xml version="1.0" encoding="utf-8"?>
  <style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0">
    <info>
      <title>Review &amp;lt;Critique&amp;gt; &#x2014; &amp;amp; Notes</title>
      <title-short>R&amp;N</title-short>
      <category citation-format="author-date"/>
    </info>
    <citation><layout prefix="(" suffix=")" delimiter="; "/></citation>
    <bibliography><layout/></bibliography>
  </style>`;

  const parsed = parseCustomCslXml(xml, 'entities.csl');
  assert.equal(parsed.title, 'Review &lt;Critique&gt; \u2014 &amp; Notes');
  assert.equal(parsed.shortTitle, 'R&N');
});

test('SQLite migration v13 applies, enforces SHA-256 unique hash, rolls back cleanly, and re-applies', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-csl-mig-'));
  const dbPath = path.join(tmpDir, 'test.sqlite');
  const db = new DatabaseSync(dbPath);
  try {
    runMigrations(db, PROJECTS_DB_MIGRATIONS);

    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('custom_csl_styles', 'session_writing_goals')",
      )
      .all() as Array<{ name: string }>;
    assert.equal(tables.length, 2);

    db.prepare(
      `INSERT INTO custom_csl_styles (id, title, short_title, category, citation_mode, csl_xml, parsed_rules_json, content_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'custom:test',
      'Test Style',
      'TEST',
      'custom',
      'author-date',
      '<style/>',
      '{}',
      'hash123',
      1700000000000,
    );

    // Duplicate content_hash must fail UNIQUE constraint
    assert.throws(() => {
      db.prepare(
        `INSERT INTO custom_csl_styles (id, title, short_title, category, citation_mode, csl_xml, parsed_rules_json, content_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        'custom:test-2',
        'Test 2',
        'T2',
        'custom',
        'author-date',
        '<style/>',
        '{}',
        'hash123',
        1700000000001,
      );
    });

    // Roll back v13 and verify clean teardown
    const v13 = PROJECTS_DB_MIGRATIONS.find((m) => m.version === 13);
    assert.ok(v13 && v13.down);
    v13.down(db);

    const afterDown = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('custom_csl_styles', 'session_writing_goals')",
      )
      .all();
    assert.equal(afterDown.length, 0);

    // Re-apply cleanly
    v13.up(db);
    const afterReapply = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('custom_csl_styles', 'session_writing_goals')",
      )
      .all();
    assert.equal(afterReapply.length, 2);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
