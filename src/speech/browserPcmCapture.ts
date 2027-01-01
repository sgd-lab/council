/**
 * Browser PCM capture via AudioContext + AudioWorkletNode (`pcmWorklet.ts?worker&url`).
 * Enforces strict permission-first `getUserMedia` acquisition and `pcm_s16le` encoding.
 */

import { float32ToInt16Pcm } from './pcmResampler';

const MUTE_GRACE_MS = 1_000;

export interface BrowserPcmCaptureCallbacks {
  readonly onChunk: (pcm: Int16Array) => void;
  readonly onLevel: (level: number) => void;
  readonly onError: (code: string, message: string) => void;
}

export interface BrowserPcmCaptureController {
  requestPermissionAndPrepare: (signal: AbortSignal, microphoneId?: string) => Promise<void>;
  start: () => void;
  stop: () => Promise<void>;
  cancel: () => void;
}

export function createBrowserPcmCapture(
  callbacks: BrowserPcmCaptureCallbacks,
): BrowserPcmCaptureController {
  let stream: MediaStream | undefined;
  let sourceNode: MediaStreamAudioSourceNode | undefined;
  let trackCleanups: Array<() => void> = [];
  let audioContext: AudioContext | undefined;
  let worklet: AudioWorkletNode | undefined;
  let activeSignal: AbortSignal | undefined;
  let muteTimeout: ReturnType<typeof setTimeout> | undefined;
  let stoppedWaiter: { resolve: () => void; reject: (err: Error) => void } | undefined;

  const cleanup = () => {
    if (muteTimeout !== undefined) {
      clearTimeout(muteTimeout);
      muteTimeout = undefined;
    }
    try {
      worklet?.disconnect();
      worklet?.port.close();
    } catch {
      // ignore
    }
    worklet = undefined;
    for (const detach of trackCleanups) {
      try {
        detach();
      } catch {
      }
    }
    trackCleanups = [];
    if (sourceNode) {
      try {
        sourceNode.disconnect();
      } catch {
      }
      sourceNode = undefined;
    }
    stream?.getTracks().forEach((track) => track.stop());
    stream = undefined;
    if (audioContext) {
      const ctx = audioContext;
      audioContext = undefined;
      void ctx.close().catch(() => {});
    }
    stoppedWaiter?.resolve();
    stoppedWaiter = undefined;
    callbacks.onLevel(0);
  };

  return {
    requestPermissionAndPrepare: async (signal, microphoneId) => {
      activeSignal = signal;
      signal.throwIfAborted();
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        const err = new Error('Microphone capture is not supported in this browser.');
        err.name = 'NotSupportedError';
        throw err;
      }

      const audioConstraints: MediaTrackConstraints = {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        ...(microphoneId ? { deviceId: { exact: microphoneId } } : {}),
      };

      const captured = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
      if (signal.aborted) {
        captured.getTracks().forEach((t) => t.stop());
        signal.throwIfAborted();
      }
      stream = captured;

      try {
        const onTrackSilenced = () => {
          if (muteTimeout !== undefined) {
            clearTimeout(muteTimeout);
            muteTimeout = undefined;
          }
          if (signal.aborted) return;
          callbacks.onError('microphone-disconnected', 'The microphone disconnected.');
        };
        const onTrackMuted = () => {
          if (signal.aborted) return;
          muteTimeout ??= setTimeout(onTrackSilenced, MUTE_GRACE_MS);
        };
        const onTrackUnmuted = () => {
          if (muteTimeout !== undefined) {
            clearTimeout(muteTimeout);
            muteTimeout = undefined;
          }
        };
        for (const track of captured.getTracks()) {
          track.addEventListener('ended', onTrackSilenced, { once: true });
          track.addEventListener('mute', onTrackMuted);
          track.addEventListener('unmute', onTrackUnmuted);
          trackCleanups.push(() => {
            track.removeEventListener('ended', onTrackSilenced);
            track.removeEventListener('mute', onTrackMuted);
            track.removeEventListener('unmute', onTrackUnmuted);
          });
          if (track.readyState === 'ended') onTrackSilenced();
          else if (track.muted) onTrackMuted();
        }

        const AudioCtx =
          globalThis.AudioContext ??
          (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) {
          const err = new Error('AudioContext is not supported in this browser.');
          err.name = 'NotSupportedError';
          throw err;
        }
        const context = new AudioCtx();
        audioContext = context;
        const { default: workletUrl } = await import('./pcmWorklet.ts?worker&url');
        await context.audioWorklet.addModule(workletUrl);
        signal.throwIfAborted();

        const node = new AudioWorkletNode(context, 'council-pcm-capture', { channelCount: 1 });
        worklet = node;
        node.port.onmessage = ({ data }: MessageEvent<Float32Array | number | 'stopped'>) => {
          if (signal.aborted) return;
          if (data === 'stopped') {
            stoppedWaiter?.resolve();
            return;
          }
          if (typeof data === 'number') {
            callbacks.onLevel(data);
            return;
          }
          callbacks.onChunk(float32ToInt16Pcm(data));
        };
        node.onprocessorerror = () => {
          const err = new Error('Microphone processing failed.');
          stoppedWaiter?.reject(err);
          callbacks.onError('microphone-failed', err.message);
        };

        const source = context.createMediaStreamSource(captured);
        sourceNode = source;
        source.connect(node);
        node.connect(context.destination);
        await context.resume();
        signal.throwIfAborted();
      } catch (err) {
        cleanup();
        throw err;
      }
    },

    start: () => {
      worklet?.port.postMessage('start');
    },

    stop: async () => {
      if (!worklet) {
        cleanup();
        return;
      }
      if (activeSignal?.aborted) {
        cleanup();
        return;
      }
      if (stoppedWaiter) {
        return;
      }
      const waitStopped = new Promise<void>((resolve, reject) => {
        stoppedWaiter = { resolve, reject };
      });
      const timer = setTimeout(() => {
        stoppedWaiter?.reject(new Error('Microphone capture did not stop cleanly.'));
      }, 5_000);
      worklet.port.postMessage('stop');
      try {
        await waitStopped;
      } finally {
        clearTimeout(timer);
        cleanup();
      }
    },

    cancel: cleanup,
  };
}
