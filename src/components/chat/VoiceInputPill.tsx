/**
 * Council Voice Input Pill & reusable draft-only dictation controls.
 *
 * - Direct DOM ref waveform (`VoiceWaveform`) + `<canvas>` line (`VoiceLevelLine`):
 *   zero 20 Hz React state re-renders.
 * - Strict draft-only contract: no submit/send callback is ever accepted or invoked.
 * - Supports all 4 BYOK speech providers: openai, xai, openrouter (ZDR), elevenlabs.
 */

import { useEffect, useState, useRef } from 'react';
import {
  Loader2,
  RotateCcw,
  Settings2,
  Square,
  X,
} from 'lucide-react';
import { StudioMicIcon } from '../icons';
import { usePrefersReducedMotion } from '../../theme/panelAnimations';
import { isMacPlatform } from '../../lib/keybindingMatching';
import type { SpeechProviderId, SpeechProviderInfo } from '../../speech/speechWsClient';
import type { VoiceInputState } from '../../speech/voiceInputController';
import { useVoiceInputSession, type VoiceLevelBus } from '../../speech/voiceInputSession';
import { VoiceLevelLine } from './VoiceLevelLine';
import { OptionSelect } from '../ui';

const WAVEFORM_BAR_COUNT = 24;

export interface VoiceWaveformProps {
  readonly levelBus: VoiceLevelBus;
  readonly active: boolean;
  readonly compact?: boolean;
}

/**
 * 24-bar audio waveform mutated strictly via DOM refs inside `levelBus.subscribe`.
 * Produces zero React re-renders during live capture.
 */
export function VoiceWaveform({ levelBus, active, compact = false }: VoiceWaveformProps) {
  const barRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const reducedMotion = usePrefersReducedMotion();

  useEffect(() => {
    const count = compact ? 12 : WAVEFORM_BAR_COUNT;

    const paint = () => {
      const history = levelBus.history;
      const offset = Math.max(0, history.length - count);
      const latest = levelBus.getLatest();
      for (let i = 0; i < count; i += 1) {
        const el = barRefs.current[i];
        if (!el) continue;
        const sample = !active
          ? 0.08
          : reducedMotion
            ? Math.max(0.14, latest)
            : Math.max(0.1, Math.min(1, history[offset + i] ?? 0));
        el.style.transform = `scaleY(${sample.toFixed(3)})`;
        el.style.opacity = active ? (0.45 + sample * 0.55).toFixed(2) : '0.35';
      }
    };

    paint();
    return levelBus.subscribe(paint);
  }, [active, compact, levelBus, reducedMotion]);

  const count = compact ? 12 : WAVEFORM_BAR_COUNT;

  return (
    <span
      data-slot="voice-waveform"
      aria-hidden="true"
      className={`inline-flex items-center gap-[2px] ${compact ? 'h-3.5' : 'h-5'} shrink-0`}
    >
      {Array.from({ length: count }, (_, idx) => (
        <span
          key={idx}
          ref={(el) => {
            barRefs.current[idx] = el;
          }}
          style={{ transform: 'scaleY(0.1)', opacity: 0.35 }}
          className={`w-[2px] ${compact ? 'h-3' : 'h-4'} rounded-full bg-accent origin-center transition-none`}
        />
      ))}
    </span>
  );
}

function phaseStatusLabel(state: VoiceInputState): string {
  switch (state.phase) {
    case 'preparing':
      return 'Preparing mic…';
    case 'recording':
      return 'Listening (draft only)…';
    case 'transcribing':
      return 'Transcribing…';
    case 'post-processing':
      return 'Refining text…';
    case 'error':
      return state.error || 'Voice dictation error.';
    default:
      return '';
  }
}

export interface VoiceInputPillProps {
  readonly state: VoiceInputState;
  readonly providers: ReadonlyArray<SpeechProviderInfo>;
  readonly selectedProvider: SpeechProviderId;
  readonly onSelectProvider: (id: SpeechProviderId) => void;
  readonly levelBus: VoiceLevelBus;
  readonly onStop: () => void;
  readonly onCancel: () => void;
  readonly onRetry: () => void;
  readonly onAcceptCloudFallback?: (mode: 'always' | 'once') => void;
  readonly onOpenSetup?: () => void;
  readonly compact?: boolean;
  readonly showLevelLine?: boolean;
  readonly className?: string;
}

export function VoiceInputPill({
  state,
  providers,
  selectedProvider,
  onSelectProvider,
  levelBus,
  onStop,
  onCancel,
  onRetry,
  onAcceptCloudFallback,
  onOpenSetup,
  compact = false,
  showLevelLine = true,
  className = '',
}: VoiceInputPillProps) {
  const isRecording = state.phase === 'recording';
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (!isRecording) {
      setElapsedSec(0);
      return;
    }
    const startedAt = Date.now();
    const id = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(id);
  }, [isRecording]);

  if (state.phase === 'idle') return null;

  const isError = state.phase === 'error';
  const isBusy =
    state.phase === 'preparing' ||
    state.phase === 'transcribing' ||
    state.phase === 'post-processing';

  const elapsedFormatted = `${String(Math.floor(elapsedSec / 60)).padStart(2, '0')}:${String(elapsedSec % 60).padStart(2, '0')}`;
  const statusText = phaseStatusLabel(state);
  const shortcutHint =
    typeof navigator !== 'undefined' && isMacPlatform(navigator.platform) ? '⌘⇧D' : 'Ctrl+Shift+D';

  return (
    <div
      role="status"
      aria-live="polite"
      data-slot="voice-input-pill"
      data-phase={state.phase}
      className={`rounded-xl border transition-colors ${
        isError
          ? 'bg-error-tint border-error-border text-signal-error'
          : 'bg-desk border-hairline-strong text-ink'
      } ${compact ? 'px-2 py-1.5 space-y-1 text-[11px]' : 'px-3 py-2 space-y-1.5 text-[12px]'} ${className}`}
    >
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <div className="inline-flex items-center gap-1.5 min-w-0 shrink-0">
          {isBusy ? (
            <Loader2 className="w-3.5 h-3.5 council-spinner-step text-accent shrink-0" aria-hidden="true" />
          ) : isRecording ? (
            <span
              className="w-2 h-2 rounded-full bg-signal-error animate-pulse shrink-0"
              aria-hidden="true"
            />
          ) : (
            <StudioMicIcon className="w-3.5 h-3.5 text-signal-error shrink-0" aria-hidden="true" />
          )}
          <span
            data-slot="voice-phase-label"
            className={`font-medium truncate ${compact ? 'max-w-[160px]' : 'max-w-[280px]'}`}
          >
            {statusText}
          </span>
          {isRecording && (
            <span
              data-slot="voice-elapsed-timer"
              className="font-mono tabular-nums text-[10.5px] text-ink-muted shrink-0"
            >
              {elapsedFormatted}
            </span>
          )}
        </div>

        {(isRecording || isBusy) && (
          <VoiceWaveform levelBus={levelBus} active={isRecording} compact={compact} />
        )}

        <div className="flex items-center gap-1.5 ml-auto shrink-0">
          <label className="sr-only" htmlFor={compact ? undefined : 'council-speech-provider-select'}>
            Speech transcription provider
          </label>
          <OptionSelect<SpeechProviderId>
            id={compact ? undefined : 'council-speech-provider-select'}
            testId="voice-provider-select"
            ariaLabel="Speech transcription provider"
            value={selectedProvider}
            disabled={isBusy || isRecording}
            onChange={onSelectProvider}
            size="xs"
            direction="up"
            align="right"
            minMenuWidth="w-60"
            searchable={false}
            options={providers.map((p) => ({
              value: p.id,
              label: p.label,
              badges: [
                ...(p.kind === 'local' ? [{ label: 'Local', tone: 'done' as const }] : []),
                ...(p.zdr ? [{ label: 'ZDR', tone: 'done' as const }] : []),
                ...(p.configured ? [{ label: 'Ready', tone: 'accent' as const }] : []),
              ],
            }))}
          />

          {onOpenSetup && (
            <button
              type="button"
              data-testid="voice-setup-btn"
              onClick={onOpenSetup}
              aria-label="Configure speech-to-text models and API keys"
              title="Voice & Speech setup"
              className="p-1 rounded-md text-ink-muted hover:text-ink hover:bg-recessed transition-colors"
            >
              <Settings2 className="w-3 h-3" aria-hidden="true" />
            </button>
          )}

          {!compact && isRecording && (
            <span className="hidden sm:inline font-mono text-[10px] text-ink-faint px-1">
              {shortcutHint} · Esc cancel
            </span>
          )}

          {isRecording && (
            <button
              type="button"
              data-testid="voice-stop-btn"
              onClick={onStop}
              aria-label="Stop recording and insert into draft"
              title="Stop & insert into draft (never auto-sends)"
              className={`inline-flex items-center gap-1 rounded-md bg-ink text-paper hover:opacity-90 font-medium ${
                compact ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-0.5 text-[11px]'
              }`}
            >
              <Square className="w-2.5 h-2.5 fill-current" aria-hidden="true" />
              <span>Insert</span>
            </button>
          )}

          {isError && (
            <button
              type="button"
              data-testid="voice-retry-btn"
              onClick={onRetry}
              aria-label="Retry voice dictation"
              className={`inline-flex items-center gap-1 rounded-md border border-error-border bg-paper text-ink hover:bg-recessed font-medium ${
                compact ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-0.5 text-[11px]'
              }`}
            >
              <RotateCcw className="w-2.5 h-2.5" aria-hidden="true" />
              <span>Retry</span>
            </button>
          )}

          <button
            type="button"
            data-testid="voice-cancel-btn"
            onClick={onCancel}
            aria-label={isError ? 'Dismiss voice error' : 'Cancel voice dictation'}
            title={isError ? 'Dismiss' : 'Cancel without inserting'}
            className="p-1 rounded-md text-ink-muted hover:text-ink hover:bg-recessed transition-colors"
          >
            <X className="w-3 h-3" aria-hidden="true" />
          </button>
        </div>
      </div>

      {isRecording && showLevelLine && (
        <VoiceLevelLine levelBus={levelBus} active height={compact ? 14 : 20} />
      )}

      {state.partialText && (isRecording || isBusy) && (
        <p
          data-slot="voice-partial-preview"
          className={`text-ink-secondary leading-snug line-clamp-2 ${
            compact ? 'text-[10.5px]' : 'text-[11.5px]'
          }`}
        >
          {state.partialText}
        </p>
      )}

      {isError && state.fallbackSuggestion && onAcceptCloudFallback && (
        <div
          data-testid="voice-cloud-fallback-prompt"
          className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-error-border/60 text-ink"
        >
          <span className="text-[11px] leading-snug">
            Switch to <strong>{state.fallbackSuggestion.suggestedLabel}</strong>
            {state.fallbackSuggestion.suggestedKind === 'local' ? ' (runs locally)' : ''}?
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              data-testid="voice-fallback-allow-always-btn"
              onClick={() => onAcceptCloudFallback('always')}
              className="px-2 py-0.5 rounded-md bg-ink text-paper hover:opacity-90 text-[10.5px] font-medium transition-opacity"
            >
              Use &amp; Remember
            </button>
            <button
              type="button"
              data-testid="voice-fallback-allow-once-btn"
              onClick={() => onAcceptCloudFallback('once')}
              className="px-2 py-0.5 rounded-md border border-hairline-strong bg-paper text-ink hover:bg-recessed text-[10.5px] font-medium transition-colors"
            >
              Use Once
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export interface VoiceDictationControlProps {
  /** Stable identifier for the draft field owning dictation (prevents cross-field clobber). */
  readonly ownerKey: string;
  readonly getText: () => string;
  /** Strictly updates local draft text. Never submits or auto-sends. */
  readonly setDraftText: (nextText: string) => void;
  readonly onDraftCommitted?: () => void;
  readonly testId?: string;
  readonly label?: string;
  readonly className?: string;
}

/**
 * Self-contained compact mic trigger + inline `VoiceInputPill` for secondary draft surfaces
 * (PDF margin notes, Report Studio comments drawer, Markdown source editor).
 */
export function VoiceDictationControl({
  ownerKey,
  getText,
  setDraftText,
  onDraftCommitted,
  testId = 'inline-voice-dictate-btn',
  label = 'Dictate draft',
  className = '',
}: VoiceDictationControlProps) {
  const voice = useVoiceInputSession({
    ownerKey,
    getText,
    setDraftText,
    onDraftCommitted,
  });

  const isActive =
    voice.state.phase === 'preparing' ||
    voice.state.phase === 'recording' ||
    voice.state.phase === 'transcribing' ||
    voice.state.phase === 'post-processing';

  const handleToggle = () => {
    if (voice.state.phase === 'recording') {
      void voice.stop();
    } else if (isActive) {
      voice.cancel();
    } else {
      void voice.start();
    }
  };

  return (
    <div className={`space-y-1.5 ${className}`}>
      <div className="inline-flex items-center gap-1.5">
        <button
          type="button"
          data-testid={testId}
          aria-pressed={voice.state.phase === 'recording'}
          aria-label={voice.state.phase === 'recording' ? 'Stop dictation and insert draft' : label}
          title={
            voice.state.phase === 'recording'
              ? 'Stop & insert into draft'
              : `${label} (inserts into draft only)`
          }
          onClick={handleToggle}
          className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
            voice.state.phase === 'recording'
              ? 'bg-error-tint border-error-border text-signal-error'
              : isActive
                ? 'bg-accent-tint border-accent/40 text-accent'
                : 'bg-paper border-hairline text-ink-secondary hover:text-ink hover:border-hairline-strong'
          }`}
        >
          {voice.state.phase === 'preparing' ||
          voice.state.phase === 'transcribing' ||
          voice.state.phase === 'post-processing' ? (
            <Loader2 className="w-3 h-3 council-spinner-step" aria-hidden="true" />
          ) : (
            <StudioMicIcon className="w-3 h-3" aria-hidden="true" />
          )}
          <span>{voice.state.phase === 'recording' ? 'Stop' : 'Dictate'}</span>
        </button>
      </div>

      {voice.state.phase !== 'idle' && (
        <VoiceInputPill
          state={voice.state}
          providers={voice.providers}
          selectedProvider={voice.selectedProvider}
          onSelectProvider={voice.setSelectedProvider}
          levelBus={voice.levelBus}
          onStop={() => void voice.stop()}
          onCancel={voice.cancel}
          onRetry={() => void voice.start()}
          onAcceptCloudFallback={(mode) => void voice.acceptCloudFallback(mode)}
          onOpenSetup={voice.openSetupModal}
          compact
          showLevelLine
        />
      )}
    </div>
  );
}
