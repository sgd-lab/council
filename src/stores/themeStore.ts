/**
 * Zustand store managing Council's runtime theme engine (`light`, `sepia`, `dark`,
 * custom imported themes, sanitized CSS overrides, typography, and panel animations).
 */

import { create } from 'zustand';
import { loadSavedTheme, nextCouncilTheme, type CouncilTheme } from '../design/theme';
import {
  applyAppearanceFontVariables,
  DEFAULT_APPEARANCE_FONT_PREFERENCES,
  TYPOGRAPHY_STORAGE_KEY,
  type AppearanceFontPreferences,
} from '../theme/appearanceFonts';
import {
  DEFAULT_PANEL_ANIMATION_MS,
  PANEL_ANIMATIONS_STORAGE_KEY,
  type PanelAnimationDurationMs,
} from '../theme/panelAnimations';
import {
  applyPaletteTheme,
  BUILT_IN_THEMES,
  ACTIVE_THEME_ID_STORAGE_KEY,
  CUSTOM_THEME_CSS_STORAGE_KEY,
  loadCustomThemes,
  parseThemeFile,
  saveCustomThemes,
  type ThemeDefinition,
} from '../theme/themePalette';

function readInitialCustomCss(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(CUSTOM_THEME_CSS_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

function readInitialFonts(): AppearanceFontPreferences {
  if (typeof window === 'undefined') return DEFAULT_APPEARANCE_FONT_PREFERENCES;
  try {
    const raw = window.localStorage.getItem(TYPOGRAPHY_STORAGE_KEY);
    if (!raw) return DEFAULT_APPEARANCE_FONT_PREFERENCES;
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return DEFAULT_APPEARANCE_FONT_PREFERENCES;
    }
    return {
      ...DEFAULT_APPEARANCE_FONT_PREFERENCES,
      ...(typeof parsed.sans === 'string' ? { sans: parsed.sans } : {}),
      ...(typeof parsed.serif === 'string' ? { serif: parsed.serif } : {}),
      ...(typeof parsed.code === 'string' ? { code: parsed.code } : {}),
      ...(typeof parsed.composer === 'string' ? { composer: parsed.composer } : {}),
      ...(typeof parsed.sizeInterface === 'number' && Number.isFinite(parsed.sizeInterface)
        ? { sizeInterface: parsed.sizeInterface }
        : {}),
      ...(typeof parsed.sizePrompt === 'number' && Number.isFinite(parsed.sizePrompt)
        ? { sizePrompt: parsed.sizePrompt }
        : {}),
      ...(typeof parsed.sizeCode === 'number' && Number.isFinite(parsed.sizeCode)
        ? { sizeCode: parsed.sizeCode }
        : {}),
      ...(typeof parsed.smoothing === 'boolean' ? { smoothing: parsed.smoothing } : {}),
      ...(typeof parsed.separate === 'boolean' ? { separate: parsed.separate } : {}),
    };
  } catch {
    return DEFAULT_APPEARANCE_FONT_PREFERENCES;
  }
}

function writeActiveThemeId(id: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ACTIVE_THEME_ID_STORAGE_KEY, id);
  } catch {
    // ignore quota errors
  }
}

function readInitialThemeSelection(customThemes: ThemeDefinition[]): { theme: CouncilTheme; activeThemeId: string } {
  const savedBuiltIn = loadSavedTheme();
  if (typeof window === 'undefined') {
    return { theme: savedBuiltIn, activeThemeId: savedBuiltIn };
  }
  try {
    const savedId = window.localStorage.getItem(ACTIVE_THEME_ID_STORAGE_KEY);
    if (savedId) {
      const custom = customThemes.find((t) => t.id === savedId);
      if (custom) {
        return {
          theme: custom.appearance === 'dark' ? 'dark' : 'light',
          activeThemeId: custom.id,
        };
      }
      const builtIn = BUILT_IN_THEMES.find((t) => t.id === savedId);
      if (builtIn) {
        return { theme: builtIn.id as CouncilTheme, activeThemeId: builtIn.id };
      }
    }
  } catch {
    // ignore storage errors
  }
  return { theme: savedBuiltIn, activeThemeId: savedBuiltIn };
}

function readInitialAnimationMs(): PanelAnimationDurationMs {
  if (typeof window === 'undefined') return DEFAULT_PANEL_ANIMATION_MS;
  try {
    const raw = Number(window.localStorage.getItem(PANEL_ANIMATIONS_STORAGE_KEY));
    if (raw === 0 || raw === 120 || raw === 180 || raw === 240 || raw === 320) return raw;
  } catch {
    // ignore
  }
  return DEFAULT_PANEL_ANIMATION_MS;
}

type Updater<T> = T | ((prev: T) => T);
const resolveUpdater = <T,>(prev: T, next: Updater<T>): T =>
  typeof next === 'function' ? (next as (p: T) => T)(prev) : next;

export interface ThemeStoreState {
  theme: CouncilTheme;
  activeThemeId: string;
  customThemes: ThemeDefinition[];
  customCss: string;
  fonts: AppearanceFontPreferences;
  panelAnimationMs: PanelAnimationDurationMs;
  lastThemeError: string | null;

  setTheme: (next: Updater<CouncilTheme>) => void;
  cycleTheme: () => void;
  selectThemeById: (id: string) => void;
  importCustomTheme: (rawJson: string | Record<string, unknown>) => { ok: boolean; error?: string; warning?: string };
  removeCustomTheme: (id: string) => void;
  setCustomCss: (css: string) => void;
  updateFonts: (patch: Partial<AppearanceFontPreferences>) => void;
  setPanelAnimationMs: (ms: PanelAnimationDurationMs) => void;
  applyCurrentTheme: () => void;
}

const _initialCustomThemes = loadCustomThemes();
const _initialThemeSelection = readInitialThemeSelection(_initialCustomThemes);

export const useThemeStore = create<ThemeStoreState>((set, get) => ({
  theme: _initialThemeSelection.theme,
  activeThemeId: _initialThemeSelection.activeThemeId,
  customThemes: _initialCustomThemes,
  customCss: readInitialCustomCss(),
  fonts: readInitialFonts(),
  panelAnimationMs: readInitialAnimationMs(),
  lastThemeError: null,

  setTheme: (next) => {
    const resolved = resolveUpdater(get().theme, next);
    writeActiveThemeId(resolved);
    set({ theme: resolved, activeThemeId: resolved, lastThemeError: null });
    applyPaletteTheme(resolved, get().customCss);
  },

  cycleTheme: () => {
    const next = nextCouncilTheme(get().theme);
    get().setTheme(next);
  },

  selectThemeById: (id) => {
    const builtIn = BUILT_IN_THEMES.find((t) => t.id === id);
    if (builtIn) {
      get().setTheme(builtIn.id as CouncilTheme);
      return;
    }
    const custom = get().customThemes.find((t) => t.id === id);
    if (!custom) return;
    const baseTheme: CouncilTheme = custom.appearance === 'dark' ? 'dark' : 'light';
    writeActiveThemeId(custom.id);
    set({ theme: baseTheme, activeThemeId: custom.id, lastThemeError: null });
    applyPaletteTheme(custom, get().customCss);
  },

  importCustomTheme: (rawJson) => {
    const parsed = parseThemeFile(rawJson);
    if (!parsed.ok) {
      set({ lastThemeError: parsed.error });
      return { ok: false, error: parsed.error };
    }
    const existing = get().customThemes.filter((t) => t.id !== parsed.theme.id);
    const nextThemes = [...existing, parsed.theme];
    saveCustomThemes(nextThemes);
    const baseTheme: CouncilTheme = parsed.theme.appearance === 'dark' ? 'dark' : 'light';
    writeActiveThemeId(parsed.theme.id);
    set({
      customThemes: nextThemes,
      activeThemeId: parsed.theme.id,
      theme: baseTheme,
      lastThemeError: null,
    });
    applyPaletteTheme(parsed.theme, get().customCss);
    return {
      ok: true,
      warning: parsed.hasBlockedRemoteCss
        ? 'External url()/@import rules were stripped from custom theme CSS.'
        : undefined,
    };
  },

  removeCustomTheme: (id) => {
    const nextThemes = get().customThemes.filter((t) => t.id !== id);
    saveCustomThemes(nextThemes);
    const wasActive = get().activeThemeId === id;
    if (wasActive) {
      writeActiveThemeId('light');
    }
    set({
      customThemes: nextThemes,
      ...(wasActive ? { activeThemeId: 'light', theme: 'light' as CouncilTheme } : {}),
    });
    if (wasActive) {
      applyPaletteTheme('light', get().customCss);
    }
  },

  setCustomCss: (css) => {
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(CUSTOM_THEME_CSS_STORAGE_KEY, css);
      } catch {
        // ignore quota errors
      }
    }
    set({ customCss: css });
    const state = get();
    const activeCustom = state.customThemes.find((t) => t.id === state.activeThemeId);
    applyPaletteTheme(activeCustom ?? state.theme, css);
  },

  updateFonts: (patch) => {
    const nextFonts = { ...get().fonts, ...patch };
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(TYPOGRAPHY_STORAGE_KEY, JSON.stringify(nextFonts));
      } catch {
        // ignore quota errors
      }
      applyAppearanceFontVariables(document.documentElement, nextFonts);
    }
    set({ fonts: nextFonts });
  },

  setPanelAnimationMs: (ms) => {
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(PANEL_ANIMATIONS_STORAGE_KEY, String(ms));
      } catch {
        // ignore quota errors
      }
    }
    set({ panelAnimationMs: ms });
  },

  applyCurrentTheme: () => {
    const state = get();
    const activeCustom = state.customThemes.find((t) => t.id === state.activeThemeId);
    applyPaletteTheme(activeCustom ?? state.theme, state.customCss);
    if (typeof document !== 'undefined') {
      applyAppearanceFontVariables(document.documentElement, state.fonts);
    }
  },
}));
