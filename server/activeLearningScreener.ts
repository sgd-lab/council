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

interface CachedDenseEmbeddings {
  dim: number;
  count: number;
  matrix: Float32Array;
  present: Uint8Array;
  firstIdx: number;
  firstRef: number[] | null;
  lastIdx: number;
  lastRef: number[] | null;
}

interface WarmLogisticModel {
  totalDim: number;
  l2Lambda: number;
  learningRate: number;
  labeledCount: number;
  weights: Float64Array;
  bias: number;
}

interface CachedTfIdfCorpus {
  evidenceRefs: EvidenceRecord[];
  docIds: string[];
  rowOffsets: Int32Array;
  colIndices: Int32Array;
  values: Float32Array;
  vocabSize: number;
  denseByRef: WeakMap<Record<string, number[]>, CachedDenseEmbeddings>;
  warmModel: WarmLogisticModel | null;
}

const MAX_RECENT_CORPORA = 4;
const corpusCacheByArrayRef = new WeakMap<EvidenceRecord[], CachedTfIdfCorpus>();
const recentCorpora: CachedTfIdfCorpus[] = [];

const TOKEN_REGEX = /[a-z0-9]{3,}/g;

function countDocTerms(ev: EvidenceRecord): Map<string, number> {
  const tf = new Map<string, number>();

  const scanText = (text: string | undefined, weight: number) => {
    if (!text) return;
    const lower = text.toLowerCase();
    TOKEN_REGEX.lastIndex = 0;
    let m: RegExpExecArray | null = TOKEN_REGEX.exec(lower);
    while (m !== null) {
      const tok = m[0];
      if (!STOPWORDS.has(tok)) {
        tf.set(tok, (tf.get(tok) ?? 0) + weight);
      }
      m = TOKEN_REGEX.exec(lower);
    }
  };

  // Match original 2x title weighting + snippet + excerpt (1800 chars) + venue + extractedFacts
  scanText(ev.title, 2);
  scanText(ev.rawSnippet, 1);
  if (ev.fullTextExcerpt) {
    scanText(
      ev.fullTextExcerpt.length > 1800 ? ev.fullTextExcerpt.slice(0, 1800) : ev.fullTextExcerpt,
      1,
    );
  }
  scanText(ev.venue, 1);
  if (ev.extractedFacts && ev.extractedFacts.length > 0) {
    for (let i = 0; i < ev.extractedFacts.length; i += 1) {
      scanText(ev.extractedFacts[i], 1);
    }
  }
  return tf;
}

function buildCachedTfIdfCorpus(evidence: EvidenceRecord[], maxVocab = 4096): CachedTfIdfCorpus {
  const nDocs = evidence.length;
  const docTfs: Array<Map<string, number>> = new Array(nDocs);
  const docFreq = new Map<string, number>();

  for (let i = 0; i < nDocs; i += 1) {
    const tf = countDocTerms(evidence[i]);
    docTfs[i] = tf;
    for (const tok of tf.keys()) {
      docFreq.set(tok, (docFreq.get(tok) ?? 0) + 1);
    }
  }

  const totalDocs = Math.max(1, nDocs);
  const rankedTerms: Array<[string, number]> = [];
  for (const entry of docFreq.entries()) {
    const df = entry[1];
    if (df >= 1 && (totalDocs <= 3 || df < totalDocs)) {
      rankedTerms.push(entry);
    }
  }
  rankedTerms.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const vocabSize = Math.min(maxVocab, rankedTerms.length);

  const termToIdx = new Map<string, number>();
  const idf = new Float64Array(vocabSize);
  for (let i = 0; i < vocabSize; i += 1) {
    termToIdx.set(rankedTerms[i][0], i);
    idf[i] = Math.log((totalDocs + 1) / (rankedTerms[i][1] + 1)) + 1;
  }

  const rowOffsets = new Int32Array(nDocs + 1);
  let totalNnz = 0;
  for (let i = 0; i < nDocs; i += 1) {
    const tf = docTfs[i];
    let nnz = 0;
    for (const tok of tf.keys()) {
      if (termToIdx.has(tok)) nnz += 1;
    }
    rowOffsets[i] = totalNnz;
    totalNnz += nnz;
  }
  rowOffsets[nDocs] = totalNnz;

  const colIndices = new Int32Array(totalNnz);
  const values = new Float32Array(totalNnz);
  const docIds = new Array<string>(nDocs);

  for (let i = 0; i < nDocs; i += 1) {
    docIds[i] = evidence[i].id;
    const tf = docTfs[i];
    const start = rowOffsets[i];
    let write = start;
    let normSq = 0;
    for (const [tok, count] of tf.entries()) {
      const idx = termToIdx.get(tok);
      if (idx !== undefined) {
        const w = (1 + Math.log(count)) * idf[idx];
        colIndices[write] = idx;
        values[write] = w;
        normSq += w * w;
        write += 1;
      }
    }
    if (normSq > 0) {
      const invNorm = 1 / Math.sqrt(normSq);
      for (let p = start; p < write; p += 1) {
        values[p] *= invNorm;
      }
    }
  }

  return {
    evidenceRefs: evidence.slice(),
    docIds,
    rowOffsets,
    colIndices,
    values,
    vocabSize,
    denseByRef: new WeakMap(),
    warmModel: null,
  };
}

function evidenceMatchesCached(evidence: EvidenceRecord[], cached: CachedTfIdfCorpus): boolean {
  const n = evidence.length;
  if (cached.evidenceRefs.length !== n) return false;
  for (let i = 0; i < n; i += 1) {
    if (cached.evidenceRefs[i] !== evidence[i]) return false;
  }
  return true;
}

function getOrBuildTfIdfCorpus(evidence: EvidenceRecord[]): CachedTfIdfCorpus {
  const byRef = corpusCacheByArrayRef.get(evidence);
  if (byRef && evidenceMatchesCached(evidence, byRef)) {
    return byRef;
  }

  const n = evidence.length;
  for (let i = 0; i < recentCorpora.length; i += 1) {
    const candidate = recentCorpora[i];
    if (
      candidate.evidenceRefs.length === n &&
      (n === 0 ||
        (candidate.evidenceRefs[0] === evidence[0] &&
          candidate.evidenceRefs[n - 1] === evidence[n - 1])) &&
      evidenceMatchesCached(evidence, candidate)
    ) {
      corpusCacheByArrayRef.set(evidence, candidate);
      if (i > 0) {
        recentCorpora.splice(i, 1);
        recentCorpora.unshift(candidate);
      }
      return candidate;
    }
  }

  const built = buildCachedTfIdfCorpus(evidence);
  corpusCacheByArrayRef.set(evidence, built);
  recentCorpora.unshift(built);
  if (recentCorpora.length > MAX_RECENT_CORPORA) {
    recentCorpora.length = MAX_RECENT_CORPORA;
  }
  return built;
}

function getOrBuildDenseEmbeddings(
  corpus: CachedTfIdfCorpus,
  embeddings: Record<string, number[]> | undefined,
): CachedDenseEmbeddings | null {
  if (!embeddings) return null;
  const cached = corpus.denseByRef.get(embeddings);
  if (cached) {
    const validFirst =
      cached.firstIdx < 0 || embeddings[corpus.docIds[cached.firstIdx]] === cached.firstRef;
    const validLast =
      cached.lastIdx < 0 || embeddings[corpus.docIds[cached.lastIdx]] === cached.lastRef;
    if (validFirst && validLast) {
      return cached;
    }
  }

  const nDocs = corpus.docIds.length;
  let dim = 0;
  for (let i = 0; i < nDocs; i += 1) {
    const vec = embeddings[corpus.docIds[i]];
    if (Array.isArray(vec) && vec.length > 0) {
      dim = vec.length;
      break;
    }
  }
  if (dim === 0) return null;

  const matrix = new Float32Array(nDocs * dim);
  const present = new Uint8Array(nDocs);
  let count = 0;
  let firstIdx = -1;
  let firstRef: number[] | null = null;
  let lastIdx = -1;
  let lastRef: number[] | null = null;

  for (let i = 0; i < nDocs; i += 1) {
    const vec = embeddings[corpus.docIds[i]];
    if (!Array.isArray(vec) || vec.length !== dim) continue;
    let normSq = 0;
    for (let d = 0; d < dim; d += 1) {
      const v = vec[d];
      normSq += v * v;
    }
    present[i] = 1;
    count += 1;
    if (firstIdx < 0) {
      firstIdx = i;
      firstRef = vec;
    }
    lastIdx = i;
    lastRef = vec;

    const norm = Math.sqrt(normSq);
    if (Number.isFinite(norm) && norm > 1e-12) {
      const invNorm = 1 / norm;
      const base = i * dim;
      for (let d = 0; d < dim; d += 1) {
        matrix[base + d] = vec[d] * invNorm;
      }
    }
  }

  if (count === 0) return null;

  const entry: CachedDenseEmbeddings = {
    dim,
    count,
    matrix,
    present,
    firstIdx,
    firstRef,
    lastIdx,
    lastRef,
  };
  corpus.denseByRef.set(embeddings, entry);
  return entry;
}

function sigmoid(z: number): number {
  if (z >= 35) return 1 - 1e-15;
  if (z <= -35) return 1e-15;
  return 1 / (1 + Math.exp(-z));
}

function dotDenseRow(
  matrix: Float32Array,
  base: number,
  weights: Float64Array,
  offset: number,
  dim: number,
): number {
  let sum = 0;
  const dim4 = dim - (dim & 3);
  let j = 0;
  for (; j < dim4; j += 4) {
    sum +=
      matrix[base + j] * weights[offset + j] +
      matrix[base + j + 1] * weights[offset + j + 1] +
      matrix[base + j + 2] * weights[offset + j + 2] +
      matrix[base + j + 3] * weights[offset + j + 3];
  }
  for (; j < dim; j += 1) {
    sum += matrix[base + j] * weights[offset + j];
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
  for (let i = 0; i < labels.length; i += 1) {
    const item = labels[i];
    labelById.set(item.evidenceId, item.label);
  }

  let includedCount = 0;
  let excludedCount = 0;
  for (const val of labelById.values()) {
    if (val === 'include') includedCount += 1;
    else excludedCount += 1;
  }

  const corpus = getOrBuildTfIdfCorpus(evidence);
  const { vocabSize, rowOffsets, colIndices, values: sparseValues, docIds } = corpus;

  const dense = getOrBuildDenseEmbeddings(corpus, embeddings);
  const embeddingDimension = dense ? dense.dim : 0;
  const usedDenseEmbeddings = dense !== null && dense.count > 0 && embeddingDimension > 0;
  const denseMatrix = dense ? dense.matrix : null;
  const densePresent = dense ? dense.present : null;

  const labeledDocIndices: number[] = [];
  const unlabeledDocIndices: number[] = [];
  for (let i = 0; i < totalDocuments; i += 1) {
    if (labelById.has(docIds[i])) {
      labeledDocIndices.push(i);
    } else {
      unlabeledDocIndices.push(i);
    }
  }

  const labeledCount = labeledDocIndices.length;
  const unlabeledCount = unlabeledDocIndices.length;
  const unlabeledProbs = new Float64Array(unlabeledCount);
  let modelMode: 'logistic_l2' | 'positive_centroid' | 'uninitialized' = 'uninitialized';

  if (includedCount > 0 && excludedCount > 0 && vocabSize + embeddingDimension > 0) {
    modelMode = 'logistic_l2';
    const totalDim = vocabSize + embeddingDimension;
    const l2Lambda = options.l2Lambda ?? 0.015;
    const baseEpochs = options.epochs ?? 75;
    const learningRate = options.learningRate ?? 0.9;

    const posWeight = labeledCount / (2 * includedCount);
    const negWeight = labeledCount / (2 * excludedCount);

    // Pre-pack indexed typed arrays to eliminate all Map/string lookups in the inner loop
    const labeledIdxArr = new Int32Array(labeledCount);
    const labeledY = new Float64Array(labeledCount);
    const labeledW = new Float64Array(labeledCount);
    for (let k = 0; k < labeledCount; k += 1) {
      const dIdx = labeledDocIndices[k];
      labeledIdxArr[k] = dIdx;
      const isPos = labelById.get(docIds[dIdx]) === 'include';
      labeledY[k] = isPos ? 1 : 0;
      labeledW[k] = isPos ? posWeight : negWeight;
    }

    const weights = new Float64Array(totalDim);
    let bias = Math.log((includedCount + 0.5) / (excludedCount + 0.5));
    let epochsToRun = baseEpochs;
    let isWarmStart = false;

    const prevWarm = corpus.warmModel;
    if (
      options.epochs === undefined &&
      prevWarm !== null &&
      prevWarm.totalDim === totalDim &&
      prevWarm.l2Lambda === l2Lambda &&
      prevWarm.learningRate === learningRate &&
      Math.abs(labeledCount - prevWarm.labeledCount) <= 10
    ) {
      weights.set(prevWarm.weights);
      bias = prevWarm.bias;
      epochsToRun = Math.min(baseEpochs, 18);
      isWarmStart = true;
    }

    const grad = new Float64Array(totalDim);
    const invN = 1 / labeledCount;
    const dim4 = embeddingDimension - (embeddingDimension & 3);

    for (let epoch = 0; epoch < epochsToRun; epoch += 1) {
      grad.fill(0);
      let gradBias = 0;

      for (let k = 0; k < labeledCount; k += 1) {
        const docIdx = labeledIdxArr[k];
        const y = labeledY[k];
        const sampleWeight = labeledW[k];

        let logit = bias;
        const rStart = rowOffsets[docIdx];
        const rEnd = rowOffsets[docIdx + 1];
        for (let p = rStart; p < rEnd; p += 1) {
          logit += sparseValues[p] * weights[colIndices[p]];
        }
        const hasDense = denseMatrix !== null && densePresent![docIdx] === 1;
        const dBase = hasDense ? docIdx * embeddingDimension : 0;
        if (hasDense) {
          logit += dotDenseRow(denseMatrix!, dBase, weights, vocabSize, embeddingDimension);
        }

        const diff = (sigmoid(logit) - y) * sampleWeight;
        gradBias += diff;

        for (let p = rStart; p < rEnd; p += 1) {
          grad[colIndices[p]] += diff * sparseValues[p];
        }
        if (hasDense) {
          let j = 0;
          for (; j < dim4; j += 4) {
            grad[vocabSize + j] += diff * denseMatrix![dBase + j];
            grad[vocabSize + j + 1] += diff * denseMatrix![dBase + j + 1];
            grad[vocabSize + j + 2] += diff * denseMatrix![dBase + j + 2];
            grad[vocabSize + j + 3] += diff * denseMatrix![dBase + j + 3];
          }
          for (; j < embeddingDimension; j += 1) {
            grad[vocabSize + j] += diff * denseMatrix![dBase + j];
          }
        }
      }

      const step = isWarmStart
        ? (learningRate * 0.65) / (1 + epoch * 0.08)
        : learningRate / (1 + epoch * 0.04);
      const biasDelta = step * (gradBias * invN);
      bias -= biasDelta;
      let maxDelta = Math.abs(biasDelta);

      for (let d = 0; d < totalDim; d += 1) {
        const delta = step * (grad[d] * invN + l2Lambda * weights[d]);
        weights[d] -= delta;
        const absD = delta < 0 ? -delta : delta;
        if (absD > maxDelta) maxDelta = absD;
      }

      if (maxDelta < 1e-4 && epoch >= 4) {
        break;
      }
    }

    corpus.warmModel = {
      totalDim,
      l2Lambda,
      learningRate,
      labeledCount,
      weights: new Float64Array(weights),
      bias,
    };

    for (let u = 0; u < unlabeledCount; u += 1) {
      const docIdx = unlabeledDocIndices[u];
      let logit = bias;
      const rStart = rowOffsets[docIdx];
      const rEnd = rowOffsets[docIdx + 1];
      for (let p = rStart; p < rEnd; p += 1) {
        logit += sparseValues[p] * weights[colIndices[p]];
      }
      if (denseMatrix !== null && densePresent![docIdx] === 1) {
        logit += dotDenseRow(
          denseMatrix,
          docIdx * embeddingDimension,
          weights,
          vocabSize,
          embeddingDimension,
        );
      }
      unlabeledProbs[u] = sigmoid(logit);
    }
  } else if (includedCount > 0 && vocabSize + embeddingDimension > 0) {
    modelMode = 'positive_centroid';
    const totalDim = vocabSize + embeddingDimension;
    const centroid = new Float64Array(totalDim);
    const invInc = 1 / includedCount;
    for (let k = 0; k < labeledCount; k += 1) {
      const docIdx = labeledDocIndices[k];
      if (labelById.get(docIds[docIdx]) !== 'include') continue;
      const rStart = rowOffsets[docIdx];
      const rEnd = rowOffsets[docIdx + 1];
      for (let p = rStart; p < rEnd; p += 1) {
        centroid[colIndices[p]] += sparseValues[p] * invInc;
      }
      if (denseMatrix !== null && densePresent![docIdx] === 1) {
        const dBase = docIdx * embeddingDimension;
        for (let j = 0; j < embeddingDimension; j += 1) {
          centroid[vocabSize + j] += denseMatrix[dBase + j] * invInc;
        }
      }
    }
    for (let u = 0; u < unlabeledCount; u += 1) {
      const docIdx = unlabeledDocIndices[u];
      let sim = 0;
      const rStart = rowOffsets[docIdx];
      const rEnd = rowOffsets[docIdx + 1];
      for (let p = rStart; p < rEnd; p += 1) {
        sim += sparseValues[p] * centroid[colIndices[p]];
      }
      if (denseMatrix !== null && densePresent![docIdx] === 1) {
        sim += dotDenseRow(
          denseMatrix,
          docIdx * embeddingDimension,
          centroid,
          vocabSize,
          embeddingDimension,
        );
      }
      unlabeledProbs[u] = sigmoid(sim * 4 - 0.5);
    }
  } else {
    unlabeledProbs.fill(0.5);
  }

  const rankedCandidates: ActiveLearningCandidateScore[] = new Array(unlabeledCount);
  for (let u = 0; u < unlabeledCount; u += 1) {
    const prob = unlabeledProbs[u];
    const roundedProb = Math.round(prob * 10000) / 10000;
    rankedCandidates[u] = {
      evidenceId: docIds[unlabeledDocIndices[u]],
      priorityScore: Math.round(prob * 1000) / 10,
      relevanceProbability: roundedProb,
      rank: 0,
    };
  }
  rankedCandidates.sort(
    (a, b) => b.relevanceProbability - a.relevanceProbability || a.evidenceId.localeCompare(b.evidenceId),
  );
  for (let i = 0; i < rankedCandidates.length; i += 1) {
    rankedCandidates[i].rank = i + 1;
  }

  const consecutiveIrrelevantCount = computeConsecutiveIrrelevant(labels);

  let expectedRemainingRaw = 0;
  for (let i = 0; i < rankedCandidates.length; i += 1) {
    expectedRemainingRaw += rankedCandidates[i].relevanceProbability;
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
