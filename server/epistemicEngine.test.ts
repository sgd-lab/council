import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { EvidenceRecord } from '../src/council/types';
import {
  classifyCitationStanceAcrossCorpus,
  classifyEpistemicTier,
  classifySentenceStance,
  extractAtomicClaimsFromMarkdown,
  filterEvidenceByEpistemicPolicy,
  runFullManuscriptClaimAudit,
  verifyDoiRetractionAndCrossmark,
  verifyRetractionsForEvidence,
} from './epistemicEngine';
import type { StructuredModelCaller } from './scholarlyPipeline';

function makeEv(overrides: Partial<EvidenceRecord> & { id: string }): EvidenceRecord {
  return {
    provider: 'google_search',
    query: 'test query',
    url: 'https://example.com/article',
    title: 'Sample Title',
    rawSnippet: 'Sample snippet text with empirical details.',
    extractedFacts: [],
    retrievedBy: 'scout-1',
    retrievedAt: '2026-12-06T00:00:00.000Z',
    ...overrides,
  };
}

describe('epistemicEngine — Source Tiering', () => {
  it('classifies peer-reviewed DOIs, .gov, PubMed, and vault docs as Tier 1', () => {
    assert.equal(
      classifyEpistemicTier(
        makeEv({ id: 'ev-1', provider: 'openalex', doi: '10.1038/s41586-026-00001-1', url: 'https://nature.com/articles/1' }),
      ).tier,
      1,
    );
    assert.equal(
      classifyEpistemicTier(
        makeEv({ id: 'ev-2', url: 'https://www.ferc.gov/reports/grid-2026' }),
      ).tier,
      1,
    );
    assert.equal(
      classifyEpistemicTier(
        makeEv({ id: 'ev-3', provider: 'pubmed', pmid: '39123456', url: 'https://pubmed.ncbi.nlm.nih.gov/39123456/' }),
      ).tier,
      1,
    );
    assert.equal(
      classifyEpistemicTier(
        makeEv({ id: 'ev-4', provider: 'vault_rag', url: 'vault://doc-1' }),
      ).tier,
      1,
    );
  });

  it('classifies arXiv, bioRxiv DOIs, and think-tank working papers as Tier 2', () => {
    assert.equal(
      classifyEpistemicTier(
        makeEv({ id: 'ev-1', provider: 'arxiv', arxivId: '2601.12345', doi: '10.48550/arXiv.2601.12345', url: 'https://arxiv.org/abs/2601.12345' }),
      ).tier,
      2,
    );
    assert.equal(
      classifyEpistemicTier(
        makeEv({ id: 'ev-2', doi: '10.1101/2026.01.01.123456', url: 'https://www.biorxiv.org/content/10.1101/2026.01.01.123456' }),
      ).tier,
      2,
    );
    assert.equal(
      classifyEpistemicTier(
        makeEv({ id: 'ev-3', url: 'https://www.nber.org/papers/w33001' }),
      ).tier,
      2,
    );
  });

  it('classifies reputable press as Tier 3 and social/blog spam as Tier 4', () => {
    assert.equal(
      classifyEpistemicTier(
        makeEv({ id: 'ev-1', url: 'https://www.reuters.com/technology/solid-state-2026' }),
      ).tier,
      3,
    );
    assert.equal(
      classifyEpistemicTier(
        makeEv({ id: 'ev-2', url: 'https://www.facebook.com/groups/batteries/posts/12345' }),
      ).tier,
      4,
    );
    assert.equal(
      classifyEpistemicTier(
        makeEv({ id: 'ev-3', url: 'https://www.reddit.com/r/science/comments/abc123' }),
      ).tier,
      4,
    );
    assert.equal(
      classifyEpistemicTier(
        makeEv({ id: 'ev-4', url: 'https://x.com/randomuser/status/999999' }),
      ).tier,
      4,
    );
    assert.equal(
      classifyEpistemicTier(
        makeEv({ id: 'ev-5', url: 'https://medium.com/@blogger/hot-take' }),
      ).tier,
      4,
    );
  });

  it('enforces blockTier4Sources policy cleanly', () => {
    const records = [
      makeEv({ id: 'ev-1', doi: '10.1038/test', url: 'https://nature.com/a' }),
      makeEv({ id: 'ev-2', url: 'https://facebook.com/post/1' }),
      makeEv({ id: 'ev-3', url: 'https://reddit.com/r/test/1' }),
    ];
    const blocked = filterEvidenceByEpistemicPolicy(records, true);
    assert.deepEqual(blocked.allowed.map((e) => e.id), ['ev-1']);
    assert.deepEqual(blocked.blocked.map((e) => e.id), ['ev-2', 'ev-3']);
    assert.equal(blocked.blocked.every((e) => e.tierBlocked), true);
    assert.equal(blocked.tierBreakdown[1], 1);
    assert.equal(blocked.tierBreakdown[4], 2);

    const unblocked = filterEvidenceByEpistemicPolicy(records, false);
    assert.equal(unblocked.allowed.length, 3);
    assert.equal(unblocked.blocked.length, 0);
  });
});

describe('epistemicEngine — Retraction & Crossmark Verification', () => {
  it('detects retractions via Crossref Crossmark updated-by and OpenAlex is_retracted', async () => {
    const mockFetch = (async (url: string | URL) => {
      const s = String(url);
      if (s.includes('api.crossref.org')) {
        return new Response(
          JSON.stringify({
            message: {
              title: ['Superconductor Study'],
              'updated-by': [{ type: 'retraction', label: 'Retraction', DOI: '10.1038/retract-1' }],
            },
          }),
          { status: 200 },
        );
      }
      if (s.includes('api.openalex.org')) {
        return new Response(
          JSON.stringify({ id: 'W123', is_retracted: true }),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;

    const result = await verifyDoiRetractionAndCrossmark('https://doi.org/10.1038/s41586-023-05742-0', {
      fetchImpl: mockFetch,
    });
    assert.equal(result.crossmarkChecked, true);
    assert.equal(result.isRetracted, true);
    assert.ok(result.retractionNote?.includes('Retraction'));
    assert.ok(result.retractionNote?.includes('OpenAlex'));
  });

  it('batches retraction checks across evidence records', async () => {
    const mockFetch = (async (url: string | URL) => {
      const s = String(url);
      if (s.includes('bad-doi')) {
        return new Response(JSON.stringify({ is_retracted: true, message: {} }), { status: 200 });
      }
      return new Response(JSON.stringify({ is_retracted: false, message: {} }), { status: 200 });
    }) as unknown as typeof fetch;

    const { evidence, checkedCount, retractedCount } = await verifyRetractionsForEvidence(
      [
        makeEv({ id: 'ev-1', doi: '10.1000/good-doi' }),
        makeEv({ id: 'ev-2', doi: '10.1000/bad-doi' }),
        makeEv({ id: 'ev-3' }),
      ],
      { fetchImpl: mockFetch },
    );

    assert.equal(checkedCount, 2);
    assert.equal(retractedCount, 1);
    assert.equal(evidence.find((e) => e.id === 'ev-1')?.isRetracted, false);
    assert.equal(evidence.find((e) => e.id === 'ev-2')?.isRetracted, true);
  });
});

describe('epistemicEngine — Open Citation-Stance Classifier', () => {
  it('distinguishes supporting, contrasting, and mentioning sentences', () => {
    assert.equal(
      classifySentenceStance('Our replication study confirms Smith (2024) and validates their core finding.'),
      'supporting',
    );
    assert.equal(
      classifySentenceStance('However, our trials directly contradict Smith (2024) and failed to replicate the effect.'),
      'contrasting',
    );
    assert.equal(
      classifySentenceStance('Smith (2024) introduced the baseline dataset used for preprocessing.'),
      'mentioning',
    );
  });

  it('computes cross-corpus citation stance summaries prioritizing contrasting excerpts', () => {
    const corpus: EvidenceRecord[] = [
      makeEv({
        id: 'ev-1',
        title: 'Solid State Electrolyte Conductivity Benchmark',
        authors: ['Elena Vance'],
        publicationYear: 2024,
        rawSnippet: 'Vance 2024 reports 12 mS/cm ionic conductivity.',
      }),
      makeEv({
        id: 'ev-2',
        title: 'Independent Replication of Vance Benchmark',
        rawSnippet: 'Our laboratory measurements directly contradict Vance (2024), finding only 3.1 mS/cm under realistic stack pressure.',
        citedFromEvidenceId: 'ev-1',
      }),
      makeEv({
        id: 'ev-3',
        title: 'Follow-up Validation Study',
        rawSnippet: 'These results corroborate Vance (2024) at elevated temperatures.',
        citedFromEvidenceId: 'ev-1',
      }),
    ];

    const enriched = classifyCitationStanceAcrossCorpus(corpus);
    const target = enriched.find((e) => e.id === 'ev-1');
    assert.equal(target?.citationStance?.contrasting, 1);
    assert.equal(target?.citationStance?.supporting, 1);
    assert.equal(target?.citationStance?.excerpts?.[0]?.stance, 'contrasting');
  });
});

describe('epistemicEngine — Full-Manuscript Claim-Level NLI Auditor', () => {
  it('extracts claims across 100% of a long (>12k char) manuscript without truncation', () => {
    const filler = 'Background prose without citations. '.repeat(350);
    const markdown = [
      '# Long Report',
      '## Section 1',
      'Early claim with empirical support [ev-1].',
      filler,
      '## Section 2',
      'Late claim past 12,000 characters that must still be audited [ev-2, ev-3].',
    ].join('\n\n');

    const claims = extractAtomicClaimsFromMarkdown(markdown);
    assert.equal(claims.length, 3);
    assert.deepEqual(claims.map((c) => c.evidenceId), ['ev-1', 'ev-2', 'ev-3']);
    assert.equal(claims[2].sectionSlug, 'section-2');
  });

  it('grades verified / partially_supported / contradicted / unsupported and NEVER rubber-stamps verified on error', async () => {
    const markdown = [
      '## Findings',
      'Battery energy density reached 450 Wh/kg in 2026 [ev-1].',
      'Global adoption hit 80% in 2026 [ev-2].',
      'Retracted study claimed room-temperature operation [ev-3].',
      'Ghost citation claim [ev-99].',
    ].join('\n\n');

    const evidence: EvidenceRecord[] = [
      makeEv({ id: 'ev-1', rawSnippet: 'Prototype cells achieved 450 Wh/kg in Q1 2026.' }),
      makeEv({ id: 'ev-2', rawSnippet: 'US regional pilot adoption reached 8% in 2026.' }),
      makeEv({ id: 'ev-3', isRetracted: true, retractionNote: 'Retracted by Nature 2025' }),
    ];

    const okCaller: StructuredModelCaller = async () => ({
      text: JSON.stringify({
        results: [
          { claimIndex: 0, verdict: 'verified', auditorNote: 'Matches 450 Wh/kg in 2026.' },
          { claimIndex: 1, verdict: 'partially_supported', auditorNote: 'Source states 8% US pilot, not 80% global.' },
        ],
      }),
      usedModel: 'test-auditor',
      durationMs: 10,
    });

    const okResult = await runFullManuscriptClaimAudit({
      markdown,
      evidence,
      model: 'test-auditor',
      callModel: okCaller,
    });

    assert.equal(okResult.summary.total, 4);
    assert.equal(okResult.summary.verified, 1);
    assert.equal(okResult.summary.partiallySupported, 1);
    assert.equal(okResult.summary.contradicted, 1);
    assert.equal(okResult.summary.unsupported, 1);

    const failingCaller: StructuredModelCaller = async () => {
      throw new Error('503 service unavailable');
    };

    const failResult = await runFullManuscriptClaimAudit({
      markdown,
      evidence,
      model: 'test-auditor',
      callModel: failingCaller,
    });

    assert.equal(failResult.summary.verified, 0);
    assert.equal(failResult.summary.unaudited, 2);
    assert.equal(failResult.summary.contradicted, 1);
    assert.equal(failResult.summary.unsupported, 1);
  });
});
