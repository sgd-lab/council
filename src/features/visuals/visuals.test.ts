import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  compileMathExpression,
  evaluateMathExpression,
  isSafeMathExpression,
} from './safeMath';
import {
  adaptLegacyChartToECharts,
  adaptLegacyDiagramToReactFlow,
  assertSafePureJson,
  buildPrismaFlowSpec,
  parseVisualArtifactSpec,
  repairVisualSpecLocally,
} from './schemas';
import {
  CORE_VISUAL_KINDS,
  isOptionalHeavyEngine,
  OPTIONAL_HEAVY_VISUAL_KINDS,
} from './registry';
import { computeFallbackLayeredLayout } from './elkLayout';
import { buildVisualPlannerPrompt } from './plannerPrompt';
import { sanitizeVisualBlocksInMarkdown } from '../../council/visualIntelligence';

describe('safeMath zero-eval parser', () => {
  it('evaluates arithmetic, implicit multiplication, powers, constants, and functions accurately', () => {
    assert.equal(evaluateMathExpression('2 + 3 * 4', {}), 14);
    assert.equal(evaluateMathExpression('(2 + 3) * 4', {}), 20);
    assert.equal(evaluateMathExpression('2x + 1', { x: 5 }), 11);
    assert.ok(Math.abs(evaluateMathExpression('sin(pi / 2) + cos(0)', {}) - 2) < 1e-9);
    assert.ok(Math.abs(evaluateMathExpression('a * exp(-k * x)', { a: 10, k: 0.5, x: 2 }) - 10 * Math.exp(-1)) < 1e-9);
    assert.equal(evaluateMathExpression('2^3^2', {}), 512);
  });

  it('rejects unsafe code injection attempts', () => {
    assert.equal(isSafeMathExpression('window.alert(1)'), false);
    assert.equal(isSafeMathExpression('constructor.constructor("return 1")()'), false);
    assert.equal(isSafeMathExpression('eval("2+2")'), false);
    assert.equal(compileMathExpression('document.cookie'), null);
  });
});

describe('VisualArtifactSpec Zod validation & security guards', () => {
  it('validates all 7 engine specs cleanly', () => {
    const reactflow = parseVisualArtifactSpec({
      kind: 'reactflow',
      title: 'Grid Bottleneck to SMR Bridge',
      nodes: [
        { id: 'n1', label: 'Queue Backlog', metric: '5.1 yr', tone: 'constraint' },
        { id: 'n2', label: 'Flexible Compute', metric: '15% trim', tone: 'accent' },
      ],
      edges: [{ source: 'n1', target: 'n2', label: 'Fast-track' }],
      sourceIds: ['ev-1'],
    });
    assert.ok(reactflow.spec && reactflow.spec.kind === 'reactflow');

    const markmap = parseVisualArtifactSpec({
      kind: 'markmap',
      title: 'SMR Regulatory Pathway Taxonomy',
      markdown: '# SMR Paths\n## U.S. NRC\n- Part 53\n## Europe\n- Rolls-Royce SMR',
      sourceIds: ['ev-2'],
    });
    assert.ok(markmap.spec && markmap.spec.kind === 'markmap');

    const echarts = parseVisualArtifactSpec({
      kind: 'echarts',
      title: 'Global AI Electricity Demand (2024–2030)',
      unit: 'TWh',
      option: {
        xAxis: { type: 'category', data: ['2024', '2030'] },
        yAxis: { type: 'value' },
        series: [{ name: 'Base Case', type: 'bar', data: [415, 945] }],
      },
      sourceIds: ['ev-1'],
    });
    assert.ok(echarts.spec && echarts.spec.kind === 'echarts');

    const mafs = parseVisualArtifactSpec({
      kind: 'mafs',
      title: 'Damped Cooling Oscillation Model',
      sliders: [{ id: 'k', label: 'Damping', min: 0.1, max: 2, initial: 0.4 }],
      functions: [{ expr: 'exp(-k * x) * cos(2 * x)', label: 'T(x)' }],
      vectors: [{ tip: [2, 1.5], label: 'Gradient', draggable: true }],
    });
    assert.ok(mafs.spec && mafs.spec.kind === 'mafs');

    const fnPlot = parseVisualArtifactSpec({
      kind: 'function_plot',
      title: 'Marginal Cooling Load Derivative',
      data: [{ fn: 'x^2 - 2*x', derivative: { fn: '2*x - 2' } }],
    });
    assert.ok(fnPlot.spec && fnPlot.spec.kind === 'function_plot');

    const plotly = parseVisualArtifactSpec({
      kind: 'plotly',
      title: 'Regional Queue Wait Distribution',
      plotType: 'violin',
      data: [{ type: 'violin', y: [2.6, 4.2, 4.6, 5.1, 5.8], name: 'Wait (yrs)' }],
      sourceIds: ['ev-2'],
    });
    assert.ok(plotly.spec && plotly.spec.kind === 'plotly');

    const r3f = parseVisualArtifactSpec({
      kind: 'r3f',
      title: '3D Reactor Core Fuel Assembly Geometry',
      sceneType: 'lattice',
      nodes: [
        { id: 'c1', label: 'Core Center', position: [0, 0, 0], shape: 'cylinder' },
        { id: 'c2', label: 'Moderator Ring', position: [1.5, 0, 0], shape: 'torus' },
      ],
      links: [{ from: 'c1', to: 'c2' }],
      surfaceExpr: '0.3 * sin(x) * cos(z)',
    });
    assert.ok(r3f.spec && r3f.spec.kind === 'r3f');
  });

  it('blocks JS callbacks, script injection, and placeholder slop', () => {
    assert.equal(assertSafePureJson({ formatter: 'function(x) { return x; }' }), false);
    assert.equal(assertSafePureJson({ html: '<script>alert(1)</script>' }), false);
    assert.equal(assertSafePureJson({ a: { b: 'javascript:void(0)' } }), false);

    const maliciousEcharts = parseVisualArtifactSpec({
      kind: 'echarts',
      title: 'Malicious Callback Test',
      option: {
        tooltip: { formatter: 'function(p){ return alert(1); }' },
        series: [{ type: 'bar', data: [1, 2] }],
      },
    });
    assert.equal(maliciousEcharts.spec, null);

    const slopTitle = parseVisualArtifactSpec({
      kind: 'reactflow',
      title: 'Step 1',
      nodes: [
        { id: 'a', label: 'Real Node A' },
        { id: 'b', label: 'Real Node B' },
      ],
      edges: [{ source: 'a', target: 'b' }],
    });
    assert.equal(slopTitle.spec, null);
  });

  it('repairs minor LLM glitches deterministically via repairVisualSpecLocally', () => {
    const glitchyJson = `\`\`\`council-visual
    {
      "engine": "reactflow",
      "title": "Grid Flexibility Routing Architecture",
      "nodes": [
        { "id": "a", "label": "PJM Queue" },
        { "id": "b", "label": "ERCOT LFL" },
      ],
      "edges": [
        { "from": "a", "to": "b", "label": "Redirect" },
      ],
    }
    \`\`\``;
    const repaired = repairVisualSpecLocally(glitchyJson);
    assert.ok(repaired);
    const verified = parseVisualArtifactSpec(repaired);
    assert.ok(verified.spec && verified.spec.kind === 'reactflow');
    assert.equal(verified.spec.edges[0].source, 'a');
    assert.equal(verified.spec.edges[0].target, 'b');
  });
});

describe('Legacy adapters, fallback layout, planner prompt, and Markdown sanitizer', () => {
  it('upgrades legacy council-chart and council-diagram cleanly', () => {
    const echartsSpec = adaptLegacyChartToECharts({
      type: 'grouped_bar',
      title: 'AI Power Demand',
      xKey: 'year',
      unit: 'TWh',
      series: [{ key: 'base', label: 'Base Case' }],
      data: [
        { year: '2026', base: 610 },
        { year: '2030', base: 945 },
      ],
      sourceIds: ['ev-1'],
    });
    assert.equal(echartsSpec.kind, 'echarts');
    assert.ok(echartsSpec.tabularData && echartsSpec.tabularData.rows.length === 2);

    const rfSpec = adaptLegacyDiagramToReactFlow({
      kind: 'architecture',
      title: 'Power Delivery Flow',
      direction: 'LR',
      nodes: [
        { id: 'a', label: 'Queue Backlog' },
        { id: 'b', label: 'Flex Compute' },
        { id: 'c', label: 'Commercial SMR' },
      ],
      edges: [
        { from: 'a', to: 'b' },
        { from: 'b', to: 'c' },
      ],
      sourceIds: ['ev-1'],
    });
    assert.equal(rfSpec.kind, 'reactflow');
    const layout = computeFallbackLayeredLayout(rfSpec);
    assert.equal(Object.keys(layout.positions).length, 3);
    assert.ok(layout.positions.a.x < layout.positions.c.x);
  });

  it('sanitizes council-visual blocks and strips legacy mermaid blocks', () => {
    const validVisual = JSON.stringify({
      kind: 'echarts',
      title: 'Global Data-Center Demand (2024–2030)',
      option: {
        xAxis: { type: 'category', data: ['2024', '2030'] },
        yAxis: { type: 'value' },
        series: [{ name: 'Demand', type: 'bar', data: [415, 945] }],
      },
      sourceIds: ['ev-1'],
    });
    const ungroundedVisual = JSON.stringify({
      kind: 'echarts',
      title: 'Ungrounded Hallucination Chart',
      option: {
        xAxis: { type: 'category', data: ['A', 'B'] },
        yAxis: { type: 'value' },
        series: [{ name: 'Fake', type: 'bar', data: [1, 2] }],
      },
      sourceIds: ['ev-999'],
    });
    const md = [
      '## Report',
      `\`\`\`council-visual\n${validVisual}\n\`\`\``,
      `\`\`\`council-visual\n${ungroundedVisual}\n\`\`\``,
      '```mermaid\nflowchart LR\n  A --> B\n```',
    ].join('\n\n');

    const res = sanitizeVisualBlocksInMarkdown(md, new Set(['ev-1']));
    assert.equal(res.keptVisuals, 1);
    assert.equal(res.droppedBlocks, 2);
    assert.ok(!res.markdown.includes('```mermaid'));
    assert.ok(res.markdown.includes('Global Data-Center Demand'));
  });

  it('includes both Stage 1 anti-noise budget and Stage 2 engine matrix in planner prompt', () => {
    const prompt = buildVisualPlannerPrompt();
    assert.ok(prompt.includes('STAGE 1'));
    assert.ok(prompt.includes('STAGE 2'));
    assert.ok(prompt.includes('reactflow'));
    assert.ok(prompt.includes('markmap'));
    assert.ok(prompt.includes('echarts'));
    assert.ok(prompt.includes('mafs'));
    assert.ok(prompt.includes('function_plot'));
    assert.ok(prompt.includes('plotly'));
    assert.ok(prompt.includes('r3f'));
  });

  it('gates heavy optional engines (plotly, r3f) and generates a valid data-bound PRISMA 2020 flow spec', () => {
    assert.equal(isOptionalHeavyEngine('plotly'), true);
    assert.equal(isOptionalHeavyEngine('r3f'), true);
    assert.equal(isOptionalHeavyEngine('echarts'), false);
    assert.equal(isOptionalHeavyEngine('reactflow'), false);
    assert.equal(isOptionalHeavyEngine('markmap'), false);
    assert.deepEqual([...OPTIONAL_HEAVY_VISUAL_KINDS], ['plotly', 'r3f']);
    assert.ok(CORE_VISUAL_KINDS.includes('echarts'));
    assert.ok(!CORE_VISUAL_KINDS.includes('plotly'));

    const prismaSpec = buildPrismaFlowSpec(
      {
        identified: 120,
        deduplicated: 98,
        screened: 98,
        excluded: 72,
        maybe: 6,
        included: 20,
        unscreened: 0,
      },
      { exclusionReasons: [{ reason: 'Out of date range', count: 40 }] },
    );

    const parsed = parseVisualArtifactSpec(prismaSpec);
    assert.ok(parsed.spec && parsed.spec.kind === 'reactflow');
    assert.equal(parsed.spec.direction, 'TB');
    assert.equal(parsed.spec.provenance?.status, 'data_bound');
    assert.equal(parsed.spec.nodes.length, 6); // includes prisma-maybe node
    assert.ok(parsed.spec.nodes.some((n) => n.id === 'prisma-included' && n.metric === 'n = 20'));
  });
});
