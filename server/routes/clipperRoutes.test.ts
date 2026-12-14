import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {
  closeLibraryDb,
  getLibraryDocumentDetail,
  listDocumentAnnotations,
  listLibraryDocuments,
  setLibraryDbPathForTests,
} from '../libraryDb';
import { createClipperRouter, hasPdfMagicBytes, type ClipperRouterDeps } from './clipperRoutes';

async function withClipperServer(
  deps: ClipperRouterDeps,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = express();
  app.use(createClipperRouter(deps));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

function createTempLibraryDir(): { dir: string; dbPath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-clipper-test-'));
  return { dir, dbPath: path.join(dir, 'library.db') };
}

test('hasPdfMagicBytes validates %PDF- header', () => {
  assert.equal(hasPdfMagicBytes(Buffer.from('%PDF-1.7\n...')), true);
  assert.equal(hasPdfMagicBytes(Buffer.from('<html>login wall</html>')), false);
  assert.equal(hasPdfMagicBytes(Buffer.from('%PDF')), false);
});

test('GET /api/clipper/health reports service availability and version', async () => {
  await withClipperServer({ version: '0.3.0-test' }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/clipper/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      ok: boolean;
      service: string;
      version: string;
      timestamp: string;
    };
    assert.equal(body.ok, true);
    assert.equal(body.service, 'council-web-clipper');
    assert.equal(body.version, '0.3.0-test');
    assert.ok(typeof body.timestamp === 'string' && body.timestamp.length > 0);
  });
});

test('POST /api/clipper/ingest enforces X-Council-Token, PDF magic bytes, and max PDF size', async () => {
  const { dir, dbPath } = createTempLibraryDir();
  setLibraryDbPathForTests(dbPath);
  try {
    await withClipperServer(
      {
        apiToken: 'clipper-secret-123',
        maxPdfBytes: 64,
        parseDocument: async (_buffer, options) => ({
          title: 'Mock Parsed PDF',
          authors: ['Ada Lovelace'],
          year: 2025,
          kind: 'pdf',
          mimeType: 'application/pdf',
          executiveSummary: 'Mock PDF summary.',
          keyPoints: [],
          entities: [],
          tags: ['pdf'],
          metrics: [],
          tables: [],
          pages: [
            {
              pageNumber: 1,
              text: 'Mock PDF content from authenticated browser capture.',
              wordCount: 7,
              charCount: 52,
            },
          ],
          chunks: [
            {
              id: `${options.docId}#c01`,
              docId: options.docId,
              docTitle: 'Mock Parsed PDF',
              pageNumber: 1,
              sectionHeading: 'Introduction',
              chunkIndex: 0,
              text: 'Mock PDF content from authenticated browser capture.',
              tokenEstimate: 10,
              charStart: 0,
              charEnd: 52,
            },
          ],
          ocrEngine: 'pdfjs-local',
          scannedPageNumbers: [],
        }),
      },
      async (baseUrl) => {
        const unauthRes = await fetch(`${baseUrl}/api/clipper/ingest`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode: 'article',
            url: 'https://example.org/paper',
            title: 'Unauthorized Paper',
          }),
        });
        assert.equal(unauthRes.status, 401);

        const badMagicRes = await fetch(`${baseUrl}/api/clipper/ingest`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Council-Token': 'clipper-secret-123',
          },
          body: JSON.stringify({
            mode: 'pdf',
            url: 'https://paywall.example.edu/paper.pdf',
            title: 'Spoofed PDF',
            pdfBlob: {
              filename: 'spoof.pdf',
              mimeType: 'application/pdf',
              base64: Buffer.from('<html>Paywall login page</html>').toString('base64'),
            },
          }),
        });
        assert.equal(badMagicRes.status, 400);
        const badMagicBody = (await badMagicRes.json()) as { error: string };
        assert.match(badMagicBody.error, /%PDF-/);

        const oversizedPdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(100, 0x41)]);
        const tooBigRes = await fetch(`${baseUrl}/api/clipper/ingest`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Council-Token': 'clipper-secret-123',
          },
          body: JSON.stringify({
            mode: 'pdf',
            url: 'https://paywall.example.edu/big.pdf',
            title: 'Oversized PDF',
            pdfBlob: {
              filename: 'big.pdf',
              mimeType: 'application/pdf',
              base64: oversizedPdf.toString('base64'),
            },
          }),
        });
        assert.equal(tooBigRes.status, 413);

        const validPdf = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF');
        const okPdfRes = await fetch(`${baseUrl}/api/clipper/ingest`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Council-Token': 'clipper-secret-123',
          },
          body: JSON.stringify({
            mode: 'pdf',
            url: 'https://paywall.example.edu/valid.pdf',
            title: 'Institutional Paywalled Study',
            authors: ['Ada Lovelace'],
            doi: '10.1234/paywall.2025.01',
            pdfBlob: {
              filename: 'study.pdf',
              mimeType: 'application/pdf',
              base64: validPdf.toString('base64'),
            },
          }),
        });
        assert.equal(okPdfRes.status, 201);
        const okPdfBody = (await okPdfRes.json()) as {
          docId: string;
          title: string;
          deduplicated: boolean;
          annotationId: string | null;
        };
        assert.equal(okPdfBody.deduplicated, false);
        assert.equal(okPdfBody.title, 'Institutional Paywalled Study');
        assert.equal(okPdfBody.annotationId, null);

        const stored = getLibraryDocumentDetail(okPdfBody.docId);
        assert.ok(stored);
        assert.equal(stored.kind, 'pdf');
        assert.equal(stored.doi, '10.1234/paywall.2025.01');
      },
    );
  } finally {
    closeLibraryDb();
    setLibraryDbPathForTests(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('POST /api/clipper/ingest persists article + highlight annotation into SQLite and deduplicates cleanly', async () => {
  const { dir, dbPath } = createTempLibraryDir();
  setLibraryDbPathForTests(dbPath);
  try {
    await withClipperServer({ apiToken: '' }, async (baseUrl) => {
      const articlePayload = {
        mode: 'article' as const,
        url: 'https://arxiv.org/abs/2504.01234',
        title: 'Verifiable Retrieval-Augmented Synthesis',
        authors: ['Marie Curie', 'Rosalind Franklin'],
        year: 2025,
        venue: 'arXiv Preprint',
        doi: '10.48550/arXiv.2504.01234',
        arxivId: '2504.01234',
        tags: ['rag', 'verification'],
        articleMarkdown:
          '# Verifiable Retrieval-Augmented Synthesis\n\nGrounded claim auditing improves factual precision across multi-paper reviews by 31%.',
        highlight: {
          quote: 'Grounded claim auditing improves factual precision across multi-paper reviews by 31%.',
          note: 'Primary quantitative outcome',
          color: 'green',
          page: 1,
        },
      };

      const firstRes = await fetch(`${baseUrl}/api/clipper/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(articlePayload),
      });
      assert.equal(firstRes.status, 201);
      const firstBody = (await firstRes.json()) as {
        docId: string;
        title: string;
        deduplicated: boolean;
        annotationId: string | null;
      };
      assert.equal(firstBody.deduplicated, false);
      assert.equal(firstBody.title, 'Verifiable Retrieval-Augmented Synthesis');
      assert.ok(firstBody.annotationId);

      const detail = getLibraryDocumentDetail(firstBody.docId);
      assert.ok(detail);
      assert.equal(detail.doi, '10.48550/arXiv.2504.01234');
      assert.equal(detail.arxivId, '2504.01234');
      assert.deepEqual(detail.authors, ['Marie Curie', 'Rosalind Franklin']);
      assert.ok(detail.tags.includes('web-clipper'));
      assert.ok(detail.tags.includes('rag'));

      const annotationsAfterFirst = listDocumentAnnotations(firstBody.docId);
      assert.equal(annotationsAfterFirst.length, 1);
      assert.equal(annotationsAfterFirst[0].id, firstBody.annotationId);
      assert.equal(
        annotationsAfterFirst[0].quote,
        'Grounded claim auditing improves factual precision across multi-paper reviews by 31%.',
      );
      assert.equal(annotationsAfterFirst[0].note, 'Primary quantitative outcome');

      const secondRes = await fetch(`${baseUrl}/api/clipper/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...articlePayload,
          mode: 'highlight',
          articleMarkdown: 'Different text body but identical DOI for deduplication check.',
          highlight: {
            quote: 'Second highlight clipped from the same paper.',
            note: 'Follow-up observation',
            color: 'yellow',
          },
        }),
      });
      assert.equal(secondRes.status, 200);
      const secondBody = (await secondRes.json()) as {
        docId: string;
        title: string;
        deduplicated: boolean;
        annotationId: string | null;
      };
      assert.equal(secondBody.deduplicated, true);
      assert.equal(secondBody.docId, firstBody.docId);
      assert.ok(secondBody.annotationId);
      assert.notEqual(secondBody.annotationId, firstBody.annotationId);

      const allDocs = listLibraryDocuments();
      assert.equal(allDocs.length, 1);

      const annotationsAfterSecond = listDocumentAnnotations(firstBody.docId);
      assert.equal(annotationsAfterSecond.length, 2);
    });
  } finally {
    closeLibraryDb();
    setLibraryDbPathForTests(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
