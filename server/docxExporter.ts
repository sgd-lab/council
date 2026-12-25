import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type ParagraphChild,
} from 'docx';
import type { CouncilSession, CslStyleId, ResearchProtocolManifestEntry } from '../src/council/types';
import {
  formatBibliography,
  formatInlineCitationsInMarkdown,
} from '../src/council/cslFormatter';
import { stripManuscriptReferences } from '../src/council/referenceVisibility';

export interface DocxExportOptions {
  includeReferences?: boolean;
  protocol?: ResearchProtocolManifestEntry | null;
}

function parseInlineRuns(text: string): ParagraphChild[] {
  const runs: ParagraphChild[] = [];
  // Tokenize links, bold, italic, inline code, and superscript ^1,2
  const tokenRegex =
    /(\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`|\^(\d+(?:,\d+)*))/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      runs.push(
        new TextRun({
          text: text.slice(lastIndex, match.index),
          font: 'Georgia',
          size: 22, // 11pt
        }),
      );
    }

    if (match[2] && match[3]) {
      // Markdown link
      runs.push(
        new ExternalHyperlink({
          link: match[3],
          children: [
            new TextRun({
              text: match[2],
              style: 'Hyperlink',
              color: '164E63',
              underline: {},
              font: 'Georgia',
              size: 22,
            }),
          ],
        }),
      );
    } else if (match[4]) {
      runs.push(new TextRun({ text: match[4], bold: true, font: 'Georgia', size: 22 }));
    } else if (match[5]) {
      runs.push(new TextRun({ text: match[5], italics: true, font: 'Georgia', size: 22 }));
    } else if (match[6]) {
      runs.push(
        new TextRun({
          text: match[6],
          font: 'Consolas',
          size: 20,
          shading: { type: ShadingType.CLEAR, fill: 'F0ECE3' },
        }),
      );
    } else if (match[7]) {
      runs.push(
        new TextRun({
          text: match[7],
          superScript: true,
          font: 'Georgia',
          size: 18,
          color: '164E63',
        }),
      );
    }

    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    runs.push(
      new TextRun({
        text: text.slice(lastIndex),
        font: 'Georgia',
        size: 22,
      }),
    );
  }

  return runs.length > 0 ? runs : [new TextRun({ text, font: 'Georgia', size: 22 })];
}

function buildStyledTable(headerCells: string[], dataRows: string[][]): Table {
  const borderSpec = {
    style: BorderStyle.SINGLE,
    size: 4,
    color: 'D4CFC4',
  };
  const cellBorders = {
    top: borderSpec,
    bottom: borderSpec,
    left: borderSpec,
    right: borderSpec,
  };

  const rows: TableRow[] = [
    new TableRow({
      tableHeader: true,
      children: headerCells.map(
        (h) =>
          new TableCell({
            borders: cellBorders,
            shading: { type: ShadingType.CLEAR, fill: 'F0ECE3' },
            margins: { top: 90, bottom: 90, left: 120, right: 120 },
            children: [
              new Paragraph({
                children: [
                  new TextRun({
                    text: h.replace(/\*\*/g, ''),
                    bold: true,
                    font: 'Calibri',
                    size: 20,
                    color: '12171D',
                  }),
                ],
              }),
            ],
          }),
      ),
    }),
    ...dataRows.map(
      (row) =>
        new TableRow({
          children: headerCells.map(
            (_, idx) =>
              new TableCell({
                borders: cellBorders,
                margins: { top: 75, bottom: 75, left: 120, right: 120 },
                children: [
                  new Paragraph({
                    children: parseInlineRuns(row[idx] ?? ''),
                  }),
                ],
              }),
          ),
        }),
    ),
  ];

  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows,
  });
}

function buildVisualSummaryBlocks(rawBody: string, figureNumber: number): Array<Paragraph | Table> {
  let title = `Figure ${figureNumber}`;
  let caption = '';
  let kind = 'visual';
  let columns: string[] | undefined;
  let rows: string[][] | undefined;
  let nodesSummary: string[] | undefined;

  try {
    const parsed = JSON.parse(rawBody) as Record<string, unknown>;
    if (typeof parsed.title === 'string' && parsed.title.trim()) title = parsed.title.trim();
    if (typeof parsed.caption === 'string' && parsed.caption.trim()) caption = parsed.caption.trim();
    else if (typeof parsed.subtitle === 'string' && parsed.subtitle.trim()) caption = parsed.subtitle.trim();
    else if (typeof parsed.note === 'string' && parsed.note.trim()) caption = parsed.note.trim();
    if (typeof parsed.kind === 'string' && parsed.kind.trim()) kind = parsed.kind.trim();

    const tab = parsed.tabularData as { columns?: unknown[]; rows?: unknown[][] } | undefined;
    if (tab && Array.isArray(tab.columns) && Array.isArray(tab.rows) && tab.rows.length > 0) {
      columns = tab.columns.map((c) => String(c));
      rows = tab.rows.slice(0, 15).map((r) => (Array.isArray(r) ? r.map((v) => String(v ?? '')) : []));
    } else if (kind === 'echarts' && parsed.option && typeof parsed.option === 'object') {
      const opt = parsed.option as Record<string, unknown>;
      const axis = (Array.isArray(opt.xAxis) ? opt.xAxis[0] : opt.xAxis) as
        | { data?: unknown[]; name?: string }
        | undefined;
      const series = Array.isArray(opt.series)
        ? (opt.series as Array<{ name?: string; data?: unknown[] }>)
        : [];
      if (axis && Array.isArray(axis.data) && series.length > 0) {
        columns = [axis.name || 'Category', ...series.map((s, idx) => s.name || `Series ${idx + 1}`)];
        rows = axis.data.slice(0, 15).map((cat, rIdx) => [
          String(cat),
          ...series.map((s) => {
            const v = Array.isArray(s.data) ? s.data[rIdx] : '';
            if (typeof v === 'number' || typeof v === 'string') return String(v);
            if (v && typeof v === 'object' && 'value' in v) {
              return String((v as { value?: unknown }).value ?? '');
            }
            return '—';
          }),
        ]);
      }
    } else if (kind === 'reactflow' && Array.isArray(parsed.nodes)) {
      nodesSummary = (parsed.nodes as Array<{ label?: string; metric?: string }>)
        .slice(0, 12)
        .map((n) => `${n.label || 'Stage'}${n.metric ? ` (${n.metric})` : ''}`);
    }
  } catch {
    // Fallback to minimal caption
  }

  const out: Array<Paragraph | Table> = [];
  out.push(
    new Paragraph({
      spacing: { before: 180, after: 80 },
      border: {
        left: { style: BorderStyle.SINGLE, size: 18, color: '164E63' },
      },
      shading: { type: ShadingType.CLEAR, fill: 'FAF9F6' },
      indent: { left: 180, right: 180 },
      children: [
        new TextRun({
          text: `Figure ${figureNumber}: ${title}`,
          bold: true,
          font: 'Calibri',
          size: 22,
          color: '12171D',
        }),
        ...(caption
          ? [
              new TextRun({
                text: ` — ${caption}`,
                italics: true,
                font: 'Calibri',
                size: 20,
                color: '5A6472',
              }),
            ]
          : []),
      ],
    }),
  );

  if (columns && rows && rows.length > 0) {
    out.push(buildStyledTable(columns, rows));
  } else if (nodesSummary && nodesSummary.length > 0) {
    out.push(
      new Paragraph({
        spacing: { before: 60, after: 140 },
        indent: { left: 240 },
        children: [
          new TextRun({
            text: `Flow stages (${kind}): ${nodesSummary.join(' → ')}`,
            font: 'Calibri',
            size: 20,
            color: '334155',
          }),
        ],
      }),
    );
  }

  return out;
}

export async function exportReportToDocxBuffer(
  session: Pick<CouncilSession, 'title' | 'report' | 'evidence'>,
  style: CslStyleId = 'apa',
  options: DocxExportOptions = {},
): Promise<Buffer> {
  const includeReferences = options.includeReferences ?? true;
  const rawMd = (session.report?.markdown || '').replace(/\r\n/g, '\n');
  const strippedLedger = stripManuscriptReferences(rawMd).trimEnd();
  const { markdown: cslMd, citedOrder } = formatInlineCitationsInMarkdown(
    strippedLedger,
    session.evidence ?? [],
    style,
  );
  const bibliography = includeReferences
    ? formatBibliography(session.evidence ?? [], style, citedOrder)
    : [];

  const lines = cslMd.split('\n');
  let docTitle = session.report?.title || session.title || 'Council Research Report';
  const children: Array<Paragraph | Table> = [];
  let figureNumber = 0;

  let i = 0;
  let leadingTitleLineIdx = -1;
  // Detect leading H1 title first
  for (let k = 0; k < Math.min(lines.length, 6); k += 1) {
    const m = lines[k].trim().match(/^#\s+(.+)$/);
    if (m) {
      docTitle = m[1].trim();
      leadingTitleLineIdx = k;
      break;
    }
  }

  children.push(
    new Paragraph({
      heading: HeadingLevel.TITLE,
      spacing: { after: 120 },
      children: [
        new TextRun({
          text: docTitle,
          bold: true,
          font: 'Georgia',
          size: 40,
          color: '12171D',
        }),
      ],
    }),
    new Paragraph({
      spacing: { after: 280 },
      children: [
        new TextRun({
          text: `Council Multi-Agent Research Synthesis · Citation Style: ${style.toUpperCase()} · ${new Date().toISOString().slice(0, 10)}`,
          italics: true,
          font: 'Calibri',
          size: 19,
          color: '5A6472',
        }),
      ],
    }),
  );

  while (i < lines.length) {
    const trimmed = lines[i].trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    if (/^#\s+/.test(trimmed)) {
      if (i === leadingTitleLineIdx) {
        i += 1;
        continue;
      }
      const h1Text = trimmed.replace(/^#\s+/, '').trim();
      children.push(
        new Paragraph({
          heading: HeadingLevel.HEADING_1,
          spacing: { before: 320, after: 140 },
          children: [
            new TextRun({
              text: h1Text,
              bold: true,
              font: 'Georgia',
              size: 32,
              color: '12171D',
            }),
          ],
        }),
      );
      i += 1;
      continue;
    }

    if (trimmed.startsWith('```')) {
      const fenceLang = trimmed.slice(3).trim().toLowerCase();
      const fenceLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        fenceLines.push(lines[i]);
        i += 1;
      }
      i += 1;

      if (fenceLang.startsWith('council-')) {
        figureNumber += 1;
        children.push(...buildVisualSummaryBlocks(fenceLines.join('\n'), figureNumber));
      } else {
        children.push(
          new Paragraph({
            spacing: { before: 120, after: 120 },
            shading: { type: ShadingType.CLEAR, fill: 'F5F3EE' },
            indent: { left: 200, right: 200 },
            children: [
              new TextRun({
                text: fenceLines.join('\n'),
                font: 'Consolas',
                size: 18,
                color: '1E293B',
              }),
            ],
          }),
        );
      }
      continue;
    }

    if (trimmed.startsWith('$$')) {
      const mathLines: string[] = [];
      if (trimmed.endsWith('$$') && trimmed.length > 4) {
        mathLines.push(trimmed.slice(2, -2).trim());
        i += 1;
      } else {
        mathLines.push(trimmed.slice(2));
        i += 1;
        while (i < lines.length && !lines[i].trim().endsWith('$$')) {
          mathLines.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) {
          mathLines.push(lines[i].trim().slice(0, -2));
          i += 1;
        }
      }
      children.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 120, after: 120 },
          children: [
            new TextRun({
              text: mathLines.join(' ').trim(),
              font: 'Cambria Math',
              italics: true,
              size: 22,
            }),
          ],
        }),
      );
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoteParts: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteParts.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      let calloutLabel = '';
      if (quoteParts.length > 0) {
        const m = quoteParts[0].match(/^\[!(NOTE|IMPORTANT|TIP|WARNING|CAUTION|KEY FINDING)\]\s*(.*)$/i);
        if (m) {
          calloutLabel = `${m[1].toUpperCase()}: `;
          if (m[2].trim()) quoteParts[0] = m[2].trim();
          else quoteParts.shift();
        }
      }
      children.push(
        new Paragraph({
          spacing: { before: 140, after: 140 },
          indent: { left: 320, right: 200 },
          border: {
            left: { style: BorderStyle.SINGLE, size: 18, color: '164E63' },
          },
          shading: { type: ShadingType.CLEAR, fill: 'F6F4EE' },
          children: [
            ...(calloutLabel
              ? [new TextRun({ text: calloutLabel, bold: true, font: 'Calibri', size: 21, color: '164E63' })]
              : []),
            ...parseInlineRuns(quoteParts.join(' ').trim()),
          ],
        }),
      );
      continue;
    }

    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      /^\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1].trim()) &&
      lines[i + 1].includes('-')
    ) {
      const parseRow = (r: string) =>
        r
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());

      const headerCells = parseRow(trimmed);
      i += 2;
      const dataRows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes('|') && !/^\s*$/.test(lines[i])) {
        dataRows.push(parseRow(lines[i]));
        i += 1;
      }
      children.push(buildStyledTable(headerCells, dataRows));
      children.push(new Paragraph({ spacing: { after: 100 }, children: [] }));
      continue;
    }

    if (/^[-*_]{3,}$/.test(trimmed)) {
      i += 1;
      continue;
    }

    const h2 = trimmed.match(/^##\s+(.+)$/);
    if (h2) {
      children.push(
        new Paragraph({
          heading: HeadingLevel.HEADING_1,
          spacing: { before: 280, after: 120 },
          children: [
            new TextRun({
              text: h2[1].trim(),
              bold: true,
              font: 'Georgia',
              size: 30,
              color: '12171D',
            }),
          ],
        }),
      );
      i += 1;
      continue;
    }

    const h3 = trimmed.match(/^###\s+(.+)$/);
    if (h3) {
      children.push(
        new Paragraph({
          heading: HeadingLevel.HEADING_2,
          spacing: { before: 220, after: 90 },
          children: [
            new TextRun({
              text: h3[1].trim(),
              bold: true,
              font: 'Georgia',
              size: 26,
              color: '12171D',
            }),
          ],
        }),
      );
      i += 1;
      continue;
    }

    const h4 = trimmed.match(/^####\s+(.+)$/);
    if (h4) {
      children.push(
        new Paragraph({
          heading: HeadingLevel.HEADING_3,
          spacing: { before: 180, after: 70 },
          children: [
            new TextRun({
              text: h4[1].trim(),
              bold: true,
              font: 'Georgia',
              size: 23,
              color: '164E63',
            }),
          ],
        }),
      );
      i += 1;
      continue;
    }

    const h56 = trimmed.match(/^#{5,6}\s+(.+)$/);
    if (h56) {
      children.push(
        new Paragraph({
          heading: HeadingLevel.HEADING_4,
          spacing: { before: 140, after: 60 },
          children: [
            new TextRun({
              text: h56[1].trim(),
              bold: true,
              italics: true,
              font: 'Georgia',
              size: 22,
            }),
          ],
        }),
      );
      i += 1;
      continue;
    }

    const bullet = trimmed.match(/^[-*+]\s+(.+)$/);
    if (bullet) {
      children.push(
        new Paragraph({
          bullet: { level: 0 },
          spacing: { after: 60 },
          children: parseInlineRuns(bullet[1]),
        }),
      );
      i += 1;
      continue;
    }

    const ordered = trimmed.match(/^(\d+)\.\s+(.+)$/);
    if (ordered) {
      children.push(
        new Paragraph({
          indent: { left: 360, hanging: 240 },
          spacing: { after: 60 },
          children: [
            new TextRun({ text: `${ordered[1]}. `, bold: true, font: 'Georgia', size: 22 }),
            ...parseInlineRuns(ordered[2]),
          ],
        }),
      );
      i += 1;
      continue;
    }

    children.push(
      new Paragraph({
        spacing: { after: 140, line: 276 },
        children: parseInlineRuns(trimmed),
      }),
    );
    i += 1;
  }

  if (includeReferences && bibliography.length > 0) {
    const refHeading = style === 'mla' ? 'Works Cited' : 'References';
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_1,
        spacing: { before: 320, after: 140 },
        children: [
          new TextRun({
            text: refHeading,
            bold: true,
            font: 'Georgia',
            size: 30,
            color: '12171D',
          }),
        ],
      }),
    );

    for (const item of bibliography) {
      children.push(
        new Paragraph({
          indent: { left: 420, hanging: 420 },
          spacing: { after: 100 },
          children: parseInlineRuns(item.formatted),
        }),
      );
    }
  }

  if (options.protocol) {
    const pr = options.protocol;
    const spec = pr.spec;
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_1,
        spacing: { before: 320, after: 140 },
        children: [
          new TextRun({
            text: 'Appendix: Research Protocol & Reproducibility',
            bold: true,
            font: 'Georgia',
            size: 30,
            color: '12171D',
          }),
        ],
      }),
      new Paragraph({
        spacing: { after: 80 },
        children: parseInlineRuns(
          `**Protocol:** ${pr.title} (v${pr.version}, \`${pr.id}\`) · **SHA-256:** \`${pr.sha256}\``,
        ),
      }),
      new Paragraph({
        spacing: { after: 80 },
        children: parseInlineRuns(
          `**Date Window:** ${spec.dateWindow.fromDate || 'unbounded'} to ${spec.dateWindow.toDate || 'present'} · **Databases:** ${spec.databases.join(', ') || 'none recorded'}`,
        ),
      }),
      new Paragraph({
        spacing: { after: 80 },
        children: parseInlineRuns(
          `**Search Strings:** ${spec.searchStrings.join(' | ') || 'none recorded'}`,
        ),
      }),
      new Paragraph({
        spacing: { after: 80 },
        children: parseInlineRuns(
          `**Inclusion Criteria:** ${spec.inclusionCriteria.join('; ') || 'none recorded'}`,
        ),
      }),
      new Paragraph({
        spacing: { after: 80 },
        children: parseInlineRuns(
          `**Exclusion Criteria:** ${spec.exclusionCriteria.join('; ') || 'none recorded'}`,
        ),
      }),
      new Paragraph({
        spacing: { after: 80 },
        children: parseInlineRuns(
          `**Prompt Fingerprints:** system=\`${spec.prompts.systemPromptSha256.slice(0, 16)}\` · research=\`${spec.prompts.researchPromptSha256.slice(0, 16)}\``,
        ),
      }),
      new Paragraph({
        spacing: { after: 120 },
        children: parseInlineRuns(`**Reproducibility Note:** ${spec.honestyNote}`),
      }),
    );
  }

  const doc = new Document({
    creator: 'Council Research Studio',
    title: docTitle,
    description: `Publication manuscript exported in ${style.toUpperCase()} citation style`,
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
