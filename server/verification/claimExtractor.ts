import crypto from 'node:crypto';
import type { ExtractedClaim } from './types';

export function normalizeSentenceText(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/\[ev-\d+(?:\s*[,;]\s*ev-\d+)*\]/gi, ' ')
    .replace(/[`*_~>#]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[.,;:!?]+$/g, '')
    .trim();
}

export function computeSentenceHash(sentenceText: string): string {
  const normalized = normalizeSentenceText(sentenceText);
  return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 16);
}

export function computeStableClaimId(sectionSlug: string, sentenceText: string): string {
  const slug = slugifyHeading(sectionSlug || 'section');
  const normalized = normalizeSentenceText(sentenceText);
  const digest = crypto.createHash('sha256').update(`${slug}::${normalized}`).digest('hex').slice(0, 14);
  return `clm-${digest}`;
}

const ABBREVIATIONS = [
  'e.g.',
  'i.e.',
  'et al.',
  'vs.',
  'dr.',
  'prof.',
  'mr.',
  'mrs.',
  'ms.',
  'fig.',
  'figs.',
  'tab.',
  'eq.',
  'eqs.',
  'no.',
  'vol.',
  'pp.',
  'p.',
  'ref.',
  'refs.',
  'sec.',
  'approx.',
  'ca.',
  'u.s.',
  'u.k.',
  'inc.',
  'ltd.',
  'co.',
  'st.',
  'jan.',
  'feb.',
  'mar.',
  'apr.',
  'jun.',
  'jul.',
  'aug.',
  'sep.',
  'sept.',
  'oct.',
  'nov.',
  'dec.',
];

const NON_FACTUAL_TRANSITION_PATTERNS: RegExp[] = [
  /^(in this (section|report|paper|review|study|chapter|article)|this (section|report|paper|review|chapter|article|table|figure))\b/i,
  /^(the (following|next|previous|remainder of this|above) (section|sections|table|figure|analysis|discussion|paragraph))\b/i,
  /^(next,\s*we|below,\s*we|above,\s*we|here,?\s*we|first,\s*we|second,\s*we|finally,\s*we|we (next|now|first|briefly|also|further) (examine|discuss|review|explore|outline|present|summarize|consider|turn to|analyze|compare))\b/i,
  /^(as (discussed|noted|shown|outlined|described) (above|below|earlier|previously)|turning to|moving forward|let us (now )?(examine|consider|review|turn))\b/i,
  /^(in (summary|conclusion|closing)|to summarize|taken together|overall,\s*these (sections|themes|considerations))\b/i,
  /^(table\s+\d+|figure\s+\d+|fig\.\s*\d+)\s+(summarizes|illustrates|depicts|presents|outlines|lists|shows the structure)\b/i,
  /^(further|future|additional)\s+(research|work|studies|investigation|analysis)\s+(is|are|will be)\s+(needed|required|warranted|necessary|recommended)\b/i,
  /^(background prose|introductory remarks|structural overview|methodological note)\b/i,
];

const CITATION_REGEX = /\[(ev-\d+(?:\s*[,;]\s*ev-\d+)*)\]/gi;

export function slugifyHeading(heading: string): string {
  return (
    heading
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 64) || 'section'
  );
}

const ABBREVIATIONS_RE = new RegExp(
  `\\b(?:${[...ABBREVIATIONS]
    .sort((a, b) => b.length - a.length)
    .map((abbr) => abbr.replace(/\./g, '\\.'))
    .join('|')})`,
  'gi',
);
const DECIMAL_DOT_RE = /(\d)\.(\d)/g;
const INITIALS_DOT_RE = /\b([A-Z])\.(?=\s*[A-Z]\.)/g;
const DOT_GLOBAL_RE = /\./g;
const NULL_CHAR_RE = /\u0000/g;
const SENTENCE_SPLIT_RE = /(?<=[.!?])\s+(?=[A-Z0-9"'(\[])/;

function protectAbbreviations(text: string): string {
  if (!text.includes('.')) return text;
  let out = text.replace(DECIMAL_DOT_RE, '$1\u0000$2');
  out = out.replace(ABBREVIATIONS_RE, (m) => m.replace(DOT_GLOBAL_RE, '\u0000'));
  out = out.replace(INITIALS_DOT_RE, '$1\u0000');
  return out;
}

function restoreAbbreviations(text: string): string {
  if (!text.includes('\u0000')) return text;
  return text.replace(NULL_CHAR_RE, '.');
}

export function splitIntoSentences(paragraph: string): string[] {
  const trimmed = paragraph.trim();
  if (!trimmed) return [];
  const protectedText = protectAbbreviations(trimmed);
  const rawParts = protectedText.split(SENTENCE_SPLIT_RE);
  return rawParts
    .map((part) => restoreAbbreviations(part).replace(/\s+/g, ' ').trim())
    .filter((s) => s.length > 0);
}

function extractCitationIds(text: string): string[] {
  const matches = Array.from(text.matchAll(CITATION_REGEX));
  const ids = new Set<string>();
  for (const match of matches) {
    for (const part of match[1].split(/[,;]/)) {
      const normalized = part.trim().toLowerCase();
      if (/^ev-\d+$/.test(normalized)) {
        ids.add(normalized);
      }
    }
  }
  return Array.from(ids);
}

function splitAtomicClauses(sentence: string): string[] {
  const citationMatches = Array.from(sentence.matchAll(CITATION_REGEX));
  if (citationMatches.length >= 2) {
    const clauseParts = sentence
      .split(/(?<=\])\s*(?:;\s*|,\s*(?:whereas|while|and|but|however|yet)\s+)/i)
      .map((p) => p.trim())
      .filter((p) => p.length > 0);
    if (clauseParts.length >= 2 && clauseParts.every((p) => extractCitationIds(p).length > 0)) {
      return clauseParts;
    }
  }

  if (sentence.includes(';')) {
    const semiParts = sentence
      .split(/\s*;\s*/)
      .map((p) => p.trim())
      .filter((p) => p.length >= 20);
    if (semiParts.length >= 2) {
      const anyCited = semiParts.some((p) => extractCitationIds(p).length > 0);
      if (!anyCited || semiParts.every((p) => extractCitationIds(p).length > 0)) {
        return semiParts;
      }
    }
  }

  return [sentence];
}

export function detectFactualSignals(sentence: string): string[] {
  const trimmed = sentence.trim();
  if (!trimmed || trimmed.length < 18) return [];
  if (trimmed.endsWith('?')) return [];
  if (/^#{1,6}\s+/.test(trimmed)) return [];
  if (/^\|[\s:|-]+\|$/.test(trimmed)) return [];

  for (const pattern of NON_FACTUAL_TRANSITION_PATTERNS) {
    if (pattern.test(trimmed)) {
      const hasStrongQuant =
        /\b\d+(?:\.\d+)?\s*%|\bp\s*[<=>]\s*0?\.\d+|\bn\s*=\s*\d+/i.test(trimmed);
      if (!hasStrongQuant) {
        return [];
      }
    }
  }

  const signals: string[] = [];

  if (/\b\d+(?:,\d{3})*(?:\.\d+)?\s*(?:%|percent|percentage points?)\b/i.test(trimmed)) {
    signals.push('percentage');
  }
  if (/\bp\s*[<=>≤≥]\s*0?\.\d+\b/i.test(trimmed)) {
    signals.push('p_value');
  }
  if (/\b(?:95%|99%|90%)\s*ci\b|\bconfidence interval\b/i.test(trimmed)) {
    signals.push('confidence_interval');
  }
  if (
    /\b[nN]\s*=\s*\d+(?:,\d{3})*\b|\b\d+(?:,\d{3})*\s+(?:patients|participants|subjects|samples|trials|studies|hospitals|cells|mice|animals|respondents|cases|cohorts|records)\b/i.test(
      trimmed,
    )
  ) {
    signals.push('sample_size');
  }
  if (
    /\b(?:or|hr|rr|irr|auc|auroc|f1|rmse|mae|r2|r\^2)\s*[:=]?\s*\d+(?:\.\d+)?\b|\bodds ratio\b|\bhazard ratio\b|\brelative risk\b/i.test(
      trimmed,
    )
  ) {
    signals.push('statistical_metric');
  }
  if (
    /(?:\$\s*\d+(?:,\d{3})*(?:\.\d+)?(?:\s*(?:million|billion|trillion|k|m|b))?|\b\d+(?:,\d{3})*(?:\.\d+)?\s*(?:wh\/kg|kwh|mwh|gwh|gw|mw|kw|ms\/cm|mg\/dl|mg\/kg|mmhg|mmol\/l|mg|kg|km|ms|hz|ghz|mhz|nm|um|μm|°c|celsius|kelvin|ppm|ppb|mt|gt|tons?|tonnes?|barrels?|fold|x)\b)/i.test(
      trimmed,
    )
  ) {
    signals.push('quantitative_measurement');
  }
  if (
    /\b(?:twofold|threefold|fourfold|fivefold|tenfold|\d+(?:\.\d+)?-fold|doubled|tripled|halved|quadrupled)\b/i.test(
      trimmed,
    )
  ) {
    signals.push('multiplier_change');
  }
  if (
    /\b(?:studies|research|trials|clinical trials|meta-analyses|meta-analysis|experiments|surveys|cohort studies|data|evidence|findings|investigators|researchers|authors|reports)\s+(?:show|showed|shown|demonstrate|demonstrated|prove|proved|indicate|indicated|confirm|confirmed|reveal|revealed|find|found|report|reported|observe|observed|suggest|suggested|establish|established)\b/i.test(
      trimmed,
    )
  ) {
    signals.push('study_finding');
  }
  if (
    /\b(?:significantly\s+(?:reduced|increased|decreased|improved|lowered|elevated|outperformed|correlated|associated|higher|lower)|statistically significant|outperformed|superior to|inferior to|directly causes|causes\s+(?:a|an|the|severe|increased|decreased|higher|lower)|reduces\s+(?:mortality|risk|incidence|emissions|latency|error|cost|rates?)|increases\s+(?:mortality|risk|incidence|survival|efficiency|yield|accuracy|adoption|rates?)|prevents\s+\w+|eliminates\s+\w+)\b/i.test(
      trimmed,
    )
  ) {
    signals.push('causal_or_comparative_assertion');
  }
  if (
    /\b(?:in|by|since|from)\s+(?:19|20)\d{2}\b/.test(trimmed) &&
    /\b(?:reached|rose|fell|declined|grew|increased|decreased|surpassed|exceeded|dropped|accounted for|generated|produced|emitted|recorded|reported|achieved|approved|banned|enacted|launched)\b/i.test(
      trimmed,
    )
  ) {
    signals.push('dated_empirical_event');
  }

  return signals;
}

export interface ExtractClaimsOptions {
  includeUncited?: boolean;
}

export function extractClaimsFromMarkdown(
  markdown: string,
  options?: ExtractClaimsOptions,
): ExtractedClaim[] {
  const includeUncited = options?.includeUncited ?? true;
  const lines = markdown.split(/\r?\n/);
  let currentHeading = 'Executive Overview';
  let currentSlug = 'executive-overview';
  let buffer: string[] = [];
  let bufferStartOffset = 0;
  let runningOffset = 0;

  const claims: ExtractedClaim[] = [];
  const seenKeys = new Set<string>();
  let claimCounter = 0;

  const flushBuffer = () => {
    const paragraph = buffer.join(' ').trim();
    const paragraphOffset = bufferStartOffset;
    buffer = [];
    if (!paragraph) return;

    const sentences = splitIntoSentences(paragraph);
    let localCursor = 0;

    for (const sentence of sentences) {
      const clauses = splitAtomicClauses(sentence);
      for (const clause of clauses) {
        const evIds = extractCitationIds(clause);
        const cleanClaim = clause.replace(/\s+/g, ' ').trim().slice(0, 420);
        if (!cleanClaim) continue;
        const signals = detectFactualSignals(cleanClaim);
        const charOffset = paragraphOffset + localCursor;

        if (evIds.length > 0) {
          for (const evidenceId of evIds) {
            const key = `cited::${currentSlug}::${evidenceId}::${cleanClaim.slice(0, 96).toLowerCase()}`;
            if (seenKeys.has(key)) continue;
            seenKeys.add(key);
            claimCounter += 1;
            claims.push({
              claimId: `clm-${claimCounter}`,
              sectionSlug: currentSlug,
              sectionTitle: currentHeading,
              claimText: cleanClaim,
              evidenceId,
              cited: true,
              isFactualAssertion: true,
              factualSignals: signals,
              charOffset,
            });
          }
        } else if (includeUncited && signals.length > 0) {
          const key = `uncited::${currentSlug}::${cleanClaim.slice(0, 96).toLowerCase()}`;
          if (seenKeys.has(key)) continue;
          seenKeys.add(key);
          claimCounter += 1;
          claims.push({
            claimId: `clm-${claimCounter}`,
            sectionSlug: currentSlug,
            sectionTitle: currentHeading,
            claimText: cleanClaim,
            evidenceId: '',
            cited: false,
            isFactualAssertion: true,
            factualSignals: signals,
            charOffset,
          });
        }
      }
      localCursor += sentence.length + 1;
    }
  };

  let inFence = false;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const lineLen = rawLine.length + 1;

    if (/^```/.test(trimmed)) {
      inFence = !inFence;
      flushBuffer();
      runningOffset += lineLen;
      continue;
    }
    if (inFence) {
      runningOffset += lineLen;
      continue;
    }

    const headingMatch = trimmed.match(/^#{1,6}\s+(.+)$/);
    if (headingMatch) {
      flushBuffer();
      currentHeading = headingMatch[1].trim();
      currentSlug = slugifyHeading(currentHeading);
      runningOffset += lineLen;
      continue;
    }

    if (/^(?:\d{1,2}[.)]\s*)?(?:grounded\s+reference\s+ledger|reference\s+ledger|references|bibliography|works\s+cited|sources(?:\s*\(\d+\))?)\s*$/i.test(currentHeading)) {
      flushBuffer();
      runningOffset += lineLen;
      continue;
    }

    if (!trimmed || /^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flushBuffer();
      runningOffset += lineLen;
      continue;
    }

    if (/^\|[\s:|-]+\|$/.test(trimmed)) {
      flushBuffer();
      runningOffset += lineLen;
      continue;
    }

    if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      flushBuffer();
      const rowCells = trimmed
        .slice(1, -1)
        .split('|')
        .map((c) => c.trim())
        .filter(Boolean);
      const rowText = rowCells.join(' — ');
      const evIds = extractCitationIds(rowText);
      if (evIds.length > 0) {
        const cleanClaim = rowText.replace(/\s+/g, ' ').slice(0, 420);
        const signals = detectFactualSignals(cleanClaim);
        for (const evidenceId of evIds) {
          const key = `cited::${currentSlug}::${evidenceId}::${cleanClaim.slice(0, 96).toLowerCase()}`;
          if (seenKeys.has(key)) continue;
          seenKeys.add(key);
          claimCounter += 1;
          claims.push({
            claimId: `clm-${claimCounter}`,
            sectionSlug: currentSlug,
            sectionTitle: currentHeading,
            claimText: cleanClaim,
            evidenceId,
            cited: true,
            isFactualAssertion: true,
            factualSignals: signals,
            charOffset: runningOffset,
          });
        }
      }
      runningOffset += lineLen;
      continue;
    }

    const isListItem = /^[-*+]\s+/.test(trimmed) || /^\d+[.)]\s+/.test(trimmed);
    if (isListItem && buffer.length > 0) {
      flushBuffer();
    }
    if (buffer.length === 0) {
      bufferStartOffset = runningOffset;
    }
    const cleanedLine = trimmed
      .replace(/^>\s*/, '')
      .replace(/^[-*+]\s+/, '')
      .replace(/^\d+[.)]\s+/, '');
    buffer.push(cleanedLine);
    runningOffset += lineLen;
  }
  flushBuffer();

  return claims;
}
