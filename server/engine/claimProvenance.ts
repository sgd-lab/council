import type {
  CitationCheck,
  CitationVerdict,
  ClaimAuditVerdict,
  ClaimContradictionsResponse,
  ClaimReviewRecord,
  ContradictingEvidenceItem,
  CouncilSession,
  EvidenceRecord,
  ManuscriptSection,
  ProvenanceSourceSummary,
  ProvenanceSummaryStats,
  ReportProvenanceResponse,
  SentenceProvenanceRecord,
} from '../../src/council/types';
import { getAppSetting, hasCouncilSessionInDb, listClaimReviews } from '../chatsDb';
import { classifyEpistemicTier } from '../epistemicEngine';
import {
  computeSentenceHash,
  computeStableClaimId,
  detectFactualSignals,
  normalizeSentenceText,
  slugifyHeading,
  splitIntoSentences,
} from '../verification/claimExtractor';
import { extractNumericMentions } from '../verification/hybridVerifier';
import {
  mapGranularToLegacyVerdict,
  normalizeGranularVerdict,
} from '../verification/types';

export interface ExtractedReportSentence {
  claimId: string;
  sentenceHash: string;
  sentenceText: string;
  sectionSlug: string;
  sectionTitle: string;
  paragraphIndex: number;
  sentenceIndex: number;
  evidenceIds: string[];
  isFactual: boolean;
  factualSignals: string[];
}

const CITATION_BRACKET_RE = /\[(ev-\d+(?:\s*[,;]\s*ev-\d+)*)\]/gi;
const REFERENCES_HEADING_RE =
  /^(?:\d{1,2}\.\s*)?(?:grounded\s+reference\s+ledger|reference\s+ledger|references|bibliography|works\s+cited|sources(?:\s*\(\d+\))?)$/i;

const NEGATION_OR_NULL_RE =
  /\b(?:no|not|never|none|neither|nor|without|failed to|did not|does not|do not|null effect|ineffective|no significant|no statistically significant|no difference|no association|no correlation|no benefit|no reduction|no improvement|contradicts?|refutes?|reverses?)\b/i;
const POSITIVE_DIRECTION_RE =
  /\b(?:increase|increased|increases|increasing|higher|rose|grew|elevated|gain|gains|improved|improves|improving|boosted|enhanced|outperformed|superior|greater)\b/i;
const NEGATIVE_DIRECTION_RE =
  /\b(?:decrease|decreased|decreases|decreasing|lower|fell|declined|reduced|reduces|reducing|dropped|worsened|degraded|inferior|underperformed|diminished)\b/i;

const METRIC_NOUNS = [
  'mortality',
  'survival',
  'risk',
  'incidence',
  'rate',
  'rates',
  'accuracy',
  'error',
  'latency',
  'cost',
  'costs',
  'efficiency',
  'efficacy',
  'yield',
  'emissions',
  'adoption',
  'density',
  'capacity',
  'throughput',
  'performance',
  'retention',
  'recovery',
  'growth',
  'consumption',
  'prevalence',
  'toxicity',
  'recurrence',
  'price',
  'margin',
  'share',
  'demand',
  'supply',
  'revenue',
];

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'were', 'was', 'are', 'have',
  'has', 'had', 'not', 'but', 'than', 'also', 'more', 'most', 'less', 'least', 'been', 'being',
  'over', 'under', 'between', 'across', 'about', 'after', 'before', 'during', 'through', 'while',
  'where', 'which', 'their', 'there', 'these', 'those', 'such', 'some', 'many', 'much', 'very',
  'only', 'both', 'each', 'other', 'study', 'studies', 'report', 'reports', 'data', 'show',
  'showed', 'found', 'results', 'finding', 'findings', 'evidence', 'source', 'sources',
]);

function extractCitationIdsFromText(text: string): string[] {
  const seen = new Set<string>();
  for (const match of text.matchAll(CITATION_BRACKET_RE)) {
    for (const part of match[1].split(/[,;]/)) {
      const normalized = part.trim().toLowerCase();
      if (/^ev-\d+$/.test(normalized)) seen.add(normalized);
    }
  }
  return Array.from(seen);
}

function tokenizeKeywords(text: string): Set<string> {
  const out = new Set<string>();
  const cleaned = normalizeSentenceText(text);
  for (const tok of cleaned.split(/[^a-z0-9]+/)) {
    if (tok.length >= 4 && !STOPWORDS.has(tok) && !/^\d+$/.test(tok)) {
      out.add(tok);
    }
  }
  return out;
}

function countOverlap(a: Set<string>, b: Set<string>): number {
  let count = 0;
  for (const item of a) {
    if (b.has(item)) count += 1;
  }
  return count;
}

function getAuditVerdictSeverity(verdict: ClaimAuditVerdict): number {
  switch (verdict) {
    case 'retracted':
      return 6;
    case 'contradicted':
      return 5;
    case 'numeric_mismatch':
      return 4;
    case 'unsupported':
      return 3;
    case 'scope_overclaim':
      return 3;
    case 'uncited_claim':
      return 2;
    case 'unaudited':
      return 1;
    case 'supported':
      return 0;
  }
}

function getLegacyVerdictFromConfidenceOrCheck(verdict: ClaimAuditVerdict): CitationVerdict {
  return mapGranularToLegacyVerdict(verdict);
}

function stripInlineMarkdownForDisplay(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\((?:https?:\/\/[^)]+)\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractReportSentences(markdown: string): ExtractedReportSentence[] {
  const raw = String(markdown || '');
  if (!raw.trim()) return [];

  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const results: ExtractedReportSentence[] = [];
  let currentTitle = 'Executive Overview';
  let currentSlug = 'executive-overview';
  let inFence = false;
  let skipReferences = false;
  let paragraphBuffer: string[] = [];
  let paragraphIndex = 0;

  const flushParagraph = () => {
    const joined = paragraphBuffer.join(' ').trim();
    paragraphBuffer = [];
    if (!joined || skipReferences) return;

    const sentences = splitIntoSentences(joined);
    if (sentences.length === 0) return;

    let sentenceIdx = 0;
    for (const rawSentence of sentences) {
      const cleaned = stripInlineMarkdownForDisplay(rawSentence);
      if (cleaned.length < 12) continue;
      const evidenceIds = extractCitationIdsFromText(cleaned);
      const factualSignals = detectFactualSignals(cleaned);
      const isFactual = evidenceIds.length > 0 || factualSignals.length > 0;
      const sentenceHash = computeSentenceHash(cleaned);
      const claimId = computeStableClaimId(currentSlug, cleaned);
      results.push({
        claimId,
        sentenceHash,
        sentenceText: cleaned,
        sectionSlug: currentSlug,
        sectionTitle: currentTitle,
        paragraphIndex,
        sentenceIndex: sentenceIdx,
        evidenceIds,
        isFactual,
        factualSignals,
      });
      sentenceIdx += 1;
    }
    if (sentenceIdx > 0) {
      paragraphIndex += 1;
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^```/.test(trimmed)) {
      flushParagraph();
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const headingMatch = trimmed.match(/^#{1,6}\s+(.+)$/);
    if (headingMatch) {
      flushParagraph();
      const heading = headingMatch[1].trim();
      const level = trimmed.match(/^(#{1,6})\s+/)?.[1].length ?? 2;
      if (level <= 3 && REFERENCES_HEADING_RE.test(heading)) {
        skipReferences = true;
        continue;
      }
      if (level <= 2 && skipReferences) {
        skipReferences = false;
      }
      currentTitle = heading;
      currentSlug = slugifyHeading(heading);
      continue;
    }

    if (skipReferences) continue;

    if (!trimmed || /^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flushParagraph();
      continue;
    }

    // Skip display math and markdown table divider lines.
    if (/^\$\$/.test(trimmed) || /^\|[\s:|-]+\|$/.test(trimmed)) {
      flushParagraph();
      continue;
    }

    // Skip callout alert markers like `> [!IMPORTANT]`.
    if (/^>\s*\[![A-Z]+\]\s*$/i.test(trimmed)) {
      flushParagraph();
      continue;
    }

    // Handle markdown table rows as single structured claim units.
    if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      flushParagraph();
      const cells = trimmed
        .slice(1, -1)
        .split('|')
        .map((c) => stripInlineMarkdownForDisplay(c))
        .filter(Boolean);
      if (cells.length >= 2) {
        const rowText = cells.join(' — ');
        const evidenceIds = extractCitationIdsFromText(rowText);
        const factualSignals = detectFactualSignals(rowText);
        if (evidenceIds.length > 0 || factualSignals.length > 0) {
          results.push({
            claimId: computeStableClaimId(currentSlug, rowText),
            sentenceHash: computeSentenceHash(rowText),
            sentenceText: rowText,
            sectionSlug: currentSlug,
            sectionTitle: currentTitle,
            paragraphIndex,
            sentenceIndex: 0,
            evidenceIds,
            isFactual: true,
            factualSignals,
          });
          paragraphIndex += 1;
        }
      }
      continue;
    }

    // Treat bullet/numbered list items as distinct mini-paragraphs for cleaner click targeting.
    const isListItem = /^(?:[-*+]|\d+[.)])\s+/.test(trimmed);
    if (isListItem) {
      flushParagraph();
      paragraphBuffer.push(trimmed.replace(/^(?:[-*+]|\d+[.)])\s+/, ''));
      flushParagraph();
      continue;
    }

    const strippedLine = trimmed.replace(/^>\s*/, '');
    if (strippedLine) {
      paragraphBuffer.push(strippedLine);
    }
  }
  flushParagraph();

  // Deduplicate identical claimIds inside the same section by adding a stable occurrence suffix.
  const seenCounts = new Map<string, number>();
  return results.map((entry) => {
    const prev = seenCounts.get(entry.claimId) ?? 0;
    seenCounts.set(entry.claimId, prev + 1);
    if (prev === 0) return entry;
    return {
      ...entry,
      claimId: `${entry.claimId}-${prev + 1}`,
    };
  });
}

function getSourcePassage(ev: EvidenceRecord): string {
  const excerpt = (ev.fullTextExcerpt || '').trim();
  const snippet = (ev.rawSnippet || '').trim();
  if (excerpt && excerpt.length >= snippet.length) {
    return excerpt.slice(0, 600);
  }
  return snippet.slice(0, 600);
}

function toSourceSummary(ev: EvidenceRecord): ProvenanceSourceSummary {
  const tierInfo = classifyEpistemicTier(ev);
  return {
    id: ev.id,
    title: ev.title,
    url: ev.url,
    ...(ev.doi ? { doi: ev.doi } : {}),
    tier: ev.epistemicTier ?? tierInfo.tier,
    tierLabel: ev.epistemicTierLabel ?? tierInfo.label,
    provider: ev.provider,
    passage: getSourcePassage(ev),
    ...(ev.vaultPageNumber !== undefined ? { pageNumber: ev.vaultPageNumber } : {}),
    ...(ev.vaultDocId ? { vaultDocId: ev.vaultDocId } : {}),
    ...(ev.vaultBboxes ? { vaultBboxes: ev.vaultBboxes } : {}),
    ...(ev.isRetracted ? { isRetracted: true } : {}),
    ...(ev.retractionNote ? { retractionNote: ev.retractionNote } : {}),
    ...(ev.citationStance ? { stanceSupporting: ev.citationStance.supporting, stanceContrasting: ev.citationStance.contrasting } : {}),
  };
}

function getDirectionPolarity(text: string): 'positive' | 'negative' | 'negated' | 'neutral' {
  const lower = text.toLowerCase();
  const hasNeg = NEGATION_OR_NULL_RE.test(lower);
  const hasPos = POSITIVE_DIRECTION_RE.test(lower);
  const hasMinus = NEGATIVE_DIRECTION_RE.test(lower);
  if (hasNeg && (hasPos || hasMinus)) return 'negated';
  if (hasPos && !hasMinus) return 'positive';
  if (hasMinus && !hasPos) return 'negative';
  if (hasNeg) return 'negated';
  return 'neutral';
}

function findSharedMetricNouns(textA: string, textB: string): string[] {
  const lowerA = textA.toLowerCase();
  const lowerB = textB.toLowerCase();
  return METRIC_NOUNS.filter((noun) => {
    const re = new RegExp(`\\b${noun}\\b`, 'i');
    return re.test(lowerA) && re.test(lowerB);
  });
}

function detectNumericConflict(textA: string, textB: string): string | null {
  const sharedMetrics = findSharedMetricNouns(textA, textB);
  if (sharedMetrics.length === 0) return null;

  const numsA = extractNumericMentions(textA).filter(
    (m) => m.kind === 'percent' || m.kind === 'currency' || m.kind === 'unit_value' || m.kind === 'ratio_metric',
  );
  const numsB = extractNumericMentions(textB).filter(
    (m) => m.kind === 'percent' || m.kind === 'currency' || m.kind === 'unit_value' || m.kind === 'ratio_metric',
  );
  if (numsA.length === 0 || numsB.length === 0) return null;

  for (const a of numsA) {
    for (const b of numsB) {
      if (a.kind !== b.kind) continue;
      if (a.unit && b.unit && a.unit.toLowerCase() !== b.unit.toLowerCase()) continue;
      const diff = Math.abs(a.value - b.value);
      const maxVal = Math.max(Math.abs(a.value), Math.abs(b.value), 1e-6);
      const relDiff = diff / maxVal;
      if (a.kind === 'percent' && diff >= 5 && relDiff >= 0.25) {
        return `Sources disagree on ${sharedMetrics[0]}: ${a.raw} vs ${b.raw}.`;
      }
      if (a.kind !== 'percent' && relDiff >= 0.35 && diff > 0) {
        return `Sources report diverging ${sharedMetrics[0]} figures: ${a.raw} vs ${b.raw}.`;
      }
    }
  }
  return null;
}

export function detectClaimDisagreements(params: {
  sentenceText: string;
  citedEvidence: EvidenceRecord[];
  allEvidence: EvidenceRecord[];
  matchedChecks: CitationCheck[];
  session: CouncilSession;
}): {
  hasDisagreement: boolean;
  disagreementSummary: string | null;
  contradictingEvidence: ContradictingEvidenceItem[];
} {
  const contradicting: ContradictingEvidenceItem[] = [];
  const seenKeys = new Set<string>();
  const evidenceById = new Map(params.allEvidence.map((e) => [e.id.toLowerCase(), e]));

  const pushContradiction = (item: ContradictingEvidenceItem) => {
    const key = `${item.kind}::${item.evidenceId.toLowerCase()}::${item.passage.slice(0, 80).toLowerCase()}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    contradicting.push(item);
  };

  // 1. NLI / audit check contradictions & numeric mismatches
  for (const check of params.matchedChecks) {
    const g = check.granularVerdict ? normalizeGranularVerdict(check.granularVerdict) : undefined;
    const isConflict =
      check.verdict === 'contradicted' || g === 'contradicted' || g === 'numeric_mismatch';
    if (!isConflict) continue;
    const ev = evidenceById.get(check.evidenceId.toLowerCase());
    pushContradiction({
      evidenceId: check.evidenceId || 'audit',
      title: ev?.title || `Audit check ${check.id}`,
      url: ev?.url || '',
      ...(ev?.doi ? { doi: ev.doi } : {}),
      ...(ev?.epistemicTier ? { tier: ev.epistemicTier } : {}),
      passage: ev ? getSourcePassage(ev) : check.auditorNote,
      ...(ev?.vaultPageNumber !== undefined ? { pageNumber: ev.vaultPageNumber } : {}),
      reason: check.auditorNote || (g === 'numeric_mismatch' ? 'Numeric mismatch against cited source.' : 'Contradicted by audit verification.'),
      kind: 'nli_contradicted',
      severity: 'high',
    });

    for (const otherId of check.contradictingEvidenceIds ?? []) {
      const otherEv = evidenceById.get(otherId.toLowerCase());
      if (!otherEv) continue;
      pushContradiction({
        evidenceId: otherEv.id,
        title: otherEv.title,
        url: otherEv.url,
        ...(otherEv.doi ? { doi: otherEv.doi } : {}),
        ...(otherEv.epistemicTier ? { tier: otherEv.epistemicTier } : {}),
        passage: getSourcePassage(otherEv),
        ...(otherEv.vaultPageNumber !== undefined ? { pageNumber: otherEv.vaultPageNumber } : {}),
        reason: `Cross-source contradiction flagged during verification of ${check.evidenceId}.`,
        kind: 'nli_contradicted',
        severity: 'high',
      });
    }
  }

  // 2. Retracted cited sources
  for (const ev of params.citedEvidence) {
    if (ev.isRetracted) {
      pushContradiction({
        evidenceId: ev.id,
        title: ev.title,
        url: ev.url,
        ...(ev.doi ? { doi: ev.doi } : {}),
        ...(ev.epistemicTier ? { tier: ev.epistemicTier } : {}),
        passage: getSourcePassage(ev),
        ...(ev.vaultPageNumber !== undefined ? { pageNumber: ev.vaultPageNumber } : {}),
        reason: ev.retractionNote || 'Cited publication has been retracted.',
        kind: 'retracted',
        severity: 'high',
      });
    }
  }

  // 3. Citation stance contrasting excerpts
  for (const ev of params.citedEvidence) {
    const stance = ev.citationStance;
    if (!stance) continue;
    const contrastingExcerpts = (stance.excerpts ?? []).filter((ex) => ex.stance === 'contrasting');
    if (contrastingExcerpts.length > 0) {
      for (const ex of contrastingExcerpts) {
        const fromEv = ex.fromEvidenceId ? evidenceById.get(ex.fromEvidenceId.toLowerCase()) : undefined;
        pushContradiction({
          evidenceId: ex.fromEvidenceId || ev.id,
          title: fromEv?.title || ex.fromTitle || ev.title,
          url: fromEv?.url || ev.url,
          ...(fromEv?.doi || ev.doi ? { doi: fromEv?.doi || ev.doi } : {}),
          ...(fromEv?.epistemicTier ? { tier: fromEv.epistemicTier } : {}),
          passage: ex.quote.slice(0, 500),
          ...(fromEv?.vaultPageNumber !== undefined ? { pageNumber: fromEv.vaultPageNumber } : {}),
          reason: `Contrasting citation stance against "${ev.title}".`,
          kind: 'citation_stance',
          fromTitle: ex.fromTitle,
          severity: 'high',
        });
      }
    } else if (stance.contrasting > 0) {
      pushContradiction({
        evidenceId: ev.id,
        title: ev.title,
        url: ev.url,
        ...(ev.doi ? { doi: ev.doi } : {}),
        ...(ev.epistemicTier ? { tier: ev.epistemicTier } : {}),
        passage: getSourcePassage(ev),
        ...(ev.vaultPageNumber !== undefined ? { pageNumber: ev.vaultPageNumber } : {}),
        reason: `${stance.contrasting} contrasting citation${stance.contrasting === 1 ? '' : 's'} recorded in corpus stance metadata.`,
        kind: 'citation_stance',
        severity: 'medium',
      });
    }
  }

  // 4. STORM unresolved tensions overlapping cited evidence or strong keyword match
  const sentenceKw = tokenizeKeywords(params.sentenceText);
  const citedIdSet = new Set(params.citedEvidence.map((e) => e.id.toLowerCase()));
  for (const tension of params.session.stormRoundtable?.unresolvedTensions ?? []) {
    const overlapEvIds = (tension.evidenceIds ?? []).filter((id) => citedIdSet.has(id.toLowerCase()));
    const tensionKw = tokenizeKeywords(`${tension.topic} ${tension.positionA} ${tension.positionB}`);
    const kwOverlap = countOverlap(sentenceKw, tensionKw);
    if (overlapEvIds.length > 0 || kwOverlap >= 3) {
      const refId = overlapEvIds[0] ?? tension.evidenceIds?.[0] ?? 'storm';
      const ev = evidenceById.get(refId.toLowerCase());
      pushContradiction({
        evidenceId: ev?.id ?? refId,
        title: ev?.title ?? `STORM Tension: ${tension.topic}`,
        url: ev?.url ?? '',
        ...(ev?.doi ? { doi: ev.doi } : {}),
        ...(ev?.epistemicTier ? { tier: ev.epistemicTier } : {}),
        passage: `Position A: ${tension.positionA} | Position B: ${tension.positionB}`,
        ...(ev?.vaultPageNumber !== undefined ? { pageNumber: ev.vaultPageNumber } : {}),
        reason: `Unresolved scholarly tension on "${tension.topic}".`,
        kind: 'storm_tension',
        severity: 'medium',
      });
    }
  }

  // 5. Cross-source numeric & directional conflicts across cited sources (and high-overlap corpus sources)
  const citedPairTexts = params.citedEvidence.map((ev) => ({
    ev,
    text: `${ev.title}. ${getSourcePassage(ev)}`,
    polarity: getDirectionPolarity(getSourcePassage(ev)),
    keywords: tokenizeKeywords(`${ev.title} ${getSourcePassage(ev)}`),
  }));

  for (let i = 0; i < citedPairTexts.length; i += 1) {
    for (let j = i + 1; j < citedPairTexts.length; j += 1) {
      const a = citedPairTexts[i];
      const b = citedPairTexts[j];
      const kwOverlap = countOverlap(a.keywords, b.keywords);
      if (kwOverlap < 2) continue;

      const numericReason = detectNumericConflict(a.text, b.text);
      if (numericReason) {
        pushContradiction({
          evidenceId: b.ev.id,
          title: b.ev.title,
          url: b.ev.url,
          ...(b.ev.doi ? { doi: b.ev.doi } : {}),
          ...(b.ev.epistemicTier ? { tier: b.ev.epistemicTier } : {}),
          passage: getSourcePassage(b.ev),
          ...(b.ev.vaultPageNumber !== undefined ? { pageNumber: b.ev.vaultPageNumber } : {}),
          reason: `${numericReason} (vs [${a.ev.id}])`,
          kind: 'numeric_conflict',
          fromTitle: a.ev.title,
          severity: 'high',
        });
        continue;
      }

      const sharedMetrics = findSharedMetricNouns(a.text, b.text);
      const directionalClash =
        sharedMetrics.length > 0 &&
        ((a.polarity === 'positive' && (b.polarity === 'negative' || b.polarity === 'negated')) ||
          (a.polarity === 'negative' && (b.polarity === 'positive' || b.polarity === 'negated')));
      if (directionalClash) {
        pushContradiction({
          evidenceId: b.ev.id,
          title: b.ev.title,
          url: b.ev.url,
          ...(b.ev.doi ? { doi: b.ev.doi } : {}),
          ...(b.ev.epistemicTier ? { tier: b.ev.epistemicTier } : {}),
          passage: getSourcePassage(b.ev),
          ...(b.ev.vaultPageNumber !== undefined ? { pageNumber: b.ev.vaultPageNumber } : {}),
          reason: `Directional conflict on "${sharedMetrics[0]}" between [${a.ev.id}] (${a.polarity}) and [${b.ev.id}] (${b.polarity}).`,
          kind: 'directional_conflict',
          fromTitle: a.ev.title,
          severity: 'medium',
        });
      }
    }
  }

  // Also scan uncited corpus evidence sharing >= 3 keywords with the sentence for stark numeric/directional divergence
  if (params.citedEvidence.length > 0 && sentenceKw.size >= 3) {
    const sentencePolarity = getDirectionPolarity(params.sentenceText);
    for (const ev of params.allEvidence) {
      if (citedIdSet.has(ev.id.toLowerCase())) continue;
      const evText = `${ev.title}. ${getSourcePassage(ev)}`;
      const evKw = tokenizeKeywords(evText);
      const overlap = countOverlap(sentenceKw, evKw);
      if (overlap < 3) continue;

      const numericReason = detectNumericConflict(params.sentenceText, evText);
      if (numericReason) {
        pushContradiction({
          evidenceId: ev.id,
          title: ev.title,
          url: ev.url,
          ...(ev.doi ? { doi: ev.doi } : {}),
          ...(ev.epistemicTier ? { tier: ev.epistemicTier } : {}),
          passage: getSourcePassage(ev),
          ...(ev.vaultPageNumber !== undefined ? { pageNumber: ev.vaultPageNumber } : {}),
          reason: `${numericReason} (corpus source [${ev.id}] not cited here)`,
          kind: 'numeric_conflict',
          severity: 'medium',
        });
        continue;
      }

      const evPolarity = getDirectionPolarity(getSourcePassage(ev));
      const sharedMetrics = findSharedMetricNouns(params.sentenceText, evText);
      if (
        sharedMetrics.length > 0 &&
        ((sentencePolarity === 'positive' && (evPolarity === 'negative' || evPolarity === 'negated')) ||
          (sentencePolarity === 'negative' && (evPolarity === 'positive' || evPolarity === 'negated')))
      ) {
        pushContradiction({
          evidenceId: ev.id,
          title: ev.title,
          url: ev.url,
          ...(ev.doi ? { doi: ev.doi } : {}),
          ...(ev.epistemicTier ? { tier: ev.epistemicTier } : {}),
          passage: getSourcePassage(ev),
          ...(ev.vaultPageNumber !== undefined ? { pageNumber: ev.vaultPageNumber } : {}),
          reason: `Uncited corpus source [${ev.id}] suggests ${evPolarity} finding on "${sharedMetrics[0]}" (claim states ${sentencePolarity}).`,
          kind: 'directional_conflict',
          severity: 'medium',
        });
      }
    }
  }

  if (contradicting.length === 0) {
    return {
      hasDisagreement: false,
      disagreementSummary: null,
      contradictingEvidence: [],
    };
  }

  const kinds = new Set(contradicting.map((c) => c.kind));
  const summaryParts: string[] = [];
  if (kinds.has('retracted')) summaryParts.push('retracted source cited');
  if (kinds.has('nli_contradicted')) summaryParts.push('audit flagged contradiction');
  if (kinds.has('numeric_conflict')) summaryParts.push('numeric conflict across sources');
  if (kinds.has('directional_conflict')) summaryParts.push('directional disagreement');
  if (kinds.has('citation_stance')) summaryParts.push('contrasting citation stance');
  if (kinds.has('storm_tension')) summaryParts.push('unresolved peer-review tension');

  return {
    hasDisagreement: true,
    disagreementSummary: `${contradicting.length} conflict signal${contradicting.length === 1 ? '' : 's'}: ${summaryParts.join(', ')}.`,
    contradictingEvidence: contradicting,
  };
}

function matchChecksForSentence(
  sentence: ExtractedReportSentence,
  checks: CitationCheck[],
): CitationCheck[] {
  const byExactId = checks.filter(
    (c) =>
      (c.claimId && c.claimId === sentence.claimId) ||
      (c.sentenceHash && c.sentenceHash === sentence.sentenceHash),
  );
  if (byExactId.length > 0) return byExactId;

  const normSent = normalizeSentenceText(sentence.sentenceText);
  const sentKw = tokenizeKeywords(sentence.sentenceText);
  const evSet = new Set(sentence.evidenceIds.map((id) => id.toLowerCase()));

  const scored: Array<{ check: CitationCheck; score: number }> = [];
  for (const check of checks) {
    const normCheck = normalizeSentenceText(check.claimText);
    if (!normCheck) continue;
    const sameSection = slugifyHeading(check.sectionSlug) === sentence.sectionSlug;
    const checkEv = check.evidenceId.toLowerCase();
    const sharesEv = checkEv ? evSet.has(checkEv) : false;

    if (normSent === normCheck && (sameSection || sharesEv)) {
      scored.push({ check, score: 100 });
      continue;
    }

    if (
      normCheck.length >= 24 &&
      (normSent.includes(normCheck) || normCheck.includes(normSent)) &&
      (sameSection || sharesEv)
    ) {
      scored.push({ check, score: 80 + (sharesEv ? 10 : 0) });
      continue;
    }

    if (sharesEv && sameSection) {
      const overlap = countOverlap(sentKw, tokenizeKeywords(check.claimText));
      if (overlap >= 3) {
        scored.push({ check, score: 40 + overlap * 5 });
      }
    } else if (sharesEv) {
      const overlap = countOverlap(sentKw, tokenizeKeywords(check.claimText));
      if (overlap >= 4) {
        scored.push({ check, score: 30 + overlap * 4 });
      }
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 6).map((s) => s.check);
}

function findMatchingSection(
  sections: ManuscriptSection[],
  sectionSlug: string,
  sectionTitle: string,
): ManuscriptSection | undefined {
  return sections.find(
    (sec) =>
      slugifyHeading(sec.slug) === sectionSlug ||
      slugifyHeading(sec.title) === sectionSlug ||
      sec.title.trim().toLowerCase() === sectionTitle.trim().toLowerCase(),
  );
}

function inferConfidenceForVerdict(verdict: ClaimAuditVerdict, check?: CitationCheck): number {
  if (typeof check?.confidence === 'number' && Number.isFinite(check.confidence)) {
    return Math.max(0, Math.min(1, Number(check.confidence.toFixed(2))));
  }
  switch (verdict) {
    case 'supported':
      return 0.86;
    case 'retracted':
      return 1.0;
    case 'contradicted':
      return 0.9;
    case 'numeric_mismatch':
      return 0.88;
    case 'scope_overclaim':
      return 0.72;
    case 'unsupported':
      return 0.75;
    case 'uncited_claim':
      return 0.9;
    case 'unaudited':
      return 0.0;
  }
}

export function resolveClaimAuditVerdict(
  sentence: ExtractedReportSentence,
  matchedChecks: CitationCheck[],
  citedEvidence: EvidenceRecord[],
): {
  auditVerdict: ClaimAuditVerdict;
  legacyVerdict: CitationVerdict;
  confidence: number;
  rationale: string;
  verificationPath?: SentenceProvenanceRecord['verificationPath'];
  checkedAt?: string;
  primaryCheck?: CitationCheck;
} {
  if (citedEvidence.some((e) => e.isRetracted)) {
    const retractedEv = citedEvidence.find((e) => e.isRetracted)!;
    return {
      auditVerdict: 'retracted',
      legacyVerdict: 'contradicted',
      confidence: 1.0,
      rationale: `Cited source [${retractedEv.id}] is retracted${retractedEv.retractionNote ? `: ${retractedEv.retractionNote}` : '.'}`,
      verificationPath: 'deterministic_retraction',
      checkedAt: matchedChecks[0]?.checkedAt,
      primaryCheck: matchedChecks[0],
    };
  }

  if (matchedChecks.length > 0) {
    let worst = matchedChecks[0];
    let worstVerdict: ClaimAuditVerdict = worst.granularVerdict
      ? normalizeGranularVerdict(worst.granularVerdict)
      : normalizeGranularVerdict(worst.verdict);
    let worstSev = getAuditVerdictSeverity(worstVerdict);

    for (const check of matchedChecks.slice(1)) {
      const candidate: ClaimAuditVerdict = check.granularVerdict
        ? normalizeGranularVerdict(check.granularVerdict)
        : normalizeGranularVerdict(check.verdict);
      const sev = getAuditVerdictSeverity(candidate);
      if (sev > worstSev) {
        worst = check;
        worstVerdict = candidate;
        worstSev = sev;
      }
    }

    return {
      auditVerdict: worstVerdict,
      legacyVerdict: getLegacyVerdictFromConfidenceOrCheck(worstVerdict),
      confidence: inferConfidenceForVerdict(worstVerdict, worst),
      rationale: worst.auditorNote || `Audit verdict: ${worstVerdict}.`,
      ...(worst.verificationPath ? { verificationPath: worst.verificationPath } : {}),
      ...(worst.checkedAt ? { checkedAt: worst.checkedAt } : {}),
      primaryCheck: worst,
    };
  }

  if (sentence.evidenceIds.length === 0 && sentence.isFactual) {
    return {
      auditVerdict: 'uncited_claim',
      legacyVerdict: 'unsupported',
      confidence: 0.78,
      rationale: `Factual assertion (${sentence.factualSignals.join(', ') || 'empirical claim'}) lacks an inline [ev-N] citation.`,
      verificationPath: 'deterministic_uncited',
    };
  }

  return {
    auditVerdict: 'unaudited',
    legacyVerdict: 'unaudited',
    confidence: 0.0,
    rationale: 'No audit check recorded for this sentence yet. Run Citation Audit to verify.',
  };
}

export function buildSentenceProvenance(
  session: CouncilSession,
  options?: {
    reviews?: ClaimReviewRecord[];
    includeNonFactual?: boolean;
  },
): ReportProvenanceResponse {
  const markdown = session.report?.markdown ?? '';
  const extracted = extractReportSentences(markdown);
  const evidenceById = new Map(session.evidence.map((e) => [e.id.toLowerCase(), e]));
  const authorMember = session.members.find((m) => m.role === 'author' && m.state !== 'killed');
  const auditorMember = session.members.find((m) => m.role === 'auditor' && m.state !== 'killed');

  let reviews: ClaimReviewRecord[] = [];
  if (options?.reviews) {
    reviews = options.reviews;
  } else if (hasCouncilSessionInDb(session.id)) {
    try {
      reviews = listClaimReviews(session.id);
    } catch {
      reviews = [];
    }
  }
  const reviewByClaimId = new Map(reviews.map((r) => [r.claimId, r]));
  const matchedReviewIds = new Set<string>();

  const includeNonFactual = options?.includeNonFactual ?? false;
  const sentences: SentenceProvenanceRecord[] = [];
  const producingModelsSet = new Set<string>();
  const auditorModelsSet = new Set<string>();

  for (const item of extracted) {
    if (!includeNonFactual && !item.isFactual && !reviewByClaimId.has(item.claimId)) {
      continue;
    }

    const citedEvidence: EvidenceRecord[] = [];
    for (const evId of item.evidenceIds) {
      const ev = evidenceById.get(evId.toLowerCase());
      if (ev) citedEvidence.push(ev);
    }
    const sources = citedEvidence.map(toSourceSummary);

    const matchedChecks = matchChecksForSentence(item, session.citations);
    const verdictInfo = resolveClaimAuditVerdict(item, matchedChecks, citedEvidence);
    const disagreement = detectClaimDisagreements({
      sentenceText: item.sentenceText,
      citedEvidence,
      allEvidence: session.evidence,
      matchedChecks,
      session,
    });

    const sec = findMatchingSection(session.sections, item.sectionSlug, item.sectionTitle);
    const secOwnerMember = sec
      ? session.members.find((m) => m.name === sec.owner)
      : undefined;

    const producingModel =
      verdictInfo.primaryCheck?.producingModel ||
      sec?.producingModel ||
      secOwnerMember?.model ||
      session.report?.producingModel ||
      authorMember?.model ||
      session.defaultModel ||
      'unknown';

    const auditorModel =
      verdictInfo.primaryCheck?.auditorModel ||
      sec?.auditorModel ||
      verdictInfo.primaryCheck?.auditor ||
      session.report?.auditorModel ||
      auditorMember?.model ||
      'deterministic';

    if (producingModel) producingModelsSet.add(producingModel);
    if (auditorModel) auditorModelsSet.add(auditorModel);

    const persistedReview = reviewByClaimId.get(item.claimId) ?? null;
    let reviewStale = false;
    if (persistedReview) {
      matchedReviewIds.add(persistedReview.claimId);
      reviewStale = persistedReview.sentenceHash !== item.sentenceHash;
    }

    sentences.push({
      claimId: item.claimId,
      sentenceHash: item.sentenceHash,
      sentenceText: item.sentenceText,
      sectionSlug: item.sectionSlug,
      sectionTitle: item.sectionTitle,
      paragraphIndex: item.paragraphIndex,
      sentenceIndex: item.sentenceIndex,
      isFactual: item.isFactual,
      factualSignals: item.factualSignals,
      evidenceIds: item.evidenceIds,
      sources,
      auditVerdict: verdictInfo.auditVerdict,
      legacyVerdict: verdictInfo.legacyVerdict,
      ...(verdictInfo.verificationPath ? { verificationPath: verdictInfo.verificationPath } : {}),
      confidence: verdictInfo.confidence,
      rationale: verdictInfo.rationale,
      producingModel,
      auditorModel,
      ...(verdictInfo.checkedAt ? { checkedAt: verdictInfo.checkedAt } : {}),
      hasDisagreement: disagreement.hasDisagreement,
      disagreementSummary: disagreement.disagreementSummary,
      contradictingEvidence: disagreement.contradictingEvidence,
      review: persistedReview ? { ...persistedReview, stale: reviewStale } : null,
      reviewStale,
      ...(verdictInfo.primaryCheck?.matchedChunkIds
        ? { matchedChunkIds: verdictInfo.primaryCheck.matchedChunkIds }
        : {}),
      ...(verdictInfo.primaryCheck?.matchedTableIds
        ? { matchedTableIds: verdictInfo.primaryCheck.matchedTableIds }
        : {}),
    });
  }

  let approvedCount = 0;
  let rejectedCount = 0;
  let needsRevisionCount = 0;
  let staleReviewCount = 0;

  for (const r of reviews) {
    if (r.decision === 'approved') approvedCount += 1;
    else if (r.decision === 'rejected') rejectedCount += 1;
    else if (r.decision === 'needs_revision') needsRevisionCount += 1;
    if (!matchedReviewIds.has(r.claimId)) {
      staleReviewCount += 1;
    }
  }
  for (const s of sentences) {
    if (s.reviewStale) staleReviewCount += 1;
  }

  const summary: ProvenanceSummaryStats = {
    totalSentences: extracted.length,
    factualSentences: sentences.filter((s) => s.isFactual).length,
    citedSentences: sentences.filter((s) => s.evidenceIds.length > 0).length,
    supportedCount: sentences.filter((s) => s.auditVerdict === 'supported').length,
    flaggedCount: sentences.filter(
      (s) =>
        s.auditVerdict === 'contradicted' ||
        s.auditVerdict === 'numeric_mismatch' ||
        s.auditVerdict === 'scope_overclaim' ||
        s.auditVerdict === 'unsupported' ||
        s.auditVerdict === 'uncited_claim' ||
        s.auditVerdict === 'retracted',
    ).length,
    unauditedCount: sentences.filter((s) => s.auditVerdict === 'unaudited').length,
    disagreementCount: sentences.filter((s) => s.hasDisagreement).length,
    approvedCount,
    rejectedCount,
    needsRevisionCount,
    staleReviewCount,
    producingModels: Array.from(producingModelsSet),
    auditorModels: Array.from(auditorModelsSet),
  };

  return {
    councilId: session.id,
    reportRevision: session.report?.revision ?? 0,
    generatedAt: new Date().toISOString(),
    sentences,
    summary,
  };
}

export function getClaimContradictions(
  session: CouncilSession,
  claimId: string,
  options?: { reviews?: ClaimReviewRecord[] },
): ClaimContradictionsResponse | null {
  const provenance = buildSentenceProvenance(session, options);
  const found = provenance.sentences.find((s) => s.claimId === claimId);
  if (!found) return null;
  return {
    councilId: session.id,
    claimId: found.claimId,
    sentenceText: found.sentenceText,
    hasDisagreement: found.hasDisagreement,
    disagreementSummary: found.disagreementSummary,
    contradictingEvidence: found.contradictingEvidence,
    sources: found.sources,
  };
}

export function buildReviewerFeedbackPromptBlock(reviews: ClaimReviewRecord[]): string {
  if (!Array.isArray(reviews) || reviews.length === 0) return '';

  const rejected = reviews.filter((r) => r.decision === 'rejected');
  const needsRevision = reviews.filter((r) => r.decision === 'needs_revision');
  const approved = reviews.filter((r) => r.decision === 'approved');

  const lines: string[] = [
    'MANDATORY REVIEWER PROVENANCE DECISIONS (persisted from prior review pass):',
  ];

  if (rejected.length > 0) {
    lines.push('REJECTED CLAIMS — MUST REMOVE, drop, or fully replace with stronger grounded evidence (do NOT restate these claims):');
    for (const r of rejected) {
      const note = r.note ? ` | Reviewer note: ${r.note}` : '';
      lines.push(`- [REJECTED ${r.claimId}] "${r.sentenceText}"${note}`);
    }
  }

  if (needsRevision.length > 0) {
    lines.push('NEEDS REVISION — revise, qualify scope/units, or add stronger primary citations per reviewer note:');
    for (const r of needsRevision) {
      const note = r.note ? ` | Reviewer note: ${r.note}` : '';
      lines.push(`- [NEEDS_REVISION ${r.claimId}] "${r.sentenceText}"${note}`);
    }
  }

  if (approved.length > 0) {
    lines.push('APPROVED CLAIMS — preserve wording and citation grounding unless contradicted by newly verified primary evidence:');
    for (const r of approved) {
      const note = r.note ? ` | Reviewer note: ${r.note}` : '';
      lines.push(`- [APPROVED ${r.claimId}] "${r.sentenceText}"${note}`);
    }
  }

  return lines.join('\n');
}

export function loadReviewerFeedbackPromptBlock(councilId: string): string {
  if (!councilId || !hasCouncilSessionInDb(councilId)) return '';
  try {
    const enabled = getAppSetting<boolean>('provenance.injectClaimReviewsIntoPrompts');
    if (enabled === false) return '';
    const reviews = listClaimReviews(councilId);
    return buildReviewerFeedbackPromptBlock(reviews);
  } catch {
    return '';
  }
}
