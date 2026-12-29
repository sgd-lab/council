import { describe, it } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {
  COUNCIL_DARK_THEME,
  COUNCIL_LIGHT_THEME,
  COUNCIL_SEPIA_THEME,
  buildThemeCssVariables,
} from '../theme/themePalette';
import { mapActionableError, type ActionableErrorCode } from '../council/actionableErrors';
import {
  computeOnboardingSteps,
  loadOnboardingState,
  markOnboardingAuditVisited,
  saveOnboardingDismissed,
} from '../components/OnboardingChecklistCard';
import {
  getLastSeenVersion,
  hasUnreadWhatsNew,
  LATEST_RELEASE_VERSION,
  markWhatsNewSeen,
  WHATS_NEW_RELEASES,
} from '../council/whatsNew';

function parseHex(hex: string): [number, number, number] {
  const clean = hex.trim().replace('#', '');
  assert.match(clean, /^[0-9a-fA-F]{6}$/, `Expected 6-digit hex color, got ${hex}`);
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHex(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function makeMemoryStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, String(value));
    },
  };
}

describe('WS12 WCAG 2.1 AA contrast across Light, Sepia, and Dark themes', () => {
  const themes = {
    light: buildThemeCssVariables(COUNCIL_LIGHT_THEME),
    sepia: buildThemeCssVariables(COUNCIL_SEPIA_THEME),
    dark: buildThemeCssVariables(COUNCIL_DARK_THEME),
  };

  for (const [themeName, tokens] of Object.entries(themes)) {
    it(`${themeName} theme passes >= 4.5:1 AA contrast for core text and signal tokens`, () => {
      const surfaces = ['--c-paper', '--c-desk', '--c-recessed', '--c-elevated'] as const;
      for (const fg of ['--c-ink', '--c-ink-secondary', '--c-ink-muted'] as const) {
        for (const bg of surfaces) {
          const ratio = contrastRatio(tokens[fg], tokens[bg]);
          assert.ok(
            ratio >= 4.5,
            `${themeName}: ${fg} (${tokens[fg]}) on ${bg} (${tokens[bg]}) contrast ${ratio.toFixed(2)}:1 < 4.5:1`,
          );
        }
      }

      // Signal warning must pass AA on paper, desk, and recessed
      for (const bg of ['--c-paper', '--c-desk', '--c-recessed'] as const) {
        const warnRatio = contrastRatio(tokens['--c-signal-warn'], tokens[bg]);
        assert.ok(
          warnRatio >= 4.5,
          `${themeName}: --c-signal-warn (${tokens['--c-signal-warn']}) on ${bg} (${tokens[bg]}) contrast ${warnRatio.toFixed(2)}:1 < 4.5:1`,
        );
      }

      // Error, done, and accent tokens must pass AA on paper
      for (const fg of ['--c-signal-error', '--c-signal-done', '--c-accent'] as const) {
        const ratio = contrastRatio(tokens[fg], tokens['--c-paper']);
        assert.ok(
          ratio >= 4.5,
          `${themeName}: ${fg} (${tokens[fg]}) on --c-paper (${tokens['--c-paper']}) contrast ${ratio.toFixed(2)}:1 < 4.5:1`,
        );
      }

      // Lifted ink-faint passes AA on paper
      const faintOnPaper = contrastRatio(tokens['--c-ink-faint'], tokens['--c-paper']);
      assert.ok(
        faintOnPaper >= 4.5,
        `${themeName}: --c-ink-faint (${tokens['--c-ink-faint']}) on --c-paper (${tokens['--c-paper']}) contrast ${faintOnPaper.toFixed(2)}:1 < 4.5:1`,
      );
    });
  }
});

describe('WS12 Actionable error mapper', () => {
  it('maps every required structured error code to crisp message and fix actions', () => {
    const cases: Array<{ input: unknown; expectedCode: ActionableErrorCode; expectedFix: string }> = [
      { input: { code: 'missing_key', message: 'API key missing' }, expectedCode: 'missing_key', expectedFix: 'open_providers' },
      { input: { code: 'ERR_AIR_GAP_VIOLATION', message: 'Blocked outbound call' }, expectedCode: 'ERR_AIR_GAP_VIOLATION', expectedFix: 'open_privacy' },
      { input: { code: 'ERR_PII_BLOCKED', message: 'Email detected' }, expectedCode: 'ERR_PII_BLOCKED', expectedFix: 'open_privacy' },
      { input: { code: 'budget_exceeded', message: 'Hard cap hit' }, expectedCode: 'budget_exceeded', expectedFix: 'raise_cap' },
      { input: { code: 'context_overflow', message: 'Too many tokens' }, expectedCode: 'context_overflow', expectedFix: 'compact_retry' },
      { input: { code: 'stream_stall', message: 'Idle timeout' }, expectedCode: 'stream_stall', expectedFix: 'retry' },
      { input: { code: 'circuit_open', message: 'Breaker open' }, expectedCode: 'circuit_open', expectedFix: 'open_providers' },
      { input: new Error('Failed to fetch resource'), expectedCode: 'network', expectedFix: 'retry' },
    ];

    for (const c of cases) {
      const mapped = mapActionableError(c.input);
      assert.equal(mapped.code, c.expectedCode);
      assert.equal(mapped.fixAction, c.expectedFix);
      assert.ok(mapped.title.length > 0);
      assert.ok(mapped.message.length > 0);
      assert.ok(mapped.fixLabel && mapped.fixLabel.length > 0);
    }

    const airGap = mapActionableError('Blocked by Air-Gap Mode');
    assert.equal(airGap.code, 'ERR_AIR_GAP_VIOLATION');
    assert.equal(airGap.secondaryFixAction, 'switch_ollama');
  });
});

describe('WS12 Onboarding checklist & What\'s New state helpers', () => {
  it('persists onboarding dismissal & audit-visit state and computes step completion', () => {
    const storage = makeMemoryStorage();
    assert.deepEqual(loadOnboardingState(storage), { dismissed: false, auditVisited: false });

    const initial = computeOnboardingSteps({
      hasProvider: true,
      docCount: 0,
      sessionCount: 1,
      hasAuditedOrVisited: false,
    });
    assert.equal(initial.length, 4);
    assert.equal(initial[0].completed, true);
    assert.equal(initial[1].completed, false);
    assert.equal(initial[2].completed, true);
    assert.equal(initial[3].completed, false);

    markOnboardingAuditVisited(storage);
    saveOnboardingDismissed(true, storage);
    assert.deepEqual(loadOnboardingState(storage), { dismissed: true, auditVisited: true });
  });

  it('tracks unread What\'s New badge version cleanly', () => {
    const storage = makeMemoryStorage();
    assert.ok(WHATS_NEW_RELEASES.length >= 3);
    assert.equal(getLastSeenVersion(storage), null);
    assert.equal(hasUnreadWhatsNew(storage), true);

    markWhatsNewSeen('0.3.0', storage);
    assert.equal(getLastSeenVersion(storage), '0.3.0');
    assert.equal(hasUnreadWhatsNew(storage), true);

    markWhatsNewSeen(LATEST_RELEASE_VERSION, storage);
    assert.equal(hasUnreadWhatsNew(storage), false);
  });
});

describe('Micro-UX hover-intent, reduced-motion, and accessibility contracts (#52)', () => {
  it('HoverMenu uses Base UI collision-flipping Positioner, safe-triangle corridor, and fine-pointer guard', () => {
    const hoverMenuSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/ui/HoverMenu.tsx'),
      'utf8',
    );
    assert.match(hoverMenuSrc, /collisionPadding/, 'HoverMenu must configure viewport collisionPadding for drop-down/drop-up flip');
    assert.match(hoverMenuSrc, /origin-\[var\(--transform-origin\)\]/, 'HoverMenu must animate from --transform-origin');
    assert.match(hoverMenuSrc, /isFineHoverPointer/, 'HoverMenu must guard hover-intent to fine pointers only');
    assert.match(hoverMenuSrc, /isInSafeTriangleCorridor/, 'HoverMenu must apply safe-triangle diagonal corridor');
  });

  it('index.css honors prefers-reduced-motion for all new micro-UX keyframes and highlights', () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), 'src/index.css'), 'utf8');
    assert.match(css, /prefers-reduced-motion:\s*reduce/, 'index.css must include prefers-reduced-motion: reduce overrides');
    assert.match(css, /council-toast-countdown/, 'index.css must define toast countdown hairline animation');
    assert.match(css, /citation-cross-highlight/, 'index.css must define bidirectional citation highlight styling');
  });

  it('all 52-upgrade shared primitives use semantic tokens rather than hardcoded light hexes or animate-pulse blobs', () => {
    const files = [
      'src/components/ui/HoverMenu.tsx',
      'src/components/ui/CopyMorphButton.tsx',
      'src/components/ui/ChordHudOverlay.tsx',
      'src/components/studio/ReportReadingHud.tsx',
      'src/components/studio/ReportSelectionBar.tsx',
      'src/components/studio/IssueStepperBar.tsx',
      'src/components/chat/GlobalDropOverlay.tsx',
      'src/components/pdf/PdfZoomLightbox.tsx',
      'src/components/pdf/PdfSelectionQuoteBar.tsx',
    ];
    for (const rel of files) {
      const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      assert.doesNotMatch(content, /animate-pulse/, `${rel} must not use animate-pulse blobs`);
      assert.doesNotMatch(content, /bg-white|bg-gray-|text-gray-|#ffffff|#000000/i, `${rel} must use semantic CSS tokens`);
    }
  });
});
