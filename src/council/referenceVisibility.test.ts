import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  mergeManuscriptWithReferences,
  resolveExternalSourceUrl,
  splitManuscriptReferences,
  stripManuscriptReferences,
} from './referenceVisibility';

function build265ReferenceManuscript(): {
  body: string;
  references: string;
  full: string;
} {
  const body = [
    '# Comprehensive Solid-State Battery Monograph',
    '',
    '## 01. Executive Summary',
    'Sulfide solid electrolytes achieve 12.4 mS/cm ionic conductivity at 25 C [ev-1].',
    '',
    '| Chemistry | Conductivity | Stability |',
    '| --- | --- | --- |',
    '| Argyrodite | 12.4 mS/cm | High |',
    '| Garnet | 1.1 mS/cm | Very High |',
    '',
    '```council-visual',
    '{"kind":"echarts","title":"Conductivity","tabularData":{"columns":["Material","mS/cm"],"rows":[["Sulfide",12.4],["Garnet",1.1]]}}',
    '```',
    '',
    '## 02. Conclusion',
    'Dry-room manufacturing and interfacial coatings remain the critical bottlenecks [ev-265].',
  ].join('\n');

  const refEntries = Array.from(
    { length: 265 },
    (_, i) => `${i + 1}. Author ${i + 1} (2025). Study title number ${i + 1}. *Journal of Energy*, ${i + 1}, 1-12. https://doi.org/10.1000/ref-${i + 1}`,
  );
  const references = ['---', '', '## References', '', ...refEntries].join('\n');
  const full = `${body}\n\n${references}\n`;

  return { body, references: `${references}\n`, full };
}

describe('referenceVisibility', () => {
  it('splits and losslessly merges a 265-reference manuscript when editing body prose with references hidden', () => {
    const { body, references, full } = build265ReferenceManuscript();
    const split = splitManuscriptReferences(full);

    assert.equal(split.bodyMarkdown, body);
    assert.equal(split.referencesMarkdown, references);
    assert.equal(split.referencesHeading, '## References');
    assert.equal(split.referenceCount, 265);

    const roundTrip = mergeManuscriptWithReferences(split.bodyMarkdown, split.referencesMarkdown);
    assert.equal(roundTrip, full);

    const editedBody = split.bodyMarkdown.replace(
      'critical bottlenecks [ev-265].',
      'primary scaling bottlenecks across gigafactories [ev-265].',
    );
    const mergedAfterEdit = mergeManuscriptWithReferences(editedBody, split.referencesMarkdown);
    const reSplit = splitManuscriptReferences(mergedAfterEdit);

    assert.equal(reSplit.referenceCount, 265);
    assert.equal(reSplit.referencesMarkdown, references);
    assert.ok(reSplit.bodyMarkdown.includes('primary scaling bottlenecks across gigafactories'));
    assert.ok(mergedAfterEdit.includes('265. Author 265 (2025).'));
  });

  it('detects all supported trailing reference section headings and optional horizontal rules', () => {
    const headings = [
      '## References',
      '## Reference Ledger',
      '## Grounded Reference Ledger',
      '## Bibliography',
      '## Sources',
      '## Works Cited',
      '### References',
    ];

    for (const heading of headings) {
      const md = [
        '# Report Title',
        '',
        'Core analysis paragraph.',
        '',
        '---',
        '',
        heading,
        '',
        '- [ev-1] First grounded source',
        '- [ev-2] Second grounded source',
      ].join('\n');

      const split = splitManuscriptReferences(md);
      assert.equal(split.referencesHeading, heading);
      assert.equal(split.referenceCount, 2);
      assert.equal(split.bodyMarkdown, '# Report Title\n\nCore analysis paragraph.');
      assert.equal(stripManuscriptReferences(md), '# Report Title\n\nCore analysis paragraph.');
      assert.equal(mergeManuscriptWithReferences(split.bodyMarkdown, split.referencesMarkdown), md);
    }
  });

  it('does not split on fenced code blocks or non-trailing reference headings', () => {
    const md = [
      '# Technical Guide',
      '',
      '```markdown',
      '## References',
      '1. Example inside code block',
      '```',
      '',
      '### References',
      'Discussion of object references in memory.',
      '',
      '## 02. Next Section',
      'Final conclusions remain intact.',
    ].join('\n');

    const split = splitManuscriptReferences(md);
    assert.equal(split.referencesMarkdown, '');
    assert.equal(split.referencesHeading, '');
    assert.equal(split.referenceCount, 0);
    assert.equal(split.bodyMarkdown, md);
    assert.equal(stripManuscriptReferences(md), md);
  });

  it('counts plain-paragraph bibliography entries when list markers are absent', () => {
    const md = [
      '# Essay',
      '',
      'Main text body.',
      '',
      '## Works Cited',
      '',
      'Wu, J., & Han, F. (2021). Sulfide solid electrolytes. Nature Energy.',
      '',
      'Alvarez, E. (2023). Garnet oxide separators. Joule.',
    ].join('\n');

    const split = splitManuscriptReferences(md);
    assert.equal(split.referencesHeading, '## Works Cited');
    assert.equal(split.referenceCount, 2);
    assert.equal(split.bodyMarkdown, '# Essay\n\nMain text body.');
  });

  it('normalizes external URLs, www domains, and DOIs while blocking unsafe targets', () => {
    assert.equal(
      resolveExternalSourceUrl('https://nature.com/articles/s41560-025-001'),
      'https://nature.com/articles/s41560-025-001',
    );
    assert.equal(
      resolveExternalSourceUrl('www.energy.gov/report'),
      'https://www.energy.gov/report',
    );
    assert.equal(
      resolveExternalSourceUrl('', '10.1038/s41560-025-001'),
      'https://doi.org/10.1038/s41560-025-001',
    );
    assert.equal(
      resolveExternalSourceUrl('doi:10.1126/science.abc1234.'),
      'https://doi.org/10.1126/science.abc1234',
    );
    assert.equal(resolveExternalSourceUrl('javascript:alert(1)'), null);
    assert.equal(resolveExternalSourceUrl('http://127.0.0.1:3000/secret'), null);
  });
});
