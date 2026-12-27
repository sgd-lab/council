import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createPhase2Router } from './phase2Routes';
import { createProviderRouter } from './providerRoutes';
import { createCollabRouter } from './collabRoutes';
import { createCouncilSession, getCouncilSession } from '../councilEngine';
import {
  closeRevisionsDb,
  saveReportRevisionSnapshot,
  setRevisionsDbPathForTests,
} from '../revisionsDb';
import { closeChatsDb, setChatsDbPathForTests } from '../chatsDb';
import {
  closeExtractionQueueStore,
  setExtractionQueueDbPathForTests,
} from '../extractionQueue';
import { ThinkingLevel as LocalThinkingLevel, Type as LocalType } from '../genaiTypes';

async function withTestServer<T>(
  fn: (baseUrl: string) => Promise<T>,
): Promise<T> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-r3-routes-test-'));
  setRevisionsDbPathForTests(path.join(tmpDir, 'revisions.db'));
  setChatsDbPathForTests(path.join(tmpDir, 'chats.db'));
  setExtractionQueueDbPathForTests(path.join(tmpDir, 'extraction.db'));

  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use(createProviderRouter());
  app.use(createPhase2Router());
  app.use(createCollabRouter());

  const server = await new Promise<http.Server>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    return await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeRevisionsDb();
    closeChatsDb();
    closeExtractionQueueStore();
    setRevisionsDbPathForTests(null);
    setChatsDbPathForTests(null);
    setExtractionQueueDbPathForTests(null);
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore Windows temp cleanup locks
    }
  }
}

test('GET /revisions?includeMarkdown=false returns metadata-only, GET /revisions/:revId fetches single snapshot, and /revisions/compare still works', async () => {
  await withTestServer(async (baseUrl) => {
    const session = createCouncilSession({
      title: 'Revisions Lazy Load Test',
      researchBrief: 'Verify metadata-only list and lazy single snapshot fetch',
      autoRun: false,
    });

    const bigMd1 = '# Draft 1\n' + 'Alpha empirical finding sentence. '.repeat(2000);
    const bigMd2 = '# Draft 2\n' + 'Beta empirical finding sentence. '.repeat(2000);
    const snap1 = saveReportRevisionSnapshot({
      councilId: session.id,
      revision: 1,
      markdown: bigMd1,
      label: 'Initial Draft',
      author: 'author-1',
    });
    const snap2 = saveReportRevisionSnapshot({
      councilId: session.id,
      revision: 2,
      markdown: bigMd2,
      label: 'Revised Draft',
      author: 'author-1',
    });

    // Metadata-only list must omit markdown blobs
    const metaRes = await fetch(
      `${baseUrl}/api/councils/${encodeURIComponent(session.id)}/revisions?includeMarkdown=false`,
    );
    assert.equal(metaRes.status, 200);
    const metaBody = (await metaRes.json()) as { revisions: Array<Record<string, unknown>> };
    assert.equal(metaBody.revisions.length, 2);
    for (const item of metaBody.revisions) {
      assert.equal('markdown' in item, false, 'metadata-only revision must not include markdown');
      assert.ok(typeof item.id === 'string' && item.id.length > 0);
      assert.ok(typeof item.wordCount === 'number' && item.wordCount > 100);
    }

    // Backwards-compatible default still returns full markdown
    const fullRes = await fetch(
      `${baseUrl}/api/councils/${encodeURIComponent(session.id)}/revisions`,
    );
    assert.equal(fullRes.status, 200);
    const fullBody = (await fullRes.json()) as { revisions: Array<{ id: string; markdown: string }> };
    assert.equal(fullBody.revisions.length, 2);
    assert.equal(fullBody.revisions[0].markdown, bigMd2);

    // Lazy single snapshot fetch returns full markdown
    const singleRes = await fetch(
      `${baseUrl}/api/councils/${encodeURIComponent(session.id)}/revisions/${encodeURIComponent(snap1.id)}`,
    );
    assert.equal(singleRes.status, 200);
    const singleBody = (await singleRes.json()) as { snapshot: { id: string; markdown: string; label: string } };
    assert.equal(singleBody.snapshot.id, snap1.id);
    assert.equal(singleBody.snapshot.markdown, bigMd1);
    assert.equal(singleBody.snapshot.label, 'Initial Draft');

    // Missing revId returns 404
    const missingRes = await fetch(
      `${baseUrl}/api/councils/${encodeURIComponent(session.id)}/revisions/rev-nonexistent`,
    );
    assert.equal(missingRes.status, 404);

    // Literal /revisions/compare mounted in collabRoutes must NOT be shadowed by :revId
    const cmpRes = await fetch(
      `${baseUrl}/api/councils/${encodeURIComponent(session.id)}/revisions/compare?from=${encodeURIComponent(snap1.id)}&to=${encodeURIComponent(snap2.id)}`,
    );
    assert.equal(cmpRes.status, 200);
    const cmpBody = (await cmpRes.json()) as {
      fromMeta: { id: string };
      toMeta: { id: string };
      addedLines: number;
      removedLines: number;
    };
    assert.equal(cmpBody.fromMeta.id, snap1.id);
    assert.equal(cmpBody.toMeta.id, snap2.id);
    assert.ok(cmpBody.addedLines > 0 || cmpBody.removedLines > 0);
  });
});

test('Tiny-mutation routes return compact payloads without echoing full session/matrix while preserving server mutations and opt-in ?includeSession=1', async () => {
  await withTestServer(async (baseUrl) => {
    const session = createCouncilSession({
      title: 'Compact Mutations Test',
      researchBrief: 'Verify compact wire payloads for matrix, prisma, storm, rename, routing, budget',
      autoRun: false,
    });
    const live = getCouncilSession(session.id)!;
    live.evidence = [
      {
        id: 'ev-1',
        provider: 'openalex',
        query: 'q1',
        url: 'https://example.org/paper1',
        title: 'Paper 1',
        rawSnippet: 'Snippet 1',
        extractedFacts: ['Fact 1'],
        retrievedBy: 'scout',
        retrievedAt: new Date().toISOString(),
        epistemicTier: 1,
      },
      {
        id: 'ev-2',
        provider: 'openalex',
        query: 'q2',
        url: 'https://example.org/paper2',
        title: 'Paper 2',
        rawSnippet: 'Snippet 2',
        extractedFacts: ['Fact 2'],
        retrievedBy: 'scout',
        retrievedAt: new Date().toISOString(),
        epistemicTier: 4,
      },
    ];
    live.extractionMatrix = {
      generatedAt: new Date().toISOString(),
      model: 'gemini-3.1-flash-lite',
      columns: [
        { id: 'col-a', label: 'Column A', description: 'Desc A' },
        { id: 'col-b', label: 'Column B', description: 'Desc B' },
      ],
      rows: [
        {
          evidenceId: 'ev-1',
          cells: {
            'col-a': { value: 'Old A', confidence: 'medium', humanVerified: false },
            'col-b': { value: 'Old B', confidence: 'medium', humanVerified: false },
          },
        },
      ],
    };
    live.stormRoundtable = {
      generatedAt: new Date().toISOString(),
      personas: [],
      consensusPoints: [],
      unresolvedTensions: [],
      targetedFollowUpQueries: [],
      blindSpots: [
        {
          id: 'bs-1',
          title: 'Missing control',
          description: 'Needs comparator analysis',
          raisedBy: 'Reviewer',
          severity: 'high',
          status: 'open',
        },
      ],
    };

    // 1. PATCH /matrix/cell
    const cellRes = await fetch(
      `${baseUrl}/api/councils/${encodeURIComponent(session.id)}/matrix/cell`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          evidenceId: 'ev-1',
          columnId: 'col-a',
          value: 'Verified Value A',
          confidence: 'high',
          humanVerified: true,
        }),
      },
    );
    assert.equal(cellRes.status, 200);
    assert.ok(cellRes.headers.get('x-council-stream-seq'));
    const cellBody = (await cellRes.json()) as Record<string, unknown>;
    assert.equal(cellBody.ok, true);
    assert.equal('session' in cellBody, false);
    assert.equal('matrix' in cellBody, false);
    assert.equal((cellBody.cell as { value: string }).value, 'Verified Value A');
    assert.equal(live.extractionMatrix?.rows[0].cells['col-a'].value, 'Verified Value A');

    // Opt-in ?includeSession=1 still returns session & matrix when explicitly requested
    const cellFullRes = await fetch(
      `${baseUrl}/api/councils/${encodeURIComponent(session.id)}/matrix/cell?includeSession=1`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          evidenceId: 'ev-1',
          columnId: 'col-a',
          value: 'Verified Value A2',
          confidence: 'high',
          humanVerified: true,
        }),
      },
    );
    assert.equal(cellFullRes.status, 200);
    const cellFullBody = (await cellFullRes.json()) as Record<string, unknown>;
    assert.ok(cellFullBody.session);
    assert.ok(cellFullBody.matrix);

    // 2. PATCH /matrix/columns/reorder & DELETE /matrix/columns/:columnId
    const reorderRes = await fetch(
      `${baseUrl}/api/councils/${encodeURIComponent(session.id)}/matrix/columns/reorder`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ columnIds: ['col-b', 'col-a'] }),
      },
    );
    assert.equal(reorderRes.status, 200);
    const reorderBody = (await reorderRes.json()) as {
      ok: boolean;
      columns: Array<{ id: string }>;
      session?: unknown;
      matrix?: unknown;
    };
    assert.equal(reorderBody.ok, true);
    assert.equal(reorderBody.session, undefined);
    assert.equal(reorderBody.matrix, undefined);
    assert.deepEqual(
      reorderBody.columns.map((c) => c.id),
      ['col-b', 'col-a'],
    );

    const delColRes = await fetch(
      `${baseUrl}/api/councils/${encodeURIComponent(session.id)}/matrix/columns/col-b`,
      { method: 'DELETE' },
    );
    assert.equal(delColRes.status, 200);
    const delColBody = (await delColRes.json()) as {
      ok: boolean;
      deletedColumnId: string;
      columns: Array<{ id: string }>;
      session?: unknown;
      matrix?: unknown;
    };
    assert.equal(delColBody.ok, true);
    assert.equal(delColBody.deletedColumnId, 'col-b');
    assert.equal(delColBody.session, undefined);
    assert.equal(delColBody.matrix, undefined);
    assert.deepEqual(
      delColBody.columns.map((c) => c.id),
      ['col-a'],
    );

    // 3. PATCH /prisma/decision
    const prismaRes = await fetch(
      `${baseUrl}/api/councils/${encodeURIComponent(session.id)}/prisma/decision`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ evidenceId: 'ev-1', decision: 'include', reason: 'Matches PICO' }),
      },
    );
    assert.equal(prismaRes.status, 200);
    const prismaBody = (await prismaRes.json()) as Record<string, unknown>;
    assert.equal(prismaBody.ok, true);
    assert.equal('session' in prismaBody, false);
    assert.equal('prismaScreening' in prismaBody, false);
    assert.equal((prismaBody.record as { decision: string }).decision, 'include');
    assert.equal((prismaBody.counts as { included: number }).included, 1);

    // 4. PUT /storm/personas & PATCH /storm/blind-spots/:blindSpotId
    const personaRes = await fetch(
      `${baseUrl}/api/councils/${encodeURIComponent(session.id)}/storm/personas`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          personas: [
            {
              id: 'cp-1',
              personaName: 'Statistician',
              disciplineLens: 'Biostatistics',
              mandate: 'Verify power',
            },
          ],
        }),
      },
    );
    assert.equal(personaRes.status, 200);
    const personaBody = (await personaRes.json()) as Record<string, unknown>;
    assert.equal(personaBody.ok, true);
    assert.equal('session' in personaBody, false);
    assert.equal((personaBody.customStormPersonas as Array<{ id: string }>).length, 1);

    const bsRes = await fetch(
      `${baseUrl}/api/councils/${encodeURIComponent(session.id)}/storm/blind-spots/bs-1`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'resolved' }),
      },
    );
    assert.equal(bsRes.status, 200);
    const bsBody = (await bsRes.json()) as Record<string, unknown>;
    assert.equal(bsBody.ok, true);
    assert.equal('session' in bsBody, false);
    assert.equal((bsBody.blindSpot as { status: string }).status, 'resolved');

    // 5. PATCH /api/councils/:id (rename), POST /routing-preset, POST /budget-action
    const renameRes = await fetch(
      `${baseUrl}/api/councils/${encodeURIComponent(session.id)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Renamed Compact Session' }),
      },
    );
    assert.equal(renameRes.status, 200);
    const renameBody = (await renameRes.json()) as Record<string, unknown>;
    assert.equal(renameBody.ok, true);
    assert.equal(renameBody.title, 'Renamed Compact Session');
    assert.equal('session' in renameBody, false);

    const presetRes = await fetch(
      `${baseUrl}/api/councils/${encodeURIComponent(session.id)}/routing-preset`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preset: 'fast' }),
      },
    );
    assert.equal(presetRes.status, 200);
    const presetBody = (await presetRes.json()) as Record<string, unknown>;
    assert.equal(presetBody.ok, true);
    assert.equal(presetBody.routingPreset, 'fast');
    assert.equal('session' in presetBody, false);

    const budgetRes = await fetch(
      `${baseUrl}/api/councils/${encodeURIComponent(session.id)}/budget-action`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'raise_cap', newCapUsd: 3.5 }),
      },
    );
    assert.equal(budgetRes.status, 200);
    const budgetBody = (await budgetRes.json()) as Record<string, unknown>;
    assert.equal(budgetBody.ok, true);
    assert.equal('session' in budgetBody, false);
    assert.equal((budgetBody.usage as { budgetCapUsd: number }).budgetCapUsd, 3.5);

    // 6. PATCH /epistemic-settings stays backwards-compatible by default and supports ?compact=1
    const epFullRes = await fetch(
      `${baseUrl}/api/councils/${encodeURIComponent(session.id)}/epistemic-settings`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ blockTier4Sources: true }),
      },
    );
    assert.equal(epFullRes.status, 200);
    const epFullBody = (await epFullRes.json()) as Record<string, unknown>;
    assert.ok(epFullBody.session, 'default epistemic-settings must remain backwards-compatible');

    const epCompactRes = await fetch(
      `${baseUrl}/api/councils/${encodeURIComponent(session.id)}/epistemic-settings?compact=1`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ blockTier4Sources: false }),
      },
    );
    assert.equal(epCompactRes.status, 200);
    const epCompactBody = (await epCompactRes.json()) as Record<string, unknown>;
    assert.equal(epCompactBody.ok, true);
    assert.equal('session' in epCompactBody, false);
  });
});

test('server/genaiTypes mirrors @google/genai Type and ThinkingLevel enums exactly', async () => {
  const sdk = await import('@google/genai');
  assert.deepEqual(LocalType, sdk.Type);
  assert.deepEqual(LocalThinkingLevel, sdk.ThinkingLevel);
});
