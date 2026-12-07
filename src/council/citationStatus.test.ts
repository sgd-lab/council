import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CitationCheck } from './types';
import {
  buildCitationStatusMaps,
  getCitationStatusDisplay,
  getEpistemicTierDisplay,
  resolveEffectiveCitationVerdict,
} from './citationStatus';

function makeCheck(overrides: Partial<CitationCheck>): CitationCheck {
  return {
    id: overrides.id ?? 'chk-1',
    sectionSlug: overrides.sectionSlug ?? 'findings',
    claimText: overrides.claimText ?? 'Sample claim',
    evidenceId: overrides.evidenceId ?? 'ev-1',
    verdict: overrides.verdict ?? 'verified',
    auditor: overrides.auditor ?? 'auditor',
    auditorNote: overrides.auditorNote ?? 'Checked against excerpt',
    checkedAt: overrides.checkedAt ?? '2026-12-06T00:00:00Z',
  };
}

describe('citationStatus epistemic honesty & severity precedence', () => {
  it('defaults unaudited or missing audit checks to neutral Unaudited (never green Verified)', () => {
    assert.equal(resolveEffectiveCitationVerdict(undefined, undefined), 'unaudited');

    const unauditedFromMissing = getCitationStatusDisplay(undefined, true);
    assert.equal(unauditedFromMissing.label, 'Unaudited');
    assert.equal(unauditedFromMissing.isVerified, false);
    assert.equal(unauditedFromMissing.icon, 'neutral');
    assert.match(unauditedFromMissing.summary, /not yet audited/i);

    const unauditedExplicit = getCitationStatusDisplay('unaudited', true);
    assert.equal(unauditedExplicit.label, 'Unaudited');
    assert.equal(unauditedExplicit.isVerified, false);
    assert.equal(unauditedExplicit.icon, 'neutral');

    const pendingDisplay = getCitationStatusDisplay('pending', true);
    assert.equal(pendingDisplay.isVerified, false);
    assert.equal(pendingDisplay.icon, 'neutral');

    const partialDisplay = getCitationStatusDisplay('partially_supported', true);
    assert.equal(partialDisplay.label, 'Partially supported');
    assert.equal(partialDisplay.shortLabel, 'Partial');
    assert.equal(partialDisplay.isVerified, false);
    assert.equal(partialDisplay.isAlert, true);
    assert.equal(partialDisplay.icon, 'partial');
    assert.equal(partialDisplay.tone, 'text-signal-warn');

    const unlinked = getCitationStatusDisplay(undefined, false);
    assert.equal(unlinked.label, 'Unlinked reference');
    assert.equal(unlinked.isVerified, false);

    const verified = getCitationStatusDisplay('verified', true);
    assert.equal(verified.label, 'Verified source');
    assert.equal(verified.isVerified, true);
    assert.equal(verified.icon, 'verified');
  });

  it('enforces strict worst-case severity precedence: contradicted > unsupported > partially_supported > unaudited > verified', () => {
    const { citationMap, verdictMap } = buildCitationStatusMaps([
      makeCheck({ id: 'c1', evidenceId: 'ev-1', verdict: 'contradicted', auditorNote: 'Direct conflict' }),
      makeCheck({ id: 'c2', evidenceId: 'ev-1', verdict: 'verified', auditorNote: 'Other claim matches' }),
      makeCheck({ id: 'c3', evidenceId: 'ev-2', verdict: 'verified', auditorNote: 'Initial pass' }),
      makeCheck({ id: 'c4', evidenceId: 'ev-2', verdict: 'unsupported', auditorNote: 'Missing figure' }),
      makeCheck({ id: 'c5', evidenceId: 'ev-2', verdict: 'partially_supported', auditorNote: 'Scope drift' }),
      makeCheck({ id: 'c6', evidenceId: 'ev-3', verdict: 'unaudited', auditorNote: 'Audit skipped' }),
      makeCheck({ id: 'c7', evidenceId: 'ev-3', verdict: 'partially_supported', auditorNote: 'Unit mismatch' }),
      makeCheck({ id: 'c8', evidenceId: 'ev-3', verdict: 'verified', auditorNote: 'Other claim checked' }),
      makeCheck({ id: 'c9', evidenceId: 'ev-4', verdict: 'unaudited', auditorNote: 'Pending check' }),
      makeCheck({ id: 'c10', evidenceId: 'ev-4', verdict: 'verified', auditorNote: 'Verified later' }),
      makeCheck({ id: 'c11', evidenceId: 'ev-5', verdict: 'verified', auditorNote: 'All claims match' }),
    ]);

    assert.equal(verdictMap.get('ev-1'), 'contradicted');
    assert.equal(citationMap.get('ev-1')?.id, 'c1');

    assert.equal(verdictMap.get('ev-2'), 'unsupported');
    assert.equal(citationMap.get('ev-2')?.id, 'c4');

    assert.equal(verdictMap.get('ev-3'), 'partially_supported');
    assert.equal(citationMap.get('ev-3')?.id, 'c7');

    assert.equal(verdictMap.get('ev-4'), 'unaudited');
    assert.equal(citationMap.get('ev-4')?.id, 'c9');

    assert.equal(verdictMap.get('ev-5'), 'verified');
    assert.equal(citationMap.get('ev-5')?.id, 'c11');
  });

  it('maps epistemic tiers T1–T4 cleanly', () => {
    assert.equal(getEpistemicTierDisplay(1)?.label, 'T1 Peer-Reviewed');
    assert.equal(getEpistemicTierDisplay(2)?.label, 'T2 Preprint');
    assert.equal(getEpistemicTierDisplay(3)?.label, 'T3 Trade/Press');
    assert.equal(getEpistemicTierDisplay(4)?.label, 'T4 Social/Unverified');
    assert.equal(getEpistemicTierDisplay(undefined), null);
  });
});
