import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOpenAiReasoningPayload,
  formatEffortLabel,
  normalizeEffortToken,
  resolveComposerReasoningState,
  stripUnsupportedReasoningParams,
  type ReasoningSupport,
} from './reasoningSupport';

test('normalizeEffortToken handles case-insensitive tokens and aliases', () => {
  assert.equal(normalizeEffortToken('AUTO'), 'auto');
  assert.equal(normalizeEffortToken('Minimal'), 'minimal');
  assert.equal(normalizeEffortToken('LOW'), 'low');
  assert.equal(normalizeEffortToken('medium'), 'medium');
  assert.equal(normalizeEffortToken('HIGH'), 'high');
  assert.equal(normalizeEffortToken('xhigh'), 'xhigh');
  assert.equal(normalizeEffortToken('Extra-High'), 'xhigh');
  assert.equal(normalizeEffortToken('MAX'), 'max');
  assert.equal(normalizeEffortToken('ultra-fast'), 'ultra_fast');
  assert.equal(normalizeEffortToken('Ultra Fast'), 'ultra_fast');
  assert.equal(normalizeEffortToken('fast'), 'fast');
  assert.equal(normalizeEffortToken('ON'), 'on');
  assert.equal(normalizeEffortToken('OFF'), 'off');
  assert.equal(normalizeEffortToken('unknown_level'), null);
  assert.equal(normalizeEffortToken(''), null);
  assert.equal(normalizeEffortToken(undefined), null);
  assert.equal(normalizeEffortToken(null), null);
});

test('formatEffortLabel formats known and custom tokens cleanly', () => {
  assert.equal(formatEffortLabel('auto'), 'Auto');
  assert.equal(formatEffortLabel('ultra_fast'), 'Ultra Fast');
  assert.equal(formatEffortLabel('fast'), 'Fast');
  assert.equal(formatEffortLabel('minimal'), 'Minimal');
  assert.equal(formatEffortLabel('low'), 'Low');
  assert.equal(formatEffortLabel('medium'), 'Medium');
  assert.equal(formatEffortLabel('high'), 'High');
  assert.equal(formatEffortLabel('xhigh'), 'Extra High');
  assert.equal(formatEffortLabel('max'), 'Max');
  assert.equal(formatEffortLabel('on'), 'On');
  assert.equal(formatEffortLabel('off'), 'Off');
  assert.equal(formatEffortLabel('deep_think'), 'Deep Think');
});

test('resolveComposerReasoningState handles effort mode and resets unsupported selection', () => {
  const support: ReasoningSupport = {
    supported: true,
    mode: 'effort',
    levels: ['low', 'high', 'max'],
    default: 'high',
    source: 'snapshot',
  };

  const autoState = resolveComposerReasoningState(support, 'AUTO');
  assert.equal(autoState.visible, true);
  assert.equal(autoState.interactive, true);
  assert.equal(autoState.mode, 'effort');
  assert.equal(autoState.effectiveValue, 'AUTO');
  assert.equal(autoState.resetNeeded, false);
  assert.deepEqual(autoState.options, [
    { value: 'AUTO', label: 'Auto' },
    { value: 'low', label: 'Low' },
    { value: 'high', label: 'High' },
    { value: 'max', label: 'Max' },
  ]);

  const validState = resolveComposerReasoningState(support, 'HIGH');
  assert.equal(validState.effectiveValue, 'high');
  assert.equal(validState.resetNeeded, false);

  const invalidState = resolveComposerReasoningState(support, 'medium');
  assert.equal(invalidState.effectiveValue, 'AUTO');
  assert.equal(invalidState.resetNeeded, true);
});

test('resolveComposerReasoningState handles toggle, fixed, and none modes', () => {
  const toggleSupport: ReasoningSupport = {
    supported: true,
    mode: 'toggle',
    levels: ['off', 'on'],
    default: 'on',
    source: 'models_dev',
  };
  const toggleOn = resolveComposerReasoningState(toggleSupport, 'ON');
  assert.equal(toggleOn.visible, true);
  assert.equal(toggleOn.interactive, true);
  assert.equal(toggleOn.effectiveValue, 'on');
  assert.equal(toggleOn.resetNeeded, false);
  assert.deepEqual(toggleOn.options, [
    { value: 'AUTO', label: 'Auto' },
    { value: 'off', label: 'Off' },
    { value: 'on', label: 'On' },
  ]);

  const toggleInvalid = resolveComposerReasoningState(toggleSupport, 'high');
  assert.equal(toggleInvalid.effectiveValue, 'AUTO');
  assert.equal(toggleInvalid.resetNeeded, true);

  const fixedSupport: ReasoningSupport = {
    supported: true,
    mode: 'fixed',
    levels: [],
    default: null,
    source: 'snapshot',
  };
  const fixedState = resolveComposerReasoningState(fixedSupport, 'high');
  assert.equal(fixedState.visible, false);
  assert.equal(fixedState.interactive, false);
  assert.equal(fixedState.badgeLabel, 'Fixed Thinking');
  assert.equal(fixedState.resetNeeded, true);

  const noneSupport: ReasoningSupport = {
    supported: false,
    mode: 'none',
    levels: [],
    default: null,
    source: 'models_dev',
  };
  const noneState = resolveComposerReasoningState(noneSupport, 'AUTO');
  assert.equal(noneState.visible, false);
  assert.equal(noneState.interactive, false);
  assert.equal(noneState.badgeLabel, undefined);
  assert.equal(noneState.resetNeeded, false);
});

test('buildOpenAiReasoningPayload omits reasoning on AUTO/fixed/none and enforces SubQ Savant rules', () => {
  const savantSupport: ReasoningSupport = {
    supported: true,
    mode: 'effort',
    levels: ['low', 'high', 'max'],
    default: 'high',
    source: 'snapshot',
  };

  // AUTO omits reasoning_effort, still omits temperature for SubQ Savant
  const savantAuto = buildOpenAiReasoningPayload({
    provider: 'subq',
    modelId: 'subq:subq-savant-1.4',
    support: savantSupport,
    selectedLevel: 'AUTO',
  });
  assert.deepEqual(savantAuto.bodyPatch, {});
  assert.equal(savantAuto.omitTemperature, true);

  // Explicit effort emits reasoning_effort and omits temperature
  const savantHigh = buildOpenAiReasoningPayload({
    provider: 'subq',
    modelId: 'subq:subq-savant-1.4',
    support: savantSupport,
    selectedLevel: 'high',
  });
  assert.deepEqual(savantHigh.bodyPatch, { reasoning_effort: 'high' });
  assert.equal(savantHigh.omitTemperature, true);

  // SubQ Savant NEVER sends 'none' or 'off'
  const savantNone = buildOpenAiReasoningPayload({
    provider: 'subq',
    modelId: 'subq:subq-savant-1.4',
    support: savantSupport,
    selectedLevel: 'none',
  });
  assert.deepEqual(savantNone.bodyPatch, {});
  assert.equal(savantNone.omitTemperature, true);

  // Toggle mode emits enable_thinking
  const toggleOn = buildOpenAiReasoningPayload({
    provider: 'coarena',
    modelId: 'coarena:qwen3-235b',
    support: {
      supported: true,
      mode: 'toggle',
      levels: ['off', 'on'],
      default: 'on',
      source: 'models_dev',
    },
    selectedLevel: 'on',
  });
  assert.deepEqual(toggleOn.bodyPatch, { enable_thinking: true });
  assert.equal(toggleOn.omitTemperature, undefined);

  const toggleOff = buildOpenAiReasoningPayload({
    provider: 'coarena',
    modelId: 'coarena:qwen3-235b',
    support: {
      supported: true,
      mode: 'toggle',
      levels: ['off', 'on'],
      default: 'on',
      source: 'models_dev',
    },
    selectedLevel: 'off',
  });
  assert.deepEqual(toggleOff.bodyPatch, { enable_thinking: false });

  // Fixed mode omits reasoning fields
  const fixedRes = buildOpenAiReasoningPayload({
    provider: 'crowllm',
    modelId: 'crowllm:deepseek/deepseek-r1:free',
    support: {
      supported: true,
      mode: 'fixed',
      levels: [],
      default: null,
      source: 'snapshot',
    },
    selectedLevel: 'high',
  });
  assert.deepEqual(fixedRes.bodyPatch, {});
});

test('stripUnsupportedReasoningParams removes reasoning fields and non-1 temperature without mutating input', () => {
  const original = {
    model: 'subq-savant-1.4',
    messages: [{ role: 'user', content: 'hi' }],
    reasoning_effort: 'high',
    reasoning: { enabled: true },
    enable_thinking: true,
    thinking: { type: 'enabled' },
    temperature: 0.7,
    max_tokens: 2048,
  };
  const stripped = stripUnsupportedReasoningParams(original);
  assert.deepEqual(stripped, {
    model: 'subq-savant-1.4',
    messages: [{ role: 'user', content: 'hi' }],
    max_tokens: 2048,
  });
  assert.equal(original.reasoning_effort, 'high');
  assert.equal(original.temperature, 0.7);

  // Temperature === 1 is preserved
  const tempOne = stripUnsupportedReasoningParams({
    model: 'subq-savant-1.4',
    temperature: 1,
    reasoning_effort: 'max',
  });
  assert.deepEqual(tempOne, { model: 'subq-savant-1.4', temperature: 1 });
});
