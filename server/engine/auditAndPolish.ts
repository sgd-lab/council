import type {
  CitationCheck,
  CouncilSession,
  EvidenceRecord,
  ManuscriptSection,
} from '../../src/council/types';
import {
  countMarkdownWords,
  validateSafeSlug,
} from '../../src/council/protocol';
import { sanitizeReportMarkdown } from '../../src/council/outputSanitizer';
import { runFullManuscriptClaimAudit } from '../epistemicEngine';
import { FAST_MODEL, nowIso } from './engineUtils';
import {
  callGeminiWithThinkingFallback,
  type ModelGenerationParams,
  type ModelGenerationResult,
} from './modelGateway';

export interface ReportAuditChunk {
  sectionSlug: string;
  text: string;
  citedIds: string[];
}

const AUDIT_MAX_CHUNK_CHARS = 7500;
const AUDIT_MAX_IDS_PER_CHUNK = 16;

const TRAILING_REFERENCE_HEADING_RE =
  /^#{2,3}\s+(?:\d{1,2}\.\s*)?(?:Grounded\s+Reference\s+Ledger|Reference\s+Ledger|References|Bibliography|Works\s+Cited|Sources(?:\s*\(\d+\))?)\s*$/i;

export function stripTrailingReferenceLedger(markdown: string): string {
  if (!markdown) return '';
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  let inFence = false;
  let lastRefHeadingIdx = -1;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (/^```/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (TRAILING_REFERENCE_HEADING_RE.test(trimmed)) {
      lastRefHeadingIdx = i;
    }
  }

  if (lastRefHeadingIdx === -1) {
    return markdown.trim();
  }

  // Ensure the matched reference heading is truly trailing: if any non-reference
  // content heading (# / ## / ###) follows it outside a code fence, keep the document intact.
  let afterFence = false;
  for (let i = lastRefHeadingIdx + 1; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (/^```/.test(trimmed)) {
      afterFence = !afterFence;
      continue;
    }
    if (afterFence) continue;
    if (/^#{1,3}\s+/.test(trimmed) && !TRAILING_REFERENCE_HEADING_RE.test(trimmed)) {
      return markdown.trim();
    }
  }

  let cutIdx = lastRefHeadingIdx;
  while (cutIdx > 0 && lines[cutIdx - 1].trim() === '') {
    cutIdx -= 1;
  }
  if (cutIdx > 0 && /^-{3,}$/.test(lines[cutIdx - 1].trim())) {
    cutIdx -= 1;
    while (cutIdx > 0 && lines[cutIdx - 1].trim() === '') {
      cutIdx -= 1;
    }
  }

  return lines.slice(0, cutIdx).join('\n').trim();
}

export function buildCitedOnlyReferenceLedger(
  markdown: string,
  evidence: EvidenceRecord[],
): string {
  if (!markdown || evidence.length === 0) return '';
  const body = stripTrailingReferenceLedger(markdown);
  const citedIds = extractCitedEvidenceIds(body);
  if (citedIds.length === 0) return '';

  const evidenceById = new Map<string, EvidenceRecord>();
  for (const ev of evidence) {
    if (!ev || ev.isRetracted || ev.tierBlocked) continue;
    evidenceById.set(ev.id.toLowerCase(), ev);
  }

  const lines: string[] = [];
  for (const id of citedIds) {
    const ev = evidenceById.get(id.toLowerCase());
    if (!ev) continue;
    const authors = ev.authors?.length ? ev.authors.slice(0, 3).join(', ') : '';
    const year = ev.publicationYear
      ? ` (${ev.publicationYear})`
      : ev.publishedDate
        ? ` (${ev.publishedDate})`
        : '';
    const venueStr = ev.venue ? ` · *${ev.venue}*` : '';
    const doiStr = ev.doi ? ` · DOI: https://doi.org/${ev.doi}` : '';
    lines.push(
      `- [${ev.id}] ${authors ? `${authors}${year} — ` : ''}"${ev.title}"${venueStr}${doiStr} — ${ev.url}`,
    );
  }

  if (lines.length === 0) return '';
  return `## References\n\n${lines.join('\n')}`;
}

export function applyCitedOnlyReferenceLedger(
  markdown: string,
  evidence: EvidenceRecord[],
): string {
  const body = stripTrailingReferenceLedger(markdown);
  const ledger = buildCitedOnlyReferenceLedger(body, evidence);
  if (!ledger) return body;
  return `${body}\n\n${ledger}`.trim();
}

export function polishAndVerifyReportMarkdown(
  markdown: string,
  evidenceCount: number,
  validEvidenceIds?: ReadonlySet<string>,
): string {
  let out = sanitizeReportMarkdown(markdown)
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^```(?:markdown|md)?\s*\n/i, '')
    .replace(/\n```\s*$/i, '')
    .trim();

  out = out.replace(
    /^(?:(?:here\s+is|below\s+is|certainly[,!]?|sure[,!]?|as\s+the\s+chief\s+(?:editor|analyst)|@[a-z0-9_-]+\s+\[done\])[^\n]*\n+)+(?=#\s)/i,
    '',
  );

  const codeFences: string[] = [];
  out = out.replace(/```[\s\S]*?```/g, (block) => {
    const idx = codeFences.length;
    codeFences.push(block);
    return `__COUNCIL_FENCE_${idx}__`;
  });
  const inlineCodes: string[] = [];
  out = out.replace(/`[^`\n]+`/g, (span) => {
    const idx = inlineCodes.length;
    inlineCodes.push(span);
    return `__COUNCIL_INLINE_${idx}__`;
  });

  out = out.replace(/\\\[([\s\S]+?)\\\]/g, (_m, inner: string) => `\n\n$$\n${inner.trim()}\n$$\n\n`);
  out = out.replace(/([^\n])\s*\$\$([^\n$]+?)\$\$/g, (_m, before: string, expr: string) => `${before}\n\n$$${expr}$$\n\n`);
  out = out.replace(/\$\$([^\n$]+?)\$\$\s*([^\n])/g, (_m, expr: string, after: string) => `$$${expr}$$\n\n${after}`);

  if (evidenceCount > 0 || (validEvidenceIds && validEvidenceIds.size > 0)) {
    const normalizedValidIds = validEvidenceIds
      ? new Set(Array.from(validEvidenceIds, (id) => id.trim().toLowerCase()))
      : null;
    out = out.replace(/\[(\s*ev-\d+(?:\s*[,;]\s*ev-\d+)*\s*)\]/gi, (_full, inner: string) => {
      const validIds = inner
        .split(/[,;]/)
        .map((tok) => tok.trim().toLowerCase())
        .filter((tok) => {
          const m = /^ev-(\d+)$/.exec(tok);
          if (!m) return false;
          if (normalizedValidIds) return normalizedValidIds.has(tok);
          const n = Number.parseInt(m[1], 10);
          return n >= 1 && n <= evidenceCount;
        });
      if (validIds.length === 0) return '';
      return `[${Array.from(new Set(validIds)).join(', ')}]`;
    });
    out = out.replace(/(?<![\]\w])\[(\d{1,3})\](?!\()/g, (full, numStr: string) => {
      const n = Number.parseInt(numStr, 10);
      if (n === 0) return full;
      if (normalizedValidIds) return normalizedValidIds.has(`ev-${n}`) ? full : '';
      return n >= 1 && n <= evidenceCount ? full : '';
    });
    out = out.replace(/[ \t]{2,}([.,;:])/g, '$1');
  }

  const lines = out.split('\n');
  const dedupedLines: string[] = [];
  let prevHeading = '';
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^#{1,3}\s+/.test(trimmed)) {
      const norm = trimmed.toLowerCase().replace(/\s+/g, ' ');
      if (norm === prevHeading) continue;
      prevHeading = norm;
    } else if (trimmed.length > 0) {
      prevHeading = '';
    }
    dedupedLines.push(line);
  }
  out = dedupedLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();

  out = out.replace(/__COUNCIL_INLINE_(\d+)__/g, (_m, idxStr: string) => inlineCodes[Number(idxStr)] ?? '');
  out = out.replace(/__COUNCIL_FENCE_(\d+)__/g, (_m, idxStr: string) => codeFences[Number(idxStr)] ?? '');
  return out;
}

function splitMarkdownOnH2(markdown: string): string[] {
  const lines = markdown.split('\n');
  const parts: string[] = [];
  let current: string[] = [];
  let activeFence: string | null = null;

  for (const line of lines) {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!activeFence) {
        activeFence = marker[0];
      } else if (marker[0] === activeFence && /^\s*(?:`{3,}|~{3,})\s*$/.test(line)) {
        activeFence = null;
      }
    }
    if (!activeFence && /^##\s+/.test(line) && current.length > 0) {
      parts.push(current.join('\n'));
      current = [line];
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) {
    parts.push(current.join('\n'));
  }
  return parts;
}

export function splitMarkdownIntoSections(
  markdown: string,
  owner: string,
  options?: { producingModel?: string; auditorModel?: string },
): ManuscriptSection[] {
  const parts = splitMarkdownOnH2(markdown);
  const sections: ManuscriptSection[] = [];
  const seenSlugs = new Set<string>();
  let order = 1;
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed.startsWith('## ')) continue;
    const firstLine = trimmed.split('\n')[0].trim();
    if (TRAILING_REFERENCE_HEADING_RE.test(firstLine)) continue;
    const headingLine = firstLine.replace(/^##\s+/, '').trim();
    const baseSlug = validateSafeSlug(headingLine) ?? `section-${order}`;
    let slug = baseSlug;
    if (seenSlugs.has(slug)) {
      let suffix = 2;
      while (seenSlugs.has(`${baseSlug}-${suffix}`)) suffix += 1;
      slug = `${baseSlug}-${suffix}`;
    }
    seenSlugs.add(slug);
    const evidenceIds = extractCitedEvidenceIds(trimmed);
    sections.push({
      slug,
      title: headingLine,
      owner,
      order,
      status: 'in_audit',
      content: trimmed,
      wordCount: countMarkdownWords(trimmed),
      evidenceIds,
      updatedAt: nowIso(),
      revision: 1,
      ...(options?.producingModel ? { producingModel: options.producingModel } : {}),
      ...(options?.auditorModel ? { auditorModel: options.auditorModel } : {}),
    });
    order += 1;
  }
  return sections;
}

export function computeSectionStatusFromChecks(
  section: ManuscriptSection,
  checks: CitationCheck[],
): ManuscriptSection['status'] {
  const secChecks = checks.filter(
    (c) =>
      c.sectionSlug === section.slug ||
      (!c.sectionSlug && section.evidenceIds.includes(c.evidenceId)),
  );
  if (secChecks.length === 0) {
    return section.evidenceIds.length === 0 ? 'verified' : 'in_audit';
  }
  const hasUnverifiedOrFlagged = secChecks.some(
    (c) =>
      c.verdict === 'unsupported' ||
      c.verdict === 'contradicted' ||
      c.verdict === 'unaudited' ||
      c.verdict === 'pending',
  );
  return hasUnverifiedOrFlagged ? 'in_audit' : 'verified';
}

export function extractCitedEvidenceIds(text: string): string[] {
  const seen = new Set<string>();
  const bracketRe = /\[(\s*ev-\d+(?:\s*[,;]\s*ev-\d+)*\s*)\]/gi;
  let match: RegExpExecArray | null;
  while ((match = bracketRe.exec(text)) !== null) {
    const inner = match[1];
    const parts = inner.split(/[,;]/);
    for (const part of parts) {
      const normalized = part.trim().toLowerCase();
      if (/^ev-\d+$/.test(normalized)) {
        seen.add(normalized);
      }
    }
  }
  return Array.from(seen);
}

export function splitReportIntoAuditChunks(reportMarkdown: string): ReportAuditChunk[] {
  const rawParts = splitMarkdownOnH2(reportMarkdown)
    .map((p) => p.trim())
    .filter(Boolean);

  const nonRefParts = rawParts.filter((part) => {
    const firstLine = (part.split('\n')[0] ?? '').trim();
    return !TRAILING_REFERENCE_HEADING_RE.test(firstLine);
  });
  const candidateParts = nonRefParts.length > 0 ? nonRefParts : rawParts;

  const chunks: ReportAuditChunk[] = [];
  const seenSlugs = new Set<string>();

  for (const part of candidateParts) {
    const firstLine = part.split('\n')[0] ?? '';
    const headingMatch = firstLine.match(/^##\s+(.+)$/);
    const baseSlug = headingMatch
      ? (validateSafeSlug(headingMatch[1]) ?? 'report')
      : 'executive-summary';
    let sectionSlug = baseSlug;
    if (seenSlugs.has(sectionSlug)) {
      let suffix = 2;
      while (seenSlugs.has(`${baseSlug}-${suffix}`)) suffix += 1;
      sectionSlug = `${baseSlug}-${suffix}`;
    }
    seenSlugs.add(sectionSlug);

    const partIds = extractCitedEvidenceIds(part);
    if (partIds.length === 0) continue;

    if (part.length <= AUDIT_MAX_CHUNK_CHARS && partIds.length <= AUDIT_MAX_IDS_PER_CHUNK) {
      chunks.push({ sectionSlug, text: part, citedIds: partIds });
      continue;
    }

    const paragraphs = part.split(/\n{2,}/).filter((p) => p.trim().length > 0);
    let currentParas: string[] = [];
    let currentLen = 0;
    let currentIds = new Set<string>();

    const flushCurrent = () => {
      if (currentParas.length === 0) return;
      const chunkText = currentParas.join('\n\n');
      const ids = Array.from(currentIds);
      if (ids.length > 0) {
        if (ids.length <= AUDIT_MAX_IDS_PER_CHUNK) {
          chunks.push({ sectionSlug, text: chunkText, citedIds: ids });
        } else {
          for (let i = 0; i < ids.length; i += AUDIT_MAX_IDS_PER_CHUNK) {
            const sliceIds = ids.slice(i, i + AUDIT_MAX_IDS_PER_CHUNK);
            const sliceSet = new Set(sliceIds);
            const relevantParas = currentParas.filter((p) =>
              extractCitedEvidenceIds(p).some((id) => sliceSet.has(id)),
            );
            const sliceText = (relevantParas.length > 0 ? relevantParas.join('\n\n') : chunkText).slice(
              0,
              AUDIT_MAX_CHUNK_CHARS,
            );
            chunks.push({
              sectionSlug,
              text: sliceText,
              citedIds: sliceIds,
            });
          }
        }
      }
      currentParas = [];
      currentLen = 0;
      currentIds = new Set<string>();
    };

    for (const para of paragraphs) {
      const paraIds = extractCitedEvidenceIds(para);
      const mergedIds = new Set(currentIds);
      for (const id of paraIds) mergedIds.add(id);

      const wouldOverflowChars = currentLen > 0 && currentLen + para.length + 2 > AUDIT_MAX_CHUNK_CHARS;
      const wouldOverflowIds = currentIds.size > 0 && mergedIds.size > AUDIT_MAX_IDS_PER_CHUNK;

      if (wouldOverflowChars || wouldOverflowIds) {
        flushCurrent();
      }

      if (para.length > AUDIT_MAX_CHUNK_CHARS) {
        for (let offset = 0; offset < para.length; offset += AUDIT_MAX_CHUNK_CHARS) {
          const slice = para.slice(offset, offset + AUDIT_MAX_CHUNK_CHARS);
          const sliceIds = extractCitedEvidenceIds(slice);
          if (sliceIds.length === 0) continue;
          for (let i = 0; i < sliceIds.length; i += AUDIT_MAX_IDS_PER_CHUNK) {
            chunks.push({
              sectionSlug,
              text: slice,
              citedIds: sliceIds.slice(i, i + AUDIT_MAX_IDS_PER_CHUNK),
            });
          }
        }
      } else {
        currentParas.push(para);
        currentLen += para.length + 2;
        for (const id of paraIds) currentIds.add(id);
      }
    }
    flushCurrent();
  }

  return chunks;
}

export async function runAdversarialCitationAudit(params: {
  session: CouncilSession;
  reportMarkdown: string;
  auditorName: string;
  auditorModel?: string;
  producingModel?: string;
  signal: AbortSignal;
  callModel?: (p: ModelGenerationParams) => Promise<ModelGenerationResult>;
}): Promise<{
  checks: CitationCheck[];
  thinkingText?: string;
  durationMs: number;
  usedModel: string;
}> {
  const preferredModel = params.auditorModel || FAST_MODEL;
  const baseCaller = params.callModel ?? callGeminiWithThinkingFallback;
  const result = await runFullManuscriptClaimAudit({
    markdown: params.reportMarkdown,
    evidence: params.session.evidence,
    model: preferredModel,
    auditorName: params.auditorName,
    producingModel: params.producingModel ?? params.session.report?.producingModel,
    auditorModel: preferredModel,
    signal: params.signal,
    blockTier4Sources: Boolean(params.session.blockTier4Sources),
    boardSeq: params.session.boardSeq + 1,
    callModel: async (p) => {
      const res = await baseCaller({
        ...p,
        isSubAgent: true,
      });
      return {
        text: res.text,
        usedModel: res.usedModel,
        durationMs: res.durationMs,
        thinkingText: res.thinkingText,
      };
    },
  });

  return {
    checks: result.checks,
    ...(result.thinkingText ? { thinkingText: result.thinkingText } : {}),
    durationMs: result.durationMs,
    usedModel: result.usedModel,
  };
}
