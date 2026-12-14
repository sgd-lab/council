import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { rerankCandidates, rerankLocalSync, type RerankCandidate } from './reranker';

describe('reranker', () => {
  it('rerankLocalSync promotes exact phrase, proximity, and numeric matches above loose lexical hits', () => {
    const candidates: RerankCandidate[] = [
      {
        id: 'c-loose',
        title: 'General Battery Overview',
        text: 'Electrolytes are used in many electrochemical systems. Room temperature operation varies widely.',
        baseScore: 0.62,
        vectorScore: 0.6,
        lexicalScore: 0.65,
      },
      {
        id: 'c-exact',
        title: 'Sulfide Solid-State Electrolytes',
        sectionHeading: 'Ionic Conductivity',
        text: 'The sulfide solid-state electrolyte achieved 25 mS/cm room-temperature ionic conductivity with zero dendrite growth.',
        baseScore: 0.58,
        vectorScore: 0.55,
        lexicalScore: 0.6,
      },
      {
        id: 'c-offtopic',
        title: 'Wind Turbine Aerodynamics',
        text: 'Offshore wind rotors achieve higher capacity factors at 140m hub heights.',
        baseScore: 0.4,
        vectorScore: 0.3,
        lexicalScore: 0.2,
      },
    ];

    const res = rerankLocalSync('sulfide solid-state electrolyte 25 mS/cm ionic conductivity', candidates, {
      topK: 3,
      blendWeight: 0.6,
    });

    assert.equal(res.provider, 'local');
    assert.equal(res.fallbackUsed, false);
    assert.equal(res.items.length, 3);
    assert.equal(res.items[0].id, 'c-exact');
    assert.ok(res.items[0].rerankScore > res.items[1].rerankScore);
    assert.ok(res.items[0].finalScore > res.items[1].finalScore);
  });

  it('supports BYOK Cohere rerank API adapter', async () => {
    const candidates: RerankCandidate[] = [
      { id: 'doc-a', text: 'First candidate passage.', baseScore: 0.5 },
      { id: 'doc-b', text: 'Second candidate passage with target fact.', baseScore: 0.4 },
    ];
    let capturedUrl = '';
    let capturedAuth = '';
    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      const headers = init?.headers as Record<string, string>;
      capturedAuth = headers?.Authorization ?? '';
      return new Response(
        JSON.stringify({
          results: [
            { index: 1, relevance_score: 0.96 },
            { index: 0, relevance_score: 0.22 },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const res = await rerankCandidates('target fact', candidates, {
      provider: 'cohere',
      apiKey: 'test-cohere-key',
      topK: 2,
      fetchImpl: mockFetch,
    });

    assert.equal(capturedUrl, 'https://api.cohere.com/v2/rerank');
    assert.equal(capturedAuth, 'Bearer test-cohere-key');
    assert.equal(res.provider, 'cohere');
    assert.equal(res.fallbackUsed, false);
    assert.equal(res.items[0].id, 'doc-b');
    assert.equal(res.items[0].rerankScore, 0.96);
  });

  it('supports BYOK Jina rerank API adapter', async () => {
    const candidates: RerankCandidate[] = [
      { id: 'j-1', text: 'Alpha passage', baseScore: 0.6 },
      { id: 'j-2', text: 'Beta passage', baseScore: 0.5 },
    ];
    let capturedUrl = '';
    const mockFetch: typeof fetch = async (input) => {
      capturedUrl = String(input);
      return new Response(
        JSON.stringify({
          results: [
            { index: 1, relevance_score: 0.91 },
            { index: 0, relevance_score: 0.15 },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const res = await rerankCandidates('beta', candidates, {
      provider: 'jina',
      apiKey: 'test-jina-key',
      fetchImpl: mockFetch,
    });

    assert.equal(capturedUrl, 'https://api.jina.ai/v1/rerank');
    assert.equal(res.provider, 'jina');
    assert.equal(res.items[0].id, 'j-2');
  });

  it('supports BYOK Voyage rerank API adapter', async () => {
    const candidates: RerankCandidate[] = [
      { id: 'v-1', text: 'Passage one', baseScore: 0.5 },
      { id: 'v-2', text: 'Passage two', baseScore: 0.5 },
    ];
    let capturedUrl = '';
    const mockFetch: typeof fetch = async (input) => {
      capturedUrl = String(input);
      return new Response(
        JSON.stringify({
          data: [
            { index: 1, relevance_score: 0.89 },
            { index: 0, relevance_score: 0.31 },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const res = await rerankCandidates('passage two', candidates, {
      provider: 'voyage',
      apiKey: 'test-voyage-key',
      fetchImpl: mockFetch,
    });

    assert.equal(capturedUrl, 'https://api.voyageai.com/v1/rerank');
    assert.equal(res.provider, 'voyage');
    assert.equal(res.items[0].id, 'v-2');
  });

  it('falls back cleanly to local deterministic reranker on API failure', async () => {
    const candidates: RerankCandidate[] = [
      { id: 'f-1', text: 'Unrelated topic on marine biology.', baseScore: 0.5 },
      { id: 'f-2', text: 'Exact plasma confinement scaling law in tokamaks.', baseScore: 0.5 },
    ];
    const failingFetch: typeof fetch = async () => new Response('upstream error', { status: 503 });

    const res = await rerankCandidates('plasma confinement scaling law', candidates, {
      provider: 'cohere',
      apiKey: 'test-key',
      fetchImpl: failingFetch,
    });

    assert.equal(res.provider, 'local');
    assert.equal(res.fallbackUsed, true);
    assert.equal(res.items[0].id, 'f-2');
  });
});
