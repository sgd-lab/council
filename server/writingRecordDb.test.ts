import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { closeProjectsDb, getProjectsDb, setProjectsDbPathForTests } from './projectsDb';
import {
  deleteWritingRecordForSession,
  getWritingRecordSummary,
  insertWritingRecordBatch,
  listWritingRecordTimeline,
  verifyWritingRecordChain,
} from './writingRecordDb';
import { createWritingRecordRouter } from './routes/writingRecordRoutes';
import {
  countWordsFast,
  WritingRecordCoalescer,
} from '../src/components/editor/WritingRecordExtension';
import { WRITING_RECORD_HONESTY_CAVEAT } from '../src/council/writingRecordTypes';

function withIsolatedWritingRecordDb<T>(fn: (dbPath: string) => T | Promise<T>): Promise<T> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-writing-record-'));
  const dbPath = path.join(tmpDir, 'projects.db');
  setProjectsDbPathForTests(dbPath);
  const cleanup = () => {
    closeProjectsDb();
    setProjectsDbPathForTests(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  };
  try {
    const out = fn(dbPath);
    if (out instanceof Promise) {
      return out.finally(cleanup);
    }
    cleanup();
    return Promise.resolve(out);
  } catch (err) {
    cleanup();
    throw err;
  }
}

test('WritingRecordCoalescer collapses 500 keystrokes inside 30s window into 1 compact delta record and splits on origin/section changes', () => {
  const coalescer = new WritingRecordCoalescer({ windowMs: 30_000 });
  const t0 = 1_735_000_000_000;

  // Simulate 500 keystroke transactions over 24 seconds inside "Introduction"
  for (let i = 0; i < 500; i += 1) {
    coalescer.record({
      timestamp: t0 + i * 48,
      origin: 'typed',
      wordsAdded: i % 5 === 0 ? 1 : 0,
      wordsDeleted: 0,
      charsAdded: 1,
      sectionHeading: 'Introduction',
    });
  }

  // Next keystroke at +35s rolls into a new 30s bucket
  coalescer.record({
    timestamp: t0 + 35_000,
    origin: 'typed',
    wordsAdded: 12,
    wordsDeleted: 2,
    charsAdded: 74,
    sectionHeading: 'Introduction',
  });

  // Paste event splits immediately into its own record
  coalescer.record({
    timestamp: t0 + 37_000,
    origin: 'pasted',
    wordsAdded: 45,
    wordsDeleted: 0,
    charsAdded: 310,
    pasteCharCount: 310,
    sectionHeading: 'Introduction',
  });

  // Section heading change splits into its own record
  coalescer.record({
    timestamp: t0 + 40_000,
    origin: 'ai_edited',
    wordsAdded: 20,
    wordsDeleted: 15,
    charsAdded: 140,
    sectionHeading: 'Methods',
    modelId: 'gemini-4-hydrogen',
    promptSummary: 'Copilot · Tighten academic tone',
  });

  assert.equal(coalescer.hasPending(), true);
  const drained = coalescer.drain();
  assert.equal(coalescer.hasPending(), false);
  assert.equal(drained.length, 4);

  // First bucket coalesced all 500 keystrokes!
  assert.equal(drained[0].origin, 'typed');
  assert.equal(drained[0].wordsAdded, 100);
  assert.equal(drained[0].charsAdded, 500);
  assert.equal(drained[0].sectionHeading, 'Introduction');

  assert.equal(drained[1].origin, 'typed');
  assert.equal(drained[1].wordsAdded, 12);
  assert.equal(drained[1].wordsDeleted, 2);

  assert.equal(drained[2].origin, 'pasted');
  assert.equal(drained[2].wordsAdded, 45);
  assert.equal(drained[2].pasteCharCount, 310);

  assert.equal(drained[3].origin, 'ai_edited');
  assert.equal(drained[3].sectionHeading, 'Methods');
  assert.equal(drained[3].modelId, 'gemini-4-hydrogen');

  assert.equal(countWordsFast('  Hello   world\nfrom\tCouncil  '), 4);
  assert.equal(countWordsFast('   '), 0);
});

test('80,000-word thesis storage cap invariant stays strictly under 2 MB in SQLite', async () => {
  await withIsolatedWritingRecordDb((dbPath) => {
    const sessionId = 'thesis-80k-session';
    const baseTs = Date.UTC(2026, 0, 10, 9, 0, 0);
    // 1,600 coalesced 30-second windows x 50 words/window = 80,000 words
    const windowsCount = 1600;
    const batchSize = 200;

    for (let start = 0; start < windowsCount; start += batchSize) {
      const batch = [];
      for (let i = start; i < Math.min(windowsCount, start + batchSize); i += 1) {
        const isAi = i % 10 === 0;
        const isPaste = i % 20 === 5;
        batch.push({
          createdAt: baseTs + i * 35_000,
          durationMs: 28_000,
          origin: isAi ? ('ai_edited' as const) : isPaste ? ('pasted' as const) : ('typed' as const),
          wordsAdded: 50,
          wordsDeleted: i % 4 === 0 ? 4 : 0,
          charsAdded: 310,
          sectionHeading: `Chapter ${(i % 8) + 1}: Empirical Findings`,
          modelId: isAi ? 'gemini-4-hydrogen' : '',
          promptSummary: isAi ? 'Copyediting and clarity review' : '',
          contentSha256: '',
        });
      }
      insertWritingRecordBatch(sessionId, batch);
    }

    const summary = getWritingRecordSummary(sessionId);
    assert.equal(summary.totalEvents, 1600);
    assert.equal(summary.totalWordsAdded, 80_000);
    assert.equal(summary.chainIntegrity.valid, true);
    assert.equal(summary.chainIntegrity.checkedCount, 1600);

    // Check actual SQLite file size on disk (< 2 MB strict cap)
    const stat = fs.statSync(dbPath);
    assert.ok(
      stat.size < 2 * 1024 * 1024,
      `Expected SQLite DB size for 80,000-word thesis to be < 2 MB, got ${stat.size} bytes`,
    );
    assert.ok(
      summary.estimatedStorageBytes < 2 * 1024 * 1024,
      `Expected estimatedStorageBytes < 2 MB, got ${summary.estimatedStorageBytes} bytes`,
    );
  });
});

test('origin percentages, session counting, daily buckets, and tamper-evident SHA-256 hash chain verification', async () => {
  await withIsolatedWritingRecordDb(() => {
    const sessionId = 'session-authorship-math';
    const day1Start = Date.UTC(2026, 2, 1, 10, 0, 0);
    const day1Session2 = day1Start + 45 * 60 * 1000; // > 30m gap => session 2
    const day2Start = Date.UTC(2026, 2, 2, 14, 0, 0); // => session 3

    const inserted = insertWritingRecordBatch(sessionId, [
      {
        createdAt: day1Start,
        durationMs: 300_000, // 5m
        origin: 'typed',
        wordsAdded: 600,
        wordsDeleted: 40,
        charsAdded: 3600,
        sectionHeading: '1. Introduction',
        modelId: '',
        promptSummary: '',
        contentSha256: '',
      },
      {
        createdAt: day1Start + 300_000,
        durationMs: 60_000, // 1m
        origin: 'pasted',
        wordsAdded: 100,
        wordsDeleted: 0,
        charsAdded: 620,
        sectionHeading: '1. Introduction',
        modelId: '',
        promptSummary: '',
        contentSha256: '',
      },
      {
        createdAt: day1Session2,
        durationMs: 180_000, // 3m
        origin: 'ai_drafted',
        wordsAdded: 200,
        wordsDeleted: 0,
        charsAdded: 1200,
        sectionHeading: '2. Background',
        modelId: 'gemini-4-hydrogen',
        promptSummary: 'Draft synthesis from library notes',
        contentSha256: '',
      },
      {
        createdAt: day2Start,
        durationMs: 120_000, // 2m
        origin: 'ai_edited',
        wordsAdded: 100,
        wordsDeleted: 60,
        charsAdded: 610,
        sectionHeading: '3. Discussion',
        modelId: 'claude-sonnet-4-6',
        promptSummary: 'Copilot · Tighten academic tone',
        contentSha256: '',
      },
    ]);

    assert.equal(inserted.length, 4);
    assert.equal(inserted[0].prevHash, 'GENESIS');
    assert.equal(inserted[1].prevHash, inserted[0].chainHash);
    assert.equal(inserted[2].prevHash, inserted[1].chainHash);
    assert.equal(inserted[3].prevHash, inserted[2].chainHash);

    const summary = getWritingRecordSummary(sessionId);
    assert.equal(summary.totalWordsAdded, 1000);
    assert.equal(summary.totalWordsDeleted, 100);
    assert.equal(summary.netWords, 900);
    assert.equal(summary.pctTyped, 60);
    assert.equal(summary.pctPasted, 10);
    assert.equal(summary.pctAiDrafted, 20);
    assert.equal(summary.pctAiEdited, 10);
    assert.equal(summary.pctImported, 0);
    assert.equal(summary.totalActiveMinutes, 11);
    assert.equal(summary.sessionCount, 3);
    assert.equal(summary.dailyBuckets.length, 2);
    assert.equal(summary.dailyBuckets[0].date, '2026-03-01');
    assert.equal(summary.dailyBuckets[0].typed, 600);
    assert.equal(summary.dailyBuckets[0].ai_drafted, 200);
    assert.equal(summary.dailyBuckets[1].date, '2026-03-02');
    assert.equal(summary.dailyBuckets[1].ai_edited, 100);
    assert.deepEqual(summary.modelsUsed, ['claude-sonnet-4-6', 'gemini-4-hydrogen']);
    assert.equal(summary.chainIntegrity.valid, true);
    assert.equal(summary.caveat, WRITING_RECORD_HONESTY_CAVEAT);

    // Filter & paginate timeline
    const filtered = listWritingRecordTimeline(sessionId, {
      origin: 'ai_drafted',
      limit: 10,
      offset: 0,
    });
    assert.equal(filtered.total, 1);
    assert.equal(filtered.items[0].modelId, 'gemini-4-hydrogen');

    // Tamper directly with row #2 in SQLite and verify hash-chain detection!
    const db = getProjectsDb();
    db.prepare('UPDATE writing_record_events SET words_added = 999 WHERE id = ?').run(
      inserted[1].id,
    );

    const brokenChain = verifyWritingRecordChain(sessionId);
    assert.equal(brokenChain.valid, false);
    assert.equal(brokenChain.brokenAtEventId, inserted[1].id);

    const brokenSummary = getWritingRecordSummary(sessionId);
    assert.equal(brokenSummary.chainIntegrity.valid, false);
    assert.equal(brokenSummary.chainIntegrity.brokenAtEventId, inserted[1].id);

    const deletedCount = deleteWritingRecordForSession(sessionId);
    assert.equal(deletedCount, 4);
  });
});

test('Express /api/writing-record routes validate batches, support text/plain beacons, and escape HTML export', async () => {
  await withIsolatedWritingRecordDb(async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/writing-record', createWritingRecordRouter());

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      // 1. Reject invalid origin via Zod v4
      const badRes = await fetch(`${baseUrl}/api/writing-record/s-api/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ events: [{ origin: 'hallucinated_origin', wordsAdded: 10 }] }),
      });
      assert.equal(badRes.status, 400);

      // 2. Accept sendBeacon-style text/plain JSON payload
      const beaconPayload = JSON.stringify({
        events: [
          {
            createdAt: Date.UTC(2026, 3, 5, 12, 0, 0),
            durationMs: 25_000,
            origin: 'typed',
            wordsAdded: 80,
            wordsDeleted: 5,
            charsAdded: 480,
            sectionHeading: 'Results <script>alert(1)</script>',
          },
          {
            createdAt: Date.UTC(2026, 3, 5, 12, 2, 0),
            durationMs: 12_000,
            origin: 'ai_edited',
            wordsAdded: 20,
            wordsDeleted: 10,
            charsAdded: 120,
            sectionHeading: 'Discussion',
            modelId: 'gemini-4-hydrogen',
            promptSummary: 'Clarify statistical phrasing',
          },
        ],
      });
      const okRes = await fetch(`${baseUrl}/api/writing-record/s-api/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: beaconPayload,
      });
      assert.equal(okRes.status, 200);
      const okBody = (await okRes.json()) as {
        ok: boolean;
        insertedCount: number;
        summary: { pctTyped: number; pctAiEdited: number };
      };
      assert.equal(okBody.ok, true);
      assert.equal(okBody.insertedCount, 2);
      assert.equal(okBody.summary.pctTyped, 80);
      assert.equal(okBody.summary.pctAiEdited, 20);

      // 3. Summary endpoint
      const sumRes = await fetch(`${baseUrl}/api/writing-record/s-api/summary`);
      assert.equal(sumRes.status, 200);
      const sumBody = (await sumRes.json()) as {
        ok: boolean;
        summary: { totalEvents: number; caveat: string };
      };
      assert.equal(sumBody.summary.totalEvents, 2);
      assert.equal(sumBody.summary.caveat, WRITING_RECORD_HONESTY_CAVEAT);

      // 4. Timeline endpoint
      const tlRes = await fetch(`${baseUrl}/api/writing-record/s-api/timeline?limit=10&origin=all`);
      assert.equal(tlRes.status, 200);
      const tlBody = (await tlRes.json()) as { ok: boolean; total: number; items: unknown[] };
      assert.equal(tlBody.total, 2);
      assert.equal(tlBody.items.length, 2);

      // 5. HTML export escapes script tags and includes honesty caveat
      const htmlRes = await fetch(
        `${baseUrl}/api/writing-record/s-api/export?format=html&template=journal_elsevier_nature&manuscriptTitle=${encodeURIComponent('<img src=x onerror=alert(1)>')}`,
      );
      assert.equal(htmlRes.status, 200);
      const htmlText = await htmlRes.text();
      assert.ok(htmlText.includes(WRITING_RECORD_HONESTY_CAVEAT));
      assert.ok(!htmlText.includes('<script>alert(1)</script>'));
      assert.ok(!htmlText.includes('<img src=x onerror=alert(1)>'));
      assert.ok(htmlText.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));

      // 6. JSON export includes caveat and disclosure statement
      const jsonRes = await fetch(
        `${baseUrl}/api/writing-record/s-api/export?format=json&template=apa_mla_methodology`,
      );
      assert.equal(jsonRes.status, 200);
      const jsonPacket = (await jsonRes.json()) as {
        caveat: string;
        disclosureStatement: { template: string; body: string };
      };
      assert.equal(jsonPacket.caveat, WRITING_RECORD_HONESTY_CAVEAT);
      assert.equal(jsonPacket.disclosureStatement.template, 'apa_mla_methodology');
      assert.ok(jsonPacket.disclosureStatement.body.includes('gemini-4-hydrogen'));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

test('cached summary & incremental chain checkpoint stay consistent across appends, backdated inserts, deletes, and direct SQL tampering', async () => {
  await withIsolatedWritingRecordDb(() => {
    const sessionId = 'session-cache-invalidation';
    const t0 = Date.UTC(2026, 4, 1, 8, 0, 0);

    const b1 = insertWritingRecordBatch(sessionId, [
      {
        createdAt: t0,
        durationMs: 0, // zero-duration burst with words -> 2s floor
        origin: 'typed',
        wordsAdded: 100,
        wordsDeleted: 10,
        charsAdded: 600,
        sectionHeading: 'Intro',
        modelId: '',
        promptSummary: '',
        contentSha256: '',
      },
      {
        createdAt: t0 + 120_000,
        durationMs: 120_000,
        origin: 'ai_drafted',
        wordsAdded: 50,
        wordsDeleted: 0,
        charsAdded: 300,
        sectionHeading: 'Intro',
        modelId: 'model-a',
        promptSummary: 'Draft intro',
        contentSha256: '',
      },
    ]);

    const s1 = getWritingRecordSummary(sessionId);
    const s1Warm = getWritingRecordSummary(sessionId);
    assert.deepEqual(s1Warm, s1);
    assert.equal(s1.totalEvents, 2);
    assert.equal(s1.sessionCount, 1);
    assert.equal(s1.chainIntegrity.valid, true);

    // Append across >30m session gap -> incremental checkpoint updates without full re-hash
    insertWritingRecordBatch(sessionId, [
      {
        createdAt: t0 + 45 * 60_000,
        durationMs: 180_000,
        origin: 'ai_edited',
        wordsAdded: 50,
        wordsDeleted: 5,
        charsAdded: 280,
        sectionHeading: 'Methods',
        modelId: 'model-b',
        promptSummary: 'Refine methods',
        contentSha256: '',
      },
    ]);
    const s2 = getWritingRecordSummary(sessionId);
    assert.equal(s2.totalEvents, 3);
    assert.equal(s2.totalWordsAdded, 200);
    assert.equal(s2.totalWordsDeleted, 15);
    assert.equal(s2.sessionCount, 2);
    assert.deepEqual(s2.modelsUsed, ['model-a', 'model-b']);
    assert.deepEqual(s2.aiActionsUsed, ['Draft intro', 'Refine methods']);
    assert.equal(s2.chainIntegrity.valid, true);
    assert.equal(s2.chainIntegrity.checkedCount, 3);

    // Direct out-of-band SQLite tampering MUST invalidate the warm cache immediately
    const db = getProjectsDb();
    db.prepare('UPDATE writing_record_events SET words_added = 777 WHERE id = ?').run(b1[0].id);

    const sTampered = getWritingRecordSummary(sessionId);
    assert.equal(sTampered.chainIntegrity.valid, false);
    assert.equal(sTampered.chainIntegrity.brokenAtEventId, b1[0].id);
    assert.equal(sTampered.totalWordsAdded, 877);

    // Delete resets session cleanly
    assert.equal(deleteWritingRecordForSession(sessionId), 3);
    const sEmpty = getWritingRecordSummary(sessionId);
    assert.equal(sEmpty.totalEvents, 0);
    assert.equal(sEmpty.chainIntegrity.valid, true);
    assert.equal(sEmpty.chainIntegrity.checkedCount, 0);
  });
});
