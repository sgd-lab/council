import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractEChartsTabularData,
  formatVisualBlueprintsForPrompt,
  recommendVisualBlueprints,
  repairAndNormalizeVisualSpec,
  verifyVisualNumericProvenance,
} from './visualIntelligence';
import type { EvidenceRecord, ResearchTopicBranch } from './types';

const SAMPLE_EVIDENCE: EvidenceRecord[] = [
  {
    id: 'ev-1',
    provider: 'google_search',
    query: 'global data center TWh 2024 2026 2030',
    url: 'https://www.iea.org/reports/ai-2026',
    title: 'IEA AI Demand Outlook 2026',
    rawSnippet: 'Demand grows from 415 TWh in 2024 to 610 TWh in 2026 and 945 TWh in 2030.',
    extractedFacts: ['415 TWh in 2024', '945 TWh by 2030'],
    retrievedBy: 'scout-1',
    retrievedAt: '2026-12-03T10:00:00Z',
  },
  {
    id: 'ev-2',
    provider: 'brave',
    query: 'PJM ERCOT interconnection queue wait years',
    url: 'https://www.ferc.gov/queues-2026',
    title: 'FERC Transmission Queue Bottlenecks 2026',
    rawSnippet: 'PJM median wait reached 5.1 years in 2026 vs ERCOT 2.6 years along transmission pipeline.',
    extractedFacts: ['PJM 5.1 years', 'ERCOT 2.6 years'],
    retrievedBy: 'scout-1',
    retrievedAt: '2026-12-03T10:01:00Z',
  },
  {
    id: 'ev-3',
    provider: 'tinyfish',
    query: 'NRC SMR commercial licensing timeline 2030 2032',
    url: 'https://www.nrc.gov/smr-2026',
    title: 'NRC SMR Licensing Pathway',
    rawSnippet: 'Commercial SMR fleet licensing transitions from 2026 demo permits to 2030–2032 delivery.',
    extractedFacts: ['6.5 GW contracted', '2030–2032 SMR window'],
    retrievedBy: 'scout-2',
    retrievedAt: '2026-12-03T10:02:00Z',
  },
];

const SAMPLE_BRANCHES: ResearchTopicBranch[] = [
  {
    id: 'b-1',
    topic: 'AI Power Demand & Grid Queues',
    subtopics: ['IEA TWh forecasts', 'PJM vs ERCOT queues'],
    assignedScout: 'scout-1',
    status: 'synthesized',
  },
  {
    id: 'b-2',
    topic: 'Nuclear Restarts & SMR Licensing',
    subtopics: ['NRC Part 53', 'Hyperscaler PPAs'],
    assignedScout: 'scout-2',
    status: 'synthesized',
  },
];

describe('visualIntelligence blueprint recommendation & auto-repair', () => {
  it('recommends data-matched visual engines with grounded source IDs', () => {
    const deepBlueprints = recommendVisualBlueprints({
      prompt: 'Compare 2026-2030 AI power demand, transmission queue bottleneck, and SMR licensing pathway',
      branches: SAMPLE_BRANCHES,
      evidence: SAMPLE_EVIDENCE,
      mode: 'deep',
    });

    assert.equal(deepBlueprints.length, 3);
    assert.equal(deepBlueprints[0].engine, 'echarts');
    assert.equal(deepBlueprints[1].engine, 'reactflow');
    assert.equal(deepBlueprints[2].engine, 'markmap');
    assert.ok(deepBlueprints[0].recommendedSourceIds.includes('ev-1'));

    const promptText = formatVisualBlueprintsForPrompt(deepBlueprints);
    assert.match(promptText, /"echarts"/);
    assert.match(promptText, /"reactflow"/);

    const fastBlueprints = recommendVisualBlueprints({
      prompt: 'Compare 2026-2030 AI power demand and queue bottlenecks',
      branches: SAMPLE_BRANCHES,
      evidence: SAMPLE_EVIDENCE,
      mode: 'fast',
    });
    assert.ok(fastBlueprints.length <= 2);
  });

  it('repairs React Flow from/to aliases, trailing commas, and rescues node-level sourceIds', () => {
    const messy = `{
      "type": "flowchart",
      "title": "Transatlantic AI Power Delivery Pathway",
      "nodes": [
        { "id": "a", "label": "Transmission Queue", "metric": "5.1 yr", "sourceIds": ["[ev-2]"] },
        { "id": "b", "label": "Commercial SMR Fleet", "metric": "2030-2032", "sourceIds": ["ev-3"] },
      ],
      "edges": [
        { "from": "a", "to": "b", "label": "Bridge pathway" },
        { "from": "a", "to": "missing-node" },
      ],
    }`;

    const res = repairAndNormalizeVisualSpec(messy, new Set(['ev-1', 'ev-2', 'ev-3']));
    assert.ok(res.spec, res.error);
    assert.equal(res.repaired, true);
    assert.equal(res.spec.kind, 'reactflow');
    assert.deepEqual(res.spec.sourceIds, ['ev-2', 'ev-3']);
    assert.equal(res.spec.edges.length, 1);
    assert.equal(res.spec.edges[0].source, 'a');
    assert.equal(res.spec.edges[0].target, 'b');
  });

  it('auto-extracts tabularData for horizontal yAxis-category ECharts specs and strips unsafe JS formatters', () => {
    const raw = JSON.stringify({
      kind: 'echarts',
      title: 'Regional Large-Load Queue Wait (2026)',
      unit: 'yrs',
      sourceIds: ['ev-2'],
      option: {
        tooltip: { trigger: 'axis', formatter: 'function(p){ return p[0].value; }' },
        xAxis: { type: 'value', name: 'Years' },
        yAxis: { type: 'category', name: 'Region', data: ['ERCOT', 'PJM'] },
        series: [{ name: 'Median Wait', type: 'bar', data: [2.6, 5.1] }],
      },
    });

    const res = repairAndNormalizeVisualSpec(raw, new Set(['ev-2']));
    assert.ok(res.spec, res.error);
    assert.equal(res.spec.kind, 'echarts');
    assert.ok(res.spec.tabularData);
    assert.deepEqual(res.spec.tabularData.columns, ['Region', 'Median Wait']);
    assert.deepEqual(res.spec.tabularData.rows, [
      ['ERCOT', 2.6],
      ['PJM', 5.1],
    ]);

    const directTable = extractEChartsTabularData(res.spec.option);
    assert.ok(directTable);
    assert.equal(directTable.rows.length, 2);
  });

  it('still rejects ungrounded non-math visuals', () => {
    const ungrounded = JSON.stringify({
      kind: 'echarts',
      title: 'Hallucinated Forecast Without Sources',
      sourceIds: ['ev-999'],
      option: {
        xAxis: { type: 'category', data: ['2026', '2030'] },
        yAxis: { type: 'value' },
        series: [{ name: 'Demand', type: 'bar', data: [10, 20] }],
      },
    });

    const res = repairAndNormalizeVisualSpec(ungrounded, new Set(['ev-1', 'ev-2']));
    assert.equal(res.spec, null);
  });

  it('enforces numeric provenance: data_bound when numbers match cited evidence, illustrative_unverified when fabricated', () => {
    const groundedChart = JSON.stringify({
      kind: 'echarts',
      title: 'IEA Data Center Electricity Demand (2024-2030)',
      unit: 'TWh',
      sourceIds: ['ev-1'],
      option: {
        xAxis: { type: 'category', data: ['2024', '2026', '2030'] },
        yAxis: { type: 'value' },
        series: [{ name: 'Demand', type: 'bar', data: [415, 610, 945] }],
      },
    });

    const boundRes = repairAndNormalizeVisualSpec(
      groundedChart,
      new Set(['ev-1']),
      { evidence: SAMPLE_EVIDENCE },
    );
    assert.ok(boundRes.spec);
    assert.equal(boundRes.spec.provenance?.status, 'data_bound');
    assert.equal(boundRes.spec.provenance?.verifiedNumericMatches, 3);
    assert.equal(boundRes.spec.provenance?.totalNumericPoints, 3);

    const hallucinatedChart = JSON.stringify({
      kind: 'echarts',
      title: 'Fabricated Numbers Under Real Source ID',
      unit: 'TWh',
      sourceIds: ['ev-1'],
      option: {
        xAxis: { type: 'category', data: ['2024', '2026', '2030'] },
        yAxis: { type: 'value' },
        series: [{ name: 'Invented', type: 'bar', data: [123, 777, 1999] }],
      },
    });

    const unverifiedRes = repairAndNormalizeVisualSpec(
      hallucinatedChart,
      new Set(['ev-1']),
      { evidence: SAMPLE_EVIDENCE },
    );
    assert.ok(unverifiedRes.spec);
    assert.equal(unverifiedRes.spec.provenance?.status, 'illustrative_unverified');
    assert.equal(unverifiedRes.spec.provenance?.verifiedNumericMatches, 0);

    // Explicit dataRef marks provenance as data_bound
    const refChart = verifyVisualNumericProvenance({
      ...unverifiedRes.spec,
      dataRef: 'matrix:primary_metric',
    });
    assert.equal(refChart.status, 'data_bound');
    assert.equal(refChart.dataRef, 'matrix:primary_metric');
  });
});
