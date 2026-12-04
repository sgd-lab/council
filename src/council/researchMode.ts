import type { ThinkingLevelOption } from './types';

export type ResearchMode = 'fast' | 'deep';

export interface ResearchModeProfile {
  mode: ResearchMode;
  label: string;
  badge: string;
  shortDescription: string;
  estimatedTurnaround: string;
  /** Number of disjoint sub-topic tracks created by the Coordinator before research starts */
  maxTracks: number;
  /** Explicit research questions generated per sub-topic track */
  questionsPerTrack: number;
  /** Initial Round-1 web search queries per track */
  queriesPerTrack: number;
  /** Academic database queries per track (OpenAlex, arXiv, PubMed, Crossref) */
  academicQueriesPerTrack: number;
  /** Iterative scout search-critique-dig rounds per track (Fast=2, Deep=3) */
  scoutRounds: number;
  /** Max follow-up dig-deeper queries per scout in Round 2+ */
  followUpQueriesPerScout: number;
  maxResultsPerQuery: number;
  deepReadMaxPages: number;
  deepReadBudgetMs: number;
  searchTimeoutMs: number;
  /** Whether to run 1-hop academic citation-graph traversal (backward refs + forward cited-by) */
  runCitationGraphExpansion: boolean;
  citationGraphMaxPapers: number;
  /** Whether each scout runs an LLM synthesis pass to compress evidence into a structured brief */
  runScoutSynthesis: boolean;
  /** Whether Coordinator runs cross-track verification gap-fill wave */
  runGapFillPass: boolean;
  /** Whether Deep mode spawns parallel specialist Chapter Authors (Method 1 monograph pipeline) */
  useParallelChapterAuthors: boolean;
  chapterTargetWordsMin: number;
  chapterTargetWordsMax: number;
  /** Whether Bishop Auditor triggers closed-loop surgical remediation on flagged claims */
  runAdversarialRemediation: boolean;
  targetWordsMin: number;
  targetWordsMax: number;
  visualCountMin: number;
  visualCountMax: number;
  maxOutputTokens: number;
}

const THINKING_ORDER: ThinkingLevelOption[] = ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH', 'XHIGH'];

export const RESEARCH_MODE_PROFILES: Record<ResearchMode, ResearchModeProfile> = {
  fast: {
    mode: 'fast',
    label: 'Fast',
    badge: 'Fast Research',
    shortDescription:
      '2-round parallel scouts across web + OpenAlex/arXiv, sub-topic question planning, deep page reading & verified 1,600–2,400 word dossier',
    estimatedTurnaround: '~30–60s',
    maxTracks: 3,
    questionsPerTrack: 2,
    queriesPerTrack: 2,
    academicQueriesPerTrack: 1,
    scoutRounds: 2,
    followUpQueriesPerScout: 1,
    maxResultsPerQuery: 5,
    deepReadMaxPages: 10,
    deepReadBudgetMs: 9_500,
    searchTimeoutMs: 10_000,
    runCitationGraphExpansion: false,
    citationGraphMaxPapers: 0,
    runScoutSynthesis: true,
    runGapFillPass: false,
    useParallelChapterAuthors: false,
    chapterTargetWordsMin: 350,
    chapterTargetWordsMax: 520,
    runAdversarialRemediation: false,
    targetWordsMin: 1600,
    targetWordsMax: 2400,
    visualCountMin: 1,
    visualCountMax: 2,
    maxOutputTokens: 5600,
  },
  deep: {
    mode: 'deep',
    label: 'Deep',
    badge: 'Deep Research',
    shortDescription:
      '4–5 min multi-round scout loops (3 rounds), OpenAlex/arXiv/PubMed/Crossref + 1-hop citation graph, parallel chapter authors (4,800–7,500+ words) & closed-loop audit',
    estimatedTurnaround: '~4–5m',
    maxTracks: 5,
    questionsPerTrack: 4,
    queriesPerTrack: 3,
    academicQueriesPerTrack: 2,
    scoutRounds: 3,
    followUpQueriesPerScout: 2,
    maxResultsPerQuery: 7,
    deepReadMaxPages: 24,
    deepReadBudgetMs: 18_500,
    searchTimeoutMs: 15_000,
    runCitationGraphExpansion: true,
    citationGraphMaxPapers: 12,
    runScoutSynthesis: true,
    runGapFillPass: true,
    useParallelChapterAuthors: true,
    chapterTargetWordsMin: 900,
    chapterTargetWordsMax: 1350,
    runAdversarialRemediation: true,
    targetWordsMin: 4800,
    targetWordsMax: 7500,
    visualCountMin: 3,
    visualCountMax: 5,
    maxOutputTokens: 8192,
  },
};

export function normalizeResearchMode(raw?: unknown): ResearchMode {
  if (typeof raw === 'string') {
    const cleaned = raw.trim().toLowerCase();
    if (cleaned === 'fast' || cleaned === 'quick' || cleaned === 'rapid') return 'fast';
    if (cleaned === 'deep' || cleaned === 'thorough' || cleaned === 'exhaustive') return 'deep';
  }
  return 'deep';
}

export function getResearchModeProfile(mode: ResearchMode): ResearchModeProfile {
  return RESEARCH_MODE_PROFILES[normalizeResearchMode(mode)];
}

/**
 * Calibrates internal thinking depth per pipeline stage so Fast mode delivers 30–60s rigor
 * while Deep mode invests maximum analytical depth into multi-round critiques, chapter authoring, and adversarial audit.
 */
export function calibrateThinkingForMode(
  mode: ResearchMode,
  requested: ThinkingLevelOption,
  stage: 'plan' | 'scout' | 'chapter' | 'synthesize' | 'audit' | 'remediate',
): ThinkingLevelOption {
  const reqIdx = Math.max(0, THINKING_ORDER.indexOf(requested));
  const clampMax = (maxLvl: ThinkingLevelOption): ThinkingLevelOption => {
    const maxIdx = THINKING_ORDER.indexOf(maxLvl);
    return THINKING_ORDER[Math.min(reqIdx, maxIdx)];
  };

  if (mode === 'fast') {
    switch (stage) {
      case 'plan':
        return clampMax('LOW');
      case 'scout':
        return clampMax('LOW');
      case 'chapter':
        return clampMax('MEDIUM');
      case 'synthesize':
        return clampMax('MEDIUM');
      case 'audit':
        return clampMax('LOW');
      case 'remediate':
        return clampMax('LOW');
    }
  }

  // Deep mode
  switch (stage) {
    case 'plan':
      return clampMax('HIGH');
    case 'scout':
      return clampMax('MEDIUM');
    case 'chapter':
      return clampMax('HIGH');
    case 'synthesize':
      return requested;
    case 'audit':
      return clampMax('HIGH');
    case 'remediate':
      return clampMax('HIGH');
  }
}
