/**
 * Runtime typography preferences and font availability probing for Council.
 */

export const DEFAULT_SANS_FONT_STACK =
  '"Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';

export const DEFAULT_SERIF_FONT_STACK =
  '"Fraunces", Georgia, Cambria, "Times New Roman", serif';

export const DEFAULT_CODE_FONT_STACK =
  '"JetBrains Mono", "SF Mono", "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace';

export const TYPOGRAPHY_STORAGE_KEY = 'council:typography:v1';

export const DEFAULT_INTERFACE_FONT_SIZE = 14;
export const MIN_INTERFACE_FONT_SIZE = 12;
export const MAX_INTERFACE_FONT_SIZE = 18;

export const DEFAULT_PROMPT_FONT_SIZE = 14;
export const MIN_PROMPT_FONT_SIZE = 12;
export const MAX_PROMPT_FONT_SIZE = 20;

export const DEFAULT_CODE_FONT_SIZE = 13;
export const MIN_CODE_FONT_SIZE = 11;
export const MAX_CODE_FONT_SIZE = 18;

export interface AppearanceFontPreferences {
  readonly sans: string;
  readonly serif: string;
  readonly code: string;
  readonly composer: string;
  readonly sizeInterface: number;
  readonly sizePrompt: number;
  readonly sizeCode: number;
  readonly smoothing: boolean;
  readonly separate: boolean;
}

export const DEFAULT_APPEARANCE_FONT_PREFERENCES: AppearanceFontPreferences = {
  sans: '',
  serif: '',
  code: '',
  composer: '',
  sizeInterface: DEFAULT_INTERFACE_FONT_SIZE,
  sizePrompt: DEFAULT_PROMPT_FONT_SIZE,
  sizeCode: DEFAULT_CODE_FONT_SIZE,
  smoothing: true,
  separate: false,
};

function quoteFontFamilyName(name: string): string {
  const unquoted = name
    .trim()
    .replace(/^['"]+|['"]+$/g, '')
    .replace(/[;{}()\\"'\r\n]/g, '')
    .trim();
  if (unquoted.length === 0) return '';
  if (/^[a-zA-Z][a-zA-Z0-9-]*$/.test(unquoted)) return unquoted;
  return `"${unquoted}"`;
}

function cssFontFamilies(input: string): string | null {
  if (typeof input !== 'string') return null;
  const families = input
    .split(',')
    .map(quoteFontFamilyName)
    .filter((name) => name.length > 0);
  return families.length > 0 ? families.join(', ') : null;
}

export function appearanceFontStack(custom: string, defaultStack: string): string {
  const families = cssFontFamilies(custom);
  return families === null ? defaultStack : `${families}, ${defaultStack}`;
}

function clampFontSize(value: number, minimum: number, maximum: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.round(value)));
}

export function applyAppearanceFontVariables(
  root: HTMLElement,
  preferences: AppearanceFontPreferences,
): void {
  const families: ReadonlyArray<readonly [variable: string, custom: string, fallback: string]> = [
    ['--font-sans', preferences.sans, DEFAULT_SANS_FONT_STACK],
    ['--font-serif', preferences.serif, DEFAULT_SERIF_FONT_STACK],
    ['--font-mono', preferences.code, DEFAULT_CODE_FONT_STACK],
    ['--font-composer', preferences.separate ? preferences.composer : '', 'var(--font-sans)'],
  ];

  for (const [variable, custom, fallback] of families) {
    const list = cssFontFamilies(custom);
    if (list === null) {
      root.style.removeProperty(variable);
    } else {
      root.style.setProperty(variable, `${list}, ${fallback}`);
    }
  }

  root.style.setProperty(
    '--council-font-size-ui',
    `${clampFontSize(
      preferences.sizeInterface,
      MIN_INTERFACE_FONT_SIZE,
      MAX_INTERFACE_FONT_SIZE,
      DEFAULT_INTERFACE_FONT_SIZE,
    )}px`,
  );
  root.style.setProperty(
    '--council-font-size-prompt',
    preferences.separate
      ? `${clampFontSize(
          preferences.sizePrompt,
          MIN_PROMPT_FONT_SIZE,
          MAX_PROMPT_FONT_SIZE,
          DEFAULT_PROMPT_FONT_SIZE,
        )}px`
      : 'inherit',
  );
  const codeSize = clampFontSize(
    preferences.sizeCode,
    MIN_CODE_FONT_SIZE,
    MAX_CODE_FONT_SIZE,
    DEFAULT_CODE_FONT_SIZE,
  );
  root.style.setProperty('--council-font-size-code', `${codeSize}px`);

  if (preferences.smoothing) {
    root.style.setProperty('-webkit-font-smoothing', 'antialiased');
  } else {
    root.style.removeProperty('-webkit-font-smoothing');
  }
}

let fontProbeContext: CanvasRenderingContext2D | null | undefined;
const FONT_PROBE_TEXT = 'mmmmmmmmMMWli1O0@# fjord';
const PROBE_FONT_SIZE = 16;

function probeWidth(fontList: string, text = FONT_PROBE_TEXT): number | null {
  if (typeof document === 'undefined') return null;
  if (fontProbeContext === undefined) {
    fontProbeContext = document.createElement('canvas').getContext('2d');
  }
  if (fontProbeContext === null) return null;
  fontProbeContext.font = `${PROBE_FONT_SIZE}px ${fontList}`;
  return fontProbeContext.measureText(text).width;
}

export function isFontFamilyAvailable(family: string): boolean {
  const families = cssFontFamilies(family);
  if (families === null) return false;
  if (/^(system-ui|sans-serif|serif|monospace|ui-monospace)$/i.test(families)) return true;
  try {
    for (const generic of ['monospace', 'serif', 'sans-serif']) {
      const baseline = probeWidth(generic);
      const candidate = probeWidth(`${families}, ${generic}`);
      if (baseline === null || candidate === null) return false;
      if (candidate !== baseline) return true;
    }
    return false;
  } catch {
    return false;
  }
}

const MONOSPACE_PROBE_GLYPHS = ['i', 'M', 'W', '0', '@', '#', '.', ' '] as const;

export function isMonospaceFamily(family: string): boolean {
  const families = cssFontFamilies(family);
  if (families === null || typeof document === 'undefined') return true;
  try {
    if (fontProbeContext === undefined) {
      fontProbeContext = document.createElement('canvas').getContext('2d');
    }
    if (fontProbeContext === null) return true;
    fontProbeContext.font = `normal 400 32px ${families}, monospace`;
    const widths = MONOSPACE_PROBE_GLYPHS.map((g) => fontProbeContext!.measureText(g).width);
    const ref = widths[0];
    if (ref === undefined || ref <= 0) return true;
    return widths.every((w) => Math.abs(w - ref) < 0.01);
  } catch {
    return true;
  }
}
