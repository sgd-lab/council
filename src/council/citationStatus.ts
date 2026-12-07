import type { CitationCheck, CitationVerdict, EpistemicTier } from './types';

export type CitationDisplayIcon = 'verified' | 'partial' | 'alert' | 'neutral';

export interface CitationStatusDisplay {
  verdict: CitationVerdict | 'unlinked';
  label: string;
  shortLabel: string;
  tone: string;
  bg: string;
  summary: string;
  icon: CitationDisplayIcon;
  isAlert: boolean;
  isVerified: boolean;
}

export interface EpistemicTierDisplay {
  tier: EpistemicTier;
  code: string;
  label: string;
  shortLabel: string;
  tone: string;
  bg: string;
}

export function getEpistemicTierDisplay(tier?: EpistemicTier): EpistemicTierDisplay | null {
  switch (tier) {
    case 1:
      return {
        tier: 1,
        code: 'T1',
        label: 'T1 Peer-Reviewed',
        shortLabel: 'T1 Peer-Reviewed',
        tone: 'text-signal-done',
        bg: 'bg-done-tint border-done-border text-signal-done',
      };
    case 2:
      return {
        tier: 2,
        code: 'T2',
        label: 'T2 Preprint',
        shortLabel: 'T2 Preprint',
        tone: 'text-accent',
        bg: 'bg-accent-tint border-hairline-strong text-accent',
      };
    case 3:
      return {
        tier: 3,
        code: 'T3',
        label: 'T3 Trade/Press',
        shortLabel: 'T3 Trade/Press',
        tone: 'text-ink-secondary',
        bg: 'bg-desk border-hairline text-ink-secondary',
      };
    case 4:
      return {
        tier: 4,
        code: 'T4',
        label: 'T4 Social/Unverified',
        shortLabel: 'T4 Social/Unverified',
        tone: 'text-signal-error',
        bg: 'bg-error-tint border-error-border text-signal-error',
      };
    default:
      return null;
  }
}

/**
 * Strict worst-case epistemic severity ordering:
 *   contradicted > unsupported > partially_supported > unaudited / pending > verified
 *
 * A later `verified` check for the same `evidenceId` must NEVER overwrite
 * an earlier `contradicted`, `unsupported`, `partially_supported`, or `unaudited` check.
 */
export const CITATION_VERDICT_SEVERITY: Record<CitationVerdict, number> = {
  contradicted: 5,
  unsupported: 4,
  partially_supported: 3,
  unaudited: 2,
  pending: 2,
  verified: 1,
};

export function getCitationVerdictSeverity(verdict: CitationVerdict | undefined): number {
  if (!verdict) return 0;
  return CITATION_VERDICT_SEVERITY[verdict] ?? 0;
}

/**
 * Builds per-evidenceId citation lookup maps using strict worst-case severity precedence:
 * contradicted > unsupported > partially_supported > unaudited/pending > verified.
 */
export function buildCitationStatusMaps(citations: readonly CitationCheck[]): {
  citationMap: Map<string, CitationCheck>;
  verdictMap: Map<string, CitationVerdict>;
} {
  const citationMap = new Map<string, CitationCheck>();
  const verdictMap = new Map<string, CitationVerdict>();

  for (const check of citations) {
    const evId = check.evidenceId;
    if (!evId) continue;

    const incomingSeverity = getCitationVerdictSeverity(check.verdict);
    const existingCheck = citationMap.get(evId);
    const existingSeverity = getCitationVerdictSeverity(existingCheck?.verdict);

    if (!existingCheck || incomingSeverity > existingSeverity) {
      citationMap.set(evId, check);
      verdictMap.set(evId, check.verdict);
    } else if (
      incomingSeverity === existingSeverity &&
      !existingCheck.auditorNote?.trim() &&
      check.auditorNote?.trim()
    ) {
      citationMap.set(evId, check);
      verdictMap.set(evId, check.verdict);
    }
  }

  return { citationMap, verdictMap };
}

/**
 * Resolves the effective verdict for a citation badge or dossier.
 * Never fabricates `verified` when no audit check exists.
 */
export function resolveEffectiveCitationVerdict(
  citationCheck?: CitationCheck,
  explicitVerdict?: CitationVerdict,
): CitationVerdict {
  const fromCheck = citationCheck?.verdict;
  if (fromCheck && explicitVerdict) {
    return getCitationVerdictSeverity(fromCheck) >= getCitationVerdictSeverity(explicitVerdict)
      ? fromCheck
      : explicitVerdict;
  }
  const candidate = fromCheck ?? explicitVerdict;
  if (
    candidate === 'contradicted' ||
    candidate === 'unsupported' ||
    candidate === 'partially_supported' ||
    candidate === 'unaudited' ||
    candidate === 'pending' ||
    candidate === 'verified'
  ) {
    return candidate;
  }
  return 'unaudited';
}

/**
 * Maps an effective verdict + record presence to epistemically honest UI copy and styling.
 * Green `Verified source` is reserved STRICTLY for `verdict === 'verified'`.
 */
export function getCitationStatusDisplay(
  verdict: CitationVerdict | undefined,
  hasRecord: boolean,
): CitationStatusDisplay {
  if (verdict === 'contradicted') {
    return {
      verdict: 'contradicted',
      label: 'Source conflict',
      shortLabel: 'Conflict',
      tone: 'text-signal-error',
      bg: 'bg-error-tint border-error-border text-signal-error',
      summary: 'Another indexed source contradicts this claim. Open the dossier to compare.',
      icon: 'alert',
      isAlert: true,
      isVerified: false,
    };
  }

  if (verdict === 'unsupported') {
    return {
      verdict: 'unsupported',
      label: 'Unsupported claim',
      shortLabel: 'Unsupported',
      tone: 'text-signal-warn',
      bg: 'bg-warn-tint border-warn-border text-signal-warn',
      summary: 'Auditor flagged a coverage gap and requested a corroborating primary source.',
      icon: 'alert',
      isAlert: true,
      isVerified: false,
    };
  }

  if (verdict === 'partially_supported') {
    return {
      verdict: 'partially_supported',
      label: 'Partially supported',
      shortLabel: 'Partial',
      tone: 'text-signal-warn',
      bg: 'bg-warn-tint border-warn-border text-signal-warn',
      summary: 'Source partially entails this claim; check scope, units, or timeframe qualifiers.',
      icon: 'partial',
      isAlert: true,
      isVerified: false,
    };
  }

  if (verdict === 'verified') {
    return {
      verdict: 'verified',
      label: 'Verified source',
      shortLabel: 'Verified',
      tone: 'text-signal-done',
      bg: 'bg-done-tint border-done-border text-signal-done',
      summary: 'Claim verified directly against the retrieved primary source excerpt.',
      icon: 'verified',
      isAlert: false,
      isVerified: true,
    };
  }

  if (!hasRecord) {
    return {
      verdict: 'unlinked',
      label: 'Unlinked reference',
      shortLabel: 'Unlinked',
      tone: 'text-ink-muted',
      bg: 'bg-desk border-hairline text-ink-secondary',
      summary: 'Reference anchor not matched to an indexed evidence record yet.',
      icon: 'neutral',
      isAlert: false,
      isVerified: false,
    };
  }

  return {
    verdict: verdict === 'pending' ? 'pending' : 'unaudited',
    label: 'Unaudited',
    shortLabel: 'Unaudited',
    tone: 'text-ink-muted',
    bg: 'bg-desk border-hairline text-ink-secondary',
    summary: 'Indexed source — claim not yet audited.',
    icon: 'neutral',
    isAlert: false,
    isVerified: false,
  };
}
