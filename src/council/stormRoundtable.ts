import type {
  ResearchTopicBranch,
  StormBlindSpot,
  StormPersonaCritique,
  StormRoundtableData,
} from './types.ts';

export interface StormPersonaBlueprint {
  id: string;
  personaName: string;
  disciplineLens: string;
  mandate: string;
}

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

function extractReadableText(item: unknown): string {
  if (typeof item === 'string') {
    const trimmed = item.trim();
    return trimmed === '[object Object]' ? '' : trimmed;
  }
  if (typeof item === 'number' || typeof item === 'boolean') {
    return String(item).trim();
  }
  if (!item || typeof item !== 'object') return '';

  if (Array.isArray(item)) {
    return item.map(extractReadableText).filter(Boolean).join('; ').trim();
  }

  const obj = item as Record<string, unknown>;
  const titleVal = typeof obj.title === 'string' ? obj.title.trim() : '';
  const detailKey = [
    'text',
    'point',
    'summary',
    'claim',
    'description',
    'statement',
    'content',
    'consensus',
    'finding',
  ].find((k) => typeof obj[k] === 'string' && (obj[k] as string).trim().length > 0);

  if (titleVal && detailKey) {
    const detailVal = (obj[detailKey] as string).trim();
    if (detailVal.toLowerCase() !== titleVal.toLowerCase()) {
      return detailVal.toLowerCase().startsWith(titleVal.toLowerCase())
        ? detailVal
        : `${titleVal}: ${detailVal}`;
    }
    return titleVal;
  }

  const preferredKeys = [
    'text',
    'point',
    'summary',
    'claim',
    'title',
    'question',
    'query',
    'statement',
    'description',
    'consensus',
    'finding',
    'content',
    'value',
    'label',
    'name',
  ];

  for (const key of preferredKeys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim() && val.trim() !== '[object Object]') {
      return val.trim();
    }
  }

  const fallbackValues = Object.values(obj)
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0 && v.trim() !== '[object Object]')
    .map((v) => v.trim());
  return fallbackValues.join(' — ').trim();
}

export function normalizeStormRoundtable(
  raw: {
    focusPrompt?: string;
    personas?: Array<{
      id?: string;
      personaName?: unknown;
      disciplineLens?: unknown;
      model?: unknown;
      coreThesisChallenge?: unknown;
      keyCritiques?: Array<{ point?: unknown; severity?: string; citedEvidenceIds?: unknown[] }>;
      probingQuestions?: unknown[];
      recommendedQueries?: unknown[];
    }>;
    consensusPoints?: unknown[];
    unresolvedTensions?: Array<{
      topic?: unknown;
      positionA?: unknown;
      positionB?: unknown;
      evidenceIds?: unknown[];
    }>;
    blindSpots?: Array<{
      id?: string;
      title?: unknown;
      description?: unknown;
      raisedBy?: unknown;
      severity?: string;
      suggestedQuery?: unknown;
      addressedInGapFill?: boolean;
    }>;
    targetedFollowUpQueries?: unknown[];
  },
  validEvidenceIds: Set<string>,
): StormRoundtableData {
  const normalizeSeverity = (s?: string): 'high' | 'medium' | 'low' => {
    const low = String(s ?? '').toLowerCase();
    if (low === 'high' || low === 'critical') return 'high';
    if (low === 'low') return 'low';
    return 'medium';
  };

  const filterEvIds = (ids?: unknown[]) =>
    Array.from(
      new Set(
        (ids ?? [])
          .map((id) => extractReadableText(id).replace(/^\[|\]$/g, '').trim())
          .filter((id) => validEvidenceIds.has(id)),
      ),
    );

  const personas: StormPersonaCritique[] = (raw.personas ?? [])
    .map((p, idx) => {
      const personaName = extractReadableText(p?.personaName).slice(0, 80);
      const coreThesisChallenge = extractReadableText(p?.coreThesisChallenge).slice(0, 420);
      if (!personaName || !coreThesisChallenge) return null;
      return {
        id: p.id || `persona-${idx + 1}`,
        personaName,
        disciplineLens: (extractReadableText(p.disciplineLens) || 'Independent Peer Reviewer').slice(0, 100),
        model: extractReadableText(p.model) || 'configured-model',
        coreThesisChallenge,
        keyCritiques: (p.keyCritiques ?? [])
          .map((c) => {
            const point = extractReadableText(c?.point ?? c).slice(0, 320);
            if (!point) return null;
            return {
              point,
              severity: normalizeSeverity(c?.severity),
              citedEvidenceIds: filterEvIds(c?.citedEvidenceIds),
            };
          })
          .filter((c): c is NonNullable<typeof c> => Boolean(c))
          .slice(0, 4),
        probingQuestions: (p.probingQuestions ?? [])
          .map((q) => extractReadableText(q))
          .filter(Boolean)
          .slice(0, 3),
        recommendedQueries: (p.recommendedQueries ?? [])
          .map((q) => extractReadableText(q))
          .filter((q) => q.length >= 6)
          .slice(0, 2),
      };
    })
    .filter((p): p is StormPersonaCritique => Boolean(p))
    .slice(0, 4);

  const blindSpots: StormBlindSpot[] = (raw.blindSpots ?? [])
    .map((b, idx): StormBlindSpot | null => {
      const title = extractReadableText(b?.title).slice(0, 110);
      const description = extractReadableText(b?.description).slice(0, 340);
      if (!title || !description) return null;
      const suggestedQuery = extractReadableText(b?.suggestedQuery).slice(0, 140) || undefined;
      return {
        id: b.id || `bs-${idx + 1}`,
        title,
        description,
        raisedBy: (extractReadableText(b.raisedBy) || personas[0]?.personaName || 'Peer Review Panel').slice(0, 80),
        severity: normalizeSeverity(b.severity),
        suggestedQuery,
        addressedInGapFill: Boolean(b.addressedInGapFill),
      };
    })
    .filter((b): b is StormBlindSpot => Boolean(b))
    .slice(0, 6);

  const querySet = new Set<string>();
  const targetedFollowUpQueries: string[] = [];
  const pushQuery = (q?: unknown) => {
    const clean = extractReadableText(q);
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
      .map((c) => extractReadableText(c))
      .filter(Boolean)
      .slice(0, 5),
    unresolvedTensions: (raw.unresolvedTensions ?? [])
      .map((t) => {
        const topic = extractReadableText(t?.topic).slice(0, 120);
        const positionA = extractReadableText(t?.positionA).slice(0, 260);
        const positionB = extractReadableText(t?.positionB).slice(0, 260);
        if (!topic || !positionA || !positionB) return null;
        return {
          topic,
          positionA,
          positionB,
          evidenceIds: filterEvIds(t?.evidenceIds),
        };
      })
      .filter((t): t is NonNullable<typeof t> => Boolean(t))
      .slice(0, 4),
    blindSpots,
    targetedFollowUpQueries: targetedFollowUpQueries.slice(0, 4),
  };
}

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
