import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  appendDiscoveryQueryLog,
  appendDiscoveryQueryLogBatch,
  canonicalJsonStringify,
  closeDiscoveryAuditDb,
  completeDiscoveryRun,
  computeDiscoveryReplayKey,
  createDiscoveryRun,
  deleteDiscoveryRunsForCouncil,
  exportDiscoveryReplayManifest,
  getDiscoveryAuditDb,
  getDiscoveryQueryLogs,
  getDiscoveryRun,
  listDiscoveryRuns,
  replayDiscoveryRun,
  setDiscoveryAuditDbPathForTests,
  updateDiscoveryRunSubQueries,
} from './discoveryAuditLog';

function withTempAuditDb(fn: () => Promise<void> | void): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-discovery-audit-'));
  const dbPath = path.join(dir, 'audit.db');
  setDiscoveryAuditDbPathForTests(dbPath);
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      closeDiscoveryAuditDb();
      setDiscoveryAuditDbPathForTests(null);
      fs.rmSync(dir, { recursive: true, force: true });
    });
}

test('canonicalJsonStringify and computeDiscoveryReplayKey are invariant to key insertion order', () => {
  const a = canonicalJsonStringify({ z: 1, a: { c: 3, b: 2 }, list: [{ y: 1, x: 0 }] });
  const b = canonicalJsonStringify({ list: [{ x: 0, y: 1 }], a: { b: 2, c: 3 }, z: 1 });
  assert.equal(a, b);

  const key1 = computeDiscoveryReplayKey({
    providerName: 'OpenAlex',
    operationType: 'provider_search',
    subQuery: 'solid-state battery electrolyte conductivity',
    queryParams: { maxResults: 12, yearMin: 2021, roundNumber: 1 },
  });
  const key2 = computeDiscoveryReplayKey({
    providerName: 'openalex',
    operationType: 'provider_search',
    subQuery: 'solid-state battery electrolyte conductivity',
    queryParams: { roundNumber: 1, maxResults: 12, yearMin: 2021 },
  });
  assert.equal(key1, key2);
  assert.equal(key1.length, 64);
});

test('discovery audit log persists runs, query logs, saturation metrics, and exports deterministic PRISMA replay manifest', async () => {
  await withTempAuditDb(async () => {
    const run = createDiscoveryRun({
      runId: 'run-prisma-001',
      initialPrompt: 'GLP-1 agonists in elderly type 2 diabetes patients randomized trials since 2020',
      decomposedSubQueries: ['glp-1 elderly diabetes', 'glp-1 randomized trial'],
      providers: ['openalex', 'pubmed', 'europe_pmc'],
      config: { maxRounds: 3, topK: 20 },
      startedAt: '2026-01-15T10:00:00.000Z',
    });

    assert.equal(run.runId, 'run-prisma-001');
    assert.equal(run.status, 'running');
    assert.equal(run.startedAt, '2026-01-15T10:00:00.000Z');

    const step1 = appendDiscoveryQueryLog({
      runId: run.runId,
      sequenceIndex: 1,
      roundNumber: 1,
      operationType: 'provider_search',
      providerName: 'openalex',
      subQuery: 'glp-1 elderly diabetes',
      queryParams: { maxResults: 10, yearMin: 2020 },
      executedAt: '2026-01-15T10:00:01.000Z',
      latencyMs: 120,
      rawHitCount: 3,
      newlyDiscoveredPaperIds: ['doi:10.1000/a', 'doi:10.1000/b', 'doi:10.1000/c'],
      cumulativeUniqueCount: 3,
      saturationMetrics: {
        roundNumber: 1,
        newUniquePapersThisStep: 3,
        cumulativeUniquePapers: 3,
        marginalGainRatio: 1,
        constraintCoverageRatio: 0.75,
        uncoveredConstraintIds: ['c_mod_1'],
        saturated: false,
      },
    });

    const step2 = appendDiscoveryQueryLog({
      runId: run.runId,
      sequenceIndex: 2,
      roundNumber: 1,
      operationType: 'citation_backward',
      providerName: 'openalex',
      subQuery: 'backward_citations:doi:10.1000/a',
      queryParams: { hop: 1, seedCanonicalId: 'doi:10.1000/a' },
      executedAt: '2026-01-15T10:00:02.000Z',
      latencyMs: 95,
      rawHitCount: 2,
      newlyDiscoveredPaperIds: ['doi:10.1000/d'],
      cumulativeUniqueCount: 4,
      saturationMetrics: {
        roundNumber: 1,
        newUniquePapersThisStep: 1,
        cumulativeUniquePapers: 4,
        marginalGainRatio: 0.25,
        constraintCoverageRatio: 1,
        uncoveredConstraintIds: [],
        saturated: true,
        stopReason: 'recall_saturated',
      },
    });

    assert.equal(step1.sequenceIndex, 1);
    assert.equal(step2.sequenceIndex, 2);

    updateDiscoveryRunSubQueries(run.runId, [
      'glp-1 elderly diabetes',
      'glp-1 randomized trial',
      'semaglutide older adults rct',
    ]);

    const completed = completeDiscoveryRun({
      runId: run.runId,
      status: 'saturated',
      totalRawHits: 5,
      totalUniquePapers: 4,
      saturationMetrics: {
        roundNumber: 1,
        newUniquePapersThisStep: 1,
        cumulativeUniquePapers: 4,
        marginalGainRatio: 0.25,
        constraintCoverageRatio: 1,
        uncoveredConstraintIds: [],
        saturated: true,
        stopReason: 'recall_saturated',
      },
      completedAt: '2026-01-15T10:00:05.000Z',
    });

    assert.equal(completed.status, 'saturated');
    assert.equal(completed.totalQueries, 2);
    assert.equal(completed.totalRawHits, 5);
    assert.equal(completed.totalUniquePapers, 4);
    assert.ok(completed.replayManifestSha256 && completed.replayManifestSha256.length === 64);

    const fetchedRun = getDiscoveryRun(run.runId);
    assert.ok(fetchedRun);
    assert.equal(fetchedRun.decomposedSubQueries.length, 3);
    assert.equal(listDiscoveryRuns(10).length, 1);
    assert.equal(getDiscoveryQueryLogs(run.runId).length, 2);

    const manifest = exportDiscoveryReplayManifest(run.runId);
    assert.equal(manifest.prismaAuditStandard, 'PRISMA-2020-Search-Replay');
    assert.equal(manifest.manifestSha256, completed.replayManifestSha256);
    assert.equal(manifest.entries.length, 2);

    const replayOk = await replayDiscoveryRun(manifest, (entry) => {
      if (entry.sequenceIndex === 1) {
        return {
          rawHitCount: 3,
          paperIds: ['doi:10.1000/a', 'doi:10.1000/b', 'doi:10.1000/c'],
        };
      }
      return {
        rawHitCount: 2,
        paperIds: ['doi:10.1000/b', 'doi:10.1000/d'],
      };
    });

    assert.equal(replayOk.manifestIntegrityValid, true);
    assert.equal(replayOk.deterministicMatch, true);
    assert.equal(replayOk.exactPaperSetMatch, true);
    assert.equal(replayOk.matchedSteps, 2);
    assert.equal(replayOk.mismatchedSteps, 0);

    const replayDrift = await replayDiscoveryRun(manifest, (entry) => {
      if (entry.sequenceIndex === 1) {
        return {
          rawHitCount: 3,
          paperIds: ['doi:10.1000/a', 'doi:10.1000/b', 'doi:10.1000/x'],
        };
      }
      return {
        rawHitCount: 2,
        paperIds: ['doi:10.1000/d'],
      };
    });

    assert.equal(replayDrift.manifestIntegrityValid, true);
    assert.equal(replayDrift.deterministicMatch, false);
    assert.equal(replayDrift.exactPaperSetMatch, false);
    assert.equal(replayDrift.mismatchedSteps, 1);
  });
});

test('discovery audit log indexes councilId in config_json, deletes by council, and supports atomic batch appends', async () => {
  await withTempAuditDb(() => {
    const db = getDiscoveryAuditDb();

    // 1. Verify partial expression index is used by COUNT and DELETE queries
    const countPlan = db
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT COUNT(*) AS cnt FROM discovery_runs
         WHERE json_valid(config_json) AND json_extract(config_json, '$.councilId') = ?`,
      )
      .all('council-alpha') as Array<{ detail: string }>;
    assert.ok(
      countPlan.some((r) => r.detail.includes('idx_discovery_runs_council_id')),
      `Expected idx_discovery_runs_council_id in COUNT plan, got: ${JSON.stringify(countPlan)}`,
    );

    const deletePlan = db
      .prepare(
        `EXPLAIN QUERY PLAN
         DELETE FROM discovery_runs
         WHERE json_valid(config_json) AND json_extract(config_json, '$.councilId') = ?`,
      )
      .all('council-alpha') as Array<{ detail: string }>;
    assert.ok(
      deletePlan.some((r) => r.detail.includes('idx_discovery_runs_council_id')),
      `Expected idx_discovery_runs_council_id in DELETE plan, got: ${JSON.stringify(deletePlan)}`,
    );

    // 2. Batch append updates run counters atomically and matches persisted rows
    const runA = createDiscoveryRun({
      runId: 'run-batch-a',
      initialPrompt: 'Batch test alpha',
      decomposedSubQueries: ['q1', 'q2'],
      providers: ['openalex'],
      config: { councilId: 'council-alpha' },
    });
    const runB = createDiscoveryRun({
      runId: 'run-batch-b',
      initialPrompt: 'Batch test beta',
      decomposedSubQueries: ['q3'],
      providers: ['pubmed'],
      config: { councilId: 'council-beta' },
    });

    const batchEntries = appendDiscoveryQueryLogBatch([
      {
        runId: runA.runId,
        sequenceIndex: 1,
        roundNumber: 1,
        operationType: 'provider_search',
        providerName: 'openalex',
        subQuery: 'q1',
        queryParams: { b: 2, a: 1 },
        executedAt: '2026-02-01T00:00:01.000Z',
        latencyMs: 42,
        rawHitCount: 4,
        newlyDiscoveredPaperIds: ['p1', 'p2'],
        cumulativeUniqueCount: 2,
        saturationMetrics: {
          roundNumber: 1,
          newUniquePapersThisStep: 2,
          cumulativeUniquePapers: 2,
          marginalGainRatio: 1,
          constraintCoverageRatio: 0.5,
          uncoveredConstraintIds: ['c1'],
          saturated: false,
        },
      },
      {
        runId: runA.runId,
        sequenceIndex: 2,
        roundNumber: 1,
        operationType: 'provider_search',
        providerName: 'openalex',
        subQuery: 'q2',
        queryParams: { c: 3 },
        executedAt: '2026-02-01T00:00:02.000Z',
        latencyMs: 55,
        rawHitCount: 3,
        newlyDiscoveredPaperIds: ['p3'],
        cumulativeUniqueCount: 3,
        saturationMetrics: {
          roundNumber: 1,
          newUniquePapersThisStep: 1,
          cumulativeUniquePapers: 3,
          marginalGainRatio: 0.33,
          constraintCoverageRatio: 1,
          uncoveredConstraintIds: [],
          saturated: true,
          stopReason: 'all_constraints_covered',
        },
      },
    ]);

    assert.equal(batchEntries.length, 2);
    const persistedLogs = getDiscoveryQueryLogs(runA.runId);
    assert.deepEqual(batchEntries, persistedLogs);

    const updatedRunA = getDiscoveryRun(runA.runId);
    assert.equal(updatedRunA?.totalQueries, 2);
    assert.equal(updatedRunA?.totalRawHits, 7);
    assert.equal(updatedRunA?.totalUniquePapers, 3);
    assert.equal(updatedRunA?.saturationMetrics.saturated, true);

    // 3. Insert an invalid JSON config row and confirm deleteDiscoveryRunsForCouncil ignores it safely
    db.prepare(
      `INSERT INTO discovery_runs (
         run_id, initial_prompt, decomposed_sub_queries_json, providers_json, config_json,
         status, saturation_metrics_json, started_at
       ) VALUES (?, ?, '[]', '[]', '{not-json', 'completed', '{}', '2026-02-01T00:00:00.000Z')`,
    ).run('run-corrupt-json', 'Corrupt config');

    const deleted = deleteDiscoveryRunsForCouncil('council-alpha');
    assert.equal(deleted, 1);
    assert.equal(getDiscoveryRun(runA.runId), null);
    assert.equal(getDiscoveryQueryLogs(runA.runId).length, 0);
    assert.ok(getDiscoveryRun(runB.runId));
    assert.ok(getDiscoveryRun('run-corrupt-json'));
  });
});
