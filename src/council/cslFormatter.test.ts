import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { EvidenceRecord } from './types';
import {
  classifyScholarlyEntryType,
  CSL_STYLES,
  exportEvidenceToCslJson,
  exportEvidenceToRIS,
  formatBibliography,
  formatInlineCitationsInMarkdown,
  formatReportMarkdownWithCsl,
  normalizeCslStyle,
} from './cslFormatter';

const EVIDENCE: EvidenceRecord[] = [
  {
    id: 'ev-1',
    provider: 'openalex',
    query: 'sulfide electrolyte',
    title: 'Lithium/Sulfide All-Solid-State Batteries using Sulfide Electrolytes',
    url: 'https://doi.org/10.1002/adma.202000751',
    retrievedBy: 'scout-1',
    retrievedAt: '2026-12-01T10:00:00Z',
    rawSnippet: 'Sulfide electrolytes reach 12 mS/cm ionic conductivity.',
    extractedFacts: ['12 mS/cm'],
    doi: '10.1002/adma.202000751',
    authors: ['Jinghua Wu', 'Sufu Liu', 'Fudong Han'],
    venue: 'Advanced Materials',
    publicationYear: 2020,
  },
  {
    id: 'ev-2',
    provider: 'openalex',
    query: 'scaling laws',
    title: 'Attention Mechanisms at Scale',
    url: 'https://proceedings.neurips.cc/paper/2024',
    retrievedBy: 'scout-2',
    retrievedAt: '2026-12-01T10:01:00Z',
    rawSnippet: 'Evaluated across 38th NeurIPS Conference benchmarks.',
    extractedFacts: [],
    authors: ['Ari Brill', 'Elena Chen'],
    venue: 'Proceedings of NeurIPS Conference',
    publicationYear: 2024,
  },
  {
    id: 'ev-3',
    provider: 'google_search',
    query: 'grid report',
    title: 'Global Electricity Demand Technical Report 2026',
    url: 'https://www.iea.org/reports/electricity-2026',
    retrievedBy: 'scout-1',
    retrievedAt: '2026-12-01T10:02:00Z',
    rawSnippet: 'Data centers reach 945 TWh by 2030.',
    extractedFacts: [],
    authors: ['International Energy Agency'],
    venue: 'IEA Technical Report',
    publicationYear: 2026,
  },
  {
    id: 'ev-4',
    provider: 'openalex',
    query: 'retracted',
    title: 'Retracted Paper',
    url: 'https://doi.org/10.1000/bad',
    retrievedBy: 'scout-1',
    retrievedAt: '2026-12-01T10:03:00Z',
    rawSnippet: 'Retracted.',
    extractedFacts: [],
    isRetracted: true,
    publicationYear: 2021,
  },
];

describe('cslFormatter (7 publication styles, RIS & CSL-JSON v1.0)', () => {
  it('supports all 7 core styles and normalizes unknown styles safely', () => {
    assert.equal(CSL_STYLES.length, 7);
    assert.equal(normalizeCslStyle('IEEE'), 'ieee');
    assert.equal(normalizeCslStyle('unknown-style', 'apa'), 'apa');
  });

  it('formats inline citations accurately for APA, IEEE, Nature, Chicago, MLA, Vancouver, and Harvard', () => {
    const sampleMd = 'First finding [ev-2] and multi-source claim [ev-1, ev-3].';

    const apa = formatInlineCitationsInMarkdown(sampleMd, EVIDENCE, 'apa');
    assert.equal(
      apa.markdown,
      'First finding (Brill & Chen, 2024) and multi-source claim (Wu et al., 2020; International Energy Agency, 2026).',
    );

    const ieee = formatInlineCitationsInMarkdown(sampleMd, EVIDENCE, 'ieee');
    assert.equal(ieee.markdown, 'First finding [1] and multi-source claim [2, 3].');
    assert.deepEqual(ieee.citedOrder, ['ev-2', 'ev-1', 'ev-3']);

    const nature = formatInlineCitationsInMarkdown(sampleMd, EVIDENCE, 'nature');
    assert.equal(nature.markdown, 'First finding ^1 and multi-source claim ^2,3.');

    const chicago = formatInlineCitationsInMarkdown(sampleMd, EVIDENCE, 'chicago');
    assert.equal(
      chicago.markdown,
      'First finding (Brill and Chen 2024) and multi-source claim (Wu et al. 2020; International Energy Agency 2026).',
    );

    const mla = formatInlineCitationsInMarkdown(sampleMd, EVIDENCE, 'mla');
    assert.equal(
      mla.markdown,
      'First finding (Brill and Chen) and multi-source claim (Wu et al.; International Energy Agency).',
    );

    const vancouver = formatInlineCitationsInMarkdown(sampleMd, EVIDENCE, 'vancouver');
    assert.equal(vancouver.markdown, 'First finding (1) and multi-source claim (2, 3).');

    const harvard = formatInlineCitationsInMarkdown(sampleMd, EVIDENCE, 'harvard');
    assert.equal(
      harvard.markdown,
      'First finding (Brill and Chen, 2024) and multi-source claim (Wu et al., 2020; International Energy Agency, 2026).',
    );
  });

  it('memoizes repeated citations cleanly, skips fenced code blocks, and assigns contiguous numbers to uncited sources', () => {
    const mdWithFence = [
      'Repeated claim [ev-1] and again [ev-1] plus group [ev-1, ev-2].',
      '```ts',
      'const raw = "[ev-1] should stay untouched";',
      '```',
      'Final mention [ev-2].',
    ].join('\n');

    const res = formatInlineCitationsInMarkdown(mdWithFence, EVIDENCE, 'apa');
    assert.ok(res.markdown.includes('Repeated claim (Wu et al., 2020) and again (Wu et al., 2020) plus group (Wu et al., 2020; Brill & Chen, 2024).'));
    assert.ok(res.markdown.includes('const raw = "[ev-1] should stay untouched";'));
    assert.ok(res.markdown.includes('Final mention (Brill & Chen, 2024).'));
    assert.deepEqual(res.citedOrder, ['ev-1', 'ev-2']);
    // ev-3 is uncited active evidence -> gets refNum 3; ev-4 is retracted -> omitted
    assert.deepEqual(res.referenceNumbers, { 'ev-1': 1, 'ev-2': 2, 'ev-3': 3 });
  });

  it('sorts APA/Chicago/MLA bibliographies alphabetically and IEEE/Nature/Vancouver by first appearance, excluding retracted sources', () => {
    const apaBib = formatBibliography(EVIDENCE, 'apa');
    assert.equal(apaBib.length, 3);
    assert.deepEqual(
      apaBib.map((b) => b.evidenceId),
      ['ev-2', 'ev-3', 'ev-1'], // Brill, International Energy Agency, Wu
    );

    const ieeeBib = formatBibliography(EVIDENCE, 'ieee', ['ev-3', 'ev-1', 'ev-2']);
    assert.deepEqual(
      ieeeBib.map((b) => b.evidenceId),
      ['ev-3', 'ev-1', 'ev-2'],
    );
    assert.match(ieeeBib[0].formatted, /^\[1\]/);

    const fullMla = formatReportMarkdownWithCsl('# Title\n\nClaim [ev-1].', EVIDENCE, 'mla');
    assert.ok(fullMla.markdown.includes('## Works Cited'));
    assert.ok(!fullMla.markdown.includes('Retracted Paper'));
  });

  it('classifies scholarly entry types and exports valid RIS and CSL-JSON v1.0', () => {
    assert.equal(classifyScholarlyEntryType(EVIDENCE[0]), 'article');
    assert.equal(classifyScholarlyEntryType(EVIDENCE[1]), 'inproceedings');
    assert.equal(classifyScholarlyEntryType(EVIDENCE[2]), 'techreport');

    const ris = exportEvidenceToRIS(EVIDENCE);
    assert.ok(ris.includes('TY  - JOUR'));
    assert.ok(ris.includes('TY  - CONF'));
    assert.ok(ris.includes('TY  - RPRT'));
    assert.ok(ris.includes('DO  - 10.1002/adma.202000751'));
    assert.ok(ris.includes('ER  - '));
    assert.ok(!ris.includes('Retracted Paper'));

    const cslItems = exportEvidenceToCslJson(EVIDENCE);
    assert.equal(cslItems.length, 3);
    assert.equal(cslItems[0].type, 'article-journal');
    assert.equal(cslItems[0].DOI, '10.1002/adma.202000751');
    assert.deepEqual(cslItems[0].issued, { 'date-parts': [[2020]] });
    assert.equal(cslItems[1].type, 'paper-conference');
    assert.equal(cslItems[2].type, 'report');
  });
});
