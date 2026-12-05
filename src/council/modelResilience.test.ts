import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildFallbackModelCandidates,
  classifyModelError,
  clearModelQuarantine,
  extractSuggestedModelsFromError,
  isModelQuarantined,
  matchCatalogModelsByNames,
  quarantineModel,
} from './modelResilience';
import type { ModelCatalogEntry } from './types';

const SAMPLE_CATALOG: ModelCatalogEntry[] = [
  {
    id: 'coarena:kimi-k3.1-pro',
    label: 'Kimi K3.1 Pro',
    shortLabel: 'Kimi K3.1 Pro',
    provider: 'coarena',
    tier: 'deep',
    available: true,
    quotaRemaining: 100,
    quotaResets: 'daily',
    supportedThinkingLevels: ['MEDIUM'],
    defaultThinkingLevel: 'MEDIUM',
  },
  {
    id: 'coarena:gpt-6-luna',
    label: 'GPT-6 Luna',
    shortLabel: 'GPT-6 Luna',
    provider: 'coarena',
    tier: 'deep',
    available: true,
    quotaRemaining: 100,
    quotaResets: 'daily',
    supportedThinkingLevels: ['MEDIUM'],
    defaultThinkingLevel: 'MEDIUM',
  },
  {
    id: 'coarena:gemini-3.8-flash',
    label: 'Gemini 3.8 Flash',
    shortLabel: 'Gemini 3.8 Flash',
    provider: 'coarena',
    tier: 'fast',
    available: true,
    quotaRemaining: 100,
    quotaResets: 'daily',
    supportedThinkingLevels: ['MEDIUM'],
    defaultThinkingLevel: 'MEDIUM',
  },
  {
    id: 'coarena:deepseek-v4.1-flash-1017',
    label: 'DeepSeek V4.1 Flash 1017',
    shortLabel: 'DeepSeek V4.1 Flash',
    provider: 'coarena',
    tier: 'fast',
    available: true,
    quotaRemaining: 100,
    quotaResets: 'daily',
    supportedThinkingLevels: ['MEDIUM'],
    defaultThinkingLevel: 'MEDIUM',
  },
  {
    id: 'coarena:ergo-1.0',
    label: 'Ergo 1.0',
    shortLabel: 'Ergo 1.0',
    provider: 'coarena',
    tier: 'fast',
    available: true,
    quotaRemaining: 100,
    quotaResets: 'daily',
    supportedThinkingLevels: ['MEDIUM'],
    defaultThinkingLevel: 'MEDIUM',
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    shortLabel: 'Gemini 4 Hydrogen',
    provider: 'gemini',
    tier: 'deep',
    available: true,
    quotaRemaining: 100,
    quotaResets: 'daily',
    supportedThinkingLevels: ['LOW', 'MEDIUM', 'HIGH'],
    defaultThinkingLevel: 'HIGH',
  },
];

test('classifyModelError parses Coarena HTTP 402 free-tier model list and marks permanent quarantine', () => {
  const err = new Error(
    'Coarena.ai HTTP 402: {"error":{"message":"Kimi K3.1 Pro is not part of the free tier. Free accounts can use GPT-6 Luna, Gemini 3.8 Flash, DeepSeek V4.1 Flash 1017 and Ergo 1.0.","type":"insufficient_quota","param":"model"}}',
  );
  const classified = classifyModelError(err);
  assert.equal(classified.kind, 'tier_quota');
  assert.equal(classified.retryable, true);
  assert.equal(classified.quarantineMs, Number.POSITIVE_INFINITY);
  assert.deepEqual(classified.suggestedFreeModels, [
    'GPT-6 Luna',
    'Gemini 3.8 Flash',
    'DeepSeek V4.1 Flash 1017',
    'Ergo 1.0',
  ]);
});

test('matchCatalogModelsByNames maps human names to catalog IDs', () => {
  const names = extractSuggestedModelsFromError(
    'Free accounts can use GPT-6 Luna, Gemini 3.8 Flash, DeepSeek V4.1 Flash 1017 and Ergo 1.0.',
  );
  const matched = matchCatalogModelsByNames(names, SAMPLE_CATALOG, 'coarena');
  assert.deepEqual(
    matched.map((m) => m.id),
    [
      'coarena:gpt-6-luna',
      'coarena:gemini-3.8-flash',
      'coarena:deepseek-v4.1-flash-1017',
      'coarena:ergo-1.0',
    ],
  );
});

test('buildFallbackModelCandidates skips quarantined 402 models and strictly honors blockedProviders', () => {
  clearModelQuarantine();
  quarantineModel('coarena:kimi-k3.1-pro', 'HTTP 402', Number.POSITIVE_INFINITY, 'tier_quota');
  assert.equal(isModelQuarantined('coarena:kimi-k3.1-pro'), true);

  const candidates = buildFallbackModelCandidates({
    primaryModel: 'coarena:kimi-k3.1-pro',
    catalog: SAMPLE_CATALOG,
    policy: {
      blockedProviders: ['gemini'],
      preferredProvider: 'coarena',
    },
    geminiConfigured: true,
    coarenaConfigured: true,
    suggestedFreeModels: ['GPT-6 Luna', 'DeepSeek V4.1 Flash 1017'],
  });

  assert.equal(candidates.includes('coarena:kimi-k3.1-pro'), false);
  assert.equal(candidates.includes('gemini-4-hydrogen'), false);
  assert.equal(candidates[0], 'coarena:gpt-6-luna');
  assert.equal(candidates[1], 'coarena:deepseek-v4.1-flash-1017');
  clearModelQuarantine();
});
