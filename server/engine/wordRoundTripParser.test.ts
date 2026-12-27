import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { DatabaseSync } from 'node:sqlite';
import type { CouncilSession, EvidenceRecord } from '../../src/council/types';
import { PROJECTS_DB_MIGRATIONS, runMigrations } from '../dbMigrations';
import { buildZipArchive, extractZipArchive } from '../zipArchive';
import { exportReportToDocxBuffer } from '../docxExporter';
import {
  decodeXmlEntities,
  parseCouncilCitationMarker,
  parseWordRoundTripDocx,
} from './wordRoundTripParser';
import {
  applyAcceptedEditsToMarkdown,
  extractSuggestedReplacementFromComment,
  generateResponseLetterDocxBuffer,
  generateResponseLetterMarkdown,
  importSupervisorDocx,
  triageRoundTripItemDeterministic,
} from './roundTripTasks';
import {
  closeProjectsDb,
  setProjectsDbPathForTests,
} from '../projectsDb';
import {
  listRoundTripImportsBySession,
  listRoundTripItemsByImport,
  updateRoundTripItem,
} from '../roundTripDb';
import { createRoundTripRouter } from '../routes/roundTripRoutes';
import { createCouncilSession, removeCouncilSession } from '../councilEngine';

function buildSyntheticSupervisorDocx(): Buffer {
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>1. Introduction</w:t></w:r>
    </w:p>
    <w:p>
      <w:commentRangeStart w:id="1"/>
      <w:r><w:t xml:space="preserve">Sleep restriction impairs working memory across clinical cohorts </w:t></w:r>
      <w:bookmarkStart w:id="10" w:name="council-cite:doc-sleep-01:4"/>
      <w:r><w:t>(Smith et al., 2023)</w:t></w:r>
      <w:bookmarkEnd w:id="10"/>
      <w:commentRangeEnd w:id="1"/>
      <w:r><w:commentReference w:id="1"/></w:r>
      <w:r><w:t>.</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:lastRenderedPageBreak/></w:r>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>2. Methods</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t xml:space="preserve">Participants completed a </w:t></w:r>
      <w:del w:id="20" w:author="Dr. Elena Rivera" w:date="2026-12-20T10:00:00Z">
        <w:r><w:delText>very brief and preliminary</w:delText></w:r>
      </w:del>
      <w:ins w:id="21" w:author="Dr. Elena Rivera" w:date="2026-12-20T10:01:00Z">
        <w:r><w:t>standardized 14-day ambulatory</w:t></w:r>
      </w:ins>
      <w:r><w:t xml:space="preserve"> actigraphy protocol </w:t></w:r>
      <w:hyperlink r:id="rIdCite2">
        <w:r><w:t>(Patel &amp; Lee, 2024)</w:t></w:r>
      </w:hyperlink>
      <w:r><w:t>.</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:br w:type="page"/></w:r>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>3. Discussion</w:t></w:r>
    </w:p>
    <w:p>
      <w:commentRangeStart w:id="2"/>
      <w:r><w:t>We excluded shift workers from the primary regression model.</w:t></w:r>
      <w:commentRangeEnd w:id="2"/>
      <w:r><w:commentReference w:id="2"/></w:r>
    </w:p>
    <w:p>
      <w:commentRangeStart w:id="3"/>
      <w:r><w:t>The effect size was huge and obviously conclusive.</w:t></w:r>
      <w:commentRangeEnd w:id="3"/>
      <w:r><w:commentReference w:id="3"/></w:r>
    </w:p>
  </w:body>
</w:document>`;

  const commentsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:comment w:id="1" w:author="Dr. Elena Rivera" w:initials="ER" w:date="2026-12-20T09:50:00Z">
    <w:p><w:r><w:t>Citation needed: please add a second primary neuroimaging study to support this claim.</w:t></w:r></w:p>
  </w:comment>
  <w:comment w:id="2" w:author="Prof. Marcus Chen" w:initials="MC" w:date="2026-12-20T11:15:00Z">
    <w:p><w:r><w:t>Why did you exclude shift workers instead of modeling shift status as a covariate?</w:t></w:r></w:p>
  </w:comment>
  <w:comment w:id="3" w:author="Dr. Elena Rivera" w:initials="ER" w:date="2026-12-20T11:20:00Z">
    <w:p><w:r><w:t>Too strong — rephrase to "The observed effect size was moderate and consistent across subgroups."</w:t></w:r></w:p>
  </w:comment>
</w:comments>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdCite2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="council-cite:doc-actigraphy-02:11" TargetMode="External"/>
</Relationships>`;

  const footnotesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:footnote w:id="1">
    <w:p>
      <w:r><w:t xml:space="preserve">Footnote note referencing </w:t></w:r>
      <w:bookmarkStart w:id="50" w:name="council-cite:doc-fn-03:7"/>
      <w:r><w:t>(Kim, 2022)</w:t></w:r>
      <w:bookmarkEnd w:id="50"/>
    </w:p>
  </w:footnote>
</w:footnotes>`;

  return buildZipArchive([
    { name: 'word/document.xml', data: Buffer.from(documentXml, 'utf8') },
    { name: 'word/comments.xml', data: Buffer.from(commentsXml, 'utf8') },
    { name: 'word/_rels/document.xml.rels', data: Buffer.from(relsXml, 'utf8') },
    { name: 'word/footnotes.xml', data: Buffer.from(footnotesXml, 'utf8') },
  ]);
}

test('parseCouncilCitationMarker and decodeXmlEntities handle standard & sanitized markers safely', () => {
  assert.deepEqual(parseCouncilCitationMarker('council-cite:doc-123:14'), {
    rawMarker: 'council-cite:doc-123:14',
    docId: 'doc-123',
    page: 14,
  });
  assert.deepEqual(parseCouncilCitationMarker('council-cite:doc-123:14:2'), {
    rawMarker: 'council-cite:doc-123:14:2',
    docId: 'doc-123',
    page: 14,
  });
  assert.deepEqual(parseCouncilCitationMarker('council_cite__doc_abc__9'), {
    rawMarker: 'council_cite__doc_abc__9',
    docId: 'doc_abc',
    page: 9,
  });
  assert.equal(parseCouncilCitationMarker('random-bookmark'), null);
  assert.equal(decodeXmlEntities('Patel &amp; Lee &lt;2024&gt; &#x2014; &quot;OK&quot;'), 'Patel & Lee <2024> — "OK"');
});

test('parseWordRoundTripDocx extracts <w:ins>, <w:del>, anchored <w:comment>, page breaks, footnotes & citation bookmarks losslessly', () => {
  const docxBuffer = buildSyntheticSupervisorDocx();
  const parsed = parseWordRoundTripDocx(docxBuffer);

  assert.equal(parsed.estimatedPages, 3);
  assert.equal(parsed.footnoteCount, 1);

  const comments = parsed.changes.filter((c) => c.kind === 'comment');
  const insertions = parsed.changes.filter((c) => c.kind === 'insertion');
  const deletions = parsed.changes.filter((c) => c.kind === 'deletion');

  assert.equal(comments.length, 3);
  assert.equal(insertions.length, 1);
  assert.equal(deletions.length, 1);

  // Comment 1 on page 1 under Introduction with preserved bookmark citation
  assert.equal(comments[0].author, 'Dr. Elena Rivera');
  assert.equal(comments[0].pageRef, 'p. 1');
  assert.equal(comments[0].sectionHeading, '1. Introduction');
  assert.ok(comments[0].anchorText.includes('Sleep restriction impairs working memory'));
  assert.equal(comments[0].preservedCitations.length, 1);
  assert.equal(comments[0].preservedCitations[0].docId, 'doc-sleep-01');
  assert.equal(comments[0].preservedCitations[0].page, 4);
  assert.equal(comments[0].preservedCitations[0].source, 'bookmark');

  // Tracked deletion & insertion on page 2 under Methods with preserved hyperlink citation
  assert.equal(deletions[0].pageRef, 'p. 2');
  assert.equal(deletions[0].sectionHeading, '2. Methods');
  assert.equal(deletions[0].anchorText, 'very brief and preliminary');
  assert.equal(insertions[0].pageRef, 'p. 2');
  assert.equal(insertions[0].proposedText, 'standardized 14-day ambulatory');
  assert.ok(
    insertions[0].preservedCitations.some(
      (c) => c.docId === 'doc-actigraphy-02' && c.page === 11 && c.source === 'hyperlink',
    ),
  );

  // Comments 2 & 3 on page 3 under Discussion
  assert.equal(comments[1].pageRef, 'p. 3');
  assert.equal(comments[1].sectionHeading, '3. Discussion');
  assert.equal(comments[1].author, 'Prof. Marcus Chen');
  assert.equal(comments[2].pageRef, 'p. 3');

  // Footnote citation bookmark also preserved -> 3 total preserved citations, 100% rate
  assert.equal(parsed.allPreservedCitations.length, 3);
  assert.equal(parsed.citationPreservationPct, 100);
  assert.deepEqual(parsed.reviewers.sort(), ['Dr. Elena Rivera', 'Prof. Marcus Chen']);
});

test('exportReportToDocxBuffer embeds council-cite bookmarks that round-trip with 100% preservation', async () => {
  const evidence: EvidenceRecord[] = [
    {
      id: 'ev-1',
      provider: 'openalex',
      query: 'sleep working memory',
      title: 'Sleep Deprivation and Working Memory',
      url: 'https://example.org/sleep',
      rawSnippet: 'Working memory accuracy dropped by 18%.',
      extractedFacts: ['Working memory accuracy dropped by 18%.'],
      retrievedBy: 'scout-1',
      retrievedAt: '2026-12-20T00:00:00Z',
      authors: ['Alice Smith', 'Bob Kumar'],
      publicationYear: 2023,
      vaultDocId: 'vault-doc-101',
      vaultPageNumber: 12,
    },
    {
      id: 'ev-2',
      provider: 'openalex',
      query: 'ambulatory actigraphy',
      title: 'Ambulatory Actigraphy Standards',
      url: 'https://example.org/actigraphy',
      rawSnippet: '14-day actigraphy yields stable circadian estimates.',
      extractedFacts: ['14-day actigraphy yields stable circadian estimates.'],
      retrievedBy: 'scout-1',
      retrievedAt: '2026-12-20T00:00:00Z',
      authors: ['Priya Patel'],
      publicationYear: 2024,
      vaultDocId: 'vault-doc-202',
      vaultPageNumber: 7,
    },
  ];

  const mockSession: Pick<CouncilSession, 'title' | 'report' | 'evidence'> = {
    title: 'Circadian Memory Synthesis',
    evidence,
    report: {
      title: 'Circadian Memory Synthesis',
      markdown: [
        '# Circadian Memory Synthesis',
        '',
        '## Introduction',
        'Acute sleep restriction degrades working memory accuracy [ev-1].',
        '',
        '## Methods',
        'Both ambulatory actigraphy and repeated recall tasks were analyzed [ev-1, ev-2].',
      ].join('\n'),
      revision: 1,
      updatedAt: new Date().toISOString(),
    } as CouncilSession['report'],
  };

  const exportedBuffer = await exportReportToDocxBuffer(mockSession, 'apa', {
    includeReferences: true,
  });

  const parsed = parseWordRoundTripDocx(exportedBuffer, { evidence });
  assert.ok(parsed.allPreservedCitations.length >= 2);
  assert.equal(parsed.citationPreservationPct, 100);
  assert.ok(
    parsed.allPreservedCitations.some(
      (c) => c.docId === 'vault-doc-101' && c.page === 12 && c.source === 'bookmark',
    ),
  );
  assert.ok(
    parsed.allPreservedCitations.some(
      (c) => c.docId === 'vault-doc-202' && c.page === 7 && c.source === 'bookmark',
    ),
  );
});

test('triageRoundTripItemDeterministic classifies find_evidence, accept, and answer accurately', () => {
  const evTriage = triageRoundTripItemDeterministic({
    kind: 'comment',
    commentText: 'Citation needed: can you verify this claim with empirical evidence?',
    proposedText: '',
    anchorText: 'Sleep improves consolidation.',
  });
  assert.equal(evTriage.actionType, 'find_evidence');

  const insTriage = triageRoundTripItemDeterministic({
    kind: 'insertion',
    commentText: 'Inserted text: "standardized"',
    proposedText: 'standardized',
    anchorText: 'protocol',
  });
  assert.equal(insTriage.actionType, 'accept');

  const copyeditTriage = triageRoundTripItemDeterministic({
    kind: 'comment',
    commentText: 'Typo — rephrase to "moderate effect across subgroups".',
    proposedText: '',
    anchorText: 'huge effect',
  });
  assert.equal(copyeditTriage.actionType, 'accept');
  assert.equal(
    extractSuggestedReplacementFromComment(
      'Too strong — rephrase to "The observed effect size was moderate."',
    ),
    'The observed effect size was moderate.',
  );

  const questionTriage = triageRoundTripItemDeterministic({
    kind: 'comment',
    commentText: 'Why did you exclude shift workers instead of modeling shift status as a covariate?',
    proposedText: '',
    anchorText: 'We excluded shift workers.',
  });
  assert.equal(questionTriage.actionType, 'answer');
});

test('applyAcceptedEditsToMarkdown preserves inline citation tokens across deletions, insertions, and comment replacements', () => {
  const draft = [
    '# Manuscript',
    '',
    '## 1. Introduction',
    'Sleep restriction impairs working memory across clinical cohorts [ev-1].',
    '',
    '## 2. Methods',
    'Participants completed a very brief and preliminary actigraphy protocol [ev-2].',
    '',
    '## 3. Discussion',
    'The effect size was huge and obviously conclusive [ev-1, ev-2].',
  ].join('\n');

  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    runMigrations(db, PROJECTS_DB_MIGRATIONS);

    const { importRecord, items } = importSupervisorDocx({
      sessionId: 'sess-apply-test',
      filename: 'supervisor-v1.docx',
      buffer: buildSyntheticSupervisorDocx(),
      dbOverride: db,
    });

    assert.equal(items.length, 5);

    // Accept the deletion, insertion, and copyedit comment
    const updatedItems = items.map((item) => {
      if (item.kind === 'deletion' || item.kind === 'insertion') {
        return { ...item, status: 'accepted' as const };
      }
      if (item.commentText.includes('Too strong')) {
        return { ...item, status: 'accepted' as const };
      }
      return item;
    });

    const applied = applyAcceptedEditsToMarkdown(draft, updatedItems);
    assert.equal(applied.appliedItemIds.length, 3);
    assert.ok(!applied.markdown.includes('very brief and preliminary'));
    assert.ok(applied.markdown.includes('standardized 14-day ambulatory'));
    assert.ok(
      applied.markdown.includes(
        'The observed effect size was moderate and consistent across subgroups [ev-1, ev-2].',
      ),
    );
    // CRITICAL: Inline Council citation tokens MUST NEVER be stripped!
    assert.ok(applied.markdown.includes('[ev-1]'));
    assert.ok(applied.markdown.includes('[ev-2]'));
    assert.ok(applied.markdown.includes('[ev-1, ev-2]'));
    assert.ok(applied.preservedCitationsRetained >= 1);

    // Response Letter generation (Markdown + valid DOCX ZIP)
    const enrichedItems = updatedItems.map((it) =>
      it.actionType === 'find_evidence'
        ? {
            ...it,
            status: 'resolved' as const,
            responseText: 'Added corroborating neuroimaging trial from the Vault.',
            linkedEvidence: [
              {
                docId: 'vault-neuro-99',
                title: 'Prefrontal Activation Under Sleep Loss',
                citationLabel: 'Nguyen et al., 2024',
                page: 5,
                excerpt: 'DLPFC activation declined significantly after 24h sleep restriction.',
                doi: '10.1000/neuro.2024.99',
              },
            ],
          }
        : it,
    );

    const mdLetter = generateResponseLetterMarkdown(importRecord, enrichedItems, {
      addressee: 'Dear Dr. Rivera and Prof. Chen,',
      manuscriptTitle: 'Circadian Memory Synthesis',
    });
    assert.equal(mdLetter.itemCount, 5);
    assert.ok(mdLetter.markdown.includes('# Point-by-Point Response Letter'));
    assert.ok(mdLetter.markdown.includes('Dear Dr. Rivera and Prof. Chen,'));
    assert.ok(mdLetter.markdown.includes('## p. 1 — 1. Introduction'));
    assert.ok(mdLetter.markdown.includes('## p. 2 — 2. Methods'));
    assert.ok(mdLetter.markdown.includes('## p. 3 — 3. Discussion'));
    assert.ok(mdLetter.markdown.includes('Nguyen et al., 2024'));
    assert.ok(mdLetter.markdown.includes('10.1000/neuro.2024.99'));
  } finally {
    db.close();
  }
});

test('generateResponseLetterDocxBuffer emits a valid .docx ZIP archive containing reviewer quotes and replies', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    runMigrations(db, PROJECTS_DB_MIGRATIONS);

    const { importRecord, items } = importSupervisorDocx({
      sessionId: 'sess-docx-letter',
      filename: 'thesis-ch2.docx',
      buffer: buildSyntheticSupervisorDocx(),
      dbOverride: db,
    });

    const out = await generateResponseLetterDocxBuffer(importRecord, items, {
      manuscriptTitle: 'Thesis Chapter 2',
    });

    assert.ok(Buffer.isBuffer(out.buffer));
    assert.ok(out.buffer.length > 1000);
    assert.equal(out.buffer[0], 0x50); // 'P'
    assert.equal(out.buffer[1], 0x4b); // 'K'
    assert.ok(out.filename.endsWith('.docx'));

    const entries = extractZipArchive(out.buffer);
    let docData: Buffer | undefined;
    for (const [entryName, data] of entries.entries()) {
      if (entryName.toLowerCase() === 'word/document.xml') {
        docData = data;
        break;
      }
    }
    assert.ok(docData, 'Response letter DOCX must contain word/document.xml');
    const xml = docData.toString('utf8');
    assert.ok(xml.includes('Point-by-Point Response Letter'));
    assert.ok(xml.includes('Dr. Elena Rivera'));
    assert.ok(xml.includes('Prof. Marcus Chen'));
  } finally {
    db.close();
  }
});

test('Express /api/roundtrip endpoints support multipart upload, list, item patch, and response letter export', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-rt-route-'));
  const dbPath = path.join(tmpDir, 'projects.db');
  setProjectsDbPathForTests(dbPath);

  const app = express();
  app.use(express.json());
  app.use('/api/roundtrip', createRoundTripRouter());

  const server = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  const seeded = createCouncilSession({
    title: 'Round-trip HTTP test session',
    researchBrief: 'Test brief',
    autoRun: false,
    skipPresetWorkers: true,
  });
  const httpSessionId = seeded.id;

  try {
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}/api/roundtrip`;

    // 0. Nonexistent session must be rejected with 404 (no orphan imports)
    const docxBuf = buildSyntheticSupervisorDocx();
    const orphanForm = new FormData();
    orphanForm.append('sessionId', 'nonexistent-session-xyz');
    orphanForm.append(
      'file',
      new Blob([new Uint8Array(docxBuf)], {
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      }),
      'orphan.docx',
    );
    const orphanRes = await fetch(`${baseUrl}/import`, { method: 'POST', body: orphanForm });
    assert.equal(orphanRes.status, 404);

    // 1. Multipart upload of synthetic .docx
    const form = new FormData();
    form.append('sessionId', httpSessionId);
    form.append(
      'file',
      new Blob([new Uint8Array(docxBuf)], {
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      }),
      'supervisor-feedback.docx',
    );

    const importRes = await fetch(`${baseUrl}/import`, { method: 'POST', body: form });
    assert.equal(importRes.status, 201);
    const importJson = (await importRes.json()) as {
      ok: boolean;
      importRecord: { id: string; summary: { trackedChangesCount: number; commentsCount: number; citationPreservationPct: number } };
      items: Array<{ id: string; actionType: string }>;
    };
    assert.equal(importJson.ok, true);
    assert.equal(importJson.importRecord.summary.trackedChangesCount, 2);
    assert.equal(importJson.importRecord.summary.commentsCount, 3);
    assert.equal(importJson.importRecord.summary.citationPreservationPct, 100);

    // 2. GET /api/roundtrip/:sessionId
    const listRes = await fetch(`${baseUrl}/${httpSessionId}`);
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as {
      ok: boolean;
      imports: Array<{ id: string }>;
      items: Array<{ id: string }>;
    };
    assert.equal(listJson.imports.length, 1);
    assert.equal(listJson.items.length, 5);

    // 3. PATCH /api/roundtrip/item/:itemId
    const targetItemId = importJson.items[0].id;
    const patchRes = await fetch(`${baseUrl}/item/${targetItemId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        status: 'answered',
        responseText: 'We added the requested neuroimaging reference.',
      }),
    });
    assert.equal(patchRes.status, 200);
    const patchJson = (await patchRes.json()) as {
      ok: boolean;
      item: { status: string; responseText: string };
    };
    assert.equal(patchJson.item.status, 'answered');
    assert.equal(patchJson.item.responseText, 'We added the requested neuroimaging reference.');

    // Verify SQLite persistence directly
    const dbImports = listRoundTripImportsBySession(httpSessionId);
    assert.equal(dbImports.length, 1);
    const dbItems = listRoundTripItemsByImport(importJson.importRecord.id);
    assert.equal(dbItems.find((i) => i.id === targetItemId)?.status, 'answered');
    updateRoundTripItem(targetItemId, { status: 'resolved' });

    // 4. POST /api/roundtrip/:importId/response-letter (md & docx)
    const mdRes = await fetch(`${baseUrl}/${importJson.importRecord.id}/response-letter`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'md' }),
    });
    assert.equal(mdRes.status, 200);
    const mdJson = (await mdRes.json()) as { ok: boolean; markdown: string };
    assert.ok(mdJson.markdown.includes('We added the requested neuroimaging reference.'));

    const docxRes = await fetch(`${baseUrl}/${importJson.importRecord.id}/response-letter`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'docx' }),
    });
    assert.equal(docxRes.status, 200);
    assert.ok(
      (docxRes.headers.get('content-type') ?? '').includes('wordprocessingml.document'),
    );
    const returnedDocx = Buffer.from(await docxRes.arrayBuffer());
    assert.equal(returnedDocx[0], 0x50);
    assert.equal(returnedDocx[1], 0x4b);

    // 5. Reject non-.docx file cleanly
    const badForm = new FormData();
    badForm.append('sessionId', httpSessionId);
    badForm.append('file', new Blob(['not a docx'], { type: 'text/plain' }), 'notes.txt');
    const badRes = await fetch(`${baseUrl}/import`, { method: 'POST', body: badForm });
    assert.equal(badRes.status, 400);
  } finally {
    removeCouncilSession(httpSessionId);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeProjectsDb();
    setProjectsDbPathForTests(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('wordRoundTripParser prebuilt evidence index preserves retracted filtering, no-year ordering, bookmark sanitization, and per-paragraph comment citations', () => {
  const evidence: EvidenceRecord[] = [
    {
      id: 'ev-retracted',
      provider: 'openalex',
      query: 'q',
      title: 'Retracted Smith paper',
      url: 'https://example.org/r',
      rawSnippet: 'retracted',
      extractedFacts: [],
      retrievedBy: 'scout',
      retrievedAt: '2026-01-01T00:00:00Z',
      authors: ['Jane Smith'],
      publicationYear: 2023,
      isRetracted: true,
    },
    {
      id: 'ev-noyear',
      provider: 'openalex',
      query: 'q',
      title: 'Undated Smithson foundational study',
      url: 'https://example.org/ny',
      rawSnippet: 'undated',
      extractedFacts: [],
      retrievedBy: 'scout',
      retrievedAt: '2026-01-01T00:00:00Z',
      authors: ['Alex Smithson'],
      vaultDocId: 'vault-smithson-01',
      vaultPageNumber: 3,
    },
    {
      id: 'ev-2023',
      provider: 'openalex',
      query: 'q',
      title: 'Dated Smith trial',
      url: 'https://example.org/2023',
      rawSnippet: 'dated',
      extractedFacts: [],
      retrievedBy: 'scout',
      retrievedAt: '2026-01-01T00:00:00Z',
      authors: ['Alice Smith'],
      publicationYear: 2023,
      vaultDocId: 'vault-smith-23',
      vaultPageNumber: 9,
    },
  ];

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:commentRangeStart w:id="1"/>
      <w:r><w:t>First paragraph cites (Smith et al., 2023) and [2] with </w:t></w:r>
      <w:bookmarkStart w:id="10" w:name="council_cite__vault_smith_23__9"/>
      <w:r><w:t>(Smith, 2023)</w:t></w:r>
      <w:bookmarkEnd w:id="10"/>
      <w:commentRangeEnd w:id="1"/>
      <w:r><w:commentReference w:id="1"/></w:r>
    </w:p>
    <w:p>
      <w:commentRangeStart w:id="2"/>
      <w:r><w:t>Second paragraph cites [ev-2023] only.</w:t></w:r>
      <w:commentRangeEnd w:id="2"/>
      <w:r><w:commentReference w:id="2"/></w:r>
    </w:p>
  </w:body>
</w:document>`;

  const commentsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:comment w:id="1" w:author="Reviewer A" w:date="2026-12-20T09:00:00Z">
    <w:p><w:r><w:t>Check citation 1</w:t></w:r></w:p>
  </w:comment>
  <w:comment w:id="2" w:author="Reviewer B" w:date="2026-12-20T09:05:00Z">
    <w:p><w:r><w:t>Check citation 2</w:t></w:r></w:p>
  </w:comment>
</w:comments>`;

  const buf = buildZipArchive([
    { name: 'word/document.xml', data: Buffer.from(documentXml, 'utf8') },
    { name: 'word/comments.xml', data: Buffer.from(commentsXml, 'utf8') },
  ]);

  const parsed = parseWordRoundTripDocx(buf, { evidence });
  assert.equal(parsed.changes.length, 2);

  // Comment 1 gets bookmark (resolved to vault-smith-23) + fallback author-year (matches earlier undated Smithson, ignoring retracted!) + bracket [2] (2nd active = ev-2023)
  const c1 = parsed.changes[0];
  assert.ok(c1.preservedCitations.some((c) => c.source === 'bookmark' && c.docId === 'vault-smith-23'));
  assert.ok(c1.preservedCitations.some((c) => c.source === 'fallback_author_year' && c.evidenceId === 'ev-noyear'));
  assert.ok(c1.preservedCitations.some((c) => c.source === 'fallback_bracket' && c.evidenceId === 'ev-2023'));

  // Comment 2 only gets paragraph 2 citations (not leaked from paragraph 1)
  const c2 = parsed.changes[1];
  assert.equal(c2.preservedCitations.length, 1);
  assert.equal(c2.preservedCitations[0].evidenceId, 'ev-2023');
});

test('roundTripDb.updateRoundTripItem SQL GROUP BY summary matches full recompute across status and actionType transitions', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    runMigrations(db, PROJECTS_DB_MIGRATIONS);

    const { importRecord, items } = importSupervisorDocx({
      sessionId: 'sess-sql-agg',
      filename: 'agg-test.docx',
      buffer: buildSyntheticSupervisorDocx(),
      dbOverride: db,
    });

    const u1 = updateRoundTripItem(items[0].id, { status: 'accepted', actionType: 'accept' }, db);
    const u2 = updateRoundTripItem(items[1].id, { status: 'rejected', actionType: 'reject' }, db);
    const u3 = updateRoundTripItem(items[2].id, { status: 'answered', actionType: 'answer', responseText: 'Clarified.' }, db);
    assert.ok(u1 && u2 && u3);

    const freshItems = listRoundTripItemsByImport(importRecord.id, db);
    const expectedStatus: Record<string, number> = { open: 0, accepted: 0, rejected: 0, answered: 0, resolved: 0, applied: 0 };
    const expectedAction: Record<string, number> = { accept: 0, reject: 0, answer: 0, find_evidence: 0 };
    for (const it of freshItems) {
      expectedStatus[it.status] += 1;
      expectedAction[it.actionType] += 1;
    }

    assert.deepEqual(u3.summary.countsByStatus, expectedStatus);
    assert.deepEqual(u3.summary.countsByAction, expectedAction);
    assert.equal(u3.summary.totalItems, freshItems.length);
    assert.equal(u3.summary.trackedChangesCount, 2);
    assert.equal(u3.summary.commentsCount, 3);
    assert.deepEqual(u3.summary.reviewers.slice().sort(), ['Dr. Elena Rivera', 'Prof. Marcus Chen']);
  } finally {
    db.close();
  }
});
