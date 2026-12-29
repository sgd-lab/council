import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  configureReasoningRegistryPathsForTests,
  getModelsDevMeta,
  getReasoningOverride,
  loadReasoningOverrides,
  normalizeModelIdCandidates,
  parseReasoningOptionsField,
  resolveReasoningSupport,
  saveReasoningOverride,
  syncModelsDevCache,
} from './reasoningRegistry';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'council-reasoning-test-'));
}

test('explicit empty reasoning_options: [] with reasoning: true maps to fixed, never missing', () => {
  const fixed = parseReasoningOptionsField([], true, 'models_dev', 'openai');
  assert.deepEqual(fixed, {
    supported: true,
    mode: 'fixed',
    levels: [],
    default: null,
    source: 'models_dev',
  });

  const missingOnEffortProvider = parseReasoningOptionsField(
    undefined,
    true,
    'models_dev',
    'openai',
  );
  assert.deepEqual(missingOnEffortProvider, {
    supported: true,
    mode: 'effort',
    levels: ['low', 'medium', 'high'],
    default: 'medium',
    source: 'models_dev',
  });

  const disabled = parseReasoningOptionsField(undefined, false, 'models_dev', 'openai');
  assert.deepEqual(disabled, {
    supported: false,
    mode: 'none',
    levels: [],
    default: null,
    source: 'models_dev',
  });

  const toggle = parseReasoningOptionsField({ type: 'toggle' }, true, 'models_dev', 'coarena');
  assert.deepEqual(toggle, {
    supported: true,
    mode: 'toggle',
    levels: ['off', 'on'],
    default: 'on',
    source: 'models_dev',
  });

  const effortObj = parseReasoningOptionsField(
    { type: 'effort', values: ['minimal', 'low', 'medium', 'high', 'xhigh'], default: 'high' },
    true,
    'models_dev',
    'google',
  );
  assert.deepEqual(effortObj, {
    supported: true,
    mode: 'effort',
    levels: ['minimal', 'low', 'medium', 'high', 'xhigh'],
    default: 'high',
    source: 'models_dev',
  });
});

test('normalizeModelIdCandidates strips aggregator prefixes, variant suffixes, and dates', () => {
  const c1 = normalizeModelIdCandidates('crowllm:deepseek/deepseek-r1:free');
  assert.ok(c1.includes('deepseek-r1'));

  const c2 = normalizeModelIdCandidates('coarena:openai/o3-mini-2025-04-14:exacto');
  assert.ok(c2.includes('o3-mini'));

  const c3 = normalizeModelIdCandidates('anthropic/claude-sonnet-4-20260514:thinking');
  assert.ok(c3.includes('claude-sonnet-4'));

  const c4 = normalizeModelIdCandidates('subq:subq-savant-1.4');
  assert.ok(c4.includes('subq-savant-1.4'));
});

test('resolveReasoningSupport obeys 4-step cascade, day-0 overlay, and offline snapshot fallback', () => {
  const dir = makeTempDir();
  const cachePath = path.join(dir, 'models_dev.json');
  const overridesPath = path.join(dir, 'overrides.json');
  const snapshotPath = path.join(dir, 'snapshot.json');

  fs.writeFileSync(
    snapshotPath,
    JSON.stringify({
      version: 1,
      generatedAt: '2026-01-01T00:00:00.000Z',
      sourceUrl: 'https://models.dev/api.json',
      providers: {
        openai: {
          id: 'openai',
          models: {
            'o3-mini': {
              id: 'o3-mini',
              canonical_model_id: 'openai/o3-mini',
              reasoning: true,
              reasoning_options: { type: 'effort', values: ['low', 'medium', 'high'] },
            },
            'gpt-4o': {
              id: 'gpt-4o',
              reasoning: false,
            },
          },
        },
        qwen: {
          id: 'qwen',
          models: {
            'qwen3-235b': {
              id: 'qwen3-235b',
              reasoning: true,
              reasoning_options: { type: 'toggle' },
            },
          },
        },
      },
    }),
    'utf8',
  );

  configureReasoningRegistryPathsForTests({ cachePath, overridesPath, snapshotPath });
  try {
    // Offline snapshot fallback with aggregator + date + :free normalization
    const o3 = resolveReasoningSupport({
      providerId: 'crowllm',
      modelId: 'crowllm:openai/o3-mini-2025-04-14:free',
    });
    assert.equal(o3.supported, true);
    assert.equal(o3.mode, 'effort');
    assert.deepEqual(o3.levels, ['low', 'medium', 'high']);
    assert.equal(o3.source, 'snapshot');

    // Non-reasoning model from snapshot
    const gpt4o = resolveReasoningSupport({
      providerId: 'coarena',
      modelId: 'coarena:openai/gpt-4o',
    });
    assert.equal(gpt4o.supported, false);
    assert.equal(gpt4o.mode, 'none');
    assert.equal(gpt4o.source, 'snapshot');

    // Toggle model from snapshot
    const qwen = resolveReasoningSupport({
      providerId: 'coarena',
      modelId: 'coarena:qwen/qwen3-235b:free',
    });
    assert.equal(qwen.mode, 'toggle');
    assert.deepEqual(qwen.levels, ['off', 'on']);

    // Day-0 LOCAL_REASONING_OVERLAY
    const hydrogen = resolveReasoningSupport({
      providerId: 'gemini',
      modelId: 'gemini-4-hydrogen',
    });
    assert.equal(hydrogen.mode, 'effort');
    assert.deepEqual(hydrogen.levels, ['low', 'medium', 'high', 'xhigh']);
    assert.equal(hydrogen.default, 'high');

    const carbon = resolveReasoningSupport({
      providerId: 'gemini',
      modelId: 'gemini-4-carbon',
    });
    assert.equal(carbon.mode, 'effort');
    assert.deepEqual(carbon.levels, ['low', 'medium', 'high']);
    assert.equal(carbon.default, 'medium');

    const argon = resolveReasoningSupport({
      providerId: 'gemini',
      modelId: 'gemini-4-argon',
    });
    assert.equal(argon.mode, 'effort');
    assert.deepEqual(argon.levels, ['low', 'medium', 'high']);
    assert.equal(argon.default, 'medium');

    const savant = resolveReasoningSupport({
      providerId: 'subq',
      modelId: 'subq:subq-savant-1.4',
    });
    assert.equal(savant.mode, 'effort');
    assert.deepEqual(savant.levels, ['low', 'high', 'max']);

    const snap = resolveReasoningSupport({
      providerId: 'subq',
      modelId: 'subq:subq-snap-1.3',
    });
    assert.equal(snap.supported, false);
    assert.equal(snap.mode, 'none');

    const r1 = resolveReasoningSupport({
      providerId: 'crowllm',
      modelId: 'crowllm:deepseek/deepseek-r1:free',
    });
    assert.equal(r1.supported, true);
    assert.equal(r1.mode, 'fixed');

    // Step 2: provider_api overrides snapshot
    const fromApi = resolveReasoningSupport({
      providerId: 'coarena',
      modelId: 'coarena:openai/gpt-4o',
      rawProviderMeta: { supported_parameters: ['enable_thinking'] },
    });
    assert.equal(fromApi.mode, 'toggle');
    assert.equal(fromApi.source, 'provider_api');

    // Step 1: user_override overrides provider_api and snapshot
    saveReasoningOverride('coarena:openai/gpt-4o', {
      mode: 'effort',
      levels: ['low', 'high'],
    });
    const fromOverride = resolveReasoningSupport({
      providerId: 'coarena',
      modelId: 'coarena:openai/gpt-4o',
      rawProviderMeta: { supported_parameters: ['enable_thinking'] },
    });
    assert.equal(fromOverride.mode, 'effort');
    assert.deepEqual(fromOverride.levels, ['low', 'high']);
    assert.equal(fromOverride.source, 'user_override');
    assert.ok(getReasoningOverride('coarena:openai/gpt-4o'));

    // Resetting override to 'auto' removes it
    saveReasoningOverride('coarena:openai/gpt-4o', { mode: 'auto' });
    assert.equal(getReasoningOverride('coarena:openai/gpt-4o'), undefined);
    assert.deepEqual(loadReasoningOverrides(), {});

    // Step 4: unknown fallback
    const unknown = resolveReasoningSupport({
      providerId: 'crowllm',
      modelId: 'crowllm:mystery-brand-new-model-9000',
    });
    assert.deepEqual(unknown, {
      supported: false,
      mode: 'none',
      levels: [],
      default: null,
      source: 'unknown',
    });
  } finally {
    configureReasoningRegistryPathsForTests({
      cachePath: null,
      overridesPath: null,
      snapshotPath: null,
    });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('syncModelsDevCache writes live cache, respects TTL, and falls back on network failure', async () => {
  const dir = makeTempDir();
  const cachePath = path.join(dir, 'models_dev.json');
  const overridesPath = path.join(dir, 'overrides.json');
  const snapshotPath = path.join(dir, 'snapshot.json');

  fs.writeFileSync(
    snapshotPath,
    JSON.stringify({ version: 1, generatedAt: '2026-01-01T00:00:00Z', sourceUrl: '', providers: {} }),
    'utf8',
  );

  configureReasoningRegistryPathsForTests({ cachePath, overridesPath, snapshotPath });
  try {
    assert.equal(getModelsDevMeta().source, 'snapshot');

    let fetchCalls = 0;
    const mockFetch = (async () => {
      fetchCalls += 1;
      return new Response(
        JSON.stringify({
          openai: {
            id: 'openai',
            models: {
              'gpt-5.4': {
                id: 'gpt-5.4',
                reasoning: true,
                reasoning_options: { type: 'effort', values: ['low', 'medium', 'high', 'xhigh'] },
              },
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const meta1 = await syncModelsDevCache(true, mockFetch);
    assert.equal(meta1.source, 'live_cache');
    assert.equal(meta1.modelCount, 1);
    assert.equal(fetchCalls, 1);

    // Second call without force uses fresh cache (no fetch)
    const meta2 = await syncModelsDevCache(false, mockFetch);
    assert.equal(meta2.source, 'live_cache');
    assert.equal(fetchCalls, 1);

    const resolved = resolveReasoningSupport({ providerId: 'openai', modelId: 'gpt-5.4' });
    assert.equal(resolved.source, 'models_dev');
    assert.deepEqual(resolved.levels, ['low', 'medium', 'high', 'xhigh']);

    // Network failure on forced sync does not crash and records lastError
    const failingFetch = (async () => {
      throw new Error('network offline');
    }) as typeof fetch;
    const meta3 = await syncModelsDevCache(true, failingFetch);
    assert.equal(meta3.source, 'live_cache');
    assert.match(meta3.lastError ?? '', /network offline/);
  } finally {
    configureReasoningRegistryPathsForTests({
      cachePath: null,
      overridesPath: null,
      snapshotPath: null,
    });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('checked-in models_dev_snapshot.json loads offline and resolves major model families', () => {
  const dir = makeTempDir();
  const nonExistentCache = path.join(dir, 'does-not-exist.json');
  const overridesPath = path.join(dir, 'overrides.json');

  configureReasoningRegistryPathsForTests({
    cachePath: nonExistentCache,
    overridesPath,
    snapshotPath: null, // use real checked-in server/data/models_dev_snapshot.json
  });
  try {
    const meta = getModelsDevMeta();
    assert.equal(meta.source, 'snapshot');
    assert.ok(meta.providerCount > 10, `expected >10 providers, got ${meta.providerCount}`);
    assert.ok(meta.modelCount > 100, `expected >100 models, got ${meta.modelCount}`);

    const gpt4o = resolveReasoningSupport({ providerId: 'openai', modelId: 'gpt-4o' });
    assert.equal(gpt4o.supported, false);
    assert.equal(gpt4o.mode, 'none');
    assert.equal(gpt4o.source, 'snapshot');

    const o3Mini = resolveReasoningSupport({ providerId: 'openai', modelId: 'o3-mini' });
    assert.equal(o3Mini.supported, true);
    assert.equal(o3Mini.source, 'snapshot');
  } finally {
    configureReasoningRegistryPathsForTests({
      cachePath: null,
      overridesPath: null,
      snapshotPath: null,
    });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('LOCAL_REASONING_OVERLAY overrides stale models.dev reasoning_options: [] for SubQ Savant while keeping generic fixed behavior', () => {
  const dir = makeTempDir();
  const cachePath = path.join(dir, 'models_dev.json');
  const overridesPath = path.join(dir, 'overrides.json');
  const snapshotPath = path.join(dir, 'snapshot.json');

  fs.writeFileSync(
    cachePath,
    JSON.stringify({
      version: 1,
      generatedAt: new Date().toISOString(),
      sourceUrl: 'https://models.dev/api.json',
      providers: {
        subq: {
          id: 'subq',
          models: {
            'subq-savant-1.4': {
              id: 'subq-savant-1.4',
              reasoning: true,
              reasoning_options: [],
            },
          },
        },
        openai: {
          id: 'openai',
          models: {
            'o1-fixed-test': {
              id: 'o1-fixed-test',
              reasoning: true,
              reasoning_options: [],
            },
          },
        },
      },
    }),
    'utf8',
  );
  fs.writeFileSync(
    snapshotPath,
    JSON.stringify({ version: 1, generatedAt: '2026-01-01T00:00:00Z', sourceUrl: '', providers: {} }),
    'utf8',
  );

  configureReasoningRegistryPathsForTests({ cachePath, overridesPath, snapshotPath });
  try {
    const savant = resolveReasoningSupport({
      providerId: 'subq',
      modelId: 'subq:subq-savant-1.4',
    });
    assert.equal(savant.supported, true);
    assert.equal(savant.mode, 'effort');
    assert.deepEqual(savant.levels, ['low', 'high', 'max']);
    assert.equal(savant.default, 'high');

    const genericFixed = resolveReasoningSupport({
      providerId: 'openai',
      modelId: 'o1-fixed-test',
    });
    assert.equal(genericFixed.supported, true);
    assert.equal(genericFixed.mode, 'fixed');
    assert.deepEqual(genericFixed.levels, []);
    assert.equal(genericFixed.source, 'models_dev');
  } finally {
    configureReasoningRegistryPathsForTests({
      cachePath: null,
      overridesPath: null,
      snapshotPath: null,
    });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('resolveReasoningSupport strips universal provider prefixes (anthropic:, openai:, ollama:, openrouter:)', () => {
  const claude = resolveReasoningSupport({
    providerId: 'anthropic',
    modelId: 'anthropic:claude-sonnet-4-5',
  });
  assert.equal(claude.supported, true);
  assert.equal(claude.mode, 'effort');
  assert.ok(claude.levels.includes('high'));

  const o3 = resolveReasoningSupport({
    providerId: 'openai',
    modelId: 'openai:o3',
  });
  assert.equal(o3.supported, true);
  assert.equal(o3.mode, 'effort');

  const ollamaR1 = resolveReasoningSupport({
    providerId: 'ollama',
    modelId: 'ollama:deepseek-r1',
  });
  assert.equal(ollamaR1.supported, true);
  assert.equal(ollamaR1.mode, 'fixed');
});

test('getReasoningOverride memoizes file reads and invalidates on save or external mtime/size change', () => {
  const dir = makeTempDir();
  const cachePath = path.join(dir, 'models_dev.json');
  const overridesPath = path.join(dir, 'overrides.json');
  const snapshotPath = path.join(dir, 'snapshot.json');

  fs.writeFileSync(
    overridesPath,
    JSON.stringify({
      version: 1,
      overrides: {
        'openai:gpt-5': { mode: 'effort', levels: ['low', 'high'], updatedAt: '2026-01-01T00:00:00Z' },
      },
    }),
    'utf8',
  );

  configureReasoningRegistryPathsForTests({ cachePath, overridesPath, snapshotPath });
  const origReadFileSync = fs.readFileSync;
  let overrideReads = 0;
  (fs as unknown as { readFileSync: typeof fs.readFileSync }).readFileSync = function patched(
    this: unknown,
    p: fs.PathOrFileDescriptor,
    ...args: unknown[]
  ) {
    if (typeof p === 'string' && path.resolve(p) === path.resolve(overridesPath)) {
      overrideReads += 1;
    }
    return (origReadFileSync as (...a: unknown[]) => unknown).apply(this, [p, ...args]);
  } as typeof fs.readFileSync;

  try {
    // Repeated lookups read overrides.json only once
    for (let i = 0; i < 50; i += 1) {
      const ov = getReasoningOverride('openai:gpt-5');
      assert.equal(ov?.mode, 'effort');
      assert.equal(getReasoningOverride(`missing-model-${i}`), undefined);
    }
    assert.equal(overrideReads, 1, `expected 1 disk read for overrides, got ${overrideReads}`);

    // saveReasoningOverride updates cache immediately without extra read
    saveReasoningOverride('anthropic:claude-sonnet-4-5', { mode: 'toggle' });
    assert.equal(getReasoningOverride('anthropic:claude-sonnet-4-5')?.mode, 'toggle');
    assert.equal(overrideReads, 1);

    // External modification with different size/mtime invalidates cache cleanly
    const updatedPayload = JSON.stringify({
      version: 1,
      overrides: {
        'openai:gpt-5': { mode: 'fixed', updatedAt: '2026-02-01T00:00:00Z' },
        'custom:external-model': { mode: 'none', updatedAt: '2026-02-01T00:00:00Z' },
      },
    });
    fs.writeFileSync(overridesPath, updatedPayload, 'utf8');
    const futureTime = new Date(Date.now() + 5_000);
    fs.utimesSync(overridesPath, futureTime, futureTime);

    const reloaded = loadReasoningOverrides(overridesPath, { revalidate: true });
    assert.equal(reloaded['openai:gpt-5']?.mode, 'fixed');
    assert.equal(getReasoningOverride('openai:gpt-5')?.mode, 'fixed');
    assert.equal(getReasoningOverride('custom:external-model')?.mode, 'none');
    assert.equal(overrideReads, 2);
  } finally {
    fs.readFileSync = origReadFileSync;
    configureReasoningRegistryPathsForTests({
      cachePath: null,
      overridesPath: null,
      snapshotPath: null,
    });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('lazy-loads models_dev_snapshot.json only when live cache does not resolve the model', async () => {
  const { getModelsDevLimits, getModelsDevPricing, lookupModelsDevEntry } = await import(
    './reasoningRegistry'
  );
  const dir = makeTempDir();
  const cachePath = path.join(dir, 'models_dev.json');
  const overridesPath = path.join(dir, 'overrides.json');
  const snapshotPath = path.join(dir, 'snapshot.json');

  fs.writeFileSync(
    cachePath,
    JSON.stringify({
      version: 1,
      generatedAt: new Date().toISOString(),
      sourceUrl: 'https://models.dev/api.json',
      providers: {
        openai: {
          id: 'openai',
          models: {
            'live-only-model': {
              id: 'live-only-model',
              reasoning: true,
              reasoning_options: { type: 'effort', values: ['low', 'medium', 'high'] },
              limit: { context: 128_000, output: 16_384 },
              cost: { input: 2, output: 8, cache_read: 0.5 },
            },
          },
        },
      },
    }),
    'utf8',
  );

  fs.writeFileSync(
    snapshotPath,
    JSON.stringify({
      version: 1,
      generatedAt: '2026-01-01T00:00:00Z',
      sourceUrl: 'https://models.dev/api.json',
      providers: {
        openai: {
          id: 'openai',
          models: {
            'snapshot-only-model': {
              id: 'snapshot-only-model',
              reasoning: true,
              reasoning_options: { type: 'toggle' },
              limit: { context: 64_000, output: 4_096 },
              cost: { input: 1, output: 4 },
            },
          },
        },
      },
    }),
    'utf8',
  );

  configureReasoningRegistryPathsForTests({ cachePath, overridesPath, snapshotPath });
  const origReadFileSync = fs.readFileSync;
  let snapshotReads = 0;
  (fs as unknown as { readFileSync: typeof fs.readFileSync }).readFileSync = function patched(
    this: unknown,
    p: fs.PathOrFileDescriptor,
    ...args: unknown[]
  ) {
    if (typeof p === 'string' && path.resolve(p) === path.resolve(snapshotPath)) {
      snapshotReads += 1;
    }
    return (origReadFileSync as (...a: unknown[]) => unknown).apply(this, [p, ...args]);
  } as typeof fs.readFileSync;

  try {
    const liveRes = resolveReasoningSupport({ providerId: 'openai', modelId: 'live-only-model' });
    assert.equal(liveRes.source, 'models_dev');
    assert.equal(liveRes.mode, 'effort');
    assert.equal(lookupModelsDevEntry('openai', 'live-only-model')?.source, 'live_cache');
    assert.equal(getModelsDevLimits('openai', 'live-only-model')?.inputTokenLimit, 128_000);
    assert.equal(getModelsDevPricing('openai', 'live-only-model')?.inputPer1M, 2);
    assert.equal(snapshotReads, 0, 'snapshot should not be loaded when live cache resolves the model');

    // Fallback to snapshot when live cache misses
    const snapRes = resolveReasoningSupport({ providerId: 'openai', modelId: 'snapshot-only-model' });
    assert.equal(snapRes.source, 'snapshot');
    assert.equal(snapRes.mode, 'toggle');
    assert.equal(getModelsDevLimits('openai', 'snapshot-only-model')?.inputTokenLimit, 64_000);
    assert.equal(getModelsDevPricing('openai', 'snapshot-only-model')?.outputPer1M, 4);
    assert.equal(snapshotReads, 1, 'snapshot should be loaded once on live cache miss');
  } finally {
    fs.readFileSync = origReadFileSync;
    configureReasoningRegistryPathsForTests({
      cachePath: null,
      overridesPath: null,
      snapshotPath: null,
    });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
