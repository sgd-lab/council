/**
 * Runtime palette engine for Council Research Studio.
 * Preserves editorial `light`, `sepia`, and `dark` built-in themes and supports
 * custom theme import/export, OKLCH contrast checks, and sanitized custom CSS overrides.
 */

import { applyCouncilTheme, type CouncilTheme } from '../design/theme';
import { applyThemeCss, themeCssLoadsRemoteFiles } from './themeCss';

export type ThemeAppearance = 'light' | 'dark';
export type BuiltInThemeId = CouncilTheme; // 'light' | 'sepia' | 'dark'

export const THEME_FILE_VERSION = 1;
export const CUSTOM_THEMES_STORAGE_KEY = 'council:themes:v1';
export const ACTIVE_THEME_ID_STORAGE_KEY = 'council:active-theme-id:v1';
export const CUSTOM_THEME_CSS_STORAGE_KEY = 'council:theme-css:v1';

export const THEME_COLOR_ROLES = [
  'desk',
  'paper',
  'recessed',
  'elevated',
  'ink',
  'inkSecondary',
  'inkMuted',
  'inkFaint',
  'hairline',
  'hairlineStrong',
  'accent',
  'accentBright',
  'accentTint',
  'signalActive',
  'signalDone',
  'signalWarn',
  'signalError',
] as const;

export type ThemeColorRole = (typeof THEME_COLOR_ROLES)[number];
export type ThemeColors = Record<ThemeColorRole, string>;

export interface ThemeDefinition {
  readonly id: string;
  readonly label: string;
  readonly folioName?: string;
  readonly appearance: ThemeAppearance;
  readonly colors: ThemeColors;
  readonly css?: string;
  readonly builtIn?: boolean;
}

export interface ThemeFile {
  readonly version: typeof THEME_FILE_VERSION;
  readonly id: string;
  readonly label: string;
  readonly appearance: ThemeAppearance;
  readonly colors: Partial<ThemeColors>;
  readonly css?: string;
}

const ROLE_TO_CSS_VAR: Readonly<Record<ThemeColorRole, string>> = {
  desk: '--c-desk',
  paper: '--c-paper',
  recessed: '--c-recessed',
  elevated: '--c-elevated',
  ink: '--c-ink',
  inkSecondary: '--c-ink-secondary',
  inkMuted: '--c-ink-muted',
  inkFaint: '--c-ink-faint',
  hairline: '--c-hairline',
  hairlineStrong: '--c-hairline-strong',
  accent: '--c-accent',
  accentBright: '--c-accent-bright',
  accentTint: '--c-accent-tint',
  signalActive: '--c-signal-active',
  signalDone: '--c-signal-done',
  signalWarn: '--c-signal-warn',
  signalError: '--c-signal-error',
};

export const COUNCIL_LIGHT_THEME: ThemeDefinition = {
  id: 'light',
  label: 'Light',
  folioName: 'Alabaster Paper',
  appearance: 'light',
  builtIn: true,
  colors: {
    desk: '#F4F2EC',
    paper: '#FCFBF8',
    recessed: '#EAE6DC',
    elevated: '#FFFFFF',
    ink: '#12171D',
    inkSecondary: '#3A434F',
    inkMuted: '#545D6B',
    inkFaint: '#636C7A',
    hairline: '#DDD8CC',
    hairlineStrong: '#C5BEB0',
    accent: '#164E63',
    accentBright: '#0E7490',
    accentTint: '#E0F2F5',
    signalActive: '#B93D0B',
    signalDone: '#147437',
    signalWarn: '#9A4607',
    signalError: '#B91C1C',
  },
};

export const COUNCIL_SEPIA_THEME: ThemeDefinition = {
  id: 'sepia',
  label: 'Sepia',
  folioName: 'Archival Folio',
  appearance: 'light',
  builtIn: true,
  colors: {
    desk: '#EFE9DC',
    paper: '#F8F4EA',
    recessed: '#E3DAC8',
    elevated: '#FCF9F2',
    ink: '#1E1915',
    inkSecondary: '#433A32',
    inkMuted: '#5B5147',
    inkFaint: '#6E6357',
    hairline: '#D7CCB8',
    hairlineStrong: '#BEB098',
    accent: '#9A3412',
    accentBright: '#C2410C',
    accentTint: '#F9E7DD',
    signalActive: '#9A3412',
    signalDone: '#166534',
    signalWarn: '#895205',
    signalError: '#991B1B',
  },
};

export const COUNCIL_DARK_THEME: ThemeDefinition = {
  id: 'dark',
  label: 'Dark',
  folioName: 'Obsidian Telemetry',
  appearance: 'dark',
  builtIn: true,
  colors: {
    desk: '#0C0E12',
    paper: '#131720',
    recessed: '#1B212E',
    elevated: '#202736',
    ink: '#EDEAE2',
    inkSecondary: '#BDC4D0',
    inkMuted: '#8B96A6',
    inkFaint: '#7E899B',
    hairline: '#232A38',
    hairlineStrong: '#353F52',
    accent: '#38BDF8',
    accentBright: '#7DD3FC',
    accentTint: '#13293A',
    signalActive: '#FB923C',
    signalDone: '#4ADE80',
    signalWarn: '#FBBF24',
    signalError: '#F87171',
  },
};

export const BUILT_IN_THEMES: ReadonlyArray<ThemeDefinition> = [
  COUNCIL_LIGHT_THEME,
  COUNCIL_SEPIA_THEME,
  COUNCIL_DARK_THEME,
];

export const RESERVED_THEME_IDS: ReadonlySet<string> = new Set(['light', 'sepia', 'dark']);

export interface ThemeRgbColor {
  readonly r: number; // 0..1
  readonly g: number; // 0..1
  readonly b: number; // 0..1
}

export function isThemeColor(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return (
    /^#[0-9a-fA-F]{6}$/.test(trimmed) ||
    /^#[0-9a-fA-F]{3}$/.test(trimmed) ||
    /^rgba?\([\d.,\s/%]+\)$/.test(trimmed) ||
    /^oklch\([\d.,\s/%deg]+\)$/.test(trimmed)
  );
}

export function parseHexColor(input: string): ThemeRgbColor | null {
  const trimmed = input.trim();
  const short = /^#([0-9a-fA-F]{3})$/.exec(trimmed);
  if (short) {
    const [r, g, b] = short[1]!.split('').map((c) => Number.parseInt(c + c, 16) / 255);
    return { r: r!, g: g!, b: b! };
  }
  const full = /^#([0-9a-fA-F]{6})$/.exec(trimmed);
  if (full) {
    const hex = full[1]!;
    return {
      r: Number.parseInt(hex.slice(0, 2), 16) / 255,
      g: Number.parseInt(hex.slice(2, 4), 16) / 255,
      b: Number.parseInt(hex.slice(4, 6), 16) / 255,
    };
  }
  return null;
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function themeRelativeLuminance(rgb: ThemeRgbColor): number {
  return 0.2126 * srgbToLinear(rgb.r) + 0.7152 * srgbToLinear(rgb.g) + 0.0722 * srgbToLinear(rgb.b);
}

export function themeContrastRatio(fgHex: string, bgHex: string): number {
  const fg = parseHexColor(fgHex);
  const bg = parseHexColor(bgHex);
  if (!fg || !bg) return 1;
  const l1 = themeRelativeLuminance(fg);
  const l2 = themeRelativeLuminance(bg);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

export function isThemeId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{1,62}$/.test(value);
}

export function themeIdFromName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  if (!slug || RESERVED_THEME_IDS.has(slug)) {
    return `${slug || 'custom'}-theme`;
  }
  return slug;
}

export function getDefaultThemeColors(appearance: ThemeAppearance): ThemeColors {
  return appearance === 'dark' ? { ...COUNCIL_DARK_THEME.colors } : { ...COUNCIL_LIGHT_THEME.colors };
}

export interface ParsedThemeImportResult {
  readonly ok: true;
  readonly theme: ThemeDefinition;
  readonly hasBlockedRemoteCss: boolean;
}

export interface ParsedThemeImportError {
  readonly ok: false;
  readonly error: string;
}

/** Validates and parses a custom Council theme JSON payload. */
export function parseThemeFile(
  raw: string | Record<string, unknown>,
): ParsedThemeImportResult | ParsedThemeImportError {
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      return { ok: false, error: 'Theme file is not valid JSON.' };
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, error: 'Theme file must be a JSON object.' };
  }
  const rec = obj as Record<string, unknown>;
  const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : '';
  if (!label || label.length > 64) {
    return { ok: false, error: 'Theme requires a label (1–64 characters).' };
  }
  const appearance: ThemeAppearance = rec.appearance === 'dark' ? 'dark' : 'light';
  const rawId = typeof rec.id === 'string' && isThemeId(rec.id) ? rec.id : themeIdFromName(label);
  const id = RESERVED_THEME_IDS.has(rawId) ? `${rawId}-custom` : rawId;

  const base = getDefaultThemeColors(appearance);
  const overrides: Partial<ThemeColors> = {};
  if (rec.colors && typeof rec.colors === 'object' && !Array.isArray(rec.colors)) {
    for (const role of THEME_COLOR_ROLES) {
      const value = (rec.colors as Record<string, unknown>)[role];
      if (isThemeColor(value)) {
        overrides[role] = value.trim();
      }
    }
  }

  const css = typeof rec.css === 'string' && rec.css.length <= 100_000 ? rec.css : undefined;
  const hasBlockedRemoteCss = Boolean(css && themeCssLoadsRemoteFiles(css));

  return {
    ok: true,
    theme: {
      id,
      label,
      appearance,
      colors: { ...base, ...overrides },
      ...(css ? { css } : {}),
      builtIn: false,
    },
    hasBlockedRemoteCss,
  };
}

export function loadCustomThemes(): ThemeDefinition[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(CUSTOM_THEMES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const results: ThemeDefinition[] = [];
    for (const item of parsed) {
      if (item && typeof item === 'object') {
        const res = parseThemeFile(item as Record<string, unknown>);
        if (res.ok && !results.some((t) => t.id === res.theme.id)) {
          results.push(res.theme);
        }
      }
    }
    return results;
  } catch {
    return [];
  }
}

export function saveCustomThemes(themes: ReadonlyArray<ThemeDefinition>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      CUSTOM_THEMES_STORAGE_KEY,
      JSON.stringify(themes.filter((t) => !t.builtIn)),
    );
  } catch {
    // Ignore quota errors cleanly.
  }
}

export function getAllThemes(customThemes: ReadonlyArray<ThemeDefinition> = []): ThemeDefinition[] {
  return [...BUILT_IN_THEMES, ...customThemes.filter((t) => !RESERVED_THEME_IDS.has(t.id))];
}

/**
 * Applies either a built-in editorial theme (`light` / `sepia` / `dark`) or a custom theme's
 * palette overrides plus sanitized custom CSS via CSSOM `CSSStyleSheet`.
 */
export function applyPaletteTheme(
  theme: ThemeDefinition | CouncilTheme,
  customCssOverride?: string,
): void {
  if (typeof theme === 'string') {
    applyCouncilTheme(theme);
    if (typeof document !== 'undefined') {
      const root = document.documentElement;
      root.removeAttribute('data-council-theme-id');
      for (const cssVar of Object.values(ROLE_TO_CSS_VAR)) {
        root.style.removeProperty(cssVar);
      }
    }
    applyThemeCss(customCssOverride ?? '');
    return;
  }

  const baseTheme: CouncilTheme =
    theme.id === 'sepia' ? 'sepia' : theme.appearance === 'dark' ? 'dark' : 'light';
  applyCouncilTheme(baseTheme);

  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.setAttribute('data-council-theme-id', theme.id);
    if (theme.builtIn) {
      for (const cssVar of Object.values(ROLE_TO_CSS_VAR)) {
        root.style.removeProperty(cssVar);
      }
    } else {
      for (const role of THEME_COLOR_ROLES) {
        const cssVar = ROLE_TO_CSS_VAR[role];
        const value = theme.colors[role];
        if (value) root.style.setProperty(cssVar, value);
      }
    }
  }

  const combinedCss = [theme.css ?? '', customCssOverride ?? ''].filter(Boolean).join('\n');
  applyThemeCss(combinedCss);
}

export function exportThemeFile(theme: ThemeDefinition): ThemeFile {
  return {
    version: THEME_FILE_VERSION,
    id: theme.id,
    label: theme.label,
    appearance: theme.appearance,
    colors: { ...theme.colors },
    ...(theme.css ? { css: theme.css } : {}),
  };
}
