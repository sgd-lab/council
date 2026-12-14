import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { EvidenceRecord } from '../src/council/types';
import { runInlineCopilotAssist } from './copilotService';
import {
  closeLibraryDb,
  computeSha256,
  setLibraryDbPathForTests,
  upsertLibraryDocument,
} from './libraryDb';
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

  it('computes queryEmbedding and retrieves semantically matched SQLite Library passages with reranking', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-copilot-emb-'));
    setLibraryDbPathForTests(path.join(tmpDir, 'library.db'));
    try {
      upsertLibraryDocument({
        sha256: computeSha256('vector-only-copilot-doc'),
        filename: 'thermal_runaway.pdf',
        title: 'Thermal Runaway Mitigation in Prismatic Cells',
        kind: 'pdf',
        mimeType: 'application/pdf',
        sizeBytes: 512,
        councilId: 'copilot-vec-council',
        pages: [{ pageNumber: 4, text: 'Aerogel ceramic barriers delayed propagation by 42 minutes.', wordCount: 8 }],
        chunks: [
          {
            id: 'c1',
            docId: 'pending',
            docTitle: 'Thermal Runaway Mitigation in Prismatic Cells',
            pageNumber: 4,
            sectionHeading: 'Propagation Barriers',
            chunkIndex: 0,
            text: 'Aerogel ceramic barriers delayed propagation by 42 minutes.',
            tokenEstimate: 12,
            charStart: 0,
            charEnd: 57,
            embedding: [0.0, 0.0, 0.99, 0.14],
            embeddingModel: 'test-embed',
          },
        ],
      });

      let embedCalledWith = '';
      let promptContents = '';
      const mockCaller: StructuredModelCaller = async (params) => {
        promptContents = params.contents;
        return {
          text: JSON.stringify({
            proposedText: 'Passive fire shields retard cell-to-cell cascading failures.',
            rationale: 'Grounded in Library passage on aerogel ceramic barriers.',
            citationsUsed: [],
          }),
          usedModel: 'test-copilot',
          durationMs: 5,
        };
      };

      const res = await runInlineCopilotAssist({
        councilId: 'copilot-vec-council',
        topic: 'Battery Safety',
        request: {
          action: 'find_citations',
          selectedText: 'Passive fire shields stop cascading heat failures.',
        },
        evidence: [],
        model: 'test-copilot',
        callModel: mockCaller,
        embedQuery: async (text) => {
          embedCalledWith = text;
          return [0.0, 0.0, 0.98, 0.15];
        },
      });

      assert.ok(embedCalledWith.includes('Passive fire shields'));
      assert.ok(promptContents.includes('Thermal Runaway Mitigation in Prismatic Cells'));
      assert.ok(promptContents.includes('42 minutes'));
      assert.ok(res.proposedText.includes('Passive fire shields'));
    } finally {
      closeLibraryDb();
      setLibraryDbPathForTests(null);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
