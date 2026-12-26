import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  FIR_TAPS,
  HOLD_THRESHOLD_MS,
  PcmResampler,
  TARGET_RATE,
  VoiceInputController,
  createVoiceLevelBus,
  float32ToInt16Pcm,
  isDictationChord,
  openSpeechWsStream,
  resolveTranscriptCommit,
  shouldFinishDictationOnRelease,
  transcribeAudioFallback,
  voiceInputBlocksSubmission,
  type SpeechSocketLike,
  type SpeechStreamHandle,
  type VoiceInputPhase,
} from './index';
import {
  encodeBytesToBase64,
  encodeBytesToBase64PureJs,
  encodeBytesToBase64Sync,
} from './speechWsClient';

function makeSine(sampleRate: number, freqHz: number, durationSec: number): Float32Array {
  const n = Math.round(sampleRate * durationSec);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    out[i] = Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * 0.8;
  }
  return out;
}

function rms(samples: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) {
    sum += samples[i]! * samples[i]!;
  }
  return Math.sqrt(sum / Math.max(1, samples.length));
}

describe('PcmResampler', () => {
  it('downsamples 48 kHz -> 16 kHz and attenuates aliased high frequencies', () => {
    assert.equal(TARGET_RATE, 16_000);
    assert.equal(FIR_TAPS, 63);

    const lowResampler = new PcmResampler(48_000);
    const lowIn = makeSine(48_000, 1_000, 0.25);
    const lowOut = lowResampler.push(lowIn);
    assert.ok(Math.abs(lowOut.length - 4_000) <= 64, `expected ~4000 samples, got ${lowOut.length}`);

    const highResampler = new PcmResampler(48_000);
    const highIn = makeSine(48_000, 12_000, 0.25);
    const highOut = highResampler.push(highIn);

    const passbandRms = rms(lowOut.subarray(200, lowOut.length - 100));
    const stopbandRms = rms(highOut.subarray(200, highOut.length - 100));
    assert.ok(passbandRms > 0.4, `expected strong passband energy, got ${passbandRms}`);
    assert.ok(stopbandRms < passbandRms * 0.05, `expected >26dB aliasing attenuation, pass=${passbandRms} stop=${stopbandRms}`);
  });

  it('resamples 44.1 kHz -> 16 kHz and 8 kHz -> 16 kHz accurately', () => {
    const r441 = new PcmResampler(44_100);
    const out441 = r441.push(makeSine(44_100, 440, 0.5));
    const flushed441 = r441.flush();
    const total441 = out441.length + flushed441.length;
    assert.ok(Math.abs(total441 - 8_000) <= 100, `expected ~8000 samples from 44.1k, got ${total441}`);

    const r8 = new PcmResampler(8_000);
    const out8 = r8.push(makeSine(8_000, 440, 0.25));
    const flushed8 = r8.flush();
    const total8 = out8.length + flushed8.length;
    assert.ok(Math.abs(total8 - 4_000) <= 20, `expected ~4000 samples from 8k upsample, got ${total8}`);
  });

  it('reuses internal scratch buffer in pushInto and passes 16 kHz straight through', () => {
    const r = new PcmResampler(16_000);
    const seenRefs = new Set<Float32Array>();
    let total = 0;
    const chunk = new Float32Array(2_000).fill(0.25);
    r.pushInto(chunk, (buf, count) => {
      seenRefs.add(buf);
      total += count;
    });
    assert.equal(total, 2_000);
    assert.equal(seenRefs.size, 1, 'pushInto must reuse the same input/scratch buffer');

    const r48 = new PcmResampler(48_000);
    const outRefs = new Set<Float32Array>();
    const big = new Float32Array(12_000).fill(0.2);
    r48.pushInto(big, (buf) => {
      outRefs.add(buf);
    });
    assert.equal(outRefs.size, 1, 'downsampler pushInto must reuse its scratch Float32Array');
  });

  it('converts Float32 to clamped Int16 PCM s16le', () => {
    const pcm = float32ToInt16Pcm(new Float32Array([-2, -1, 0, 0.5, 1, 2]));
    assert.equal(pcm[0], -32768);
    assert.equal(pcm[1], -32768);
    assert.equal(pcm[2], 0);
    assert.ok(pcm[3]! > 16380 && pcm[3]! < 16390);
    assert.equal(pcm[4], 32767);
    assert.equal(pcm[5], 32767);
  });
});

describe('VoiceInputController', () => {
  it('enforces permission-first WS open: NEVER opens WS while pending or when denied', async () => {
    let openStreamCalls = 0;
    let resolvePerm!: (val: { granted: boolean; canAskAgain: boolean }) => void;
    const states: VoiceInputPhase[] = [];

    const controller = new VoiceInputController({
      requestPermission: () =>
        new Promise((res) => {
          resolvePerm = res;
        }),
      startCapture: () => {},
      stopCapture: async () => {},
      cancelCapture: () => {},
      openStream: async () => {
        openStreamCalls += 1;
        throw new Error('should not open');
      },
      readDraft: () => ({ ownerKey: 'doc-1', text: '', selection: { start: 0, end: 0 } }),
      commitDraft: () => {},
      onStateChange: (s) => states.push(s.phase),
    });

    const startPromise = controller.start();
    assert.equal(controller.getState().phase, 'preparing');
    assert.equal(openStreamCalls, 0, 'WS must NOT open while mic permission is pending');

    resolvePerm({ granted: false, canAskAgain: true });
    await startPromise;

    assert.equal(openStreamCalls, 0, 'WS must NOT open when mic permission is denied');
    assert.equal(controller.getState().phase, 'error');
    assert.equal(controller.getState().errorCode, 'microphone-blocked');
    assert.deepEqual(states, ['preparing', 'error']);
  });

  it('never opens WS when getUserMedia throws NotAllowedError', async () => {
    let openStreamCalls = 0;
    const controller = new VoiceInputController({
      requestPermission: async () => {
        const err = new Error('Permission denied');
        err.name = 'NotAllowedError';
        throw err;
      },
      startCapture: () => {},
      stopCapture: async () => {},
      cancelCapture: () => {},
      openStream: async () => {
        openStreamCalls += 1;
        throw new Error('should not open');
      },
      readDraft: () => ({ ownerKey: 'doc-1', text: '', selection: { start: 0, end: 0 } }),
      commitDraft: () => {},
      onStateChange: () => {},
    });

    await controller.start();
    assert.equal(openStreamCalls, 0);
    assert.equal(controller.getState().phase, 'error');
    assert.equal(controller.getState().errorCode, 'microphone-blocked');
    assert.equal(controller.getState().errorAction, 'settings');
  });

  it('walks all 6 FSM phases and commits draft-only without auto-sending', async () => {
    const phases: VoiceInputPhase[] = [];
    const sentChunks: Int16Array[] = [];
    let draftText = 'Initial note';
    let commitCount = 0;
    let streamCancelled = false;

    const fakeStream: SpeechStreamHandle = {
      sendPcm: (pcm) => sentChunks.push(pcm),
      stop: async () => ({
        text: 'dictated finding',
        rawText: 'um dictated finding',
        provider: 'openai',
        model: 'gpt-transcribe',
        durationMs: 420,
      }),
      cancel: () => {
        streamCancelled = true;
      },
    };

    const controller = new VoiceInputController({
      requestPermission: async () => ({ granted: true, canAskAgain: true }),
      startCapture: () => {},
      stopCapture: async () => {},
      cancelCapture: () => {},
      openStream: async ({ onPartial }) => {
        setTimeout(() => onPartial('dictated…'), 0);
        return fakeStream;
      },
      getProvider: () => 'openai',
      postProcess: async (text) => `${text}.`,
      readDraft: () => ({
        ownerKey: 'chat-1',
        text: draftText,
        selection: { start: draftText.length, end: draftText.length },
      }),
      commitDraft: (nextText) => {
        draftText = nextText;
      },
      onDraftCommitted: () => {
        commitCount += 1;
      },
      onStateChange: (s) => phases.push(s.phase),
    });

    assert.equal(voiceInputBlocksSubmission(controller.getState()), false);
    await controller.start();
    assert.equal(controller.getState().phase, 'recording');
    assert.equal(voiceInputBlocksSubmission(controller.getState()), true);

    controller.sendPcmChunk(new Int16Array([100, -100]));
    assert.equal(sentChunks.length, 1);

    await controller.stop();
    assert.equal(streamCancelled, false);
    assert.equal(controller.getState().phase, 'idle');
    assert.equal(voiceInputBlocksSubmission(controller.getState()), false);
    assert.equal(draftText, 'Initial note dictated finding.');
    assert.equal(commitCount, 1);
    assert.ok(phases.includes('preparing'));
    assert.ok(phases.includes('recording'));
    assert.ok(phases.includes('transcribing'));
    assert.ok(phases.includes('post-processing'));
    assert.equal(phases.at(-1), 'idle');
  });

  it('cancels mid-recording without committing text and reports no-speech on empty final', async () => {
    let commits = 0;
    let streamCancelled = false;
    const controller = new VoiceInputController({
      requestPermission: async () => ({ granted: true, canAskAgain: true }),
      startCapture: () => {},
      stopCapture: async () => {},
      cancelCapture: () => {},
      openStream: async () => ({
        sendPcm: () => {},
        stop: async () => ({
          text: '   ',
          rawText: '   ',
          provider: 'xai',
          model: 'grok-voice-transcribe-2.0',
          durationMs: 100,
        }),
        cancel: () => {
          streamCancelled = true;
        },
      }),
      readDraft: () => ({ ownerKey: 'doc-1', text: 'keep me', selection: { start: 7, end: 7 } }),
      commitDraft: () => {
        commits += 1;
      },
      onStateChange: () => {},
    });

    await controller.start();
    controller.cancel();
    assert.equal(streamCancelled, true);
    assert.equal(commits, 0);
    assert.equal(controller.getState().phase, 'idle');

    // Empty transcript -> no-speech error, still zero commits.
    await controller.start();
    await controller.stop();
    assert.equal(commits, 0);
    assert.equal(controller.getState().phase, 'error');
    assert.equal(controller.getState().errorCode, 'no-speech');
  });

  it('preserves concurrent draft edits and rejects stale ownerKey in resolveTranscriptCommit', () => {
    const stale = resolveTranscriptCommit(
      { ownerKey: 'thread-a', text: 'hi', selection: { start: 2, end: 2 } },
      { ownerKey: 'thread-b', text: 'other', selection: { start: 5, end: 5 } },
      'hello',
    );
    assert.equal(stale.kind, 'stale');

    const concurrent = resolveTranscriptCommit(
      { ownerKey: 'thread-a', text: 'hi', selection: { start: 0, end: 2 } },
      { ownerKey: 'thread-a', text: 'typed while talking', selection: { start: 19, end: 19 } },
      'spoken words',
    );
    assert.deepEqual(concurrent, {
      kind: 'commit',
      text: 'typed while talking spoken words',
      selection: { start: 32, end: 32 },
    });
  });
});

describe('useDictationShortcut helpers', () => {
  it('handles auto/hold/toggle around HOLD_THRESHOLD_MS = 300', () => {
    assert.equal(HOLD_THRESHOLD_MS, 300);
    assert.equal(shouldFinishDictationOnRelease('hold', 50), true);
    assert.equal(shouldFinishDictationOnRelease('toggle', 5_000), false);
    assert.equal(shouldFinishDictationOnRelease('auto', 299), false);
    assert.equal(shouldFinishDictationOnRelease('auto', 300), true);
  });

  it('matches mod+shift+d on Windows and macOS only', () => {
    assert.equal(
      isDictationChord({ key: 'D', code: 'KeyD', ctrlKey: true, metaKey: false, shiftKey: true, altKey: false }, 'Win32'),
      true,
    );
    assert.equal(
      isDictationChord({ key: 'D', code: 'KeyD', ctrlKey: false, metaKey: true, shiftKey: true, altKey: false }, 'Win32'),
      false,
    );
    assert.equal(
      isDictationChord({ key: 'd', code: 'KeyD', ctrlKey: false, metaKey: true, shiftKey: true, altKey: false }, 'MacIntel'),
      true,
    );
    assert.equal(
      isDictationChord({ key: 'd', code: 'KeyD', ctrlKey: true, metaKey: false, shiftKey: true, altKey: true }, 'Win32'),
      false,
    );
  });
});

describe('speechWsClient & VoiceLevelBus', () => {
  it('speaks the /ws/speech wire protocol with start, binary PCM, partial, stop, and final', async () => {
    const sent: Array<string | ArrayBuffer | ArrayBufferView> = [];
    const partials: string[] = [];
    let mockSocket!: SpeechSocketLike;

    const openPromise = openSpeechWsStream({
      url: 'ws://127.0.0.1:0/ws/speech',
      sessionId: 'sess-test-1',
      provider: 'openrouter',
      removeFillers: true,
      onPartial: (text) => partials.push(text),
      wsFactory: () => {
        mockSocket = {
          readyState: 1,
          binaryType: '',
          send: (data) => sent.push(data),
          close: () => {},
          onopen: null,
          onclose: null,
          onerror: null,
          onmessage: null,
        };
        queueMicrotask(() => {
          mockSocket.onopen?.(new Event('open'));
          mockSocket.onmessage?.({
            data: JSON.stringify({
              type: 'ready',
              sessionId: 'sess-test-1',
              provider: 'openrouter',
              model: 'openrouter-zdr-transcribe',
            }),
          } as MessageEvent);
        });
        return mockSocket;
      },
    });

    const handle = await openPromise;
    assert.equal(mockSocket.binaryType, 'arraybuffer');
    const startFrame = JSON.parse(String(sent[0])) as Record<string, unknown>;
    assert.equal(startFrame.type, 'start');
    assert.equal(startFrame.sampleRate, 16000);
    assert.equal(startFrame.encoding, 'pcm_s16le');
    assert.equal(startFrame.provider, 'openrouter');
    assert.equal(startFrame.removeFillers, true);

    handle.sendPcm(new Int16Array([10, 20, -30]));
    assert.ok(sent[1] instanceof ArrayBuffer);
    assert.equal((sent[1] as ArrayBuffer).byteLength, 6);

    mockSocket.onmessage?.({
      data: JSON.stringify({ type: 'partial', sessionId: 'sess-test-1', text: 'testing one' }),
    } as MessageEvent);
    assert.deepEqual(partials, ['testing one']);

    const stopPromise = handle.stop();
    const stopFrame = JSON.parse(String(sent[2])) as { type: string };
    assert.equal(stopFrame.type, 'stop');

    mockSocket.onmessage?.({
      data: JSON.stringify({
        type: 'final',
        sessionId: 'sess-test-1',
        text: 'testing one two',
        rawText: 'uh testing one two',
        provider: 'openrouter',
        model: 'openrouter-zdr-transcribe',
        durationMs: 250,
      }),
    } as MessageEvent);

    const finalRes = await stopPromise;
    assert.equal(finalRes.text, 'testing one two');
    assert.equal(finalRes.provider, 'openrouter');
  });

  it('pushes levels into a fixed Float32Array bus and supports unsubscribe', () => {
    const bus = createVoiceLevelBus();
    const initialHistoryRef = bus.history;
    let notifications = 0;
    const unsub = bus.subscribe(() => {
      notifications += 1;
    });
    bus.push(0.42);
    bus.push(0.77);
    assert.equal(bus.history, initialHistoryRef, 'history array must not reallocate');
    assert.ok(Math.abs(bus.getLatest() - 0.77) < 1e-6);
    assert.ok(Math.abs(bus.history[bus.history.length - 1]! - 0.77) < 1e-6);
    assert.ok(Math.abs(bus.history[bus.history.length - 2]! - 0.42) < 1e-6);
    assert.equal(notifications, 2);

    unsub();
    bus.push(0.1);
    assert.equal(notifications, 2);
  });

  it('encodes binary PCM payloads to exact Base64 across all mod-3 lengths without UI-blocking concat', async () => {
    for (const len of [0, 1, 2, 3, 4, 5, 6, 48_001, 100_000]) {
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i += 1) {
        bytes[i] = (i * 131 + 17) & 0xff;
      }
      const expected = Buffer.from(bytes).toString('base64');
      assert.equal(encodeBytesToBase64PureJs(bytes), expected, `pure-JS mismatch at len=${len}`);
      assert.equal(encodeBytesToBase64Sync(bytes), expected, `sync mismatch at len=${len}`);
      assert.equal(await encodeBytesToBase64(bytes), expected, `async mismatch at len=${len}`);
    }

    // Verify transcribeAudioFallback sends exact Base64 payload for multi-chunk PCM
    const origFetch = globalThis.fetch;
    let receivedBase64 = '';
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { audioBase64?: string };
      receivedBase64 = parsed.audioBase64 ?? '';
      return new Response(
        JSON.stringify({
          text: 'fallback ok',
          rawText: 'fallback ok',
          provider: 'openai',
          model: 'gpt-transcribe',
          durationMs: 50,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    try {
      const c1 = new Int16Array([100, -200, 300]);
      const c2 = new Int16Array([400, -500]);
      const res = await transcribeAudioFallback({ pcmChunks: [c1, c2], provider: 'openai' });
      assert.equal(res.text, 'fallback ok');
      const expectedMerged = new Int16Array([100, -200, 300, 400, -500]);
      const expectedB64 = Buffer.from(
        expectedMerged.buffer,
        expectedMerged.byteOffset,
        expectedMerged.byteLength,
      ).toString('base64');
      assert.equal(receivedBase64, expectedB64);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
