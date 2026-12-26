/**
 * Shared wire contract client for Phase 3 Council Speech:
 *  - `GET /api/speech/providers`
 *  - `POST /api/speech/transcribe`
 *  - `WS /ws/speech` (`start`, binary `Int16Array` PCM s16le @ 16 kHz, `stop`, `cancel`)
 */

export type SpeechProviderId = 'openai' | 'xai' | 'openrouter' | 'elevenlabs';

export interface SpeechProviderInfo {
  readonly id: SpeechProviderId;
  readonly model: string;
  readonly label: string;
  readonly configured: boolean;
  readonly zdr?: boolean;
  readonly supportsStreaming: boolean;
}

export interface SpeechProvidersResponse {
  readonly providers: ReadonlyArray<SpeechProviderInfo>;
  readonly defaultProviderId: SpeechProviderId | null;
}

export const SPEECH_WS_PATH = '/ws/speech';

export const DEFAULT_SPEECH_PROVIDERS: ReadonlyArray<SpeechProviderInfo> = [
  {
    id: 'openai',
    model: 'gpt-transcribe',
    label: 'OpenAI · gpt-transcribe',
    configured: false,
    supportsStreaming: true,
  },
  {
    id: 'xai',
    model: 'grok-voice-transcribe-2.0',
    label: 'xAI · grok-voice-transcribe-2.0',
    configured: false,
    supportsStreaming: true,
  },
  {
    id: 'openrouter',
    model: 'openrouter-zdr-transcribe',
    label: 'OpenRouter ZDR',
    configured: false,
    zdr: true,
    supportsStreaming: true,
  },
  {
    id: 'elevenlabs',
    model: 'scribe_v3',
    label: 'ElevenLabs · scribe_v3',
    configured: false,
    supportsStreaming: true,
  },
];

export type SpeechServerMessage =
  | { readonly type: 'ready'; readonly sessionId: string; readonly provider: string; readonly model: string }
  | { readonly type: 'partial'; readonly sessionId: string; readonly text: string }
  | {
      readonly type: 'final';
      readonly sessionId: string;
      readonly text: string;
      readonly rawText: string;
      readonly provider: string;
      readonly model: string;
      readonly durationMs: number;
    }
  | {
      readonly type: 'error';
      readonly sessionId?: string;
      readonly code: string;
      readonly message: string;
      readonly retryable?: boolean;
    };

export interface SpeechStartOptions {
  readonly sessionId: string;
  readonly provider?: SpeechProviderId;
  readonly model?: string;
  readonly language?: string;
  readonly removeFillers?: boolean;
  readonly postProcess?: boolean;
  readonly customWords?: ReadonlyArray<string>;
  readonly contextPrompt?: string;
}

export interface SpeechSocketLike {
  readonly readyState: number;
  binaryType: string;
  send: (data: string | ArrayBuffer | ArrayBufferView) => void;
  close: () => void;
  onopen: ((ev: Event) => void) | null;
  onclose: ((ev: CloseEvent) => void) | null;
  onerror: ((ev: Event) => void) | null;
  onmessage: ((ev: MessageEvent) => void) | null;
}

export type SpeechWsFactory = (url: string) => SpeechSocketLike;

export function defaultSpeechWsUrl(): string {
  if (typeof window === 'undefined') return `ws://127.0.0.1:3000${SPEECH_WS_PATH}`;
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${SPEECH_WS_PATH}`;
}

export async function fetchSpeechProviders(): Promise<SpeechProvidersResponse> {
  try {
    const res = await fetch('/api/speech/providers');
    if (!res.ok) {
      return { providers: DEFAULT_SPEECH_PROVIDERS, defaultProviderId: null };
    }
    const data = (await res.json()) as Partial<SpeechProvidersResponse>;
    if (!Array.isArray(data.providers) || data.providers.length === 0) {
      return { providers: DEFAULT_SPEECH_PROVIDERS, defaultProviderId: null };
    }
    return {
      providers: data.providers,
      defaultProviderId: data.defaultProviderId ?? null,
    };
  } catch {
    return { providers: DEFAULT_SPEECH_PROVIDERS, defaultProviderId: null };
  }
}

export interface SpeechStreamHandle {
  readonly sendPcm: (pcm: Int16Array) => void;
  readonly stop: () => Promise<{ text: string; rawText: string; provider: string; model: string; durationMs: number }>;
  readonly cancel: () => void;
}

export interface OpenSpeechStreamParams extends SpeechStartOptions {
  readonly url?: string;
  readonly wsFactory?: SpeechWsFactory;
  readonly signal?: AbortSignal;
  readonly onReady?: (info: { provider: string; model: string }) => void;
  readonly onPartial?: (text: string) => void;
  readonly onError?: (err: { code: string; message: string; retryable?: boolean }) => void;
}

/**
 * Opens `/ws/speech` and executes the `start` handshake.
 * Callers MUST obtain microphone permission before invoking this function.
 */
export function openSpeechWsStream(params: OpenSpeechStreamParams): Promise<SpeechStreamHandle> {
  const url = params.url ?? defaultSpeechWsUrl();
  const factory: SpeechWsFactory =
    params.wsFactory ?? ((target) => new WebSocket(target) as unknown as SpeechSocketLike);

  return new Promise<SpeechStreamHandle>((resolveOpen, rejectOpen) => {
    let settledOpen = false;
    let settledFinal = false;
    let finalResolve: ((val: { text: string; rawText: string; provider: string; model: string; durationMs: number }) => void) | null = null;
    let finalReject: ((err: Error) => void) | null = null;
    let stopTimer: ReturnType<typeof setTimeout> | null = null;
    let ws: SpeechSocketLike;

    const openTimer = setTimeout(() => {
      if (settledOpen) return;
      settledOpen = true;
      try { ws?.close(); } catch { /* ignore */ }
      rejectOpen(new Error('Speech service connection timed out.'));
    }, 15_000);

    const onAbortOpen = () => {
      if (settledOpen) return;
      try { ws?.close(); } catch { /* ignore */ }
      rejectOpenOnce(new Error('Speech stream cancelled.'));
    };

    const resolveOpenOnce = (h: SpeechStreamHandle) => {
      if (settledOpen) return;
      settledOpen = true;
      clearTimeout(openTimer);
      params.signal?.removeEventListener('abort', onAbortOpen);
      resolveOpen(h);
    };
    const rejectOpenOnce = (err: Error) => {
      if (settledOpen) return;
      settledOpen = true;
      clearTimeout(openTimer);
      params.signal?.removeEventListener('abort', onAbortOpen);
      rejectOpen(err);
    };

    if (params.signal?.aborted) {
      rejectOpenOnce(new Error('Speech stream cancelled.'));
      return;
    }
    params.signal?.addEventListener('abort', onAbortOpen, { once: true });

    try {
      ws = factory(url);
      ws.binaryType = 'arraybuffer';
    } catch (err) {
      rejectOpenOnce(err instanceof Error ? err : new Error(String(err)));
      return;
    }

    const handle: SpeechStreamHandle = {
      sendPcm: (pcm: Int16Array) => {
        if (ws.readyState !== 1) return;
        try {
          const view: ArrayBuffer =
            pcm.buffer instanceof ArrayBuffer &&
            pcm.byteOffset === 0 &&
            pcm.byteLength === pcm.buffer.byteLength
              ? pcm.buffer
              : new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength).slice().buffer;
          ws.send(view);
        } catch {
          // Socket may close mid-stream.
        }
      },
      stop: () => {
        if (settledFinal) {
          return Promise.reject(new Error('Speech stream already finished.'));
        }
        if (finalResolve || finalReject) {
          return Promise.reject(new Error('Speech stream stop already in progress.'));
        }
        return new Promise((res, rej) => {
          stopTimer = setTimeout(() => {
            stopTimer = null;
            if (settledFinal) return;
            settledFinal = true;
            finalResolve = null;
            finalReject = null;
            try { ws.close(); } catch { /* ignore */ }
            rej(new Error('Speech transcription timed out.'));
          }, 30_000);
          finalResolve = (value) => {
            if (stopTimer !== null) {
              clearTimeout(stopTimer);
              stopTimer = null;
            }
            res(value);
          };
          finalReject = (err) => {
            if (stopTimer !== null) {
              clearTimeout(stopTimer);
              stopTimer = null;
            }
            rej(err);
          };
          if (ws.readyState !== 1) {
            settledFinal = true;
            if (stopTimer !== null) {
              clearTimeout(stopTimer);
              stopTimer = null;
            }
            finalResolve = null;
            finalReject = null;
            rej(new Error('Speech socket closed before stop.'));
            return;
          }
          try {
            ws.send(JSON.stringify({ type: 'stop' }));
          } catch (err) {
            settledFinal = true;
            if (stopTimer !== null) {
              clearTimeout(stopTimer);
              stopTimer = null;
            }
            finalResolve = null;
            finalReject = null;
            rej(err instanceof Error ? err : new Error(String(err)));
          }
        });
      },
      cancel: () => {
        settledFinal = true;
        if (stopTimer !== null) {
          clearTimeout(stopTimer);
          stopTimer = null;
        }
        const pendingReject = finalReject;
        finalResolve = null;
        finalReject = null;
        pendingReject?.(new Error('Speech stream cancelled.'));
        rejectOpenOnce(new Error('Speech stream cancelled.'));
        try {
          if (ws.readyState === 1) {
            ws.send(JSON.stringify({ type: 'cancel' }));
          }
          ws.close();
        } catch {
          // ignore
        }
      },
    };

    ws.onopen = () => {
      const startFrame = {
        type: 'start',
        sessionId: params.sessionId,
        ...(params.provider ? { provider: params.provider } : {}),
        ...(params.model ? { model: params.model } : {}),
        ...(params.language ? { language: params.language } : {}),
        sampleRate: 16000,
        encoding: 'pcm_s16le',
        ...(params.removeFillers !== undefined ? { removeFillers: params.removeFillers } : {}),
        ...(params.postProcess !== undefined ? { postProcess: params.postProcess } : {}),
        ...(params.customWords ? { customWords: params.customWords } : {}),
        ...(params.contextPrompt ? { contextPrompt: params.contextPrompt } : {}),
      };
      try {
        ws.send(JSON.stringify(startFrame));
      } catch (err) {
        rejectOpenOnce(err instanceof Error ? err : new Error(String(err)));
      }
    };

    ws.onmessage = (ev: MessageEvent) => {
      let msg: SpeechServerMessage;
      try {
        msg = JSON.parse(String(ev.data)) as SpeechServerMessage;
      } catch {
        return;
      }

      if (msg.type === 'ready') {
        params.onReady?.({ provider: msg.provider, model: msg.model });
        resolveOpenOnce(handle);
        return;
      }

      if (msg.type === 'partial') {
        params.onPartial?.(msg.text);
        return;
      }

      if (msg.type === 'final') {
        settledFinal = true;
        finalResolve?.({
          text: msg.text,
          rawText: msg.rawText,
          provider: msg.provider,
          model: msg.model,
          durationMs: msg.durationMs,
        });
        try {
          ws.close();
        } catch {
          // ignore
        }
        return;
      }

      if (msg.type === 'error') {
        params.onError?.({ code: msg.code, message: msg.message, retryable: msg.retryable });
        const err = new Error(msg.message || msg.code);
        if (!settledOpen) {
          rejectOpenOnce(err);
        } else if (!settledFinal) {
          settledFinal = true;
          finalReject?.(err);
        }
        try { ws.close(); } catch { /* ignore */ }
      }
    };

    ws.onerror = () => {
      const err = new Error('Speech WebSocket connection failed.');
      if (!settledOpen) {
        rejectOpenOnce(err);
      } else if (!settledFinal) {
        settledFinal = true;
        finalReject?.(err);
      }
    };

    ws.onclose = () => {
      if (!settledOpen) {
        rejectOpenOnce(new Error('Speech WebSocket closed before ready.'));
      } else if (!settledFinal && finalReject) {
        settledFinal = true;
        finalReject(new Error('Speech WebSocket closed before final transcript.'));
      }
    };
  });
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
let base64PairTable: string[] | null = null;

function getBase64PairTable(): string[] {
  if (!base64PairTable) {
    const table = new Array<string>(4096);
    for (let i = 0; i < 4096; i += 1) {
      table[i] = BASE64_ALPHABET[i >>> 6]! + BASE64_ALPHABET[i & 63]!;
    }
    base64PairTable = table;
  }
  return base64PairTable;
}

/**
 * Pure-JS chunked Base64 encoder using a 12-bit lookup table and array-join.
 * Avoids `String.fromCharCode(...subarray)` spread deoptimization and O(n^2) string concat.
 */
export function encodeBytesToBase64Sync(bytes: Uint8Array): string {
  const len = bytes.length;
  if (len === 0) return '';
  const maybeNative = bytes as Uint8Array & { toBase64?: () => string };
  if (typeof maybeNative.toBase64 === 'function') {
    return maybeNative.toBase64();
  }
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  return encodeBytesToBase64PureJs(bytes);
}

export function encodeBytesToBase64PureJs(bytes: Uint8Array): string {
  const len = bytes.length;
  if (len === 0) return '';
  const pair = getBase64PairTable();
  const fullTriplesEnd = len - (len % 3);
  const chunkTriples = 16_384; // 48 KiB input -> 64 KiB output per chunk
  const chunkByteStep = chunkTriples * 3;
  const parts: string[] = [];

  for (let start = 0; start < fullTriplesEnd; start += chunkByteStep) {
    const end = Math.min(fullTriplesEnd, start + chunkByteStep);
    const sub: string[] = new Array(((end - start) / 3) * 2);
    let out = 0;
    for (let i = start; i < end; i += 3) {
      const triple = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
      sub[out++] = pair[triple >>> 12]!;
      sub[out++] = pair[triple & 0xfff]!;
    }
    parts.push(sub.join(''));
  }

  const rem = len - fullTriplesEnd;
  if (rem === 1) {
    const b0 = bytes[fullTriplesEnd]!;
    parts.push(BASE64_ALPHABET[b0 >>> 2]! + BASE64_ALPHABET[(b0 & 3) << 4]! + '==');
  } else if (rem === 2) {
    const b0 = bytes[fullTriplesEnd]!;
    const b1 = bytes[fullTriplesEnd + 1]!;
    parts.push(
      BASE64_ALPHABET[b0 >>> 2]! +
        BASE64_ALPHABET[((b0 & 3) << 4) | (b1 >>> 4)]! +
        BASE64_ALPHABET[(b1 & 15) << 2]! +
        '=',
    );
  }

  return parts.length === 1 ? parts[0]! : parts.join('');
}

/**
 * Encodes binary audio bytes to Base64 without blocking the browser UI thread:
 * uses native `Uint8Array.prototype.toBase64`, Node `Buffer`, async `FileReader`
 * off-main-thread Blob encoding in browsers, or chunked lookup-table JS fallback.
 */
export async function encodeBytesToBase64(bytes: Uint8Array): Promise<string> {
  if (bytes.length === 0) return '';
  const maybeNative = bytes as Uint8Array & { toBase64?: () => string };
  if (typeof maybeNative.toBase64 === 'function') {
    return maybeNative.toBase64();
  }
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  if (typeof FileReader !== 'undefined' && typeof Blob !== 'undefined') {
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        const comma = result.indexOf(',');
        resolve(comma >= 0 ? result.slice(comma + 1) : result);
      };
      reader.onerror = () => reject(reader.error ?? new Error('Failed to base64-encode audio payload.'));
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      reader.readAsDataURL(new Blob([copy], { type: 'application/octet-stream' }));
    });
  }
  return encodeBytesToBase64PureJs(bytes);
}

export async function transcribeAudioFallback(params: {
  pcmChunks: ReadonlyArray<Int16Array>;
  provider?: SpeechProviderId;
  model?: string;
  language?: string;
  removeFillers?: boolean;
  postProcess?: boolean;
}): Promise<{ text: string; rawText: string; provider: string; model: string; durationMs: number }> {
  let merged: Int16Array;
  if (params.pcmChunks.length === 1) {
    merged = params.pcmChunks[0]!;
  } else {
    let totalSamples = 0;
    for (const c of params.pcmChunks) totalSamples += c.length;
    merged = new Int16Array(totalSamples);
    let offset = 0;
    for (const c of params.pcmChunks) {
      merged.set(c, offset);
      offset += c.length;
    }
  }
  const bytes = new Uint8Array(merged.buffer, merged.byteOffset, merged.byteLength);
  const audioBase64 = await encodeBytesToBase64(bytes);

  const res = await fetch('/api/speech/transcribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      audioBase64,
      sampleRate: 16000,
      provider: params.provider,
      model: params.model,
      language: params.language,
      removeFillers: params.removeFillers,
      postProcess: params.postProcess,
    }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || `Transcription failed (HTTP ${res.status}).`);
  }
  return (await res.json()) as {
    text: string;
    rawText: string;
    provider: string;
    model: string;
    durationMs: number;
  };
}
