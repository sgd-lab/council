import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import {
  DecomposedFacetsSchema,
  IDEA_FACETS,
  IDEA_FACET_META,
  NoveltyCellsRecordSchema,
  OVERLAP_STATUS_WEIGHTS,
  type DecomposedFacets,
  type IdeaFacet,
  type NoveltyCandidatePaper,
  type NoveltyCell,
  type NoveltyCellsRecord,
  type NoveltyProgressEvent,
  type NoveltyReport,
  type OverlapStatus,
} from '../../src/council/noveltyTypes';
import type { AcademicPaperResult } from '../../src/council/academicGraph';
import { normalizeDoi, normalizeOpenAlexId } from '../../src/council/academicGraph';
import { getProviderFromModelId } from '../../src/council/modelCapabilities';
import {
  fetchOpenAlexCitingWorks,
  fetchOpenAlexWorkByIdentifier,
  fetchOpenAlexWorksByIds,
  runAcademicSearchProvider,
} from '../academicSearch';
import { isAirGapEnabled } from '../airGapGuard';
import { getLibraryDocumentDetail, listLibraryDocuments } from '../libraryDb';
import { isLlmProviderConfigured } from '../llmProviderClient';
import { saveNoveltyAnalysis } from '../noveltyDb';
import { searchLibraryChunks } from '../ragVault';
import { FAST_MODEL } from './engineUtils';
import {
  computeStableHash,
  FeatureAbortError,
  featureRuntime,
  isAbortError,
  mapWithConcurrency,
  type FeatureRuntime,
} from './featureRuntime';
import { callStructuredJsonWithReliability } from './modelGateway';

export const NOVELTY_ENGINE_VERSION = 'novelty-v1';
export const DEFAULT_MAX_CANDIDATES = 20;
const MIN_VERBATIM_NON_SPACE_CHARS = 12;
const MIN_VERBATIM_WORD_COUNT = 3;
const GRAPH_EXPANSION_SEED_LIMIT = 5;
const GRAPH_BACKWARD_REF_LIMIT = 20;
const GRAPH_FORWARD_CITING_LIMIT = 8;
const CONCURRENCY_LIMIT = 4;

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'being', 'between', 'both', 'by', 'can',
  'could', 'did', 'do', 'does', 'during', 'each', 'for', 'from', 'had', 'has', 'have', 'how',
  'if', 'in', 'into', 'is', 'it', 'its', 'may', 'might', 'more', 'most', 'not', 'of', 'on',
  'or', 'our', 'out', 'over', 'per', 'should', 'some', 'such', 'than', 'that', 'the', 'their',
  'them', 'then', 'there', 'these', 'they', 'this', 'those', 'through', 'to', 'under', 'up',
  'use', 'used', 'using', 'via', 'was', 'we', 'were', 'what', 'when', 'where', 'which', 'while',
  'who', 'why', 'will', 'with', 'within', 'without', 'would', 'study', 'studies', 'research',
  'paper', 'analysis', 'effect', 'effects', 'impact', 'approach', 'method', 'results',
]);

// ── Internal Structured LLM Schemas ─────────────────────────────────────────

const FacetDecompositionLlmSchema = z.object({
  decomposedFacets: DecomposedFacetsSchema,
  searchQueries: z
    .array(z.string().trim().min(3).max(220))
    .min(2)
    .max(8),
});

type FacetDecompositionLlmOutput = z.infer<typeof FacetDecompositionLlmSchema>;

const PaperFacetScoringLlmSchema = z.object({
  cells: NoveltyCellsRecordSchema,
});

type PaperFacetScoringLlmOutput = z.infer<typeof PaperFacetScoringLlmSchema>;

const ResidualSynthesisLlmSchema = z.object({
  residualNoveltyBullets: z.array(z.string().trim().min(6).max(600)).min(1).max(8),
  suggestedContributionWording: z.string().trim().min(20).max(2400),
});

type ResidualSynthesisLlmOutput = z.infer<typeof ResidualSynthesisLlmSchema>;

// ── Candidate & Dependency Types ────────────────────────────────────────────

export interface CandidatePassage {
  text: string;
  page?: number;
}

export interface RawNoveltyCandidate {
  paperId: string;
  title: string;
  authors: string[];
  year: number | null;
  venue: string;
  doi: string | null;
  citationCount: number | null;
  url: string;
  abstract: string;
  passages: CandidatePassage[];
  vaultDocId?: string;
  openAlexId?: string;
  referencedWorkIds?: string[];
  sourceChannel: string;
  citationRelation: 'seed' | 'reference' | 'cited_by' | 'related' | 'vault';
}

export interface VerbatimGroundingResult {
  grounded: boolean;
  matchedSubstring?: string;
  matchKind?: 'exact' | 'normalized';
  sourcePage?: number;
}

export interface ResidualNoveltySummary {
  zeroSameFacets: IdeaFacet[];
  zeroSamePairs: Array<[IdeaFacet, IdeaFacet]>;
  residualNoveltyBullets: string[];
  suggestedContributionWording: string;
}

export interface AnalyzeIdeaNoveltyParams {
  sessionId?: string;
  rawIdea: string;
  overrideFacets?: Partial<DecomposedFacets>;
  modelId?: string;
  maxCandidates?: number;
  bypassCache?: boolean;
  offlineOnly?: boolean;
  signal?: AbortSignal;
}

export interface NoveltyEngineDependencies {
  runtime?: FeatureRuntime;
  nowFn?: () => number;
  isAirGap?: () => boolean;
  isLlmConfigured?: (modelId: string) => boolean;
  listLibraryDocs?: () => Array<{
    id: string;
    title: string;
    filename: string;
    authors: string[];
    year?: number | null;
    venue?: string | null;
    doi?: string | null;
    sha256: string;
    updatedAt: string;
  }>;
  searchVault?: (
    query: string,
    signal?: AbortSignal,
  ) => Promise<RawNoveltyCandidate[]>;
  searchAcademic?: (
    query: string,
    signal?: AbortSignal,
  ) => Promise<RawNoveltyCandidate[]>;
  expandCitationGraphSeed?: (
    seed: RawNoveltyCandidate,
    signal?: AbortSignal,
  ) => Promise<RawNoveltyCandidate[]>;
  decomposeWithLlm?: (params: {
    rawIdea: string;
    modelId: string;
    signal?: AbortSignal;
  }) => Promise<FacetDecompositionLlmOutput>;
  scorePaperWithLlm?: (params: {
    rawIdea: string;
    decomposedFacets: DecomposedFacets;
    candidate: RawNoveltyCandidate;
    sourceText: string;
    modelId: string;
    signal?: AbortSignal;
  }) => Promise<PaperFacetScoringLlmOutput>;
  synthesizeWithLlm?: (params: {
    rawIdea: string;
    decomposedFacets: DecomposedFacets;
    candidates: NoveltyCandidatePaper[];
    deterministic: ResidualNoveltySummary;
    modelId: string;
    signal?: AbortSignal;
  }) => Promise<ResidualSynthesisLlmOutput>;
  saveAnalysis?: (params: {
    id: string;
    sessionId: string;
    ideaHash: string;
    report: NoveltyReport;
    createdAt: number;
  }) => void;
}

// ── Pure Normalization, Deduplication & Grounding Algorithms ────────────────

export function normalizeDoiForDedup(doi?: string | null): string | null {
  if (!doi) return null;
  const cleaned = normalizeDoi(doi);
  if (!cleaned) return null;
  return cleaned.trim().toLowerCase();
}

export function normalizeTitleFingerprint(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeForVerbatimMatch(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2212]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function tokenizeMeaningfulTerms(text: string): string[] {
  const normalized = normalizeTitleFingerprint(text);
  if (!normalized) return [];
  return normalized
    .split(' ')
    .filter((token) => token.length >= 3 && !STOP_WORDS.has(token));
}

function relationPriority(rel: RawNoveltyCandidate['citationRelation']): number {
  switch (rel) {
    case 'vault':
      return 5;
    case 'seed':
      return 4;
    case 'reference':
      return 3;
    case 'cited_by':
      return 2;
    case 'related':
      return 1;
  }
}

function mergePassages(
  existing: readonly CandidatePassage[],
  incoming: readonly CandidatePassage[],
): CandidatePassage[] {
  const seen = new Set<string>();
  const merged: CandidatePassage[] = [];
  for (const item of [...existing, ...incoming]) {
    const clean = item.text.trim();
    if (!clean) continue;
    const key = `${item.page ?? 0}:${clean.slice(0, 140).toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push({ text: clean, page: item.page });
    if (merged.length >= 12) break;
  }
  return merged;
}

/**
 * Deduplicates candidate papers across Local Vault, Academic Search, and Citation Graph
 * using normalized DOI and normalized title fingerprint, merging metadata & passages.
 */
export function deduplicateCandidatePapers(
  rawCandidates: readonly RawNoveltyCandidate[],
): RawNoveltyCandidate[] {
  const doiToIdx = new Map<string, number>();
  const titleToIdx = new Map<string, number>();
  const oaToIdx = new Map<string, number>();
  const result: RawNoveltyCandidate[] = [];

  for (const raw of rawCandidates) {
    const cleanTitle = raw.title.trim();
    if (!cleanTitle) continue;

    const doiKey = normalizeDoiForDedup(raw.doi);
    const titleKey = normalizeTitleFingerprint(cleanTitle);
    const oaKey = normalizeOpenAlexId(raw.openAlexId)?.toLowerCase() ?? null;

    let existingIdx: number | undefined;
    if (doiKey && doiToIdx.has(doiKey)) {
      existingIdx = doiToIdx.get(doiKey);
    } else if (oaKey && oaToIdx.has(oaKey)) {
      existingIdx = oaToIdx.get(oaKey);
    } else if (titleKey && titleKey.length >= 8 && titleToIdx.has(titleKey)) {
      existingIdx = titleToIdx.get(titleKey);
    }

    if (existingIdx === undefined) {
      const idx = result.length;
      const cloned: RawNoveltyCandidate = {
        ...raw,
        title: cleanTitle,
        doi: doiKey,
        openAlexId: normalizeOpenAlexId(raw.openAlexId),
        authors: Array.from(new Set(raw.authors.map((a) => a.trim()).filter(Boolean))).slice(0, 60),
        passages: mergePassages([], raw.passages),
        referencedWorkIds: raw.referencedWorkIds
          ? Array.from(new Set(raw.referencedWorkIds)).slice(0, 50)
          : undefined,
      };
      result.push(cloned);
      if (doiKey) doiToIdx.set(doiKey, idx);
      if (oaKey) oaToIdx.set(oaKey, idx);
      if (titleKey && titleKey.length >= 8) titleToIdx.set(titleKey, idx);
      continue;
    }

    const target = result[existingIdx];
    if (!target.doi && doiKey) {
      target.doi = doiKey;
      doiToIdx.set(doiKey, existingIdx);
    }
    if (!target.openAlexId && raw.openAlexId) {
      target.openAlexId = normalizeOpenAlexId(raw.openAlexId);
      if (target.openAlexId) oaToIdx.set(target.openAlexId.toLowerCase(), existingIdx);
    }
    if (!target.vaultDocId && raw.vaultDocId) {
      target.vaultDocId = raw.vaultDocId;
    }
    if (raw.abstract.trim().length > target.abstract.trim().length) {
      target.abstract = raw.abstract.trim();
    }
    if (!target.venue && raw.venue.trim()) {
      target.venue = raw.venue.trim();
    }
    if (target.year === null && raw.year !== null) {
      target.year = raw.year;
    }
    if (
      raw.citationCount !== null &&
      (target.citationCount === null || raw.citationCount > target.citationCount)
    ) {
      target.citationCount = raw.citationCount;
    }
    if (!target.url && raw.url.trim()) {
      target.url = raw.url.trim();
    }
    if (raw.authors.length > target.authors.length) {
      target.authors = Array.from(new Set([...target.authors, ...raw.authors]))
        .map((a) => a.trim())
        .filter(Boolean)
        .slice(0, 60);
    }
    target.passages = mergePassages(target.passages, raw.passages);
    if (raw.referencedWorkIds && raw.referencedWorkIds.length > 0) {
      target.referencedWorkIds = Array.from(
        new Set([...(target.referencedWorkIds ?? []), ...raw.referencedWorkIds]),
      ).slice(0, 50);
    }
    if (relationPriority(raw.citationRelation) > relationPriority(target.citationRelation)) {
      target.citationRelation = raw.citationRelation;
    }
  }

  return result;
}

/**
 * Verifies that a proposed verbatim quote actually occurs as a contiguous substring
 * in the paper's source text (exact match first, then whitespace/case/punctuation-normalized).
 */
export function verifyVerbatimPassageGrounding(
  passage: string,
  sourceText: string,
  passages?: readonly CandidatePassage[],
): VerbatimGroundingResult {
  const trimmed = passage.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
  if (!trimmed || !sourceText.trim()) {
    return { grounded: false };
  }

  const nonSpaceChars = trimmed.replace(/\s+/g, '').length;
  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
  if (nonSpaceChars < MIN_VERBATIM_NON_SPACE_CHARS || wordCount < MIN_VERBATIM_WORD_COUNT) {
    return { grounded: false };
  }

  const findPage = (needleNormalized: string): number | undefined => {
    if (!passages || passages.length === 0) return undefined;
    for (const p of passages) {
      if (p.page === undefined) continue;
      if (normalizeForVerbatimMatch(p.text).includes(needleNormalized)) {
        return p.page;
      }
    }
    return undefined;
  };

  if (sourceText.includes(trimmed)) {
    return {
      grounded: true,
      matchedSubstring: trimmed,
      matchKind: 'exact',
      sourcePage: findPage(normalizeForVerbatimMatch(trimmed)),
    };
  }

  const normalizedNeedle = normalizeForVerbatimMatch(trimmed);
  const normalizedHaystack = normalizeForVerbatimMatch(sourceText);
  if (normalizedNeedle.length >= MIN_VERBATIM_NON_SPACE_CHARS && normalizedHaystack.includes(normalizedNeedle)) {
    return {
      grounded: true,
      matchedSubstring: trimmed,
      matchKind: 'normalized',
      sourcePage: findPage(normalizedNeedle),
    };
  }

  return { grounded: false };
}

/**
 * Enforces strict passage-grounding on a NoveltyCell: any cell lacking a matching
 * verbatim substring in the retrieved source text is downgraded to `'unknown'` with
 * low confidence and its unverified quote removed.
 */
export function enforceCellGrounding(
  cell: NoveltyCell,
  sourceText: string,
  passages?: readonly CandidatePassage[],
): NoveltyCell {
  const check = verifyVerbatimPassageGrounding(cell.verbatimPassage, sourceText, passages);
  if (check.grounded && check.matchedSubstring) {
    return {
      ...cell,
      verbatimPassage: check.matchedSubstring,
      sourcePage: cell.sourcePage ?? check.sourcePage,
      confidence: Math.max(0.25, Math.min(1, Number(cell.confidence.toFixed(3)))),
      grounded: true,
    };
  }

  const cleanExplanation = cell.explanation.trim();
  const downgradeNote =
    cell.status !== 'unknown'
      ? 'Downgraded to unknown: no matching verbatim passage found in retrieved source text.'
      : 'Insufficient verbatim evidence in the retrieved source text for this facet.';

  const explanation = cleanExplanation.toLowerCase().includes('downgraded to unknown') ||
    cleanExplanation.toLowerCase().includes('insufficient verbatim evidence')
    ? cleanExplanation
    : cell.status !== 'unknown'
      ? `${downgradeNote} (${cleanExplanation.slice(0, 260)})`
      : cleanExplanation || downgradeNote;

  return {
    status: 'unknown',
    explanation: explanation.slice(0, 1200),
    verbatimPassage: '',
    sourcePage: undefined,
    confidence: Math.min(0.2, Math.max(0, Number(cell.confidence.toFixed(3)))),
    grounded: false,
  };
}

/**
 * Computes weighted overlap score in `[0, 1]` across all 5 facets.
 */
export function computeOverallOverlapScore(cells: NoveltyCellsRecord): number {
  let weightedSum = 0;
  let totalWeight = 0;
  for (const facet of IDEA_FACETS) {
    const weight = IDEA_FACET_META[facet].weight;
    const statusWeight = OVERLAP_STATUS_WEIGHTS[cells[facet].status];
    weightedSum += weight * statusWeight;
    totalWeight += weight;
  }
  if (totalWeight <= 0) return 0;
  return Number(Math.max(0, Math.min(1, weightedSum / totalWeight)).toFixed(4));
}

/**
 * Sorts candidates descending by overallOverlapScore, breaking ties by `same` count,
 * `partly_same` count, citationCount, and title.
 */
export function rankCandidatesByOverlap(
  candidates: readonly NoveltyCandidatePaper[],
): NoveltyCandidatePaper[] {
  const countStatus = (paper: NoveltyCandidatePaper, status: OverlapStatus): number => {
    let n = 0;
    for (const facet of IDEA_FACETS) {
      if (paper.cells[facet].status === status) n += 1;
    }
    return n;
  };

  return [...candidates].sort((a, b) => {
    if (b.overallOverlapScore !== a.overallOverlapScore) {
      return b.overallOverlapScore - a.overallOverlapScore;
    }
    const sameDiff = countStatus(b, 'same') - countStatus(a, 'same');
    if (sameDiff !== 0) return sameDiff;
    const partialDiff = countStatus(b, 'partly_same') - countStatus(a, 'partly_same');
    if (partialDiff !== 0) return partialDiff;
    const citeDiff = (b.citationCount ?? -1) - (a.citationCount ?? -1);
    if (citeDiff !== 0) return citeDiff;
    return a.title.localeCompare(b.title);
  });
}

/**
 * Computes which single facets and facet pairs have ZERO `'same'` overlaps across all
 * scored candidates, producing deterministic "What is still yours" bullets and
 * a crisp publication-ready contribution statement.
 */
export function computeResidualNoveltyCombinations(
  decomposedFacets: DecomposedFacets,
  candidates: readonly NoveltyCandidatePaper[],
): ResidualNoveltySummary {
  const zeroSameFacets: IdeaFacet[] = [];
  for (const facet of IDEA_FACETS) {
    const hasSame = candidates.some((paper) => paper.cells[facet].status === 'same');
    if (!hasSame) {
      zeroSameFacets.push(facet);
    }
  }

  const zeroSamePairs: Array<[IdeaFacet, IdeaFacet]> = [];
  for (let i = 0; i < IDEA_FACETS.length; i++) {
    for (let j = i + 1; j < IDEA_FACETS.length; j++) {
      const f1 = IDEA_FACETS[i];
      const f2 = IDEA_FACETS[j];
      const hasJointSame = candidates.some(
        (paper) => paper.cells[f1].status === 'same' && paper.cells[f2].status === 'same',
      );
      if (!hasJointSame) {
        zeroSamePairs.push([f1, f2]);
      }
    }
  }

  const bullets: string[] = [];
  const totalCount = candidates.length;

  if (totalCount === 0) {
    bullets.push(
      'No directly overlapping papers were retrieved across the searched corpora; broaden or refine your facet terms to confirm coverage.',
    );
  } else {
    for (const facet of zeroSameFacets.slice(0, 3)) {
      const partialCount = candidates.filter((c) => c.cells[facet].status === 'partly_same').length;
      const meta = IDEA_FACET_META[facet];
      bullets.push(
        `Distinct ${meta.label.toLowerCase()}: 0 of ${totalCount} closest papers match "${decomposedFacets[facet]}" exactly${partialCount > 0 ? ` (${partialCount} partly overlap)` : ''}.`,
      );
    }

    const nonTrivialPairs = zeroSamePairs.filter(
      ([a, b]) => !zeroSameFacets.includes(a) || !zeroSameFacets.includes(b),
    );
    const prioritizedPairs = nonTrivialPairs.length > 0 ? nonTrivialPairs : zeroSamePairs;
    for (const [f1, f2] of prioritizedPairs.slice(0, Math.max(1, 5 - bullets.length))) {
      const m1 = IDEA_FACET_META[f1].shortLabel.toLowerCase();
      const m2 = IDEA_FACET_META[f2].shortLabel.toLowerCase();
      bullets.push(
        `Uncombined ${m1} × ${m2} intersection: no retrieved study simultaneously shares both your ${m1} ("${truncatePhrase(decomposedFacets[f1], 72)}") and ${m2} ("${truncatePhrase(decomposedFacets[f2], 72)}").`,
      );
    }

    const closest = candidates[0];
    if (closest && closest.overallOverlapScore >= 0.35) {
      const diffFacets = IDEA_FACETS.filter((f) => closest.cells[f].status === 'different');
      if (diffFacets.length > 0) {
        bullets.push(
          `Clear separation from closest prior work ("${truncatePhrase(closest.title, 70)}", ${closest.year ?? 'n.d.'}): diverges explicitly on ${diffFacets.map((f) => IDEA_FACET_META[f].shortLabel.toLowerCase()).join(', ')}.`,
        );
      }
    }
  }

  if (bullets.length === 0) {
    bullets.push(
      `High overlap detected across all five facets among ${totalCount} closest studies; consider sharpening the method, population, or setting to carve a sharper empirical gap.`,
    );
  }

  const wording = buildDeterministicContributionWording(
    decomposedFacets,
    candidates,
    zeroSameFacets,
    zeroSamePairs,
  );

  return {
    zeroSameFacets,
    zeroSamePairs,
    residualNoveltyBullets: bullets.slice(0, 6),
    suggestedContributionWording: wording,
  };
}

function truncatePhrase(value: string, maxLen: number): string {
  const clean = value.trim().replace(/\s+/g, ' ');
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function formatQuestionClause(question: string): string {
  const clean = question.trim().replace(/[.?]+$/, '');
  if (!clean) return 'this research question';
  if (/^(?:does|do|can|will|is|are|should)\b/i.test(clean)) {
    return `whether ${clean.replace(/^(?:does|do|can|will|is|are|should)\s+/i, (m) => m.toLowerCase())}`;
  }
  return clean.charAt(0).toLowerCase() + clean.slice(1);
}

function formatFacetClause(value: string): string {
  const clean = value.trim().replace(/\.$/, '');
  if (!clean) return value;
  // Preserve acronyms like ICU / RCT / LLM
  if (/^[A-Z]{2,}/.test(clean)) return clean;
  return clean.charAt(0).toLowerCase() + clean.slice(1);
}

function buildDeterministicContributionWording(
  facets: DecomposedFacets,
  candidates: readonly NoveltyCandidatePaper[],
  zeroSameFacets: readonly IdeaFacet[],
  zeroSamePairs: ReadonlyArray<[IdeaFacet, IdeaFacet]>,
): string {
  const topPaper = candidates[0];
  const topCitation = topPaper
    ? `${topPaper.authors[0]?.split(/\s+/).slice(-1)[0] ?? 'Prior work'} (${topPaper.year ?? 'n.d.'})`
    : 'prior literature';

  const qClause = formatQuestionClause(facets.question);
  const mClause = formatFacetClause(facets.method);
  const pClause = formatFacetClause(facets.population);
  const sClause = formatFacetClause(facets.setting);
  const oClause = formatFacetClause(facets.outcome);

  if (zeroSameFacets.length >= 2) {
    const uniqueLabels = zeroSameFacets
      .slice(0, 3)
      .map((f) => IDEA_FACET_META[f].shortLabel.toLowerCase())
      .join(' and ');
    return `While ${topCitation} and related studies examine adjacent aspects of this problem, prior work has not evaluated ${qClause} using ${mClause} among ${pClause} in ${sClause}. Our study contributes a distinct ${uniqueLabels} design that directly measures ${oClause}.`;
  }

  if (zeroSamePairs.length > 0) {
    const [f1, f2] = zeroSamePairs[0];
    return `Existing literature—including ${topCitation}—addresses elements of this domain separately, but no prior study combines ${IDEA_FACET_META[f1].shortLabel.toLowerCase()} (${truncatePhrase(facets[f1], 90)}) with ${IDEA_FACET_META[f2].shortLabel.toLowerCase()} (${truncatePhrase(facets[f2], 90)}). This work closes that intersection by evaluating ${oClause} for ${pClause}.`;
  }

  return `Building directly on ${topCitation}, this study investigates ${qClause} among ${pClause} in ${sClause} via ${mClause}, clarifying how these factors shape ${oClause}.`;
}

// ── Deterministic Fallbacks (Keyless / Offline Resilience) ──────────────────

export function decomposeIdeaDeterministically(rawIdea: string): FacetDecompositionLlmOutput {
  const clean = rawIdea.trim().replace(/\s+/g, ' ');
  const sentences = clean
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const findClause = (patterns: RegExp[]): string | null => {
    for (const pattern of patterns) {
      const m = clean.match(pattern);
      if (m && m[1] && m[1].trim().length >= 4) {
        return m[1].trim().replace(/[.,;:]+$/, '');
      }
    }
    return null;
  };

  const question =
    sentences.find((s) => s.includes('?')) ??
    findClause([
      /\b(?:whether|how|why|does|do|can|what is the effect of)\s+([^.?!;]{8,220})/i,
      /\b(?:investigat(?:e|ing)|examin(?:e|ing)|test(?:ing)?|evaluat(?:e|ing))\s+([^.?!;]{8,220})/i,
    ]) ??
    truncatePhrase(clean, 180);

  const population =
    findClause([
      /\b(?:among|in|for|across|with)\s+([a-z0-9\-\s,]{4,120}?(?:patients|nurses|students|adults|children|workers|clinicians|models|llms|datasets|hospitals|households|participants|cohort|users|firms|schools|samples|subjects))/i,
      /\bpopulation[:\s]+([^.?!;]{4,160})/i,
      /\bcohort[:\s]+([^.?!;]{4,160})/i,
    ]) ?? 'Target study population described in the research idea';

  const method =
    findClause([
      /\b(?:using|via|through|with|by applying)\s+([^.?!;,]{6,180})/i,
      /\b(randomized controlled trial|rct|stepped[- ]wedge|meta[- ]analysis|difference[- ]in[- ]differences|quasi[- ]experimental|longitudinal cohort|bayesian|transformer|fine[- ]tuning|survey|qualitative interviews|mixed[- ]methods|simulation)[^.?!;]*/i,
      /\bmethod(?:ology)?[:\s]+([^.?!;]{4,160})/i,
    ]) ?? 'Proposed empirical or analytical methodology';

  const setting =
    findClause([
      /\b(?:in|at|within|across)\s+((?:public|private|rural|urban|tertiary|acute[- ]care|clinical|hospital|primary care|university|classroom|industrial|online|low[- ]resource|sub[- ]saharan|european|us|u\.s\.|icu|emergency|outpatient)[^.?!;,]{2,120})/i,
      /\bsetting[:\s]+([^.?!;]{4,160})/i,
      /\bduring\s+([^.?!;,]{4,120})/i,
    ]) ?? 'Target empirical, clinical, or institutional setting';

  const outcome =
    findClause([
      /\b(?:reduce|reduces|reducing|improve|improves|improving|increase|increases|predict|predicting|measure|measuring|assess|assessing|effect on|impact on)\s+([^.?!;]{6,180})/i,
      /\boutcome(?:s)?[:\s]+([^.?!;]{4,160})/i,
    ]) ?? 'Primary measured outcomes and evaluation endpoints';

  const decomposedFacets: DecomposedFacets = {
    question: truncatePhrase(question, 320),
    population: truncatePhrase(population, 260),
    method: truncatePhrase(method, 260),
    setting: truncatePhrase(setting, 260),
    outcome: truncatePhrase(outcome, 260),
  };

  const terms = tokenizeMeaningfulTerms(clean);
  const topTerms = Array.from(new Set(terms)).slice(0, 14);
  const queries = new Set<string>();
  if (topTerms.length >= 3) {
    queries.add(topTerms.slice(0, 7).join(' '));
  }
  queries.add(truncatePhrase(`${decomposedFacets.question}`, 140));
  const popMethod = `${tokenizeMeaningfulTerms(decomposedFacets.population).slice(0, 4).join(' ')} ${tokenizeMeaningfulTerms(decomposedFacets.method).slice(0, 4).join(' ')}`.trim();
  if (popMethod.split(' ').filter(Boolean).length >= 2) queries.add(popMethod);
  const methodOutcome = `${tokenizeMeaningfulTerms(decomposedFacets.method).slice(0, 4).join(' ')} ${tokenizeMeaningfulTerms(decomposedFacets.outcome).slice(0, 4).join(' ')}`.trim();
  if (methodOutcome.split(' ').filter(Boolean).length >= 2) queries.add(methodOutcome);
  const popOutcome = `${tokenizeMeaningfulTerms(decomposedFacets.population).slice(0, 4).join(' ')} ${tokenizeMeaningfulTerms(decomposedFacets.outcome).slice(0, 4).join(' ')} ${tokenizeMeaningfulTerms(decomposedFacets.setting).slice(0, 3).join(' ')}`.trim();
  if (popOutcome.split(' ').filter(Boolean).length >= 2) queries.add(popOutcome);

  const searchQueries = Array.from(queries)
    .map((q) => q.replace(/\s+/g, ' ').trim())
    .filter((q) => q.length >= 6)
    .slice(0, 6);

  if (searchQueries.length < 2) {
    searchQueries.push(truncatePhrase(clean, 120));
  }

  return { decomposedFacets, searchQueries };
}

function splitIntoSentences(text: string): string[] {
  return text
    .replace(/\r\n/g, '\n')
    .split(/(?<=[.!?])\s+|\n{2,}/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 20);
}

/**
 * Deterministic passage-grounded fallback scorer used when no LLM provider is configured
 * or when an individual LLM scoring request fails. Every non-unknown verdict cites an
 * exact verbatim sentence extracted directly from the paper's source text.
 */
export function scoreCandidateDeterministically(
  decomposedFacets: DecomposedFacets,
  candidate: RawNoveltyCandidate,
  sourceText: string,
): NoveltyCellsRecord {
  const sentences = splitIntoSentences(sourceText);
  const cells = {} as NoveltyCellsRecord;

  for (const facet of IDEA_FACETS) {
    const facetTokens = Array.from(new Set(tokenizeMeaningfulTerms(decomposedFacets[facet])));
    if (facetTokens.length === 0 || sentences.length === 0) {
      cells[facet] = {
        status: 'unknown',
        explanation: `No retrieved text passage clearly describes the paper's ${IDEA_FACET_META[facet].shortLabel.toLowerCase()}.`,
        verbatimPassage: '',
        confidence: 0.15,
        grounded: false,
      };
      continue;
    }

    let bestSentence = '';
    let bestOverlapRatio = 0;
    let bestMatchedTerms: string[] = [];

    for (const sentence of sentences) {
      const sentenceTokens = new Set(tokenizeMeaningfulTerms(sentence));
      if (sentenceTokens.size === 0) continue;
      const matched = facetTokens.filter((t) => sentenceTokens.has(t));
      const ratio = matched.length / Math.max(1, Math.min(facetTokens.length, 6));
      if (ratio > bestOverlapRatio || (ratio === bestOverlapRatio && matched.length > bestMatchedTerms.length)) {
        bestOverlapRatio = ratio;
        bestSentence = sentence;
        bestMatchedTerms = matched;
      }
    }

    if (bestMatchedTerms.length === 0) {
      // Pick the most informative sentence if available to explain difference for setting/method/population
      const fallbackSentence = sentences[0] ?? '';
      if (fallbackSentence && sourceText.includes(fallbackSentence) && fallbackSentence.length >= 24) {
        const rawCell: NoveltyCell = {
          status: 'different',
          explanation: `Retrieved text focuses on distinct concepts with zero overlapping ${IDEA_FACET_META[facet].shortLabel.toLowerCase()} keywords.`,
          verbatimPassage: fallbackSentence.slice(0, 320),
          confidence: 0.45,
          grounded: true,
        };
        cells[facet] = enforceCellGrounding(rawCell, sourceText, candidate.passages);
      } else {
        cells[facet] = {
          status: 'unknown',
          explanation: `Insufficient verbatim evidence in the retrieved text to classify ${IDEA_FACET_META[facet].shortLabel.toLowerCase()}.`,
          verbatimPassage: '',
          confidence: 0.15,
          grounded: false,
        };
      }
      continue;
    }

    const status: OverlapStatus =
      bestOverlapRatio >= 0.6 && bestMatchedTerms.length >= 2
        ? 'same'
        : bestOverlapRatio >= 0.25 || bestMatchedTerms.length >= 1
          ? 'partly_same'
          : 'different';

    const confidence =
      status === 'same'
        ? Math.min(0.82, 0.55 + bestOverlapRatio * 0.27)
        : status === 'partly_same'
          ? Math.min(0.72, 0.45 + bestOverlapRatio * 0.25)
          : 0.48;

    const rawCell: NoveltyCell = {
      status,
      explanation: `Matched ${bestMatchedTerms.length} ${IDEA_FACET_META[facet].shortLabel.toLowerCase()} term${bestMatchedTerms.length === 1 ? '' : 's'} (${bestMatchedTerms.slice(0, 4).join(', ')}) in the retrieved passage.`,
      verbatimPassage: bestSentence.slice(0, 380),
      confidence: Number(confidence.toFixed(3)),
      grounded: true,
    };

    cells[facet] = enforceCellGrounding(rawCell, sourceText, candidate.passages);
  }

  return cells;
}

// ── Candidate Conversion & Pre-Ranking Helpers ──────────────────────────────

function buildCandidateSourceText(candidate: RawNoveltyCandidate): string {
  const parts: string[] = [];
  if (candidate.title.trim()) {
    parts.push(`Title: ${candidate.title.trim()}`);
  }
  if (candidate.abstract.trim()) {
    parts.push(candidate.abstract.trim());
  }
  for (const passage of candidate.passages.slice(0, 8)) {
    const clean = passage.text.trim();
    if (!clean) continue;
    const prefix = passage.page ? `[p. ${passage.page}] ` : '';
    parts.push(`${prefix}${clean}`);
  }
  return parts.join('\n\n').slice(0, 14_000);
}

function mapAcademicPaperToRawCandidate(
  paper: AcademicPaperResult,
  sourceChannel: string,
): RawNoveltyCandidate {
  const abstract = (paper.abstract || '').trim();
  const year =
    typeof paper.publicationYear === 'number' && Number.isFinite(paper.publicationYear)
      ? paper.publicationYear
      : null;
  return {
    paperId:
      paper.openAlexId ||
      paper.doi ||
      `paper-${computeStableHash([paper.title, year]).slice(0, 12)}`,
    title: paper.title.trim(),
    authors: paper.authors ?? [],
    year,
    venue: (paper.venue || '').trim(),
    doi: normalizeDoiForDedup(paper.doi),
    citationCount:
      typeof paper.citationCount === 'number' && Number.isFinite(paper.citationCount)
        ? paper.citationCount
        : null,
    url: (paper.url || (paper.doi ? `https://doi.org/${paper.doi}` : '')).trim(),
    abstract,
    passages: abstract ? [{ text: abstract }] : [],
    openAlexId: normalizeOpenAlexId(paper.openAlexId),
    referencedWorkIds: paper.referencedWorkIds,
    sourceChannel,
    citationRelation: paper.citationRelation ?? 'seed',
  };
}

function computeLexicalPreRankScore(
  candidate: RawNoveltyCandidate,
  facetTokenBag: ReadonlySet<string>,
): number {
  const haystack = `${candidate.title} ${candidate.abstract} ${candidate.passages.map((p) => p.text).join(' ')}`;
  const tokens = new Set(tokenizeMeaningfulTerms(haystack));
  let hits = 0;
  for (const t of facetTokenBag) {
    if (tokens.has(t)) hits += 1;
  }
  const lexical = facetTokenBag.size > 0 ? hits / Math.max(4, Math.min(facetTokenBag.size, 18)) : 0;
  const hasRichTextBonus = candidate.abstract.length >= 120 || candidate.passages.length > 0 ? 0.18 : 0;
  const vaultBonus = candidate.vaultDocId ? 0.14 : 0;
  const citationBonus =
    candidate.citationCount && candidate.citationCount > 0
      ? Math.min(0.1, Math.log10(candidate.citationCount + 1) * 0.025)
      : 0;
  return lexical + hasRichTextBonus + vaultBonus + citationBonus;
}

// ── Default Production Providers ────────────────────────────────────────────

async function defaultSearchVault(
  query: string,
  signal?: AbortSignal,
): Promise<RawNoveltyCandidate[]> {
  if (signal?.aborted) throw new FeatureAbortError('Novelty vault search aborted.');
  try {
    const res = await searchLibraryChunks({
      query,
      topK: 10,
      dropRedundant: true,
    });
    if (signal?.aborted) throw new FeatureAbortError('Novelty vault search aborted.');
    const byDoc = new Map<string, RawNoveltyCandidate>();
    for (const hit of res.hits) {
      const docId = hit.docId;
      let existing = byDoc.get(docId);
      if (!existing) {
        const detail = getLibraryDocumentDetail(docId);
        existing = {
          paperId: `vault:${docId}`,
          title: (detail?.title || hit.docTitle || hit.filename || 'Library Document').trim(),
          authors: detail?.authors ?? [],
          year: detail?.year ?? null,
          venue: detail?.venue ?? 'Local Library',
          doi: normalizeDoiForDedup(detail?.doi),
          citationCount: null,
          url: detail?.sourceUrl || (detail?.doi ? `https://doi.org/${detail.doi}` : ''),
          abstract: (detail?.executiveSummary || '').trim(),
          passages: [],
          vaultDocId: docId,
          openAlexId: undefined,
          sourceChannel: 'vault',
          citationRelation: 'vault',
        };
        byDoc.set(docId, existing);
      }
      if (hit.text?.trim()) {
        existing.passages.push({
          text: hit.text.trim(),
          page: typeof hit.page === 'number' && hit.page >= 1 ? hit.page : undefined,
        });
      }
    }
    return Array.from(byDoc.values());
  } catch (err) {
    if (isAbortError(err)) throw err;
    return [];
  }
}

async function defaultSearchAcademic(
  query: string,
  signal?: AbortSignal,
): Promise<RawNoveltyCandidate[]> {
  if (signal?.aborted) throw new FeatureAbortError('Academic search aborted.');
  const settled = await Promise.allSettled([
    runAcademicSearchProvider('openalex', query, 8, signal),
    runAcademicSearchProvider('semantic_scholar', query, 6, signal),
  ]);
  if (signal?.aborted) throw new FeatureAbortError('Academic search aborted.');

  const out: RawNoveltyCandidate[] = [];
  const openAlexRes = settled[0];
  if (openAlexRes.status === 'fulfilled') {
    for (const paper of openAlexRes.value) {
      out.push(mapAcademicPaperToRawCandidate(paper, 'openalex'));
    }
  }
  const s2Res = settled[1];
  if (s2Res.status === 'fulfilled') {
    for (const paper of s2Res.value) {
      out.push(mapAcademicPaperToRawCandidate(paper, 'semantic_scholar'));
    }
  }
  return out;
}

async function defaultExpandCitationGraphSeed(
  seed: RawNoveltyCandidate,
  signal?: AbortSignal,
): Promise<RawNoveltyCandidate[]> {
  if (signal?.aborted) throw new FeatureAbortError('Citation graph expansion aborted.');
  let openAlexId = normalizeOpenAlexId(seed.openAlexId);
  let referencedIds = seed.referencedWorkIds ?? [];

  if ((!openAlexId || referencedIds.length === 0) && (seed.doi || openAlexId)) {
    const resolved = await fetchOpenAlexWorkByIdentifier(seed.doi ?? openAlexId!, { signal });
    if (resolved) {
      openAlexId = normalizeOpenAlexId(resolved.openAlexId) ?? openAlexId;
      if (resolved.referencedWorkIds && resolved.referencedWorkIds.length > 0) {
        referencedIds = resolved.referencedWorkIds;
      }
    }
  }

  if (signal?.aborted) throw new FeatureAbortError('Citation graph expansion aborted.');
  if (!openAlexId && referencedIds.length === 0) return [];

  const [backwardRes, forwardRes] = await Promise.allSettled([
    referencedIds.length > 0
      ? fetchOpenAlexWorksByIds(referencedIds.slice(0, GRAPH_BACKWARD_REF_LIMIT), {
          relation: 'reference',
          hop: 1,
          signal,
        })
      : Promise.resolve<AcademicPaperResult[]>([]),
    openAlexId
      ? fetchOpenAlexCitingWorks(openAlexId, {
          limit: GRAPH_FORWARD_CITING_LIMIT,
          hop: 1,
          signal,
        })
      : Promise.resolve<AcademicPaperResult[]>([]),
  ]);

  if (signal?.aborted) throw new FeatureAbortError('Citation graph expansion aborted.');

  const expanded: RawNoveltyCandidate[] = [];
  if (backwardRes.status === 'fulfilled') {
    for (const paper of backwardRes.value) {
      expanded.push(mapAcademicPaperToRawCandidate(paper, 'citation_graph'));
    }
  }
  if (forwardRes.status === 'fulfilled') {
    for (const paper of forwardRes.value) {
      expanded.push(mapAcademicPaperToRawCandidate(paper, 'citation_graph'));
    }
  }
  return expanded;
}

async function defaultDecomposeWithLlm(params: {
  rawIdea: string;
  modelId: string;
  signal?: AbortSignal;
}): Promise<FacetDecompositionLlmOutput> {
  const { data } = await callStructuredJsonWithReliability({
    model: params.modelId,
    thinkingLevel: 'AUTO',
    temperature: 0.1,
    signal: params.signal,
    stage: 'novelty_decompose',
    stageLabel: 'Novelty Facet Decomposition',
    schema: FacetDecompositionLlmSchema,
    systemInstruction: [
      'You are a senior scholarly research methodologist.',
      'Decompose the user\'s planned research idea into five precise, non-overlapping facets:',
      '- question: core research question, causal hypothesis, or problem statement',
      '- population: target subjects, species, cohort, corpus, or model family',
      '- method: study design, intervention, algorithm, or empirical strategy',
      '- setting: institutional, clinical, geographic, temporal, or computational environment',
      '- outcome: primary endpoints, metrics, or measured effects',
      'Also generate 4 to 6 concise, high-recall academic database search queries (3–10 words each) targeting closely overlapping prior literature.',
      'Return strictly valid JSON matching {"decomposedFacets":{"question":"...","population":"...","method":"...","setting":"...","outcome":"..."},"searchQueries":["..."]}.',
    ].join('\n'),
    contents: `Planned Research Idea:\n${params.rawIdea.trim()}`,
  });
  return data;
}

async function defaultScorePaperWithLlm(params: {
  rawIdea: string;
  decomposedFacets: DecomposedFacets;
  candidate: RawNoveltyCandidate;
  sourceText: string;
  modelId: string;
  signal?: AbortSignal;
}): Promise<PaperFacetScoringLlmOutput> {
  const { data } = await callStructuredJsonWithReliability({
    model: params.modelId,
    thinkingLevel: 'AUTO',
    temperature: 0.1,
    signal: params.signal,
    stage: 'novelty_score_paper',
    stageLabel: 'Novelty Facet Scoring',
    schema: PaperFacetScoringLlmSchema,
    systemInstruction: [
      'You are an exacting scholarly reviewer auditing novelty overlap between a user\'s planned idea and ONE existing paper.',
      'For each of the five facets (question, population, method, setting, outcome), assign status in {"same","partly_same","different","unknown"}:',
      '- "same": paper addresses essentially the same facet as the planned idea.',
      '- "partly_same": meaningful partial overlap but differs in scope, detail, or sub-group.',
      '- "different": source text explicitly establishes a distinct facet.',
      '- "unknown": source text does not contain enough information to judge this facet.',
      'CRITICAL GROUNDING RULE: For every cell with status "same", "partly_same", or "different", you MUST provide `verbatimPassage` copied CHARACTER-FOR-CHARACTER (an exact contiguous substring, >= 15 characters) from the provided SOURCE TEXT. Never paraphrase or invent quotes. If no verbatim passage supports a verdict, set status to "unknown" and verbatimPassage to "".',
      'Return strictly valid JSON matching {"cells":{"question":{"status":"...","explanation":"...","verbatimPassage":"...","confidence":0.8},"population":...,"method":...,"setting":...,"outcome":...}}.',
    ].join('\n'),
    contents: [
      'PLANNED IDEA FACETS:',
      ...IDEA_FACETS.map((f) => `- ${f}: ${params.decomposedFacets[f]}`),
      '',
      `CANDIDATE PAPER: ${params.candidate.title} (${params.candidate.year ?? 'n.d.'})`,
      '',
      'SOURCE TEXT (copy verbatimPassage strictly from this text):',
      params.sourceText,
    ].join('\n'),
  });
  return data;
}

async function defaultSynthesizeWithLlm(params: {
  rawIdea: string;
  decomposedFacets: DecomposedFacets;
  candidates: NoveltyCandidatePaper[];
  deterministic: ResidualNoveltySummary;
  modelId: string;
  signal?: AbortSignal;
}): Promise<ResidualSynthesisLlmOutput> {
  const matrixSummary = params.candidates.slice(0, 12).map((p, idx) => {
    const statuses = IDEA_FACETS.map((f) => `${f}=${p.cells[f].status}`).join(', ');
    return `${idx + 1}. "${p.title}" (${p.year ?? 'n.d.'}, overlap=${Math.round(p.overallOverlapScore * 100)}%): ${statuses}`;
  });

  const { data } = await callStructuredJsonWithReliability({
    model: params.modelId,
    thinkingLevel: 'AUTO',
    temperature: 0.15,
    signal: params.signal,
    stage: 'novelty_synthesize',
    stageLabel: 'Residual Novelty Synthesis',
    schema: ResidualSynthesisLlmSchema,
    systemInstruction: [
      'You are an academic journal editor helping an author position the genuine residual novelty of their planned study.',
      'Based strictly on the overlap matrix and zero-overlap facet combinations provided:',
      '1. Produce 3 to 5 crisp, concrete "What is still yours" bullet points (residualNoveltyBullets) stating exact unaddressed facets or facet combinations.',
      '2. Write ONE crisp, publication-ready contribution statement (2–3 sentences, suggestedContributionWording) suitable for an Introduction or Abstract.',
      'Never overclaim novelty on facets where closest papers are marked "same".',
      'Return strictly valid JSON matching {"residualNoveltyBullets":["..."],"suggestedContributionWording":"..."}.',
    ].join('\n'),
    contents: [
      'PLANNED IDEA FACETS:',
      ...IDEA_FACETS.map((f) => `- ${f}: ${params.decomposedFacets[f]}`),
      '',
      `FACETS WITH ZERO "same" OVERLAPS: ${params.deterministic.zeroSameFacets.join(', ') || 'none'}`,
      `FACET PAIRS WITH ZERO JOINT "same" OVERLAPS: ${params.deterministic.zeroSamePairs.map(([a, b]) => `${a}+${b}`).join(', ') || 'none'}`,
      '',
      'CLOSEST CANDIDATES MATRIX:',
      ...(matrixSummary.length > 0 ? matrixSummary : ['(No close overlapping candidates found)']),
    ].join('\n'),
  });
  return data;
}

// ── Main Orchestrator Pipeline ──────────────────────────────────────────────

export async function analyzeIdeaNovelty(
  params: AnalyzeIdeaNoveltyParams,
  onProgress?: (event: NoveltyProgressEvent) => void,
  deps: NoveltyEngineDependencies = {},
): Promise<NoveltyReport> {
  const runtime = deps.runtime ?? featureRuntime;
  const nowFn = deps.nowFn ?? (() => Date.now());
  const signal = params.signal;
  const checkAirGap = deps.isAirGap ?? isAirGapEnabled;
  const checkLlmConfigured =
    deps.isLlmConfigured ??
    ((targetModelId: string) => isLlmProviderConfigured(getProviderFromModelId(targetModelId)));
  const listDocs = deps.listLibraryDocs ?? (() => listLibraryDocuments());
  const searchVault = deps.searchVault ?? defaultSearchVault;
  const searchAcademic = deps.searchAcademic ?? defaultSearchAcademic;
  const expandSeed = deps.expandCitationGraphSeed ?? defaultExpandCitationGraphSeed;
  const decomposeLlm = deps.decomposeWithLlm ?? defaultDecomposeWithLlm;
  const scorePaperLlm = deps.scorePaperWithLlm ?? defaultScorePaperWithLlm;
  const synthesizeLlm = deps.synthesizeWithLlm ?? defaultSynthesizeWithLlm;
  const persistAnalysis =
    deps.saveAnalysis ??
    ((entry) => {
      saveNoveltyAnalysis(entry);
    });

  const throwIfAborted = (): void => {
    if (signal?.aborted) {
      throw new FeatureAbortError('Novelty analysis aborted by caller.');
    }
  };

  const emit = (event: NoveltyProgressEvent): void => {
    if (signal?.aborted) return;
    onProgress?.(event);
  };

  throwIfAborted();

  const rawIdea = params.rawIdea.trim();
  const sessionId = (params.sessionId?.trim() || 'standalone-novelty');
  const modelId = (params.modelId?.trim() || FAST_MODEL);
  const maxCandidates = Math.min(25, Math.max(3, Math.floor(params.maxCandidates ?? DEFAULT_MAX_CANDIDATES)));
  const offlineOnly = Boolean(params.offlineOnly || checkAirGap());

  const vaultDocs = (() => {
    try {
      return listDocs();
    } catch {
      return [];
    }
  })();

  const ideaHash = computeStableHash([
    rawIdea,
    params.overrideFacets ?? null,
    maxCandidates,
  ]);
  const libraryHash = computeStableHash(
    vaultDocs
      .map((d) => [d.id, d.sha256, d.updatedAt])
      .sort((a, b) => a[0].localeCompare(b[0])),
  );
  const pipelineContentHash = computeStableHash([
    ideaHash,
    libraryHash,
    modelId,
    offlineOnly,
  ]);

  const startedAt = performance.now();

  const computed = await runtime.getOrCompute<NoveltyReport>(
    {
      feature: 'novelty_analysis',
      contentHash: pipelineContentHash,
      version: NOVELTY_ENGINE_VERSION,
      modelId,
      signal,
      timeoutMs: 120_000,
      bypassCache: params.bypassCache,
    },
    async (ctx) => {
      const innerSignal = ctx.signal;
      const checkInnerAbort = () => {
        if (innerSignal.aborted) {
          throw new FeatureAbortError('Novelty analysis aborted.');
        }
      };

      const llmReady = checkLlmConfigured(modelId);
      let usedFallbackScoring = !llmReady;

      // ── Step A: Facet Decomposition ───────────────────────────────────
      emit({
        stage: 'decomposing',
        percent: 10,
        message: 'Decomposing your research idea into five scholarly facets…',
      });

      let decomposition: FacetDecompositionLlmOutput;
      if (llmReady) {
        try {
          decomposition = await decomposeLlm({
            rawIdea,
            modelId,
            signal: innerSignal,
          });
        } catch (err) {
          if (isAbortError(err)) throw err;
          decomposition = decomposeIdeaDeterministically(rawIdea);
          usedFallbackScoring = true;
        }
      } else {
        decomposition = decomposeIdeaDeterministically(rawIdea);
      }
      checkInnerAbort();

      // Merge any user-edited facet overrides cleanly
      const decomposedFacets: DecomposedFacets = {
        question: params.overrideFacets?.question?.trim() || decomposition.decomposedFacets.question,
        population: params.overrideFacets?.population?.trim() || decomposition.decomposedFacets.population,
        method: params.overrideFacets?.method?.trim() || decomposition.decomposedFacets.method,
        setting: params.overrideFacets?.setting?.trim() || decomposition.decomposedFacets.setting,
        outcome: params.overrideFacets?.outcome?.trim() || decomposition.decomposedFacets.outcome,
      };

      // If user edited facets, include a fresh targeted query built from edited facets
      const searchQueries = Array.from(
        new Set([
          ...(params.overrideFacets
            ? [
                `${decomposedFacets.question} ${decomposedFacets.population}`.slice(0, 180).trim(),
                `${decomposedFacets.method} ${decomposedFacets.outcome} ${decomposedFacets.setting}`.slice(0, 180).trim(),
              ]
            : []),
          ...decomposition.searchQueries,
        ]),
      )
        .filter((q) => q.trim().length >= 4)
        .slice(0, 6);

      emit({
        stage: 'searching',
        percent: 24,
        message: offlineOnly
          ? `Searching local Library vault across ${searchQueries.length} queries…`
          : `Querying local Library vault and academic databases (${searchQueries.length} queries)…`,
        decomposedFacets,
        searchQueries,
      });

      // ── Step B1: Multi-Source Retrieval (Vault + Academic) ────────────
      const retrievalTasks: Array<() => Promise<{ channel: 'vault' | 'academic'; items: RawNoveltyCandidate[] }>> = [];
      for (const query of searchQueries.slice(0, 4)) {
        retrievalTasks.push(async () => ({
          channel: 'vault',
          items: await searchVault(query, innerSignal),
        }));
      }
      if (!offlineOnly) {
        for (const query of searchQueries) {
          retrievalTasks.push(async () => ({
            channel: 'academic',
            items: await searchAcademic(query, innerSignal),
          }));
        }
      }

      const retrievalResults = await mapWithConcurrency(
        retrievalTasks,
        CONCURRENCY_LIMIT,
        innerSignal,
        async (task) => {
          try {
            return await task();
          } catch (err) {
            if (isAbortError(err)) throw err;
            return { channel: 'academic' as const, items: [] as RawNoveltyCandidate[] };
          }
        },
      );
      checkInnerAbort();

      const rawRetrieved: RawNoveltyCandidate[] = [];
      let vaultHits = 0;
      let academicHits = 0;
      for (const batch of retrievalResults) {
        if (batch.channel === 'vault') vaultHits += batch.items.length;
        else academicHits += batch.items.length;
        rawRetrieved.push(...batch.items);
      }

      const initialDeduped = deduplicateCandidatePapers(rawRetrieved);

      // ── Step B2: 1-Hop Backward/Forward Citation Expansion ────────────
      const facetTokenBag = new Set(
        IDEA_FACETS.flatMap((f) => tokenizeMeaningfulTerms(decomposedFacets[f])),
      );

      const seedsForGraph = offlineOnly
        ? []
        : [...initialDeduped]
            .filter((c) => Boolean(c.doi || c.openAlexId))
            .sort(
              (a, b) =>
                computeLexicalPreRankScore(b, facetTokenBag) -
                computeLexicalPreRankScore(a, facetTokenBag),
            )
            .slice(0, GRAPH_EXPANSION_SEED_LIMIT);

      let graphHits = 0;
      if (seedsForGraph.length > 0) {
        emit({
          stage: 'expanding_graph',
          percent: 44,
          message: `Expanding 1-hop backward & forward citations on top ${seedsForGraph.length} seed papers…`,
          counts: { vaultHits, academicHits, graphHits: 0 },
        });

        const expandedBatches = await mapWithConcurrency(
          seedsForGraph,
          CONCURRENCY_LIMIT,
          innerSignal,
          async (seed) => {
            try {
              return await expandSeed(seed, innerSignal);
            } catch (err) {
              if (isAbortError(err)) throw err;
              return [] as RawNoveltyCandidate[];
            }
          },
        );
        checkInnerAbort();

        for (const batch of expandedBatches) {
          graphHits += batch.length;
          rawRetrieved.push(...batch);
        }
      } else {
        emit({
          stage: 'expanding_graph',
          percent: 44,
          message: offlineOnly
            ? 'Skipping live citation graph expansion in local-only mode…'
            : 'Preparing deduplicated candidate pool for passage-grounded scoring…',
          counts: { vaultHits, academicHits, graphHits: 0 },
        });
      }

      const dedupedCandidates = deduplicateCandidatePapers(rawRetrieved);
      const vaultMatchedCount = dedupedCandidates.filter((c) => Boolean(c.vaultDocId)).length;

      // Select top N closest candidates for passage-grounded scoring
      const shortlisted = [...dedupedCandidates]
        .sort(
          (a, b) =>
            computeLexicalPreRankScore(b, facetTokenBag) -
            computeLexicalPreRankScore(a, facetTokenBag),
        )
        .slice(0, maxCandidates);

      // ── Step C: Passage-Grounded Facet Scoring ────────────────────────
      const totalToScore = shortlisted.length;
      emit({
        stage: 'scoring_papers',
        percent: 56,
        message:
          totalToScore > 0
            ? `Scoring ${totalToScore} closest papers with verbatim passage verification…`
            : 'No matching papers found; synthesizing novelty baseline…',
        counts: {
          vaultHits,
          academicHits,
          graphHits,
          scoredPapers: 0,
          totalToScore,
        },
      });

      let scoredCounter = 0;
      const scoredCandidates = await mapWithConcurrency(
        shortlisted,
        CONCURRENCY_LIMIT,
        innerSignal,
        async (candidate): Promise<NoveltyCandidatePaper> => {
          checkInnerAbort();
          const sourceText = buildCandidateSourceText(candidate);
          let rawCells: NoveltyCellsRecord;

          if (llmReady && sourceText.length >= 40) {
            try {
              const llmScored = await scorePaperLlm({
                rawIdea,
                decomposedFacets,
                candidate,
                sourceText,
                modelId,
                signal: innerSignal,
              });
              rawCells = llmScored.cells;
            } catch (err) {
              if (isAbortError(err)) throw err;
              usedFallbackScoring = true;
              rawCells = scoreCandidateDeterministically(decomposedFacets, candidate, sourceText);
            }
          } else {
            rawCells = scoreCandidateDeterministically(decomposedFacets, candidate, sourceText);
          }

          // Enforce strict verbatim substring grounding on EVERY facet cell
          const verifiedCells = {} as NoveltyCellsRecord;
          for (const facet of IDEA_FACETS) {
            verifiedCells[facet] = enforceCellGrounding(
              rawCells[facet],
              sourceText,
              candidate.passages,
            );
          }

          const overallOverlapScore = computeOverallOverlapScore(verifiedCells);
          scoredCounter += 1;

          const scorePercent =
            totalToScore > 0 ? Math.min(86, 56 + Math.round((scoredCounter / totalToScore) * 30)) : 86;
          emit({
            stage: 'scoring_papers',
            percent: scorePercent,
            message: `Verified ${scoredCounter} of ${totalToScore} closest papers against verbatim passages…`,
            counts: {
              vaultHits,
              academicHits,
              graphHits,
              scoredPapers: scoredCounter,
              totalToScore,
            },
          });

          return {
            paperId: candidate.paperId,
            title: candidate.title,
            authors: candidate.authors,
            year: candidate.year,
            venue: candidate.venue,
            doi: candidate.doi,
            citationCount: candidate.citationCount,
            url: candidate.url,
            cells: verifiedCells,
            overallOverlapScore,
            vaultDocId: candidate.vaultDocId,
            openAlexId: candidate.openAlexId,
            sourceChannel: candidate.sourceChannel,
            citationRelation: candidate.citationRelation,
          };
        },
      );
      checkInnerAbort();

      const rankedCandidates = rankCandidatesByOverlap(scoredCandidates);

      // ── Step D: Residual Novelty Synthesis ────────────────────────────
      emit({
        stage: 'synthesizing',
        percent: 90,
        message: 'Synthesizing residual novelty gaps and contribution wording…',
      });

      const deterministicResidual = computeResidualNoveltyCombinations(
        decomposedFacets,
        rankedCandidates,
      );

      let residualNoveltyBullets = deterministicResidual.residualNoveltyBullets;
      let suggestedContributionWording = deterministicResidual.suggestedContributionWording;

      if (llmReady && rankedCandidates.length > 0) {
        try {
          const llmSynth = await synthesizeLlm({
            rawIdea,
            decomposedFacets,
            candidates: rankedCandidates,
            deterministic: deterministicResidual,
            modelId,
            signal: innerSignal,
          });
          residualNoveltyBullets = llmSynth.residualNoveltyBullets;
          suggestedContributionWording = llmSynth.suggestedContributionWording;
        } catch (err) {
          if (isAbortError(err)) throw err;
          // Keep deterministic synthesis
        }
      }
      checkInnerAbort();

      const createdAt = nowFn();
      const report: NoveltyReport = {
        id: `nov_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
        sessionId,
        rawIdea,
        decomposedFacets,
        searchQueries,
        candidates: rankedCandidates,
        residualNoveltyBullets,
        suggestedContributionWording,
        createdAt,
        meta: {
          modelId,
          fromCache: false,
          cacheTier: 'miss',
          retrievedTotal: rawRetrieved.length,
          deduplicatedTotal: dedupedCandidates.length,
          graphExpandedCount: graphHits,
          vaultMatchedCount,
          usedFallbackScoring,
          durationMs: Math.round(performance.now() - startedAt),
        },
      };

      return report;
    },
  );

  throwIfAborted();

  const fromCache = computed.source === 'L1' || computed.source === 'L2';
  const cacheTier: 'l1' | 'l2' | 'miss' =
    computed.source === 'L1' ? 'l1' : computed.source === 'L2' ? 'l2' : 'miss';

  // Ensure each session gets a persisted record with its own id/sessionId on cache hit or coalesced execution
  const needsRekey = fromCache || computed.value.sessionId !== sessionId;
  const finalReport: NoveltyReport = needsRekey
    ? {
        ...computed.value,
        id:
          computed.value.sessionId === sessionId
            ? computed.value.id
            : `nov_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
        sessionId,
        meta: computed.value.meta
          ? {
              ...computed.value.meta,
              fromCache,
              cacheTier,
              durationMs: Math.round(performance.now() - startedAt),
            }
          : {
              modelId,
              fromCache,
              cacheTier,
              retrievedTotal: computed.value.candidates.length,
              deduplicatedTotal: computed.value.candidates.length,
              graphExpandedCount: 0,
              vaultMatchedCount: computed.value.candidates.filter((c) => Boolean(c.vaultDocId)).length,
              usedFallbackScoring: false,
              durationMs: Math.round(performance.now() - startedAt),
            },
      }
    : computed.value;

  try {
    persistAnalysis({
      id: finalReport.id,
      sessionId: finalReport.sessionId,
      ideaHash,
      report: finalReport,
      createdAt: finalReport.createdAt,
    });
  } catch {
    // Non-fatal persistence error should not discard a computed report
  }

  emit({
    stage: 'done',
    percent: 100,
    message: fromCache
      ? `Loaded cached novelty matrix (${finalReport.candidates.length} papers).`
      : `Completed novelty audit across ${finalReport.candidates.length} closest papers.`,
    decomposedFacets: finalReport.decomposedFacets,
    searchQueries: finalReport.searchQueries,
    report: finalReport,
  });

  return finalReport;
}
