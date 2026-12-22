/**
 * React bridge binding `VoiceInputController`, `createBrowserPcmCapture`, `openSpeechWsStream`,
 * and an off-React level history pub/sub (`Float32Array`) so waveform/canvas meters animate
 * at 20 Hz with ZERO React re-renders.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { createBrowserPcmCapture, type BrowserPcmCaptureController } from './browserPcmCapture';
import {
  DEFAULT_SPEECH_PROVIDERS,
  fetchSpeechProviders,
  openSpeechWsStream,
  type SpeechProviderId,
  type SpeechProviderInfo,
} from './speechWsClient';
import {
  IDLE_VOICE_STATE,
  VoiceInputController,
  type VoiceDraftSnapshot,
  type VoiceInputState,
} from './voiceInputController';

export const SPEECH_PROVIDER_STORAGE_KEY = 'council:speech-provider:v1';
const LEVEL_HISTORY_SIZE = 128;

export interface VoiceLevelBus {
  readonly history: Float32Array;
  readonly getLatest: () => number;
  readonly push: (level: number) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

export function createVoiceLevelBus(): VoiceLevelBus {
  const history = new Float32Array(LEVEL_HISTORY_SIZE);
  const listeners = new Set<() => void>();
  let latest = 0;
  return {
    history,
    getLatest: () => latest,
    push: (level: number) => {
      latest = level;
      history.copyWithin(0, 1);
      history[history.length - 1] = level;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

let activeBackgroundController: VoiceInputController | null = null;

export function backgroundVoiceInput(): VoiceInputController | null {
  return activeBackgroundController;
}

function loadSavedProviderId(): SpeechProviderId {
  if (typeof window === 'undefined') return 'openai';
  try {
    const raw = window.localStorage.getItem(SPEECH_PROVIDER_STORAGE_KEY);
    if (raw === 'openai' || raw === 'xai' || raw === 'openrouter' || raw === 'elevenlabs') {
      return raw;
    }
  } catch {
    // ignore
  }
  return 'openai';
}

export interface UseVoiceInputSessionOptions {
  readonly ownerKey: string;
  readonly getText: () => string;
  readonly setDraftText: (nextText: string) => void;
  readonly onDraftCommitted?: () => void;
}

export interface VoiceInputSessionHandle {
  readonly state: VoiceInputState;
  readonly providers: ReadonlyArray<SpeechProviderInfo>;
  readonly selectedProvider: SpeechProviderId;
  readonly setSelectedProvider: (id: SpeechProviderId) => void;
  readonly levelBus: VoiceLevelBus;
  readonly start: () => Promise<void>;
  readonly stop: () => Promise<void>;
  readonly cancel: () => void;
}

export function useVoiceInputSession(
  options: UseVoiceInputSessionOptions,
): VoiceInputSessionHandle {
  const [state, setState] = useState<VoiceInputState>(IDLE_VOICE_STATE);
  const [providers, setProviders] = useState<ReadonlyArray<SpeechProviderInfo>>(
    DEFAULT_SPEECH_PROVIDERS,
  );
  const [selectedProvider, setSelectedProviderState] = useState<SpeechProviderId>(
    loadSavedProviderId,
  );

  const optionsRef = useRef(options);
  optionsRef.current = options;
  const providerRef = useRef<SpeechProviderId>(selectedProvider);
  providerRef.current = selectedProvider;

  const levelBusRef = useRef<VoiceLevelBus | null>(null);
  if (!levelBusRef.current) {
    levelBusRef.current = createVoiceLevelBus();
  }

  const captureRef = useRef<BrowserPcmCaptureController | null>(null);
  const controllerRef = useRef<VoiceInputController | null>(null);

  if (!controllerRef.current) {
    const capture = createBrowserPcmCapture({
      onChunk: (pcm) => {
        controllerRef.current?.sendPcmChunk(pcm);
      },
      onLevel: (level) => {
        levelBusRef.current?.push(level);
      },
      onError: (code, message) => {
        controllerRef.current?.reportFailure(
          code === 'microphone-disconnected' ? 'microphone-disconnected' : 'microphone-failed',
          message,
          'retry',
        );
      },
    });
    captureRef.current = capture;

    controllerRef.current = new VoiceInputController({
      requestPermission: async (signal) => {
        await capture.requestPermissionAndPrepare(signal);
        return { granted: true, canAskAgain: true };
      },
      startCapture: () => capture.start(),
      stopCapture: () => capture.stop(),
      cancelCapture: () => capture.cancel(),
      openStream: (streamParams) => openSpeechWsStream(streamParams),
      getProvider: () => providerRef.current,
      readDraft: (): VoiceDraftSnapshot => {
        const text = optionsRef.current.getText();
        return {
          ownerKey: optionsRef.current.ownerKey,
          text,
          selection: { start: text.length, end: text.length },
        };
      },
      commitDraft: (nextText) => {
        optionsRef.current.setDraftText(nextText);
      },
      onDraftCommitted: () => {
        optionsRef.current.onDraftCommitted?.();
      },
      onStateChange: (nextState) => {
        if (nextState.phase !== 'idle' && nextState.phase !== 'error') {
          activeBackgroundController = controllerRef.current;
        } else if (activeBackgroundController === controllerRef.current) {
          activeBackgroundController = null;
        }
        setState(nextState);
      },
    });
  }

  useEffect(() => {
    let cancelled = false;
    void fetchSpeechProviders().then((res) => {
      if (cancelled) return;
      setProviders(res.providers);
      if (res.defaultProviderId && res.providers.some((p) => p.id === res.defaultProviderId)) {
        const currentSaved = res.providers.find((p) => p.id === providerRef.current);
        if (!currentSaved?.configured) {
          setSelectedProviderState(res.defaultProviderId);
          providerRef.current = res.defaultProviderId;
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    return () => {
      controllerRef.current?.cancel();
      if (activeBackgroundController === controllerRef.current) {
        activeBackgroundController = null;
      }
    };
  }, []);

  const setSelectedProvider = useCallback((id: SpeechProviderId) => {
    providerRef.current = id;
    setSelectedProviderState(id);
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(SPEECH_PROVIDER_STORAGE_KEY, id);
      } catch {
        // ignore
      }
    }
  }, []);

  const start = useCallback(() => controllerRef.current!.start(), []);
  const stop = useCallback(() => controllerRef.current!.stop(), []);
  const cancel = useCallback(() => controllerRef.current!.cancel(), []);

  return {
    state,
    providers,
    selectedProvider,
    setSelectedProvider,
    levelBus: levelBusRef.current,
    start,
    stop,
    cancel,
  };
}
