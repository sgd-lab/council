import { isSafeExternalUrl } from './protocol';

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

    if (text[i] === '[') {
      const evMatch = text.slice(i).match(/^\[(ev-\d+)\]/);
      if (evMatch) {
        out += `<span data-type="evidence-citation" data-ev-id="${evMatch[1]}"></span>`;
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

    out += escapeHtml(text[i]);
    i += 1;
  }

  return out;
}

function isBlockMathStart(trimmed: string): boolean {
  return trimmed.startsWith('$$') || trimmed.startsWith('\\[');
}

export function markdownToTiptapHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const htmlParts: string[] = [];

  let i = 0;
  while (i < lines.length) {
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
      } else if (
        lang === 'council-visual' ||
        lang === 'council-chart' ||
        lang === 'council-diagram' ||
        lang === 'council-figure'
      ) {
        htmlParts.push(`<div data-type="${lang}" data-spec="${escapeHtml(body)}"></div>`);
      } else {
        const langAttr = lang ? ` class="language-${escapeHtml(lang)}"` : '';
        htmlParts.push(
          `<pre spellcheck="false"><code${langAttr} spellcheck="false">${escapeHtml(codeLines.join('\n'))}</code></pre>`,
        );
      }
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      htmlParts.push('<hr />');
      i += 1;
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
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

    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*•]\s+/, ''));
        i += 1;
      }
      htmlParts.push(
        `<ul>${items.map((item) => `<li><p>${renderInlineMarkdownToHtml(item)}</p></li>`).join('')}</ul>`,
      );
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i += 1;
      }
      htmlParts.push(
        `<ol>${items.map((item) => `<li><p>${renderInlineMarkdownToHtml(item)}</p></li>`).join('')}</ol>`,
      );
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('#') &&
      !lines[i].trim().startsWith('>') &&
      !lines[i].trim().startsWith('```') &&
      !isBlockMathStart(lines[i].trim()) &&
      !/^[-*•]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim()) &&
      !/^(-{3,}|\*{3,}|_{3,})$/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    htmlParts.push(`<p>${renderInlineMarkdownToHtml(paraLines.join(' '))}</p>`);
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

      if (node.type === 'text') {
        let out = node.text ?? '';
        const marks = node.marks ?? [];
        const hasCode = marks.some((m) => m.type === 'code');
        const hasBold = marks.some((m) => m.type === 'bold');
        const hasItalic = marks.some((m) => m.type === 'italic');
        const linkMark = marks.find((m) => m.type === 'link');

        if (hasCode) {
          out = `\`${out}\``;
        } else {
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

function serializeBlockNode(node: TiptapNodeJSON): string {
  switch (node.type) {
    case 'heading': {
      const level = Math.min(3, Math.max(1, Number(node.attrs?.level ?? 2)));
      const text = serializeInlineNodes(node.content).trim();
      return text ? `${'#'.repeat(level)} ${text}` : '';
    }
    case 'paragraph': {
      return serializeInlineNodes(node.content).trimEnd();
    }
    case 'reportBlockMath': {
      const latex = String(node.attrs?.latex ?? '').trim();
      if (!latex) return '';
      return latex.includes('\n') ? `$$\n${latex}\n$$` : `$$${latex}$$`;
    }
    case 'blockquote': {
      const callout = typeof node.attrs?.callout === 'string' ? node.attrs.callout.trim() : '';
      const childBlocks = (node.content ?? [])
        .map((child) => serializeBlockNode(child))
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
        .map((item) => {
          const text = (item.content ?? [])
            .map((child) => serializeBlockNode(child))
            .filter(Boolean)
            .join(' ');
          return `- ${text}`;
        })
        .join('\n');
    }
    case 'orderedList': {
      return (node.content ?? [])
        .map((item, idx) => {
          const text = (item.content ?? [])
            .map((child) => serializeBlockNode(child))
            .filter(Boolean)
            .join(' ');
          return `${idx + 1}. ${text}`;
        })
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
    case 'councilChart': {
      const spec = String(node.attrs?.spec ?? '').trim();
      return spec ? `\`\`\`council-chart\n${spec}\n\`\`\`` : '';
    }
    case 'councilDiagram': {
      const spec = String(node.attrs?.spec ?? '').trim();
      return spec ? `\`\`\`council-diagram\n${spec}\n\`\`\`` : '';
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
        return node.content.map(serializeBlockNode).filter(Boolean).join('\n\n');
      }
      return '';
    }
  }
}

export function tiptapJsonToMarkdown(doc: TiptapNodeJSON): string {
  const blocks = (doc.content ?? []).map(serializeBlockNode).filter((b) => b.length > 0);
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
