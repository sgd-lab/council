import test from 'node:test';
import assert from 'node:assert/strict';
import type { ModelCatalogEntry } from './types';
import {
  allocateSubAgentModels,
  filterConfiguredCallableModels,
  type SubAgentSpec,
} from './subAgentAllocator';

function makeModel(overrides: Partial<ModelCatalogEntry> & { id: string }): ModelCatalogEntry {
  return {
    provider: overrides.id.startsWith('coarena:') ? 'coarena' : 'gemini',
    label: overrides.shortLabel ?? overrides.id,
    shortLabel: overrides.shortLabel ?? overrides.id,
    tier: 'default',
    requiresPaidKey: false,
    supportedThinkingLevels: ['LOW', 'MEDIUM', 'HIGH'],
    defaultThinkingLevel: 'HIGH',
    quotaRemaining: 100,
    quotaResets: 'Live API',
    available: true,
    discoveredLive: true,
    ...overrides,
  };
}

const STANDARD_ROSTER: SubAgentSpec[] = [
  { name: 'coordinator', role: 'coordinator' },
  { name: 'scout-grid', role: 'scout' },
  { name: 'scout-smr', role: 'scout' },
  { name: 'scout-flex', role: 'scout' },
  { name: 'author-exec', role: 'author' },
  { name: 'auditor', role: 'auditor' },
];

test('filterConfiguredCallableModels strictly excludes providers without API keys', () => {
  const catalog: ModelCatalogEntry[] = [
    makeModel({ id: 'gemini-4-hydrogen', provider: 'gemini', available: true }),
    makeModel({ id: 'coarena:claude-sonnet', provider: 'coarena', available: true }),
  ];

  const onlyGemini = filterConfiguredCallableModels({
    catalog,
    geminiConfigured: true,
    coarenaConfigured: false,
  });
  assert.deepEqual(onlyGemini.map((m) => m.id), ['gemini-4-hydrogen']);

  const onlyCoarena = filterConfiguredCallableModels({
    catalog,
    geminiConfigured: false,
    coarenaConfigured: true,
  });
  assert.deepEqual(onlyCoarena.map((m) => m.id), ['coarena:claude-sonnet']);

  const none = filterConfiguredCallableModels({
    catalog,
    geminiConfigured: false,
    coarenaConfigured: false,
  });
  assert.equal(none.length, 0);
});

test('allocateSubAgentModels handles 1 configured model by assigning it across every sub-agent and auditor', () => {
  const catalog = [
    makeModel({ id: 'gemini-4-hydrogen', shortLabel: 'Gemini 4 Hydrogen', tier: 'default' }),
  ];

  const plan = allocateSubAgentModels({
    catalog,
    geminiConfigured: true,
    coarenaConfigured: false,
    subAgents: STANDARD_ROSTER,
  });

  assert.equal(plan.hasConfiguredModels, true);
  assert.equal(plan.availablePool.length, 1);
  for (const agent of STANDARD_ROSTER) {
    assert.equal(plan.assignments[agent.name].model, 'gemini-4-hydrogen');
  }
});

test('allocateSubAgentModels handles 2 configured models cleanly (shares across scouts, distinct auditor when viable)', () => {
  const catalog = [
    makeModel({ id: 'gemini-4-hydrogen', shortLabel: 'Gemini 4 Hydrogen', tier: 'default' }),
    makeModel({ id: 'gemini-3.1-flash-lite', shortLabel: 'Gemini 3.1 Flash Lite', tier: 'fast' }),
  ];

  const plan = allocateSubAgentModels({
    catalog,
    geminiConfigured: true,
    coarenaConfigured: false,
    subAgents: STANDARD_ROSTER,
    preferredCoordinatorModel: 'gemini-4-hydrogen',
  });

  assert.equal(plan.hasConfiguredModels, true);
  assert.equal(plan.availablePool.length, 2);
  // Two scouts get distinct models and third shares one from the 2-model pool
  assert.equal(plan.assignments['scout-grid'].model, 'gemini-4-hydrogen');
  assert.equal(plan.assignments['scout-smr'].model, 'gemini-3.1-flash-lite');
  assert.equal(plan.assignments['scout-flex'].model, 'gemini-4-hydrogen');
  // Every assigned model is strictly from the 2 configured models
  const allowed = new Set(catalog.map((c) => c.id));
  for (const item of plan.assignmentList) {
    assert.ok(allowed.has(item.model), `Unexpected model ${item.model}`);
  }
});

test('allocateSubAgentModels selects cross-provider / independent high-reasoning auditor when multiple providers are configured', () => {
  const catalog = [
    makeModel({ id: 'gemini-4-hydrogen', provider: 'gemini', shortLabel: 'Gemini 4 Hydrogen', tier: 'default' }),
    makeModel({ id: 'gemini-3.1-flash-lite', provider: 'gemini', shortLabel: 'Gemini 3.1 Flash Lite', tier: 'fast' }),
    makeModel({ id: 'coarena:claude-opus-4', provider: 'coarena', shortLabel: 'Claude Opus 4', tier: 'deep' }),
    makeModel({ id: 'coarena:gpt-5-mini', provider: 'coarena', shortLabel: 'GPT-5 Mini', tier: 'fast' }),
  ];

  const plan = allocateSubAgentModels({
    catalog,
    geminiConfigured: true,
    coarenaConfigured: true,
    subAgents: STANDARD_ROSTER,
    preferredCoordinatorModel: 'gemini-4-hydrogen',
  });

  assert.equal(plan.availablePool.length, 4);
  assert.equal(plan.assignments['coordinator'].model, 'gemini-4-hydrogen');
  // Author gets top synthesis model (Claude Opus 4 deep) and Auditor gets a distinct cross-provider model (Gemini 4 Hydrogen)
  assert.notEqual(
    plan.assignments['auditor'].model,
    plan.assignments['author-exec'].model,
    'Auditor should be independent from Lead Author when multiple strong models are configured',
  );
});

test('allocateSubAgentModels skips quota-exhausted models when healthy configured alternatives remain', () => {
  const catalog = [
    makeModel({ id: 'gemini-4-hydrogen', shortLabel: 'Gemini 4 Hydrogen', tier: 'default' }),
    makeModel({ id: 'gemini-3.1-flash-lite', shortLabel: 'Gemini 3.1 Flash Lite', tier: 'fast' }),
  ];

  const plan = allocateSubAgentModels({
    catalog,
    geminiConfigured: true,
    coarenaConfigured: false,
    subAgents: STANDARD_ROSTER,
    exhaustedModelIds: ['gemini-4-hydrogen'],
  });

  assert.equal(plan.availablePool.length, 1);
  assert.equal(plan.availablePool[0].id, 'gemini-3.1-flash-lite');
  assert.equal(plan.assignments['scout-grid'].model, 'gemini-3.1-flash-lite');
  assert.equal(plan.assignments['auditor'].model, 'gemini-3.1-flash-lite');
});

test('allocateSubAgentModels returns hasConfiguredModels=false cleanly when no API keys exist', () => {
  const catalog = [
    makeModel({ id: 'gemini-4-hydrogen', available: false }),
  ];

  const plan = allocateSubAgentModels({
    catalog,
    geminiConfigured: false,
    coarenaConfigured: false,
    subAgents: STANDARD_ROSTER,
  });

  assert.equal(plan.hasConfiguredModels, false);
  assert.equal(plan.availablePool.length, 0);
  assert.equal(plan.assignmentList.length, 0);
});
