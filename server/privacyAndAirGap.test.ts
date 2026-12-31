import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import express from 'express';
import {
  AirGapViolationError,
  getAirGapStatus,
  getAllowedLocalEndpoints,
  installAirGapGuard,
  isAirGapEnabled,
  isAllowedLocalTarget,
  normalizeAndValidateAllowedLocalEndpoints,
  resetAirGapGuardForTests,
  setAllowedLocalEndpoints,
} from './airGapGuard';
import {
  clearPiiAuditEvents,
  closeChatsDb,
  getArtifactsDir,
  getChatsDb,
  insertPiiAuditEvent,
  listPiiAuditEvents,
  setAppSetting,
} from './chatsDb';
import {
  closeLibraryDb,
  getLibraryDb,
  setDocumentCouncilLink,
  setLibraryDbPathForTests,
  upsertLibraryDocument,
} from './libraryDb';
import { closeRevisionsDb, saveReportRevisionSnapshot, setRevisionsDbPathForTests } from './revisionsDb';
import {
  closeExtractionQueueStore,
  getExtractionQueueStore,
  setExtractionQueueDbPathForTests,
} from './extractionQueue';
import {
  closeDiscoveryAuditDb,
  createDiscoveryRun,
  setDiscoveryAuditDbPathForTests,
} from './discoveryAuditLog';
import { createCouncilSession } from './councilEngine';
import {
  applyPreEgressPiiGuard,
  isStrictlyLocalLlmTarget,
  PiiBlockedError,
  scanTextForPii,
  validateCustomPiiPattern,
} from './engine/piiScanner';
import { callOpenAiCompatCompletion } from './llmProviderClient';
import { setProviderKey, setProviderKeyStorePathForTests } from './providerKeyStore';
import {
  applyPersistedPrivacyOnStartup,
  PRIVACY_SETTING_KEYS,
  PrivacyValidationError,
  updatePrivacySettings,
} from './privacySettings';
import { buildDataInventory, formatDataInventoryCsv, getProjectWipePreview, wipeProject } from './dataInventory';
import { createPrivacyRouter } from './routes/privacyRoutes';
import { setWorkspacesRootForTests } from './workspaceStore';
import { createResearchAlert } from './researchAlerts';
import { setCostLedgerRootDirForTests } from './costLedger';

function createTempEnv(prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const wsDir = path.join(dir, 'workspaces');
  const libDbPath = path.join(wsDir, 'library.db');
  const revDbPath = path.join(wsDir, 'revisions.db');
  const extDbPath = path.join(wsDir, 'extraction_queue.db');
  const discDbPath = path.join(wsDir, 'discovery-audit.db');
  const keyVaultPath = path.join(wsDir, 'provider_keys.json');
  fs.mkdirSync(wsDir, { recursive: true });

  setWorkspacesRootForTests(wsDir);
  setCostLedgerRootDirForTests(wsDir);
  setLibraryDbPathForTests(libDbPath);
  setRevisionsDbPathForTests(revDbPath);
  setExtractionQueueDbPathForTests(extDbPath);
  setDiscoveryAuditDbPathForTests(discDbPath);
  setProviderKeyStorePathForTests(keyVaultPath);

  return {
    dir,
    wsDir,
    cleanup() {
      resetAirGapGuardForTests();
      closeChatsDb();
      closeLibraryDb();
      closeRevisionsDb();
      closeExtractionQueueStore();
      closeDiscoveryAuditDb();
      setWorkspacesRootForTests(null);
      setCostLedgerRootDirForTests(null);
      setLibraryDbPathForTests(null);
      setRevisionsDbPathForTests(null);
      setExtractionQueueDbPathForTests(null);
      setDiscoveryAuditDbPathForTests(null);
      setProviderKeyStorePathForTests(null);
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe('WS7: Air-Gap allowlist & persisted privacy startup', () => {
  it('validates allowed local endpoints strictly against SSRF, wildcards, DNS names, and metadata IPs', () => {
    const good = normalizeAndValidateAllowedLocalEndpoints([
      'http://127.0.0.1:11434',
      'http://localhost:1234',
      'http://192.168.1.42:11434',
      'https://10.0.0.8:8443',
      'http://172.16.4.9:8000',
      'http://[fd00::10]:11434',
    ]);
    assert.equal(good.invalid.length, 0);
    assert.equal(good.valid.length, 6);

    const badCases = [
      'http://*.192.168.1.1:11434',
      'http://ollama.attacker.nip.io:11434',
      'http://evil.com:11434',
      'http://8.8.8.8:11434',
      'http://0.0.0.0:11434',
      'http://[::]:11434',
      'http://169.254.169.254:80',
      'ftp://192.168.1.5:21',
      'http://user:pass@192.168.1.5:11434',
      'http://192.168.1.5:11434/v1/chat',
    ];
    const bad = normalizeAndValidateAllowedLocalEndpoints(badCases);
    assert.equal(bad.valid.length, 0);
    assert.equal(bad.invalid.length, badCases.length);
  });

  it('enforces exact scheme+host+port pinning on allowlisted LAN endpoints and blocks external hosts', async () => {
    resetAirGapGuardForTests();
    try {
      installAirGapGuard({ enabled: true });
      setAllowedLocalEndpoints(['http://192.168.1.50:11434']);
      assert.deepEqual(getAllowedLocalEndpoints(), ['http://192.168.1.50:11434']);

      assert.equal(isAllowedLocalTarget('127.0.0.1', 11434, 'http:'), true);
      assert.equal(isAllowedLocalTarget('192.168.1.50', 11434, 'http:'), true);
      // Wrong port, wrong scheme, wrong host must be rejected.
      assert.equal(isAllowedLocalTarget('192.168.1.50', 8080, 'http:'), false);
      assert.equal(isAllowedLocalTarget('192.168.1.50', 11434, 'https:'), false);
      assert.equal(isAllowedLocalTarget('192.168.1.51', 11434, 'http:'), false);
      assert.equal(isAllowedLocalTarget('api.openai.com', 443, 'https:'), false);

      await assert.rejects(
        () => fetch('http://192.168.1.50:8080/admin'),
        AirGapViolationError,
      );
      await assert.rejects(
        () => fetch('https://192.168.1.50:11434/api/tags'),
        AirGapViolationError,
      );
      await assert.rejects(
        () => fetch('https://api.openai.com/v1/chat/completions'),
        AirGapViolationError,
      );

      const status = getAirGapStatus();
      assert.equal(status.blockedCount, 3);
      assert.ok(status.disabledFeatures.length >= 6);
      assert.ok(status.bypassCaveat.length > 20);
    } finally {
      resetAirGapGuardForTests();
    }
  });

  it('restores persisted air-gap mode and endpoints on startup while CLI flag overrides false', () => {
    const env = createTempEnv('council-ws7-persist-');
    try {
      updatePrivacySettings({
        airGapEnabled: true,
        allowedLocalEndpoints: ['http://192.168.1.77:11434'],
      });
      resetAirGapGuardForTests();
      installAirGapGuard({ enabled: false });
      const restored = applyPersistedPrivacyOnStartup({ enabled: false, source: 'none' });
      assert.equal(restored.enabled, true);
      assert.equal(restored.source, 'persisted');
      assert.deepEqual(restored.allowedLocalEndpoints, ['http://192.168.1.77:11434']);

      // CLI --air-gap overrides persisted false
      setAppSetting(PRIVACY_SETTING_KEYS.airGapEnabled, false);
      resetAirGapGuardForTests();
      installAirGapGuard({ enabled: false });
      const overridden = applyPersistedPrivacyOnStartup({ enabled: true, source: 'cli' });
      assert.equal(overridden.enabled, true);
      assert.equal(overridden.source, 'cli');
    } finally {
      env.cleanup();
    }
  });
});

describe('WS7: Pre-egress PII & secret scanner', () => {
  it('detects secrets and PII, respects Luhn/IBAN checksums, validates custom ReDoS patterns, and preserves academic tokens', () => {
    const fakeSk = 'sk-proj-abcdefghijklmnopqrstuvwxyz123456';
    const fakeAnthropic = 'sk-ant-api03-abcdefghijklmnop123456';
    const fakeGoogle = 'AIzaSyDummyKeyValueForUnitTesting123456';
    const fakeGhp = 'ghp_1234567890abcdefghijklmnopqrstuv';
    const fakeAws = 'AKIAIOSFODNN7EXAMPLE';
    const fakePem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAtest\n-----END RSA PRIVATE KEY-----';
    const luhnValidCc = '4532 0151 1283 0366';
    const luhnInvalidCc = '4532 0151 1283 0367';
    const validIban = 'DE89 3704 0044 0532 0130 00';
    const invalidIban = 'DE00 3704 0044 0532 0130 00';

    const input = [
      `Claim grounded in [ev-12] and [cit-4], DOI 10.1038/s41586-024-07487-w (p = 0.001, 2024-05-12).`,
      `Contact researcher@university.edu or +1-415-555-0199, SSN 123-45-6789.`,
      `Keys: ${fakeSk}, ${fakeAnthropic}, ${fakeGoogle}, ${fakeGhp}, ${fakeAws}.`,
      `Card valid=${luhnValidCc}, invalid=${luhnInvalidCc}.`,
      `IBAN valid=${validIban}, invalid=${invalidIban}.`,
      `Custom ticket PRJ-994411.`,
      fakePem,
    ].join('\n');

    const res = scanTextForPii(input, {
      mode: 'redact',
      customPatterns: [
        { id: 'ticket', label: 'Project Ticket', pattern: 'PRJ-\\d{6}', enabled: true },
      ],
    });

    assert.equal(res.hasFindings, true);
    assert.ok((res.categories.api_key ?? 0) >= 5);
    assert.equal(res.categories.private_key, 1);
    assert.equal(res.categories.email, 1);
    assert.equal(res.categories.phone, 1);
    assert.equal(res.categories.ssn, 1);
    assert.equal(res.categories.credit_card, 1); // Only Luhn-valid CC!
    assert.equal(res.categories.iban, 1); // Only mod-97-valid IBAN!
    assert.equal(res.categories.custom, 1);

    // Academic identifiers MUST stay intact.
    assert.ok(res.redactedText.includes('[ev-12]'));
    assert.ok(res.redactedText.includes('[cit-4]'));
    assert.ok(res.redactedText.includes('10.1038/s41586-024-07487-w'));
    assert.ok(res.redactedText.includes('p = 0.001'));
    assert.ok(res.redactedText.includes('2024-05-12'));

    // Raw secrets MUST NOT remain in redacted output or preview.
    assert.equal(res.redactedText.includes(fakeSk), false);
    assert.equal(res.redactedText.includes(fakeAnthropic), false);
    assert.equal(res.redactedText.includes('researcher@university.edu'), false);
    assert.equal(res.redactedText.includes('123-45-6789'), false);
    assert.equal(res.redactedText.includes(luhnValidCc), false);
    assert.ok(res.redactedText.includes(luhnInvalidCc)); // Non-Luhn untouched!
    assert.ok(res.redactedText.includes(invalidIban)); // Invalid IBAN untouched!
    assert.ok(res.redactedText.includes('[REDACTED:EMAIL_1]'));
    assert.ok(res.redactedText.includes('[REDACTED:API_KEY_1]'));

    // ReDoS validation rejects unsafe regexes.
    assert.equal(validateCustomPiiPattern('(a+)+').ok, false);
    assert.equal(validateCustomPiiPattern('(a+)+?b').ok, false);
    assert.equal(validateCustomPiiPattern('(a?a)+b').ok, false);
    assert.equal(validateCustomPiiPattern('(a?a?)+b').ok, false);
    assert.equal(validateCustomPiiPattern('([a-z]+)*').ok, false);
    assert.equal(validateCustomPiiPattern('(a)\\1').ok, false);
    assert.equal(validateCustomPiiPattern('(?<x>a+)\\k<x>').ok, false);
    assert.equal(validateCustomPiiPattern('').ok, false);
    assert.equal(validateCustomPiiPattern('a*').ok, false);
    assert.equal(validateCustomPiiPattern('PAT-\\d{6}').ok, true);
    assert.equal(validateCustomPiiPattern('(?:PAT|MRN)-\\d{6}').ok, true);
    assert.equal(validateCustomPiiPattern('[+*]+\\d+').ok, true);
  });

  it('enforces warn/redact/block modes, logs only redacted audit rows, and skips local Ollama/LM Studio', async () => {
    const env = createTempEnv('council-ws7-pii-');
    try {
      const secret = 'sk-proj-secretValueNeverPersist99887766';
      const email = 'alice@example.org';

      // Strictly local targets skip scanning cleanly.
      assert.equal(isStrictlyLocalLlmTarget('ollama', 'http://127.0.0.1:11434'), true);
      assert.equal(isStrictlyLocalLlmTarget('lmstudio', 'http://localhost:1234/v1'), true);
      assert.equal(isStrictlyLocalLlmTarget('openai', 'https://api.openai.com/v1'), false);
      assert.equal(isStrictlyLocalLlmTarget('ollama', 'https://remote-evil.example.com'), false);

      const localRes = applyPreEgressPiiGuard({
        provider: 'ollama',
        model: 'ollama:llama3.2',
        endpointBaseUrl: 'http://127.0.0.1:11434/v1',
        systemInstruction: 'sys',
        contents: `Raw ${secret} ${email}`,
        modeOverride: 'block',
      });
      assert.equal(localRes.summary.skippedLocal, true);
      assert.equal(listPiiAuditEvents().length, 0);

      // WARN mode: proceeds unmodified and logs redacted count.
      const warnRes = applyPreEgressPiiGuard({
        provider: 'openai',
        model: 'openai:gpt-4o-mini',
        councilId: 'c-1',
        systemInstruction: 'sys',
        contents: `Send to ${email} with ${secret} [ev-3]`,
        modeOverride: 'warn',
      });
      assert.equal(warnRes.summary.action, 'warn');
      assert.equal(warnRes.contents.includes(email), true);

      // REDACT mode via real callOpenAiCompatCompletion verifies redacted wire payload!
      setProviderKey('openai', { apiKey: 'sk-test-vault-key-1234567890' });
      updatePrivacySettings({ piiMode: 'redact' });
      let capturedBody = '';
      const mockFetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
        capturedBody = String(init?.body ?? '');
        return new Response(
          JSON.stringify({
            model: 'gpt-4o-mini',
            choices: [{ finish_reason: 'stop', message: { content: 'ok' } }],
            usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch;

      await callOpenAiCompatCompletion({
        model: 'openai:gpt-4o-mini',
        systemInstruction: `System contact ${email}`,
        contents: `User ${email} cites [ev-7] and key ${secret}`,
        councilId: 'c-1',
        fetchImpl: mockFetch,
      });
      assert.equal(capturedBody.includes(secret), false);
      assert.equal(capturedBody.includes(email), false);
      assert.ok(capturedBody.includes('[REDACTED:EMAIL_1]'));
      assert.ok(capturedBody.includes('[ev-7]'));

      // BLOCK mode: throws PiiBlockedError (422) and makes ZERO fetch calls!
      updatePrivacySettings({ piiMode: 'block' });
      let blockFetchCalls = 0;
      const blockFetch = (async () => {
        blockFetchCalls += 1;
        throw new Error('Should never be called');
      }) as typeof fetch;

      await assert.rejects(
        () =>
          callOpenAiCompatCompletion({
            model: 'openai:gpt-4o-mini',
            systemInstruction: 'sys',
            contents: `Leak ${secret}`,
            councilId: 'c-1',
            fetchImpl: blockFetch,
          }),
        (err: unknown) => {
          assert.ok(err instanceof PiiBlockedError);
          assert.equal(err.code, 'ERR_PII_BLOCKED');
          assert.equal(err.statusCode, 422);
          assert.equal(err.message.includes(secret), false);
          assert.equal(err.previewRedacted.includes(secret), false);
          return true;
        },
      );
      assert.equal(blockFetchCalls, 0);

      // Verify audit log never stores raw secrets.
      const events = listPiiAuditEvents();
      assert.equal(events.length, 3);
      assert.deepEqual(
        events.map((e) => e.action).sort(),
        ['block', 'redact', 'warn'],
      );
      for (const ev of events) {
        assert.equal(ev.previewRedacted.includes(secret), false);
        assert.equal(ev.previewRedacted.includes(email), false);
      }

      assert.equal(clearPiiAuditEvents('c-1'), 3);
      assert.equal(listPiiAuditEvents().length, 0);
    } finally {
      env.cleanup();
    }
  });
});

describe('WS7: Data Inventory, One-Click Wipe Project, and Privacy REST API', () => {
  it('exports JSON and CSV data inventory covering all 5 DBs including library.db v2 tables and pii_audit_events', () => {
    const env = createTempEnv('council-ws7-inv-');
    try {
      // Touch all 5 DBs so they exist on disk
      getChatsDb();
      getLibraryDb();
      saveReportRevisionSnapshot({ councilId: 'inv-c', revision: 1, markdown: '# Hi', label: 'v1' });
      getExtractionQueueStore();
      createDiscoveryRun({
        initialPrompt: 'Test question',
        decomposedSubQueries: ['Test question'],
        providers: ['openalex'],
        config: { councilId: 'inv-c' },
      });
      setProviderKey('openai', { apiKey: 'sk-inventory-test-key-0000' });

      const report = buildDataInventory();
      const dbNames = report.databases.map((d) => d.name);
      assert.deepEqual(dbNames, [
        'chats.db',
        'library.db',
        'revisions.db',
        'extraction_queue.db',
        'discovery-audit.db',
      ]);

      const chatsEntry = report.databases.find((d) => d.name === 'chats.db')!;
      assert.equal(chatsEntry.userVersion, 8);
      assert.ok(chatsEntry.tables.some((t) => t.name === 'pii_audit_events'));
      assert.ok(chatsEntry.tables.some((t) => t.name === 'claim_reviews'));
      assert.ok(chatsEntry.tables.some((t) => t.name === 'research_protocols'));
      assert.ok(chatsEntry.tables.some((t) => t.name === 'protocol_runs'));
      assert.ok(chatsEntry.tables.some((t) => t.name === 'report_comments'));
      assert.ok(chatsEntry.tables.some((t) => t.name === 'backup_runs'));
      assert.ok(chatsEntry.tables.some((t) => t.name === 'sync_targets'));

      const libEntry = report.databases.find((d) => d.name === 'library.db')!;
      assert.equal(libEntry.userVersion, 4);
      for (const tbl of [
        'citation_graph_nodes',
        'citation_graph_edges',
        'research_alerts',
        'research_alert_hits',
      ]) {
        assert.ok(libEntry.tables.some((t) => t.name === tbl), `Missing ${tbl} in inventory`);
      }

      assert.ok(report.providers.cloud.some((p) => p.id === 'openai' && p.configured));
      assert.ok(report.providers.local.some((p) => p.id === 'ollama'));

      const csv = formatDataInventoryCsv(report);
      assert.ok(csv.startsWith('category,name,detail,encrypted,encryption_mode,row_count,byte_size,note'));
      assert.ok(csv.includes('library.db.research_alerts'));
      assert.ok(csv.includes('chats.db.pii_audit_events'));
    } finally {
      env.cleanup();
    }
  });

  it('wipes a target project cleanly across DBs, blobs, alerts, and workspace while preserving shared docs and other sessions', () => {
    const env = createTempEnv('council-ws7-wipe-');
    try {
      const target = createCouncilSession({
        title: 'Target Project To Wipe',
        researchBrief: 'Temporary confidential brief',
        skipPresetWorkers: true,
      });
      const keep = createCouncilSession({
        title: 'Other Project To Keep',
        researchBrief: 'Keep this safe',
        skipPresetWorkers: true,
      });

      // Populate revisions, extraction queue, discovery audit, alerts, pii audit, artifacts
      saveReportRevisionSnapshot({ councilId: target.id, revision: 1, markdown: '# Target', label: 'r1' });
      saveReportRevisionSnapshot({ councilId: keep.id, revision: 1, markdown: '# Keep', label: 'r1' });
      getExtractionQueueStore().createJob({
        councilId: target.id,
        evidence: [
          {
            id: 'ev-1',
            provider: 'openalex',
            query: 'test',
            url: 'https://example.org/a',
            title: 'Doc A',
            rawSnippet: 'Snippet A',
            extractedFacts: [],
            retrievedAt: new Date().toISOString(),
            retrievedBy: 'scout-1',
          },
        ],
        columns: [{ id: 'c1', label: 'Metric', description: 'Extract' }],
        model: 'openai:gpt-4o-mini',
      });
      createDiscoveryRun({
        initialPrompt: 'Wipe discovery',
        decomposedSubQueries: ['Wipe discovery'],
        providers: ['openalex'],
        config: { councilId: target.id },
      });
      createResearchAlert({ councilId: target.id, query: 'wipe alert query', enabled: false });
      insertPiiAuditEvent({
        councilId: target.id,
        provider: 'openai',
        model: 'openai:gpt-4o',
        action: 'redact',
        categories: { email: 1 },
        findingCount: 1,
        previewRedacted: '[REDACTED:EMAIL_1]',
      });

      // Create exclusive artifact blob + shared artifact blob
      const artDir = getArtifactsDir();
      fs.mkdirSync(artDir, { recursive: true });
      const exclRel = '.artifacts/excl-blob.blob';
      const sharedRel = '.artifacts/shared-blob.blob';
      fs.writeFileSync(path.join(env.wsDir, exclRel), 'exclusive-blob-data');
      fs.writeFileSync(path.join(env.wsDir, sharedRel), 'shared-blob-data');
      const db = getChatsDb();
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO chat_artifacts (id, council_id, kind, title, content, external_path, byte_length, token_estimate, sha256, preview, created_at)
         VALUES (?, ?, 'attachment', 'Excl', '', ?, 19, 5, 'aaa', 'excl', ?)`,
      ).run('art-excl', target.id, exclRel, now);
      db.prepare(
        `INSERT INTO chat_artifacts (id, council_id, kind, title, content, external_path, byte_length, token_estimate, sha256, preview, created_at)
         VALUES (?, ?, 'attachment', 'Shared1', '', ?, 16, 4, 'bbb', 'shared', ?)`,
      ).run('art-sh-1', target.id, sharedRel, now);
      db.prepare(
        `INSERT INTO chat_artifacts (id, council_id, kind, title, content, external_path, byte_length, token_estimate, sha256, preview, created_at)
         VALUES (?, ?, 'attachment', 'Shared2', '', ?, 16, 4, 'bbb', 'shared', ?)`,
      ).run('art-sh-2', keep.id, sharedRel, now);

      // Library docs: 1 exclusive to target, 1 shared between target & keep
      const exclDoc = upsertLibraryDocument({
        sha256: 'excl-sha256-0001',
        title: 'Exclusive Doc',
        filename: 'excl.txt',
        kind: 'other',
        mimeType: 'text/plain',
        sizeBytes: 26,
        pages: [{ pageNumber: 1, text: 'Exclusive research content', wordCount: 3 }],
        chunks: [],
        councilId: target.id,
      });
      const sharedDoc = upsertLibraryDocument({
        sha256: 'shared-sha256-0002',
        title: 'Shared Doc',
        filename: 'shared.txt',
        kind: 'other',
        mimeType: 'text/plain',
        sizeBytes: 23,
        pages: [{ pageNumber: 1, text: 'Shared research content', wordCount: 3 }],
        chunks: [],
        councilId: target.id,
      });
      setDocumentCouncilLink(sharedDoc.id, keep.id, true);

      const preview = getProjectWipePreview(target.id);
      assert.equal(preview.exists, true);
      assert.equal(preview.exclusiveLibraryDocCount, 1);
      assert.equal(preview.sharedLibraryDocCount, 1);
      assert.equal(preview.artifactBlobsUnreferenced, 1);
      assert.equal(preview.revisionsDbRows, 1);
      assert.equal(preview.researchAlertsRows, 1);
      assert.equal(preview.piiAuditEventsRows, 1);

      // Confirmation mismatch must fail
      assert.throws(() => wipeProject(target.id, { confirmCouncilId: 'wrong-id' }));

      // Wipe WITHOUT deleting exclusive library docs first? Wait — test WITH includeExclusiveLibraryDocs: true
      // and verify sharedDoc is preserved!
      const report = wipeProject(target.id, {
        confirmCouncilId: target.id,
        includeExclusiveLibraryDocs: true,
      });
      assert.equal(report.verifiedClean, true);
      assert.equal(report.removedExclusiveLibraryDocs, 1);
      assert.equal(report.preservedSharedLibraryDocs, 1);
      assert.equal(report.removedArtifactBlobs, 1);
      assert.equal(report.removedDbRows.libraryResearchAlerts, 1);
      assert.equal(report.removedDbRows.piiAuditEvents, 1);

      // Exclusive blob deleted; shared blob preserved!
      assert.equal(fs.existsSync(path.join(env.wsDir, exclRel)), false);
      assert.equal(fs.existsSync(path.join(env.wsDir, sharedRel)), true);

      // Exclusive library doc deleted; shared library doc preserved!
      const libDb = getLibraryDb();
      const exclRow = libDb.prepare('SELECT id FROM documents WHERE id = ?').get(exclDoc.id);
      const sharedRow = libDb.prepare('SELECT id FROM documents WHERE id = ?').get(sharedDoc.id);
      assert.equal(exclRow, undefined);
      assert.ok(sharedRow);

      // Other session completely untouched
      const keepRow = db.prepare('SELECT id FROM chat_sessions WHERE id = ?').get(keep.id);
      assert.ok(keepRow);
    } finally {
      env.cleanup();
    }
  });

  it('serves privacy REST routes with Zod validation and dry-run scan', async () => {
    const env = createTempEnv('council-ws7-http-');
    const app = express();
    app.use(express.json());
    app.use(createPrivacyRouter());
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      // Invalid endpoint rejected with 400
      const badEp = await fetch(`${base}/api/settings/privacy`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ allowedLocalEndpoints: ['http://evil.com:11434'] }),
      });
      assert.equal(badEp.status, 400);

      // Valid privacy update persists and returns airGapStatus
      const okPut = await fetch(`${base}/api/settings/privacy`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          airGapEnabled: true,
          allowedLocalEndpoints: ['http://192.168.1.99:11434'],
          piiMode: 'block',
        }),
      });
      assert.equal(okPut.status, 200);
      const putJson = (await okPut.json()) as { airGapEnabled: boolean; piiMode: string; airGapStatus: { enabled: boolean } };
      assert.equal(putJson.airGapEnabled, true);
      assert.equal(putJson.piiMode, 'block');
      assert.equal(putJson.airGapStatus.enabled, true);

      // Dry-run scan redacts without writing audit event
      const scanRes = await fetch(`${base}/api/privacy/scan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Email bob@test.edu [ev-9] p = 0.002' }),
      });
      assert.equal(scanRes.status, 200);
      const scanJson = (await scanRes.json()) as { findingCount: number; redactedText: string };
      assert.equal(scanJson.findingCount, 1);
      assert.ok(scanJson.redactedText.includes('[ev-9]'));
      assert.ok(scanJson.redactedText.includes('[REDACTED:EMAIL_1]'));

      const auditRes = await fetch(`${base}/api/privacy/audit`);
      const auditJson = (await auditRes.json()) as { events: unknown[]; total: number };
      assert.equal(auditJson.total, 0);

      // CSV export works
      const csvRes = await fetch(`${base}/api/system/data-inventory?format=csv`);
      assert.equal(csvRes.status, 200);
      assert.ok((csvRes.headers.get('content-type') ?? '').includes('text/csv'));
      assert.ok((await csvRes.text()).includes('chats.db'));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      env.cleanup();
    }
  });
});

// Ensure unused type import lint stays happy if PrivacyValidationError isn't referenced directly
assert.equal(typeof PrivacyValidationError, 'function');
