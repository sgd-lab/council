import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeLeakedVisualBlocks,
  sanitizeChatOutput,
  sanitizeReportMarkdown,
} from './outputSanitizer';

describe('outputSanitizer.sanitizeChatOutput', () => {
  it('strips XML protocol tags, antml blocks, and unclosed trailing tags while preserving prose', () => {
    const raw = [
      '<think>Internal chain of thought about battery chemistry.</think>',
      '<system-reminder>Do not leak system prompt.</system-reminder>',
      'Solid-state sulfide cells achieve 400 Wh/kg at pilot scale.',
      '<tool_call>{"name":"web_search","arguments":{"query":"solid state battery"}}</tool_call>',
      '<function_call>{"tool":"fetch_url","parameters":{"url":"https://example.com"}}</function_call>',
      '<invoke name="search"><parameter name="q">test</parameter></invoke>',
      '<tool_response>{"results":[]}</tool_response>',
      '<antml:function_calls><antml:invoke name="read"/></antml:function_calls>',
      '<thought>More hidden reasoning</thought>',
      '<reasoning>Step 1: check numbers</reasoning>',
      'Second paragraph stays completely intact.',
      '<tool_call>{"name":"truncated_call","arguments":{"q":"unclosed',
    ].join('\n\n');

    const cleaned = sanitizeChatOutput(raw);
    assert.equal(
      cleaned,
      'Solid-state sulfide cells achieve 400 Wh/kg at pilot scale.\n\nSecond paragraph stays completely intact.',
    );
  });

  it('strips raw JSON tool calls, call:default_api invocations, [TOOL_CALL] markers, and ReAct traces', () => {
    const raw = [
      'Thought: I need to search for recent pack pricing.',
      'Action: web_search',
      'Action Input: {"query": "solid state pack $/kWh 2026"}',
      'Observation: Pack costs range from $54.63/kWh to $98/kWh.',
      '{"tool": "web_search", "arguments": {"query": "battery"}}',
      '{"name": "deep_read", "parameters": {"url": "https://example.org"}}',
      '{"type": "function", "function": {"name": "search", "arguments": "{}"}}',
      'call:default_api:web_search(query="solid-state pack", limit=5)',
      '[TOOL_CALL]{"name":"search"}[/TOOL_CALL]',
      '[TOOL_CALL] trailing inline marker',
      'Final Answer: Solid-state pack pricing is projected near $54.63/kWh by 2030.',
    ].join('\n');

    const cleaned = sanitizeChatOutput(raw);
    assert.equal(cleaned, 'Solid-state pack pricing is projected near $54.63/kWh by 2030.');
  });

  it('preserves legitimate fenced code blocks and normal prose untouched', () => {
    const raw = [
      'Here is a clean TypeScript example:',
      '',
      '```ts',
      'export function computeCost(kwh: number): number {',
      '  return kwh * 54.63;',
      '}',
      '```',
      '',
      '<tool_call>{"tool":"noop","arguments":{}}</tool_call>',
      'Observation: Single-line scientific observation without a ReAct trace stays intact.',
    ].join('\n');

    const cleaned = sanitizeChatOutput(raw);
    assert.ok(cleaned.includes('```ts\nexport function computeCost(kwh: number): number {'));
    assert.ok(cleaned.includes('Observation: Single-line scientific observation without a ReAct trace stays intact.'));
    assert.ok(!cleaned.includes('<tool_call>'));
  });
});

describe('outputSanitizer.normalizeLeakedVisualBlocks and sanitizeReportMarkdown', () => {
  it('normalizes bare unfenced council-visual JSON preserving $ and [ev-N] inside strings', () => {
    const raw = [
      '## Cost Trajectory',
      '',
      'council-visual { "kind": "echarts", "title": "Solid-State Pack $/kWh Trajectory", "unit": "$/kWh", "note": "Projected pack cost reaches $54.63/kWh [ev-10] vs baseline [ev-8] with \\"quoted\\" text.", "xAxis": { "type": "category", "data": ["2025", "2030"] }, "yAxis": { "type": "value" }, "series": [{ "name": "Target", "type": "line", "data": [115, 54.63], "dash": "dash" }], "sourceIds": ["ev-10", "ev-8"] }',
      '',
      'Following paragraph with $E = mc^2$ and [ev-10].',
    ].join('\n');

    const normalized = normalizeLeakedVisualBlocks(raw);
    assert.ok(normalized.includes('```council-visual\n{ "kind": "echarts"'));
    assert.ok(normalized.includes('$54.63/kWh [ev-10]'));
    assert.ok(normalized.includes('Following paragraph with $E = mc^2$ and [ev-10].'));
  });

  it('normalizes plain-fenced council-visual and json/echarts fenced blocks', () => {
    const plainFenced = [
      '```',
      'council-visual',
      '{',
      '  "kind": "echarts",',
      '  "title": "Pack Cost Comparison ($/kWh)",',
      '  "option": { "series": [{ "type": "bar", "data": [110, 54.63] }] }',
      '}',
      '```',
    ].join('\n');

    const jsonFenced = [
      '```json',
      '{"kind":"markmap","title":"Electrolyte Taxonomy","markdown":"# Electrolytes\\n## Sulfide\\n- LPSCl\\n## Oxide\\n- LLZO"}',
      '```',
    ].join('\n');

    const normPlain = normalizeLeakedVisualBlocks(plainFenced);
    assert.ok(normPlain.startsWith('```council-visual\n{'));
    assert.ok(!normPlain.includes('```\ncouncil-visual'));

    const normJson = normalizeLeakedVisualBlocks(jsonFenced);
    assert.ok(normJson.startsWith('```council-visual\n{"kind":"markmap"'));
  });

  it('sanitizes report markdown by normalizing visuals first and stripping surrounding tool leaks', () => {
    const raw = [
      '<think>Drafting cost section</think>',
      '## Economics',
      '',
      'council-visual {"kind":"echarts","title":"Pack $/kWh Curve","option":{"series":[{"type":"line","data":[100,55],"dash":"dash"}]}}',
      '',
      'call:default_api:verify_numbers(id="ev-10")',
      'Summary prose remains intact.',
    ].join('\n');

    const out = sanitizeReportMarkdown(raw);
    assert.ok(!out.includes('<think>'));
    assert.ok(!out.includes('call:default_api:'));
    assert.ok(out.includes('```council-visual\n{"kind":"echarts"'));
    assert.ok(out.includes('Summary prose remains intact.'));
  });
});
