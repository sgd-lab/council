import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { EvidenceRecord } from '../src/council/types';
import { runInlineCopilotAssist } from './copilotService';
import type { StructuredModelCaller } from './scholarlyPipeline';

function makeEv(overrides: Partial<EvidenceRecord> & { id: string }): EvidenceRecord {
  return {
    provider: 'openalex',
    query: 'grid storage',
    url: 'https://nature.com/articles/grid',
    title: 'Utility-Scale Grid Storage 2026',
    rawSnippet: 'Lithium-iron-phosphate pack costs reached $115/kWh in Q1 2026.',
    extractedFacts: [],
    retrievedBy: 'scout-1',
    retrievedAt: '2026-12-06T00:00:00.000Z',
    ...overrides,
  };
}

describe('copilotService — Grounded Inline Writing Copilot', () => {
  it('verifies claims against evidence, filters invalid citation IDs, and returns structured diff proposals', async () => {
    const evidence = [
      makeEv({ id: 'ev-1' }),
      makeEv({ id: 'ev-2', title: 'Retracted Study', isRetracted: true }),
    ];

    const mockCaller: StructuredModelCaller = async (params) => {
      assert.equal(params.contents.includes('Retracted Study'), false);
      return {
        text: JSON.stringify({
          proposedText: 'LFP pack costs reached $115/kWh in Q1 2026 [ev-1].',
          rationale: 'Corrected $80/kWh claim to $115/kWh per ev-1.',
          citationsUsed: ['ev-1', 'ev-999'],
          verdict: 'partially_supported',
          supportingQuotes: [
            { evidenceId: 'ev-1', title: 'Utility-Scale Grid Storage 2026', quote: 'reached $115/kWh in Q1 2026' },
          ],
        }),
        usedModel: 'test-copilot',
        durationMs: 8,
      };
    };

    const result = await runInlineCopilotAssist({
      councilId: 'test-council',
      topic: 'Grid Storage',
      request: {
        action: 'verify_claim',
        selectedText: 'LFP pack costs fell to $80/kWh in 2026 [ev-1].',
      },
      evidence,
      model: 'test-copilot',
      callModel: mockCaller,
    });

    assert.equal(result.verdict, 'partially_supported');
    assert.deepEqual(result.citationsUsed, ['ev-1']);
    assert.ok(result.proposedText.includes('$115/kWh'));
    assert.equal(result.supportingQuotes?.[0]?.evidenceId, 'ev-1');
  });

  it('never fabricates a verified verdict on LLM failure and preserves original text', async () => {
    const failingCaller: StructuredModelCaller = async () => {
      throw new Error('rate limit exceeded');
    };

    const result = await runInlineCopilotAssist({
      councilId: 'test-council',
      topic: 'Grid Storage',
      request: {
        action: 'verify_claim',
        selectedText: 'Global capacity doubled.',
      },
      evidence: [makeEv({ id: 'ev-1' })],
      model: 'test-copilot',
      callModel: failingCaller,
    });

    assert.equal(result.verdict, 'unaudited');
    assert.equal(result.proposedText, 'Global capacity doubled.');
    assert.ok(result.rationale.includes('rate limit exceeded'));
  });
});
