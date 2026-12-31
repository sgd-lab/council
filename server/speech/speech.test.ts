import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import express from 'express';
import WebSocket from 'ws';
import { disableAirGapMode, enableAirGapMode, resetAirGapGuardForTests } from '../airGapGuard';
import {
  getSessionUsageSummary,
  setCostLedgerRootDirForTests,
  setSessionBudgetCap,
} from '../costLedger';
import {
  deleteProviderKey,
  setProviderBaseUrl,
  setProviderKey,
  setProviderKeyStorePathForTests,
} from '../providerKeyStore';
import {
  createSpeechAudio,
  encodeSpeechWav,
  isWavBuffer,
  toWavBytes,
} from './audio';
import { CloudSpeech } from './CloudSpeech';
import {
  applySpeechAliases,
  normalizeSpeechCustomWords,
  speechRecognitionWords,
} from './customWords';
import {
  FILLER_REGEX_CACHE_MAX,
  LANGUAGE_FILLER_WORDS,
  UNIVERSAL_FILLER_WORDS,
  getFillerRegexCacheSize,
  removeSpeechFillerWords,
} from './fillerWords';
import {
  buildTranscriptionPostProcessingPrompt,
  SpeechPostProcessing,
} from './postProcessing';
import { LocalSpeechModelManager } from './localModelManager';
import { SpeechService } from './SpeechService';
import { createSpeechRouter } from './routes';
import { CloudSpeechError, type SpeechWsServerMessage } from './types';
import { assertSafeSpeechOutboundUrl } from './urlGuard';
import { attachSpeechWebSocket } from './wsServer';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makePcm16Silence(samples = 1_600): Buffer {
  const arr = new Int16Array(samples);
  for (let i = 0; i < samples; i += 1) {
    arr[i] = Math.round(Math.sin((i / samples) * Math.PI * 20) * 8_000);
  }
  return Buffer.from(arr.buffer);
}

interface CapturedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: http.IncomingHttpHeaders;
  readonly rawBody: Buffer;
}

async function startMockSpeechServer(
  handler: (req: CapturedRequest, res: http.ServerResponse) => void,
): Promise<{
  readonly baseUrl: string;
  readonly requests: CapturedRequest[];
  readonly close: () => Promise<void>;
}> {
  const requests: CapturedRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const captured: CapturedRequest = {
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        headers: req.headers,
        rawBody: Buffer.concat(chunks),
      };
      requests.push(captured);
      handler(captured, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

describe('Phase 3 backend speech', () => {
  const cleanupDirs: string[] = [];

  afterEach(() => {
    resetAirGapGuardForTests();
    setProviderKeyStorePathForTests(null);
    setCostLedgerRootDirForTests(null);
    for (const dir of cleanupDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fillerWords removes universal & language-specific fillers, preserves correctionCue, and bounds regex cache to 64', () => {
    assert.ok(UNIVERSAL_FILLER_WORDS.includes('uh'));
    assert.ok(LANGUAGE_FILLER_WORDS.en?.includes('um'));
    assert.ok(LANGUAGE_FILLER_WORDS.de?.includes('ähm'));
    assert.ok(LANGUAGE_FILLER_WORDS.fr?.includes('euh'));

    assert.equal(removeSpeechFillerWords('Um, uh, we found p < 0.01, hmm.', 'en'), 'we found p < 0.01,');
    assert.equal(removeSpeechFillerWords('Ähm also ja, euh bonjour', 'de'), 'also ja, euh bonjour');
    assert.equal(removeSpeechFillerWords('Euh alors, um test', 'fr'), 'alors, um test');

    // Preserve correctionCue even if it overlaps with filler token.
    const preserved = removeSpeechFillerWords('um scratch that, check uh study B', 'en', 'scratch that');
    assert.equal(preserved, 'scratch that, check study B');
    const keptFillerAsCue = removeSpeechFillerWords('uh check um study B', 'en', 'um');
    assert.equal(keptFillerAsCue, 'check um study B');

    assert.equal(FILLER_REGEX_CACHE_MAX, 64);
    for (let i = 0; i < 80; i += 1) {
      removeSpeechFillerWords('uh test', 'en', `cue${i}`);
    }
    assert.ok(getFillerRegexCacheSize() <= FILLER_REGEX_CACHE_MAX);
  });

  it('customWords applies aliases and prioritizes hints within the 100-term cap', () => {
    const normalized = normalizeSpeechCustomWords([
      { term: 'PRISMA 2020', aliases: ['prisma twenty twenty', 'prisma 2k20'] },
      { term: 'PRISMA 2020', aliases: ['dup'] },
    ]);
    assert.equal(normalized.length, 1);
    assert.equal(applySpeechAliases('Follow prisma twenty twenty guidance.', normalized), 'Follow PRISMA 2020 guidance.');

    const hints = ['HintA', 'HintB'];
    const terms = Array.from({ length: 120 }, (_, i) => `Term${i}`);
    const picked = speechRecognitionWords(hints, terms);
    assert.equal(picked.length, 100);
    assert.equal(picked[0], 'HintA');
    assert.equal(picked[1], 'HintB');
  });

  it('audio encodes 44-byte PCM16 WAV headers and supports VAD frame buffering', () => {
    const pcm = makePcm16Silence(1_600);
    const wav = encodeSpeechWav({ s16le: new Uint8Array(pcm) });
    assert.equal(wav.byteLength, 44 + pcm.byteLength);
    assert.equal(isWavBuffer(wav), true);
    assert.equal(toWavBytes(wav, 'wav').byteLength, wav.byteLength);
    assert.equal(toWavBytes(new Uint8Array(pcm), 'pcm_s16le').byteLength, wav.byteLength);
    assert.throws(() => toWavBytes(new Uint8Array(3), 'pcm_s16le'));

    const buf = createSpeechAudio({
      frameSamples: 512,
      filterSilence: true,
      nativeStreaming: false,
      longForm: false,
      maxAudioMs: 60_000,
    });
    buf.append(new Float32Array(1_024).fill(0.1));
    buf.score(0, [0.9, 0.9]);
    const chunks = buf.take(true);
    assert.equal(chunks.length, 1);
    assert.ok(chunks[0]!.length > 0);
  });

  it('urlGuard blocks SSRF private/reserved IPs, credentials, DNS rebinding, and air-gap external egress', async () => {
    await assert.rejects(
      () => assertSafeSpeechOutboundUrl('http://127.0.0.1:8080/v1/stt', { provider: 'openai' }),
      (err: unknown) => err instanceof CloudSpeechError && err.code === 'ssrf_blocked',
    );
    await assert.rejects(
      () => assertSafeSpeechOutboundUrl('http://169.254.169.254/latest/meta-data', { provider: 'xai' }),
      (err: unknown) => err instanceof CloudSpeechError && err.code === 'ssrf_blocked',
    );
    await assert.rejects(
      () => assertSafeSpeechOutboundUrl('https://user:pass@api.openai.com/v1/audio/transcriptions', { provider: 'openai' }),
      (err: unknown) => err instanceof CloudSpeechError && err.code === 'ssrf_blocked',
    );
    await assert.rejects(
      () => assertSafeSpeechOutboundUrl('file:///etc/passwd', { provider: 'elevenlabs' }),
      (err: unknown) => err instanceof CloudSpeechError && err.code === 'ssrf_blocked',
    );
    await assert.rejects(
      () =>
        assertSafeSpeechOutboundUrl('https://api.openai.com/v1/audio/transcriptions', {
          provider: 'openai',
          lookupImpl: async () => [{ address: '10.0.0.5', family: 4 }],
        }),
      (err: unknown) => err instanceof CloudSpeechError && err.code === 'ssrf_blocked',
    );

    enableAirGapMode('runtime');
    try {
      await assert.rejects(
        () =>
          assertSafeSpeechOutboundUrl('https://api.openai.com/v1/audio/transcriptions', {
            provider: 'openai',
            lookupImpl: async () => [{ address: '104.18.7.192', family: 4 }],
          }),
        (err: unknown) => err instanceof CloudSpeechError && err.code === 'air_gap_blocked',
      );
      // Test loopback allowed only with explicit allowLoopbackForTests flag.
      const ok = await assertSafeSpeechOutboundUrl('http://127.0.0.1:1234/v1', {
        provider: 'openai',
        allowLoopbackForTests: true,
      });
      assert.equal(ok.hostname, '127.0.0.1');
    } finally {
      disableAirGapMode();
    }
  });

  it('postProcessing routes through BYOK modelGateway + costLedger with alias substitution and budget enforcement', async () => {
    const dir = makeTempDir('council-speech-pp-');
    cleanupDirs.push(dir);
    setCostLedgerRootDirForTests(dir);
    setSessionBudgetCap('speech-pp-1', 5.0);

    const prompt = buildTranscriptionPostProcessingPrompt(
      'Clean transcript.',
      'check prisma twenty twenty',
      { text: 'Draft:  here', selection: { start: 7, end: 7 } },
      'scratch that',
    );
    assert.ok(prompt.includes('Correction cue: "scratch that"'));
    assert.ok(prompt.includes('<composer_before>'));
    assert.ok(prompt.includes('<composer_after>'));

    let sawModel: string | undefined;
    const pp = new SpeechPostProcessing({
      callModel: async (params) => {
        sawModel = params.model;
        return {
          text: 'Check prisma twenty twenty.',
          usedModel: params.model,
          durationMs: 12,
          truncated: false,
          usage: { promptTokens: 40, completionTokens: 10, cachedTokens: 0, totalTokens: 50 },
        };
      },
    });
    const out = await pp.process({
      transcript: 'check prisma twenty twenty',
      model: 'openai:gpt-4o-mini',
      customWords: [{ term: 'PRISMA 2020', aliases: ['prisma twenty twenty'] }],
      councilId: 'speech-pp-1',
    });
    assert.equal(sawModel, 'openai:gpt-4o-mini');
    assert.equal(out.text, 'Check PRISMA 2020.');
    const usage = getSessionUsageSummary('speech-pp-1');
    assert.equal(usage.totalCalls, 1);

    // Budget cap exceeded blocks cleanup cleanly.
    setSessionBudgetCap('speech-pp-zero', 0);
    await assert.rejects(
      () =>
        pp.process({
          transcript: 'hello world',
          model: 'openai:gpt-4o-mini',
          councilId: 'speech-pp-zero',
          budgetCapUsd: 0.0000001,
        }),
      (err: unknown) => err instanceof CloudSpeechError && err.code === 'budget_exceeded',
    );
  });

  it('CloudSpeech integrates all 4 BYOK providers (OpenAI, xAI file-last, OpenRouter ZDR, ElevenLabs xi-api-key) and redacts secrets', async () => {
    const dir = makeTempDir('council-cloud-speech-');
    cleanupDirs.push(dir);
    process.env.COUNCIL_MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    setProviderKeyStorePathForTests(path.join(dir, 'keys.json'));

    const srv = await startMockSpeechServer((req, res) => {
      if (req.url.startsWith('/api/v1/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'google/gemini-2.5-flash', name: 'Gemini 2.5 Flash' }] }));
        return;
      }
      if (req.headers.authorization === 'Bearer sk-bad-key-1234567890abcdef') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid sk-bad-key-1234567890abcdef' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ text: 'Um, check prisma twenty twenty results, hmm.' }));
    });

    try {
      setProviderKey('openai', { apiKey: 'sk-openai-speech-key-123456' });
      setProviderBaseUrl('openai', `${srv.baseUrl}/v1`);
      setProviderKey('xai', { apiKey: 'sk-xai-speech-key-12345678' });
      setProviderBaseUrl('xai', `${srv.baseUrl}/v1`);
      setProviderKey('openrouter', { apiKey: 'sk-or-speech-key-12345678' });
      setProviderBaseUrl('openrouter', `${srv.baseUrl}/api/v1`);
      setProviderKey('elevenlabs', { apiKey: 'xi-eleven-secret-1234567890' });
      setProviderBaseUrl('elevenlabs', srv.baseUrl);

      const cs = new CloudSpeech({ allowLoopbackForTests: true });
      const list = cs.listProviders();
      assert.equal(list.providers.length, 4);
      assert.equal(list.providers.find((p) => p.id === 'openai')?.model, 'gpt-transcribe');
      assert.equal(list.providers.find((p) => p.id === 'xai')?.model, 'grok-voice-transcribe-2.0');
      assert.equal(list.providers.find((p) => p.id === 'openrouter')?.zdr, true);
      assert.equal(list.providers.find((p) => p.id === 'elevenlabs')?.model, 'scribe_v3');
      assert.ok(list.providers.every((p) => p.configured));

      const pcm = new Uint8Array(makePcm16Silence(1_600));

      // 1. OpenAI gpt-transcribe
      const rOpenAi = await cs.transcribe({
        provider: 'openai',
        audio: pcm,
        language: 'en',
        customWords: [{ term: 'PRISMA 2020', aliases: ['prisma twenty twenty'] }],
        removeFillers: true,
      });
      assert.equal(rOpenAi.text, 'check PRISMA 2020 results,');
      assert.equal(srv.requests[0]!.url, '/v1/audio/transcriptions');
      assert.equal(srv.requests[0]!.headers.authorization, 'Bearer sk-openai-speech-key-123456');
      assert.ok(srv.requests[0]!.rawBody.toString('utf8').includes('gpt-transcribe'));

      // 2. xAI grok-voice-transcribe-2.0 (verify `file` is AFTER all other options!)
      const rXai = await cs.transcribe({
        provider: 'xai',
        audio: pcm,
        language: 'en',
        customWords: ['TrialNCT'],
        removeFillers: true,
      });
      assert.equal(rXai.model, 'grok-voice-transcribe-2.0');
      const xaiBody = srv.requests[1]!.rawBody.toString('utf8');
      assert.equal(srv.requests[1]!.url, '/v1/stt');
      assert.ok(xaiBody.indexOf('name="filler_words"') < xaiBody.indexOf('name="file"'));
      assert.ok(xaiBody.indexOf('name="keyterm"') < xaiBody.indexOf('name="file"'));

      // 3. OpenRouter ZDR enforcement
      const catalog = await cs.fetchOpenRouterZdrModels();
      assert.equal(catalog.length, 1);
      assert.ok(srv.requests[2]!.url.includes('output_modalities=transcription&zdr=true'));
      const rOr = await cs.transcribe({
        provider: 'openrouter',
        audio: pcm,
        language: 'en',
        removeFillers: false,
      });
      assert.equal(rOr.rawText, 'Um, check prisma twenty twenty results, hmm.');
      const orPayload = JSON.parse(srv.requests[3]!.rawBody.toString('utf8')) as {
        provider?: { zdr?: boolean; data_collection?: string };
        input_audio?: { format?: string; data?: string };
      };
      assert.deepEqual(orPayload.provider, { zdr: true, data_collection: 'deny' });
      assert.equal(orPayload.input_audio?.format, 'wav');

      // 4. ElevenLabs scribe_v3 (xi-api-key header, NO Authorization Bearer)
      const rEl = await cs.transcribe({
        provider: 'elevenlabs',
        audio: pcm,
        language: 'en',
        customWords: [
          'valid keyterm',
          'this keyterm definitely has far more than five words total',
        ],
      });
      assert.equal(rEl.model, 'scribe_v3');
      assert.equal(srv.requests[4]!.url, '/v1/speech-to-text');
      assert.equal(srv.requests[4]!.headers['xi-api-key'], 'xi-eleven-secret-1234567890');
      assert.equal(srv.requests[4]!.headers.authorization, undefined);
      const elBody = srv.requests[4]!.rawBody.toString('utf8');
      assert.ok(elBody.includes('valid keyterm'));
      assert.ok(!elBody.includes('definitely has far more than five words'));

      // 5. Rejected key error redacts secret material.
      setProviderKey('openai', { apiKey: 'sk-bad-key-1234567890abcdef' });
      await assert.rejects(
        () => cs.transcribe({ provider: 'openai', audio: pcm }),
        (err: unknown) =>
          err instanceof CloudSpeechError &&
          err.code === 'rejected_key' &&
          !err.retryable &&
          !err.message.includes('sk-bad-key-1234567890abcdef'),
      );
      deleteProviderKey('openai');
    } finally {
      await srv.close();
    }
  });

  it('serves live /api/speech/* HTTP routes and /ws/speech streaming, cancel, and error semantics', async () => {
    const dir = makeTempDir('council-speech-ws-');
    cleanupDirs.push(dir);
    process.env.COUNCIL_MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    setProviderKeyStorePathForTests(path.join(dir, 'keys.json'));
    setCostLedgerRootDirForTests(dir);
    setSessionBudgetCap('speech-ws-1', 5.0);

    let sttAborted = false;
    const mockStt = await startMockSpeechServer((req, res) => {
      if (req.headers['x-slow'] === '1') {
        res.on('close', () => {
          if (!res.writableEnded) sttAborted = true;
        });
        setTimeout(() => {
          if (!res.writableEnded && !res.destroyed) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ text: 'late response' }));
          }
        }, 2_000);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ text: 'Uh hello research world.' }));
    });

    setProviderKey('openai', { apiKey: 'sk-ws-test-key-1234567890abcdef' });
    setProviderBaseUrl('openai', `${mockStt.baseUrl}/v1`);

    const cloudSpeech = new CloudSpeech({ allowLoopbackForTests: true });
    const speechService = new SpeechService({
      cloudSpeech,
      modelManager: new LocalSpeechModelManager({ rootDir: path.join(dir, 'speech-models') }),
    });
    const postProcessing = new SpeechPostProcessing({
      callModel: async (params) => ({
        text: 'Hello, research world.',
        usedModel: params.model,
        durationMs: 10,
        truncated: false,
        usage: { promptTokens: 10, completionTokens: 5, cachedTokens: 0, totalTokens: 15 },
      }),
    });

    const app = express();
    app.use(express.json({ limit: '5mb' }));
    app.use(createSpeechRouter({ speechService, cloudSpeech, postProcessing }));

    const httpServer = http.createServer(app);
    const attached = attachSpeechWebSocket(httpServer, { speechService, cloudSpeech, postProcessing });
    await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', r));
    const port = (httpServer.address() as { port: number }).port;

    try {
      // GET /api/speech/providers
      const provRes = await fetch(`http://127.0.0.1:${port}/api/speech/providers`);
      assert.equal(provRes.status, 200);
      const provJson = (await provRes.json()) as { providers: Array<{ id: string; configured: boolean }>; defaultProviderId: string };
      assert.equal(provJson.defaultProviderId, 'openai');
      assert.equal(provJson.providers.length, 6);

      // POST /api/speech/transcribe (JSON + postProcess)
      const pcm = makePcm16Silence(1_600);
      const jsonRes = await fetch(`http://127.0.0.1:${port}/api/speech/transcribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audioBase64: pcm.toString('base64'),
          sampleRate: 16_000,
          provider: 'openai',
          removeFillers: true,
          postProcess: true,
          councilId: 'speech-ws-1',
        }),
      });
      assert.equal(jsonRes.status, 200);
      const jsonOut = (await jsonRes.json()) as { text: string; rawText: string; provider: string; model: string; durationMs: number };
      assert.equal(jsonOut.text, 'Hello, research world.');
      assert.equal(jsonOut.rawText, 'Uh hello research world.');
      assert.equal(jsonOut.provider, 'openai');
      assert.equal(jsonOut.model, 'gpt-transcribe');
      assert.ok(jsonOut.durationMs >= 0);

      // POST /api/speech/transcribe (raw audio/pcm)
      const rawRes = await fetch(`http://127.0.0.1:${port}/api/speech/transcribe?provider=openai`, {
        method: 'POST',
        headers: { 'Content-Type': 'audio/pcm' },
        body: new Uint8Array(pcm),
      });
      assert.equal(rawRes.status, 200);
      const rawOut = (await rawRes.json()) as { text: string };
      assert.equal(rawOut.text, 'hello research world.');

      // WS /ws/speech streaming: start -> ready -> binary -> stop -> final
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/speech`);
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });
      const received: SpeechWsServerMessage[] = [];
      ws.on('message', (data) => {
        received.push(JSON.parse(String(data)) as SpeechWsServerMessage);
      });

      ws.send(
        JSON.stringify({
          type: 'start',
          sessionId: 'sess-1',
          provider: 'openai',
          sampleRate: 16_000,
          encoding: 'pcm_s16le',
          removeFillers: true,
          postProcess: true,
          councilId: 'speech-ws-1',
        }),
      );
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(received[0]?.type, 'ready');
      ws.send(pcm);
      ws.send(JSON.stringify({ type: 'stop' }));

      const deadline = Date.now() + 5_000;
      while (!received.some((m) => m.type === 'final' || m.type === 'error') && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
      const finalMsg = received.find((m) => m.type === 'final');
      assert.ok(finalMsg && finalMsg.type === 'final');
      assert.equal(finalMsg.sessionId, 'sess-1');
      assert.equal(finalMsg.text, 'Hello, research world.');

      // WS cancel emits NO final frame.
      received.length = 0;
      ws.send(
        JSON.stringify({
          type: 'start',
          sessionId: 'sess-cancel',
          provider: 'openai',
          sampleRate: 16_000,
          encoding: 'pcm_s16le',
        }),
      );
      await new Promise((r) => setTimeout(r, 40));
      ws.send(pcm);
      ws.send(JSON.stringify({ type: 'cancel' }));
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(received.some((m) => m.type === 'final'), false);

      // Odd-byte PCM16 frame returns invalid_audio error.
      received.length = 0;
      ws.send(
        JSON.stringify({
          type: 'start',
          sessionId: 'sess-odd',
          provider: 'openai',
          sampleRate: 16_000,
          encoding: 'pcm_s16le',
        }),
      );
      await new Promise((r) => setTimeout(r, 40));
      ws.send(Buffer.from([1, 2, 3]));
      await new Promise((r) => setTimeout(r, 60));
      assert.ok(received.some((m) => m.type === 'error' && m.code === 'invalid_audio'));

      ws.close();
      void sttAborted;
    } finally {
      await attached.close();
      await new Promise<void>((r) => httpServer.close(() => r()));
      await mockStt.close();
    }
  });
});
