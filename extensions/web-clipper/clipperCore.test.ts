import test from 'node:test';
import assert from 'node:assert/strict';
import {
  arrayBufferToBase64,
  buildClipperHealthRequest,
  buildClipperIngestPayload,
  buildClipperIngestRequest,
  deriveArxivPdfUrl,
  extractArxivIdFromUrl,
  extractPageMetadata,
  extractPmidFromUrl,
  hasPdfMagicHeader,
  isLoopbackEndpoint,
  normalizeDoi,
} from './clipperCore';

test('extractPageMetadata parses Highwire Press scholarly tags and resolves relative PDF URLs', () => {
  const meta = extractPageMetadata({
    url: 'https://journal.example.org/articles/2025/neural-scaling',
    documentTitle: 'Fallback Title',
    metaTags: [
      { name: 'citation_title', content: 'Scaling Laws for Verified Literature Synthesis' },
      { name: 'citation_author', content: 'Ada Lovelace' },
      { name: 'citation_author', content: 'Alan Turing' },
      { name: 'citation_author', content: 'Ada Lovelace' },
      { name: 'citation_doi', content: 'https://doi.org/10.1038/s41586-025-00001-x.' },
      { name: 'citation_pdf_url', content: '/articles/2025/neural-scaling.pdf' },
      { name: 'citation_publication_date', content: '2025/04/18' },
      { name: 'citation_journal_title', content: 'Nature Machine Intelligence' },
    ],
  });

  assert.equal(meta.sourceType, 'highwire');
  assert.equal(meta.title, 'Scaling Laws for Verified Literature Synthesis');
  assert.deepEqual(meta.authors, ['Ada Lovelace', 'Alan Turing']);
  assert.equal(meta.doi, '10.1038/s41586-025-00001-x');
  assert.equal(meta.pdfUrl, 'https://journal.example.org/articles/2025/neural-scaling.pdf');
  assert.equal(meta.year, 2025);
  assert.equal(meta.venue, 'Nature Machine Intelligence');
});

test('extractPageMetadata parses Dublin Core and OpenGraph fallbacks', () => {
  const dcMeta = extractPageMetadata({
    url: 'https://repo.example.edu/item/42',
    metaTags: [
      { name: 'DC.Title', content: 'Empirical Meta-Analysis of Retrieval Grounding' },
      { name: 'DC.Creator', content: 'Grace Hopper' },
      { name: 'DC.Identifier', content: 'doi:10.1145/3600000.3600001' },
      { name: 'DC.Date', content: '2024-11-02' },
      { name: 'DC.Source', content: 'ACM Computing Surveys' },
    ],
  });

  assert.equal(dcMeta.sourceType, 'dublin_core');
  assert.equal(dcMeta.title, 'Empirical Meta-Analysis of Retrieval Grounding');
  assert.deepEqual(dcMeta.authors, ['Grace Hopper']);
  assert.equal(dcMeta.doi, '10.1145/3600000.3600001');
  assert.equal(dcMeta.year, 2024);
  assert.equal(dcMeta.venue, 'ACM Computing Surveys');

  const ogMeta = extractPageMetadata({
    url: 'https://blog.example.com/post/rag',
    metaTags: [
      { property: 'og:title', content: 'Practical Citation Grounding' },
      { property: 'og:site_name', content: 'Research Engineering Blog' },
      { property: 'article:published_time', content: '2026-01-15T10:00:00Z' },
      { property: 'article:author', content: 'Linus Example' },
    ],
  });

  assert.equal(ogMeta.sourceType, 'opengraph');
  assert.equal(ogMeta.title, 'Practical Citation Grounding');
  assert.equal(ogMeta.venue, 'Research Engineering Blog');
  assert.equal(ogMeta.year, 2026);
  assert.deepEqual(ogMeta.authors, ['Linus Example']);
});

test('extractArxivIdFromUrl and extractPmidFromUrl parse scholarly URLs accurately', () => {
  assert.equal(extractArxivIdFromUrl('https://arxiv.org/abs/2401.12345v2'), '2401.12345v2');
  assert.equal(extractArxivIdFromUrl('https://arxiv.org/pdf/2401.12345.pdf'), '2401.12345');
  assert.equal(extractArxivIdFromUrl('https://arxiv.org/abs/cs.CL/0102003'), 'cs.CL/0102003');
  assert.equal(deriveArxivPdfUrl('2401.12345v2'), 'https://arxiv.org/pdf/2401.12345v2.pdf');

  assert.equal(extractPmidFromUrl('https://pubmed.ncbi.nlm.nih.gov/38123456/'), '38123456');
  assert.equal(extractPmidFromUrl('https://www.ncbi.nlm.nih.gov/pubmed/19283746'), '19283746');
  assert.equal(extractPmidFromUrl('https://example.com/38123456/'), undefined);

  const arxivMeta = extractPageMetadata({
    url: 'https://arxiv.org/abs/2503.09876v1',
    documentTitle: 'Attention Verification',
    metaTags: [],
  });
  assert.equal(arxivMeta.sourceType, 'arxiv');
  assert.equal(arxivMeta.arxivId, '2503.09876v1');
  assert.equal(arxivMeta.pdfUrl, 'https://arxiv.org/pdf/2503.09876v1.pdf');

  const pubmedMeta = extractPageMetadata({
    url: 'https://pubmed.ncbi.nlm.nih.gov/39991234/',
    documentTitle: 'Randomized Trial of Evidence Audits',
    metaTags: [],
  });
  assert.equal(pubmedMeta.sourceType, 'pubmed');
  assert.equal(pubmedMeta.pmid, '39991234');
});

test('normalizeDoi cleans prefixes and trailing punctuation', () => {
  assert.equal(normalizeDoi('https://dx.doi.org/10.1000/xyz123,'), '10.1000/xyz123');
  assert.equal(normalizeDoi('doi: 10.1109/TPAMI.2025.1234567;'), '10.1109/TPAMI.2025.1234567');
  assert.equal(normalizeDoi('not-a-doi'), undefined);
});

test('isLoopbackEndpoint and request builders enforce loopback-only targets and X-Council-Token', () => {
  assert.equal(isLoopbackEndpoint('http://127.0.0.1:3000'), true);
  assert.equal(isLoopbackEndpoint('http://localhost:3000/'), true);
  assert.equal(isLoopbackEndpoint('http://[::1]:3000'), true);

  assert.equal(isLoopbackEndpoint('https://evil.example.com'), false);
  assert.equal(isLoopbackEndpoint('http://192.168.1.50:3000'), false);
  assert.equal(isLoopbackEndpoint('http://user:pass@127.0.0.1:3000'), false);
  assert.equal(isLoopbackEndpoint('file:///etc/passwd'), false);
  assert.equal(isLoopbackEndpoint('not a url'), false);

  const meta = extractPageMetadata({
    url: 'https://arxiv.org/abs/2503.09876',
    documentTitle: 'Test Paper',
    metaTags: [],
  });
  const payload = buildClipperIngestPayload({
    metadata: meta,
    selectedText: 'The intervention reduced error rate by 42%.',
    note: 'Key efficacy result',
    articleMarkdown: '# Test Paper\n\nBody text.',
    tags: ['rct', 'efficacy'],
  });

  assert.equal(payload.mode, 'highlight');
  assert.equal(payload.highlight?.quote, 'The intervention reduced error rate by 42%.');
  assert.equal(payload.highlight?.note, 'Key efficacy result');

  const req = buildClipperIngestRequest(payload, {
    endpoint: 'http://127.0.0.1:3000/',
    token: 'secret-local-token',
  });
  assert.equal(req.url, 'http://127.0.0.1:3000/api/clipper/ingest');
  assert.equal(req.headers['X-Council-Token'], 'secret-local-token');
  assert.equal(req.headers['Content-Type'], 'application/json');

  const healthReq = buildClipperHealthRequest({
    endpoint: 'http://localhost:3000',
    token: 'secret-local-token',
  });
  assert.equal(healthReq.url, 'http://localhost:3000/api/clipper/health');
  assert.equal(healthReq.headers['X-Council-Token'], 'secret-local-token');

  assert.throws(
    () =>
      buildClipperIngestRequest(payload, {
        endpoint: 'https://remote.attacker.invalid',
        token: 'secret-local-token',
      }),
    /loopback/i,
  );
  assert.throws(
    () => buildClipperHealthRequest({ endpoint: 'http://10.0.0.2:3000' }),
    /loopback/i,
  );
});

test('hasPdfMagicHeader and arrayBufferToBase64 handle binary PDF bytes', () => {
  const validPdf = new TextEncoder().encode('%PDF-1.7\n%test');
  const invalidPdf = new TextEncoder().encode('<html>not a pdf</html>');

  assert.equal(hasPdfMagicHeader(validPdf), true);
  assert.equal(hasPdfMagicHeader(invalidPdf), false);

  const encoded = arrayBufferToBase64(validPdf);
  assert.equal(Buffer.from(encoded, 'base64').toString('ascii'), '%PDF-1.7\n%test');
});
