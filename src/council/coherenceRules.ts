import type {
  ArgumentEdge,
  ArgumentEdgeRelation,
  ArgumentModality,
  ArgumentNode,
  ArgumentNodeKind,
  CoherenceIssue,
  CoherenceIssueSeverity,
} from './coherenceTypes';

export interface CoherenceChapterInput {
  chapterId: string;
  sessionId: string;
  title: string;
  orderIndex: number;
  markdown: string;
  contentHash?: string;
}

export interface ModalityScoreResult {
  modality: ArgumentModality;
  triggers: string[];
  tentativeHits: string[];
  moderateHits: string[];
  strongHits: string[];
}

export interface MarkdownSentenceSpan {
  text: string;
  sectionHeading: string;
  charOffset: number;
}

interface SampleSizeMention {
  chapterId: string;
  chapterTitle: string;
  chapterOrder: number;
  sessionId: string;
  sectionHeading: string;
  charOffset: number;
  count: number;
  cohortKey: string;
  cohortLabel: string;
  sentence: string;
  surroundingWindow: string;
  hasAttritionContext: boolean;
}

interface AbbreviationDefinition {
  acronym: string;
  expansion: string;
  normalizedExpansion: string;
  chapterId: string;
  chapterTitle: string;
  chapterOrder: number;
  sessionId: string;
  sectionHeading: string;
  charOffset: number;
  sentence: string;
}

// ── Deterministic Epistemic Hedge / Modality Lexicon ──────────────────────────

const TENTATIVE_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: 'may', regex: /\bmay\b/i },
  { label: 'might', regex: /\bmight\b/i },
  { label: 'could', regex: /\bcould\b/i },
  { label: 'suggests', regex: /\bsuggest(?:s|ed|ing)?\b/i },
  { label: 'associated with', regex: /\bassociated\s+with\b/i },
  { label: 'potentially', regex: /\bpotential(?:ly)?\b/i },
  { label: 'preliminary', regex: /\bpreliminar(?:y|ily)\b/i },
  { label: 'appears to', regex: /\bappear(?:s|ed)?\s+to\b/i },
  { label: 'tends to', regex: /\btend(?:s|ed)?\s+to\b/i },
  { label: 'possibly', regex: /\bpossibl(?:y|e)\b/i },
  { label: 'likely', regex: /\b(?:un)?likely\b/i },
  { label: 'correlated with', regex: /\bcorrelated\s+with\b/i },
  { label: 'consistent with', regex: /\bconsistent\s+with\b/i },
  { label: 'exploratory', regex: /\bexploratory\b/i },
  { label: 'tentatively', regex: /\btentative(?:ly)?\b/i },
  { label: 'plausibly', regex: /\bplausibl(?:y|e)\b/i },
  { label: 'marginally', regex: /\bmarginal(?:ly)?\b/i },
  { label: 'borderline', regex: /\bborderline\b/i },
  { label: 'non-significant', regex: /\bnon[- ]?significant\b/i },
  { label: 'limited evidence', regex: /\b(?:limited|modest|weak)\s+evidence\b/i },
  { label: 'warrants further', regex: /\bwarrants?\s+further\b/i },
];

const STRONG_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: 'proves', regex: /\bprov(?:e|es|ed|en|ing)\b/i },
  { label: 'demonstrates', regex: /\bdemonstrat(?:e|es|ed)\b/i },
  { label: 'establishes', regex: /\bestablish(?:es|ed)?\b/i },
  { label: 'causes', regex: /\bcaus(?:e|es|ed|al\s+effect)\b/i },
  { label: 'confirms', regex: /\bconfirm(?:s|ed)?\b/i },
  { label: 'eliminates', regex: /\beliminat(?:e|es|ed)\b/i },
  { label: 'guarantees', regex: /\bguarante(?:e|es|ed)\b/i },
  { label: 'definitively', regex: /\bdefinitive(?:ly)?\b/i },
  { label: 'conclusively', regex: /\bconclusive(?:ly)?\b/i },
  { label: 'unequivocally', regex: /\bunequivocal(?:ly)?\b/i },
  { label: 'undeniably', regex: /\bundeniabl(?:y|e)\b/i },
  { label: 'prevents', regex: /\bprevent(?:s|ed)?\b/i },
  { label: 'determines', regex: /\bdetermin(?:e|es|ed)\b/i },
  { label: 'reduces', regex: /\breduc(?:e|es)\b/i },
  { label: 'cures', regex: /\bcur(?:e|es|ed)\b/i },
  { label: 'always', regex: /\balways\b/i },
  { label: 'must', regex: /\bmust\b/i },
  { label: 'certainly', regex: /\bcertainly\b/i },
];

const MODERATE_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: 'indicates', regex: /\bindicat(?:e|es|ed|ing)\b/i },
  { label: 'shows', regex: /\bshow(?:s|ed|n)?\b/i },
  { label: 'supports', regex: /\bsupport(?:s|ed|ing)?\b/i },
  { label: 'finds', regex: /\b(?:find|finds|found)\b/i },
  { label: 'observes', regex: /\bobserv(?:e|es|ed)\b/i },
  { label: 'predicts', regex: /\bpredict(?:s|ed)?\b/i },
  { label: 'linked to', regex: /\blinked\s+to\b/i },
  { label: 'improves', regex: /\bimprov(?:e|es|ed)\b/i },
  { label: 'lowered', regex: /\blower(?:s|ed)?\b/i },
  { label: 'reduced', regex: /\breduced\b/i },
  { label: 'increased', regex: /\bincreas(?:e|es|ed)\b/i },
  { label: 'decreased', regex: /\bdecreas(?:e|es|ed)\b/i },
  { label: 'reveals', regex: /\breveal(?:s|ed)?\b/i },
  { label: 'reports', regex: /\breport(?:s|ed)?\b/i },
  { label: 'significantly', regex: /\bsignificant(?:ly)?\b/i },
];

/**
 * Deterministically score the epistemic modality of a scholarly sentence.
 * Key invariant: explicit hedging ("may reduce", "suggests it reduces",
 * "associated with") always overrides bare strong verbs so hedged claims score
 * `'tentative'`, while unhedged causal/definitive verbs score `'strong'`.
 */
export function scoreModality(sentence: string): ModalityScoreResult {
  const clean = sentence.trim();
  if (!clean) {
    return {
      modality: 'moderate',
      triggers: [],
      tentativeHits: [],
      moderateHits: [],
      strongHits: [],
    };
  }

  const tentativeHits: string[] = [];
  for (const item of TENTATIVE_PATTERNS) {
    if (item.regex.test(clean)) tentativeHits.push(item.label);
  }

  const strongHits: string[] = [];
  for (const item of STRONG_PATTERNS) {
    if (item.regex.test(clean)) strongHits.push(item.label);
  }

  const moderateHits: string[] = [];
  for (const item of MODERATE_PATTERNS) {
    if (item.regex.test(clean)) moderateHits.push(item.label);
  }

  if (tentativeHits.length > 0) {
    return {
      modality: 'tentative',
      triggers: tentativeHits.slice(0, 5),
      tentativeHits,
      moderateHits,
      strongHits,
    };
  }

  if (strongHits.length > 0) {
    return {
      modality: 'strong',
      triggers: strongHits.slice(0, 5),
      tentativeHits,
      moderateHits,
      strongHits,
    };
  }

  if (moderateHits.length > 0) {
    return {
      modality: 'moderate',
      triggers: moderateHits.slice(0, 5),
      tentativeHits,
      moderateHits,
      strongHits,
    };
  }

  return {
    modality: 'moderate',
    triggers: [],
    tentativeHits,
    moderateHits,
    strongHits,
  };
}

// ── Markdown Sentence & Section Parsing ───────────────────────────────────────

function stripInlineMarkdown(raw: string): string {
  let out = raw;
  if (out.includes('`')) {
    out = out.replace(/```[\s\S]*?```/g, ' ').replace(/`([^`]+)`/g, '$1');
  }
  if (out.includes('[')) {
    out = out
      .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  }
  if (out.includes('*') || out.includes('_') || out.includes('~')) {
    out = out.replace(/[*_~]+/g, '');
  }
  return out.replace(/\s+/g, ' ').trim();
}

export function extractMarkdownSentences(
  markdown: string,
  defaultHeading = 'Overview',
): MarkdownSentenceSpan[] {
  const spans: MarkdownSentenceSpan[] = [];
  const lines = markdown.split(/\r?\n/);
  let currentHeading = defaultHeading;
  let offset = 0;
  let inCodeFence = false;

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    const lineStart = offset;
    offset += rawLine.length + 1;

    const trimmed = rawLine.trim();
    if (trimmed.startsWith('```')) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence || !trimmed) continue;

    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (headingMatch) {
      currentHeading = stripInlineMarkdown(headingMatch[2]) || currentHeading;
      continue;
    }

    // Skip markdown table separator rows
    if (/^\|?[\s:-]+\|[\s|:-]*$/.test(trimmed)) continue;

    // Strip leading bullet/numbered markers
    const withoutListPrefix = trimmed.replace(/^(?:[-*+]|\d+[.)])\s+/, '');
    const cleanedLine = stripInlineMarkdown(withoutListPrefix);
    if (cleanedLine.length < 16) continue;

    // Split line into sentences while respecting abbreviations (e.g. et al., Fig., p., Dr., U.S.)
    const protectedText = cleanedLine
      .replace(/\b(et\s+al|Fig|Eq|Sec|Ch|Dr|Mr|Ms|Prof|vs|e\.g|i\.e|p|pp|No)\./gi, '$1<DOT>')
      .replace(/(\d)\.(\d)/g, '$1<DOT>$2');

    const rawParts = protectedText.split(/(?<=[.!?])\s+(?=[A-Z0-9"'(])/);
    let localSearchStart = 0;

    for (const part of rawParts) {
      const sentence = part.replace(/<DOT>/g, '.').trim();
      if (sentence.length < 14) continue;

      const probe = sentence.slice(0, Math.min(24, sentence.length));
      const idxInRaw = rawLine.indexOf(probe, localSearchStart);
      const charOffset = idxInRaw >= 0 ? lineStart + idxInRaw : lineStart;
      if (idxInRaw >= 0) {
        localSearchStart = idxInRaw + 1;
      }

      spans.push({
        text: sentence,
        sectionHeading: currentHeading,
        charOffset,
      });
    }
  }

  return spans;
}

// ── Deterministic Pass A: Sample-Size Drift Detector ──────────────────────────

const ATTRITION_EXPLANATION_REGEX =
  /\b(attrition|drop(?:ped)?\s*out|dropout|dropouts|exclud(?:ed|ing)|exclusion|exclusions|lost\s+to\s+follow[- ]?up|withdr[ae]w|withdrawn|withdrawal|missing\s+(?:data|values|observations|outcomes|records|responses)|incomplete\s+(?:data|responses|surveys|records)|after\s+(?:remov(?:ing|al)|exclud(?:ing|ed)|filter(?:ing|ed))|analytic(?:al)?\s+sample|retained|completers?|complete[- ]case|did\s+not\s+complete|failed\s+attention|listwise\s+deletion|sensitivity\s+analysis)\b/i;

const SUBGROUP_QUALIFIER_PATTERNS: ReadonlyArray<{ key: string; label: string; regex: RegExp }> = [
  { key: 'intervention', label: 'intervention arm', regex: /\b(intervention|treatment|experimental|active)\s+(?:group|arm|cohort|condition|participants|patients)\b/i },
  { key: 'control', label: 'control arm', regex: /\b(control|placebo|waitlist|usual[- ]care|comparison)\s+(?:group|arm|cohort|condition|participants|patients)\b/i },
  { key: 'pilot', label: 'pilot sample', regex: /\bpilot\b/i },
  { key: 'female', label: 'female subgroup', regex: /\b(female|women)\b/i },
  { key: 'male', label: 'male subgroup', regex: /\b(male|men)\b/i },
  { key: 'subgroup', label: 'subgroup', regex: /\b(subgroup|subset|stratum|quartile|tertile|cluster)\b/i },
];

const HUMAN_COHORT_NOUNS = new Set([
  'participants',
  'participant',
  'patients',
  'patient',
  'subjects',
  'subject',
  'students',
  'student',
  'adults',
  'adult',
  'respondents',
  'respondent',
  'individuals',
  'individual',
  'volunteers',
  'volunteer',
  'teachers',
  'teacher',
  'employees',
  'employee',
  'caregivers',
  'caregiver',
  'children',
  'adolescents',
  'cases',
  'people',
  'clinicians',
  'nurses',
  'physicians',
]);

const UNIT_COHORT_MAP: Record<string, string> = {
  trials: 'studies',
  trial: 'studies',
  studies: 'studies',
  study: 'studies',
  articles: 'studies',
  article: 'studies',
  papers: 'studies',
  paper: 'studies',
  records: 'studies',
  clinics: 'sites',
  clinic: 'sites',
  hospitals: 'sites',
  hospital: 'sites',
  schools: 'sites',
  school: 'sites',
  sites: 'sites',
  centers: 'sites',
  centres: 'sites',
};

function classifyCohortKey(
  sentence: string,
  explicitNoun: string | null,
): { cohortKey: string; cohortLabel: string } {
  for (const sub of SUBGROUP_QUALIFIER_PATTERNS) {
    if (sub.regex.test(sentence)) {
      return { cohortKey: `sub:${sub.key}`, cohortLabel: sub.label };
    }
  }

  const lowerNoun = explicitNoun?.toLowerCase() ?? '';
  if (lowerNoun && UNIT_COHORT_MAP[lowerNoun]) {
    const unit = UNIT_COHORT_MAP[lowerNoun];
    return { cohortKey: `total:${unit}`, cohortLabel: unit };
  }
  if (lowerNoun && HUMAN_COHORT_NOUNS.has(lowerNoun)) {
    return { cohortKey: 'total:cohort', cohortLabel: 'study cohort' };
  }

  // Infer from sentence context for bare `n = 142`
  if (/\b(trials?|studies|articles?|papers?|records?)\b/i.test(sentence)) {
    return { cohortKey: 'total:studies', cohortLabel: 'included studies' };
  }
  if (/\b(clinics?|hospitals?|schools?|sites?|cent(?:er|re)s?)\b/i.test(sentence)) {
    return { cohortKey: 'total:sites', cohortLabel: 'study sites' };
  }
  return { cohortKey: 'total:cohort', cohortLabel: 'study cohort' };
}

function parseIntegerCount(raw: string): number {
  const num = Number.parseInt(raw.replace(/,/g, ''), 10);
  return Number.isFinite(num) ? num : -1;
}

function extractLocalClause(sentence: string, matchStart: number, matchEnd: number): string {
  // Find nearest clause boundary (semicolon, "and", "whereas", "while", or comma) around the match
  const before = sentence.slice(Math.max(0, matchStart - 72), matchStart);
  const after = sentence.slice(matchEnd, Math.min(sentence.length, matchEnd + 56));

  const leftCutMatch = before.match(/.*[;,]|\b(?:and|whereas|while|but)\b(?!.*\b(?:and|whereas|while|but)\b)/i);
  const leftPart = leftCutMatch
    ? before.slice((leftCutMatch.index ?? 0) + leftCutMatch[0].length)
    : before;

  const rightCutIdx = after.search(/[;,]|\b(?:and|whereas|while|but)\b/i);
  const rightPart = rightCutIdx >= 0 ? after.slice(0, rightCutIdx) : after;

  return `${leftPart}${sentence.slice(matchStart, matchEnd)}${rightPart}`.trim();
}

function extractSampleSizeMentions(chapter: CoherenceChapterInput): SampleSizeMention[] {
  const mentions: SampleSizeMention[] = [];
  const sentences = extractMarkdownSentences(chapter.markdown, chapter.title);
  const fullText = chapter.markdown;

  for (const span of sentences) {
    const windowStart = Math.max(0, span.charOffset - 260);
    const windowEnd = Math.min(fullText.length, span.charOffset + span.text.length + 260);
    const surroundingWindow = fullText.slice(windowStart, windowEnd);
    const hasAttritionContext =
      ATTRITION_EXPLANATION_REGEX.test(span.text) ||
      ATTRITION_EXPLANATION_REGEX.test(surroundingWindow);

    const seenInSentence = new Set<string>();

    // Pattern 1: Explicit n = 142 or N = 140
    const nEqualsRegex = /\b[nN]\s*=\s*(\d{1,3}(?:,\d{3})*|\d{2,6})\b/g;
    let m: RegExpExecArray | null;
    while ((m = nEqualsRegex.exec(span.text)) !== null) {
      const count = parseIntegerCount(m[1]);
      if (count < 2 || count > 10_000_000) continue;

      const localClause = extractLocalClause(span.text, m.index, m.index + m[0].length);

      // Ignore explicit exclusion counts like "(n = 4 excluded)" or "4 dropped out (n = 4)"
      if (
        /\b(?:exclud(?:ed|ing)|dropped\s*out|withdr[ae]w|lost\s+to\s+follow[- ]?up|missing)\b/i.test(
          localClause,
        ) &&
        count < 50
      ) {
        continue;
      }

      const nounAfter = localClause.match(
        /\b[nN]\s*=\s*\d[\d,]*\s+(?:[a-z-]+\s+){0,2}(participants?|patients?|subjects?|students?|adults?|respondents?|individuals?|volunteers?|clinics?|hospitals?|schools?|trials?|studies|articles?|papers?)\b/i,
      )?.[1] ?? null;

      const { cohortKey, cohortLabel } = classifyCohortKey(localClause, nounAfter);
      const dedupeKey = `${cohortKey}:${count}`;
      if (seenInSentence.has(dedupeKey)) continue;
      seenInSentence.add(dedupeKey);

      mentions.push({
        chapterId: chapter.chapterId,
        chapterTitle: chapter.title,
        chapterOrder: chapter.orderIndex,
        sessionId: chapter.sessionId,
        sectionHeading: span.sectionHeading,
        charOffset: span.charOffset,
        count,
        cohortKey,
        cohortLabel,
        sentence: span.text,
        surroundingWindow,
        hasAttritionContext,
      });
    }

    // Pattern 2: "142 participants", "138 adult patients", "85 enrolled students"
    const countNounRegex =
      /\b(\d{1,3}(?:,\d{3})*|\d{2,6})\s+(?:total\s+|enrolled\s+|recruited\s+|eligible\s+|analyzed\s+|final\s+|adult\s+|pediatric\s+|clinical\s+|outpatient\s+|healthy\s+)?(participants|patients|subjects|students|adults|respondents|individuals|volunteers|clinics|hospitals|schools|teachers|employees|caregivers|children|adolescents|trials|studies|articles|papers)\b/gi;
    while ((m = countNounRegex.exec(span.text)) !== null) {
      const count = parseIntegerCount(m[1]);
      if (count < 5 || count > 10_000_000) continue;
      // Avoid mistaking calendar years if preceded by "in 2023 studies"
      if (count >= 1900 && count <= 2035 && /\bin\s+\d{4}\b/i.test(span.text.slice(Math.max(0, m.index - 8), m.index + 6))) {
        continue;
      }
      const localClause = extractLocalClause(span.text, m.index, m.index + m[0].length);

      // Skip explicit exclusion count mentions like "4 participants were excluded" or "6 patients withdrew"
      if (
        /\b\d[\d,]*\s+(?:[a-z-]+\s+){0,2}(?:participants|patients|subjects|students|adults|respondents|individuals|trials|studies)\s+(?:were\s+|had\s+)?(?:excluded|dropped\s*out|withdrew|lost\s+to\s+follow[- ]?up|removed|missing)/i.test(
          localClause,
        )
      ) {
        continue;
      }

      const { cohortKey, cohortLabel } = classifyCohortKey(localClause, m[2]);
      const dedupeKey = `${cohortKey}:${count}`;
      if (seenInSentence.has(dedupeKey)) continue;
      seenInSentence.add(dedupeKey);

      mentions.push({
        chapterId: chapter.chapterId,
        chapterTitle: chapter.title,
        chapterOrder: chapter.orderIndex,
        sessionId: chapter.sessionId,
        sectionHeading: span.sectionHeading,
        charOffset: span.charOffset,
        count,
        cohortKey,
        cohortLabel,
        sentence: span.text,
        surroundingWindow,
        hasAttritionContext,
      });
    }
  }

  return mentions;
}

function stableIssueHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

/**
 * Deterministic O(N) sample-size drift detector across chapters.
 * Flags discrepancies for the same cohort key across chapters (e.g., Ch. 2 `n = 142`
 * vs Ch. 4 `n = 138`) while avoiding false positives whenever the lower-count chapter
 * explicitly explains attrition, exclusions, dropouts, or missing data.
 */
export function detectSampleSizeDrift(chapters: CoherenceChapterInput[]): CoherenceIssue[] {
  if (chapters.length < 2) return [];

  const mentionsByCohort = new Map<string, SampleSizeMention[]>();
  const chapterAttritionFlag = new Map<string, boolean>();

  for (const ch of chapters) {
    chapterAttritionFlag.set(ch.chapterId, ATTRITION_EXPLANATION_REGEX.test(ch.markdown));
    const chapterMentions = extractSampleSizeMentions(ch);
    for (const mention of chapterMentions) {
      const bucket = mentionsByCohort.get(mention.cohortKey) ?? [];
      bucket.push(mention);
      mentionsByCohort.set(mention.cohortKey, bucket);
    }
  }

  const issues: CoherenceIssue[] = [];
  const emittedPairs = new Set<string>();

  for (const [cohortKey, bucket] of mentionsByCohort.entries()) {
    // Pick the primary (most prominent / earliest non-attrition or largest) mention per chapter
    const byChapter = new Map<string, SampleSizeMention>();
    for (const m of bucket) {
      const existing = byChapter.get(m.chapterId);
      if (!existing) {
        byChapter.set(m.chapterId, m);
      } else if (m.count > existing.count && !m.hasAttritionContext) {
        byChapter.set(m.chapterId, m);
      }
    }

    const chapterList = Array.from(byChapter.values()).sort(
      (a, b) => a.chapterOrder - b.chapterOrder,
    );
    if (chapterList.length < 2) continue;

    const baseline = chapterList[0];
    for (let i = 1; i < chapterList.length; i += 1) {
      const candidate = chapterList[i];
      if (baseline.count === candidate.count) continue;

      const pairKey = `${cohortKey}:${baseline.chapterId}:${candidate.chapterId}`;
      if (emittedPairs.has(pairKey)) continue;

      const higher = baseline.count > candidate.count ? baseline : candidate;
      const lower = baseline.count > candidate.count ? candidate : baseline;
      const diff = higher.count - lower.count;
      const relDiff = diff / Math.max(1, higher.count);

      // If lower count has explicit attrition/exclusion context nearby OR mentions the exact excluded count, skip!
      const mentionsExactExcludedDiff = new RegExp(
        `\\b${diff}\\b[^.]{0,45}\\b(?:exclud(?:ed|ing)|dropped|withdr[ae]w|lost|missing|removed|attrition)\\b|\\b(?:exclud(?:ed|ing)|dropped|withdr[ae]w|lost|missing|removed|attrition)\\b[^.]{0,45}\\b${diff}\\b`,
        'i',
      );
      if (
        lower.hasAttritionContext ||
        mentionsExactExcludedDiff.test(lower.surroundingWindow) ||
        mentionsExactExcludedDiff.test(higher.surroundingWindow) ||
        (relDiff <= 0.25 && chapterAttritionFlag.get(lower.chapterId) === true)
      ) {
        continue;
      }

      emittedPairs.add(pairKey);
      const severity: CoherenceIssueSeverity =
        relDiff >= 0.05 || diff >= 10 ? 'high' : 'medium';

      issues.push({
        id: `issue-sample-${stableIssueHash(`${pairKey}:${baseline.count}:${candidate.count}`)}`,
        severity,
        kind: 'sample_size_drift',
        summary: `Sample size for ${baseline.cohortLabel} shifts from n = ${baseline.count} in "${baseline.chapterTitle}" to n = ${candidate.count} in "${candidate.chapterTitle}" without an attrition or exclusion note.`,
        sourceChapterId: baseline.chapterId,
        sourceChapterTitle: baseline.chapterTitle,
        sourceSessionId: baseline.sessionId,
        targetChapterId: candidate.chapterId,
        targetChapterTitle: candidate.chapterTitle,
        targetSessionId: candidate.sessionId,
        sourceSectionHeading: baseline.sectionHeading,
        sourceCharOffset: baseline.charOffset,
        targetSectionHeading: candidate.sectionHeading,
        targetCharOffset: candidate.charOffset,
        evidenceA: baseline.sentence,
        evidenceB: candidate.sentence,
        status: 'open',
      });
    }
  }

  return issues;
}

// ── Deterministic Pass B: Cross-Chapter Term & Abbreviation Drift ─────────────

const IGNORED_ACRONYMS = new Set([
  'US',
  'UK',
  'EU',
  'UN',
  'CI',
  'SD',
  'SE',
  'OR',
  'HR',
  'RR',
  'IQ',
  'PH',
  'ID',
  'NO',
  'VS',
  'ED',
  'AL',
  'ET',
  'AM',
  'PM',
  'AD',
  'BC',
  'IT',
  'IN',
  'ON',
  'OF',
  'TO',
  'AS',
  'AT',
  'BY',
  'AN',
  'IF',
  'IS',
  'RQ',
]);

function normalizeTermExpansion(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[-–—]/g, ' ')
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractAbbreviationDefinitions(
  chapter: CoherenceChapterInput,
  sentencesOverride?: ReadonlyArray<MarkdownSentenceSpan>,
): AbbreviationDefinition[] {
  const defs: AbbreviationDefinition[] = [];
  const sentences = sentencesOverride ?? extractMarkdownSentences(chapter.markdown, chapter.title);

  // Match "Full Multi-Word Term (ACRONYM)"
  const pattern =
    /\b([A-Za-z][A-Za-z0-9-]*(?:\s+(?:of|and|for|in|the|to|on|with|[A-Za-z][A-Za-z0-9-]*)){1,6})\s*\(([A-Z]{2,6})\)/g;

  for (const span of sentences) {
    if (!span.text.includes('(')) continue;
    pattern.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = pattern.exec(span.text)) !== null) {
      const acronym = m[2];
      if (IGNORED_ACRONYMS.has(acronym)) continue;

      const rawWords = m[1].trim().split(/\s+/);
      // Trim leading non-matching filler words so we align cleanly with the acronym's first letter
      const firstLetter = acronym[0].toLowerCase();
      let startIdx = -1;
      for (let i = rawWords.length - 1; i >= 0; i -= 1) {
        const w = rawWords[i].replace(/^[^A-Za-z]+/, '');
        if (w.toLowerCase().startsWith(firstLetter)) {
          // Prefer a span whose word count is close to acronym length
          const wordSpan = rawWords.length - i;
          if (wordSpan >= acronym.length - 1 && wordSpan <= acronym.length + 3) {
            startIdx = i;
            break;
          }
          if (startIdx === -1) startIdx = i;
        }
      }
      if (startIdx === -1) continue;

      const expansion = rawWords.slice(startIdx).join(' ').trim();
      const normalizedExpansion = normalizeTermExpansion(expansion);
      if (normalizedExpansion.split(' ').length < 2) continue;

      defs.push({
        acronym,
        expansion,
        normalizedExpansion,
        chapterId: chapter.chapterId,
        chapterTitle: chapter.title,
        chapterOrder: chapter.orderIndex,
        sessionId: chapter.sessionId,
        sectionHeading: span.sectionHeading,
        charOffset: span.charOffset,
        sentence: span.text,
      });
    }
  }

  return defs;
}

const COMMON_HYPHEN_STOPWORDS = new Set([
  'non-significant',
  'well-known',
  'long-term',
  'short-term',
  'real-time',
  'high-level',
  'low-level',
  'up-to-date',
  'in-depth',
  'day-to-day',
  'face-to-face',
  'one-way',
  'two-way',
  'first-order',
  'second-order',
  'pre-existing',
  'cross-sectional',
  'peer-reviewed',
  'evidence-based',
  'large-scale',
  'small-scale',
  'high-quality',
  'low-quality',
]);

/**
 * Deterministic O(N) cross-chapter term consistency checker:
 *  1. Conflicting abbreviation expansions across chapters (e.g. CBT = "Cognitive Behavioral Therapy" vs "Computer-Based Testing").
 *  2. Hyphenation / compound spelling drift across chapters (e.g. `self-efficacy` vs `self efficacy` or `well-being` vs `wellbeing`).
 */
export function detectTermDriftAcrossChapters(
  chapters: CoherenceChapterInput[],
): CoherenceIssue[] {
  if (chapters.length < 2) return [];

  const issues: CoherenceIssue[] = [];

  const chapterSentences = chapters.map((chapter) => ({
    chapter,
    sentences: extractMarkdownSentences(chapter.markdown, chapter.title),
  }));

  // 1. Conflicting abbreviation definitions across chapters
  const defsByAcronym = new Map<string, AbbreviationDefinition[]>();
  for (const { chapter, sentences } of chapterSentences) {
    for (const def of extractAbbreviationDefinitions(chapter, sentences)) {
      const list = defsByAcronym.get(def.acronym) ?? [];
      list.push(def);
      defsByAcronym.set(def.acronym, list);
    }
  }

  for (const [acronym, list] of defsByAcronym.entries()) {
    const sorted = [...list].sort((a, b) => a.chapterOrder - b.chapterOrder);
    const first = sorted[0];
    const conflicting = sorted.find(
      (item) =>
        item.chapterId !== first.chapterId &&
        item.normalizedExpansion !== first.normalizedExpansion,
    );
    if (!conflicting) continue;

    issues.push({
      id: `issue-term-abbr-${stableIssueHash(`${acronym}:${first.chapterId}:${conflicting.chapterId}`)}`,
      severity: 'high',
      kind: 'term_drift',
      summary: `Abbreviation "${acronym}" is defined as "${first.expansion}" in "${first.chapterTitle}" but as "${conflicting.expansion}" in "${conflicting.chapterTitle}".`,
      sourceChapterId: first.chapterId,
      sourceChapterTitle: first.chapterTitle,
      sourceSessionId: first.sessionId,
      targetChapterId: conflicting.chapterId,
      targetChapterTitle: conflicting.chapterTitle,
      targetSessionId: conflicting.sessionId,
      sourceSectionHeading: first.sectionHeading,
      sourceCharOffset: first.charOffset,
      targetSectionHeading: conflicting.sectionHeading,
      targetCharOffset: conflicting.charOffset,
      evidenceA: first.sentence,
      evidenceB: conflicting.sentence,
      status: 'open',
    });
  }

  // 2. Hyphenation / compound spelling drift across chapters
  // Collect all hyphenated technical bigrams `wordA-wordB` across all chapters,
  // then perform a single O(S) word & adjacent-bigram scan across all sentences to locate
  // the earliest hyphenated / open (`wordA wordB`) / closed (`wordAwordB`) occurrence per chapter.
  interface CompoundOccurrence {
    chapter: CoherenceChapterInput;
    form: string;
    variant: 'hyphenated' | 'open' | 'closed';
    variantPriority: number; // 3 = hyphenated, 2 = open, 1 = closed
    sentenceIdx: number;
    sentence: string;
    sectionHeading: string;
    charOffset: number;
  }

  const candidateCompounds = new Map<string, { left: string; right: string }>();
  const hyphenRegex = /\b([a-z]{3,14})-([a-z]{3,14})\b/gi;

  for (const { sentences } of chapterSentences) {
    for (const span of sentences) {
      if (!span.text.includes('-')) continue;
      hyphenRegex.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = hyphenRegex.exec(span.text)) !== null) {
        const left = m[1].toLowerCase();
        const right = m[2].toLowerCase();
        const key = `${left}-${right}`;
        if (COMMON_HYPHEN_STOPWORDS.has(key)) continue;
        // Skip numeric-like or purely grammatical prefixes
        if (/^(?:pre|post|non|sub|anti|semi|multi|inter|intra|over|under|re|un|co)$/.test(left)) {
          continue;
        }
        candidateCompounds.set(key, { left, right });
      }
    }
  }

  if (candidateCompounds.size === 0) return issues;

  const leftWordsSet = new Set<string>();
  const openKeyToCompound = new Map<string, string>();
  const closedKeyToCompounds = new Map<string, string[]>();
  let minClosedLen = 28;
  let maxClosedLen = 6;
  for (const [key, { left, right }] of candidateCompounds.entries()) {
    leftWordsSet.add(left);
    openKeyToCompound.set(`${left} ${right}`, key);
    const closedKey = `${left}${right}`;
    if (closedKey.length < minClosedLen) minClosedLen = closedKey.length;
    if (closedKey.length > maxClosedLen) maxClosedLen = closedKey.length;
    const existingClosed = closedKeyToCompounds.get(closedKey);
    if (existingClosed) existingClosed.push(key);
    else closedKeyToCompounds.set(closedKey, [key]);
  }

  const perCompoundChapterFirst = new Map<string, Map<string, CompoundOccurrence>>();
  const recordOccurrence = (
    compoundKey: string,
    chapter: CoherenceChapterInput,
    span: MarkdownSentenceSpan,
    sentenceIdx: number,
    variant: 'hyphenated' | 'open' | 'closed',
    variantPriority: number,
    form: string,
  ) => {
    let byChapter = perCompoundChapterFirst.get(compoundKey);
    if (!byChapter) {
      byChapter = new Map<string, CompoundOccurrence>();
      perCompoundChapterFirst.set(compoundKey, byChapter);
    }
    const existing = byChapter.get(chapter.chapterId);
    if (existing) {
      // Earliest sentence in chapter wins; within the same sentence, priority is hyphenated > open > closed,
      // and leftmost match wins on equal priority.
      if (existing.sentenceIdx < sentenceIdx) return;
      if (existing.sentenceIdx === sentenceIdx && existing.variantPriority >= variantPriority) return;
    }
    byChapter.set(chapter.chapterId, {
      chapter,
      form: form.trim(),
      variant,
      variantPriority,
      sentenceIdx,
      sentence: span.text,
      sectionHeading: span.sectionHeading,
      charOffset: span.charOffset,
    });
  };

  const isAllWhitespaceRange = (text: string, start: number, end: number): boolean => {
    for (let i = start; i < end; i += 1) {
      const ch = text.charCodeAt(i);
      if (ch !== 32 && ch !== 9 && ch !== 10 && ch !== 13 && ch !== 160 && !/\s/.test(text[i])) {
        return false;
      }
    }
    return true;
  };

  const wordTokenRe = /[A-Za-z0-9_]+/g;

  for (let cIdx = 0; cIdx < chapterSentences.length; cIdx += 1) {
    const { chapter, sentences } = chapterSentences[cIdx];
    for (let sIdx = 0; sIdx < sentences.length; sIdx += 1) {
      const span = sentences[sIdx];
      const text = span.text;
      wordTokenRe.lastIndex = 0;

      let prevLower = '';
      let prevIsLeftWord: boolean = false;
      let prevStart = -1;
      let prevEnd = -1;
      let m: RegExpExecArray | null;

      while ((m = wordTokenRe.exec(text)) !== null) {
        const raw = m[0];
        const len = raw.length;
        const start = m.index;
        const end = start + len;
        const needsLower: boolean =
          prevIsLeftWord || (len >= 3 && len <= 14) || (len >= minClosedLen && len <= maxClosedLen);
        const lower: string = needsLower ? raw.toLowerCase() : '';

        if (len >= minClosedLen && len <= maxClosedLen) {
          const closedKeys = closedKeyToCompounds.get(lower);
          if (closedKeys) {
            for (let k = 0; k < closedKeys.length; k += 1) {
              recordOccurrence(closedKeys[k], chapter, span, sIdx, 'closed', 1, raw);
            }
          }
        }

        if (prevIsLeftWord && len >= 3 && len <= 14) {
          const gapLen = start - prevEnd;
          if (gapLen === 1 && text.charCodeAt(prevEnd) === 45) {
            const hKey = `${prevLower}-${lower}`;
            if (candidateCompounds.has(hKey)) {
              recordOccurrence(
                hKey,
                chapter,
                span,
                sIdx,
                'hyphenated',
                3,
                text.slice(prevStart, end),
              );
            }
          } else if (gapLen >= 1 && isAllWhitespaceRange(text, prevEnd, start)) {
            const oCompoundKey = openKeyToCompound.get(`${prevLower} ${lower}`);
            if (oCompoundKey) {
              recordOccurrence(
                oCompoundKey,
                chapter,
                span,
                sIdx,
                'open',
                2,
                text.slice(prevStart, end),
              );
            }
          }
        }

        prevLower = lower;
        prevIsLeftWord = len >= 3 && len <= 14 && leftWordsSet.has(lower);
        prevStart = start;
        prevEnd = end;
      }
    }
  }

  let compoundIssuesAdded = 0;
  for (const key of candidateCompounds.keys()) {
    if (compoundIssuesAdded >= 6) break;
    const perChapterFirst = perCompoundChapterFirst.get(key);
    if (!perChapterFirst || perChapterFirst.size < 2) continue;

    const occurrences = Array.from(perChapterFirst.values()).sort(
      (a, b) => a.chapter.orderIndex - b.chapter.orderIndex,
    );
    if (occurrences.length < 2) continue;

    const first = occurrences[0];
    const drifted = occurrences.find((occ) => occ.variant !== first.variant);
    if (!drifted) continue;

    compoundIssuesAdded += 1;
    issues.push({
      id: `issue-term-form-${stableIssueHash(`${key}:${first.chapter.chapterId}:${drifted.chapter.chapterId}`)}`,
      severity: 'medium',
      kind: 'term_drift',
      summary: `Term spelling drifts from "${first.form}" in "${first.chapter.title}" to "${drifted.form}" in "${drifted.chapter.title}".`,
      sourceChapterId: first.chapter.chapterId,
      sourceChapterTitle: first.chapter.title,
      sourceSessionId: first.chapter.sessionId,
      targetChapterId: drifted.chapter.chapterId,
      targetChapterTitle: drifted.chapter.title,
      targetSessionId: drifted.chapter.sessionId,
      sourceSectionHeading: first.sectionHeading,
      sourceCharOffset: first.charOffset,
      targetSectionHeading: drifted.sectionHeading,
      targetCharOffset: drifted.charOffset,
      evidenceA: first.sentence,
      evidenceB: drifted.sentence,
      status: 'open',
    });
  }

  return issues;
}

// ── Deterministic Chapter Node Extractor (Offline Fallback & Grounding) ──────

function inferSectionDefaultKind(heading: string, chapterTitle: string): ArgumentNodeKind | null {
  const h = `${heading} ${chapterTitle}`.toLowerCase();
  if (/\b(conclusion|conclusions|discussion|implications|synthesis|summary|takeaways|recommendations)\b/.test(h)) {
    return 'conclusion';
  }
  if (/\b(result|results|finding|findings|empirical|outcomes|analysis results)\b/.test(h)) {
    return 'result';
  }
  if (/\b(method|methods|methodology|design|participants|sample|procedure|protocol|measures|materials|data collection|statistical analysis)\b/.test(h)) {
    return 'method';
  }
  if (/\b(aim|aims|objective|objectives|research question|questions|hypothesis|hypotheses|purpose|introduction|background|overview)\b/.test(h)) {
    return 'aim';
  }
  return null;
}

const AIM_CUE_REGEX =
  /\b(aim(?:s|ed)?\s+(?:to|is|was|of)|research\s+question|rq\s*\d+|objective(?:s)?\s+(?:is|are|was|to)|we\s+(?:investigate|examine|evaluate|assess|test|explore|hypothesize|ask)|this\s+(?:study|chapter|paper|thesis)\s+(?:aims|examines|investigates|evaluates|tests|explores|addresses)|hypothesis\s*\d*|h\d+\s*:|specifically,?\s+we\s+(?:test|examine|evaluate))\b/i;

const METHOD_CUE_REGEX =
  /\b(we\s+(?:recruited|enrolled|sampled|administered|conducted|randomized|assigned|collected|measured|estimated|modeled|fitted|analyzed|used|employed|applied)|randomized\s+controlled|cohort\s+study|longitudinal\s+design|cross[- ]sectional|regression\s+model|mixed[- ]effects|anova|meta[- ]analysis|structured\s+interview|survey\s+instrument|participants\s+completed|measured\s+(?:via|using|with)|data\s+were\s+(?:collected|analyzed)|n\s*=\s*\d+)\b/i;

const RESULT_CUE_REGEX =
  /\b(results?\s+(?:show|showed|indicate|indicated|suggest|suggested|reveal|revealed|demonstrate)|findings?\s+(?:show|indicate|suggest|reveal)|we\s+(?:found|observed|detected)|was\s+associated\s+with|were\s+associated\s+with|significantly\s+(?:lower|higher|reduced|increased|improved|correlated)|effect\s+size|cohen'?s\s+d|odds\s+ratio|hazard\s+ratio|p\s*[<=>]\s*0?\.\d+|95%\s*ci|β\s*=|r\s*=\s*-?0?\.\d+|may\s+(?:reduce|improve|lower|increase|alleviate|mitigate))\b/i;

const CONCLUSION_CUE_REGEX =
  /\b(in\s+conclusion|therefore|thus,?\s+our|consequently|overall,?\s+(?:this|these|our)|we\s+conclude|these\s+findings\s+(?:prove|demonstrate|establish|confirm|show\s+that|indicate\s+that)|taken\s+together|ultimately|definitively\s+(?:reduces|proves|establishes|demonstrates)|proves\s+that|establishes\s+that|clinicians\s+should|policymakers\s+should|should\s+be\s+adopted|recommends?\s+that)\b/i;

function classifySentenceKind(
  sentence: string,
  sectionKind: ArgumentNodeKind | null,
): ArgumentNodeKind | null {
  // Strong inline cues first
  if (CONCLUSION_CUE_REGEX.test(sentence)) return 'conclusion';
  if (AIM_CUE_REGEX.test(sentence)) return 'aim';
  if (RESULT_CUE_REGEX.test(sentence)) {
    // Inside Conclusion/Discussion section, definitive concluding claims stay 'conclusion'
    if (sectionKind === 'conclusion' && scoreModality(sentence).modality === 'strong') {
      return 'conclusion';
    }
    return 'result';
  }
  if (METHOD_CUE_REGEX.test(sentence)) return 'method';

  // Fall back to heading context for substantive statements
  if (sectionKind && sentence.length >= 36) {
    return sectionKind;
  }
  return null;
}

export function extractChapterNodesDeterministic(
  chapter: CoherenceChapterInput,
  maxNodesPerChapter = 12,
): ArgumentNode[] {
  const sentences = extractMarkdownSentences(chapter.markdown, chapter.title);
  const buckets: Record<ArgumentNodeKind, ArgumentNode[]> = {
    aim: [],
    method: [],
    result: [],
    conclusion: [],
  };

  const seenNormalized = new Set<string>();

  for (const span of sentences) {
    if (span.text.length < 24) continue;
    const norm = span.text.toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
    if (norm.length < 18 || seenNormalized.has(norm)) continue;

    const sectionKind = inferSectionDefaultKind(span.sectionHeading, chapter.title);
    const kind = classifySentenceKind(span.text, sectionKind);
    if (!kind) continue;

    // Limit per-kind slots inside a single chapter to keep the graph readable
    if (buckets[kind].length >= 4) continue;

    seenNormalized.add(norm);
    const mod = scoreModality(span.text);
    const idx = buckets[kind].length + 1;
    buckets[kind].push({
      id: `node-ch${chapter.orderIndex + 1}-${kind}-${idx}-${stableIssueHash(
        `${chapter.chapterId}:${kind}:${norm.slice(0, 64)}`,
      )}`,
      chapterId: chapter.chapterId,
      chapterTitle: chapter.title,
      chapterOrder: chapter.orderIndex,
      sessionId: chapter.sessionId,
      kind,
      text: span.text.slice(0, 600),
      modality: mod.modality,
      modalityTriggers: mod.triggers,
      sectionHeading: span.sectionHeading,
      charOffset: span.charOffset,
    });
  }

  // Round-robin merge so every kind represented in the chapter is preserved up to maxNodesPerChapter
  const orderedKinds: ArgumentNodeKind[] = ['aim', 'method', 'result', 'conclusion'];
  const selected: ArgumentNode[] = [];
  let cursor = 0;
  while (selected.length < maxNodesPerChapter) {
    let addedAny = false;
    for (const k of orderedKinds) {
      if (cursor < buckets[k].length && selected.length < maxNodesPerChapter) {
        selected.push(buckets[k][cursor]);
        addedAny = true;
      }
    }
    if (!addedAny) break;
    cursor += 1;
  }

  return selected;
}

// ── Cross-Chapter Argument Graph Linking & Structural Coherence Checks ────────

const LINK_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'that',
  'this',
  'from',
  'were',
  'was',
  'are',
  'have',
  'has',
  'had',
  'been',
  'into',
  'over',
  'under',
  'after',
  'before',
  'between',
  'through',
  'across',
  'within',
  'about',
  'their',
  'these',
  'those',
  'which',
  'while',
  'where',
  'when',
  'what',
  'study',
  'chapter',
  'paper',
  'results',
  'findings',
  'conclusion',
  'conclusions',
  'method',
  'methods',
  'analysis',
  'data',
  'participants',
  'patients',
  'sample',
  'effect',
  'effects',
  'impact',
  'using',
  'based',
  'show',
  'shows',
  'showed',
  'suggest',
  'suggests',
  'indicate',
  'indicates',
  'found',
  'observed',
  'prove',
  'proves',
  'demonstrate',
  'demonstrates',
  'establish',
  'establishes',
  'may',
  'might',
  'could',
  'should',
  'would',
  'will',
  'also',
  'more',
  'most',
  'less',
  'very',
  'such',
  'than',
  'then',
  'only',
  'both',
  'each',
  'other',
  'however',
  'therefore',
  'thus',
  'overall',
  'significantly',
  'associated',
  'measured',
  'evaluate',
  'examine',
  'investigate',
  'assess',
  'determine',
  'test',
  'aim',
  'aims',
  'objective',
  'question',
]);

function stemSimple(token: string): string {
  if (token.length <= 4) return token;
  if (token.endsWith('ies') && token.length > 5) return `${token.slice(0, -3)}y`;
  if (token.endsWith('ing') && token.length > 6) return token.slice(0, -3);
  if (token.endsWith('ed') && token.length > 5) return token.slice(0, -2);
  if (token.endsWith('es') && token.length > 5) return token.slice(0, -2);
  if (token.endsWith('s') && !token.endsWith('ss') && token.length > 4) return token.slice(0, -1);
  return token;
}

function tokenizeContentWords(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/[\s-]+/)
    .map((w) => stemSimple(w.trim()))
    .filter((w) => w.length >= 3 && !LINK_STOPWORDS.has(w) && !/^\d+$/.test(w));
  return new Set(words);
}

function computeLexicalOverlap(
  aTokens: Set<string>,
  bTokens: Set<string>,
  idfMap: Map<string, number>,
): { score: number; sharedCount: number; sharedTerms: string[] } {
  if (aTokens.size === 0 || bTokens.size === 0) {
    return { score: 0, sharedCount: 0, sharedTerms: [] };
  }
  let sharedWeight = 0;
  let unionWeight = 0;
  const sharedTerms: string[] = [];

  for (const t of aTokens) {
    const w = idfMap.get(t) ?? 1;
    unionWeight += w;
    if (bTokens.has(t)) {
      sharedWeight += w;
      sharedTerms.push(t);
    }
  }
  for (const t of bTokens) {
    if (!aTokens.has(t)) {
      unionWeight += idfMap.get(t) ?? 1;
    }
  }

  const jaccard = unionWeight > 0 ? sharedWeight / unionWeight : 0;
  const minSize = Math.min(aTokens.size, bTokens.size);
  const overlapCoeff = minSize > 0 ? sharedTerms.length / minSize : 0;
  return {
    score: 0.65 * overlapCoeff + 0.35 * jaccard,
    sharedCount: sharedTerms.length,
    sharedTerms,
  };
}

function detectNegationPolarityMismatch(aText: string, bText: string): boolean {
  const negRe = /\b(no\s+(?:significant\s+)?(?:effect|difference|reduction|improvement|benefit|association)|not\s+(?:significantly\s+)?(?:associated|effective|reduced|improved)|failed\s+to|null\s+effect|neither\b|contradict)/i;
  const aNeg = negRe.test(aText);
  const bNeg = negRe.test(bText);
  return aNeg !== bNeg;
}

export interface LinkAndDetectResult {
  edges: ArgumentEdge[];
  issues: CoherenceIssue[];
}

/**
 * Links Aim -> Method (`addressed_by`), Method -> Result (`yields`), and
 * Result -> Conclusion (`supports` | `contradicts` | `inflates`), then
 * deterministically flags:
 *  (a) orphan aims (no outgoing method OR no downstream result),
 *  (b) unsupported conclusions (no incoming result edge),
 *  (c) claim inflation (tentative result -> strong conclusion).
 */
export function linkNodesAndDetectStructuralIssues(
  nodes: ArgumentNode[],
  proposedEdges?: ReadonlyArray<Omit<ArgumentEdge, 'id'> & { id?: string }>,
): LinkAndDetectResult {
  const nodeById = new Map<string, ArgumentNode>();
  for (const n of nodes) nodeById.set(n.id, n);

  // Build corpus IDF across all nodes for sharper semantic overlap
  const tokenSets = new Map<string, Set<string>>();
  const docFreq = new Map<string, number>();
  for (const n of nodes) {
    const toks = tokenizeContentWords(n.text);
    tokenSets.set(n.id, toks);
    for (const t of toks) {
      docFreq.set(t, (docFreq.get(t) ?? 0) + 1);
    }
  }
  const idfMap = new Map<string, number>();
  const totalNodes = Math.max(1, nodes.length);
  for (const [term, df] of docFreq.entries()) {
    idfMap.set(term, Math.log((totalNodes + 1) / (df + 1)) + 1);
  }

  const edgeMap = new Map<string, ArgumentEdge>();

  const addValidatedEdge = (
    fromId: string,
    toId: string,
    rawRelation: ArgumentEdgeRelation,
    confidence?: number,
    rationale?: string,
  ) => {
    if (fromId === toId) return;
    const from = nodeById.get(fromId);
    const to = nodeById.get(toId);
    if (!from || !to) return;

    // Enforce valid layered progression
    const validPair =
      (from.kind === 'aim' && to.kind === 'method') ||
      (from.kind === 'method' && to.kind === 'result') ||
      (from.kind === 'result' && to.kind === 'conclusion');
    if (!validPair) return;

    let relation: ArgumentEdgeRelation = rawRelation;
    if (from.kind === 'aim' && to.kind === 'method') relation = 'addressed_by';
    else if (from.kind === 'method' && to.kind === 'result') relation = 'yields';
    else if (from.kind === 'result' && to.kind === 'conclusion') {
      // Deterministic inflation check overrides generic 'supports'
      if (from.modality === 'tentative' && to.modality === 'strong') {
        relation = 'inflates';
      } else if (
        relation !== 'contradicts' &&
        relation !== 'inflates' &&
        detectNegationPolarityMismatch(from.text, to.text)
      ) {
        relation = 'contradicts';
      } else if (relation !== 'contradicts' && relation !== 'inflates') {
        relation = 'supports';
      }
    }

    const key = `${fromId}->${toId}`;
    if (edgeMap.has(key)) return;
    edgeMap.set(key, {
      id: `edge-${stableIssueHash(key)}`,
      fromId,
      toId,
      relation,
      confidence,
      rationale,
    });
  };

  if (proposedEdges && proposedEdges.length > 0) {
    for (const e of proposedEdges) {
      addValidatedEdge(e.fromId, e.toId, e.relation, e.confidence, e.rationale);
    }
  } else {
    const aims = nodes.filter((n) => n.kind === 'aim');
    const methods = nodes.filter((n) => n.kind === 'method');
    const results = nodes.filter((n) => n.kind === 'result');
    const conclusions = nodes.filter((n) => n.kind === 'conclusion');

    // Link Aim -> Method (addressed_by)
    for (const aim of aims) {
      const aToks = tokenSets.get(aim.id) ?? new Set<string>();
      const scored = methods
        .map((m) => {
          const ov = computeLexicalOverlap(aToks, tokenSets.get(m.id) ?? new Set(), idfMap);
          return { target: m, ...ov };
        })
        .filter((item) => item.sharedCount >= 2 || (item.sharedCount >= 1 && item.score >= 0.24))
        .sort((a, b) => b.score - a.score)
        .slice(0, 2);

      for (const match of scored) {
        addValidatedEdge(
          aim.id,
          match.target.id,
          'addressed_by',
          Number(Math.min(0.95, 0.45 + match.score).toFixed(2)),
          `Shared concepts: ${match.sharedTerms.slice(0, 4).join(', ')}`,
        );
      }
    }

    // Link Method -> Result (yields)
    for (const method of methods) {
      const mToks = tokenSets.get(method.id) ?? new Set<string>();
      const scored = results
        .map((r) => {
          const ov = computeLexicalOverlap(mToks, tokenSets.get(r.id) ?? new Set(), idfMap);
          return { target: r, ...ov };
        })
        .filter((item) => item.sharedCount >= 2 || (item.sharedCount >= 1 && item.score >= 0.22))
        .sort((a, b) => b.score - a.score)
        .slice(0, 2);

      for (const match of scored) {
        addValidatedEdge(
          method.id,
          match.target.id,
          'yields',
          Number(Math.min(0.95, 0.45 + match.score).toFixed(2)),
          `Shared concepts: ${match.sharedTerms.slice(0, 4).join(', ')}`,
        );
      }
    }

    // Link Result -> Conclusion (supports | contradicts | inflates)
    for (const conclusion of conclusions) {
      const cToks = tokenSets.get(conclusion.id) ?? new Set<string>();
      const scored = results
        .map((r) => {
          const ov = computeLexicalOverlap(tokenSets.get(r.id) ?? new Set(), cToks, idfMap);
          return { source: r, ...ov };
        })
        .filter((item) => item.sharedCount >= 2 || (item.sharedCount >= 1 && item.score >= 0.24))
        .sort((a, b) => b.score - a.score)
        .slice(0, 2);

      for (const match of scored) {
        const isInflated =
          match.source.modality === 'tentative' && conclusion.modality === 'strong';
        const isContradicted =
          !isInflated && detectNegationPolarityMismatch(match.source.text, conclusion.text);
        const rel: ArgumentEdgeRelation = isInflated
          ? 'inflates'
          : isContradicted
            ? 'contradicts'
            : 'supports';

        addValidatedEdge(
          match.source.id,
          conclusion.id,
          rel,
          Number(Math.min(0.95, 0.45 + match.score).toFixed(2)),
          `Shared concepts: ${match.sharedTerms.slice(0, 4).join(', ')}`,
        );
      }
    }
  }

  const edges = Array.from(edgeMap.values());
  const outgoingByNode = new Map<string, ArgumentEdge[]>();
  const incomingByNode = new Map<string, ArgumentEdge[]>();

  for (const e of edges) {
    const out = outgoingByNode.get(e.fromId) ?? [];
    out.push(e);
    outgoingByNode.set(e.fromId, out);

    const inc = incomingByNode.get(e.toId) ?? [];
    inc.push(e);
    incomingByNode.set(e.toId, inc);
  }

  const issues: CoherenceIssue[] = [];

  // (a) Orphan Aims: aim has no outgoing method edge OR none of its methods yield a result
  for (const node of nodes) {
    if (node.kind !== 'aim') continue;
    const methodEdges = (outgoingByNode.get(node.id) ?? []).filter(
      (e) => e.relation === 'addressed_by',
    );
    const hasDownstreamResult = methodEdges.some((me) =>
      (outgoingByNode.get(me.toId) ?? []).some((re) => re.relation === 'yields'),
    );

    if (methodEdges.length === 0) {
      issues.push({
        id: `issue-orphan-${stableIssueHash(node.id)}`,
        severity: 'high',
        kind: 'orphan_aim',
        summary: `Research aim in "${node.chapterTitle}" (${node.sectionHeading}) is never addressed by a downstream Method or Result.`,
        sourceChapterId: node.chapterId,
        sourceChapterTitle: node.chapterTitle,
        sourceSessionId: node.sessionId,
        sourceNodeId: node.id,
        sourceSectionHeading: node.sectionHeading,
        sourceCharOffset: node.charOffset,
        evidenceA: node.text,
        status: 'open',
      });
    } else if (!hasDownstreamResult) {
      const firstMethod = nodeById.get(methodEdges[0].toId);
      issues.push({
        id: `issue-orphan-nores-${stableIssueHash(node.id)}`,
        severity: 'medium',
        kind: 'orphan_aim',
        summary: `Research aim in "${node.chapterTitle}" links to a Method in "${firstMethod?.chapterTitle ?? node.chapterTitle}", but no empirical Result reports on it.`,
        sourceChapterId: node.chapterId,
        sourceChapterTitle: node.chapterTitle,
        sourceSessionId: node.sessionId,
        targetChapterId: firstMethod?.chapterId,
        targetChapterTitle: firstMethod?.chapterTitle,
        targetSessionId: firstMethod?.sessionId,
        sourceNodeId: node.id,
        targetNodeId: firstMethod?.id,
        sourceSectionHeading: node.sectionHeading,
        sourceCharOffset: node.charOffset,
        targetSectionHeading: firstMethod?.sectionHeading,
        targetCharOffset: firstMethod?.charOffset,
        evidenceA: node.text,
        evidenceB: firstMethod?.text,
        status: 'open',
      });
    }
  }

  // (b) Unsupported Conclusions: conclusion has no incoming result edge
  for (const node of nodes) {
    if (node.kind !== 'conclusion') continue;
    const resultEdges = (incomingByNode.get(node.id) ?? []).filter((e) => {
      const src = nodeById.get(e.fromId);
      return src?.kind === 'result';
    });

    if (resultEdges.length === 0) {
      issues.push({
        id: `issue-unsupported-${stableIssueHash(node.id)}`,
        severity: 'high',
        kind: 'unsupported_conclusion',
        summary: `Conclusion in "${node.chapterTitle}" (${node.sectionHeading}) is not grounded in any extracted Result node across the project.`,
        sourceChapterId: node.chapterId,
        sourceChapterTitle: node.chapterTitle,
        sourceSessionId: node.sessionId,
        sourceNodeId: node.id,
        sourceSectionHeading: node.sectionHeading,
        sourceCharOffset: node.charOffset,
        evidenceA: node.text,
        status: 'open',
      });
    }
  }

  // (c) Claim Inflation: tentative Result -> strong Conclusion (or edge relation === 'inflates')
  for (const edge of edges) {
    const src = nodeById.get(edge.fromId);
    const dst = nodeById.get(edge.toId);
    if (!src || !dst) continue;
    if (src.kind !== 'result' || dst.kind !== 'conclusion') continue;

    if (edge.relation === 'inflates' || (src.modality === 'tentative' && dst.modality === 'strong')) {
      const srcCue = src.modalityTriggers?.length
        ? ` (${src.modalityTriggers.slice(0, 2).join(', ')})`
        : '';
      const dstCue = dst.modalityTriggers?.length
        ? ` (${dst.modalityTriggers.slice(0, 2).join(', ')})`
        : '';
      issues.push({
        id: `issue-inflation-${stableIssueHash(`${src.id}->${dst.id}`)}`,
        severity: 'high',
        kind: 'claim_inflation',
        summary: `Claim inflation: tentative Result${srcCue} in "${src.chapterTitle}" is escalated to a strong Conclusion${dstCue} in "${dst.chapterTitle}".`,
        sourceChapterId: src.chapterId,
        sourceChapterTitle: src.chapterTitle,
        sourceSessionId: src.sessionId,
        targetChapterId: dst.chapterId,
        targetChapterTitle: dst.chapterTitle,
        targetSessionId: dst.sessionId,
        sourceNodeId: src.id,
        targetNodeId: dst.id,
        sourceSectionHeading: src.sectionHeading,
        sourceCharOffset: src.charOffset,
        targetSectionHeading: dst.sectionHeading,
        targetCharOffset: dst.charOffset,
        evidenceA: src.text,
        evidenceB: dst.text,
        status: 'open',
      });
    }
  }

  return { edges, issues };
}
