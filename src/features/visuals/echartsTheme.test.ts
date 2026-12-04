import assert from 'node:assert/strict';
import test from 'node:test';
import { buildEChartsSwissTheme, resolveSwissThemeTokens } from './echartsTheme';

test('resolveSwissThemeTokens returns crisp light-mode defaults in SSR/Node', () => {
  const tokens = resolveSwissThemeTokens();
  assert.equal(tokens.isDark, false);
  assert.equal(tokens.paper, '#FFFFFF');
  assert.equal(tokens.cobalt, '#1D4ED8');
});

test('buildEChartsSwissTheme enables anti-overlap axis labels and tabular tooltip', () => {
  const theme = buildEChartsSwissTheme() as Record<string, any>;
  assert.equal(theme.categoryAxis.axisLabel.hideOverlap, true);
  assert.equal(theme.valueAxis.axisLabel.hideOverlap, true);
  assert.match(theme.tooltip.extraCssText, /tabular-nums/);
});
