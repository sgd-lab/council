import type {
  CitationCheck,
  CouncilSession,
  ManuscriptSection,
} from '../../src/council/types';
import {
  countMarkdownWords,
  validateSafeSlug,
} from '../../src/council/protocol';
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

export function polishAndVerifyReportMarkdown(
  markdown: string,
  evidenceCount: number,
): string {
  let out = markdown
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

  out = out.replace(/\\\[([\s\S]+?)\\\]/g, (_m, inner: string) => `\n\n$$\n${inner.trim()}\n$$\n\n`);
  out = out.replace(/([^\n])\s*\$\$([^\n$]+?)\$\$/g, '$1\n\n$$$2$$\n\n');
  out = out.replace(/\$\$([^\n$]+?)\$\$\s*([^\n])/g, '$$$1$$\n\n$2');

  if (evidenceCount > 0) {
    out = out.replace(/\[(\s*ev-\d+(?:\s*[,;]\s*ev-\d+)*\s*)\]/gi, (_full, inner: string) => {
      const validIds = inner
        .split(/[,;]/)
        .map((tok) => tok.trim().toLowerCase())
        .filter((tok) => {
          const m = /^ev-(\d+)$/.exec(tok);
          if (!m) return false;
          const n = Number.parseInt(m[1], 10);
          return n >= 1 && n <= evidenceCount;
        });
      if (validIds.length === 0) return '';
      return `[${Array.from(new Set(validIds)).join(', ')}]`;
    });
    out = out.replace(/(?<!\])\[(\d{1,3})\](?!\()/g, (full, numStr: string) => {
      const n = Number.parseInt(numStr, 10);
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

  out = out.replace(/__COUNCIL_FENCE_(\d+)__/g, (_m, idxStr: string) => codeFences[Number(idxStr)] ?? '');
  return out;
}

export function splitMarkdownIntoSections(markdown: string, owner: string): ManuscriptSection[] {
  const parts = markdown.split(/\n(?=##\s+)/);
  const sections: ManuscriptSection[] = [];
  let order = 1;
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed.startsWith('## ')) continue;
    const headingLine = trimmed.split('\n')[0].replace(/^##\s+/, '').trim();
    if (/reference ledger|references|sources/i.test(headingLine)) continue;
    const slug = validateSafeSlug(headingLine) ?? `section-${order}`;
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
    (c) => c.sectionSlug === section.slug || section.evidenceIds.includes(c.evidenceId),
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
  const rawParts = reportMarkdown
    .split(/\n(?=##\s+)/)
    .map((p) => p.trim())
    .filter(Boolean);

  const nonRefParts = rawParts.filter((part) => {
    const firstLine = part.split('\n')[0] ?? '';
    return !/^##\s+(?:grounded\s+)?(?:reference\s+ledger|references|sources)\b/i.test(firstLine);
  });
  const candidateParts = nonRefParts.length > 0 ? nonRefParts : rawParts;

  const chunks: ReportAuditChunk[] = [];

  for (const part of candidateParts) {
    const firstLine = part.split('\n')[0] ?? '';
    const headingMatch = firstLine.match(/^##\s+(.+)$/);
    const sectionSlug = headingMatch
      ? (validateSafeSlug(headingMatch[1]) ?? 'report')
      : 'executive-summary';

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
            chunks.push({
              sectionSlug,
              text: chunkText.slice(0, AUDIT_MAX_CHUNK_CHARS),
              citedIds: ids.slice(i, i + AUDIT_MAX_IDS_PER_CHUNK),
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
