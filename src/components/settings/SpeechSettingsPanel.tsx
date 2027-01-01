import { memo, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  Check,
  CheckCircle2,
  Cloud,
  Cpu,
  Download,
  HardDrive,
  KeyRound,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { councilClient } from '../../council/client';
import type { ApiKeyProviderId } from '../../council/types';
import {
  SpeechClientError,
  acquireSpeechModelEvents,
  transcribeAudioFile,
  useSpeechStore,
  useVoiceInputSession,
  type CloudFallbackMode,
  type CloudSpeechProviderId,
  type LocalSpeechProviderId,
  type OpenAiSpeechModel,
  type SpeechFallbackSuggestion,
  type SpeechFileTranscriptionResult,
  type SpeechModelDownloadState,
  type SpeechProviderId,
} from '../../speech';
import { StudioMicIcon } from '../icons';
import { VoiceInputPill } from '../chat/VoiceInputPill';
import { Button, Input, OptionSelect, Spinner, Switch } from '../ui';

const LANGUAGE_OPTIONS: ReadonlyArray<{ value: string; label: string; description: string }> = [
  { value: 'en', label: 'English (en)', description: 'TinyASR & Cohere Nano' },
  { value: 'hi', label: 'Hindi (hi)', description: 'TinyASR (hi-mr-ur)' },
  { value: 'ru', label: 'Russian (ru)', description: 'TinyASR (en-ru-uk)' },
  { value: 'es', label: 'Spanish (es)', description: 'TinyASR & Cohere Nano' },
  { value: 'fr', label: 'French (fr)', description: 'TinyASR & Cohere Nano' },
  { value: 'de', label: 'German (de)', description: 'TinyASR & Cohere Nano' },
  { value: 'it', label: 'Italian (it)', description: 'TinyASR & Cohere Nano' },
  { value: 'pt', label: 'Portuguese (pt)', description: 'TinyASR & Cohere Nano' },
  { value: 'ar', label: 'Arabic (ar)', description: 'TinyASR & Cohere Nano' },
  { value: 'zh', label: 'Chinese (zh)', description: 'TinyASR & Cohere Nano' },
  { value: 'ja', label: 'Japanese (ja)', description: 'TinyASR & Cohere Nano' },
  { value: 'ko', label: 'Korean (ko)', description: 'TinyASR & Cohere Nano' },
  { value: 'nl', label: 'Dutch (nl)', description: 'TinyASR & Cohere Nano' },
  { value: 'pl', label: 'Polish (pl)', description: 'TinyASR & Cohere Nano' },
  { value: 'uk', label: 'Ukrainian (uk)', description: 'TinyASR (en-ru-uk)' },
  { value: 'tr', label: 'Turkish (tr)', description: 'TinyASR' },
  { value: 'vi', label: 'Vietnamese (vi)', description: 'TinyASR & Cohere Nano' },
  { value: 'auto', label: 'Auto-detect', description: 'Let model infer spoken language' },
];

interface CloudSpeechMeta {
  readonly id: CloudSpeechProviderId;
  readonly keyProviderId: ApiKeyProviderId;
  readonly title: string;
  readonly subtitle: string;
  readonly placeholder: string;
  readonly badge?: string;
}

const CLOUD_SPEECH_PROVIDERS: ReadonlyArray<CloudSpeechMeta> = [
  {
    id: 'openai',
    keyProviderId: 'openai',
    title: 'OpenAI Speech (Whisper / gpt-transcribe)',
    subtitle: 'High-accuracy multilingual transcription via OpenAI Audio API.',
    placeholder: 'sk-…',
  },
  {
    id: 'elevenlabs',
    keyProviderId: 'elevenlabs',
    title: 'ElevenLabs Scribe v3',
    subtitle: 'Fast speech-to-text with domain vocabulary hints.',
    placeholder: 'sk_…',
  },
  {
    id: 'xai',
    keyProviderId: 'xai',
    title: 'xAI Grok Voice Transcribe',
    subtitle: 'Low-latency transcription through your xAI API key.',
    placeholder: 'xai-…',
  },
  {
    id: 'openrouter',
    keyProviderId: 'openrouter',
    title: 'OpenRouter ZDR Audio',
    subtitle: 'Zero Data Retention routed transcription via OpenRouter.',
    placeholder: 'sk-or-…',
    badge: 'ZDR',
  },
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function DownloadProgressBar({
  state,
  onCancel,
}: {
  state: SpeechModelDownloadState;
  onCancel: () => void;
}) {
  const isDownloading = state.phase === 'downloading' || state.phase === 'verifying';
  if (state.phase === 'idle' || state.phase === 'ready') return null;

  if (state.phase === 'error') {
    return (
      <div
        role="alert"
        data-testid={`speech-download-error-${state.modelId}`}
        className="rounded-lg border border-error-border bg-error-tint px-3 py-2 text-[12px] text-signal-error"
      >
        {state.error || state.message || 'Download failed. Check your network connection and try again.'}
      </div>
    );
  }

  if (state.phase === 'cancelled') {
    return (
      <div className="rounded-lg border border-border bg-desk px-3 py-2 text-[12px] text-muted-foreground">
        Download cancelled. You can restart it anytime.
      </div>
    );
  }

  return (
    <div
      data-testid={`speech-download-progress-${state.modelId}`}
      className="rounded-lg border border-accent/35 bg-desk/80 px-3 py-2.5 space-y-2"
    >
      <div className="flex items-center justify-between gap-2 text-[12px]">
        <div className="flex items-center gap-2 min-w-0">
          <Spinner size="xs" className="text-accent shrink-0" />
          <span className="font-medium text-foreground truncate">{state.message || 'Downloading…'}</span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
            {state.totalBytes > 0
              ? `${formatBytes(state.bytesDownloaded)} / ${formatBytes(state.totalBytes)} (${state.percent}%)`
              : `${state.percent}%`}
          </span>
          {isDownloading && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={onCancel}
              aria-label={`Cancel ${state.modelId} download`}
              className="h-6 px-2 text-[11px]"
            >
              <X className="w-3 h-3" aria-hidden="true" />
              <span>Cancel</span>
            </Button>
          )}
        </div>
      </div>
      <div className="h-1.5 w-full rounded-full bg-recessed overflow-hidden">
        <div
          className="h-full rounded-full bg-accent transition-[width] duration-200"
          style={{ width: `${Math.max(3, Math.min(100, state.percent))}%` }}
        />
      </div>
      {state.currentFile && (
        <div className="font-mono text-[10.5px] text-muted-foreground truncate">
          {state.currentFile}
        </div>
      )}
    </div>
  );
}

export const SpeechSettingsPanel = memo(function SpeechSettingsPanel() {
  const status = useSpeechStore((s) => s.status);
  const providers = useSpeechStore((s) => s.providers);
  const settings = useSpeechStore((s) => s.settings);
  const downloads = useSpeechStore((s) => s.downloads);
  const anyConfigured = useSpeechStore((s) => s.anyConfigured);
  const defaultProviderId = useSpeechStore((s) => s.defaultProviderId);
  const refresh = useSpeechStore((s) => s.refresh);
  const updateSettings = useSpeechStore((s) => s.updateSettings);
  const startDownload = useSpeechStore((s) => s.startDownload);
  const cancelDownload = useSpeechStore((s) => s.cancelDownload);
  const deleteModel = useSpeechStore((s) => s.deleteModel);
  const setSelectedProvider = useSpeechStore((s) => s.setSelectedProvider);

  const [selectedPackId, setSelectedPackId] = useState<string>(settings.tinyAsrPackId || 'en-ru-uk');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [panelNotice, setPanelNotice] = useState<string | null>(null);

  // Cloud key drafts
  const [keyDrafts, setKeyDrafts] = useState<Partial<Record<CloudSpeechProviderId, string>>>({});
  const [savingKeyId, setSavingKeyId] = useState<CloudSpeechProviderId | null>(null);

  // End-to-end test bench state
  const [testTranscript, setTestTranscript] = useState('');
  const testTranscriptRef = useRef(testTranscript);
  testTranscriptRef.current = testTranscript;
  const audioFileInputRef = useRef<HTMLInputElement>(null);
  const [testEngineOverride, setTestEngineOverride] = useState<'default' | SpeechProviderId>('default');
  const [uploadingAudio, setUploadingAudio] = useState(false);
  const [fileResult, setFileResult] = useState<SpeechFileTranscriptionResult | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [fileFallbackSuggestion, setFileFallbackSuggestion] =
    useState<SpeechFallbackSuggestion | null>(null);
  const pendingTestFileRef = useRef<File | null>(null);

  useEffect(() => {
    void refresh();
    return acquireSpeechModelEvents();
  }, [refresh]);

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
  const activeProviderInfo = useMemo(
    () => providers.find((p) => p.id === defaultProviderId) ?? null,
    [providers, defaultProviderId],
  );

  const tinyDownload = downloads['local-tinyasr'] ?? tinyInfo?.downloadState;
  const cohereDownload = downloads['local-cohere-nano'] ?? cohereInfo?.downloadState;

  const tinyPacks = status?.tinyAsrPacks ?? [];
  const featuredPacks = useMemo(() => tinyPacks.filter((p) => p.featured), [tinyPacks]);
  const selectedPackMeta = useMemo(
    () => tinyPacks.find((p) => p.id === selectedPackId) ?? null,
    [tinyPacks, selectedPackId],
  );
  const installedTinyPacks = tinyInfo?.installedPacks ?? [];

  const testVoice = useVoiceInputSession({
    ownerKey: 'settings-speech-test-bench',
    getText: () => testTranscriptRef.current,
    setDraftText: (nextText) => setTestTranscript(nextText),
    skipFirstClickSetupModal: true,
  });

  const handleDownloadModel = async (modelId: LocalSpeechProviderId, packId?: string) => {
    setPanelError(null);
    setPanelNotice(null);
    setBusyAction(`download:${modelId}`);
    try {
      await startDownload(modelId, packId);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Failed to start model download.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteModel = async (modelId: LocalSpeechProviderId, packId?: string) => {
    setPanelError(null);
    setPanelNotice(null);
    setBusyAction(`delete:${modelId}:${packId ?? 'all'}`);
    try {
      await deleteModel(modelId, packId);
      setPanelNotice(packId ? `Removed TinyASR pack "${packId}".` : 'Removed local speech model.');
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Failed to remove local model.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSetActiveProvider = async (providerId: SpeechProviderId) => {
    setPanelError(null);
    setPanelNotice(null);
    setSelectedProvider(providerId);
    try {
      await updateSettings({ defaultProviderId: providerId });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Failed to switch active speech engine.');
    }
  };

  const handleActivateTinyPack = async (packId: string) => {
    setSelectedPackId(packId);
    setPanelError(null);
    try {
      await updateSettings({ tinyAsrPackId: packId, defaultProviderId: 'local-tinyasr' });
      setSelectedProvider('local-tinyasr');
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Failed to switch TinyASR language pack.');
    }
  };

  const handleSaveCloudKey = async (meta: CloudSpeechMeta) => {
    const rawKey = (keyDrafts[meta.id] ?? '').trim();
    if (!rawKey) return;
    setSavingKeyId(meta.id);
    setPanelError(null);
    setPanelNotice(null);
    try {
      await councilClient.saveProviderKey(meta.keyProviderId, { apiKey: rawKey });
      setKeyDrafts((prev) => ({ ...prev, [meta.id]: '' }));
      const nextStatus = await refresh();
      if (nextStatus && !nextStatus.defaultProviderId) {
        await updateSettings({ defaultProviderId: meta.id });
      }
      setPanelNotice(`${meta.title} key saved securely and ready for dictation.`);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : `Failed to save ${meta.title} key.`);
    } finally {
      setSavingKeyId(null);
    }
  };

  const handleClearCloudKey = async (meta: CloudSpeechMeta) => {
    setSavingKeyId(meta.id);
    setPanelError(null);
    setPanelNotice(null);
    try {
      await councilClient.deleteProviderKey(meta.keyProviderId);
      await refresh();
      setPanelNotice(`Removed ${meta.title} key.`);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : `Failed to remove ${meta.title} key.`);
    } finally {
      setSavingKeyId(null);
    }
  };

  const runAudioFileTest = async (
    file: File,
    overrideProvider?: SpeechProviderId,
    allowCloudFallback?: boolean,
  ) => {
    setUploadingAudio(true);
    setFileError(null);
    setFileFallbackSuggestion(null);
    const chosenProvider =
      overrideProvider ??
      (testEngineOverride === 'default' ? defaultProviderId ?? undefined : testEngineOverride);
    try {
      const res = await transcribeAudioFile(file, {
        provider: chosenProvider,
        language: settings.defaultLanguage,
        packId: chosenProvider === 'local-tinyasr' ? settings.tinyAsrPackId : undefined,
        removeFillers: settings.removeFillers,
        allowCloudFallback,
      });
      pendingTestFileRef.current = null;
      setFileResult(res);
      setTestTranscript(res.text);
    } catch (err) {
      if (err instanceof SpeechClientError && err.fallbackSuggestion) {
        pendingTestFileRef.current = file;
        setFileFallbackSuggestion(err.fallbackSuggestion);
      }
      setFileError(err instanceof Error ? err.message : 'Audio file transcription failed.');
    } finally {
      setUploadingAudio(false);
    }
  };

  const handleUploadAudioFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await runAudioFileTest(file);
  };

  const handleAcceptTestFileCloudFallback = async (mode: 'always' | 'once') => {
    const suggestion = fileFallbackSuggestion;
    const pendingFile = pendingTestFileRef.current;
    if (!suggestion) return;
    if (mode === 'always') {
      await updateSettings({
        cloudFallbackMode: 'allow',
        defaultProviderId: suggestion.suggestedProvider,
      });
      setSelectedProvider(suggestion.suggestedProvider);
    }
    if (pendingFile) {
      await runAudioFileTest(pendingFile, suggestion.suggestedProvider, true);
    } else {
      setFileFallbackSuggestion(null);
    }
  };

  const bothLocalInstalled = Boolean(tinyInfo?.installed && cohereInfo?.installed);

  const tinyBusy = tinyDownload?.phase === 'downloading' || tinyDownload?.phase === 'verifying';
  const cohereBusy = cohereDownload?.phase === 'downloading' || cohereDownload?.phase === 'verifying';

  return (
    <div data-testid="speech-settings-panel" className="space-y-6">
      {/* Active Status & Global Preferences */}
      <section className="rounded-xl border border-border bg-surface p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <span
              className={`size-9 rounded-lg border inline-flex items-center justify-center shrink-0 ${
                anyConfigured
                  ? 'border-done-border bg-done-tint text-signal-done'
                  : 'border-border bg-desk text-muted-foreground'
              }`}
            >
              <StudioMicIcon className="w-4 h-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-[14px] font-semibold text-foreground">
                  {anyConfigured ? 'Speech-to-Text Ready' : 'Speech-to-Text Not Configured'}
                </h2>
                <span
                  data-testid="speech-active-status-badge"
                  className={`px-2 py-0.5 rounded-md font-mono text-[10.5px] font-medium border ${
                    anyConfigured
                      ? 'border-done-border bg-done-tint text-signal-done'
                      : 'border-border bg-desk text-muted-foreground'
                  }`}
                >
                  {anyConfigured ? 'Ready' : 'Setup needed'}
                </span>
              </div>
              <p className="text-[12.5px] text-muted-foreground mt-0.5">
                {activeProviderInfo
                  ? `Active across all chats & editors: ${activeProviderInfo.label}${
                      activeProviderInfo.id === 'local-tinyasr' && activeProviderInfo.activePackId
                        ? ` (${activeProviderInfo.activePackId})`
                        : ''
                    }.`
                  : 'Install a free on-device model below or add a cloud provider API key. Once configured, dictation works immediately across Main Chat, Subagents, PDF Notes, and Report Studio.'}
              </p>
            </div>
          </div>
        </div>

        {panelError && (
          <div
            role="alert"
            className="rounded-lg border border-error-border bg-error-tint px-3 py-2 text-[12px] text-signal-error"
          >
            {panelError}
          </div>
        )}
        {panelNotice && (
          <div
            role="status"
            className="rounded-lg border border-done-border bg-done-tint px-3 py-2 text-[12px] text-signal-done"
          >
            {panelNotice}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-2 border-t border-border">
          <div className="space-y-1">
            <label
              htmlFor="speech-default-language"
              className="block text-[11.5px] font-medium text-muted-foreground"
            >
              Default Spoken Language
            </label>
            <OptionSelect<string>
              id="speech-default-language"
              testId="speech-default-language-select"
              ariaLabel="Default spoken language"
              value={settings.defaultLanguage}
              onChange={(lang) => void updateSettings({ defaultLanguage: lang })}
              size="sm"
              minMenuWidth="w-60"
              options={LANGUAGE_OPTIONS.map((o) => ({
                value: o.value,
                label: o.label,
                description: o.description,
              }))}
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="speech-openai-model"
              className="block text-[11.5px] font-medium text-muted-foreground"
            >
              OpenAI Cloud Model
            </label>
            <OptionSelect<OpenAiSpeechModel>
              id="speech-openai-model"
              testId="speech-openai-model-select"
              ariaLabel="OpenAI speech model"
              value={settings.openaiModel}
              onChange={(model) => void updateSettings({ openaiModel: model })}
              size="sm"
              searchable={false}
              minMenuWidth="w-56"
              options={[
                { value: 'gpt-transcribe', label: 'gpt-transcribe', description: 'Latest OpenAI transcription' },
                { value: 'whisper-1', label: 'whisper-1', description: 'Classic Whisper model' },
              ]}
            />
          </div>

          <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-desk/50 px-3 py-2">
            <div className="min-w-0">
              <div className="text-[12px] font-medium text-foreground">Remove Filler Words</div>
              <div className="text-[11px] text-muted-foreground truncate">Trim “um”, “uh”, “hmm”</div>
            </div>
            <Switch
              checked={settings.removeFillers}
              onCheckedChange={(next) => void updateSettings({ removeFillers: next })}
              aria-label="Remove filler words from transcripts"
              data-testid="speech-remove-fillers-switch"
            />
          </div>
        </div>
      </section>

      {/* Local On-Device Models */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Cpu className="w-4 h-4 text-accent" aria-hidden="true" />
            <h2 className="text-[14px] font-semibold text-foreground">
              Local On-Device Models
            </h2>
          </div>
          <span className="font-mono text-[11px] text-muted-foreground">
            Free · Private · Offline CPU
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3.5">
          {/* Option 1: Telegram TinyASR */}
          <article
            data-testid="speech-model-card-local-tinyasr"
            className={`rounded-xl border p-5 space-y-4 transition-colors ${
              defaultProviderId === 'local-tinyasr'
                ? 'border-accent/60 bg-surface'
                : 'border-border bg-surface'
            }`}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1 min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-1.5 py-0.5 rounded bg-accent-tint text-accent font-mono text-[10px] font-semibold uppercase tracking-wide">
                    Option 1 · Recommended
                  </span>
                  <h3 className="text-[14.5px] font-semibold text-foreground">
                    Telegram TinyASR
                  </h3>
                  {tinyInfo?.installed && (
                    <span
                      data-testid="tinyasr-installed-badge"
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-done-border bg-done-tint text-signal-done font-mono text-[10.5px] font-medium"
                    >
                      <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                      <span>{defaultProviderId === 'local-tinyasr' ? 'Active' : 'Installed'}</span>
                    </span>
                  )}
                </div>
                <p className="text-[12.5px] text-muted-foreground leading-relaxed">
                  Ultra-compact 34 MB neural speech engine from Telegram that runs smoothly on every CPU.
                  Supports 74 languages, real-time word-by-word streaming, and uploaded audio files.
                </p>
                <div className="flex flex-wrap items-center gap-3 pt-1 font-mono text-[11px] text-muted-foreground">
                  <span>~34 MB / pack</span>
                  <span>·</span>
                  <span>74 languages</span>
                  <span>·</span>
                  <span>Word streaming + Audio upload</span>
                  {tinyInfo?.installed && (tinyInfo.installedBytes ?? 0) > 0 && (
                    <>
                      <span>·</span>
                      <span className="inline-flex items-center gap-1 text-foreground">
                        <HardDrive className="w-3 h-3 text-muted-foreground" aria-hidden="true" />
                        {formatBytes(tinyInfo.installedBytes ?? 0)} on disk
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {tinyInfo?.installed && defaultProviderId !== 'local-tinyasr' && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void handleSetActiveProvider('local-tinyasr')}
                    data-testid="tinyasr-set-active-btn"
                  >
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Set Active</span>
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  disabled={tinyBusy || busyAction === 'download:local-tinyasr'}
                  onClick={() => void handleDownloadModel('local-tinyasr', selectedPackId)}
                  data-testid="tinyasr-download-btn"
                >
                  {tinyBusy ? (
                    <Spinner size="xs" />
                  ) : (
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>
                    {tinyBusy
                      ? 'Downloading…'
                      : installedTinyPacks.includes(selectedPackId)
                        ? 'Re-verify Pack'
                        : tinyInfo?.installed
                          ? `Add Pack (${selectedPackMeta?.sizeMb ?? 32} MB)`
                          : `Download & Install (${selectedPackMeta?.sizeMb ?? 32} MB)`}
                  </span>
                </Button>
              </div>
            </div>

            {tinyDownload && (
              <DownloadProgressBar
                state={tinyDownload}
                onCancel={() => void cancelDownload('local-tinyasr')}
              />
            )}

            {/* Language Pack Picker */}
            <div className="rounded-lg border border-border bg-desk/50 p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[12px] font-medium text-foreground">
                  Language Pack ({tinyPacks.length || 38} official packs · 74 languages)
                </span>
                <div className="w-full sm:w-72">
                  <OptionSelect<string>
                    testId="tinyasr-pack-select"
                    ariaLabel="Select TinyASR language pack"
                    value={selectedPackId}
                    onChange={(nextId) => {
                      setSelectedPackId(nextId);
                      if (installedTinyPacks.includes(nextId)) {
                        void handleActivateTinyPack(nextId);
                      }
                    }}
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

              {featuredPacks.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {featuredPacks.map((pack) => {
                    const isSelected = selectedPackId === pack.id;
                    const isInstalled = pack.installed;
                    return (
                      <button
                        key={pack.id}
                        type="button"
                        onClick={() => {
                          setSelectedPackId(pack.id);
                          if (isInstalled) {
                            void handleActivateTinyPack(pack.id);
                          }
                        }}
                        className={`px-2 py-1 rounded-md border text-[11px] font-medium transition-colors ${
                          isSelected
                            ? 'border-accent bg-accent-tint text-accent'
                            : isInstalled
                              ? 'border-done-border bg-done-tint text-signal-done hover:border-accent/50'
                              : 'border-border bg-surface text-muted-foreground hover:text-foreground hover:border-border-strong'
                        }`}
                      >
                        {pack.label} · {pack.sizeMb.toFixed(0)} MB
                        {isInstalled ? ' ✓' : ''}
                      </button>
                    );
                  })}
                </div>
              )}

              {installedTinyPacks.length > 0 && (
                <div className="pt-2 border-t border-border/70 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-muted-foreground mr-1">Installed:</span>
                    {installedTinyPacks.map((packId) => {
                      const isActivePack = settings.tinyAsrPackId === packId;
                      return (
                        <span
                          key={packId}
                          className="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-2 py-0.5 text-[11px] font-mono text-foreground"
                        >
                          <button
                            type="button"
                            onClick={() => void handleActivateTinyPack(packId)}
                            className={`hover:underline ${isActivePack ? 'text-accent font-semibold' : ''}`}
                            title={isActivePack ? 'Active pack' : `Switch to ${packId}`}
                          >
                            {packId}
                            {isActivePack ? ' (active)' : ''}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteModel('local-tinyasr', packId)}
                            aria-label={`Remove TinyASR pack ${packId}`}
                            className="text-muted-foreground hover:text-signal-error ml-0.5"
                          >
                            <X className="w-3 h-3" aria-hidden="true" />
                          </button>
                        </span>
                      );
                    })}
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={busyAction?.startsWith('delete:local-tinyasr')}
                    onClick={() => void handleDeleteModel('local-tinyasr')}
                    data-testid="tinyasr-remove-all-btn"
                    className="text-muted-foreground hover:text-signal-error"
                  >
                    <Trash2 className="w-3 h-3" aria-hidden="true" />
                    <span>Uninstall TinyASR</span>
                  </Button>
                </div>
              )}
            </div>
          </article>

          {/* Option 2: Cohere Transcribe 2.0 Nano */}
          <article
            data-testid="speech-model-card-local-cohere-nano"
            className={`rounded-xl border p-5 space-y-4 transition-colors ${
              defaultProviderId === 'local-cohere-nano'
                ? 'border-accent/60 bg-surface'
                : 'border-border bg-surface'
            }`}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1 min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-1.5 py-0.5 rounded bg-desk border border-border text-muted-foreground font-mono text-[10px] font-semibold uppercase tracking-wide">
                    Option 2 · Higher Accuracy
                  </span>
                  <h3 className="text-[14.5px] font-semibold text-foreground">
                    Cohere Transcribe 2.0 Nano
                  </h3>
                  {cohereInfo?.installed && (
                    <span
                      data-testid="cohere-installed-badge"
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-done-border bg-done-tint text-signal-done font-mono text-[10.5px] font-medium"
                    >
                      <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                      <span>{defaultProviderId === 'local-cohere-nano' ? 'Active' : 'Installed'}</span>
                    </span>
                  )}
                </div>
                <p className="text-[12.5px] text-muted-foreground leading-relaxed">
                  450M-parameter local ONNX model recommended for modern laptops when you want higher accuracy,
                  built-in punctuation &amp; formatting, and automatic language detection across 14 languages.
                </p>
                <div className="flex flex-wrap items-center gap-3 pt-1 font-mono text-[11px] text-muted-foreground">
                  <span>450M params (~370 MB q4f16)</span>
                  <span>·</span>
                  <span>14 languages</span>
                  <span>·</span>
                  <span>Modern laptop CPU</span>
                  {cohereInfo?.installed && (cohereInfo.installedBytes ?? 0) > 0 && (
                    <>
                      <span>·</span>
                      <span className="inline-flex items-center gap-1 text-foreground">
                        <HardDrive className="w-3 h-3 text-muted-foreground" aria-hidden="true" />
                        {formatBytes(cohereInfo.installedBytes ?? 0)} on disk
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {cohereInfo?.installed && defaultProviderId !== 'local-cohere-nano' && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void handleSetActiveProvider('local-cohere-nano')}
                    data-testid="cohere-set-active-btn"
                  >
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Set Active</span>
                  </Button>
                )}
                {cohereInfo?.installed ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busyAction?.startsWith('delete:local-cohere-nano')}
                    onClick={() => void handleDeleteModel('local-cohere-nano')}
                    data-testid="cohere-remove-btn"
                    className="text-muted-foreground hover:text-signal-error"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Remove</span>
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={cohereBusy || busyAction === 'download:local-cohere-nano'}
                    onClick={() => void handleDownloadModel('local-cohere-nano')}
                    data-testid="cohere-download-btn"
                  >
                    {cohereBusy ? (
                      <Spinner size="xs" />
                    ) : (
                      <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    <span>{cohereBusy ? 'Downloading…' : 'Download & Install (~370 MB)'}</span>
                  </Button>
                )}
              </div>
            </div>

            {cohereDownload && (
              <DownloadProgressBar
                state={cohereDownload}
                onCancel={() => void cancelDownload('local-cohere-nano')}
              />
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/70">
              <div className="text-[11.5px] text-muted-foreground">
                Transcript formatting mode:{' '}
                <span className="text-foreground font-medium">
                  {settings.cohereTranscriptMode === 'clean' ? 'Clean (punctuated)' : 'Verbatim (raw)'}
                </span>
              </div>
              <div className="inline-flex items-center gap-1 rounded-lg border border-border bg-desk p-0.5">
                {(['clean', 'verbatim'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => void updateSettings({ cohereTranscriptMode: mode })}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
                      settings.cohereTranscriptMode === mode
                        ? 'bg-surface text-foreground shadow-2xs'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {mode === 'clean' ? 'Clean' : 'Verbatim'}
                  </button>
                ))}
              </div>
            </div>
          </article>
        </div>
      </section>

      {/* Automatic Failover & Privacy Boundary */}
      <section
        data-testid="speech-failover-policy-section"
        className="rounded-xl border border-border bg-surface p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-accent" aria-hidden="true" />
            <h2 className="text-[14px] font-semibold text-foreground">
              Automatic Failover &amp; Privacy Rules
            </h2>
          </div>
          <span
            data-testid="speech-local-failover-status"
            className={`px-2 py-0.5 rounded-md font-mono text-[10.5px] font-medium border ${
              bothLocalInstalled && settings.localFallbackEnabled
                ? 'border-done-border bg-done-tint text-signal-done'
                : 'border-border bg-desk text-muted-foreground'
            }`}
          >
            {bothLocalInstalled
              ? settings.localFallbackEnabled
                ? 'Both local models installed · Failover ready'
                : 'Both local models installed · Failover paused'
              : 'Install both local models to enable local failover'}
          </span>
        </div>

        <div className="space-y-3">
          <div className="flex items-start justify-between gap-4 rounded-lg border border-border bg-desk/50 px-3.5 py-3">
            <div className="min-w-0 space-y-0.5">
              <div className="text-[12.5px] font-medium text-foreground">
                Auto-fallback between installed local models
              </div>
              <p className="text-[11.5px] text-muted-foreground leading-relaxed">
                If Telegram TinyASR or Cohere Transcribe 2.0 Nano fails, automatically retry with the
                other installed local model. Local voice audio is strictly kept on-device and{' '}
                <span className="text-foreground font-medium">never</span> sent to cloud providers.
              </p>
            </div>
            <Switch
              checked={settings.localFallbackEnabled}
              onCheckedChange={(next) => void updateSettings({ localFallbackEnabled: next })}
              aria-label="Enable automatic failover between installed local speech models"
              data-testid="speech-local-fallback-switch"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-desk/50 px-3.5 py-3">
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="text-[12.5px] font-medium text-foreground">
                When a cloud speech provider fails
              </div>
              <p className="text-[11.5px] text-muted-foreground leading-relaxed">
                Ask once before switching a failed cloud request to another working speech engine.
              </p>
            </div>
            <div
              role="radiogroup"
              aria-label="Cloud speech fallback behavior"
              data-testid="speech-cloud-fallback-mode"
              className="inline-flex items-center gap-1 rounded-lg border border-border bg-desk p-0.5 shrink-0"
            >
              {(
                [
                  { id: 'ask', label: 'Ask once' },
                  { id: 'allow', label: 'Auto-switch' },
                  { id: 'never', label: 'Never' },
                ] as ReadonlyArray<{ id: CloudFallbackMode; label: string }>
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={settings.cloudFallbackMode === opt.id}
                  data-testid={`speech-cloud-fallback-${opt.id}`}
                  onClick={() => void updateSettings({ cloudFallbackMode: opt.id })}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
                    settings.cloudFallbackMode === opt.id
                      ? 'bg-surface text-foreground shadow-2xs'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Cloud API Providers (BYOK) */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Cloud className="w-4 h-4 text-accent" aria-hidden="true" />
            <h2 className="text-[14px] font-semibold text-foreground">
              Cloud Speech Providers (API Keys)
            </h2>
          </div>
          <span className="font-mono text-[11px] text-muted-foreground">
            Stored server-side only · Never sent to browser
          </span>
        </div>

        <div className="rounded-xl border border-border bg-surface divide-y divide-border">
          {CLOUD_SPEECH_PROVIDERS.map((meta) => {
            const info = providers.find((p) => p.id === meta.id);
            const configured = Boolean(info?.configured);
            const isActive = defaultProviderId === meta.id;
            const draftVal = keyDrafts[meta.id] ?? '';
            const isSaving = savingKeyId === meta.id;

            return (
              <div
                key={meta.id}
                data-testid={`speech-cloud-row-${meta.id}`}
                className="p-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="space-y-0.5 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13.5px] font-medium text-foreground">{meta.title}</span>
                    {meta.badge && (
                      <span className="px-1.5 py-0.5 rounded bg-done-tint border border-done-border text-signal-done font-mono text-[10px] font-medium">
                        {meta.badge}
                      </span>
                    )}
                    {configured && (
                      <span className="px-1.5 py-0.5 rounded bg-done-tint border border-done-border text-signal-done font-mono text-[10px] font-medium">
                        {isActive ? 'Active' : 'Ready'}
                      </span>
                    )}
                  </div>
                  <p className="text-[12px] text-muted-foreground">{meta.subtitle}</p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <div className="relative w-48 sm:w-52">
                    <KeyRound
                      className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                      aria-hidden="true"
                    />
                    <Input
                      type="password"
                      autoComplete="off"
                      spellCheck={false}
                      value={draftVal}
                      onChange={(e) =>
                        setKeyDrafts((prev) => ({ ...prev, [meta.id]: e.target.value }))
                      }
                      placeholder={configured ? '•••••••• (saved)' : meta.placeholder}
                      aria-label={`${meta.title} API key`}
                      data-testid={`speech-cloud-key-input-${meta.id}`}
                      className="pl-8 h-8 text-[12px] font-mono"
                    />
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    disabled={isSaving || !draftVal.trim()}
                    onClick={() => void handleSaveCloudKey(meta)}
                    data-testid={`speech-cloud-key-save-${meta.id}`}
                  >
                    {isSaving ? <Spinner size="xs" /> : null}
                    <span>Save</span>
                  </Button>
                  {configured && !isActive && (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => void handleSetActiveProvider(meta.id)}
                    >
                      Use
                    </Button>
                  )}
                  {configured && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={isSaving}
                      onClick={() => void handleClearCloudKey(meta)}
                      aria-label={`Remove ${meta.title} API key`}
                      className="text-muted-foreground hover:text-signal-error"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Live End-to-End Test Bench */}
      <section
        data-testid="speech-test-bench"
        className="rounded-xl border border-border bg-surface p-5 space-y-3.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[14px] font-semibold text-foreground">
              Test Dictation &amp; Audio Upload
            </h2>
            <p className="text-[12px] text-muted-foreground mt-0.5">
              Verify live streaming from your microphone or upload an audio file (.wav, .mp3, .m4a, .ogg, .webm, .flac).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-48">
              <OptionSelect<'default' | SpeechProviderId>
                testId="speech-test-engine-select"
                ariaLabel="Engine to test"
                value={testEngineOverride}
                onChange={(val) => {
                  setTestEngineOverride(val);
                  if (val !== 'default') {
                    testVoice.setSelectedProvider(val);
                  }
                }}
                size="xs"
                searchable={false}
                minMenuWidth="w-60"
                options={[
                  { value: 'default', label: 'Active Default Engine' },
                  ...providers
                    .filter((p) => p.configured)
                    .map((p) => ({
                      value: p.id as 'default' | SpeechProviderId,
                      label: p.label,
                      badges:
                        p.kind === 'local'
                          ? [{ label: 'Local', tone: 'done' as const }]
                          : [{ label: 'Cloud', tone: 'accent' as const }],
                    })),
                ]}
              />
            </div>
            <input
              ref={audioFileInputRef}
              type="file"
              accept="audio/*,.wav,.mp3,.m4a,.ogg,.webm,.flac"
              onChange={(e) => void handleUploadAudioFile(e)}
              className="hidden"
              data-testid="speech-test-audio-file-input"
            />
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={!anyConfigured || uploadingAudio}
              onClick={() => audioFileInputRef.current?.click()}
              data-testid="speech-test-upload-btn"
            >
              {uploadingAudio ? (
                <Spinner size="xs" />
              ) : (
                <Upload className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>{uploadingAudio ? 'Transcribing…' : 'Upload Audio File'}</span>
            </Button>
            <Button
              type="button"
              variant={testVoice.state.phase === 'recording' ? 'destructive' : 'primary'}
              size="xs"
              disabled={!anyConfigured}
              onClick={() => {
                if (testVoice.state.phase === 'recording') {
                  void testVoice.stop();
                } else if (testVoice.state.phase !== 'idle' && testVoice.state.phase !== 'error') {
                  testVoice.cancel();
                } else {
                  void testVoice.start();
                }
              }}
              data-testid="speech-test-mic-btn"
            >
              <StudioMicIcon className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{testVoice.state.phase === 'recording' ? 'Stop & Insert' : 'Test Microphone'}</span>
            </Button>
          </div>
        </div>

        {testVoice.state.phase !== 'idle' && (
          <VoiceInputPill
            state={testVoice.state}
            providers={testVoice.providers}
            selectedProvider={testVoice.selectedProvider}
            onSelectProvider={testVoice.setSelectedProvider}
            levelBus={testVoice.levelBus}
            onStop={() => void testVoice.stop()}
            onCancel={testVoice.cancel}
            onRetry={() => void testVoice.start()}
            onAcceptCloudFallback={(mode) => void testVoice.acceptCloudFallback(mode)}
          />
        )}

        {fileError && (
          <div
            role="alert"
            className="rounded-lg border border-error-border bg-error-tint px-3 py-2.5 text-[12px] text-signal-error space-y-2"
          >
            <div>{fileError}</div>
            {fileFallbackSuggestion && (
              <div
                data-testid="speech-test-cloud-fallback-prompt"
                className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-error-border/60 text-foreground"
              >
                <span className="text-[11.5px]">
                  Switch to <strong>{fileFallbackSuggestion.suggestedLabel}</strong>
                  {fileFallbackSuggestion.suggestedKind === 'local' ? ' (local)' : ''} and retry
                  this file?
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <Button
                    type="button"
                    size="xs"
                    onClick={() => void handleAcceptTestFileCloudFallback('always')}
                    data-testid="speech-test-fallback-always-btn"
                  >
                    Use &amp; Remember
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => void handleAcceptTestFileCloudFallback('once')}
                    data-testid="speech-test-fallback-once-btn"
                  >
                    Use Once
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

        <textarea
          rows={3}
          value={testTranscript}
          onChange={(e) => setTestTranscript(e.target.value)}
          placeholder={
            anyConfigured
              ? 'Click “Test Microphone” or upload an audio file to see live transcription here…'
              : 'Install a local model or save a cloud API key above to run a live test…'
          }
          aria-label="Speech test transcript output"
          data-testid="speech-test-transcript-output"
          className="w-full rounded-lg border border-input bg-desk/50 px-3 py-2 text-[13px] text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        />

        {fileResult && (
          <div
            data-testid="speech-test-file-result-meta"
            className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-muted-foreground"
          >
            <span className="flex flex-wrap items-center gap-2">
              <span>
                Engine: <strong className="text-foreground">{fileResult.provider}</strong> ({fileResult.model})
                {fileResult.fileName ? ` · File: ${fileResult.fileName}` : ''}
              </span>
              {fileResult.fallbackUsed && (
                <span className="px-1.5 py-0.5 rounded bg-done-tint border border-done-border text-signal-done text-[10px]">
                  Fallback from {fileResult.fallbackFrom}
                </span>
              )}
            </span>
            <span className="tabular-nums">{fileResult.durationMs} ms</span>
          </div>
        )}
      </section>
    </div>
  );
});
