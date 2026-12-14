import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SUB_AGENT_COUNT,
  buildSubAgentRoster,
  parseSubAgentDirective,
  type AllocatableModel,
} from './swarmAllocation';

const MULTI_PROVIDER_CATALOG: AllocatableModel[] = [
  { id: 'gemini-4-neon', provider: 'gemini', tier: 'deep', priority: 98, available: true },
  { id: 'gemini-4-hydrogen', provider: 'gemini', tier: 'default', priority: 92, available: true },
  { id: 'gemini-3.1-flash-lite', provider: 'gemini', tier: 'fast', priority: 84, available: true },
  { id: 'gpt-4o', provider: 'openai', tier: 'deep', priority: 96, available: true },
  { id: 'gpt-4o-mini', provider: 'openai', tier: 'fast', priority: 80, available: true },
  { id: 'claude-3.7-sonnet', provider: 'anthropic', tier: 'deep', priority: 97, available: true },
  { id: 'deepseek-r1', provider: 'deepseek', tier: 'deep', priority: 91, available: true },
  { id: 'grok-3', provider: 'xai', tier: 'default', priority: 89, available: true },
];

test('parseSubAgentDirective defaults to 7 sub-agents with 5 researchers, 1 verifier, 1 monitor', () => {
  const directive = parseSubAgentDirective('Research global solid-state battery commercialization');
  assert.equal(directive.requestedCount, DEFAULT_SUB_AGENT_COUNT);
  assert.equal(directive.requestedCount, 7);
  assert.equal(directive.explicitCount, false);
  assert.equal(directive.modelPolicy, 'diverse_auto');
  assert.equal(directive.pinnedModel, undefined);

  const roster = buildSubAgentRoster({
    directive,
    availableModels: MULTI_PROVIDER_CATALOG,
    topics: ['cathode chemistry', 'electrolyte scaling', 'manufacturing yield'],
  });

  assert.equal(roster.length, 7);
  assert.equal(roster.filter((a) => a.role === 'researcher').length, 5);
  assert.equal(roster.filter((a) => a.role === 'verifier').length, 1);
  assert.equal(roster.filter((a) => a.role === 'monitor').length, 1);
  assert.ok(roster.every((a) => a.policyApplied === 'diverse_auto'));
  assert.equal(new Set(roster.map((a) => a.model)).size, 7);
});

test('parseSubAgentDirective extracts varied counts including 10, 100, and 1,000+ without artificial cap', () => {
  assert.equal(parseSubAgentDirective('Please use 10 sub-agents to analyze AI chips').requestedCount, 10);
  assert.equal(parseSubAgentDirective('Spawn 100 agents for global market sweep').requestedCount, 100);
  assert.equal(parseSubAgentDirective('Deploy 1000 sub-agents across all regions').requestedCount, 1000);
  assert.equal(parseSubAgentDirective('Run 1,500 agents with full coverage').requestedCount, 1500);
  assert.equal(parseSubAgentDirective('Swap 10 models on this architecture audit').requestedCount, 10);
  assert.equal(
    parseSubAgentDirective('Use gemini-2.5-pro for this short check').requestedCount,
    7,
  );
});

test('pinned_single assigns exact pinned model to every sub-agent across 10 and 100 agents', () => {
  const directive10 = parseSubAgentDirective('Use 10 sub-agents and use only gpt-4o');
  assert.equal(directive10.requestedCount, 10);
  assert.equal(directive10.modelPolicy, 'pinned_single');
  assert.equal(directive10.pinnedModel, 'gpt-4o');
  assert.equal(directive10.strictPinned, true);

  const roster10 = buildSubAgentRoster({
    directive: directive10,
    availableModels: MULTI_PROVIDER_CATALOG,
  });
  assert.equal(roster10.length, 10);
  assert.ok(roster10.every((a) => a.model === 'gpt-4o'));
  assert.ok(roster10.every((a) => a.policyApplied === 'pinned_single'));
  assert.ok(roster10.every((a) => a.fallbackModels.length === 0));

  const directive100 = parseSubAgentDirective('Spawn 100 agents, all sub-agents on gemini-2.5-pro', {
    strictPinned: false,
  });
  assert.equal(directive100.requestedCount, 100);
  assert.equal(directive100.modelPolicy, 'pinned_single');
  assert.equal(directive100.pinnedModel, 'gemini-2.5-pro');
  assert.equal(directive100.strictPinned, false);

  const roster100 = buildSubAgentRoster({
    directive: directive100,
    availableModels: MULTI_PROVIDER_CATALOG,
  });
  assert.equal(roster100.length, 100);
  assert.ok(roster100.every((a) => a.model === 'gemini-2.5-pro'));
  assert.ok(roster100.every((a) => a.fallbackModels.length > 0));
  assert.ok(roster100.every((a) => !a.fallbackModels.includes('gemini-2.5-pro')));
  const verifiers = roster100.filter((a) => a.role === 'verifier').length;
  const monitors = roster100.filter((a) => a.role === 'monitor').length;
  const researchers = roster100.filter((a) => a.role === 'researcher').length;
  assert.equal(monitors, 1);
  assert.ok(verifiers >= 10 && verifiers <= 15);
  assert.equal(researchers + verifiers + monitors, 100);
});

test('diverse_auto matches roles to appropriate tiers and spreads across providers', () => {
  const directive = parseSubAgentDirective('Research fusion reactors with multiple models');
  const roster = buildSubAgentRoster({
    directive,
    availableModels: MULTI_PROVIDER_CATALOG,
  });

  const monitor = roster.find((a) => a.role === 'monitor');
  assert.ok(monitor);
  const monitorModel = MULTI_PROVIDER_CATALOG.find((m) => m.id === monitor.model);
  assert.equal(monitorModel?.tier, 'fast');

  const verifier = roster.find((a) => a.role === 'verifier');
  assert.ok(verifier);
  const verifierModel = MULTI_PROVIDER_CATALOG.find((m) => m.id === verifier.model);
  assert.equal(verifierModel?.tier, 'deep');

  const researchers = roster.filter((a) => a.role === 'researcher');
  const researcherProviders = new Set(researchers.map((r) => r.provider));
  assert.ok(researcherProviders.size >= 4);
  assert.ok(roster.every((a) => a.fallbackModels.length === MULTI_PROVIDER_CATALOG.length - 1));
});

test('cycle_fallback deterministically round-robins 2 to 3 scarce models across 100 and 1,000 sub-agents', () => {
  const scarceCatalog2: AllocatableModel[] = [
    { id: 'gemini-4-neon', provider: 'gemini', tier: 'deep', priority: 95, available: true },
    { id: 'gemini-4-hydrogen', provider: 'gemini', tier: 'default', priority: 90, available: true },
  ];

  const directive100 = parseSubAgentDirective('Spawn 100 sub-agents for exhaustive benchmark');
  const roster100 = buildSubAgentRoster({
    directive: directive100,
    availableModels: scarceCatalog2,
    topics: ['t1', 't2', 't3', 't4'],
  });
  assert.equal(roster100.length, 100);
  assert.ok(roster100.every((a) => a.policyApplied === 'cycle_fallback'));
  const counts100 = new Map<string, number>();
  for (const agent of roster100) {
    counts100.set(agent.model, (counts100.get(agent.model) ?? 0) + 1);
    assert.equal(agent.fallbackModels.length, 1);
    assert.notEqual(agent.fallbackModels[0], agent.model);
  }
  assert.equal(counts100.get('gemini-4-neon'), 50);
  assert.equal(counts100.get('gemini-4-hydrogen'), 50);

  const scarceCatalog3: AllocatableModel[] = [
    { id: 'gemini-4-neon', provider: 'gemini', tier: 'deep', priority: 95, available: true },
    { id: 'gpt-4o', provider: 'openai', tier: 'deep', priority: 94, available: true },
    { id: 'claude-3.7-sonnet', provider: 'anthropic', tier: 'deep', priority: 93, available: true },
  ];

  const directive1000 = parseSubAgentDirective('Deploy 1000 sub-agents across global sectors');
  const roster1000 = buildSubAgentRoster({
    directive: directive1000,
    availableModels: scarceCatalog3,
    topics: ['energy', 'semiconductors', 'biotech', 'finance', 'logistics'],
  });

  assert.equal(roster1000.length, 1000);
  assert.ok(roster1000.every((a) => a.policyApplied === 'cycle_fallback'));
  const counts1000 = new Map<string, number>();
  for (const agent of roster1000) {
    counts1000.set(agent.model, (counts1000.get(agent.model) ?? 0) + 1);
  }
  assert.equal(counts1000.size, 3);
  for (const count of counts1000.values()) {
    assert.ok(count >= 332 && count <= 335);
  }
  const researchers1000 = roster1000.filter((a) => a.role === 'researcher');
  const verifiers1000 = roster1000.filter((a) => a.role === 'verifier');
  const monitors1000 = roster1000.filter((a) => a.role === 'monitor');
  assert.equal(monitors1000.length, 1);
  assert.equal(verifiers1000.length, 120);
  assert.equal(researchers1000.length, 879);
  assert.ok(researchers1000.every((r) => typeof r.topic === 'string' && r.topic.length > 0));
});

test('buildSubAgentRoster handles empty or unavailable model catalog without throwing', () => {
  const directive = parseSubAgentDirective('Use 5 agents');
  const roster = buildSubAgentRoster({
    directive,
    availableModels: [],
  });
  assert.equal(roster.length, 5);
  assert.ok(roster.every((a) => a.model.length > 0));
});
