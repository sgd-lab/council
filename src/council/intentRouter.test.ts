import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyChatIntent, extractModelPolicyFromPrompt, stripModelDirectivesFromPrompt } from './intentRouter';
import type { ModelCatalogEntry } from './types';

const CATALOG: ModelCatalogEntry[] = [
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
    supportedThinkingLevels: ['HIGH'],
    defaultThinkingLevel: 'HIGH',
  },
];

test('greetings and short messages route to chat without starting research', () => {
  const r = classifyChatIntent({
    prompt: 'hello',
    hasExistingReport: false,
    hasExistingEvidence: false,
    lastRunStoppedWithError: false,
    isNewSession: true,
    catalog: CATALOG,
  });
  assert.equal(r.intent, 'chat');
});

test('user resume + free Coarena model override routes to resume_or_configure with exact policy', () => {
  const prompt =
    "okay it stopped, continue the research and for sub agents only use free models like select from these [ GPT-6 Luna, Gemini 3.8 Flash, DeepSeek V4.1 Flash 1017 and Ergo ] from provider Coarena.ai and don't use gemini api key models";

  const r = classifyChatIntent({
    prompt,
    hasExistingReport: false,
    hasExistingEvidence: true,
    lastRunStoppedWithError: true,
    isNewSession: false,
    catalog: CATALOG,
  });

  assert.equal(r.intent, 'resume_or_configure');
  assert.ok(r.extractedPolicy);
  assert.deepEqual(r.extractedPolicy?.blockedProviders, ['gemini']);
  assert.equal(r.extractedPolicy?.preferredProvider, 'coarena');
  assert.deepEqual(r.extractedPolicy?.allowedModelIds, [
    'coarena:gpt-6-luna',
    'coarena:gemini-3.8-flash',
    'coarena:deepseek-v4.1-flash-1017',
    'coarena:ergo-1.0',
  ]);
});

test('document edit prompts route to edit_report', () => {
  const r = classifyChatIntent({
    prompt: 'Remove section 2 and add a comparison table for Toyota vs CATL in the report',
    hasExistingReport: true,
    hasExistingEvidence: true,
    lastRunStoppedWithError: false,
    isNewSession: false,
    catalog: CATALOG,
  });
  assert.equal(r.intent, 'edit_report');
});

test('fact-check prompts route to verify_or_audit', () => {
  const r = classifyChatIntent({
    prompt: 'Verify the CATL pack cost numbers and check citations',
    hasExistingReport: true,
    hasExistingEvidence: true,
    lastRunStoppedWithError: false,
    isNewSession: false,
    catalog: CATALOG,
  });
  assert.equal(r.intent, 'verify_or_audit');
});

test('substantive research prompts route to deep_research', () => {
  const r = classifyChatIntent({
    prompt:
      'Investigate 2026 commercial solid-state EV battery manufacturing readiness across Toyota, QuantumScape, and CATL',
    hasExistingReport: false,
    hasExistingEvidence: false,
    lastRunStoppedWithError: false,
    isNewSession: true,
    catalog: CATALOG,
  });
  assert.equal(r.intent, 'deep_research');
});

test('extractModelPolicyFromPrompt blocks gemini when requested', () => {
  const policy = extractModelPolicyFromPrompt("don't use gemini models, use Coarena", CATALOG);
  assert.deepEqual(policy?.blockedProviders, ['gemini']);
  assert.equal(policy?.preferredProvider, 'coarena');
});

test('extractModelPolicyFromPrompt extracts sub-agent-only deepseek flash directive without overriding coordinator', () => {
  const prompt =
    'Analyze 2026 autonomous freight trucking and warehouse robotics deployment: regulatory approvals, unit economics per mile, sensor stack trade-offs, and labor market effects.and only use deepseek flash model for all sub agents';
  const policy = extractModelPolicyFromPrompt(prompt, CATALOG);
  assert.ok(policy);
  assert.equal(policy?.allowedModelIds, undefined);
  assert.ok(policy?.subAgentAllowedModelIds?.includes('coarena:deepseek-v4.1-flash-1017'));

  const stripped = stripModelDirectivesFromPrompt(prompt);
  assert.ok(!/deepseek\s+flash/i.test(stripped));
  assert.ok(stripped.includes('labor market effects'));
});

test('short 3-4 word research queries on a new session route to deep_research', () => {
  for (const prompt of [
    'Solid-state battery economics',
    'Small modular reactor licensing',
    'CRISPR off-target editing safety',
  ]) {
    const r = classifyChatIntent({
      prompt,
      hasExistingReport: false,
      hasExistingEvidence: false,
      lastRunStoppedWithError: false,
      isNewSession: true,
      catalog: CATALOG,
    });
    assert.equal(r.intent, 'deep_research', `Expected "${prompt}" to route to deep_research`);
  }

  for (const smalltalk of ['hi', 'how are you?', 'what can you do?', 'thank you']) {
    const r = classifyChatIntent({
      prompt: smalltalk,
      hasExistingReport: false,
      hasExistingEvidence: false,
      lastRunStoppedWithError: false,
      isNewSession: true,
      catalog: CATALOG,
    });
    assert.equal(r.intent, 'chat', `Expected "${smalltalk}" to route to chat`);
  }
});
