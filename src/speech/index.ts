export {
  PcmResampler,
  TARGET_RATE,
  FIR_TAPS,
  HISTORY_SIZE,
  PHASES,
  float32ToInt16Pcm,
} from './pcmResampler';
export {
  createBrowserPcmCapture,
  type BrowserPcmCaptureCallbacks,
  type BrowserPcmCaptureController,
} from './browserPcmCapture';
export {
  DEFAULT_SPEECH_PROVIDERS,
  SPEECH_WS_PATH,
  defaultSpeechWsUrl,
  fetchSpeechProviders,
  openSpeechWsStream,
  transcribeAudioFallback,
  type SpeechProviderId,
  type SpeechProviderInfo,
  type SpeechProvidersResponse,
  type SpeechServerMessage,
  type SpeechSocketLike,
  type SpeechStreamHandle,
  type SpeechWsFactory,
} from './speechWsClient';
export {
  IDLE_VOICE_STATE,
  VoiceInputController,
  resolveTranscriptCommit,
  voiceInputBlocksSubmission,
  type VoiceDraftSnapshot,
  type VoiceInputControllerDependencies,
  type VoiceInputErrorCode,
  type VoiceInputPhase,
  type VoiceInputState,
} from './voiceInputController';
export {
  HOLD_THRESHOLD_MS,
  VOICE_SHORTCUT_MODE_STORAGE_KEY,
  isDictationChord,
  loadSavedVoiceShortcutMode,
  shouldFinishDictationOnRelease,
  useDictationShortcut,
  type UseDictationShortcutOptions,
  type VoiceShortcutMode,
} from './useDictationShortcut';
export {
  SPEECH_PROVIDER_STORAGE_KEY,
  backgroundVoiceInput,
  createVoiceLevelBus,
  useVoiceInputSession,
  type UseVoiceInputSessionOptions,
  type VoiceInputSessionHandle,
  type VoiceLevelBus,
} from './voiceInputSession';
