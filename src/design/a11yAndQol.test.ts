import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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

function extractThemeTokens(css: string, selectorRegex: RegExp): Record<string, string> {
  const match = css.match(selectorRegex);
  assert.ok(match, `Could not locate theme block matching ${selectorRegex}`);
  const block = match[1];
  const tokens: Record<string, string> = {};
  for (const lineMatch of block.matchAll(/(--c-[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    tokens[lineMatch[1]] = lineMatch[2];
  }
  return tokens;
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
  const cssPath = path.resolve(process.cwd(), 'src/index.css');
  const css = fs.readFileSync(cssPath, 'utf8');
  const themes = {
    light: extractThemeTokens(css, /:root,\s*\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/),
    sepia: extractThemeTokens(css, /\[data-theme="sepia"\]\s*\{([\s\S]*?)\n\}/),
    dark: extractThemeTokens(css, /\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/),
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
