import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  normalizeDoi,
  normalizeOpenAlexId,
  type AcademicPaperResult,
} from '../src/council/academicGraph';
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
  type DiscoveryReplayExecutor,
  type DiscoveryReplayManifest,
  type DiscoveryReplayManifestEntry,
  type DiscoveryRunRecord,
  type DiscoverySaturationMetrics,
} from './discoveryAuditLog';
import {
  rerankCandidates,
  rerankLocalSync,
  type RerankCandidate,
  type RerankerProviderId,
} from './reranker';

export type IterativeDiscoveryProviderId =
  | 'openalex'
  | 'semantic_scholar'
  | 'pubmed'
  | 'europe_pmc'
  | 'arxiv'
  | 'core';

export const ALL_DISCOVERY_PROVIDERS: readonly IterativeDiscoveryProviderId[] = [
  'openalex',
  'semantic_scholar',
  'pubmed',
  'europe_pmc',
  'arxiv',
  'core',
] as const;

export type ConstraintCategory =
  | 'topic'
  | 'population'
  | 'method'
  | 'outcome'
  | 'temporal'
  | 'modality';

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

export interface RawDiscoveredPaper {
  provider: IterativeDiscoveryProviderId;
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
  citationCount?: number;
  isOpenAccess?: boolean;
  isRetracted?: boolean;
  openAccessUrl?: string;
  referencedIds?: string[];
  citingIds?: string[];
  citationHop?: number;
  citationRelation?: 'seed' | 'reference' | 'cited_by' | 'co_cited';
  citedFromPaperId?: string;
  coCitationCount?: number;
  fullText?: string;
}

export interface RerankedPassage {
  passageIndex: number;
  text: string;
  rerankScore: number;
  finalScore: number;
}

export interface DiscoveredPaper {
  canonicalId: string;
  providers: IterativeDiscoveryProviderId[];
  primaryProvider: IterativeDiscoveryProviderId;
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
  citationCount: number;
  isOpenAccess: boolean;
  isRetracted: boolean;
  openAccessUrl?: string;
  referencedIds: string[];
  citingIds: string[];
  citationHop: number;
  citationRelations: Array<'seed' | 'reference' | 'cited_by' | 'co_cited'>;
  coCitationCount: number;
  discoveredInRound: number;
  fullText?: string;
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
  fetchBackwardCitations?(params: {
    seed: DiscoveredPaper;
    maxResults: number;
    hop: 1 | 2;
    signal?: AbortSignal;
  }): Promise<RawDiscoveredPaper[]>;
  fetchForwardCitations?(params: {
    seed: DiscoveredPaper;
    maxResults: number;
    hop: 1 | 2;
    signal?: AbortSignal;
  }): Promise<RawDiscoveredPaper[]>;
  fetchCoCitations?(params: {
    seeds: DiscoveredPaper[];
    maxResults: number;
    hop: 1 | 2;
    signal?: AbortSignal;
  }): Promise<RawDiscoveredPaper[]>;
  fetchFullText?(params: {
    paper: DiscoveredPaper;
    signal?: AbortSignal;
  }): Promise<{ fullText: string; source: string } | null>;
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

const STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'into',
  'onto',
  'over',
  'under',
  'within',
  'without',
  'across',
  'among',
  'about',
  'above',
  'below',
  'between',
  'through',
  'during',
  'before',
  'after',
  'since',
  'until',
  'where',
  'when',
  'what',
  'which',
  'while',
  'whose',
  'their',
  'there',
  'these',
  'those',
  'have',
  'has',
  'had',
  'were',
  'been',
  'being',
  'using',
  'used',
  'based',
  'study',
  'studies',
  'paper',
  'papers',
  'research',
  'analysis',
  'effect',
  'effects',
  'impact',
  'role',
  'evaluation',
  'evaluating',
  'comparing',
  'comparison',
  'versus',
  'find',
  'identify',
  'review',
  'evidence',
  'recent',
  'novel',
  'high',
  'low',
  'more',
  'less',
  'than',
  'also',
  'both',
  'each',
  'such',
  'only',
  'very',
]);

const DOMAIN_SYNONYMS: Record<string, string[]> = {
  randomized: ['rct', 'randomised', 'controlled trial'],
  rct: ['randomized', 'controlled trial'],
  clinical: ['patient', 'therapeutic', 'trial'],
  elderly: ['older adults', 'geriatric', 'aged'],
  pediatric: ['children', 'adolescent', 'paediatric'],
  cancer: ['oncology', 'tumor', 'carcinoma', 'malignancy'],
  diabetes: ['glycemic', 't2dm', 'insulin resistance'],
  alzheimer: ['dementia', 'neurodegenerative', 'amyloid'],
  battery: ['lithium', 'electrolyte', 'cathode', 'energy storage'],
  electrolyte: ['solid-state', 'ionic conductivity', 'separator'],
  solar: ['photovoltaic', 'perovskite', 'pv'],
  perovskite: ['photovoltaic', 'solar cell', 'halide'],
  transformer: ['attention', 'llm', 'language model'],
  llm: ['large language model', 'foundation model', 'transformer'],
  retrieval: ['rag', 'search', 'dense passage'],
  rag: ['retrieval-augmented', 'retrieval augmented', 'grounding'],
  quantization: ['int4', 'int8', 'low-bit', 'compression'],
  pruning: ['sparsity', 'compression', 'distillation'],
  climate: ['warming', 'emissions', 'decarbonization'],
  carbon: ['co2', 'sequestration', 'capture'],
  crispr: ['gene editing', 'cas9', 'base editing'],
  protein: ['folding', 'structure prediction', 'polypeptide'],
  microbiome: ['gut microbiota', 'metagenomic', 'dysbiosis'],
  vaccine: ['immunization', 'mrna', 'antigen'],
  robotics: ['manipulation', 'embodied', 'control policy'],
  autonomous: ['self-driving', 'navigation', 'planning'],
  federated: ['decentralized', 'privacy-preserving', 'fl'],
  differential: ['privacy', 'dp-sgd', 'epsilon'],
  graph: ['gnn', 'message passing', 'network'],
  multimodal: ['vision-language', 'vlm', 'cross-modal'],
  benchmark: ['dataset', 'evaluation', 'leaderboard'],
  ablation: ['sensitivity', 'component analysis'],
  longitudinal: ['cohort', 'follow-up', 'prospective'],
  meta: ['meta-analysis', 'systematic review', 'pooled'],
  mortality: ['survival', 'overall survival', 'death'],
  efficacy: ['effectiveness', 'response rate', 'outcome'],
  toxicity: ['adverse events', 'safety', 'side effects'],
  latency: ['throughput', 'inference speed', 'runtime'],
  accuracy: ['precision', 'recall', 'f1'],
  robustness: ['adversarial', 'out-of-distribution', 'generalization'],
  hallucination: ['factuality', 'faithfulness', 'grounding'],
  catalyst: ['catalysis', 'electrocatalyst', 'overpotential'],
  hydrogen: ['electrolysis', 'fuel cell', 'green hydrogen'],
  superconductor: ['critical temperature', 'cuprate', 'hydride'],
  quantum: ['qubit', 'error correction', 'fault-tolerant'],
  fusion: ['tokamak', 'plasma', 'magnetic confinement'],
  antibiotic: ['antimicrobial', 'resistance', 'amr'],
  sepsis: ['bacteremia', 'intensive care', 'icu'],
  stroke: ['cerebrovascular', 'thrombectomy', 'ischemic'],
  epilepsy: ['seizure', 'eeg', 'anticonvulsant'],
  depression: ['mdd', 'antidepressant', 'psychiatric'],
  obesity: ['glp-1', 'weight loss', 'bariatric'],
  hypertension: ['blood pressure', 'antihypertensive', 'cardiovascular'],
  asthma: ['bronchodilator', 'airway', 'respiratory'],
  malaria: ['plasmodium', 'antimalarial', 'artemisinin'],
  tuberculosis: ['mycobacterium', 'tb', 'rifampicin'],
};

const STUDY_MODALITY_PATTERNS: Array<{ pattern: RegExp; label: string; terms: string[]; synonyms: string[] }> = [
  {
    pattern: /\b(randomized|randomised|rct|controlled trial)\b/i,
    label: 'Randomized Controlled Trial',
    terms: ['randomized', 'trial'],
    synonyms: ['rct', 'randomised', 'controlled trial', 'double-blind'],
  },
  {
    pattern: /\b(meta-analysis|systematic review|pooled analysis)\b/i,
    label: 'Systematic Review / Meta-Analysis',
    terms: ['meta-analysis', 'systematic'],
    synonyms: ['systematic review', 'pooled', 'prisma'],
  },
  {
    pattern: /\b(longitudinal|prospective cohort|cohort study)\b/i,
    label: 'Longitudinal Cohort',
    terms: ['longitudinal', 'cohort'],
    synonyms: ['prospective', 'follow-up', 'observational'],
  },
  {
    pattern: /\b(in vivo|animal model|murine|mouse)\b/i,
    label: 'In Vivo Experimental',
    terms: ['vivo', 'animal'],
    synonyms: ['in vivo', 'murine', 'preclinical'],
  },
  {
    pattern: /\b(in vitro|cell line|assay)\b/i,
    label: 'In Vitro Assay',
    terms: ['vitro', 'assay'],
    synonyms: ['in vitro', 'cellular', 'cell culture'],
  },
  {
    pattern: /\b(benchmark|ablation|empirical evaluation)\b/i,
    label: 'Empirical Benchmark / Ablation',
    terms: ['benchmark', 'ablation'],
    synonyms: ['evaluation', 'empirical', 'baseline'],
  },
  {
    pattern: /\b(open-source|open weight|reproducible)\b/i,
    label: 'Open-Source / Reproducible',
    terms: ['open-source', 'open'],
    synonyms: ['open weight', 'reproducible', 'public code'],
  },
  {
    pattern: /\b(phase\s*(?:i{1,3}|[123]))\b/i,
    label: 'Clinical Trial Phase',
    terms: ['phase', 'clinical'],
    synonyms: ['trial', 'safety', 'efficacy'],
  },
];

function normalizeTitleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .slice(0, 100);
}

function normalizePmid(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/^pmid:\s*/i, '').trim();
  return /^\d{4,12}$/.test(cleaned) ? cleaned : undefined;
}

export function canonicalizePaperId(paper: {
  doi?: string;
  pmid?: string;
  arxivId?: string;
  openAlexId?: string;
  semanticScholarId?: string;
  title: string;
}): string {
  const doi = normalizeDoi(paper.doi);
  if (doi) return `doi:${doi}`;
  const pmid = normalizePmid(paper.pmid);
  if (pmid) return `pmid:${pmid}`;
  const arxiv = normalizeArxivId(paper.arxivId)?.replace(/v\d+$/i, '');
  if (arxiv) return `arxiv:${arxiv}`;
  const oa = normalizeOpenAlexId(paper.openAlexId);
  if (oa) return `openalex:${oa}`;
  const s2 = paper.semanticScholarId?.trim();
  if (s2) return `s2:${s2.toLowerCase()}`;
  return `title:${normalizeTitleKey(paper.title)}`;
}

function collectPaperAliasKeys(paper: {
  doi?: string;
  pmid?: string;
  arxivId?: string;
  openAlexId?: string;
  semanticScholarId?: string;
  title: string;
}): string[] {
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

function extractTemporalConstraint(prompt: string): {
  yearMin?: number;
  yearMax?: number;
  label?: string;
} {
  const rangeMatch = prompt.match(/\b(19\d{2}|20\d{2})\s*(?:-|–|to)\s*(19\d{2}|20\d{2})\b/i);
  if (rangeMatch) {
    const a = Number(rangeMatch[1]);
    const b = Number(rangeMatch[2]);
    return {
      yearMin: Math.min(a, b),
      yearMax: Math.max(a, b),
      label: `Published ${Math.min(a, b)}-${Math.max(a, b)}`,
    };
  }
  const sinceMatch = prompt.match(/\b(?:since|after|from)\s+(19\d{2}|20\d{2})\b/i);
  if (sinceMatch) {
    const y = Number(sinceMatch[1]);
    return { yearMin: y, label: `Published >= ${y}` };
  }
  const beforeMatch = prompt.match(/\b(?:before|prior to|until)\s+(19\d{2}|20\d{2})\b/i);
  if (beforeMatch) {
    const y = Number(beforeMatch[1]);
    return { yearMax: y, label: `Published <= ${y}` };
  }
  return {};
}

function selectProvidersForText(
  text: string,
  available: IterativeDiscoveryProviderId[],
): IterativeDiscoveryProviderId[] {
  const lower = text.toLowerCase();
  const isBio =
    /\b(clinical|trial|patient|disease|cancer|tumor|protein|gene|genomic|crispr|mrna|vaccine|drug|pharma|therapeutic|neuroscience|neuron|cell|immune|antibiotic|pathology|epidemiolog|biomed|cohort|placebo|receptor|enzyme|microbiome|sepsis|stroke|diabetes|alzheimer|obesity|asthma|malaria|tuberculosis|mortality|toxicity)\b/.test(
      lower,
    );
  const isStemCs =
    /\b(transformer|llm|neural|diffusion|quantization|pruning|rag|retrieval|algorithm|compiler|quantum|qubit|fusion|plasma|battery|electrolyte|perovskite|photovoltaic|catalyst|robotics|autonomous|federated|cryptograph|graph|multimodal|benchmark|ablation|latency|arxiv)\b/.test(
      lower,
    );

  const ordered: IterativeDiscoveryProviderId[] = [];
  const pushIf = (p: IterativeDiscoveryProviderId) => {
    if (available.includes(p) && !ordered.includes(p)) ordered.push(p);
  };

  pushIf('openalex');
  if (isBio) {
    pushIf('pubmed');
    pushIf('europe_pmc');
  }
  if (isStemCs) {
    pushIf('semantic_scholar');
    pushIf('arxiv');
  }
  pushIf('semantic_scholar');
  pushIf('core');
  if (!isBio) {
    pushIf('europe_pmc');
    pushIf('pubmed');
  }
  if (!isStemCs) {
    pushIf('arxiv');
  }

  return ordered.length > 0 ? ordered : [...available];
}

function extractSignificantTerms(clause: string): string[] {
  const tokens = tokenizeForBm25(clause).filter(
    (t) => t.length >= 3 && !STOPWORDS.has(t) && !/^\d{4}$/.test(t),
  );
  return Array.from(new Set(tokens));
}

function expandSynonymsForTerms(terms: string[]): string[] {
  const out = new Set<string>();
  for (const term of terms) {
    const direct = DOMAIN_SYNONYMS[term];
    if (direct) {
      for (const s of direct) out.add(s);
    }
    for (const [k, vals] of Object.entries(DOMAIN_SYNONYMS)) {
      if (term.startsWith(k) && term.length >= k.length && k.length >= 4) {
        for (const s of vals) out.add(s);
      }
    }
  }
  return Array.from(out).slice(0, 8);
}

function classifyClauseCategory(clause: string, index: number): ConstraintCategory {
  const lower = clause.toLowerCase();
  if (/\b(patient|elderly|pediatric|adult|cohort|population|hospital|icu|mouse|murine|human)\b/.test(lower)) {
    return 'population';
  }
  if (/\b(mortality|survival|efficacy|accuracy|latency|throughput|efficiency|conductivity|toxicity|safety|hallucination|recall|precision|cost|yield)\b/.test(lower)) {
    return 'outcome';
  }
  if (/\b(using|via|method|algorithm|architecture|model|trial|benchmark|ablation|assay|mechanism|framework)\b/.test(lower)) {
    return 'method';
  }
  return index === 0 ? 'topic' : index === 1 ? 'method' : 'outcome';
}

export async function decomposeMultiConstraintQuestion(
  prompt: string,
  options: {
    providers?: IterativeDiscoveryProviderId[];
    queryPlannerHook?: QueryPlannerHook;
  } = {},
): Promise<QuestionDecompositionResult> {
  const availableProviders =
    options.providers && options.providers.length > 0
      ? options.providers
      : [...ALL_DISCOVERY_PROVIDERS];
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

  for (let i = 0; i < STUDY_MODALITY_PATTERNS.length; i += 1) {
    const spec = STUDY_MODALITY_PATTERNS[i];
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
  }

  const rawClauses = cleanedPrompt
    .split(/\s*(?:;|,|\band\b|\bwith\b|\busing\b|\bvia\b|\bin\b|\bfor\b|\bunder\b|\bcomparing\b|\bversus\b|\bvs\.?\b|\btargeting\b|\bmeasuring\b|\bwithout\b)\s*/i)
    .map((c) => c.trim())
    .filter((c) => c.length >= 3);

  const usedTermSignatures = new Set<string>();
  let clauseIdx = 0;
  for (const clause of rawClauses) {
    const terms = extractSignificantTerms(clause);
    if (terms.length === 0) continue;
    const groups: string[][] =
      rawClauses.length === 1 && terms.length >= 6
        ? Array.from({ length: Math.min(3, Math.ceil(terms.length / 3)) }, (_, g) =>
            terms.slice(g * 3, g * 3 + 3),
          ).filter((g) => g.length > 0)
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
    if (clauseIdx >= 6) break;
  }

  if (constraints.filter((c) => c.category !== 'temporal').length === 0) {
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
    if (!normalized) return;
    const key = normalized.toLowerCase();
    if (seenQueryNorm.has(key)) return;
    seenQueryNorm.add(key);
    subQueries.push({
      id: `sq_${subQueries.length + 1}`,
      query: normalized,
      targetConstraintIds,
      preferredProviders:
        preferredProviders.length > 0 ? preferredProviders : rankedProviders,
      rationale,
      roundHint,
    });
  };

  const termsPerFacet = nonTemporal.length <= 2 ? 4 : 3;
  const coreTerms = Array.from(
    new Set(nonTemporal.flatMap((c) => c.requiredTerms.slice(0, termsPerFacet))),
  ).slice(0, 8);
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
      const combined = Array.from(
        new Set([...primary.requiredTerms.slice(0, 3), ...partner.requiredTerms.slice(0, 3)]),
      ).join(' ');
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
    if (constraint.synonyms.length > 0) {
      const anchor = nonTemporal[0]?.requiredTerms[0] ?? '';
      const synQuery = Array.from(
        new Set([anchor, ...constraint.synonyms.slice(0, 3)].filter(Boolean)),
      ).join(' ');
      pushSubQuery(
        synQuery,
        [constraint.id],
        selectProvidersForText(synQuery, availableProviders),
        `Synonym-expanded facet query for ${constraint.label}`,
        2,
      );
    }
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
      if (planned && planned.length > 0) {
        plannerUsed = 'llm_hook';
        for (const sq of planned) {
          pushSubQuery(
            sq.query,
            sq.targetConstraintIds,
            sq.preferredProviders.filter((p) => availableProviders.includes(p)),
            sq.rationale,
            sq.roundHint,
          );
        }
      }
    } catch {
      plannerUsed = 'deterministic';
    }
  }

  return {
    originalPrompt: cleanedPrompt,
    constraints,
    subQueries,
    plannerUsed,
  };
}

function evaluateConstraintsForPaper(
  paper: {
    title: string;
    abstract: string;
    venue?: string;
    publicationYear?: number;
    topPassages?: RerankedPassage[];
    fullText?: string;
  },
  constraints: DiscoveryConstraint[],
): {
  matchedConstraintIds: string[];
  uncoveredConstraintIds: string[];
  constraintCoverage: number;
} {
  if (constraints.length === 0) {
    return {
      matchedConstraintIds: [],
      uncoveredConstraintIds: [],
      constraintCoverage: 1,
    };
  }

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
      if (y !== undefined) {
        const minOk = constraint.yearMin === undefined || y >= constraint.yearMin;
        const maxOk = constraint.yearMax === undefined || y <= constraint.yearMax;
        satisfied = minOk && maxOk;
      } else {
        satisfied = false;
      }
    } else {
      let termHits = 0;
      for (const term of constraint.requiredTerms) {
        const lower = term.toLowerCase();
        if (corpusTokens.has(lower) || corpusText.includes(lower)) {
          termHits += 1;
        }
      }
      const requiredRatio =
        constraint.requiredTerms.length > 0
          ? termHits / constraint.requiredTerms.length
          : 0;
      let synonymHit = false;
      for (const syn of constraint.synonyms) {
        if (syn.length >= 2 && corpusText.includes(syn.toLowerCase())) {
          synonymHit = true;
          break;
        }
      }
      satisfied = requiredRatio >= 0.5 || termHits >= 2 || (termHits >= 1 && synonymHit) || synonymHit;
    }

    if (satisfied) {
      matchedConstraintIds.push(constraint.id);
      matchedWeight += constraint.weight;
    } else {
      uncoveredConstraintIds.push(constraint.id);
    }
  }

  return {
    matchedConstraintIds,
    uncoveredConstraintIds,
    constraintCoverage: totalWeight > 0 ? Number((matchedWeight / totalWeight).toFixed(4)) : 1,
  };
}

export function chunkFullTextIntoPassages(
  fullText: string,
  chunkChars = 650,
  overlapChars = 120,
  maxPassages = 24,
): string[] {
  const cleaned = fullText.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  if (cleaned.length <= chunkChars) return [cleaned];

  const passages: string[] = [];
  const step = Math.max(100, chunkChars - overlapChars);
  for (let start = 0; start < cleaned.length && passages.length < maxPassages; start += step) {
    const slice = cleaned.slice(start, start + chunkChars).trim();
    if (slice.length >= 40) {
      passages.push(slice);
    }
    if (start + chunkChars >= cleaned.length) break;
  }
  return passages;
}

class CanonicalPaperRegistry {
  private readonly aliasToCanonical = new Map<string, string>();
  private readonly papersByCanonical = new Map<string, DiscoveredPaper>();

  public size(): number {
    return this.papersByCanonical.size;
  }

  public all(): DiscoveredPaper[] {
    return Array.from(this.papersByCanonical.values());
  }

  public get(canonicalId: string): DiscoveredPaper | undefined {
    return this.papersByCanonical.get(canonicalId);
  }

  public ingestBatch(
    rawPapers: RawDiscoveredPaper[],
    roundNumber: number,
  ): { newlyDiscoveredIds: string[]; canonicalIds: string[] } {
    const newlyDiscoveredIds: string[] = [];
    const canonicalIds: string[] = [];

    for (const raw of rawPapers) {
      if (!raw.title || raw.title.trim().length < 3 || raw.isRetracted) continue;
      const aliases = collectPaperAliasKeys(raw);
      let existingCanonical: string | undefined;
      for (const alias of aliases) {
        const hit = this.aliasToCanonical.get(alias);
        if (hit) {
          existingCanonical = hit;
          break;
        }
      }

      const preferredCanonical = canonicalizePaperId(raw);
      const relation = raw.citationRelation ?? 'seed';

      if (!existingCanonical) {
        const record: DiscoveredPaper = {
          canonicalId: preferredCanonical,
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
          topPassages: [],
          matchedConstraintIds: [],
          uncoveredConstraintIds: [],
          constraintCoverage: 0,
          abstractRerankScore: 0,
          passageRerankScore: 0,
          compositeScore: 0,
        };
        this.papersByCanonical.set(preferredCanonical, record);
        for (const alias of aliases) {
          this.aliasToCanonical.set(alias, preferredCanonical);
        }
        newlyDiscoveredIds.push(preferredCanonical);
        canonicalIds.push(preferredCanonical);
      } else {
        const prev = this.papersByCanonical.get(existingCanonical)!;
        if (!prev.providers.includes(raw.provider)) {
          prev.providers.push(raw.provider);
        }
        if (raw.abstract.trim().length > prev.abstract.length) {
          prev.abstract = raw.abstract.trim();
        }
        if (raw.authors.length > prev.authors.length) {
          prev.authors = raw.authors.slice(0, 12);
        }
        prev.venue = prev.venue || raw.venue;
        prev.publicationYear = prev.publicationYear ?? raw.publicationYear;
        prev.publishedDate = prev.publishedDate || raw.publishedDate;
        prev.doi = prev.doi || normalizeDoi(raw.doi);
        prev.pmid = prev.pmid || normalizePmid(raw.pmid);
        prev.pmcid = prev.pmcid || raw.pmcid?.trim();
        prev.arxivId = prev.arxivId || normalizeArxivId(raw.arxivId);
        prev.openAlexId = prev.openAlexId || normalizeOpenAlexId(raw.openAlexId);
        prev.semanticScholarId = prev.semanticScholarId || raw.semanticScholarId?.trim();
        prev.citationCount = Math.max(prev.citationCount, raw.citationCount ?? 0);
        prev.isOpenAccess = prev.isOpenAccess || Boolean(raw.isOpenAccess || raw.openAccessUrl);
        prev.openAccessUrl = prev.openAccessUrl || raw.openAccessUrl;
        if (raw.referencedIds?.length) {
          prev.referencedIds = Array.from(new Set([...prev.referencedIds, ...raw.referencedIds]));
        }
        if (raw.citingIds?.length) {
          prev.citingIds = Array.from(new Set([...prev.citingIds, ...raw.citingIds]));
        }
        if (!prev.citationRelations.includes(relation)) {
          prev.citationRelations.push(relation);
        }
        prev.citationHop = Math.min(prev.citationHop, raw.citationHop ?? prev.citationHop);
        if (relation === 'co_cited' || (raw.coCitationCount ?? 0) > 0) {
          prev.coCitationCount += Math.max(1, raw.coCitationCount ?? 1);
        }
        if (raw.fullText && (!prev.fullText || raw.fullText.length > prev.fullText.length)) {
          prev.fullText = raw.fullText;
        }
        for (const alias of aliases) {
          this.aliasToCanonical.set(alias, existingCanonical);
        }
        canonicalIds.push(existingCanonical);
      }
    }

    return { newlyDiscoveredIds, canonicalIds };
  }
}

export function deduplicateDiscoveredPapers(
  papers: RawDiscoveredPaper[],
  roundNumber = 1,
): DiscoveredPaper[] {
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

  for (const paper of papers) {
    const evalRes = evaluateConstraintsForPaper(paper, constraints);
    paper.matchedConstraintIds = evalRes.matchedConstraintIds;
    paper.uncoveredConstraintIds = evalRes.uncoveredConstraintIds;
    paper.constraintCoverage = evalRes.constraintCoverage;
  }

  const rerankInput: RerankCandidate[] = papers.map((p) => ({
    id: p.canonicalId,
    title: p.title,
    text: p.abstract || p.title,
    baseScore: p.constraintCoverage,
  }));

  const rerankOut =
    rerankerProvider === 'local'
      ? rerankLocalSync(prompt, rerankInput, { topK: papers.length, blendWeight: 0.6 })
      : await rerankCandidates(prompt, rerankInput, {
          provider: rerankerProvider,
          topK: papers.length,
          blendWeight: 0.6,
          signal,
        });

  const rerankById = new Map(rerankOut.items.map((item) => [item.id, item]));

  for (const paper of papers) {
    const rr = rerankById.get(paper.canonicalId);
    paper.abstractRerankScore = rr ? rr.rerankScore : 0;

    if (paper.fullText && paper.topPassages.length === 0) {
      const passages = chunkFullTextIntoPassages(paper.fullText);
      if (passages.length > 0) {
        const passageCandidates: RerankCandidate[] = passages.map((text, idx) => ({
          id: `${paper.canonicalId}#p${idx}`,
          title: paper.title,
          text,
        }));
        const passageRanked = rerankLocalSync(prompt, passageCandidates, {
          topK: Math.min(4, passages.length),
          blendWeight: 0.8,
        });
        paper.topPassages = passageRanked.items.map((item) => ({
          passageIndex: item.index,
          text: passages[item.index],
          rerankScore: item.rerankScore,
          finalScore: item.finalScore,
        }));
        paper.passageRerankScore = paper.topPassages[0]?.rerankScore ?? 0;
        const updatedEval = evaluateConstraintsForPaper(paper, constraints);
        paper.matchedConstraintIds = updatedEval.matchedConstraintIds;
        paper.uncoveredConstraintIds = updatedEval.uncoveredConstraintIds;
        paper.constraintCoverage = updatedEval.constraintCoverage;
      }
    }

    const citationSignal = Math.min(1, Math.log10(paper.citationCount + 1) / 4);
    const coCitationSignal = Math.min(1, paper.coCitationCount * 0.25);
    const oaSignal = paper.isOpenAccess ? 0.04 : 0;
    const providerCorroboration = Math.min(0.08, (paper.providers.length - 1) * 0.03);
    const bestTextRerank = Math.max(paper.abstractRerankScore, paper.passageRerankScore);

    paper.compositeScore = Number(
      Math.min(
        1,
        0.46 * paper.constraintCoverage +
          0.32 * bestTextRerank +
          0.08 * citationSignal +
          0.06 * coCitationSignal +
          oaSignal +
          providerCorroboration,
      ).toFixed(4),
    );
  }

  papers.sort(
    (a, b) =>
      b.compositeScore - a.compositeScore ||
      b.constraintCoverage - a.constraintCoverage ||
      b.abstractRerankScore - a.abstractRerankScore ||
      b.citationCount - a.citationCount ||
      a.canonicalId.localeCompare(b.canonicalId),
  );
  return papers;
}

function computeCorpusConstraintCoverage(
  rankedPapers: DiscoveredPaper[],
  constraints: DiscoveryConstraint[],
  topK: number,
): { ratio: number; uncoveredIds: string[] } {
  if (constraints.length === 0) return { ratio: 1, uncoveredIds: [] };
  const topSlice = rankedPapers.slice(0, Math.max(1, topK));
  const covered = new Set<string>();
  for (const paper of topSlice) {
    for (const cid of paper.matchedConstraintIds) {
      covered.add(cid);
    }
  }
  const uncoveredIds = constraints.filter((c) => !covered.has(c.id)).map((c) => c.id);
  const ratio = Number(((constraints.length - uncoveredIds.length) / constraints.length).toFixed(4));
  return { ratio, uncoveredIds };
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
  const seedTerms = Array.from(
    new Set(
      topSeeds
        .slice(0, 4)
        .flatMap((s) => extractSignificantTerms(s.title).slice(0, 3)),
    ),
  ).slice(0, 6);

  const nonTemporal = constraints.filter((c) => c.category !== 'temporal');
  const targetConstraints =
    uncoveredConstraintIds.length > 0
      ? nonTemporal.filter((c) => uncoveredConstraintIds.includes(c.id))
      : nonTemporal;

  for (const constraint of targetConstraints.slice(0, 4)) {
    const queryCandidates: string[] = [];
    if (constraint.synonyms.length > 0 && seedTerms.length > 0) {
      queryCandidates.push(
        Array.from(new Set([...seedTerms.slice(0, 2), ...constraint.synonyms.slice(0, 3)])).join(' '),
      );
    }
    if (constraint.requiredTerms.length > 0 && seedTerms.length > 0) {
      queryCandidates.push(
        Array.from(new Set([...constraint.requiredTerms.slice(0, 3), ...seedTerms.slice(0, 2)])).join(' '),
      );
    }
    if (constraint.synonyms.length > 0) {
      queryCandidates.push(
        Array.from(new Set([...constraint.requiredTerms.slice(0, 2), ...constraint.synonyms.slice(0, 2)])).join(' '),
      );
    }

    for (const candidate of queryCandidates) {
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
    citationRelation: paper.citationRelation,
    citedFromPaperId: paper.citedFromEvidenceId,
    coCitationCount: extended.coCitationCount,
  };
}

export function createLiveDiscoveryAdapter(
  fetchImpl: typeof fetch = fetch,
): DiscoveryExecutionAdapter {
  return {
    async searchProvider({ provider, query, maxResults, signal }) {
      const papers = await runAcademicSearchProvider(
        provider,
        query,
        maxResults,
        signal,
        fetchImpl,
      );
      return papers.map((p) => mapAcademicResultToRaw(p, provider));
    },

    async fetchBackwardCitations({ seed, maxResults, hop, signal }) {
      if (!seed.openAlexId) return [];
      const expanded = await expandAcademicCitationGraph({
        seedEvidence: [
          {
            id: seed.canonicalId,
            title: seed.title,
            url: seed.url,
            query: seed.title,
            rawSnippet: seed.abstract,
            extractedFacts: [],
            retrievedBy: 'iterative_discovery',
            retrievedAt: new Date().toISOString(),
            provider: 'openalex',
            openAlexId: seed.openAlexId,
            doi: seed.doi,
            citationCount: seed.citationCount,
            referencedWorkIds: seed.referencedIds,
          },
        ],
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
        .filter((p) => p.citationRelation === 'reference')
        .slice(0, maxResults)
        .map((p) => ({
          ...mapAcademicResultToRaw(p, 'openalex'),
          citationHop: hop,
          citationRelation: 'reference' as const,
          citedFromPaperId: seed.canonicalId,
        }));
    },

    async fetchForwardCitations({ seed, maxResults, hop, signal }) {
      if (!seed.openAlexId) return [];
      const expanded = await expandAcademicCitationGraph({
        seedEvidence: [
          {
            id: seed.canonicalId,
            title: seed.title,
            url: seed.url,
            query: seed.title,
            rawSnippet: seed.abstract,
            extractedFacts: [],
            retrievedBy: 'iterative_discovery',
            retrievedAt: new Date().toISOString(),
            provider: 'openalex',
            openAlexId: seed.openAlexId,
            doi: seed.doi,
            citationCount: seed.citationCount,
            referencedWorkIds: [],
          },
        ],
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
        .filter((p) => p.citationRelation === 'cited_by')
        .slice(0, maxResults)
        .map((p) => ({
          ...mapAcademicResultToRaw(p, 'openalex'),
          citationHop: hop,
          citationRelation: 'cited_by' as const,
          citedFromPaperId: seed.canonicalId,
        }));
    },

    async fetchCoCitations({ seeds, maxResults, hop, signal }) {
      const openAlexSeeds = seeds.filter((s) => Boolean(s.openAlexId));
      if (openAlexSeeds.length === 0) return [];
      const expanded = await expandAcademicCitationGraph({
        seedEvidence: openAlexSeeds.map((seed) => ({
          id: seed.canonicalId,
          title: seed.title,
          url: seed.url,
          query: seed.title,
          rawSnippet: seed.abstract,
          extractedFacts: [],
          retrievedBy: 'iterative_discovery',
          retrievedAt: new Date().toISOString(),
          provider: 'openalex',
          openAlexId: seed.openAlexId,
          doi: seed.doi,
          citationCount: seed.citationCount,
          referencedWorkIds: seed.referencedIds,
        })),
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
      return expanded.expanded
        .slice(0, maxResults)
        .map((p) => ({
          ...mapAcademicResultToRaw(p, 'openalex'),
          citationHop: hop,
          citationRelation: 'co_cited' as const,
        }));
    },

    async fetchFullText({ paper, signal }) {
      const resolved = await resolveOpenAccessFullText(
        {
          doi: paper.doi,
          arxivId: paper.arxivId,
          pmid: paper.pmid,
          url: paper.openAccessUrl ?? paper.url,
        },
        signal,
      );
      if (resolved?.fullTextMarkdown && resolved.fullTextMarkdown.length >= 120) {
        return {
          fullText: resolved.fullTextMarkdown,
          source: resolved.source,
        };
      }
      return null;
    },
  };
}

export function createReplayExecutorFromAdapter(
  adapter: DiscoveryExecutionAdapter,
): DiscoveryReplayExecutor {
  return async (entry: DiscoveryReplayManifestEntry) => {
    const qp = entry.queryParams;
    if (entry.operationType === 'provider_search') {
      const provider = entry.providerName as IterativeDiscoveryProviderId;
      const maxResults = Number(qp.maxResults ?? 15);
      const yearMin = typeof qp.yearMin === 'number' ? qp.yearMin : undefined;
      const yearMax = typeof qp.yearMax === 'number' ? qp.yearMax : undefined;
      const hits = await adapter.searchProvider({
        provider,
        query: entry.subQuery,
        maxResults,
        yearMin,
        yearMax,
      });
      return {
        rawHitCount: hits.length,
        paperIds: hits.map((h) => canonicalizePaperId(h)),
      };
    }

    if (entry.operationType === 'citation_backward' && adapter.fetchBackwardCitations) {
      const seed = buildMinimalSeedForReplay(qp);
      const hits = await adapter.fetchBackwardCitations({
        seed,
        maxResults: Number(qp.maxResults ?? 10),
        hop: (Number(qp.hop ?? 1) === 2 ? 2 : 1) as 1 | 2,
      });
      return {
        rawHitCount: hits.length,
        paperIds: hits.map((h) => canonicalizePaperId(h)),
      };
    }

    if (entry.operationType === 'citation_forward' && adapter.fetchForwardCitations) {
      const seed = buildMinimalSeedForReplay(qp);
      const hits = await adapter.fetchForwardCitations({
        seed,
        maxResults: Number(qp.maxResults ?? 10),
        hop: (Number(qp.hop ?? 1) === 2 ? 2 : 1) as 1 | 2,
      });
      return {
        rawHitCount: hits.length,
        paperIds: hits.map((h) => canonicalizePaperId(h)),
      };
    }

    if (entry.operationType === 'co_citation' && adapter.fetchCoCitations) {
      const seedIds = Array.isArray(qp.seedIds) ? (qp.seedIds as string[]) : [];
      const seeds = seedIds.map((id) =>
        buildMinimalSeedForReplay({ seedCanonicalId: id, seedTitle: id }),
      );
      const hits = await adapter.fetchCoCitations({
        seeds,
        maxResults: Number(qp.maxResults ?? 10),
        hop: (Number(qp.hop ?? 1) === 2 ? 2 : 1) as 1 | 2,
      });
      return {
        rawHitCount: hits.length,
        paperIds: hits.map((h) => canonicalizePaperId(h)),
      };
    }

    if (entry.operationType === 'full_text_fetch' && adapter.fetchFullText) {
      const seed = buildMinimalSeedForReplay(qp);
      const ft = await adapter.fetchFullText({ paper: seed });
      return {
        rawHitCount: ft ? 1 : 0,
        paperIds: [],
      };
    }

    return {
      rawHitCount: 0,
      paperIds: [],
    };
  };
}

function buildMinimalSeedForReplay(qp: Record<string, unknown>): DiscoveredPaper {
  const canonicalId = String(qp.seedCanonicalId ?? qp.paperCanonicalId ?? 'unknown');
  return {
    canonicalId,
    providers: ['openalex'],
    primaryProvider: 'openalex',
    title: String(qp.seedTitle ?? canonicalId),
    url: String(qp.seedUrl ?? ''),
    abstract: '',
    authors: [],
    doi: typeof qp.seedDoi === 'string' ? qp.seedDoi : undefined,
    pmid: typeof qp.seedPmid === 'string' ? qp.seedPmid : undefined,
    arxivId: typeof qp.seedArxivId === 'string' ? qp.seedArxivId : undefined,
    openAlexId: typeof qp.seedOpenAlexId === 'string' ? qp.seedOpenAlexId : undefined,
    citationCount: 0,
    isOpenAccess: false,
    isRetracted: false,
    referencedIds: Array.isArray(qp.referencedIds) ? (qp.referencedIds as string[]) : [],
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
  };
}

export async function runIterativeDiscovery(
  prompt: string,
  options: IterativeDiscoveryOptions = {},
): Promise<IterativeDiscoveryResult> {
  const providers =
    options.providers && options.providers.length > 0
      ? options.providers
      : [...ALL_DISCOVERY_PROVIDERS];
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

  const decomposition = await decomposeMultiConstraintQuestion(prompt, {
    providers,
    queryPlannerHook: options.queryPlannerHook,
  });

  const temporalConstraint = decomposition.constraints.find((c) => c.category === 'temporal');
  const runId = options.runId ?? `disc_${crypto.randomUUID()}`;

  createDiscoveryRun({
    runId,
    initialPrompt: decomposition.originalPrompt,
    decomposedSubQueries: decomposition.subQueries.map((s) => s.query),
    providers,
    config: {
      maxRounds,
      minRounds,
      maxResultsPerQuery,
      maxSeedsPerHop,
      maxCitationsPerSeed,
      maxCitationHops,
      includeCoCitations,
      maxFullTextFetches,
      topK,
      saturationThreshold,
      rerankerProvider,
    },
    startedAt: nowFn(),
    db: auditDb,
  });

  const registry = new CanonicalPaperRegistry();
  const executedQueryKeys = new Set<string>();
  const allSubQueryTexts = new Set<string>(decomposition.subQueries.map((s) => s.query));
  const expandedSeedIdsHop1 = new Set<string>();
  const expandedSeedIdsHop2 = new Set<string>();
  const fetchedFullTextIds = new Set<string>();

  let sequenceIndex = 0;
  let totalRawHits = 0;
  let consecutiveLowGainRounds = 0;
  const roundSummaries: IterativeDiscoveryRoundSummary[] = [];

  let latestSaturation: DiscoverySaturationMetrics = {
    roundNumber: 0,
    newUniquePapersThisStep: 0,
    cumulativeUniquePapers: 0,
    marginalGainRatio: 0,
    constraintCoverageRatio: 0,
    uncoveredConstraintIds: decomposition.constraints.map((c) => c.id),
    saturated: false,
  };

  let finalStatus: 'completed' | 'saturated' | 'aborted' = 'completed';

  for (let round = 1; round <= maxRounds; round += 1) {
    if (options.signal?.aborted) {
      finalStatus = 'aborted';
      latestSaturation = {
        ...latestSaturation,
        stopReason: 'aborted',
      };
      break;
    }

    const roundStartUnique = registry.size();
    let roundSubQueriesExecuted = 0;
    let roundCitationOpsExecuted = 0;

    let roundQueries: DecomposedSubQuery[];
    if (round === 1) {
      roundQueries = decomposition.subQueries.filter((sq) => sq.roundHint <= 1);
      if (roundQueries.length === 0) {
        roundQueries = decomposition.subQueries.slice(0, 3);
      }
      for (const sq of roundQueries) {
        executedQueryKeys.add(sq.query.toLowerCase());
      }
    } else {
      const preRanked = await scoreAndRerankPapers({
        prompt: decomposition.originalPrompt,
        constraints: decomposition.constraints,
        papers: registry.all(),
        rerankerProvider,
        signal: options.signal,
      });
      const cov = computeCorpusConstraintCoverage(
        preRanked,
        decomposition.constraints,
        topK,
      );

      const plannedFromDecomp = decomposition.subQueries.filter(
        (sq) => sq.roundHint === round && !executedQueryKeys.has(sq.query.toLowerCase()),
      );
      for (const sq of plannedFromDecomp) {
        executedQueryKeys.add(sq.query.toLowerCase());
      }

      const adaptiveQueries = buildAdaptiveFollowUpQueries({
        roundNumber: round,
        constraints: decomposition.constraints,
        uncoveredConstraintIds: cov.uncoveredIds,
        topSeeds: preRanked.slice(0, maxSeedsPerHop),
        providers,
        executedQueryKeys,
      });

      let hookQueries: DecomposedSubQuery[] = [];
      if (options.queryPlannerHook) {
        try {
          const fromHook = await options.queryPlannerHook({
            prompt: decomposition.originalPrompt,
            constraints: decomposition.constraints,
            roundNumber: round,
            uncoveredConstraintIds: cov.uncoveredIds,
            topSeedTitles: preRanked.slice(0, 5).map((p) => p.title),
          });
          if (fromHook && fromHook.length > 0) {
            for (const hq of fromHook) {
              const key = hq.query.trim().toLowerCase();
              if (key && !executedQueryKeys.has(key)) {
                executedQueryKeys.add(key);
                hookQueries.push(hq);
              }
            }
          }
        } catch {
          hookQueries = [];
        }
      }

      roundQueries = [...plannedFromDecomp, ...adaptiveQueries, ...hookQueries].slice(0, 6);
      for (const rq of roundQueries) {
        allSubQueryTexts.add(rq.query);
      }
      updateDiscoveryRunSubQueries(runId, Array.from(allSubQueryTexts), auditDb);
    }

    for (const sq of roundQueries) {
      const targetProviders =
        sq.preferredProviders.length > 0
          ? sq.preferredProviders.filter((p) => providers.includes(p))
          : providers;
      const providersForSubQuery =
        round === 1 ? targetProviders.slice(0, 4) : targetProviders.slice(0, 3);

      for (const provider of providersForSubQuery) {
        if (options.signal?.aborted) break;
        const stepStartMs = Date.now();
        const queryParams: Record<string, unknown> = {
          maxResults: maxResultsPerQuery,
          provider,
          roundNumber: round,
          subQueryId: sq.id,
          targetConstraintIds: sq.targetConstraintIds,
          yearMax: temporalConstraint?.yearMax,
          yearMin: temporalConstraint?.yearMin,
        };

        let rawHits: RawDiscoveredPaper[] = [];
        let errorMessage: string | null = null;
        try {
          rawHits = await adapter.searchProvider({
            provider,
            query: sq.query,
            maxResults: maxResultsPerQuery,
            yearMin: temporalConstraint?.yearMin,
            yearMax: temporalConstraint?.yearMax,
            signal: options.signal,
          });
        } catch (err) {
          errorMessage = err instanceof Error ? err.message : String(err);
        }

        totalRawHits += rawHits.length;
        const { newlyDiscoveredIds } = registry.ingestBatch(rawHits, round);
        roundSubQueriesExecuted += 1;

        const cumulativeCount = registry.size();
        const stepSaturation: DiscoverySaturationMetrics = {
          roundNumber: round,
          newUniquePapersThisStep: newlyDiscoveredIds.length,
          cumulativeUniquePapers: cumulativeCount,
          marginalGainRatio: Number(
            (newlyDiscoveredIds.length / Math.max(1, cumulativeCount)).toFixed(4),
          ),
          constraintCoverageRatio: latestSaturation.constraintCoverageRatio,
          uncoveredConstraintIds: latestSaturation.uncoveredConstraintIds,
          saturated: false,
        };

        sequenceIndex += 1;
        appendDiscoveryQueryLog({
          runId,
          sequenceIndex,
          roundNumber: round,
          operationType: 'provider_search',
          providerName: provider,
          subQuery: sq.query,
          queryParams,
          executedAt: nowFn(),
          latencyMs: Date.now() - stepStartMs,
          rawHitCount: rawHits.length,
          newlyDiscoveredPaperIds: newlyDiscoveredIds,
          cumulativeUniqueCount: cumulativeCount,
          saturationMetrics: stepSaturation,
          errorMessage,
          db: auditDb,
        });
      }
    }

    const rankedAfterSearch = await scoreAndRerankPapers({
      prompt: decomposition.originalPrompt,
      constraints: decomposition.constraints,
      papers: registry.all(),
      rerankerProvider,
      signal: options.signal,
    });

    if (maxCitationHops >= 1 && !options.signal?.aborted) {
      const hop1Seeds = rankedAfterSearch
        .filter((p) => !expandedSeedIdsHop1.has(p.canonicalId))
        .slice(0, maxSeedsPerHop);

      const hop1DiscoveredIds = new Set<string>();

      for (const seed of hop1Seeds) {
        expandedSeedIdsHop1.add(seed.canonicalId);

        if (adapter.fetchBackwardCitations) {
          const t0 = Date.now();
          let backHits: RawDiscoveredPaper[] = [];
          let errMsg: string | null = null;
          try {
            backHits = await adapter.fetchBackwardCitations({
              seed,
              maxResults: maxCitationsPerSeed,
              hop: 1,
              signal: options.signal,
            });
          } catch (err) {
            errMsg = err instanceof Error ? err.message : String(err);
          }
          totalRawHits += backHits.length;
          const { newlyDiscoveredIds } = registry.ingestBatch(
            backHits.map((p) => ({
              ...p,
              citationHop: 1,
              citationRelation: 'reference',
              citedFromPaperId: seed.canonicalId,
            })),
            round,
          );
          for (const id of newlyDiscoveredIds) hop1DiscoveredIds.add(id);
          roundCitationOpsExecuted += 1;
          sequenceIndex += 1;
          const cum = registry.size();
          appendDiscoveryQueryLog({
            runId,
            sequenceIndex,
            roundNumber: round,
            operationType: 'citation_backward',
            providerName: seed.primaryProvider,
            subQuery: `backward_citations:${seed.canonicalId}`,
            queryParams: {
              hop: 1,
              maxResults: maxCitationsPerSeed,
              seedCanonicalId: seed.canonicalId,
              seedDoi: seed.doi,
              seedOpenAlexId: seed.openAlexId,
              seedTitle: seed.title,
            },
            executedAt: nowFn(),
            latencyMs: Date.now() - t0,
            rawHitCount: backHits.length,
            newlyDiscoveredPaperIds: newlyDiscoveredIds,
            cumulativeUniqueCount: cum,
            saturationMetrics: {
              ...latestSaturation,
              roundNumber: round,
              newUniquePapersThisStep: newlyDiscoveredIds.length,
              cumulativeUniquePapers: cum,
              marginalGainRatio: Number(
                (newlyDiscoveredIds.length / Math.max(1, cum)).toFixed(4),
              ),
            },
            errorMessage: errMsg,
            db: auditDb,
          });
        }

        if (adapter.fetchForwardCitations) {
          const t0 = Date.now();
          let fwdHits: RawDiscoveredPaper[] = [];
          let errMsg: string | null = null;
          try {
            fwdHits = await adapter.fetchForwardCitations({
              seed,
              maxResults: maxCitationsPerSeed,
              hop: 1,
              signal: options.signal,
            });
          } catch (err) {
            errMsg = err instanceof Error ? err.message : String(err);
          }
          totalRawHits += fwdHits.length;
          const { newlyDiscoveredIds } = registry.ingestBatch(
            fwdHits.map((p) => ({
              ...p,
              citationHop: 1,
              citationRelation: 'cited_by',
              citedFromPaperId: seed.canonicalId,
            })),
            round,
          );
          for (const id of newlyDiscoveredIds) hop1DiscoveredIds.add(id);
          roundCitationOpsExecuted += 1;
          sequenceIndex += 1;
          const cum = registry.size();
          appendDiscoveryQueryLog({
            runId,
            sequenceIndex,
            roundNumber: round,
            operationType: 'citation_forward',
            providerName: seed.primaryProvider,
            subQuery: `forward_citations:${seed.canonicalId}`,
            queryParams: {
              hop: 1,
              maxResults: maxCitationsPerSeed,
              seedCanonicalId: seed.canonicalId,
              seedDoi: seed.doi,
              seedOpenAlexId: seed.openAlexId,
              seedTitle: seed.title,
            },
            executedAt: nowFn(),
            latencyMs: Date.now() - t0,
            rawHitCount: fwdHits.length,
            newlyDiscoveredPaperIds: newlyDiscoveredIds,
            cumulativeUniqueCount: cum,
            saturationMetrics: {
              ...latestSaturation,
              roundNumber: round,
              newUniquePapersThisStep: newlyDiscoveredIds.length,
              cumulativeUniquePapers: cum,
              marginalGainRatio: Number(
                (newlyDiscoveredIds.length / Math.max(1, cum)).toFixed(4),
              ),
            },
            errorMessage: errMsg,
            db: auditDb,
          });
        }
      }

      if (includeCoCitations && hop1Seeds.length > 0 && adapter.fetchCoCitations) {
        const t0 = Date.now();
        let coHits: RawDiscoveredPaper[] = [];
        let errMsg: string | null = null;
        try {
          coHits = await adapter.fetchCoCitations({
            seeds: hop1Seeds,
            maxResults: maxCitationsPerSeed,
            hop: 1,
            signal: options.signal,
          });
        } catch (err) {
          errMsg = err instanceof Error ? err.message : String(err);
        }
        totalRawHits += coHits.length;
        const { newlyDiscoveredIds } = registry.ingestBatch(
          coHits.map((p) => ({
            ...p,
            citationHop: 1,
            citationRelation: 'co_cited',
            coCitationCount: Math.max(1, p.coCitationCount ?? 1),
          })),
          round,
        );
        for (const id of newlyDiscoveredIds) hop1DiscoveredIds.add(id);
        roundCitationOpsExecuted += 1;
        sequenceIndex += 1;
        const cum = registry.size();
        appendDiscoveryQueryLog({
          runId,
          sequenceIndex,
          roundNumber: round,
          operationType: 'co_citation',
          providerName: 'openalex',
          subQuery: `co_citations:${hop1Seeds.map((s) => s.canonicalId).join(',')}`,
          queryParams: {
            hop: 1,
            maxResults: maxCitationsPerSeed,
            seedIds: hop1Seeds.map((s) => s.canonicalId),
          },
          executedAt: nowFn(),
          latencyMs: Date.now() - t0,
          rawHitCount: coHits.length,
          newlyDiscoveredPaperIds: newlyDiscoveredIds,
          cumulativeUniqueCount: cum,
          saturationMetrics: {
            ...latestSaturation,
            roundNumber: round,
            newUniquePapersThisStep: newlyDiscoveredIds.length,
            cumulativeUniquePapers: cum,
            marginalGainRatio: Number(
              (newlyDiscoveredIds.length / Math.max(1, cum)).toFixed(4),
            ),
          },
          errorMessage: errMsg,
          db: auditDb,
        });
      }

      if (maxCitationHops >= 2 && hop1DiscoveredIds.size > 0 && !options.signal?.aborted) {
        const hop1Papers = Array.from(hop1DiscoveredIds)
          .map((id) => registry.get(id))
          .filter((p): p is DiscoveredPaper => Boolean(p));
        const rankedHop1 = await scoreAndRerankPapers({
          prompt: decomposition.originalPrompt,
          constraints: decomposition.constraints,
          papers: hop1Papers,
          rerankerProvider,
          signal: options.signal,
        });
        const hop2Seeds = rankedHop1
          .filter((p) => !expandedSeedIdsHop2.has(p.canonicalId))
          .slice(0, Math.max(1, Math.min(3, maxSeedsPerHop)));

        for (const seed of hop2Seeds) {
          expandedSeedIdsHop2.add(seed.canonicalId);

          if (adapter.fetchBackwardCitations) {
            const t0 = Date.now();
            let back2: RawDiscoveredPaper[] = [];
            let errMsg: string | null = null;
            try {
              back2 = await adapter.fetchBackwardCitations({
                seed,
                maxResults: Math.max(2, Math.floor(maxCitationsPerSeed / 2)),
                hop: 2,
                signal: options.signal,
              });
            } catch (err) {
              errMsg = err instanceof Error ? err.message : String(err);
            }
            totalRawHits += back2.length;
            const { newlyDiscoveredIds } = registry.ingestBatch(
              back2.map((p) => ({
                ...p,
                citationHop: 2,
                citationRelation: 'reference',
                citedFromPaperId: seed.canonicalId,
              })),
              round,
            );
            roundCitationOpsExecuted += 1;
            sequenceIndex += 1;
            const cum = registry.size();
            appendDiscoveryQueryLog({
              runId,
              sequenceIndex,
              roundNumber: round,
              operationType: 'citation_backward',
              providerName: seed.primaryProvider,
              subQuery: `backward_citations_hop2:${seed.canonicalId}`,
              queryParams: {
                hop: 2,
                maxResults: Math.max(2, Math.floor(maxCitationsPerSeed / 2)),
                seedCanonicalId: seed.canonicalId,
                seedDoi: seed.doi,
                seedOpenAlexId: seed.openAlexId,
                seedTitle: seed.title,
              },
              executedAt: nowFn(),
              latencyMs: Date.now() - t0,
              rawHitCount: back2.length,
              newlyDiscoveredPaperIds: newlyDiscoveredIds,
              cumulativeUniqueCount: cum,
              saturationMetrics: {
                ...latestSaturation,
                roundNumber: round,
                newUniquePapersThisStep: newlyDiscoveredIds.length,
                cumulativeUniquePapers: cum,
                marginalGainRatio: Number(
                  (newlyDiscoveredIds.length / Math.max(1, cum)).toFixed(4),
                ),
              },
              errorMessage: errMsg,
              db: auditDb,
            });
          }

          if (adapter.fetchForwardCitations) {
            const t0 = Date.now();
            let fwd2: RawDiscoveredPaper[] = [];
            let errMsg: string | null = null;
            try {
              fwd2 = await adapter.fetchForwardCitations({
                seed,
                maxResults: Math.max(2, Math.floor(maxCitationsPerSeed / 2)),
                hop: 2,
                signal: options.signal,
              });
            } catch (err) {
              errMsg = err instanceof Error ? err.message : String(err);
            }
            totalRawHits += fwd2.length;
            const { newlyDiscoveredIds } = registry.ingestBatch(
              fwd2.map((p) => ({
                ...p,
                citationHop: 2,
                citationRelation: 'cited_by',
                citedFromPaperId: seed.canonicalId,
              })),
              round,
            );
            roundCitationOpsExecuted += 1;
            sequenceIndex += 1;
            const cum = registry.size();
            appendDiscoveryQueryLog({
              runId,
              sequenceIndex,
              roundNumber: round,
              operationType: 'citation_forward',
              providerName: seed.primaryProvider,
              subQuery: `forward_citations_hop2:${seed.canonicalId}`,
              queryParams: {
                hop: 2,
                maxResults: Math.max(2, Math.floor(maxCitationsPerSeed / 2)),
                seedCanonicalId: seed.canonicalId,
                seedDoi: seed.doi,
                seedOpenAlexId: seed.openAlexId,
                seedTitle: seed.title,
              },
              executedAt: nowFn(),
              latencyMs: Date.now() - t0,
              rawHitCount: fwd2.length,
              newlyDiscoveredPaperIds: newlyDiscoveredIds,
              cumulativeUniqueCount: cum,
              saturationMetrics: {
                ...latestSaturation,
                roundNumber: round,
                newUniquePapersThisStep: newlyDiscoveredIds.length,
                cumulativeUniquePapers: cum,
                marginalGainRatio: Number(
                  (newlyDiscoveredIds.length / Math.max(1, cum)).toFixed(4),
                ),
              },
              errorMessage: errMsg,
              db: auditDb,
            });
          }
        }
      }
    }

    const rankedEndOfRound = await scoreAndRerankPapers({
      prompt: decomposition.originalPrompt,
      constraints: decomposition.constraints,
      papers: registry.all(),
      rerankerProvider,
      signal: options.signal,
    });

    if (maxFullTextFetches > 0 && adapter.fetchFullText && !options.signal?.aborted) {
      const remainingBudget = maxFullTextFetches - fetchedFullTextIds.size;
      if (remainingBudget > 0) {
        const candidatesForFt = rankedEndOfRound
          .filter(
            (p) =>
              !fetchedFullTextIds.has(p.canonicalId) &&
              !p.fullText &&
              (p.isOpenAccess || Boolean(p.arxivId) || Boolean(p.pmcid) || Boolean(p.doi)),
          )
          .slice(0, Math.min(remainingBudget, 3));

        for (const paper of candidatesForFt) {
          fetchedFullTextIds.add(paper.canonicalId);
          const t0 = Date.now();
          let ftResult: { fullText: string; source: string } | null = null;
          let errMsg: string | null = null;
          try {
            ftResult = await adapter.fetchFullText({ paper, signal: options.signal });
          } catch (err) {
            errMsg = err instanceof Error ? err.message : String(err);
          }
          if (ftResult?.fullText) {
            paper.fullText = ftResult.fullText;
            paper.fullTextSource = ftResult.source;
          }
          sequenceIndex += 1;
          const cum = registry.size();
          appendDiscoveryQueryLog({
            runId,
            sequenceIndex,
            roundNumber: round,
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
            executedAt: nowFn(),
            latencyMs: Date.now() - t0,
            rawHitCount: ftResult ? 1 : 0,
            newlyDiscoveredPaperIds: [],
            cumulativeUniqueCount: cum,
            saturationMetrics: latestSaturation,
            errorMessage: errMsg,
            db: auditDb,
          });
        }
      }
    }

    const finalRoundRanked = await scoreAndRerankPapers({
      prompt: decomposition.originalPrompt,
      constraints: decomposition.constraints,
      papers: registry.all(),
      rerankerProvider,
      signal: options.signal,
    });

    const roundEndUnique = registry.size();
    const newUniqueThisRound = roundEndUnique - roundStartUnique;
    const marginalGainRatio = Number(
      (newUniqueThisRound / Math.max(1, roundEndUnique)).toFixed(4),
    );
    const cov = computeCorpusConstraintCoverage(
      finalRoundRanked,
      decomposition.constraints,
      topK,
    );

    if (marginalGainRatio <= saturationThreshold) {
      consecutiveLowGainRounds += 1;
    } else {
      consecutiveLowGainRounds = 0;
    }

    const saturated =
      round >= minRounds &&
      ((marginalGainRatio <= saturationThreshold && cov.uncoveredIds.length === 0) ||
        consecutiveLowGainRounds >= 2);

    latestSaturation = {
      roundNumber: round,
      newUniquePapersThisStep: newUniqueThisRound,
      cumulativeUniquePapers: roundEndUnique,
      marginalGainRatio,
      constraintCoverageRatio: cov.ratio,
      uncoveredConstraintIds: cov.uncoveredIds,
      saturated,
      stopReason: saturated
        ? 'recall_saturated'
        : round === maxRounds
          ? 'round_budget_reached'
          : undefined,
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

  const finalRankedAll = await scoreAndRerankPapers({
    prompt: decomposition.originalPrompt,
    constraints: decomposition.constraints,
    papers: registry.all(),
    rerankerProvider,
    signal: options.signal,
  });

  const auditRun = completeDiscoveryRun({
    runId,
    status: finalStatus,
    totalRawHits,
    totalUniquePapers: finalRankedAll.length,
    saturationMetrics: latestSaturation,
    completedAt: nowFn(),
    db: auditDb,
  });

  const replayManifest = exportDiscoveryReplayManifest(runId, auditDb);

  return {
    runId,
    prompt: decomposition.originalPrompt,
    decomposition,
    papers: finalRankedAll.slice(0, topK),
    allUniquePapers: finalRankedAll,
    roundSummaries,
    saturationMetrics: latestSaturation,
    auditRun,
    replayManifest,
  };
}
