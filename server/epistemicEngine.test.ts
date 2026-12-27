import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { EvidenceRecord } from '../src/council/types';
import {
  classifyCitationStanceAcrossCorpus,
  classifyEpistemicTier,
  createRetractionWatchIndex,
  extractAtomicClaimsFromMarkdown,
  filterEvidenceByEpistemicPolicy,
  loadRetractionWatchFromCsv,
  runFullManuscriptClaimAudit,
  verifyDoiRetractionAndCrossmark,
  verifyPubMedRetractionAndErratum,
  verifyRetractionsForEvidence,
  type AuditedCitationStanceSummary,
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
  it('classifies peer-reviewed DOIs, .gov, and PubMed as Tier 1 without auto-promoting unverified vault_rag PDFs', () => {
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

    const unverifiedVault = classifyEpistemicTier(
      makeEv({ id: 'ev-4', provider: 'vault_rag', url: 'vault://doc-1' }),
    );
    assert.notEqual(unverifiedVault.tier, 1);
    assert.equal(unverifiedVault.tier, 3);
    assert.equal(unverifiedVault.classificationKind, 'user_unclassified');
    assert.match(unverifiedVault.reason, /user_unclassified/i);

    const peerReviewedVault = classifyEpistemicTier(
      makeEv({
        id: 'ev-5',
        provider: 'vault_rag',
        doi: '10.1038/s41586-026-00002-2',
        url: 'vault://doc-2',
      }),
    );
    assert.equal(peerReviewedVault.tier, 1);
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

  it('handles subdomains, suffix lookalikes, LinkedIn paths, ports, uppercase URLs, and invalid URLs accurately', () => {
    // Subdomain matching
    assert.equal(classifyEpistemicTier(makeEv({ id: 'e1', url: 'https://sub.nature.com/articles/123' })).tier, 1);
    assert.equal(classifyEpistemicTier(makeEv({ id: 'e2', url: 'HTTPS://WWW.NATURE.COM:443/articles/456' })).tier, 1);
    assert.equal(classifyEpistemicTier(makeEv({ id: 'e3', url: 'https://deep.bbc.co.uk/news/science' })).tier, 3);
    assert.equal(classifyEpistemicTier(makeEv({ id: 'e4', url: 'https://m.facebook.com/story.php?id=1' })).tier, 4);

    // Non-matching domain lookalikes must NOT falsely match
    assert.equal(classifyEpistemicTier(makeEv({ id: 'e5', url: 'https://fakenature.com/article' })).tier, 3);
    assert.equal(classifyEpistemicTier(makeEv({ id: 'e6', url: 'https://notreddit.com/post' })).tier, 3);

    // LinkedIn path-sensitive classification
    assert.equal(classifyEpistemicTier(makeEv({ id: 'e7', url: 'https://www.linkedin.com/posts/author_topic-123' })).tier, 4);
    assert.equal(classifyEpistemicTier(makeEv({ id: 'e8', url: 'https://www.linkedin.com/feed/update/urn:li:activity:1' })).tier, 4);
    assert.equal(classifyEpistemicTier(makeEv({ id: 'e9', url: 'https://www.linkedin.com/company/openai' })).tier, 3);

    // Blogspot / WordPress subdomains & international TLDs
    assert.equal(classifyEpistemicTier(makeEv({ id: 'e10', url: 'https://research.blogspot.co.uk/2026/entry' })).tier, 4);
    assert.equal(classifyEpistemicTier(makeEv({ id: 'e11', url: 'https://notes.wordpress.org/post' })).tier, 4);
    assert.equal(classifyEpistemicTier(makeEv({ id: 'e12', url: 'https://www.ox.ac.uk/research/paper' })).tier, 1);
    assert.equal(classifyEpistemicTier(makeEv({ id: 'e13', url: 'https://data.gov.uk/dataset/1' })).tier, 1);

    // Invalid URLs fallback behavior
    assert.equal(
      classifyEpistemicTier(makeEv({ id: 'e14', url: 'not-a-valid-url', title: 'Forum thread on reddit' })).tier,
      4,
    );
    assert.equal(
      classifyEpistemicTier(makeEv({ id: 'e15', url: 'not-a-valid-url', title: 'Neutral whitepaper', rawSnippet: 'Data summary' })).tier,
      3,
    );
  });
});

describe('epistemicEngine — Retraction, Crossmark, Retraction Watch & PubMed XML', () => {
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

  it('batches retraction checks across DOI, Retraction Watch local index, and PMID-only PubMed records', async () => {
    const rwIndex = loadRetractionWatchFromCsv([
      'Record ID,Title,OriginalPaperDOI,RetractionDOI,OriginalPaperPubMedID,Reason,RetractionDate,RetractionNature',
      '1001,"Fabricated Catalyst Study",10.1000/rw-retracted,10.1000/rw-notice,38000001,"+Falsification/Fabrication of Data",2025-05-01,Retraction',
    ].join('\n'));

    const mockFetch = (async (url: string | URL) => {
      const s = String(url);
      if (s.includes('eutils.ncbi.nlm.nih.gov') && s.includes('39990002')) {
        return new Response(
          `<PubmedArticleSet><PubmedArticle><MedlineCitation><Article><PublicationTypeList><PublicationType>Journal Article</PublicationType><PublicationType>Retracted Publication</PublicationType></PublicationTypeList></Article></MedlineCitation></PubmedArticle></PubmedArticleSet>`,
          { status: 200 },
        );
      }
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
        makeEv({ id: 'ev-4', doi: '10.1000/rw-retracted' }),
        makeEv({ id: 'ev-5', provider: 'pubmed', pmid: '39990002' }),
      ],
      { fetchImpl: mockFetch, retractionWatchIndex: rwIndex },
    );

    assert.equal(checkedCount, 4);
    assert.equal(retractedCount, 3);
    assert.equal(evidence.find((e) => e.id === 'ev-1')?.isRetracted, false);
    assert.equal(evidence.find((e) => e.id === 'ev-2')?.isRetracted, true);
    assert.equal(evidence.find((e) => e.id === 'ev-4')?.isRetracted, true);
    assert.ok(evidence.find((e) => e.id === 'ev-4')?.retractionNote?.includes('Retraction Watch'));
    assert.equal(evidence.find((e) => e.id === 'ev-5')?.isRetracted, true);
    assert.ok(evidence.find((e) => e.id === 'ev-5')?.retractionNote?.includes('Retracted Publication'));
  });

  it('detects PubMed Published Erratum without falsely marking paper retracted', async () => {
    const mockFetch = (async () =>
      new Response(
        `<PubmedArticleSet><PubmedArticle><MedlineCitation><Article><PublicationTypeList><PublicationType>Journal Article</PublicationType><PublicationType>Published Erratum</PublicationType></PublicationTypeList></Article></MedlineCitation></PubmedArticle></PubmedArticleSet>`,
        { status: 200 },
      )) as unknown as typeof fetch;

    const res = await verifyPubMedRetractionAndErratum('38112233', { fetchImpl: mockFetch });
    assert.equal(res.checked, true);
    assert.equal(res.isRetracted, false);
    assert.equal(res.hasErratum, true);
    assert.ok(res.note?.includes('Published Erratum'));

    const emptyRw = createRetractionWatchIndex();
    assert.equal(emptyRw.lookup({ pmid: '38112233' }), null);
  });
});

describe('epistemicEngine — Honest Citation-Stance Reporting', () => {
  it('surfaces explicit unaudited stance with zero fabricated counts instead of keyword-regex heuristics', () => {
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
    for (const item of enriched) {
      const stance = item.citationStance as AuditedCitationStanceSummary | undefined;
      assert.equal(stance?.status, 'unaudited');
      assert.equal(stance?.supporting, 0);
      assert.equal(stance?.contrasting, 0);
      assert.equal(stance?.mentioning, 0);
      assert.deepEqual(stance?.excerpts, []);
    }
  });

  it('preserves verified NLI or external citation stance data when already present', () => {
    const verifiedStance: AuditedCitationStanceSummary = {
      supporting: 2,
      contrasting: 1,
      mentioning: 3,
      excerpts: [],
      status: 'verified_nli',
    };
    const corpus: EvidenceRecord[] = [
      makeEv({ id: 'ev-1', citationStance: verifiedStance }),
      makeEv({ id: 'ev-2' }),
    ];

    const enriched = classifyCitationStanceAcrossCorpus(corpus);
    const ev1Stance = enriched.find((e) => e.id === 'ev-1')?.citationStance as AuditedCitationStanceSummary;
    const ev2Stance = enriched.find((e) => e.id === 'ev-2')?.citationStance as AuditedCitationStanceSummary;

    assert.equal(ev1Stance.status, 'verified_nli');
    assert.equal(ev1Stance.supporting, 2);
    assert.equal(ev1Stance.contrasting, 1);
    assert.equal(ev2Stance.status, 'unaudited');
    assert.equal(ev2Stance.supporting, 0);
  });
});

describe('epistemicEngine — 3-Stage Full-Manuscript Claim-Level NLI Auditor', () => {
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

  it('runs local fast-path for numeric/scope/retraction/uncited claims and escalates borderline claims without fabricating verified on LLM error', async () => {
    const markdown = [
      '## Findings',
      'Prototype solid-state battery cells achieved 450 Wh/kg energy density in 2026 [ev-1].',
      'Global adoption hit 80% in 2026 [ev-2].',
      'Retracted study claimed room-temperature operation [ev-3].',
      'Ghost citation claim [ev-99].',
      'Copper-bismuth electrochemical reduction membranes accelerate industrial decarbonization pathways [ev-4].',
      'Uncited meta-analysis found a 34% mortality reduction across 1,200 patients (p < 0.001).',
    ].join('\n\n');

    const evidence: EvidenceRecord[] = [
      makeEv({ id: 'ev-1', rawSnippet: 'Prototype solid-state battery cells achieved 450 Wh/kg energy density in Q1 2026.' }),
      makeEv({ id: 'ev-2', rawSnippet: 'US regional pilot adoption reached 8% in 2026.' }),
      makeEv({ id: 'ev-3', isRetracted: true, retractionNote: 'Retracted by Nature 2025' }),
      makeEv({ id: 'ev-4', rawSnippet: 'Electrochemical reduction over copper-bismuth membranes lowers overpotential under ambient conditions.' }),
    ];

    const okCaller: StructuredModelCaller = async () => ({
      text: JSON.stringify({
        results: [
          { claimIndex: 0, verdict: 'scope_overclaim', auditorNote: 'Source describes lab overpotential, not industrial decarbonization.' },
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

    assert.equal(okResult.summary.total, 6);
    assert.equal(okResult.summary.verified, 1);
    assert.equal(okResult.summary.granularBreakdown.supported, 1);
    assert.equal(okResult.summary.granularBreakdown.numeric_mismatch, 1);
    assert.equal(okResult.summary.granularBreakdown.retracted, 1);
    assert.equal(okResult.summary.granularBreakdown.scope_overclaim, 1);
    assert.equal(okResult.summary.granularBreakdown.uncited_claim, 1);
    assert.equal(okResult.summary.granularBreakdown.unsupported, 1);
    assert.equal(okResult.summary.llmEscalated, 1);

    const failingCaller: StructuredModelCaller = async () => {
      throw new Error('503 service unavailable');
    };

    const failResult = await runFullManuscriptClaimAudit({
      markdown,
      evidence,
      model: 'test-auditor',
      callModel: failingCaller,
      enableLocalFastPath: false,
    });

    assert.equal(failResult.summary.verified, 0);
    assert.equal(failResult.summary.unaudited, 3);
    assert.equal(failResult.summary.contradicted, 1);
    assert.equal(failResult.summary.unsupported, 2);
  });
});
