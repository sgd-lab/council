import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { exportReportToDocxBuffer } from './docxExporter';
import {
  CSL_STYLES,
  formatInlineCitationsInMarkdown,
  formatReportMarkdownWithCsl,
} from '../src/council/cslFormatter';
import { stripManuscriptReferences } from '../src/council/referenceVisibility';
import {
  exportEvidenceToBibTeX,
  exportReportToLaTeX,
  exportReportToTypst,
} from '../src/council/scholarlyExport';
import type { CslStyleId, EvidenceRecord } from '../src/council/types';

const ALL_SEVEN_CSL_STYLES: readonly CslStyleId[] = [
  'apa',
  'ieee',
  'nature',
  'chicago',
  'mla',
  'vancouver',
  'harvard',
];

const VERIFICATION_EVIDENCE: EvidenceRecord[] = [
  {
    id: 'ev-1',
    provider: 'openalex',
    query: 'solid state batteries',
    title: 'Sulfide Solid Electrolytes for High-Rate Lithium Batteries',
    url: 'https://doi.org/10.1038/s41560-021-00801-0',
    retrievedBy: 'scout-1',
    retrievedAt: '2026-12-01T10:00:00Z',
    rawSnippet: 'Argyrodite sulfide electrolytes achieve 12.4 mS/cm at 25 C.',
    extractedFacts: ['Argyrodite conductivity reaches 12.4 mS/cm at 25 C'],
    doi: '10.1038/s41560-021-00801-0',
    authors: ['Jinghua Wu', 'Fudong Han'],
    venue: 'Nature Energy',
    publicationYear: 2021,
    citationCount: 612,
  },
  {
    id: 'ev-2',
    provider: 'pubmed',
    query: 'battery interface',
    title: 'Interfacial Stability in Garnet Oxide Separators',
    url: 'https://doi.org/10.1016/j.joule.2023.04.011',
    retrievedBy: 'scout-2',
    retrievedAt: '2026-12-01T10:02:00Z',
    rawSnippet: 'Critical current density reached 3.2 mA/cm2 after thermal annealing.',
    extractedFacts: ['Critical current density reached 3.2 mA/cm2'],
    doi: '10.1016/j.joule.2023.04.011',
    authors: ['Elena Alvarez', 'Marcus Chen', 'Priya Patel'],
    venue: 'Joule',
    publicationYear: 2023,
    pmid: '37102914',
  },
  {
    id: 'ev-3',
    provider: 'google_search',
    query: 'grid storage benchmark',
    title: 'Global Grid Storage Cost Benchmark Dataset',
    url: 'https://example.org/storage-benchmark-2025',
    retrievedBy: 'scout-3',
    retrievedAt: '2026-12-01T10:05:00Z',
    rawSnippet: 'Utility-scale LFP pack prices declined 18% year-over-year.',
    extractedFacts: ['LFP pack prices declined 18% YoY'],
    authors: ['International Energy Agency'],
    publicationYear: 2025,
  },
  {
    id: 'ev-4',
    provider: 'openalex',
    query: 'retracted battery claim',
    title: 'Retracted Room-Temperature Superionic Claim',
    url: 'https://doi.org/10.1000/retracted-2022',
    retrievedBy: 'scout-1',
    retrievedAt: '2026-12-01T10:06:00Z',
    rawSnippet: 'Retracted paper should never appear in exported bibliography.',
    extractedFacts: [],
    doi: '10.1000/retracted-2022',
    authors: ['Retracted Author'],
    venue: 'Retracted Journal',
    publicationYear: 2022,
    isRetracted: true,
  },
];

const VERIFICATION_MARKDOWN = [
  '# Solid-State Battery & Grid Storage Verification Manuscript',
  '',
  '## 01. Ionic Transport Findings',
  'Sulfide separators achieve 12.4 mS/cm room-temperature conductivity [ev-1], while garnet oxide interfaces sustain 3.2 mA/cm2 critical current density [ev-2]. Combined electrochemical benchmarks confirm scalable deployment [ev-1, ev-2].',
  '',
  '## 02. Economic Trajectory',
  'Utility-scale storage pack costs fell 18% year-over-year [ev-3].',
  '',
  '| Material | Metric | Value |',
  '| --- | --- | --- |',
  '| Sulfide | Conductivity | 12.4 mS/cm |',
  '| Garnet | Critical Current | 3.2 mA/cm2 |',
  '',
  '## Grounded Reference Ledger',
  '- [ev-1] Wu & Han (2021)',
].join('\n');

function extractAllZipEntries(zipBuf: Buffer): Map<string, string> {
  const entries = new Map<string, string>();
  let eocdOffset = -1;
  for (let i = zipBuf.length - 22; i >= Math.max(0, zipBuf.length - 65557); i -= 1) {
    if (
      zipBuf[i] === 0x50 &&
      zipBuf[i + 1] === 0x4b &&
      zipBuf[i + 2] === 0x05 &&
      zipBuf[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }
  assert.ok(eocdOffset >= 0, 'ZIP End of Central Directory record must exist');

  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
  let pos = cdOffset;

  for (let n = 0; n < totalEntries; n += 1) {
    assert.equal(zipBuf.readUInt32LE(pos), 0x02014b50, 'Central directory signature must match');
    const compressionMethod = zipBuf.readUInt16LE(pos + 10);
    const compressedSize = zipBuf.readUInt32LE(pos + 20);
    const nameLen = zipBuf.readUInt16LE(pos + 28);
    const extraLen = zipBuf.readUInt16LE(pos + 30);
    const commentLen = zipBuf.readUInt16LE(pos + 32);
    const localHeaderOffset = zipBuf.readUInt32LE(pos + 42);
    const fileName = zipBuf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');

    assert.equal(
      zipBuf.readUInt32LE(localHeaderOffset),
      0x04034b50,
      `Local file header signature must match for ${fileName}`,
    );
    const localNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const compressedSlice = zipBuf.subarray(dataStart, dataStart + compressedSize);

    if (compressionMethod === 0) {
      entries.set(fileName, compressedSlice.toString('utf8'));
    } else if (compressionMethod === 8) {
      entries.set(fileName, zlib.inflateRawSync(compressedSlice).toString('utf8'));
    }

    pos += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

function assertWellFormedXml(xml: string, expectedRootTag: string): void {
  const trimmed = xml.trim();
  assert.ok(trimmed.startsWith('<?xml') || trimmed.startsWith(`<${expectedRootTag}`));
  const withoutProlog = trimmed
    .replace(/<\?xml[\s\S]*?\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();

  const tagRegex = /<\/?([A-Za-z_][\w:.-]*)(?:\s[^<>]*?)?(\/?)>/g;
  const stack: string[] = [];
  let rootSeen = false;
  let match: RegExpExecArray | null;

  while ((match = tagRegex.exec(withoutProlog)) !== null) {
    const full = match[0];
    const tagName = match[1];
    const selfClosing = match[2] === '/';
    const isClosing = full.startsWith('</');

    if (isClosing) {
      const popped = stack.pop();
      assert.equal(popped, tagName, `Mismatched XML closing tag </${tagName}> (expected </${popped}>)`);
    } else if (!selfClosing) {
      if (stack.length === 0) {
        assert.equal(tagName, expectedRootTag, `Expected XML root <${expectedRootTag}>, got <${tagName}>`);
        rootSeen = true;
      }
      stack.push(tagName);
    } else if (stack.length === 0) {
      assert.equal(tagName, expectedRootTag);
      rootSeen = true;
    }
  }

  assert.ok(rootSeen, `Root element <${expectedRootTag}> must be present`);
  assert.equal(stack.length, 0, `Unclosed XML tags remaining: ${stack.join(', ')}`);
}

function assertBalancedBraces(source: string, label: string): void {
  let depth = 0;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      assert.ok(depth >= 0, `${label} has unexpected closing brace at index ${i}`);
    }
  }
  assert.equal(depth, 0, `${label} has ${depth} unclosed opening brace(s)`);
}

function extractBibEntryKeys(bibtex: string): { keys: string[]; typesByKey: Record<string, string> } {
  const keys: string[] = [];
  const typesByKey: Record<string, string> = {};
  const regex = /@(article|inproceedings|book|techreport|misc)\{([^,\s]+),/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(bibtex)) !== null) {
    const entryType = match[1].toLowerCase();
    const key = match[2].trim();
    keys.push(key);
    typesByKey[key] = entryType;
  }
  return { keys, typesByKey };
}

function extractLatexCiteKeys(tex: string): string[] {
  const keys: string[] = [];
  const regex = /\\cite\{([^}]+)\}/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(tex)) !== null) {
    const parts = match[1]
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    keys.push(...parts);
  }
  return keys;
}

describe('End-to-End Publication Export Verification (.docx, .tex, .bib across 7 CSL styles)', () => {
  it('registers all 7 expected CSL styles', () => {
    assert.deepEqual(
      CSL_STYLES.map((s) => s.id),
      ALL_SEVEN_CSL_STYLES,
    );
  });

  for (const style of ALL_SEVEN_CSL_STYLES) {
    it(`produces valid OOXML .docx ZIP with well-formed XML, prose, citations, and references for ${style.toUpperCase()}`, async () => {
      const buffer = await exportReportToDocxBuffer(
        {
          title: 'Solid-State Battery & Grid Storage Verification Manuscript',
          evidence: VERIFICATION_EVIDENCE,
          report: {
            title: 'Solid-State Battery & Grid Storage Verification Manuscript',
            revision: 3,
            updatedAt: '2026-12-13T10:00:00Z',
            wordCount: 120,
            markdown: VERIFICATION_MARKDOWN,
          },
        },
        style,
      );

      assert.ok(Buffer.isBuffer(buffer));
      assert.equal(buffer[0], 0x50);
      assert.equal(buffer[1], 0x4b);
      assert.equal(buffer[2], 0x03);
      assert.equal(buffer[3], 0x04);

      const entries = extractAllZipEntries(buffer);
      const contentTypes = entries.get('[Content_Types].xml');
      const documentXml = entries.get('word/document.xml');

      assert.ok(contentTypes, `[Content_Types].xml missing for ${style}`);
      assert.ok(documentXml, `word/document.xml missing for ${style}`);

      assertWellFormedXml(contentTypes, 'Types');
      assertWellFormedXml(documentXml, 'w:document');

      assert.ok(
        contentTypes.includes('wordprocessingml.document.main+xml'),
        '[Content_Types].xml must declare WordprocessingML main document content type',
      );
      assert.ok(documentXml.includes('Solid-State Battery'));
      assert.ok(documentXml.includes('12.4 mS/cm'));
      assert.ok(documentXml.includes('3.2 mA/cm2'));
      assert.ok(documentXml.includes('Sulfide Solid Electrolytes for High-Rate Lithium Batteries'));
      assert.ok(documentXml.includes('Interfacial Stability in Garnet Oxide Separators'));
      assert.ok(documentXml.includes('Global Grid Storage Cost Benchmark Dataset'));
      assert.ok(
        !documentXml.includes('Retracted Room-Temperature Superionic Claim'),
        'Retracted sources must be excluded from DOCX bibliography',
      );

      const expectedHeading = style === 'mla' ? 'Works Cited' : 'References';
      assert.ok(documentXml.includes(expectedHeading));

      if (style === 'apa') {
        assert.ok(documentXml.includes('(Wu &amp; Han, 2021)'));
      } else if (style === 'ieee') {
        assert.ok(documentXml.includes('[1]'));
        assert.ok(documentXml.includes('[1, 2]'));
      } else if (style === 'vancouver') {
        assert.ok(documentXml.includes('(1)'));
        assert.ok(documentXml.includes('(1, 2)'));
      } else if (style === 'chicago') {
        assert.ok(documentXml.includes('(Wu and Han 2021)'));
      } else if (style === 'harvard') {
        assert.ok(documentXml.includes('(Wu and Han, 2021)'));
      } else if (style === 'mla') {
        assert.ok(documentXml.includes('(Wu and Han)'));
      } else if (style === 'nature') {
        assert.ok(documentXml.includes('w:vertAlign w:val="superscript"'));
      }
    });
  }

  it('produces balanced-brace LaTeX (.tex) and BibTeX (.bib) with 0 orphan citations and 0 undefined keys across all 7 CSL styles', () => {
    const { bibtex, keyByEvidenceId } = exportEvidenceToBibTeX(
      VERIFICATION_EVIDENCE,
      'Solid-State Battery & Grid Storage Verification Manuscript',
    );
    assertBalancedBraces(bibtex, 'BibTeX (.bib)');

    const { keys: bibKeys, typesByKey } = extractBibEntryKeys(bibtex);
    const bibKeySet = new Set(bibKeys);

    assert.equal(bibKeys.length, 3);
    assert.equal(bibKeySet.size, 3);
    assert.equal(keyByEvidenceId['ev-4'], undefined);
    assert.equal(typesByKey[keyByEvidenceId['ev-1']], 'article');
    assert.equal(typesByKey[keyByEvidenceId['ev-2']], 'article');
    assert.equal(typesByKey[keyByEvidenceId['ev-3']], 'misc');

    for (const style of ALL_SEVEN_CSL_STYLES) {
      const cslFormatted = formatReportMarkdownWithCsl(
        VERIFICATION_MARKDOWN,
        VERIFICATION_EVIDENCE,
        style,
      );
      assert.equal(cslFormatted.bibliography.length, 3);
      assert.ok(
        cslFormatted.markdown.includes(style === 'mla' ? '## Works Cited' : '## References'),
      );
      assert.ok(!cslFormatted.markdown.includes('Retracted Room-Temperature Superionic Claim'));

      const tex = exportReportToLaTeX({
        title: `Verification (${style.toUpperCase()})`,
        evidence: VERIFICATION_EVIDENCE,
        report: {
          title: `Verification (${style.toUpperCase()})`,
          revision: 1,
          updatedAt: '2026-12-13T10:00:00Z',
          wordCount: 120,
          markdown: VERIFICATION_MARKDOWN,
        },
      });

      assertBalancedBraces(tex, `LaTeX (${style})`);
      assert.ok(tex.includes('\\begin{document}'));
      assert.ok(tex.includes('\\end{document}'));
      assert.ok(tex.includes('\\bibliography{references}'));

      const citedKeys = extractLatexCiteKeys(tex);
      assert.ok(citedKeys.length >= 4, `Expected cited keys in LaTeX output for ${style}`);

      const undefinedKeys = citedKeys.filter((k) => !bibKeySet.has(k));
      assert.deepEqual(undefinedKeys, [], `Found undefined \\cite keys in ${style}`);

      const citedSet = new Set(citedKeys);
      const orphanBibKeys = bibKeys.filter((k) => !citedSet.has(k));
      assert.deepEqual(orphanBibKeys, [], `Found orphan BibTeX keys in ${style}`);
    }
  });

  it('omits trailing references and bibliography across .docx, .md, .tex, and .typ when includeReferences is false while preserving prose, tables, and visuals', async () => {
    const markdownWithReferencesAndVisual = [
      '# Battery Benchmark Report',
      '',
      '## 01. Findings',
      'Sulfide separators reach 12.4 mS/cm [ev-1] and garnet interfaces sustain 3.2 mA/cm2 [ev-2].',
      '',
      '| Material | Value |',
      '| --- | --- |',
      '| Sulfide | 12.4 mS/cm |',
      '| Garnet | 3.2 mA/cm2 |',
      '',
      '```council-visual',
      '{"kind":"echarts","title":"Electrolyte Conductivity","tabularData":{"columns":["Material","mS/cm"],"rows":[["Sulfide",12.4],["Garnet",1.1]]}}',
      '```',
      '',
      '---',
      '',
      '## References',
      '',
      '1. Wu, J., & Han, F. (2021). Sulfide Solid Electrolytes for High-Rate Lithium Batteries.',
      '2. Alvarez, E., Chen, M., & Patel, P. (2023). Interfacial Stability in Garnet Oxide Separators.',
    ].join('\n');

    const session = {
      title: 'Battery Benchmark Report',
      evidence: VERIFICATION_EVIDENCE,
      report: {
        title: 'Battery Benchmark Report',
        revision: 4,
        updatedAt: '2026-12-14T10:00:00Z',
        wordCount: 150,
        markdown: markdownWithReferencesAndVisual,
      },
    };

    const docxNoRefs = await exportReportToDocxBuffer(session, 'apa', { includeReferences: false });
    const noRefsXml = extractAllZipEntries(docxNoRefs).get('word/document.xml') ?? '';
    assertWellFormedXml(noRefsXml, 'w:document');
    assert.ok(noRefsXml.includes('12.4 mS/cm'));
    assert.ok(noRefsXml.includes('3.2 mA/cm2'));
    assert.ok(noRefsXml.includes('Electrolyte Conductivity'));
    assert.ok(!noRefsXml.includes('Sulfide Solid Electrolytes for High-Rate Lithium Batteries'));
    assert.ok(!noRefsXml.includes('>References<'));

    const docxWithRefs = await exportReportToDocxBuffer(session, 'apa', { includeReferences: true });
    const withRefsXml = extractAllZipEntries(docxWithRefs).get('word/document.xml') ?? '';
    assertWellFormedXml(withRefsXml, 'w:document');
    assert.ok(withRefsXml.includes('Sulfide Solid Electrolytes for High-Rate Lithium Batteries'));
    assert.ok(withRefsXml.includes('References'));

    const bodyOnly = stripManuscriptReferences(markdownWithReferencesAndVisual);
    const mdNoRefs = `${formatInlineCitationsInMarkdown(bodyOnly, VERIFICATION_EVIDENCE, 'apa').markdown}\n`;
    assert.ok(mdNoRefs.includes('12.4 mS/cm'));
    assert.ok(mdNoRefs.includes('| Sulfide | 12.4 mS/cm |'));
    assert.ok(mdNoRefs.includes('```council-visual'));
    assert.ok(!mdNoRefs.includes('## References'));

    const mdWithRefs = formatReportMarkdownWithCsl(bodyOnly, VERIFICATION_EVIDENCE, 'apa').markdown;
    assert.ok(mdWithRefs.includes('## References'));
    assert.ok(mdWithRefs.includes('Sulfide Solid Electrolytes for High-Rate Lithium Batteries'));

    const texNoRefs = exportReportToLaTeX(session, 'ieee', { includeReferences: false });
    assertBalancedBraces(texNoRefs, 'LaTeX without refs');
    assert.ok(texNoRefs.includes('12.4 mS/cm'));
    assert.ok(texNoRefs.includes('\\begin{figure}[htbp]'));
    assert.ok(!texNoRefs.includes('\\begin{thebibliography}'));

    const typNoRefs = exportReportToTypst(session, 'ieee', { includeReferences: false });
    assert.ok(typNoRefs.includes('12.4 mS/cm'));
    assert.ok(typNoRefs.includes('#figure('));
    assert.ok(!typNoRefs.includes('#heading(numbering: none)[References]'));
  });
});
