import test from 'node:test';
import assert from 'node:assert/strict';
import { CouncilClient, parseStreamSeqHeader } from './client';

test('parseStreamSeqHeader extracts valid non-negative integers strictly', () => {
  assert.equal(parseStreamSeqHeader(new Headers({ 'X-Council-Stream-Seq': '42' })), 42);
  assert.equal(parseStreamSeqHeader(new Headers({ 'x-council-stream-seq': '0' })), 0);
  assert.equal(parseStreamSeqHeader(new Headers({ 'X-Council-Stream-Seq': '-5' })), null);
  assert.equal(parseStreamSeqHeader(new Headers({ 'X-Council-Stream-Seq': 'abc' })), null);
  assert.equal(parseStreamSeqHeader(new Headers()), null);
});

test('CouncilClient attaches X-Council-Stream-Seq header when response lacks streamSeq', async () => {
  const client = new CouncilClient({
    fetchImpl: async () =>
      new Response(JSON.stringify({ id: 'c1', title: 'Test' }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'X-Council-Stream-Seq': '17',
        },
      }),
  });
  const res = await client.getCouncil('c1');
  assert.equal(res.streamSeq, 17);
  assert.equal(res.id, 'c1');
});

test('CouncilClient rejects malformed JSON and empty 200 bodies instead of resolving {} (C-30)', async () => {
  const badJsonClient = new CouncilClient({
    fetchImpl: async () => new Response('<html>oops</html>', { status: 200 }),
  });
  await assert.rejects(() => badJsonClient.getCouncil('c1'), /Malformed JSON/);

  const emptyClient = new CouncilClient({
    fetchImpl: async () => new Response('', { status: 200 }),
  });
  await assert.rejects(() => emptyClient.getCouncil('c1'), /Empty response body/);
});

test('CouncilClient retries idempotent GET on 503 and enforces request timeouts (C-30)', async () => {
  let calls = 0;
  const retryClient = new CouncilClient({
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) return new Response(JSON.stringify({ error: 'busy' }), { status: 503 });
      return new Response(JSON.stringify({ councils: [] }), { status: 200 });
    },
  });
  const out = await retryClient.listCouncils();
  assert.deepEqual(out.councils, []);
  assert.equal(calls, 2);

  const timeoutClient = new CouncilClient({
    defaultGetTimeoutMs: 40,
    fetchImpl: (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'AbortError'));
        });
      }),
  });
  await assert.rejects(() => timeoutClient.getCouncil('slow'), /timed out/i);
});

test('CouncilClient removes duplicate legacy subscribeStream helper (A-07) and exposes Phase 1-3 endpoints', async () => {
  const recorded: Array<{ url: string; method: string }> = [];
  const client = new CouncilClient({
    fetchImpl: async (input, init) => {
      recorded.push({ url: String(input), method: init?.method ?? 'GET' });
      return new Response(JSON.stringify({ ok: true, items: [], messages: [], summaries: [], checkpoints: [], branches: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'X-Council-Stream-Seq': '9' },
      });
    },
  });

  assert.equal('subscribeStream' in client, false);

  await client.getMessagesPage('c 1', { limit: 60, beforeSeq: 120, branchId: 'main' });
  await client.getBoardPage('c 1', { limit: 100, beforeSeq: 200, channel: 'sources' });
  await client.getArtifact('c 1', 'art-1', { limitChars: 4000 });
  await client.listPinnedMemory('c 1', true);
  await client.createPinnedMemory('c 1', { kind: 'goal', title: 'T', content: 'C' });
  await client.updatePinnedMemory('c 1', 'pm-1', { active: false });
  await client.deletePinnedMemory('c 1', 'pm-1');
  await client.listCompactions('c 1', { scope: 'chat' });
  await client.getCompactionMessages('c 1', 'sum-1');
  await client.compactSession('c 1', { force: true });
  await client.getContextBudget('c 1', { model: 'gemini-4-hydrogen' });
  await client.updateContextBudgetRatio('c 1', 0.85);
  await client.listBranches('c 1');
  await client.listCheckpoints('c 1', { status: 'interrupted' });
  await client.resumeRun('c 1', 'run-1');
  await client.recallChat('c 1', { q: 'SMR', scope: 'chat' });

  assert.equal(recorded[0].url, '/api/councils/c%201/messages?limit=60&beforeSeq=120&branchId=main');
  assert.equal(recorded[1].url, '/api/councils/c%201/board?limit=100&beforeSeq=200&channel=sources');
  assert.equal(recorded[4].method, 'POST');
  assert.equal(recorded[5].method, 'PATCH');
  assert.equal(recorded[6].method, 'DELETE');
  assert.equal(recorded[11].url, '/api/councils/c%201/context-budget');
  assert.equal(recorded[11].method, 'PATCH');
  assert.equal(recorded[14].url, '/api/councils/c%201/runs/run-1/resume');
  assert.equal(recorded[14].method, 'POST');
});
