import type { EvidenceRecord } from '../../src/council/types';
import type { VaultExtractedTable } from '../../src/council/ragCore';
import { findLibraryDocumentByDoi, getLibraryDocumentDetail } from '../libraryDb';
import type {
  EvidenceChunkLoader,
  LoadedDocumentSource,
  RetrievedChunk,
  RetrievedEvidenceContext,
  RetrievedTable,
} from './types';

const STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'been',
  'being',
  'by',
  'for',
  'from',
  'had',
  'has',
  'have',
  'in',
  'into',
  'is',
  'it',
  'its',
  'of',
  'on',
  'or',
  'that',
  'the',
  'their',
  'there',
  'these',
  'this',
  'those',
  'to',
  'was',
  'were',
  'which',
  'while',
  'with',
  'would',
  'could',
  'should',
  'also',
  'than',
  'then',
  'when',
  'where',
  'both',
  'between',
  'among',
  'through',
  'during',
  'after',
  'before',
  'about',
  'over',
  'under',
]);

export function stemToken(token: string): string {
  if (token.length <= 4 || /^\d/.test(token)) return token;
  if (token.endsWith('ies') && token.length > 5) return `${token.slice(0, -3)}y`;
  if (token.endsWith('ing') && token.length > 6) return token.slice(0, -3);
  if (token.endsWith('ed') && token.length > 5) return token.slice(0, -2);
  if (token.endsWith('es') && token.length > 5) return token.slice(0, -2);
  if (token.endsWith('ly') && token.length > 5) return token.slice(0, -2);
  if (token.endsWith('s') && !token.endsWith('ss') && token.length > 4) return token.slice(0, -1);
  return token;
}

export function tokenizeForRetrieval(text: string): string[] {
  const cleaned = text
    .toLowerCase()
    .replace(/\[ev-\d+(?:\s*[,;]\s*ev-\d+)*\]/gi, ' ')
    .replace(/[^a-z0-9.%/-]+/g, ' ');
  const rawTokens = cleaned.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  for (const tok of rawTokens) {
    const trimmed = tok.replace(/^[.%/-]+|[.%/-]+$/g, '');
    if (!trimmed) continue;
    if (trimmed.length === 1 && !/\d/.test(trimmed)) continue;
    if (STOPWORDS.has(trimmed)) continue;
    out.push(stemToken(trimmed));
  }
  return out;
}

export function extractNumericStrings(text: string): string[] {
  const cleaned = text.replace(/\[ev-\d+(?:\s*[,;]\s*ev-\d+)*\]/gi, ' ');
  const matches = cleaned.match(/\b\d+(?:,\d{3})*(?:\.\d+)?%?/g) ?? [];
  return matches.map((m) => m.replace(/,/g, ''));
}

export function linearizeTable(table: VaultExtractedTable): string {
  const headerLine = table.headers.length > 0 ? `| ${table.headers.join(' | ')} |` : '';
  const rowLines: string[] = [];
  for (const row of table.rows) {
    if (table.headers.length > 0) {
      const pairs = row.map((cell, idx) => {
        const h = table.headers[idx] || `Col${idx + 1}`;
        return `${h}: ${cell}`;
      });
      rowLines.push(pairs.join('; '));
    } else {
      rowLines.push(row.join(' | '));
    }
  }
  return [
    `[Table: ${table.title || table.id} (Page ${table.pageNumber})]`,
    headerLine,
    ...rowLines,
  ]
    .filter(Boolean)
    .join('\n');
}

export function parseMarkdownTablesFromText(text: string, baseId = 'md-tbl'): VaultExtractedTable[] {
  const lines = text.split(/\r?\n/);
  const tables: VaultExtractedTable[] = [];
  let i = 0;
  let tableIdx = 0;
  let currentPage = 1;

  while (i < lines.length) {
    const pageMarker = lines[i].match(/(?:^|\s)(?:page|p\.)\s*(\d{1,4})\b/i);
    if (pageMarker && lines[i].trim().length < 48) {
      currentPage = Number(pageMarker[1]) || currentPage;
    }

    const line = lines[i].trim();
    const nextLine = i + 1 < lines.length ? lines[i + 1].trim() : '';
    if (
      line.includes('|') &&
      /^\|?[\s:-]+\|[\s:|-]+$/.test(nextLine)
    ) {
      const parseRow = (r: string) =>
        r
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());

      const headers = parseRow(line).filter((c) => c.length > 0);
      const rows: string[][] = [];
      let j = i + 2;
      while (j < lines.length && lines[j].trim().includes('|') && lines[j].trim().length > 0) {
        const parsed = parseRow(lines[j].trim());
        if (parsed.some((c) => c.length > 0)) {
          rows.push(parsed);
        }
        j += 1;
      }

      if (headers.length >= 2 && rows.length >= 1) {
        tableIdx += 1;
        const prevLine = i > 0 ? lines[i - 1].trim() : '';
        const title =
          prevLine && prevLine.length < 120 && !prevLine.includes('|')
            ? prevLine.replace(/^#+\s*/, '')
            : `Table ${tableIdx}`;
        tables.push({
          id: `${baseId}-${tableIdx}`,
          title,
          pageNumber: currentPage,
          headers,
          rows,
        });
      }
      i = j;
      continue;
    }
    i += 1;
  }

  return tables;
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

export function parseCsvTablesFromText(text: string, baseId = 'csv-tbl'): VaultExtractedTable[] {
  const lines = text.split(/\r?\n/);
  const tables: VaultExtractedTable[] = [];
  let i = 0;
  let tableIdx = 0;
  let currentPage = 1;

  while (i < lines.length) {
    const pageMarker = lines[i].match(/(?:^|\s)(?:page|p\.)\s*(\d{1,4})\b/i);
    if (pageMarker && lines[i].trim().length < 48) {
      currentPage = Number(pageMarker[1]) || currentPage;
    }

    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.includes('|') || !trimmed.includes(',')) {
      i += 1;
      continue;
    }

    const firstCols = parseCsvLine(trimmed);
    if (firstCols.length < 3 || firstCols.some((c) => c.length > 64)) {
      i += 1;
      continue;
    }

    const blockRows: string[][] = [firstCols];
    let j = i + 1;
    while (j < lines.length) {
      const nextTrimmed = lines[j].trim();
      if (!nextTrimmed || !nextTrimmed.includes(',') || nextTrimmed.includes('|')) break;
      const cols = parseCsvLine(nextTrimmed);
      if (cols.length !== firstCols.length) break;
      blockRows.push(cols);
      j += 1;
    }

    if (blockRows.length >= 3) {
      const hasNumericData = blockRows
        .slice(1)
        .some((r) => r.some((cell) => /\d/.test(cell)));
      if (hasNumericData) {
        tableIdx += 1;
        const prevLine = i > 0 ? lines[i - 1].trim() : '';
        const title =
          prevLine && prevLine.length < 120 && !prevLine.includes(',')
            ? prevLine.replace(/^#+\s*/, '')
            : `CSV Table ${tableIdx}`;
        tables.push({
          id: `${baseId}-${tableIdx}`,
          title,
          pageNumber: currentPage,
          headers: blockRows[0],
          rows: blockRows.slice(1),
        });
      }
      i = j;
      continue;
    }
    i += 1;
  }

  return tables;
}

export function chunkFullTextForRetrieval(
  fullText: string,
  docId: string,
  chunkSize = 1350,
  overlap = 180,
): LoadedDocumentSource['chunks'] {
  const trimmed = fullText.trim();
  if (!trimmed) return [];

  const chunks: LoadedDocumentSource['chunks'] = [];
  let cursor = 0;
  let idx = 0;
  let currentPage = 1;
  let currentHeading = 'Body';

  while (cursor < trimmed.length) {
    let end = Math.min(trimmed.length, cursor + chunkSize);
    if (end < trimmed.length) {
      const paraBreak = trimmed.lastIndexOf('\n\n', end);
      if (paraBreak > cursor + Math.floor(chunkSize * 0.55)) {
        end = paraBreak;
      } else {
        const sentenceBreak = trimmed.lastIndexOf('. ', end);
        if (sentenceBreak > cursor + Math.floor(chunkSize * 0.6)) {
          end = sentenceBreak + 1;
        }
      }
    }

    const slice = trimmed.slice(cursor, end).trim();
    if (slice) {
      const pageMatch = slice.match(/(?:^|\n)\s*(?:---+\s*)?(?:page|p\.)\s*(\d{1,4})\b/i);
      if (pageMatch) {
        currentPage = Number(pageMatch[1]) || currentPage;
      } else {
        currentPage = Math.max(currentPage, Math.floor(cursor / 2800) + 1);
      }
      const headingMatch = slice.match(/(?:^|\n)#{1,4}\s+([^\n]{3,90})/);
      if (headingMatch) {
        currentHeading = headingMatch[1].trim();
      }
      idx += 1;
      chunks.push({
        id: `${docId}-chunk-${idx}`,
        pageNumber: currentPage,
        sectionHeading: currentHeading,
        text: slice,
        charStart: cursor,
        charEnd: end,
        isTableChunk: slice.includes('|') && /\|\s*---/.test(slice),
      });
    }

    if (end >= trimmed.length) break;
    cursor = Math.max(cursor + 1, end - overlap);
  }

  return chunks;
}

export function createLibraryChunkLoader(): EvidenceChunkLoader {
  return (evidence: EvidenceRecord): LoadedDocumentSource | null => {
    try {
      let detail = evidence.vaultDocId ? getLibraryDocumentDetail(evidence.vaultDocId) : null;
      if (!detail && evidence.doi) {
        const byDoi = findLibraryDocumentByDoi(evidence.doi);
        if (byDoi) {
          detail = getLibraryDocumentDetail(byDoi.id);
        }
      }
      if (!detail) return null;

      return {
        docId: detail.id,
        title: detail.title,
        chunks: detail.chunks.map((c) => ({
          id: c.id,
          pageNumber: c.pageNumber,
          sectionHeading: c.sectionHeading,
          text: c.text,
          charStart: c.charStart,
          charEnd: c.charEnd,
          isTableChunk: c.isTableChunk,
        })),
        tables: detail.tables,
        fullText: detail.pages.map((p) => `[Page ${p.pageNumber}]\n${p.text}`).join('\n\n'),
      };
    } catch {
      return null;
    }
  };
}

function scorePassageAgainstClaim(
  claimTokens: string[],
  claimNumbers: string[],
  passageText: string,
  idfMap: Map<string, number>,
  avgDocLen: number,
): number {
  if (!passageText.trim()) return 0;
  const docTokens = tokenizeForRetrieval(passageText);
  if (docTokens.length === 0) return 0;

  const tf = new Map<string, number>();
  for (const tok of docTokens) {
    tf.set(tok, (tf.get(tok) ?? 0) + 1);
  }

  const k1 = 1.2;
  const b = 0.75;
  const dl = docTokens.length;
  const norm = 1 - b + b * (dl / Math.max(1, avgDocLen));

  let bm25 = 0;
  let matchedUnique = 0;
  const uniqueClaimTokens = Array.from(new Set(claimTokens));

  for (const tok of uniqueClaimTokens) {
    const freq = tf.get(tok) ?? 0;
    if (freq > 0) {
      matchedUnique += 1;
      const idf = idfMap.get(tok) ?? 1.0;
      bm25 += idf * ((freq * (k1 + 1)) / (freq + k1 * norm));
    }
  }

  const coverageRatio = uniqueClaimTokens.length > 0 ? matchedUnique / uniqueClaimTokens.length : 0;

  let numberBoost = 0;
  if (claimNumbers.length > 0) {
    const docNumbers = new Set(extractNumericStrings(passageText));
    for (const num of claimNumbers) {
      const bare = num.replace(/%$/, '');
      if (docNumbers.has(num) || docNumbers.has(bare) || docNumbers.has(`${bare}%`)) {
        numberBoost += 2.5;
      }
    }
  }

  return bm25 + coverageRatio * 3.0 + numberBoost;
}

export interface RetrieveEvidenceOptions {
  chunkLoader?: EvidenceChunkLoader;
  topKChunks?: number;
  maxTables?: number;
  maxContextChars?: number;
}

export async function retrieveEvidenceContextForClaim(
  claimText: string,
  evidence: EvidenceRecord,
  options?: RetrieveEvidenceOptions,
): Promise<RetrievedEvidenceContext> {
  const topKChunks = Math.max(1, options?.topKChunks ?? 5);
  const maxTables = Math.max(1, options?.maxTables ?? 4);
  const maxContextChars = Math.max(6000, options?.maxContextChars ?? 8000);
  const loader = options?.chunkLoader ?? createLibraryChunkLoader();

  const loaded = await loader(evidence);
  const rawFullText = [
    loaded?.fullText || '',
    evidence.fullTextExcerpt || '',
    evidence.rawSnippet || '',
  ]
    .filter((s) => s.trim().length > 0)
    .join('\n\n');

  let candidateChunks: LoadedDocumentSource['chunks'] = [];
  if (loaded && loaded.chunks.length > 0) {
    candidateChunks = [...loaded.chunks];
  } else if (rawFullText.trim().length > 0) {
    candidateChunks = chunkFullTextForRetrieval(rawFullText, evidence.id, 1350, 180);
  }

  if (evidence.fullTextExcerpt && loaded && loaded.chunks.length > 0) {
    const excerptLen = evidence.fullTextExcerpt.length;
    const loadedChars = loaded.chunks.reduce((sum, c) => sum + c.text.length, 0);
    if (excerptLen > loadedChars + 500) {
      candidateChunks.push(...chunkFullTextForRetrieval(evidence.fullTextExcerpt, `${evidence.id}-ext`, 1350, 180));
    }
  }

  const parsedTablesMap = new Map<string, VaultExtractedTable>();
  for (const tbl of loaded?.tables ?? []) {
    parsedTablesMap.set(tbl.id, tbl);
  }
  for (const tbl of parseMarkdownTablesFromText(rawFullText, `${evidence.id}-mdtbl`)) {
    parsedTablesMap.set(tbl.id, tbl);
  }
  for (const tbl of parseCsvTablesFromText(rawFullText, `${evidence.id}-csvtbl`)) {
    parsedTablesMap.set(tbl.id, tbl);
  }
  const allTables = Array.from(parsedTablesMap.values());

  const claimTokens = tokenizeForRetrieval(claimText);
  const claimNumbers = extractNumericStrings(claimText);

  const allDocsForIdf = [
    ...candidateChunks.map((c) => c.text),
    ...allTables.map((t) => linearizeTable(t)),
  ];
  const docCount = Math.max(1, allDocsForIdf.length);
  const dfMap = new Map<string, number>();
  let totalDocLen = 0;

  for (const text of allDocsForIdf) {
    const toks = tokenizeForRetrieval(text);
    totalDocLen += toks.length;
    const unique = new Set(toks);
    for (const tok of unique) {
      dfMap.set(tok, (dfMap.get(tok) ?? 0) + 1);
    }
  }

  const avgDocLen = totalDocLen / docCount;
  const idfMap = new Map<string, number>();
  for (const [tok, df] of dfMap.entries()) {
    idfMap.set(tok, Math.log((docCount - df + 0.5) / (df + 0.5) + 1));
  }

  const scoredChunks: RetrievedChunk[] = candidateChunks
    .map((chunk) => ({
      ...chunk,
      score: scorePassageAgainstClaim(claimTokens, claimNumbers, chunk.text, idfMap, avgDocLen),
    }))
    .sort((a, b) => b.score - a.score || a.charStart - b.charStart)
    .slice(0, topKChunks);

  const scoredTables: RetrievedTable[] = allTables
    .map((table) => {
      const linearizedText = linearizeTable(table);
      const score = scorePassageAgainstClaim(
        claimTokens,
        claimNumbers,
        linearizedText,
        idfMap,
        avgDocLen,
      );
      return {
        ...table,
        linearizedText,
        score,
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, maxTables);

  const sections: string[] = [];
  const header = `[${evidence.id}] "${evidence.title}" (${evidence.venue || evidence.url})`;
  sections.push(header);

  let usedChars = header.length;

  for (const chunk of scoredChunks) {
    const block = `[Chunk ${chunk.id} | Page ${chunk.pageNumber} | ${chunk.sectionHeading}]\n${chunk.text}`;
    if (usedChars + block.length + 2 > maxContextChars && sections.length > 1) {
      const remaining = maxContextChars - usedChars - 4;
      if (remaining > 200) {
        sections.push(block.slice(0, remaining));
        usedChars += remaining;
      }
      break;
    }
    sections.push(block);
    usedChars += block.length + 2;
  }

  for (const table of scoredTables) {
    const block = table.linearizedText;
    if (usedChars + block.length + 2 > maxContextChars && sections.length > 1) {
      const remaining = maxContextChars - usedChars - 4;
      if (remaining > 200) {
        sections.push(block.slice(0, remaining));
        usedChars += remaining;
      }
      break;
    }
    sections.push(block);
    usedChars += block.length + 2;
  }

  const facts = (evidence.extractedFacts ?? []).slice(0, 12);
  if (facts.length > 0 && usedChars < maxContextChars - 120) {
    const factsBlock = `Key Facts: ${facts.join(' | ')}`;
    const clipped = factsBlock.slice(0, maxContextChars - usedChars);
    sections.push(clipped);
    usedChars += clipped.length;
  }

  const formattedContext = sections.join('\n\n');

  return {
    evidenceId: evidence.id,
    title: evidence.title,
    chunks: scoredChunks,
    tables: scoredTables,
    extractedFacts: facts,
    formattedContext,
    totalChars: formattedContext.length,
  };
}
