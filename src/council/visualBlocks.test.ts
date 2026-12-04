import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeDiagramLayout,
  parseCouncilChartSpec,
  parseCouncilDiagramSpec,
  sanitizeVisualBlocksInMarkdown,
} from './visualBlocks';

describe('visualBlocks parser, anti-slop validator & DAG layout', () => {
  it('parses valid source-grounded chart specs and rejects generic slop placeholders', () => {
    const good = parseCouncilChartSpec(
      JSON.stringify({
        type: 'grouped_bar',
        title: 'Global Data-Center Electricity Demand Trajectory',
        xKey: 'year',
        unit: 'TWh',
        series: [
          { key: 'base', label: 'IEA Base Case' },
          { key: 'high', label: 'AI High-Demand Case' },
        ],
        data: [
          { year: '2024', base: 415, high: 415 },
          { year: '2026', base: 620, high: 740 },
          { year: '2030', base: 945, high: 1200 },
        ],
        sourceIds: ['ev-1', 'ev-4'],
      }),
    );

    assert.ok(good.spec);
    assert.equal(good.spec.data.length, 3);
    assert.deepEqual(good.spec.sourceIds, ['ev-1', 'ev-4']);

    const slop = parseCouncilChartSpec(
      JSON.stringify({
        type: 'bar',
        title: 'Sample Data',
        xKey: 'label',
        series: [{ key: 'val', label: 'Series 1' }],
        data: [
          { label: 'Item 1', val: 10 },
          { label: 'Item 2', val: 20 },
        ],
      }),
    );
    assert.equal(slop.spec, null);
  });

  it('computes non-overlapping layered SVG coordinates for architecture diagrams', () => {
    const parsed = parseCouncilDiagramSpec(
      JSON.stringify({
        kind: 'architecture',
        title: '2026–2032 AI Power Delivery Bridge',
        direction: 'LR',
        nodes: [
          { id: 'queue', label: 'Interconnection Queue', metric: '5–7 yr wait', layer: 0, lane: 'Bottleneck', sourceIds: ['ev-2'] },
          { id: 'flex', label: 'Flexible Load Shedding', metric: '5% peak trim', layer: 1, lane: '2026–2029 Bridge', sourceIds: ['ev-4'] },
          { id: 'restarts', label: 'Nuclear Restarts & Gas', metric: '835 MW TMI-1', layer: 1, lane: '2026–2029 Bridge', sourceIds: ['ev-1'] },
          { id: 'smr', label: 'Commercial SMR Fleet', metric: 'Post-2030', layer: 2, lane: '2030+ Baseload', sourceIds: ['ev-3'] },
        ],
        edges: [
          { from: 'queue', to: 'flex', label: 'Bypass delay' },
          { from: 'queue', to: 'restarts', label: 'Firm PPAs' },
          { from: 'flex', to: 'smr', label: 'Bridge to firm' },
          { from: 'restarts', to: 'smr', label: 'Long-term scale' },
        ],
        sourceIds: ['ev-1', 'ev-2', 'ev-3', 'ev-4'],
      }),
    );

    assert.ok(parsed.spec);
    const layout = computeDiagramLayout(parsed.spec);
    assert.equal(layout.nodes.length, 4);
    assert.equal(layout.edges.length, 4);
    assert.equal(layout.layerHeaders.length, 3);

    // Assert zero pairwise bounding-box overlap between all nodes
    for (let i = 0; i < layout.nodes.length; i += 1) {
      for (let j = i + 1; j < layout.nodes.length; j += 1) {
        const a = layout.nodes[i];
        const b = layout.nodes[j];
        const overlapsX = a.x < b.x + b.width && a.x + a.width > b.x;
        const overlapsY = a.y < b.y + b.height && a.y + a.height > b.y;
        assert.equal(overlapsX && overlapsY, false, `Nodes ${a.node.id} and ${b.node.id} overlapped`);
      }
    }
  });

  it('sanitizes markdown by stripping ungrounded or malformed visual blocks while preserving valid ones', () => {
    const md = [
      '## Findings',
      '```council-chart',
      JSON.stringify({
        type: 'bar',
        title: 'Verified Grid Capacity',
        xKey: 'region',
        series: [{ key: 'gw', label: 'Queued GW' }],
        data: [
          { region: 'PJM', gw: 180 },
          { region: 'ERCOT', gw: 240 },
        ],
        sourceIds: ['ev-1'],
      }),
      '```',
      '```council-chart',
      JSON.stringify({
        type: 'bar',
        title: 'Hallucinated Chart Without Real Source',
        xKey: 'region',
        series: [{ key: 'gw', label: 'Queued GW' }],
        data: [
          { region: 'Alpha', gw: 10 },
          { region: 'Beta', gw: 20 },
        ],
        sourceIds: ['ev-999'],
      }),
      '```',
    ].join('\n');

    const res = sanitizeVisualBlocksInMarkdown(md, new Set(['ev-1', 'ev-2']));
    assert.equal(res.keptCharts, 1);
    assert.equal(res.droppedBlocks, 1);
    assert.ok(res.markdown.includes('Verified Grid Capacity'));
    assert.ok(!res.markdown.includes('Hallucinated Chart Without Real Source'));
  });

  it('validates grounded council-visual blocks and strips legacy mermaid blocks cleanly', () => {
    const validVisual = JSON.stringify({
      kind: 'reactflow',
      title: 'Grid Bottleneck Bridge',
      nodes: [
        { id: 'a', label: 'Queue 5–7 yr' },
        { id: 'b', label: 'Flexible Load' },
      ],
      edges: [{ source: 'a', target: 'b', label: 'Fast-track' }],
      sourceIds: ['ev-1', 'ev-2'],
    });

    const md = `## Architecture\n\n\`\`\`council-visual\n${validVisual}\n\`\`\`\n\n\`\`\`mermaid\nflowchart LR\n  A --> B\n\`\`\``;
    const res = sanitizeVisualBlocksInMarkdown(md, new Set(['ev-1', 'ev-2']));
    assert.equal(res.keptVisuals, 1);
    assert.equal(res.droppedBlocks, 1);
    assert.ok(res.markdown.includes('Grid Bottleneck Bridge'));
    assert.ok(!res.markdown.includes('```mermaid'));
  });
});
