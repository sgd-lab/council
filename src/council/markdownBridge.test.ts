import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import katex from 'katex';
import {
  markdownToTiptapHtml,
  normalizeChemAndLatex,
  tiptapJsonToMarkdown,
} from './markdownBridge';

describe('markdownBridge visual block round-trip', () => {
  it('upgrades legacy council-chart and council-diagram fenced blocks into unified council-visual HTML nodes', () => {
    const chartJson = JSON.stringify({
      type: 'bar',
      title: 'Regional Queue Wait',
      xKey: 'region',
      series: [{ key: 'yrs', label: 'Median Years' }],
      data: [
        { region: 'ERCOT', yrs: 2.6 },
        { region: 'PJM', yrs: 5.1 },
      ],
      sourceIds: ['ev-2'],
    });
    const diagramJson = JSON.stringify({
      kind: 'architecture',
      title: 'Bridge Architecture',
      nodes: [
        { id: 'a', label: 'Queue Delay' },
        { id: 'b', label: 'Flexible AI' },
        { id: 'c', label: 'SMR Fleet' },
      ],
      edges: [
        { from: 'a', to: 'b' },
        { from: 'b', to: 'c' },
      ],
      sourceIds: ['ev-2', 'ev-3'],
    });

    const md = `# Report\n\n\`\`\`council-chart\n${chartJson}\n\`\`\`\n\n\`\`\`council-diagram\n${diagramJson}\n\`\`\``;
    const html = markdownToTiptapHtml(md);

    const visualNodes = html.match(/data-type="council-visual"/g) ?? [];
    assert.equal(visualNodes.length, 2);
    assert.ok(!html.includes('<pre><code class="language-council-chart">'));
    assert.ok(!html.includes('<pre><code class="language-council-diagram">'));
  });

  it('serializes councilVisual and councilFigure Tiptap nodes back to fenced Markdown', () => {
    const out = tiptapJsonToMarkdown({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] },
        { type: 'councilVisual', attrs: { spec: '{"kind":"echarts","title":"Test"}' } },
        {
          type: 'councilFigure',
          attrs: { spec: '{"imageUrl":"https://example.org/a.png","caption":"Plate"}' },
        },
      ],
    });

    assert.ok(out.includes('```council-visual\n{"kind":"echarts","title":"Test"}\n```'));
    assert.ok(
      out.includes('```council-figure\n{"imageUrl":"https://example.org/a.png","caption":"Plate"}\n```'),
    );
  });

  it('round-trips council-visual fenced blocks cleanly between Markdown and Tiptap JSON', () => {
    const visualSpec = JSON.stringify({
      kind: 'markmap',
      title: 'SMR Regulatory Taxonomy',
      markdown: '# SMR Paths\n## US NRC\n- Part 53\n## Europe\n- Rolls-Royce SMR',
      sourceIds: ['ev-1'],
    });
    const html = markdownToTiptapHtml(`# Study\n\n\`\`\`council-visual\n${visualSpec}\n\`\`\``);
    assert.ok(html.includes('data-type="council-visual"'));
    assert.ok(!html.includes('<pre><code class="language-council-visual">'));

    const back = tiptapJsonToMarkdown({
      type: 'doc',
      content: [{ type: 'councilVisual', attrs: { spec: visualSpec } }],
    });
    assert.ok(back.includes(`\`\`\`council-visual\n${visualSpec}\n\`\`\``));
  });
});

describe('markdownBridge math, chemistry, and callout round-trip', () => {
  it('parses the exact single-line chemistry block equation into reportBlockMath HTML', () => {
    const eq = '\\mathrm{Li_2S + H_2O \\rightarrow 2\\,LiOH + H_2S\\uparrow}';
    const md = `Hydrolysis reaction:\n\n$$${eq}$$`;
    const html = markdownToTiptapHtml(md);

    assert.ok(html.includes('data-report-block-math="true"'));
    assert.ok(html.includes(`data-latex="${eq}"`));
    assert.ok(!html.includes('<p>$$'));
  });

  it('parses multi-line $$...$$, \\[...\\], and fenced math/latex blocks', () => {
    const md = [
      '$$',
      '\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}',
      '$$',
      '',
      '\\[',
      'a^2 + b^2 = c^2',
      '\\]',
      '',
      '```math',
      '\\nabla \\cdot \\mathbf{E} = \\frac{\\rho}{\\varepsilon_0}',
      '```',
    ].join('\n');

    const html = markdownToTiptapHtml(md);
    const matches = html.match(/data-report-block-math="true"/g) ?? [];
    assert.equal(matches.length, 3);
    assert.ok(!html.includes('<pre><code class="language-math">'));
  });

  it('parses inline $...$ and \\(...\\) math while guarding currency values', () => {
    const md =
      'Energy $E = mc^2$ and momentum \\(p = mv\\) cost $15 credits, $100M capex, $45/MWh, $1.5B total, or $10 to $20 per unit.';
    const html = markdownToTiptapHtml(md);

    assert.ok(html.includes('data-report-inline-math="true" data-latex="E = mc^2"'));
    assert.ok(html.includes('data-report-inline-math="true" data-latex="p = mv"'));

    // Currency strings MUST remain plain text, NOT inline math nodes
    const inlineMathMatches = html.match(/data-report-inline-math="true"/g) ?? [];
    assert.equal(inlineMathMatches.length, 2);
    assert.ok(html.includes('$15 credits'));
    assert.ok(html.includes('$100M capex'));
    assert.ok(html.includes('$45/MWh'));
    assert.ok(html.includes('$1.5B total'));
    assert.ok(html.includes('$10 to $20'));
  });

  it('normalizes \\ce{...} chemistry macros and nested delimiters for KaTeX', () => {
    assert.equal(
      normalizeChemAndLatex('$$\\ce{Li2S + H2O -> 2 LiOH + H2S}$$'),
      '\\mathrm{Li_2S + H_2O \\rightarrow 2 LiOH + H_2S}',
    );
    assert.equal(normalizeChemAndLatex('\\ce{H2O}'), '\\mathrm{H_2O}');
    assert.equal(normalizeChemAndLatex('\\[E = mc^2\\]'), 'E = mc^2');

    // Verify KaTeX renders both the exact user screenshot equation and normalized \ce{...} with zero errors
    const userEq = '\\mathrm{Li_2S + H_2O \\rightarrow 2\\,LiOH + H_2S\\uparrow}';
    const renderedUser = katex.renderToString(normalizeChemAndLatex(userEq), {
      displayMode: true,
      throwOnError: true,
    });
    assert.ok(renderedUser.includes('class="katex-display"'));

    const renderedCe = katex.renderToString(
      normalizeChemAndLatex('\\ce{Li2S + H2O -> 2 LiOH + H2S}'),
      { displayMode: true, throwOnError: true },
    );
    assert.ok(renderedCe.includes('class="katex-display"'));
  });

  it('parses GitHub/archival callouts and round-trips math + callouts from Tiptap JSON to Markdown', () => {
    const md = [
      '> [!IMPORTANT]',
      '> Solid-state sulfide electrolytes hydrolyze rapidly on moisture exposure.',
      '',
      '> [!WARNING]',
      '> Toxic H2S gas evolves above 10 ppm.',
    ].join('\n');

    const html = markdownToTiptapHtml(md);
    assert.ok(html.includes('data-callout="important" data-callout-title="Important"'));
    assert.ok(html.includes('data-callout="warning" data-callout-title="Warning"'));

    const roundTripped = tiptapJsonToMarkdown({
      type: 'doc',
      content: [
        {
          type: 'blockquote',
          attrs: { callout: 'important', calloutTitle: 'Important' },
          content: [
            {
              type: 'paragraph',
              content: [{ type: 'text', text: 'Key takeaway with ' }, { type: 'reportInlineMath', attrs: { latex: 'E = mc^2' } }],
            },
          ],
        },
        {
          type: 'reportBlockMath',
          attrs: { latex: '\\mathrm{Li_2S + H_2O \\rightarrow 2\\,LiOH + H_2S\\uparrow}' },
        },
      ],
    });

    assert.equal(
      roundTripped,
      [
        '> [!IMPORTANT]',
        '> Key takeaway with $E = mc^2$',
        '',
        '$$\\mathrm{Li_2S + H_2O \\rightarrow 2\\,LiOH + H_2S\\uparrow}$$',
      ].join('\n'),
    );
  });
});

describe('markdownBridge Phase 0 crash safety & Markdown fidelity', () => {
  it('supports H1-H6 headings and #tag lines without infinite looping', () => {
    const md = [
      '#### Level Four Heading',
      '##### Level Five Heading',
      '###### Level Six Heading',
      '',
      '#research-tag starts a paragraph cleanly.',
      '#######not-a-heading also terminates safely.',
    ].join('\n');

    const html = markdownToTiptapHtml(md);
    assert.ok(html.includes('<h4>Level Four Heading</h4>'));
    assert.ok(html.includes('<h5>Level Five Heading</h5>'));
    assert.ok(html.includes('<h6>Level Six Heading</h6>'));
    assert.ok(html.includes('<p>#research-tag starts a paragraph cleanly. #######not-a-heading also terminates safely.</p>'));

    const back = tiptapJsonToMarkdown({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 4 }, content: [{ type: 'text', text: 'Level Four' }] },
        { type: 'heading', attrs: { level: 5 }, content: [{ type: 'text', text: 'Level Five' }] },
        { type: 'heading', attrs: { level: 6 }, content: [{ type: 'text', text: 'Level Six' }] },
      ],
    });
    assert.equal(back, '#### Level Four\n\n##### Level Five\n\n###### Level Six');
  });

  it('parses multi-citations like [ev-1, ev-2] into adjacent inline citation nodes', () => {
    const html = markdownToTiptapHtml('Multiple sources agree [ev-1, ev-2, ev-12] on the cost curve.');
    assert.ok(
      html.includes(
        '<span data-type="evidence-citation" data-ev-id="ev-1"></span>' +
          '<span data-type="evidence-citation" data-ev-id="ev-2"></span>' +
          '<span data-type="evidence-citation" data-ev-id="ev-12"></span>',
      ),
    );
    assert.ok(!html.includes('[ev-1, ev-2'));
  });

  it('preserves nested list indentation, strikethrough, and standard Markdown images on round-trip', () => {
    const md = [
      '- Top bullet with ~~deprecated claim~~',
      '  - Nested bullet',
      '    1. Deep ordered one',
      '    2. Deep ordered two',
      '- Second top bullet',
      '',
      '![Grid queue curve](https://example.org/queue.png)',
    ].join('\n');

    const html = markdownToTiptapHtml(md);
    assert.ok(html.includes('<s>deprecated claim</s>'));
    assert.ok(html.includes('<ul><li><p>Top bullet with <s>deprecated claim</s></p><ul><li><p>Nested bullet</p><ol><li><p>Deep ordered one</p></li><li><p>Deep ordered two</p></li></ol></li></ul></li><li><p>Second top bullet</p></li></ul>'));
    assert.ok(html.includes('<img src="https://example.org/queue.png" alt="Grid queue curve" />'));

    const unsafeHtml = markdownToTiptapHtml('![Bad](javascript:alert(1))');
    assert.ok(!unsafeHtml.includes('javascript:'));

    const roundTripped = tiptapJsonToMarkdown({
      type: 'doc',
      content: [
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [
                {
                  type: 'paragraph',
                  content: [
                    { type: 'text', text: 'Top bullet with ' },
                    { type: 'text', text: 'deprecated claim', marks: [{ type: 'strike' }] },
                  ],
                },
                {
                  type: 'bulletList',
                  content: [
                    {
                      type: 'listItem',
                      content: [
                        { type: 'paragraph', content: [{ type: 'text', text: 'Nested bullet' }] },
                        {
                          type: 'orderedList',
                          content: [
                            {
                              type: 'listItem',
                              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Deep ordered one' }] }],
                            },
                            {
                              type: 'listItem',
                              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Deep ordered two' }] }],
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Second top bullet' }] }],
            },
          ],
        },
        {
          type: 'paragraph',
          content: [
            {
              type: 'image',
              attrs: { src: 'https://example.org/queue.png', alt: 'Grid queue curve' },
            },
          ],
        },
      ],
    });

    assert.equal(roundTripped, md);
  });
});

describe('markdownBridge leaked visual blocks and protocol leak regressions', () => {
  it('converts bare unfenced Screenshot 1 council-visual payload without KaTeX or citation corruption', () => {
    const screenshot1Md = [
      '## Solid-State Pack Economics',
      '',
      'council-visual { "kind": "echarts", "title": "Solid-State Pack $/kWh Cost Trajectory", "unit": "$/kWh", "note": "Projected pack cost reaches $54.63/kWh [ev-10] compared to liquid baseline [ev-8] at $98/kWh.", "xAxis": { "type": "category", "data": ["2025", "2028", "2030"] }, "yAxis": { "type": "value" }, "series": [{ "name": "Liquid Li-ion", "type": "line", "data": [115, 98, 86] }, { "name": "Solid-State Target", "type": "line", "data": [180, 92, 54.63], "dash": "dash" }], "sourceIds": ["ev-10", "ev-8"] }',
      '',
      'Outside prose still renders $E = mc^2$ and [ev-10] normally.',
    ].join('\n');

    const html = markdownToTiptapHtml(screenshot1Md);
    const visualMatches = html.match(/<div data-type="council-visual" data-spec="([^"]+)"><\/div>/g) ?? [];
    assert.equal(visualMatches.length, 1);
    assert.ok(!html.includes('<p>council-visual'));

    const specMatch = html.match(/data-type="council-visual" data-spec="([^"]+)"/);
    assert.ok(specMatch);
    const decodedSpec = specMatch[1]
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');

    assert.ok(!decodedSpec.includes('data-report-inline-math'));
    assert.ok(!decodedSpec.includes('data-type="evidence-citation"'));
    assert.ok(decodedSpec.includes('$54.63/kWh [ev-10]'));
    assert.ok(decodedSpec.includes('[ev-8]'));

    assert.ok(html.includes('data-report-inline-math="true" data-latex="E = mc^2"'));
    assert.ok(html.includes('<span data-type="evidence-citation" data-ev-id="ev-10"></span>'));
  });

  it('converts plain-fenced Screenshot 3 council-visual block into council-visual node instead of pre/code', () => {
    const screenshot3Md = [
      '## Market Share Breakdown',
      '',
      '```',
      'council-visual',
      '{',
      '  "kind": "echarts",',
      '  "title": "Solid-State Electrolyte Patent Share (2025)",',
      '  "unit": "%",',
      '  "option": {',
      '    "xAxis": { "type": "category", "data": ["Sulfide", "Oxide", "Polymer"] },',
      '    "yAxis": { "type": "value" },',
      '    "series": [{ "name": "Share", "type": "bar", "data": [52, 31, 17] }]',
      '  },',
      '  "sourceIds": ["ev-4"]',
      '}',
      '```',
    ].join('\n');

    const html = markdownToTiptapHtml(screenshot3Md);
    assert.ok(html.includes('<div data-type="council-visual" data-spec="'));
    assert.ok(!html.includes('<pre'));
    assert.ok(!html.includes('<code'));
  });

  it('strips leaked tool calls from report markdown while keeping normal code blocks intact', () => {
    const md = [
      '<tool_call>{"tool":"search","arguments":{"q":"test"}}</tool_call>',
      '## Verified Findings',
      '',
      '```python',
      'def pack_cost(kwh):',
      '    return kwh * 54.63',
      '```',
      '',
      '<think>should not appear</think>',
      'Verified result [ev-1].',
    ].join('\n');

    const html = markdownToTiptapHtml(md);
    assert.ok(!html.includes('tool_call'));
    assert.ok(!html.includes('should not appear'));
    assert.ok(html.includes('<code class="language-python"'));
    assert.ok(html.includes('data-ev-id="ev-1"'));
  });

  it('auto-links bare URLs and doi identifiers in references with target=_blank', () => {
    const md = [
      '## References',
      '',
      '1. Author A (2026). Grid study. https://example.org/reports/grid-2026.',
      '2. Author B (2025). Battery paper. doi:10.1038/s41560-025-001.',
    ].join('\n');

    const html = markdownToTiptapHtml(md);
    assert.ok(
      html.includes(
        '<a href="https://example.org/reports/grid-2026" target="_blank" rel="noopener noreferrer">https://example.org/reports/grid-2026</a>.',
      ),
    );
    assert.ok(
      html.includes(
        '<a href="https://doi.org/10.1038/s41560-025-001" target="_blank" rel="noopener noreferrer">doi:10.1038/s41560-025-001</a>.',
      ),
    );
  });

  it('handles sticky-regex edge cases: h/H/d/D prose, balanced URL parens, escaped dollar, unclosed delimiters, and HTML entities', () => {
    const md =
      'Hardware & Data <test> "quoted" with \\$50 and https://en.wikipedia.org/wiki/Lithium_(battery). plus DOI:10.1002/adma.202000751; and unclosed *star [bracket **bold *nested* `code` [ev-2]**.';
    const html = markdownToTiptapHtml(md);

    assert.ok(html.includes('Hardware &amp; Data &lt;test&gt; &quot;quoted&quot; with $50'));
    assert.ok(
      html.includes(
        '<a href="https://en.wikipedia.org/wiki/Lithium_(battery)" target="_blank" rel="noopener noreferrer">https://en.wikipedia.org/wiki/Lithium_(battery)</a>.',
      ),
    );
    assert.ok(
      html.includes(
        '<a href="https://doi.org/10.1002/adma.202000751" target="_blank" rel="noopener noreferrer">doi:10.1002/adma.202000751</a>;',
      ),
    );
    assert.ok(
      html.includes(
        '<strong>bold <em>nested</em> <code>code</code> <span data-type="evidence-citation" data-ev-id="ev-2"></span></strong>',
      ),
    );
  });
});

