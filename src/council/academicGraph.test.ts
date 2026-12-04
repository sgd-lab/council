import test from 'node:test';
import assert from 'node:assert/strict';
import {
  reconstructOpenAlexAbstract,
  normalizeDoi,
  normalizeOpenAlexId,
  parseArxivAtomXml,
  selectAcademicEnginesForQuery,
  scoreAcademicCandidate,
  deduplicateAcademicPapers,
  assembleMonographMarkdown,
  type AcademicPaperResult,
} from './academicGraph';

test('reconstructOpenAlexAbstract restores word order cleanly from inverted index', () => {
  const inverted = {
    Sparse: [0],
    attention: [1],
    reduces: [2],
    memory: [3],
    'O(n)': [5],
    to: [4],
    '.': [6],
  };
  assert.equal(reconstructOpenAlexAbstract(inverted), 'Sparse attention reduces memory to O(n).');
  assert.equal(reconstructOpenAlexAbstract(null), '');
});

test('normalizeDoi and normalizeOpenAlexId handle URLs, prefixes, and trailing punctuation', () => {
  assert.equal(normalizeDoi('https://doi.org/10.1038/s41586-024-07123-4.'), '10.1038/s41586-024-07123-4');
  assert.equal(normalizeDoi('DOI: 10.1103/PhysRevLett.132.120401'), '10.1103/physrevlett.132.120401');
  assert.equal(normalizeDoi('not-a-doi'), undefined);
  assert.equal(normalizeOpenAlexId('https://openalex.org/W2741809807'), 'W2741809807');
  assert.equal(normalizeOpenAlexId('w123456'), 'W123456');
});

test('parseArxivAtomXml extracts structured math/CS papers with authors, category, and DOI', () => {
  const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
  <feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
    <entry>
      <id>http://arxiv.org/abs/2501.09123v2</id>
      <published>2025-01-16T18:00:00Z</published>
      <title>Optimal Transport Bounds for Diffusion Models</title>
      <summary>We prove sharp Wasserstein convergence bounds for score-based generative models under minimal smoothness assumptions.</summary>
      <author><name>Ada Lovelace</name></author>
      <author><name>Emmy Noether</name></author>
      <arxiv:doi>10.48550/arXiv.2501.09123</arxiv:doi>
      <arxiv:primary_category term="math.PR" />
    </entry>
  </feed>`;

  const parsed = parseArxivAtomXml(sampleXml, 5);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].provider, 'arxiv');
  assert.equal(parsed[0].arxivId, '2501.09123v2');
  assert.equal(parsed[0].url, 'https://arxiv.org/abs/2501.09123v2');
  assert.equal(parsed[0].publicationYear, 2025);
  assert.equal(parsed[0].doi, '10.48550/arxiv.2501.09123');
  assert.equal(parsed[0].venue, 'arXiv (math.PR)');
  assert.deepEqual(parsed[0].authors, ['Ada Lovelace', 'Emmy Noether']);
  assert.equal(parsed[0].isRetracted, false);
});

test('selectAcademicEnginesForQuery routes scientific domains accurately', () => {
  const mathEngines = selectAcademicEnginesForQuery('Riemann hypothesis prime gap theorem proof', 'deep');
  assert.ok(mathEngines.includes('openalex'));
  assert.ok(mathEngines.includes('arxiv'));

  const bioEngines = selectAcademicEnginesForQuery('CRISPR mRNA clinical trial cancer receptor', 'deep');
  assert.ok(bioEngines.includes('pubmed'));
  assert.ok(bioEngines.includes('openalex'));

  const fastEngines = selectAcademicEnginesForQuery('Quantum error correction surface codes', 'fast');
  assert.equal(fastEngines.length, 2);
});

test('scoreAcademicCandidate penalizes retracted papers and rewards citation impact + relevance', () => {
  const strong: AcademicPaperResult = {
    provider: 'openalex',
    title: 'Solid-state sulfide electrolyte ionic conductivity at room temperature',
    url: 'https://doi.org/10.1038/example1',
    abstract: 'A comprehensive study measuring sulfide solid-state electrolyte conductivity exceeding 12 mS/cm with dendrite suppression across 1,000 cycles.',
    authors: ['J. Doe'],
    publicationYear: 2025,
    citationCount: 240,
    isOpenAccess: true,
    isRetracted: false,
  };
  const retracted: AcademicPaperResult = { ...strong, isRetracted: true };

  assert.ok(scoreAcademicCandidate(strong, ['solid-state', 'electrolyte', 'conductivity']) > 60);
  assert.equal(scoreAcademicCandidate(retracted, ['solid-state', 'electrolyte']), -100);
});

test('deduplicateAcademicPapers merges duplicate DOI records keeping richest metadata', () => {
  const sparse: AcademicPaperResult = {
    provider: 'crossref',
    title: 'Scaling Laws for Neural Language Models',
    url: 'https://doi.org/10.48550/arxiv.2001.08361',
    abstract: 'Short snippet.',
    authors: ['J. Kaplan'],
    doi: '10.48550/arxiv.2001.08361',
  };
  const rich: AcademicPaperResult = {
    provider: 'openalex',
    title: 'Scaling Laws for Neural Language Models',
    url: 'https://openalex.org/W3001118548',
    abstract: 'We study empirical scaling laws for language model performance on the cross-entropy loss across seven orders of magnitude in compute, dataset size, and parameters.',
    authors: ['Jared Kaplan', 'Sam McCandlish', 'Tom Henighan'],
    doi: '10.48550/arxiv.2001.08361',
    openAlexId: 'W3001118548',
    citationCount: 6400,
    referencedWorkIds: ['W111', 'W222'],
  };

  const merged = deduplicateAcademicPapers([sparse, rich]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].openAlexId, 'W3001118548');
  assert.equal(merged[0].citationCount, 6400);
  assert.equal(merged[0].authors.length, 3);
});

test('assembleMonographMarkdown sequentially renumbers chapters and closing sections cleanly', () => {
  const assembled = assembleMonographMarkdown({
    title: 'Solid-State Batteries (2026–2030)',
    mainThesis: 'Sulfide electrolytes lead commercialization while oxide cells target specialty niches.',
    executiveSectionMarkdown: '## 01. Executive Summary\n\nSummary text [ev-1].',
    chapters: [
      {
        chapterNumber: 2,
        topic: 'Supply Chain Economics',
        authorName: 'author-ch2',
        markdown: '## 09. Supply Chain Economics\n\nCost analysis [ev-3].',
      },
      {
        chapterNumber: 1,
        topic: 'Electrolyte Chemistry',
        authorName: 'author-ch1',
        markdown: '# Duplicate Title\n\n## 05. Electrolyte Chemistry\n\nChemistry analysis [ev-2].',
      },
    ],
    closingSectionMarkdown:
      '## 05. Counter-Evidence & Structural Risks\n\nRisk notes [ev-4].\n\n## 06. Strategic Recommendations\n\nActions.\n\n## Grounded Reference Ledger\n\n- [ev-1] Source 1',
  });

  assert.ok(assembled.startsWith('# Solid-State Batteries (2026–2030)'));
  assert.ok(assembled.includes('## 02. Electrolyte Chemistry'));
  assert.ok(assembled.includes('## 03. Supply Chain Economics'));
  assert.ok(assembled.includes('## 04. Counter-Evidence & Structural Risks'));
  assert.ok(assembled.includes('## 05. Strategic Recommendations'));
  assert.ok(assembled.includes('## Grounded Reference Ledger'));
  assert.ok(!assembled.includes('# Duplicate Title'));
});
