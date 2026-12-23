/**
 * Canonical single-source-of-truth design token & runtime palette engine for Council.
 * Owns all built-in (`light`, `sepia`, `dark`) and custom runtime palettes,
 * semantic CSS variable emission, OKLCH chip contrast solving, and unified storage.
 */

import { applyThemeCss, themeCssLoadsRemoteFiles } from './themeCss';

export type CouncilTheme = 'light' | 'sepia' | 'dark';
export type ThemeAppearance = 'light' | 'dark';
export type BuiltInThemeId = CouncilTheme;

export const THEME_FILE_VERSION = 1;
export const CUSTOM_THEMES_STORAGE_KEY = 'council:themes:v1';
export const LEGACY_THEME_STORAGE_KEY = 'council-theme';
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

export interface ThemeDerivedTokens {
  readonly sidebar: string;
  readonly sidebarRowActive: string;
  readonly sidebarBorder: string;
  readonly message: string;
  readonly primary: string;
  readonly primaryForeground: string;
  readonly destructiveForeground: string;
  readonly doneTint: string;
  readonly doneBorder: string;
  readonly warnTint: string;
  readonly warnBorder: string;
  readonly errorTint: string;
  readonly errorBorder: string;
  readonly highlightCitation: string;
  readonly highlightCitationBorder: string;
  readonly highlightNote: string;
  readonly highlightNoteBorder: string;
  readonly inkSweep: string;
  readonly backdrop: string;
  readonly shadowSm: string;
  readonly shadowMd: string;
  readonly shadowLg: string;
}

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

interface UnifiedThemeStoreV1 {
  readonly version: 1;
  readonly activeThemeId: string;
  readonly customThemes: ThemeDefinition[];
  readonly customCss?: string;
}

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

function linearToSrgb(c: number): number {
  const clamped = Math.max(0, Math.min(1, c));
  return clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
}

export function rgbToHex(rgb: ThemeRgbColor): string {
  const toByte = (v: number) =>
    Math.round(Math.max(0, Math.min(1, v)) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${toByte(rgb.r)}${toByte(rgb.g)}${toByte(rgb.b)}`;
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

/**
 * Converts OKLCH (L in 0..1, C >= 0, H in degrees) to clamped sRGB.
 * Used to guarantee WCAG >= 5:1 contrast for provider and context chips across all themes.
 */
export function oklchToRgb(l: number, c: number, hDeg: number): ThemeRgbColor {
  const hRad = (hDeg * Math.PI) / 180;
  const a = c * Math.cos(hRad);
  const b = c * Math.sin(hRad);

  const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = l - 0.0894841775 * a - 1.291485548 * b;

  const l3 = l_ * l_ * l_;
  const m3 = m_ * m_ * m_;
  const s3 = s_ * s_ * s_;

  const rLin = +4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
  const gLin = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
  const bLin = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3;

  return {
    r: linearToSrgb(rLin),
    g: linearToSrgb(gLin),
    b: linearToSrgb(bLin),
  };
}

export interface SolvedChipPalette {
  readonly bg: string;
  readonly fg: string;
  readonly border: string;
  readonly contrast: number;
}

/**
 * Dynamic OKLCH lightness solver for provider/context chips.
 * Solves foreground lightness on a soft tinted chip background so text contrast
 * always achieves >= minContrast (default 5.0) in light, sepia, and dark themes.
 */
export function solveChipColorOklch(
  hueDeg: number,
  appearance: ThemeAppearance,
  minContrast = 5.0,
): SolvedChipPalette {
  const bgL = appearance === 'dark' ? 0.23 : 0.93;
  const bgC = appearance === 'dark' ? 0.045 : 0.032;
  const borderL = appearance === 'dark' ? 0.36 : 0.80;
  const borderC = appearance === 'dark' ? 0.07 : 0.06;

  const bgHex = rgbToHex(oklchToRgb(bgL, bgC, hueDeg));
  const borderHex = rgbToHex(oklchToRgb(borderL, borderC, hueDeg));

  let lo = appearance === 'dark' ? 0.55 : 0.16;
  let hi = appearance === 'dark' ? 0.96 : 0.58;
  let bestHex = appearance === 'dark' ? '#F5F7FA' : '#111827';
  let bestContrast = themeContrastRatio(bestHex, bgHex);
  const fgC = appearance === 'dark' ? 0.105 : 0.115;

  // Binary search toward the closest lightness that meets minContrast
  for (let i = 0; i < 18; i += 1) {
    const mid = (lo + hi) / 2;
    const candidateHex = rgbToHex(oklchToRgb(mid, fgC, hueDeg));
    const ratio = themeContrastRatio(candidateHex, bgHex);
    if (ratio >= minContrast) {
      bestHex = candidateHex;
      bestContrast = ratio;
      if (appearance === 'dark') {
        hi = mid;
      } else {
        lo = mid;
      }
    } else if (appearance === 'dark') {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  return {
    bg: bgHex,
    fg: bestHex,
    border: borderHex,
    contrast: bestContrast,
  };
}

export function deriveThemeTokens(theme: ThemeDefinition): ThemeDerivedTokens {
  const { colors, appearance, id } = theme;
  const isDark = appearance === 'dark';
  const isSepia = id === 'sepia';

  // Ensure accessible destructive foreground (>= 4.5:1)
  const darkInkRatio = themeContrastRatio(colors.ink, colors.signalError);
  const darkCanvasRatio = themeContrastRatio('#0C0E12', colors.signalError);
  const whiteRatio = themeContrastRatio('#FFFFFF', colors.signalError);
  const destructiveForeground =
    whiteRatio >= Math.max(darkInkRatio, darkCanvasRatio)
      ? '#FFFFFF'
      : darkCanvasRatio >= darkInkRatio
        ? '#0C0E12'
        : colors.ink;

  // Ensure accessible primary foreground
  const primaryFg =
    themeContrastRatio(colors.paper, colors.ink) >= 4.5
      ? colors.paper
      : isDark
        ? '#0C0E12'
        : '#FFFFFF';

  if (isDark) {
    return {
      sidebar: colors.desk,
      sidebarRowActive: colors.elevated,
      sidebarBorder: colors.hairline,
      message: colors.recessed,
      primary: colors.ink,
      primaryForeground: primaryFg,
      destructiveForeground,
      doneTint: '#112A1F',
      doneBorder: '#1E4D36',
      warnTint: '#2B2111',
      warnBorder: '#5C4319',
      errorTint: '#2E1518',
      errorBorder: '#63272E',
      highlightCitation: 'color-mix(in oklab, var(--c-signal-warn) 26%, transparent)',
      highlightCitationBorder: 'color-mix(in oklab, var(--c-signal-warn) 65%, transparent)',
      highlightNote: 'color-mix(in oklab, var(--c-accent) 24%, transparent)',
      highlightNoteBorder: 'color-mix(in oklab, var(--c-accent) 60%, transparent)',
      inkSweep: 'color-mix(in oklab, var(--c-signal-active) 18%, transparent)',
      backdrop: 'rgba(6, 8, 12, 0.72)',
      shadowSm: 'rgba(0, 0, 0, 0.25)',
      shadowMd: 'rgba(0, 0, 0, 0.40)',
      shadowLg: 'rgba(0, 0, 0, 0.60)',
    };
  }

  if (isSepia) {
    return {
      sidebar: colors.desk,
      sidebarRowActive: colors.elevated,
      sidebarBorder: colors.hairline,
      message: colors.recessed,
      primary: colors.ink,
      primaryForeground: primaryFg,
      destructiveForeground,
      doneTint: '#EAF4EC',
      doneBorder: '#B5D7BD',
      warnTint: '#F9EED1',
      warnBorder: '#E2C67E',
      errorTint: '#F9E6E4',
      errorBorder: '#E5B4AF',
      highlightCitation: 'color-mix(in oklab, var(--c-signal-warn) 22%, transparent)',
      highlightCitationBorder: 'color-mix(in oklab, var(--c-signal-warn) 55%, transparent)',
      highlightNote: 'color-mix(in oklab, var(--c-accent) 18%, transparent)',
      highlightNoteBorder: 'color-mix(in oklab, var(--c-accent) 50%, transparent)',
      inkSweep: 'color-mix(in oklab, var(--c-signal-active) 16%, transparent)',
      backdrop: 'rgba(30, 25, 21, 0.48)',
      shadowSm: 'rgba(30, 25, 21, 0.05)',
      shadowMd: 'rgba(30, 25, 21, 0.09)',
      shadowLg: 'rgba(30, 25, 21, 0.18)',
    };
  }

  return {
    sidebar: colors.desk,
    sidebarRowActive: colors.elevated,
    sidebarBorder: colors.hairline,
    message: colors.recessed,
    primary: colors.ink,
    primaryForeground: primaryFg,
    destructiveForeground,
    doneTint: '#ECFDF5',
    doneBorder: '#A7F3D0',
    warnTint: '#FEF3C7',
    warnBorder: '#FCD34D',
    errorTint: '#FEF2F2',
    errorBorder: '#FECACA',
    highlightCitation: 'color-mix(in oklab, var(--c-signal-warn) 22%, transparent)',
    highlightCitationBorder: 'color-mix(in oklab, var(--c-signal-warn) 55%, transparent)',
    highlightNote: 'color-mix(in oklab, var(--c-accent) 18%, transparent)',
    highlightNoteBorder: 'color-mix(in oklab, var(--c-accent) 50%, transparent)',
    inkSweep: 'color-mix(in oklab, var(--c-signal-active) 14%, transparent)',
    backdrop: 'rgba(18, 23, 29, 0.44)',
    shadowSm: 'rgba(18, 23, 29, 0.04)',
    shadowMd: 'rgba(18, 23, 29, 0.08)',
    shadowLg: 'rgba(18, 23, 29, 0.16)',
  };
}

export function buildThemeCssVariables(theme: ThemeDefinition): Record<string, string> {
  const { colors } = theme;
  const derived = deriveThemeTokens(theme);

  return {
    // Canonical semantic tokens (T3 Code contract)
    '--background': colors.desk,
    '--surface': colors.paper,
    '--surface-raised': colors.elevated,
    '--sidebar': derived.sidebar,
    '--sidebar-row-active': derived.sidebarRowActive,
    '--sidebar-border': derived.sidebarBorder,
    '--message': derived.message,
    '--border': colors.hairline,
    '--border-strong': colors.hairlineStrong,
    '--input': colors.hairlineStrong,
    '--foreground': colors.ink,
    '--muted-foreground': colors.inkMuted,
    '--primary': derived.primary,
    '--primary-foreground': derived.primaryForeground,
    '--destructive': colors.signalError,
    '--destructive-foreground': derived.destructiveForeground,
    '--warn-tint': derived.warnTint,
    '--success-tint': derived.doneTint,
    '--accent-tint': colors.accentTint,
    '--highlight-citation': derived.highlightCitation,
    '--highlight-citation-border': derived.highlightCitationBorder,
    '--highlight-note': derived.highlightNote,
    '--highlight-note-border': derived.highlightNoteBorder,

    // Canonical Council palette tokens
    '--c-desk': colors.desk,
    '--c-paper': colors.paper,
    '--c-recessed': colors.recessed,
    '--c-elevated': colors.elevated,
    '--c-ink': colors.ink,
    '--c-ink-secondary': colors.inkSecondary,
    '--c-ink-muted': colors.inkMuted,
    '--c-ink-faint': colors.inkFaint,
    '--c-hairline': colors.hairline,
    '--c-hairline-strong': colors.hairlineStrong,
    '--c-accent': colors.accent,
    '--c-accent-bright': colors.accentBright,
    '--c-accent-tint': colors.accentTint,
    '--c-signal-active': colors.signalActive,
    '--c-signal-done': colors.signalDone,
    '--c-signal-warn': colors.signalWarn,
    '--c-signal-error': colors.signalError,
    '--c-done-tint': derived.doneTint,
    '--c-done-border': derived.doneBorder,
    '--c-warn-tint': derived.warnTint,
    '--c-warn-border': derived.warnBorder,
    '--c-error-tint': derived.errorTint,
    '--c-error-border': derived.errorBorder,
    '--c-ink-sweep': derived.inkSweep,
    '--c-backdrop': derived.backdrop,
    '--c-shadow-sm': derived.shadowSm,
    '--c-shadow-md': derived.shadowMd,
    '--c-shadow-lg': derived.shadowLg,
    '--shadow-sm': `0 1px 2px ${derived.shadowSm}`,
    '--shadow-md': `0 2px 6px ${derived.shadowSm}, 0 10px 24px -12px ${derived.shadowMd}`,
    '--shadow-lg': `0 6px 18px -4px ${derived.shadowMd}, 0 20px 44px -12px ${derived.shadowLg}`,
    '--shadow-paper': `0 1px 2px ${derived.shadowSm}, 0 10px 26px -14px ${derived.shadowMd}`,
    '--shadow-elevated': `0 2px 6px ${derived.shadowSm}, 0 14px 32px -12px ${derived.shadowMd}`,
    '--shadow-popover': `0 4px 14px -2px ${derived.shadowMd}, 0 20px 44px -12px ${derived.shadowLg}`,
  };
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
  return appearance === 'dark'
    ? { ...COUNCIL_DARK_THEME.colors }
    : { ...COUNCIL_LIGHT_THEME.colors };
}

export function getBuiltInTheme(id: CouncilTheme): ThemeDefinition {
  if (id === 'sepia') return COUNCIL_SEPIA_THEME;
  if (id === 'dark') return COUNCIL_DARK_THEME;
  return COUNCIL_LIGHT_THEME;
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

function readUnifiedThemeStore(): UnifiedThemeStoreV1 {
  const fallback: UnifiedThemeStoreV1 = {
    version: 1,
    activeThemeId: 'light',
    customThemes: [],
  };
  if (typeof window === 'undefined') return fallback;

  try {
    const raw = window.localStorage.getItem(CUSTOM_THEMES_STORAGE_KEY);
    let customThemes: ThemeDefinition[] = [];
    let activeThemeId: string | null = null;
    let customCss: string | undefined;

    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        // Migrate legacy array format in council:themes:v1
        for (const item of parsed) {
          if (item && typeof item === 'object') {
            const res = parseThemeFile(item as Record<string, unknown>);
            if (res.ok && !customThemes.some((t) => t.id === res.theme.id)) {
              customThemes.push(res.theme);
            }
          }
        }
      } else if (parsed && typeof parsed === 'object') {
        const rec = parsed as Record<string, unknown>;
        if (typeof rec.activeThemeId === 'string' && rec.activeThemeId.trim()) {
          activeThemeId = rec.activeThemeId.trim();
        }
        if (typeof rec.customCss === 'string') {
          customCss = rec.customCss;
        }
        if (Array.isArray(rec.customThemes)) {
          for (const item of rec.customThemes) {
            if (item && typeof item === 'object') {
              const res = parseThemeFile(item as Record<string, unknown>);
              if (res.ok && !customThemes.some((t) => t.id === res.theme.id)) {
                customThemes.push(res.theme);
              }
            }
          }
        }
      }
    }

    // One-time migration from legacy `council-theme` and `council:active-theme-id:v1`
    if (!activeThemeId) {
      const legacyActiveId = window.localStorage.getItem(ACTIVE_THEME_ID_STORAGE_KEY);
      const legacyCouncilTheme = window.localStorage.getItem(LEGACY_THEME_STORAGE_KEY);
      if (legacyActiveId && legacyActiveId.trim()) {
        activeThemeId = legacyActiveId.trim();
      } else if (
        legacyCouncilTheme === 'light' ||
        legacyCouncilTheme === 'sepia' ||
        legacyCouncilTheme === 'dark'
      ) {
        activeThemeId = legacyCouncilTheme;
      } else {
        activeThemeId = 'light';
      }

      if (!customCss) {
        const legacyCss = window.localStorage.getItem(CUSTOM_THEME_CSS_STORAGE_KEY);
        if (legacyCss) customCss = legacyCss;
      }

      const migrated: UnifiedThemeStoreV1 = {
        version: 1,
        activeThemeId,
        customThemes,
        ...(customCss ? { customCss } : {}),
      };
      writeUnifiedThemeStore(migrated);
      try {
        window.localStorage.removeItem(LEGACY_THEME_STORAGE_KEY);
        window.localStorage.removeItem(ACTIVE_THEME_ID_STORAGE_KEY);
      } catch {
        // Ignore storage cleanup errors
      }
      return migrated;
    }

    return {
      version: 1,
      activeThemeId,
      customThemes,
      ...(customCss ? { customCss } : {}),
    };
  } catch {
    return fallback;
  }
}

function writeUnifiedThemeStore(store: UnifiedThemeStoreV1): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      CUSTOM_THEMES_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        activeThemeId: store.activeThemeId,
        customThemes: store.customThemes.filter((t) => !t.builtIn),
        ...(store.customCss ? { customCss: store.customCss } : {}),
      }),
    );
  } catch {
    // Ignore quota errors cleanly
  }
}

export function loadActiveThemeId(): string {
  return readUnifiedThemeStore().activeThemeId;
}

export function saveActiveThemeId(themeId: string): void {
  const store = readUnifiedThemeStore();
  writeUnifiedThemeStore({ ...store, activeThemeId: themeId });
}

export function loadCustomThemes(): ThemeDefinition[] {
  return readUnifiedThemeStore().customThemes;
}

export function saveCustomThemes(themes: ReadonlyArray<ThemeDefinition>): void {
  const store = readUnifiedThemeStore();
  writeUnifiedThemeStore({
    ...store,
    customThemes: themes.filter((t) => !t.builtIn),
  });
}

export function loadCustomThemeCss(): string {
  const store = readUnifiedThemeStore();
  if (store.customCss !== undefined) return store.customCss;
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(CUSTOM_THEME_CSS_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function saveCustomThemeCss(css: string): void {
  const store = readUnifiedThemeStore();
  writeUnifiedThemeStore({ ...store, customCss: css });
}

export function getAllThemes(customThemes: ReadonlyArray<ThemeDefinition> = []): ThemeDefinition[] {
  return [...BUILT_IN_THEMES, ...customThemes.filter((t) => !RESERVED_THEME_IDS.has(t.id))];
}

function withNoTransitions(fn: () => void): void {
  if (typeof document === 'undefined') {
    fn();
    return;
  }
  const root = document.documentElement;
  root.classList.add('no-transitions');
  try {
    fn();
  } finally {
    // Force style recalculation so transitions stay suppressed during the repaint
    void root.offsetHeight;
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        root.classList.remove('no-transitions');
      });
    } else {
      root.classList.remove('no-transitions');
    }
  }
}

/**
 * Applies either a built-in editorial theme (`light` / `sepia` / `dark`) or a custom theme's
 * canonical semantic variables plus sanitized custom CSS, with flicker-free `.no-transitions`.
 */
export function applyPaletteTheme(
  theme: ThemeDefinition | CouncilTheme,
  customCssOverride?: string,
): void {
  const resolved: ThemeDefinition =
    typeof theme === 'string' ? getBuiltInTheme(theme) : theme;

  const baseTheme: CouncilTheme =
    resolved.id === 'sepia' ? 'sepia' : resolved.appearance === 'dark' ? 'dark' : 'light';

  withNoTransitions(() => {
    if (typeof document !== 'undefined') {
      const root = document.documentElement;
      root.setAttribute('data-theme', baseTheme);
      root.setAttribute('data-council-theme-id', resolved.id);
      root.classList.toggle('dark', resolved.appearance === 'dark');
      root.classList.toggle('light', resolved.appearance !== 'dark');
      root.style.colorScheme = resolved.appearance === 'dark' ? 'dark' : 'light';

      const vars = buildThemeCssVariables(resolved);
      for (const [cssVar, value] of Object.entries(vars)) {
        root.style.setProperty(cssVar, value);
      }
    }
  });

  saveActiveThemeId(resolved.id);

  const combinedCss = [resolved.css ?? '', customCssOverride ?? ''].filter(Boolean).join('\n');
  applyThemeCss(combinedCss);
}

/** Boots the persisted theme synchronously on startup. */
export function initializeThemeRuntime(): ThemeDefinition {
  const store = readUnifiedThemeStore();
  const all = getAllThemes(store.customThemes);
  const active = all.find((t) => t.id === store.activeThemeId) ?? COUNCIL_LIGHT_THEME;
  applyPaletteTheme(active, store.customCss);
  return active;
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
