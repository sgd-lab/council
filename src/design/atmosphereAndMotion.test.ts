import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILT_IN_THEMES,
  buildThemeCssVariables,
  COUNCIL_DARK_THEME,
  COUNCIL_LIGHT_THEME,
  COUNCIL_SEPIA_THEME,
} from '../theme/themePalette';
import {
  clampPointerPercent,
  computeCardStaggerDelayMs,
  computeEdgeFadeState,
  getCrossfadeDurationMs,
} from './atmosphereHelpers';
import { COUNCIL_MOTION } from './motion';

describe('Part 1 Atmospheric & Glass Theme Tokens', () => {
  const requiredVars = [
    '--c-atmosphere-a',
    '--c-atmosphere-b',
    '--c-atmosphere-c',
    '--c-cursor-glow',
    '--c-grain-opacity',
    '--c-halftone-dot',
    '--c-glass-bg',
    '--c-glass-strong-bg',
    '--c-glass-border',
    '--c-glass-specular',
    '--c-scrim-bg',
  ] as const;

  it('emits every atmospheric, grain, glass, and scrim CSS token across Light, Sepia, and Dark themes', () => {
    for (const theme of BUILT_IN_THEMES) {
      const vars = buildThemeCssVariables(theme);
      for (const cssVar of requiredVars) {
        assert.ok(
          typeof vars[cssVar] === 'string' && vars[cssVar]!.trim().length > 0,
          `${theme.id} missing non-empty ${cssVar}`,
        );
      }

      const grainOpacity = Number.parseFloat(vars['--c-grain-opacity']!);
      assert.ok(
        Number.isFinite(grainOpacity) && grainOpacity >= 0.02 && grainOpacity <= 0.06,
        `${theme.id} grain opacity ${grainOpacity} must stay subtle (0.02–0.06)`,
      );
    }
  });

  it('keeps distinct calibrated atmospheric washes between Light, Sepia, and Dark themes', () => {
    const light = buildThemeCssVariables(COUNCIL_LIGHT_THEME);
    const sepia = buildThemeCssVariables(COUNCIL_SEPIA_THEME);
    const dark = buildThemeCssVariables(COUNCIL_DARK_THEME);

    assert.notEqual(light['--c-glass-bg'], dark['--c-glass-bg']);
    assert.notEqual(light['--c-glass-bg'], sepia['--c-glass-bg']);
    assert.notEqual(light['--c-atmosphere-a'], sepia['--c-atmosphere-a']);
    assert.notEqual(light['--c-scrim-bg'], dark['--c-scrim-bg']);
  });
});

describe('clampPointerPercent', () => {
  const rect = { left: 100, top: 50, width: 400, height: 200 };

  it('projects interior coordinates into [0, 100] percentages accurately', () => {
    assert.deepEqual(clampPointerPercent(300, 150, rect), { xPct: 50, yPct: 50 });
    assert.deepEqual(clampPointerPercent(100, 50, rect), { xPct: 0, yPct: 0 });
    assert.deepEqual(clampPointerPercent(500, 250, rect), { xPct: 100, yPct: 100 });
  });

  it('clamps out-of-bounds coordinates safely', () => {
    assert.deepEqual(clampPointerPercent(-40, -10, rect), { xPct: 0, yPct: 0 });
    assert.deepEqual(clampPointerPercent(999, 888, rect), { xPct: 100, yPct: 100 });
  });

  it('falls back cleanly for zero-sized or non-finite rectangles', () => {
    assert.deepEqual(clampPointerPercent(100, 100, { left: 0, top: 0, width: 0, height: 200 }), {
      xPct: 50,
      yPct: 22,
    });
    assert.deepEqual(clampPointerPercent(Number.NaN, 100, rect), { xPct: 50, yPct: 22 });
  });
});

describe('computeEdgeFadeState', () => {
  it('returns none when content fits inside clientWidth', () => {
    assert.equal(computeEdgeFadeState(0, 500, 500), 'none');
    assert.equal(computeEdgeFadeState(0, 500, 480), 'none');
    assert.equal(computeEdgeFadeState(0, 500, 502, 2), 'none');
  });

  it('returns right at scroll start, both in middle, and left at scroll end', () => {
    assert.equal(computeEdgeFadeState(0, 400, 900), 'right');
    assert.equal(computeEdgeFadeState(1, 400, 900, 2), 'right');
    assert.equal(computeEdgeFadeState(120, 400, 900), 'both');
    assert.equal(computeEdgeFadeState(499, 400, 900, 2), 'left');
    assert.equal(computeEdgeFadeState(500, 400, 900), 'left');
  });

  it('guards against degenerate or non-finite values', () => {
    assert.equal(computeEdgeFadeState(Number.NaN, 400, 900), 'none');
    assert.equal(computeEdgeFadeState(0, 0, 900), 'none');
  });
});

describe('Motion choreography timing (50ms card stagger & 150ms crossfade)', () => {
  it('computes exact 50ms card stagger intervals and respects the 400ms ceiling', () => {
    assert.equal(computeCardStaggerDelayMs(0), 0);
    assert.equal(computeCardStaggerDelayMs(1), 50);
    assert.equal(computeCardStaggerDelayMs(3), 150);
    assert.equal(computeCardStaggerDelayMs(8), 400);
    assert.equal(computeCardStaggerDelayMs(20), 400);
    assert.equal(computeCardStaggerDelayMs(-4), 0);

    assert.equal(COUNCIL_MOTION.cardStaggerDelay(0), 0);
    assert.equal(COUNCIL_MOTION.cardStaggerDelay(1), 0.05);
    assert.equal(COUNCIL_MOTION.cardStaggerDelay(2), 0.1);
    assert.equal(COUNCIL_MOTION.cardStaggerDelay(12), 0.4);
  });

  it('enforces 150ms tab crossfade normally and 0ms under reduced motion', () => {
    assert.equal(getCrossfadeDurationMs(false), 150);
    assert.equal(getCrossfadeDurationMs(true), 0);
    assert.equal(COUNCIL_MOTION.durations.crossfade, 0.15);
    assert.equal(COUNCIL_MOTION.crossfade.transition.duration, 0.15);
  });
});
