import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  closeRevisionsDb,
  deleteCouncilRevisions,
  getReportRevisionById,
  listReportRevisions,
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
});
