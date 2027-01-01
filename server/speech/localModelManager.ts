import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline as streamPipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { AirGapViolationError, isAirGapEnabled } from '../airGapGuard';
import { getWorkspacesRoot } from '../workspaceStore';
import {
  COHERE_NANO_REPO_ID,
  TINYASR_DEFAULT_PACK_ID,
  TINYASR_WASM_URL,
  assertSafeSpeechModelPath,
  getTinyAsrPackById,
  getTinyAsrPackDownloadUrl,
  getTinyAsrParaDownloadUrl,
  getTinyAsrVadDownloadUrl,
} from './localModelCatalog';
import {
  CLOUD_FALLBACK_MODES,
  isSpeechProviderId,
  type CloudFallbackMode,
  type LocalSpeechProviderId,
  type OpenAiSpeechModel,
  type SpeechModelDownloadState,
  type SpeechProviderId,
  type SpeechSettingsConfig,
} from './types';

export const DEFAULT_SPEECH_SETTINGS: SpeechSettingsConfig = {
  defaultProviderId: null,
  defaultLanguage: 'en',
  tinyAsrPackId: TINYASR_DEFAULT_PACK_ID,
  openaiModel: 'gpt-transcribe',
  removeFillers: true,
  postProcess: false,
  cohereTranscriptMode: 'clean',
  localFallbackEnabled: true,
  cloudFallbackMode: 'ask',
};

const COHERE_MANIFEST_FILE = 'installed.json';
const DOWNLOAD_IDLE_TIMEOUT_MS = 60_000;
const AIR_GAP_DOWNLOAD_ERROR =
  'Air-Gap Mode is active — outbound model downloads are blocked. Disable Air-Gap Mode in Settings → Privacy to download local speech models, then re-enable it afterward.';

function isAirGapError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  if (err instanceof AirGapViolationError) return true;
  const rec = err as { code?: unknown; name?: unknown; message?: unknown; cause?: unknown };
  if (rec.code === 'ERR_AIR_GAP_VIOLATION' || rec.name === 'AirGapViolationError') return true;
  if (typeof rec.message === 'string' && /air-gap/i.test(rec.message)) return true;
  return rec.cause ? isAirGapError(rec.cause) : false;
}

export function formatSpeechDownloadError(err: unknown, fallback: string): string {
  if (isAirGapError(err)) {
    return AIR_GAP_DOWNLOAD_ERROR;
  }
  if (err instanceof Error) {
    const cause = (err as { cause?: unknown }).cause;
    if (cause instanceof Error && cause.message) {
      const code = (cause as { code?: unknown }).code;
      const detail =
        typeof code === 'string' && !cause.message.includes(code)
          ? `${cause.message} (${code})`
          : cause.message;
      if (err.message === 'fetch failed' || err.message.length < detail.length) {
        return `Network download failed: ${detail}`;
      }
      return `${err.message}: ${detail}`;
    }
    if (cause && typeof cause === 'object' && 'code' in cause) {
      const code = String((cause as { code?: unknown }).code ?? '');
      if (code) return `${err.message} (${code})`;
    }
    return err.message || fallback;
  }
  return fallback;
}

interface CohereInstalledManifest {
  readonly repoId: string;
  readonly dtype: 'q4f16' | 'q4';
  readonly installedAt: string;
  readonly totalBytes: number;
}

export type DownloadProgressListener = (state: SpeechModelDownloadState) => void;

export interface LocalSpeechModelManagerOptions {
  readonly rootDir?: string;
  readonly fetchImpl?: typeof fetch;
}

function directorySizeSync(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      total += directorySizeSync(full);
    } else if (entry.isFile()) {
      try {
        total += fs.statSync(full).size;
      } catch {
        // ignore transient unlink
      }
    }
  }
  return total;
}

function safeUnlink(filePath: string): void {
  try {
    fs.unlinkSync(filePath);
  } catch {
    // ignore ENOENT
  }
}

export class LocalSpeechModelManager {
  private readonly rootDir: string;
  private readonly customFetchImpl?: typeof fetch;
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly downloadStates = new Map<LocalSpeechProviderId, SpeechModelDownloadState>();
  private readonly listeners = new Set<DownloadProgressListener>();
  private readonly onDisposeHooks = new Map<LocalSpeechProviderId, () => Promise<void> | void>();

  constructor(options?: LocalSpeechModelManagerOptions) {
    this.rootDir = path.resolve(
      options?.rootDir ?? path.join(getWorkspacesRoot(), 'speech-models'),
    );
    this.customFetchImpl = options?.fetchImpl;
    fs.mkdirSync(this.rootDir, { recursive: true });
  }

  private getFetchImpl(): typeof fetch {
    return this.customFetchImpl ?? globalThis.fetch;
  }

  isDownloadBlockedByAirGap(): boolean {
    return !this.customFetchImpl && isAirGapEnabled();
  }

  getRootDir(): string {
    return this.rootDir;
  }

  getTinyAsrDir(): string {
    return assertSafeSpeechModelPath(this.rootDir, 'tinyasr');
  }

  getTinyAsrWasmPath(): string {
    return assertSafeSpeechModelPath(this.rootDir, 'tinyasr', 'tinyasr.wasm');
  }

  getTinyAsrVadPath(): string {
    return assertSafeSpeechModelPath(this.rootDir, 'tinyasr', 'silero_vad.onnx');
  }

  getTinyAsrParaPath(): string {
    return assertSafeSpeechModelPath(this.rootDir, 'tinyasr', 'tinypar.tpar');
  }

  getTinyAsrPackPath(packId: string): string {
    const pack = getTinyAsrPackById(packId);
    if (!pack) {
      throw new Error(`Unknown TinyASR language pack "${packId}".`);
    }
    return assertSafeSpeechModelPath(this.rootDir, 'tinyasr', 'packs', `${pack.id}.tzf`);
  }

  getCohereNanoDir(): string {
    return assertSafeSpeechModelPath(this.rootDir, 'cohere-nano');
  }

  getCohereManifestPath(): string {
    return assertSafeSpeechModelPath(this.rootDir, 'cohere-nano', COHERE_MANIFEST_FILE);
  }

  private getConfigPath(): string {
    return assertSafeSpeechModelPath(this.rootDir, 'speech-config.json');
  }

  registerDisposeHook(modelId: LocalSpeechProviderId, fn: () => Promise<void> | void): void {
    this.onDisposeHooks.set(modelId, fn);
  }

  subscribeProgress(listener: DownloadProgressListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitProgress(state: SpeechModelDownloadState): void {
    const prev = this.downloadStates.get(state.modelId);
    const monotonicUpdatedAt = Math.max(state.updatedAt, (prev?.updatedAt ?? 0) + 1);
    const normalized: SpeechModelDownloadState =
      monotonicUpdatedAt === state.updatedAt
        ? state
        : { ...state, updatedAt: monotonicUpdatedAt };
    this.downloadStates.set(normalized.modelId, normalized);
    for (const listener of this.listeners) {
      try {
        listener(normalized);
      } catch {
        // ignore listener error
      }
    }
  }

  getDownloadState(modelId: LocalSpeechProviderId): SpeechModelDownloadState | null {
    return this.downloadStates.get(modelId) ?? null;
  }

  getAllDownloadStates(): ReadonlyArray<SpeechModelDownloadState> {
    return Array.from(this.downloadStates.values());
  }

  loadSettings(): SpeechSettingsConfig {
    const cfgPath = this.getConfigPath();
    try {
      if (!fs.existsSync(cfgPath)) return { ...DEFAULT_SPEECH_SETTINGS };
      const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Partial<SpeechSettingsConfig>;
      const defaultProviderId: SpeechProviderId | null =
        raw.defaultProviderId === null
          ? null
          : isSpeechProviderId(raw.defaultProviderId)
            ? raw.defaultProviderId
            : DEFAULT_SPEECH_SETTINGS.defaultProviderId;
      const tinyAsrPackId =
        typeof raw.tinyAsrPackId === 'string' && getTinyAsrPackById(raw.tinyAsrPackId)
          ? raw.tinyAsrPackId
          : DEFAULT_SPEECH_SETTINGS.tinyAsrPackId;
      const openaiModel: OpenAiSpeechModel =
        raw.openaiModel === 'whisper-1' || raw.openaiModel === 'gpt-transcribe'
          ? raw.openaiModel
          : DEFAULT_SPEECH_SETTINGS.openaiModel;
      const cloudFallbackMode: CloudFallbackMode =
        typeof raw.cloudFallbackMode === 'string' &&
        (CLOUD_FALLBACK_MODES as readonly string[]).includes(raw.cloudFallbackMode)
          ? (raw.cloudFallbackMode as CloudFallbackMode)
          : DEFAULT_SPEECH_SETTINGS.cloudFallbackMode;
      return {
        defaultProviderId,
        defaultLanguage:
          typeof raw.defaultLanguage === 'string' && raw.defaultLanguage.trim()
            ? raw.defaultLanguage.trim().slice(0, 16)
            : DEFAULT_SPEECH_SETTINGS.defaultLanguage,
        tinyAsrPackId,
        openaiModel,
        removeFillers:
          typeof raw.removeFillers === 'boolean'
            ? raw.removeFillers
            : DEFAULT_SPEECH_SETTINGS.removeFillers,
        postProcess:
          typeof raw.postProcess === 'boolean'
            ? raw.postProcess
            : DEFAULT_SPEECH_SETTINGS.postProcess,
        cohereTranscriptMode:
          raw.cohereTranscriptMode === 'verbatim' ? 'verbatim' : 'clean',
        localFallbackEnabled:
          typeof raw.localFallbackEnabled === 'boolean'
            ? raw.localFallbackEnabled
            : DEFAULT_SPEECH_SETTINGS.localFallbackEnabled,
        cloudFallbackMode,
      };
    } catch {
      return { ...DEFAULT_SPEECH_SETTINGS };
    }
  }

  saveSettings(patch: Partial<SpeechSettingsConfig>): SpeechSettingsConfig {
    const current = this.loadSettings();
    const nextCloudFallbackMode: CloudFallbackMode =
      typeof patch.cloudFallbackMode === 'string' &&
      (CLOUD_FALLBACK_MODES as readonly string[]).includes(patch.cloudFallbackMode)
        ? (patch.cloudFallbackMode as CloudFallbackMode)
        : current.cloudFallbackMode;
    const next: SpeechSettingsConfig = {
      defaultProviderId:
        patch.defaultProviderId === undefined ? current.defaultProviderId : patch.defaultProviderId,
      defaultLanguage:
        typeof patch.defaultLanguage === 'string' && patch.defaultLanguage.trim()
          ? patch.defaultLanguage.trim().slice(0, 16)
          : current.defaultLanguage,
      tinyAsrPackId:
        typeof patch.tinyAsrPackId === 'string' && getTinyAsrPackById(patch.tinyAsrPackId)
          ? patch.tinyAsrPackId
          : current.tinyAsrPackId,
      openaiModel:
        patch.openaiModel === 'whisper-1' || patch.openaiModel === 'gpt-transcribe'
          ? patch.openaiModel
          : current.openaiModel,
      removeFillers:
        typeof patch.removeFillers === 'boolean' ? patch.removeFillers : current.removeFillers,
      postProcess:
        typeof patch.postProcess === 'boolean' ? patch.postProcess : current.postProcess,
      cohereTranscriptMode:
        patch.cohereTranscriptMode === 'verbatim' || patch.cohereTranscriptMode === 'clean'
          ? patch.cohereTranscriptMode
          : current.cohereTranscriptMode,
      localFallbackEnabled:
        typeof patch.localFallbackEnabled === 'boolean'
          ? patch.localFallbackEnabled
          : current.localFallbackEnabled,
      cloudFallbackMode: nextCloudFallbackMode,
    };
    fs.mkdirSync(this.rootDir, { recursive: true });
    const cfgPath = this.getConfigPath();
    const tmpPath = `${cfgPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmpPath, cfgPath);
    return next;
  }

  listInstalledTinyAsrPacks(): string[] {
    const packsDir = assertSafeSpeechModelPath(this.rootDir, 'tinyasr', 'packs');
    if (!fs.existsSync(packsDir)) return [];
    const out: string[] = [];
    for (const file of fs.readdirSync(packsDir)) {
      if (!file.endsWith('.tzf')) continue;
      const id = file.slice(0, -4);
      if (!getTinyAsrPackById(id)) continue;
      try {
        const stat = fs.statSync(path.join(packsDir, file));
        if (stat.isFile() && stat.size > 1_000_000) {
          out.push(id);
        }
      } catch {
        // ignore
      }
    }
    return out.sort();
  }

  isTinyAsrRuntimeReady(): boolean {
    const wasmPath = this.getTinyAsrWasmPath();
    const vadPath = this.getTinyAsrVadPath();
    try {
      return (
        fs.existsSync(wasmPath) &&
        fs.statSync(wasmPath).size > 100_000 &&
        fs.existsSync(vadPath) &&
        fs.statSync(vadPath).size > 100_000
      );
    } catch {
      return false;
    }
  }

  readCohereManifest(): CohereInstalledManifest | null {
    const manifestPath = this.getCohereManifestPath();
    try {
      if (!fs.existsSync(manifestPath)) return null;
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Partial<CohereInstalledManifest>;
      if (parsed.repoId === COHERE_NANO_REPO_ID && (parsed.dtype === 'q4f16' || parsed.dtype === 'q4')) {
        return {
          repoId: parsed.repoId,
          dtype: parsed.dtype,
          installedAt: typeof parsed.installedAt === 'string' ? parsed.installedAt : new Date().toISOString(),
          totalBytes: typeof parsed.totalBytes === 'number' ? parsed.totalBytes : 0,
        };
      }
    } catch {
      // ignore
    }
    return null;
  }

  isModelInstalled(modelId: LocalSpeechProviderId, packId?: string): boolean {
    if (modelId === 'local-tinyasr') {
      if (!this.isTinyAsrRuntimeReady()) return false;
      const installedPacks = this.listInstalledTinyAsrPacks();
      if (packId) return installedPacks.includes(packId);
      return installedPacks.length > 0;
    }
    return this.readCohereManifest() !== null;
  }

  getInstalledBytes(modelId: LocalSpeechProviderId): number {
    if (modelId === 'local-tinyasr') {
      return directorySizeSync(this.getTinyAsrDir());
    }
    return directorySizeSync(this.getCohereNanoDir());
  }

  isDownloading(modelId: LocalSpeechProviderId): boolean {
    const state = this.downloadStates.get(modelId);
    return Boolean(
      state &&
        (state.phase === 'downloading' ||
          state.phase === 'extracting' ||
          state.phase === 'verifying'),
    );
  }

  cancelDownload(modelId: LocalSpeechProviderId): boolean {
    const controller = this.activeControllers.get(modelId);
    if (!controller) return false;
    controller.abort(new Error('Download cancelled by user.'));
    this.activeControllers.delete(modelId);
    const prev = this.downloadStates.get(modelId);
    this.emitProgress({
      modelId,
      packId: prev?.packId,
      phase: 'cancelled',
      bytesDownloaded: prev?.bytesDownloaded ?? 0,
      totalBytes: prev?.totalBytes ?? 0,
      percent: 0,
      currentFile: '',
      message: 'Download cancelled.',
      updatedAt: Date.now(),
    });
    return true;
  }

  async deleteModel(modelId: LocalSpeechProviderId, packId?: string): Promise<void> {
    this.cancelDownload(modelId);
    const hook = this.onDisposeHooks.get(modelId);
    if (hook) {
      await hook();
    }

    if (modelId === 'local-tinyasr') {
      if (packId) {
        const packPath = this.getTinyAsrPackPath(packId);
        safeUnlink(packPath);
      } else {
        fs.rmSync(this.getTinyAsrDir(), { recursive: true, force: true });
      }
      const remaining = this.listInstalledTinyAsrPacks();
      const settings = this.loadSettings();
      if (remaining.length === 0 && settings.defaultProviderId === 'local-tinyasr') {
        this.saveSettings({ defaultProviderId: null });
      } else if (remaining.length > 0 && !remaining.includes(settings.tinyAsrPackId)) {
        this.saveSettings({ tinyAsrPackId: remaining[0]! });
      }
    } else {
      fs.rmSync(this.getCohereNanoDir(), { recursive: true, force: true });
      const settings = this.loadSettings();
      if (settings.defaultProviderId === 'local-cohere-nano') {
        this.saveSettings({ defaultProviderId: null });
      }
    }

    this.downloadStates.delete(modelId);
  }

  /**
   * Streams an official file URL directly to disk (optionally gunzipping on the fly) with live progress.
   */
  private async downloadFileStreaming(params: {
    readonly url: string;
    readonly destPath: string;
    readonly gunzip: boolean;
    readonly signal: AbortSignal;
    readonly onBytes: (deltaBytes: number, contentLength: number | null) => void;
  }): Promise<void> {
    fs.mkdirSync(path.dirname(params.destPath), { recursive: true });
    const partPath = `${params.destPath}.${process.pid}.${crypto.randomUUID()}.part`;
    safeUnlink(partPath);

    const requestController = new AbortController();
    let timedOut = false;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        timedOut = true;
        requestController.abort(
          new Error(
            `Download timed out after ${Math.round(DOWNLOAD_IDLE_TIMEOUT_MS / 1000)}s without receiving data for ${path.basename(params.destPath)}.`,
          ),
        );
      }, DOWNLOAD_IDLE_TIMEOUT_MS);
    };
    const onParentAbort = () => {
      requestController.abort(params.signal.reason ?? new Error('Download cancelled by user.'));
    };
    if (params.signal.aborted) {
      onParentAbort();
    } else {
      params.signal.addEventListener('abort', onParentAbort, { once: true });
    }

    try {
      resetIdleTimer();
      const response = await this.getFetchImpl()(params.url, {
        method: 'GET',
        redirect: 'follow',
        signal: requestController.signal,
        headers: {
          'User-Agent': 'Council-Research-Studio/1.0',
        },
      });
      if (!response.ok || !response.body) {
        await response.body?.cancel().catch(() => {});
        throw new Error(`HTTP ${response.status} downloading ${path.basename(params.destPath)}`);
      }
      resetIdleTimer();
      const rawLength = Number(response.headers.get('content-length') ?? '0');
      const contentLength = Number.isFinite(rawLength) && rawLength > 0 ? rawLength : null;
      params.onBytes(0, contentLength);

      const webBody = response.body;
      const reader = webBody.getReader();
      const progressReadable = new Readable({
        async read() {
          try {
            const { done, value } = await reader.read();
            if (done) {
              this.push(null);
              return;
            }
            if (value) {
              resetIdleTimer();
              params.onBytes(value.byteLength, contentLength);
              this.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
            }
          } catch (err) {
            this.destroy(err instanceof Error ? err : new Error(String(err)));
          }
        },
        destroy(err, cb) {
          void reader.cancel().catch(() => {});
          cb(err);
        },
      });

      const MAX_DECOMPRESSED_MODEL_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB safety ceiling
      let writtenBytes = 0;
      const byteLimiter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          writtenBytes += chunk.length;
          if (writtenBytes > MAX_DECOMPRESSED_MODEL_BYTES) {
            callback(new Error(`Downloaded file exceeded maximum allowed size (${MAX_DECOMPRESSED_MODEL_BYTES} bytes).`));
            return;
          }
          callback(null, chunk);
        },
      });
      const writeStream = fs.createWriteStream(partPath);
      if (params.gunzip) {
        await streamPipeline(progressReadable, createGunzip(), byteLimiter, writeStream, {
          signal: requestController.signal,
        });
      } else {
        await streamPipeline(progressReadable, byteLimiter, writeStream, {
          signal: requestController.signal,
        });
      }

      const stat = fs.statSync(partPath);
      if (stat.size === 0) {
        throw new Error(`Downloaded empty file for ${path.basename(params.destPath)}.`);
      }
      fs.renameSync(partPath, params.destPath);
    } catch (err) {
      safeUnlink(partPath);
      if (timedOut) {
        throw new Error(
          `Download stalled for ${Math.round(DOWNLOAD_IDLE_TIMEOUT_MS / 1000)}s while fetching ${path.basename(params.destPath)}. Check your network connection and retry.`,
        );
      }
      throw err;
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
      params.signal.removeEventListener('abort', onParentAbort);
    }
  }

  /**
   * Starts (or awaits existing) installation of Telegram TinyASR runtime + requested language pack.
   */
  async downloadTinyAsr(packId: string = TINYASR_DEFAULT_PACK_ID): Promise<SpeechModelDownloadState> {
    const pack = getTinyAsrPackById(packId);
    if (!pack) {
      throw new Error(`Unknown TinyASR language pack "${packId}".`);
    }

    if (this.activeControllers.has('local-tinyasr')) {
      return (
        this.downloadStates.get('local-tinyasr') ?? {
          modelId: 'local-tinyasr',
          packId: pack.id,
          phase: 'downloading',
          bytesDownloaded: 0,
          totalBytes: Math.round(pack.sizeMb * 1024 * 1024),
          percent: 0,
          currentFile: pack.filename,
          message: 'Download already in progress…',
          updatedAt: Date.now(),
        }
      );
    }

    const controller = new AbortController();
    this.activeControllers.set('local-tinyasr', controller);

    const tasks: Array<{
      readonly label: string;
      readonly url: string;
      readonly destPath: string;
      readonly gunzip: boolean;
      readonly estimatedBytes: number;
      readonly optional?: boolean;
    }> = [];

    if (!fs.existsSync(this.getTinyAsrWasmPath())) {
      tasks.push({
        label: 'tinyasr.wasm (engine)',
        url: TINYASR_WASM_URL,
        destPath: this.getTinyAsrWasmPath(),
        gunzip: false,
        estimatedBytes: 886_000,
      });
    }
    if (!fs.existsSync(this.getTinyAsrVadPath())) {
      tasks.push({
        label: 'silero_vad.onnx (voice detector)',
        url: getTinyAsrVadDownloadUrl(),
        destPath: this.getTinyAsrVadPath(),
        gunzip: true,
        estimatedBytes: 1_940_000,
      });
    }
    if (!fs.existsSync(this.getTinyAsrParaPath())) {
      tasks.push({
        label: 'tinypar.tpar (punctuation/paragraphs)',
        url: getTinyAsrParaDownloadUrl(),
        destPath: this.getTinyAsrParaPath(),
        gunzip: true,
        estimatedBytes: 720_000,
        optional: true,
      });
    }
    const packDest = this.getTinyAsrPackPath(pack.id);
    if (!fs.existsSync(packDest)) {
      tasks.push({
        label: `${pack.filename} (${pack.label})`,
        url: getTinyAsrPackDownloadUrl(pack),
        destPath: packDest,
        gunzip: true,
        estimatedBytes: Math.round(pack.sizeMb * 1024 * 1024),
      });
    }

    const fileTotals = tasks.map((t) => t.estimatedBytes);
    const fileLoaded = tasks.map(() => 0);

    const publish = (phase: SpeechModelDownloadState['phase'], currentFile: string, message: string, error?: string) => {
      const totalBytes = fileTotals.reduce((a, b) => a + b, 0);
      const bytesDownloaded = fileLoaded.reduce((a, b) => a + b, 0);
      const percent =
        phase === 'ready'
          ? 100
          : totalBytes > 0
            ? Math.min(99, Math.round((bytesDownloaded / totalBytes) * 100))
            : 0;
      const state: SpeechModelDownloadState = {
        modelId: 'local-tinyasr',
        packId: pack.id,
        phase,
        bytesDownloaded,
        totalBytes,
        percent,
        currentFile,
        message,
        ...(error ? { error } : {}),
        updatedAt: Date.now(),
      };
      if (this.activeControllers.get('local-tinyasr') === controller) {
        this.emitProgress(state);
      }
      return state;
    };

    try {
      if (this.isDownloadBlockedByAirGap()) {
        return publish('error', '', AIR_GAP_DOWNLOAD_ERROR, AIR_GAP_DOWNLOAD_ERROR);
      }

      publish('downloading', tasks[0]?.label ?? pack.filename, `Preparing Telegram TinyASR (${pack.label})…`);

      let lastEmitAt = 0;
      for (let idx = 0; idx < tasks.length; idx += 1) {
        const task = tasks[idx]!;
        if (controller.signal.aborted) {
          throw new Error('Download cancelled by user.');
        }
        publish('downloading', task.label, `Downloading ${task.label}…`);
        try {
          await this.downloadFileStreaming({
            url: task.url,
            destPath: task.destPath,
            gunzip: task.gunzip,
            signal: controller.signal,
            onBytes: (delta, contentLength) => {
              if (contentLength && contentLength > 0) {
                fileTotals[idx] = contentLength;
              }
              fileLoaded[idx] = (fileLoaded[idx] ?? 0) + delta;
              const now = Date.now();
              if (now - lastEmitAt >= 150) {
                lastEmitAt = now;
                publish('downloading', task.label, `Downloading ${task.label}…`);
              }
            },
          });
          fileLoaded[idx] = fileTotals[idx] ?? fileLoaded[idx]!;
        } catch (err) {
          if (task.optional && !controller.signal.aborted) {
            // Optional paragrapher failure shouldn't block TinyASR install
            fileLoaded[idx] = fileTotals[idx] ?? 0;
            continue;
          }
          throw err;
        }
      }

      publish('verifying', pack.filename, 'Verifying TinyASR runtime & model pack…');
      if (!this.isModelInstalled('local-tinyasr', pack.id)) {
        throw new Error('TinyASR verification failed: model files are incomplete.');
      }

      // Auto-select TinyASR as active default when first installed (or update active pack)
      const currentSettings = this.loadSettings();
      this.saveSettings({
        defaultProviderId: currentSettings.defaultProviderId ?? 'local-tinyasr',
        tinyAsrPackId: pack.id,
        defaultLanguage:
          pack.languages.includes(currentSettings.defaultLanguage)
            ? currentSettings.defaultLanguage
            : pack.languages[0] ?? 'en',
      });

      return publish('ready', pack.filename, `Telegram TinyASR (${pack.label}) is ready.`);
    } catch (err) {
      if (controller.signal.aborted) {
        return publish('cancelled', '', 'Download cancelled.');
      }
      const message = formatSpeechDownloadError(err, 'Failed to download Telegram TinyASR.');
      return publish('error', '', message, message);
    } finally {
      if (this.activeControllers.get('local-tinyasr') === controller) {
        this.activeControllers.delete('local-tinyasr');
      }
    }
  }

  /**
   * Downloads and caches Cohere Transcribe 2.0 Nano (ONNX q4f16 / q4) via `@huggingface/transformers`.
   */
  async downloadCohereNano(): Promise<SpeechModelDownloadState> {
    if (this.activeControllers.has('local-cohere-nano')) {
      return (
        this.downloadStates.get('local-cohere-nano') ?? {
          modelId: 'local-cohere-nano',
          phase: 'downloading',
          bytesDownloaded: 0,
          totalBytes: 375_000_000,
          percent: 0,
          currentFile: COHERE_NANO_REPO_ID,
          message: 'Download already in progress…',
          updatedAt: Date.now(),
        }
      );
    }

    const controller = new AbortController();
    this.activeControllers.set('local-cohere-nano', controller);
    const cacheDir = this.getCohereNanoDir();
    fs.mkdirSync(cacheDir, { recursive: true });

    const fileProgress = new Map<string, { loaded: number; total: number }>();
    let lastEmitAt = 0;

    const emitSnapshot = (
      phase: SpeechModelDownloadState['phase'],
      currentFile: string,
      message: string,
      error?: string,
    ): SpeechModelDownloadState => {
      let loadedSum = 0;
      let totalSum = 0;
      for (const entry of fileProgress.values()) {
        loadedSum += entry.loaded;
        totalSum += entry.total;
      }
      const effectiveTotal = Math.max(totalSum, 375_000_000);
      const percent =
        phase === 'ready'
          ? 100
          : totalSum > 0
            ? Math.min(99, Math.round((loadedSum / totalSum) * 100))
            : 0;
      const state: SpeechModelDownloadState = {
        modelId: 'local-cohere-nano',
        phase,
        bytesDownloaded: loadedSum,
        totalBytes: totalSum > 0 ? totalSum : effectiveTotal,
        percent,
        currentFile,
        message,
        ...(error ? { error } : {}),
        updatedAt: Date.now(),
      };
      if (this.activeControllers.get('local-cohere-nano') === controller) {
        this.emitProgress(state);
      }
      return state;
    };

    try {
      if (this.isDownloadBlockedByAirGap()) {
        return emitSnapshot('error', '', AIR_GAP_DOWNLOAD_ERROR, AIR_GAP_DOWNLOAD_ERROR);
      }

      emitSnapshot(
        'downloading',
        COHERE_NANO_REPO_ID,
        'Downloading Cohere Transcribe 2.0 Nano (450M ONNX · q4f16)…',
      );

      const transformers = await import('@huggingface/transformers');
      let selectedDtype: 'q4f16' | 'q4' = 'q4f16';

      const loadWithDtype = async (dtype: 'q4f16' | 'q4') => {
        const pipe = await transformers.pipeline(
          'automatic-speech-recognition',
          COHERE_NANO_REPO_ID,
          {
            dtype,
            cache_dir: cacheDir,
            progress_callback: (info: Record<string, unknown>) => {
              if (controller.signal.aborted) {
                throw new Error('Download cancelled by user.');
              }
              const file = typeof info.file === 'string' ? info.file : COHERE_NANO_REPO_ID;
              const status = typeof info.status === 'string' ? info.status : '';
              const loaded = typeof info.loaded === 'number' && Number.isFinite(info.loaded) ? info.loaded : 0;
              const total = typeof info.total === 'number' && Number.isFinite(info.total) ? info.total : 0;
              if (total > 0) {
                fileProgress.set(file, { loaded, total });
              } else if (status === 'done') {
                const prev = fileProgress.get(file);
                if (prev) fileProgress.set(file, { loaded: prev.total, total: prev.total });
              }
              const now = Date.now();
              if (now - lastEmitAt >= 200 || status === 'done' || status === 'ready') {
                lastEmitAt = now;
                emitSnapshot(
                  status === 'ready' ? 'verifying' : 'downloading',
                  file,
                  status === 'ready'
                    ? 'Verifying Cohere Transcribe 2.0 Nano runtime…'
                    : `Downloading ${file}…`,
                );
              }
            },
          },
        );
        await pipe.dispose();
      };

      try {
        await loadWithDtype('q4f16');
      } catch (err) {
        if (controller.signal.aborted || isAirGapError(err)) throw err;
        selectedDtype = 'q4';
        fileProgress.clear();
        emitSnapshot(
          'downloading',
          COHERE_NANO_REPO_ID,
          'Retrying Cohere Transcribe 2.0 Nano with standard q4 quantization…',
        );
        await loadWithDtype('q4');
      }

      if (controller.signal.aborted) {
        throw new Error('Download cancelled by user.');
      }

      const totalBytes = directorySizeSync(cacheDir);
      const manifest: CohereInstalledManifest = {
        repoId: COHERE_NANO_REPO_ID,
        dtype: selectedDtype,
        installedAt: new Date().toISOString(),
        totalBytes,
      };
      const manifestPath = this.getCohereManifestPath();
      const tmpPath = `${manifestPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(manifest, null, 2), 'utf8');
      fs.renameSync(tmpPath, manifestPath);

      const currentSettings = this.loadSettings();
      if (!currentSettings.defaultProviderId) {
        this.saveSettings({ defaultProviderId: 'local-cohere-nano' });
      }

      return emitSnapshot(
        'ready',
        COHERE_NANO_REPO_ID,
        'Cohere Transcribe 2.0 Nano is installed and ready.',
      );
    } catch (err) {
      if (controller.signal.aborted) {
        return emitSnapshot('cancelled', '', 'Download cancelled.');
      }
      const message = formatSpeechDownloadError(
        err,
        'Failed to download Cohere Transcribe 2.0 Nano.',
      );
      return emitSnapshot('error', '', message, message);
    } finally {
      if (this.activeControllers.get('local-cohere-nano') === controller) {
        this.activeControllers.delete('local-cohere-nano');
      }
    }
  }
}

export const defaultLocalSpeechModelManager = new LocalSpeechModelManager();
