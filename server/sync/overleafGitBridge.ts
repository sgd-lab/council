import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
import { listLibraryDocuments, type LibraryDocumentFull } from '../libraryDb';
import { resolveSafeChildPath } from '../workspaceStore';
import {
  CanonicalIdentityRegistry,
  computeCanonicalKey,
  generateCitekey,
  normalizeArxivId,
  normalizeDoi,
  normalizePmid,
  normalizeYear,
} from './canonicalKey';
import { buildZipArchive, type ZipEntryInput } from '../zipArchive';
import {
  exportEvidenceToBibTeX,
  exportReportToLaTeX,
} from '../../src/council/scholarlyExport';
import type { CouncilSession, CslStyleId } from '../../src/council/types';

export const OVERLEAF_MANUSCRIPT_START = '% COUNCIL:MANUSCRIPT:START';
export const OVERLEAF_MANUSCRIPT_END = '% COUNCIL:MANUSCRIPT:END';

export interface OverleafReferenceRecord {
  citekey?: string;
  canonicalKey?: string;
  title: string;
  authors: string[];
  year?: number | null;
  venue?: string | null;
  doi?: string | null;
  arxivId?: string | null;
  pmid?: string | null;
  url?: string | null;
}

export interface OverleafFigureAsset {
  filename: string;
  content: string | Buffer;
  caption?: string;
}

export interface OverleafGitStatusSummary {
  isGitRepo: boolean;
  branch: string | null;
  clean: boolean;
  modifiedFiles: string[];
  untrackedFiles: string[];
  stagedFiles: string[];
  diffStat: string;
}

export interface OverleafImportedManuscript {
  title: string;
  markdown: string;
  citedKeys: string[];
  texPath: string;
}

export interface OverleafImportedBibEntry {
  entryType: string;
  citekey: string;
  canonicalKey: string;
  title: string;
  authors: string[];
  year: number | null;
  venue: string | null;
  doi: string | null;
  arxivId: string | null;
  pmid: string | null;
  url: string | null;
}

export interface OverleafGitSyncOptions {
  repoDir: string;
  texFilename?: string;
  bibFilename?: string;
  figuresSubdir?: string;
  direction?: 'export' | 'import' | 'bidirectional';
  initGitIfMissing?: boolean;
  manuscriptTitle?: string;
  manuscriptAuthors?: string[];
  manuscriptMarkdown?: string;
  references?: OverleafReferenceRecord[];
  includeLibraryDocuments?: boolean;
  figures?: OverleafFigureAsset[];
}

export interface OverleafGitSyncResult {
  ok: true;
  repoDir: string;
  texPath: string;
  bibPath: string;
  figuresDir: string;
  direction: 'export' | 'import' | 'bidirectional';
  texWritten: boolean;
  bibEntriesCount: number;
  figuresWritten: string[];
  importedManuscript: OverleafImportedManuscript | null;
  importedBibEntries: OverleafImportedBibEntry[];
  gitStatus: OverleafGitStatusSummary;
  syncedAt: string;
}

function escapeLatexText(text: string): string {
  return text
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([#$%&_{}])/g, '\\$1')
    .replace(/~/g, '\\textasciitilde{}')
    .replace(/\^/g, '\\textasciicircum{}');
}

function unescapeLatexText(text: string): string {
  return text
    .replace(/\\textbackslash\{\}/g, '\\')
    .replace(/\\textasciitilde\{\}/g, '~')
    .replace(/\\textasciicircum\{\}/g, '^')
    .replace(/\\([#$%&_{}])/g, '$1');
}

function escapeBibValue(value: string): string {
  return value.replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
}

function sanitizeFigureFilename(filename: string): string {
  const base = path.basename(filename).replace(/[^a-zA-Z0-9._-]+/g, '-');
  if (!base || base === '.' || base === '..') {
    return 'figure.svg';
  }
  return base;
}

export function markdownToLatexBody(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const output: string[] = [];
  let inItemize = false;

  const closeListIfOpen = () => {
    if (inItemize) {
      output.push('\\end{itemize}');
      inItemize = false;
    }
  };

  const formatInline = (raw: string): string => {
    const tokens: string[] = [];
    let working = raw;

    working = working.replace(/\[@([A-Za-z0-9_.:-]+(?:\s*,\s*@?[A-Za-z0-9_.:-]+)*)\]/g, (_m, keys: string) => {
      const cleaned = keys
        .split(',')
        .map((k) => k.trim().replace(/^@/, ''))
        .filter(Boolean)
        .join(',');
      const idx = tokens.length;
      tokens.push(`\\cite{${cleaned}}`);
      return `@@TOKEN_${idx}@@`;
    });

    working = working.replace(/\*\*([^*]+)\*\*/g, (_m, inner: string) => {
      const idx = tokens.length;
      tokens.push(`\\textbf{${escapeLatexText(inner)}}`);
      return `@@TOKEN_${idx}@@`;
    });

    working = working.replace(/\*([^*]+)\*/g, (_m, inner: string) => {
      const idx = tokens.length;
      tokens.push(`\\textit{${escapeLatexText(inner)}}`);
      return `@@TOKEN_${idx}@@`;
    });

    working = working.replace(/`([^`]+)`/g, (_m, inner: string) => {
      const idx = tokens.length;
      tokens.push(`\\texttt{${escapeLatexText(inner)}}`);
      return `@@TOKEN_${idx}@@`;
    });

    let escaped = escapeLatexText(working);
    for (let i = 0; i < tokens.length; i += 1) {
      escaped = escaped.replace(`@@TOKEN\\_${i}@@`, tokens[i]);
      escaped = escaped.replace(`@@TOKEN_${i}@@`, tokens[i]);
    }
    return escaped;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      closeListIfOpen();
      output.push('');
      continue;
    }

    const imgMatch = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (imgMatch) {
      closeListIfOpen();
      const caption = escapeLatexText(imgMatch[1].trim() || 'Figure');
      const rawImgPath = imgMatch[2].trim().replace(/[\\{}%#$\r\n]/g, '');
      const imgPath = rawImgPath
        .split('/')
        .filter((seg) => seg && seg !== '.' && seg !== '..')
        .join('/');
      if (!imgPath) {
        continue;
      }
      output.push('\\begin{figure}[htbp]');
      output.push('  \\centering');
      output.push(`  \\includegraphics[width=0.85\\linewidth]{${imgPath}}`);
      output.push(`  \\caption{${caption}}`);
      output.push('\\end{figure}');
      continue;
    }

    const h3 = trimmed.match(/^###\s+(.+)$/);
    if (h3) {
      closeListIfOpen();
      output.push(`\\subsubsection{${formatInline(h3[1].trim())}}`);
      continue;
    }

    const h2 = trimmed.match(/^##\s+(.+)$/);
    if (h2) {
      closeListIfOpen();
      output.push(`\\subsection{${formatInline(h2[1].trim())}}`);
      continue;
    }

    const h1 = trimmed.match(/^#\s+(.+)$/);
    if (h1) {
      closeListIfOpen();
      output.push(`\\section{${formatInline(h1[1].trim())}}`);
      continue;
    }

    const bullet = trimmed.match(/^[-*]\s+(.+)$/);
    if (bullet) {
      if (!inItemize) {
        output.push('\\begin{itemize}');
        inItemize = true;
      }
      output.push(`  \\item ${formatInline(bullet[1].trim())}`);
      continue;
    }

    closeListIfOpen();
    output.push(formatInline(trimmed));
  }

  closeListIfOpen();
  return output.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function latexToMarkdown(texContent: string): OverleafImportedManuscript & { rawBody: string } {
  const titleMatch = texContent.match(/\\title\{([\s\S]*?)\}/);
  const title = titleMatch ? unescapeLatexText(titleMatch[1].trim()) : 'Untitled Manuscript';

  let body = texContent;
  const startIdx = texContent.indexOf(OVERLEAF_MANUSCRIPT_START);
  const endIdx = texContent.indexOf(OVERLEAF_MANUSCRIPT_END);
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    body = texContent.slice(startIdx + OVERLEAF_MANUSCRIPT_START.length, endIdx);
  } else {
    const beginDoc = texContent.indexOf('\\begin{document}');
    const endDoc = texContent.indexOf('\\end{document}');
    if (beginDoc !== -1) {
      body = texContent.slice(
        beginDoc + '\\begin{document}'.length,
        endDoc !== -1 ? endDoc : undefined,
      );
    }
  }

  const citedKeys = new Set<string>();
  const citeRegex = /\\cite(?:p|t)?\{([^}]+)\}/g;
  let citeMatch: RegExpExecArray | null = citeRegex.exec(body);
  while (citeMatch) {
    for (const part of citeMatch[1].split(',')) {
      const k = part.trim();
      if (k) citedKeys.add(k);
    }
    citeMatch = citeRegex.exec(body);
  }

  const lines = body.split(/\r?\n/);
  const mdLines: string[] = [];
  let inFigure = false;
  let figPath = '';
  let figCaption = '';

  const convertInline = (line: string): string => {
    let out = line;
    out = out.replace(/\\cite(?:p|t)?\{([^}]+)\}/g, (_m, keys: string) => {
      const list = keys
        .split(',')
        .map((k) => `@${k.trim()}`)
        .filter(Boolean)
        .join(', ');
      return `[${list}]`;
    });
    out = out.replace(/\\textbf\{([^}]+)\}/g, '**$1**');
    out = out.replace(/\\textit\{([^}]+)\}/g, '*$1*');
    out = out.replace(/\\texttt\{([^}]+)\}/g, '`$1`');
    return unescapeLatexText(out);
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (
      !trimmed ||
      trimmed === '\\maketitle' ||
      trimmed.startsWith('\\bibliographystyle{') ||
      trimmed.startsWith('\\bibliography{') ||
      trimmed === '\\begin{itemize}' ||
      trimmed === '\\end{itemize}' ||
      trimmed.startsWith('%')
    ) {
      if (!trimmed) mdLines.push('');
      continue;
    }

    if (trimmed.startsWith('\\begin{figure}')) {
      inFigure = true;
      figPath = '';
      figCaption = '';
      continue;
    }
    if (trimmed.startsWith('\\end{figure}')) {
      if (figPath) {
        mdLines.push(`![${figCaption || 'Figure'}](${figPath})`);
      }
      inFigure = false;
      continue;
    }
    if (inFigure) {
      const inc = trimmed.match(/\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/);
      if (inc) figPath = inc[1].trim();
      const cap = trimmed.match(/\\caption\{([^}]+)\}/);
      if (cap) figCaption = unescapeLatexText(cap[1].trim());
      continue;
    }

    const sec = trimmed.match(/^\\section\*?\{(.+)\}$/);
    if (sec) {
      mdLines.push(`# ${convertInline(sec[1])}`);
      continue;
    }
    const subsec = trimmed.match(/^\\subsection\*?\{(.+)\}$/);
    if (subsec) {
      mdLines.push(`## ${convertInline(subsec[1])}`);
      continue;
    }
    const subsubsec = trimmed.match(/^\\subsubsection\*?\{(.+)\}$/);
    if (subsubsec) {
      mdLines.push(`### ${convertInline(subsubsec[1])}`);
      continue;
    }
    const item = trimmed.match(/^\\item\s+(.+)$/);
    if (item) {
      mdLines.push(`- ${convertInline(item[1])}`);
      continue;
    }

    mdLines.push(convertInline(trimmed));
  }

  return {
    title,
    markdown: mdLines.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
    citedKeys: Array.from(citedKeys).sort(),
    texPath: '',
    rawBody: body,
  };
}

export function buildBibtexFile(references: OverleafReferenceRecord[]): {
  bibtex: string;
  entriesCount: number;
  citekeysByCanonical: Map<string, string>;
} {
  const registry = new CanonicalIdentityRegistry();
  const deduped = new Map<string, { ref: OverleafReferenceRecord; citekey: string }>();
  const usedCitekeys = new Set<string>();
  const citekeysByCanonical = new Map<string, string>();

  for (const ref of references) {
    const resolved = registry.register({
      canonicalKey: ref.canonicalKey,
      doi: ref.doi,
      pmid: ref.pmid,
      arxivId: ref.arxivId,
      title: ref.title,
      year: ref.year,
      sourceUrl: ref.url,
    });
    if (deduped.has(resolved.canonicalKey)) continue;

    let citekey =
      ref.citekey?.trim() ||
      generateCitekey({
        authors: ref.authors,
        year: ref.year,
        title: ref.title,
        canonicalKey: resolved.canonicalKey,
      });
    let suffix = 2;
    while (usedCitekeys.has(citekey)) {
      citekey = `${citekey}_${suffix}`;
      suffix += 1;
    }
    usedCitekeys.add(citekey);
    citekeysByCanonical.set(resolved.canonicalKey, citekey);
    deduped.set(resolved.canonicalKey, { ref, citekey });
  }

  const blocks: string[] = [];
  for (const [canonicalKey, { ref, citekey }] of deduped.entries()) {
    const fields: Array<[string, string]> = [];
    fields.push(['title', `{${escapeBibValue(ref.title)}}`]);
    if (ref.authors.length > 0) {
      fields.push(['author', escapeBibValue(ref.authors.join(' and '))]);
    }
    const year = normalizeYear(ref.year);
    if (year) {
      fields.push(['year', String(year)]);
    }
    if (ref.venue?.trim()) {
      fields.push(['journal', escapeBibValue(ref.venue)]);
    }
    const doi = normalizeDoi(ref.doi);
    if (doi) {
      fields.push(['doi', doi]);
    }
    const arxiv = normalizeArxivId(ref.arxivId);
    if (arxiv) {
      fields.push(['eprint', arxiv]);
      fields.push(['archivePrefix', 'arXiv']);
    }
    const pmid = normalizePmid(ref.pmid);
    if (pmid) {
      fields.push(['pmid', pmid]);
    }
    if (ref.url?.trim()) {
      fields.push(['url', escapeBibValue(ref.url)]);
    }
    fields.push(['annote', `council_canonical_key=${canonicalKey}`]);

    const safeCitekey = citekey.replace(/[^A-Za-z0-9_.:-]/g, '_') || 'ref_unknown';
    const bodyLines = fields.map(([k, v]) => `  ${k} = {${v}}`);
    blocks.push(`@article{${safeCitekey},\n${bodyLines.join(',\n')}\n}`);
  }

  return {
    bibtex: `${blocks.join('\n\n')}\n`,
    entriesCount: blocks.length,
    citekeysByCanonical,
  };
}

function stripBalancedOuterBraces(value: string): string {
  let out = value.trim();
  while (out.startsWith('{') && out.endsWith('}')) {
    let depth = 0;
    let wrapsWhole = true;
    for (let i = 0; i < out.length; i += 1) {
      if (out[i] === '\\' && i + 1 < out.length) {
        i += 1;
        continue;
      }
      if (out[i] === '{') depth += 1;
      else if (out[i] === '}') depth -= 1;
      if (depth === 0 && i < out.length - 1) {
        wrapsWhole = false;
        break;
      }
    }
    if (!wrapsWhole || depth !== 0) break;
    out = out.slice(1, -1).trim();
  }
  return out;
}

function parseBibtexFields(rawBody: string): Record<string, string> {
  const fields: Record<string, string> = {};
  const len = rawBody.length;
  let i = 0;

  while (i < len) {
    while (i < len && (rawBody[i] === ',' || /\s/.test(rawBody[i]!))) i += 1;
    if (i >= len) break;

    const keyStart = i;
    while (i < len && /[a-zA-Z0-9_-]/.test(rawBody[i]!)) i += 1;
    const key = rawBody.slice(keyStart, i).toLowerCase();
    if (!key) {
      i += 1;
      continue;
    }

    while (i < len && /\s/.test(rawBody[i]!)) i += 1;
    if (rawBody[i] !== '=') {
      while (i < len && rawBody[i] !== ',') i += 1;
      continue;
    }
    i += 1; // skip '='

    const parts: string[] = [];
    while (i < len) {
      while (i < len && /\s/.test(rawBody[i]!)) i += 1;
      if (i >= len || rawBody[i] === ',') break;

      const ch = rawBody[i];
      if (ch === '{') {
        i += 1;
        let depth = 1;
        const valStart = i;
        while (i < len && depth > 0) {
          if (rawBody[i] === '\\' && i + 1 < len) {
            i += 2;
            continue;
          }
          if (rawBody[i] === '{') depth += 1;
          else if (rawBody[i] === '}') depth -= 1;
          if (depth > 0) i += 1;
        }
        parts.push(rawBody.slice(valStart, i));
        if (i < len && rawBody[i] === '}') i += 1;
      } else if (ch === '"') {
        i += 1;
        let braceDepth = 0;
        const valStart = i;
        while (i < len) {
          if (rawBody[i] === '\\' && i + 1 < len) {
            i += 2;
            continue;
          }
          if (rawBody[i] === '{') braceDepth += 1;
          else if (rawBody[i] === '}' && braceDepth > 0) braceDepth -= 1;
          else if (rawBody[i] === '"' && braceDepth === 0) break;
          i += 1;
        }
        parts.push(rawBody.slice(valStart, i));
        if (i < len && rawBody[i] === '"') i += 1;
      } else {
        const valStart = i;
        while (i < len && rawBody[i] !== ',' && rawBody[i] !== '#' && !/\s/.test(rawBody[i]!)) {
          i += 1;
        }
        parts.push(rawBody.slice(valStart, i));
      }

      while (i < len && /\s/.test(rawBody[i]!)) i += 1;
      if (rawBody[i] === '#') {
        i += 1;
        continue;
      }
      break;
    }

    fields[key] = stripBalancedOuterBraces(parts.join('').trim());
  }

  return fields;
}

export function parseBibtexFile(bibtexContent: string): OverleafImportedBibEntry[] {
  const entries: OverleafImportedBibEntry[] = [];
  const len = bibtexContent.length;
  let i = 0;

  while (i < len) {
    // Skip whitespace and top-level % comments until '@'
    const ch = bibtexContent[i];
    if (ch === '%') {
      while (i < len && bibtexContent[i] !== '\n' && bibtexContent[i] !== '\r') i += 1;
      continue;
    }
    if (ch !== '@') {
      i += 1;
      continue;
    }

    i += 1; // skip '@'
    const typeStart = i;
    while (i < len && /[a-zA-Z]/.test(bibtexContent[i]!)) i += 1;
    const entryType = bibtexContent.slice(typeStart, i).toLowerCase();
    if (!entryType) continue;

    while (i < len && /\s/.test(bibtexContent[i]!)) i += 1;
    const openDelim = bibtexContent[i];
    if (openDelim !== '{' && openDelim !== '(') continue;
    const closeDelim = openDelim === '{' ? '}' : ')';
    i += 1; // skip opening delimiter

    const contentStart = i;
    let depth = 1;
    let inQuotes = false;
    while (i < len && depth > 0) {
      const c = bibtexContent[i];
      if (c === '\\' && i + 1 < len) {
        i += 2;
        continue;
      }
      if (c === '"' && depth === 1) {
        inQuotes = !inQuotes;
        i += 1;
        continue;
      }
      if (!inQuotes) {
        if (c === openDelim) depth += 1;
        else if (c === closeDelim) depth -= 1;
      }
      if (depth > 0) i += 1;
    }
    const entryContent = bibtexContent.slice(contentStart, i);
    if (i < len && bibtexContent[i] === closeDelim) i += 1;

    if (entryType === 'comment' || entryType === 'preamble' || entryType === 'string') {
      continue;
    }

    const commaIdx = entryContent.indexOf(',');
    if (commaIdx <= 0) continue;
    const citekey = entryContent.slice(0, commaIdx).trim();
    if (!citekey) continue;

    const rawBody = entryContent.slice(commaIdx + 1);
    const fields = parseBibtexFields(rawBody);

    const annoteMatch = (fields.annote ?? '').match(/council_canonical_key=([^\s,;]+)/);
    const authors = fields.author
      ? fields.author
          .split(/\s+and\s+/i)
          .map((a) => a.trim())
          .filter(Boolean)
      : [];
    const year = normalizeYear(fields.year);
    const doi = normalizeDoi(fields.doi);
    const arxivId = normalizeArxivId(fields.eprint);
    const pmid = normalizePmid(fields.pmid);
    const title = fields.title || citekey;
    const canonicalKey = computeCanonicalKey({
      canonicalKey: annoteMatch?.[1],
      doi,
      pmid,
      arxivId,
      title,
      year,
      sourceUrl: fields.url,
    });

    entries.push({
      entryType,
      citekey,
      canonicalKey,
      title,
      authors,
      year,
      venue: fields.journal || fields.booktitle || null,
      doi,
      arxivId,
      pmid,
      url: fields.url || null,
    });
  }

  return entries;
}

function renderLatexDocument(params: {
  title: string;
  authors: string[];
  latexBody: string;
  bibStem: string;
  existingTex?: string | null;
}): string {
  const managedBlock = `${OVERLEAF_MANUSCRIPT_START}\n${params.latexBody}\n${OVERLEAF_MANUSCRIPT_END}`;

  if (params.existingTex) {
    const startIdx = params.existingTex.indexOf(OVERLEAF_MANUSCRIPT_START);
    const endIdx = params.existingTex.indexOf(OVERLEAF_MANUSCRIPT_END);
    if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
      return (
        params.existingTex.slice(0, startIdx) +
        managedBlock +
        params.existingTex.slice(endIdx + OVERLEAF_MANUSCRIPT_END.length)
      );
    }
  }

  const authorLine =
    params.authors.length > 0
      ? params.authors.map((a) => escapeLatexText(a)).join(' \\and ')
      : 'Council Research Studio';

  return [
    '\\documentclass[11pt]{article}',
    '\\usepackage[utf8]{inputenc}',
    '\\usepackage[T1]{fontenc}',
    '\\usepackage{amsmath,amssymb}',
    '\\usepackage{graphicx}',
    '\\usepackage{booktabs}',
    '\\usepackage{hyperref}',
    '',
    `\\title{${escapeLatexText(params.title)}}`,
    `\\author{${authorLine}}`,
    '\\date{\\today}',
    '',
    '\\begin{document}',
    '\\maketitle',
    '',
    managedBlock,
    '',
    '\\bibliographystyle{plain}',
    `\\bibliography{${params.bibStem.replace(/[\\{}%#$\r\n]/g, '')}}`,
    '',
    '\\end{document}',
    '',
  ].join('\n');
}

function parsePorcelainWithBranch(output: string): {
  branch: string;
  modifiedFiles: string[];
  untrackedFiles: string[];
  stagedFiles: string[];
} {
  let branch = 'main';
  const modifiedFiles: string[] = [];
  const untrackedFiles: string[] = [];
  const stagedFiles: string[] = [];

  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (line.startsWith('## ')) {
      const header = line.slice(3).trim();
      if (header.startsWith('No commits yet on ')) {
        branch = header.slice('No commits yet on '.length).trim() || 'main';
      } else if (header.startsWith('Initial commit on ')) {
        branch = header.slice('Initial commit on '.length).trim() || 'main';
      } else if (header.startsWith('HEAD')) {
        branch = 'HEAD';
      } else {
        branch = header.split('...')[0]?.trim() || 'main';
      }
      continue;
    }
    const x = line[0];
    const y = line[1];
    const file = line.slice(3).trim();
    if (x === '?' && y === '?') {
      untrackedFiles.push(file);
    } else {
      if (x !== ' ') stagedFiles.push(file);
      if (y !== ' ') modifiedFiles.push(file);
    }
  }

  return { branch, modifiedFiles, untrackedFiles, stagedFiles };
}

export function getOverleafGitStatus(repoDir: string): OverleafGitStatusSummary {
  const gitDir = path.join(repoDir, '.git');
  if (!fs.existsSync(gitDir)) {
    return {
      isGitRepo: false,
      branch: null,
      clean: true,
      modifiedFiles: [],
      untrackedFiles: [],
      stagedFiles: [],
      diffStat: '',
    };
  }

  const safeGitFlags = [
    '-c', 'core.hooksPath=/dev/null',
    '-c', 'core.fsmonitor=false',
    '-c', 'diff.external=',
    '-c', 'core.pager=cat',
  ];
  const safeGitEnv = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: '',
  };
  const runGit = (args: string[]): string => {
    try {
      return execFileSync('git', [...safeGitFlags, ...args], {
        cwd: repoDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 15_000,
        env: safeGitEnv,
      }).trimEnd();
    } catch {
      return '';
    }
  };

  // Single `git status --porcelain=v1 -b` retrieves both branch and status (saves 1 spawn).
  const porcelain = runGit(['status', '--porcelain=v1', '-b']);
  const { branch, modifiedFiles, untrackedFiles, stagedFiles } = parsePorcelainWithBranch(porcelain);
  // Skip `git diff --stat` spawn when there are no unstaged tracked modifications.
  const diffStat = modifiedFiles.length > 0 ? runGit(['diff', '--no-ext-diff', '--no-textconv', '--stat']) : '';

  return {
    isGitRepo: true,
    branch,
    clean: modifiedFiles.length === 0 && untrackedFiles.length === 0 && stagedFiles.length === 0,
    modifiedFiles,
    untrackedFiles,
    stagedFiles,
    diffStat,
  };
}

export async function getOverleafGitStatusAsync(repoDir: string): Promise<OverleafGitStatusSummary> {
  const gitDir = path.join(repoDir, '.git');
  try {
    await fs.promises.access(gitDir);
  } catch {
    return {
      isGitRepo: false,
      branch: null,
      clean: true,
      modifiedFiles: [],
      untrackedFiles: [],
      stagedFiles: [],
      diffStat: '',
    };
  }

  const safeGitFlags = [
    '-c', 'core.hooksPath=/dev/null',
    '-c', 'core.fsmonitor=false',
    '-c', 'diff.external=',
    '-c', 'core.pager=cat',
  ];
  const safeGitEnv = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: '',
  };
  const runGit = async (args: string[]): Promise<string> => {
    try {
      const { stdout } = await execFileAsync('git', [...safeGitFlags, ...args], {
        cwd: repoDir,
        encoding: 'utf8',
        timeout: 15_000,
        env: safeGitEnv,
      });
      return stdout.trimEnd();
    } catch {
      return '';
    }
  };

  const porcelain = await runGit(['status', '--porcelain=v1', '-b']);
  const { branch, modifiedFiles, untrackedFiles, stagedFiles } = parsePorcelainWithBranch(porcelain);
  const diffStat = modifiedFiles.length > 0 ? await runGit(['diff', '--no-ext-diff', '--no-textconv', '--stat']) : '';

  return {
    isGitRepo: true,
    branch,
    clean: modifiedFiles.length === 0 && untrackedFiles.length === 0 && stagedFiles.length === 0,
    modifiedFiles,
    untrackedFiles,
    stagedFiles,
    diffStat,
  };
}

function libraryDocToOverleafRef(doc: LibraryDocumentFull): OverleafReferenceRecord {
  return {
    title: doc.title,
    authors: doc.authors,
    year: doc.year ?? null,
    venue: doc.venue ?? null,
    doi: doc.doi ?? null,
    arxivId: doc.arxivId ?? null,
    pmid: doc.pmid ?? null,
    url: doc.sourceUrl ?? null,
  };
}

export function syncOverleafGitFolder(options: OverleafGitSyncOptions): OverleafGitSyncResult {
  const repoDir = path.resolve(options.repoDir);
  const texFilename = options.texFilename ?? 'main.tex';
  const bibFilename = options.bibFilename ?? 'references.bib';
  const figuresSubdir = options.figuresSubdir ?? 'figures';
  const direction = options.direction ?? 'bidirectional';

  fs.mkdirSync(repoDir, { recursive: true });
  const figuresDir = resolveSafeChildPath(repoDir, figuresSubdir);
  const texPath = resolveSafeChildPath(repoDir, texFilename);
  const bibPath = resolveSafeChildPath(repoDir, bibFilename);

  if (options.initGitIfMissing && !fs.existsSync(path.join(repoDir, '.git'))) {
    execFileSync(
      'git',
      ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', 'init'],
      {
        cwd: repoDir,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 15_000,
        env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: '' },
      },
    );
  }

  let importedManuscript: OverleafImportedManuscript | null = null;
  let importedBibEntries: OverleafImportedBibEntry[] = [];
  let cachedTexContent: string | null | undefined;
  let cachedBibContent: string | null | undefined;

  const readTexOnce = (): string | null => {
    if (cachedTexContent === undefined) {
      cachedTexContent = fs.existsSync(texPath) ? fs.readFileSync(texPath, 'utf8') : null;
    }
    return cachedTexContent;
  };
  const readBibOnce = (): string | null => {
    if (cachedBibContent === undefined) {
      cachedBibContent = fs.existsSync(bibPath) ? fs.readFileSync(bibPath, 'utf8') : null;
    }
    return cachedBibContent;
  };

  if (direction === 'import' || direction === 'bidirectional') {
    const texContent = readTexOnce();
    if (texContent !== null) {
      const parsed = latexToMarkdown(texContent);
      importedManuscript = {
        title: parsed.title,
        markdown: parsed.markdown,
        citedKeys: parsed.citedKeys,
        texPath,
      };
    }
    const bibContent = readBibOnce();
    if (bibContent !== null) {
      importedBibEntries = parseBibtexFile(bibContent);
    }
  }

  let texWritten = false;
  let bibEntriesCount = importedBibEntries.length;
  const figuresWritten: string[] = [];

  if (direction === 'export' || direction === 'bidirectional') {
    const refs: OverleafReferenceRecord[] = [...(options.references ?? [])];
    if (options.includeLibraryDocuments !== false) {
      for (const doc of listLibraryDocuments()) {
        refs.push(libraryDocToOverleafRef(doc));
      }
    }
    for (const importedRef of importedBibEntries) {
      refs.push({
        citekey: importedRef.citekey,
        canonicalKey: importedRef.canonicalKey,
        title: importedRef.title,
        authors: importedRef.authors,
        year: importedRef.year,
        venue: importedRef.venue,
        doi: importedRef.doi,
        arxivId: importedRef.arxivId,
        pmid: importedRef.pmid,
        url: importedRef.url,
      });
    }

    const builtBib = buildBibtexFile(refs);
    bibEntriesCount = builtBib.entriesCount;
    const prevBib = readBibOnce();
    if (prevBib !== builtBib.bibtex) {
      fs.mkdirSync(path.dirname(bibPath), { recursive: true });
      fs.writeFileSync(bibPath, builtBib.bibtex, 'utf8');
    }

    if (options.figures && options.figures.length > 0) {
      fs.mkdirSync(figuresDir, { recursive: true });
      for (const fig of options.figures) {
        const safeName = sanitizeFigureFilename(fig.filename);
        const destPath = path.join(figuresDir, safeName);
        if (Buffer.isBuffer(fig.content)) {
          fs.writeFileSync(destPath, fig.content);
        } else {
          fs.writeFileSync(destPath, fig.content, 'utf8');
        }
        figuresWritten.push(path.posix.join(figuresSubdir, safeName));
      }
    }

    const markdownToExport = options.manuscriptMarkdown ?? importedManuscript?.markdown;
    if (markdownToExport !== undefined) {
      const title = options.manuscriptTitle ?? importedManuscript?.title ?? 'Council Manuscript';
      const authors = options.manuscriptAuthors ?? [];
      const bibStem = bibFilename.replace(/\.bib$/i, '');
      const existingTex = readTexOnce();
      const latexBody = markdownToLatexBody(markdownToExport);
      const renderedTex = renderLatexDocument({
        title,
        authors,
        latexBody,
        bibStem,
        existingTex,
      });
      if (existingTex !== renderedTex) {
        fs.mkdirSync(path.dirname(texPath), { recursive: true });
        fs.writeFileSync(texPath, renderedTex, 'utf8');
        texWritten = true;
      }
    }
  }

  const gitStatus = getOverleafGitStatus(repoDir);

  return {
    ok: true,
    repoDir,
    texPath,
    bibPath,
    figuresDir,
    direction,
    texWritten,
    bibEntriesCount,
    figuresWritten,
    importedManuscript,
    importedBibEntries,
    gitStatus,
    syncedAt: new Date().toISOString(),
  };
}

/**
 * Async non-blocking variant of `syncOverleafGitFolder` using `fs.promises`
 * and async `execFile('git', ...)` without blocking the event loop.
 */
export async function syncOverleafGitFolderAsync(
  options: OverleafGitSyncOptions,
): Promise<OverleafGitSyncResult> {
  const repoDir = path.resolve(options.repoDir);
  const texFilename = options.texFilename ?? 'main.tex';
  const bibFilename = options.bibFilename ?? 'references.bib';
  const figuresSubdir = options.figuresSubdir ?? 'figures';
  const direction = options.direction ?? 'bidirectional';

  await fs.promises.mkdir(repoDir, { recursive: true });
  const figuresDir = resolveSafeChildPath(repoDir, figuresSubdir);
  const texPath = resolveSafeChildPath(repoDir, texFilename);
  const bibPath = resolveSafeChildPath(repoDir, bibFilename);

  if (options.initGitIfMissing) {
    let hasGit = true;
    try {
      await fs.promises.access(path.join(repoDir, '.git'));
    } catch {
      hasGit = false;
    }
    if (!hasGit) {
      await execFileAsync(
        'git',
        ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', 'init'],
        {
          cwd: repoDir,
          timeout: 15_000,
          env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: '' },
        },
      );
    }
  }

  const readOptional = async (p: string): Promise<string | null> => {
    try {
      return await fs.promises.readFile(p, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
      throw err;
    }
  };

  const [existingTex, existingBib] = await Promise.all([readOptional(texPath), readOptional(bibPath)]);

  let importedManuscript: OverleafImportedManuscript | null = null;
  let importedBibEntries: OverleafImportedBibEntry[] = [];

  if (direction === 'import' || direction === 'bidirectional') {
    if (existingTex !== null) {
      const parsed = latexToMarkdown(existingTex);
      importedManuscript = {
        title: parsed.title,
        markdown: parsed.markdown,
        citedKeys: parsed.citedKeys,
        texPath,
      };
    }
    if (existingBib !== null) {
      importedBibEntries = parseBibtexFile(existingBib);
    }
  }

  let texWritten = false;
  let bibEntriesCount = importedBibEntries.length;
  const figuresWritten: string[] = [];

  if (direction === 'export' || direction === 'bidirectional') {
    const refs: OverleafReferenceRecord[] = [...(options.references ?? [])];
    if (options.includeLibraryDocuments !== false) {
      for (const doc of listLibraryDocuments()) {
        refs.push(libraryDocToOverleafRef(doc));
      }
    }
    for (const importedRef of importedBibEntries) {
      refs.push({
        citekey: importedRef.citekey,
        canonicalKey: importedRef.canonicalKey,
        title: importedRef.title,
        authors: importedRef.authors,
        year: importedRef.year,
        venue: importedRef.venue,
        doi: importedRef.doi,
        arxivId: importedRef.arxivId,
        pmid: importedRef.pmid,
        url: importedRef.url,
      });
    }

    const builtBib = buildBibtexFile(refs);
    bibEntriesCount = builtBib.entriesCount;

    const writeOps: Array<Promise<void>> = [];
    if (existingBib !== builtBib.bibtex) {
      writeOps.push(
        fs.promises
          .mkdir(path.dirname(bibPath), { recursive: true })
          .then(() => fs.promises.writeFile(bibPath, builtBib.bibtex, 'utf8')),
      );
    }

    if (options.figures && options.figures.length > 0) {
      await fs.promises.mkdir(figuresDir, { recursive: true });
      for (const fig of options.figures) {
        const safeName = sanitizeFigureFilename(fig.filename);
        const destPath = path.join(figuresDir, safeName);
        writeOps.push(
          Buffer.isBuffer(fig.content)
            ? fs.promises.writeFile(destPath, fig.content)
            : fs.promises.writeFile(destPath, fig.content, 'utf8'),
        );
        figuresWritten.push(path.posix.join(figuresSubdir, safeName));
      }
    }

    const markdownToExport = options.manuscriptMarkdown ?? importedManuscript?.markdown;
    if (markdownToExport !== undefined) {
      const title = options.manuscriptTitle ?? importedManuscript?.title ?? 'Council Manuscript';
      const authors = options.manuscriptAuthors ?? [];
      const bibStem = bibFilename.replace(/\.bib$/i, '');
      const latexBody = markdownToLatexBody(markdownToExport);
      const renderedTex = renderLatexDocument({
        title,
        authors,
        latexBody,
        bibStem,
        existingTex,
      });
      if (existingTex !== renderedTex) {
        writeOps.push(
          fs.promises
            .mkdir(path.dirname(texPath), { recursive: true })
            .then(() => fs.promises.writeFile(texPath, renderedTex, 'utf8')),
        );
        texWritten = true;
      }
    }

    await Promise.all(writeOps);
  }

  const gitStatus = await getOverleafGitStatusAsync(repoDir);

  return {
    ok: true,
    repoDir,
    texPath,
    bibPath,
    figuresDir,
    direction,
    texWritten,
    bibEntriesCount,
    figuresWritten,
    importedManuscript,
    importedBibEntries,
    gitStatus,
    syncedAt: new Date().toISOString(),
  };
}

export interface OverleafZipBundleResult {
  buffer: Buffer;
  filename: string;
  entries: string[];
}

/**
 * Generates an Overleaf-ready `.zip` bundle containing `main.tex`,
 * `references.bib`, optional `figures/*` (POSIX paths only), and an optional
 * reproducibility `protocol-appendix.md` ready for 1-click upload to Overleaf.
 */
export function buildOverleafZipBundle(options: {
  session: CouncilSession;
  style?: CslStyleId;
  includeReferences?: boolean;
  protocol?: NonNullable<Parameters<typeof exportReportToLaTeX>[2]>['protocol'];
  protocolMarkdown?: string | null;
  figures?: OverleafFigureAsset[];
}): OverleafZipBundleResult {
  const { session } = options;
  const style = options.style ?? 'apa';
  const includeReferences = options.includeReferences !== false;
  const slug =
    (session.report?.title || session.title || session.id)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'council-overleaf';

  const tex = exportReportToLaTeX(session, style, {
    includeReferences,
    protocol: options.protocol ?? null,
  });
  const { bibtex } = exportEvidenceToBibTeX(
    session.evidence ?? [],
    session.report?.title || session.title,
  );

  const zipEntries: ZipEntryInput[] = [
    { name: 'main.tex', data: tex },
    { name: 'references.bib', data: bibtex },
  ];

  const seenFigs = new Set<string>();
  for (const fig of options.figures ?? []) {
    const safeName = sanitizeFigureFilename(fig.filename);
    const zipPath = path.posix.join('figures', safeName);
    if (seenFigs.has(zipPath)) continue;
    seenFigs.add(zipPath);
    zipEntries.push({
      name: zipPath,
      data: Buffer.isBuffer(fig.content) ? fig.content : Buffer.from(fig.content, 'utf8'),
    });
  }

  // Also add lightweight README noting Overleaf compilation settings
  zipEntries.push({
    name: 'README-OVERLEAF.txt',
    data: [
      `Council Research Studio — Overleaf LaTeX Bundle`,
      `Project: ${session.report?.title || session.title || session.id}`,
      `Citation style: ${style.toUpperCase()}`,
      `Compiler: pdfLaTeX or XeLaTeX (main document: main.tex)`,
      `Generated: ${new Date().toISOString()}`,
      '',
    ].join('\n'),
  });

  if (options.protocolMarkdown?.trim()) {
    zipEntries.push({
      name: 'protocol-appendix.md',
      data: options.protocolMarkdown,
    });
  }

  const buffer = buildZipArchive(zipEntries);
  return {
    buffer,
    filename: `${slug}-overleaf.zip`,
    entries: zipEntries.map((e) => e.name),
  };
}
