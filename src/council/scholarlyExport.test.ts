import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { EvidenceRecord } from './types';
import {
  buildFallbackExtractionMatrix,
  convertInlineMarkdownToLaTeX,
  exportEvidenceToBibTeX,
  exportExtractionMatrixToCsv,
  exportReportToLaTeX,
  generateBibTeXKey,
  normalizeExtractionMatrix,
} from './scholarlyExport';

const SAMPLE_EVIDENCE: EvidenceRecord[] = [
  {
    id: 'ev-1',
    provider: 'openalex',
    query: 'sulfide electrolyte',
    title: 'Lithium/Sulfide All-Solid-State Batteries using Sulfide Electrolytes',
    url: 'https://doi.org/10.1002/adma.202000751',
    retrievedBy: 'scout-chemistry',
    retrievedAt: '2026-12-01T10:00:00Z',
    rawSnippet: 'Sulfide electrolytes reach 12 mS/cm ionic conductivity at room temperature.',
    extractedFacts: ['12 mS/cm ionic conductivity at room temperature'],
    doi: '10.1002/adma.202000751',
    authors: ['Jinghua Wu', 'Sufu Liu', 'Fudong Han'],
    venue: 'Advanced Materials',
    publicationYear: 2020,
    citationCount: 887,
  },
  {
    id: 'ev-2',
    provider: 'arxiv',
    query: 'scaling laws',
    title: 'Neural Scaling Laws Rooted in the Data Distribution',
    url: 'https://arxiv.org/abs/2412.07942',
    retrievedBy: 'scout-math',
    retrievedAt: '2026-12-01T10:01:00Z',
    rawSnippet: 'Power-law decay exponent alpha depends on data manifold dimension.',
    extractedFacts: ['Exponent alpha scales inversely with intrinsic manifold dimension'],
    arxivId: '2412.07942v1',
    authors: ['Ari Brill'],
    publicationYear: 2024,
  },
  {
    id: 'ev-3',
    provider: 'openalex',
    query: 'retracted study',
    title: 'Retracted Faulty Study',
    url: 'https://doi.org/10.1000/retracted',
    retrievedBy: 'scout-chemistry',
    retrievedAt: '2026-12-01T10:02:00Z',
    rawSnippet: 'Retracted paper must be excluded from BibTeX and Matrix.',
    extractedFacts: [],
    doi: '10.1000/retracted',
    isRetracted: true,
  },
];

describe('scholarlyExport (Method 3: BibTeX, LaTeX, CSV & Extraction Matrix)', () => {
  it('generates deterministic collision-free BibTeX keys and valid BibTeX entries excluding retracted works', () => {
    const used = new Set<string>();
    const k1 = generateBibTeXKey(SAMPLE_EVIDENCE[0], used);
    const k1Dup = generateBibTeXKey(SAMPLE_EVIDENCE[0], used);
    assert.match(k1, /^wu2020/);
    assert.notEqual(k1, k1Dup);

    const { bibtex, keyByEvidenceId } = exportEvidenceToBibTeX(SAMPLE_EVIDENCE, 'Battery & Scaling Review');
    assert.ok(keyByEvidenceId['ev-1']);
    assert.ok(keyByEvidenceId['ev-2']);
    assert.equal(keyByEvidenceId['ev-3'], undefined);
    assert.match(bibtex, /@article\{wu2020/);
    assert.match(bibtex, /doi = \{10\.1002\/adma\.202000751\}/);
    assert.match(bibtex, /eprint = \{2412\.07942v1\}/);
    assert.match(bibtex, /archivePrefix = \{arXiv\}/);
    assert.doesNotMatch(bibtex, /Retracted Faulty Study/);
  });

  it('compiles Markdown to LaTeX while preserving math, citations, tables, and visual placeholders', () => {
    const inline = convertInlineMarkdownToLaTeX(
      'Conductivity $\\sigma = 12\\,\\text{mS/cm}$ yields **high** flux [ev-1] at 100% load.',
      { 'ev-1': 'wu2020lithium' },
    );
    assert.ok(inline.includes('$\\sigma = 12\\,\\text{mS/cm}$'));
    assert.ok(inline.includes('\\textbf{high}'));
    assert.ok(inline.includes('\\cite{wu2020lithium}'));
    assert.ok(inline.includes('100\\%'));

    const tex = exportReportToLaTeX({
      title: 'Solid-State Batteries',
      evidence: SAMPLE_EVIDENCE,
      report: {
        title: 'Solid-State Batteries',
        revision: 1,
        updatedAt: '2026-12-01T10:05:00Z',
        wordCount: 50,
        markdown: [
          '# Solid-State Batteries',
          '',
          '> **Central Thesis:** Sulfide cells scale faster [ev-1].',
          '',
          '## 01. Findings',
          'Formula: $L(N) = N^{-\\alpha}$ [ev-2].',
          '',
          '| Metric | Value |',
          '| --- | --- |',
          '| Conductivity | 12 mS/cm |',
          '',
          '```council-visual',
          '{"title":"Conductivity Chart","caption":"Measured at 25C"}',
          '```',
          '',
          '## Grounded Reference Ledger',
          '- [ev-1] Wu et al.',
        ].join('\n'),
      },
    });

    assert.ok(tex.includes('\\documentclass[11pt,a4paper]{article}'));
    assert.ok(tex.includes('\\begin{abstract}'));
    assert.ok(tex.includes('\\section{Findings}'));
    assert.ok(tex.includes('$L(N) = N^{-\\alpha}$'));
    assert.ok(tex.includes('\\begin{tabular}{ll}'));
    assert.ok(tex.includes('\\begin{figure}[htbp]'));
    assert.ok(tex.includes('\\bibitem{wu2020'));
  });

  it('preserves display math, chemistry equations, callouts, and currency values in LaTeX export', () => {
    const currency = convertInlineMarkdownToLaTeX(
      'Capex ranges from $15M to $45/MWh while $E = mc^2$ holds.',
      {},
    );
    assert.ok(currency.includes('\\$15M to \\$45/MWh'));
    assert.ok(currency.includes('$E = mc^2$'));

    const tex = exportReportToLaTeX({
      title: 'Chemistry & Callouts',
      evidence: SAMPLE_EVIDENCE,
      report: {
        title: 'Chemistry & Callouts',
        revision: 1,
        updatedAt: '2026-12-01T10:05:00Z',
        wordCount: 40,
        markdown: [
          '# Chemistry & Callouts',
          '',
          '> [!IMPORTANT]',
          '> Sulfide electrolytes reach 12 mS/cm [ev-1].',
          '',
          '## 01. Reactions',
          '$$\\mathrm{Li_2S + H_2O \\rightarrow 2\\,LiOH + H_2S\\uparrow}$$',
          '',
          '> [!NOTE]',
          '> Keep dry-room dew point below $-40^{\\circ}\\mathrm{C}$.',
        ].join('\n'),
      },
    });
    assert.ok(tex.includes('\\textbf{Important:}'));
    assert.ok(!tex.includes('[!IMPORTANT]'));
    assert.ok(tex.includes('\\[\n\\mathrm{Li_2S + H_2O \\rightarrow 2\\,LiOH + H_2S\\uparrow}\n\\]'));
    assert.ok(tex.includes('\\noindent\\textbf{Note:}'));
    assert.ok(tex.includes('$-40^{\\circ}\\mathrm{C}$'));
  });

  it('normalizes extraction matrix strictly against non-retracted IDs and exports formula-safe CSV', () => {
    const matrix = normalizeExtractionMatrix(
      {
        columns: [
          { id: 'conductivity', label: 'Conductivity', description: 'mS/cm' },
          { id: 'risk', label: 'Formula Risk', description: 'CSV test' },
        ],
        rows: [
          {
            evidenceId: 'ev-1',
            cells: {
              conductivity: { value: '12 mS/cm', quote: 'reach 12 mS/cm', confidence: 'high' },
              risk: { value: '=CMD("calc")', confidence: 'medium' },
            },
          },
          {
            evidenceId: 'ev-999',
            cells: { conductivity: { value: '999 mS/cm', confidence: 'high' } },
          },
          {
            evidenceId: 'ev-3',
            cells: { conductivity: { value: '0', confidence: 'low' } },
          },
        ],
      },
      SAMPLE_EVIDENCE,
      'gemini-4-hydrogen',
    );

    assert.equal(matrix.rows.length, 1);
    assert.equal(matrix.rows[0].evidenceId, 'ev-1');

    const csv = exportExtractionMatrixToCsv(matrix, SAMPLE_EVIDENCE);
    assert.ok(csv.startsWith('\uFEFF'));
    assert.ok(csv.includes('10.1002/adma.202000751'));
    assert.ok(csv.includes("'=CMD"));
    assert.ok(!csv.includes('ev-999'));
  });

  it('builds a deterministic fallback extraction matrix when no LLM matrix exists yet', () => {
    const fallback = buildFallbackExtractionMatrix(SAMPLE_EVIDENCE);
    assert.equal(fallback.rows.length, 2);
    assert.equal(fallback.columns.length, 4);
    assert.ok(fallback.rows[0].cells.primary_metric.value.includes('12 mS/cm'));
  });
});
