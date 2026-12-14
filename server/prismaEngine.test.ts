import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { EvidenceRecord } from '../src/council/types';
import {
  computeCohensKappa,
  createInitialPrisma2020State,
  deduplicatePrismaRecords,
  detectPrismaConflicts,
  interpretCohensKappa,
  recordPrismaStageDecision,
} from './prismaEngine';

function makeEv(overrides: Partial<EvidenceRecord> & { id: string }): EvidenceRecord {
  return {
    provider: 'openalex',
    query: 'clinical trials',
    url: `https://example.org/${overrides.id}`,
    title: `Study ${overrides.id}`,
    rawSnippet: 'Snippet.',
    extractedFacts: [],
    retrievedBy: 'scout-1',
    retrievedAt: '2026-12-13T00:00:00.000Z',
    ...overrides,
  };
}

describe('prismaEngine — Deterministic Deduplication & Audit Log', () => {
  it('deduplicates deterministically via DOI -> PMID -> normalized title+year and records full audit pairs', () => {
    const evidence = [
      makeEv({ id: 'ev-1', doi: 'https://doi.org/10.1000/ABC', title: 'Alpha Trial', publicationYear: 2024 }),
      makeEv({ id: 'ev-2', doi: '10.1000/abc', title: 'Alpha Trial (PubMed Mirror)', publicationYear: 2024, fullTextExcerpt: 'Full text '.repeat(40) }),
      makeEv({ id: 'ev-3', pmid: 'PMID: 38123456', title: 'Beta Cohort', publicationYear: 2023 }),
      makeEv({ id: 'ev-4', pmid: '38123456', title: 'Beta Cohort Study', publicationYear: 2023 }),
      makeEv({ id: 'ev-5', title: 'Gamma: Meta-Analysis of Outcomes!', publicationYear: 2022 }),
      makeEv({ id: 'ev-6', title: 'gamma meta analysis of outcomes', publicationYear: 2022 }),
      makeEv({ id: 'ev-7', title: 'Gamma: Meta-Analysis of Outcomes!', publicationYear: 2025 }),
    ];

    const dedup = deduplicatePrismaRecords(evidence);
    assert.equal(dedup.identifiedCount, 7);
    assert.equal(dedup.uniqueCount, 4);
    assert.equal(dedup.duplicatesRemoved, 3);
    assert.equal(dedup.canonicalOf['ev-1'], 'ev-2');
    assert.equal(dedup.canonicalOf['ev-4'], 'ev-3');
    assert.equal(dedup.canonicalOf['ev-6'], 'ev-5');
    assert.equal(dedup.canonicalOf['ev-7'], 'ev-7');

    const matchTypes = dedup.auditLog.map((p) => p.matchType).sort();
    assert.deepEqual(matchTypes, ['doi', 'pmid', 'title_year']);
  });
});

describe('prismaEngine — Two-Stage PRISMA 2020 Flow & Exclusion Reason Codes', () => {
  it('separates Stage 1 Title/Abstract from Stage 2 Full-Text Eligibility with standard exclusion codes', () => {
    const evidence = [
      makeEv({ id: 'ev-1', doi: '10.1000/1', title: 'Trial 1' }),
      makeEv({ id: 'ev-2', doi: '10.1000/1', title: 'Trial 1 Duplicate' }),
      makeEv({ id: 'ev-3', doi: '10.1000/3', title: 'Trial 3' }),
      makeEv({ id: 'ev-4', doi: '10.1000/4', title: 'Trial 4' }),
      makeEv({ id: 'ev-5', doi: '10.1000/5', title: 'Trial 5' }),
      makeEv({ id: 'ev-6', doi: '10.1000/6', title: 'Trial 6' }),
    ];

    let state = createInitialPrisma2020State(evidence);
    assert.equal(state.counts.identified, 6);
    assert.equal(state.counts.duplicatesRemoved, 1);
    assert.equal(state.counts.unscreenedCount, 5);

    state = recordPrismaStageDecision(state, {
      evidenceId: 'ev-1',
      stage: 'title_abstract',
      decision: 'include',
      reviewerId: 'human',
    });
    state = recordPrismaStageDecision(state, {
      evidenceId: 'ev-1',
      stage: 'full_text',
      decision: 'include',
      reviewerId: 'human',
    });

    state = recordPrismaStageDecision(state, {
      evidenceId: 'ev-3',
      stage: 'title_abstract',
      decision: 'exclude',
      reviewerId: 'human',
      reason: 'Animal study only',
    });

    state = recordPrismaStageDecision(state, {
      evidenceId: 'ev-4',
      stage: 'title_abstract',
      decision: 'include',
      reviewerId: 'human',
    });
    state = recordPrismaStageDecision(state, {
      evidenceId: 'ev-4',
      stage: 'full_text',
      decision: 'exclude',
      reviewerId: 'human',
      exclusionReasonCode: 'wrong_population',
    });

    state = recordPrismaStageDecision(state, {
      evidenceId: 'ev-5',
      stage: 'title_abstract',
      decision: 'include',
      reviewerId: 'human',
    });
    state = recordPrismaStageDecision(state, {
      evidenceId: 'ev-5',
      stage: 'full_text',
      decision: 'exclude',
      reviewerId: 'human',
      exclusionReasonCode: 'full_text_unavailable',
    });

    assert.equal(state.counts.identified, 6);
    assert.equal(state.counts.duplicatesRemoved, 1);
    assert.equal(state.counts.recordsScreened, 4);
    assert.equal(state.counts.recordsExcludedTitleAbstract, 1);
    assert.equal(state.counts.reportsSoughtForRetrieval, 3);
    assert.equal(state.counts.reportsNotRetrieved, 1);
    assert.equal(state.counts.reportsAssessedForEligibility, 2);
    assert.equal(state.counts.reportsExcludedFullText, 1);
    assert.equal(state.counts.fullTextExclusionReasons.wrong_population, 1);
    assert.equal(state.counts.fullTextExclusionReasons.full_text_unavailable, 1);
    assert.equal(state.counts.studiesIncluded, 1);
    assert.equal(state.counts.unscreenedCount, 1);
  });
});

describe('prismaEngine — Dual-Reviewer Conflict Detection & Cohen Kappa', () => {
  it('computes exact Cohen kappa and detects reviewer disagreements', () => {
    const exactPairs = [
      ...Array.from({ length: 20 }, () => ({ a: 'include', b: 'include' })),
      ...Array.from({ length: 5 }, () => ({ a: 'include', b: 'exclude' })),
      ...Array.from({ length: 5 }, () => ({ a: 'exclude', b: 'include' })),
      ...Array.from({ length: 20 }, () => ({ a: 'exclude', b: 'exclude' })),
    ];
    assert.equal(computeCohensKappa(exactPairs), 0.6);
    assert.equal(interpretCohensKappa(0.6), 'moderate');
    assert.equal(computeCohensKappa([{ a: 'include', b: 'include' }]), 1);
    assert.equal(computeCohensKappa([]), null);

    const evidence = [
      makeEv({ id: 'ev-1' }),
      makeEv({ id: 'ev-2' }),
      makeEv({ id: 'ev-3' }),
      makeEv({ id: 'ev-4' }),
    ];
    let state = createInitialPrisma2020State(evidence);

    const votes: Array<{ id: string; human: 'include' | 'exclude'; model: 'include' | 'exclude' }> = [
      { id: 'ev-1', human: 'include', model: 'include' },
      { id: 'ev-2', human: 'exclude', model: 'exclude' },
      { id: 'ev-3', human: 'include', model: 'exclude' },
      { id: 'ev-4', human: 'exclude', model: 'exclude' },
    ];
    for (const v of votes) {
      state = recordPrismaStageDecision(state, {
        evidenceId: v.id,
        stage: 'title_abstract',
        decision: v.human,
        reviewerId: 'human',
      });
      state = recordPrismaStageDecision(state, {
        evidenceId: v.id,
        stage: 'title_abstract',
        decision: v.model,
        reviewerId: 'model',
      });
    }

    const report = detectPrismaConflicts(state, {
      stage: 'title_abstract',
      reviewerA: 'human',
      reviewerB: 'model',
    });

    assert.equal(report.totalCompared, 4);
    assert.equal(report.agreements, 3);
    assert.equal(report.disagreements, 1);
    assert.equal(report.percentAgreement, 75);
    assert.equal(report.cohensKappa, 0.5);
    assert.equal(report.kappaInterpretation, 'moderate');
    assert.equal(report.conflicts.length, 1);
    assert.equal(report.conflicts[0].evidenceId, 'ev-3');
  });
});
