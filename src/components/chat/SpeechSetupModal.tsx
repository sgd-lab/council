import { memo, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  Cpu,
  Download,
  KeyRound,
  Settings2,
  X,
} from 'lucide-react';
import { councilClient } from '../../council/client';
import type { ApiKeyProviderId } from '../../council/types';
import {
  acquireSpeechModelEvents,
  useSpeechStore,
  type CloudSpeechProviderId,
  type LocalSpeechProviderId,
} from '../../speech';
import { StudioMicIcon } from '../icons';
import {
  Button,
  Dialog,
  DialogDescription,
  DialogPopup,
  DialogTitle,
  Input,
  OptionSelect,
  SegmentedControl,
  Spinner,
} from '../ui';

export interface SpeechSetupModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onOpenSpeechSettings: () => void;
}

const CLOUD_OPTIONS: ReadonlyArray<{
  readonly id: CloudSpeechProviderId;
  readonly keyProviderId: ApiKeyProviderId;
  readonly label: string;
  readonly description: string;
  readonly placeholder: string;
}> = [
  {
    id: 'openai',
    keyProviderId: 'openai',
    label: 'OpenAI (Whisper / gpt-transcribe)',
    description: 'Uses your OpenAI API key for accurate multilingual speech-to-text.',
    placeholder: 'sk-…',
  },
  {
    id: 'elevenlabs',
    keyProviderId: 'elevenlabs',
    label: 'ElevenLabs (Scribe v3)',
    description: 'Fast studio transcription via ElevenLabs API key.',
    placeholder: 'sk_…',
  },
  {
    id: 'xai',
    keyProviderId: 'xai',
    label: 'xAI (Grok Voice Transcribe)',
    description: 'Uses your xAI API key.',
    placeholder: 'xai-…',
  },
  {
    id: 'openrouter',
    keyProviderId: 'openrouter',
    label: 'OpenRouter ZDR',
    description: 'Zero Data Retention routed transcription via OpenRouter.',
    placeholder: 'sk-or-…',
  },
];

function formatCompactMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const SpeechSetupModal = memo(function SpeechSetupModal({
  open,
  onClose,
  onOpenSpeechSettings,
}: SpeechSetupModalProps) {
  const status = useSpeechStore((s) => s.status);
  const providers = useSpeechStore((s) => s.providers);
  const settings = useSpeechStore((s) => s.settings);
  const downloads = useSpeechStore((s) => s.downloads);
  const anyConfigured = useSpeechStore((s) => s.anyConfigured);
  const defaultProviderId = useSpeechStore((s) => s.defaultProviderId);
  const refresh = useSpeechStore((s) => s.refresh);
  const startDownload = useSpeechStore((s) => s.startDownload);
  const cancelDownload = useSpeechStore((s) => s.cancelDownload);
  const updateSettings = useSpeechStore((s) => s.updateSettings);
  const completeSetupAndStart = useSpeechStore((s) => s.completeSetupAndStart);

  const [tab, setTab] = useState<'local' | 'cloud'>('local');
  const [selectedPackId, setSelectedPackId] = useState<string>(settings.tinyAsrPackId || 'en-ru-uk');
  const [cloudProvider, setCloudProvider] = useState<CloudSpeechProviderId>('openai');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [savingKey, setSavingKey] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setModalError(null);
    void refresh();
    return acquireSpeechModelEvents();
  }, [open, refresh]);

  useEffect(() => {
    if (settings.tinyAsrPackId) {
      setSelectedPackId(settings.tinyAsrPackId);
    }
  }, [settings.tinyAsrPackId]);

  const tinyInfo = useMemo(
    () => providers.find((p) => p.id === 'local-tinyasr'),
    [providers],
  );
  const cohereInfo = useMemo(
    () => providers.find((p) => p.id === 'local-cohere-nano'),
    [providers],
  );
  const tinyDownload = downloads['local-tinyasr'] ?? tinyInfo?.downloadState;
  const cohereDownload = downloads['local-cohere-nano'] ?? cohereInfo?.downloadState;

  const tinyBusy = tinyDownload?.phase === 'downloading' || tinyDownload?.phase === 'verifying';
  const cohereBusy = cohereDownload?.phase === 'downloading' || cohereDownload?.phase === 'verifying';
  const tinyPacks = status?.tinyAsrPacks ?? [];
  const selectedPackMeta = tinyPacks.find((p) => p.id === selectedPackId);
  const selectedCloudMeta =
    CLOUD_OPTIONS.find((c) => c.id === cloudProvider) ?? CLOUD_OPTIONS[0]!;

  const handleInstallLocal = async (modelId: LocalSpeechProviderId, packId?: string) => {
    setModalError(null);
    try {
      await startDownload(modelId, packId);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to start model download.');
    }
  };

  const handleSaveCloud = async () => {
    const trimmed = apiKeyInput.trim();
    if (!trimmed) {
      setModalError('Enter an API key to continue.');
      return;
    }
    setSavingKey(true);
    setModalError(null);
    try {
      await councilClient.saveProviderKey(selectedCloudMeta.keyProviderId, { apiKey: trimmed });
      setApiKeyInput('');
      await updateSettings({ defaultProviderId: selectedCloudMeta.id });
      await refresh();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to save API key.');
    } finally {
      setSavingKey(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <DialogPopup
        data-testid="speech-setup-modal"
        className="max-w-2xl p-0 overflow-hidden"
      >
        <div className="px-5 pt-5 pb-4 border-b border-border space-y-3">
          <div className="flex items-start gap-3 pr-8">
            <span className="size-9 rounded-lg border border-accent/35 bg-accent-tint text-accent inline-flex items-center justify-center shrink-0 mt-0.5">
              <StudioMicIcon className="w-4 h-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <DialogTitle>Set up Speech-to-Text</DialogTitle>
              <DialogDescription className="mt-0.5">
                Choose a free on-device model that runs privately on your CPU, or connect a cloud API key.
                Once ready, dictation works everywhere across Council.
              </DialogDescription>
            </div>
          </div>

          <SegmentedControl<'local' | 'cloud'>
            layoutId="speech-setup-mode-tabs"
            ariaLabel="Speech setup mode"
            value={tab}
            onChange={setTab}
            options={[
              {
                value: 'local',
                label: 'Local On-Device (Free)',
                icon: <Cpu className="w-3.5 h-3.5" aria-hidden="true" />,
              },
              {
                value: 'cloud',
                label: 'Cloud API Key',
                icon: <Cloud className="w-3.5 h-3.5" aria-hidden="true" />,
              },
            ]}
          />
        </div>

        <div className="p-5 space-y-3.5 max-h-[62vh] overflow-y-auto">
          {modalError && (
            <div
              role="alert"
              className="rounded-lg border border-error-border bg-error-tint px-3 py-2 text-[12px] text-signal-error"
            >
              {modalError}
            </div>
          )}

          {tab === 'local' ? (
            <div className="space-y-3">
              {/* Option 1: Telegram TinyASR */}
              <div
                data-testid="speech-modal-option-tinyasr"
                className={`rounded-xl border p-4 space-y-3 ${
                  tinyInfo?.installed
                    ? 'border-done-border bg-done-tint/35'
                    : 'border-accent/40 bg-surface'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-1.5 py-0.5 rounded bg-accent-tint text-accent font-mono text-[10px] font-semibold uppercase tracking-wide">
                        Option 1 · Recommended
                      </span>
                      <span className="text-[14px] font-semibold text-foreground">
                        Telegram TinyASR
                      </span>
                      {tinyInfo?.installed && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-done-tint border border-done-border text-signal-done font-mono text-[10px] font-medium">
                          <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                          Ready
                        </span>
                      )}
                    </div>
                    <p className="text-[12px] text-muted-foreground leading-relaxed">
                      Tiny 34 MB local model built for every CPU. Supports 74 languages (English, Hindi, Russian, Spanish, and more),
                      real-time word streaming, and uploaded audio files.
                    </p>
                  </div>

                  {!tinyInfo?.installed && (
                    <Button
                      type="button"
                      size="sm"
                      disabled={tinyBusy}
                      onClick={() => void handleInstallLocal('local-tinyasr', selectedPackId)}
                      data-testid="speech-modal-install-tinyasr-btn"
                      className="shrink-0"
                    >
                      {tinyBusy ? (
                        <Spinner size="xs" />
                      ) : (
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      <span>
                        {tinyBusy
                          ? `${tinyDownload?.percent ?? 0}%`
                          : `Install (${selectedPackMeta?.sizeMb.toFixed(0) ?? 32} MB)`}
                      </span>
                    </Button>
                  )}
                </div>

                {tinyPacks.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <span className="text-[11.5px] text-muted-foreground">Language pack:</span>
                    <div className="w-full sm:w-72">
                      <OptionSelect<string>
                        testId="speech-modal-tinyasr-pack-select"
                        ariaLabel="TinyASR language pack"
                        value={selectedPackId}
                        disabled={tinyBusy}
                        onChange={setSelectedPackId}
                        size="xs"
                        minMenuWidth="w-72"
                        options={tinyPacks.map((pack) => ({
                          value: pack.id,
                          label: pack.label,
                          description: `${pack.sizeMb.toFixed(1)} MB · ${pack.languages.join(', ')}`,
                          badges: pack.installed
                            ? [{ label: 'Installed', tone: 'done' as const }]
                            : undefined,
                        }))}
                      />
                    </div>
                  </div>
                )}

                {tinyDownload && (tinyBusy || tinyDownload.phase === 'error') && (
                  <div className="space-y-1.5 pt-1">
                    {tinyDownload.phase === 'error' ? (
                      <div className="text-[11.5px] text-signal-error">
                        {tinyDownload.error || tinyDownload.message}
                      </div>
                    ) : (
                      <>
                        <div className="flex items-center justify-between gap-2 text-[11.5px]">
                          <span className="text-foreground truncate">{tinyDownload.message}</span>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                              {tinyDownload.totalBytes > 0
                                ? `${formatCompactMb(tinyDownload.bytesDownloaded)} / ${formatCompactMb(tinyDownload.totalBytes)}`
                                : `${tinyDownload.percent}%`}
                            </span>
                            <button
                              type="button"
                              onClick={() => void cancelDownload('local-tinyasr')}
                              aria-label="Cancel TinyASR download"
                              className="text-muted-foreground hover:text-foreground"
                            >
                              <X className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-recessed overflow-hidden">
                          <div
                            className="h-full rounded-full bg-accent transition-[width] duration-200"
                            style={{ width: `${Math.max(4, tinyDownload.percent)}%` }}
                          />
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>

              {/* Option 2: Cohere Transcribe 2.0 Nano */}
              <div
                data-testid="speech-modal-option-cohere"
                className={`rounded-xl border p-4 space-y-3 ${
                  cohereInfo?.installed
                    ? 'border-done-border bg-done-tint/35'
                    : 'border-border bg-surface'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-1.5 py-0.5 rounded bg-desk border border-border text-muted-foreground font-mono text-[10px] font-semibold uppercase tracking-wide">
                        Option 2 · Modern Laptop
                      </span>
                      <span className="text-[14px] font-semibold text-foreground">
                        Cohere Transcribe 2.0 Nano
                      </span>
                      {cohereInfo?.installed && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-done-tint border border-done-border text-signal-done font-mono text-[10px] font-medium">
                          <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                          Ready
                        </span>
                      )}
                    </div>
                    <p className="text-[12px] text-muted-foreground leading-relaxed">
                      450M-parameter ONNX model (~370 MB) with higher accuracy, clean punctuation,
                      and 14-language support for modern laptops.
                    </p>
                  </div>

                  {!cohereInfo?.installed && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={cohereBusy}
                      onClick={() => void handleInstallLocal('local-cohere-nano')}
                      data-testid="speech-modal-install-cohere-btn"
                      className="shrink-0"
                    >
                      {cohereBusy ? (
                        <Spinner size="xs" />
                      ) : (
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      <span>
                        {cohereBusy ? `${cohereDownload?.percent ?? 0}%` : 'Install (~370 MB)'}
                      </span>
                    </Button>
                  )}
                </div>

                {cohereDownload && (cohereBusy || cohereDownload.phase === 'error') && (
                  <div className="space-y-1.5 pt-1">
                    {cohereDownload.phase === 'error' ? (
                      <div className="text-[11.5px] text-signal-error">
                        {cohereDownload.error || cohereDownload.message}
                      </div>
                    ) : (
                      <>
                        <div className="flex items-center justify-between gap-2 text-[11.5px]">
                          <span className="text-foreground truncate">{cohereDownload.message}</span>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                              {cohereDownload.percent}%
                            </span>
                            <button
                              type="button"
                              onClick={() => void cancelDownload('local-cohere-nano')}
                              aria-label="Cancel Cohere download"
                              className="text-muted-foreground hover:text-foreground"
                            >
                              <X className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-recessed overflow-hidden">
                          <div
                            className="h-full rounded-full bg-accent transition-[width] duration-200"
                            style={{ width: `${Math.max(4, cohereDownload.percent)}%` }}
                          />
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-border bg-surface p-4 space-y-3.5">
              <div className="space-y-1.5">
                <label
                  htmlFor="speech-modal-cloud-provider"
                  className="block text-[12px] font-medium text-foreground"
                >
                  Cloud Speech Provider
                </label>
                <OptionSelect<CloudSpeechProviderId>
                  id="speech-modal-cloud-provider"
                  testId="speech-modal-cloud-provider-select"
                  ariaLabel="Cloud speech provider"
                  value={cloudProvider}
                  onChange={setCloudProvider}
                  searchable={false}
                  size="sm"
                  options={CLOUD_OPTIONS.map((opt) => ({
                    value: opt.id,
                    label: opt.label,
                    description: opt.description,
                  }))}
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="speech-modal-api-key"
                  className="block text-[12px] font-medium text-foreground"
                >
                  API Key
                </label>
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <KeyRound
                      className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                      aria-hidden="true"
                    />
                    <Input
                      id="speech-modal-api-key"
                      type="password"
                      value={apiKeyInput}
                      onChange={(e) => setApiKeyInput(e.target.value)}
                      placeholder={selectedCloudMeta.placeholder}
                      data-testid="speech-modal-cloud-key-input"
                      className="pl-8 font-mono text-[12.5px]"
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleSaveCloud();
                        }
                      }}
                    />
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    disabled={savingKey || !apiKeyInput.trim()}
                    onClick={() => void handleSaveCloud()}
                    data-testid="speech-modal-save-key-btn"
                  >
                    {savingKey && <Spinner size="xs" />}
                    <span>Save Key</span>
                  </Button>
                </div>
                <p className="text-[11.5px] text-muted-foreground">
                  Stored locally in Council&apos;s server-side key vault. Never exposed to the browser.
                </p>
              </div>
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-border bg-desk/50 flex flex-wrap items-center justify-between gap-2">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => {
              onClose();
              onOpenSpeechSettings();
            }}
            data-testid="speech-modal-open-settings-btn"
            className="text-muted-foreground hover:text-foreground"
          >
            <Settings2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Voice &amp; Speech Settings</span>
          </Button>

          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              {anyConfigured ? 'Done' : 'Cancel'}
            </Button>
            {anyConfigured && (
              <Button
                type="button"
                size="sm"
                onClick={completeSetupAndStart}
                data-testid="speech-modal-start-dictating-btn"
              >
                <StudioMicIcon className="w-3.5 h-3.5" aria-hidden="true" />
                <span>
                  Start Dictating ({defaultProviderId === 'local-tinyasr'
                    ? 'TinyASR'
                    : defaultProviderId === 'local-cohere-nano'
                      ? 'Cohere Nano'
                      : defaultProviderId ?? 'Ready'})
                </span>
              </Button>
            )}
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
});
