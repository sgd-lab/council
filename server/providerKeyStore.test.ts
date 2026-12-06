import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  deleteProviderKey,
  getApiKeySource,
  getProviderLimits,
  getResolvedApiKey,
  listProviderKeySummaries,
  maskApiKey,
  PROVIDER_KEY_DEFINITIONS,
  setProviderKey,
  setProviderKeyStorePathForTests,
  setProviderLimits,
} from './providerKeyStore';

function makeTempVaultPath(): { dir: string; vaultPath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-keys-test-'));
  return { dir, vaultPath: path.join(dir, 'provider_keys.json') };
}

test('maskApiKey obscures secret material and handles short/empty values', () => {
  assert.equal(maskApiKey(undefined), null);
  assert.equal(maskApiKey(''), null);
  assert.equal(maskApiKey('   '), null);
  assert.equal(maskApiKey('abcd'), '••••');
  assert.equal(maskApiKey('abcdef12'), '••••12');
  assert.equal(maskApiKey('sk-subq-1234567890abcdef'), 'sk-s••••cdef');
  assert.ok(!maskApiKey('sk-subq-1234567890abcdef')!.includes('1234567890'));
});

test('vault keys override env keys, delete falls back to env, and summaries never leak raw keys', () => {
  const { dir, vaultPath } = makeTempVaultPath();
  const prevSubq = process.env.SUBQ_API_KEY;
  const prevGemini = process.env.GEMINI_API_KEY;

  setProviderKeyStorePathForTests(vaultPath);
  try {
    process.env.SUBQ_API_KEY = 'env-subq-secret-9999';
    process.env.GEMINI_API_KEY = 'MY_GEMINI_API_KEY'; // placeholder must be ignored

    assert.equal(getResolvedApiKey('gemini'), undefined);
    assert.equal(getApiKeySource('gemini'), 'none');

    assert.equal(getResolvedApiKey('subq'), 'env-subq-secret-9999');
    assert.equal(getApiKeySource('subq'), 'env');

    // Vault key takes precedence over env
    const saved = setProviderKey('subq', {
      apiKey: 'vault-subq-secret-1234',
      rpmLimit: 45,
      concurrencyLimit: 6,
    });
    assert.equal(saved.configured, true);
    assert.equal(saved.source, 'vault');
    assert.equal(saved.maskedKey, 'vaul••••1234');
    assert.equal(saved.rpmLimit, 45);
    assert.equal(saved.concurrencyLimit, 6);
    assert.equal(saved.hasLimitOverride, true);
    assert.equal(getResolvedApiKey('subq'), 'vault-subq-secret-1234');
    assert.equal(getApiKeySource('subq'), 'vault');

    // Summaries must NEVER contain full raw keys
    const summaries = listProviderKeySummaries();
    const serialized = JSON.stringify(summaries);
    assert.ok(!serialized.includes('vault-subq-secret-1234'));
    assert.ok(!serialized.includes('env-subq-secret-9999'));
    assert.equal(summaries.length, Object.keys(PROVIDER_KEY_DEFINITIONS).length);

    // Deleting vault key falls back to env key while preserving custom limits
    const afterDelete = deleteProviderKey('subq');
    assert.equal(afterDelete.source, 'env');
    assert.equal(afterDelete.maskedKey, 'env-••••9999');
    assert.equal(afterDelete.rpmLimit, 45);
    assert.equal(afterDelete.concurrencyLimit, 6);
    assert.equal(getResolvedApiKey('subq'), 'env-subq-secret-9999');

    // Updating and resetting limits
    setProviderLimits('subq', { rpmLimit: null, concurrencyLimit: null });
    assert.deepEqual(getProviderLimits('subq'), {
      rpmLimit: PROVIDER_KEY_DEFINITIONS.subq.defaultRpm,
      concurrencyLimit: PROVIDER_KEY_DEFINITIONS.subq.defaultConcurrency,
    });
  } finally {
    setProviderKeyStorePathForTests(null);
    if (prevSubq === undefined) delete process.env.SUBQ_API_KEY;
    else process.env.SUBQ_API_KEY = prevSubq;
    if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGemini;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
