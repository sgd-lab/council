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
  getResolvedProviderBaseUrl,
  isProviderConfiguredInStore,
  listProviderKeySummaries,
  maskApiKey,
  PROVIDER_KEY_DEFINITIONS,
  setProviderBaseUrl,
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

test('provider_keys.json is encrypted at rest with AES-256-GCM and auto-migrates legacy plaintext files', () => {
  const { dir, vaultPath } = makeTempVaultPath();
  const prevMaster = process.env.COUNCIL_MASTER_KEY;
  delete process.env.COUNCIL_MASTER_KEY;
  setProviderKeyStorePathForTests(vaultPath);

  try {
    // 1. Roundtrip encrypted storage using local .vault_key
    const secretKey = 'sk-super-secret-roundtrip-987654321';
    setProviderKey('tavily', { apiKey: secretKey, rpmLimit: 55 });

    const onDiskRaw = fs.readFileSync(vaultPath, 'utf8');
    assert.equal(onDiskRaw.includes(secretKey), false, 'Plaintext API key must never appear on disk');
    const parsedEnv = JSON.parse(onDiskRaw) as Record<string, unknown>;
    assert.equal(parsedEnv.encrypted, true);
    assert.equal(parsedEnv.alg, 'aes-256-gcm');
    assert.equal(fs.existsSync(path.join(dir, '.vault_key')), true);
    assert.equal(getResolvedApiKey('tavily'), secretKey);
    assert.equal(getProviderLimits('tavily').rpmLimit, 55);

    // 2. Seamless auto-migration from legacy plaintext provider_keys.json
    const legacySecret = 'legacy-plaintext-gemini-key-4242';
    fs.writeFileSync(
      vaultPath,
      JSON.stringify(
        {
          version: 1,
          providers: {
            gemini: { apiKey: legacySecret, rpmLimit: 22, updatedAt: '2026-01-01T00:00:00.000Z' },
          },
        },
        null,
        2,
      ),
      'utf8',
    );
    assert.equal(fs.readFileSync(vaultPath, 'utf8').includes(legacySecret), true);

    // Reading transparently decrypts/loads legacy plaintext AND re-encrypts on disk
    assert.equal(getResolvedApiKey('gemini'), legacySecret);
    const afterMigrationRaw = fs.readFileSync(vaultPath, 'utf8');
    assert.equal(afterMigrationRaw.includes(legacySecret), false, 'Legacy plaintext file must be re-encrypted on read');
    const migratedEnv = JSON.parse(afterMigrationRaw) as Record<string, unknown>;
    assert.equal(migratedEnv.encrypted, true);
    assert.equal(migratedEnv.alg, 'aes-256-gcm');
    assert.equal(getResolvedApiKey('gemini'), legacySecret);

    // 3. Explicit COUNCIL_MASTER_KEY env override roundtrip
    process.env.COUNCIL_MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const masterSecret = 'sk-master-key-protected-7777';
    setProviderKey('exa', { apiKey: masterSecret });
    assert.equal(fs.readFileSync(vaultPath, 'utf8').includes(masterSecret), false);
    assert.equal(getResolvedApiKey('exa'), masterSecret);
  } finally {
    setProviderKeyStorePathForTests(null);
    if (prevMaster === undefined) delete process.env.COUNCIL_MASTER_KEY;
    else process.env.COUNCIL_MASTER_KEY = prevMaster;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('universal providers support no-key local Ollama/LM Studio and custom baseUrl persistence', () => {
  const { dir, vaultPath } = makeTempVaultPath();
  setProviderKeyStorePathForTests(vaultPath);
  try {
    // Ollama and LM Studio are configured by default with no API key required
    assert.equal(isProviderConfiguredInStore('ollama'), true);
    assert.equal(getResolvedProviderBaseUrl('ollama'), 'http://127.0.0.1:11434');
    assert.equal(isProviderConfiguredInStore('lmstudio'), true);
    assert.equal(getResolvedProviderBaseUrl('lmstudio'), 'http://127.0.0.1:1234/v1');

    // Custom provider requires a baseUrl, key is optional
    assert.equal(isProviderConfiguredInStore('custom'), false);
    const savedCustom = setProviderBaseUrl('custom', 'https://vllm.lab.internal/v1/');
    assert.equal(savedCustom.configured, true);
    assert.equal(savedCustom.baseUrl, 'https://vllm.lab.internal/v1');
    assert.equal(savedCustom.requiresKey, false);
    assert.equal(getResolvedProviderBaseUrl('custom'), 'https://vllm.lab.internal/v1');

    // Rejects invalid URL schemes
    assert.throws(() => setProviderBaseUrl('custom', 'ftp://bad.example.com'), /Invalid base URL/i);

    // Clearing custom baseUrl returns to unconfigured
    const cleared = setProviderBaseUrl('custom', null);
    assert.equal(cleared.configured, false);
  } finally {
    setProviderKeyStorePathForTests(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
