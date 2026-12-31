import path from 'node:path';
import type { LocalSpeechProviderId } from './types';

export interface TinyAsrLanguagePack {
  readonly id: string;
  readonly label: string;
  readonly languages: ReadonlyArray<string>;
  readonly languageNames: ReadonlyArray<string>;
  readonly filename: string;
  readonly sizeMb: number;
  readonly featured?: boolean;
}

export const TINYASR_REPO_ID = 'TelegramMessenger/TinyASR';
export const TINYASR_WASM_URL =
  'https://raw.githubusercontent.com/dkaraush/tinyasr/main/web/tinyasr.wasm';
export const TINYASR_HF_BASE =
  'https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models';
export const TINYASR_VAD_FILENAME = 'silero_vad.onnx.gz';
export const TINYASR_PARA_FILENAME = 'tinypar.tpar.gz';
export const TINYASR_DEFAULT_PACK_ID = 'en-ru-uk';

export const COHERE_NANO_REPO_ID = 'onnx-community/cohere-transcribe-2.0-nano-ONNX';
export const COHERE_NANO_LANGUAGES: ReadonlyArray<{ readonly code: string; readonly name: string }> = [
  { code: 'en', name: 'English' },
  { code: 'ar', name: 'Arabic' },
  { code: 'zh', name: 'Chinese' },
  { code: 'nl', name: 'Dutch' },
  { code: 'fr', name: 'French' },
  { code: 'de', name: 'German' },
  { code: 'el', name: 'Greek' },
  { code: 'it', name: 'Italian' },
  { code: 'ja', name: 'Japanese' },
  { code: 'ko', name: 'Korean' },
  { code: 'pl', name: 'Polish' },
  { code: 'pt', name: 'Portuguese' },
  { code: 'es', name: 'Spanish' },
  { code: 'vi', name: 'Vietnamese' },
];

export const TINYASR_LANGUAGE_PACKS: ReadonlyArray<TinyAsrLanguagePack> = [
  {
    id: 'en-ru-uk',
    label: 'English · Russian · Ukrainian',
    languages: ['en', 'ru', 'uk'],
    languageNames: ['English', 'Russian', 'Ukrainian'],
    filename: 'en-ru-uk.tzf.gz',
    sizeMb: 31.9,
    featured: true,
  },
  {
    id: 'en-es-it-pt',
    label: 'English · Spanish · Italian · Portuguese',
    languages: ['en', 'es', 'it', 'pt'],
    languageNames: ['English', 'Spanish', 'Italian', 'Portuguese'],
    filename: 'en-es-it-pt.tzf.gz',
    sizeMb: 30.7,
    featured: true,
  },
  {
    id: 'hi-mr-ur',
    label: 'Hindi · Marathi · Urdu',
    languages: ['hi', 'mr', 'ur'],
    languageNames: ['Hindi', 'Marathi', 'Urdu'],
    filename: 'hi-mr-ur.tzf.gz',
    sizeMb: 30.4,
    featured: true,
  },
  {
    id: 'fr-de',
    label: 'French · German',
    languages: ['fr', 'de'],
    languageNames: ['French', 'German'],
    filename: 'fr-de.tzf.gz',
    sizeMb: 30.8,
    featured: true,
  },
  {
    id: 'ar',
    label: 'Arabic',
    languages: ['ar'],
    languageNames: ['Arabic'],
    filename: 'ar.tzf.gz',
    sizeMb: 29.8,
    featured: true,
  },
  {
    id: 'zh',
    label: 'Chinese (Mandarin)',
    languages: ['zh'],
    languageNames: ['Chinese'],
    filename: 'zh.tzf.gz',
    sizeMb: 35.5,
    featured: true,
  },
  {
    id: 'ja',
    label: 'Japanese',
    languages: ['ja'],
    languageNames: ['Japanese'],
    filename: 'ja.tzf.gz',
    sizeMb: 37.0,
    featured: true,
  },
  {
    id: 'ko',
    label: 'Korean',
    languages: ['ko'],
    languageNames: ['Korean'],
    filename: 'ko.tzf.gz',
    sizeMb: 36.0,
    featured: true,
  },
  {
    id: 'ta-te-kn-ml',
    label: 'Tamil · Telugu · Kannada · Malayalam',
    languages: ['ta', 'te', 'kn', 'ml'],
    languageNames: ['Tamil', 'Telugu', 'Kannada', 'Malayalam'],
    filename: 'ta-te-kn-ml.tzf.gz',
    sizeMb: 37.0,
  },
  {
    id: 'gu-bn-pa-si-or-as',
    label: 'Gujarati · Bengali · Punjabi · Sinhala · Odia · Assamese',
    languages: ['gu', 'bn', 'pa', 'si', 'or', 'as'],
    languageNames: ['Gujarati', 'Bengali', 'Punjabi', 'Sinhala', 'Odia', 'Assamese'],
    filename: 'gu-bn-pa-si-or-as.tzf.gz',
    sizeMb: 36.5,
  },
  {
    id: 'bn',
    label: 'Bengali (Dedicated)',
    languages: ['bn'],
    languageNames: ['Bengali'],
    filename: 'bn.tzf.gz',
    sizeMb: 34.2,
  },
  {
    id: 'nl-sv-no-da-is-af',
    label: 'Dutch · Swedish · Norwegian · Danish · Icelandic · Afrikaans',
    languages: ['nl', 'sv', 'nb', 'nn', 'da', 'is', 'af'],
    languageNames: ['Dutch', 'Swedish', 'Norwegian', 'Danish', 'Icelandic', 'Afrikaans'],
    filename: 'nl-sv-no-da-is-af.tzf.gz',
    sizeMb: 36.5,
  },
  {
    id: 'pl-cs-sk',
    label: 'Polish · Czech · Slovak',
    languages: ['pl', 'cs', 'sk'],
    languageNames: ['Polish', 'Czech', 'Slovak'],
    filename: 'pl-cs-sk.tzf.gz',
    sizeMb: 30.3,
  },
  {
    id: 'bg-sr-hr-bs-sl-mk',
    label: 'Bulgarian · Serbian · Croatian · Bosnian · Slovenian · Macedonian',
    languages: ['bg', 'sr', 'hr', 'bs', 'sl', 'mk'],
    languageNames: ['Bulgarian', 'Serbian', 'Croatian', 'Bosnian', 'Slovenian', 'Macedonian'],
    filename: 'bg-sr-hr-bs-sl-mk.tzf.gz',
    sizeMb: 35.1,
  },
  {
    id: 'tr-az',
    label: 'Turkish · Azerbaijani',
    languages: ['tr', 'az'],
    languageNames: ['Turkish', 'Azerbaijani'],
    filename: 'tr-az.tzf.gz',
    sizeMb: 29.9,
  },
  {
    id: 'id-ms',
    label: 'Indonesian · Malay',
    languages: ['id', 'ms'],
    languageNames: ['Indonesian', 'Malay'],
    filename: 'id-ms.tzf.gz',
    sizeMb: 29.9,
  },
  {
    id: 'vi',
    label: 'Vietnamese',
    languages: ['vi'],
    languageNames: ['Vietnamese'],
    filename: 'vi.tzf.gz',
    sizeMb: 35.1,
  },
  {
    id: 'th-lo',
    label: 'Thai · Lao',
    languages: ['th', 'lo'],
    languageNames: ['Thai', 'Lao'],
    filename: 'th-lo.tzf.gz',
    sizeMb: 35.1,
  },
  {
    id: 'yue',
    label: 'Cantonese',
    languages: ['yue'],
    languageNames: ['Cantonese'],
    filename: 'yue.tzf.gz',
    sizeMb: 37.9,
  },
  {
    id: 'he',
    label: 'Hebrew',
    languages: ['he'],
    languageNames: ['Hebrew'],
    filename: 'he.tzf.gz',
    sizeMb: 36.0,
  },
  {
    id: 'fa',
    label: 'Persian (Farsi)',
    languages: ['fa'],
    languageNames: ['Persian'],
    filename: 'fa.tzf.gz',
    sizeMb: 34.2,
  },
  {
    id: 'en-fa',
    label: 'English · Persian',
    languages: ['en', 'fa'],
    languageNames: ['English', 'Persian'],
    filename: 'en-fa.tzf.gz',
    sizeMb: 28.7,
  },
  {
    id: 'el',
    label: 'Greek',
    languages: ['el'],
    languageNames: ['Greek'],
    filename: 'el.tzf.gz',
    sizeMb: 34.2,
  },
  {
    id: 'hu-fi-et',
    label: 'Hungarian · Finnish · Estonian',
    languages: ['hu', 'fi', 'et'],
    languageNames: ['Hungarian', 'Finnish', 'Estonian'],
    filename: 'hu-fi-et.tzf.gz',
    sizeMb: 36.0,
  },
  {
    id: 'ro-sq',
    label: 'Romanian · Albanian',
    languages: ['ro', 'sq'],
    languageNames: ['Romanian', 'Albanian'],
    filename: 'ro-sq.tzf.gz',
    sizeMb: 35.1,
  },
  {
    id: 'lt-lv',
    label: 'Lithuanian · Latvian',
    languages: ['lt', 'lv'],
    languageNames: ['Lithuanian', 'Latvian'],
    filename: 'lt-lv.tzf.gz',
    sizeMb: 35.1,
  },
  {
    id: 'ka-hy',
    label: 'Georgian · Armenian',
    languages: ['ka', 'hy'],
    languageNames: ['Georgian', 'Armenian'],
    filename: 'ka-hy.tzf.gz',
    sizeMb: 35.1,
  },
  {
    id: 'kk-ky',
    label: 'Kazakh · Kyrgyz',
    languages: ['kk', 'ky'],
    languageNames: ['Kazakh', 'Kyrgyz'],
    filename: 'kk-ky.tzf.gz',
    sizeMb: 36.0,
  },
  {
    id: 'uz',
    label: 'Uzbek',
    languages: ['uz'],
    languageNames: ['Uzbek'],
    filename: 'uz.tzf.gz',
    sizeMb: 32.6,
  },
  {
    id: 'be',
    label: 'Belarusian',
    languages: ['be'],
    languageNames: ['Belarusian'],
    filename: 'be.tzf.gz',
    sizeMb: 35.1,
  },
  {
    id: 'tt-ba',
    label: 'Tatar · Bashkir',
    languages: ['tt', 'ba'],
    languageNames: ['Tatar', 'Bashkir'],
    filename: 'tt-ba.tzf.gz',
    sizeMb: 36.0,
  },
  {
    id: 'tk',
    label: 'Turkmen',
    languages: ['tk'],
    languageNames: ['Turkmen'],
    filename: 'tk.tzf.gz',
    sizeMb: 35.1,
  },
  {
    id: 'tg',
    label: 'Tajik',
    languages: ['tg'],
    languageNames: ['Tajik'],
    filename: 'tg.tzf.gz',
    sizeMb: 35.0,
  },
  {
    id: 'mn',
    label: 'Mongolian',
    languages: ['mn'],
    languageNames: ['Mongolian'],
    filename: 'mn.tzf.gz',
    sizeMb: 35.0,
  },
  {
    id: 'my',
    label: 'Burmese',
    languages: ['my'],
    languageNames: ['Burmese'],
    filename: 'my.tzf.gz',
    sizeMb: 34.2,
  },
  {
    id: 'en-km',
    label: 'English · Khmer',
    languages: ['en', 'km'],
    languageNames: ['English', 'Khmer'],
    filename: 'en-km.tzf.gz',
    sizeMb: 28.7,
  },
  {
    id: 'am',
    label: 'Amharic',
    languages: ['am'],
    languageNames: ['Amharic'],
    filename: 'am.tzf.gz',
    sizeMb: 35.0,
  },
  {
    id: 'ku',
    label: 'Kurdish',
    languages: ['ku'],
    languageNames: ['Kurdish'],
    filename: 'ku.tzf.gz',
    sizeMb: 35.1,
  },
];

export interface LocalModelMetadata {
  readonly id: LocalSpeechProviderId;
  readonly name: string;
  readonly vendor: string;
  readonly tagline: string;
  readonly recommendedFor: string;
  readonly sizeLabel: string;
  readonly paramsLabel: string;
  readonly languagesCount: number;
  readonly supportsWordStreaming: boolean;
  readonly supportsFileUpload: boolean;
  readonly license: string;
  readonly repoId: string;
}

export const LOCAL_SPEECH_MODEL_CATALOG: Readonly<Record<LocalSpeechProviderId, LocalModelMetadata>> = {
  'local-tinyasr': {
    id: 'local-tinyasr',
    name: 'Telegram TinyASR',
    vendor: 'Telegram',
    tagline: 'Ultra-lightweight INT4 Zipformer running on any CPU with live word streaming & audio file transcription.',
    recommendedFor: 'Recommended · Runs on every CPU',
    sizeLabel: '~34 MB',
    paramsLabel: 'INT4 Zipformer',
    languagesCount: 74,
    supportsWordStreaming: true,
    supportsFileUpload: true,
    license: 'Apache 2.0',
    repoId: TINYASR_REPO_ID,
  },
  'local-cohere-nano': {
    id: 'local-cohere-nano',
    name: 'Cohere Transcribe 2.0 Nano',
    vendor: 'Cohere Labs',
    tagline: 'Higher-accuracy 450M-parameter multilingual ONNX model with automatic language detection & clean transcripts.',
    recommendedFor: 'Higher Accuracy · Modern Laptop',
    sizeLabel: '~370 MB (q4f16)',
    paramsLabel: '450M params',
    languagesCount: 14,
    supportsWordStreaming: false,
    supportsFileUpload: true,
    license: 'Apache 2.0',
    repoId: COHERE_NANO_REPO_ID,
  },
};

const PACK_BY_ID = new Map<string, TinyAsrLanguagePack>(
  TINYASR_LANGUAGE_PACKS.map((p) => [p.id, p]),
);

export function getTinyAsrPackById(packId: string | undefined): TinyAsrLanguagePack | undefined {
  if (!packId) return undefined;
  return PACK_BY_ID.get(packId.trim().toLowerCase());
}

/**
 * Resolves the best TinyASR language pack for a requested language code (e.g. 'en', 'hi', 'ru')
 * preferring an already-installed pack if one supports that language.
 */
export function resolveTinyAsrPackForLanguage(
  language: string | undefined,
  installedPacks: ReadonlyArray<string>,
  preferredPackId: string = TINYASR_DEFAULT_PACK_ID,
): { packId: string; langCode: string } {
  const cleanLang = (language ?? '').trim().toLowerCase().split(/[-_]/, 1)[0] ?? '';

  // If a specific language was requested (not auto), prefer an installed pack supporting it.
  if (cleanLang && cleanLang !== 'auto') {
    for (const pid of installedPacks) {
      const pack = PACK_BY_ID.get(pid);
      if (pack && pack.languages.includes(cleanLang)) {
        return { packId: pack.id, langCode: cleanLang };
      }
    }
  }

  // Otherwise try the user's preferred pack if installed.
  const pref = PACK_BY_ID.get(preferredPackId);
  if (pref && installedPacks.includes(pref.id)) {
    const langCode =
      cleanLang && cleanLang !== 'auto' && pref.languages.includes(cleanLang)
        ? cleanLang
        : pref.languages[0] ?? 'en';
    return { packId: pref.id, langCode };
  }

  // Otherwise pick the first installed pack.
  for (const pid of installedPacks) {
    const pack = PACK_BY_ID.get(pid);
    if (pack) {
      return { packId: pack.id, langCode: pack.languages[0] ?? 'en' };
    }
  }

  const fallback = PACK_BY_ID.get(TINYASR_DEFAULT_PACK_ID)!;
  return { packId: fallback.id, langCode: fallback.languages[0] ?? 'en' };
}

export function getTinyAsrPackDownloadUrl(pack: TinyAsrLanguagePack): string {
  return `${TINYASR_HF_BASE}/${pack.filename}`;
}

export function getTinyAsrVadDownloadUrl(): string {
  return `${TINYASR_HF_BASE}/${TINYASR_VAD_FILENAME}`;
}

export function getTinyAsrParaDownloadUrl(): string {
  return `${TINYASR_HF_BASE}/${TINYASR_PARA_FILENAME}`;
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * Verifies a resolved path stays strictly confined inside `baseDir` (path traversal protection).
 */
export function assertSafeSpeechModelPath(baseDir: string, ...segments: string[]): string {
  const root = path.resolve(baseDir);
  const resolved = path.resolve(root, ...segments);
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep;
  if (resolved !== root && !resolved.startsWith(rootWithSep)) {
    throw new Error('Invalid speech model path outside cache directory.');
  }
  return resolved;
}
