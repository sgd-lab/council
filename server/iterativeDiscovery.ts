import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { normalizeDoi, normalizeOpenAlexId, type AcademicPaperResult } from '../src/council/academicGraph';
import { tokenizeForBm25 } from '../src/council/ragCore';
import {
  expandAcademicCitationGraph,
  normalizeArxivId,
  resolveOpenAccessFullText,
  runAcademicSearchProvider,
  type ExtendedAcademicPaperResult,
} from './academicSearch';
import {
  appendDiscoveryQueryLog,
  completeDiscoveryRun,
  createDiscoveryRun,
  exportDiscoveryReplayManifest,
  updateDiscoveryRunSubQueries,
  type DiscoveryOperationType,
  type DiscoveryReplayExecutor,
  type DiscoveryReplayManifest,
  type DiscoveryReplayManifestEntry,
  type DiscoveryRunRecord,
  type DiscoverySaturationMetrics,
} from './discoveryAuditLog';
import { rerankCandidates, rerankLocalSync, type RerankCandidate, type RerankerProviderId } from './reranker';

export type IterativeDiscoveryProviderId = 'openalex' | 'semantic_scholar' | 'pubmed' | 'europe_pmc' | 'arxiv' | 'core';
export const ALL_DISCOVERY_PROVIDERS: readonly IterativeDiscoveryProviderId[] = [
  'openalex', 'semantic_scholar', 'pubmed', 'europe_pmc', 'arxiv', 'core',
] as const;

export type ConstraintCategory = 'topic' | 'population' | 'method' | 'outcome' | 'temporal' | 'modality';

export interface DiscoveryConstraint {
  id: string;
  label: string;
  category: ConstraintCategory;
  requiredTerms: string[];
  synonyms: string[];
  weight: number;
  yearMin?: number;
  yearMax?: number;
}

export interface DecomposedSubQuery {
  id: string;
  query: string;
  targetConstraintIds: string[];
  preferredProviders: IterativeDiscoveryProviderId[];
  rationale: string;
  roundHint: number;
}

export interface QuestionDecompositionResult {
  originalPrompt: string;
  constraints: DiscoveryConstraint[];
  subQueries: DecomposedSubQuery[];
  plannerUsed: 'deterministic' | 'llm_hook';
}

export interface QueryPlannerContext {
  prompt: string;
  constraints: DiscoveryConstraint[];
  roundNumber: number;
  uncoveredConstraintIds: string[];
  topSeedTitles: string[];
}

export type QueryPlannerHook = (
  ctx: QueryPlannerContext,
) => Promise<DecomposedSubQuery[] | null> | DecomposedSubQuery[] | null;

interface BasePaperFields {
  title: string;
  url: string;
  abstract: string;
  authors: string[];
  venue?: string;
  publicationYear?: number;
  publishedDate?: string;
  doi?: string;
  pmid?: string;
  pmcid?: string;
  arxivId?: string;
  openAlexId?: string;
  semanticScholarId?: string;
  openAccessUrl?: string;
  fullText?: string;
}

export interface RawDiscoveredPaper extends BasePaperFields {
  provider: IterativeDiscoveryProviderId;
  citationCount?: number;
  isOpenAccess?: boolean;
  isRetracted?: boolean;
  referencedIds?: string[];
  citingIds?: string[];
  citationHop?: number;
  citationRelation?: 'seed' | 'reference' | 'cited_by' | 'co_cited';
  citedFromPaperId?: string;
  coCitationCount?: number;
}

export interface RerankedPassage {
  passageIndex: number;
  text: string;
  rerankScore: number;
  finalScore: number;
}

export interface DiscoveredPaper extends BasePaperFields {
  canonicalId: string;
  providers: IterativeDiscoveryProviderId[];
  primaryProvider: IterativeDiscoveryProviderId;
  citationCount: number;
  isOpenAccess: boolean;
  isRetracted: boolean;
  referencedIds: string[];
  citingIds: string[];
  citationHop: number;
  citationRelations: Array<'seed' | 'reference' | 'cited_by' | 'co_cited'>;
  coCitationCount: number;
  discoveredInRound: number;
  fullTextSource?: string;
  topPassages: RerankedPassage[];
  matchedConstraintIds: string[];
  uncoveredConstraintIds: string[];
  constraintCoverage: number;
  abstractRerankScore: number;
  passageRerankScore: number;
  compositeScore: number;
}

export interface DiscoveryExecutionAdapter {
  searchProvider(params: {
    provider: IterativeDiscoveryProviderId;
    query: string;
    maxResults: number;
    yearMin?: number;
    yearMax?: number;
    signal?: AbortSignal;
  }): Promise<RawDiscoveredPaper[]>;
  fetchBackwardCitations?(params: { seed: DiscoveredPaper; maxResults: number; hop: 1 | 2; signal?: AbortSignal }): Promise<RawDiscoveredPaper[]>;
  fetchForwardCitations?(params: { seed: DiscoveredPaper; maxResults: number; hop: 1 | 2; signal?: AbortSignal }): Promise<RawDiscoveredPaper[]>;
  fetchCoCitations?(params: { seeds: DiscoveredPaper[]; maxResults: number; hop: 1 | 2; signal?: AbortSignal }): Promise<RawDiscoveredPaper[]>;
  fetchFullText?(params: { paper: DiscoveredPaper; signal?: AbortSignal }): Promise<{ fullText: string; source: string } | null>;
}

export interface IterativeDiscoveryOptions {
  runId?: string;
  providers?: IterativeDiscoveryProviderId[];
  maxRounds?: number;
  minRounds?: number;
  maxResultsPerQuery?: number;
  maxSeedsPerHop?: number;
  maxCitationsPerSeed?: number;
  maxCitationHops?: 0 | 1 | 2;
  includeCoCitations?: boolean;
  maxFullTextFetches?: number;
  topK?: number;
  saturationThreshold?: number;
  rerankerProvider?: RerankerProviderId;
  queryPlannerHook?: QueryPlannerHook;
  adapter?: DiscoveryExecutionAdapter;
  auditDb?: DatabaseSync;
  signal?: AbortSignal;
  now?: () => string;
}

export interface IterativeDiscoveryRoundSummary {
  roundNumber: number;
  subQueriesExecuted: number;
  citationOpsExecuted: number;
  newUniquePapers: number;
  cumulativeUniquePapers: number;
  constraintCoverageRatio: number;
  marginalGainRatio: number;
  saturated: boolean;
}

export interface IterativeDiscoveryResult {
  runId: string;
  prompt: string;
  decomposition: QuestionDecompositionResult;
  papers: DiscoveredPaper[];
  allUniquePapers: DiscoveredPaper[];
  roundSummaries: IterativeDiscoveryRoundSummary[];
  saturationMetrics: DiscoverySaturationMetrics;
  auditRun: DiscoveryRunRecord;
  replayManifest: DiscoveryReplayManifest;
}

const FULL_TEXT_CONCURRENCY = 6;

const STOPWORDS = new Set(
  'the and for with from that this into onto over under within without across among about above below between through during before after since until where when what which while whose their there these those have has had were been being using used based study studies paper papers research analysis effect effects impact role evaluation evaluating comparing comparison versus find identify review evidence recent novel high low more less than also both each such only very'.split(
    ' ',
  ),
);

const DOMAIN_SYNONYMS: Record<string, string[]> = {
  randomized: ['rct', 'randomised', 'controlled trial'], rct: ['randomized', 'controlled trial'],
  clinical: ['patient', 'therapeutic', 'trial'], elderly: ['older adults', 'geriatric', 'aged'],
  pediatric: ['children', 'adolescent', 'paediatric'], cancer: ['oncology', 'tumor', 'carcinoma', 'malignancy'],
  diabetes: ['glycemic', 't2dm', 'insulin resistance'], alzheimer: ['dementia', 'neurodegenerative', 'amyloid'],
  battery: ['lithium', 'electrolyte', 'cathode', 'energy storage'], electrolyte: ['solid-state', 'ionic conductivity', 'separator'],
  solar: ['photovoltaic', 'perovskite', 'pv'], perovskite: ['photovoltaic', 'solar cell', 'halide'],
  transformer: ['attention', 'llm', 'language model'], llm: ['large language model', 'foundation model', 'transformer'],
  retrieval: ['rag', 'search', 'dense passage'], rag: ['retrieval-augmented', 'retrieval augmented', 'grounding'],
  quantization: ['int4', 'int8', 'low-bit', 'compression'], pruning: ['sparsity', 'compression', 'distillation'],
  climate: ['warming', 'emissions', 'decarbonization'], carbon: ['co2', 'sequestration', 'capture'],
  crispr: ['gene editing', 'cas9', 'base editing'], protein: ['folding', 'structure prediction', 'polypeptide'],
  microbiome: ['gut microbiota', 'metagenomic', 'dysbiosis'], vaccine: ['immunization', 'mrna', 'antigen'],
  robotics: ['manipulation', 'embodied', 'control policy'], autonomous: ['self-driving', 'navigation', 'planning'],
  federated: ['decentralized', 'privacy-preserving', 'fl'], differential: ['privacy', 'dp-sgd', 'epsilon'],
  graph: ['gnn', 'message passing', 'network'], multimodal: ['vision-language', 'vlm', 'cross-modal'],
  benchmark: ['dataset', 'evaluation', 'leaderboard'], ablation: ['sensitivity', 'component analysis'],
  longitudinal: ['cohort', 'follow-up', 'prospective'], meta: ['meta-analysis', 'systematic review', 'pooled'],
  mortality: ['survival', 'overall survival', 'death'], efficacy: ['effectiveness', 'response rate', 'outcome'],
  toxicity: ['adverse events', 'safety', 'side effects'], latency: ['throughput', 'inference speed', 'runtime'],
  accuracy: ['precision', 'recall', 'f1'], robustness: ['adversarial', 'out-of-distribution', 'generalization'],
  hallucination: ['factuality', 'faithfulness', 'grounding'], catalyst: ['catalysis', 'electrocatalyst', 'overpotential'],
  hydrogen: ['electrolysis', 'fuel cell', 'green hydrogen'], superconductor: ['critical temperature', 'cuprate', 'hydride'],
  quantum: ['qubit', 'error correction', 'fault-tolerant'], fusion: ['tokamak', 'plasma', 'magnetic confinement'],
  antibiotic: ['antimicrobial', 'resistance', 'amr'], sepsis: ['bacteremia', 'intensive care', 'icu'],
  stroke: ['cerebrovascular', 'thrombectomy', 'ischemic'], epilepsy: ['seizure', 'eeg', 'anticonvulsant'],
  depression: ['mdd', 'antidepressant', 'psychiatric'], obesity: ['glp-1', 'weight loss', 'bariatric'],
  hypertension: ['blood pressure', 'antihypertensive', 'cardiovascular'], asthma: ['bronchodilator', 'airway', 'respiratory'],
  malaria: ['plasmodium', 'antimalarial', 'artemisinin'], tuberculosis: ['mycobacterium', 'tb', 'rifampicin'],
};

const STUDY_MODALITY_PATTERNS: Array<{ pattern: RegExp; label: string; terms: string[]; synonyms: string[] }> = [
  { pattern: /\b(randomized|randomised|rct|controlled trial)\b/i, label: 'Randomized Controlled Trial', terms: ['randomized', 'trial'], synonyms: ['rct', 'randomised', 'controlled trial', 'double-blind'] },
  { pattern: /\b(meta-analysis|systematic review|pooled analysis)\b/i, label: 'Systematic Review / Meta-Analysis', terms: ['meta-analysis', 'systematic'], synonyms: ['systematic review', 'pooled', 'prisma'] },
  { pattern: /\b(longitudinal|prospective cohort|cohort study)\b/i, label: 'Longitudinal Cohort', terms: ['longitudinal', 'cohort'], synonyms: ['prospective', 'follow-up', 'observational'] },
  { pattern: /\b(in vivo|animal model|murine|mouse)\b/i, label: 'In Vivo Experimental', terms: ['vivo', 'animal'], synonyms: ['in vivo', 'murine', 'preclinical'] },
  { pattern: /\b(in vitro|cell line|assay)\b/i, label: 'In Vitro Assay', terms: ['vitro', 'assay'], synonyms: ['in vitro', 'cellular', 'cell culture'] },
  { pattern: /\b(benchmark|ablation|empirical evaluation)\b/i, label: 'Empirical Benchmark / Ablation', terms: ['benchmark', 'ablation'], synonyms: ['evaluation', 'empirical', 'baseline'] },
  { pattern: /\b(open-source|open weight|reproducible)\b/i, label: 'Open-Source / Reproducible', terms: ['open-source', 'open'], synonyms: ['open weight', 'reproducible', 'public code'] },
  { pattern: /\b(phase\s*(?:i{1,3}|[123]))\b/i, label: 'Clinical Trial Phase', terms: ['phase', 'clinical'], synonyms: ['trial', 'safety', 'efficacy'] },
];

type PaperIdentifierFields = Pick<BasePaperFields, 'doi' | 'pmid' | 'arxivId' | 'openAlexId' | 'semanticScholarId' | 'title'>;

const normalizeTitleKey = (title: string): string => title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 100);
const normalizePmid = (raw?: string | null): string | undefined => {
  if (!raw) return undefined;
  const cleaned = raw.replace(/^pmid:\s*/i, '').trim();
  return /^\d{4,12}$/.test(cleaned) ? cleaned : undefined;
};

function collectPaperAliasKeys(paper: PaperIdentifierFields): string[] {
  const keys: string[] = [];
  const doi = normalizeDoi(paper.doi);
  if (doi) keys.push(`doi:${doi}`);
  const pmid = normalizePmid(paper.pmid);
  if (pmid) keys.push(`pmid:${pmid}`);
  const arxiv = normalizeArxivId(paper.arxivId)?.replace(/v\d+$/i, '');
  if (arxiv) keys.push(`arxiv:${arxiv}`);
  const oa = normalizeOpenAlexId(paper.openAlexId);
  if (oa) keys.push(`openalex:${oa}`);
  const s2 = paper.semanticScholarId?.trim();
  if (s2) keys.push(`s2:${s2.toLowerCase()}`);
  const titleKey = normalizeTitleKey(paper.title);
  if (titleKey) keys.push(`title:${titleKey}`);
  return keys;
}

export const canonicalizePaperId = (paper: PaperIdentifierFields): string =>
  collectPaperAliasKeys(paper)[0] ?? `title:${normalizeTitleKey(paper.title)}`;

function createDefaultDiscoveredPaper(
  overrides: Partial<DiscoveredPaper> & Pick<DiscoveredPaper, 'canonicalId' | 'title'>,
): DiscoveredPaper {
  return {
    providers: ['openalex'],
    primaryProvider: 'openalex',
    url: '',
    abstract: '',
    authors: [],
    citationCount: 0,
    isOpenAccess: false,
    isRetracted: false,
    referencedIds: [],
    citingIds: [],
    citationHop: 0,
    citationRelations: ['seed'],
    coCitationCount: 0,
    discoveredInRound: 1,
    topPassages: [],
    matchedConstraintIds: [],
    uncoveredConstraintIds: [],
    constraintCoverage: 0,
    abstractRerankScore: 0,
    passageRerankScore: 0,
    compositeScore: 0,
    ...overrides,
  };
}

function extractTemporalConstraint(prompt: string): { yearMin?: number; yearMax?: number; label?: string } {
  const rangeMatch = prompt.match(/\b(19\d{2}|20\d{2})\s*(?:-|–|to)\s*(19\d{2}|20\d{2})\b/i);
  if (rangeMatch) {
    const [yearMin, yearMax] = [Number(rangeMatch[1]), Number(rangeMatch[2])].sort((a, b) => a - b);
    return { yearMin, yearMax, label: `Published ${yearMin}-${yearMax}` };
  }
  const sinceMatch = prompt.match(/\b(?:since|after|from)\s+(19\d{2}|20\d{2})\b/i);
  if (sinceMatch) return { yearMin: Number(sinceMatch[1]), label: `Published >= ${Number(sinceMatch[1])}` };
  const beforeMatch = prompt.match(/\b(?:before|prior to|until)\s+(19\d{2}|20\d{2})\b/i);
  if (beforeMatch) return { yearMax: Number(beforeMatch[1]), label: `Published <= ${Number(beforeMatch[1])}` };
  return {};
}

function selectProvidersForText(text: string, available: IterativeDiscoveryProviderId[]): IterativeDiscoveryProviderId[] {
  const lower = text.toLowerCase();
  const isBio =
    /\b(clinical|trial|patient|disease|cancer|tumor|protein|gene|genomic|crispr|mrna|vaccine|drug|pharma|therapeutic|neuroscience|neuron|cell|immune|antibiotic|pathology|epidemiolog|biomed|cohort|placebo|receptor|enzyme|microbiome|sepsis|stroke|diabetes|alzheimer|obesity|asthma|malaria|tuberculosis|mortality|toxicity)\b/.test(
      lower,
    );
  const isStemCs =
    /\b(transformer|llm|neural|diffusion|quantization|pruning|rag|retrieval|algorithm|compiler|quantum|qubit|fusion|plasma|battery|electrolyte|perovskite|photovoltaic|catalyst|robotics|autonomous|federated|cryptograph|graph|multimodal|benchmark|ablation|latency|arxiv)\b/.test(
      lower,
    );
  const preferred: IterativeDiscoveryProviderId[] = [
    'openalex',
    ...(isBio ? (['pubmed', 'europe_pmc'] as const) : []),
    ...(isStemCs ? (['semantic_scholar', 'arxiv'] as const) : []),
    'semantic_scholar',
    'core',
    ...(!isBio ? (['europe_pmc', 'pubmed'] as const) : []),
    ...(!isStemCs ? (['arxiv'] as const) : []),
  ];
  const ordered = Array.from(new Set(preferred)).filter((p) => available.includes(p));
  return ordered.length > 0 ? ordered : [...available];
}

const extractSignificantTerms = (clause: string): string[] =>
  Array.from(new Set(tokenizeForBm25(clause).filter((t) => t.length >= 3 && !STOPWORDS.has(t) && !/^\d{4}$/.test(t))));

function expandSynonymsForTerms(terms: string[]): string[] {
  const out = new Set<string>();
  for (const term of terms) {
    for (const s of DOMAIN_SYNONYMS[term] ?? []) out.add(s);
    for (const [k, vals] of Object.entries(DOMAIN_SYNONYMS)) {
      if (k.length >= 4 && term.startsWith(k)) for (const s of vals) out.add(s);
    }
  }
  return Array.from(out).slice(0, 8);
}

function classifyClauseCategory(clause: string, index: number): ConstraintCategory {
  const lower = clause.toLowerCase();
  if (/\b(patient|elderly|pediatric|adult|cohort|population|hospital|icu|mouse|murine|human)\b/.test(lower)) return 'population';
  if (/\b(mortality|survival|efficacy|accuracy|latency|throughput|efficiency|conductivity|toxicity|safety|hallucination|recall|precision|cost|yield)\b/.test(lower)) return 'outcome';
  if (/\b(using|via|method|algorithm|architecture|model|trial|benchmark|ablation|assay|mechanism|framework)\b/.test(lower)) return 'method';
  return index === 0 ? 'topic' : index === 1 ? 'method' : 'outcome';
}

export async function decomposeMultiConstraintQuestion(
  prompt: string,
  options: { providers?: IterativeDiscoveryProviderId[]; queryPlannerHook?: QueryPlannerHook } = {},
): Promise<QuestionDecompositionResult> {
  const availableProviders = options.providers?.length ? options.providers : [...ALL_DISCOVERY_PROVIDERS];
  const cleanedPrompt = prompt.replace(/\s+/g, ' ').trim();
  const constraints: DiscoveryConstraint[] = [];

  const temporal = extractTemporalConstraint(cleanedPrompt);
  if (temporal.yearMin !== undefined || temporal.yearMax !== undefined) {
    constraints.push({
      id: 'c_temporal',
      label: temporal.label ?? 'Temporal Constraint',
      category: 'temporal',
      requiredTerms: [],
      synonyms: [],
      weight: 0.9,
      yearMin: temporal.yearMin,
      yearMax: temporal.yearMax,
    });
  }

  STUDY_MODALITY_PATTERNS.forEach((spec, i) => {
    if (spec.pattern.test(cleanedPrompt)) {
      constraints.push({
        id: `c_mod_${i + 1}`,
        label: spec.label,
        category: 'modality',
        requiredTerms: spec.terms,
        synonyms: spec.synonyms,
        weight: 1.0,
      });
    }
  });

  const rawClauses = cleanedPrompt
    .split(/\s*(?:;|,|\band\b|\bwith\b|\busing\b|\bvia\b|\bin\b|\bfor\b|\bunder\b|\bcomparing\b|\bversus\b|\bvs\.?\b|\btargeting\b|\bmeasuring\b|\bwithout\b)\s*/i)
    .map((c) => c.trim())
    .filter((c) => c.length >= 3);

  const usedTermSignatures = new Set<string>();
  let clauseIdx = 0;
  for (const clause of rawClauses) {
    if (clauseIdx >= 6) break;
    const terms = extractSignificantTerms(clause);
    if (terms.length === 0) continue;
    const groups =
      rawClauses.length === 1 && terms.length >= 6
        ? Array.from({ length: Math.min(3, Math.ceil(terms.length / 3)) }, (_, g) => terms.slice(g * 3, g * 3 + 3)).filter((g) => g.length > 0)
        : [terms.slice(0, 4)];
    for (const groupTerms of groups) {
      const sig = [...groupTerms].sort().join('|');
      if (usedTermSignatures.has(sig)) continue;
      usedTermSignatures.add(sig);
      clauseIdx += 1;
      constraints.push({
        id: `c_facet_${clauseIdx}`,
        label: groups.length > 1 ? groupTerms.join(' ') : clause.slice(0, 80),
        category: classifyClauseCategory(groupTerms.join(' '), clauseIdx - 1),
        requiredTerms: groupTerms,
        synonyms: expandSynonymsForTerms(groupTerms),
        weight: clauseIdx === 1 ? 1.3 : 1.0,
      });
      if (clauseIdx >= 6) break;
    }
  }

  if (constraints.every((c) => c.category === 'temporal')) {
    const fallbackTerms = extractSignificantTerms(cleanedPrompt).slice(0, 6);
    constraints.push({
      id: 'c_facet_1',
      label: cleanedPrompt.slice(0, 80),
      category: 'topic',
      requiredTerms: fallbackTerms.length > 0 ? fallbackTerms : [cleanedPrompt.toLowerCase()],
      synonyms: expandSynonymsForTerms(fallbackTerms),
      weight: 1.2,
    });
  }

  const rankedProviders = selectProvidersForText(cleanedPrompt, availableProviders);
  const nonTemporal = constraints.filter((c) => c.category !== 'temporal');
  const subQueries: DecomposedSubQuery[] = [];
  const seenQueryNorm = new Set<string>();

  const pushSubQuery = (
    query: string,
    targetConstraintIds: string[],
    preferredProviders: IterativeDiscoveryProviderId[],
    rationale: string,
    roundHint: number,
  ) => {
    const normalized = query.replace(/\s+/g, ' ').trim();
    const key = normalized.toLowerCase();
    if (!normalized || seenQueryNorm.has(key)) return;
    seenQueryNorm.add(key);
    subQueries.push({
      id: `sq_${subQueries.length + 1}`,
      query: normalized,
      targetConstraintIds,
      preferredProviders: preferredProviders.length > 0 ? preferredProviders : rankedProviders,
      rationale,
      roundHint,
    });
  };

  const termsPerFacet = nonTemporal.length <= 2 ? 4 : 3;
  const coreTerms = Array.from(new Set(nonTemporal.flatMap((c) => c.requiredTerms.slice(0, termsPerFacet)))).slice(0, 8);
  pushSubQuery(
    coreTerms.join(' ') || cleanedPrompt,
    nonTemporal.map((c) => c.id),
    rankedProviders,
    'Conjunctive multi-constraint core query across primary providers',
    1,
  );

  if (nonTemporal.length >= 2) {
    for (let i = 0; i < Math.min(nonTemporal.length, 4); i += 1) {
      const primary = nonTemporal[i];
      const partner = nonTemporal[(i + 1) % nonTemporal.length];
      const combined = Array.from(new Set([...primary.requiredTerms.slice(0, 3), ...partner.requiredTerms.slice(0, 3)])).join(' ');
      pushSubQuery(
        combined,
        [primary.id, partner.id],
        selectProvidersForText(combined, availableProviders),
        `Facet pair query targeting ${primary.label} + ${partner.label}`,
        1,
      );
    }
  }

  for (const constraint of nonTemporal.slice(0, 4)) {
    if (constraint.synonyms.length === 0) continue;
    const synQuery = Array.from(new Set([nonTemporal[0]?.requiredTerms[0] ?? '', ...constraint.synonyms.slice(0, 3)].filter(Boolean))).join(' ');
    pushSubQuery(synQuery, [constraint.id], selectProvidersForText(synQuery, availableProviders), `Synonym-expanded facet query for ${constraint.label}`, 2);
  }

  let plannerUsed: 'deterministic' | 'llm_hook' = 'deterministic';
  if (options.queryPlannerHook) {
    try {
      const planned = await options.queryPlannerHook({
        prompt: cleanedPrompt,
        constraints,
        roundNumber: 1,
        uncoveredConstraintIds: constraints.map((c) => c.id),
        topSeedTitles: [],
      });
      if (planned?.length) {
        plannerUsed = 'llm_hook';
        for (const sq of planned) {
          pushSubQuery(sq.query, sq.targetConstraintIds, sq.preferredProviders.filter((p) => availableProviders.includes(p)), sq.rationale, sq.roundHint);
        }
      }
    } catch {
      plannerUsed = 'deterministic';
    }
  }

  return { originalPrompt: cleanedPrompt, constraints, subQueries, plannerUsed };
}

function evaluateConstraintsForPaper(
  paper: Pick<DiscoveredPaper, 'title' | 'abstract' | 'venue' | 'publicationYear' | 'fullText'> & { topPassages?: RerankedPassage[] },
  constraints: DiscoveryConstraint[],
): { matchedConstraintIds: string[]; uncoveredConstraintIds: string[]; constraintCoverage: number } {
  if (constraints.length === 0) return { matchedConstraintIds: [], uncoveredConstraintIds: [], constraintCoverage: 1 };
  const passageText = (paper.topPassages ?? []).map((p) => p.text).join(' ');
  const corpusText = `${paper.title} ${paper.abstract} ${paper.venue ?? ''} ${passageText} ${paper.fullText?.slice(0, 4000) ?? ''}`.toLowerCase();
  const corpusTokens = new Set(tokenizeForBm25(corpusText));
  const matchedConstraintIds: string[] = [];
  const uncoveredConstraintIds: string[] = [];
  let totalWeight = 0;
  let matchedWeight = 0;

  for (const constraint of constraints) {
    totalWeight += constraint.weight;
    let satisfied = false;
    if (constraint.category === 'temporal') {
      const y = paper.publicationYear;
      satisfied = y !== undefined && (constraint.yearMin === undefined || y >= constraint.yearMin) && (constraint.yearMax === undefined || y <= constraint.yearMax);
    } else {
      const termHits = constraint.requiredTerms.filter((t) => {
        const lower = t.toLowerCase();
        return corpusTokens.has(lower) || corpusText.includes(lower);
      }).length;
      const requiredRatio = constraint.requiredTerms.length > 0 ? termHits / constraint.requiredTerms.length : 0;
      const synonymHit = constraint.synonyms.some((syn) => syn.length >= 2 && corpusText.includes(syn.toLowerCase()));
      satisfied = requiredRatio >= 0.5 || termHits >= 2 || synonymHit;
    }
    if (satisfied) {
      matchedConstraintIds.push(constraint.id);
      matchedWeight += constraint.weight;
    } else {
      uncoveredConstraintIds.push(constraint.id);
    }
  }
  return { matchedConstraintIds, uncoveredConstraintIds, constraintCoverage: totalWeight > 0 ? Number((matchedWeight / totalWeight).toFixed(4)) : 1 };
}

export function chunkFullTextIntoPassages(fullText: string, chunkChars = 650, overlapChars = 120, maxPassages = 24): string[] {
  const cleaned = fullText.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  if (cleaned.length <= chunkChars) return [cleaned];
  const passages: string[] = [];
  const step = Math.max(100, chunkChars - overlapChars);
  for (let start = 0; start < cleaned.length && passages.length < maxPassages; start += step) {
    const slice = cleaned.slice(start, start + chunkChars).trim();
    if (slice.length >= 40) passages.push(slice);
    if (start + chunkChars >= cleaned.length) break;
  }
  return passages;
}

class CanonicalPaperRegistry {
  private readonly aliasToCanonical = new Map<string, string>();
  private readonly papersByCanonical = new Map<string, DiscoveredPaper>();

  public size = (): number => this.papersByCanonical.size;
  public all = (): DiscoveredPaper[] => Array.from(this.papersByCanonical.values());
  public get = (canonicalId: string): DiscoveredPaper | undefined => this.papersByCanonical.get(canonicalId);

  public ingestBatch(rawPapers: RawDiscoveredPaper[], roundNumber: number): { newlyDiscoveredIds: string[]; canonicalIds: string[] } {
    const newlyDiscoveredIds: string[] = [];
    const canonicalIds: string[] = [];

    for (const raw of rawPapers) {
      if (!raw.title || raw.title.trim().length < 3 || raw.isRetracted) continue;
      const aliases = collectPaperAliasKeys(raw);
      const existingCanonical = aliases.map((a) => this.aliasToCanonical.get(a)).find(Boolean);
      const relation = raw.citationRelation ?? 'seed';

      if (!existingCanonical) {
        const canonicalId = canonicalizePaperId(raw);
        this.papersByCanonical.set(
          canonicalId,
          createDefaultDiscoveredPaper({
            canonicalId,
            providers: [raw.provider],
            primaryProvider: raw.provider,
            title: raw.title.trim(),
            url: raw.url,
            abstract: raw.abstract.trim(),
            authors: raw.authors.slice(0, 12),
            venue: raw.venue,
            publicationYear: raw.publicationYear,
            publishedDate: raw.publishedDate,
            doi: normalizeDoi(raw.doi),
            pmid: normalizePmid(raw.pmid),
            pmcid: raw.pmcid?.trim(),
            arxivId: normalizeArxivId(raw.arxivId),
            openAlexId: normalizeOpenAlexId(raw.openAlexId),
            semanticScholarId: raw.semanticScholarId?.trim(),
            citationCount: Math.max(0, raw.citationCount ?? 0),
            isOpenAccess: Boolean(raw.isOpenAccess || raw.openAccessUrl),
            isRetracted: Boolean(raw.isRetracted),
            openAccessUrl: raw.openAccessUrl,
            referencedIds: Array.from(new Set(raw.referencedIds ?? [])),
            citingIds: Array.from(new Set(raw.citingIds ?? [])),
            citationHop: raw.citationHop ?? 0,
            citationRelations: [relation],
            coCitationCount: raw.coCitationCount ?? (relation === 'co_cited' ? 1 : 0),
            discoveredInRound: roundNumber,
            fullText: raw.fullText,
          }),
        );
        for (const alias of aliases) this.aliasToCanonical.set(alias, canonicalId);
        newlyDiscoveredIds.push(canonicalId);
        canonicalIds.push(canonicalId);
      } else {
        const prev = this.papersByCanonical.get(existingCanonical)!;
        if (!prev.providers.includes(raw.provider)) prev.providers.push(raw.provider);
        const trimmedAbs = raw.abstract.trim();
        if (trimmedAbs.length > prev.abstract.length) prev.abstract = trimmedAbs;
        if (raw.authors.length > prev.authors.length) prev.authors = raw.authors.slice(0, 12);
        prev.venue ||= raw.venue;
        prev.publicationYear ??= raw.publicationYear;
        prev.publishedDate ||= raw.publishedDate;
        prev.doi ||= normalizeDoi(raw.doi);
        prev.pmid ||= normalizePmid(raw.pmid);
        prev.pmcid ||= raw.pmcid?.trim();
        prev.arxivId ||= normalizeArxivId(raw.arxivId);
        prev.openAlexId ||= normalizeOpenAlexId(raw.openAlexId);
        prev.semanticScholarId ||= raw.semanticScholarId?.trim();
        prev.citationCount = Math.max(prev.citationCount, raw.citationCount ?? 0);
        prev.isOpenAccess = prev.isOpenAccess || Boolean(raw.isOpenAccess || raw.openAccessUrl);
        prev.openAccessUrl ||= raw.openAccessUrl;
        if (raw.referencedIds?.length) prev.referencedIds = Array.from(new Set([...prev.referencedIds, ...raw.referencedIds]));
        if (raw.citingIds?.length) prev.citingIds = Array.from(new Set([...prev.citingIds, ...raw.citingIds]));
        if (!prev.citationRelations.includes(relation)) prev.citationRelations.push(relation);
        prev.citationHop = Math.min(prev.citationHop, raw.citationHop ?? prev.citationHop);
        if (relation === 'co_cited' || (raw.coCitationCount ?? 0) > 0) prev.coCitationCount += Math.max(1, raw.coCitationCount ?? 1);
        if (raw.fullText && (!prev.fullText || raw.fullText.length > prev.fullText.length)) prev.fullText = raw.fullText;
        for (const alias of aliases) this.aliasToCanonical.set(alias, existingCanonical);
        canonicalIds.push(existingCanonical);
      }
    }
    return { newlyDiscoveredIds, canonicalIds };
  }
}

export function deduplicateDiscoveredPapers(papers: RawDiscoveredPaper[], roundNumber = 1): DiscoveredPaper[] {
  const registry = new CanonicalPaperRegistry();
  registry.ingestBatch(papers, roundNumber);
  return registry.all();
}

async function scoreAndRerankPapers(params: {
  prompt: string;
  constraints: DiscoveryConstraint[];
  papers: DiscoveredPaper[];
  rerankerProvider: RerankerProviderId;
  signal?: AbortSignal;
}): Promise<DiscoveredPaper[]> {
  const { prompt, constraints, papers, rerankerProvider, signal } = params;
  if (papers.length === 0) return [];
  for (const paper of papers) Object.assign(paper, evaluateConstraintsForPaper(paper, constraints));

  const rerankInput: RerankCandidate[] = papers.map((p) => ({
    id: p.canonicalId,
    title: p.title,
    text: p.abstract || p.title,
    baseScore: p.constraintCoverage,
  }));
  const rerankOut =
    rerankerProvider === 'local'
      ? rerankLocalSync(prompt, rerankInput, { topK: papers.length, blendWeight: 0.6 })
      : await rerankCandidates(prompt, rerankInput, { provider: rerankerProvider, topK: papers.length, blendWeight: 0.6, signal });
  const rerankById = new Map(rerankOut.items.map((item) => [item.id, item]));

  for (const paper of papers) {
    paper.abstractRerankScore = rerankById.get(paper.canonicalId)?.rerankScore ?? 0;
    if (paper.fullText && paper.topPassages.length === 0) {
      const passages = chunkFullTextIntoPassages(paper.fullText);
      if (passages.length > 0) {
        const passageRanked = rerankLocalSync(
          prompt,
          passages.map((text, idx) => ({ id: `${paper.canonicalId}#p${idx}`, title: paper.title, text })),
          { topK: Math.min(4, passages.length), blendWeight: 0.8 },
        );
        paper.topPassages = passageRanked.items.map((item) => ({
          passageIndex: item.index,
          text: passages[item.index],
          rerankScore: item.rerankScore,
          finalScore: item.finalScore,
        }));
        paper.passageRerankScore = paper.topPassages[0]?.rerankScore ?? 0;
        Object.assign(paper, evaluateConstraintsForPaper(paper, constraints));
      }
    }
    const citationSignal = Math.min(1, Math.log10(paper.citationCount + 1) / 4);
    const coCitationSignal = Math.min(1, paper.coCitationCount * 0.25);
    const oaSignal = paper.isOpenAccess ? 0.04 : 0;
    const providerCorroboration = Math.min(0.08, (paper.providers.length - 1) * 0.03);
    const bestTextRerank = Math.max(paper.abstractRerankScore, paper.passageRerankScore);
    paper.compositeScore = Number(
      Math.min(1, 0.46 * paper.constraintCoverage + 0.32 * bestTextRerank + 0.08 * citationSignal + 0.06 * coCitationSignal + oaSignal + providerCorroboration).toFixed(4),
    );
  }

  return papers.sort(
    (a, b) =>
      b.compositeScore - a.compositeScore ||
      b.constraintCoverage - a.constraintCoverage ||
      b.abstractRerankScore - a.abstractRerankScore ||
      b.citationCount - a.citationCount ||
      a.canonicalId.localeCompare(b.canonicalId),
  );
}

function computeCorpusConstraintCoverage(
  rankedPapers: DiscoveredPaper[],
  constraints: DiscoveryConstraint[],
  topK: number,
): { ratio: number; uncoveredIds: string[] } {
  if (constraints.length === 0) return { ratio: 1, uncoveredIds: [] };
  const covered = new Set(rankedPapers.slice(0, Math.max(1, topK)).flatMap((p) => p.matchedConstraintIds));
  const uncoveredIds = constraints.filter((c) => !covered.has(c.id)).map((c) => c.id);
  return { ratio: Number(((constraints.length - uncoveredIds.length) / constraints.length).toFixed(4)), uncoveredIds };
}

function buildAdaptiveFollowUpQueries(params: {
  roundNumber: number;
  constraints: DiscoveryConstraint[];
  uncoveredConstraintIds: string[];
  topSeeds: DiscoveredPaper[];
  providers: IterativeDiscoveryProviderId[];
  executedQueryKeys: Set<string>;
}): DecomposedSubQuery[] {
  const { roundNumber, constraints, uncoveredConstraintIds, topSeeds, providers, executedQueryKeys } = params;
  const out: DecomposedSubQuery[] = [];
  const seedTerms = Array.from(new Set(topSeeds.slice(0, 4).flatMap((s) => extractSignificantTerms(s.title).slice(0, 3)))).slice(0, 6);
  const nonTemporal = constraints.filter((c) => c.category !== 'temporal');
  const targetConstraints = uncoveredConstraintIds.length > 0 ? nonTemporal.filter((c) => uncoveredConstraintIds.includes(c.id)) : nonTemporal;

  for (const constraint of targetConstraints.slice(0, 4)) {
    const candidates: string[] = [];
    if (constraint.synonyms.length > 0 && seedTerms.length > 0) candidates.push(Array.from(new Set([...seedTerms.slice(0, 2), ...constraint.synonyms.slice(0, 3)])).join(' '));
    if (constraint.requiredTerms.length > 0 && seedTerms.length > 0) candidates.push(Array.from(new Set([...constraint.requiredTerms.slice(0, 3), ...seedTerms.slice(0, 2)])).join(' '));
    if (constraint.synonyms.length > 0) candidates.push(Array.from(new Set([...constraint.requiredTerms.slice(0, 2), ...constraint.synonyms.slice(0, 2)])).join(' '));

    for (const candidate of candidates) {
      const normalized = candidate.replace(/\s+/g, ' ').trim();
      const key = normalized.toLowerCase();
      if (!normalized || executedQueryKeys.has(key)) continue;
      executedQueryKeys.add(key);
      out.push({
        id: `sq_r${roundNumber}_${out.length + 1}`,
        query: normalized,
        targetConstraintIds: [constraint.id],
        preferredProviders: selectProvidersForText(normalized, providers),
        rationale: `Adaptive round ${roundNumber} follow-up targeting ${constraint.label}`,
        roundHint: roundNumber,
      });
      if (out.length >= 4) return out;
    }
  }
  return out;
}

function mapAcademicResultToRaw(
  paper: AcademicPaperResult | ExtendedAcademicPaperResult,
  provider: IterativeDiscoveryProviderId,
): RawDiscoveredPaper {
  const extended = paper as ExtendedAcademicPaperResult;
  return {
    provider,
    title: paper.title,
    url: paper.url,
    abstract: paper.abstract,
    authors: paper.authors,
    venue: paper.venue,
    publicationYear: paper.publicationYear,
    publishedDate: paper.publishedDate,
    doi: paper.doi,
    pmid: paper.pmid,
    pmcid: extended.pmcid,
    arxivId: paper.arxivId,
    openAlexId: paper.openAlexId,
    semanticScholarId: extended.semanticScholarId,
    citationCount: paper.citationCount,
    isOpenAccess: paper.isOpenAccess,
    isRetracted: paper.isRetracted,
    openAccessUrl: paper.isOpenAccess ? paper.url : undefined,
    referencedIds: paper.referencedWorkIds,
    citationHop: paper.citationHop,
    citationRelation: paper.citationRelation === 'related' ? 'co_cited' : paper.citationRelation,
    citedFromPaperId: paper.citedFromEvidenceId,
    coCitationCount: extended.coCitationCount,
  };
}

export function createLiveDiscoveryAdapter(fetchImpl: typeof fetch = fetch): DiscoveryExecutionAdapter {
  const toSeedEvidence = (seed: DiscoveredPaper, includeRefs: boolean) => ({
    id: seed.canonicalId,
    title: seed.title,
    url: seed.url,
    query: seed.title,
    rawSnippet: seed.abstract,
    extractedFacts: [],
    retrievedBy: 'iterative_discovery' as const,
    retrievedAt: new Date().toISOString(),
    provider: 'openalex' as const,
    openAlexId: seed.openAlexId,
    doi: seed.doi,
    citationCount: seed.citationCount,
    referencedWorkIds: includeRefs ? seed.referencedIds : [],
  });

  const expandSingleSeed = async (
    seed: DiscoveredPaper,
    relation: 'reference' | 'cited_by',
    maxResults: number,
    hop: 1 | 2,
    signal?: AbortSignal,
  ): Promise<RawDiscoveredPaper[]> => {
    if (!seed.openAlexId) return [];
    const expanded = await expandAcademicCitationGraph({
      seedEvidence: [toSeedEvidence(seed, relation === 'reference')],
      queryTerms: extractSignificantTerms(seed.title),
      existingUrls: new Set([seed.url]),
      existingDois: new Set(seed.doi ? [seed.doi] : []),
      maxExpandedPapers: maxResults,
      maxHops: 1,
      includeCoCitations: false,
      maxSeeds: 1,
      signal,
      fetchImpl,
    });
    return expanded.expanded
      .filter((p) => p.citationRelation === relation)
      .slice(0, maxResults)
      .map((p) => ({ ...mapAcademicResultToRaw(p, 'openalex'), citationHop: hop, citationRelation: relation, citedFromPaperId: seed.canonicalId }));
  };

  return {
    async searchProvider({ provider, query, maxResults, signal }) {
      return (await runAcademicSearchProvider(provider, query, maxResults, signal, fetchImpl)).map((p) => mapAcademicResultToRaw(p, provider));
    },
    fetchBackwardCitations: ({ seed, maxResults, hop, signal }) => expandSingleSeed(seed, 'reference', maxResults, hop, signal),
    fetchForwardCitations: ({ seed, maxResults, hop, signal }) => expandSingleSeed(seed, 'cited_by', maxResults, hop, signal),
    async fetchCoCitations({ seeds, maxResults, hop, signal }) {
      const openAlexSeeds = seeds.filter((s) => Boolean(s.openAlexId));
      if (openAlexSeeds.length === 0) return [];
      const expanded = await expandAcademicCitationGraph({
        seedEvidence: openAlexSeeds.map((seed) => toSeedEvidence(seed, true)),
        queryTerms: extractSignificantTerms(openAlexSeeds.map((s) => s.title).join(' ')),
        existingUrls: new Set(openAlexSeeds.map((s) => s.url)),
        existingDois: new Set(openAlexSeeds.map((s) => s.doi).filter((d): d is string => Boolean(d))),
        maxExpandedPapers: maxResults,
        maxHops: 1,
        includeCoCitations: true,
        maxSeeds: openAlexSeeds.length,
        signal,
        fetchImpl,
      });
      return expanded.expanded.slice(0, maxResults).map((p) => ({ ...mapAcademicResultToRaw(p, 'openalex'), citationHop: hop, citationRelation: 'co_cited' as const }));
    },
    async fetchFullText({ paper, signal }) {
      const resolved = await resolveOpenAccessFullText(
        { doi: paper.doi, arxivId: paper.arxivId, pmid: paper.pmid, url: paper.openAccessUrl ?? paper.url },
        signal,
      );
      return resolved?.fullTextMarkdown && resolved.fullTextMarkdown.length >= 120
        ? { fullText: resolved.fullTextMarkdown, source: resolved.source }
        : null;
    },
  };
}

function buildMinimalSeedForReplay(qp: Record<string, unknown>): DiscoveredPaper {
  const canonicalId = String(qp.seedCanonicalId ?? qp.paperCanonicalId ?? 'unknown');
  return createDefaultDiscoveredPaper({
    canonicalId,
    title: String(qp.seedTitle ?? canonicalId),
    url: String(qp.seedUrl ?? ''),
    doi: typeof qp.seedDoi === 'string' ? qp.seedDoi : undefined,
    pmid: typeof qp.seedPmid === 'string' ? qp.seedPmid : undefined,
    arxivId: typeof qp.seedArxivId === 'string' ? qp.seedArxivId : undefined,
    openAlexId: typeof qp.seedOpenAlexId === 'string' ? qp.seedOpenAlexId : undefined,
    referencedIds: Array.isArray(qp.referencedIds) ? (qp.referencedIds as string[]) : [],
  });
}

export function createReplayExecutorFromAdapter(adapter: DiscoveryExecutionAdapter): DiscoveryReplayExecutor {
  const summarize = (hits: RawDiscoveredPaper[]) => ({ rawHitCount: hits.length, paperIds: hits.map((h) => canonicalizePaperId(h)) });
  return async (entry: DiscoveryReplayManifestEntry) => {
    const qp = entry.queryParams;
    const hop = (Number(qp.hop ?? 1) === 2 ? 2 : 1) as 1 | 2;
    if (entry.operationType === 'provider_search') {
      return summarize(await adapter.searchProvider({
        provider: entry.providerName as IterativeDiscoveryProviderId,
        query: entry.subQuery,
        maxResults: Number(qp.maxResults ?? 15),
        yearMin: typeof qp.yearMin === 'number' ? qp.yearMin : undefined,
        yearMax: typeof qp.yearMax === 'number' ? qp.yearMax : undefined,
      }));
    }
    if (entry.operationType === 'citation_backward' && adapter.fetchBackwardCitations) {
      return summarize(await adapter.fetchBackwardCitations({ seed: buildMinimalSeedForReplay(qp), maxResults: Number(qp.maxResults ?? 10), hop }));
    }
    if (entry.operationType === 'citation_forward' && adapter.fetchForwardCitations) {
      return summarize(await adapter.fetchForwardCitations({ seed: buildMinimalSeedForReplay(qp), maxResults: Number(qp.maxResults ?? 10), hop }));
    }
    if (entry.operationType === 'co_citation' && adapter.fetchCoCitations) {
      const seedIds = Array.isArray(qp.seedIds) ? (qp.seedIds as string[]) : [];
      return summarize(await adapter.fetchCoCitations({
        seeds: seedIds.map((id) => buildMinimalSeedForReplay({ seedCanonicalId: id, seedTitle: id })),
        maxResults: Number(qp.maxResults ?? 10),
        hop,
      }));
    }
    if (entry.operationType === 'full_text_fetch' && adapter.fetchFullText) {
      const ft = await adapter.fetchFullText({ paper: buildMinimalSeedForReplay(qp) });
      return { rawHitCount: ft ? 1 : 0, paperIds: [] };
    }
    return { rawHitCount: 0, paperIds: [] };
  };
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, async () => {
      while (nextIndex < items.length) {
        const current = nextIndex++;
        results[current] = await worker(items[current], current);
      }
    }),
  );
  return results;
}

export async function runIterativeDiscovery(
  prompt: string,
  options: IterativeDiscoveryOptions = {},
): Promise<IterativeDiscoveryResult> {
  const providers = options.providers?.length ? options.providers : [...ALL_DISCOVERY_PROVIDERS];
  const maxRounds = Math.max(1, Math.min(6, options.maxRounds ?? 3));
  const minRounds = Math.max(1, Math.min(maxRounds, options.minRounds ?? 2));
  const maxResultsPerQuery = Math.max(2, Math.min(50, options.maxResultsPerQuery ?? 12));
  const maxSeedsPerHop = Math.max(1, Math.min(12, options.maxSeedsPerHop ?? 5));
  const maxCitationsPerSeed = Math.max(1, Math.min(30, options.maxCitationsPerSeed ?? 8));
  const maxCitationHops = options.maxCitationHops ?? 2;
  const includeCoCitations = options.includeCoCitations ?? true;
  const maxFullTextFetches = Math.max(0, Math.min(20, options.maxFullTextFetches ?? 6));
  const topK = Math.max(1, Math.min(100, options.topK ?? 25));
  const saturationThreshold = options.saturationThreshold ?? 0.08;
  const rerankerProvider = options.rerankerProvider ?? 'local';
  const adapter = options.adapter ?? createLiveDiscoveryAdapter();
  const auditDb = options.auditDb;
  const nowFn = options.now ?? (() => new Date().toISOString());

  const decomposition = await decomposeMultiConstraintQuestion(prompt, { providers, queryPlannerHook: options.queryPlannerHook });
  const temporalConstraint = decomposition.constraints.find((c) => c.category === 'temporal');
  const runId = options.runId ?? `disc_${crypto.randomUUID()}`;

  createDiscoveryRun({
    runId,
    initialPrompt: decomposition.originalPrompt,
    decomposedSubQueries: decomposition.subQueries.map((s) => s.query),
    providers,
    config: { maxRounds, minRounds, maxResultsPerQuery, maxSeedsPerHop, maxCitationsPerSeed, maxCitationHops, includeCoCitations, maxFullTextFetches, topK, saturationThreshold, rerankerProvider },
    startedAt: nowFn(),
    db: auditDb,
  });

  const registry = new CanonicalPaperRegistry();
  const executedQueryKeys = new Set<string>();
  const allSubQueryTexts = new Set<string>(decomposition.subQueries.map((s) => s.query));
  const expandedSeedIdsHop1 = new Set<string>();
  const expandedSeedIdsHop2 = new Set<string>();
  const fetchedFullTextIds = new Set<string>();
  const roundSummaries: IterativeDiscoveryRoundSummary[] = [];

  let sequenceIndex = 0;
  let totalRawHits = 0;
  let consecutiveLowGainRounds = 0;
  let finalStatus: 'completed' | 'saturated' | 'aborted' = 'completed';
  let latestSaturation: DiscoverySaturationMetrics = {
    roundNumber: 0,
    newUniquePapersThisStep: 0,
    cumulativeUniquePapers: 0,
    marginalGainRatio: 0,
    constraintCoverageRatio: 0,
    uncoveredConstraintIds: decomposition.constraints.map((c) => c.id),
    saturated: false,
  };

  const scorePapers = (papers: DiscoveredPaper[]) =>
    scoreAndRerankPapers({ prompt: decomposition.originalPrompt, constraints: decomposition.constraints, papers, rerankerProvider, signal: options.signal });

  const logStep = (params: {
    round: number;
    operationType: DiscoveryOperationType;
    providerName: string;
    subQuery: string;
    queryParams: Record<string, unknown>;
    latencyMs: number;
    rawHitCount: number;
    newlyDiscoveredPaperIds: string[];
    errorMessage: string | null;
    useLatestSaturation?: boolean;
  }) => {
    sequenceIndex += 1;
    const cum = registry.size();
    const saturationMetrics: DiscoverySaturationMetrics = params.useLatestSaturation
      ? latestSaturation
      : {
          ...latestSaturation,
          roundNumber: params.round,
          newUniquePapersThisStep: params.newlyDiscoveredPaperIds.length,
          cumulativeUniquePapers: cum,
          marginalGainRatio: Number((params.newlyDiscoveredPaperIds.length / Math.max(1, cum)).toFixed(4)),
          saturated: params.operationType === 'provider_search' ? false : latestSaturation.saturated,
        };
    appendDiscoveryQueryLog({
      runId,
      sequenceIndex,
      roundNumber: params.round,
      operationType: params.operationType,
      providerName: params.providerName,
      subQuery: params.subQuery,
      queryParams: params.queryParams,
      executedAt: nowFn(),
      latencyMs: params.latencyMs,
      rawHitCount: params.rawHitCount,
      newlyDiscoveredPaperIds: params.newlyDiscoveredPaperIds,
      cumulativeUniqueCount: cum,
      saturationMetrics,
      errorMessage: params.errorMessage,
      db: auditDb,
    });
  };

  const runLoggedRetrieval = async (params: {
    round: number;
    operationType: Exclude<DiscoveryOperationType, 'full_text_fetch'>;
    providerName: string;
    subQuery: string;
    queryParams: Record<string, unknown>;
    execute: () => Promise<RawDiscoveredPaper[]>;
    transform?: (hits: RawDiscoveredPaper[]) => RawDiscoveredPaper[];
  }): Promise<string[]> => {
    const t0 = Date.now();
    let hits: RawDiscoveredPaper[] = [];
    let errorMessage: string | null = null;
    try {
      hits = await params.execute();
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : String(err);
    }
    totalRawHits += hits.length;
    const { newlyDiscoveredIds } = registry.ingestBatch(params.transform ? params.transform(hits) : hits, params.round);
    logStep({ ...params, latencyMs: Date.now() - t0, rawHitCount: hits.length, newlyDiscoveredPaperIds: newlyDiscoveredIds, errorMessage });
    return newlyDiscoveredIds;
  };

  const runCitationDirectionsForSeeds = async (
    seeds: DiscoveredPaper[],
    hop: 1 | 2,
    maxResults: number,
    round: number,
    onNewIds?: (ids: string[]) => void,
  ): Promise<number> => {
    let ops = 0;
    const suffix = hop === 2 ? '_hop2' : '';
    for (const seed of seeds) {
      const queryParams = { hop, maxResults, seedCanonicalId: seed.canonicalId, seedDoi: seed.doi, seedOpenAlexId: seed.openAlexId, seedTitle: seed.title };
      const directions: Array<{
        fn?: DiscoveryExecutionAdapter['fetchBackwardCitations'];
        op: 'citation_backward' | 'citation_forward';
        prefix: string;
        relation: 'reference' | 'cited_by';
      }> = [
        { fn: adapter.fetchBackwardCitations, op: 'citation_backward', prefix: 'backward_citations', relation: 'reference' },
        { fn: adapter.fetchForwardCitations, op: 'citation_forward', prefix: 'forward_citations', relation: 'cited_by' },
      ];
      for (const dir of directions) {
        if (!dir.fn) continue;
        const ids = await runLoggedRetrieval({
          round,
          operationType: dir.op,
          providerName: seed.primaryProvider,
          subQuery: `${dir.prefix}${suffix}:${seed.canonicalId}`,
          queryParams,
          execute: () => dir.fn!({ seed, maxResults, hop, signal: options.signal }),
          transform: (hits) => hits.map((p) => ({ ...p, citationHop: hop, citationRelation: dir.relation, citedFromPaperId: seed.canonicalId })),
        });
        onNewIds?.(ids);
        ops += 1;
      }
    }
    return ops;
  };

  for (let round = 1; round <= maxRounds; round += 1) {
    if (options.signal?.aborted) {
      finalStatus = 'aborted';
      latestSaturation = { ...latestSaturation, stopReason: 'aborted' };
      break;
    }

    const roundStartUnique = registry.size();
    let roundSubQueriesExecuted = 0;
    let roundCitationOpsExecuted = 0;
    let roundQueries: DecomposedSubQuery[];

    if (round === 1) {
      roundQueries = decomposition.subQueries.filter((sq) => sq.roundHint <= 1);
      if (roundQueries.length === 0) roundQueries = decomposition.subQueries.slice(0, 3);
      for (const sq of roundQueries) executedQueryKeys.add(sq.query.toLowerCase());
    } else {
      const preRanked = await scorePapers(registry.all());
      const cov = computeCorpusConstraintCoverage(preRanked, decomposition.constraints, topK);
      const plannedFromDecomp = decomposition.subQueries.filter((sq) => sq.roundHint === round && !executedQueryKeys.has(sq.query.toLowerCase()));
      for (const sq of plannedFromDecomp) executedQueryKeys.add(sq.query.toLowerCase());

      const adaptiveQueries = buildAdaptiveFollowUpQueries({
        roundNumber: round,
        constraints: decomposition.constraints,
        uncoveredConstraintIds: cov.uncoveredIds,
        topSeeds: preRanked.slice(0, maxSeedsPerHop),
        providers,
        executedQueryKeys,
      });

      const hookQueries: DecomposedSubQuery[] = [];
      if (options.queryPlannerHook) {
        try {
          const fromHook = await options.queryPlannerHook({
            prompt: decomposition.originalPrompt,
            constraints: decomposition.constraints,
            roundNumber: round,
            uncoveredConstraintIds: cov.uncoveredIds,
            topSeedTitles: preRanked.slice(0, 5).map((p) => p.title),
          });
          for (const hq of fromHook ?? []) {
            const key = hq.query.trim().toLowerCase();
            if (key && !executedQueryKeys.has(key)) {
              executedQueryKeys.add(key);
              hookQueries.push(hq);
            }
          }
        } catch {
          hookQueries.length = 0;
        }
      }

      roundQueries = [...plannedFromDecomp, ...adaptiveQueries, ...hookQueries].slice(0, 6);
      for (const rq of roundQueries) allSubQueryTexts.add(rq.query);
      updateDiscoveryRunSubQueries(runId, Array.from(allSubQueryTexts), auditDb);
    }

    for (const sq of roundQueries) {
      const targetProviders = sq.preferredProviders.length > 0 ? sq.preferredProviders.filter((p) => providers.includes(p)) : providers;
      for (const provider of targetProviders.slice(0, round === 1 ? 4 : 3)) {
        if (options.signal?.aborted) break;
        await runLoggedRetrieval({
          round,
          operationType: 'provider_search',
          providerName: provider,
          subQuery: sq.query,
          queryParams: {
            maxResults: maxResultsPerQuery,
            provider,
            roundNumber: round,
            subQueryId: sq.id,
            targetConstraintIds: sq.targetConstraintIds,
            yearMax: temporalConstraint?.yearMax,
            yearMin: temporalConstraint?.yearMin,
          },
          execute: () =>
            adapter.searchProvider({
              provider,
              query: sq.query,
              maxResults: maxResultsPerQuery,
              yearMin: temporalConstraint?.yearMin,
              yearMax: temporalConstraint?.yearMax,
              signal: options.signal,
            }),
        });
        roundSubQueriesExecuted += 1;
      }
    }

    const rankedAfterSearch = await scorePapers(registry.all());

    if (maxCitationHops >= 1 && !options.signal?.aborted) {
      const hop1Seeds = rankedAfterSearch.filter((p) => !expandedSeedIdsHop1.has(p.canonicalId)).slice(0, maxSeedsPerHop);
      for (const s of hop1Seeds) expandedSeedIdsHop1.add(s.canonicalId);
      const hop1DiscoveredIds = new Set<string>();
      const trackHop1 = (ids: string[]) => ids.forEach((id) => hop1DiscoveredIds.add(id));

      roundCitationOpsExecuted += await runCitationDirectionsForSeeds(hop1Seeds, 1, maxCitationsPerSeed, round, trackHop1);

      if (includeCoCitations && hop1Seeds.length > 0 && adapter.fetchCoCitations) {
        const ids = await runLoggedRetrieval({
          round,
          operationType: 'co_citation',
          providerName: 'openalex',
          subQuery: `co_citations:${hop1Seeds.map((s) => s.canonicalId).join(',')}`,
          queryParams: { hop: 1, maxResults: maxCitationsPerSeed, seedIds: hop1Seeds.map((s) => s.canonicalId) },
          execute: () => adapter.fetchCoCitations!({ seeds: hop1Seeds, maxResults: maxCitationsPerSeed, hop: 1, signal: options.signal }),
          transform: (hits) => hits.map((p) => ({ ...p, citationHop: 1, citationRelation: 'co_cited', coCitationCount: Math.max(1, p.coCitationCount ?? 1) })),
        });
        trackHop1(ids);
        roundCitationOpsExecuted += 1;
      }

      if (maxCitationHops >= 2 && hop1DiscoveredIds.size > 0 && !options.signal?.aborted) {
        const hop1Papers = Array.from(hop1DiscoveredIds).map((id) => registry.get(id)).filter((p): p is DiscoveredPaper => Boolean(p));
        const hop2Seeds = (await scorePapers(hop1Papers))
          .filter((p) => !expandedSeedIdsHop2.has(p.canonicalId))
          .slice(0, Math.max(1, Math.min(3, maxSeedsPerHop)));
        for (const s of hop2Seeds) expandedSeedIdsHop2.add(s.canonicalId);
        roundCitationOpsExecuted += await runCitationDirectionsForSeeds(hop2Seeds, 2, Math.max(2, Math.floor(maxCitationsPerSeed / 2)), round);
      }
    }

    const rankedEndOfRound = await scorePapers(registry.all());

    if (maxFullTextFetches > 0 && adapter.fetchFullText && !options.signal?.aborted) {
      const remainingBudget = maxFullTextFetches - fetchedFullTextIds.size;
      if (remainingBudget > 0) {
        const candidatesForFt = rankedEndOfRound
          .filter((p) => !fetchedFullTextIds.has(p.canonicalId) && !p.fullText && (p.isOpenAccess || Boolean(p.arxivId) || Boolean(p.pmcid) || Boolean(p.doi)))
          .slice(0, Math.min(remainingBudget, FULL_TEXT_CONCURRENCY));
        for (const paper of candidatesForFt) fetchedFullTextIds.add(paper.canonicalId);

        const ftOutcomes = await runWithConcurrency(candidatesForFt, FULL_TEXT_CONCURRENCY, async (paper) => {
          const t0 = Date.now();
          let ftResult: { fullText: string; source: string } | null = null;
          let errMsg: string | null = null;
          try {
            ftResult = await adapter.fetchFullText!({ paper, signal: options.signal });
          } catch (err) {
            errMsg = err instanceof Error ? err.message : String(err);
          }
          return { paper, ftResult, errMsg, latencyMs: Date.now() - t0 };
        });

        for (const { paper, ftResult, errMsg, latencyMs } of ftOutcomes) {
          if (ftResult?.fullText) {
            paper.fullText = ftResult.fullText;
            paper.fullTextSource = ftResult.source;
          }
          logStep({
            round,
            operationType: 'full_text_fetch',
            providerName: ftResult?.source ?? paper.primaryProvider,
            subQuery: `full_text:${paper.canonicalId}`,
            queryParams: {
              paperCanonicalId: paper.canonicalId,
              seedCanonicalId: paper.canonicalId,
              seedDoi: paper.doi,
              seedArxivId: paper.arxivId,
              seedPmid: paper.pmid,
              seedTitle: paper.title,
            },
            latencyMs,
            rawHitCount: ftResult ? 1 : 0,
            newlyDiscoveredPaperIds: [],
            errorMessage: errMsg,
            useLatestSaturation: true,
          });
        }
      }
    }

    const finalRoundRanked = await scorePapers(registry.all());
    const roundEndUnique = registry.size();
    const newUniqueThisRound = roundEndUnique - roundStartUnique;
    const marginalGainRatio = Number((newUniqueThisRound / Math.max(1, roundEndUnique)).toFixed(4));
    const cov = computeCorpusConstraintCoverage(finalRoundRanked, decomposition.constraints, topK);

    consecutiveLowGainRounds = marginalGainRatio <= saturationThreshold ? consecutiveLowGainRounds + 1 : 0;
    const saturated = round >= minRounds && ((marginalGainRatio <= saturationThreshold && cov.uncoveredIds.length === 0) || consecutiveLowGainRounds >= 2);

    latestSaturation = {
      roundNumber: round,
      newUniquePapersThisStep: newUniqueThisRound,
      cumulativeUniquePapers: roundEndUnique,
      marginalGainRatio,
      constraintCoverageRatio: cov.ratio,
      uncoveredConstraintIds: cov.uncoveredIds,
      saturated,
      stopReason: saturated ? 'recall_saturated' : round === maxRounds ? 'round_budget_reached' : undefined,
    };

    roundSummaries.push({
      roundNumber: round,
      subQueriesExecuted: roundSubQueriesExecuted,
      citationOpsExecuted: roundCitationOpsExecuted,
      newUniquePapers: newUniqueThisRound,
      cumulativeUniquePapers: roundEndUnique,
      constraintCoverageRatio: cov.ratio,
      marginalGainRatio,
      saturated,
    });

    if (saturated) {
      finalStatus = 'saturated';
      break;
    }
  }

  const finalRankedAll = await scorePapers(registry.all());
  const auditRun = completeDiscoveryRun({
    runId,
    status: finalStatus,
    totalRawHits,
    totalUniquePapers: finalRankedAll.length,
    saturationMetrics: latestSaturation,
    completedAt: nowFn(),
    db: auditDb,
  });

  return {
    runId,
    prompt: decomposition.originalPrompt,
    decomposition,
    papers: finalRankedAll.slice(0, topK),
    allUniquePapers: finalRankedAll,
    roundSummaries,
    saturationMetrics: latestSaturation,
    auditRun,
    replayManifest: exportDiscoveryReplayManifest(runId, auditDb),
  };
}
