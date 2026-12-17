import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildReportToc, stripInlineMarkdownForHeading } from './reportToc';

describe('reportToc (Archival Vernier hierarchical TOC)', () => {
  it('parses nested H1-H4 headings, ignores fenced code blocks, and deduplicates slugs', () => {
    const md = [
      '# Main **Report** Title',
      'Intro text with [ev-1] citation.',
      '## 1. Grid Bottlenecks',
      'Substantial analysis across regions [ev-1] and [ev-2].',
      '### Regional Queues',
      'Queue details [ev-2].',
      '```markdown',
      '## Not A Real Heading',
      '### Also Ignored',
      '```',
      '#### ERCOT vs PJM',
      'Comparison details.',
      '## Summary',
      'First summary.',
      '## Summary',
      'Second summary with duplicate title.',
    ].join('\n');

    const verdicts = new Map<string, 'verified' | 'unsupported'>([
      ['ev-1', 'verified'],
      ['ev-2', 'verified'],
    ]);

    const toc = buildReportToc(md, { verdictMap: verdicts, referencesCount: 2 });

    // No fenced code headings included
    assert.equal(toc.flat.some((n) => n.text.includes('Not A Real Heading')), false);

    // Top-level H1 + synthetic References node
    assert.equal(toc.tree.length, 2);
    assert.equal(toc.tree[0].text, 'Main Report Title');
    assert.equal(toc.tree[0].id, 'toc-main-report-title');
    assert.equal(toc.tree[0].children.length, 3); // Grid Bottlenecks, Summary, Summary (2)

    const grid = toc.tree[0].children[0];
    assert.equal(grid.text, '1. Grid Bottlenecks');
    assert.equal(grid.citationCount, 2);
    assert.equal(grid.verifiedCount, 2);
    assert.equal(grid.children.length, 1);

    const queues = grid.children[0];
    assert.equal(queues.text, 'Regional Queues');
    assert.equal(queues.parentId, grid.id);
    assert.equal(queues.children.length, 1);
    assert.equal(queues.children[0].level, 4);
    assert.equal(queues.children[0].text, 'ERCOT vs PJM');

    // Duplicate heading slugs are deduplicated cleanly
    assert.equal(toc.tree[0].children[1].id, 'toc-summary');
    assert.equal(toc.tree[0].children[2].id, 'toc-summary-2');

    // Synthetic references node appended
    const refs = toc.tree[1];
    assert.equal(refs.id, 'report-references-dossier');
    assert.equal(refs.isReferences, true);
    assert.equal(refs.citationCount, 2);
  });

  it('strips inline markdown links, code, and emphasis cleanly', () => {
    assert.equal(
      stripInlineMarkdownForHeading('**Phase 2**: `ECharts` & [Provenance](https://example.com) ##'),
      'Phase 2: ECharts & Provenance',
    );
  });
});
