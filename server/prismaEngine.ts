import type {
  EvidenceRecord,
  PrismaDecision,
  PrismaScreeningState,
} from '../src/council/types';
import { normalizeDoi } from '../src/council/academicGraph';

export type PrismaStage = 'title_abstract' | 'full_text';

export type PrismaExclusionReasonCode =
  | 'wrong_population'
  | 'wrong_intervention'
  | 'wrong_comparator'
  | 'wrong_outcome'
  | 'wrong_study_design'
  | 'duplicate'
  | 'insufficient_data'
  | 'full_text_unavailable'
  | 'other';

export const PRISMA_EXCLUSION_REASON_CODES: readonly PrismaExclusionReasonCode[] = [
  'wrong_population',
  'wrong_intervention',
  'wrong_comparator',
  'wrong_outcome',
  'wrong_study_design',
  'duplicate',
  'insufficient_data',
  'full_text_unavailable',
  'other',
] as const;

export type PrismaDeduplicationMatchType = 'doi' | 'pmid' | 'title_year';

export interface PrismaDeduplicationPair {
  canonicalId: string;
  duplicateId: string;
  matchType: PrismaDeduplicationMatchType;
  matchKey: string;
  canonicalTitle: string;
  duplicateTitle: string;
}

export interface PrismaDeduplicationResult {
  identifiedCount: number;
  uniqueCount: number;
  duplicatesRemoved: number;
  canonicalIds: string[];
  duplicateIds: string[];
  canonicalOf: Record<string, string>;
  auditLog: PrismaDeduplicationPair[];
}

export interface PrismaReviewerVote {
  reviewerId: string;
  decision: PrismaDecision;
  exclusionReasonCode?: PrismaExclusionReasonCode;
  reason?: string;
  updatedAt: string;
}

export interface PrismaStageDecisionRecord {
  evidenceId: string;
  identificationSource?: string;
  titleAbstract: {
    decision: PrismaDecision;
    reason?: string;
    votes: Record<string, PrismaReviewerVote>;
    updatedAt: string;
  };
  fullText: {
    decision: PrismaDecision;
    exclusionReasonCode?: PrismaExclusionReasonCode;
    reason?: string;
    votes: Record<string, PrismaReviewerVote>;
    updatedAt: string;
  };
}

export interface Prisma2020Counts {
  identified: number;
  duplicatesRemoved: number;
  recordsScreened: number;
  recordsExcludedTitleAbstract: number;
  reportsSoughtForRetrieval: number;
  reportsNotRetrieved: number;
  reportsAssessedForEligibility: number;
  reportsExcludedFullText: number;
  fullTextExclusionReasons: Record<PrismaExclusionReasonCode, number>;
  studiesIncluded: number;
  maybeCount: number;
  unscreenedCount: number;
}

export interface Prisma2020State {
  deduplication: PrismaDeduplicationResult;
  records: Record<string, PrismaStageDecisionRecord>;
  counts: Prisma2020Counts;
  updatedAt: string;
}

export type KappaInterpretation =
  | 'insufficient_data'
  | 'poor'
  | 'slight'
  | 'fair'
  | 'moderate'
  | 'substantial'
  | 'almost_perfect';

export interface PrismaConflictItem {
  evidenceId: string;
  decisionA: PrismaDecision;
  decisionB: PrismaDecision;
  reasonA?: string;
  reasonB?: string;
}

export interface PrismaConflictReport {
  stage: PrismaStage;
  reviewerA: string;
  reviewerB: string;
  totalCompared: number;
  agreements: number;
  disagreements: number;
  percentAgreement: number;
  cohensKappa: number | null;
  kappaInterpretation: KappaInterpretation;
  conflicts: PrismaConflictItem[];
}

function normalizeTitleForDedup(title: string): string {
  return title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function normalizePmid(pmid?: string): string {
  if (!pmid) return '';
  const cleaned = pmid.replace(/^pmid:\s*/i, '').replace(/[^0-9]/g, '').trim();
  return cleaned;
}

function extractYearForDedup(ev: EvidenceRecord): string {
  if (typeof ev.publicationYear === 'number' && Number.isFinite(ev.publicationYear)) {
    return String(Math.trunc(ev.publicationYear));
  }
  const match = String(ev.publishedDate ?? '').match(/\b(19|20)\d{2}\b/);
  return match ? match[0] : '';
}

function metadataRichnessScore(ev: EvidenceRecord): number {
  let score = 0;
  if (ev.vaultDocId || ev.provider === 'vault_rag') score += 40;
  if (ev.fullTextExcerpt && ev.fullTextExcerpt.length > 200) score += 25;
  if (ev.doi) score += 15;
  if (ev.pmid) score += 10;
  if (ev.authors && ev.authors.length > 0) score += 5;
  if (ev.publicationYear) score += 5;
  if (typeof ev.citationCount === 'number' && ev.citationCount > 0) {
    score += Math.min(10, Math.log10(ev.citationCount + 1) * 3);
  }
  return score;
}

export function isValidExclusionReasonCode(raw: string): raw is PrismaExclusionReasonCode {
  return (PRISMA_EXCLUSION_REASON_CODES as readonly string[]).includes(raw);
}

export function deduplicatePrismaRecords(evidence: EvidenceRecord[]): PrismaDeduplicationResult {
  const indexed = evidence.map((ev, idx) => ({
    ev,
    idx,
    richness: metadataRichnessScore(ev),
  }));

  const sorted = [...indexed].sort((a, b) => b.richness - a.richness || a.idx - b.idx);

  const byDoi = new Map<string, EvidenceRecord>();
  const byPmid = new Map<string, EvidenceRecord>();
  const byTitleYear = new Map<string, EvidenceRecord>();

  const canonicalSet = new Set<string>();
  const duplicateSet = new Set<string>();
  const canonicalOf: Record<string, string> = {};
  const auditLog: PrismaDeduplicationPair[] = [];

  for (const { ev } of sorted) {
    const cleanDoi = ev.doi ? (normalizeDoi(ev.doi) ?? ev.doi.trim()).toLowerCase() : '';
    const cleanPmid = normalizePmid(ev.pmid);
    const normTitle = normalizeTitleForDedup(ev.title || '');
    const year = extractYearForDedup(ev);
    const titleYearKey = normTitle ? `${normTitle}::${year}` : '';

    let matchedCanonical: EvidenceRecord | undefined;
    let matchType: PrismaDeduplicationMatchType | undefined;
    let matchKey = '';

    if (cleanDoi && byDoi.has(cleanDoi)) {
      matchedCanonical = byDoi.get(cleanDoi);
      matchType = 'doi';
      matchKey = cleanDoi;
    } else if (cleanPmid && byPmid.has(cleanPmid)) {
      matchedCanonical = byPmid.get(cleanPmid);
      matchType = 'pmid';
      matchKey = cleanPmid;
    } else if (titleYearKey && byTitleYear.has(titleYearKey)) {
      matchedCanonical = byTitleYear.get(titleYearKey);
      matchType = 'title_year';
      matchKey = titleYearKey;
    }

    if (matchedCanonical && matchType) {
      duplicateSet.add(ev.id);
      canonicalOf[ev.id] = matchedCanonical.id;
      auditLog.push({
        canonicalId: matchedCanonical.id,
        duplicateId: ev.id,
        matchType,
        matchKey,
        canonicalTitle: matchedCanonical.title,
        duplicateTitle: ev.title,
      });
    } else {
      canonicalSet.add(ev.id);
      canonicalOf[ev.id] = ev.id;
      if (cleanDoi) byDoi.set(cleanDoi, ev);
      if (cleanPmid) byPmid.set(cleanPmid, ev);
      if (titleYearKey) byTitleYear.set(titleYearKey, ev);
    }
  }

  const canonicalIds = evidence.filter((e) => canonicalSet.has(e.id)).map((e) => e.id);
  const duplicateIds = evidence.filter((e) => duplicateSet.has(e.id)).map((e) => e.id);

  return {
    identifiedCount: evidence.length,
    uniqueCount: canonicalIds.length,
    duplicatesRemoved: duplicateIds.length,
    canonicalIds,
    duplicateIds,
    canonicalOf,
    auditLog,
  };
}

function emptyReasonCounts(): Record<PrismaExclusionReasonCode, number> {
  return {
    wrong_population: 0,
    wrong_intervention: 0,
    wrong_comparator: 0,
    wrong_outcome: 0,
    wrong_study_design: 0,
    duplicate: 0,
    insufficient_data: 0,
    full_text_unavailable: 0,
    other: 0,
  };
}

export function createInitialPrisma2020State(
  evidence: EvidenceRecord[],
  legacyState?: PrismaScreeningState,
): Prisma2020State {
  const now = new Date().toISOString();
  const deduplication = deduplicatePrismaRecords(evidence);
  const records: Record<string, PrismaStageDecisionRecord> = {};
  const legacyByEvId = new Map((legacyState?.records ?? []).map((r) => [r.evidenceId, r]));

  for (const id of deduplication.canonicalIds) {
    const legacy = legacyByEvId.get(id);
    const taVotes: Record<string, PrismaReviewerVote> = {};
    if (legacy?.aiDecision) {
      taVotes.model = {
        reviewerId: 'model',
        decision: legacy.aiDecision,
        reason: legacy.reason,
        updatedAt: legacy.updatedAt || now,
      };
    }
    if (legacy?.humanOverride) {
      taVotes.human = {
        reviewerId: 'human',
        decision: legacy.decision,
        reason: legacy.reason,
        updatedAt: legacy.updatedAt || now,
      };
    }
    records[id] = {
      evidenceId: id,
      titleAbstract: {
        decision: legacy?.decision ?? 'unscreened',
        reason: legacy?.reason,
        votes: taVotes,
        updatedAt: legacy?.updatedAt ?? now,
      },
      fullText: {
        decision: 'unscreened',
        votes: {},
        updatedAt: now,
      },
    };
  }

  return {
    deduplication,
    records,
    counts: computePrisma2020Counts(deduplication, records),
    updatedAt: now,
  };
}

export function recordPrismaStageDecision(
  state: Prisma2020State,
  params: {
    evidenceId: string;
    stage: PrismaStage;
    decision: PrismaDecision;
    reviewerId?: string;
    exclusionReasonCode?: PrismaExclusionReasonCode;
    reason?: string;
  },
): Prisma2020State {
  const now = new Date().toISOString();
  const canonicalId = state.deduplication.canonicalOf[params.evidenceId] ?? params.evidenceId;
  const reviewerId = (params.reviewerId || 'human').trim() || 'human';
  const existing = state.records[canonicalId] ?? {
    evidenceId: canonicalId,
    titleAbstract: {
      decision: 'unscreened' as PrismaDecision,
      votes: {},
      updatedAt: now,
    },
    fullText: {
      decision: 'unscreened' as PrismaDecision,
      votes: {},
      updatedAt: now,
    },
  };

  const normalizedReasonCode =
    params.stage === 'full_text' && params.decision === 'exclude'
      ? params.exclusionReasonCode && isValidExclusionReasonCode(params.exclusionReasonCode)
        ? params.exclusionReasonCode
        : 'other'
      : undefined;

  const vote: PrismaReviewerVote = {
    reviewerId,
    decision: params.decision,
    exclusionReasonCode: normalizedReasonCode,
    reason: params.reason?.trim() || undefined,
    updatedAt: now,
  };

  const nextRecord: PrismaStageDecisionRecord =
    params.stage === 'title_abstract'
      ? {
          ...existing,
          titleAbstract: {
            decision: params.decision,
            reason: params.reason !== undefined ? params.reason.trim() : existing.titleAbstract.reason,
            votes: {
              ...existing.titleAbstract.votes,
              [reviewerId]: vote,
            },
            updatedAt: now,
          },
        }
      : {
          ...existing,
          fullText: {
            decision: params.decision,
            exclusionReasonCode: normalizedReasonCode,
            reason: params.reason !== undefined ? params.reason.trim() : existing.fullText.reason,
            votes: {
              ...existing.fullText.votes,
              [reviewerId]: vote,
            },
            updatedAt: now,
          },
        };

  const nextRecords: Record<string, PrismaStageDecisionRecord> = {
    ...state.records,
    [canonicalId]: nextRecord,
  };

  return {
    ...state,
    records: nextRecords,
    counts: computePrisma2020Counts(state.deduplication, nextRecords),
    updatedAt: now,
  };
}

export function computePrisma2020Counts(
  deduplication: PrismaDeduplicationResult,
  records: Record<string, PrismaStageDecisionRecord>,
): Prisma2020Counts {
  const fullTextExclusionReasons = emptyReasonCounts();
  let recordsScreened = 0;
  let recordsExcludedTitleAbstract = 0;
  let reportsSoughtForRetrieval = 0;
  let reportsNotRetrieved = 0;
  let reportsAssessedForEligibility = 0;
  let reportsExcludedFullText = 0;
  let studiesIncluded = 0;
  let maybeCount = 0;
  let unscreenedCount = 0;

  for (const id of deduplication.canonicalIds) {
    const rec = records[id];
    const ta = rec?.titleAbstract.decision ?? 'unscreened';
    const ft = rec?.fullText.decision ?? 'unscreened';

    if (ta === 'unscreened' && ft === 'unscreened') {
      unscreenedCount += 1;
      continue;
    }

    recordsScreened += 1;
    if (ta === 'exclude') {
      recordsExcludedTitleAbstract += 1;
      continue;
    }
    if (ta === 'maybe' && ft === 'unscreened') {
      maybeCount += 1;
      continue;
    }

    reportsSoughtForRetrieval += 1;
    if (ft === 'exclude' && rec?.fullText.exclusionReasonCode === 'full_text_unavailable') {
      reportsNotRetrieved += 1;
      fullTextExclusionReasons.full_text_unavailable += 1;
      continue;
    }

    if (ft === 'include') {
      reportsAssessedForEligibility += 1;
      studiesIncluded += 1;
    } else if (ft === 'exclude') {
      reportsAssessedForEligibility += 1;
      reportsExcludedFullText += 1;
      const code = rec?.fullText.exclusionReasonCode ?? 'other';
      fullTextExclusionReasons[code] += 1;
    } else if (ft === 'maybe') {
      reportsAssessedForEligibility += 1;
      maybeCount += 1;
    }
  }

  return {
    identified: deduplication.identifiedCount,
    duplicatesRemoved: deduplication.duplicatesRemoved,
    recordsScreened,
    recordsExcludedTitleAbstract,
    reportsSoughtForRetrieval,
    reportsNotRetrieved,
    reportsAssessedForEligibility,
    reportsExcludedFullText,
    fullTextExclusionReasons,
    studiesIncluded,
    maybeCount,
    unscreenedCount,
  };
}

export function interpretCohensKappa(kappa: number | null): KappaInterpretation {
  if (kappa === null || !Number.isFinite(kappa)) return 'insufficient_data';
  if (kappa < 0) return 'poor';
  if (kappa <= 0.2) return 'slight';
  if (kappa <= 0.4) return 'fair';
  if (kappa <= 0.6) return 'moderate';
  if (kappa <= 0.8) return 'substantial';
  return 'almost_perfect';
}

export function computeCohensKappa(
  pairs: Array<{ a: string; b: string }>,
): number | null {
  const n = pairs.length;
  if (n === 0) return null;

  const categories = new Set<string>();
  const countA = new Map<string, number>();
  const countB = new Map<string, number>();
  let agreements = 0;

  for (const { a, b } of pairs) {
    categories.add(a);
    categories.add(b);
    countA.set(a, (countA.get(a) ?? 0) + 1);
    countB.set(b, (countB.get(b) ?? 0) + 1);
    if (a === b) agreements += 1;
  }

  const po = agreements / n;
  let pe = 0;
  for (const cat of categories) {
    pe += ((countA.get(cat) ?? 0) / n) * ((countB.get(cat) ?? 0) / n);
  }

  if (Math.abs(1 - pe) < 1e-12) {
    return po >= 1 - 1e-12 ? 1 : 0;
  }

  const kappa = (po - pe) / (1 - pe);
  return Math.round(kappa * 10000) / 10000;
}

export function detectPrismaConflicts(
  state: Prisma2020State,
  params: {
    stage: PrismaStage;
    reviewerA?: string;
    reviewerB?: string;
  },
): PrismaConflictReport {
  const reviewerA = (params.reviewerA || 'human').trim();
  const reviewerB = (params.reviewerB || 'model').trim();
  const pairs: Array<{ a: string; b: string }> = [];
  const conflicts: PrismaConflictItem[] = [];
  let agreements = 0;

  for (const id of state.deduplication.canonicalIds) {
    const rec = state.records[id];
    if (!rec) continue;
    const stageData = params.stage === 'title_abstract' ? rec.titleAbstract : rec.fullText;
    const voteA = stageData.votes[reviewerA];
    const voteB = stageData.votes[reviewerB];
    if (!voteA || !voteB) continue;
    if (voteA.decision === 'unscreened' || voteB.decision === 'unscreened') continue;

    pairs.push({ a: voteA.decision, b: voteB.decision });
    if (voteA.decision === voteB.decision) {
      agreements += 1;
    } else {
      conflicts.push({
        evidenceId: id,
        decisionA: voteA.decision,
        decisionB: voteB.decision,
        reasonA: voteA.reason,
        reasonB: voteB.reason,
      });
    }
  }

  const totalCompared = pairs.length;
  const disagreements = conflicts.length;
  const percentAgreement =
    totalCompared > 0 ? Math.round((agreements / totalCompared) * 10000) / 100 : 0;
  const cohensKappa = computeCohensKappa(pairs);

  return {
    stage: params.stage,
    reviewerA,
    reviewerB,
    totalCompared,
    agreements,
    disagreements,
    percentAgreement,
    cohensKappa,
    kappaInterpretation: interpretCohensKappa(cohensKappa),
    conflicts,
  };
}
