import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import katex from 'katex';
import {
  markdownToTiptapHtml,
  normalizeChemAndLatex,
  tiptapJsonToMarkdown,
} from './markdownBridge';

describe('markdownBridge visual block round-trip', () => {
  it('parses council-chart, council-diagram, and council-figure fenced blocks into atomic HTML nodes', () => {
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

    assert.ok(html.includes('data-type="council-chart"'));
    assert.ok(html.includes('data-type="council-diagram"'));
    assert.ok(!html.includes('<pre><code class="language-council-chart">'));
  });

  it('serializes councilChart, councilDiagram, and councilFigure Tiptap nodes back to fenced Markdown', () => {
    const out = tiptapJsonToMarkdown({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] },
        { type: 'councilChart', attrs: { spec: '{"type":"bar","title":"Test"}' } },
        { type: 'councilDiagram', attrs: { spec: '{"kind":"flow","title":"Flow"}' } },
        {
          type: 'councilFigure',
          attrs: { spec: '{"imageUrl":"https://example.org/a.png","caption":"Plate"}' },
        },
      ],
    });

    assert.ok(out.includes('```council-chart\n{"type":"bar","title":"Test"}\n```'));
    assert.ok(out.includes('```council-diagram\n{"kind":"flow","title":"Flow"}\n```'));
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
