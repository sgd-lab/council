import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { EvidenceRecord } from '../src/council/types';
import {
  rankActiveLearningCandidates,
  type ActiveLearningLabel,
} from './activeLearningScreener';

function makeCorpus(): { evidence: EvidenceRecord[]; relevantIds: Set<string> } {
  const evidence: EvidenceRecord[] = [];
  const relevantIds = new Set<string>();

  for (let i = 1; i <= 15; i += 1) {
    const id = `rel-${i}`;
    relevantIds.add(id);
    evidence.push({
      id,
      provider: 'openalex',
      query: 'solid state sulfide electrolyte',
      url: `https://example.org/${id}`,
      title: `Sulfide Solid Electrolyte Lithium Dendrite Suppression Cycle Life ${i}`,
      rawSnippet: `All-solid-state lithium metal battery with argyrodite sulfide electrolyte achieved 480 Wh/kg and 1000 cycles with low interfacial impedance.`,
      extractedFacts: [],
      retrievedBy: 'scout',
      retrievedAt: '2026-12-13T00:00:00.000Z',
    });
  }

  for (let i = 1; i <= 85; i += 1) {
    const id = `irr-${i}`;
    evidence.push({
      id,
      provider: 'openalex',
      query: 'unrelated topics',
      url: `https://example.org/${id}`,
      title: `Agricultural Soil Nitrogen Crop Yield Irrigation Modeling ${i}`,
      rawSnippet: `Field survey of wheat and maize fertilizer scheduling under semi-arid rainfall variability across rural basins.`,
      extractedFacts: [],
      retrievedBy: 'scout',
      retrievedAt: '2026-12-13T00:00:00.000Z',
    });
  }

  return { evidence, relevantIds };
}

describe('activeLearningScreener — ASReview-Style Local Active Learning', () => {
  it('achieves strong lift over random order using TF-IDF logistic regression on live labels', () => {
    const { evidence, relevantIds } = makeCorpus();

    const labels: ActiveLearningLabel[] = [
      { evidenceId: 'rel-1', label: 'include' },
      { evidenceId: 'rel-2', label: 'include' },
      { evidenceId: 'irr-1', label: 'exclude' },
      { evidenceId: 'irr-2', label: 'exclude' },
      { evidenceId: 'irr-3', label: 'exclude' },
      { evidenceId: 'irr-4', label: 'exclude' },
    ];

    const result = rankActiveLearningCandidates({ evidence, labels });
    assert.equal(result.featureStats.modelMode, 'logistic_l2');
    assert.equal(result.rankedCandidates.length, 94);

    const top15 = result.rankedCandidates.slice(0, 15);
    const hitsInTop15 = top15.filter((c) => relevantIds.has(c.evidenceId)).length;
    const expectedRandomHits = (13 / 94) * 15;
    const lift = hitsInTop15 / expectedRandomHits;

    assert.ok(hitsInTop15 >= 11, `Expected >=11 relevant hits in top 15, got ${hitsInTop15}`);
    assert.ok(lift >= 4, `Expected >=4x lift over random, got ${lift.toFixed(2)}x`);
    assert.ok(top15[0].relevanceProbability > result.rankedCandidates[90].relevanceProbability);
  });

  it('incorporates optional dense embeddings and computes stopping heuristics accurately', () => {
    const { evidence } = makeCorpus();
    const embeddings: Record<string, number[]> = {};
    for (const ev of evidence) {
      embeddings[ev.id] = ev.id.startsWith('rel-') ? [0.95, 0.05, 0.1] : [0.05, 0.95, 0.1];
    }

    const labels: ActiveLearningLabel[] = [
      { evidenceId: 'rel-1', label: 'include' },
      ...Array.from({ length: 12 }, (_, idx) => ({
        evidenceId: `irr-${idx + 1}`,
        label: 'exclude' as const,
      })),
    ];

    const result = rankActiveLearningCandidates({
      evidence,
      labels,
      embeddings,
      consecutiveIrrelevantThreshold: 10,
    });

    assert.equal(result.featureStats.usedDenseEmbeddings, true);
    assert.equal(result.featureStats.embeddingDimension, 3);
    assert.equal(result.stoppingHeuristic.consecutiveIrrelevantCount, 12);
    assert.equal(result.stoppingHeuristic.shouldStop, true);
    assert.ok(result.rankedCandidates[0].evidenceId.startsWith('rel-'));
  });

  it('maintains ranking quality across repeated warm-started clicks and handles corpus copies/updates cleanly', () => {
    const { evidence, relevantIds } = makeCorpus();
    const embeddings: Record<string, number[]> = {};
    for (const ev of evidence) {
      embeddings[ev.id] = ev.id.startsWith('rel-') ? [0.9, 0.1, 0.2, 0.05] : [0.1, 0.9, 0.05, 0.2];
    }

    const labels: ActiveLearningLabel[] = [
      { evidenceId: 'rel-1', label: 'include' },
      { evidenceId: 'irr-1', label: 'exclude' },
      { evidenceId: 'irr-2', label: 'exclude' },
    ];

    // Cold click
    const cold = rankActiveLearningCandidates({ evidence, labels: [...labels], embeddings });
    assert.equal(cold.featureStats.modelMode, 'logistic_l2');
    assert.equal(cold.featureStats.usedDenseEmbeddings, true);

    // Warm click with shallow-copied evidence array
    labels.push({ evidenceId: 'rel-2', label: 'include' });
    const warm = rankActiveLearningCandidates({ evidence: [...evidence], labels: [...labels], embeddings });
    assert.equal(warm.rankedCandidates.length, evidence.length - labels.length);
    const top10Hits = warm.rankedCandidates.slice(0, 10).filter((c) => relevantIds.has(c.evidenceId)).length;
    assert.ok(top10Hits >= 9, `Expected >=9 relevant hits in top 10 on warm click, got ${top10Hits}`);

    // Explicit mutated corpus invalidates cache cleanly
    const modifiedEvidence = evidence.slice(0, 20);
    const smallRes = rankActiveLearningCandidates({ evidence: modifiedEvidence, labels: labels.slice(0, 2), embeddings });
    assert.equal(smallRes.stoppingHeuristic.totalDocuments, 20);
    assert.equal(smallRes.rankedCandidates.length, 18);
  });
});
