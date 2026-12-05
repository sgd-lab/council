import assert from 'node:assert/strict';
import test from 'node:test';
import { buildEChartsSwissTheme, resolveSwissThemeTokens } from './echartsTheme';

test('resolveSwissThemeTokens returns Alabaster Paper light defaults in SSR/Node', () => {
  const tokens = resolveSwissThemeTokens();
  assert.equal(tokens.theme, 'light');
  assert.equal(tokens.isDark, false);
  assert.equal(tokens.paper, '#FCFBF8');
  assert.equal(tokens.ink, '#12171D');
  assert.equal(tokens.accent, '#164E63');
});

test('resolveSwissThemeTokens supports Archival Folio sepia and Obsidian Telemetry dark themes', () => {
  const sepia = resolveSwissThemeTokens('sepia');
  assert.equal(sepia.isDark, false);
  assert.equal(sepia.paper, '#F8F4EA');
  assert.equal(sepia.accent, '#9A3412');

  const dark = resolveSwissThemeTokens('dark');
  assert.equal(dark.isDark, true);
  assert.equal(dark.paper, '#131720');
  assert.equal(dark.ink, '#EDEAE2');
  assert.equal(dark.accent, '#38BDF8');
});

test('buildEChartsSwissTheme enables anti-overlap axis labels and tabular tooltip', () => {
  const theme = buildEChartsSwissTheme() as Record<string, any>;
  assert.equal(theme.categoryAxis.axisLabel.hideOverlap, true);
  assert.equal(theme.valueAxis.axisLabel.hideOverlap, true);
  assert.match(theme.tooltip.extraCssText, /tabular-nums/);
});
