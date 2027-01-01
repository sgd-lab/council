/**
 * Global Speech-to-Text Zustand store synchronizing:
 * - Installed local models (Telegram TinyASR 34 MB, Cohere Transcribe 2.0 Nano 450M)
 * - Configured cloud BYOK providers (OpenAI Whisper/gpt-transcribe, ElevenLabs, xAI, OpenRouter ZDR)
 * - Active download progress streamed via SSE (`/api/speech/models/events`)
 * - Global First-Click Setup Modal state so every microphone across Council stays in sync immediately
 */

import { create } from 'zustand';
import {
  DEFAULT_SPEECH_PROVIDERS,
  DEFAULT_SPEECH_SETTINGS,
  cancelSpeechModelDownload,
  deleteSpeechModel,
  fetchSpeechStatus,
  isSpeechProviderId,
  startSpeechModelDownload,
  subscribeSpeechModelEvents,
  updateSpeechSettings,
  type LocalSpeechProviderId,
  type SpeechModelDownloadState,
  type SpeechProviderId,
  type SpeechProviderInfo,
  type SpeechSettingsConfig,
  type SpeechStatusResponse,
} from './speechWsClient';

export const SPEECH_PROVIDER_STORAGE_KEY = 'council:speech-provider:v1';

function loadSavedProviderId(): SpeechProviderId | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(SPEECH_PROVIDER_STORAGE_KEY);
    if (isSpeechProviderId(raw)) return raw;
  } catch {
    // ignore storage errors
  }
  return null;
}

function persistProviderId(id: SpeechProviderId): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SPEECH_PROVIDER_STORAGE_KEY, id);
  } catch {
    // ignore storage errors
  }
}

export interface SpeechStoreState {
  status: SpeechStatusResponse | null;
  providers: ReadonlyArray<SpeechProviderInfo>;
  defaultProviderId: SpeechProviderId | null;
  selectedProvider: SpeechProviderId;
  anyConfigured: boolean;
  settings: SpeechSettingsConfig;
  downloads: Partial<Record<LocalSpeechProviderId, SpeechModelDownloadState>>;
  loaded: boolean;
  loading: boolean;
  error: string | null;
  setupModalOpen: boolean;
  setupReadyCallback: (() => void) | null;

  refresh: () => Promise<SpeechStatusResponse | null>;
  ensureLoaded: () => Promise<SpeechStatusResponse | null>;
  setSelectedProvider: (id: SpeechProviderId) => void;
  updateSettings: (patch: Partial<SpeechSettingsConfig>) => Promise<SpeechStatusResponse>;
  startDownload: (modelId: LocalSpeechProviderId, packId?: string) => Promise<void>;
  cancelDownload: (modelId: LocalSpeechProviderId) => Promise<void>;
  deleteModel: (modelId: LocalSpeechProviderId, packId?: string) => Promise<void>;
  openSetupModal: (onReady?: () => void) => void;
  closeSetupModal: () => void;
  completeSetupAndStart: () => void;
  applyStatusSnapshot: (status: SpeechStatusResponse, downloads?: Record<string, SpeechModelDownloadState>) => void;
  applyDownloadProgress: (state: SpeechModelDownloadState) => void;
}

let inflightRefresh: Promise<SpeechStatusResponse | null> | null = null;
let sseRefCount = 0;
let sseCleanup: (() => void) | null = null;

function resolveEffectiveSelectedProvider(
  providers: ReadonlyArray<SpeechProviderInfo>,
  currentSelected: SpeechProviderId,
  serverDefault: SpeechProviderId | null,
): SpeechProviderId {
  const currentInfo = providers.find((p) => p.id === currentSelected);
  if (currentInfo?.configured) return currentSelected;
  if (serverDefault && providers.some((p) => p.id === serverDefault && p.configured)) {
    return serverDefault;
  }
  const firstConfigured = providers.find((p) => p.configured);
  if (firstConfigured) return firstConfigured.id;
  return serverDefault ?? currentSelected ?? 'local-tinyasr';
}

function isTerminalDownloadPhase(phase: SpeechModelDownloadState['phase']): boolean {
  return phase === 'ready' || phase === 'error' || phase === 'cancelled';
}

function shouldAcceptDownloadState(
  prev: SpeechModelDownloadState | undefined | null,
  next: SpeechModelDownloadState,
): boolean {
  if (!prev) return true;
  if (next.updatedAt < prev.updatedAt) return false;
  if (
    next.updatedAt === prev.updatedAt &&
    isTerminalDownloadPhase(prev.phase) &&
    !isTerminalDownloadPhase(next.phase)
  ) {
    return false;
  }
  return true;
}

function extractDownloadsFromStatus(
  status: SpeechStatusResponse,
  prev: Partial<Record<LocalSpeechProviderId, SpeechModelDownloadState>>,
): Partial<Record<LocalSpeechProviderId, SpeechModelDownloadState>> {
  const next: Partial<Record<LocalSpeechProviderId, SpeechModelDownloadState>> = { ...prev };
  for (const provider of status.providers) {
    if (provider.kind === 'local') {
      const id = provider.id as LocalSpeechProviderId;
      if (provider.downloadState) {
        if (shouldAcceptDownloadState(next[id], provider.downloadState)) {
          next[id] = provider.downloadState;
        }
      } else if (
        prev[id] &&
        (!isTerminalDownloadPhase(prev[id].phase) ||
          (!provider.configured && prev[id].phase === 'ready'))
      ) {
        // Server no longer reports an active download (e.g., deleted or restarted)
        delete next[id];
      }
    }
  }
  return next;
}

export const useSpeechStore = create<SpeechStoreState>((set, get) => ({
  status: null,
  providers: DEFAULT_SPEECH_PROVIDERS,
  defaultProviderId: null,
  selectedProvider: loadSavedProviderId() ?? 'local-tinyasr',
  anyConfigured: false,
  settings: DEFAULT_SPEECH_SETTINGS,
  downloads: {},
  loaded: false,
  loading: false,
  error: null,
  setupModalOpen: false,
  setupReadyCallback: null,

  applyStatusSnapshot: (status, downloadsMap) => {
    const prevSelected = get().selectedProvider;
    set((prev) => {
      const mergedDownloads = extractDownloadsFromStatus(status, prev.downloads);
      if (downloadsMap) {
        const items: SpeechModelDownloadState[] = Array.isArray(downloadsMap)
          ? downloadsMap
          : Object.values(downloadsMap);
        for (const v of items) {
          if (v && (v.modelId === 'local-tinyasr' || v.modelId === 'local-cohere-nano')) {
            if (shouldAcceptDownloadState(mergedDownloads[v.modelId], v)) {
              mergedDownloads[v.modelId] = v;
            }
          }
        }
      }
      const nextSelected = resolveEffectiveSelectedProvider(
        status.providers,
        prev.selectedProvider,
        status.defaultProviderId,
      );
      return {
        status,
        providers: status.providers,
        defaultProviderId: status.defaultProviderId,
        selectedProvider: nextSelected,
        anyConfigured: status.anyConfigured,
        settings: status.settings,
        downloads: mergedDownloads,
        loaded: true,
        loading: false,
        error: null,
      };
    });
    if (status.anyConfigured && get().selectedProvider !== prevSelected) {
      persistProviderId(get().selectedProvider);
    }
  },

  applyDownloadProgress: (downloadState) => {
    set((prev) => {
      const existing = prev.downloads[downloadState.modelId];
      if (!shouldAcceptDownloadState(existing, downloadState)) {
        return prev;
      }
      return {
        downloads: {
          ...prev.downloads,
          [downloadState.modelId]: downloadState,
        },
        providers: prev.providers.map((p) =>
          p.id === downloadState.modelId ? { ...p, downloadState } : p,
        ),
      };
    });
  },

  refresh: async () => {
    if (inflightRefresh) return inflightRefresh;
    set({ loading: true });
    inflightRefresh = fetchSpeechStatus()
      .then((status) => {
        get().applyStatusSnapshot(status);
        return status;
      })
      .catch((err) => {
        set({
          loading: false,
          loaded: true,
          error: err instanceof Error ? err.message : 'Failed to load speech configuration.',
        });
        return null;
      })
      .finally(() => {
        inflightRefresh = null;
      });
    return inflightRefresh;
  },

  ensureLoaded: async () => {
    const state = get();
    if (state.loaded && state.status) return state.status;
    return state.refresh();
  },

  setSelectedProvider: (id) => {
    persistProviderId(id);
    set({ selectedProvider: id });
    const info = get().providers.find((p) => p.id === id);
    if (info?.configured) {
      void updateSpeechSettings({ defaultProviderId: id })
        .then((res) => {
          get().applyStatusSnapshot(res.status);
        })
        .catch(() => {
          // non-fatal preference sync
        });
    }
  },

  updateSettings: async (patch) => {
    const res = await updateSpeechSettings(patch);
    get().applyStatusSnapshot(res.status);
    return res.status;
  },

  startDownload: async (modelId, packId) => {
    const res = await startSpeechModelDownload(modelId, packId);
    get().applyDownloadProgress(res.downloadState);
  },

  cancelDownload: async (modelId) => {
    const res = await cancelSpeechModelDownload(modelId);
    get().applyStatusSnapshot(res.status);
  },

  deleteModel: async (modelId, packId) => {
    const res = await deleteSpeechModel(modelId, packId);
    set((prev) => {
      if (!prev.downloads[modelId]) return prev;
      const nextDownloads = { ...prev.downloads };
      delete nextDownloads[modelId];
      return { downloads: nextDownloads };
    });
    get().applyStatusSnapshot(res.status);
  },

  openSetupModal: (onReady) => {
    set({
      setupModalOpen: true,
      setupReadyCallback: onReady ?? null,
    });
    void get().refresh();
  },

  closeSetupModal: () => {
    set({
      setupModalOpen: false,
      setupReadyCallback: null,
    });
  },

  completeSetupAndStart: () => {
    const cb = get().setupReadyCallback;
    set({
      setupModalOpen: false,
      setupReadyCallback: null,
    });
    cb?.();
  },
}));

/**
 * Ref-counted SSE subscription for live model download progress.
 * Mount in `SpeechSettingsPanel` and `SpeechSetupModal` so progress updates stream in real time
 * and automatically disconnect when neither view is open.
 */
export function acquireSpeechModelEvents(): () => void {
  sseRefCount += 1;
  if (!sseCleanup) {
    sseCleanup = subscribeSpeechModelEvents({
      onSnapshot: (payload) => {
        useSpeechStore.getState().applyStatusSnapshot(payload.status, payload.downloads);
      },
      onProgress: (downloadState) => {
        useSpeechStore.getState().applyDownloadProgress(downloadState);
      },
    });
  }
  return () => {
    sseRefCount = Math.max(0, sseRefCount - 1);
    if (sseRefCount === 0 && sseCleanup) {
      sseCleanup();
      sseCleanup = null;
    }
  };
}
