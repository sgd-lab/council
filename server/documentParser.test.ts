import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import * as XLSX from 'xlsx';
import {
  extractPdfTextForResearch,
  parseDocumentBuffer,
} from './documentParser';

/**
 * Builds a minimal, standards-compliant multi-page PDF binary with real Type1 Helvetica
 * text streams placed at known PDF coordinates so pdfjs-dist extracts both text AND bboxes.
 */
function buildSyntheticMultiPagePdf(pages: Array<Array<{ x: number; y: number; size: number; text: string }>>): Buffer {
  const objects: string[] = [];
  const addObj = (body: string): number => {
    objects.push(body);
    return objects.length;
  };

  const catalogId = addObj(''); // placeholder 1
  const pagesId = addObj(''); // placeholder 2
  const fontId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');

  const pageIds: number[] = [];
  for (const lines of pages) {
    const streamParts = ['BT'];
    for (const line of lines) {
      const escaped = line.text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
      streamParts.push(`/F1 ${line.size} Tf 1 0 0 1 ${line.x} ${line.y} Tm (${escaped}) Tj`);
    }
    streamParts.push('ET');
    const stream = streamParts.join('\n');
    const contentId = addObj(`<< /Length ${Buffer.byteLength(stream, 'ascii')} >>\nstream\n${stream}\nendstream`);
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    pageIds.push(pageId);
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(Buffer.byteLength(pdf, 'ascii'));
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }

  const xrefPos = Buffer.byteLength(pdf, 'ascii');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'ascii');
}

/**
 * Builds a minimal valid OOXML .docx (ZIP) archive using Node's built-in zlib (store/deflate)
 * so mammoth can parse it locally with zero external fixtures.
 */
function buildMinimalDocxBuffer(heading: string, paragraph: string): Buffer {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };

  const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const files: Array<{ name: string; data: Buffer }> = [
    {
      name: '[Content_Types].xml',
      data: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8"?>` +
          `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
          `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
          `<Default Extension="xml" ContentType="application/xml"/>` +
          `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
          `</Types>`,
        'utf8',
      ),
    },
    {
      name: '_rels/.rels',
      data: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8"?>` +
          `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
          `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
          `</Relationships>`,
        'utf8',
      ),
    },
    {
      name: 'word/document.xml',
      data: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` +
          `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${xmlEsc(heading)}</w:t></w:r></w:p>` +
          `<w:p><w:r><w:t>${xmlEsc(paragraph)}</w:t></w:r></w:p>` +
          `</w:body></w:document>`,
        'utf8',
      ),
    },
  ];

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const compressed = zlib.deflateRawSync(f.data);
    const crc = crc32(f.data);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(f.data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(f.data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

test('parseDocumentBuffer parses real multi-page PDF locally with normalized 0..1 bboxes and zero API keys', async () => {
  const prevGemini = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    const pdfBuf = buildSyntheticMultiPagePdf([
      [
        { x: 72, y: 720, size: 16, text: 'Solid-State Battery Commercialization 2026' },
        { x: 72, y: 690, size: 11, text: 'DOI: 10.1038/s41560-026-09999-z' },
        { x: 72, y: 520, size: 11, text: 'Pilot manufacturing reached 420 Wh/kg energy density at 800 cycles.' },
      ],
      [
        { x: 72, y: 710, size: 14, text: 'Section 2: Cost Analysis' },
        { x: 72, y: 670, size: 11, text: 'Cell pack cost fell to $94 USD per kWh under sulfide roll-to-roll assembly.' },
      ],
    ]);

    const parsed = await parseDocumentBuffer(pdfBuf, {
      docId: 'doc-pdf-test',
      filename: 'battery_2026.pdf',
      mimeType: 'application/pdf',
    });

    assert.equal(parsed.kind, 'pdf');
    assert.equal(parsed.ocrEngine, 'pdfjs-local');
    assert.equal(parsed.pages.length, 2);
    assert.equal(parsed.scannedPageNumbers.length, 0);
    assert.equal(parsed.doi, '10.1038/s41560-026-09999-z');
    assert.match(parsed.pages[0].text, /420 Wh\/kg/);
    assert.match(parsed.pages[1].text, /\$94 USD/);

    // Verify normalized 0..1 top-left bboxes on lines and chunks
    const p1Spans = parsed.pages[0].lineSpans ?? [];
    assert.equal(p1Spans.length >= 3, true);
    const titleSpan = p1Spans.find((s) => s.text.includes('Commercialization'));
    const bodySpan = p1Spans.find((s) => s.text.includes('420 Wh/kg'));
    assert.ok(titleSpan);
    assert.ok(bodySpan);
    // Title at PDF y=720 must be near top (small top-left y), body at y=520 must be lower (larger top-left y)
    assert.equal(titleSpan.bbox.y < bodySpan.bbox.y, true);
    for (const box of [titleSpan.bbox, bodySpan.bbox]) {
      assert.equal(box.x >= 0 && box.x <= 1, true);
      assert.equal(box.y >= 0 && box.y <= 1, true);
      assert.equal(box.w > 0 && box.w <= 1, true);
      assert.equal(box.h > 0 && box.h <= 1, true);
      assert.equal(box.page, 1);
    }

    assert.equal(parsed.chunks.length >= 2, true);
    for (const chunk of parsed.chunks) {
      assert.ok(chunk.bboxes && chunk.bboxes.length > 0, 'Every PDF chunk must carry normalized bboxes');
      assert.ok(chunk.bbox);
    }

    // Verify researchMesh PDF full-text helper too
    const researchExtract = await extractPdfTextForResearch(pdfBuf, 'battery_2026.pdf', 2000);
    assert.equal(researchExtract.pageCount, 2);
    assert.match(researchExtract.text, /420 Wh\/kg/);
    assert.match(researchExtract.text, /roll-to-roll/);
  } finally {
    if (prevGemini !== undefined) process.env.GEMINI_API_KEY = prevGemini;
  }
});

test('parseDocumentBuffer parses DOCX locally via mammoth without API keys', async () => {
  const docxBuf = buildMinimalDocxBuffer(
    'Grid Interconnection Queue Study',
    'Average interconnection wait times reached 52 months across PJM and ERCOT in 2026.',
  );

  const parsed = await parseDocumentBuffer(docxBuf, {
    docId: 'doc-docx-test',
    filename: 'queue_study.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });

  assert.equal(parsed.kind, 'docx');
  assert.equal(parsed.ocrEngine, 'mammoth-local');
  assert.match(parsed.pages[0].text, /52 months across PJM and ERCOT/);
  assert.equal(parsed.chunks.length >= 1, true);
});

test('parseDocumentBuffer parses multi-sheet XLSX locally via SheetJS without API keys', async () => {
  const wb = XLSX.utils.book_new();
  const s1 = XLSX.utils.aoa_to_sheet([
    ['Region', 'Demand_GW', 'Year'],
    ['ERCOT', 98.4, 2026],
    ['PJM', 162.1, 2026],
  ]);
  const s2 = XLSX.utils.aoa_to_sheet([
    ['Technology', 'Cost_USD_kWh'],
    ['LFP', 88],
    ['SolidState', 142],
  ]);
  XLSX.utils.book_append_sheet(wb, s1, 'LoadForecast');
  XLSX.utils.book_append_sheet(wb, s2, 'StorageCosts');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;

  const parsed = await parseDocumentBuffer(buf, {
    docId: 'doc-xlsx-test',
    filename: 'grid_forecast.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });

  assert.equal(parsed.kind, 'xlsx');
  assert.equal(parsed.ocrEngine, 'sheetjs-local');
  assert.equal(parsed.pages.length, 2);
  assert.equal(parsed.tables.length, 2);
  assert.equal(parsed.tables[0].title, 'LoadForecast');
  assert.deepEqual(parsed.tables[0].headers, ['Region', 'Demand_GW', 'Year']);
  assert.equal(parsed.tables[1].title, 'StorageCosts');
  assert.match(parsed.pages[0].text, /ERCOT/);
  assert.match(parsed.pages[1].text, /SolidState/);
});

test('parseDocumentBuffer parses CSV locally and extracts structured tables', async () => {
  const csv = 'Model,Accuracy,Latency_ms\nCouncil-R1,94.2,310\nBaseline,81.5,190\n';
  const parsed = await parseDocumentBuffer(Buffer.from(csv, 'utf8'), {
    docId: 'doc-csv-test',
    filename: 'benchmarks.csv',
    mimeType: 'text/csv',
  });

  assert.equal(parsed.kind, 'csv');
  assert.equal(parsed.tables.length >= 1, true);
  assert.equal(parsed.tables[0].headers[0], 'Model');
  assert.equal(parsed.chunks.length >= 1, true);
});
