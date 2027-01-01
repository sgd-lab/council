import type {
  AuditManifestClaimEntry,
  CouncilSession,
  CslStyleId,
  EpistemicTier,
  EvidenceExtractionMatrix,
  EvidenceRecord,
  ExtractionMatrixCell,
  ExtractionMatrixColumn,
  ExtractionMatrixRow,
  ReportCommentRecord,
  ReportProvenanceResponse,
  ResearchAuditManifest,
  ResearchProtocolManifestEntry,
} from './types';
import {
  classifyScholarlyEntryType,
  formatBibliography,
  formatInlineCitationsInMarkdown,
} from './cslFormatter';
import { stripManuscriptReferences } from './referenceVisibility';

export interface ScholarlyExportOptions {
  includeReferences?: boolean;
  protocol?: ResearchProtocolManifestEntry | null;
}

export const DEFAULT_MATRIX_COLUMNS: ExtractionMatrixColumn[] = [
  { id: 'methodology', label: 'Methodology & Scope', description: 'Research design, model architecture, experimental setup, or institutional dataset scope.' },
  { id: 'primary_metric', label: 'Primary Quantitative Finding', description: 'Headline empirical numbers, units, timelines, or performance benchmarks reported.' },
  { id: 'key_mechanism', label: 'Core Mechanism / Conclusion', description: 'Primary causal explanation, technical constraint, or strategic conclusion.' },
  { id: 'limitations', label: 'Limitations & Caveats', description: 'Assumptions, sample limits, uncertainties, or boundary conditions noted in the source.' },
];

const BIB_STYLE: Record<CslStyleId, string> = {
  apa: 'apalike',
  ieee: 'IEEEtran',
  nature: 'naturemag',
  chicago: 'chicago',
  mla: 'mla',
  vancouver: 'vancouver',
  harvard: 'agsm',
};

const VERDICT_LABELS: Record<string, string> = {
  verified: 'Verified',
  partially_supported: 'Partially Supported',
  contradicted: 'Contradicted',
  unsupported: 'Unsupported',
};

const CURRENCY_EXPR_RE = /^\d+(?:[.,]\d+)?(?:\s*(?:[kKmMbBtT%/]|million|billion|trillion|to\b|and\b|-|–|—)|\s*$)/i;
const CALLOUT_RE = /^\[!(NOTE|IMPORTANT|TIP|WARNING|CAUTION|KEY FINDING)\]\s*(.*)$/i;

function extractDomainShort(url: string): string {
  try {
    const parts = new URL(url).hostname.replace(/^www\./i, '').split('.');
    return (parts.length >= 2 ? parts[parts.length - 2] : parts[0]).replace(/[^a-z0-9]/gi, '').toLowerCase() || 'source';
  } catch {
    return 'source';
  }
}

function extractYearFromEvidence(ev: EvidenceRecord): string {
  if (ev.publicationYear && ev.publicationYear >= 1900 && ev.publicationYear <= 2100) return String(ev.publicationYear);
  const m = ev.publishedDate?.match(/\b(19|20)\d{2}\b/) || ev.retrievedAt?.match(/\b(19|20)\d{2}\b/);
  return m ? m[0] : String(new Date().getFullYear());
}

function sanitizeAsciiSlug(raw: string): string {
  return raw.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 18);
}

export function generateBibTeXKey(ev: EvidenceRecord, usedKeys: Set<string>): string {
  let authorToken = '';
  if (ev.authors?.length) {
    const first = ev.authors[0].trim();
    const parts = first.includes(',') ? first.split(',')[0].trim().split(/\s+/) : first.split(/\s+/);
    authorToken = sanitizeAsciiSlug(parts[parts.length - 1] || parts[0] || '');
  }
  if (!authorToken) authorToken = sanitizeAsciiSlug(extractDomainShort(ev.url));
  const year = extractYearFromEvidence(ev);
  const titleWords = ev.title
    .split(/[^a-zA-Z0-9]+/)
    .map((w) => w.toLowerCase())
    .filter((w) => w.length >= 4 && !/^(this|that|with|from|into|over|under|using|study|report|analysis|global|data)$/.test(w));
  const base = `${authorToken || 'ref'}${year}${sanitizeAsciiSlug(titleWords[0] || ev.id)}`;
  let candidate = base;
  for (let suffix = 97; usedKeys.has(candidate); suffix += 1) {
    if (suffix > 122) {
      candidate = `${base}_${ev.id.replace(/[^a-z0-9]/gi, '')}`;
      break;
    }
    candidate = `${base}${String.fromCharCode(suffix)}`;
  }
  usedKeys.add(candidate);
  return candidate;
}

const TEX_ESCAPE_MAP: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '&': '\\&',
  '%': '\\%',
  '$': '\\$',
  '#': '\\#',
  '_': '\\_',
  '{': '\\{',
  '}': '\\}',
  '~': '\\textasciitilde{}',
  '^': '\\textasciicircum{}',
};

export function escapeTeXText(text: string): string {
  return text.replace(/[\\&%$#_{}~^]/g, (ch) => TEX_ESCAPE_MAP[ch] ?? ch);
}

function escapeTeXUriSafe(raw: string): string {
  return raw
    .trim()
    .replace(/[\r\n]/g, '')
    .replace(/\\/g, '%5C')
    .replace(/([%#{}])/g, '\\$1');
}

const BIBTEX_ESCAPE_MAP: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  '%': '\\%',
  '&': '\\&',
  '$': '\\$',
  '#': '\\#',
  '_': '\\_',
};

function escapeBibTeXField(value: string): string {
  return value
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\{}%&$#_]/g, (ch) => BIBTEX_ESCAPE_MAP[ch] ?? ch);
}

export function exportEvidenceToBibTeX(
  evidence: EvidenceRecord[],
  reportTitle?: string,
): { bibtex: string; keyByEvidenceId: Record<string, string> } {
  const usedKeys = new Set<string>();
  const keyByEvidenceId: Record<string, string> = {};
  const entries: string[] = [];
  const header = [
    '% BibTeX Reference Library generated by /council',
    reportTitle ? `% Manuscript: ${reportTitle.replace(/\r?\n/g, ' ')}` : '',
    `% Entries: ${evidence.filter((e) => !e.isRetracted).length} indexed sources`,
    '',
  ].filter(Boolean).join('\n');

  for (const ev of evidence) {
    if (ev.isRetracted) continue;
    const key = generateBibTeXKey(ev, usedKeys);
    keyByEvidenceId[ev.id] = key;
    const entryType = classifyScholarlyEntryType(ev);
    const fields: Array<[string, string]> = [
      ['author', ev.authors?.length ? ev.authors.map(escapeBibTeXField).join(' and ') : `{${escapeBibTeXField(extractDomainShort(ev.url).toUpperCase())}}`],
      ['title', `{${escapeBibTeXField(ev.title)}}`],
      ['year', extractYearFromEvidence(ev)],
    ];
    if (entryType === 'article' && ev.venue) fields.push(['journal', escapeBibTeXField(ev.venue)]);
    else if (entryType === 'inproceedings' && ev.venue) fields.push(['booktitle', escapeBibTeXField(ev.venue)]);
    else if (entryType === 'book' && ev.venue) fields.push(['publisher', escapeBibTeXField(ev.venue)]);
    else if (entryType === 'techreport') fields.push(['institution', escapeBibTeXField(ev.venue || extractDomainShort(ev.url).toUpperCase())]);
    else if (ev.venue) fields.push(['howpublished', escapeBibTeXField(ev.venue)]);
    const sanitizeBibUri = (raw: string) => raw.trim().replace(/[{}\\%\r\n]/g, '');
    if (ev.doi) fields.push(['doi', sanitizeBibUri(ev.doi)]);
    if (ev.arxivId) fields.push(['eprint', sanitizeBibUri(ev.arxivId)], ['archivePrefix', 'arXiv']);
    if (ev.pmid) fields.push(['note', `PMID: ${sanitizeBibUri(ev.pmid)}`]);
    if (ev.url && /^https?:\/\//i.test(ev.url)) fields.push(['url', sanitizeBibUri(ev.url)]);
    entries.push(`@${entryType}{${key},\n${fields.map(([k, v]) => `  ${k} = {${v}}`).join(',\n')}\n}`);
  }
  return { bibtex: `${header}\n${entries.join('\n\n')}\n`, keyByEvidenceId };
}

const DANGEROUS_TEX_PRIMITIVE_RE =
  /\\(?:write18|immediate|input|include|openin|openout|read|catcode|csname|endcsname|special|directlua|luaexec|ShellEscape)\b/gi;

function sanitizeTeXMathContent(raw: string): string {
  return raw.replace(DANGEROUS_TEX_PRIMITIVE_RE, (m) => `\\text{${m.slice(1)}}`);
}

function tokenizeInlineMath(line: string, tag: string): { text: string; tokens: string[] } {
  const tokens: string[] = [];
  const push = (val: string) => { tokens.push(val); return `@@${tag}${tokens.length - 1}@@`; };
  const text = line
    .replace(/\\\((.+?)\\\)/g, (_m, expr: string) => push(`$${sanitizeTeXMathContent(expr.trim())}$`))
    .replace(/(?<!\\)\$(?!\s)([^$\n]+?)(?<!\s)\$/g, (full, expr: string) => (CURRENCY_EXPR_RE.test(expr) ? full : push(`$${sanitizeTeXMathContent(expr)}$`)));
  return { text, tokens };
}

export function convertInlineMarkdownToLaTeX(line: string, keyByEvidenceId: Record<string, string>): string {
  const { text: afterMath, tokens: mathTokens } = tokenizeInlineMath(line, 'MATH');
  const codeTokens: string[] = [];
  const citeTokens: string[] = [];
  const linkTokens: string[] = [];
  const tokenized = afterMath
    .replace(/`([^`]+)`/g, (_m, code: string) => { codeTokens.push(`\\texttt{${escapeTeXText(code)}}`); return `@@CODE${codeTokens.length - 1}@@`; })
    .replace(/\[((?:ev-\d+)(?:\s*,\s*ev-\d+)*)\]/g, (_m, group: string) => {
      const keys = group.split(/\s*,\s*/).map((id) => keyByEvidenceId[id.trim()] || id.trim());
      citeTokens.push(`\\cite{${keys.join(',')}}`);
      return `@@CITE${citeTokens.length - 1}@@`;
    })
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_m, label: string, url: string) => {
      linkTokens.push(`\\href{${escapeTeXUriSafe(url)}}{${escapeTeXText(label)}}`);
      return `@@LINK${linkTokens.length - 1}@@`;
    });

  return escapeTeXText(tokenized)
    .replace(/\*\*([^*]+)\*\*/g, '\\textbf{$1}')
    .replace(/\*([^*]+)\*/g, '\\textit{$1}')
    .replace(/@@LINK(\d+)@@/g, (_m, idx) => linkTokens[Number(idx)] ?? '')
    .replace(/@@CITE(\d+)@@/g, (_m, idx) => citeTokens[Number(idx)] ?? '')
    .replace(/@@CODE(\d+)@@/g, (_m, idx) => codeTokens[Number(idx)] ?? '')
    .replace(/@@MATH(\d+)@@/g, (_m, idx) => mathTokens[Number(idx)] ?? '');
}

interface ParsedVisualSummary {
  slug: string;
  kind: string;
  title: string;
  caption: string;
  sourceIds: string[];
  columns?: string[];
  rows?: Array<Array<string | number>>;
  nodeSummary?: string[];
}

function parseVisualFenceForExport(rawBody: string, figureIndex: number): ParsedVisualSummary {
  let title = `Figure ${figureIndex}`;
  let caption = '';
  let kind = 'visual';
  let sourceIds: string[] = [];
  let columns: string[] | undefined;
  let rows: Array<Array<string | number>> | undefined;
  let nodeSummary: string[] | undefined;

  try {
    const parsed = JSON.parse(rawBody) as Record<string, unknown>;
    if (typeof parsed.title === 'string' && parsed.title.trim()) title = parsed.title.trim();
    const capCandidate = parsed.caption ?? parsed.subtitle ?? parsed.note;
    if (typeof capCandidate === 'string' && capCandidate.trim()) caption = capCandidate.trim();
    if (typeof parsed.kind === 'string' && parsed.kind.trim()) kind = parsed.kind.trim();
    if (Array.isArray(parsed.sourceIds)) sourceIds = parsed.sourceIds.map(String).filter(Boolean);

    const tab = parsed.tabularData as { columns?: unknown[]; rows?: unknown[][] } | undefined;
    if (tab && Array.isArray(tab.columns) && Array.isArray(tab.rows) && tab.rows.length > 0) {
      columns = tab.columns.map(String);
      rows = tab.rows.slice(0, 12).map((r) => (Array.isArray(r) ? r.map((v) => (typeof v === 'number' ? v : String(v ?? ''))) : []));
    } else if (kind === 'echarts' && parsed.option && typeof parsed.option === 'object') {
      const opt = parsed.option as Record<string, unknown>;
      const axis = (Array.isArray(opt.xAxis) ? opt.xAxis[0] : opt.xAxis) as { data?: unknown[]; name?: string } | undefined;
      const series = Array.isArray(opt.series) ? (opt.series as Array<{ name?: string; data?: unknown[] }>) : [];
      if (axis && Array.isArray(axis.data) && series.length > 0) {
        columns = [axis.name || 'Category', ...series.map((s, idx) => s.name || `Series ${idx + 1}`)];
        rows = axis.data.slice(0, 12).map((cat, rIdx) => [
          String(cat),
          ...series.map((s) => {
            const v = Array.isArray(s.data) ? s.data[rIdx] : '';
            if (typeof v === 'number' || typeof v === 'string') return v;
            return v && typeof v === 'object' && 'value' in v ? String((v as { value?: unknown }).value ?? '') : '—';
          }),
        ]);
      }
    } else if (kind === 'reactflow' && Array.isArray(parsed.nodes)) {
      nodeSummary = (parsed.nodes as Array<{ label?: string; metric?: string }>)
        .slice(0, 10)
        .map((n) => `${n.label || 'Stage'}${n.metric ? ` (${n.metric})` : ''}`);
    }
  } catch {}

  const slug = sanitizeAsciiSlug(title).slice(0, 28) || `figure-${figureIndex}`;
  return { slug: `fig-${figureIndex}-${slug}`, kind, title, caption: caption || title, sourceIds, columns, rows, nodeSummary };
}

function readDelimitedMath(lines: string[], start: number, openDelim: string, closeDelim: string): { content: string; nextIndex: number } {
  const trimmed = lines[start].trim();
  if (trimmed.endsWith(closeDelim) && trimmed.length > openDelim.length + closeDelim.length) {
    return { content: trimmed.slice(openDelim.length, -closeDelim.length).trim(), nextIndex: start + 1 };
  }
  const buf: string[] = [trimmed.slice(openDelim.length)];
  let i = start + 1;
  while (i < lines.length && !lines[i].trim().endsWith(closeDelim)) { buf.push(lines[i]); i += 1; }
  if (i < lines.length) { buf.push(lines[i].trim().slice(0, -closeDelim.length)); i += 1; }
  return { content: buf.join('\n').trim(), nextIndex: i };
}

function readBlockquote(lines: string[], start: number): { calloutLabel: string | null; joined: string; nextIndex: number } {
  const quoteParts: string[] = [];
  let i = start;
  while (i < lines.length && lines[i].trim().startsWith('>')) {
    quoteParts.push(lines[i].trim().replace(/^>\s?/, ''));
    i += 1;
  }
  let calloutLabel: string | null = null;
  if (quoteParts.length > 0) {
    const m = quoteParts[0].match(CALLOUT_RE);
    if (m) {
      calloutLabel = m[1];
      if (m[2].trim()) quoteParts[0] = m[2].trim();
      else quoteParts.shift();
    }
  }
  return { calloutLabel, joined: quoteParts.join(' ').trim(), nextIndex: i };
}

function readPipeTable(lines: string[], start: number, formatCell: (cell: string) => string): { headerCells: string[]; dataRows: string[][]; nextIndex: number } {
  const parseRow = (r: string) => {
    const trimmed = r.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
    const cells: string[] = [];
    let buf = '';
    for (let idx = 0; idx < trimmed.length; idx += 1) {
      if (trimmed[idx] === '\\' && trimmed[idx + 1] === '|') {
        buf += '|';
        idx += 1;
      } else if (trimmed[idx] === '|') {
        cells.push(formatCell(buf.trim()));
        buf = '';
      } else {
        buf += trimmed[idx];
      }
    }
    cells.push(formatCell(buf.trim()));
    return cells;
  };
  const headerCells = parseRow(lines[start]);
  let i = start + 2;
  const dataRows: string[][] = [];
  while (i < lines.length && lines[i].trim().startsWith('|')) { dataRows.push(parseRow(lines[i])); i += 1; }
  return { headerCells, dataRows, nextIndex: i };
}

export function exportReportToLaTeX(
  session: Pick<CouncilSession, 'title' | 'report' | 'evidence'>,
  style: CslStyleId = 'apa',
  options: ScholarlyExportOptions = {},
): string {
  const includeReferences = options.includeReferences ?? true;
  const { keyByEvidenceId } = exportEvidenceToBibTeX(session.evidence, session.report.title || session.title);
  const strippedMarkdown = stripManuscriptReferences(session.report.markdown || '');
  const lines = strippedMarkdown.replace(/\r\n/g, '\n').split('\n');
  let docTitle = session.report.title || session.title || 'Council Research Report';
  const abstractLines: string[] = [];
  const bodyBlocks: string[] = [];
  let figureCounter = 0;
  let openList: 'itemize' | 'enumerate' | null = null;
  const closeList = () => { if (openList) { bodyBlocks.push(`\\end{${openList}}`); openList = null; } };
  const inline = (s: string) => convertInlineMarkdownToLaTeX(s, keyByEvidenceId);

  for (let i = 0; i < lines.length; ) {
    const trimmed = lines[i].trim();

    if (trimmed.startsWith('$$') || trimmed.startsWith('\\[')) {
      closeList();
      const isDollar = trimmed.startsWith('$$');
      const { content, nextIndex } = readDelimitedMath(lines, i, isDollar ? '$$' : '\\[', isDollar ? '$$' : '\\]');
      bodyBlocks.push(`\\[\n${content}\n\\]`);
      i = nextIndex;
      continue;
    }

    if (trimmed.startsWith('```')) {
      closeList();
      const fenceLang = trimmed.slice(3).trim().toLowerCase();
      const fenceLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) { fenceLines.push(lines[i]); i += 1; }
      i += 1;
      if (fenceLang === 'math' || fenceLang === 'latex' || fenceLang === 'tex') {
        bodyBlocks.push(`\\[\n${sanitizeTeXMathContent(fenceLines.join('\n').trim())}\n\\]`);
      } else if (fenceLang.startsWith('council-')) {
        figureCounter += 1;
        const fig = parseVisualFenceForExport(fenceLines.join('\n'), figureCounter);
        const svgPath = `figures/${fig.slug}.svg`;
        const fallbackLines = fig.columns && fig.rows?.length
          ? [
              `  \\begin{tabular}{${fig.columns.map((_, idx) => (idx === 0 ? 'l' : 'r')).join('')}}`,
              '  \\toprule',
              `  ${fig.columns.map((c) => `\\textbf{${escapeTeXText(c)}}`).join(' & ')} \\\\`,
              '  \\midrule',
              ...fig.rows.map((row) => `  ${row.map((cell) => escapeTeXText(String(cell))).join(' & ')} \\\\`),
              '  \\bottomrule',
              '  \\end{tabular}',
            ]
          : fig.nodeSummary?.length
            ? [`  \\parbox{0.88\\linewidth}{\\small\\textbf{${escapeTeXText(fig.title)}:} ${fig.nodeSummary.map(escapeTeXText).join(' $\\rightarrow$ ')}}`]
            : [`  \\parbox{0.88\\linewidth}{\\centering\\small\\textbf{${escapeTeXText(fig.title)}} (${escapeTeXText(fig.kind)})}`];
        const citeSuffix = fig.sourceIds.length ? ` \\cite{${fig.sourceIds.map((id) => (keyByEvidenceId[id] || id).replace(/[^A-Za-z0-9_.:-]/g, '_')).join(',')}}` : '';
        bodyBlocks.push([
          '\\begin{figure}[htbp]', '  \\centering', `  \\IfFileExists{${svgPath}}{%`,
          `    \\includesvg[width=0.92\\linewidth]{${svgPath}}%`,
          '  }{% Exported data summary fallback when external SVG is not bundled',
          ...fallbackLines, '  }', `  \\caption{${escapeTeXText(fig.caption)}${citeSuffix}}`, `  \\label{${fig.slug}}`, '\\end{figure}',
        ].join('\n'));
      } else {
        const safeVerbatim = fenceLines.join('\n').replace(/\\end\s*\{\s*verbatim\s*\}/gi, '\\end{verbat-im}');
        bodyBlocks.push(`\\begin{verbatim}\n${safeVerbatim}\n\\end{verbatim}`);
      }
      continue;
    }

    if (/^#\s+/.test(trimmed)) { closeList(); docTitle = trimmed.replace(/^#\s+/, '').trim(); i += 1; continue; }

    if (trimmed.startsWith('>')) {
      closeList();
      const { calloutLabel: rawLabel, joined, nextIndex } = readBlockquote(lines, i);
      const calloutLabel = rawLabel ? rawLabel.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()) : null;
      const texQuote = inline(joined);
      if (abstractLines.length === 0 && bodyBlocks.every((b) => b.trim() === '')) {
        abstractLines.push(calloutLabel ? `\\textbf{${escapeTeXText(calloutLabel)}:} ${texQuote}` : texQuote);
      } else if (calloutLabel) {
        bodyBlocks.push(`\\begin{quote}\n\\noindent\\textbf{${escapeTeXText(calloutLabel)}:} ${texQuote}\n\\end{quote}`);
      } else {
        bodyBlocks.push(`\\begin{quote}\n${texQuote}\n\\end{quote}`);
      }
      i = nextIndex;
      continue;
    }

    if (/^[-*_]{3,}$/.test(trimmed)) { closeList(); i += 1; continue; }

    if (trimmed.startsWith('|') && i + 1 < lines.length && /^\|?[\s:|-]+\|/.test(lines[i + 1].trim())) {
      closeList();
      const { headerCells, dataRows, nextIndex } = readPipeTable(lines, i, inline);
      const texRows = [
        `${headerCells.map((c) => `\\textbf{${c}}`).join(' & ')} \\\\`,
        '\\midrule',
        ...dataRows.map((row) => `${headerCells.map((_, cIdx) => row[cIdx] ?? '').join(' & ')} \\\\`),
      ].join('\n');
      bodyBlocks.push([
        '\\begin{table}[htbp]', '  \\centering', '  \\small', `  \\begin{tabular}{${'l'.repeat(headerCells.length)}}`,
        '  \\toprule', texRows, '  \\bottomrule', '  \\end{tabular}', '\\end{table}',
      ].join('\n'));
      i = nextIndex;
      continue;
    }

    const headingMatch = trimmed.match(/^(#{2,6})\s+(.+)$/);
    if (headingMatch) {
      closeList();
      const level = headingMatch[1].length;
      const text = level === 2 ? headingMatch[2].replace(/^\d{1,2}\.\s*/, '').trim() : headingMatch[2].trim();
      if (level === 2 && /^grounded reference ledger$/i.test(text)) break;
      const cmd = level === 2 ? 'section' : level === 3 ? 'subsection' : level === 4 ? 'subsubsection' : 'paragraph';
      bodyBlocks.push(`\\${cmd}{${inline(text)}}`);
      i += 1;
      continue;
    }

    const bullet = trimmed.match(/^[-*+]\s+(.+)$/);
    const ordered = !bullet ? trimmed.match(/^\d+\.\s+(.+)$/) : null;
    if (bullet || ordered) {
      const targetList = bullet ? 'itemize' : 'enumerate';
      if (openList && openList !== targetList) closeList();
      if (!openList) { bodyBlocks.push(`\\begin{${targetList}}`); openList = targetList; }
      bodyBlocks.push(`  \\item ${inline((bullet || ordered)![1])}`);
      i += 1;
      continue;
    }

    closeList();
    bodyBlocks.push(trimmed ? inline(trimmed) : '');
    i += 1;
  }

  closeList();

  const bibItems = session.evidence
    .filter((e) => !e.isRetracted && keyByEvidenceId[e.id])
    .map((ev) => {
      const auth = ev.authors?.length ? `${escapeTeXText(ev.authors.slice(0, 4).join(', '))}${ev.authors.length > 4 ? ' et al.' : ''}. ` : '';
      const venue = ev.venue ? `\\textit{${escapeTeXText(ev.venue)}}. ` : '';
      const doi = ev.doi ? `DOI: \\href{https://doi.org/${escapeTeXUriSafe(ev.doi)}}{${escapeTeXText(ev.doi)}}. ` : '';
      const url = ev.url && /^https?:\/\//i.test(ev.url) ? `\\url{${escapeTeXUriSafe(ev.url)}}` : '';
      return `\\bibitem{${keyByEvidenceId[ev.id]}} ${auth}(${extractYearFromEvidence(ev)}). ${escapeTeXText(ev.title)}. ${venue}${doi}${url}`;
    })
    .join('\n');

  const abstractSection = abstractLines.length ? `\\begin{abstract}\n${abstractLines.join('\n')}\n\\end{abstract}\n` : '';

  const bibliographySection = includeReferences
    ? [
        '',
        '\\IfFileExists{references.bib}{%',
        `  \\bibliographystyle{${BIB_STYLE[style]}}`,
        '  \\bibliography{references}',
        '}{%',
        '\\begin{thebibliography}{99}',
        bibItems,
        '\\end{thebibliography}',
        '}',
      ]
    : [];

  const protocolAppendixLatex = options.protocol
    ? (() => {
        const pr = options.protocol;
        const spec = pr.spec;
        const lines: string[] = [
          '',
          '\\section*{Appendix: Research Protocol \\& Reproducibility}',
          '\\begin{itemize}',
          `  \\item \\textbf{Protocol:} ${escapeTeXText(pr.title)} (v${pr.version}, ID \\texttt{${escapeTeXText(pr.id)}})`,
          `  \\item \\textbf{SHA-256 Digest:} \\texttt{${escapeTeXText(pr.sha256)}}`,
          `  \\item \\textbf{Date Window:} ${escapeTeXText(spec.dateWindow.fromDate || 'unbounded')} to ${escapeTeXText(spec.dateWindow.toDate || 'present')}`,
          `  \\item \\textbf{Databases:} ${escapeTeXText(spec.databases.join(', ') || 'none recorded')}`,
          `  \\item \\textbf{Search Strings:} ${spec.searchStrings.length ? spec.searchStrings.map((q) => `\\texttt{${escapeTeXText(q)}}`).join('; ') : 'none recorded'}`,
          `  \\item \\textbf{Inclusion Criteria:} ${escapeTeXText(spec.inclusionCriteria.join('; ') || 'none recorded')}`,
          `  \\item \\textbf{Exclusion Criteria:} ${escapeTeXText(spec.exclusionCriteria.join('; ') || 'none recorded')}`,
          `  \\item \\textbf{Prompt SHA-256:} system=\\texttt{${escapeTeXText(spec.prompts.systemPromptSha256.slice(0, 16))}}, research=\\texttt{${escapeTeXText(spec.prompts.researchPromptSha256.slice(0, 16))}}`,
          `  \\item \\textbf{Reproducibility Note:} ${escapeTeXText(spec.honestyNote)}`,
          '\\end{itemize}',
        ];
        return lines;
      })()
    : [];

  return [
    '\\documentclass[11pt,a4paper]{article}',
    `% Citation Style: ${style.toUpperCase()}`,
    '\\usepackage[utf8]{inputenc}',
    '\\usepackage[T1]{fontenc}',
    '\\usepackage[margin=1in]{geometry}',
    '\\usepackage{amsmath,amssymb}',
    '\\usepackage{booktabs}',
    '\\usepackage{graphicx}',
    ...(figureCounter > 0 ? ['\\usepackage{svg}'] : []),
    '\\usepackage{hyperref}',
    '\\usepackage{url}',
    '',
    `\\title{${escapeTeXText(docTitle)}}`,
    '\\author{Council Multi-Agent Research Synthesis}',
    '\\date{\\today}',
    '',
    '\\begin{document}',
    '\\maketitle',
    abstractSection,
    bodyBlocks.join('\n').replace(/\n{3,}/g, '\n\n'),
    ...bibliographySection,
    ...protocolAppendixLatex,
    '\\end{document}',
    '',
  ].join('\n');
}

function escapeCsvCell(raw: string): string {
  const cleaned = String(raw ?? '').replace(/\r?\n/g, ' ').trim();
  const formulaSafe = /^[=+@]/.test(cleaned) || (/^-/.test(cleaned) && !/^-\d+(?:\.\d+)?$/.test(cleaned)) ? `'${cleaned}` : cleaned;
  return /[",]/.test(formulaSafe) ? `"${formulaSafe.replace(/"/g, '""')}"` : formulaSafe;
}

export function exportExtractionMatrixToCsv(matrix: EvidenceExtractionMatrix, evidence: EvidenceRecord[]): string {
  const evMap = new Map(evidence.map((e) => [e.id, e]));
  const headers = ['Evidence ID', 'Title', 'Authors', 'Year', 'Venue / Engine', 'DOI', 'Citations', 'URL', ...matrix.columns.map((c) => c.label)];
  const csvRows = [headers.map(escapeCsvCell).join(',')];
  for (const row of matrix.rows) {
    const ev = evMap.get(row.evidenceId);
    if (!ev || ev.isRetracted) continue;
    const cols = [
      ev.id, ev.title, ev.authors?.join('; ') || '', extractYearFromEvidence(ev),
      ev.venue || ev.provider, ev.doi || '', typeof ev.citationCount === 'number' ? String(ev.citationCount) : '', ev.url,
      ...matrix.columns.map((col) => row.cells[col.id]?.value || 'Not reported'),
    ];
    csvRows.push(cols.map(escapeCsvCell).join(','));
  }
  return `\uFEFF${csvRows.join('\n')}\n`;
}

function truncateClean(text: string | undefined, maxLen: number): string {
  const cleaned = (text ?? '').replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  const slice = cleaned.slice(0, maxLen);
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace > Math.floor(maxLen * 0.65) ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[,;:\-–—]+$/, '').trim()}…`;
}

export function normalizeExtractionMatrix(
  raw: {
    columns?: Array<{ id?: string; label?: string; description?: string; isCustom?: boolean }>;
    rows?: Array<{ evidenceId?: string; cells?: Record<string, { value?: string; quote?: string; confidence?: string }> }>;
  },
  evidence: EvidenceRecord[],
  model?: string,
): EvidenceExtractionMatrix {
  const validIds = new Set(evidence.filter((e) => !e.isRetracted).map((e) => e.id));
  const rawCols = Array.isArray(raw.columns) && raw.columns.length > 0 ? raw.columns : DEFAULT_MATRIX_COLUMNS;
  const seenColIds = new Set<string>();
  const columns: ExtractionMatrixColumn[] = [];
  rawCols.forEach((c, idx) => {
    const label = (c.label || '').trim();
    if (!label) return;
    const baseId = (c.id || label).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || `col_${idx + 1}`;
    const id = seenColIds.has(baseId) ? `${baseId}_${idx + 1}` : baseId;
    seenColIds.add(id);
    columns.push({ id, label: label.slice(0, 64), description: (c.description || '').trim().slice(0, 180), isCustom: Boolean(c.isCustom) });
  });

  const finalColumns = columns.length > 0 ? columns : [...DEFAULT_MATRIX_COLUMNS];
  const rowMap = new Map<string, ExtractionMatrixRow>();
  for (const r of raw.rows ?? []) {
    const evId = String(r.evidenceId ?? '').trim();
    if (!validIds.has(evId)) continue;
    const cells: Record<string, ExtractionMatrixCell> = {};
    for (const col of finalColumns) {
      const rawCell = r.cells?.[col.id];
      const val = (rawCell?.value ?? '').trim();
      const rawConf = String(rawCell?.confidence ?? '').toLowerCase();
      const confidence: ExtractionMatrixCell['confidence'] =
        !val || /^not reported|n\/a|none$/i.test(val)
          ? 'not_reported'
          : rawConf === 'high' || rawConf === 'medium' || rawConf === 'low'
            ? rawConf
            : 'medium';
      cells[col.id] = { value: val || 'Not reported', quote: rawCell?.quote ? truncateClean(rawCell.quote, 260) : undefined, confidence };
    }
    rowMap.set(evId, { evidenceId: evId, cells });
  }
  return { generatedAt: new Date().toISOString(), model, columns: finalColumns, rows: Array.from(rowMap.values()) };
}

export function buildFallbackExtractionMatrix(evidence: EvidenceRecord[]): EvidenceExtractionMatrix {
  const rows: ExtractionMatrixRow[] = evidence.filter((e) => !e.isRetracted).slice(0, 24).map((ev) => {
    const numericMatch = (ev.fullTextExcerpt || ev.rawSnippet).match(
      /([^.?!]*\b\d+(?:\.\d+)?\s*(?:%|GW|MW|TWh|kWh|GWh|yr|years|months|ms|mS\/cm|\$|€|billion|million|x|times)[^.?!]*)/i,
    );
    const sentences = ev.rawSnippet.split(/(?<=[.!?])\s+/);
    const firstFact = ev.extractedFacts?.[0] || sentences[0] || ev.rawSnippet;
    const secondFact = ev.extractedFacts?.[1] || sentences[1] || '';
    const scopeStr = ev.venue
      ? `${ev.venue}${ev.publicationYear ? ` (${ev.publicationYear})` : ''}`
      : ev.provider === 'vault_rag'
        ? 'Primary Knowledge Vault document'
        : `Retrieved via ${ev.provider}${ev.publishedDate ? ` (${ev.publishedDate})` : ''}`;
    const quote = truncateClean(ev.rawSnippet, 220);
    return {
      evidenceId: ev.id,
      cells: {
        methodology: { value: scopeStr, confidence: 'medium' },
        primary_metric: { value: truncateClean(numericMatch ? numericMatch[1] : firstFact, 170), quote, confidence: numericMatch ? 'high' : 'medium' },
        key_mechanism: { value: truncateClean(secondFact || firstFact, 180), quote, confidence: 'medium' },
        limitations: {
          value: ev.citationHop
            ? `1-hop ${ev.citationRelation === 'cited_by' ? 'forward citing' : 'backward reference'} study; verify boundary scope`
            : 'Single-source scope; cross-verify against competing studies',
          confidence: 'low',
        },
      },
    };
  });
  return { generatedAt: new Date().toISOString(), model: 'deterministic-baseline', columns: [...DEFAULT_MATRIX_COLUMNS], rows };
}

function escapeTypstText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/([#*$@_<>`[\]])/g, '\\$1');
}

function convertInlineMarkdownToTypst(line: string): string {
  const { text: afterMath, tokens: mathTokens } = tokenizeInlineMath(line, 'TYPMATH');
  const codeTokens: string[] = [];
  const linkTokens: string[] = [];
  const supTokens: string[] = [];
  const boldTokens: string[] = [];
  const italicTokens: string[] = [];

  const tokenized = afterMath
    .replace(/@@TYPMATH(\d+)@@/g, (_m, idx) => `COUNCILTYPMATH${idx}END`)
    .replace(/`([^`]+)`/g, (_m, code: string) => { codeTokens.push(`\`${code.replace(/`/g, '')}\``); return `COUNCILTYPCODE${codeTokens.length - 1}END`; })
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_m, label: string, url: string) => {
      linkTokens.push(`#link("${url.replace(/"/g, '%22')}")[${escapeTypstText(label)}]`);
      return `COUNCILTYPLINK${linkTokens.length - 1}END`;
    })
    .replace(/\^(\d+(?:,\d+)*)/g, (_m, nums: string) => { supTokens.push(`#super[${nums}]`); return `COUNCILTYPSUP${supTokens.length - 1}END`; })
    .replace(/\*\*([^*]+)\*\*/g, (_m, inner: string) => { boldTokens.push(`*${escapeTypstText(inner)}*`); return `COUNCILTYPBOLD${boldTokens.length - 1}END`; })
    .replace(/\*([^*]+)\*/g, (_m, inner: string) => { italicTokens.push(`_${escapeTypstText(inner)}_`); return `COUNCILTYPITALIC${italicTokens.length - 1}END`; });

  return escapeTypstText(tokenized)
    .replace(/COUNCILTYPITALIC(\d+)END/g, (_m, idx) => italicTokens[Number(idx)] ?? '')
    .replace(/COUNCILTYPBOLD(\d+)END/g, (_m, idx) => boldTokens[Number(idx)] ?? '')
    .replace(/COUNCILTYPSUP(\d+)END/g, (_m, idx) => supTokens[Number(idx)] ?? '')
    .replace(/COUNCILTYPLINK(\d+)END/g, (_m, idx) => linkTokens[Number(idx)] ?? '')
    .replace(/COUNCILTYPCODE(\d+)END/g, (_m, idx) => codeTokens[Number(idx)] ?? '')
    .replace(/COUNCILTYPMATH(\d+)END/g, (_m, idx) => mathTokens[Number(idx)] ?? '');
}

function buildInlineSvgForVisual(fig: ParsedVisualSummary): string {
  const escXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  if (fig.columns && fig.rows?.length) {
    const maxVal = Math.max(1, ...fig.rows.map((r) => Number(r[1])).filter(Number.isFinite));
    const height = 54 + fig.rows.length * 32;
    const bars = fig.rows.slice(0, 8).map((row, idx) => {
      const y = 36 + idx * 32;
      const val = Number(row[1]);
      const width = Number.isFinite(val) ? Math.max(8, Math.round((Math.abs(val) / maxVal) * 280)) : 20;
      return `<text x="12" y="${y + 15}" font-size="11" font-family="sans-serif" fill="#12171D">${escXml(String(row[0] ?? '').slice(0, 22))}</text><rect x="160" y="${y}" width="${width}" height="22" rx="3" fill="#164E63"/><text x="${168 + width}" y="${y + 15}" font-size="10.5" font-family="monospace" fill="#12171D">${escXml(String(row[1] ?? ''))}</text>`;
    }).join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" width="540" height="${height}" viewBox="0 0 540 ${height}"><rect width="100%" height="100%" fill="#FAF9F6" stroke="#DDD8CC"/><text x="12" y="22" font-size="12" font-weight="600" font-family="sans-serif" fill="#12171D">${escXml(fig.title.slice(0, 64))}</text>${bars}</svg>`;
  }
  const nodes = fig.nodeSummary?.length ? fig.nodeSummary.slice(0, 5) : [fig.title];
  const boxW = Math.floor(480 / Math.max(1, nodes.length)) - 12;
  const boxes = nodes.map((label, idx) => {
    const x = 16 + idx * (boxW + 12);
    const arrow = idx < nodes.length - 1 ? `<line x1="${x + boxW}" y1="54" x2="${x + boxW + 10}" y2="54" stroke="#64748B" stroke-width="1.5"/>` : '';
    return `<rect x="${x}" y="34" width="${boxW}" height="40" rx="6" fill="#FFFFFF" stroke="#164E63" stroke-width="1.2"/><text x="${x + 8}" y="58" font-size="10" font-family="sans-serif" fill="#12171D">${escXml(label.slice(0, 18))}</text>${arrow}`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="520" height="92" viewBox="0 0 520 92"><rect width="100%" height="100%" fill="#FAF9F6" stroke="#DDD8CC"/><text x="16" y="20" font-size="11.5" font-weight="600" font-family="sans-serif" fill="#12171D">${escXml(fig.title.slice(0, 64))}</text>${boxes}</svg>`;
}

export function exportReportToTypst(
  session: Pick<CouncilSession, 'title' | 'report' | 'evidence'>,
  style: CslStyleId = 'apa',
  options: ScholarlyExportOptions = {},
): string {
  const includeReferences = options.includeReferences ?? true;
  const strippedLedger = stripManuscriptReferences(session.report.markdown || '').replace(/\r\n/g, '\n').trimEnd();
  const { markdown: cslMd, citedOrder } = formatInlineCitationsInMarkdown(strippedLedger, session.evidence, style);
  const bibliography = includeReferences ? formatBibliography(session.evidence, style, citedOrder) : [];
  const lines = cslMd.split('\n');
  let docTitle = session.report.title || session.title || 'Council Research Report';
  const bodyBlocks: string[] = [];
  let figureCounter = 0;

  for (let i = 0; i < lines.length; ) {
    const trimmed = lines[i].trim();

    if (trimmed.startsWith('$$')) {
      const { content, nextIndex } = readDelimitedMath(lines, i, '$$', '$$');
      bodyBlocks.push(`$ ${content} $`);
      i = nextIndex;
      continue;
    }

    if (trimmed.startsWith('```')) {
      const fenceLang = trimmed.slice(3).trim().toLowerCase();
      const fenceLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) { fenceLines.push(lines[i]); i += 1; }
      i += 1;
      if (fenceLang === 'math' || fenceLang === 'latex' || fenceLang === 'tex') {
        bodyBlocks.push(`$ ${fenceLines.join('\n').trim()} $`);
      } else if (fenceLang.startsWith('council-')) {
        figureCounter += 1;
        const fig = parseVisualFenceForExport(fenceLines.join('\n'), figureCounter);
        const svgContent = buildInlineSvgForVisual(fig).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        const tableLines = fig.columns && fig.rows?.length
          ? [
              `  #table(columns: ${fig.columns.length}, inset: 5pt, stroke: 0.5pt + luma(210),`,
              `    ${fig.columns.map((c) => `[*${escapeTypstText(c)}*]`).join(', ')},`,
              ...fig.rows.map((row) => `    ${row.map((cell) => `[${escapeTypstText(String(cell))}]`).join(', ')},`),
              '  )',
            ]
          : [];
        bodyBlocks.push([
          '#figure(', '  stack(spacing: 8pt,', `    image.decode("${svgContent}", width: 92%),`,
          ...tableLines, '  ),', `  caption: [${escapeTypstText(fig.caption)}],`, `) <${fig.slug}>`,
        ].join('\n'));
      } else {
        bodyBlocks.push(`\`\`\`${fenceLang}\n${fenceLines.join('\n')}\n\`\`\``);
      }
      continue;
    }

    if (/^#\s+/.test(trimmed)) { docTitle = trimmed.replace(/^#\s+/, '').trim(); i += 1; continue; }

    if (trimmed.startsWith('>')) {
      const { calloutLabel, joined, nextIndex } = readBlockquote(lines, i);
      const prefix = calloutLabel ? `*${escapeTypstText(calloutLabel.toUpperCase())}:* ` : '';
      bodyBlocks.push(`#block(fill: luma(246), stroke: (left: 2.5pt + rgb("#164E63")), inset: 10pt, width: 100%)[${prefix}${convertInlineMarkdownToTypst(joined)}]`);
      i = nextIndex;
      continue;
    }

    if (/^[-*_]{3,}$/.test(trimmed)) { bodyBlocks.push('#line(length: 100%, stroke: 0.5pt + luma(200))'); i += 1; continue; }

    if (trimmed.startsWith('|') && i + 1 < lines.length && /^\|?[\s:|-]+\|/.test(lines[i + 1].trim())) {
      const { headerCells, dataRows, nextIndex } = readPipeTable(lines, i, convertInlineMarkdownToTypst);
      const rowsTypst = [
        `  table.header(${headerCells.map((c) => `[*${c}*]`).join(', ')}),`,
        ...dataRows.map((row) => `  ${headerCells.map((_, cIdx) => `[${row[cIdx] ?? ''}]`).join(', ')},`),
      ].join('\n');
      bodyBlocks.push(`#table(\n  columns: ${headerCells.length},\n  inset: 6pt,\n  stroke: 0.5pt + luma(205),\n${rowsTypst}\n)`);
      i = nextIndex;
      continue;
    }

    const headingMatch = trimmed.match(/^(#{2,6})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = level === 2 ? headingMatch[2].replace(/^\d{1,2}\.\s*/, '').trim() : headingMatch[2].trim();
      bodyBlocks.push(`${'='.repeat(Math.min(4, level - 1))} ${convertInlineMarkdownToTypst(text)}`);
      i += 1;
      continue;
    }

    const bullet = trimmed.match(/^[-*+]\s+(.+)$/);
    if (bullet) { bodyBlocks.push(`- ${convertInlineMarkdownToTypst(bullet[1])}`); i += 1; continue; }
    const ordered = trimmed.match(/^\d+\.\s+(.+)$/);
    if (ordered) { bodyBlocks.push(`+ ${convertInlineMarkdownToTypst(ordered[1])}`); i += 1; continue; }

    bodyBlocks.push(trimmed ? convertInlineMarkdownToTypst(trimmed) : '');
    i += 1;
  }

  const refHeading = style === 'mla' ? 'Works Cited' : 'References';
  const refEntries = bibliography.map((item) => `#par(hanging-indent: 1.5em)[${convertInlineMarkdownToTypst(item.formatted)}]`);

  const protocolAppendixTypst = options.protocol
    ? (() => {
        const pr = options.protocol;
        const spec = pr.spec;
        return [
          '',
          '#heading(numbering: none)[Appendix: Research Protocol & Reproducibility]',
          '',
          `- *Protocol:* ${escapeTypstText(pr.title)} (v${pr.version}, \`${pr.id}\`)`,
          `- *SHA-256 Digest:* \`${pr.sha256}\``,
          `- *Date Window:* ${escapeTypstText(spec.dateWindow.fromDate || 'unbounded')} to ${escapeTypstText(spec.dateWindow.toDate || 'present')}`,
          `- *Databases:* ${escapeTypstText(spec.databases.join(', ') || 'none recorded')}`,
          `- *Search Strings:* ${spec.searchStrings.length ? spec.searchStrings.map((q) => escapeTypstText(q)).join('; ') : 'none recorded'}`,
          `- *Inclusion Criteria:* ${escapeTypstText(spec.inclusionCriteria.join('; ') || 'none recorded')}`,
          `- *Exclusion Criteria:* ${escapeTypstText(spec.exclusionCriteria.join('; ') || 'none recorded')}`,
          `- *Reproducibility Note:* ${escapeTypstText(spec.honestyNote)}`,
        ];
      })()
    : [];

  return [
    `// Typst Publication Manuscript generated by /council (Citation Style: ${style.toUpperCase()})`,
    '#set page(paper: "a4", margin: 1in, numbering: "1")',
    '#set text(font: "New Computer Modern", size: 10.5pt, fill: rgb("#12171D"))',
    '#set par(justify: true, leading: 0.65em)',
    '#set heading(numbering: "1.1")',
    '',
    '#align(center)[',
    `  #text(size: 18pt, weight: "bold")[${escapeTypstText(docTitle)}]`,
    '  #v(0.4em)',
    `  #text(size: 10pt, fill: luma(90))[Council Multi-Agent Research Synthesis · Citation Style: ${style.toUpperCase()}]`,
    ']',
    '#v(1em)',
    '',
    bodyBlocks.join('\n').replace(/\n{3,}/g, '\n\n'),
    '',
    ...(refEntries.length ? [`#heading(numbering: none)[${refHeading}]`, '', ...refEntries] : []),
    ...protocolAppendixTypst,
    '',
  ].join('\n');
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256HexSync(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i += 1) {
      const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + SHA256_K[i] + w[i]) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    const vals = [a, b, c, d, e, f, g, h];
    for (let i = 0; i < 8; i += 1) H[i] = (H[i] + vals[i]) >>> 0;
  }
  return Array.from(H, (n) => n.toString(16).padStart(8, '0')).join('');
}

export function buildAuditManifest(
  session: Pick<CouncilSession, 'id' | 'title' | 'report' | 'evidence' | 'citations' | 'defaultModel'>,
  options?: { protocol?: ResearchProtocolManifestEntry | null },
): ResearchAuditManifest {
  const evMap = new Map(session.evidence.map((e) => [e.id, e]));
  const hashByEvId = new Map(
    session.evidence.map((ev) => [ev.id, sha256HexSync([ev.id, ev.title, ev.url, ev.doi || '', ev.rawSnippet, ev.fullTextExcerpt || ''].join('|'))]),
  );

  const makeClaim = (
    base: Pick<AuditManifestClaimEntry, 'checkId' | 'sectionSlug' | 'claimText' | 'evidenceId' | 'verdict' | 'auditor' | 'auditorNote' | 'checkedAt'>,
  ): AuditManifestClaimEntry => {
    const ev = evMap.get(base.evidenceId);
    return {
      ...base,
      sourceTitle: ev?.title || `Unresolved Source (${base.evidenceId})`,
      sourceUrl: ev?.url,
      doi: ev?.doi,
      contentSha256: hashByEvId.get(base.evidenceId) ?? sha256HexSync(base.evidenceId),
      epistemicTier: ev?.epistemicTier,
      verbatimQuote: ev?.rawSnippet ? truncateClean(ev.rawSnippet, 360) : undefined,
      pageNumber: ev?.vaultPageNumber,
      bboxes: ev?.vaultBboxes,
    };
  };

  const auditedEvIds = new Set<string>();
  const claims: AuditManifestClaimEntry[] = (session.citations ?? []).map((check) => {
    auditedEvIds.add(check.evidenceId);
    return makeClaim({
      checkId: check.id,
      sectionSlug: check.sectionSlug,
      claimText: check.claimText,
      evidenceId: check.evidenceId,
      verdict: check.verdict,
      auditor: check.auditor,
      auditorNote: check.auditorNote,
      checkedAt: check.checkedAt,
    });
  });

  const reportMd = session.report?.markdown || '';
  const citedIdsInReport = new Set<string>();
  for (const m of reportMd.matchAll(/\[((?:ev-\d+)(?:\s*,\s*ev-\d+)*)\]/g)) {
    for (const part of m[1].split(/\s*,\s*/)) if (part.trim()) citedIdsInReport.add(part.trim());
  }
  const fallbackCheckedAt = session.report?.updatedAt || new Date().toISOString();
  for (const evId of citedIdsInReport) {
    if (auditedEvIds.has(evId)) continue;
    claims.push(makeClaim({
      checkId: `unaudited-${evId}`,
      sectionSlug: 'manuscript',
      claimText: `Citation [${evId}] referenced in manuscript without an explicit claim-level audit record.`,
      evidenceId: evId,
      verdict: 'unaudited',
      auditor: 'unverified',
      auditorNote: 'No NLI entailment check recorded for this cited source.',
      checkedAt: fallbackCheckedAt,
    }));
  }

  const tierBreakdown: Record<EpistemicTier, number> = { 1: 0, 2: 0, 3: 0, 4: 0 };
  let retractedCount = 0;
  const sources = session.evidence.map((ev) => {
    if (ev.isRetracted) retractedCount += 1;
    const tier: EpistemicTier = ev.epistemicTier ?? 3;
    tierBreakdown[tier] = (tierBreakdown[tier] || 0) + 1;
    return {
      evidenceId: ev.id, title: ev.title, url: ev.url, doi: ev.doi, authors: ev.authors,
      publicationYear: ev.publicationYear, venue: ev.venue, epistemicTier: ev.epistemicTier,
      epistemicTierReason: ev.epistemicTierReason, isRetracted: ev.isRetracted,
      retractionNote: ev.retractionNote, citationStance: ev.citationStance, contentSha256: hashByEvId.get(ev.id)!,
    };
  });

  const counts = { verified: 0, partially_supported: 0, contradicted: 0, unsupported: 0, unaudited: 0 };
  for (const c of claims) counts[c.verdict in counts ? (c.verdict as keyof typeof counts) : 'unaudited'] += 1;

  return {
    version: '2.0',
    generatedAt: new Date().toISOString(),
    councilId: session.id,
    title: session.report?.title || session.title || 'Council Research Dossier',
    reportRevision: session.report?.revision ?? 1,
    reportSha256: sha256HexSync(reportMd),
    model: session.defaultModel,
    summary: {
      totalClaims: claims.length,
      verified: counts.verified,
      partiallySupported: counts.partially_supported,
      contradicted: counts.contradicted,
      unsupported: counts.unsupported,
      unaudited: counts.unaudited,
      evidenceCount: session.evidence.length,
      retractedCount,
      tierBreakdown,
    },
    claims,
    sources,
    ...(options?.protocol ? { protocol: options.protocol } : {}),
  };
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function exportAuditProofBundleHtml(
  session: Pick<CouncilSession, 'id' | 'title' | 'report' | 'evidence' | 'citations' | 'defaultModel'>,
  style: CslStyleId = 'apa',
  options: ScholarlyExportOptions = {},
): string {
  const includeReferences = options.includeReferences ?? true;
  const manifest = buildAuditManifest(session, { protocol: options.protocol });
  const bibliography = includeReferences ? formatBibliography(session.evidence, style) : [];
  const srcById = new Map(manifest.sources.map((s) => [s.evidenceId, s]));

  const claimCards = manifest.claims.map((c, idx) => {
    const safeHref = c.doi ? `https://doi.org/${encodeURIComponent(c.doi)}` : c.sourceUrl && /^https?:\/\//i.test(c.sourceUrl) ? c.sourceUrl : '';
    const badges = [
      `<span class="badge verdict-${escapeHtml(c.verdict)}">${escapeHtml(VERDICT_LABELS[c.verdict] || 'Unaudited')}</span>`,
      `<span class="badge mono">[${escapeHtml(c.evidenceId)}]</span>`,
      c.epistemicTier ? `<span class="badge tier">Tier ${c.epistemicTier}</span>` : '',
      c.pageNumber ? `<span class="badge mono">p.${c.pageNumber}</span>` : '',
    ].filter(Boolean).join('');
    return `<article class="claim-card" data-verdict="${escapeHtml(c.verdict)}"><div class="claim-head">${badges}<span class="meta-right mono">#${idx + 1} · ${escapeHtml(c.sectionSlug)}</span></div><p class="claim-text">${escapeHtml(c.claimText)}</p><details class="quote-box"><summary>Inspect Verbatim Source Quote &amp; Cryptographic Fingerprint</summary><div class="quote-inner"><div class="source-title">${safeHref ? `<a href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer">${escapeHtml(c.sourceTitle)}</a>` : escapeHtml(c.sourceTitle)}</div>${c.verbatimQuote ? `<blockquote>“${escapeHtml(c.verbatimQuote)}”</blockquote>` : '<p class="muted">No verbatim excerpt stored.</p>'}<div class="audit-note"><strong>Auditor (${escapeHtml(c.auditor)}):</strong> ${escapeHtml(c.auditorNote || 'No note recorded.')}</div><div class="hash-row mono">SHA-256: ${escapeHtml(c.contentSha256)} · Checked: ${escapeHtml(c.checkedAt)}</div></div></details></article>`;
  }).join('\n');

  const refItems = bibliography.map((item) => {
    const src = srcById.get(item.evidenceId);
    const htmlFormatted = escapeHtml(item.formatted).replace(/\*([^*]+)\*/g, '<em>$1</em>');
    return `<li><div class="ref-entry">${htmlFormatted}</div>${src ? `<div class="ref-meta mono">[${escapeHtml(src.evidenceId)}] · SHA-256: ${escapeHtml(src.contentSha256.slice(0, 16))}…${src.epistemicTier ? ` · Tier ${src.epistemicTier}` : ''}${src.isRetracted ? ' · RETRACTED' : ''}</div>` : ''}</li>`;
  }).join('\n');

  const referencesSectionHtml = includeReferences
    ? `\n    <section class="references"><h2>Reference Ledger (${escapeHtml(style.toUpperCase())})</h2>\n    <ol class="refs">${refItems || '<li>No active references indexed.</li>'}</ol></section>`
    : '';

  const protocolAppendixHtml = manifest.protocol
    ? (() => {
        const pr = manifest.protocol;
        const spec = pr.spec;
        return `\n    <section class="protocol-appendix"><h2>Research Protocol &amp; Reproducibility Appendix</h2><div class="claim-card"><div class="hash-row mono">Protocol: ${escapeHtml(pr.title)} (v${pr.version}) · ID: ${escapeHtml(pr.id)} · SHA-256: ${escapeHtml(pr.sha256)}</div><p class="claim-text"><strong>Databases:</strong> ${escapeHtml(spec.databases.join(', ') || 'None recorded')} · <strong>Date window:</strong> ${escapeHtml(spec.dateWindow.fromDate || 'unbounded')} to ${escapeHtml(spec.dateWindow.toDate || 'present')}</p><p class="claim-text"><strong>Search Strings:</strong> ${escapeHtml(spec.searchStrings.join(' | ') || 'None recorded')}</p><p class="claim-text"><strong>Inclusion:</strong> ${escapeHtml(spec.inclusionCriteria.join('; ') || 'None recorded')}</p><p class="claim-text"><strong>Exclusion:</strong> ${escapeHtml(spec.exclusionCriteria.join('; ') || 'None recorded')}</p><p class="audit-note">${escapeHtml(spec.honestyNote)}</p></div></section>`;
      })()
    : '';

  const s = manifest.summary;
  const stats: Array<[number, string, string?]> = [
    [s.verified, 'Verified', 'var(--ok)'], [s.partiallySupported, 'Partially Supported', 'var(--warn)'],
    [s.contradicted, 'Contradicted', 'var(--bad)'], [s.unsupported, 'Unsupported', 'var(--bad)'],
    [s.unaudited, 'Unaudited'], [s.evidenceCount, 'Indexed Sources'],
  ];
  const filters: Array<[string, string, number]> = [
    ['all', 'All', s.totalClaims], ['verified', 'Verified', s.verified],
    ['partially_supported', 'Partially Supported', s.partiallySupported],
    ['contradicted', 'Contradicted', s.contradicted], ['unsupported', 'Unsupported', s.unsupported],
    ['unaudited', 'Unaudited', s.unaudited],
  ];
  const manifestJsonSafe = JSON.stringify(manifest, null, 2)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:;" />
  <title>Verifiable Research Dossier — ${escapeHtml(manifest.title)}</title>
  <style>
    :root{--paper:#FAF9F6;--card:#FFFFFF;--ink:#12171D;--muted:#5A6472;--border:#E2DDD2;--accent:#164E63;--ok:#15803D;--warn:#B45309;--bad:#B91C1C}
    *{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;line-height:1.55}
    .wrap{max-width:980px;margin:0 auto;padding:36px 24px 72px}header{border-bottom:2px solid var(--ink);padding-bottom:18px;margin-bottom:24px}
    .eyebrow{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--accent)}
    h1{font-family:Georgia,"Times New Roman",serif;font-size:28px;margin:6px 0 8px;line-height:1.2}.submeta{font-size:12px;color:var(--muted);display:flex;flex-wrap:wrap;gap:14px}
    .mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}.scoreboard{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin:20px 0 28px}
    .stat{background:var(--card);border:1px solid var(--border);border-radius:10px;padding:12px 14px}.stat-num{font-size:24px;font-weight:700;font-family:ui-monospace,monospace}
    .stat-label{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}.filters{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:16px}
    .filter-btn{border:1px solid var(--border);background:var(--card);color:var(--ink);padding:6px 12px;border-radius:999px;font-size:12px;cursor:pointer}
    .filter-btn.active{background:var(--ink);color:var(--paper);border-color:var(--ink)}.claim-card{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:16px 18px;margin-bottom:12px}
    .claim-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:8px}.meta-right{margin-left:auto;font-size:11px;color:var(--muted)}
    .badge{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;background:#EFECE5;color:var(--ink)}
    .verdict-verified{background:#DCFCE7;color:var(--ok)}.verdict-partially_supported{background:#FEF3C7;color:var(--warn)}
    .verdict-contradicted,.verdict-unsupported{background:#FEE2E2;color:var(--bad)}.verdict-unaudited,.verdict-pending{background:#E5E7EB;color:#374151}
    .claim-text{margin:0 0 10px;font-size:14.5px}.quote-box summary{cursor:pointer;font-size:12px;color:var(--accent);font-weight:500}
    .quote-inner{margin-top:10px;padding-top:10px;border-top:1px solid var(--border);font-size:13px}.source-title{font-weight:600;margin-bottom:6px}
    .source-title a{color:var(--accent);text-decoration:none}blockquote{margin:8px 0;padding:8px 12px;background:#F5F3EE;border-left:3px solid var(--accent);color:#27303A;font-style:italic}
    .audit-note{margin-top:6px;color:#334155}.hash-row{margin-top:8px;font-size:11px;color:var(--muted);word-break:break-all}
    h2{font-family:Georgia,"Times New Roman",serif;font-size:20px;margin:32px 0 12px;border-bottom:1px solid var(--border);padding-bottom:6px}
    ol.refs{padding-left:20px}ol.refs li{margin-bottom:12px}.ref-meta{font-size:11px;color:var(--muted);margin-top:3px}
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div class="eyebrow">Council Verifiable Research Dossier · Audit Proof Bundle v2.0</div>
      <h1>${escapeHtml(manifest.title)}</h1>
      <div class="submeta mono"><span>Council: ${escapeHtml(manifest.councilId)}</span><span>Rev: ${manifest.reportRevision}</span><span>Style: ${escapeHtml(style.toUpperCase())}</span><span>Report SHA-256: ${escapeHtml(manifest.reportSha256.slice(0, 16))}…</span><span>Generated: ${escapeHtml(manifest.generatedAt)}</span></div>
    </header>
    <section class="scoreboard" aria-label="Epistemic Audit Scoreboard">${stats.map(([n, label, color]) => `<div class="stat"><div class="stat-num"${color ? ` style="color:${color}"` : ''}>${n}</div><div class="stat-label">${label}</div></div>`).join('')}</section>
    <h2>Claim-to-Quote Verification Ledger (${s.totalClaims})</h2>
    <div class="filters" role="group" aria-label="Filter claims by verdict">${filters.map(([key, label, n], i) => `<button type="button" class="filter-btn${i === 0 ? ' active' : ''}" data-filter="${key}">${label} (${n})</button>`).join('')}</div>
    <div id="claims-list">${claimCards || '<p class="muted">No citation checks recorded for this session.</p>'}</div>${referencesSectionHtml}${protocolAppendixHtml}
  </div>
  <script type="application/json" id="council-audit-manifest">${manifestJsonSafe}</script>
  <script>(function(){var b=document.querySelectorAll('.filter-btn'),c=document.querySelectorAll('.claim-card');b.forEach(function(x){x.addEventListener('click',function(){b.forEach(function(y){y.classList.remove('active')});x.classList.add('active');var f=x.getAttribute('data-filter');c.forEach(function(k){k.style.display=f==='all'||k.getAttribute('data-verdict')===f?'':'none'})})})})();</script>
</body>
</html>
`;
}

// ---------------------------------------------------------------------------
// WS10: Self-Contained Read-Only Shareable HTML & Print-Ready PDF Provenance
// ---------------------------------------------------------------------------

export interface ShareableReportHtmlOptions extends ScholarlyExportOptions {
  provenance?: ReportProvenanceResponse | null;
  comments?: ReportCommentRecord[];
  includeComments?: boolean;
  includeProvenanceAppendix?: boolean;
  protocolMarkdown?: string | null;
  printMode?: boolean;
}

function sanitizeSafeUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^#[a-zA-Z0-9._:-]+$/.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function renderInlineSafeMarkdown(
  rawLine: string,
  verdictByEvId: Map<string, string>,
): string {
  const tokens: string[] = [];
  const stash = (html: string): string => {
    const key = `@@TOK${tokens.length}@@`;
    tokens.push(html);
    return key;
  };

  // First escape raw text completely so user/HTML payloads cannot inject tags or attrs.
  let working = escapeHtml(rawLine);

  // Inline code spans (already escaped).
  working = working.replace(/`([^`]+)`/g, (_m, code: string) =>
    stash(`<code>${code}</code>`),
  );

  // Safe links [label](url): reject javascript:, data:, vbscript:.
  working = working.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, rawUrlEscaped: string) => {
    const unescaped = rawUrlEscaped
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'");
    const safeUrl = sanitizeSafeUrl(unescaped);
    if (!safeUrl) return stash(label);
    const external = safeUrl.startsWith('http://') || safeUrl.startsWith('https://');
    return stash(
      `<a href="${escapeHtml(safeUrl)}"${external ? ' target="_blank" rel="noopener noreferrer"' : ''}>${label}</a>`,
    );
  });

  // Inline clickable [ev-N] citations linking straight to the Evidence Ledger.
  working = working.replace(/\[((?:ev-\d+)(?:\s*,\s*ev-\d+)*)\]/g, (_m, group: string) => {
    const pills = group
      .split(/\s*,\s*/)
      .map((rawId) => {
        const id = rawId.trim();
        const verdict = verdictByEvId.get(id) ?? 'unaudited';
        return `<a class="cite-pill cite-${escapeHtml(verdict)}" href="#evidence-${escapeHtml(id)}" data-ev-ref="${escapeHtml(id)}" title="Jump to evidence ${escapeHtml(id)}">[${escapeHtml(id)}]</a>`;
      })
      .join(' ');
    return stash(pills);
  });

  // Bold and italic formatting on escaped prose.
  working = working
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');

  return working.replace(/@@TOK(\d+)@@/g, (_m, idx: string) => tokens[Number(idx)] ?? '');
}

function splitMarkdownTableRow(rowLine: string): string[] {
  const trimmed = rowLine.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split(/(?<!\\)\|/).map((cell) => cell.replace(/\\\|/g, '|').trim());
}

/**
 * Pure, strictly XSS-escaped Markdown → HTML renderer for offline read-only reports.
 */
export function renderMarkdownToSafeHtml(
  markdown: string,
  verdictByEvId: Map<string, string> = new Map(),
): string {
  const lines = markdown.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const out: string[] = [];
  let figIndex = 0;
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code blocks & Council visual blocks
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim().toLowerCase();
      const bodyLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        bodyLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const body = bodyLines.join('\n');

      if (lang === 'council-visual' || lang === 'council-figure') {
        figIndex += 1;
        const parsed = parseVisualFenceForExport(body, figIndex);
        let tableHtml = '';
        if (parsed.columns && parsed.rows && parsed.rows.length > 0) {
          const ths = parsed.columns.map((c) => `<th>${escapeHtml(c)}</th>`).join('');
          const trs = parsed.rows
            .map((r) => `<tr>${r.map((cell) => `<td>${escapeHtml(String(cell))}</td>`).join('')}</tr>`)
            .join('');
          tableHtml = `<div class="table-wrap"><table class="data-table"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`;
        } else if (parsed.nodeSummary?.length) {
          tableHtml = `<ul class="fig-nodes">${parsed.nodeSummary.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}</ul>`;
        }
        const srcLinks = parsed.sourceIds
          .map((id) => `<a class="cite-pill" href="#evidence-${escapeHtml(id)}">[${escapeHtml(id)}]</a>`)
          .join(' ');
        out.push(
          `<figure class="report-figure"><figcaption><strong>Figure ${figIndex}:</strong> ${escapeHtml(parsed.title)}${parsed.caption && parsed.caption !== parsed.title ? ` — ${escapeHtml(parsed.caption)}` : ''}${srcLinks ? ` ${srcLinks}` : ''}</figcaption>${tableHtml}</figure>`,
        );
      } else {
        out.push(
          `<pre class="code-block"><code>${escapeHtml(body)}</code></pre>`,
        );
      }
      continue;
    }

    // Horizontal rule
    if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
      out.push('<hr />');
      i += 1;
      continue;
    }

    // Headings
    const hm = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (hm) {
      const level = Math.min(4, hm[1].length + 0);
      const slug = sanitizeAsciiSlug(hm[2]) || `sec-${i}`;
      out.push(
        `<h${level} id="sec-${escapeHtml(slug)}-${i}">${renderInlineSafeMarkdown(hm[2], verdictByEvId)}</h${level}>`,
      );
      i += 1;
      continue;
    }

    // Blockquotes / callouts
    if (trimmed.startsWith('>')) {
      const bq = readBlockquote(lines, i);
      i = bq.nextIndex;
      const callout = bq.calloutLabel
        ? `<div class="callout-label">${escapeHtml(bq.calloutLabel)}</div>`
        : '';
      out.push(
        `<blockquote class="report-quote">${callout}<p>${renderInlineSafeMarkdown(bq.joined, verdictByEvId)}</p></blockquote>`,
      );
      continue;
    }

    // Pipe tables
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      /^\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1].trim())
    ) {
      const headers = splitMarkdownTableRow(lines[i]);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim().length > 0) {
        rows.push(splitMarkdownTableRow(lines[i]));
        i += 1;
      }
      const thead = `<thead><tr>${headers.map((h) => `<th>${renderInlineSafeMarkdown(h, verdictByEvId)}</th>`).join('')}</tr></thead>`;
      const tbody = `<tbody>${rows.map((r) => `<tr>${headers.map((_h, idx) => `<td>${renderInlineSafeMarkdown(r[idx] ?? '', verdictByEvId)}</td>`).join('')}</tr>`).join('')}</tbody>`;
      out.push(`<div class="table-wrap"><table class="data-table">${thead}${tbody}</table></div>`);
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInlineSafeMarkdown(lines[i].trim().replace(/^[-*+]\s+/, ''), verdictByEvId)}</li>`);
        i += 1;
      }
      out.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInlineSafeMarkdown(lines[i].trim().replace(/^\d+\.\s+/, ''), verdictByEvId)}</li>`);
        i += 1;
      }
      out.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    // Paragraph (join consecutive plain text lines)
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^(#{1,6}\s+|```|>|[-*+]\s+|\d+\.\s+|(?:---+|\*\*\*+|___+)$)/.test(lines[i].trim())
    ) {
      if (
        lines[i].trim().includes('|') &&
        i + 1 < lines.length &&
        /^\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1].trim())
      ) {
        break;
      }
      para.push(lines[i].trim());
      i += 1;
    }
    if (para.length > 0) {
      out.push(`<p>${renderInlineSafeMarkdown(para.join(' '), verdictByEvId)}</p>`);
    }
  }

  return out.join('\n');
}

function buildThreadedCommentsForHtml(comments: readonly ReportCommentRecord[]): ReportCommentRecord[] {
  const byId = new Map<string, ReportCommentRecord>();
  const ordered = [...comments].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const c of ordered) byId.set(c.id, { ...c, replies: [] });
  const roots: ReportCommentRecord[] = [];
  for (const c of ordered) {
    const node = byId.get(c.id)!;
    if (c.parentId && byId.has(c.parentId)) byId.get(c.parentId)!.replies!.push(node);
    else roots.push(node);
  }
  return roots.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function renderCommentHtml(comment: ReportCommentRecord, depth = 0): string {
  const kindLabel = comment.kind === 'suggestion' ? 'Suggestion' : 'Comment';
  const anchorBlock = comment.anchorText
    ? `<div class="comment-anchor"><strong>Anchor:</strong> <blockquote>${escapeHtml(comment.anchorText)}</blockquote></div>`
    : '';
  const diffBlock =
    comment.kind === 'suggestion' && comment.suggestedText !== null
      ? `<div class="comment-diff"><span class="diff-del">- ${escapeHtml(comment.anchorText || '(insertion)')}</span><span class="diff-add">+ ${escapeHtml(comment.suggestedText)}</span></div>`
      : '';
  const repliesHtml =
    comment.replies && comment.replies.length > 0
      ? `<div class="comment-replies">${comment.replies.map((r) => renderCommentHtml(r, depth + 1)).join('')}</div>`
      : '';
  return `<article class="comment-card${depth > 0 ? ' comment-reply' : ''}">
    <div class="comment-head">
      <span class="badge">${escapeHtml(kindLabel)}</span>
      <span class="badge status-${escapeHtml(comment.status)}">${escapeHtml(comment.status)}</span>
      <strong>${escapeHtml(comment.authorName)}</strong>
      ${comment.sectionId ? `<span class="mono muted">§ ${escapeHtml(comment.sectionId)}</span>` : ''}
      <span class="meta-right mono">${escapeHtml(comment.createdAt)}</span>
    </div>
    ${anchorBlock}
    <p class="comment-body">${escapeHtml(comment.body)}</p>
    ${diffBlock}
    ${repliesHtml}
  </article>`;
}

/**
 * Produces a 100% self-contained, offline, read-only HTML publication containing:
 * 1. Full rendered report with clickable [ev-N] citation links & inline popovers
 * 2. Claim-Level Provenance & Trust Summary (WS9 buildSentenceProvenance)
 * 3. Evidence Ledger & Source References with tiers, DOIs/URLs, quotes & SHA-256
 * 4. Optional Review Comments & Suggestions Appendix
 * 5. Research Protocol Appendix (WS11)
 *
 * Includes zero external CDN requests, strict CSP meta tag, complete XSS escaping,
 * and calibrated @media print pagination for clean Save-as-PDF output.
 */
export function exportShareableReportHtml(
  session: Pick<CouncilSession, 'id' | 'title' | 'report' | 'evidence' | 'citations' | 'defaultModel'>,
  style: CslStyleId = 'apa',
  options: ShareableReportHtmlOptions = {},
): string {
  const includeReferences = options.includeReferences ?? true;
  const includeProvenance = options.includeProvenanceAppendix ?? true;
  const includeComments = options.includeComments ?? false;
  const printMode = options.printMode ?? false;

  const manifest = buildAuditManifest(session, { protocol: options.protocol });
  const bibliography = includeReferences ? formatBibliography(session.evidence, style) : [];
  const bibByEvId = new Map(bibliography.map((b) => [b.evidenceId, b.formatted]));

  const verdictByEvId = new Map<string, string>();
  for (const c of session.citations ?? []) {
    const existing = verdictByEvId.get(c.evidenceId);
    if (!existing || c.verdict === 'contradicted' || c.verdict === 'unsupported') {
      verdictByEvId.set(c.evidenceId, c.verdict);
    }
  }

  const bodyMarkdown = includeReferences
    ? stripManuscriptReferences(session.report?.markdown || '')
    : session.report?.markdown || '';
  const renderedReportHtml = renderMarkdownToSafeHtml(
    bodyMarkdown || '_No report manuscript available yet._',
    verdictByEvId,
  );

  // 2. Claim-level Provenance & Trust Summary
  const prov = options.provenance ?? null;
  const provenanceSectionHtml = includeProvenance
    ? (() => {
        const claims = prov?.sentences ?? [];
        const avgConf =
          claims.length > 0
            ? Math.round(
                (claims.reduce((acc, s) => acc + (Number.isFinite(s.confidence) ? s.confidence : 0), 0) /
                  claims.length) *
                  100,
              )
            : null;
        const producingModels = prov?.summary.producingModels?.length
          ? prov.summary.producingModels.join(', ')
          : session.defaultModel || 'unspecified';
        const auditorModels = prov?.summary.auditorModels?.length
          ? prov.summary.auditorModels.join(', ')
          : 'none recorded';

        const cardsHtml =
          prov && prov.sentences.length > 0
            ? prov.sentences
                .map((s, idx) => {
                  const confPct = Math.round(Math.max(0, Math.min(1, s.confidence)) * 100);
                  const cites = s.evidenceIds
                    .map(
                      (id) =>
                        `<a class="cite-pill cite-${escapeHtml(s.legacyVerdict)}" href="#evidence-${escapeHtml(id)}">[${escapeHtml(id)}]</a>`,
                    )
                    .join(' ');
                  const conflictHtml =
                    s.hasDisagreement || s.contradictingEvidence.length > 0
                      ? `<div class="conflict-box"><strong>Conflict Disclosure:</strong> ${escapeHtml(s.disagreementSummary || 'Conflicting evidence detected for this claim.')}${
                          s.contradictingEvidence.length > 0
                            ? `<ul>${s.contradictingEvidence
                                .map(
                                  (ce) =>
                                    `<li><a href="#evidence-${escapeHtml(ce.evidenceId)}">[${escapeHtml(ce.evidenceId)}]</a> ${escapeHtml(ce.title)}: “${escapeHtml(ce.passage)}”</li>`,
                                )
                                .join('')}</ul>`
                            : ''
                        }</div>`
                      : '';
                  const reviewPill = s.review
                    ? `<span class="badge review-${escapeHtml(s.review.decision)}">Review: ${escapeHtml(s.review.decision)}${s.reviewStale ? ' (stale)' : ''}</span>`
                    : '';
                  return `<article class="claim-card">
                    <div class="claim-head">
                      <span class="badge verdict-${escapeHtml(s.legacyVerdict)}">${escapeHtml(s.auditVerdict.replace(/_/g, ' '))}</span>
                      <span class="badge mono">${confPct}% conf</span>
                      ${reviewPill}
                      <span class="meta-right mono">#${idx + 1} · ${escapeHtml(s.sectionTitle || s.sectionSlug)}</span>
                    </div>
                    <p class="claim-text">${escapeHtml(s.sentenceText)} ${cites}</p>
                    <div class="prov-meta mono">Producer: ${escapeHtml(s.producingModel)} · Auditor: ${escapeHtml(s.auditorModel)}${s.checkedAt ? ` · Checked: ${escapeHtml(s.checkedAt)}` : ''}</div>
                    ${s.rationale ? `<div class="prov-note">${escapeHtml(s.rationale)}</div>` : ''}
                    ${conflictHtml}
                  </article>`;
                })
                .join('\n')
            : manifest.claims
                .map(
                  (c, idx) => `<article class="claim-card">
                    <div class="claim-head">
                      <span class="badge verdict-${escapeHtml(c.verdict)}">${escapeHtml(VERDICT_LABELS[c.verdict] || 'Unaudited')}</span>
                      <a class="cite-pill" href="#evidence-${escapeHtml(c.evidenceId)}">[${escapeHtml(c.evidenceId)}]</a>
                      <span class="meta-right mono">#${idx + 1} · ${escapeHtml(c.sectionSlug)}</span>
                    </div>
                    <p class="claim-text">${escapeHtml(c.claimText)}</p>
                    <div class="prov-meta mono">Auditor: ${escapeHtml(c.auditor)} · Checked: ${escapeHtml(c.checkedAt)}</div>
                  </article>`,
                )
                .join('\n');

        const summaryStats: Array<[string | number, string]> = prov
          ? [
              [prov.summary.factualSentences, 'Factual Claims'],
              [prov.summary.supportedCount, 'Supported'],
              [prov.summary.flaggedCount, 'Flagged'],
              [prov.summary.unauditedCount, 'Unaudited'],
              [prov.summary.disagreementCount, 'Conflicts'],
              [avgConf !== null ? `${avgConf}%` : '—', 'Avg Confidence'],
              [prov.summary.approvedCount, 'Reviewer Approved'],
              [prov.summary.rejectedCount, 'Reviewer Rejected'],
            ]
          : [
              [manifest.summary.totalClaims, 'Total Claims'],
              [manifest.summary.verified, 'Verified'],
              [manifest.summary.partiallySupported, 'Partial'],
              [manifest.summary.contradicted, 'Contradicted'],
              [manifest.summary.unsupported, 'Unsupported'],
              [manifest.summary.unaudited, 'Unaudited'],
            ];

        return `<section id="appendix-provenance" class="appendix-section">
          <h2>Claim-Level Provenance &amp; Trust Summary</h2>
          <div class="scoreboard">${summaryStats.map(([v, label]) => `<div class="stat"><div class="stat-num mono">${escapeHtml(String(v))}</div><div class="stat-label">${escapeHtml(label)}</div></div>`).join('')}</div>
          <p class="muted mono" style="font-size:11.5px;margin:0 0 14px">Producing models: ${escapeHtml(producingModels)} · Auditor models: ${escapeHtml(auditorModels)}</p>
          <div class="claims-stack">${cardsHtml || '<p class="muted">No claim-level provenance records captured.</p>'}</div>
        </section>`;
      })()
    : '';

  // 3. Evidence Ledger & Source References (O(1) lookup by id instead of O(E^2) .find())
  const evById = new Map<string, EvidenceRecord>();
  for (let i = 0; i < session.evidence.length; i += 1) {
    evById.set(session.evidence[i].id, session.evidence[i]);
  }
  const evidenceItemsHtml = manifest.sources
    .map((src) => {
      const evRecord = evById.get(src.evidenceId);
      const rawHref = src.doi
        ? `https://doi.org/${encodeURIComponent(src.doi)}`
        : src.url || '';
      const safeHref = sanitizeSafeUrl(rawHref);
      const bibFormatted = bibByEvId.get(src.evidenceId);
      const authorsText = src.authors?.length ? src.authors.join(', ') : '';
      const quote = evRecord?.rawSnippet || evRecord?.fullTextExcerpt || '';
      return `<article class="evidence-card" id="evidence-${escapeHtml(src.evidenceId)}">
        <div class="claim-head">
          <span class="badge mono ev-anchor">[${escapeHtml(src.evidenceId)}]</span>
          ${src.epistemicTier ? `<span class="badge tier">Tier ${src.epistemicTier}</span>` : ''}
          ${src.isRetracted ? '<span class="badge verdict-contradicted">RETRACTED</span>' : ''}
          ${src.publicationYear ? `<span class="badge mono">${src.publicationYear}</span>` : ''}
          ${src.venue ? `<span class="muted" style="font-size:11.5px">${escapeHtml(src.venue)}</span>` : ''}
        </div>
        <div class="source-title">${safeHref ? `<a href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer">${escapeHtml(src.title)}</a>` : escapeHtml(src.title)}</div>
        ${authorsText ? `<div class="muted" style="font-size:12px;margin-bottom:4px">${escapeHtml(authorsText)}</div>` : ''}
        ${bibFormatted ? `<div class="bib-line">${escapeHtml(bibFormatted).replace(/\*([^*]+)\*/g, '<em>$1</em>')}</div>` : ''}
        ${quote ? `<blockquote class="report-quote"><p>“${escapeHtml(truncateClean(quote, 600))}”</p></blockquote>` : ''}
        <div class="hash-row mono">SHA-256: ${escapeHtml(src.contentSha256)}${src.doi ? ` · DOI: ${escapeHtml(src.doi)}` : ''}</div>
      </article>`;
    })
    .join('\n');

  const evidenceSectionHtml = `<section id="appendix-evidence" class="appendix-section">
    <h2>Evidence Ledger &amp; Source References (${manifest.sources.length})</h2>
    <div class="evidence-stack">${evidenceItemsHtml || '<p class="muted">No evidence records indexed.</p>'}</div>
  </section>`;

  // 4. Optional Review Comments Appendix
  const commentsList = options.comments ?? [];
  const commentsSectionHtml = includeComments
    ? (() => {
        const threaded = buildThreadedCommentsForHtml(commentsList);
        const openCount = commentsList.filter((c) => c.status === 'open').length;
        const resolvedCount = commentsList.filter((c) => c.status !== 'open').length;
        return `<section id="appendix-comments" class="appendix-section">
          <h2>Review Comments &amp; Suggestions Appendix (${commentsList.length})</h2>
          <p class="muted mono" style="font-size:11.5px;margin:0 0 12px">${openCount} open · ${resolvedCount} resolved / accepted / dismissed</p>
          <div class="comments-stack">${threaded.map((c) => renderCommentHtml(c, 0)).join('\n') || '<p class="muted">No review comments recorded for this report.</p>'}</div>
        </section>`;
      })()
    : '';

  // 5. Research Protocol Appendix (reusing WS11 resolveLatestProtocolSafe + formatProtocolSummaryMarkdown)
  const protocolSectionHtml = (() => {
    if (options.protocolMarkdown && options.protocolMarkdown.trim()) {
      return `<section id="appendix-protocol" class="appendix-section">
        <h2>Research Protocol &amp; Reproducibility Appendix</h2>
        <div class="protocol-box">${renderMarkdownToSafeHtml(options.protocolMarkdown, verdictByEvId)}</div>
      </section>`;
    }
    if (!manifest.protocol) return '';
    const pr = manifest.protocol;
    const spec = pr.spec;
    return `<section id="appendix-protocol" class="appendix-section">
      <h2>Research Protocol &amp; Reproducibility Appendix</h2>
      <div class="protocol-box">
        <div class="hash-row mono">Protocol: ${escapeHtml(pr.title)} (v${pr.version}) · ID: ${escapeHtml(pr.id)} · SHA-256: ${escapeHtml(pr.sha256)}</div>
        <p><strong>Databases:</strong> ${escapeHtml(spec.databases.join(', ') || 'None recorded')} · <strong>Date window:</strong> ${escapeHtml(spec.dateWindow.fromDate || 'unbounded')} to ${escapeHtml(spec.dateWindow.toDate || 'present')}</p>
        <p><strong>Search Strings:</strong> ${escapeHtml(spec.searchStrings.join(' | ') || 'None recorded')}</p>
        <p><strong>Inclusion Criteria:</strong> ${escapeHtml(spec.inclusionCriteria.join('; ') || 'None recorded')}</p>
        <p><strong>Exclusion Criteria:</strong> ${escapeHtml(spec.exclusionCriteria.join('; ') || 'None recorded')}</p>
        <p class="muted">${escapeHtml(spec.honestyNote)}</p>
      </div>
    </section>`;
  })();

  const printBannerHtml = printMode
    ? `<div class="print-banner print-hide">
        <div>
          <strong>Print / Save as PDF with Provenance</strong> — This self-contained edition includes calibrated pagination, inline citations, provenance audit, evidence ledger${includeComments ? ', review comments' : ''}, and research protocol.
        </div>
        <button type="button" class="print-btn" id="council-print-trigger">Print / Save PDF</button>
      </div>`
    : '';

  const popoverDataMap: Record<string, { title: string; tier: string; verdict: string; snippet: string }> = {};
  for (const src of manifest.sources) {
    const evRecord = evById.get(src.evidenceId);
    popoverDataMap[src.evidenceId] = {
      title: src.title,
      tier: src.epistemicTier ? `Tier ${src.epistemicTier}` : 'Unclassified',
      verdict: verdictByEvId.get(src.evidenceId) ?? 'unaudited',
      snippet: truncateClean(evRecord?.rawSnippet || '', 260),
    };
  }
  const safeJson = (val: unknown) =>
    JSON.stringify(val).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');

  const manifestJsonSafe = safeJson({
    manifest,
    includeProvenance,
    includeComments,
    commentCount: includeComments ? commentsList.length : 0,
    readOnly: true,
  });
  const popoverJsonSafe = safeJson(popoverDataMap);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none';" />
  <title>${escapeHtml(manifest.title)} — Council Read-Only Report</title>
  <style>
    :root{--paper:#FAF9F6;--card:#FFFFFF;--ink:#14181F;--muted:#525D6B;--border:#DDD7CA;--accent:#164E63;--accent-bg:#EAF3F6;--ok:#166534;--ok-bg:#DCFCE7;--warn:#92400E;--warn-bg:#FEF3C7;--bad:#991B1B;--bad-bg:#FEE2E2;--recessed:#F2EFE8}
    *{box-sizing:border-box}
    body{margin:0;background:var(--paper);color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;line-height:1.6;font-size:15px}
    .wrap{max-width:920px;margin:0 auto;padding:36px 24px 72px}
    .mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-variant-numeric:tabular-nums}
    .muted{color:var(--muted)}
    .print-banner{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:12px 16px;margin-bottom:20px;border:1px solid var(--accent);background:var(--accent-bg);border-radius:10px;font-size:13px}
    .print-btn{border:1px solid var(--ink);background:var(--ink);color:var(--paper);padding:7px 14px;border-radius:8px;font-size:12.5px;font-weight:600;cursor:pointer;white-space:nowrap}
    .doc-header{border-bottom:2px solid var(--ink);padding-bottom:18px;margin-bottom:24px}
    .eyebrow{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--accent);font-weight:600}
    h1,h2,h3,h4{font-family:Georgia,"Times New Roman",serif;line-height:1.25;color:var(--ink)}
    h1{font-size:30px;margin:8px 0 10px}
    h2{font-size:21px;margin:34px 0 12px;border-bottom:1px solid var(--border);padding-bottom:6px}
    h3{font-size:17px;margin:22px 0 8px}
    h4{font-size:15px;margin:16px 0 6px}
    .submeta{font-size:11.5px;color:var(--muted);display:flex;flex-wrap:wrap;gap:12px}
    .toc-nav{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 24px;padding:10px 12px;background:var(--recessed);border:1px solid var(--border);border-radius:10px;font-size:12px}
    .toc-nav a{color:var(--accent);text-decoration:none;font-weight:500}
    .toc-nav a:hover{text-decoration:underline}
    .report-body p{margin:0 0 14px}
    .report-body ul,.report-body ol{padding-left:22px;margin:0 0 14px}
    .report-body li{margin-bottom:5px}
    .report-body a{color:var(--accent)}
    .report-body code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.9em;background:var(--recessed);padding:1px 5px;border-radius:4px}
    .code-block{background:var(--recessed);border:1px solid var(--border);border-radius:8px;padding:12px 14px;overflow-x:auto;font-size:12.5px}
    .report-quote{margin:12px 0;padding:8px 14px;background:var(--recessed);border-left:3px solid var(--accent);border-radius:0 6px 6px 0}
    .report-quote p{margin:0}
    .callout-label{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--accent);margin-bottom:4px}
    .table-wrap{overflow-x:auto;margin:14px 0}
    .data-table{width:100%;border-collapse:collapse;font-size:13px;background:var(--card)}
    .data-table th,.data-table td{border:1px solid var(--border);padding:7px 10px;text-align:left;vertical-align:top}
    .data-table th{background:var(--recessed);font-weight:600}
    .report-figure{margin:18px 0;padding:12px 14px;background:var(--card);border:1px solid var(--border);border-radius:10px}
    .report-figure figcaption{font-size:12.5px;margin-bottom:8px;color:var(--muted)}
    .cite-pill{display:inline-block;padding:0 5px;margin:0 1px;border-radius:4px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;text-decoration:none;background:var(--accent-bg);color:var(--accent);border:1px solid var(--border);font-weight:600;white-space:nowrap}
    .cite-verified{background:var(--ok-bg);color:var(--ok)}
    .cite-partially_supported{background:var(--warn-bg);color:var(--warn)}
    .cite-contradicted,.cite-unsupported{background:var(--bad-bg);color:var(--bad)}
    .scoreboard{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:10px;margin:14px 0 18px}
    .stat{background:var(--card);border:1px solid var(--border);border-radius:10px;padding:10px 12px}
    .stat-num{font-size:20px;font-weight:700}
    .stat-label{font-size:10.5px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted)}
    .claim-card,.evidence-card,.comment-card,.protocol-box{background:var(--card);border:1px solid var(--border);border-radius:10px;padding:13px 16px;margin-bottom:11px}
    .claim-head,.comment-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:7px;font-size:12.5px}
    .meta-right{margin-left:auto;font-size:11px;color:var(--muted)}
    .badge{display:inline-block;padding:2px 7px;border-radius:999px;font-size:10.5px;font-weight:600;background:var(--recessed);color:var(--ink)}
    .verdict-verified,.review-approved,.status-accepted,.status-resolved{background:var(--ok-bg);color:var(--ok)}
    .verdict-partially_supported,.review-needs_revision,.status-open{background:var(--warn-bg);color:var(--warn)}
    .verdict-contradicted,.verdict-unsupported,.review-rejected,.status-dismissed{background:var(--bad-bg);color:var(--bad)}
    .claim-text,.comment-body{margin:0 0 6px;font-size:14px}
    .prov-meta,.hash-row{font-size:11px;color:var(--muted);word-break:break-all}
    .prov-note{font-size:12.5px;color:var(--muted);margin-top:4px}
    .conflict-box{margin-top:8px;padding:8px 10px;border-radius:8px;border:1px solid var(--bad);background:var(--bad-bg);font-size:12.5px}
    .conflict-box ul{margin:6px 0 0;padding-left:18px}
    .source-title{font-weight:600;margin-bottom:4px;font-size:14.5px}
    .source-title a{color:var(--accent);text-decoration:none}
    .bib-line{font-size:12.5px;color:var(--muted);margin-bottom:6px}
    .comment-replies{margin-top:10px;padding-left:16px;border-left:2px solid var(--border)}
    .comment-reply{background:var(--paper);margin-bottom:8px}
    .comment-diff{margin-top:6px;display:flex;flex-direction:column;gap:2px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px}
    .diff-del{background:var(--bad-bg);color:var(--bad);padding:2px 6px;border-radius:4px}
    .diff-add{background:var(--ok-bg);color:var(--ok);padding:2px 6px;border-radius:4px}
    .ev-popover{position:fixed;right:20px;bottom:20px;max-width:380px;background:var(--card);border:1px solid var(--ink);border-radius:10px;padding:12px 14px;box-shadow:0 8px 24px rgba(0,0,0,.14);font-size:12.5px;z-index:50;display:none}
    .ev-popover.open{display:block}
    .ev-popover-close{float:right;border:none;background:none;font-size:16px;cursor:pointer;color:var(--muted)}
    .doc-footer{margin-top:42px;padding-top:14px;border-top:1px solid var(--border);font-size:11.5px;color:var(--muted)}
    @page{margin:16mm 14mm}
    @media print{
      body{background:#FFFFFF;color:#000000;font-size:11pt;line-height:1.45;-webkit-print-color-adjust:exact;print-color-adjust:exact}
      .wrap{max-width:none;padding:0;margin:0}
      .print-hide,.ev-popover{display:none !important}
      .appendix-section{break-before:page}
      h1,h2,h3,h4{break-after:avoid;page-break-after:avoid}
      .claim-card,.evidence-card,.comment-card,.report-figure,.protocol-box,.data-table tr{break-inside:avoid;page-break-inside:avoid}
      a{color:#164E63;text-decoration:none}
    }
  </style>
</head>
<body>
  <div class="wrap">
    ${printBannerHtml}
    <header class="doc-header">
      <div class="eyebrow">Council Read-Only Research Report · Self-Contained Provenance Edition</div>
      <h1>${escapeHtml(manifest.title)}</h1>
      <div class="submeta mono">
        <span>Council: ${escapeHtml(manifest.councilId)}</span>
        <span>Rev: ${manifest.reportRevision}</span>
        <span>Style: ${escapeHtml(style.toUpperCase())}</span>
        <span>SHA-256: ${escapeHtml(manifest.reportSha256.slice(0, 16))}…</span>
        <span>Generated: ${escapeHtml(manifest.generatedAt)}</span>
      </div>
    </header>
    <nav class="toc-nav print-hide" aria-label="Document sections">
      <a href="#report-main">Report</a>
      ${includeProvenance ? '<a href="#appendix-provenance">Provenance &amp; Trust</a>' : ''}
      <a href="#appendix-evidence">Evidence Ledger (${manifest.sources.length})</a>
      ${includeComments ? `<a href="#appendix-comments">Review Comments (${commentsList.length})</a>` : ''}
      ${options.protocolMarkdown || manifest.protocol ? '<a href="#appendix-protocol">Research Protocol</a>' : ''}
    </nav>
    <main id="report-main" class="report-body">
      ${renderedReportHtml}
    </main>
    ${provenanceSectionHtml}
    ${evidenceSectionHtml}
    ${commentsSectionHtml}
    ${protocolSectionHtml}
    <footer class="doc-footer mono">
      Read-only offline snapshot generated by Council · Report SHA-256: ${escapeHtml(manifest.reportSha256)} · Zero external scripts or network calls required.
    </footer>
  </div>
  <div id="ev-popover" class="ev-popover print-hide" role="dialog" aria-label="Evidence quick preview">
    <button type="button" class="ev-popover-close" id="ev-popover-close" aria-label="Close preview">×</button>
    <div id="ev-popover-body"></div>
  </div>
  <script type="application/json" id="council-share-manifest">${manifestJsonSafe}</script>
  <script type="application/json" id="council-ev-map">${popoverJsonSafe}</script>
  <script>(function(){var btn=document.getElementById('council-print-trigger');if(btn){btn.addEventListener('click',function(){window.print();});}var mapEl=document.getElementById('council-ev-map');var pop=document.getElementById('ev-popover');var body=document.getElementById('ev-popover-body');var close=document.getElementById('ev-popover-close');var data={};try{data=JSON.parse(mapEl.textContent||'{}');}catch(e){}function esc(s){return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}if(close&&pop){close.addEventListener('click',function(){pop.classList.remove('open');});}document.querySelectorAll('[data-ev-ref]').forEach(function(a){a.addEventListener('click',function(){var id=a.getAttribute('data-ev-ref');var rec=data[id];if(!rec||!pop||!body)return;body.innerHTML='<div class="mono" style="font-size:11px;margin-bottom:4px"><strong>['+esc(id)+']</strong> · '+esc(rec.tier)+' · '+esc(rec.verdict)+'</div><div style="font-weight:600;margin-bottom:4px">'+esc(rec.title)+'</div>'+(rec.snippet?'<div style="color:#525D6B">'+esc(rec.snippet)+'</div>':'');pop.classList.add('open');});});})();</script>
</body>
</html>
`;
}
