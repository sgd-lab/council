import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { EvidenceRecord, ExtractionMatrixColumn } from '../src/council/types';
import { ExtractionQueueStore, type PaperBatchExtractor } from './extractionQueue';

function makeTempDbPath(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `council-exq-${name}-`));
  return path.join(dir, 'queue.db');
}

function makeEvidenceBatch(count: number): EvidenceRecord[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `pdf-${String(idx + 1).padStart(3, '0')}`,
    provider: 'vault_rag',
    query: 'systematic review corpus',
    url: `https://example.org/papers/${idx + 1}`,
    title: `Empirical Trial Study #${idx + 1}`,
    rawSnippet: `Abstract for paper ${idx + 1} with N=${100 + idx} participants.`,
    fullTextExcerpt: `Methods and results for paper ${idx + 1}: N=${100 + idx}, effect=${(0.15 + idx * 0.001).toFixed(3)}.`,
    extractedFacts: [],
    retrievedBy: 'vault',
    retrievedAt: '2026-12-13T00:00:00.000Z',
    vaultPageNumber: 1 + (idx % 12),
  }));
}

function makeColumns(count: number): ExtractionMatrixColumn[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `col_${idx + 1}`,
    label: `Metric ${idx + 1}`,
    description: `Extract metric ${idx + 1} from full text`,
  }));
}

describe('extractionQueue — 200-PDF x 8-Column Crash-Resumable Stress Test', () => {
  it('completes 1,600 cells across a forced mid-run DB close/abort and reopen with 0 duplicate completed work and 0 silent errors', async () => {
    const dbPath = makeTempDbPath('stress-1600');
    const evidence = makeEvidenceBatch(200);
    const columns = makeColumns(8);

    const store1 = new ExtractionQueueStore(dbPath);
    const job = store1.createJob({
      councilId: 'council-stress',
      evidence,
      columns,
      model: 'stress-test-model',
      concurrency: 6,
      maxRetries: 2,
    });

    assert.equal(job.totalCells, 1600);
    assert.equal(job.pendingCells, 1600);

    const completedExecutionCounts = new Map<string, number>();
    let papersCommittedBeforeCrash = 0;
    let crashed = false;
    const abortCtrl = new AbortController();

    const makeExtractor = (phase: 'before' | 'after'): PaperBatchExtractor => async ({
      evidence: ev,
      columns: cols,
      signal,
    }) => {
      await new Promise((r) => setTimeout(r, 1));
      if (signal?.aborted) {
        throw new Error('Aborted');
      }
      const out: Record<
        string,
        { value: string; quote: string; confidence: 'high'; sourcePage: number; status: 'extracted' }
      > = {};
      for (const col of cols) {
        out[col.id] = {
          value: `${ev.id}:${col.id}:val`,
          quote: `Quote from ${ev.id}`,
          confidence: 'high',
          sourcePage: ev.vaultPageNumber ?? 1,
          status: 'extracted',
        };
      }
      if (phase === 'after') {
        for (const col of cols) {
          const key = `${ev.id}::${col.id}`;
          completedExecutionCounts.set(key, (completedExecutionCounts.get(key) ?? 0) + 1);
        }
      }
      return out;
    };

    await store1.runJob({
      jobId: job.id,
      evidence,
      concurrency: 6,
      baseBackoffMs: 1,
      signal: abortCtrl.signal,
      extractor: makeExtractor('before'),
      onProgress: (snap) => {
        papersCommittedBeforeCrash = Math.floor(snap.completedCells / 8);
        if (!crashed && snap.completedCells >= 800) {
          crashed = true;
          abortCtrl.abort();
          store1.close();
        }
      },
    });

    assert.equal(crashed, true);
    assert.ok(papersCommittedBeforeCrash >= 100);
    assert.equal(store1.isOpen(), false);

    const store2 = new ExtractionQueueStore(dbPath);
    const midStatus = store2.getJobStatus(job.id)!;
    assert.ok(midStatus.completedCells >= 800);
    assert.ok(midStatus.completedCells < 1600);

    const alreadyCompletedCells = store2.getJobCells(job.id, 'completed');
    for (const c of alreadyCompletedCells) {
      const key = `${c.evidenceId}::${c.columnId}`;
      completedExecutionCounts.set(key, (completedExecutionCounts.get(key) ?? 0) + 1);
    }

    const finalStatus = await store2.runJob({
      jobId: job.id,
      evidence,
      concurrency: 8,
      baseBackoffMs: 1,
      extractor: makeExtractor('after'),
    });

    assert.equal(finalStatus.status, 'completed');
    assert.equal(finalStatus.totalCells, 1600);
    assert.equal(finalStatus.completedCells, 1600);
    assert.equal(finalStatus.failedCells, 0);
    assert.equal(finalStatus.pendingCells, 0);
    assert.equal(finalStatus.runningCells, 0);
    assert.equal(finalStatus.progressPct, 100);

    let duplicates = 0;
    for (const ev of evidence) {
      for (const col of columns) {
        const count = completedExecutionCounts.get(`${ev.id}::${col.id}`) ?? 0;
        if (count !== 1) duplicates += 1;
      }
    }
    assert.equal(duplicates, 0);

    const matrix = store2.buildMatrixFromJob(job.id, evidence.map((e) => e.id))!;
    assert.equal(matrix.rows.length, 200);
    assert.equal(matrix.columns.length, 8);
    assert.equal(matrix.rows[0].cells.col_1.value, 'pdf-001:col_1:val');
    assert.equal(matrix.rows[199].cells.col_8.value, 'pdf-200:col_8:val');

    store2.close();
    fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
  });

  it('retries transient 429/503 with exponential backoff, marks exhausted errors as extraction_failed, supports single-cell retry, and preserves human_verified locks', async () => {
    const dbPath = makeTempDbPath('retry-locks');
    const evidence = makeEvidenceBatch(3);
    const columns = makeColumns(2);
    const store = new ExtractionQueueStore(dbPath);

    const job = store.createJob({
      councilId: 'council-retry',
      evidence,
      columns,
      model: 'test-model',
      concurrency: 2,
      maxRetries: 2,
      existingMatrix: {
        generatedAt: '2026-12-13T00:00:00.000Z',
        columns,
        rows: [
          {
            evidenceId: 'pdf-001',
            cells: {
              col_1: {
                value: 'Verified Human Value',
                confidence: 'high',
                humanVerified: true,
              },
            },
          },
        ],
      },
    });

    assert.equal(job.verifiedCells, 1);
    assert.equal(job.completedCells, 1);
    assert.equal(job.pendingCells, 5);

    const attemptsByEv = new Map<string, number>();
    let allowPdf3ToSucceed = false;

    const extractor: PaperBatchExtractor = async ({ evidence: ev, columns: cols }) => {
      const n = (attemptsByEv.get(ev.id) ?? 0) + 1;
      attemptsByEv.set(ev.id, n);

      if (ev.id === 'pdf-002' && n <= 2) {
        throw new Error('HTTP 429 Too Many Requests');
      }
      if (ev.id === 'pdf-003' && !allowPdf3ToSucceed) {
        throw new Error('HTTP 503 Service Unavailable');
      }

      const out: Record<string, { value: string; confidence: 'high'; status: 'extracted' }> = {};
      for (const c of cols) {
        out[c.id] = { value: `${ev.id}-${c.id}-ok`, confidence: 'high', status: 'extracted' };
      }
      return out;
    };

    const status1 = await store.runJob({
      jobId: job.id,
      evidence,
      baseBackoffMs: 2,
      maxBackoffMs: 10,
      extractor,
    });

    assert.equal(status1.completedCells, 4);
    assert.equal(status1.failedCells, 2);
    assert.equal(attemptsByEv.get('pdf-002'), 3);

    const cellsAfter1 = store.getJobCells(job.id);
    const lockedCell = cellsAfter1.find((c) => c.evidenceId === 'pdf-001' && c.columnId === 'col_1')!;
    assert.equal(lockedCell.humanVerified, true);
    assert.equal(lockedCell.value, 'Verified Human Value');

    const failedCell = cellsAfter1.find((c) => c.evidenceId === 'pdf-003' && c.columnId === 'col_1')!;
    assert.equal(failedCell.status, 'extraction_failed');
    assert.match(failedCell.error ?? '', /503/);
    assert.equal(failedCell.retryCount, 2);

    allowPdf3ToSucceed = true;
    const singleReset = store.resetFailedCellsForRetry(job.id, {
      evidenceId: 'pdf-003',
      columnId: 'col_1',
    });
    assert.equal(singleReset, 1);

    const status2 = await store.runJob({
      jobId: job.id,
      evidence,
      baseBackoffMs: 1,
      extractor,
    });
    assert.equal(status2.completedCells, 5);
    assert.equal(status2.failedCells, 1);

    const batchReset = store.resetFailedCellsForRetry(job.id);
    assert.equal(batchReset, 1);

    const status3 = await store.runJob({
      jobId: job.id,
      evidence,
      baseBackoffMs: 1,
      extractor,
    });
    assert.equal(status3.status, 'completed');
    assert.equal(status3.completedCells, 6);
    assert.equal(status3.failedCells, 0);

    store.close();
    fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
  });
});
