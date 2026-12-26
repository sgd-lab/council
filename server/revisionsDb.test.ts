import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  closeRevisionsDb,
  deleteCouncilRevisions,
  getReportRevisionById,
  getRevisionsDb,
  listReportRevisionMeta,
  listReportRevisions,
  resolveRevisionSnapshot,
  saveReportRevisionSnapshot,
  setRevisionsDbPathForTests,
} from './revisionsDb';

describe('revisionsDb — SQLite WAL Revision Snapshots', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-rev-test-'));
    dbPath = path.join(tmpDir, 'revisions.db');
    setRevisionsDbPathForTests(dbPath);
  });

  afterEach(() => {
    closeRevisionsDb();
    setRevisionsDbPathForTests(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('saves immutable snapshots, lists newest-first, fetches by id, and cleans up on delete', () => {
    const s1 = saveReportRevisionSnapshot({
      councilId: 'c-1',
      revision: 1,
      markdown: '# Draft 1\n\nInitial synthesis prose.',
      label: 'Initial Synthesis',
      author: 'coordinator',
      summary: 'First complete draft',
    });
    const s2 = saveReportRevisionSnapshot({
      councilId: 'c-1',
      revision: 2,
      markdown: '# Draft 2\n\nUpdated synthesis prose with verified numbers and caveats.',
      label: 'Post-Remediation',
      author: 'author-1',
    });
    saveReportRevisionSnapshot({
      councilId: 'c-2',
      revision: 1,
      markdown: '# Other Session',
      label: 'Other',
      author: 'user',
    });

    assert.equal(s1.wordCount, 6);
    assert.equal(s2.wordCount, 11);

    const list = listReportRevisions('c-1');
    assert.equal(list.length, 2);
    assert.equal(list[0].id, s2.id);
    assert.equal(list[1].id, s1.id);

    const fetched = getReportRevisionById('c-1', s1.id);
    assert.ok(fetched?.markdown.includes('Initial synthesis prose.'));
    assert.equal(fetched?.summary, 'First complete draft');

    assert.equal(getReportRevisionById('c-2', s1.id), null);

    const deletedCount = deleteCouncilRevisions('c-1');
    assert.equal(deletedCount, 2);
    assert.deepEqual(listReportRevisions('c-1'), []);
    assert.equal(listReportRevisions('c-2').length, 1);
  });

  it('uses covering metadata index for metadata listing and composite index for resolveRevisionSnapshot', () => {
    const s1 = saveReportRevisionSnapshot({
      councilId: 'c-idx',
      revision: 1,
      markdown: '# Rev 1\n\n' + 'Body content '.repeat(500),
      label: 'Draft 1',
      author: 'coordinator',
      summary: 'Summary 1',
    });
    const s2 = saveReportRevisionSnapshot({
      councilId: 'c-idx',
      revision: 2,
      markdown: '# Rev 2\n\n' + 'Updated content '.repeat(500),
      label: 'Draft 2',
      author: 'author-1',
      summary: 'Summary 2',
    });

    const metaList = listReportRevisionMeta('c-idx', 100);
    assert.equal(metaList.length, 2);
    assert.equal(metaList[0].id, s2.id);
    assert.equal(metaList[1].id, s1.id);
    assert.equal('markdown' in metaList[0], false);

    const optMetaList = listReportRevisions('c-idx', 100, { includeMarkdown: false });
    assert.equal(optMetaList.length, 2);
    assert.equal(optMetaList[0].id, s2.id);
    assert.equal(optMetaList[0].markdown, '');

    // Default listReportRevisions still returns full markdown for backwards compatibility
    const fullList = listReportRevisions('c-idx', 100);
    assert.equal(fullList.length, 2);
    assert.ok(fullList[0].markdown.includes('# Rev 2'));
    assert.ok(fullList[1].markdown.includes('# Rev 1'));

    const resolved = resolveRevisionSnapshot('c-idx', 1);
    assert.equal(resolved?.id, s1.id);

    const db = getRevisionsDb();
    const metaPlan = db
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT id, council_id, revision, label, author, word_count, summary, created_at
         FROM report_revisions
         WHERE council_id = ?
         ORDER BY created_at DESC, revision DESC, rowid DESC
         LIMIT ?`,
      )
      .all('c-idx', 100) as Array<{ detail: string }>;
    assert.ok(
      metaPlan.some((r) => /COVERING INDEX idx_report_revisions_council_meta/i.test(r.detail)),
      `Expected COVERING INDEX idx_report_revisions_council_meta, got: ${JSON.stringify(metaPlan)}`,
    );

    const resolvePlan = db
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT id, council_id, revision, markdown, label, author, word_count, summary, created_at
         FROM report_revisions
         WHERE council_id = ? AND revision = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT 1`,
      )
      .all('c-idx', 1) as Array<{ detail: string }>;
    assert.ok(
      resolvePlan.some((r) => /idx_report_revisions_council_rev_created/i.test(r.detail)),
      `Expected idx_report_revisions_council_rev_created, got: ${JSON.stringify(resolvePlan)}`,
    );
  });
});
