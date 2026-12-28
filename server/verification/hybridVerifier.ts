import { Type } from '../genaiTypes';
import type { EvidenceRecord } from '../../src/council/types';
import { BudgetExceededError } from '../costLedger';
import { parseJsonObjectSafely } from '../engine/modelGateway';
import type { StructuredModelCaller } from '../scholarlyPipeline';
import {
  buildSharedPdfPrefixContext,
  sharedPromptPrefixCache,
  type PromptPrefixCache,
} from '../engine/promptPrefixCache';
import {
  computeSentenceHash,
  computeStableClaimId,
  splitIntoSentences,
} from './claimExtractor';
import {
  getRetrievedContextSections,
  retrieveEvidenceContextForClaim,
  tokenizeForRetrieval,
  type PreparedEvidenceIndex,
} from './passageRetriever';
import {
  mapGranularToLegacyVerdict,
  normalizeGranularVerdict,
  type EvidenceChunkLoader,
  type ExtractedClaim,
  type GranularCitationCheck,
  type GranularVerdict,
  type LocalVerificationAssessment,
  type RetrievedEvidenceContext,
} from './types';

export interface NumericMention {
  kind: 'percent' | 'pvalue' | 'sample_size' | 'unit_value' | 'currency' | 'ratio_metric' | 'year' | 'plain';
  value: number;
  unit?: string;
  operator?: string;
  raw: string;
}

const NEGATION_PATTERN =
  /\b(?:not|never|neither|nor|failed to|did not|does not|do not|cannot|can't|couldn't|no significant|no statistically significant|lack of|absence of|null effect|ineffective|no difference|no association|no correlation|no benefit|no improvement|no reduction|no effect|no evidence of|contradicts?|refutes?)\b/i;

function extractLocalMetricContextTokens(text: string, rawNum: string): Set<string> {
  const idx = text.indexOf(rawNum);
  const windowText =
    idx >= 0
      ? text.slice(Math.max(0, idx - 55), Math.min(text.length, idx + rawNum.length + 55))
      : text;
  const words = windowText
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !/^\d+$/.test(w));
  return new Set(words);
}

function hasSharedNumericContext(
  claimText: string,
  claimRaw: string,
  evText: string,
  evRaw: string,
): boolean {
  const claimCtx = extractLocalMetricContextTokens(claimText, claimRaw);
  const evCtx = extractLocalMetricContextTokens(evText, evRaw);
  if (claimCtx.size === 0 || evCtx.size === 0) return false;
  for (const token of claimCtx) {
    if (evCtx.has(token)) return true;
  }
  return false;
}

const POSITIVE_DIRECTION_PATTERN =
  /\b(?:increase|increased|increases|increasing|higher|rose|grew|elevated|gain|gains|accelerated|outperformed|superior|improved|improves|improving|boosted|enhanced|greater)\b/i;

const NEGATIVE_DIRECTION_PATTERN =
  /\b(?:decrease|decreased|decreases|decreasing|lower|fell|declined|reduced|reduces|reducing|dropped|worsened|degraded|inferior|underperformed|impaired|diminished|lesser)\b/i;

const SHARED_METRIC_NOUNS = [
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
  'efficiency',
  'efficacy',
  'yield',
  'emissions',
  'adoption',
  'density',
  'conductivity',
  'temperature',
  'pressure',
  'throughput',
  'score',
  'performance',
  'retention',
  'recovery',
  'growth',
  'consumption',
  'prevalence',
  'response',
  'toxicity',
  'recurrence',
  'hospitalization',
];

const STRONG_CAUSAL_PATTERN =
  /\b(?:proves?|proved|proven|conclusively|definitively|directly causes?|causally drives?|causes|caused|guarantees?|cures?|eliminates?|establishes? causality)\b/i;

const HEDGED_CORRELATIONAL_PATTERN =
  /\b(?:associated with|correlated with|correlation|observational|suggests?|suggested|may|might|could|linked to|preliminary|does not establish causality|cannot infer causation|cross-sectional|association|non-causal)\b/i;

const UNIVERSAL_SCOPE_PATTERN =
  /\b(?:all|every|always|universally|completely|globally|worldwide|across all|in every case|without exception|100%)\b/i;

const RESTRICTED_SCOPE_PATTERN =
  /\b(?:subset|subgroup|some|selected|certain|regional|pilot|single-center|small cohort|limited to|only in|partially|specific|preliminary|phase\s*1|phase\s*i|elderly|pediatric|subpopulation|local|us regional|european)\b/i;

const HUMAN_CLINICAL_PATTERN =
  /\b(?:in humans|in patients|clinical cure|clinically proven|human patients|human trials)\b/i;

const PRECLINICAL_ANIMAL_PATTERN =
  /\b(?:in vitro|mouse|mice|murine|rat|rats|rodent|animal model|preclinical|cell culture|zebrafish)\b/i;

function parseNumericValue(rawNum: string, multiplier?: string): number {
  const base = Number(rawNum.replace(/,/g, ''));
  if (!Number.isFinite(base)) return NaN;
  const mult = (multiplier || '').toLowerCase();
  if (mult === 'thousand' || mult === 'k') return base * 1e3;
  if (mult === 'million' || mult === 'm') return base * 1e6;
  if (mult === 'billion' || mult === 'b') return base * 1e9;
  if (mult === 'trillion' || mult === 't') return base * 1e12;
  return base;
}

const EV_BRACKET_STRIP_RE = /\[ev-\d+(?:\s*[,;]\s*ev-\d+)*\]/gi;
const PVALUE_MENTION_RE = /\bp\s*([<=>≤≥])\s*(0?\.\d+)\b/gi;
const PERCENT_MENTION_RE = /\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*(?:%|percent\b)/gi;
const SAMPLE_SIZE_MENTION_RE =
  /\b[nN]\s*=\s*(\d+(?:,\d{3})*)\b|\b(\d+(?:,\d{3})*)\s+(?:patients|participants|subjects|samples|trials|studies|hospitals|cells|mice|animals|respondents|cases|cohorts|records)\b/gi;
const CURRENCY_MENTION_RE =
  /\$\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*(thousand|million|billion|trillion|k|m|b|t)?\b/gi;
const RATIO_METRIC_MENTION_RE =
  /\b(or|hr|rr|irr|auc|auroc|f1|rmse|mae|r2|r\^2)\s*[:=]?\s*(\d+(?:\.\d+)?)\b/gi;
const UNIT_VALUE_MENTION_RE =
  /\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*(wh\/kg|kwh|mwh|gwh|gw|mw|kw|ms\/cm|mg\/dl|mg\/kg|mmhg|mmol\/l|mg|kg|km|ms|hz|ghz|mhz|nm|°c|celsius|ppm|ppb|mt|gt|-?fold|x)\b/gi;
const YEAR_MENTION_RE = /\b((?:19|20)\d{2})\b/g;
const PLAIN_NUMBER_MENTION_RE = /\b(\d+(?:,\d{3})*(?:\.\d+)?)\b/g;

export function extractNumericMentions(text: string): NumericMention[] {
  const cleaned = text.replace(EV_BRACKET_STRIP_RE, ' ');
  const mentions: NumericMention[] = [];
  const coveredSpans: Array<[number, number]> = [];

  const isCovered = (start: number, end: number) => {
    for (let i = 0; i < coveredSpans.length; i += 1) {
      const span = coveredSpans[i];
      if (start < span[1] && end > span[0]) return true;
    }
    return false;
  };

  const addMatch = (
    start: number,
    end: number,
    mention: NumericMention,
  ) => {
    if (!Number.isFinite(mention.value)) return;
    if (isCovered(start, end)) return;
    coveredSpans.push([start, end]);
    mentions.push(mention);
  };

  for (const m of cleaned.matchAll(PVALUE_MENTION_RE)) {
    const start = m.index ?? 0;
    addMatch(start, start + m[0].length, {
      kind: 'pvalue',
      operator: m[1],
      value: Number(m[2]),
      raw: m[0],
    });
  }

  for (const m of cleaned.matchAll(PERCENT_MENTION_RE)) {
    const start = m.index ?? 0;
    addMatch(start, start + m[0].length, {
      kind: 'percent',
      value: parseNumericValue(m[1]),
      unit: '%',
      raw: m[0],
    });
  }

  for (const m of cleaned.matchAll(SAMPLE_SIZE_MENTION_RE)) {
    const start = m.index ?? 0;
    const numStr = m[1] || m[2];
    addMatch(start, start + m[0].length, {
      kind: 'sample_size',
      value: parseNumericValue(numStr),
      unit: 'n',
      raw: m[0],
    });
  }

  for (const m of cleaned.matchAll(CURRENCY_MENTION_RE)) {
    const start = m.index ?? 0;
    addMatch(start, start + m[0].length, {
      kind: 'currency',
      value: parseNumericValue(m[1], m[2]),
      unit: 'usd',
      raw: m[0],
    });
  }

  for (const m of cleaned.matchAll(RATIO_METRIC_MENTION_RE)) {
    const start = m.index ?? 0;
    addMatch(start, start + m[0].length, {
      kind: 'ratio_metric',
      value: Number(m[2]),
      unit: m[1].toLowerCase().replace('^', ''),
      raw: m[0],
    });
  }

  for (const m of cleaned.matchAll(UNIT_VALUE_MENTION_RE)) {
    const start = m.index ?? 0;
    addMatch(start, start + m[0].length, {
      kind: 'unit_value',
      value: parseNumericValue(m[1]),
      unit: m[2].toLowerCase().replace(/^-/, ''),
      raw: m[0],
    });
  }

  for (const m of cleaned.matchAll(YEAR_MENTION_RE)) {
    const start = m.index ?? 0;
    addMatch(start, start + m[0].length, {
      kind: 'year',
      value: Number(m[1]),
      unit: 'year',
      raw: m[0],
    });
  }

  for (const m of cleaned.matchAll(PLAIN_NUMBER_MENTION_RE)) {
    const start = m.index ?? 0;
    addMatch(start, start + m[0].length, {
      kind: 'plain',
      value: parseNumericValue(m[1]),
      raw: m[0],
    });
  }

  return mentions;
}

function numericMentionsMatch(claimNum: NumericMention, evNum: NumericMention): boolean {
  if (claimNum.kind === 'year') {
    return (evNum.kind === 'year' || evNum.kind === 'plain') && claimNum.value === evNum.value;
  }

  if (claimNum.kind === 'pvalue' && evNum.kind === 'pvalue') {
    const isUpperBound = (op?: string) => op === '<' || op === '≤' || op === '<=';
    const claimSig = isUpperBound(claimNum.operator) ? claimNum.value <= 0.05 : claimNum.value < 0.05;
    const evSig = isUpperBound(evNum.operator) ? evNum.value <= 0.05 : evNum.value < 0.05;
    if (claimSig !== evSig) return false;
    return Math.abs(claimNum.value - evNum.value) <= Math.max(0.005, evNum.value * 0.15);
  }

  const kindsCompatible =
    claimNum.kind === evNum.kind ||
    claimNum.kind === 'plain' ||
    evNum.kind === 'plain';
  if (!kindsCompatible) return false;

  if (
    claimNum.kind === 'unit_value' &&
    evNum.kind === 'unit_value' &&
    claimNum.unit &&
    evNum.unit &&
    claimNum.unit !== evNum.unit
  ) {
    return false;
  }

  if (
    claimNum.kind === 'ratio_metric' &&
    evNum.kind === 'ratio_metric' &&
    claimNum.unit &&
    evNum.unit &&
    claimNum.unit !== evNum.unit
  ) {
    return false;
  }

  const diff = Math.abs(claimNum.value - evNum.value);
  const tol = Math.max(0.05, Math.abs(evNum.value) * 0.02);
  return diff <= tol;
}

function numericMentionsConflict(claimNum: NumericMention, evNum: NumericMention): boolean {
  if (claimNum.kind === 'year' || evNum.kind === 'year') {
    return false;
  }
  if (claimNum.kind === 'pvalue' && evNum.kind === 'pvalue') {
    return !numericMentionsMatch(claimNum, evNum);
  }
  if (claimNum.kind !== evNum.kind) {
    return false;
  }
  if (
    (claimNum.kind === 'unit_value' || claimNum.kind === 'ratio_metric') &&
    claimNum.unit &&
    evNum.unit &&
    claimNum.unit !== evNum.unit
  ) {
    return false;
  }
  return !numericMentionsMatch(claimNum, evNum);
}

interface CandidateUnit {
  text: string;
  sourceId: string;
  isTable: boolean;
  isChunkComposite: boolean;
  recall: number;
  matchedTokens: string[];
}

function buildCandidateUnits(
  claimTokens: string[],
  context: RetrievedEvidenceContext,
  preparedIndex?: PreparedEvidenceIndex,
): CandidateUnit[] {
  const uniqueClaimTokens = Array.from(new Set(claimTokens));
  const denom = Math.max(1, uniqueClaimTokens.length);
  const units: CandidateUnit[] = [];

  const scorePreparedUnit = (
    trimmed: string,
    unitTokenSet: Set<string>,
    sourceId: string,
    isTable: boolean,
    isChunkComposite: boolean,
  ) => {
    const matched: string[] = [];
    for (let i = 0; i < uniqueClaimTokens.length; i += 1) {
      const tok = uniqueClaimTokens[i];
      if (unitTokenSet.has(tok)) matched.push(tok);
    }
    const recall = matched.length / denom;
    units.push({
      text: trimmed,
      sourceId,
      isTable,
      isChunkComposite,
      recall,
      matchedTokens: matched,
    });
  };

  for (const chunk of context.chunks) {
    let cachedEntries = preparedIndex?.chunkSentencesCache.get(chunk.id);
    if (!cachedEntries) {
      cachedEntries = [];
      const sentences = splitIntoSentences(chunk.text);
      for (const s of sentences) {
        const trimmed = s.trim();
        if (trimmed.length < 12) continue;
        cachedEntries.push({
          text: trimmed,
          tokenSet: new Set(tokenizeForRetrieval(trimmed)),
          isComposite: false,
        });
      }
      if (sentences.length > 1) {
        const trimmedChunk = chunk.text.trim();
        if (trimmedChunk.length >= 12) {
          cachedEntries.push({
            text: trimmedChunk,
            tokenSet:
              preparedIndex?.chunkTokenMap.get(chunk.id) ??
              new Set(tokenizeForRetrieval(trimmedChunk)),
            isComposite: true,
          });
        }
      }
      preparedIndex?.chunkSentencesCache.set(chunk.id, cachedEntries);
    }

    const isTableChunk = Boolean(chunk.isTableChunk);
    for (let i = 0; i < cachedEntries.length; i += 1) {
      const entry = cachedEntries[i];
      scorePreparedUnit(entry.text, entry.tokenSet, chunk.id, isTableChunk, entry.isComposite);
    }
  }

  for (const table of context.tables) {
    let cachedRows = preparedIndex?.tableRowsCache.get(table.id);
    if (!cachedRows) {
      cachedRows = [];
      for (const row of table.rows) {
        const linearizedRow =
          table.headers.length > 0
            ? `${table.title}: ` +
              row.map((cell, idx) => `${table.headers[idx] || `Col${idx + 1}`}: ${cell}`).join('; ')
            : `${table.title}: ${row.join(' | ')}`;
        const trimmed = linearizedRow.trim();
        if (trimmed.length < 12) continue;
        cachedRows.push({
          text: trimmed,
          tokenSet: new Set(tokenizeForRetrieval(trimmed)),
        });
      }
      preparedIndex?.tableRowsCache.set(table.id, cachedRows);
    }

    for (let i = 0; i < cachedRows.length; i += 1) {
      const rowEntry = cachedRows[i];
      scorePreparedUnit(rowEntry.text, rowEntry.tokenSet, table.id, true, false);
    }
  }

  for (let i = 0; i < context.extractedFacts.length; i++) {
    const trimmed = context.extractedFacts[i].trim();
    if (trimmed.length < 12) continue;
    let factTokenSet = preparedIndex?.factsTokenCache.get(trimmed);
    if (!factTokenSet) {
      factTokenSet = new Set(tokenizeForRetrieval(trimmed));
      preparedIndex?.factsTokenCache.set(trimmed, factTokenSet);
    }
    scorePreparedUnit(trimmed, factTokenSet, `fact-${i + 1}`, false, false);
  }

  units.sort(
    (a, b) =>
      b.recall - a.recall ||
      Number(a.isChunkComposite) - Number(b.isChunkComposite) ||
      Number(b.isTable) - Number(a.isTable),
  );
  return units;
}

function hasDirectionalContradiction(claimText: string, evidenceText: string): boolean {
  const claimPos = POSITIVE_DIRECTION_PATTERN.test(claimText);
  const claimNeg = NEGATIVE_DIRECTION_PATTERN.test(claimText);
  const evPos = POSITIVE_DIRECTION_PATTERN.test(evidenceText);
  const evNeg = NEGATIVE_DIRECTION_PATTERN.test(evidenceText);

  if ((claimPos && claimNeg) || (evPos && evNeg)) return false;
  const oppositeDirections = (claimPos && evNeg) || (claimNeg && evPos);
  if (!oppositeDirections) return false;

  const claimLower = claimText.toLowerCase();
  const evLower = evidenceText.toLowerCase();
  return SHARED_METRIC_NOUNS.some((noun) => claimLower.includes(noun) && evLower.includes(noun));
}

export function evaluateClaimLocally(
  claimText: string,
  context: RetrievedEvidenceContext,
  preparedIndex?: PreparedEvidenceIndex,
): LocalVerificationAssessment {
  const matchedChunkIds = context.chunks.map((c) => c.id);
  const matchedTableIds = context.tables.map((t) => t.id);

  if (context.formattedContext.trim().length < 20) {
    return {
      resolved: true,
      granularVerdict: 'unaudited',
      confidence: 0.9,
      rationale: 'Insufficient source text available to verify this claim.',
      matchedChunkIds,
      matchedTableIds,
    };
  }

  const claimTokens = tokenizeForRetrieval(claimText);
  const uniqueClaimTokens = Array.from(new Set(claimTokens));
  const formattedSections = getRetrievedContextSections(context);

  let corpusMatchedCount = 0;
  if (preparedIndex && formattedSections && formattedSections.length > 0) {
    const sectionTokenSets: Set<string>[] = new Array(formattedSections.length);
    for (let i = 0; i < formattedSections.length; i += 1) {
      const sec = formattedSections[i];
      let cached = preparedIndex.sectionTokenCache.get(sec);
      if (!cached) {
        cached = new Set(tokenizeForRetrieval(sec));
        preparedIndex.sectionTokenCache.set(sec, cached);
      }
      sectionTokenSets[i] = cached;
    }
    for (let i = 0; i < uniqueClaimTokens.length; i += 1) {
      const tok = uniqueClaimTokens[i];
      for (let s = 0; s < sectionTokenSets.length; s += 1) {
        if (sectionTokenSets[s].has(tok)) {
          corpusMatchedCount += 1;
          break;
        }
      }
    }
  } else {
    const corpusTokenSet = new Set(tokenizeForRetrieval(context.formattedContext));
    for (let i = 0; i < uniqueClaimTokens.length; i += 1) {
      if (corpusTokenSet.has(uniqueClaimTokens[i])) corpusMatchedCount += 1;
    }
  }
  const corpusRecall = uniqueClaimTokens.length > 0 ? corpusMatchedCount / uniqueClaimTokens.length : 0;

  const units = buildCandidateUnits(claimTokens, context, preparedIndex);
  const bestUnit = units[0];
  const topUnits = units.slice(0, 3);
  const top2CombinedTokens = new Set<string>();
  for (const u of units.slice(0, 2)) {
    for (const t of u.matchedTokens) top2CombinedTokens.add(t);
  }
  const top2Recall = uniqueClaimTokens.length > 0 ? top2CombinedTokens.size / uniqueClaimTokens.length : 0;

  const bestRecall = bestUnit?.recall ?? 0;

  if (corpusRecall < 0.2 && bestRecall < 0.2) {
    return {
      resolved: true,
      granularVerdict: 'unsupported',
      confidence: 0.86,
      rationale: `Retrieved passages and tables from [${context.evidenceId}] do not discuss the entities or metrics in this claim.`,
      matchedChunkIds,
      matchedTableIds,
    };
  }

  const singleUnits = units.filter((u) => !u.isChunkComposite);
  const bestSingleUnit = singleUnits[0] ?? bestUnit;
  const topEvidenceCombinedText = topUnits.map((u) => u.text).join(' ');

  if (bestRecall >= 0.25) {
    const causalOverclaim =
      STRONG_CAUSAL_PATTERN.test(claimText) &&
      HEDGED_CORRELATIONAL_PATTERN.test(topEvidenceCombinedText) &&
      !STRONG_CAUSAL_PATTERN.test(topEvidenceCombinedText);

    if (causalOverclaim) {
      return {
        resolved: true,
        granularVerdict: 'scope_overclaim',
        confidence: 0.9,
        rationale: `Scope/certainty overclaim: claim uses strong causal/definitive language while [${context.evidenceId}] reports hedged/correlational findings.`,
        matchedChunkIds,
        matchedTableIds,
      };
    }
  }

  if (bestSingleUnit && bestSingleUnit.recall >= 0.5) {
    const claimNegated = NEGATION_PATTERN.test(claimText);
    const evNegated = NEGATION_PATTERN.test(bestSingleUnit.text);
    if (claimNegated !== evNegated) {
      return {
        resolved: true,
        granularVerdict: 'contradicted',
        confidence: 0.9,
        rationale: `Polarity/negation conflict with [${context.evidenceId}] (${bestSingleUnit.sourceId}): "${bestSingleUnit.text.slice(0, 180)}"`,
        matchedChunkIds,
        matchedTableIds,
      };
    }

    if (hasDirectionalContradiction(claimText, bestSingleUnit.text)) {
      return {
        resolved: true,
        granularVerdict: 'contradicted',
        confidence: 0.88,
        rationale: `Directional conflict with [${context.evidenceId}] (${bestSingleUnit.sourceId}): "${bestSingleUnit.text.slice(0, 180)}"`,
        matchedChunkIds,
        matchedTableIds,
      };
    }
  }

  const claimNumbers = extractNumericMentions(claimText);
  const nonYearClaimNumbers = claimNumbers.filter((n) => n.kind !== 'year');
  let allCorpusNumbers: NumericMention[] | null = null;
  let sectionNumbersList: NumericMention[][] | null = null;
  const hasCorpusNumberMatch = (cn: NumericMention): boolean => {
    if (preparedIndex && formattedSections && formattedSections.length > 0) {
      if (sectionNumbersList === null) {
        sectionNumbersList = new Array(formattedSections.length);
        for (let i = 0; i < formattedSections.length; i += 1) {
          const sec = formattedSections[i];
          let cached = preparedIndex.sectionNumbersCache.get(sec) as NumericMention[] | undefined;
          if (!cached) {
            cached = extractNumericMentions(sec);
            preparedIndex.sectionNumbersCache.set(sec, cached);
          }
          sectionNumbersList[i] = cached;
        }
      }
      for (let i = 0; i < sectionNumbersList.length; i += 1) {
        const nums = sectionNumbersList[i];
        for (let j = 0; j < nums.length; j += 1) {
          if (numericMentionsMatch(cn, nums[j])) return true;
        }
      }
      return false;
    }
    if (allCorpusNumbers === null) {
      allCorpusNumbers = extractNumericMentions(context.formattedContext);
    }
    return allCorpusNumbers.some((en) => numericMentionsMatch(cn, en));
  };
  let topUnitNumbers: Array<{ mention: NumericMention; unitText: string }> | null = null;

  if (nonYearClaimNumbers.length > 0) {
    for (const cn of nonYearClaimNumbers) {
      const matchedInCorpus = hasCorpusNumberMatch(cn);
      if (!matchedInCorpus) {
        if (topUnitNumbers === null) {
          topUnitNumbers = topUnits.flatMap((u) =>
            extractNumericMentions(u.text).map((mention) => ({ mention, unitText: u.text })),
          );
        }
        const conflicting = topUnitNumbers.find(
          ({ mention: en, unitText }) =>
            numericMentionsConflict(cn, en) &&
            hasSharedNumericContext(claimText, cn.raw, unitText, en.raw),
        );
        if (conflicting && bestRecall >= 0.22) {
          return {
            resolved: true,
            granularVerdict: 'numeric_mismatch',
            confidence: 0.92,
            rationale: `Numeric mismatch against [${context.evidenceId}]: claim states "${cn.raw}" while source reports "${conflicting.mention.raw}".`,
            matchedChunkIds,
            matchedTableIds,
          };
        }
      }
    }
  }

  if (bestRecall >= 0.25) {
    const universalOverclaim =
      UNIVERSAL_SCOPE_PATTERN.test(claimText) &&
      RESTRICTED_SCOPE_PATTERN.test(topEvidenceCombinedText) &&
      !UNIVERSAL_SCOPE_PATTERN.test(topEvidenceCombinedText);

    if (universalOverclaim) {
      return {
        resolved: true,
        granularVerdict: 'scope_overclaim',
        confidence: 0.88,
        rationale: `Scope overclaim: claim generalizes universally while [${context.evidenceId}] restricts findings to a subset, pilot, or specific population.`,
        matchedChunkIds,
        matchedTableIds,
      };
    }

    const preclinicalOverclaim =
      HUMAN_CLINICAL_PATTERN.test(claimText) &&
      PRECLINICAL_ANIMAL_PATTERN.test(topEvidenceCombinedText) &&
      !HUMAN_CLINICAL_PATTERN.test(topEvidenceCombinedText);

    if (preclinicalOverclaim) {
      return {
        resolved: true,
        granularVerdict: 'scope_overclaim',
        confidence: 0.91,
        rationale: `Scope overclaim: claim asserts human/clinical outcomes while [${context.evidenceId}] reports preclinical or animal-model evidence.`,
        matchedChunkIds,
        matchedTableIds,
      };
    }
  }

  const allClaimNumbersMatched =
    claimNumbers.length === 0 || claimNumbers.every((cn) => hasCorpusNumberMatch(cn));

  if (allClaimNumbersMatched) {
    if (nonYearClaimNumbers.length > 0 && (bestRecall >= 0.42 || top2Recall >= 0.5)) {
      return {
        resolved: true,
        granularVerdict: 'supported',
        confidence: 0.89,
        rationale: `Verified locally against [${context.evidenceId}] (${bestUnit?.sourceId || 'context'}): numeric values and key terms align.`,
        matchedChunkIds,
        matchedTableIds,
      };
    }
    if (nonYearClaimNumbers.length === 0 && (bestRecall >= 0.62 || top2Recall >= 0.68)) {
      return {
        resolved: true,
        granularVerdict: 'supported',
        confidence: 0.84,
        rationale: `Verified locally against [${context.evidenceId}] (${bestUnit?.sourceId || 'context'}): high lexical entailment without scope or polarity conflicts.`,
        matchedChunkIds,
        matchedTableIds,
      };
    }
  }

  return {
    resolved: false,
    confidence: 0.45,
    rationale: 'Borderline or paraphrased claim requires frontier LLM NLI verification.',
    matchedChunkIds,
    matchedTableIds,
  };
}

export interface HybridVerifyBatchParams {
  claims: ExtractedClaim[];
  evidenceById: Map<string, EvidenceRecord>;
  model: string;
  callModel: StructuredModelCaller;
  auditorName: string;
  checkedAt: string;
  signal?: AbortSignal;
  maxClaimsPerBatch?: number;
  blockTier4Sources?: boolean;
  classifyTier: (ev: EvidenceRecord) => number;
  chunkLoader?: EvidenceChunkLoader;
  enableLocalFastPath?: boolean;
  maxContextChars?: number;
  topic?: string;
  mainThesis?: string;
  prefixCache?: PromptPrefixCache;
  producingModel?: string;
  auditorModel?: string;
}

export interface HybridVerifyResult {
  checks: GranularCitationCheck[];
  usedModel: string;
  thinkingParts: string[];
  fastPathResolved: number;
  llmEscalated: number;
}

interface EscalatedClaimItem {
  claim: ExtractedClaim;
  context: RetrievedEvidenceContext;
  checkId: string;
}

export async function runHybridClaimVerification(
  params: HybridVerifyBatchParams,
): Promise<HybridVerifyResult> {
  const enableLocalFastPath = params.enableLocalFastPath ?? true;
  const maxContextChars = Math.max(6000, params.maxContextChars ?? 8000);
  const deterministicChecks: GranularCitationCheck[] = [];
  const escalated: EscalatedClaimItem[] = [];
  const evidenceIndexCache = new Map<string, PreparedEvidenceIndex>();
  let fastPathResolved = 0;

  for (let i = 0; i < params.claims.length; i++) {
    const claim = params.claims[i];
    const checkId = `chk-${i + 1}`;

    if (!claim.cited || !claim.evidenceId) {
      deterministicChecks.push({
        id: checkId,
        sectionSlug: claim.sectionSlug,
        claimText: claim.claimText,
        evidenceId: '',
        verdict: mapGranularToLegacyVerdict('uncited_claim'),
        granularVerdict: 'uncited_claim',
        verificationPath: 'deterministic_uncited',
        confidence: 0.95,
        auditor: params.auditorName,
        auditorNote: `Uncited factual/empirical claim (${claim.factualSignals.join(', ') || 'empirical assertion'}). Add an authoritative [ev-N] citation.`,
        checkedAt: params.checkedAt,
      });
      continue;
    }

    const ev = params.evidenceById.get(claim.evidenceId.toLowerCase());
    if (!ev) {
      deterministicChecks.push({
        id: checkId,
        sectionSlug: claim.sectionSlug,
        claimText: claim.claimText,
        evidenceId: claim.evidenceId,
        verdict: mapGranularToLegacyVerdict('unsupported'),
        granularVerdict: 'unsupported',
        verificationPath: 'deterministic_missing',
        confidence: 1,
        auditor: params.auditorName,
        auditorNote: `Cited source [${claim.evidenceId}] does not exist in the session evidence ledger.`,
        checkedAt: params.checkedAt,
      });
      continue;
    }

    if (ev.isRetracted) {
      deterministicChecks.push({
        id: checkId,
        sectionSlug: claim.sectionSlug,
        claimText: claim.claimText,
        evidenceId: ev.id,
        verdict: mapGranularToLegacyVerdict('retracted'),
        granularVerdict: 'retracted',
        verificationPath: 'deterministic_retraction',
        confidence: 1,
        auditor: params.auditorName,
        auditorNote: `Cited source [${ev.id}] is RETRACTED${ev.retractionNote ? ` (${ev.retractionNote})` : ''}. Remove or replace this citation.`,
        checkedAt: params.checkedAt,
      });
      continue;
    }

    const tier = ev.epistemicTier ?? params.classifyTier(ev);
    if (params.blockTier4Sources && tier === 4) {
      deterministicChecks.push({
        id: checkId,
        sectionSlug: claim.sectionSlug,
        claimText: claim.claimText,
        evidenceId: ev.id,
        verdict: mapGranularToLegacyVerdict('unsupported'),
        granularVerdict: 'unsupported',
        verificationPath: 'deterministic_blocked',
        confidence: 1,
        auditor: params.auditorName,
        auditorNote: `Cited source [${ev.id}] is a blocked Tier-4 social/unverified source (${ev.epistemicTierReason || ev.url}).`,
        checkedAt: params.checkedAt,
      });
      continue;
    }

    const retrievedContext = await retrieveEvidenceContextForClaim(claim.claimText, ev, {
      chunkLoader: params.chunkLoader,
      evidenceCache: evidenceIndexCache,
      topKChunks: 5,
      maxTables: 4,
      maxContextChars,
    });

    if (enableLocalFastPath) {
      const preparedIndex = evidenceIndexCache.get(ev.id.toLowerCase());
      const localAssessment = evaluateClaimLocally(
        claim.claimText,
        retrievedContext,
        preparedIndex,
      );
      if (localAssessment.resolved && localAssessment.granularVerdict) {
        fastPathResolved += 1;
        deterministicChecks.push({
          id: checkId,
          sectionSlug: claim.sectionSlug,
          claimText: claim.claimText,
          evidenceId: ev.id,
          verdict: mapGranularToLegacyVerdict(localAssessment.granularVerdict),
          granularVerdict: localAssessment.granularVerdict,
          verificationPath: 'local_fast_path',
          confidence: localAssessment.confidence,
          matchedChunkIds: localAssessment.matchedChunkIds,
          matchedTableIds: localAssessment.matchedTableIds,
          evidenceCharCount: retrievedContext.totalChars,
          auditor: `${params.auditorName}:local-nli`,
          auditorNote: localAssessment.rationale,
          checkedAt: params.checkedAt,
        });
        continue;
      }
    }

    escalated.push({
      claim,
      context: retrievedContext,
      checkId,
    });
  }

  let lastUsedModel = params.model;
  const thinkingParts: string[] = [];
  const llmChecks: GranularCitationCheck[] = [];

  if (escalated.length > 0) {
    const batchSize = Math.max(4, Math.min(20, params.maxClaimsPerBatch ?? 10));
    const batches: EscalatedClaimItem[][] = [];
    for (let i = 0; i < escalated.length; i += batchSize) {
      batches.push(escalated.slice(i, i + batchSize));
    }
    const prefixCache = params.prefixCache ?? sharedPromptPrefixCache;
    let sharedPrefixBuild: ReturnType<typeof buildSharedPdfPrefixContext> | null = null;
    if (batches.length > 1) {
      const citedIds = new Set(escalated.map((item) => item.claim.evidenceId.toLowerCase()));
      const citedEvidence = Array.from(citedIds)
        .map((id) => params.evidenceById.get(id))
        .filter((ev): ev is EvidenceRecord => Boolean(ev));
      if (citedEvidence.length > 0) {
        sharedPrefixBuild = buildSharedPdfPrefixContext({
          namespace: 'nli-pdf',
          topic: params.topic ?? 'Scientific Claim NLI Verification',
          mainThesis: params.mainThesis ?? '',
          evidence: citedEvidence,
        });
      }
    }

    let batchCursor = 0;
    const resultsPerBatch: GranularCitationCheck[][] = new Array(batches.length);

    const processBatch = async (batch: EscalatedClaimItem[]): Promise<GranularCitationCheck[]> => {
      if (params.signal?.aborted) {
        return batch.map((item) => ({
          id: item.checkId,
          sectionSlug: item.claim.sectionSlug,
          claimText: item.claim.claimText,
          evidenceId: item.claim.evidenceId,
          verdict: mapGranularToLegacyVerdict('unaudited'),
          granularVerdict: 'unaudited',
          verificationPath: 'llm_frontier',
          evidenceCharCount: item.context.totalChars,
          auditor: params.auditorName,
          auditorNote: 'Audit aborted before verification completed.',
          checkedAt: params.checkedAt,
        }));
      }

      const claimsPayload = batch
        .map(
          (item, idx) =>
            `${idx}: [${item.claim.evidenceId}] (Section: ${item.claim.sectionTitle}) "${item.claim.claimText}"`,
        )
        .join('\n');

      const sourcesContext = batch
        .map(
          (item, idx) =>
            `--- Evidence for Claim ${idx} (${item.context.totalChars} chars) ---\n${item.context.formattedContext}`,
        )
        .join('\n\n');

      try {
        const accessedPrefix = sharedPrefixBuild
          ? prefixCache.access(sharedPrefixBuild.prefix).prefix
          : undefined;
        const res = await params.callModel({
          model: params.model,
          thinkingLevel: 'LOW',
          maxOutputTokens: 3200,
          signal: params.signal,
          stage: 'nli_verification',
          ...(accessedPrefix ? { cachedPrefix: accessedPrefix } : {}),
          systemInstruction: `You are a strict scientific NLI (Natural Language Inference) claim-entailment auditor.
For EVERY numbered (claim, cited evidence) pair, judge whether the provided full-text chunks and tables entail the claim.
Verdicts (MUST be one of these exact strings):
- "supported": The source passages or tables directly entail the claim's numbers, entities, scope, and direction.
- "numeric_mismatch": The source reports a conflicting number, percentage, sample size, p-value, or measurement.
- "scope_overclaim": The source supports a narrower/hedged/correlational finding, but the claim upgrades certainty, causality, or population scope.
- "contradicted": The source states the opposite or negates the claim's finding.
- "unsupported": The retrieved passages and tables do not mention or support this claim.
- "unaudited": Insufficient excerpt text to determine entailment.

Rules:
1. NEVER default to "supported" when uncertain.
2. Provide a concise, specific \`auditorNote\` quoting or contrasting the relevant evidence.
3. Return one entry per claim index \`claimIndex\`.`,
          contents: `Claims to Audit (${batch.length}):
${claimsPayload}

Targeted Full-Text & Table Evidence:
${sourcesContext}

Return JSON with \`results\` array.`,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              results: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    claimIndex: { type: Type.INTEGER },
                    verdict: { type: Type.STRING },
                    auditorNote: { type: Type.STRING },
                  },
                  required: ['claimIndex', 'verdict', 'auditorNote'],
                },
              },
            },
            required: ['results'],
          },
        });

        if (res.usedModel) lastUsedModel = res.usedModel;
        if (res.thinkingText) thinkingParts.push(res.thinkingText);

        const parsed = parseJsonObjectSafely<{
          results?: Array<{ claimIndex: number; verdict?: string; auditorNote?: string }>;
        }>(res.text);
        if (!parsed) {
          throw new Error('Malformed JSON response from NLI auditor.');
        }
        const byIndex = new Map<number, { granularVerdict: GranularVerdict; auditorNote: string }>();
        for (const entry of parsed.results ?? []) {
          if (typeof entry.claimIndex === 'number') {
            byIndex.set(entry.claimIndex, {
              granularVerdict: normalizeGranularVerdict(entry.verdict),
              auditorNote:
                (entry.auditorNote || '').trim() || 'Evaluated by frontier NLI auditor.',
            });
          }
        }

        return batch.map((item, idx) => {
          const judged = byIndex.get(idx);
          if (!judged) {
            return {
              id: item.checkId,
              sectionSlug: item.claim.sectionSlug,
              claimText: item.claim.claimText,
              evidenceId: item.claim.evidenceId,
              verdict: mapGranularToLegacyVerdict('unaudited'),
              granularVerdict: 'unaudited',
              verificationPath: 'llm_frontier',
              matchedChunkIds: item.context.chunks.map((c) => c.id),
              matchedTableIds: item.context.tables.map((t) => t.id),
              evidenceCharCount: item.context.totalChars,
              auditor: res.usedModel || params.auditorName,
              auditorModel: res.usedModel || params.auditorModel || params.model,
              auditorNote: 'Auditor response omitted this claim; marked unaudited (never rubber-stamped).',
              checkedAt: params.checkedAt,
            };
          }
          return {
            id: item.checkId,
            sectionSlug: item.claim.sectionSlug,
            claimText: item.claim.claimText,
            evidenceId: item.claim.evidenceId,
            verdict: mapGranularToLegacyVerdict(judged.granularVerdict),
            granularVerdict: judged.granularVerdict,
            verificationPath: 'llm_frontier',
            matchedChunkIds: item.context.chunks.map((c) => c.id),
            matchedTableIds: item.context.tables.map((t) => t.id),
            evidenceCharCount: item.context.totalChars,
            auditor: res.usedModel || params.auditorName,
            auditorModel: res.usedModel || params.auditorModel || params.model,
            auditorNote: judged.auditorNote,
            checkedAt: params.checkedAt,
          };
        });
      } catch (err) {
        if (err instanceof BudgetExceededError) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        return batch.map((item) => ({
          id: item.checkId,
          sectionSlug: item.claim.sectionSlug,
          claimText: item.claim.claimText,
          evidenceId: item.claim.evidenceId,
          verdict: mapGranularToLegacyVerdict('unaudited'),
          granularVerdict: 'unaudited',
          verificationPath: 'llm_frontier',
          matchedChunkIds: item.context.chunks.map((c) => c.id),
          matchedTableIds: item.context.tables.map((t) => t.id),
          evidenceCharCount: item.context.totalChars,
          auditor: params.auditorName,
          auditorModel: params.auditorModel || params.model,
          auditorNote: `Audit call failed (${msg.slice(0, 120)}); marked unaudited.`, 
          checkedAt: params.checkedAt,
        }));
      }
    };

    const concurrency = Math.min(2, batches.length);
    const worker = async () => {
      while (batchCursor < batches.length) {
        const idx = batchCursor++;
        resultsPerBatch[idx] = await processBatch(batches[idx]);
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));

    for (const batchRes of resultsPerBatch) {
      if (batchRes) llmChecks.push(...batchRes);
    }
  }

  return {
    checks: [...deterministicChecks, ...llmChecks].map((check) => ({
      ...check,
      claimId: check.claimId ?? computeStableClaimId(check.sectionSlug, check.claimText),
      sentenceHash: check.sentenceHash ?? computeSentenceHash(check.claimText),
      ...(params.producingModel ? { producingModel: check.producingModel ?? params.producingModel } : {}),
      auditorModel:
        check.auditorModel ??
        (check.verificationPath === 'llm_frontier'
          ? lastUsedModel || params.auditorModel || params.model
          : params.auditorModel || check.verificationPath || 'deterministic'),
    })),
    usedModel: lastUsedModel,
    thinkingParts,
    fastPathResolved,
    llmEscalated: escalated.length,
  };
}
