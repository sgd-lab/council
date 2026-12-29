import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { EvidenceRecord, ThesisExportOptions, ThesisFrontmatter } from '../../src/council/types.ts';
import {
  clearThesisCompilerCache,
  compileWholeThesisArtifact,
  compileWholeThesisBundle,
  computeThesisContentHash,
  safeThesisSlug,
  toThesisPreflightSummary,
  type ThesisChapterInput,
} from './thesisCompiler.ts';
import { formatCitedQuoteAsManuscriptAction } from '../../src/components/app/workspaceNavigation.ts';

function makeEvidence(
  overrides: Partial<EvidenceRecord> & { id: string; title: string },
): EvidenceRecord {
  return {
    id: overrides.id,
    provider: overrides.provider ?? 'vault_rag',
    query: overrides.query ?? overrides.title,
    title: overrides.title,
    url: overrides.url ?? `https://example.org/${overrides.id}`,
    rawSnippet: overrides.rawSnippet ?? 'Representative empirical finding.',
    extractedFacts: overrides.extractedFacts ?? ['Representative empirical finding.'],
    retrievedBy: overrides.retrievedBy ?? 'library',
    retrievedAt: overrides.retrievedAt ?? '2026-01-01T00:00:00.000Z',
    authors: overrides.authors ?? ['Ada Lovelace'],
    publicationYear: overrides.publicationYear ?? 2024,
    venue: overrides.venue ?? 'Journal of Computational Research',
    doi: overrides.doi,
    arxivId: overrides.arxivId,
    pmid: overrides.pmid,
    vaultDocId: overrides.vaultDocId,
  };
}

function buildTwoChapterFixture(): ThesisChapterInput[] {
  const sharedPaperCh1 = makeEvidence({
    id: 'ev-1',
    title: 'Grid Storage Economics at Scale',
    authors: ['Elena Vance', 'Marcus Chen'],
    publicationYear: 2024,
    doi: '10.1000/grid.2024.01',
    vaultDocId: 'doc-shared-grid',
  });
  const ch1Unique = makeEvidence({
    id: 'ev-2',
    title: 'Municipal Demand Response Benchmarks',
    authors: ['Priya Patel'],
    publicationYear: 2023,
    doi: '10.1000/demand.2023.09',
  });

  // Chapter 2 re-uses local IDs ev-1 and ev-2, where ev-1 is a DIFFERENT paper
  // and ev-2 is the SAME shared paper (same DOI & vaultDocId, different casing).
  const ch2Unique = makeEvidence({
    id: 'ev-1',
    title: 'Cross-Border HVDC Interconnection Policy',
    authors: ['Henrik Lindholm'],
    publicationYear: 2025,
    doi: '10.1000/hvdc.2025.04',
  });
  const sharedPaperCh2 = makeEvidence({
    id: 'ev-2',
    title: 'Grid Storage Economics at Scale',
    authors: ['Elena Vance', 'Marcus Chen'],
    publicationYear: 2024,
    doi: 'https://doi.org/10.1000/GRID.2024.01',
    vaultDocId: 'doc-shared-grid',
  });

  return [
    {
      chapterId: 'ch-1',
      sessionId: 'sess-1',
      title: 'Introduction & Background',
      markdown: [
        '# Introduction & Background',
        '',
        '## Research Context',
        'Decarbonizing urban grids requires flexible storage [ev-1] alongside demand response [ev-2].',
        '',
        '```ts',
        '// Fenced code citations like [ev-1] must never be rewritten',
        'const sample = "[ev-1, ev-2]";',
        '```',
        '',
        'Figure 1: Load curve baseline.',
        '',
        '## References',
        '- Old per-chapter reference entry that must be stripped.',
      ].join('\n'),
      evidence: [sharedPaperCh1, ch1Unique],
    },
    {
      chapterId: 'ch-2',
      sessionId: 'sess-2',
      title: 'Transmission & Market Design',
      markdown: [
        '# Transmission & Market Design',
        '',
        '## Interconnection Governance',
        'HVDC corridors expand balancing zones [ev-1] and reinforce storage economics [ev-1, ev-2].',
        '',
        '### Cost Allocation',
        'Table 1: Regional tariff comparison.',
        '',
        '| Region | Tariff |',
        '| --- | --- |',
        '| North | 42 |',
        '| South | 38 |',
        '',
        '## Works Cited',
        '- Another per-chapter bibliography block to strip.',
      ].join('\n'),
      evidence: [ch2Unique, sharedPaperCh2],
    },
  ];
}

const DEFAULT_OPTIONS: ThesisExportOptions = {
  format: 'md',
  cslStyle: 'apa',
  includeTitlePage: true,
  includeTableOfContents: true,
  numberChapters: true,
  numberSections: true,
  includeBibliography: true,
  pageBreakBetweenChapters: true,
};

describe('Whole-Thesis Multi-Chapter Compiler', () => {
  beforeEach(() => {
    clearThesisCompilerCache();
  });

  it('deduplicates overlapping references across chapters and remaps colliding local ev-IDs cleanly', () => {
    const chapters = buildTwoChapterFixture();
    const frontmatter: ThesisFrontmatter = {
      title: 'Governing Decarbonization Across Municipal Energy Grids',
      subtitle: 'A Multi-Chapter Empirical Study',
      author: 'Dr. Jordan Rivera',
      institution: 'Polytechnic Institute of Zurich',
      department: 'Department of Energy Systems',
      degree: 'Doctor of Sciences',
      date: 'May 2026',
      abstract: 'This dissertation examines storage and HVDC governance.',
    };

    const bundle = compileWholeThesisBundle(frontmatter, chapters, DEFAULT_OPTIONS);

    assert.equal(bundle.chapters.length, 2);
    // 4 raw evidence entries across 2 chapters, 1 duplicate shared paper -> 3 unique
    assert.equal(bundle.unifiedEvidence.length, 3);
    assert.equal(bundle.deduplicatedCount, 1);
    assert.equal(bundle.uniqueCitationCount, 3);

    // Chapter 1: ev-1 -> ev-1 (shared), ev-2 -> ev-2 (demand response)
    assert.match(bundle.chapters[0].remappedMarkdown, /\[ev-1\] alongside demand response \[ev-2\]/);
    // Chapter 2: ev-1 -> ev-3 (HVDC unique), ev-2 -> ev-1 (shared paper deduplicated!)
    assert.match(bundle.chapters[1].remappedMarkdown, /zones \[ev-3\] and reinforce storage economics \[ev-3, ev-1\]/);

    // Verify fenced code block in Chapter 1 was preserved verbatim
    assert.match(bundle.chapters[0].remappedMarkdown, /const sample = "\[ev-1, ev-2\]";/);
    // Verify per-chapter trailing References/Works Cited sections were stripped
    assert.doesNotMatch(bundle.chapters[0].remappedMarkdown, /Old per-chapter reference entry/);
    assert.doesNotMatch(bundle.chapters[1].remappedMarkdown, /Another per-chapter bibliography block/);
    // Verify duplicate leading H1 matching chapter title was stripped
    assert.doesNotMatch(bundle.chapters[0].remappedMarkdown, /^# Introduction & Background/m);
    // Verify sequential section numbering
    assert.match(bundle.chapters[0].remappedMarkdown, /## 1\.1 Research Context/);
    assert.match(bundle.chapters[1].remappedMarkdown, /## 2\.1 Interconnection Governance/);
    assert.match(bundle.chapters[1].remappedMarkdown, /### 2\.1\.1 Cost Allocation/);
    // Verify figure & table detection
    assert.equal(bundle.totalFigureCount, 1);
    assert.equal(bundle.totalTableCount, 1);

    const preflight = toThesisPreflightSummary(bundle);
    assert.equal(preflight.chapterCount, 2);
    assert.equal(preflight.uniqueCitationCount, 3);
    assert.equal(preflight.deduplicatedCount, 1);
    assert.ok(preflight.totalWordCount > 25);
  });

  it('compiles all four output formats (.docx, .tex, .typ, .md) with valid structure and unified bibliography', async () => {
    const chapters = buildTwoChapterFixture();
    const frontmatter: ThesisFrontmatter = {
      title: 'Governing Decarbonization Across Municipal Energy Grids',
      author: 'Jordan Rivera',
      institution: 'ETH Zurich',
      date: '2026',
      abstract: 'Abstract text explaining the multi-chapter study.',
    };

    const docxArtifact = await compileWholeThesisArtifact(frontmatter, chapters, {
      ...DEFAULT_OPTIONS,
      format: 'docx',
      cslStyle: 'apa',
    });
    assert.equal(docxArtifact.format, 'docx');
    assert.ok(docxArtifact.filename.endsWith('.docx'));
    assert.ok(Buffer.isBuffer(docxArtifact.buffer));
    // OOXML .docx is a ZIP archive beginning with PK\x03\x04
    assert.equal(docxArtifact.buffer[0], 0x50);
    assert.equal(docxArtifact.buffer[1], 0x4b);
    assert.equal(docxArtifact.buffer[2], 0x03);
    assert.equal(docxArtifact.buffer[3], 0x04);
    assert.ok(docxArtifact.buffer.byteLength > 2000);

    const texArtifact = await compileWholeThesisArtifact(frontmatter, chapters, {
      ...DEFAULT_OPTIONS,
      format: 'tex',
      cslStyle: 'ieee',
    });
    const tex = texArtifact.buffer.toString('utf8');
    assert.match(tex, /\\documentclass\[12pt,oneside\]\{report\}/);
    assert.match(tex, /\\maketitle/);
    assert.match(tex, /\\tableofcontents/);
    assert.match(tex, /\\chapter\{Introduction \\& Background\}/);
    assert.match(tex, /\\begin\{thebibliography\}/);
    assert.match(tex, /\\cite\{ev-3,ev-1\}/);

    const typArtifact = await compileWholeThesisArtifact(frontmatter, chapters, {
      ...DEFAULT_OPTIONS,
      format: 'typ',
      cslStyle: 'chicago',
    });
    const typ = typArtifact.buffer.toString('utf8');
    assert.match(typ, /#outline\(title: \[Table of Contents\]/);
    assert.match(typ, /= Chapter 1: Introduction & Background/);
    assert.match(typ, /= (?:References|Bibliography)/);

    const mdArtifact = await compileWholeThesisArtifact(frontmatter, chapters, {
      ...DEFAULT_OPTIONS,
      format: 'md',
      cslStyle: 'apa',
    });
    const md = mdArtifact.buffer.toString('utf8');
    assert.match(md, /# Governing Decarbonization Across Municipal Energy Grids/);
    assert.match(md, /## Table of Contents/);
    assert.match(md, /# Chapter 1: Introduction & Background/);
    assert.match(md, /# References/);
    assert.match(md, /Grid Storage Economics at Scale/);
    assert.match(md, /Cross-Border HVDC Interconnection Policy/);
  });

  it('produces deterministic SHA-256 content hashes and safe file slugs', () => {
    const chapters = buildTwoChapterFixture();
    const frontmatter: ThesisFrontmatter = { title: 'My Thesis: 2026 / Final!' };
    const options: ThesisExportOptions = {
      ...DEFAULT_OPTIONS,
      format: 'docx',
    };

    const h1 = computeThesisContentHash(frontmatter, chapters, options);
    const h2 = computeThesisContentHash(frontmatter, chapters, options);
    assert.equal(h1, h2);
    assert.equal(h1.length, 64);

    const hChanged = computeThesisContentHash({ title: 'Different Title' }, chapters, options);
    assert.notEqual(h1, hChanged);

    assert.equal(safeThesisSlug('My Thesis: 2026 / Final!'), 'my-thesis-2026-final');
    assert.equal(safeThesisSlug('   !!!   '), 'thesis-manuscript');
  });

  it('warns cleanly when a chapter has an empty draft', () => {
    const bundle = compileWholeThesisBundle(
      { title: 'Draft Thesis' },
      [
        {
          chapterId: 'empty-1',
          sessionId: 'sess-empty',
          title: 'Future Work',
          markdown: '   ',
          evidence: [],
        },
      ],
      DEFAULT_OPTIONS,
    );
    const preflight = toThesisPreflightSummary(bundle);
    assert.equal(preflight.warnings.length, 1);
    assert.match(preflight.warnings[0]!, /no body text|empty/i);
  });
});

describe('Send to Draft quote and paraphrase formatting', () => {
  it('formats short direct quotes inline with exact page number and live [ev-X] citation', () => {
    const action = formatCitedQuoteAsManuscriptAction({
      docId: 'doc-1',
      title: 'Grid Storage Economics',
      page: 14,
      quote: 'Battery duration beyond eight hours reduces curtailment by 34%.',
      evidenceId: 'ev-4',
      mode: 'quote',
    });

    assert.equal(action.mode, 'insert');
    assert.equal(
      action.content,
      '“Battery duration beyond eight hours reduces curtailment by 34%.” (p. 14) [ev-4]',
    );
  });

  it('formats long direct quotes (>180 chars) as a markdown blockquote with page number and [ev-X]', () => {
    const longQuote =
      'Across twenty-four European metropolitan distribution grids, pairing four-hour lithium iron phosphate storage with dynamic time-of-use pricing lowered peak transformer loading by nearly one third while maintaining reliability targets throughout winter peaks.';
    const action = formatCitedQuoteAsManuscriptAction({
      docId: 'doc-2',
      title: 'Urban Distribution Flexibility',
      page: 7,
      quote: longQuote,
      evidenceId: 'ev-9',
      mode: 'quote',
    });

    assert.ok(action.content.startsWith('> “'));
    assert.ok(action.content.includes('(p. 7) [ev-9]'));
  });

  it('formats paraphrase mode as a clean page-anchored citation without repeating raw quote text', () => {
    const action = formatCitedQuoteAsManuscriptAction({
      docId: 'doc-3',
      title: 'Policy Synthesis',
      page: 22,
      quote: 'Some selected passage',
      evidenceId: 'ev-2',
      mode: 'paraphrase',
    });

    assert.equal(action.content, '(p. 22) [ev-2]');
  });
});
