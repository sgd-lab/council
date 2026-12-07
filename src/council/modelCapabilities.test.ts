import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDynamicModelCatalog,
  clampVisibleModelIds,
  getProviderFromModelId,
  isEligibleCouncilTextModel,
  isNonGeminiModelId,
  isOpenAiCompatModelId,
  MAX_VISIBLE_CHAT_MODELS,
  stripProviderPrefix,
} from './modelCapabilities';
import { deriveCleanTopicTitle, isValidPublicDomain } from './protocol';

test('isEligibleCouncilTextModel excludes deprecated 1.5/2.0 and non-text modalities', () => {
  assert.equal(isEligibleCouncilTextModel('models/gemini-4-hydrogen', ['generateContent']), true);
  assert.equal(isEligibleCouncilTextModel('models/gemini-4-neon', ['generateContent']), true);
  assert.equal(isEligibleCouncilTextModel('models/gemini-3.1-flash-lite', ['generateContent']), true);
  assert.equal(isEligibleCouncilTextModel('models/gemini-3.1-pro-preview', ['generateContent']), true);

  assert.equal(isEligibleCouncilTextModel('models/gemini-1.5-pro', ['generateContent']), false);
  assert.equal(isEligibleCouncilTextModel('models/gemini-1.5-flash', ['generateContent']), false);
  assert.equal(isEligibleCouncilTextModel('models/gemini-2.0-flash', ['generateContent']), false);
  assert.equal(isEligibleCouncilTextModel('models/gemini-3.1-flash-lite-image', ['generateContent']), false);
  assert.equal(isEligibleCouncilTextModel('models/gemini-embedding-2', ['embedContent']), false);
  assert.equal(isEligibleCouncilTextModel('models/gemini-3.8-live', ['bidiGenerateContent']), false);
  assert.equal(isEligibleCouncilTextModel('models/gemini-3.8-flash-tts', ['generateContent']), false);
});

test('buildDynamicModelCatalog merges live models, maps thinking levels accurately, and caps visible models at 6', () => {
  const snapshot = buildDynamicModelCatalog({
    hasGeminiKey: true,
    liveModels: [
      { name: 'models/gemini-4-hydrogen', displayName: 'Gemini 4 Hydrogen', supportedActions: ['generateContent'], inputTokenLimit: 1_000_000 },
      { name: 'models/gemini-4-neon', displayName: 'Gemini 4 Neon', supportedActions: ['generateContent'] },
      { name: 'models/gemini-3.1-pro-preview', displayName: 'Gemini 3.1 Pro Preview', supportedActions: ['generateContent'] },
      { name: 'models/gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', supportedActions: ['generateContent'] },
      { name: 'models/gemini-1.5-pro', displayName: 'Legacy 1.5 Pro', supportedActions: ['generateContent'] },
    ],
  });

  assert.equal(snapshot.source, 'live_api');
  assert.equal(snapshot.totalDiscovered, 4);
  assert.equal(snapshot.models.some((m) => m.id === 'gemini-1.5-pro'), false);
  assert.ok(snapshot.visibleModelIds.length <= MAX_VISIBLE_CHAT_MODELS);
  assert.equal(snapshot.visibleModelIds.length, 6);

  const hydrogen = snapshot.models.find((m) => m.id === 'gemini-4-hydrogen');
  const carbon = snapshot.models.find((m) => m.id === 'gemini-4-carbon');
  const lite = snapshot.models.find((m) => m.id === 'gemini-3.1-flash-lite');
  const pro31 = snapshot.models.find((m) => m.id === 'gemini-3.1-pro-preview');

  assert.deepEqual(hydrogen?.supportedThinkingLevels, ['LOW', 'MEDIUM', 'HIGH', 'XHIGH']);
  assert.deepEqual(carbon?.supportedThinkingLevels, ['LOW', 'MEDIUM', 'HIGH']);
  assert.deepEqual(lite?.supportedThinkingLevels, ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH']);
  assert.deepEqual(pro31?.supportedThinkingLevels, ['LOW', 'MEDIUM', 'HIGH']);
});

test('clampVisibleModelIds enforces max 6 and preserves user customization order', () => {
  const all = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8'];
  assert.deepEqual(clampVisibleModelIds(['m3', 'm1', 'invalid'], all, 6), ['m3', 'm1']);
  assert.deepEqual(clampVisibleModelIds(all, all, 6), ['m1', 'm2', 'm3', 'm4', 'm5', 'm6']);
  assert.deepEqual(clampVisibleModelIds([], all, 6), ['m1', 'm2', 'm3', 'm4', 'm5', 'm6']);
});

test('deriveCleanTopicTitle turns noisy user prompts into clean editorial titles', () => {
  assert.equal(
    deriveCleanTopicTitle('hey can you please research about solid state EV batteries in 2026 for me?'),
    'Solid State EV Batteries in 2026',
  );
  assert.equal(
    deriveCleanTopicTitle('write me a report on global AI data center power constraints and nuclear SMRs. include tables and citations.'),
    'Global AI Data Center Power Constraints and Nuclear',
  );
  assert.equal(
    deriveCleanTopicTitle('what the fuck is happening with semiconductor lithography supply chains'),
    'Semiconductor Lithography Supply Chains',
  );
});

test('isValidPublicDomain blocks loopback, IPs, and private domains while allowing real sites', () => {
  assert.equal(isValidPublicDomain('iea.org'), true);
  assert.equal(isValidPublicDomain('www.energy.gov'), true);
  assert.equal(isValidPublicDomain('localhost'), false);
  assert.equal(isValidPublicDomain('127.0.0.1'), false);
  assert.equal(isValidPublicDomain('metadata.internal'), false);
  assert.equal(isValidPublicDomain('bad/path.com'), false);
});

test('buildDynamicModelCatalog ingests Coarena.ai models with coarena: namespace', () => {
  const snapshot = buildDynamicModelCatalog({
    liveModels: [],
    hasGeminiKey: true,
    hasCoarenaKey: true,
    coarenaModels: [
      { name: 'deepseek-r1', displayName: 'DeepSeek R1', inputTokenLimit: 128_000 },
      { name: 'qwen-3-max', displayName: 'Qwen 3 Max', inputTokenLimit: 256_000 },
    ],
  });

  assert.equal(snapshot.coarenaConfigured, true);
  assert.equal(snapshot.coarenaCount, 2);
  const r1 = snapshot.models.find((m) => m.id === 'coarena:deepseek-r1');
  assert.ok(r1);
  assert.equal(r1.provider, 'coarena');
  assert.equal(r1.available, true);
});

test('universal provider helpers resolve OpenAI, Anthropic, OpenRouter, Ollama, LM Studio, and Custom models', () => {
  assert.equal(getProviderFromModelId('openai:gpt-5'), 'openai');
  assert.equal(getProviderFromModelId('gpt-4o'), 'openai');
  assert.equal(getProviderFromModelId('anthropic:claude-sonnet-4-5'), 'anthropic');
  assert.equal(getProviderFromModelId('claude-opus-4-5'), 'anthropic');
  assert.equal(getProviderFromModelId('openrouter:deepseek/deepseek-r1:free'), 'openrouter');
  assert.equal(getProviderFromModelId('ollama:llama3.3:70b'), 'ollama');
  assert.equal(getProviderFromModelId('lmstudio:qwen2.5-32b'), 'lmstudio');
  assert.equal(getProviderFromModelId('custom:my-vllm-model'), 'custom');

  assert.equal(isNonGeminiModelId('anthropic:claude-sonnet-4-5'), true);
  assert.equal(isOpenAiCompatModelId('anthropic:claude-sonnet-4-5'), false);
  assert.equal(isOpenAiCompatModelId('ollama:llama3.3:70b'), true);
  assert.equal(stripProviderPrefix('ollama:llama3.3:70b'), 'llama3.3:70b');
  assert.equal(stripProviderPrefix('anthropic:claude-sonnet-4-5'), 'claude-sonnet-4-5');

  const snapshot = buildDynamicModelCatalog({
    liveModels: [],
    hasGeminiKey: false,
    hasOpenaiKey: true,
    openaiModels: [{ name: 'gpt-5', displayName: 'GPT-5' }],
    hasAnthropicKey: true,
    anthropicModels: [{ name: 'claude-sonnet-4-5', displayName: 'Claude Sonnet 4.5' }],
    hasOllama: true,
    ollamaModels: [{ name: 'llama3.3:70b', displayName: 'Llama 3.3 70B' }],
  });

  const gpt5 = snapshot.models.find((m) => m.id === 'openai:gpt-5');
  const claude = snapshot.models.find((m) => m.id === 'anthropic:claude-sonnet-4-5');
  const llama = snapshot.models.find((m) => m.id === 'ollama:llama3.3:70b');
  assert.ok(gpt5 && gpt5.available && gpt5.provider === 'openai');
  assert.ok(claude && claude.available && claude.provider === 'anthropic');
  assert.ok(llama && llama.available && llama.isFree === true && llama.provider === 'ollama');
  assert.equal(snapshot.providerCounts?.ollama?.count, 1);
  assert.equal(snapshot.providerCounts?.anthropic?.count, 1);
});
