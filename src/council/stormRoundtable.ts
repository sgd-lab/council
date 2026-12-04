import type {
  ResearchTopicBranch,
  StormBlindSpot,
  StormPersonaCritique,
  StormRoundtableData,
} from './types';

export interface StormPersonaBlueprint {
  id: string;
  personaName: string;
  disciplineLens: string;
  mandate: string;
}

/**
 * Deterministically selects 3 domain-calibrated expert critic personas for Stanford STORM
 * multi-perspective peer-review debate across scientific, mathematical, biomedical, and policy domains.
 */
export function selectStormPersonasForTopic(
  topic: string,
  branches: Array<Pick<ResearchTopicBranch, 'topic' | 'subtopics'>> = [],
): StormPersonaBlueprint[] {
  const combined = `${topic} ${branches.map((b) => `${b.topic} ${b.subtopics.join(' ')}`).join(' ')}`.toLowerCase();

  if (/\b(clinical|trial|biomed|crispr|gene|therapy|protein|drug|cancer|oncology|neuro|patient|disease|pharma|medical)\b/.test(combined)) {
    return [
      {
        id: 'persona-biostats',
        personaName: 'Dr. Elena Rostova',
        disciplineLens: 'Clinical Trials & Biostatistical Rigor',
        mandate: 'Interrogate sample sizes, statistical power, p-hacking, confounding endpoints, and Phase I/II vs. Phase III generalizability.',
      },
      {
        id: 'persona-mechanistic',
        personaName: 'Prof. Kenji Takahashi',
        disciplineLens: 'Mechanistic Biology & Reproducibility',
        mandate: 'Challenge causal pathway claims, off-target molecular effects, in-vitro vs. in-vivo translation gaps, and independent replication.',
      },
      {
        id: 'persona-regulatory',
        personaName: 'Dr. Miriam Al-Mansoor',
        disciplineLens: 'FDA/EMA Regulatory & Safety Economics',
        mandate: 'Probe long-term adverse event monitoring, CMC manufacturing bottlenecks, payer reimbursement, and real-world deployment barriers.',
      },
    ];
  }

  if (/\b(theorem|proof|algebra|topology|manifold|prime|equation|quantum|physics|particle|cosmology|entropy|algorithm|complexity|neural|transformer|scaling|optimization|math)\b/.test(combined)) {
    return [
      {
        id: 'persona-formal',
        personaName: 'Prof. Henri Delacroix',
        disciplineLens: 'Mathematical & Theoretical Rigor',
        mandate: 'Audit formal bounds, asymptotic assumptions, hidden constants, edge-case counterexamples, and proof or derivation gaps.',
      },
      {
        id: 'persona-empirical',
        personaName: 'Dr. Priya Subramanian',
        disciplineLens: 'Experimental & Benchmark Reproducibility',
        mandate: 'Challenge benchmark leakage, ablation omissions, compute-normalized comparisons, and variance across experimental regimes.',
      },
      {
        id: 'persona-systems',
        personaName: 'Dr. Marcus Vance',
        disciplineLens: 'Physical Hardware & Systems Scaling Limits',
        mandate: 'Test whether theoretical gains survive real-world memory bandwidth, thermal/energy ceilings, noise, and deployment latency.',
      },
    ];
  }

  if (/\b(grid|power|energy|nuclear|smr|battery|electrolyte|climate|solar|fusion|transmission|supply chain|manufacturing|robotics|freight|autonom)\b/.test(combined)) {
    return [
      {
        id: 'persona-physics-eng',
        personaName: 'Dr. Astrid Lindholm',
        disciplineLens: 'Systems Engineering & Physical Bottlenecks',
        mandate: 'Challenge thermodynamic/material yields, grid interconnection physics, manufacturing defect rates, and real-world engineering tolerances.',
      },
      {
        id: 'persona-unit-econ',
        personaName: 'Dr. David Okafor',
        disciplineLens: 'Capital Economics & First-of-a-Kind Cost Risk',
        mandate: 'Interrogate LCOE/$/kWh assumptions, FOAK-to-NOAK learning curves, financing rates, supply-chain concentration, and cost overrun history.',
      },
      {
        id: 'persona-policy',
        personaName: 'Dr. Claire Beaumont',
        disciplineLens: 'Regulatory Licensing & Geopolitical Constraints',
        mandate: 'Surface permitting queues, NRC/EU licensing precedents, local opposition, tariff/export controls, and policy reversal failure modes.',
      },
    ];
  }

  return [
    {
      id: 'persona-method',
      personaName: 'Dr. Henrik Solberg',
      disciplineLens: 'Empirical Methodology & Evidence Quality',
      mandate: 'Challenge data provenance, selection bias, unverified extrapolations, and missing primary-source baselines.',
    },
    {
      id: 'persona-contrarian',
      personaName: 'Dr. Amara Osei',
      disciplineLens: 'Adversarial Counter-Hypothesis Reviewer',
      mandate: 'Construct the strongest steelman counter-argument against the central thesis and surface contradictory peer-reviewed evidence.',
    },
    {
      id: 'persona-implementation',
      personaName: 'Dr. Lucia Fernandez',
      disciplineLens: 'Operational, Economic & Policy Feasibility',
      mandate: 'Probe real-world execution timelines, hidden capex/opex frictions, regulatory hurdles, and structural failure modes.',
    },
  ];
}

/**
 * Validates and normalizes raw LLM STORM roundtable output, ensuring all cited evidence IDs exist
 * and deduplicating follow-up search queries.
 */
export function normalizeStormRoundtable(
  raw: {
    focusPrompt?: string;
    personas?: Array<{
      id?: string;
      personaName?: string;
      disciplineLens?: string;
      model?: string;
      coreThesisChallenge?: string;
      keyCritiques?: Array<{ point?: string; severity?: string; citedEvidenceIds?: string[] }>;
      probingQuestions?: string[];
      recommendedQueries?: string[];
    }>;
    consensusPoints?: string[];
    unresolvedTensions?: Array<{
      topic?: string;
      positionA?: string;
      positionB?: string;
      evidenceIds?: string[];
    }>;
    blindSpots?: Array<{
      id?: string;
      title?: string;
      description?: string;
      raisedBy?: string;
      severity?: string;
      suggestedQuery?: string;
      addressedInGapFill?: boolean;
    }>;
    targetedFollowUpQueries?: string[];
  },
  validEvidenceIds: Set<string>,
): StormRoundtableData {
  const normalizeSeverity = (s?: string): 'high' | 'medium' | 'low' => {
    const low = String(s ?? '').toLowerCase();
    if (low === 'high' || low === 'critical') return 'high';
    if (low === 'low') return 'low';
    return 'medium';
  };

  const filterEvIds = (ids?: string[]) =>
    Array.from(
      new Set(
        (ids ?? [])
          .map((id) => String(id).replace(/^\[|\]$/g, '').trim())
          .filter((id) => validEvidenceIds.has(id)),
      ),
    );

  const personas: StormPersonaCritique[] = (raw.personas ?? [])
    .filter((p) => Boolean(p?.personaName && p?.coreThesisChallenge))
    .slice(0, 4)
    .map((p, idx) => ({
      id: p.id || `persona-${idx + 1}`,
      personaName: String(p.personaName).trim().slice(0, 80),
      disciplineLens: String(p.disciplineLens || 'Independent Peer Reviewer').trim().slice(0, 100),
      model: String(p.model || 'configured-model').trim(),
      coreThesisChallenge: String(p.coreThesisChallenge).trim().slice(0, 420),
      keyCritiques: (p.keyCritiques ?? [])
        .filter((c) => Boolean(c?.point?.trim()))
        .slice(0, 4)
        .map((c) => ({
          point: String(c.point).trim().slice(0, 320),
          severity: normalizeSeverity(c.severity),
          citedEvidenceIds: filterEvIds(c.citedEvidenceIds),
        })),
      probingQuestions: (p.probingQuestions ?? [])
        .map((q) => String(q).trim())
        .filter(Boolean)
        .slice(0, 3),
      recommendedQueries: (p.recommendedQueries ?? [])
        .map((q) => String(q).trim())
        .filter((q) => q.length >= 6)
        .slice(0, 2),
    }));

  const blindSpots: StormBlindSpot[] = (raw.blindSpots ?? [])
    .filter((b) => Boolean(b?.title?.trim() && b?.description?.trim()))
    .slice(0, 6)
    .map((b, idx) => ({
      id: b.id || `bs-${idx + 1}`,
      title: String(b.title).trim().slice(0, 110),
      description: String(b.description).trim().slice(0, 340),
      raisedBy: String(b.raisedBy || personas[0]?.personaName || 'Peer Review Panel').trim().slice(0, 80),
      severity: normalizeSeverity(b.severity),
      suggestedQuery: b.suggestedQuery?.trim().slice(0, 140) || undefined,
      addressedInGapFill: Boolean(b.addressedInGapFill),
    }));

  const querySet = new Set<string>();
  const targetedFollowUpQueries: string[] = [];
  const pushQuery = (q?: string) => {
    const clean = (q ?? '').trim();
    if (clean.length < 8) return;
    const key = clean.toLowerCase();
    if (querySet.has(key)) return;
    querySet.add(key);
    targetedFollowUpQueries.push(clean.slice(0, 140));
  };

  for (const q of raw.targetedFollowUpQueries ?? []) pushQuery(q);
  for (const b of blindSpots) pushQuery(b.suggestedQuery);
  for (const p of personas) {
    for (const q of p.recommendedQueries) pushQuery(q);
  }

  return {
    generatedAt: new Date().toISOString(),
    focusPrompt: raw.focusPrompt?.trim() || undefined,
    personas,
    consensusPoints: (raw.consensusPoints ?? [])
      .map((c) => String(c).trim())
      .filter(Boolean)
      .slice(0, 5),
    unresolvedTensions: (raw.unresolvedTensions ?? [])
      .filter((t) => Boolean(t?.topic?.trim() && t?.positionA?.trim() && t?.positionB?.trim()))
      .slice(0, 4)
      .map((t) => ({
        topic: String(t.topic).trim().slice(0, 120),
        positionA: String(t.positionA).trim().slice(0, 260),
        positionB: String(t.positionB).trim().slice(0, 260),
        evidenceIds: filterEvIds(t.evidenceIds),
      })),
    blindSpots,
    targetedFollowUpQueries: targetedFollowUpQueries.slice(0, 4),
  };
}

/**
 * Formats STORM peer-review findings into a concise adversarial brief for the Chief Editor
 * and Specialist Chapter Authors so blind spots & unresolved tensions are directly addressed.
 */
export function formatStormCritiqueForSynthesis(roundtable?: StormRoundtableData | null): string {
  if (!roundtable || roundtable.personas.length === 0) return '';
  const lines: string[] = [
    '### Multi-Perspective Peer-Review Roundtable (Address These Critiques Directly in Synthesis)',
  ];
  if (roundtable.unresolvedTensions.length > 0) {
    lines.push('**Unresolved Literature Tensions (present both sides fairly):**');
    for (const t of roundtable.unresolvedTensions) {
      const refs = t.evidenceIds.length > 0 ? ` [${t.evidenceIds.join(', ')}]` : '';
      lines.push(`- ${t.topic}${refs}: View A (${t.positionA}) vs. View B (${t.positionB})`);
    }
  }
  if (roundtable.blindSpots.length > 0) {
    lines.push('**Peer-Review Blind Spots & Risk Flags:**');
    for (const b of roundtable.blindSpots.slice(0, 5)) {
      lines.push(`- [${b.severity.toUpperCase()}] ${b.title} (${b.raisedBy}): ${b.description}`);
    }
  }
  return lines.join('\n');
}
