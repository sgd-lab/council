/**
 * React bridge binding `VoiceInputController`, `createBrowserPcmCapture`, `openSpeechWsStream`,
 * global `useSpeechStore` (local TinyASR / Cohere Nano + Cloud BYOK), audio file upload
 * transcription, and an off-React level history pub/sub (`Float32Array`) so waveform/canvas
 * meters animate at 20 Hz with ZERO React re-renders.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { createBrowserPcmCapture, type BrowserPcmCaptureController } from './browserPcmCapture';
import {
  SPEECH_PROVIDER_STORAGE_KEY,
  useSpeechStore,
} from './speechStore';
import {
  SpeechClientError,
  openSpeechWsStream,
  transcribeAudioFallback,
  transcribeAudioFile,
  type SpeechFileTranscriptionResult,
  type SpeechProviderId,
  type SpeechProviderInfo,
} from './speechWsClient';
import {
  IDLE_VOICE_STATE,
  VoiceInputController,
  resolveTranscriptCommit,
  type VoiceDraftSnapshot,
  type VoiceInputState,
} from './voiceInputController';

export { SPEECH_PROVIDER_STORAGE_KEY };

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

export interface UseVoiceInputSessionOptions {
  readonly ownerKey: string;
  readonly getText: () => string;
  readonly setDraftText: (nextText: string) => void;
  readonly onDraftCommitted?: () => void;
  /** When true, bypasses the first-click setup modal (e.g. inside Settings test bench). */
  readonly skipFirstClickSetupModal?: boolean;
}

export interface VoiceInputSessionHandle {
  readonly state: VoiceInputState;
  readonly providers: ReadonlyArray<SpeechProviderInfo>;
  readonly selectedProvider: SpeechProviderId;
  readonly anyConfigured: boolean;
  readonly uploadingFile: boolean;
  readonly setSelectedProvider: (id: SpeechProviderId) => void;
  readonly openSetupModal: () => void;
  readonly levelBus: VoiceLevelBus;
  readonly start: () => Promise<void>;
  readonly stop: () => Promise<void>;
  readonly cancel: () => void;
  readonly acceptCloudFallback: (mode: 'always' | 'once') => Promise<void>;
  readonly transcribeFile: (file: File) => Promise<SpeechFileTranscriptionResult | null>;
}

export function useVoiceInputSession(
  options: UseVoiceInputSessionOptions,
): VoiceInputSessionHandle {
  const [state, setState] = useState<VoiceInputState>(IDLE_VOICE_STATE);
  const [uploadingFile, setUploadingFile] = useState(false);

  const providers = useSpeechStore((s) => s.providers);
  const selectedProvider = useSpeechStore((s) => s.selectedProvider);
  const anyConfigured = useSpeechStore((s) => s.anyConfigured);
  const setGlobalProvider = useSpeechStore((s) => s.setSelectedProvider);
  const openGlobalSetupModal = useSpeechStore((s) => s.openSetupModal);
  const ensureLoaded = useSpeechStore((s) => s.ensureLoaded);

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
  const pendingUploadFileRef = useRef<File | null>(null);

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
      openStream: (streamParams) => {
        const speechState = useSpeechStore.getState();
        return openSpeechWsStream({
          ...streamParams,
          language: speechState.settings.defaultLanguage,
          packId:
            streamParams.provider === 'local-tinyasr'
              ? speechState.settings.tinyAsrPackId
              : undefined,
          removeFillers: speechState.settings.removeFillers,
          postProcess: speechState.settings.postProcess,
        });
      },
      getProvider: () => {
        const store = useSpeechStore.getState();
        const chosen = store.providers.find((p) => p.id === providerRef.current);
        if (chosen?.configured) return chosen.id;
        return store.defaultProviderId ?? providerRef.current;
      },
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
    void ensureLoaded();
  }, [ensureLoaded]);

  useEffect(() => {
    return () => {
      controllerRef.current?.cancel();
      if (activeBackgroundController === controllerRef.current) {
        activeBackgroundController = null;
      }
    };
  }, []);

  const setSelectedProvider = useCallback(
    (id: SpeechProviderId) => {
      providerRef.current = id;
      setGlobalProvider(id);
    },
    [setGlobalProvider],
  );

  const start = useCallback(async () => {
    const store = useSpeechStore.getState();
    let configured = store.anyConfigured;
    if (!store.loaded) {
      const fresh = await store.refresh();
      configured = Boolean(fresh?.anyConfigured);
    }

    if (!configured && !optionsRef.current.skipFirstClickSetupModal) {
      openGlobalSetupModal(() => {
        void controllerRef.current?.start();
      });
      return;
    }

    await controllerRef.current!.start();
  }, [openGlobalSetupModal]);

  const stop = useCallback(() => controllerRef.current!.stop(), []);
  const cancel = useCallback(() => {
    pendingUploadFileRef.current = null;
    controllerRef.current!.cancel();
  }, []);

  const openSetupModal = useCallback(() => {
    openGlobalSetupModal(() => {
      void controllerRef.current?.start();
    });
  }, [openGlobalSetupModal]);

  const transcribeFile = useCallback(async (file: File): Promise<SpeechFileTranscriptionResult | null> => {
    const store = useSpeechStore.getState();
    let configured = store.anyConfigured;
    if (!store.loaded) {
      const fresh = await store.refresh();
      configured = Boolean(fresh?.anyConfigured);
    }
    if (!configured && !optionsRef.current.skipFirstClickSetupModal) {
      openGlobalSetupModal();
      return null;
    }

    pendingUploadFileRef.current = null;
    setUploadingFile(true);
    const snapshotText = optionsRef.current.getText();
    const snapshot: VoiceDraftSnapshot = {
      ownerKey: optionsRef.current.ownerKey,
      text: snapshotText,
      selection: { start: snapshotText.length, end: snapshotText.length },
    };

    try {
      const currentStore = useSpeechStore.getState();
      const chosen = currentStore.providers.find((p) => p.id === providerRef.current);
      const activeProvider = chosen?.configured
        ? chosen.id
        : currentStore.defaultProviderId ?? undefined;

      const result = await transcribeAudioFile(file, {
        provider: activeProvider,
        language: currentStore.settings.defaultLanguage,
        packId:
          activeProvider === 'local-tinyasr'
            ? currentStore.settings.tinyAsrPackId
            : undefined,
        removeFillers: currentStore.settings.removeFillers,
      });

      const currentText = optionsRef.current.getText();
      const committed = resolveTranscriptCommit(
        snapshot,
        {
          ownerKey: optionsRef.current.ownerKey,
          text: currentText,
          selection: { start: currentText.length, end: currentText.length },
        },
        result.text,
      );
      if (committed.kind === 'commit' && committed.text !== currentText) {
        optionsRef.current.setDraftText(committed.text);
        optionsRef.current.onDraftCommitted?.();
      }
      return result;
    } catch (err) {
      const suggestion =
        err instanceof SpeechClientError ? err.fallbackSuggestion ?? null : null;
      if (suggestion) {
        pendingUploadFileRef.current = file;
      }
      controllerRef.current?.reportFailure(
        'transcription-failed',
        err instanceof Error ? err.message : 'Audio file transcription failed.',
        'retry',
        suggestion,
      );
      return null;
    } finally {
      setUploadingFile(false);
    }
  }, [openGlobalSetupModal]);

  const acceptCloudFallback = useCallback(
    async (mode: 'always' | 'once') => {
      const controller = controllerRef.current;
      const suggestion = controller?.getState().fallbackSuggestion;
      if (!controller || !suggestion) return;

      const targetProvider = suggestion.suggestedProvider;
      const store = useSpeechStore.getState();
      if (mode === 'always') {
        providerRef.current = targetProvider;
        setGlobalProvider(targetProvider);
        try {
          await store.updateSettings({
            cloudFallbackMode: 'allow',
            defaultProviderId: targetProvider,
          });
        } catch {
          // continue retrying even if settings sync lags
        }
      }

      const pendingFile = pendingUploadFileRef.current;
      if (pendingFile) {
        pendingUploadFileRef.current = null;
        controller.setTranscribingForFallback(targetProvider);
        setUploadingFile(true);
        try {
          const freshStore = useSpeechStore.getState();
          const res = await transcribeAudioFile(pendingFile, {
            provider: targetProvider,
            language: freshStore.settings.defaultLanguage,
            packId:
              targetProvider === 'local-tinyasr'
                ? freshStore.settings.tinyAsrPackId
                : undefined,
            removeFillers: freshStore.settings.removeFillers,
            allowCloudFallback: true,
          });
          controller.commitExternalTranscript(res.text);
        } catch (err) {
          controller.reportFailure(
            'transcription-failed',
            err instanceof Error ? err.message : 'Fallback transcription failed.',
            'retry',
          );
        } finally {
          setUploadingFile(false);
        }
        return;
      }

      const bufferedChunks = controller.getLastRecordedChunks();
      if (bufferedChunks.length > 0) {
        controller.setTranscribingForFallback(targetProvider);
        try {
          const freshStore = useSpeechStore.getState();
          const res = await transcribeAudioFallback({
            pcmChunks: bufferedChunks,
            provider: targetProvider,
            language: freshStore.settings.defaultLanguage,
            packId:
              targetProvider === 'local-tinyasr'
                ? freshStore.settings.tinyAsrPackId
                : undefined,
            removeFillers: freshStore.settings.removeFillers,
            postProcess: freshStore.settings.postProcess,
            allowCloudFallback: true,
          });
          controller.commitExternalTranscript(res.text);
        } catch (err) {
          controller.reportFailure(
            'transcription-failed',
            err instanceof Error ? err.message : 'Fallback transcription failed.',
            'retry',
          );
        }
        return;
      }

      // If failure happened at WS start before any audio chunks were captured, switch and start fresh.
      const previousProvider = providerRef.current;
      providerRef.current = targetProvider;
      try {
        await controller.start();
      } finally {
        if (mode === 'once') {
          providerRef.current = previousProvider;
        }
      }
    },
    [setGlobalProvider],
  );

  return {
    state,
    providers,
    selectedProvider,
    anyConfigured,
    uploadingFile,
    setSelectedProvider,
    openSetupModal,
    levelBus: levelBusRef.current,
    start,
    stop,
    cancel,
    acceptCloudFallback,
    transcribeFile,
  };
}
