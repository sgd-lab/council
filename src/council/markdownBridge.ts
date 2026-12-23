import { isSafeExternalUrl } from './protocol';
import { sanitizeReportMarkdown } from './outputSanitizer';
import { upgradeLegacyVisualBlock } from '../features/visuals/schemas';

export interface TiptapMark {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface TiptapNodeJSON {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: TiptapMark[];
  content?: TiptapNodeJSON[];
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function normalizeChemAndLatex(rawLatex: string): string {
  let out = String(rawLatex ?? '').trim();
  if (!out) return '';

  for (let pass = 0; pass < 2; pass++) {
    if (out.startsWith('$$') && out.endsWith('$$') && out.length > 4) {
      out = out.slice(2, -2).trim();
    } else if (out.startsWith('\\[') && out.endsWith('\\]') && out.length > 4) {
      out = out.slice(2, -2).trim();
    } else if (out.startsWith('\\(') && out.endsWith('\\)') && out.length > 4) {
      out = out.slice(2, -2).trim();
    } else if (
      out.startsWith('$') &&
      out.endsWith('$') &&
      !out.startsWith('$$') &&
      out.length > 2
    ) {
      out = out.slice(1, -1).trim();
    } else {
      break;
    }
  }

  out = out.replace(/\*\*([^*]+)\*\*/g, '\\mathbf{$1}');

  out = replaceChemMacros(out);

  return out.trim();
}

function convertChemBodyToLatex(body: string): string {
  let chem = body.trim();
  chem = chem
    .replace(/<=>/g, ' \\rightleftharpoons ')
    .replace(/<->/g, ' \\leftrightarrow ')
    .replace(/->/g, ' \\rightarrow ')
    .replace(/<-/g, ' \\leftarrow ');

  chem = chem.replace(/\^(\d*[+-])/g, '^{$1}');

  chem = chem.replace(/([A-Za-z)\]])(\d+)/g, (_m, prefix: string, digits: string) =>
    digits.length > 1 ? `${prefix}_{${digits}}` : `${prefix}_${digits}`,
  );

  chem = chem.replace(/\s+\+\s+/g, ' + ').replace(/\s+/g, ' ').trim();

  return `\\mathrm{${chem}}`;
}

function replaceChemMacros(input: string): string {
  let result = '';
  let idx = 0;

  while (idx < input.length) {
    const start = input.indexOf('\\ce{', idx);
    if (start === -1) {
      result += input.slice(idx);
      break;
    }
    result += input.slice(idx, start);
    let depth = 0;
    let cursor = start + 3;
    let end = -1;
    for (; cursor < input.length; cursor++) {
      const ch = input[cursor];
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          end = cursor;
          break;
        }
      }
    }
    if (end === -1) {
      result += input.slice(start);
      break;
    }
    const inner = input.slice(start + 4, end);
    result += convertChemBodyToLatex(inner);
    idx = end + 1;
  }

  return result;
}

function isValidInlineMathContent(content: string): boolean {
  const trimmed = content.trim();
  if (!trimmed) return false;
  if (content !== trimmed) return false;
  if (content.includes('\n')) return false;
  if (
    /^\d[\d,.]*(?:\s*(?:k|m|b|t|bn|mn|mm|million|billion|trillion|thousand|%|\/[a-zA-Z]+))?$/i.test(
      trimmed,
    )
  ) {
    return false;
  }
  if (
    /^\d/.test(trimmed) &&
    /\s+[a-zA-Z]{2,}/.test(trimmed) &&
    !/[\\=^_<>+\-*]/.test(trimmed)
  ) {
    return false;
  }
  if (/^\d[\d,.]*\s+(?:to|and|or|per|for|vs|versus|by|in|of|at|from)\b/i.test(trimmed)) {
    return false;
  }
  return true;
}

const CALLOUT_LABELS: Record<string, { type: string; title: string }> = {
  NOTE: { type: 'note', title: 'Note' },
  IMPORTANT: { type: 'important', title: 'Important' },
  TIP: { type: 'tip', title: 'Tip' },
  WARNING: { type: 'warning', title: 'Warning' },
  CAUTION: { type: 'caution', title: 'Caution' },
  'KEY FINDING': { type: 'key-finding', title: 'Key Finding' },
  'KEY TAKEAWAY': { type: 'important', title: 'Key Takeaway' },
  SUMMARY: { type: 'note', title: 'Summary' },
};

function renderInlineMarkdownToHtml(text: string): string {
  let out = '';
  let i = 0;

  while (i < text.length) {
    if (text[i] === '\\' && text[i + 1] === '$') {
      out += '$';
      i += 2;
      continue;
    }

    if (text[i] === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > i + 1) {
        out += `<code>${escapeHtml(text.slice(i + 1, end))}</code>`;
        i = end + 1;
        continue;
      }
    }

    if (text[i] === '\\' && text[i + 1] === '(') {
      const end = text.indexOf('\\)', i + 2);
      if (end > i + 2) {
        const inner = text.slice(i + 2, end).trim();
        if (inner) {
          out += `<span data-report-inline-math="true" data-latex="${escapeHtml(inner)}"></span>`;
          i = end + 2;
          continue;
        }
      }
    }

    if (
      text[i] === '$' &&
      text[i + 1] !== '$' &&
      text[i + 1] !== ' ' &&
      (i === 0 || !/[A-Za-z0-9\\]/.test(text[i - 1]))
    ) {
      let end = -1;
      for (let j = i + 1; j < text.length; j++) {
        if (text[j] === '\\') {
          j += 1;
          continue;
        }
        if (text[j] === '$' && text[j + 1] !== '$') {
          if (j + 1 < text.length && /\d/.test(text[j + 1])) {
            break;
          }
          end = j;
          break;
        }
      }
      if (end > i + 1) {
        const inner = text.slice(i + 1, end);
        if (isValidInlineMathContent(inner)) {
          out += `<span data-report-inline-math="true" data-latex="${escapeHtml(inner)}"></span>`;
          i = end + 1;
          continue;
        }
      }
    }

    if (text[i] === '!' && text[i + 1] === '[') {
      const imgMatch = text
        .slice(i)
        .match(/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/);
      if (imgMatch) {
        const [, alt, url, title] = imgMatch;
        if (isSafeExternalUrl(url)) {
          const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
          out += `<img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}"${titleAttr} />`;
        } else {
          out += escapeHtml(alt || '');
        }
        i += imgMatch[0].length;
        continue;
      }
    }

    if (text[i] === '[') {
      const evMatch = text.slice(i).match(/^\[((?:ev-\d+)(?:\s*[,;]\s*ev-\d+)*)\]/i);
      if (evMatch) {
        const ids = evMatch[1]
          .split(/\s*[,;]\s*/)
          .map((id) => id.trim().toLowerCase())
          .filter(Boolean);
        out += ids
          .map((id) => `<span data-type="evidence-citation" data-ev-id="${escapeHtml(id)}"></span>`)
          .join('');
        i += evMatch[0].length;
        continue;
      }

      const linkMatch = text.slice(i).match(/^\[([^\]]+)\]\(([^)]+)\)/);
      if (linkMatch) {
        const [, label, url] = linkMatch;
        if (isSafeExternalUrl(url)) {
          out += `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`;
        } else {
          out += escapeHtml(label);
        }
        i += linkMatch[0].length;
        continue;
      }
    }

    if (text[i] === '~' && text[i + 1] === '~') {
      const end = text.indexOf('~~', i + 2);
      if (end > i + 2) {
        out += `<s>${renderInlineMarkdownToHtml(text.slice(i + 2, end))}</s>`;
        i = end + 2;
        continue;
      }
    }

    if (text[i] === '*' && text[i + 1] === '*') {
      const end = text.indexOf('**', i + 2);
      if (end > i + 2) {
        out += `<strong>${renderInlineMarkdownToHtml(text.slice(i + 2, end))}</strong>`;
        i = end + 2;
        continue;
      }
    }

    if (text[i] === '*' && text[i + 1] !== '*' && text[i + 1] !== ' ') {
      const end = text.indexOf('*', i + 1);
      if (end > i + 1 && text[end - 1] !== ' ') {
        out += `<em>${renderInlineMarkdownToHtml(text.slice(i + 1, end))}</em>`;
        i = end + 1;
        continue;
      }
    }

    if (
      (text[i] === 'h' || text[i] === 'H') &&
      (i === 0 || !/[A-Za-z0-9/_-]/.test(text[i - 1]))
    ) {
      const urlMatch = text.slice(i).match(/^https?:\/\/[^\s<>"'`]+/i);
      if (urlMatch) {
        let rawUrl = urlMatch[0];
        let trailing = '';
        while (rawUrl.length > 0 && /[.,;:!?)]$/.test(rawUrl)) {
          if (rawUrl.endsWith(')')) {
            const opens = (rawUrl.match(/\(/g) ?? []).length;
            const closes = (rawUrl.match(/\)/g) ?? []).length;
            if (closes <= opens) break;
          }
          trailing = rawUrl[rawUrl.length - 1] + trailing;
          rawUrl = rawUrl.slice(0, -1);
        }
        if (isSafeExternalUrl(rawUrl)) {
          out += `<a href="${escapeHtml(rawUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(rawUrl)}</a>${escapeHtml(trailing)}`;
          i += urlMatch[0].length;
          continue;
        }
      }
    }

    if (
      (text[i] === 'd' || text[i] === 'D') &&
      (i === 0 || !/[A-Za-z0-9/_-]/.test(text[i - 1]))
    ) {
      const doiMatch = text.slice(i).match(/^doi:\s*(10\.\d{4,9}\/[^\s<>"'`]+)/i);
      if (doiMatch) {
        let doi = doiMatch[1];
        let trailing = '';
        while (doi.length > 0 && /[.,;:!?)\]]$/.test(doi)) {
          trailing = doi[doi.length - 1] + trailing;
          doi = doi.slice(0, -1);
        }
        const doiUrl = `https://doi.org/${doi}`;
        if (isSafeExternalUrl(doiUrl)) {
          out += `<a href="${escapeHtml(doiUrl)}" target="_blank" rel="noopener noreferrer">doi:${escapeHtml(doi)}</a>${escapeHtml(trailing)}`;
          i += doiMatch[0].length;
          continue;
        }
      }
    }

    out += escapeHtml(text[i]);
    i += 1;
  }

  return out;
}

function isBlockMathStart(trimmed: string): boolean {
  return trimmed.startsWith('$$') || trimmed.startsWith('\\[');
}

const HEADING_RE = /^(#{1,6})\s+(.+)$/;
const HORIZONTAL_RULE_RE = /^(-{3,}|\*{3,}|_{3,})$/;
const LIST_ITEM_RE = /^([ \t]*)([-*•]|\d+\.)\s+(.*)$/;

function measureIndent(rawIndent: string): number {
  let count = 0;
  for (const ch of rawIndent) {
    count += ch === '\t' ? 2 : 1;
  }
  return count;
}

function parseListAtIndent(
  lines: string[],
  startIndex: number,
  baseIndent: number,
  listType: 'ul' | 'ol',
): { html: string; nextIndex: number } {
  const items: string[] = [];
  let i = startIndex;

  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed || HORIZONTAL_RULE_RE.test(trimmed)) break;

    const match = rawLine.match(LIST_ITEM_RE);
    if (!match) break;

    const indent = measureIndent(match[1]);
    const itemType: 'ul' | 'ol' = /^\d+\.$/.test(match[2]) ? 'ol' : 'ul';

    if (indent < baseIndent) break;
    if (indent === baseIndent && itemType !== listType) break;

    if (indent > baseIndent) {
      const nested = parseListAtIndent(lines, i, indent, itemType);
      if (items.length > 0) {
        items[items.length - 1] = items[items.length - 1].replace(/<\/li>$/, `${nested.html}</li>`);
      } else {
        items.push(`<li>${nested.html}</li>`);
      }
      i = nested.nextIndex > i ? nested.nextIndex : i + 1;
      continue;
    }

    let itemInner = `<p>${renderInlineMarkdownToHtml(match[3].trim())}</p>`;
    i += 1;

    while (i < lines.length) {
      const nextRaw = lines[i];
      const nextTrimmed = nextRaw.trim();
      if (!nextTrimmed || HORIZONTAL_RULE_RE.test(nextTrimmed)) break;
      const nextMatch = nextRaw.match(LIST_ITEM_RE);
      if (!nextMatch) break;
      const nextIndent = measureIndent(nextMatch[1]);
      if (nextIndent <= baseIndent) break;
      const nextType: 'ul' | 'ol' = /^\d+\.$/.test(nextMatch[2]) ? 'ol' : 'ul';
      const nested = parseListAtIndent(lines, i, nextIndent, nextType);
      itemInner += nested.html;
      i = nested.nextIndex > i ? nested.nextIndex : i + 1;
    }

    items.push(`<li>${itemInner}</li>`);
  }

  return {
    html: `<${listType}>${items.join('')}</${listType}>`,
    nextIndex: i,
  };
}

function extractFencedVisualSpec(lang: string, body: string): string | null {
  const trimmed = body.trim();
  if (!trimmed) return null;

  const prefixMatch = trimmed.match(/^council-visual\s*:?\s*([\s\S]*)$/i);
  if (prefixMatch) {
    const rest = prefixMatch[1].trim();
    if (rest.startsWith('{')) return rest;
  }

  if ((lang === '' || lang === 'json') && trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const kind = String(parsed.kind ?? parsed.engine ?? '').toLowerCase().trim();
        if (kind === 'echarts' || kind === 'reactflow' || kind === 'markmap') {
          return trimmed;
        }
      }
    } catch {
      if (/"(?:kind|engine)"\s*:\s*"(?:echarts|reactflow|markmap)"/i.test(trimmed)) {
        return trimmed;
      }
    }
  }

  return null;
}

export function markdownToTiptapHtml(markdown: string): string {
  const sanitizedMarkdown = sanitizeReportMarkdown(markdown);
  const lines = sanitizedMarkdown.replace(/\r\n/g, '\n').split('\n');
  const htmlParts: string[] = [];

  let i = 0;
  while (i < lines.length) {
    const loopStart = i;
    const trimmed = lines[i].trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    if (trimmed.startsWith('$$')) {
      if (trimmed.length > 4 && trimmed.endsWith('$$')) {
        const latex = trimmed.slice(2, -2).trim();
        if (latex) {
          htmlParts.push(
            `<div data-report-block-math="true" data-latex="${escapeHtml(latex)}"></div>`,
          );
          i += 1;
          continue;
        }
      }
      const mathLines: string[] = [];
      const firstRest = trimmed.slice(2).trim();
      if (firstRest) mathLines.push(firstRest);
      i += 1;
      while (i < lines.length) {
        const cur = lines[i].trim();
        if (cur === '$$') {
          i += 1;
          break;
        }
        if (cur.endsWith('$$')) {
          const before = cur.slice(0, -2).trim();
          if (before) mathLines.push(before);
          i += 1;
          break;
        }
        mathLines.push(lines[i]);
        i += 1;
      }
      const latex = mathLines.join('\n').trim();
      if (latex) {
        htmlParts.push(
          `<div data-report-block-math="true" data-latex="${escapeHtml(latex)}"></div>`,
        );
      }
      continue;
    }

    if (trimmed.startsWith('\\[')) {
      if (trimmed.length > 4 && trimmed.endsWith('\\]')) {
        const latex = trimmed.slice(2, -2).trim();
        if (latex) {
          htmlParts.push(
            `<div data-report-block-math="true" data-latex="${escapeHtml(latex)}"></div>`,
          );
          i += 1;
          continue;
        }
      }
      const mathLines: string[] = [];
      const firstRest = trimmed.slice(2).trim();
      if (firstRest) mathLines.push(firstRest);
      i += 1;
      while (i < lines.length) {
        const cur = lines[i].trim();
        if (cur === '\\]') {
          i += 1;
          break;
        }
        if (cur.endsWith('\\]')) {
          const before = cur.slice(0, -2).trim();
          if (before) mathLines.push(before);
          i += 1;
          break;
        }
        mathLines.push(lines[i]);
        i += 1;
      }
      const latex = mathLines.join('\n').trim();
      if (latex) {
        htmlParts.push(
          `<div data-report-block-math="true" data-latex="${escapeHtml(latex)}"></div>`,
        );
      }
      continue;
    }

    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim().toLowerCase();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      i += 1;
      const body = codeLines.join('\n').trim();
      if (lang === 'math' || lang === 'latex' || lang === 'tex') {
        if (body) {
          htmlParts.push(
            `<div data-report-block-math="true" data-latex="${escapeHtml(body)}"></div>`,
          );
        }
      } else if (lang === 'council-visual' || lang === 'council-figure') {
        const normalizedBody =
          lang === 'council-visual' ? (extractFencedVisualSpec(lang, body) ?? body) : body;
        htmlParts.push(`<div data-type="${lang}" data-spec="${escapeHtml(normalizedBody)}"></div>`);
      } else if (lang === 'council-chart' || lang === 'council-diagram') {
        const upgraded = upgradeLegacyVisualBlock(lang, body);
        const serializedSpec = upgraded ? JSON.stringify(upgraded) : body;
        htmlParts.push(`<div data-type="council-visual" data-spec="${escapeHtml(serializedSpec)}"></div>`);
      } else if (lang === '' || lang === 'json') {
        const visualSpec = extractFencedVisualSpec(lang, body);
        if (visualSpec) {
          htmlParts.push(`<div data-type="council-visual" data-spec="${escapeHtml(visualSpec)}"></div>`);
        } else {
          const langAttr = lang ? ` class="language-${escapeHtml(lang)}"` : '';
          htmlParts.push(
            `<pre spellcheck="false"><code${langAttr} spellcheck="false">${escapeHtml(codeLines.join('\n'))}</code></pre>`,
          );
        }
      } else {
        const langAttr = lang ? ` class="language-${escapeHtml(lang)}"` : '';
        htmlParts.push(
          `<pre spellcheck="false"><code${langAttr} spellcheck="false">${escapeHtml(codeLines.join('\n'))}</code></pre>`,
        );
      }
      continue;
    }

    if (HORIZONTAL_RULE_RE.test(trimmed)) {
      htmlParts.push('<hr />');
      i += 1;
      continue;
    }

    const headingMatch = trimmed.match(HEADING_RE);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const content = headingMatch[2].replace(/\s*#+\s*$/, '').trim();
      htmlParts.push(`<h${level}>${renderInlineMarkdownToHtml(content)}</h${level}>`);
      i += 1;
      continue;
    }

    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
    ) {
      const parseCells = (row: string) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());

      const headers = parseCells(lines[i]);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim().length > 0) {
        rows.push(parseCells(lines[i]));
        i += 1;
      }

      const headerHtml = headers
        .map((h) => `<th><p>${renderInlineMarkdownToHtml(h)}</p></th>`)
        .join('');
      const bodyHtml = rows
        .map((row) => {
          const normalized = headers.map((_, idx) => row[idx] ?? '');
          return `<tr>${normalized.map((c) => `<td><p>${renderInlineMarkdownToHtml(c)}</p></td>`).join('')}</tr>`;
        })
        .join('');
      htmlParts.push(
        `<table><thead><tr>${headerHtml}</tr></thead><tbody>${bodyHtml}</tbody></table>`,
      );
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }

      let calloutType: string | null = null;
      let calloutTitle: string | null = null;
      const firstLine = quoteLines[0]?.trim() ?? '';
      const calloutMatch = firstLine.match(
        /^\[!(NOTE|IMPORTANT|TIP|WARNING|CAUTION|KEY FINDING|KEY TAKEAWAY|SUMMARY)\](?:\s+(.*))?$/i,
      );
      if (calloutMatch) {
        const key = calloutMatch[1].toUpperCase();
        const def = CALLOUT_LABELS[key] ?? { type: key.toLowerCase().replace(/\s+/g, '-'), title: key };
        calloutType = def.type;
        const restOnFirstLine = calloutMatch[2]?.trim();
        calloutTitle = def.title;
        quoteLines.shift();
        if (restOnFirstLine) {
          quoteLines.unshift(restOnFirstLine);
        }
      }

      const paragraphs: string[] = [];
      let currentPara: string[] = [];
      for (const ql of quoteLines) {
        if (!ql.trim()) {
          if (currentPara.length > 0) {
            paragraphs.push(currentPara.join(' '));
            currentPara = [];
          }
        } else {
          currentPara.push(ql.trim());
        }
      }
      if (currentPara.length > 0) {
        paragraphs.push(currentPara.join(' '));
      }

      const innerHtml =
        paragraphs.length > 0
          ? paragraphs.map((p) => `<p>${renderInlineMarkdownToHtml(p)}</p>`).join('')
          : '<p></p>';

      if (calloutType && calloutTitle) {
        htmlParts.push(
          `<blockquote data-callout="${escapeHtml(calloutType)}" data-callout-title="${escapeHtml(calloutTitle)}">${innerHtml}</blockquote>`,
        );
      } else {
        htmlParts.push(`<blockquote>${innerHtml}</blockquote>`);
      }
      continue;
    }

    const listStartMatch = lines[i].match(LIST_ITEM_RE);
    if (listStartMatch) {
      const baseIndent = measureIndent(listStartMatch[1]);
      const listType: 'ul' | 'ol' = /^\d+\.$/.test(listStartMatch[2]) ? 'ol' : 'ul';
      const parsedList = parseListAtIndent(lines, i, baseIndent, listType);
      htmlParts.push(parsedList.html);
      i = parsedList.nextIndex > i ? parsedList.nextIndex : i + 1;
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !HEADING_RE.test(lines[i].trim()) &&
      !lines[i].trim().startsWith('>') &&
      !lines[i].trim().startsWith('```') &&
      !isBlockMathStart(lines[i].trim()) &&
      !LIST_ITEM_RE.test(lines[i]) &&
      !HORIZONTAL_RULE_RE.test(lines[i].trim()) &&
      !(
        lines[i].trim().includes('|') &&
        i + 1 < lines.length &&
        /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
      )
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    if (paraLines.length === 0 && i < lines.length) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    if (paraLines.length > 0) {
      htmlParts.push(`<p>${renderInlineMarkdownToHtml(paraLines.join(' '))}</p>`);
    }
    if (i <= loopStart) {
      i = loopStart + 1;
    }
  }

  return htmlParts.join('\n') || '<p></p>';
}

function serializeInlineNodes(nodes: TiptapNodeJSON[] | undefined): string {
  if (!nodes || nodes.length === 0) return '';

  return nodes
    .map((node) => {
      if (node.type === 'evidenceCitation') {
        const evId = String(node.attrs?.evId ?? '').trim();
        return evId ? `[${evId}]` : '';
      }

      if (node.type === 'reportInlineMath') {
        const latex = String(node.attrs?.latex ?? '').trim();
        return latex ? `$${latex}$` : '';
      }

      if (node.type === 'hardBreak') {
        return '\n';
      }

      if (node.type === 'image') {
        const src = typeof node.attrs?.src === 'string' ? node.attrs.src.trim() : '';
        const alt = typeof node.attrs?.alt === 'string' ? node.attrs.alt : '';
        const title =
          typeof node.attrs?.title === 'string' && node.attrs.title.trim()
            ? ` "${node.attrs.title.trim()}"`
            : '';
        if (src && isSafeExternalUrl(src)) {
          return `![${alt}](${src}${title})`;
        }
        return '';
      }

      if (node.type === 'text') {
        let out = node.text ?? '';
        const marks = node.marks ?? [];
        const hasCode = marks.some((m) => m.type === 'code');
        const hasBold = marks.some((m) => m.type === 'bold');
        const hasItalic = marks.some((m) => m.type === 'italic');
        const hasStrike = marks.some((m) => m.type === 'strike');
        const linkMark = marks.find((m) => m.type === 'link');

        if (hasCode) {
          out = `\`${out}\``;
        } else {
          if (hasStrike) out = `~~${out}~~`;
          if (hasItalic) out = `*${out}*`;
          if (hasBold) out = `**${out}**`;
        }
        if (linkMark && typeof linkMark.attrs?.href === 'string') {
          const href = linkMark.attrs.href;
          if (isSafeExternalUrl(href)) {
            out = `[${out}](${href})`;
          }
        }
        return out;
      }

      if (node.content) {
        return serializeInlineNodes(node.content);
      }

      return '';
    })
    .join('');
}

function serializeTableNode(tableNode: TiptapNodeJSON): string {
  const rows: Array<{ isHeader: boolean; cells: string[] }> = [];

  for (const row of tableNode.content ?? []) {
    if (row.type !== 'tableRow') continue;
    const cells: string[] = [];
    let isHeader = false;
    for (const cell of row.content ?? []) {
      if (cell.type === 'tableHeader') isHeader = true;
      const cellText = (cell.content ?? [])
        .map((child) => serializeInlineNodes(child.content))
        .join(' ')
        .replace(/\|/g, '\\|')
        .replace(/\n+/g, ' ')
        .trim();
      cells.push(cellText);
    }
    if (cells.length > 0) {
      rows.push({ isHeader, cells });
    }
  }

  if (rows.length === 0) return '';

  const colCount = Math.max(...rows.map((r) => r.cells.length));
  const padRow = (cells: string[]) =>
    `| ${Array.from({ length: colCount }, (_, i) => cells[i] ?? '').join(' | ')} |`;

  const headerRow = rows[0];
  const separator = `| ${Array.from({ length: colCount }, () => ':---').join(' | ')} |`;
  const bodyRows = rows.slice(1).map((r) => padRow(r.cells));

  return [padRow(headerRow.cells), separator, ...bodyRows].join('\n');
}

function serializeListItem(item: TiptapNodeJSON, marker: string, indentLevel: number): string {
  const indent = '  '.repeat(indentLevel);
  const children = item.content ?? [];
  const lines: string[] = [];
  let wroteFirstLine = false;

  for (const child of children) {
    if (child.type === 'bulletList' || child.type === 'orderedList') {
      const nested = serializeBlockNode(child, indentLevel + 1);
      if (nested) {
        if (!wroteFirstLine) {
          lines.push(`${indent}${marker}`);
          wroteFirstLine = true;
        }
        lines.push(nested);
      }
      continue;
    }

    const blockText = serializeBlockNode(child, indentLevel);
    if (!blockText) continue;

    if (!wroteFirstLine) {
      lines.push(`${indent}${marker} ${blockText}`);
      wroteFirstLine = true;
    } else {
      lines.push(
        blockText
          .split('\n')
          .map((l) => `${indent}  ${l}`)
          .join('\n'),
      );
    }
  }

  return lines.length > 0 ? lines.join('\n') : `${indent}${marker}`;
}

function serializeBlockNode(node: TiptapNodeJSON, indentLevel = 0): string {
  switch (node.type) {
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.level ?? 2)));
      const text = serializeInlineNodes(node.content).trim();
      return text ? `${'#'.repeat(level)} ${text}` : '';
    }
    case 'paragraph': {
      return serializeInlineNodes(node.content).trimEnd();
    }
    case 'image': {
      const src = typeof node.attrs?.src === 'string' ? node.attrs.src.trim() : '';
      const alt = typeof node.attrs?.alt === 'string' ? node.attrs.alt : '';
      const title =
        typeof node.attrs?.title === 'string' && node.attrs.title.trim()
          ? ` "${node.attrs.title.trim()}"`
          : '';
      return src && isSafeExternalUrl(src) ? `![${alt}](${src}${title})` : '';
    }
    case 'reportBlockMath': {
      const latex = String(node.attrs?.latex ?? '').trim();
      if (!latex) return '';
      return latex.includes('\n') ? `$$\n${latex}\n$$` : `$$${latex}$$`;
    }
    case 'blockquote': {
      const callout = typeof node.attrs?.callout === 'string' ? node.attrs.callout.trim() : '';
      const childBlocks = (node.content ?? [])
        .map((child) => serializeBlockNode(child, 0))
        .filter(Boolean);
      const bodyLines = childBlocks
        .join('\n\n')
        .split('\n')
        .map((line) => (line ? `> ${line}` : '>'));

      if (callout) {
        const tag = callout.toUpperCase().replace(/-/g, ' ');
        return [`> [!${tag}]`, ...bodyLines].join('\n');
      }
      return bodyLines.join('\n');
    }
    case 'bulletList': {
      return (node.content ?? [])
        .map((item) => serializeListItem(item, '-', indentLevel))
        .join('\n');
    }
    case 'orderedList': {
      return (node.content ?? [])
        .map((item, idx) => serializeListItem(item, `${idx + 1}.`, indentLevel))
        .join('\n');
    }
    case 'codeBlock': {
      const lang = typeof node.attrs?.language === 'string' ? node.attrs.language : '';
      const code = (node.content ?? []).map((n) => n.text ?? '').join('');
      return `\`\`\`${lang}\n${code}\n\`\`\``;
    }
    case 'councilVisual': {
      const spec = String(node.attrs?.spec ?? '').trim();
      return spec ? `\`\`\`council-visual\n${spec}\n\`\`\`` : '';
    }
    case 'councilFigure': {
      const spec = String(node.attrs?.spec ?? '').trim();
      return spec ? `\`\`\`council-figure\n${spec}\n\`\`\`` : '';
    }
    case 'table': {
      return serializeTableNode(node);
    }
    case 'horizontalRule': {
      return '---';
    }
    default: {
      if (node.content) {
        return node.content.map((child) => serializeBlockNode(child, indentLevel)).filter(Boolean).join('\n\n');
      }
      return '';
    }
  }
}

export function tiptapJsonToMarkdown(doc: TiptapNodeJSON): string {
  const blocks = (doc.content ?? []).map((child) => serializeBlockNode(child, 0)).filter((b) => b.length > 0);
  return blocks.join('\n\n');
}

export const tiptapDocToMarkdown = tiptapJsonToMarkdown;

export function extractSourceLabel(url?: string, title?: string, provider?: string): string {
  if (url) {
    try {
      const parsed = new URL(url);
      const host = parsed.hostname.replace(/^www\./i, '');
      if (host) return host;
    } catch {
    }
  }
  if (title) {
    const clean = title.split(/[—–:|-]/)[0]?.trim();
    if (clean && clean.length <= 24) return clean;
    if (clean) return `${clean.slice(0, 21).trim()}…`;
  }
  return provider ?? 'Source';
}

export function extractCitationOrdinal(evId: string): string {
  const m = evId.match(/(\d+)$/);
  return m ? m[1] : evId;
}
