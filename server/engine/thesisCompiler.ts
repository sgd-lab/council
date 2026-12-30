import crypto from 'node:crypto';
import type { Paragraph, Table, TableRow } from 'docx';
import type {
  CslStyleId,
  EvidenceRecord,
  ThesisExportFormat,
  ThesisExportOptions,
  ThesisFrontmatter,
} from '../../src/council/types';
import {
  formatBibliography,
  formatInlineCitationsInMarkdown,
  normalizeCslStyle,
  type FormattedBibliographyItem,
} from '../../src/council/cslFormatter';
import { scanManuscriptCitationOrder } from '../../src/council/liveCitationMap';
import { stripManuscriptReferences } from '../../src/council/referenceVisibility';
import { FastCoalescingCache } from '../fastCache';
import { normalizeDoiForMatch, normalizeTitleForMatch } from './libraryDeduplicator';
import {
  resolveScholarlyCrossRefsInMarkdown,
  splitFootnoteDefinitions,
} from '../../src/council/scholarlyNodes';

type DocxModule = typeof import('docx');
let docxModulePromise: Promise<DocxModule> | null = null;
const getDocxModule = (): Promise<DocxModule> => (docxModulePromise ??= import('docx'));

export interface ThesisChapterInput {
  chapterId?: string;
  sessionId: string;
  title: string;
  markdown: string;
  evidence: EvidenceRecord[];
}

export interface CompiledThesisChapter {
  chapterNumber: number;
  chapterId?: string;
  sessionId: string;
  title: string;
  displayHeading: string;
  wordCount: number;
  citedCount: number;
  figureCount: number;
  tableCount: number;
  sections: Array<{
    level: number;
    number: string;
    title: string;
    anchor: string;
  }>;
  remappedMarkdown: string;
}

export interface CompiledThesisBundle {
  contentHash: string;
  frontmatter: ThesisFrontmatter;
  cslStyle: CslStyleId;
  chapters: CompiledThesisChapter[];
  unifiedEvidence: EvidenceRecord[];
  citedOrder: string[];
  bibliography: FormattedBibliographyItem[];
  totalWordCount: number;
  totalFigureCount: number;
  totalTableCount: number;
  uniqueCitationCount: number;
  deduplicatedCount: number;
  warnings: string[];
}

export interface ThesisPreflightSummary {
  contentHash: string;
  chapterCount: number;
  totalWordCount: number;
  uniqueCitationCount: number;
  deduplicatedCount: number;
  totalFigureCount: number;
  totalTableCount: number;
  warnings: string[];
  chapters: Array<{
    chapterNumber: number;
    chapterId?: string;
    sessionId: string;
    title: string;
    wordCount: number;
    citedCount: number;
    sectionCount: number;
  }>;
}

export interface CompiledThesisArtifact {
  format: ThesisExportFormat;
  filename: string;
  contentType: string;
  buffer: Buffer;
  summary: ThesisPreflightSummary;
}

const THESIS_CACHE_VERSION = 'thesis-v1';

const thesisPreviewCache = new FastCoalescingCache<CompiledThesisBundle>({
  maxEntries: 32,
  maxBytes: 8 * 1024 * 1024,
  ttlMs: 30_000,
});

export function clearThesisCompilerCache(): void {
  thesisPreviewCache.clear();
}

export function safeThesisSlug(raw: string): string {
  return (
    raw
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 56) || 'thesis-manuscript'
  );
}

function countWords(text: string): number {
  const cleaned = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[ev-\d+(?:\s*,\s*ev-\d+)*\]/g, ' ')
    .replace(/[#>*_`[\]()|]/g, ' ')
    .trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

function canonicalEvidenceKey(ev: EvidenceRecord): string {
  if (ev.vaultDocId?.trim()) {
    return `vault:${ev.vaultDocId.trim()}`;
  }
  const doi = normalizeDoiForMatch(ev.doi);
  if (doi) {
    return `doi:${doi}`;
  }
  const arxiv = ev.arxivId?.trim().toLowerCase().replace(/^arxiv:/i, '');
  if (arxiv) {
    return `arxiv:${arxiv}`;
  }
  const pmid = ev.pmid?.trim().replace(/[^0-9]/g, '');
  if (pmid) {
    return `pmid:${pmid}`;
  }
  const cleanUrl = ev.url?.trim().toLowerCase().replace(/\/+$/, '');
  if (cleanUrl && /^https?:\/\//.test(cleanUrl)) {
    return `url:${cleanUrl}`;
  }
  const normTitle = normalizeTitleForMatch(ev.title || '');
  const year = ev.publicationYear || ev.publishedDate?.match(/\b(19|20)\d{2}\b/)?.[0] || '';
  if (normTitle.length >= 12) {
    return `title:${normTitle}:${year}`;
  }
  return `raw:${ev.id}:${normTitle}`;
}

function mergeEvidenceRecords(existing: EvidenceRecord, incoming: EvidenceRecord): EvidenceRecord {
  const existingAuthors = existing.authors ?? [];
  const incomingAuthors = incoming.authors ?? [];
  return {
    ...existing,
    title:
      incoming.title && incoming.title.trim().length > existing.title.trim().length
        ? incoming.title.trim()
        : existing.title,
    authors: incomingAuthors.length > existingAuthors.length ? [...incomingAuthors] : existing.authors,
    venue: existing.venue || incoming.venue,
    doi: existing.doi || incoming.doi,
    arxivId: existing.arxivId || incoming.arxivId,
    pmid: existing.pmid || incoming.pmid,
    publishedDate: existing.publishedDate || incoming.publishedDate,
    publicationYear: existing.publicationYear || incoming.publicationYear,
    vaultDocId: existing.vaultDocId || incoming.vaultDocId,
    rawSnippet:
      (incoming.rawSnippet?.length ?? 0) > (existing.rawSnippet?.length ?? 0)
        ? incoming.rawSnippet
        : existing.rawSnippet,
  };
}

/**
 * Strips any chapter-level trailing References / Works Cited / Bibliography block
 * so the compiled thesis emits one unified bibliography at the end.
 */
function stripChapterTrailingBibliography(markdown: string): string {
  let text = stripManuscriptReferences(markdown || '').replace(/\r\n/g, '\n').trim();
  text = text
    .replace(/\n{0,2}^##\s+(?:References|Works Cited|Bibliography)\s*$[\s\S]*$/im, '')
    .trim();
  return text;
}

/**
 * Strips a redundant leading H1 matching the chapter title so chapter headings don't duplicate.
 */
function stripRedundantLeadingH1(markdown: string, chapterTitle: string): string {
  const lines = markdown.split('\n');
  let firstNonEmpty = 0;
  while (firstNonEmpty < lines.length && !lines[firstNonEmpty]!.trim()) {
    firstNonEmpty += 1;
  }
  const firstLine = lines[firstNonEmpty]?.trim() ?? '';
  const h1Match = firstLine.match(/^#\s+(.+)$/);
  if (!h1Match) return markdown.trim();
  const h1Norm = normalizeTitleForMatch(h1Match[1]!);
  const titleNorm = normalizeTitleForMatch(chapterTitle);
  if (!h1Norm || h1Norm === titleNorm || h1Norm.includes(titleNorm) || titleNorm.includes(h1Norm)) {
    return lines.slice(firstNonEmpty + 1).join('\n').trim();
  }
  // Demote other H1 lines inside chapter body to H2 so chapters stay top-level
  return lines
    .map((line) => (line.startsWith('# ') ? `#${line}` : line))
    .join('\n')
    .trim();
}

const CITATION_BRACKET_RE = /\[((?:ev-\d+)(?:\s*,\s*ev-\d+)*)\]/g;

function remapCitationIdsInMarkdown(markdown: string, localToGlobal: Map<string, string>): string {
  if (localToGlobal.size === 0 || !markdown.includes('ev-')) return markdown;
  const lines = markdown.split('\n');
  let inFence = false;
  const out: string[] = [];

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      inFence = !inFence;
      out.push(line);
      continue;
    }
    if (inFence || !line.includes('ev-')) {
      out.push(line);
      continue;
    }
    out.push(
      line.replace(CITATION_BRACKET_RE, (_full, inner: string) => {
        const mapped = inner
          .split(',')
          .map((tok) => {
            const clean = tok.trim();
            return localToGlobal.get(clean) ?? clean;
          })
          .filter(Boolean);
        // Deduplicate within the same bracket while preserving order
        const unique = Array.from(new Set(mapped));
        return `[${unique.join(', ')}]`;
      }),
    );
  }

  return out.join('\n');
}

function numberSectionsAndCountObjects(
  markdown: string,
  chapterNumber: number,
  numberSections: boolean,
  counters: { figure: number; table: number },
): {
  markdown: string;
  sections: Array<{ level: number; number: string; title: string; anchor: string }>;
  figureCount: number;
  tableCount: number;
} {
  const lines = markdown.split('\n');
  let inFence = false;
  let secH2 = 0;
  let secH3 = 0;
  let chapterFigures = 0;
  let chapterTables = 0;
  const sections: Array<{ level: number; number: string; title: string; anchor: string }> = [];
  const out: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (trimmed.startsWith('```')) {
      inFence = !inFence;
      out.push(line);
      continue;
    }
    if (inFence) {
      out.push(line);
      continue;
    }

    // Count GFM tables (header row + separator row)
    if (
      trimmed.startsWith('|') &&
      i + 1 < lines.length &&
      /^\|[\s:|-]+\|$/.test(lines[i + 1]!.trim())
    ) {
      chapterTables += 1;
      counters.table += 1;
    }
    // Count markdown images, figure directives, or standalone "Figure N:" captions
    const prevTrimmed = i > 0 ? lines[i - 1]!.trim() : '';
    const prevWasImage = /^!\[[^\]]*\]\([^)]+\)/.test(prevTrimmed);
    if (
      /^!\[[^\]]*\]\([^)]+\)/.test(trimmed) ||
      /^:::\s*(?:figure|visual)/i.test(trimmed) ||
      (!prevWasImage && /^(?:\*\*)?Figure\s+\d+\s*[:.]/i.test(trimmed))
    ) {
      chapterFigures += 1;
      counters.figure += 1;
    }

    const h2 = line.match(/^##\s+(.+)$/);
    if (h2) {
      secH2 += 1;
      secH3 = 0;
      const cleanTitle = h2[1]!.trim().replace(/^\d+(?:\.\d+)*\.?\s+/, '');
      const num = `${chapterNumber}.${secH2}`;
      const display = numberSections ? `${num} ${cleanTitle}` : cleanTitle;
      sections.push({
        level: 2,
        number: num,
        title: cleanTitle,
        anchor: safeThesisSlug(`ch-${chapterNumber}-${num}-${cleanTitle}`),
      });
      out.push(`## ${display}`);
      continue;
    }

    const h3 = line.match(/^###\s+(.+)$/);
    if (h3) {
      secH3 += 1;
      const cleanTitle = h3[1]!.trim().replace(/^\d+(?:\.\d+)*\.?\s+/, '');
      const num = `${chapterNumber}.${Math.max(1, secH2)}.${secH3}`;
      const display = numberSections ? `${num} ${cleanTitle}` : cleanTitle;
      sections.push({
        level: 3,
        number: num,
        title: cleanTitle,
        anchor: safeThesisSlug(`ch-${chapterNumber}-${num}-${cleanTitle}`),
      });
      out.push(`### ${display}`);
      continue;
    }

    out.push(line);
  }

  return {
    markdown: out.join('\n'),
    sections,
    figureCount: chapterFigures,
    tableCount: chapterTables,
  };
}

export function computeThesisContentHash(
  frontmatter: ThesisFrontmatter,
  chapters: readonly ThesisChapterInput[],
  options: ThesisExportOptions,
): string {
  const hash = crypto.createHash('sha256');
  hash.update(THESIS_CACHE_VERSION);
  hash.update(JSON.stringify(frontmatter));
  hash.update(JSON.stringify(options));
  for (const ch of chapters) {
    hash.update('|');
    hash.update(ch.sessionId);
    hash.update(':');
    hash.update(ch.title);
    hash.update(':');
    hash.update(ch.markdown);
    hash.update(':');
    hash.update(String(ch.evidence.length));
    for (const ev of ch.evidence) {
      hash.update(ev.id);
      hash.update(ev.title);
      hash.update(ev.doi ?? '');
      hash.update(ev.vaultDocId ?? '');
    }
  }
  return hash.digest('hex');
}

export function compileWholeThesisBundle(
  frontmatterInput: ThesisFrontmatter,
  chaptersInput: readonly ThesisChapterInput[],
  optionsInput: Partial<ThesisExportOptions> = {},
): CompiledThesisBundle {
  const frontmatter: ThesisFrontmatter = {
    title: frontmatterInput.title.trim() || 'Untitled Thesis',
    subtitle: frontmatterInput.subtitle?.trim() || '',
    author: frontmatterInput.author?.trim() || '',
    institution: frontmatterInput.institution?.trim() || '',
    department: frontmatterInput.department?.trim() || '',
    degree: frontmatterInput.degree?.trim() || '',
    date: frontmatterInput.date?.trim() || new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' }),
    abstract: frontmatterInput.abstract?.trim() || '',
    dedication: frontmatterInput.dedication?.trim() || '',
  };

  const options: ThesisExportOptions = {
    format: optionsInput.format ?? 'docx',
    cslStyle: normalizeCslStyle(optionsInput.cslStyle, 'apa'),
    includeTitlePage: optionsInput.includeTitlePage !== false,
    includeTableOfContents: optionsInput.includeTableOfContents !== false,
    numberChapters: optionsInput.numberChapters !== false,
    numberSections: optionsInput.numberSections !== false,
    includeBibliography: optionsInput.includeBibliography !== false,
    pageBreakBetweenChapters: optionsInput.pageBreakBetweenChapters !== false,
  };

  const contentHash = computeThesisContentHash(frontmatter, chaptersInput, options);
  const cached = thesisPreviewCache.get(contentHash);
  if (cached) return cached;

  const warnings: string[] = [];
  const keyToGlobalId = new Map<string, string>();
  const globalEvidenceById = new Map<string, EvidenceRecord>();
  let rawEvidenceTotal = 0;
  let deduplicatedCount = 0;

  const counters = { figure: 0, table: 0 };
  const compiledChapters: CompiledThesisChapter[] = [];

  for (let idx = 0; idx < chaptersInput.length; idx += 1) {
    const ch = chaptersInput[idx]!;
    const chapterNumber = idx + 1;
    const localToGlobal = new Map<string, string>();

    for (const ev of ch.evidence ?? []) {
      if (ev.isRetracted) continue;
      rawEvidenceTotal += 1;
      const key = canonicalEvidenceKey(ev);
      const existingGlobalId = keyToGlobalId.get(key);
      if (existingGlobalId) {
        localToGlobal.set(ev.id, existingGlobalId);
        deduplicatedCount += 1;
        const existing = globalEvidenceById.get(existingGlobalId)!;
        globalEvidenceById.set(existingGlobalId, mergeEvidenceRecords(existing, ev));
      } else {
        const nextGlobalId = `ev-${globalEvidenceById.size + 1}`;
        keyToGlobalId.set(key, nextGlobalId);
        localToGlobal.set(ev.id, nextGlobalId);
        globalEvidenceById.set(nextGlobalId, { ...ev, id: nextGlobalId });
      }
    }

    const stripped = stripChapterTrailingBibliography(ch.markdown);
    const bodyWithoutDupH1 = stripRedundantLeadingH1(stripped, ch.title);
    const resolvedCrossRefs = resolveScholarlyCrossRefsInMarkdown(bodyWithoutDupH1);
    const remapped = remapCitationIdsInMarkdown(resolvedCrossRefs, localToGlobal);
    const numbered = numberSectionsAndCountObjects(
      remapped,
      chapterNumber,
      options.numberSections,
      counters,
    );

    const chapterWords = countWords(numbered.markdown);
    if (chapterWords === 0) {
      warnings.push(`Chapter ${chapterNumber} (“${ch.title}”) currently has no body text.`);
    }

    const cleanChapterTitle = ch.title.trim().replace(/^chapter\s+\d+\s*[:.-]\s*/i, '') || `Chapter ${chapterNumber}`;
    const displayHeading = options.numberChapters
      ? `Chapter ${chapterNumber}: ${cleanChapterTitle}`
      : cleanChapterTitle;

    const chapterCitedIds = scanManuscriptCitationOrder(numbered.markdown);

    compiledChapters.push({
      chapterNumber,
      chapterId: ch.chapterId,
      sessionId: ch.sessionId,
      title: cleanChapterTitle,
      displayHeading,
      wordCount: chapterWords,
      citedCount: chapterCitedIds.length,
      figureCount: numbered.figureCount,
      tableCount: numbered.tableCount,
      sections: numbered.sections,
      remappedMarkdown: numbered.markdown,
    });
  }

  const unifiedEvidence = Array.from(globalEvidenceById.values());
  const combinedRawMarkdown = compiledChapters.map((c) => c.remappedMarkdown).join('\n\n');
  const citedOrder = scanManuscriptCitationOrder(combinedRawMarkdown);

  // Only include actually cited evidence in the bibliography (or fallback to all evidence if none cited inline)
  const citedSet = new Set(citedOrder);
  const bibEvidence =
    citedSet.size > 0
      ? unifiedEvidence.filter((e) => citedSet.has(e.id))
      : unifiedEvidence;

  const bibliography = options.includeBibliography
    ? formatBibliography(bibEvidence, options.cslStyle, citedOrder)
    : [];

  if (rawEvidenceTotal > 0 && citedSet.size === 0) {
    warnings.push(
      'No inline citations were detected; all linked project references will appear in the unified bibliography.',
    );
  }

  const totalWordCount = compiledChapters.reduce((sum, ch) => sum + ch.wordCount, 0);

  const bundle: CompiledThesisBundle = {
    contentHash,
    frontmatter,
    cslStyle: options.cslStyle,
    chapters: compiledChapters,
    unifiedEvidence,
    citedOrder,
    bibliography,
    totalWordCount,
    totalFigureCount: counters.figure,
    totalTableCount: counters.table,
    uniqueCitationCount: bibliography.length,
    deduplicatedCount,
    warnings,
  };

  thesisPreviewCache.set(contentHash, bundle);
  return bundle;
}

export function toThesisPreflightSummary(bundle: CompiledThesisBundle): ThesisPreflightSummary {
  return {
    contentHash: bundle.contentHash,
    chapterCount: bundle.chapters.length,
    totalWordCount: bundle.totalWordCount,
    uniqueCitationCount: bundle.uniqueCitationCount,
    deduplicatedCount: bundle.deduplicatedCount,
    totalFigureCount: bundle.totalFigureCount,
    totalTableCount: bundle.totalTableCount,
    warnings: bundle.warnings,
    chapters: bundle.chapters.map((ch) => ({
      chapterNumber: ch.chapterNumber,
      chapterId: ch.chapterId,
      sessionId: ch.sessionId,
      title: ch.title,
      wordCount: ch.wordCount,
      citedCount: ch.citedCount,
      sectionCount: ch.sections.length,
    })),
  };
}

// ── Markdown Exporter ────────────────────────────────────────────────────────

export function renderWholeThesisMarkdown(
  bundle: CompiledThesisBundle,
  options: ThesisExportOptions,
): string {
  const parts: string[] = [];
  const fm = bundle.frontmatter;

  if (options.includeTitlePage) {
    parts.push(`# ${fm.title}`);
    if (fm.subtitle) parts.push(`*${fm.subtitle}*`);
    const metaLines: string[] = [];
    if (fm.author) metaLines.push(`**Author:** ${fm.author}`);
    if (fm.degree) metaLines.push(`**Degree:** ${fm.degree}`);
    if (fm.department) metaLines.push(`**Department:** ${fm.department}`);
    if (fm.institution) metaLines.push(`**Institution:** ${fm.institution}`);
    if (fm.date) metaLines.push(`**Date:** ${fm.date}`);
    if (metaLines.length > 0) parts.push(metaLines.join('  \n'));
    if (fm.dedication) parts.push(`> *${fm.dedication}*`);
    if (fm.abstract) parts.push(`## Abstract\n\n${fm.abstract}`);
    parts.push('---');
  }

  if (options.includeTableOfContents && bundle.chapters.length > 0) {
    const tocLines = ['## Table of Contents', ''];
    for (const ch of bundle.chapters) {
      tocLines.push(`- **${ch.displayHeading}**`);
      for (const sec of ch.sections) {
        if (sec.level === 2) {
          tocLines.push(`  - ${options.numberSections ? `${sec.number} ` : ''}${sec.title}`);
        }
      }
    }
    if (options.includeBibliography && bundle.bibliography.length > 0) {
      const refHeading = bundle.cslStyle === 'mla' ? 'Works Cited' : 'Bibliography';
      tocLines.push(`- **${refHeading}**`);
    }
    parts.push(tocLines.join('\n'));
    parts.push('---');
  }

  for (const ch of bundle.chapters) {
    const formatted = formatInlineCitationsInMarkdown(
      ch.remappedMarkdown,
      bundle.unifiedEvidence,
      bundle.cslStyle,
    );
    parts.push(`# ${ch.displayHeading}\n\n${formatted.markdown || '_Draft chapter pending._'}`);
  }

  if (options.includeBibliography && bundle.bibliography.length > 0) {
    const refHeading =
      bundle.cslStyle === 'mla'
        ? 'Works Cited'
        : bundle.cslStyle === 'chicago'
          ? 'Bibliography'
          : 'References';
    parts.push(
      `# ${refHeading}\n\n${bundle.bibliography.map((item) => `- ${item.formatted}`).join('\n\n')}`,
    );
  }

  return `${parts.join('\n\n')}\n`;
}

// ── LaTeX Exporter ───────────────────────────────────────────────────────────

function escapeLatexText(input: string): string {
  return input
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([#$%&_{}])/g, '\\$1')
    .replace(/\^/g, '\\textasciicircum{}')
    .replace(/~/g, '\\textasciitilde{}');
}

function markdownLineToLatex(line: string): string {
  // Preserve inline math $...$ and convert [ev-N, ev-M] citations to native \cite{ev-N,ev-M}
  const segments = line.split(/(\$[^$\n]+\$|\[(?:ev-\d+)(?:\s*,\s*ev-\d+)*\])/g);
  return segments
    .map((seg) => {
      if (seg.startsWith('$') && seg.endsWith('$') && seg.length > 2) return seg;
      const citeMatch = seg.match(/^\[((?:ev-\d+)(?:\s*,\s*ev-\d+)*)\]$/);
      if (citeMatch) {
        const keys = citeMatch[1]!
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .join(',');
        return `\\cite{${keys}}`;
      }
      let escaped = escapeLatexText(seg);
      escaped = escaped.replace(/\*\*([^*]+)\*\*/g, '\\textbf{$1}');
      escaped = escaped.replace(/\*([^*]+)\*/g, '\\emph{$1}');
      escaped = escaped.replace(/`([^`]+)`/g, '\\texttt{$1}');
      return escaped;
    })
    .join('');
}

function markdownBodyToLatex(markdown: string): string {
  const lines = markdown.split('\n');
  const out: string[] = [];
  let inList = false;
  let inCode = false;

  const closeList = () => {
    if (inList) {
      out.push('\\end{itemize}');
      inList = false;
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('```')) {
      closeList();
      if (!inCode) {
        out.push('\\begin{verbatim}');
        inCode = true;
      } else {
        out.push('\\end{verbatim}');
        inCode = false;
      }
      continue;
    }
    if (inCode) {
      out.push(line);
      continue;
    }
    if (!trimmed) {
      closeList();
      out.push('');
      continue;
    }
    const h2 = trimmed.match(/^##\s+(.+)$/);
    if (h2) {
      closeList();
      out.push(`\\section{${markdownLineToLatex(h2[1]!.replace(/^\d+(?:\.\d+)*\s+/, ''))}}`);
      continue;
    }
    const h3 = trimmed.match(/^###\s+(.+)$/);
    if (h3) {
      closeList();
      out.push(`\\subsection{${markdownLineToLatex(h3[1]!.replace(/^\d+(?:\.\d+)*\s+/, ''))}}`);
      continue;
    }
    const bullet = trimmed.match(/^[-*]\s+(.+)$/);
    if (bullet) {
      if (!inList) {
        out.push('\\begin{itemize}');
        inList = true;
      }
      out.push(`  \\item ${markdownLineToLatex(bullet[1]!)}`);
      continue;
    }
    const quote = trimmed.match(/^>\s?(.*)$/);
    if (quote) {
      closeList();
      out.push(`\\begin{quote}\n${markdownLineToLatex(quote[1]!)}\n\\end{quote}`);
      continue;
    }
    closeList();
    out.push(markdownLineToLatex(trimmed));
  }
  if (inCode) out.push('\\end{verbatim}');
  closeList();
  return out.join('\n');
}

export function renderWholeThesisLaTeX(
  bundle: CompiledThesisBundle,
  options: ThesisExportOptions,
): string {
  const fm = bundle.frontmatter;
  const lines: string[] = [
    '\\documentclass[12pt,oneside]{report}',
    '\\usepackage[utf8]{inputenc}',
    '\\usepackage[T1]{fontenc}',
    '\\usepackage{geometry}',
    '\\geometry{margin=1in}',
    '\\usepackage{setspace}',
    '\\onehalfspacing',
    '\\usepackage{hyperref}',
    '',
    `\\title{${escapeLatexText(fm.title)}${fm.subtitle ? ` \\\\ \\large ${escapeLatexText(fm.subtitle)}` : ''}}`,
    `\\author{${escapeLatexText(fm.author || 'Author')}${fm.institution ? ` \\\\ ${escapeLatexText(fm.institution)}` : ''}${fm.department ? ` \\\\ ${escapeLatexText(fm.department)}` : ''}}`,
    `\\date{${fm.date ? escapeLatexText(fm.date) : '\\today'}}`,
    '',
    '\\begin{document}',
  ];

  if (options.includeTitlePage) {
    lines.push('\\maketitle');
    if (fm.dedication) {
      lines.push('\\begin{center}\\emph{' + escapeLatexText(fm.dedication) + '}\\end{center}');
    }
    if (fm.abstract) {
      lines.push('\\begin{abstract}');
      lines.push(escapeLatexText(fm.abstract));
      lines.push('\\end{abstract}');
    }
  }

  if (options.includeTableOfContents) {
    lines.push('\\tableofcontents');
    lines.push('\\clearpage');
  }

  for (const ch of bundle.chapters) {
    const chapterCmd = options.numberChapters ? '\\chapter' : '\\chapter*';
    lines.push(`${chapterCmd}{${escapeLatexText(ch.title)}}`);
    const { bodyMarkdown, definitions } = splitFootnoteDefinitions(ch.remappedMarkdown);
    let inFence = false;
    const bodyWithLatexFootnotes = bodyMarkdown
      .split('\n')
      .map((line) => {
        if (/^```/.test(line.trim())) {
          inFence = !inFence;
          return line;
        }
        if (inFence) return line;
        return line.replace(
          /\[\^([A-Za-z0-9_-]{1,40})\](?!:)/g,
          (_m, fnId: string) => {
            const def = definitions.get(fnId);
            return def ? `COUNCIL_FN_START${def}COUNCIL_FN_END` : '';
          },
        );
      })
      .join('\n');
    const latexBody = markdownBodyToLatex(bodyWithLatexFootnotes).replace(
      /COUNCIL\\_FN\\_START([\s\S]*?)COUNCIL\\_FN\\_END/g,
      (_m, inner: string) => `\\footnote{${inner.trim()}}`,
    );
    lines.push(latexBody);
    lines.push('');
  }

  if (options.includeBibliography && bundle.bibliography.length > 0) {
    lines.push(`\\begin{thebibliography}{${Math.max(9, bundle.bibliography.length)}}`);
    for (const item of bundle.bibliography) {
      lines.push(`\\bibitem{${item.evidenceId}} ${markdownLineToLatex(item.formatted)}`);
    }
    lines.push('\\end{thebibliography}');
  }

  lines.push('\\end{document}');
  return `${lines.join('\n')}\n`;
}

// ── Typst Exporter ───────────────────────────────────────────────────────────

function escapeTypst(input: string): string {
  return input.replace(/([#*_$<>@\\])/g, '\\$1');
}

export function renderWholeThesisTypst(
  bundle: CompiledThesisBundle,
  options: ThesisExportOptions,
): string {
  const fm = bundle.frontmatter;
  const lines: string[] = [
    '#set page(paper: "us-letter", margin: 1in, numbering: "1")',
    '#set text(font: "Georgia", size: 11pt)',
    '#set par(leading: 0.75em, justify: true)',
    options.numberSections ? '#set heading(numbering: "1.1")' : '#set heading(numbering: none)',
    '',
  ];

  if (options.includeTitlePage) {
    lines.push('#align(center)[');
    lines.push('  #v(4cm)');
    lines.push(`  #text(size: 22pt, weight: "bold")[${escapeTypst(fm.title)}]`);
    if (fm.subtitle) {
      lines.push(`  #v(0.5cm)\n  #text(size: 13pt, style: "italic")[${escapeTypst(fm.subtitle)}]`);
    }
    if (fm.author) lines.push(`  #v(1.5cm)\n  #text(size: 12pt)[${escapeTypst(fm.author)}]`);
    if (fm.degree) lines.push(`  #v(0.3cm)\n  ${escapeTypst(fm.degree)}`);
    if (fm.department) lines.push(`  #v(0.2cm)\n  ${escapeTypst(fm.department)}`);
    if (fm.institution) lines.push(`  #v(0.2cm)\n  ${escapeTypst(fm.institution)}`);
    if (fm.date) lines.push(`  #v(1cm)\n  ${escapeTypst(fm.date)}`);
    lines.push(']');
    lines.push('#pagebreak()');
    if (fm.abstract) {
      lines.push('= Abstract');
      lines.push(escapeTypst(fm.abstract));
      lines.push('#pagebreak()');
    }
  }

  if (options.includeTableOfContents) {
    lines.push('#outline(title: [Table of Contents], indent: auto)');
    lines.push('#pagebreak()');
  }

  for (let i = 0; i < bundle.chapters.length; i += 1) {
    const ch = bundle.chapters[i]!;
    if (i > 0 && options.pageBreakBetweenChapters) {
      lines.push('#pagebreak()');
    }
    const { bodyMarkdown: typBodyRaw, definitions: typDefs } = splitFootnoteDefinitions(
      ch.remappedMarkdown,
    );
    const formatted = formatInlineCitationsInMarkdown(
      typBodyRaw,
      bundle.unifiedEvidence,
      bundle.cslStyle,
    );
    lines.push(`= ${escapeTypst(ch.displayHeading)}`);
    lines.push('');
    const renderTypstInline = (raw: string): string => {
      const segments = raw.split(/(\[\^[A-Za-z0-9_-]{1,40}\])/g);
      return segments
        .map((seg) => {
          const fnMatch = seg.match(/^\[\^([A-Za-z0-9_-]{1,40})\]$/);
          if (fnMatch) {
            const def = typDefs.get(fnMatch[1]!);
            return def ? `#footnote[${escapeTypst(def)}]` : '';
          }
          return escapeTypst(seg);
        })
        .join('');
    };
    for (const rawLine of formatted.markdown.split('\n')) {
      const trimmed = rawLine.trim();
      if (!trimmed) {
        lines.push('');
      } else if (trimmed.startsWith('## ')) {
        lines.push(`== ${escapeTypst(trimmed.slice(3))}`);
      } else if (trimmed.startsWith('### ')) {
        lines.push(`=== ${escapeTypst(trimmed.slice(4))}`);
      } else if (trimmed.startsWith('> ')) {
        lines.push(`#quote(block: true)[${renderTypstInline(trimmed.slice(2))}]`);
      } else {
        lines.push(renderTypstInline(trimmed));
      }
    }
    lines.push('');
  }

  if (options.includeBibliography && bundle.bibliography.length > 0) {
    const refHeading = bundle.cslStyle === 'mla' ? 'Works Cited' : 'References';
    lines.push('#pagebreak()');
    lines.push(`= ${refHeading}`);
    lines.push('');
    for (const item of bundle.bibliography) {
      lines.push(`- ${escapeTypst(item.formatted.replace(/\*([^*]+)\*/g, '$1'))}`);
    }
  }

  return `${lines.join('\n')}\n`;
}

// ── DOCX Exporter ────────────────────────────────────────────────────────────

function parseSimpleDocxInlineRuns(docxLib: DocxModule, text: string) {
  const { TextRun } = docxLib;
  const runs: InstanceType<DocxModule['TextRun']>[] = [];
  const tokenRe = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      runs.push(
        new TextRun({
          text: text.slice(lastIndex, match.index),
          font: 'Georgia',
          size: 22,
          color: '1A1A1A',
        }),
      );
    }
    const tok = match[0]!;
    if (tok.startsWith('**') && tok.endsWith('**')) {
      runs.push(new TextRun({ text: tok.slice(2, -2), bold: true, font: 'Georgia', size: 22, color: '1A1A1A' }));
    } else if (tok.startsWith('*') && tok.endsWith('*')) {
      runs.push(new TextRun({ text: tok.slice(1, -1), italics: true, font: 'Georgia', size: 22, color: '1A1A1A' }));
    } else if (tok.startsWith('`') && tok.endsWith('`')) {
      runs.push(new TextRun({ text: tok.slice(1, -1), font: 'Consolas', size: 20, color: '2B3A4A' }));
    }
    lastIndex = match.index + tok.length;
  }
  if (lastIndex < text.length) {
    runs.push(
      new TextRun({
        text: text.slice(lastIndex),
        font: 'Georgia',
        size: 22,
        color: '1A1A1A',
      }),
    );
  }
  return runs.length > 0 ? runs : [new TextRun({ text, font: 'Georgia', size: 22 })];
}

export async function renderWholeThesisDocxBuffer(
  bundle: CompiledThesisBundle,
  options: ThesisExportOptions,
): Promise<Buffer> {
  const docxLib = await getDocxModule();
  const {
    AlignmentType,
    BorderStyle,
    Document,
    HeadingLevel,
    Packer,
    PageBreak,
    Paragraph: DocxParagraph,
    Table: DocxTable,
    TableCell,
    TableRow: DocxTableRow,
    TextRun,
    WidthType,
  } = docxLib;

  const children: Array<Paragraph | Table> = [];
  const fm = bundle.frontmatter;

  // 1. Title Page
  if (options.includeTitlePage) {
    children.push(
      new DocxParagraph({
        alignment: AlignmentType.CENTER,
        spacing: { before: 2400, after: 220 },
        children: [
          new TextRun({
            text: fm.title,
            bold: true,
            font: 'Georgia',
            size: 48,
            color: '12171D',
          }),
        ],
      }),
    );
    if (fm.subtitle) {
      children.push(
        new DocxParagraph({
          alignment: AlignmentType.CENTER,
          spacing: { after: 480 },
          children: [
            new TextRun({
              text: fm.subtitle,
              italics: true,
              font: 'Georgia',
              size: 28,
              color: '4A5568',
            }),
          ],
        }),
      );
    }
    if (fm.author) {
      children.push(
        new DocxParagraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 600, after: 140 },
          children: [
            new TextRun({
              text: fm.author,
              bold: true,
              font: 'Georgia',
              size: 26,
              color: '1A1A1A',
            }),
          ],
        }),
      );
    }
    for (const metaLine of [fm.degree, fm.department, fm.institution, fm.date]) {
      if (!metaLine) continue;
      children.push(
        new DocxParagraph({
          alignment: AlignmentType.CENTER,
          spacing: { after: 100 },
          children: [
            new TextRun({
              text: metaLine,
              font: 'Georgia',
              size: 22,
              color: '4A5568',
            }),
          ],
        }),
      );
    }
    if (fm.dedication) {
      children.push(
        new DocxParagraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 720, after: 200 },
          children: [
            new TextRun({
              text: fm.dedication,
              italics: true,
              font: 'Georgia',
              size: 22,
              color: '4A5568',
            }),
          ],
        }),
      );
    }
    children.push(new DocxParagraph({ children: [new PageBreak()] }));

    if (fm.abstract) {
      children.push(
        new DocxParagraph({
          heading: HeadingLevel.HEADING_1,
          spacing: { before: 120, after: 180 },
          children: [new TextRun({ text: 'Abstract', bold: true, font: 'Georgia', size: 32, color: '12171D' })],
        }),
        new DocxParagraph({
          spacing: { after: 200, line: 300 },
          children: parseSimpleDocxInlineRuns(docxLib, fm.abstract),
        }),
        new DocxParagraph({ children: [new PageBreak()] }),
      );
    }
  }

  // 2. Table of Contents
  if (options.includeTableOfContents && bundle.chapters.length > 0) {
    children.push(
      new DocxParagraph({
        heading: HeadingLevel.HEADING_1,
        spacing: { before: 120, after: 220 },
        children: [
          new TextRun({
            text: 'Table of Contents',
            bold: true,
            font: 'Georgia',
            size: 32,
            color: '12171D',
          }),
        ],
      }),
    );

    for (const ch of bundle.chapters) {
      children.push(
        new DocxParagraph({
          spacing: { before: 80, after: 60 },
          children: [
            new TextRun({
              text: ch.displayHeading,
              bold: true,
              font: 'Georgia',
              size: 23,
              color: '12171D',
            }),
          ],
        }),
      );
      for (const sec of ch.sections) {
        if (sec.level !== 2) continue;
        children.push(
          new DocxParagraph({
            indent: { left: 420 },
            spacing: { after: 40 },
            children: [
              new TextRun({
                text: `${options.numberSections ? `${sec.number} ` : ''}${sec.title}`,
                font: 'Georgia',
                size: 21,
                color: '4A5568',
              }),
            ],
          }),
        );
      }
    }

    if (options.includeBibliography && bundle.bibliography.length > 0) {
      const refHeading = bundle.cslStyle === 'mla' ? 'Works Cited' : 'References';
      children.push(
        new DocxParagraph({
          spacing: { before: 100, after: 60 },
          children: [
            new TextRun({
              text: refHeading,
              bold: true,
              font: 'Georgia',
              size: 23,
              color: '12171D',
            }),
          ],
        }),
      );
    }

    children.push(new DocxParagraph({ children: [new PageBreak()] }));
  }

  // 3. Ordered Chapters
  for (let idx = 0; idx < bundle.chapters.length; idx += 1) {
    const ch = bundle.chapters[idx]!;
    const formatted = formatInlineCitationsInMarkdown(
      ch.remappedMarkdown,
      bundle.unifiedEvidence,
      bundle.cslStyle,
    );

    children.push(
      new DocxParagraph({
        heading: HeadingLevel.HEADING_1,
        pageBreakBefore: idx > 0 && options.pageBreakBetweenChapters,
        spacing: { before: 120, after: 200 },
        children: [
          new TextRun({
            text: ch.displayHeading,
            bold: true,
            font: 'Georgia',
            size: 34,
            color: '12171D',
          }),
        ],
      }),
    );

    const lines = formatted.markdown.split('\n');
    let i = 0;
    while (i < lines.length) {
      const raw = lines[i]!;
      const trimmed = raw.trim();
      if (!trimmed) {
        i += 1;
        continue;
      }

      // Markdown table
      if (
        trimmed.startsWith('|') &&
        i + 1 < lines.length &&
        /^\|[\s:|-]+\|$/.test(lines[i + 1]!.trim())
      ) {
        const tableLines: string[] = [trimmed];
        i += 2; // skip divider
        while (i < lines.length && lines[i]!.trim().startsWith('|')) {
          tableLines.push(lines[i]!.trim());
          i += 1;
        }
        const rows: TableRow[] = tableLines.map((rowStr, rIdx) => {
          const cells = rowStr
            .replace(/^\|/, '')
            .replace(/\|$/, '')
            .split(/(?<!\\)\|/)
            .map((c) => c.replace(/\\\|/g, '|').trim());
          return new DocxTableRow({
            children: cells.map(
              (cellText) =>
                new TableCell({
                  children: [
                    new DocxParagraph({
                      spacing: { before: 40, after: 40 },
                      children: [
                        new TextRun({
                          text: cellText,
                          bold: rIdx === 0,
                          font: 'Georgia',
                          size: 20,
                        }),
                      ],
                    }),
                  ],
                }),
            ),
          });
        });
        children.push(
          new DocxTable({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows,
          }),
        );
        continue;
      }

      const h2 = trimmed.match(/^##\s+(.+)$/);
      if (h2) {
        children.push(
          new DocxParagraph({
            heading: HeadingLevel.HEADING_2,
            spacing: { before: 260, after: 120 },
            children: [new TextRun({ text: h2[1]!, bold: true, font: 'Georgia', size: 28, color: '12171D' })],
          }),
        );
        i += 1;
        continue;
      }

      const h3 = trimmed.match(/^###\s+(.+)$/);
      if (h3) {
        children.push(
          new DocxParagraph({
            heading: HeadingLevel.HEADING_3,
            spacing: { before: 200, after: 100 },
            children: [new TextRun({ text: h3[1]!, bold: true, font: 'Georgia', size: 24, color: '1F2937' })],
          }),
        );
        i += 1;
        continue;
      }

      const quote = trimmed.match(/^>\s?(.*)$/);
      if (quote) {
        children.push(
          new DocxParagraph({
            indent: { left: 560, right: 360 },
            border: {
              left: { color: '94A3B8', space: 12, style: BorderStyle.SINGLE, size: 6 },
            },
            spacing: { before: 100, after: 120, line: 276 },
            children: parseSimpleDocxInlineRuns(docxLib, quote[1]!),
          }),
        );
        i += 1;
        continue;
      }

      const bullet = trimmed.match(/^[-*]\s+(.+)$/);
      if (bullet) {
        children.push(
          new DocxParagraph({
            indent: { left: 420, hanging: 240 },
            spacing: { after: 70 },
            children: [
              new TextRun({ text: '• ', bold: true, font: 'Georgia', size: 22 }),
              ...parseSimpleDocxInlineRuns(docxLib, bullet[1]!),
            ],
          }),
        );
        i += 1;
        continue;
      }

      children.push(
        new DocxParagraph({
          spacing: { after: 150, line: 288 },
          children: parseSimpleDocxInlineRuns(docxLib, trimmed),
        }),
      );
      i += 1;
    }
  }

  // 4. Unified Deduplicated Bibliography
  if (options.includeBibliography && bundle.bibliography.length > 0) {
    const refHeading =
      bundle.cslStyle === 'mla'
        ? 'Works Cited'
        : bundle.cslStyle === 'chicago'
          ? 'Bibliography'
          : 'References';
    children.push(
      new DocxParagraph({
        heading: HeadingLevel.HEADING_1,
        pageBreakBefore: true,
        spacing: { before: 120, after: 200 },
        children: [
          new TextRun({
            text: refHeading,
            bold: true,
            font: 'Georgia',
            size: 32,
            color: '12171D',
          }),
        ],
      }),
    );

    for (const item of bundle.bibliography) {
      children.push(
        new DocxParagraph({
          indent: { left: 480, hanging: 480 },
          spacing: { after: 110, line: 276 },
          children: parseSimpleDocxInlineRuns(docxLib, item.formatted),
        }),
      );
    }
  }

  const doc = new Document({
    creator: fm.author || 'Council Research Studio',
    title: fm.title,
    description: `Compiled whole thesis (${bundle.chapters.length} chapters, ${bundle.cslStyle.toUpperCase()})`,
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

  return Packer.toBuffer(doc);
}

export async function compileWholeThesisArtifact(
  frontmatter: ThesisFrontmatter,
  chapters: readonly ThesisChapterInput[],
  optionsInput: Partial<ThesisExportOptions> = {},
): Promise<CompiledThesisArtifact> {
  const options: ThesisExportOptions = {
    format: optionsInput.format ?? 'docx',
    cslStyle: normalizeCslStyle(optionsInput.cslStyle, 'apa'),
    includeTitlePage: optionsInput.includeTitlePage !== false,
    includeTableOfContents: optionsInput.includeTableOfContents !== false,
    numberChapters: optionsInput.numberChapters !== false,
    numberSections: optionsInput.numberSections !== false,
    includeBibliography: optionsInput.includeBibliography !== false,
    pageBreakBetweenChapters: optionsInput.pageBreakBetweenChapters !== false,
  };

  const bundle = compileWholeThesisBundle(frontmatter, chapters, options);
  const summary = toThesisPreflightSummary(bundle);
  const slug = safeThesisSlug(bundle.frontmatter.title);

  if (options.format === 'docx') {
    const buffer = await renderWholeThesisDocxBuffer(bundle, options);
    return {
      format: 'docx',
      filename: `${slug}-${options.cslStyle}.docx`,
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer,
      summary,
    };
  }
  if (options.format === 'tex') {
    const tex = renderWholeThesisLaTeX(bundle, options);
    return {
      format: 'tex',
      filename: `${slug}-${options.cslStyle}.tex`,
      contentType: 'application/x-tex; charset=utf-8',
      buffer: Buffer.from(tex, 'utf8'),
      summary,
    };
  }
  if (options.format === 'typ') {
    const typ = renderWholeThesisTypst(bundle, options);
    return {
      format: 'typ',
      filename: `${slug}-${options.cslStyle}.typ`,
      contentType: 'text/plain; charset=utf-8',
      buffer: Buffer.from(typ, 'utf8'),
      summary,
    };
  }
  const md = renderWholeThesisMarkdown(bundle, options);
  return {
    format: 'md',
    filename: `${slug}-${options.cslStyle}.md`,
    contentType: 'text/markdown; charset=utf-8',
    buffer: Buffer.from(md, 'utf8'),
    summary,
  };
}
