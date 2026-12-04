import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { markdownToTiptapHtml, tiptapJsonToMarkdown } from './markdownBridge';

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
        { type: 'councilFigure', attrs: { spec: '{"imageUrl":"https://example.org/a.png","caption":"Plate"}' } },
      ],
    });

    assert.ok(out.includes('```council-chart\n{"type":"bar","title":"Test"}\n```'));
    assert.ok(out.includes('```council-diagram\n{"kind":"flow","title":"Flow"}\n```'));
    assert.ok(out.includes('```council-figure\n{"imageUrl":"https://example.org/a.png","caption":"Plate"}\n```'));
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
      content: [
        { type: 'councilVisual', attrs: { spec: visualSpec } },
      ],
    });
    assert.ok(back.includes(`\`\`\`council-visual\n${visualSpec}\n\`\`\``));
  });
});
