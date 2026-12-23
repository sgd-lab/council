import {
  BUILT_IN_THEMES,
  applyPaletteTheme,
  loadActiveThemeId,
  type CouncilTheme,
} from '../theme/themePalette';

export type { CouncilTheme };

export interface ThemeMeta {
  id: CouncilTheme;
  label: string;
  folioName: string;
  swatchBg: string;
  swatchInk: string;
  swatchAccent: string;
}

export const COUNCIL_THEMES: ThemeMeta[] = BUILT_IN_THEMES.map((theme) => ({
  id: theme.id as CouncilTheme,
  label: theme.label,
  folioName: theme.folioName ?? theme.label,
  swatchBg: theme.colors.paper,
  swatchInk: theme.colors.ink,
  swatchAccent: theme.colors.accent,
}));

const THEME_ORDER: CouncilTheme[] = ['light', 'sepia', 'dark'];

export function loadSavedTheme(): CouncilTheme {
  const activeId = loadActiveThemeId();
  if (activeId === 'light' || activeId === 'sepia' || activeId === 'dark') {
    return activeId;
  }
  return 'light';
}

export function applyCouncilTheme(theme: CouncilTheme): void {
  applyPaletteTheme(theme);
}

export function nextCouncilTheme(current: CouncilTheme): CouncilTheme {
  const idx = THEME_ORDER.indexOf(current);
  return THEME_ORDER[(idx + 1) % THEME_ORDER.length];
}
