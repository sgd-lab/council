import { isSafeExternalUrl } from './protocol';

export interface ManuscriptReferencesSplit {
  bodyMarkdown: string;
  referencesMarkdown: string;
  referencesHeading: string;
  referenceCount: number;
}

const REFERENCE_HEADING_RE =
  /^(#{2,3})\s+(?:\d{1,2}\.\s*)?(grounded\s+reference\s+ledger|reference\s+ledger|references(?:\s*&\s*grounded\s+sources)?|bibliography|works\s+cited|sources)(?:\s*\(\d+\))?\s*$/i;

const HORIZONTAL_RULE_RE = /^\s*(?:---+|\*\*\*+|___+)\s*$/;
const FENCE_RE = /^\s*(`{3,}|~{3,})/;
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*$/;
const REFERENCE_ENTRY_LINE_RE =
  /^\s*(?:[-*+]\s+\S|\d+[.)]\s+\S|\[\d+\]\s+\S|\[ev-\d+\]\s+\S)/i;

interface ScannedHeading {
  lineIndex: number;
  level: number;
  rawLine: string;
  isReferenceHeading: boolean;
}

function countReferenceEntries(referencesMarkdown: string, headingLineOffset: number): number {
  const lines = referencesMarkdown.replace(/\r\n/g, '\n').split('\n').slice(headingLineOffset + 1);
  let listCount = 0;
  let paragraphCount = 0;
  let inParagraph = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || HORIZONTAL_RULE_RE.test(trimmed) || HEADING_RE.test(trimmed)) {
      inParagraph = false;
      continue;
    }
    if (REFERENCE_ENTRY_LINE_RE.test(line)) {
      listCount += 1;
    }
    if (!inParagraph) {
      paragraphCount += 1;
      inParagraph = true;
    }
  }

  return listCount > 0 ? listCount : paragraphCount;
}

export function splitManuscriptReferences(markdown: string): ManuscriptReferencesSplit {
  if (!markdown) {
    return {
      bodyMarkdown: '',
      referencesMarkdown: '',
      referencesHeading: '',
      referenceCount: 0,
    };
  }

  const normalized = markdown.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const headings: ScannedHeading[] = [];
  let activeFenceChar: string | null = null;
  let activeFenceLen = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fenceMatch = line.match(FENCE_RE);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!activeFenceChar) {
        activeFenceChar = marker[0];
        activeFenceLen = marker.length;
      } else if (marker[0] === activeFenceChar && marker.length >= activeFenceLen) {
        activeFenceChar = null;
        activeFenceLen = 0;
      }
      continue;
    }
    if (activeFenceChar) continue;

    const headingMatch = line.match(HEADING_RE);
    if (headingMatch) {
      headings.push({
        lineIndex: i,
        level: headingMatch[1].length,
        rawLine: line.trim(),
        isReferenceHeading: REFERENCE_HEADING_RE.test(line.trim()),
      });
    }
  }

  let targetHeading: ScannedHeading | null = null;

  for (let i = headings.length - 1; i >= 0; i -= 1) {
    const candidate = headings[i];
    if (!candidate.isReferenceHeading) continue;

    const hasBlockingFollowingHeading = headings.slice(i + 1).some((later) => {
      if (candidate.level === 2) {
        return later.level <= 2 && !later.isReferenceHeading;
      }
      return later.level <= 3 && !later.isReferenceHeading;
    });

    if (!hasBlockingFollowingHeading) {
      targetHeading = candidate;
    } else if (targetHeading) {
      break;
    }
  }

  if (!targetHeading) {
    return {
      bodyMarkdown: markdown,
      referencesMarkdown: '',
      referencesHeading: '',
      referenceCount: 0,
    };
  }

  let splitLineIndex = targetHeading.lineIndex;
  let probe = splitLineIndex - 1;
  while (probe >= 0 && lines[probe].trim() === '') {
    probe -= 1;
  }
  if (probe >= 0 && HORIZONTAL_RULE_RE.test(lines[probe])) {
    splitLineIndex = probe;
  }

  const bodyLines = lines.slice(0, splitLineIndex);
  while (bodyLines.length > 0 && bodyLines[bodyLines.length - 1].trim() === '') {
    bodyLines.pop();
  }

  const referenceLines = lines.slice(splitLineIndex);
  const bodyMarkdown = bodyLines.join('\n');
  const referencesMarkdown = referenceLines.join('\n');
  const headingLineOffset = targetHeading.lineIndex - splitLineIndex;
  const referenceCount = countReferenceEntries(referencesMarkdown, headingLineOffset);

  return {
    bodyMarkdown,
    referencesMarkdown,
    referencesHeading: targetHeading.rawLine,
    referenceCount,
  };
}

export function stripManuscriptReferences(markdown: string): string {
  return splitManuscriptReferences(markdown).bodyMarkdown;
}

export function mergeManuscriptWithReferences(
  bodyMarkdown: string,
  referencesMarkdown: string,
): string {
  if (!referencesMarkdown.trim()) {
    return bodyMarkdown;
  }
  const cleanRefs = referencesMarkdown.replace(/^(?:\r?\n)+/, '');
  if (!bodyMarkdown.trim()) {
    return cleanRefs;
  }
  const cleanBody = bodyMarkdown.replace(/(?:\r?\n)+$/, '');
  return `${cleanBody}\n\n${cleanRefs}`;
}

/**
 * Normalizes a source URL or DOI into a safe external http(s) URL suitable for
 * opening in a new browser tab. Returns null for unsafe or empty targets.
 */
export function resolveExternalSourceUrl(
  rawUrl?: string | null,
  rawDoi?: string | null,
): string | null {
  const candidates: string[] = [];
  const trimmedUrl = (rawUrl ?? '').trim();
  if (trimmedUrl) {
    if (/^https?:\/\//i.test(trimmedUrl)) {
      candidates.push(trimmedUrl);
    } else if (/^www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+/i.test(trimmedUrl)) {
      candidates.push(`https://${trimmedUrl}`);
    } else if (/^(?:doi:\s*)?10\.\d{4,9}\/\S+/i.test(trimmedUrl)) {
      const cleanDoi = trimmedUrl.replace(/^doi:\s*/i, '').replace(/[.,;)\]]+$/, '');
      candidates.push(`https://doi.org/${cleanDoi}`);
    }
  }

  const trimmedDoi = (rawDoi ?? '').trim();
  if (trimmedDoi) {
    const cleanDoi = trimmedDoi
      .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
      .replace(/^doi:\s*/i, '')
      .replace(/[.,;)\]]+$/, '');
    if (/^10\.\d{4,9}\/\S+/.test(cleanDoi)) {
      candidates.push(`https://doi.org/${cleanDoi}`);
    }
  }

  for (const candidate of candidates) {
    if (isSafeExternalUrl(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Opens a validated external URL in a new browser tab using a real anchor
 * element click (works inside editable ProseMirror surfaces without window.open).
 */
export function openExternalUrlInNewTab(rawUrl: string): boolean {
  const safeUrl = resolveExternalSourceUrl(rawUrl);
  if (!safeUrl || typeof document === 'undefined') return false;
  const anchor = document.createElement('a');
  anchor.href = safeUrl;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  return true;
}

