import type { EvidenceRecord } from '../src/council/types';

export type ActiveLearningLabelValue = 'include' | 'exclude';

export interface ActiveLearningLabel {
  evidenceId: string;
  label: ActiveLearningLabelValue;
  labeledAt?: string;
}

export interface ActiveLearningCandidateScore {
  evidenceId: string;
  priorityScore: number;
  relevanceProbability: number;
  rank: number;
}

export interface ActiveLearningStoppingStats {
  totalDocuments: number;
  labeledCount: number;
  includedCount: number;
  excludedCount: number;
  unlabeledCount: number;
  consecutiveIrrelevantCount: number;
  consecutiveIrrelevantThreshold: number;
  estimatedRemainingRelevant: number;
  estimatedRecall: number;
  targetRecall: number;
  shouldStop: boolean;
  reason: string;
}

export interface ActiveLearningRankingResult {
  rankedCandidates: ActiveLearningCandidateScore[];
  stoppingHeuristic: ActiveLearningStoppingStats;
  featureStats: {
    vocabularySize: number;
    embeddingDimension: number;
    usedDenseEmbeddings: boolean;
    modelMode: 'logistic_l2' | 'positive_centroid' | 'uninitialized';
  };
}

export interface ActiveLearningRankOptions {
  evidence: EvidenceRecord[];
  labels: ActiveLearningLabel[];
  embeddings?: Record<string, number[]>;
  l2Lambda?: number;
  epochs?: number;
  learningRate?: number;
  targetRecall?: number;
  consecutiveIrrelevantThreshold?: number;
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'were', 'was', 'are',
  'have', 'has', 'had', 'not', 'but', 'can', 'will', 'their', 'they', 'been',
  'into', 'than', 'then', 'also', 'more', 'most', 'such', 'these', 'those',
  'between', 'among', 'during', 'after', 'before', 'over', 'under', 'about',
  'which', 'while', 'where', 'when', 'what', 'there', 'here', 'both', 'each',
  'other', 'some', 'many', 'only', 'very', 'using', 'used', 'based', 'study',
  'paper', 'results', 'methods', 'conclusion', 'background', 'objective',
]);

interface SparseVector {
  indices: number[];
  values: number[];
}

function tokenizeDocument(ev: EvidenceRecord): string[] {
  const raw = [
    ev.title || '',
    ev.title || '',
    ev.rawSnippet || '',
    (ev.fullTextExcerpt || '').slice(0, 1800),
    ev.venue || '',
    (ev.extractedFacts ?? []).join(' '),
  ].join(' ');

  const tokens = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t));

  return tokens;
}

function buildTfIdfMatrix(
  evidence: EvidenceRecord[],
  maxVocab = 4096,
): { vectors: SparseVector[]; vocabSize: number } {
  const docTokens = evidence.map(tokenizeDocument);
  const docFreq = new Map<string, number>();

  for (const tokens of docTokens) {
    const seen = new Set(tokens);
    for (const tok of seen) {
      docFreq.set(tok, (docFreq.get(tok) ?? 0) + 1);
    }
  }

  const totalDocs = Math.max(1, evidence.length);
  const rankedTerms = Array.from(docFreq.entries())
    .filter(([, df]) => df >= 1 && (totalDocs <= 3 || df < totalDocs))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, maxVocab);

  const termToIdx = new Map<string, number>();
  const idf = new Float64Array(rankedTerms.length);
  for (let i = 0; i < rankedTerms.length; i += 1) {
    termToIdx.set(rankedTerms[i][0], i);
    idf[i] = Math.log((totalDocs + 1) / (rankedTerms[i][1] + 1)) + 1;
  }

  const vectors: SparseVector[] = docTokens.map((tokens) => {
    const tf = new Map<number, number>();
    for (const tok of tokens) {
      const idx = termToIdx.get(tok);
      if (idx !== undefined) {
        tf.set(idx, (tf.get(idx) ?? 0) + 1);
      }
    }
    const indices: number[] = [];
    const values: number[] = [];
    let normSq = 0;
    for (const [idx, count] of tf.entries()) {
      const weight = (1 + Math.log(count)) * idf[idx];
      indices.push(idx);
      values.push(weight);
      normSq += weight * weight;
    }
    const norm = Math.sqrt(normSq) || 1;
    for (let i = 0; i < values.length; i += 1) {
      values[i] /= norm;
    }
    return { indices, values };
  });

  return { vectors, vocabSize: rankedTerms.length };
}

function normalizeDenseVector(vec: number[]): number[] {
  let normSq = 0;
  for (let i = 0; i < vec.length; i += 1) {
    normSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(normSq);
  if (!Number.isFinite(norm) || norm <= 1e-12) {
    return vec.map(() => 0);
  }
  return vec.map((v) => v / norm);
}

function sigmoid(z: number): number {
  if (z >= 35) return 1 - 1e-15;
  if (z <= -35) return 1e-15;
  return 1 / (1 + Math.exp(-z));
}

function dotSparse(vec: SparseVector, weights: Float64Array): number {
  let sum = 0;
  for (let i = 0; i < vec.indices.length; i += 1) {
    sum += vec.values[i] * weights[vec.indices[i]];
  }
  return sum;
}

function dotDense(vec: number[] | undefined, weights: Float64Array, offset: number): number {
  if (!vec) return 0;
  let sum = 0;
  for (let i = 0; i < vec.length; i += 1) {
    sum += vec[i] * weights[offset + i];
  }
  return sum;
}

function computeConsecutiveIrrelevant(labels: ActiveLearningLabel[]): number {
  let streak = 0;
  for (let i = labels.length - 1; i >= 0; i -= 1) {
    if (labels[i].label === 'exclude') {
      streak += 1;
    } else {
      break;
    }
  }
  return streak;
}

export function rankActiveLearningCandidates(
  options: ActiveLearningRankOptions,
): ActiveLearningRankingResult {
  const { evidence, labels, embeddings } = options;
  const totalDocuments = evidence.length;
  const targetRecall = Math.max(0.5, Math.min(0.99, options.targetRecall ?? 0.95));
  const consecutiveIrrelevantThreshold =
    options.consecutiveIrrelevantThreshold ?? Math.max(10, Math.round(totalDocuments * 0.1));

  const labelById = new Map<string, ActiveLearningLabelValue>();
  for (const item of labels) {
    labelById.set(item.evidenceId, item.label);
  }

  let includedCount = 0;
  let excludedCount = 0;
  for (const val of labelById.values()) {
    if (val === 'include') includedCount += 1;
    else excludedCount += 1;
  }

  const { vectors: sparseVectors, vocabSize } = buildTfIdfMatrix(evidence);

  let embeddingDimension = 0;
  if (embeddings) {
    for (const ev of evidence) {
      const vec = embeddings[ev.id];
      if (Array.isArray(vec) && vec.length > 0) {
        embeddingDimension = vec.length;
        break;
      }
    }
  }

  const normalizedEmbeddings = new Map<string, number[]>();
  if (embeddings && embeddingDimension > 0) {
    for (const ev of evidence) {
      const vec = embeddings[ev.id];
      if (Array.isArray(vec) && vec.length === embeddingDimension) {
        normalizedEmbeddings.set(ev.id, normalizeDenseVector(vec));
      }
    }
  }
  const usedDenseEmbeddings = normalizedEmbeddings.size > 0 && embeddingDimension > 0;

  const labeledIndices: number[] = [];
  const unlabeledIndices: number[] = [];
  for (let i = 0; i < evidence.length; i += 1) {
    if (labelById.has(evidence[i].id)) {
      labeledIndices.push(i);
    } else {
      unlabeledIndices.push(i);
    }
  }

  const probabilities = new Map<string, number>();
  let modelMode: 'logistic_l2' | 'positive_centroid' | 'uninitialized' = 'uninitialized';

  if (includedCount > 0 && excludedCount > 0 && vocabSize + embeddingDimension > 0) {
    modelMode = 'logistic_l2';
    const totalDim = vocabSize + embeddingDimension;
    const weights = new Float64Array(totalDim);
    let bias = Math.log((includedCount + 0.5) / (excludedCount + 0.5));

    const l2Lambda = options.l2Lambda ?? 0.015;
    const epochs = options.epochs ?? 75;
    const learningRate = options.learningRate ?? 0.9;

    const totalLabeled = labeledIndices.length;
    const posWeight = totalLabeled / (2 * includedCount);
    const negWeight = totalLabeled / (2 * excludedCount);
    const grad = new Float64Array(totalDim);

    for (let epoch = 0; epoch < epochs; epoch += 1) {
      grad.fill(0);
      let gradBias = 0;

      for (const idx of labeledIndices) {
        const ev = evidence[idx];
        const y = labelById.get(ev.id) === 'include' ? 1 : 0;
        const sampleWeight = y === 1 ? posWeight : negWeight;
        const sv = sparseVectors[idx];
        const dv = normalizedEmbeddings.get(ev.id);

        const logit = bias + dotSparse(sv, weights) + dotDense(dv, weights, vocabSize);
        const diff = (sigmoid(logit) - y) * sampleWeight;
        gradBias += diff;

        for (let j = 0; j < sv.indices.length; j += 1) {
          grad[sv.indices[j]] += diff * sv.values[j];
        }
        if (dv) {
          for (let j = 0; j < dv.length; j += 1) {
            grad[vocabSize + j] += diff * dv[j];
          }
        }
      }

      const step = learningRate / (1 + epoch * 0.04);
      const invN = 1 / totalLabeled;
      bias -= step * (gradBias * invN);
      for (let d = 0; d < totalDim; d += 1) {
        weights[d] -= step * (grad[d] * invN + l2Lambda * weights[d]);
      }
    }

    for (const idx of unlabeledIndices) {
      const ev = evidence[idx];
      const sv = sparseVectors[idx];
      const dv = normalizedEmbeddings.get(ev.id);
      const logit = bias + dotSparse(sv, weights) + dotDense(dv, weights, vocabSize);
      probabilities.set(ev.id, sigmoid(logit));
    }
  } else if (includedCount > 0 && vocabSize + embeddingDimension > 0) {
    modelMode = 'positive_centroid';
    const totalDim = vocabSize + embeddingDimension;
    const centroid = new Float64Array(totalDim);
    for (const idx of labeledIndices) {
      const ev = evidence[idx];
      if (labelById.get(ev.id) !== 'include') continue;
      const sv = sparseVectors[idx];
      for (let j = 0; j < sv.indices.length; j += 1) {
        centroid[sv.indices[j]] += sv.values[j] / includedCount;
      }
      const dv = normalizedEmbeddings.get(ev.id);
      if (dv) {
        for (let j = 0; j < dv.length; j += 1) {
          centroid[vocabSize + j] += dv[j] / includedCount;
        }
      }
    }
    for (const idx of unlabeledIndices) {
      const ev = evidence[idx];
      const sv = sparseVectors[idx];
      const dv = normalizedEmbeddings.get(ev.id);
      const sim = dotSparse(sv, centroid) + dotDense(dv, centroid, vocabSize);
      probabilities.set(ev.id, sigmoid(sim * 4 - 0.5));
    }
  } else {
    for (const idx of unlabeledIndices) {
      probabilities.set(evidence[idx].id, 0.5);
    }
  }

  const rankedCandidates: ActiveLearningCandidateScore[] = unlabeledIndices
    .map((idx) => {
      const evId = evidence[idx].id;
      const prob = probabilities.get(evId) ?? 0.5;
      const roundedProb = Math.round(prob * 10000) / 10000;
      return {
        evidenceId: evId,
        priorityScore: Math.round(prob * 1000) / 10,
        relevanceProbability: roundedProb,
        rank: 0,
      };
    })
    .sort((a, b) => b.relevanceProbability - a.relevanceProbability || a.evidenceId.localeCompare(b.evidenceId))
    .map((item, index) => ({
      ...item,
      rank: index + 1,
    }));

  const consecutiveIrrelevantCount = computeConsecutiveIrrelevant(labels);
  const unlabeledCount = unlabeledIndices.length;
  const labeledCount = labeledIndices.length;

  let expectedRemainingRaw = 0;
  for (const cand of rankedCandidates) {
    expectedRemainingRaw += cand.relevanceProbability;
  }
  const estimatedRemainingRelevant = Math.round(expectedRemainingRaw * 100) / 100;

  let estimatedRecall = 0;
  if (unlabeledCount === 0) {
    estimatedRecall = 1;
  } else if (includedCount > 0) {
    estimatedRecall =
      Math.round((includedCount / (includedCount + estimatedRemainingRelevant)) * 10000) / 10000;
  }

  let shouldStop = false;
  let reason = 'Continue screening top-ranked candidates.';
  if (unlabeledCount === 0) {
    shouldStop = true;
    reason = 'All records have been screened.';
  } else if (
    labeledCount >= Math.min(10, totalDocuments) &&
    consecutiveIrrelevantCount >= consecutiveIrrelevantThreshold
  ) {
    shouldStop = true;
    reason = `Reached ${consecutiveIrrelevantCount} consecutive irrelevant records (threshold ${consecutiveIrrelevantThreshold}).`;
  } else if (
    labeledCount >= Math.min(10, totalDocuments) &&
    includedCount > 0 &&
    estimatedRecall >= targetRecall
  ) {
    shouldStop = true;
    reason = `Estimated recall ${(estimatedRecall * 100).toFixed(1)}% meets target ${(targetRecall * 100).toFixed(0)}%.`;
  }

  return {
    rankedCandidates,
    stoppingHeuristic: {
      totalDocuments,
      labeledCount,
      includedCount,
      excludedCount,
      unlabeledCount,
      consecutiveIrrelevantCount,
      consecutiveIrrelevantThreshold,
      estimatedRemainingRelevant,
      estimatedRecall,
      targetRecall,
      shouldStop,
      reason,
    },
    featureStats: {
      vocabularySize: vocabSize,
      embeddingDimension,
      usedDenseEmbeddings,
      modelMode,
    },
  };
}
