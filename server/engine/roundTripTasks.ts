import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Paragraph } from 'docx';

let docxModulePromise: Promise<typeof import('docx')> | null = null;
const getDocxModule = (): Promise<typeof import('docx')> => (docxModulePromise ??= import('docx'));
import type { EvidenceRecord } from '../../src/council/types';
import {
  recomputeSummaryFromItems,
  type ApplyAcceptedEditsItemOutcome,
  type ParsedRoundTripChange,
  type ResponseLetterRequest,
  type RoundTripActionType,
  type RoundTripImportRecord,
  type RoundTripImportSummary,
  type RoundTripItemRecord,
} from '../../src/council/roundTripTypes';
import { createRoundTripImportWithItems } from '../roundTripDb';
import { parseWordRoundTripDocx } from './wordRoundTripParser';

export interface TriageDecision {
  actionType: RoundTripActionType;
  reason: string;
}

const EVIDENCE_CUE_PATTERNS: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /\b(citation\s+needed|needs?\s+(?:a\s+)?citation|add\s+(?:a\s+)?(?:citation|ref(?:erence)?|source)|cite\s+(?:a|this|the|original|primary|source))\b/i,
    reason: 'Supervisor explicitly requested a citation or reference.',
  },
  {
    pattern: /\b(source\s*\?|ref\s*\?|reference\s*\?|who\s+found|which\s+study|what\s+study|empirical\s+(?:evidence|support|backing)|verify\s+this|back\s+this\s+up|support\s+this\s+claim|substantiate|provide\s+evidence|any\s+data)\b/i,
    reason: 'Comment asks for empirical evidence, source verification, or supporting data.',
  },
  {
    pattern: /\b(check\s+(?:this\s+)?(?:number|stat(?:istic)?|figure|value|claim)|double[- ]?check\s+(?:the\s+)?(?:source|citation|data)|is\s+there\s+(?:a\s+)?(?:study|paper|reference))\b/i,
    reason: 'Comment requests verification against primary literature in the Vault.',
  },
];

const COPYEDIT_CUE_PATTERNS: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /\b(typo|spelling|grammar|grammatical|punctuation|hyphen|comma|phrasing|rephrase|reword|tighten|shorten|concise|awkward|wordy|copyedit|style|replace\s+with|change\s+to|use\s+"[^"]+"\s+instead|delete\s+this|remove\s+this|cut\s+this)\b/i,
    reason: 'Comment suggests a phrasing, grammar, or copyediting revision.',
  },
];

const QUESTION_CUE_PATTERNS: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /\b(why\s+(?:did|do|does|are|is|was|were)|how\s+(?:did|do|does|would)|explain|clarify|justify|rationale|elaborate|discuss|limitation|alternative\s+explanation|what\s+about|could\s+you\s+explain|please\s+clarify|methodolog(?:y|ical)|assumption|confound(?:er|ing)?|scope|generaliz)\b/i,
    reason: 'Comment raises a conceptual or methodological question requiring an author reply.',
  },
];

/**
 * Deterministic, zero-LLM triage classifier separating every imported Word comment
 * or tracked change into an actionable task:
 *  - `find_evidence`: asks for citation, source, empirical backing, or verification
 *  - `accept`: tracked insertion/deletion or explicit copyedit/wording suggestion
 *  - `answer`: conceptual/methodological question or substantive reviewer query
 */
export function triageRoundTripItemDeterministic(
  change: Pick<ParsedRoundTripChange, 'kind' | 'commentText' | 'proposedText' | 'anchorText'>,
): TriageDecision {
  if (change.kind === 'insertion') {
    return {
      actionType: 'accept',
      reason: 'Tracked Word insertion ready to accept or reject into the manuscript draft.',
    };
  }
  if (change.kind === 'deletion') {
    return {
      actionType: 'accept',
      reason: 'Tracked Word deletion ready to accept or reject into the manuscript draft.',
    };
  }

  const text = (change.commentText || '').trim();
  if (!text) {
    return {
      actionType: 'answer',
      reason: 'Empty or non-textual comment flagged for author review.',
    };
  }

  for (const cue of EVIDENCE_CUE_PATTERNS) {
    if (cue.pattern.test(text)) {
      return { actionType: 'find_evidence', reason: cue.reason };
    }
  }

  for (const cue of COPYEDIT_CUE_PATTERNS) {
    if (cue.pattern.test(text)) {
      return { actionType: 'accept', reason: cue.reason };
    }
  }

  for (const cue of QUESTION_CUE_PATTERNS) {
    if (cue.pattern.test(text)) {
      return { actionType: 'answer', reason: cue.reason };
    }
  }

  if (text.includes('?')) {
    return {
      actionType: 'answer',
      reason: 'Direct reviewer question requiring a point-by-point response.',
    };
  }

  return {
    actionType: 'answer',
    reason: 'Substantive supervisor comment flagged for author reply.',
  };
}

/**
 * Attempts to extract a concrete replacement proposal from a copyedit comment such as
 * `Change to "new wording"` or `Replace with "new wording"`.
 */
export function extractSuggestedReplacementFromComment(commentText: string): string {
  const trimmed = commentText.trim();
  if (!trimmed) return '';

  const patterns = [
    /(?:change|revise|rewrite|rephrase|replace)\s+(?:this\s+)?(?:to|with)\s*[:\-]?\s*[""'`]([^""'`]{3,400})[""'`]/i,
    /use\s+[""'`]([^""'`]{3,400})[""'`]\s+instead/i,
    /suggest(?:ed|ion)?\s*[:\-]\s*[""'`]([^""'`]{3,400})[""'`]/i,
  ];
  for (const re of patterns) {
    const m = trimmed.match(re);
    if (m?.[1]?.trim()) {
      return m[1].trim();
    }
  }
  return '';
}

export interface ImportSupervisorDocxInput {
  sessionId: string;
  filename: string;
  buffer: Buffer;
  reviewerNameOverride?: string;
  evidence?: ReadonlyArray<EvidenceRecord>;
  dbOverride?: DatabaseSync;
}

export function importSupervisorDocx(
  input: ImportSupervisorDocxInput,
): { importRecord: RoundTripImportRecord; items: RoundTripItemRecord[] } {
  const parsed = parseWordRoundTripDocx(input.buffer, {
    evidence: input.evidence,
  });

  const now = Date.now();
  const importId = `rt-${now.toString(36)}-${crypto.randomBytes(4).toString('hex')}`;

  const items: RoundTripItemRecord[] = parsed.changes.map((change, idx) => {
    const triage = triageRoundTripItemDeterministic(change);
    const extractedProposal =
      change.kind === 'comment' && !change.proposedText
        ? extractSuggestedReplacementFromComment(change.commentText)
        : change.proposedText;

    return {
      id: `rti-${now.toString(36)}-${idx.toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
      importId,
      kind: change.kind,
      author: change.author || input.reviewerNameOverride?.trim() || 'Supervisor',
      date: change.date,
      pageRef: change.pageRef,
      paragraphIndex: change.paragraphIndex,
      sectionHeading: change.sectionHeading,
      anchorText: change.anchorText,
      commentText: change.commentText,
      proposedText: extractedProposal,
      preservedCitations: change.preservedCitations,
      actionType: triage.actionType,
      triageReason: triage.reason,
      status: 'open',
      responseText: '',
      linkedEvidence: [],
      createdAt: now + idx,
    };
  });

  const reviewerName =
    input.reviewerNameOverride?.trim() ||
    parsed.reviewers[0] ||
    'Supervisor';

  const baseSummary: Partial<RoundTripImportSummary> = {
    footnotesCount: parsed.footnoteCount,
    preservedCitationsCount: parsed.allPreservedCitations.length,
    totalDetectedCitationsCount: parsed.totalDetectedCitationTokens,
    citationPreservationPct: parsed.citationPreservationPct,
    reviewers: parsed.reviewers.length > 0 ? parsed.reviewers : [reviewerName],
    estimatedPages: parsed.estimatedPages,
  };

  const importRecord: RoundTripImportRecord = {
    id: importId,
    sessionId: input.sessionId,
    filename: input.filename,
    reviewerName,
    createdAt: now,
    summary: recomputeSummaryFromItems(baseSummary, items),
  };

  return createRoundTripImportWithItems(importRecord, items, input.dbOverride);
}

const INLINE_CITATION_TOKEN_REGEX =
  /\[(?:ev-\d+|\d+)(?:\s*,\s*(?:ev-\d+|\d+))*\]|\([A-Z][A-Za-z'-]+(?:\s+(?:et\s+al\.|(?:&|and)\s+[A-Z][A-Za-z'-]+))?,?\s*(?:19|20)\d{2}[a-z]?(?:;\s*[A-Z][A-Za-z'-]+(?:\s+(?:et\s+al\.|(?:&|and)\s+[A-Z][A-Za-z'-]+))?,?\s*(?:19|20)\d{2}[a-z]?)*\)/g;

export function extractInlineCitationTokens(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const matches = text.match(INLINE_CITATION_TOKEN_REGEX) ?? [];
  for (const token of matches) {
    const cleaned = token.trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    found.push(cleaned);
  }
  return found;
}

function escapeRegexLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Builds a regex that matches `needle` across minor whitespace differences and
 * tolerates inline `[ev-N]` / `[1]` citations sitting inside the Council markdown
 * that Word formatted as `(Author, Year)` or `[1]`.
 */
function findFlexibleMatchRange(
  haystack: string,
  needle: string,
): { start: number; end: number } | null {
  const cleanedNeedle = needle.trim();
  if (!cleanedNeedle) return null;

  // 1. Exact literal match
  const exactIdx = haystack.indexOf(cleanedNeedle);
  if (exactIdx >= 0) {
    return { start: exactIdx, end: exactIdx + cleanedNeedle.length };
  }

  // 2. Whitespace-normalized match
  const tokens = cleanedNeedle.split(/\s+/).filter(Boolean);
  if (tokens.length > 0 && tokens.length <= 80) {
    const wsPattern = tokens.map(escapeRegexLiteral).join('\\s+');
    const wsMatch = new RegExp(wsPattern, 'i').exec(haystack);
    if (wsMatch) {
      return { start: wsMatch.index, end: wsMatch.index + wsMatch[0].length };
    }
  }

  // 3. Strip citation tokens & trailing sentence punctuation from needle and match core prose
  //    while absorbing any inline Council citation tokens (`[ev-1, ev-2]`) before punctuation.
  const strippedNeedle = cleanedNeedle
    .replace(INLINE_CITATION_TOKEN_REGEX, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!?]+$/, '')
    .trim();
  if (strippedNeedle.length >= 12) {
    const coreWords = strippedNeedle.split(/\s+/).filter(Boolean);
    if (coreWords.length >= 2 && coreWords.length <= 60) {
      const citeGap = '(?:\\s+|\\s*\\[(?:ev-\\d+|\\d+)(?:\\s*,\\s*(?:ev-\\d+|\\d+))*\\]\\s*)';
      const trailingCiteAndPunct =
        '(?:\\s*\\[(?:ev-\\d+|\\d+)(?:\\s*,\\s*(?:ev-\\d+|\\d+))*\\])*(?:\\s*[.!?])?';
      const corePattern = coreWords.map(escapeRegexLiteral).join(citeGap) + trailingCiteAndPunct;
      const coreMatch = new RegExp(corePattern, 'i').exec(haystack);
      if (coreMatch) {
        return { start: coreMatch.index, end: coreMatch.index + coreMatch[0].length };
      }
    }
  }

  return null;
}

function preserveMissingCitations(
  originalSegment: string,
  replacement: string,
): { text: string; retainedCount: number } {
  const originalTokens = extractInlineCitationTokens(originalSegment);
  if (originalTokens.length === 0) {
    return { text: replacement, retainedCount: 0 };
  }
  const missing = originalTokens.filter((tok) => !replacement.includes(tok));
  if (missing.length === 0) {
    return { text: replacement, retainedCount: originalTokens.length };
  }

  const trimmed = replacement.trimEnd();
  const suffix = missing.join(' ');
  const punctMatch = trimmed.match(/([.!?]+)$/);
  if (punctMatch) {
    const body = trimmed.slice(0, trimmed.length - punctMatch[1].length).trimEnd();
    return {
      text: `${body} ${suffix}${punctMatch[1]}`,
      retainedCount: originalTokens.length,
    };
  }
  return {
    text: `${trimmed} ${suffix}`.trim(),
    retainedCount: originalTokens.length,
  };
}

export interface ApplyAcceptedEditsResult {
  markdown: string;
  appliedItemIds: string[];
  outcomes: ApplyAcceptedEditsItemOutcome[];
  preservedCitationsRetained: number;
}

/**
 * Cleanly applies all `accepted` insertions, deletions, and comment replacements
 * to the studio markdown while guaranteeing inline Council citation tokens
 * (`[ev-N]`, `[N]`, `(Author, Year)`) are NEVER stripped by a supervisor's edit.
 */
export function applyAcceptedEditsToMarkdown(
  markdown: string,
  items: ReadonlyArray<RoundTripItemRecord>,
): ApplyAcceptedEditsResult {
  let nextMarkdown = markdown;
  const appliedItemIds: string[] = [];
  const outcomes: ApplyAcceptedEditsItemOutcome[] = [];
  let totalRetained = 0;

  const acceptedItems = items.filter((item) => item.status === 'accepted');
  const consumedIds = new Set<string>();

  // Pair Word Tracked Changes replacements (<w:del>old</w:del><w:ins>new</w:ins>)
  // occurring in the same paragraph so the deleted phrase is cleanly replaced in-place.
  for (let i = 0; i < acceptedItems.length; i += 1) {
    const delItem = acceptedItems[i];
    if (delItem.kind !== 'deletion' || consumedIds.has(delItem.id)) continue;
    const pairedIns = acceptedItems.find(
      (cand) =>
        cand.kind === 'insertion' &&
        !consumedIds.has(cand.id) &&
        cand.paragraphIndex > 0 &&
        cand.paragraphIndex === delItem.paragraphIndex &&
        cand.proposedText.trim().length > 0,
    );
    if (!pairedIns) continue;

    const target = delItem.anchorText.trim();
    const replacement = pairedIns.proposedText.trim();
    if (!target) continue;

    const range = findFlexibleMatchRange(nextMarkdown, target);
    if (!range) continue;

    const originalSlice = nextMarkdown.slice(range.start, range.end);
    const preserved = preserveMissingCitations(originalSlice, replacement);
    nextMarkdown =
      nextMarkdown.slice(0, range.start) + preserved.text + nextMarkdown.slice(range.end);

    consumedIds.add(delItem.id);
    consumedIds.add(pairedIns.id);
    appliedItemIds.push(delItem.id, pairedIns.id);
    totalRetained += preserved.retainedCount;
    outcomes.push(
      {
        itemId: delItem.id,
        applied: true,
        reason: 'Replaced deleted phrase in-place with paired tracked insertion.',
        preservedCitationCount: preserved.retainedCount,
      },
      {
        itemId: pairedIns.id,
        applied: true,
        reason: 'Inserted tracked replacement in-place while preserving inline citations.',
        preservedCitationCount: preserved.retainedCount,
      },
    );
  }

  for (const item of acceptedItems) {
    if (consumedIds.has(item.id)) continue;
    if (item.kind === 'deletion') {
      const target = item.anchorText.trim();
      if (!target) {
        outcomes.push({
          itemId: item.id,
          applied: false,
          reason: 'No anchor text available to delete.',
          preservedCitationCount: 0,
        });
        continue;
      }
      const range = findFlexibleMatchRange(nextMarkdown, target);
      if (!range) {
        outcomes.push({
          itemId: item.id,
          applied: false,
          reason: 'Could not locate deleted phrase in current draft.',
          preservedCitationCount: 0,
        });
        continue;
      }
      const originalSlice = nextMarkdown.slice(range.start, range.end);
      const originalCites = extractInlineCitationTokens(originalSlice);
      const keptCitations = originalCites.length > 0 ? originalCites.join(' ') : '';
      const before = nextMarkdown.slice(0, range.start);
      const after = nextMarkdown.slice(range.end);

      // Clean double spaces when deleting a word/clause while keeping any citations intact
      const joined = keptCitations
        ? `${before}${keptCitations}${after}`
        : `${before.replace(/[ \t]+$/, '')}${after.startsWith(' ') || /^[,.;:!?]/.test(after) ? '' : ' '}${after.replace(/^[ \t]+/, '')}`;
      nextMarkdown = joined.replace(/[ \t]{2,}/g, ' ');
      appliedItemIds.push(item.id);
      totalRetained += originalCites.length;
      outcomes.push({
        itemId: item.id,
        applied: true,
        reason:
          originalCites.length > 0
            ? `Deleted phrase while preserving ${originalCites.length} inline citation(s).`
            : 'Deleted phrase from draft.',
        preservedCitationCount: originalCites.length,
      });
      continue;
    }

    if (item.kind === 'insertion') {
      const insertionText = item.proposedText.trim();
      if (!insertionText) {
        outcomes.push({
          itemId: item.id,
          applied: false,
          reason: 'Insertion has empty proposed text.',
          preservedCitationCount: 0,
        });
        continue;
      }

      // Check if insertion is already present in markdown
      if (insertionText.trim().length >= 24 && nextMarkdown.includes(insertionText)) {
        appliedItemIds.push(item.id);
        outcomes.push({
          itemId: item.id,
          applied: true,
          reason: 'Inserted wording is already present in the draft.',
          preservedCitationCount: extractInlineCitationTokens(insertionText).length,
        });
        continue;
      }

      const anchor = item.anchorText.trim();
      const range = anchor ? findFlexibleMatchRange(nextMarkdown, anchor) : null;
      if (range) {
        const originalSlice = nextMarkdown.slice(range.start, range.end);
        // If proposedText is a full-paragraph rewrite or sentence replacement, preserve citations;
        // if it's a shorter addition anchored to the paragraph, append cleanly before trailing period/citations.
        const looksLikeFullRewrite =
          insertionText.length >= Math.max(24, Math.floor(originalSlice.length * 0.65));

        let replacementSegment: string;
        let retainedCount = 0;

        if (looksLikeFullRewrite) {
          const preserved = preserveMissingCitations(originalSlice, insertionText);
          replacementSegment = preserved.text;
          retainedCount = preserved.retainedCount;
        } else {
          const cites = extractInlineCitationTokens(originalSlice);
          retainedCount = cites.length;
          // Insert before trailing sentence punctuation & citations so citations stay anchored at end
          const punctTrail = originalSlice.match(/(\s*(?:\[(?:ev-\d+|\d+)(?:\s*,\s*(?:ev-\d+|\d+))*\])*\s*[.!?]+)$/);
          if (punctTrail) {
            const head = originalSlice.slice(0, originalSlice.length - punctTrail[1].length).trimEnd();
            replacementSegment = `${head} ${insertionText}${punctTrail[1]}`;
          } else {
            replacementSegment = `${originalSlice.trimEnd()} ${insertionText}`;
          }
        }

        nextMarkdown =
          nextMarkdown.slice(0, range.start) +
          replacementSegment +
          nextMarkdown.slice(range.end);
        appliedItemIds.push(item.id);
        totalRetained += retainedCount;
        outcomes.push({
          itemId: item.id,
          applied: true,
          reason:
            retainedCount > 0
              ? `Inserted edit while preserving ${retainedCount} inline citation(s).`
              : 'Inserted tracked edit into draft.',
          preservedCitationCount: retainedCount,
        });
      } else {
        // Append to matching section heading or end of draft so no accepted insertion is ever silently lost
        const headingPattern = item.sectionHeading
          ? new RegExp(`(^#{1,6}\\s+${escapeRegexLiteral(item.sectionHeading)}\\s*$)`, 'im')
          : null;
        const headingMatch = headingPattern ? headingPattern.exec(nextMarkdown) : null;
        if (headingMatch) {
          const insertPos = headingMatch.index + headingMatch[0].length;
          nextMarkdown =
            nextMarkdown.slice(0, insertPos) +
            `\n\n${insertionText}` +
            nextMarkdown.slice(insertPos);
        } else {
          nextMarkdown = `${nextMarkdown.trimEnd()}\n\n${insertionText}\n`;
        }
        appliedItemIds.push(item.id);
        outcomes.push({
          itemId: item.id,
          applied: true,
          reason: 'Appended accepted insertion under matching section.',
          preservedCitationCount: 0,
        });
      }
      continue;
    }

    // Comment with accepted edit/replacement or newly linked evidence citation
    const replacement = item.proposedText.trim();
    const anchor = item.anchorText.trim();
    const evidenceCiteSuffix =
      item.linkedEvidence.length > 0
        ? item.linkedEvidence.map((ev) => ev.citationLabel).join('; ')
        : '';

    if (replacement && anchor) {
      const range = findFlexibleMatchRange(nextMarkdown, anchor);
      if (range) {
        const originalSlice = nextMarkdown.slice(range.start, range.end);
        const preserved = preserveMissingCitations(originalSlice, replacement);
        const finalText =
          evidenceCiteSuffix && !preserved.text.includes(evidenceCiteSuffix)
            ? `${preserved.text} (${evidenceCiteSuffix})`
            : preserved.text;
        nextMarkdown =
          nextMarkdown.slice(0, range.start) + finalText + nextMarkdown.slice(range.end);
        appliedItemIds.push(item.id);
        totalRetained += preserved.retainedCount;
        outcomes.push({
          itemId: item.id,
          applied: true,
          reason:
            preserved.retainedCount > 0
              ? `Applied comment revision while preserving ${preserved.retainedCount} inline citation(s).`
              : 'Applied comment revision to draft.',
          preservedCitationCount: preserved.retainedCount,
        });
        continue;
      }
    }

    if (evidenceCiteSuffix && anchor) {
      const range = findFlexibleMatchRange(nextMarkdown, anchor);
      if (range) {
        const originalSlice = nextMarkdown.slice(range.start, range.end);
        const originalCites = extractInlineCitationTokens(originalSlice);
        const alreadyPresent = originalSlice.includes(evidenceCiteSuffix);
        if (!alreadyPresent) {
          const punctMatch = originalSlice.match(/([.!?]+)$/);
          const updatedSlice = punctMatch
            ? `${originalSlice.slice(0, -punctMatch[1].length).trimEnd()} (${evidenceCiteSuffix})${punctMatch[1]}`
            : `${originalSlice.trimEnd()} (${evidenceCiteSuffix})`;
          nextMarkdown =
            nextMarkdown.slice(0, range.start) + updatedSlice + nextMarkdown.slice(range.end);
        }
        appliedItemIds.push(item.id);
        totalRetained += originalCites.length;
        outcomes.push({
          itemId: item.id,
          applied: true,
          reason: `Attached ${item.linkedEvidence.length} supporting citation(s) to anchored passage.`,
          preservedCitationCount: originalCites.length,
        });
        continue;
      }
    }

    outcomes.push({
      itemId: item.id,
      applied: false,
      reason: 'Accepted comment has no direct text replacement or matched anchor in draft (included in Response Letter).',
      preservedCitationCount: 0,
    });
  }

  return {
    markdown: nextMarkdown,
    appliedItemIds,
    outcomes,
    preservedCitationsRetained: totalRetained,
  };
}

function formatActionTakenLabel(item: RoundTripItemRecord): string {
  if (item.status === 'applied') return 'Accepted & Applied to Manuscript';
  if (item.status === 'accepted') return 'Accepted (Revision Planned)';
  if (item.status === 'rejected') return 'Respectfully Declined';
  if (item.status === 'answered') return 'Clarified in Response';
  if (item.status === 'resolved') {
    return item.linkedEvidence.length > 0 ? 'Resolved with Supporting Evidence' : 'Resolved';
  }
  if (item.linkedEvidence.length > 0) return 'Evidence Located & Attached';
  return 'Under Review';
}

function buildDefaultAuthorResponse(item: RoundTripItemRecord): string {
  if (item.responseText.trim()) return item.responseText.trim();
  if (item.status === 'applied' || item.status === 'accepted') {
    if (item.kind === 'insertion' && item.proposedText) {
      return `We thank the reviewer for this wording improvement and have incorporated the insertion ("${item.proposedText}") in the revised manuscript (${item.sectionHeading || item.pageRef}).`;
    }
    if (item.kind === 'deletion' && item.anchorText) {
      return `We agree and have removed "${item.anchorText}" from the revised manuscript (${item.sectionHeading || item.pageRef}) while preserving all underlying source citations.`;
    }
    if (item.proposedText) {
      return `We have revised the passage as suggested to "${item.proposedText}" (${item.sectionHeading || item.pageRef}).`;
    }
    return `We have incorporated this revision in ${item.sectionHeading || item.pageRef}.`;
  }
  if (item.status === 'rejected') {
    return `We carefully considered this suggestion and chose to retain the original phrasing in ${item.sectionHeading || item.pageRef} to preserve alignment with the cited evidence.`;
  }
  if (item.linkedEvidence.length > 0) {
    const cites = item.linkedEvidence.map((ev) => ev.citationLabel).join('; ');
    return `We have added supporting primary evidence (${cites}) to substantiate this point in ${item.sectionHeading || item.pageRef}.`;
  }
  return `Thank you for raising this point. We have reviewed ${item.sectionHeading || item.pageRef} and will address this in the revision.`;
}

function groupItemsByPageAndSection(
  items: ReadonlyArray<RoundTripItemRecord>,
): Array<{ groupKey: string; pageRef: string; sectionHeading: string; items: RoundTripItemRecord[] }> {
  const groups = new Map<
    string,
    { groupKey: string; pageRef: string; sectionHeading: string; items: RoundTripItemRecord[] }
  >();

  for (const item of items) {
    const pageRef = item.pageRef || 'p. 1';
    const section = item.sectionHeading || 'General';
    const key = `${pageRef} — ${section}`;
    const existing = groups.get(key);
    if (existing) {
      existing.items.push(item);
    } else {
      groups.set(key, {
        groupKey: key,
        pageRef,
        sectionHeading: section,
        items: [item],
      });
    }
  }

  return Array.from(groups.values());
}

export interface GeneratedResponseLetter {
  markdown: string;
  filenameBase: string;
  itemCount: number;
  generatedAt: number;
}

/**
 * Generates a publication-ready Point-by-Point Response Letter in Markdown,
 * grouped by page and section, quoting every supervisor comment/change verbatim,
 * stating the exact action taken, citing newly attached evidence, and referencing
 * the revised section/page.
 */
export function generateResponseLetterMarkdown(
  importRecord: RoundTripImportRecord,
  items: ReadonlyArray<RoundTripItemRecord>,
  options: Partial<ResponseLetterRequest> = {},
): GeneratedResponseLetter {
  const includeUnresolved = options.includeUnresolved ?? true;
  const filtered = includeUnresolved
    ? [...items]
    : items.filter((item) => item.status !== 'open');

  const addressee =
    options.addressee?.trim() ||
    (importRecord.reviewerName ? `Dear ${importRecord.reviewerName},` : 'Dear Supervisor / Reviewer,');
  const manuscriptTitle =
    options.manuscriptTitle?.trim() ||
    importRecord.filename.replace(/\.docx$/i, '');
  const openingNote =
    options.openingNote?.trim() ||
    `Thank you for your thorough review of "${manuscriptTitle}". Below is our point-by-point response addressing each tracked change and comment, organized by page and manuscript section. All inline citation links from the original draft have been preserved (${importRecord.summary.citationPreservationPct}% citation preservation).`;
  const closingNote =
    options.closingNote?.trim() ||
    'We appreciate your constructive feedback, which has strengthened the clarity and rigor of the manuscript. Please let us know if any further clarifications would be helpful.';

  const appliedCount = filtered.filter((i) => i.status === 'applied' || i.status === 'accepted').length;
  const answeredCount = filtered.filter((i) => i.status === 'answered' || i.status === 'resolved').length;
  const rejectedCount = filtered.filter((i) => i.status === 'rejected').length;
  const evidenceLinkedCount = filtered.reduce((sum, i) => sum + i.linkedEvidence.length, 0);

  const lines: string[] = [
    `# Point-by-Point Response Letter`,
    '',
    `**Manuscript:** ${manuscriptTitle}`,
    `**Source File:** ${importRecord.filename}`,
    `**Date:** ${new Date().toISOString().slice(0, 10)}`,
    `**Summary:** ${filtered.length} item(s) addressed · ${appliedCount} accepted/applied · ${answeredCount} answered/resolved · ${rejectedCount} declined · ${evidenceLinkedCount} supporting evidence passage(s) attached`,
    '',
    addressee,
    '',
    openingNote,
    '',
    '---',
    '',
  ];

  const groups = groupItemsByPageAndSection(filtered);
  let pointNumber = 0;

  for (const group of groups) {
    lines.push(`## ${group.pageRef} — ${group.sectionHeading}`);
    lines.push('');

    for (const item of group.items) {
      pointNumber += 1;
      const kindTag =
        item.kind === 'comment'
          ? 'Comment'
          : item.kind === 'insertion'
            ? 'Tracked Insertion'
            : 'Tracked Deletion';
      const actionLabel = formatActionTakenLabel(item);
      const authorResponse = buildDefaultAuthorResponse(item);

      lines.push(`### Point ${pointNumber} (${kindTag} · ${item.author} · ${item.pageRef})`);
      lines.push('');
      if (item.anchorText.trim()) {
        lines.push(`**Manuscript Excerpt:** "${item.anchorText.trim()}"`);
      }
      lines.push(`> **Reviewer (${item.author}):** ${item.commentText.trim() || '(No comment text)'}`);
      lines.push('');
      lines.push(`**Action Taken:** ${actionLabel}`);
      lines.push('');
      lines.push(`**Author Response:** ${authorResponse}`);

      if (item.preservedCitations.length > 0) {
        const preservedLabels = item.preservedCitations
          .map((c) => `${c.label}${c.page ? ` [p. ${c.page}]` : ''}`)
          .join(', ');
        lines.push('');
        lines.push(`**Preserved Citations:** ${preservedLabels}`);
      }

      if (item.linkedEvidence.length > 0) {
        lines.push('');
        lines.push('**Newly Added Supporting Evidence:**');
        for (const ev of item.linkedEvidence) {
          const pageBit = ev.page ? `, p. ${ev.page}` : '';
          const doiBit = ev.doi ? ` (DOI: ${ev.doi})` : '';
          lines.push(`- **${ev.citationLabel}** — *${ev.title}*${pageBit}${doiBit}: "${ev.excerpt.slice(0, 280)}"`);
        }
      }

      lines.push('');
      lines.push(`*Revised Location:* ${item.sectionHeading || 'Manuscript'} (${item.pageRef})`);
      lines.push('');
    }
  }

  lines.push('---', '', closingNote, '');

  const safeSlug = manuscriptTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'manuscript';

  return {
    markdown: lines.join('\n'),
    filenameBase: `response-letter-${safeSlug}`,
    itemCount: filtered.length,
    generatedAt: Date.now(),
  };
}

/**
 * Generates a styled, publication-ready Word `.docx` Buffer for the
 * Point-by-Point Response Letter using the `docx` library.
 */
export async function generateResponseLetterDocxBuffer(
  importRecord: RoundTripImportRecord,
  items: ReadonlyArray<RoundTripItemRecord>,
  options: Partial<ResponseLetterRequest> = {},
): Promise<{ buffer: Buffer; filename: string; itemCount: number }> {
  const {
    BorderStyle,
    Document,
    HeadingLevel,
    Packer,
    Paragraph,
    ShadingType,
    TextRun,
  } = await getDocxModule();
  const includeUnresolved = options.includeUnresolved ?? true;
  const filtered = includeUnresolved
    ? [...items]
    : items.filter((item) => item.status !== 'open');

  const addressee =
    options.addressee?.trim() ||
    (importRecord.reviewerName ? `Dear ${importRecord.reviewerName},` : 'Dear Supervisor / Reviewer,');
  const manuscriptTitle =
    options.manuscriptTitle?.trim() ||
    importRecord.filename.replace(/\.docx$/i, '');
  const openingNote =
    options.openingNote?.trim() ||
    `Thank you for your thorough review of "${manuscriptTitle}". Below is our point-by-point response addressing each tracked change and comment, organized by page and manuscript section. All inline citation links have been preserved (${importRecord.summary.citationPreservationPct}% citation preservation).`;
  const closingNote =
    options.closingNote?.trim() ||
    'We appreciate your constructive feedback, which has strengthened the clarity and rigor of the manuscript.';

  const children: Paragraph[] = [
    new Paragraph({
      heading: HeadingLevel.TITLE,
      spacing: { after: 120 },
      children: [
        new TextRun({
          text: 'Point-by-Point Response Letter',
          bold: true,
          font: 'Georgia',
          size: 36,
          color: '12171D',
        }),
      ],
    }),
    new Paragraph({
      spacing: { after: 200 },
      children: [
        new TextRun({
          text: `Manuscript: ${manuscriptTitle} · Source: ${importRecord.filename} · ${new Date().toISOString().slice(0, 10)}`,
          italics: true,
          font: 'Calibri',
          size: 20,
          color: '5A6472',
        }),
      ],
    }),
    new Paragraph({
      spacing: { after: 120 },
      children: [new TextRun({ text: addressee, font: 'Georgia', size: 22 })],
    }),
    new Paragraph({
      spacing: { after: 220, line: 276 },
      children: [new TextRun({ text: openingNote, font: 'Georgia', size: 22 })],
    }),
  ];

  const groups = groupItemsByPageAndSection(filtered);
  let pointNumber = 0;

  for (const group of groups) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_1,
        spacing: { before: 240, after: 100 },
        children: [
          new TextRun({
            text: `${group.pageRef} — ${group.sectionHeading}`,
            bold: true,
            font: 'Georgia',
            size: 28,
            color: '12171D',
          }),
        ],
      }),
    );

    for (const item of group.items) {
      pointNumber += 1;
      const kindTag =
        item.kind === 'comment'
          ? 'Comment'
          : item.kind === 'insertion'
            ? 'Tracked Insertion'
            : 'Tracked Deletion';
      const actionLabel = formatActionTakenLabel(item);
      const authorResponse = buildDefaultAuthorResponse(item);

      children.push(
        new Paragraph({
          heading: HeadingLevel.HEADING_2,
          spacing: { before: 180, after: 60 },
          children: [
            new TextRun({
              text: `Point ${pointNumber} — ${kindTag} (${item.author}, ${item.pageRef})`,
              bold: true,
              font: 'Calibri',
              size: 22,
              color: '164E63',
            }),
          ],
        }),
      );

      if (item.anchorText.trim()) {
        children.push(
          new Paragraph({
            spacing: { after: 60 },
            children: [
              new TextRun({ text: 'Manuscript Excerpt: ', bold: true, font: 'Georgia', size: 21 }),
              new TextRun({
                text: `"${item.anchorText.trim()}"`,
                italics: true,
                font: 'Georgia',
                size: 21,
                color: '334155',
              }),
            ],
          }),
        );
      }

      children.push(
        new Paragraph({
          spacing: { before: 40, after: 80 },
          border: {
            left: { style: BorderStyle.SINGLE, size: 16, color: '164E63' },
          },
          shading: { type: ShadingType.CLEAR, fill: 'FAF9F6' },
          indent: { left: 200, right: 160 },
          children: [
            new TextRun({
              text: `Reviewer (${item.author}): `,
              bold: true,
              font: 'Georgia',
              size: 21,
            }),
            new TextRun({
              text: item.commentText.trim() || '(No comment text)',
              font: 'Georgia',
              size: 21,
            }),
          ],
        }),
      );

      children.push(
        new Paragraph({
          spacing: { after: 60 },
          children: [
            new TextRun({ text: 'Action Taken: ', bold: true, font: 'Georgia', size: 21 }),
            new TextRun({
              text: actionLabel,
              bold: true,
              font: 'Calibri',
              size: 21,
              color: '0F5132',
            }),
          ],
        }),
        new Paragraph({
          spacing: { after: 80, line: 276 },
          children: [
            new TextRun({ text: 'Author Response: ', bold: true, font: 'Georgia', size: 21 }),
            new TextRun({ text: authorResponse, font: 'Georgia', size: 21 }),
          ],
        }),
      );

      if (item.linkedEvidence.length > 0) {
        children.push(
          new Paragraph({
            spacing: { after: 40 },
            children: [
              new TextRun({
                text: 'Newly Added Supporting Evidence:',
                bold: true,
                font: 'Calibri',
                size: 20,
                color: '12171D',
              }),
            ],
          }),
        );
        for (const ev of item.linkedEvidence) {
          const pageBit = ev.page ? `, p. ${ev.page}` : '';
          children.push(
            new Paragraph({
              bullet: { level: 0 },
              spacing: { after: 40 },
              children: [
                new TextRun({
                  text: `${ev.citationLabel} — ${ev.title}${pageBit}: `,
                  bold: true,
                  font: 'Georgia',
                  size: 20,
                }),
                new TextRun({
                  text: `"${ev.excerpt.slice(0, 260)}"`,
                  italics: true,
                  font: 'Georgia',
                  size: 20,
                }),
              ],
            }),
          );
        }
      }

      children.push(
        new Paragraph({
          spacing: { after: 140 },
          children: [
            new TextRun({
              text: `Revised Location: ${item.sectionHeading || 'Manuscript'} (${item.pageRef})`,
              italics: true,
              font: 'Calibri',
              size: 19,
              color: '5A6472',
            }),
          ],
        }),
      );
    }
  }

  children.push(
    new Paragraph({
      spacing: { before: 240, after: 120, line: 276 },
      children: [new TextRun({ text: closingNote, font: 'Georgia', size: 22 })],
    }),
  );

  const doc = new Document({
    creator: 'Council Research Studio',
    title: `Point-by-Point Response Letter — ${manuscriptTitle}`,
    description: 'Point-by-point supervisor response letter generated by Council.',
    sections: [
      {
        properties: {
          page: {
            margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 },
          },
        },
        children,
      },
    ],
  });

  const buffer = await Packer.toBuffer(doc);
  const safeSlug = manuscriptTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'manuscript';

  return {
    buffer,
    filename: `response-letter-${safeSlug}.docx`,
    itemCount: filtered.length,
  };
}
