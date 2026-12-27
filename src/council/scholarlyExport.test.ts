import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { EvidenceRecord } from './types';
import {
  buildAuditManifest,
  buildFallbackExtractionMatrix,
  convertInlineMarkdownToLaTeX,
  exportAuditProofBundleHtml,
  exportEvidenceToBibTeX,
  exportExtractionMatrixToCsv,
  exportReportToLaTeX,
  exportReportToTypst,
  exportShareableReportHtml,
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

  it('emits LaTeX enumerate environments for ordered lists without dropping items', () => {
    const tex = exportReportToLaTeX({
      title: 'Ordered Lists Study',
      evidence: SAMPLE_EVIDENCE,
      report: {
        title: 'Ordered Lists Study',
        revision: 1,
        updatedAt: '2026-12-01T10:05:00Z',
        wordCount: 35,
        markdown: [
          '# Ordered Lists Study',
          '',
          '## 01. Protocol Steps',
          '1. Synthesize sulfide powder [ev-1].',
          '2. Calender solid separator membrane.',
          '3. Measure impedance at 25C.',
          '',
          '- Control bullet A',
          '- Control bullet B',
        ].join('\n'),
      },
    });

    assert.ok(tex.includes('\\begin{enumerate}'));
    assert.ok(tex.includes('\\item Synthesize sulfide powder \\cite{wu2020'));
    assert.ok(tex.includes('\\item Calender solid separator membrane.'));
    assert.ok(tex.includes('\\item Measure impedance at 25C.'));
    assert.ok(tex.includes('\\end{enumerate}'));
    assert.ok(tex.includes('\\begin{itemize}'));
    assert.ok(tex.includes('\\item Control bullet A'));
    assert.ok(tex.includes('\\end{itemize}'));
  });

  it('emits typed BibTeX entries, Typst with inline SVG figures, and SHA-256 Audit Proof Bundle', () => {
    const typedEvidence: EvidenceRecord[] = [
      ...SAMPLE_EVIDENCE,
      {
        id: 'ev-4',
        provider: 'openalex',
        query: 'conference',
        title: 'Graph Transformers for Grid Queues',
        url: 'https://proceedings.neurips.cc/paper/2025',
        retrievedBy: 'scout-1',
        retrievedAt: '2026-12-01T10:03:00Z',
        rawSnippet: 'Evaluated at NeurIPS.',
        extractedFacts: [],
        authors: ['Jane Doe'],
        venue: 'Proceedings of NeurIPS Conference',
        publicationYear: 2025,
        epistemicTier: 1,
      },
      {
        id: 'ev-5',
        provider: 'google_search',
        query: 'book',
        title: 'Handbook of Grid Engineering',
        url: 'https://mitpress.mit.edu/grid',
        retrievedBy: 'scout-1',
        retrievedAt: '2026-12-01T10:04:00Z',
        rawSnippet: 'Published by MIT Press.',
        extractedFacts: [],
        authors: ['John Smith'],
        venue: 'MIT Press',
        publicationYear: 2023,
        epistemicTier: 2,
      },
    ];

    const { bibtex } = exportEvidenceToBibTeX(typedEvidence);
    assert.match(bibtex, /@article\{/);
    assert.match(bibtex, /@inproceedings\{/);
    assert.match(bibtex, /@book\{/);
    assert.match(bibtex, /@techreport\{/);

    const session = {
      id: 'council-phase2-test',
      title: 'Battery & Grid Synthesis',
      defaultModel: 'gemini-4-neon',
      evidence: typedEvidence,
      citations: [
        {
          id: 'chk-1',
          sectionSlug: 'findings',
          claimText: 'Sulfide electrolytes reach 12 mS/cm ionic conductivity.',
          evidenceId: 'ev-1',
          verdict: 'verified' as const,
          auditor: 'auditor-1',
          auditorNote: 'Exact match with snippet.',
          checkedAt: '2026-12-06T12:00:00Z',
        },
        {
          id: 'chk-2',
          sectionSlug: 'findings',
          claimText: 'Scaling exponent depends solely on batch size.',
          evidenceId: 'ev-2',
          verdict: 'partially_supported' as const,
          auditor: 'auditor-1',
          auditorNote: 'Source states manifold dimension, not batch size.',
          checkedAt: '2026-12-06T12:01:00Z',
        },
      ],
      report: {
        title: 'Battery & Grid Synthesis',
        revision: 3,
        updatedAt: '2026-12-06T12:05:00Z',
        wordCount: 60,
        markdown: [
          '# Battery & Grid Synthesis',
          '',
          '## 01. Findings',
          'Sulfide cells reach 12 mS/cm [ev-1] while scaling follows power laws [ev-2] and grid queues grow [ev-4].',
          '',
          '```council-visual',
          '{"kind":"echarts","title":"Conductivity Comparison","tabularData":{"columns":["Material","mS/cm"],"rows":[["Sulfide",12],["Oxide",1]]}}',
          '```',
        ].join('\n'),
      },
    };

    const tex = exportReportToLaTeX(session, 'ieee');
    assert.ok(tex.includes('\\bibliographystyle{IEEEtran}'));
    assert.ok(tex.includes('\\bibliography{references}'));
    assert.ok(tex.includes('\\includesvg'));
    assert.ok(!tex.includes('Interactive figure available in digital dossier'));

    const typst = exportReportToTypst(session, 'ieee');
    assert.ok(typst.includes('#set page('));
    assert.ok(typst.includes('[1]'));
    assert.ok(typst.includes('#figure('));
    assert.ok(typst.includes('image.decode('));
    assert.ok(typst.includes('#heading(numbering: none)[References]'));

    const manifest = buildAuditManifest(session);
    assert.equal(manifest.version, '2.0');
    assert.equal(manifest.reportSha256.length, 64);
    assert.equal(manifest.summary.verified, 1);
    assert.equal(manifest.summary.partiallySupported, 1);
    // ev-4 is cited in markdown with no CitationCheck, so it must appear as unaudited
    assert.equal(manifest.summary.unaudited, 1);
    assert.equal(manifest.summary.totalClaims, 3);

    const html = exportAuditProofBundleHtml(session, 'apa');
    assert.ok(html.startsWith('<!DOCTYPE html>'));
    assert.ok(html.includes('council-audit-manifest'));
    assert.ok(html.includes('Partially Supported'));
    assert.ok(html.includes(manifest.reportSha256.slice(0, 16)));
    assert.ok(html.includes('<section class="references">'));
  });

  it('omits trailing references and generated bibliography blocks across LaTeX, Typst, and HTML when includeReferences is false', () => {
    const session = {
      id: 'council-no-refs-test',
      title: 'Clean Export Study',
      defaultModel: 'gemini-4-neon',
      evidence: SAMPLE_EVIDENCE,
      citations: [
        {
          id: 'chk-1',
          sectionSlug: 'findings',
          claimText: 'Sulfide electrolytes reach 12 mS/cm ionic conductivity.',
          evidenceId: 'ev-1',
          verdict: 'verified' as const,
          auditor: 'auditor-1',
          auditorNote: 'Verified against primary snippet.',
          checkedAt: '2026-12-06T12:00:00Z',
        },
      ],
      report: {
        title: 'Clean Export Study',
        revision: 2,
        updatedAt: '2026-12-06T12:05:00Z',
        wordCount: 90,
        markdown: [
          '# Clean Export Study',
          '',
          '## 01. Findings',
          'Sulfide electrolytes reach 12 mS/cm [ev-1].',
          '',
          '| Material | Conductivity |',
          '| --- | --- |',
          '| Sulfide | 12 mS/cm |',
          '',
          '```council-visual',
          '{"kind":"echarts","title":"Conductivity Chart","tabularData":{"columns":["Material","mS/cm"],"rows":[["Sulfide",12]]}}',
          '```',
          '',
          '---',
          '',
          '## References',
          '',
          '1. Wu, J., Liu, S., & Han, F. (2020). Lithium/Sulfide All-Solid-State Batteries.',
          '2. Brill, A. (2024). Neural Scaling Laws Rooted in the Data Distribution.',
        ].join('\n'),
      },
    };

    const texWithoutRefs = exportReportToLaTeX(session, 'apa', { includeReferences: false });
    assert.ok(texWithoutRefs.includes('\\section{Findings}'));
    assert.ok(texWithoutRefs.includes('\\begin{tabular}'));
    assert.ok(texWithoutRefs.includes('\\begin{figure}[htbp]'));
    assert.ok(!texWithoutRefs.includes('\\begin{thebibliography}'));
    assert.ok(!texWithoutRefs.includes('\\bibliography{references}'));
    assert.ok(!texWithoutRefs.includes('\\section{References}'));

    const texWithRefs = exportReportToLaTeX(session, 'apa', { includeReferences: true });
    assert.ok(texWithRefs.includes('\\begin{thebibliography}'));
    assert.ok(texWithRefs.includes('\\bibitem{wu2020'));

    const typstWithoutRefs = exportReportToTypst(session, 'ieee', { includeReferences: false });
    assert.ok(typstWithoutRefs.includes('= Findings'));
    assert.ok(typstWithoutRefs.includes('#table('));
    assert.ok(typstWithoutRefs.includes('#figure('));
    assert.ok(!typstWithoutRefs.includes('#heading(numbering: none)[References]'));
    assert.ok(!typstWithoutRefs.includes('Lithium/Sulfide All-Solid-State Batteries'));

    const typstWithRefs = exportReportToTypst(session, 'ieee', { includeReferences: true });
    assert.ok(typstWithRefs.includes('#heading(numbering: none)[References]'));
    assert.ok(typstWithRefs.includes('Lithium/Sulfide All-Solid-State Batteries'));

    const htmlWithoutRefs = exportAuditProofBundleHtml(session, 'apa', { includeReferences: false });
    assert.ok(htmlWithoutRefs.includes('Claim-to-Quote Verification Ledger'));
    assert.ok(!htmlWithoutRefs.includes('<section class="references">'));
    assert.ok(!htmlWithoutRefs.includes('Reference Ledger (APA)'));

    const htmlWithRefs = exportAuditProofBundleHtml(session, 'apa', { includeReferences: true });
    assert.ok(htmlWithRefs.includes('<section class="references">'));
    assert.ok(htmlWithRefs.includes('Reference Ledger (APA)'));

    const shareHtml = exportShareableReportHtml(session, 'apa');
    assert.ok(shareHtml.includes('id="evidence-ev-1"'));
    assert.ok(shareHtml.includes('id="council-ev-map"'));
    assert.ok(shareHtml.includes('12 mS/cm ionic conductivity at room temperature.'));
  });
});
