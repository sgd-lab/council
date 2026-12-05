export type CouncilTheme = 'light' | 'sepia' | 'dark';

export interface ThemeMeta {
  id: CouncilTheme;
  label: string;
  folioName: string;
  swatchBg: string;
  swatchInk: string;
  swatchAccent: string;
}

export const COUNCIL_THEMES: ThemeMeta[] = [
  {
    id: 'light',
    label: 'Light',
    folioName: 'Alabaster Paper',
    swatchBg: '#FCFBF8',
    swatchInk: '#12171D',
    swatchAccent: '#164E63',
  },
  {
    id: 'sepia',
    label: 'Sepia',
    folioName: 'Archival Folio',
    swatchBg: '#F8F4EA',
    swatchInk: '#1E1915',
    swatchAccent: '#9A3412',
  },
  {
    id: 'dark',
    label: 'Dark',
    folioName: 'Obsidian Telemetry',
    swatchBg: '#131720',
    swatchInk: '#EDEAE2',
    swatchAccent: '#38BDF8',
  },
];

const STORAGE_KEY = 'council-theme';
const THEME_ORDER: CouncilTheme[] = ['light', 'sepia', 'dark'];

export function loadSavedTheme(): CouncilTheme {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'light' || saved === 'sepia' || saved === 'dark') {
      return saved;
    }
  } catch {
    // Ignore storage access errors in restricted sandboxes
  }
  return 'light';
}

export function applyCouncilTheme(theme: CouncilTheme): void {
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // Ignore storage write errors in restricted sandboxes
  }
}

export function nextCouncilTheme(current: CouncilTheme): CouncilTheme {
  const idx = THEME_ORDER.indexOf(current);
  return THEME_ORDER[(idx + 1) % THEME_ORDER.length];
}
