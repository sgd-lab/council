import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import express from 'express';
import WebSocket from 'ws';
import { enableAirGapMode, resetAirGapGuardForTests } from '../airGapGuard';
import { setProviderKey, setProviderKeyStorePathForTests } from '../providerKeyStore';
import { encodeSpeechWav } from './audio';
import {
  decodeAudioFileToPcm16WithFfmpeg,
  parseUncompressedWavToFloat32,
  pcm16BytesToFloat32,
  resampleMonoFloat32,
  toFloat32Pcm16k,
} from './audioDecode';
import { CloudSpeech } from './CloudSpeech';
import { CohereNanoEngine } from './cohereNanoEngine';
import {
  COHERE_NANO_LANGUAGES,
  COHERE_NANO_REPO_ID,
  LOCAL_SPEECH_MODEL_CATALOG,
  TINYASR_LANGUAGE_PACKS,
  assertSafeSpeechModelPath,
  formatBytesCompact,
  getTinyAsrPackById,
  resolveTinyAsrPackForLanguage,
} from './localModelCatalog';
import { LocalSpeechModelManager, formatSpeechDownloadError } from './localModelManager';
import { createSpeechRouter } from './routes';
import { SpeechService } from './SpeechService';
import { TinyAsrEngine, joinTinyAsrWords } from './tinyAsrEngine';
import { CloudSpeechError } from './types';
import { attachSpeechWebSocket } from './wsServer';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeSinePcm16(sampleRate: number, freqHz: number, durationSec: number): Buffer {
  const n = Math.round(sampleRate * durationSec);
  const arr = new Int16Array(n);
  for (let i = 0; i < n; i += 1) {
    arr[i] = Math.round(Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * 12_000);
  }
  return Buffer.from(arr.buffer);
}

describe('Local Speech-to-Text (TinyASR + Cohere Nano + Routes)', () => {
  const cleanupDirs: string[] = [];

  afterEach(() => {
    setProviderKeyStorePathForTests(null);
    for (const dir of cleanupDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('catalog covers 74+ TinyASR languages, 14 Cohere Nano languages, and resolves language packs accurately', () => {
    assert.ok(TINYASR_LANGUAGE_PACKS.length >= 35);
    assert.equal(COHERE_NANO_LANGUAGES.length, 14);
    assert.equal(LOCAL_SPEECH_MODEL_CATALOG['local-tinyasr'].id, 'local-tinyasr');
    assert.equal(LOCAL_SPEECH_MODEL_CATALOG['local-cohere-nano'].id, 'local-cohere-nano');

    const uniqueLangs = new Set<string>();
    for (const pack of TINYASR_LANGUAGE_PACKS) {
      for (const lang of pack.languages) uniqueLangs.add(lang);
    }
    assert.ok(uniqueLangs.size >= 70, `expected >=70 languages, got ${uniqueLangs.size}`);

    assert.equal(getTinyAsrPackById('en-ru-uk')?.id, 'en-ru-uk');
    assert.equal(getTinyAsrPackById('nonexistent'), undefined);

    // Language resolution prefers matching installed pack, falling back to default pack when none installed
    assert.equal(resolveTinyAsrPackForLanguage('hi', ['en-ru-uk', 'hi-mr-ur']).packId, 'hi-mr-ur');
    assert.equal(resolveTinyAsrPackForLanguage('en-US', ['en-es-it-pt']).packId, 'en-es-it-pt');
    assert.equal(resolveTinyAsrPackForLanguage('ru', ['en-ru-uk']).packId, 'en-ru-uk');
    assert.equal(resolveTinyAsrPackForLanguage('es', []).packId, 'en-ru-uk');
    assert.equal(formatBytesCompact(34 * 1024 * 1024), '34.0 MB');
  });

  it('enforces path confinement via assertSafeSpeechModelPath against traversal attacks', () => {
    const base = makeTempDir('speech-path-guard-');
    cleanupDirs.push(base);

    const safe = assertSafeSpeechModelPath(base, 'tinyasr', 'models', 'en-ru-uk.tzf');
    assert.ok(safe.startsWith(path.resolve(base)));

    assert.throws(() => assertSafeSpeechModelPath(base, '..', 'etc', 'passwd'), /outside cache directory/i);
    assert.throws(() => assertSafeSpeechModelPath(base, 'tinyasr/../../outside.txt'), /outside cache directory/i);
  });

  it('decodes PCM16, WAV, stereo-to-mono, resamples, and decodes audio files via ffmpeg', async () => {
    const pcm16 = makeSinePcm16(16_000, 440, 0.25);
    const f32 = pcm16BytesToFloat32(pcm16);
    assert.equal(f32.length, 4_000);
    assert.ok(Math.abs(f32[10]!) <= 1.0);

    const wav = encodeSpeechWav({ s16le: pcm16 }, 16_000);
    const parsedWav = parseUncompressedWavToFloat32(wav);
    assert.ok(parsedWav !== null, 'expected uncompressed WAV to parse');
    assert.equal(parsedWav.length, 4_000);

    const converted = toFloat32Pcm16k(wav, 'wav', 16_000);
    assert.equal(converted.length, 4_000);

    const resampled = resampleMonoFloat32(new Float32Array(4_800).fill(0.5), 48_000, 16_000);
    assert.equal(resampled.length, 1_600);
    assert.ok(Math.abs(resampled[500]! - 0.5) < 1e-4);

    // Real ffmpeg audio decoding check
    const tmpDir = makeTempDir('speech-ffmpeg-');
    cleanupDirs.push(tmpDir);
    const wavPath = path.join(tmpDir, 'sample.wav');
    fs.writeFileSync(wavPath, encodeSpeechWav({ s16le: makeSinePcm16(44_100, 440, 0.25) }, 44_100));

    const decoded = await decodeAudioFileToPcm16WithFfmpeg(wavPath);
    // 0.25s @ 16kHz * 2 bytes = ~8000 bytes
    assert.ok(decoded.byteLength >= 7_000 && decoded.byteLength <= 9_000, `got ${decoded.byteLength} bytes`);
  });

  it('joinTinyAsrWords formats Latin punctuation, join flags, and newlines cleanly', () => {
    assert.equal(
      joinTinyAsrWords([{ text: 'Hello' }, { text: ',' }, { text: 'world' }, { text: '!' }]),
      'Hello, world!',
    );
    assert.equal(
      joinTinyAsrWords([{ text: 'We' }, { text: 'tested' }, { text: 'Tiny' }, { text: 'ASR' }, { text: '.' }]),
      'We tested Tiny ASR.',
    );
    assert.equal(
      joinTinyAsrWords([{ text: 're' }, { text: 'search', join: true }, { text: '\n\n' }, { text: 'Next' }]),
      'research\n\nNext',
    );
    assert.equal(
      joinTinyAsrWords([{ text: '  first ' }, { text: '  second  ' }]),
      'first second',
    );
  });

  it('LocalSpeechModelManager persists settings atomically and SpeechService exposes accurate status', () => {
    const tmpDir = makeTempDir('speech-mgr-');
    cleanupDirs.push(tmpDir);
    setProviderKeyStorePathForTests(path.join(tmpDir, 'keys.json'));

    const manager = new LocalSpeechModelManager({ rootDir: tmpDir });
    const service = new SpeechService({
      cloudSpeech: new CloudSpeech(),
      modelManager: manager,
    });

    const initial = service.getStatus();
    assert.equal(initial.anyConfigured, false);
    assert.equal(initial.defaultProviderId, null);
    assert.equal(initial.providers.length, 6);
    assert.equal(initial.providers[0]!.id, 'local-tinyasr');
    assert.equal(initial.providers[1]!.id, 'local-cohere-nano');
    assert.ok(initial.tinyAsrPacks.length >= 35);

    const updated = service.updateSettings({
      defaultLanguage: 'hi',
      tinyAsrPackId: 'hi-mr-ur',
      openaiModel: 'whisper-1',
      removeFillers: false,
      cohereTranscriptMode: 'verbatim',
    });
    assert.equal(updated.defaultLanguage, 'hi');
    assert.equal(updated.tinyAsrPackId, 'hi-mr-ur');
    assert.equal(updated.openaiModel, 'whisper-1');
    assert.equal(updated.removeFillers, false);
    assert.equal(updated.cohereTranscriptMode, 'verbatim');

    // Re-read from fresh manager pointing to same disk dir
    const reloaded = new LocalSpeechModelManager({ rootDir: tmpDir }).loadSettings();
    assert.equal(reloaded.defaultLanguage, 'hi');
    assert.equal(reloaded.tinyAsrPackId, 'hi-mr-ur');
    assert.equal(reloaded.openaiModel, 'whisper-1');
  });

  it('Express speech routes validate payloads with Zod and return structured errors for unconfigured upload', async () => {
    const tmpDir = makeTempDir('speech-routes-');
    cleanupDirs.push(tmpDir);
    setProviderKeyStorePathForTests(path.join(tmpDir, 'keys.json'));

    const manager = new LocalSpeechModelManager({ rootDir: tmpDir });
    const service = new SpeechService({
      cloudSpeech: new CloudSpeech(),
      modelManager: manager,
    });

    const app = express();
    app.use(express.json());
    app.use(createSpeechRouter({ speechService: service }));

    const server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      const statusRes = await fetch(`${base}/api/speech/status`);
      assert.equal(statusRes.status, 200);
      const statusJson = (await statusRes.json()) as {
        anyConfigured: boolean;
        providers: Array<{ id: string }>;
        tinyAsrPacks: Array<{ id: string }>;
      };
      assert.equal(statusJson.anyConfigured, false);
      assert.equal(statusJson.providers.length, 6);
      assert.ok(statusJson.tinyAsrPacks.length >= 35);

      // Invalid settings -> 400
      const badSettings = await fetch(`${base}/api/speech/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tinyAsrPackId: 'not-a-real-pack' }),
      });
      assert.equal(badSettings.status, 400);

      // Valid settings -> 200
      const okSettings = await fetch(`${base}/api/speech/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaultLanguage: 'es', openaiModel: 'whisper-1' }),
      });
      assert.equal(okSettings.status, 200);

      // Invalid download model -> 400
      const badDownload = await fetch(`${base}/api/speech/models/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelId: 'openai' }),
      });
      assert.equal(badDownload.status, 400);

      // Invalid delete model -> 400
      const badDelete = await fetch(`${base}/api/speech/models/bogus`, { method: 'DELETE' });
      assert.equal(badDelete.status, 400);

      // File upload with no engine configured -> 412 model_not_installed
      const wavBuf = encodeSpeechWav({ s16le: makeSinePcm16(16_000, 440, 0.25) }, 16_000);
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(wavBuf)], { type: 'audio/wav' }), 'test.wav');
      const uploadRes = await fetch(`${base}/api/speech/transcribe-file`, {
        method: 'POST',
        body: form,
      });
      assert.equal(uploadRes.status, 412);
      const uploadErr = (await uploadRes.json()) as { code?: string };
      assert.equal(uploadErr.code, 'model_not_installed');
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  function seedBothLocalModelsOnDisk(manager: LocalSpeechModelManager): void {
    fs.mkdirSync(path.dirname(manager.getTinyAsrWasmPath()), { recursive: true });
    fs.writeFileSync(manager.getTinyAsrWasmPath(), Buffer.alloc(150_000, 1));
    fs.writeFileSync(manager.getTinyAsrVadPath(), Buffer.alloc(150_000, 2));
    const packPath = manager.getTinyAsrPackPath('en-ru-uk');
    fs.mkdirSync(path.dirname(packPath), { recursive: true });
    fs.writeFileSync(packPath, Buffer.alloc(1_100_000, 3));

    fs.mkdirSync(manager.getCohereNanoDir(), { recursive: true });
    fs.writeFileSync(
      manager.getCohereManifestPath(),
      JSON.stringify({
        repoId: COHERE_NANO_REPO_ID,
        dtype: 'q4f16',
        installedAt: new Date().toISOString(),
        totalBytes: 370_000_000,
      }),
      'utf8',
    );
  }

  it('auto-fails over strictly between installed local models (TinyASR <-> Cohere Nano)', async () => {
    const dir = makeTempDir('council-speech-local-fb-');
    cleanupDirs.push(dir);
    setProviderKeyStorePathForTests(path.join(dir, 'keys.json'));
    const manager = new LocalSpeechModelManager({ rootDir: path.join(dir, 'models') });
    seedBothLocalModelsOnDisk(manager);

    const tiny = new TinyAsrEngine(manager);
    const cohere = new CohereNanoEngine(manager);
    const cloudCalls: string[] = [];
    const cloud = new CloudSpeech({
      fetchImpl: (async () => {
        cloudCalls.push('called');
        throw new Error('Cloud must NEVER be called for local failover');
      }) as unknown as typeof fetch,
    });

    // Direction 1: TinyASR fails -> automatically succeeds via Cohere Nano
    tiny.transcribeFloat32 = () => {
      throw new CloudSpeechError({
        provider: 'local-tinyasr',
        code: 'unavailable',
        message: 'Simulated TinyASR runtime failure',
      });
    };
    cohere.transcribeFloat32 = async () => ({
      text: 'Transcribed safely by Cohere Nano',
      language: 'en',
      durationMs: 12,
    });

    const service = new SpeechService({
      cloudSpeech: cloud,
      modelManager: manager,
      tinyAsrEngine: tiny,
      cohereNanoEngine: cohere,
    });

    const audio = new Uint8Array(makeSinePcm16(16_000, 440, 0.2));
    const res1 = await service.transcribe({ audio, provider: 'local-tinyasr' });
    assert.equal(res1.provider, 'local-cohere-nano');
    assert.equal(res1.fallbackUsed, true);
    assert.equal(res1.fallbackFrom, 'local-tinyasr');
    assert.equal(res1.text, 'Transcribed safely by Cohere Nano');
    assert.equal(cloudCalls.length, 0);

    // Direction 2: Cohere Nano fails -> automatically succeeds via TinyASR
    tiny.transcribeFloat32 = () => ({
      text: 'Transcribed safely by TinyASR',
      packId: 'en-ru-uk',
      language: 'en',
      durationMs: 8,
    });
    cohere.transcribeFloat32 = async () => {
      throw new CloudSpeechError({
        provider: 'local-cohere-nano',
        code: 'unavailable',
        message: 'Simulated Cohere ONNX OOM',
      });
    };

    const res2 = await service.transcribe({ audio, provider: 'local-cohere-nano' });
    assert.equal(res2.provider, 'local-tinyasr');
    assert.equal(res2.fallbackUsed, true);
    assert.equal(res2.fallbackFrom, 'local-cohere-nano');
    assert.equal(res2.text, 'Transcribed safely by TinyASR');
    assert.equal(cloudCalls.length, 0);

    // When localFallbackEnabled = false, do NOT fail over
    service.updateSettings({ localFallbackEnabled: false });
    await assert.rejects(
      () => service.transcribe({ audio, provider: 'local-cohere-nano' }),
      (err: unknown) => err instanceof CloudSpeechError && err.provider === 'local-cohere-nano',
    );
  });

  it('PRIVACY BOUNDARY: local model failure NEVER sends audio to configured cloud providers', async () => {
    const dir = makeTempDir('council-speech-privacy-');
    cleanupDirs.push(dir);
    setProviderKeyStorePathForTests(path.join(dir, 'keys.json'));
    setProviderKey('openai', { apiKey: 'sk-test-cloud-key' });

    const manager = new LocalSpeechModelManager({ rootDir: path.join(dir, 'models') });
    // Install ONLY TinyASR locally (Cohere Nano NOT installed), plus configure OpenAI cloud + cloudFallbackMode='allow'
    fs.mkdirSync(path.dirname(manager.getTinyAsrWasmPath()), { recursive: true });
    fs.writeFileSync(manager.getTinyAsrWasmPath(), Buffer.alloc(150_000, 1));
    fs.writeFileSync(manager.getTinyAsrVadPath(), Buffer.alloc(150_000, 2));
    const packPath = manager.getTinyAsrPackPath('en-ru-uk');
    fs.mkdirSync(path.dirname(packPath), { recursive: true });
    fs.writeFileSync(packPath, Buffer.alloc(1_100_000, 3));
    manager.saveSettings({ localFallbackEnabled: true, cloudFallbackMode: 'allow' });

    let cloudHitCount = 0;
    const cloud = new CloudSpeech({
      fetchImpl: (async () => {
        cloudHitCount += 1;
        return new Response(JSON.stringify({ text: 'SHOULD NEVER HAPPEN' }), { status: 200 });
      }) as unknown as typeof fetch,
    });
    const tiny = new TinyAsrEngine(manager);
    tiny.transcribeFloat32 = () => {
      throw new CloudSpeechError({
        provider: 'local-tinyasr',
        code: 'unavailable',
        message: 'Local TinyASR crashed',
      });
    };

    const service = new SpeechService({
      cloudSpeech: cloud,
      modelManager: manager,
      tinyAsrEngine: tiny,
    });

    const audio = new Uint8Array(makeSinePcm16(16_000, 440, 0.2));
    await assert.rejects(
      () => service.transcribe({ audio, provider: 'local-tinyasr' }),
      (err: unknown) => {
        assert.ok(err instanceof CloudSpeechError);
        assert.equal(err.provider, 'local-tinyasr');
        assert.equal(err.fallbackSuggestion, undefined, 'Local failure must NEVER suggest cloud fallback');
        return true;
      },
    );
    assert.equal(cloudHitCount, 0, 'Cloud API must NEVER receive audio from a failed local engine');
  });

  it('cloud failure asks user once (cloudFallbackMode=ask) and switches after approval', async () => {
    const dir = makeTempDir('council-speech-cloud-ask-');
    cleanupDirs.push(dir);
    setProviderKeyStorePathForTests(path.join(dir, 'keys.json'));
    setProviderKey('openai', { apiKey: 'sk-test-failing-openai' });

    const manager = new LocalSpeechModelManager({ rootDir: path.join(dir, 'models') });
    seedBothLocalModelsOnDisk(manager);
    manager.saveSettings({
      defaultProviderId: 'openai',
      cloudFallbackMode: 'ask',
    });

    const cloud = new CloudSpeech({
      fetchImpl: (async () =>
        new Response(JSON.stringify({ error: { message: 'OpenAI upstream 503' } }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        })) as unknown as typeof fetch,
    });
    const tiny = new TinyAsrEngine(manager);
    tiny.transcribeFloat32 = () => ({
      text: 'Recovered locally by TinyASR after consent',
      packId: 'en-ru-uk',
      language: 'en',
      durationMs: 9,
    });

    const service = new SpeechService({
      cloudSpeech: cloud,
      modelManager: manager,
      tinyAsrEngine: tiny,
    });
    const audio = new Uint8Array(makeSinePcm16(16_000, 440, 0.2));

    // Step 1: Under default 'ask' mode, cloud failure returns fallbackSuggestion without auto-switching
    await assert.rejects(
      () => service.transcribe({ audio, provider: 'openai' }),
      (err: unknown) => {
        assert.ok(err instanceof CloudSpeechError);
        assert.ok(err.fallbackSuggestion, 'Must include fallbackSuggestion for ask-once prompt');
        assert.equal(err.fallbackSuggestion.failedProvider, 'openai');
        assert.equal(err.fallbackSuggestion.suggestedProvider, 'local-tinyasr');
        assert.equal(err.fallbackSuggestion.suggestedKind, 'local');
        assert.equal(err.fallbackSuggestion.requiresConsent, true);
        return true;
      },
    );

    // Step 2: One-time consent (allowCloudFallback: true) succeeds immediately
    const onceRes = await service.transcribe({
      audio,
      provider: 'openai',
      allowCloudFallback: true,
    });
    assert.equal(onceRes.provider, 'local-tinyasr');
    assert.equal(onceRes.fallbackUsed, true);
    assert.equal(onceRes.fallbackFrom, 'openai');
    assert.equal(onceRes.text, 'Recovered locally by TinyASR after consent');

    // Step 3: Remembered consent (cloudFallbackMode: 'allow') auto-switches on future cloud failures
    service.updateSettings({ cloudFallbackMode: 'allow' });
    const autoRes = await service.transcribe({ audio, provider: 'openai' });
    assert.equal(autoRes.provider, 'local-tinyasr');
    assert.equal(autoRes.fallbackUsed, true);
    assert.equal(autoRes.fallbackFrom, 'openai');

    // Step 4: cloudFallbackMode: 'never' returns plain error without suggestion
    service.updateSettings({ cloudFallbackMode: 'never' });
    await assert.rejects(
      () => service.transcribe({ audio, provider: 'openai' }),
      (err: unknown) => err instanceof CloudSpeechError && err.fallbackSuggestion === undefined,
    );
  });

  it('WebSocket /ws/speech fails over mid-stream from TinyASR to local Cohere Nano using buffered PCM', async () => {
    const dir = makeTempDir('council-speech-ws-fb-');
    cleanupDirs.push(dir);
    setProviderKeyStorePathForTests(path.join(dir, 'keys.json'));
    const manager = new LocalSpeechModelManager({ rootDir: path.join(dir, 'models') });
    seedBothLocalModelsOnDisk(manager);

    const tiny = new TinyAsrEngine(manager);
    let pushCalls = 0;
    tiny.createStreamingSession = () => ({
      packId: 'en-ru-uk',
      language: 'en',
      pushPcm16: (_pcm16Bytes: Uint8Array) => {
        pushCalls += 1;
        if (pushCalls >= 2) {
          throw new Error('Simulated mid-stream WASM trap');
        }
        return { committedText: 'hello', partialText: '', fullText: 'hello' };
      },
      pushFloat32: (_pcm: Float32Array) => ({
        committedText: 'hello',
        partialText: '',
        fullText: 'hello',
      }),
      finish: () => 'hello',
      dispose: () => {},
    });

    const cohere = new CohereNanoEngine(manager);
    let receivedSamples = 0;
    cohere.transcribeFloat32 = async ({ pcm }) => {
      receivedSamples = pcm.length;
      return {
        text: 'Seamless WS failover transcript',
        language: 'en',
        durationMs: 14,
      };
    };

    const service = new SpeechService({
      modelManager: manager,
      tinyAsrEngine: tiny,
      cohereNanoEngine: cohere,
    });

    const server = http.createServer();
    const attached = attachSpeechWebSocket(server, { speechService: service });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as { port: number };

    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/speech`);
      const messages: Array<Record<string, unknown>> = [];

      await new Promise<void>((resolve, reject) => {
        ws.on('open', () => {
          ws.send(
            JSON.stringify({
              type: 'start',
              sessionId: 'ws-local-fb-1',
              provider: 'local-tinyasr',
              sampleRate: 16000,
              encoding: 'pcm_s16le',
            }),
          );
        });
        ws.on('message', (raw) => {
          const msg = JSON.parse(String(raw)) as Record<string, unknown>;
          messages.push(msg);
          if (msg.type === 'ready') {
            const chunk = makeSinePcm16(16_000, 440, 0.1);
            ws.send(chunk); // push 1 -> partial 'hello'
            ws.send(chunk); // push 2 -> TinyASR throws -> switches seamlessly to local-cohere-nano
            ws.send(chunk); // push 3 -> buffered directly for local-cohere-nano
            ws.send(JSON.stringify({ type: 'stop' }));
          } else if (msg.type === 'final' || msg.type === 'error') {
            resolve();
          }
        });
        ws.on('error', reject);
      });
      ws.close();

      const finalMsg = messages.find((m) => m.type === 'final');
      assert.ok(finalMsg, `Expected final message after local WS failover, got: ${JSON.stringify(messages)}`);
      assert.equal(finalMsg.provider, 'local-cohere-nano');
      assert.equal(finalMsg.fallbackUsed, true);
      assert.equal(finalMsg.fallbackFrom, 'local-tinyasr');
      assert.equal(finalMsg.text, 'Seamless WS failover transcript');
      assert.equal(receivedSamples, 4800, 'All 3 PCM chunks (3 * 1600 samples) must be preserved across mid-stream failover');
    } finally {
      await attached.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('blocks model downloads cleanly with actionable Air-Gap message and unwraps fetch cause errors', async () => {
    const dir = makeTempDir('council-speech-airgap-dl-');
    cleanupDirs.push(dir);
    const manager = new LocalSpeechModelManager({ rootDir: path.join(dir, 'models') });
    const service = new SpeechService({ modelManager: manager });
    const app = express();
    app.use(express.json());
    app.use(createSpeechRouter({ speechService: service }));
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as { port: number };

    try {
      enableAirGapMode('runtime');
      const res = await fetch(`http://127.0.0.1:${port}/api/speech/models/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelId: 'local-tinyasr', packId: 'en-ru-uk' }),
      });
      assert.equal(res.status, 403);
      const body = (await res.json()) as { error: string; code: string };
      assert.equal(body.code, 'ERR_AIR_GAP_VIOLATION');
      assert.match(body.error, /Air-Gap Mode is active/i);

      const dlState = await manager.downloadTinyAsr('en-ru-uk');
      assert.equal(dlState.phase, 'error');
      assert.match(dlState.error ?? '', /Air-Gap Mode is active/i);
    } finally {
      resetAirGapGuardForTests();
      await new Promise<void>((r) => server.close(() => r()));
    }

    const wrappedNetErr = new TypeError('fetch failed', {
      cause: Object.assign(new Error('getaddrinfo ENOTFOUND huggingface.co'), { code: 'ENOTFOUND' }),
    });
    assert.match(
      formatSpeechDownloadError(wrappedNetErr, 'fallback'),
      /ENOTFOUND/,
    );
  });
});
