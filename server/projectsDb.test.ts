import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PROJECTS_DB_MIGRATIONS, rollbackMigrations, runMigrations } from './dbMigrations';
import {
  addProjectChapter,
  ChapterHashConflictError,
  clearFeatureCache,
  closeProjectsDb,
  computeContentSha256,
  countTextWords,
  createProject,
  deleteFeatureCacheEntry,
  deleteProject,
  deleteProjectChapter,
  findProjectsBySessionId,
  getFeatureCacheEntry,
  getFeatureCacheStats,
  getProjectById,
  getProjectChapterById,
  getProjectsDb,
  getProjectWithChapters,
  listProjectChapters,
  listProjects,
  pruneFeatureCache,
  putFeatureCacheEntry,
  reorderProjectChapters,
  setProjectsDbPathForTests,
  updateChapterContentHashAtomic,
  updateProject,
  updateProjectChapter,
} from './projectsDb';

function withIsolatedProjectsDb(fn: () => void): void {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-projects-db-'));
  const dbPath = path.join(tmpDir, 'projects.db');
  setProjectsDbPathForTests(dbPath);
  try {
    fn();
  } finally {
    closeProjectsDb();
    setProjectsDbPathForTests(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test('PROJECTS_DB_MIGRATIONS creates tables, composite indexes, CHECK constraint, and rolls back cleanly', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    const result = runMigrations(db, PROJECTS_DB_MIGRATIONS);
    assert.deepEqual(result.applied, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
    assert.equal(result.toVersion, 13);

    const tables = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all() as Array<{ name: string }>
    ).map((r) => r.name);
    assert.ok(tables.includes('projects'));
    assert.ok(tables.includes('project_chapters'));
    assert.ok(tables.includes('scholarly_feature_cache'));
    assert.ok(tables.includes('novelty_analyses'));
    assert.ok(tables.includes('disagreement_analyses'));
    assert.ok(tables.includes('tracked_terms'));
    assert.ok(tables.includes('term_source_definitions'));
    assert.ok(tables.includes('draft_audits'));
    assert.ok(tables.includes('draft_audit_items'));
    assert.ok(tables.includes('draft_audit_sources'));
    assert.ok(tables.includes('library_notes'));
    assert.ok(tables.includes('library_shingle_index'));
    assert.ok(tables.includes('library_shingle_meta'));
    assert.ok(tables.includes('project_coherence_runs'));
    assert.ok(tables.includes('roundtrip_imports'));
    assert.ok(tables.includes('roundtrip_items'));
    assert.ok(tables.includes('writing_record_events'));
    assert.ok(tables.includes('meta_analysis_studies'));
    assert.ok(tables.includes('custom_csl_styles'));
    assert.ok(tables.includes('session_writing_goals'));

    const indexes = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as Array<{
        name: string;
      }>
    ).map((r) => r.name);
    assert.ok(indexes.includes('idx_project_chapters_project_order'));
    assert.ok(indexes.includes('idx_scholarly_feature_cache_feature_accessed'));
    assert.ok(indexes.includes('idx_novelty_analyses_session_created'));
    assert.ok(indexes.includes('idx_disagreement_analyses_session_created'));
    assert.ok(indexes.includes('idx_disagreement_analyses_claim_hash'));
    assert.ok(indexes.includes('idx_tracked_terms_session_term'));
    assert.ok(indexes.includes('idx_term_source_definitions_term_doc'));
    assert.ok(indexes.includes('idx_draft_audits_session_updated'));
    assert.ok(indexes.includes('idx_draft_audit_items_audit_verdict'));
    assert.ok(indexes.includes('idx_draft_audit_items_audit_order'));
    assert.ok(indexes.includes('idx_draft_audit_sources_audit_status'));
    assert.ok(indexes.includes('idx_library_shingle_fingerprint'));
    assert.ok(indexes.includes('idx_library_shingle_doc'));
    assert.ok(indexes.includes('idx_library_notes_session_created'));
    assert.ok(indexes.includes('idx_library_notes_doc_page'));
    assert.ok(indexes.includes('idx_project_coherence_runs_project_created'));
    assert.ok(indexes.includes('idx_project_coherence_runs_project_hash'));
    assert.ok(indexes.includes('idx_roundtrip_imports_session_created'));
    assert.ok(indexes.includes('idx_roundtrip_items_import_status'));
    assert.ok(indexes.includes('idx_writing_record_events_session_created'));
    assert.ok(indexes.includes('idx_writing_record_events_session_origin'));
    assert.ok(indexes.includes('idx_meta_analysis_studies_session_analysis'));
    assert.ok(indexes.includes('idx_meta_analysis_studies_session_confirmed'));

    // Enforce kind CHECK constraint
    assert.throws(() => {
      db.prepare(
        `INSERT INTO projects (id, title, kind, created_at, updated_at, metadata_json)
         VALUES ('p1', 'Bad Kind', 'invalid_kind', 1, 1, '{}')`,
      ).run();
    });

    // Enforce term compatibility CHECK constraint
    db.prepare(
      `INSERT INTO tracked_terms (id, session_id, term, canonical_definition, canonical_measure, locked_source_doc_id, updated_at)
       VALUES ('t1', 's1', 'resilience', 'def', 'CD-RISC', NULL, 1)`,
    ).run();
    assert.throws(() => {
      db.prepare(
        `INSERT INTO term_source_definitions (id, term_id, doc_id, citation_label, definition_text, measurement_instrument, compatibility, quote, page)
         VALUES ('d1', 't1', 'doc-1', 'Smith (2021)', 'def', 'BRS', 'invalid_compat', 'q', 1)`,
      ).run();
    });

    // Enforce draft_audit_items verdict CHECK constraint
    db.prepare(
      `INSERT INTO draft_audits (id, session_id, filename, content_hash, total_citations, completed_citations, status, created_at, updated_at)
       VALUES ('a1', 's1', 'draft.md', 'hash', 1, 0, 'pending', 1, 1)`,
    ).run();
    assert.throws(() => {
      db.prepare(
        `INSERT INTO draft_audit_items (id, audit_id, order_index, location_label, draft_sentence, raw_citation_text, verdict)
         VALUES ('ai1', 'a1', 0, 'Sec 1', 'Claim.', '(Smith, 2021)', 'invalid_verdict')`,
      ).run();
    });

    // Enforce library_notes tag CHECK constraint
    assert.throws(() => {
      db.prepare(
        `INSERT INTO library_notes (id, session_id, doc_id, page, tag, text, source_verbatim, created_at)
         VALUES ('n1', 's1', 'doc-1', 2, 'invalid_tag', 'Text', 'Verbatim', 1)`,
      ).run();
    });

    // Enforce roundtrip_items kind/action_type CHECK constraints
    db.prepare(
      `INSERT INTO roundtrip_imports (id, session_id, filename, reviewer_name, created_at, summary_json)
       VALUES ('rt1', 's1', 'review.docx', 'Dr. Chen', 1, '{}')`,
    ).run();
    assert.throws(() => {
      db.prepare(
        `INSERT INTO roundtrip_items (id, import_id, kind, action_type, status)
         VALUES ('rti1', 'rt1', 'invalid_kind', 'accept', 'open')`,
      ).run();
    });

    // Enforce writing_record_events origin CHECK constraint
    assert.throws(() => {
      db.prepare(
        `INSERT INTO writing_record_events (id, session_id, created_at, origin)
         VALUES ('wr1', 's1', 1, 'invalid_origin')`,
      ).run();
    });

    // Enforce meta_analysis_studies effect_metric CHECK constraint
    assert.throws(() => {
      db.prepare(
        `INSERT INTO meta_analysis_studies (id, session_id, analysis_name, effect_metric, study_label)
         VALUES ('ms1', 's1', 'Primary', 'invalid_metric', 'Smith 2023')`,
      ).run();
    });

    // Rollback cleanly to version 0
    const rolledBack = rollbackMigrations(db, PROJECTS_DB_MIGRATIONS, 0);
    assert.deepEqual(rolledBack.rolledBack, [13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    assert.equal(rolledBack.toVersion, 0);
    const tablesAfter = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all() as Array<{ name: string }>
    ).map((r) => r.name);
    assert.ok(!tablesAfter.includes('projects'));
    assert.ok(!tablesAfter.includes('project_chapters'));
    assert.ok(!tablesAfter.includes('scholarly_feature_cache'));
    assert.ok(!tablesAfter.includes('novelty_analyses'));
    assert.ok(!tablesAfter.includes('disagreement_analyses'));
    assert.ok(!tablesAfter.includes('tracked_terms'));
    assert.ok(!tablesAfter.includes('term_source_definitions'));
    assert.ok(!tablesAfter.includes('draft_audits'));
    assert.ok(!tablesAfter.includes('draft_audit_items'));
    assert.ok(!tablesAfter.includes('draft_audit_sources'));
    assert.ok(!tablesAfter.includes('library_notes'));
    assert.ok(!tablesAfter.includes('library_shingle_index'));
    assert.ok(!tablesAfter.includes('library_shingle_meta'));
    assert.ok(!tablesAfter.includes('project_coherence_runs'));
    assert.ok(!tablesAfter.includes('roundtrip_imports'));
    assert.ok(!tablesAfter.includes('roundtrip_items'));
    assert.ok(!tablesAfter.includes('writing_record_events'));
    assert.ok(!tablesAfter.includes('meta_analysis_studies'));
  } finally {
    db.close();
  }
});

test('project CRUD, metadata merge/replace, search & kind filtering', () => {
  withIsolatedProjectsDb(() => {
    const p1 = createProject({
      title: 'Neural Scaling Dissertation',
      kind: 'thesis',
      metadata: { advisor: 'Dr. Rivera', institution: 'MIT' },
    });
    const p2 = createProject({
      title: 'Meta-Analysis of Sleep Interventions',
      kind: 'systematic_review',
      metadata: { protocol: 'PRISMA-2020' },
    });

    assert.equal(p1.kind, 'thesis');
    assert.deepEqual(p1.metadata, { advisor: 'Dr. Rivera', institution: 'MIT' });
    assert.equal(getProjectById(p1.id)?.title, 'Neural Scaling Dissertation');

    // Filter by kind and search
    assert.equal(listProjects({ kind: 'thesis' }).length, 1);
    assert.equal(listProjects({ search: 'sleep' }).length, 1);
    assert.equal(listProjects().length, 2);

    // Default merge metadata
    const merged = updateProject(p1.id, {
      title: 'Neural Scaling PhD Thesis',
      metadata: { year: 2026 },
    });
    assert.ok(merged);
    assert.equal(merged.title, 'Neural Scaling PhD Thesis');
    assert.deepEqual(merged.metadata, {
      advisor: 'Dr. Rivera',
      institution: 'MIT',
      year: 2026,
    });

    // Replace metadata explicitly
    const replaced = updateProject(p2.id, {
      metadata: { version: 2 },
      replaceMetadata: true,
    });
    assert.deepEqual(replaced?.metadata, { version: 2 });
  });
});

test('chapter CRUD, insertion ordering, reordering validation, and cascade delete', () => {
  withIsolatedProjectsDb(() => {
    const project = createProject({ title: 'Quantum Error Correction Book', kind: 'book' });
    const c1 = addProjectChapter(project.id, {
      sessionId: 'sess-ch1',
      title: 'Chapter 1: Foundations',
      content: 'Stabilizer codes form the foundation of fault tolerance.',
    });
    const c2 = addProjectChapter(project.id, {
      sessionId: 'sess-ch2',
      title: 'Chapter 2: Surface Codes',
      content: 'Surface codes achieve high thresholds with local planar checks.',
    });
    const c3 = addProjectChapter(project.id, {
      sessionId: 'sess-ch3',
      title: 'Chapter 3: Decoding Algorithms',
      content: 'Minimum weight perfect matching decodes syndromes efficiently.',
    });

    assert.equal(c1.orderIndex, 0);
    assert.equal(c2.orderIndex, 1);
    assert.equal(c3.orderIndex, 2);
    assert.equal(c1.wordCount, countTextWords('Stabilizer codes form the foundation of fault tolerance.'));
    assert.equal(c1.contentHash, computeContentSha256('Stabilizer codes form the foundation of fault tolerance.'));

    // Insert at explicit index 1 shifts existing chapters cleanly
    const inserted = addProjectChapter(project.id, {
      sessionId: 'sess-intro',
      title: 'Interlude: Notation',
      orderIndex: 1,
      wordCount: 420,
    });
    const afterInsert = listProjectChapters(project.id);
    assert.deepEqual(
      afterInsert.map((c) => [c.id, c.orderIndex]),
      [
        [c1.id, 0],
        [inserted.id, 1],
        [c2.id, 2],
        [c3.id, 3],
      ],
    );

    // Reorder valid permutation
    const reordered = reorderProjectChapters(project.id, [c3.id, c1.id, inserted.id, c2.id]);
    assert.deepEqual(
      reordered.map((c) => [c.id, c.orderIndex]),
      [
        [c3.id, 0],
        [c1.id, 1],
        [inserted.id, 2],
        [c2.id, 3],
      ],
    );

    // Invalid permutations rejected without mutating DB
    assert.throws(() => reorderProjectChapters(project.id, [c3.id, c1.id]), /requires all/i);
    assert.throws(
      () => reorderProjectChapters(project.id, [c3.id, c3.id, inserted.id, c2.id]),
      /duplicate/i,
    );
    assert.deepEqual(
      listProjectChapters(project.id).map((c) => c.id),
      [c3.id, c1.id, inserted.id, c2.id],
    );

    // Session lookup + total word count
    const matches = findProjectsBySessionId('sess-ch2');
    assert.equal(matches.length, 1);
    assert.equal(matches[0].id, project.id);
    assert.ok(matches[0].chapters.some((c) => c.id === c2.id));

    const hydrated = getProjectWithChapters(project.id);
    assert.ok(hydrated);
    assert.equal(
      hydrated.totalWordCount,
      c1.wordCount + c2.wordCount + c3.wordCount + 420,
    );

    // Delete single chapter compacts order_index
    assert.equal(deleteProjectChapter(project.id, inserted.id), true);
    assert.deepEqual(
      listProjectChapters(project.id).map((c) => [c.id, c.orderIndex]),
      [
        [c3.id, 0],
        [c1.id, 1],
        [c2.id, 2],
      ],
    );

    // ON DELETE CASCADE deletes all project_chapters when project is deleted
    assert.equal(deleteProject(project.id), true);
    assert.equal(getProjectById(project.id), null);
    assert.equal(getProjectChapterById(c1.id), null);
    assert.equal(getProjectChapterById(c2.id), null);
    assert.equal(getProjectChapterById(c3.id), null);

    const rawRemaining = getProjectsDb()
      .prepare('SELECT COUNT(*) AS cnt FROM project_chapters WHERE project_id = ?')
      .get(project.id) as { cnt: number };
    assert.equal(rawRemaining.cnt, 0);
  });
});

test('atomic chapter content-hash updates deduplicate identical content and enforce optimistic locking', () => {
  withIsolatedProjectsDb(() => {
    const project = createProject({ title: 'Atomic Hash Study', kind: 'paper' });
    const ch = addProjectChapter(project.id, {
      sessionId: 'sess-atomic',
      title: 'Methods',
      content: 'Initial draft text.',
    });

    const initialHash = ch.contentHash;
    assert.equal(initialHash.length, 64);

    // Same content -> no-op
    const noop = updateChapterContentHashAtomic(ch.id, {
      content: 'Initial draft text.',
      expectedPrevHash: initialHash,
    });
    assert.ok(noop);
    assert.equal(noop.changed, false);
    assert.equal(noop.chapter.contentHash, initialHash);

    // Updated content with matching expectedPrevHash -> succeeds
    const updated = updateChapterContentHashAtomic(ch.id, {
      content: 'Initial draft text expanded with statistical power calculation.',
      expectedPrevHash: initialHash,
    });
    assert.ok(updated);
    assert.equal(updated.changed, true);
    assert.notEqual(updated.chapter.contentHash, initialHash);
    assert.equal(updated.chapter.wordCount, 8);

    // Stale expectedPrevHash -> throws ChapterHashConflictError
    assert.throws(
      () =>
        updateChapterContentHashAtomic(ch.id, {
          content: 'Conflicting concurrent edit.',
          expectedPrevHash: initialHash,
        }),
      (err: unknown) =>
        err instanceof ChapterHashConflictError &&
        err.expectedHash === initialHash &&
        err.actualHash === updated.chapter.contentHash,
    );

    // Simple metadata update preserves content hash
    const renamed = updateProjectChapter(project.id, ch.id, { title: 'Materials & Methods' });
    assert.equal(renamed?.title, 'Materials & Methods');
    assert.equal(renamed?.contentHash, updated.chapter.contentHash);
  });
});

test('scholarly_feature_cache LRU pruner evicts oldest last_accessed_at rows under maxBytes budget', () => {
  withIsolatedProjectsDb(() => {
    const payloadA = JSON.stringify({ data: 'a'.repeat(400) });
    const payloadB = JSON.stringify({ data: 'b'.repeat(400) });
    const payloadC = JSON.stringify({ data: 'c'.repeat(400) });
    const payloadD = JSON.stringify({ data: 'd'.repeat(400) });

    putFeatureCacheEntry({
      cacheKey: 'k-a',
      feature: 'citation_check',
      contentHash: 'ha',
      payloadJson: payloadA,
      nowMs: 1_000,
      skipAutoPrune: true,
    });
    putFeatureCacheEntry({
      cacheKey: 'k-b',
      feature: 'citation_check',
      contentHash: 'hb',
      payloadJson: payloadB,
      nowMs: 2_000,
      skipAutoPrune: true,
    });
    putFeatureCacheEntry({
      cacheKey: 'k-c',
      feature: 'ngram_index',
      contentHash: 'hc',
      payloadJson: payloadC,
      nowMs: 3_000,
      skipAutoPrune: true,
    });
    putFeatureCacheEntry({
      cacheKey: 'k-d',
      feature: 'ngram_index',
      contentHash: 'hd',
      payloadJson: payloadD,
      nowMs: 4_000,
      skipAutoPrune: true,
    });

    // Touch k-a at t=5000 so k-b becomes the oldest accessed entry
    const hitA = getFeatureCacheEntry('k-a', 5_000);
    assert.ok(hitA);
    assert.equal(hitA.lastAccessedAt, 5_000);

    const beforeStats = getFeatureCacheStats();
    assert.equal(beforeStats.totalEntries, 4);
    assert.equal(beforeStats.byFeature.citation_check.entries, 2);
    assert.equal(beforeStats.byFeature.ngram_index.entries, 2);

    // Each payload is ~415 bytes. Cap at 900 bytes -> keep 2 newest (k-d @ 4000, k-a @ 5000), evict k-b & k-c
    const pruneRes = pruneFeatureCache(900);
    assert.equal(pruneRes.evictedCount, 2);
    assert.equal(pruneRes.remainingEntries, 2);
    assert.ok(pruneRes.remainingBytes <= 900);

    assert.equal(getFeatureCacheEntry('k-b', 6_000), null);
    assert.equal(getFeatureCacheEntry('k-c', 6_000), null);
    assert.ok(getFeatureCacheEntry('k-a', 6_000));
    assert.ok(getFeatureCacheEntry('k-d', 6_000));

    // Feature-scoped clear
    const cleared = clearFeatureCache('citation_check');
    assert.equal(cleared, 1);
    assert.equal(getFeatureCacheEntry('k-a', 7_000), null);
    assert.ok(getFeatureCacheEntry('k-d', 7_000));
  });
});

test('scholarly_feature_cache covering index, O(1) running byte tracker, throttled touch, and batched LRU eviction', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-projects-cache-opt-'));
  const dbPath = path.join(tmpDir, 'projects.db');
  setProjectsDbPathForTests(dbPath);
  try {
    const db = getProjectsDb();

    // 1. Covering index created idempotently on open and used by SUM(byte_size)
    const sumPlan = db
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT COUNT(*) AS cnt, COALESCE(SUM(byte_size), 0) AS total_bytes
         FROM scholarly_feature_cache`,
      )
      .all() as Array<{ detail: string }>;
    assert.ok(
      sumPlan.some(
        (r) =>
          r.detail.includes('COVERING INDEX') &&
          r.detail.includes('idx_scholarly_feature_cache_lru_cover'),
      ),
      `Expected covering index scan, got: ${JSON.stringify(sumPlan)}`,
    );

    // 2. Track running bytes across inserts, overwrites, deletes, and auto-prune fast path
    const p1 = putFeatureCacheEntry({
      cacheKey: 'k1',
      feature: 'stylometry',
      contentHash: 'h1',
      payloadJson: 'a'.repeat(500),
      byteSize: 500,
      nowMs: 10_000,
      maxBytes: 2_000,
    });
    assert.equal(p1.pruneResult?.evictedCount, 0);
    assert.equal(p1.pruneResult?.remainingBytes, 500);

    // Overwrite k1 with smaller size -> tracked totalBytes updates accurately
    const p1Upd = putFeatureCacheEntry({
      cacheKey: 'k1',
      feature: 'stylometry',
      contentHash: 'h1b',
      payloadJson: 'a'.repeat(200),
      byteSize: 200,
      nowMs: 10_500,
      maxBytes: 2_000,
    });
    assert.equal(p1Upd.pruneResult?.remainingBytes, 200);
    assert.equal(p1Upd.pruneResult?.remainingEntries, 1);

    // 3. Hot hit within 60s skips DB write-lock UPDATE, stale hit (>60s) persists immediately
    const hotHit = getFeatureCacheEntry('k1', 15_000);
    assert.equal(hotHit?.lastAccessedAt, 15_000);
    const rawAfterHot = db
      .prepare('SELECT last_accessed_at FROM scholarly_feature_cache WHERE cache_key = ?')
      .get('k1') as { last_accessed_at: number };
    assert.equal(rawAfterHot.last_accessed_at, 10_500, 'Hot hit within 60s should skip SQLite UPDATE');

    const staleHit = getFeatureCacheEntry('k1', 80_000);
    assert.equal(staleHit?.lastAccessedAt, 80_000);
    const rawAfterStale = db
      .prepare('SELECT last_accessed_at FROM scholarly_feature_cache WHERE cache_key = ?')
      .get('k1') as { last_accessed_at: number };
    assert.equal(rawAfterStale.last_accessed_at, 80_000, 'Stale hit >60s should persist last_accessed_at');

    // 4. External DB connection write invalidates cached running byte counter via PRAGMA data_version
    const externalDb = new DatabaseSync(dbPath);
    try {
      externalDb
        .prepare(
          `INSERT INTO scholarly_feature_cache (
             cache_key, feature, content_hash, payload_json, byte_size, created_at, last_accessed_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run('k-ext', 'stylometry', 'hext', 'z'.repeat(1_500), 1_500, 1_000, 1_000);
    } finally {
      externalDb.close();
    }

    // Putting another 600B entry pushes real total to 200 + 1500 + 600 = 2300 > 1800,
    // so data_version invalidation MUST detect k-ext and evict oldest (k-ext @ 1000).
    const pAfterExt = putFeatureCacheEntry({
      cacheKey: 'k2',
      feature: 'stylometry',
      contentHash: 'h2',
      payloadJson: 'b'.repeat(600),
      byteSize: 600,
      nowMs: 90_000,
      maxBytes: 1_800,
    });
    assert.equal(pAfterExt.pruneResult?.evictedCount, 1);
    assert.equal(getFeatureCacheEntry('k-ext', 91_000), null);
    assert.ok(getFeatureCacheEntry('k1', 91_000));
    assert.ok(getFeatureCacheEntry('k2', 91_000));

    // 5. deleteFeatureCacheEntry invalidates counter cleanly
    assert.equal(deleteFeatureCacheEntry('k2'), true);
    const afterDelPrune = pruneFeatureCache(10_000);
    assert.equal(afterDelPrune.remainingEntries, 1);
    assert.equal(afterDelPrune.remainingBytes, 200);
  } finally {
    closeProjectsDb();
    setProjectsDbPathForTests(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
