import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { exportReportToDocxBuffer } from './docxExporter';
import type { EvidenceRecord } from '../src/council/types';

function extractZipEntryText(zipBuf: Buffer, targetName: string): string | null {
  // Scan ZIP local file headers (PK\x03\x04)
  let offset = 0;
  while (offset + 30 < zipBuf.length) {
    if (
      zipBuf[offset] !== 0x50 ||
      zipBuf[offset + 1] !== 0x4b ||
      zipBuf[offset + 2] !== 0x03 ||
      zipBuf[offset + 3] !== 0x04
    ) {
      break;
    }
    const compressionMethod = zipBuf.readUInt16LE(offset + 8);
    const compressedSize = zipBuf.readUInt32LE(offset + 18);
    const nameLen = zipBuf.readUInt16LE(offset + 26);
    const extraLen = zipBuf.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const fileName = zipBuf.subarray(nameStart, nameStart + nameLen).toString('utf8');
    const dataStart = nameStart + nameLen + extraLen;

    // Handle data descriptor (bit 3 of general purpose bit flag) if compressedSize === 0
    let dataEnd = dataStart + compressedSize;
    if (compressedSize === 0) {
      const nextSig = zipBuf.indexOf(Buffer.from([0x50, 0x4b]), dataStart);
      dataEnd = nextSig === -1 ? zipBuf.length : nextSig;
    }

    if (fileName === targetName) {
      const rawData = zipBuf.subarray(dataStart, dataEnd);
      if (compressionMethod === 0) return rawData.toString('utf8');
      if (compressionMethod === 8) return zlib.inflateRawSync(rawData).toString('utf8');
    }

    if (compressedSize === 0) break;
    offset = dataEnd;
  }
  return null;
}

const SAMPLE_EVIDENCE: EvidenceRecord[] = [
  {
    id: 'ev-1',
    provider: 'openalex',
    query: 'battery',
    title: 'Solid-State Electrolyte Scaling Benchmarks',
    url: 'https://doi.org/10.1002/adma.202000751',
    retrievedBy: 'scout-1',
    retrievedAt: '2026-12-01T10:00:00Z',
    rawSnippet: 'Conductivity reached 12 mS/cm at 25C.',
    extractedFacts: ['12 mS/cm'],
    doi: '10.1002/adma.202000751',
    authors: ['Jinghua Wu', 'Fudong Han'],
    venue: 'Advanced Materials',
    publicationYear: 2020,
  },
];

describe('docxExporter (native Word .docx generation)', () => {
  it('generates a valid PK-ZIP DOCX buffer containing headings, tables, CSL citations, and references', async () => {
    const buffer = await exportReportToDocxBuffer(
      {
        title: 'Solid-State Battery Synthesis',
        evidence: SAMPLE_EVIDENCE,
        report: {
          title: 'Solid-State Battery Synthesis',
          revision: 2,
          updatedAt: '2026-12-06T12:00:00Z',
          wordCount: 80,
          markdown: [
            '# Solid-State Battery Synthesis',
            '',
            '> [!IMPORTANT]',
            '> Sulfide separators reach 12 mS/cm [ev-1].',
            '',
            '## 01. Empirical Findings',
            'Measurements confirm **high** conductivity (`12 mS/cm`) [ev-1].',
            '',
            '| Metric | Observed |',
            '| --- | --- |',
            '| Conductivity | 12 mS/cm |',
            '',
            '```council-visual',
            '{"kind":"echarts","title":"Conductivity Chart","tabularData":{"columns":["Cell","mS/cm"],"rows":[["Sulfide",12]]}}',
            '```',
          ].join('\n'),
        },
      },
      'apa',
    );

    assert.ok(Buffer.isBuffer(buffer));
    assert.ok(buffer.length > 1500);
    // Verify valid PK ZIP magic header (PK\x03\x04)
    assert.equal(buffer[0], 0x50);
    assert.equal(buffer[1], 0x4b);
    assert.equal(buffer[2], 0x03);
    assert.equal(buffer[3], 0x04);

    // Verify OOXML document.xml content
    const xml = extractZipEntryText(buffer, 'word/document.xml');
    assert.ok(xml, 'word/document.xml should be present inside the DOCX archive');
    assert.ok(xml.includes('Solid-State Battery Synthesis'));
    assert.ok(xml.includes('(Wu &amp; Han, 2020)'));
    assert.ok(xml.includes('Empirical Findings'));
    assert.ok(xml.includes('12 mS/cm'));
    assert.ok(xml.includes('Figure 1: Conductivity Chart'));
    assert.ok(xml.includes('References'));
  });
});
