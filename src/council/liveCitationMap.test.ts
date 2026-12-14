import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CslStyleId, EvidenceRecord } from './types';
import {
  CSL_STYLES,
  formatInlineCitationsInMarkdown,
  formatReportMarkdownWithCsl,
} from './cslFormatter';
import {
  buildLiveCitationIndex,
  formatLiveCitationGroup,
  isNumericCslStyle,
  scanManuscriptCitationOrder,
  toLiveCitationDisplayMap,
} from './liveCitationMap';

const EVIDENCE: EvidenceRecord[] = [
  {
    id: 'ev-1',
    provider: 'openalex',
    query: 'electrolytes',
    title: 'Sulfide Solid Electrolytes for Batteries',
    url: 'https://doi.org/10.1002/adma.202000751',
    retrievedBy: 'scout-1',
    retrievedAt: '2026-12-01T10:00:00Z',
    rawSnippet: 'Conductivity reaches 12 mS/cm.',
    extractedFacts: ['12 mS/cm'],
    doi: '10.1002/adma.202000751',
    authors: ['Jinghua Wu', 'Sufu Liu', 'Fudong Han'],
    venue: 'Advanced Materials',
    publicationYear: 2020,
  },
  {
    id: 'ev-2',
    provider: 'openalex',
    query: 'transformers',
    title: 'Attention Mechanisms at Scale',
    url: 'https://proceedings.neurips.cc/paper/2024',
    retrievedBy: 'scout-2',
    retrievedAt: '2026-12-01T10:01:00Z',
    rawSnippet: 'Evaluated across benchmarks.',
    extractedFacts: [],
    authors: ['Ari Brill', 'Elena Chen'],
    venue: 'Proceedings of NeurIPS Conference',
    publicationYear: 2024,
  },
  {
    id: 'ev-3',
    provider: 'google_search',
    query: 'grid demand',
    title: 'Global Electricity Demand Report 2026',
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
    title: 'Retracted Study',
    url: 'https://doi.org/10.1000/retracted',
    retrievedBy: 'scout-1',
    retrievedAt: '2026-12-01T10:03:00Z',
    rawSnippet: 'Retracted.',
    extractedFacts: [],
    isRetracted: true,
    publicationYear: 2021,
  },
  {
    id: 'ev-5',
    provider: 'openalex',
    query: 'uncited',
    title: 'Uncited Background Paper',
    url: 'https://doi.org/10.1000/uncited',
    retrievedBy: 'scout-1',
    retrievedAt: '2026-12-01T10:04:00Z',
    rawSnippet: 'Background context.',
    extractedFacts: [],
    authors: ['Clara Novak'],
    venue: 'Journal of Energy',
    publicationYear: 2025,
    vaultPageNumber: 14,
  },
];

const MANUSCRIPT = [
  '# Synthesis Report',
  '',
  'Opening finding cites [ev-3] first, then [ev-1, ev-2] together.',
  '',
  '```ts',
  'const ignored = "[ev-5]";',
  '```',
  '',
  'Later paragraph revisits [ev-3] and mentions retracted [ev-4].',
  '',
  '## Grounded Reference Ledger',
  '',
  '- [ev-5] Should not influence manuscript appearance order.',
].join('\n');

describe('liveCitationMap (live sequential CSL numbering parity with cslFormatter)', () => {
  it('scans manuscript citation order while skipping fenced code blocks and reference ledger', () => {
    const order = scanManuscriptCitationOrder(MANUSCRIPT);
    assert.deepEqual(order, ['ev-3', 'ev-1', 'ev-2', 'ev-4']);
  });

  it('matches formatInlineCitationsInMarkdown and formatReportMarkdownWithCsl across all 7 CSL styles', () => {
    const expectedSingleLabels: Record<CslStyleId, Record<string, string>> = {
      ieee: { 'ev-3': '[1]', 'ev-1': '[2]', 'ev-2': '[3]', 'ev-5': '[4]' },
      vancouver: { 'ev-3': '(1)', 'ev-1': '(2)', 'ev-2': '(3)', 'ev-5': '(4)' },
      nature: { 'ev-3': '^1', 'ev-1': '^2', 'ev-2': '^3', 'ev-5': '^4' },
      apa: {
        'ev-3': '(International Energy Agency, 2026)',
        'ev-1': '(Wu et al., 2020)',
        'ev-2': '(Brill & Chen, 2024)',
        'ev-5': '(Novak, 2025)',
      },
      harvard: {
        'ev-3': '(International Energy Agency, 2026)',
        'ev-1': '(Wu et al., 2020)',
        'ev-2': '(Brill and Chen, 2024)',
        'ev-5': '(Novak, 2025)',
      },
      chicago: {
        'ev-3': '(International Energy Agency 2026)',
        'ev-1': '(Wu et al. 2020)',
        'ev-2': '(Brill and Chen 2024)',
        'ev-5': '(Novak 2025)',
      },
      mla: {
        'ev-3': '(International Energy Agency)',
        'ev-1': '(Wu et al.)',
        'ev-2': '(Brill and Chen)',
        'ev-5': '(Novak 14)',
      },
    };

    for (const styleMeta of CSL_STYLES) {
      const style = styleMeta.id;
      const live = buildLiveCitationIndex(MANUSCRIPT, EVIDENCE, style);
      const stripped = MANUSCRIPT.replace(/\n##\s+Grounded Reference Ledger[\s\S]*$/i, '').trimEnd();
      const inlineExport = formatInlineCitationsInMarkdown(stripped, EVIDENCE, style);
      const fullExport = formatReportMarkdownWithCsl(MANUSCRIPT, EVIDENCE, style);

      assert.deepEqual(live.citedOrder, inlineExport.citedOrder);
      assert.deepEqual(live.citedOrder, fullExport.citedOrder);
      assert.deepEqual(live.referenceNumbers, inlineExport.referenceNumbers);
      assert.equal(live.getEntry('ev-4'), undefined);
      assert.equal(live.getEntry('ev-5')?.cited, false);
      assert.equal(live.getEntry('ev-3')?.cited, true);

      for (const [evId, expectedLabel] of Object.entries(expectedSingleLabels[style])) {
        assert.equal(live.getLabel(evId), expectedLabel);
      }

      if (isNumericCslStyle(style)) {
        for (const bibItem of fullExport.bibliography) {
          assert.equal(live.getNumber(bibItem.evidenceId), bibItem.index);
        }
      }
    }
  });

  it('formats multi-citation groups and builds LiveCitationContext display map', () => {
    const ieee = buildLiveCitationIndex(MANUSCRIPT, EVIDENCE, 'ieee');
    assert.equal(formatLiveCitationGroup(['ev-1', 'ev-2'], ieee, EVIDENCE), '[2, 3]');

    const apa = buildLiveCitationIndex(MANUSCRIPT, EVIDENCE, 'apa');
    assert.equal(
      formatLiveCitationGroup(['ev-1', 'ev-2'], apa, EVIDENCE),
      '(Wu et al., 2020; Brill & Chen, 2024)',
    );

    const displayMap = toLiveCitationDisplayMap(ieee);
    assert.deepEqual(displayMap.get('ev-3'), { displayLabel: '[1]', displayNumber: 1 });
    assert.deepEqual(displayMap.get('ev-1'), { displayLabel: '[2]', displayNumber: 2 });
    assert.equal(displayMap.has('ev-4'), false);
  });
});
