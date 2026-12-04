/**
 * Shared Swiss-editorial ECharts theme synced to live CSS custom properties.
 * Automatically adapts to light, sepia, and dark Kestrel themes, enforces tabular
 * numerals, and configures label anti-overlap and crisp archival tooltips.
 */

export interface SwissThemeTokens {
  paper: string;
  ink: string;
  inkSecondary: string;
  inkMuted: string;
  hairline: string;
  cobalt: string;
  forest: string;
  ochre: string;
  carmine: string;
  fontSans: string;
  fontMono: string;
  isDark: boolean;
}

function readCssToken(name: string, fallback: string): string {
  if (typeof window === 'undefined' || typeof document === 'undefined') return fallback;
  const val = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return val || fallback;
}

export function resolveSwissThemeTokens(): SwissThemeTokens {
  const isDark =
    typeof document !== 'undefined' &&
    (document.documentElement.classList.contains('dark') ||
      document.documentElement.dataset.theme === 'dark');

  return {
    paper: readCssToken('--c-paper', isDark ? '#101622' : '#FFFFFF'),
    ink: readCssToken('--c-ink', isDark ? '#E6ECF5' : '#111317'),
    inkSecondary: readCssToken('--c-ink-secondary', isDark ? '#C1CCDE' : '#3F4654'),
    inkMuted: readCssToken('--c-ink-muted', isDark ? '#8B9BB4' : '#646D80'),
    hairline: readCssToken('--c-hairline', isDark ? '#1E293B' : '#E4E7EC'),
    cobalt: readCssToken('--c-cobalt', isDark ? '#3B82F6' : '#1D4ED8'),
    forest: readCssToken('--c-forest', isDark ? '#22C55E' : '#15803D'),
    ochre: readCssToken('--c-ochre', isDark ? '#F59E0B' : '#B45309'),
    carmine: readCssToken('--c-carmine', isDark ? '#EF4444' : '#B91C1C'),
    fontSans: readCssToken('--font-sans', '"Plus Jakarta Sans", -apple-system, sans-serif'),
    fontMono: readCssToken('--font-mono', '"JetBrains Mono", ui-monospace, monospace'),
    isDark,
  };
}

export function buildEChartsSwissTheme(): Record<string, unknown> {
  const t = resolveSwissThemeTokens();

  return {
    color: [t.ink, t.cobalt, '#0F766E', t.ochre, '#6D28D9', t.inkMuted],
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
      backgroundColor: t.isDark ? '#172030' : '#111317',
      borderColor: t.isDark ? '#314158' : 'rgba(255, 255, 255, 0.12)',
      borderWidth: 1,
      padding: [10, 14],
      textStyle: {
        color: '#FFFFFF',
        fontSize: 12,
        fontFamily: t.fontMono,
      },
      extraCssText:
        'border-radius: 10px; box-shadow: 0 12px 32px -8px rgba(17,19,23,0.35); font-variant-numeric: tabular-nums;',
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
