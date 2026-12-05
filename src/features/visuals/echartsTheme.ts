import type { CouncilTheme } from '../../design/theme';

export interface SwissThemeTokens {
  theme: CouncilTheme;
  desk: string;
  paper: string;
  recessed: string;
  ink: string;
  inkSecondary: string;
  inkMuted: string;
  hairline: string;
  hairlineStrong: string;
  cobalt: string;
  accent: string;
  accentBright: string;
  accentTint: string;
  forest: string;
  ochre: string;
  carmine: string;
  fontSans: string;
  fontMono: string;
  series: [string, string, string, string, string, string];
  isDark: boolean;
}

const THEME_FALLBACKS: Record<
  CouncilTheme,
  Omit<SwissThemeTokens, 'theme' | 'fontSans' | 'fontMono' | 'isDark'>
> = {
  light: {
    desk: '#F4F2EC',
    paper: '#FCFBF8',
    recessed: '#EAE6DC',
    ink: '#12171D',
    inkSecondary: '#3A434F',
    inkMuted: '#626C7A',
    hairline: '#DDD8CC',
    hairlineStrong: '#C5BEB0',
    cobalt: '#164E63',
    accent: '#164E63',
    accentBright: '#0E7490',
    accentTint: '#E0F2F5',
    forest: '#15803D',
    ochre: '#B45309',
    carmine: '#B91C1C',
    series: ['#12171D', '#164E63', '#C2410C', '#15803D', '#B45309', '#626C7A'],
  },
  sepia: {
    desk: '#EFE9DC',
    paper: '#F8F4EA',
    recessed: '#E3DAC8',
    ink: '#1E1915',
    inkSecondary: '#433A32',
    inkMuted: '#6C6156',
    hairline: '#D7CCB8',
    hairlineStrong: '#BEB098',
    cobalt: '#9A3412',
    accent: '#9A3412',
    accentBright: '#C2410C',
    accentTint: '#F9E7DD',
    forest: '#166534',
    ochre: '#A16207',
    carmine: '#991B1B',
    series: ['#1E1915', '#9A3412', '#166534', '#A16207', '#433A32', '#6C6156'],
  },
  dark: {
    desk: '#0C0E12',
    paper: '#131720',
    recessed: '#1B212E',
    ink: '#EDEAE2',
    inkSecondary: '#BDC4D0',
    inkMuted: '#848F9F',
    hairline: '#232A38',
    hairlineStrong: '#353F52',
    cobalt: '#38BDF8',
    accent: '#38BDF8',
    accentBright: '#7DD3FC',
    accentTint: '#13293A',
    forest: '#4ADE80',
    ochre: '#FBBF24',
    carmine: '#F87171',
    series: ['#EDEAE2', '#38BDF8', '#FB923C', '#4ADE80', '#FBBF24', '#848F9F'],
  },
};

function readCssToken(name: string, fallback: string): string {
  if (typeof window === 'undefined' || typeof document === 'undefined') return fallback;
  const val = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return val || fallback;
}

export function detectActiveCouncilTheme(): CouncilTheme {
  if (typeof document === 'undefined') return 'light';
  const raw = document.documentElement.dataset.theme;
  if (raw === 'dark' || raw === 'sepia' || raw === 'light') return raw;
  if (document.documentElement.classList.contains('dark')) return 'dark';
  return 'light';
}

export function resolveSwissThemeTokens(explicitTheme?: CouncilTheme): SwissThemeTokens {
  const theme = explicitTheme ?? detectActiveCouncilTheme();
  const fb = THEME_FALLBACKS[theme];
  const isDark = theme === 'dark';

  const ink = readCssToken('--c-ink', fb.ink);
  const accent = readCssToken('--c-accent', fb.accent);
  const signalActive = readCssToken('--c-signal-active', fb.series[2]);
  const forest = readCssToken('--c-signal-done', fb.forest);
  const ochre = readCssToken('--c-signal-warn', fb.ochre);
  const inkMuted = readCssToken('--c-ink-muted', fb.inkMuted);

  return {
    theme,
    desk: readCssToken('--c-desk', fb.desk),
    paper: readCssToken('--c-paper', fb.paper),
    recessed: readCssToken('--c-recessed', fb.recessed),
    ink,
    inkSecondary: readCssToken('--c-ink-secondary', fb.inkSecondary),
    inkMuted,
    hairline: readCssToken('--c-hairline', fb.hairline),
    hairlineStrong: readCssToken('--c-hairline-strong', fb.hairlineStrong),
    cobalt: accent,
    accent,
    accentBright: readCssToken('--c-accent-bright', fb.accentBright),
    accentTint: readCssToken('--c-accent-tint', fb.accentTint),
    forest,
    ochre,
    carmine: readCssToken('--c-signal-error', fb.carmine),
    fontSans: readCssToken('--font-sans', '"Plus Jakarta Sans", -apple-system, sans-serif'),
    fontMono: readCssToken('--font-mono', '"JetBrains Mono", ui-monospace, monospace'),
    series: [ink, accent, signalActive, forest, ochre, inkMuted],
    isDark,
  };
}

export function buildEChartsSwissTheme(explicitTheme?: CouncilTheme): Record<string, unknown> {
  const t = resolveSwissThemeTokens(explicitTheme);

  return {
    color: t.series,
    backgroundColor: 'transparent',
    textStyle: {
      fontFamily: t.fontSans,
      color: t.inkSecondary,
    },
    title: {
      textStyle: { color: t.ink, fontWeight: 600, fontSize: 14 },
      subtextStyle: { color: t.inkMuted, fontSize: 12 },
    },
    legend: {
      icon: 'roundRect',
      itemWidth: 10,
      itemHeight: 10,
      itemGap: 16,
      textStyle: {
        color: t.inkSecondary,
        fontSize: 11.5,
        fontFamily: t.fontSans,
      },
    },
    tooltip: {
      backgroundColor: t.isDark ? '#1B212E' : t.ink,
      borderColor: t.isDark ? '#353F52' : 'rgba(255, 255, 255, 0.14)',
      borderWidth: 1,
      padding: [10, 14],
      textStyle: {
        color: t.isDark ? '#EDEAE2' : '#FCFBF8',
        fontSize: 12,
        fontFamily: t.fontMono,
      },
      extraCssText:
        'border-radius: 10px; box-shadow: 0 12px 32px -8px rgba(12,14,18,0.38); font-variant-numeric: tabular-nums;',
    },
    categoryAxis: {
      axisLine: { show: true, lineStyle: { color: t.hairline } },
      axisTick: { show: false },
      axisLabel: {
        color: t.inkMuted,
        fontSize: 11,
        fontFamily: t.fontMono,
        hideOverlap: true,
      },
      splitLine: { show: false },
    },
    valueAxis: {
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: t.inkMuted,
        fontSize: 11,
        fontFamily: t.fontMono,
        hideOverlap: true,
      },
      nameTextStyle: {
        color: t.inkMuted,
        fontSize: 10.5,
        fontFamily: t.fontMono,
      },
      splitLine: {
        show: true,
        lineStyle: { color: t.hairline, type: 'dashed' },
      },
    },
    line: {
      smooth: 0.16,
      symbol: 'circle',
      symbolSize: 6,
      lineStyle: { width: 2.2 },
    },
    bar: {
      barMaxWidth: 42,
      itemStyle: { borderRadius: [4, 4, 0, 0] },
    },
    scatter: {
      symbolSize: 10,
    },
  };
}
