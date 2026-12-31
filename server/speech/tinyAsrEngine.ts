import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import {
  TINYASR_DEFAULT_PACK_ID,
  resolveTinyAsrPackForLanguage,
} from './localModelCatalog';
import {
  LocalSpeechModelManager,
  defaultLocalSpeechModelManager,
} from './localModelManager';
import { pcm16BytesToFloat32 } from './audioDecode';
import { CloudSpeechError } from './types';

export interface TinyAsrWord {
  readonly text: string;
  readonly start?: number;
  readonly end?: number;
  readonly join?: boolean;
}

export type TinyAsrEvent =
  | { readonly type: 'commit'; readonly words: ReadonlyArray<TinyAsrWord> }
  | { readonly type: 'replace'; readonly words: ReadonlyArray<TinyAsrWord> }
  | {
      readonly type: 'partial';
      readonly open?: ReadonlyArray<TinyAsrWord>;
      readonly tail?: ReadonlyArray<TinyAsrWord>;
    }
  | { readonly type: 'eou'; readonly at?: number; readonly p?: number };

/**
 * Joins TinyASR word tokens cleanly, respecting join flags, leading/trailing punctuation,
 * and paragraph/newline tokens produced by `tinypar.tpar`.
 */
export function joinTinyAsrWords(words: ReadonlyArray<TinyAsrWord>): string {
  let out = '';
  for (const w of words) {
    const token = typeof w?.text === 'string' ? w.text : '';
    if (!token) continue;
    if (token === '\n' || token === '\n\n') {
      out = out.trimEnd() + token;
      continue;
    }
    if (out.length === 0 || out.endsWith('\n') || w.join) {
      out += token;
      continue;
    }
    // Don't add a leading space before closing punctuation.
    if (/^[,.;:!?%)\]}]+$/.test(token)) {
      out += token;
    } else {
      out += ` ${token}`;
    }
  }
  return out.replace(/[ \t]+/g, ' ').trim();
}

interface TinyAsrWasmExports {
  readonly memory: WebAssembly.Memory;
  readonly tinyasr_alloc: (n: number) => number;
  readonly tinyasr_dealloc: (ptr: number, n: number) => void;
  readonly tinyasr_clock: () => number;
  readonly tinyasr_load: (
    asrPtr: number,
    asrLen: number,
    vadPtr: number,
    vadLen: number,
    errPtr: number,
    errLen: number,
  ) => number;
  readonly tinyasr_set_para?: (
    m: number,
    paraPtr: number,
    paraLen: number,
    errPtr: number,
    errLen: number,
  ) => number;
  readonly tinyasr_free: (m: number) => void;
  readonly tinyasr_lang_count: (m: number) => number;
  readonly tinyasr_lang: (m: number, idx: number) => number;
  readonly tinyasr_session_new: (
    m: number,
    langPtr: number,
    clockFn: number,
    beam: number,
    lowCpu: number,
    errPtr: number,
    errLen: number,
  ) => number;
  readonly tinyasr_session_push: (s: number, pcmPtr: number, nSamples: number) => number;
  readonly tinyasr_session_finish: (s: number) => number;
  readonly tinyasr_session_set_context?: (
    s: number,
    titlePtr: number,
    descPtr: number,
    capPtr: number,
    score: number,
  ) => void;
  readonly tinyasr_session_free: (s: number) => void;
  readonly tinyasr_file_new: (
    m: number,
    langPtr: number,
    beam: number,
    errPtr: number,
    errLen: number,
  ) => number;
  readonly tinyasr_file_set_context?: (
    f: number,
    titlePtr: number,
    descPtr: number,
    capPtr: number,
    score: number,
  ) => void;
  readonly tinyasr_file_push: (f: number, pcmPtr: number, nSamples: number) => void;
  readonly tinyasr_file_finish: (f: number) => void;
  readonly tinyasr_file_next: (f: number) => number;
  readonly tinyasr_file_free: (f: number) => void;
}

const MAX_LOADED_PACKS = 2;
const FILE_CHUNK_SAMPLES = 80_000; // 5 seconds @ 16 kHz
const DEFAULT_BEAM = 1; // Fast greedy/light beam for low-latency CPU execution

export interface TinyAsrStreamingUpdate {
  readonly committedText: string;
  readonly partialText: string;
  readonly fullText: string;
}

export interface TinyAsrStreamingSession {
  readonly packId: string;
  readonly language: string;
  readonly pushPcm16: (pcm16Bytes: Uint8Array) => TinyAsrStreamingUpdate;
  readonly pushFloat32: (pcm: Float32Array) => TinyAsrStreamingUpdate;
  readonly finish: () => string;
  readonly dispose: () => void;
}

export class TinyAsrEngine {
  private readonly manager: LocalSpeechModelManager;
  private exports: TinyAsrWasmExports | null = null;
  private readonly loadedModels = new Map<string, { ptr: number; langs: string[]; lastUsedAt: number }>();
  private readonly decoder = new TextDecoder('utf-8');
  private readonly encoder = new TextEncoder();

  constructor(manager: LocalSpeechModelManager = defaultLocalSpeechModelManager) {
    this.manager = manager;
    this.manager.registerDisposeHook('local-tinyasr', () => this.disposeAll());
  }

  private ensureWasm(): TinyAsrWasmExports {
    if (this.exports) return this.exports;
    const wasmPath = this.manager.getTinyAsrWasmPath();
    if (!fs.existsSync(wasmPath)) {
      throw new CloudSpeechError({
        provider: 'local-tinyasr',
        code: 'model_not_installed',
        message: 'Telegram TinyASR is not installed yet. Download it in Settings > Voice & Speech.',
        retryable: false,
      });
    }
    const wasmBytes = fs.readFileSync(wasmPath);
    const mod = new WebAssembly.Module(wasmBytes);
    const inst = new WebAssembly.Instance(mod, {
      env: {
        now: () => performance.now() / 1000,
      },
    });
    this.exports = inst.exports as unknown as TinyAsrWasmExports;
    return this.exports;
  }

  private memBytes(): Uint8Array {
    return new Uint8Array(this.ensureWasm().memory.buffer);
  }

  private readCStr(ptr: number): string {
    if (!ptr) return '';
    const mem = this.memBytes();
    let end = ptr;
    while (end < mem.length && mem[end] !== 0) end += 1;
    return this.decoder.decode(mem.subarray(ptr, end));
  }

  private allocBytes(bytes: Uint8Array): [number, number] {
    const x = this.ensureWasm();
    const len = bytes.byteLength;
    const ptr = x.tinyasr_alloc(Math.max(1, len));
    if (len > 0) {
      this.memBytes().set(bytes, ptr);
    }
    return [ptr, len];
  }

  private allocCStr(str: string): [number, number] {
    const encoded = this.encoder.encode(`${str}\0`);
    return this.allocBytes(encoded);
  }

  private freeAlloc([ptr, len]: [number, number]): void {
    this.ensureWasm().tinyasr_dealloc(ptr, Math.max(1, len));
  }

  private withFloat32Pcm<T>(pcm: Float32Array, fn: (ptr: number) => T): T {
    const x = this.ensureWasm();
    const byteLen = Math.max(4, pcm.length * 4);
    const ptr = x.tinyasr_alloc(byteLen);
    if (pcm.length > 0) {
      new Float32Array(x.memory.buffer, ptr, pcm.length).set(pcm);
    }
    try {
      return fn(ptr);
    } finally {
      x.tinyasr_dealloc(ptr, byteLen);
    }
  }

  private ensurePackLoaded(packId: string): { ptr: number; langs: string[] } {
    const existing = this.loadedModels.get(packId);
    if (existing) {
      existing.lastUsedAt = Date.now();
      return existing;
    }

    const x = this.ensureWasm();
    const packPath = this.manager.getTinyAsrPackPath(packId);
    const vadPath = this.manager.getTinyAsrVadPath();
    if (!fs.existsSync(packPath) || !fs.existsSync(vadPath)) {
      throw new CloudSpeechError({
        provider: 'local-tinyasr',
        code: 'model_not_installed',
        message: `Telegram TinyASR pack "${packId}" is not installed yet.`,
        retryable: false,
      });
    }

    // Evict LRU pack if cache is at capacity
    while (this.loadedModels.size >= MAX_LOADED_PACKS) {
      let oldestKey: string | null = null;
      let oldestTime = Infinity;
      for (const [k, v] of this.loadedModels.entries()) {
        if (v.lastUsedAt < oldestTime) {
          oldestTime = v.lastUsedAt;
          oldestKey = k;
        }
      }
      if (!oldestKey) break;
      const evicted = this.loadedModels.get(oldestKey)!;
      this.loadedModels.delete(oldestKey);
      try {
        x.tinyasr_free(evicted.ptr);
      } catch {
        // ignore
      }
    }

    const asrBuf = fs.readFileSync(packPath);
    const vadBuf = fs.readFileSync(vadPath);
    const asrAlloc = this.allocBytes(asrBuf);
    const vadAlloc = this.allocBytes(vadBuf);
    const errPtr = x.tinyasr_alloc(512);
    this.memBytes()[errPtr] = 0;

    let modelPtr = 0;
    let errText = '';
    try {
      modelPtr = x.tinyasr_load(
        asrAlloc[0],
        asrAlloc[1],
        vadAlloc[0],
        vadAlloc[1],
        errPtr,
        512,
      );
      errText = this.readCStr(errPtr);
    } finally {
      this.freeAlloc(asrAlloc);
      this.freeAlloc(vadAlloc);
      x.tinyasr_dealloc(errPtr, 512);
    }

    if (!modelPtr) {
      throw new CloudSpeechError({
        provider: 'local-tinyasr',
        code: 'unavailable',
        message: `Failed to initialize TinyASR model (${packId}): ${errText || 'unknown error'}`,
        retryable: false,
      });
    }

    // Optionally attach paragrapher (`tinypar.tpar`) if downloaded
    const paraPath = this.manager.getTinyAsrParaPath();
    if (x.tinyasr_set_para && fs.existsSync(paraPath)) {
      const paraBuf = fs.readFileSync(paraPath);
      const paraAlloc = this.allocBytes(paraBuf);
      const pErr = x.tinyasr_alloc(256);
      try {
        x.tinyasr_set_para(modelPtr, paraAlloc[0], paraAlloc[1], pErr, 256);
      } finally {
        this.freeAlloc(paraAlloc);
        x.tinyasr_dealloc(pErr, 256);
      }
    }

    const langCount = x.tinyasr_lang_count(modelPtr);
    const langs: string[] = [];
    for (let i = 0; i < langCount; i += 1) {
      const code = this.readCStr(x.tinyasr_lang(modelPtr, i));
      if (code) langs.push(code);
    }

    const entry = { ptr: modelPtr, langs, lastUsedAt: Date.now() };
    this.loadedModels.set(packId, entry);
    return entry;
  }

  private pickLanguageForModel(modelLangs: ReadonlyArray<string>, requested?: string): string {
    const clean = (requested ?? '').trim().toLowerCase();
    if (clean && clean !== 'auto') {
      const exact = modelLangs.find((l) => l.toLowerCase() === clean);
      if (exact) return exact;
      const base = clean.split(/[-_]/, 1)[0]!;
      const prefix = modelLangs.find((l) => l.toLowerCase() === base || l.toLowerCase().startsWith(`${base}-`));
      if (prefix) return prefix;
    }
    const en = modelLangs.find((l) => l.toLowerCase() === 'en');
    return en ?? modelLangs[0] ?? 'en';
  }

  /**
   * Opens a live word-streaming TinyASR session for `/ws/speech`.
   */
  createStreamingSession(options?: {
    readonly packId?: string;
    readonly language?: string;
    readonly contextPrompt?: string;
  }): TinyAsrStreamingSession {
    const installedPacks = this.manager.listInstalledTinyAsrPacks();
    if (installedPacks.length === 0 || !this.manager.isTinyAsrRuntimeReady()) {
      throw new CloudSpeechError({
        provider: 'local-tinyasr',
        code: 'model_not_installed',
        message: 'Telegram TinyASR is not installed yet. Download it in Settings > Voice & Speech.',
        retryable: false,
      });
    }

    const settings = this.manager.loadSettings();
    const resolved = options?.packId && installedPacks.includes(options.packId)
      ? { packId: options.packId, langCode: options.language ?? settings.defaultLanguage }
      : resolveTinyAsrPackForLanguage(
          options?.language ?? settings.defaultLanguage,
          installedPacks,
          settings.tinyAsrPackId || TINYASR_DEFAULT_PACK_ID,
        );

    const loaded = this.ensurePackLoaded(resolved.packId);
    const activeLang = this.pickLanguageForModel(loaded.langs, resolved.langCode);
    const x = this.ensureWasm();

    const langAlloc = this.allocCStr(activeLang);
    const errPtr = x.tinyasr_alloc(512);
    this.memBytes()[errPtr] = 0;

    let sessionPtr = 0;
    let errText = '';
    try {
      sessionPtr = x.tinyasr_session_new(
        loaded.ptr,
        langAlloc[0],
        x.tinyasr_clock(),
        DEFAULT_BEAM,
        0,
        errPtr,
        512,
      );
      errText = this.readCStr(errPtr);
    } finally {
      this.freeAlloc(langAlloc);
      x.tinyasr_dealloc(errPtr, 512);
    }

    if (!sessionPtr) {
      throw new CloudSpeechError({
        provider: 'local-tinyasr',
        code: 'unavailable',
        message: `Could not start TinyASR streaming session: ${errText || 'unknown error'}`,
        retryable: false,
      });
    }

    // Apply optional context biasing if provided
    if (x.tinyasr_session_set_context && options?.contextPrompt?.trim()) {
      const ctxAlloc = this.allocCStr(options.contextPrompt.trim().slice(0, 800));
      const emptyAlloc = this.allocCStr('');
      try {
        x.tinyasr_session_set_context(sessionPtr, ctxAlloc[0], emptyAlloc[0], emptyAlloc[0], 1.5);
      } finally {
        this.freeAlloc(ctxAlloc);
        this.freeAlloc(emptyAlloc);
      }
    }

    let committedWords: TinyAsrWord[] = [];
    let partialWords: TinyAsrWord[] = [];
    let disposed = false;

    const applyEventsJson = (jsonText: string): TinyAsrStreamingUpdate => {
      if (jsonText) {
        try {
          const events = JSON.parse(jsonText) as TinyAsrEvent[];
          if (Array.isArray(events)) {
            for (const ev of events) {
              if (ev.type === 'commit' && Array.isArray(ev.words)) {
                committedWords.push(...ev.words);
                partialWords = [];
              } else if (ev.type === 'replace' && Array.isArray(ev.words)) {
                committedWords = [...ev.words];
                partialWords = [];
              } else if (ev.type === 'partial') {
                partialWords = [...(ev.open ?? []), ...(ev.tail ?? [])];
              }
            }
          }
        } catch {
          // ignore malformed event chunk
        }
      }
      const committedText = joinTinyAsrWords(committedWords);
      const partialText = joinTinyAsrWords(partialWords);
      const fullText = joinTinyAsrWords([...committedWords, ...partialWords]);
      return { committedText, partialText, fullText };
    };

    return {
      packId: resolved.packId,
      language: activeLang,
      pushFloat32: (pcm: Float32Array) => {
        if (disposed || pcm.length === 0) {
          return {
            committedText: joinTinyAsrWords(committedWords),
            partialText: joinTinyAsrWords(partialWords),
            fullText: joinTinyAsrWords([...committedWords, ...partialWords]),
          };
        }
        const jsonPtr = this.withFloat32Pcm(pcm, (ptr) =>
          x.tinyasr_session_push(sessionPtr, ptr, pcm.length),
        );
        return applyEventsJson(this.readCStr(jsonPtr));
      },
      pushPcm16: (pcm16Bytes: Uint8Array) => {
        if (disposed || pcm16Bytes.byteLength < 2) {
          return {
            committedText: joinTinyAsrWords(committedWords),
            partialText: joinTinyAsrWords(partialWords),
            fullText: joinTinyAsrWords([...committedWords, ...partialWords]),
          };
        }
        const f32 = pcm16BytesToFloat32(pcm16Bytes);
        const jsonPtr = this.withFloat32Pcm(f32, (ptr) =>
          x.tinyasr_session_push(sessionPtr, ptr, f32.length),
        );
        return applyEventsJson(this.readCStr(jsonPtr));
      },
      finish: () => {
        if (disposed) return joinTinyAsrWords(committedWords);
        try {
          const jsonPtr = x.tinyasr_session_finish(sessionPtr);
          const updated = applyEventsJson(this.readCStr(jsonPtr));
          return updated.fullText || updated.committedText;
        } finally {
          disposed = true;
          x.tinyasr_session_free(sessionPtr);
        }
      },
      dispose: () => {
        if (disposed) return;
        disposed = true;
        x.tinyasr_session_free(sessionPtr);
      },
    };
  }

  /**
   * Offline/batch audio file transcription using TinyASR's bounded-RAM sliding window file API.
   */
  transcribeFloat32(options: {
    readonly pcm: Float32Array;
    readonly packId?: string;
    readonly language?: string;
    readonly contextPrompt?: string;
  }): { readonly text: string; readonly packId: string; readonly language: string } {
    const installedPacks = this.manager.listInstalledTinyAsrPacks();
    if (installedPacks.length === 0 || !this.manager.isTinyAsrRuntimeReady()) {
      throw new CloudSpeechError({
        provider: 'local-tinyasr',
        code: 'model_not_installed',
        message: 'Telegram TinyASR is not installed yet. Download it in Settings > Voice & Speech.',
        retryable: false,
      });
    }

    const settings = this.manager.loadSettings();
    const resolved = options.packId && installedPacks.includes(options.packId)
      ? { packId: options.packId, langCode: options.language ?? settings.defaultLanguage }
      : resolveTinyAsrPackForLanguage(
          options.language ?? settings.defaultLanguage,
          installedPacks,
          settings.tinyAsrPackId || TINYASR_DEFAULT_PACK_ID,
        );

    const loaded = this.ensurePackLoaded(resolved.packId);
    const activeLang = this.pickLanguageForModel(loaded.langs, resolved.langCode);
    const x = this.ensureWasm();

    const langAlloc = this.allocCStr(activeLang);
    const errPtr = x.tinyasr_alloc(512);
    this.memBytes()[errPtr] = 0;

    let filePtr = 0;
    let errText = '';
    try {
      filePtr = x.tinyasr_file_new(loaded.ptr, langAlloc[0], DEFAULT_BEAM, errPtr, 512);
      errText = this.readCStr(errPtr);
    } finally {
      this.freeAlloc(langAlloc);
      x.tinyasr_dealloc(errPtr, 512);
    }

    if (!filePtr) {
      throw new CloudSpeechError({
        provider: 'local-tinyasr',
        code: 'unavailable',
        message: `Failed to start TinyASR file transcription: ${errText || 'unknown error'}`,
        retryable: false,
      });
    }

    try {
      if (x.tinyasr_file_set_context && options.contextPrompt?.trim()) {
        const ctxAlloc = this.allocCStr(options.contextPrompt.trim().slice(0, 800));
        const emptyAlloc = this.allocCStr('');
        try {
          x.tinyasr_file_set_context(filePtr, ctxAlloc[0], emptyAlloc[0], emptyAlloc[0], 1.5);
        } finally {
          this.freeAlloc(ctxAlloc);
          this.freeAlloc(emptyAlloc);
        }
      }

      const allWords: TinyAsrWord[] = [];
      const drain = () => {
        for (;;) {
          const resPtr = x.tinyasr_file_next(filePtr);
          if (!resPtr) break;
          const raw = this.readCStr(resPtr);
          if (!raw) continue;
          try {
            const parsed = JSON.parse(raw) as TinyAsrWord[];
            if (Array.isArray(parsed)) allWords.push(...parsed);
          } catch {
            // ignore
          }
        }
      };

      const pcm = options.pcm;
      for (let off = 0; off < pcm.length; off += FILE_CHUNK_SAMPLES) {
        const chunk = pcm.subarray(off, Math.min(off + FILE_CHUNK_SAMPLES, pcm.length));
        this.withFloat32Pcm(chunk, (ptr) => {
          x.tinyasr_file_push(filePtr, ptr, chunk.length);
        });
        drain();
      }

      x.tinyasr_file_finish(filePtr);
      drain();

      return {
        text: joinTinyAsrWords(allWords),
        packId: resolved.packId,
        language: activeLang,
      };
    } finally {
      x.tinyasr_file_free(filePtr);
    }
  }

  disposeAll(): void {
    if (this.exports) {
      for (const entry of this.loadedModels.values()) {
        try {
          this.exports.tinyasr_free(entry.ptr);
        } catch {
          // ignore
        }
      }
    }
    this.loadedModels.clear();
  }
}

export const defaultTinyAsrEngine = new TinyAsrEngine();
