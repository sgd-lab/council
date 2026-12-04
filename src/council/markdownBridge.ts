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

function renderInlineMarkdownToHtml(text: string): string {
  const tokenPattern =
    /(\[ev-\d+\]|\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\)|\*[^*\n]+\*)/g;
  const parts = text.split(tokenPattern);

  return parts
    .map((part) => {
      if (!part) return '';

      const evMatch = part.match(/^\[(ev-\d+)\]$/);
      if (evMatch) {
        const evId = evMatch[1];
        return `<span data-type="evidence-citation" data-ev-id="${evId}"></span>`;
      }

      if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
        return `<strong>${renderInlineMarkdownToHtml(part.slice(2, -2))}</strong>`;
      }

      if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
        return `<code>${escapeHtml(part.slice(1, -1))}</code>`;
      }

      const linkMatch = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (linkMatch) {
        const [, label, url] = linkMatch;
        if (isSafeExternalUrl(url)) {
          return `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`;
        }
        return escapeHtml(label);
      }

      if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
        return `<em>${renderInlineMarkdownToHtml(part.slice(1, -1))}</em>`;
      }

      return escapeHtml(part);
    })
    .join('');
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

    // Fenced code block (including interactive visual blocks)
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      i += 1;
      const body = codeLines.join('\n').trim();
      if (
        lang === 'council-visual' ||
        lang === 'council-chart' ||
        lang === 'council-diagram' ||
        lang === 'council-figure'
      ) {
        htmlParts.push(`<div data-type="${lang}" data-spec="${escapeHtml(body)}"></div>`);
      } else {
        const langAttr = lang ? ` class="language-${escapeHtml(lang)}"` : '';
        htmlParts.push(`<pre><code${langAttr}>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      }
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      htmlParts.push('<hr />');
      i += 1;
      continue;
    }

    // Heading (#, ##, ###)
    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const content = headingMatch[2].replace(/\s*#+\s*$/, '').trim();
      htmlParts.push(`<h${level}>${renderInlineMarkdownToHtml(content)}</h${level}>`);
      i += 1;
      continue;
    }

    // GFM Table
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

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      htmlParts.push(`<blockquote><p>${renderInlineMarkdownToHtml(quoteLines.join(' '))}</p></blockquote>`);
      continue;
    }

    // Unordered list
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

    // Ordered list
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

    // Paragraph
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('#') &&
      !lines[i].trim().startsWith('>') &&
      !lines[i].trim().startsWith('```') &&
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
    case 'blockquote': {
      const inner = (node.content ?? [])
        .map((child) => serializeBlockNode(child))
        .filter(Boolean)
        .join('\n');
      return inner
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n');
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

/**
 * Extracts a clean, human-readable publisher label (e.g. "iea.org", "ferc.gov", "reuters.com")
 * from a URL or falls back to a concise publisher token from the title.
 */
export function extractSourceLabel(url?: string, title?: string, provider?: string): string {
  if (url) {
    try {
      const parsed = new URL(url);
      const host = parsed.hostname.replace(/^www\./i, '');
      if (host) return host;
    } catch {
      // ignore invalid URL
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
