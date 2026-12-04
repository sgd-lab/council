export type CouncilTheme = 'light' | 'sepia' | 'dark';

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
