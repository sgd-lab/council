export type RiskOfBiasTool = 'rob2' | 'robins_i' | 'nos_cohort' | 'nos_case_control';

export type RiskOfBiasJudgment =
  | 'low'
  | 'some_concerns'
  | 'moderate'
  | 'serious'
  | 'critical'
  | 'high'
  | 'no_information';

export interface RiskOfBiasDomainTemplate {
  id: string;
  label: string;
  description: string;
  allowedJudgments: RiskOfBiasJudgment[];
  maxStars?: number;
}

export interface RiskOfBiasTemplate {
  tool: RiskOfBiasTool;
  name: string;
  studyDesign: string;
  scoringMode: 'judgment' | 'stars';
  maxTotalStars?: number;
  domains: RiskOfBiasDomainTemplate[];
}

export interface RiskOfBiasDomainInput {
  judgment?: RiskOfBiasJudgment;
  stars?: number;
  rationale?: string;
}

export interface RiskOfBiasDomainResult {
  domainId: string;
  label: string;
  judgment: RiskOfBiasJudgment;
  stars?: number;
  maxStars?: number;
  rationale?: string;
}

export interface RiskOfBiasAssessment {
  evidenceId: string;
  tool: RiskOfBiasTool;
  overallJudgment: RiskOfBiasJudgment;
  overallRationale: string;
  totalStars?: number;
  maxTotalStars?: number;
  qualityTier?: 'good' | 'fair' | 'poor';
  domains: Record<string, RiskOfBiasDomainResult>;
  notes?: string;
  assessor?: string;
  updatedAt: string;
}

export interface RiskOfBiasTrafficLightSummary {
  tool: RiskOfBiasTool;
  totalStudies: number;
  overallCounts: Record<string, number>;
  domainCounts: Record<string, Record<string, number>>;
}

export const RISK_OF_BIAS_TEMPLATES: Record<RiskOfBiasTool, RiskOfBiasTemplate> = {
  rob2: {
    tool: 'rob2',
    name: 'Cochrane RoB 2',
    studyDesign: 'Randomized Controlled Trials',
    scoringMode: 'judgment',
    domains: [
      {
        id: 'D1',
        label: 'Randomization process',
        description: 'Allocation sequence generation, concealment, and baseline imbalances.',
        allowedJudgments: ['low', 'some_concerns', 'high'],
      },
      {
        id: 'D2',
        label: 'Deviations from intended interventions',
        description: 'Effect of assignment or adhering to intervention and blinding.',
        allowedJudgments: ['low', 'some_concerns', 'high'],
      },
      {
        id: 'D3',
        label: 'Missing outcome data',
        description: 'Availability of outcome data for nearly all randomized participants.',
        allowedJudgments: ['low', 'some_concerns', 'high'],
      },
      {
        id: 'D4',
        label: 'Measurement of the outcome',
        description: 'Appropriateness of measurement method and assessor blinding.',
        allowedJudgments: ['low', 'some_concerns', 'high'],
      },
      {
        id: 'D5',
        label: 'Selection of the reported result',
        description: 'Consistency with pre-specified analysis plan without selective reporting.',
        allowedJudgments: ['low', 'some_concerns', 'high'],
      },
    ],
  },
  robins_i: {
    tool: 'robins_i',
    name: 'ROBINS-I',
    studyDesign: 'Non-Randomized Studies of Interventions',
    scoringMode: 'judgment',
    domains: [
      {
        id: 'D1',
        label: 'Confounding',
        description: 'Baseline and time-varying confounding control.',
        allowedJudgments: ['low', 'moderate', 'serious', 'critical', 'no_information'],
      },
      {
        id: 'D2',
        label: 'Selection of participants',
        description: 'Selection into the study based on participant characteristics.',
        allowedJudgments: ['low', 'moderate', 'serious', 'critical', 'no_information'],
      },
      {
        id: 'D3',
        label: 'Classification of interventions',
        description: 'Clear definition and non-differential classification of intervention groups.',
        allowedJudgments: ['low', 'moderate', 'serious', 'critical', 'no_information'],
      },
      {
        id: 'D4',
        label: 'Deviations from intended interventions',
        description: 'Co-interventions and adherence differences across arms.',
        allowedJudgments: ['low', 'moderate', 'serious', 'critical', 'no_information'],
      },
      {
        id: 'D5',
        label: 'Missing data',
        description: 'Proportion and differential nature of missing outcome or covariate data.',
        allowedJudgments: ['low', 'moderate', 'serious', 'critical', 'no_information'],
      },
      {
        id: 'D6',
        label: 'Measurement of outcomes',
        description: 'Blinding of outcome assessors and comparability of outcome assessment.',
        allowedJudgments: ['low', 'moderate', 'serious', 'critical', 'no_information'],
      },
      {
        id: 'D7',
        label: 'Selection of the reported result',
        description: 'Selective reporting across multiple outcome measurements or analyses.',
        allowedJudgments: ['low', 'moderate', 'serious', 'critical', 'no_information'],
      },
    ],
  },
  nos_cohort: {
    tool: 'nos_cohort',
    name: 'Newcastle-Ottawa Scale (Cohort)',
    studyDesign: 'Cohort Studies',
    scoringMode: 'stars',
    maxTotalStars: 9,
    domains: [
      {
        id: 'selection',
        label: 'Selection',
        description: 'Representativeness, non-exposed cohort, exposure ascertainment, baseline outcome absence.',
        allowedJudgments: ['low', 'some_concerns', 'high'],
        maxStars: 4,
      },
      {
        id: 'comparability',
        label: 'Comparability',
        description: 'Control for primary and additional confounders in design or analysis.',
        allowedJudgments: ['low', 'some_concerns', 'high'],
        maxStars: 2,
      },
      {
        id: 'outcome',
        label: 'Outcome',
        description: 'Independent blind assessment, adequate follow-up duration, and cohort retention.',
        allowedJudgments: ['low', 'some_concerns', 'high'],
        maxStars: 3,
      },
    ],
  },
  nos_case_control: {
    tool: 'nos_case_control',
    name: 'Newcastle-Ottawa Scale (Case-Control)',
    studyDesign: 'Case-Control Studies',
    scoringMode: 'stars',
    maxTotalStars: 9,
    domains: [
      {
        id: 'selection',
        label: 'Selection',
        description: 'Case definition adequacy, representativeness, control selection and definition.',
        allowedJudgments: ['low', 'some_concerns', 'high'],
        maxStars: 4,
      },
      {
        id: 'comparability',
        label: 'Comparability',
        description: 'Comparability of cases and controls on primary and secondary confounders.',
        allowedJudgments: ['low', 'some_concerns', 'high'],
        maxStars: 2,
      },
      {
        id: 'exposure',
        label: 'Exposure',
        description: 'Exposure ascertainment, identical method for cases/controls, and non-response rate.',
        allowedJudgments: ['low', 'some_concerns', 'high'],
        maxStars: 3,
      },
    ],
  },
};

export function listRiskOfBiasTemplates(): RiskOfBiasTemplate[] {
  return Object.values(RISK_OF_BIAS_TEMPLATES);
}

export function isValidRiskOfBiasTool(raw: string): raw is RiskOfBiasTool {
  return raw === 'rob2' || raw === 'robins_i' || raw === 'nos_cohort' || raw === 'nos_case_control';
}

function clampStars(raw: number | undefined, maxStars: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(maxStars, Math.round(raw)));
}

function starsToDomainJudgment(stars: number, maxStars: number): RiskOfBiasJudgment {
  const ratio = maxStars > 0 ? stars / maxStars : 0;
  if (ratio >= 0.75) return 'low';
  if (ratio >= 0.5) return 'some_concerns';
  return 'high';
}

export function computeRob2Overall(
  domainJudgments: Record<string, RiskOfBiasJudgment>,
): { overallJudgment: RiskOfBiasJudgment; overallRationale: string } {
  const vals = Object.values(domainJudgments);
  const highCount = vals.filter((j) => j === 'high').length;
  const concernsCount = vals.filter((j) => j === 'some_concerns').length;
  const noInfoCount = vals.filter((j) => j === 'no_information').length;

  if (highCount > 0) {
    return {
      overallJudgment: 'high',
      overallRationale: `High risk of bias in ${highCount} domain(s).`,
    };
  }
  if (concernsCount >= 3) {
    return {
      overallJudgment: 'high',
      overallRationale: `Some concerns across ${concernsCount} domains substantially lowers confidence (elevated to High risk per RoB 2).`,
    };
  }
  if (concernsCount > 0) {
    return {
      overallJudgment: 'some_concerns',
      overallRationale: `Some concerns in ${concernsCount} domain(s) with no high-risk domains.`,
    };
  }
  if (noInfoCount > 0) {
    return {
      overallJudgment: 'some_concerns',
      overallRationale: `Insufficient information in ${noInfoCount} domain(s).`,
    };
  }
  return {
    overallJudgment: 'low',
    overallRationale: 'Low risk of bias across all 5 RoB 2 domains.',
  };
}

export function computeRobinsIOverall(
  domainJudgments: Record<string, RiskOfBiasJudgment>,
): { overallJudgment: RiskOfBiasJudgment; overallRationale: string } {
  const vals = Object.values(domainJudgments);
  if (vals.includes('critical')) {
    return {
      overallJudgment: 'critical',
      overallRationale: 'Critical risk of bias in at least one ROBINS-I domain.',
    };
  }
  if (vals.includes('serious')) {
    return {
      overallJudgment: 'serious',
      overallRationale: 'Serious risk of bias in at least one ROBINS-I domain.',
    };
  }
  if (vals.includes('moderate')) {
    return {
      overallJudgment: 'moderate',
      overallRationale: 'Moderate risk of bias in at least one domain; no serious or critical domains.',
    };
  }
  if (vals.includes('no_information')) {
    return {
      overallJudgment: 'no_information',
      overallRationale: 'No information in one or more domains with no moderate/serious/critical risks identified.',
    };
  }
  return {
    overallJudgment: 'low',
    overallRationale: 'Low risk of bias across all 7 ROBINS-I domains (comparable to a well-performed RCT).',
  };
}

export function computeNosOverall(
  tool: 'nos_cohort' | 'nos_case_control',
  domainStars: Record<string, number>,
): {
  overallJudgment: RiskOfBiasJudgment;
  overallRationale: string;
  totalStars: number;
  qualityTier: 'good' | 'fair' | 'poor';
} {
  const selection = domainStars.selection ?? 0;
  const comparability = domainStars.comparability ?? 0;
  const thirdKey = tool === 'nos_cohort' ? 'outcome' : 'exposure';
  const third = domainStars[thirdKey] ?? 0;
  const totalStars = selection + comparability + third;

  if (totalStars >= 7 && selection >= 3 && comparability >= 1 && third >= 2) {
    return {
      overallJudgment: 'low',
      overallRationale: `Good methodological quality (${totalStars}/9 stars).`,
      totalStars,
      qualityTier: 'good',
    };
  }
  if (totalStars >= 4 && selection >= 2 && comparability >= 1 && third >= 1) {
    return {
      overallJudgment: 'some_concerns',
      overallRationale: `Fair methodological quality (${totalStars}/9 stars).`,
      totalStars,
      qualityTier: 'fair',
    };
  }
  if (totalStars >= 5) {
    return {
      overallJudgment: 'some_concerns',
      overallRationale: `Fair methodological quality (${totalStars}/9 stars; domain imbalance noted).`,
      totalStars,
      qualityTier: 'fair',
    };
  }
  return {
    overallJudgment: 'high',
    overallRationale: `Poor methodological quality (${totalStars}/9 stars).`,
    totalStars,
    qualityTier: 'poor',
  };
}

export function evaluateRiskOfBias(params: {
  evidenceId: string;
  tool: RiskOfBiasTool;
  domains: Record<string, RiskOfBiasDomainInput>;
  notes?: string;
  assessor?: string;
}): RiskOfBiasAssessment {
  const template = RISK_OF_BIAS_TEMPLATES[params.tool];
  const now = new Date().toISOString();
  const normalizedDomains: Record<string, RiskOfBiasDomainResult> = {};
  const domainJudgments: Record<string, RiskOfBiasJudgment> = {};
  const domainStars: Record<string, number> = {};

  for (const dom of template.domains) {
    const input = params.domains[dom.id] ?? {};
    if (template.scoringMode === 'stars') {
      const maxStars = dom.maxStars ?? 3;
      const stars = clampStars(input.stars, maxStars);
      const judgment = input.judgment ?? starsToDomainJudgment(stars, maxStars);
      domainStars[dom.id] = stars;
      domainJudgments[dom.id] = judgment;
      normalizedDomains[dom.id] = {
        domainId: dom.id,
        label: dom.label,
        judgment,
        stars,
        maxStars,
        rationale: input.rationale?.trim() || undefined,
      };
    } else {
      const fallback: RiskOfBiasJudgment =
        params.tool === 'robins_i' ? 'no_information' : 'some_concerns';
      const judgment =
        input.judgment && dom.allowedJudgments.includes(input.judgment)
          ? input.judgment
          : fallback;
      domainJudgments[dom.id] = judgment;
      normalizedDomains[dom.id] = {
        domainId: dom.id,
        label: dom.label,
        judgment,
        rationale: input.rationale?.trim() || undefined,
      };
    }
  }

  if (params.tool === 'rob2') {
    const overall = computeRob2Overall(domainJudgments);
    return {
      evidenceId: params.evidenceId,
      tool: params.tool,
      overallJudgment: overall.overallJudgment,
      overallRationale: overall.overallRationale,
      domains: normalizedDomains,
      notes: params.notes?.trim() || undefined,
      assessor: params.assessor?.trim() || 'human',
      updatedAt: now,
    };
  }

  if (params.tool === 'robins_i') {
    const overall = computeRobinsIOverall(domainJudgments);
    return {
      evidenceId: params.evidenceId,
      tool: params.tool,
      overallJudgment: overall.overallJudgment,
      overallRationale: overall.overallRationale,
      domains: normalizedDomains,
      notes: params.notes?.trim() || undefined,
      assessor: params.assessor?.trim() || 'human',
      updatedAt: now,
    };
  }

  const nosOverall = computeNosOverall(params.tool, domainStars);
  return {
    evidenceId: params.evidenceId,
    tool: params.tool,
    overallJudgment: nosOverall.overallJudgment,
    overallRationale: nosOverall.overallRationale,
    totalStars: nosOverall.totalStars,
    maxTotalStars: template.maxTotalStars,
    qualityTier: nosOverall.qualityTier,
    domains: normalizedDomains,
    notes: params.notes?.trim() || undefined,
    assessor: params.assessor?.trim() || 'human',
    updatedAt: now,
  };
}

export function summarizeRiskOfBias(
  assessments: RiskOfBiasAssessment[],
  tool: RiskOfBiasTool,
): RiskOfBiasTrafficLightSummary {
  const filtered = assessments.filter((a) => a.tool === tool);
  const template = RISK_OF_BIAS_TEMPLATES[tool];
  const overallCounts: Record<string, number> = {};
  const domainCounts: Record<string, Record<string, number>> = {};

  for (const dom of template.domains) {
    domainCounts[dom.id] = {};
  }

  for (const a of filtered) {
    overallCounts[a.overallJudgment] = (overallCounts[a.overallJudgment] ?? 0) + 1;
    for (const dom of template.domains) {
      const domRes = a.domains[dom.id];
      if (!domRes) continue;
      domainCounts[dom.id][domRes.judgment] = (domainCounts[dom.id][domRes.judgment] ?? 0) + 1;
    }
  }

  return {
    tool,
    totalStudies: filtered.length,
    overallCounts,
    domainCounts,
  };
}
