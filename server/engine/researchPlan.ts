import { deriveCleanTopicTitle } from '../../src/council/protocol';
import { stripModelDirectivesFromPrompt } from '../../src/council/intentRouter';
import { parseJsonObjectSafely } from './modelGateway';

export interface ResearchPlanSchemaOutput {
  reportTitle: string;
  mainThesis: string;
  thinkingSummary: string;
  branches: Array<{
    slug: string;
    topic: string;
    subtopics: string[];
    researchQuestions?: string[];
    searchQueries: string[];
    academicQueries?: string[];
    providerHint?: string;
  }>;
}

function toStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val
    .map((item) => {
      if (typeof item === 'string') return item.trim();
      if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        const candidate = obj.query ?? obj.question ?? obj.topic ?? obj.title ?? obj.text ?? obj.name;
        return typeof candidate === 'string' ? candidate.trim() : '';
      }
      return '';
    })
    .filter(Boolean);
}

function slugifyTrackTopic(raw: string, fallbackIndex: number): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28);
  return cleaned || `track-${fallbackIndex + 1}`;
}

function toTitleCaseClause(raw: string): string {
  const trimmed = raw
    .replace(/^\s*(?:\d+[.)]\s*|[-*•]\s*|part\s+\d+[:.\-\s]*)/i, '')
    .replace(/^[\s:;,\-–—]+|[\s.,;!?]+$/g, '')
    .trim();
  if (!trimmed) return '';
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

export function extractTopicClausesFromPrompt(cleanPrompt: string): {
  subjectPrefix: string;
  clauses: string[];
} {
  const trimmed = cleanPrompt.trim();
  if (!trimmed) return { subjectPrefix: '', clauses: [] };

  const numberedMatches = trimmed
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => /^(?:\d+[.)]\s+|[-*•]\s+|part\s+\d+[:.\-\s]+)/i.test(line));

  if (numberedMatches.length >= 2) {
    const firstLine = trimmed.split(/\n+/)[0]?.trim() ?? '';
    const subjectPrefix = /^(?:\d+[.)]\s+|[-*•]\s+|part\s+\d+[:.\-\s]+)/i.test(firstLine)
      ? ''
      : firstLine.replace(/[:;]+$/, '').trim();
    const clauses = numberedMatches
      .map((line) => toTitleCaseClause(line))
      .filter((c) => c.length >= 4);
    if (clauses.length >= 2) {
      return { subjectPrefix, clauses };
    }
  }

  const inlineNumbered = trimmed.split(/(?:^|\s)\(\d+\)\s+|\s+\d+[.)]\s+/).map((p) => p.trim()).filter(Boolean);
  if (inlineNumbered.length >= 3) {
    const subjectPrefix = inlineNumbered[0].replace(/[:;]+$/, '').trim();
    const clauses = inlineNumbered
      .slice(1)
      .map((c) => toTitleCaseClause(c))
      .filter((c) => c.length >= 4);
    if (clauses.length >= 2) {
      return { subjectPrefix, clauses };
    }
  }

  const colonIdx = trimmed.indexOf(':');
  if (colonIdx > 8 && colonIdx < trimmed.length - 10) {
    const subjectPrefix = trimmed
      .slice(0, colonIdx)
      .replace(/^(analyze|investigate|research|evaluate|compare|examine|study|assess|review|explore)\s+/i, '')
      .trim();
    const afterColon = trimmed.slice(colonIdx + 1).trim();
    const clauses = afterColon
      .split(/;\s*|\n+|,\s*(?:and\s+)?|\s+and\s+(?=[A-Z0-9])/i)
      .map((c) => toTitleCaseClause(c))
      .filter((c) => c.length >= 4 && c.split(/\s+/).length <= 24);
    if (clauses.length >= 2) {
      return { subjectPrefix, clauses };
    }
  }

  const semicolonParts = trimmed
    .replace(/^(analyze|investigate|research|evaluate|compare|examine|study|assess|review|explore)\s+/i, '')
    .split(/;\s*|\n+/)
    .map((c) => toTitleCaseClause(c))
    .filter((c) => c.length >= 5 && c.split(/\s+/).length <= 24);
  if (semicolonParts.length >= 2) {
    return { subjectPrefix: '', clauses: semicolonParts };
  }

  const commaParts = trimmed
    .replace(/^(analyze|investigate|research|evaluate|compare|examine|study|assess|review|explore)\s+/i, '')
    .split(/,\s*(?:and\s+)?/i)
    .map((c) => toTitleCaseClause(c))
    .filter((c) => c.length >= 5 && c.split(/\s+/).length <= 20);
  if (commaParts.length >= 2) {
    return { subjectPrefix: '', clauses: commaParts };
  }

  return { subjectPrefix: '', clauses: [] };
}

function buildDeterministicFallbackBranches(
  cleanPrompt: string,
  cleanTopic: string,
  maxTracks: number,
  questionsPerTrack: number,
): ResearchPlanSchemaOutput['branches'] {
  const targetCount = Math.max(1, Math.min(maxTracks, 24));
  const { subjectPrefix, clauses: clauseCandidates } = extractTopicClausesFromPrompt(cleanPrompt);

  if (clauseCandidates.length >= 2) {
    const coreSubject = subjectPrefix.length >= 6 ? subjectPrefix.slice(0, 80) : cleanTopic;
    return clauseCandidates.slice(0, targetCount).map((clause, idx) => {
      const slug = slugifyTrackTopic(clause, idx);
      const questions = [
        `What verified 2025-2026 empirical data, benchmarks, and operational metrics characterize ${clause} in ${coreSubject}?`,
        `What key trade-offs, bottlenecks, or competing findings shape ${clause} across ${coreSubject}?`,
        `How are leading operators and institutions addressing ${clause} in ${coreSubject}?`,
      ].slice(0, Math.max(2, questionsPerTrack));
      return {
        slug,
        topic: clause,
        subtopics: [`${clause} benchmarks`, `${clause} trade-offs & outlook`],
        researchQuestions: questions,
        searchQueries: [
          `${coreSubject} ${clause} 2026 data analysis`,
          `${coreSubject} ${clause} metrics report benchmark`,
          `${clause} ${coreSubject} challenges comparison`,
        ],
        academicQueries: [
          `${coreSubject} ${clause}`,
          `${clause} empirical analysis`,
        ],
      };
    });
  }

  return [
    {
      slug: 'quantitative-baseline',
      topic: 'Quantitative Baseline & Empirical Scale',
      subtopics: ['2025-2026 observed metrics', 'Regional & institutional forecasts'],
      researchQuestions: [
        `What are the primary empirical benchmarks and quantitative trajectories for ${cleanTopic}?`,
        `Where do official institutional datasets disagree on 2026-2030 projections?`,
      ].slice(0, Math.max(2, questionsPerTrack)),
      searchQueries: [
        `${cleanTopic} 2026 statistics metrics benchmark data`,
        `${cleanTopic} quantitative forecast 2026 2030 report`,
        `${cleanTopic} official institutional data study 2026`,
      ],
      academicQueries: [`${cleanTopic} quantitative empirical benchmark`, `${cleanTopic} systematic review`],
    },
    {
      slug: 'technical-mechanisms',
      topic: 'Theoretical & Technical Mechanisms',
      subtopics: ['Core models & architectures', 'Operational bottlenecks'],
      researchQuestions: [
        `What core physical, technical, or architectural mechanisms govern ${cleanTopic}?`,
        `Which engineering or operational bottlenecks constrain real-world scaling?`,
      ].slice(0, Math.max(2, questionsPerTrack)),
      searchQueries: [
        `${cleanTopic} architecture technical mechanism breakdown 2026`,
        `${cleanTopic} engineering bottlenecks limitations performance`,
        `${cleanTopic} comparative benchmark methodology`,
      ],
      academicQueries: [`${cleanTopic} technical model mechanism`, `${cleanTopic} architecture optimization`],
    },
    {
      slug: 'risks-counterevidence',
      topic: 'Counter-Evidence, Limits & Structural Risks',
      subtopics: ['Competing hypotheses', 'Regulatory & economic failure modes'],
      researchQuestions: [
        `What peer-reviewed counter-evidence challenges prevailing assumptions about ${cleanTopic}?`,
        `Which structural, economic, or regulatory failure modes are most acute?`,
      ].slice(0, Math.max(2, questionsPerTrack)),
      searchQueries: [
        `${cleanTopic} counter-evidence criticism limitations 2026`,
        `${cleanTopic} regulatory policy constraints 2026`,
        `${cleanTopic} failure modes skepticism analysis`,
      ],
      academicQueries: [`${cleanTopic} limitations critique failure`, `${cleanTopic} risk assessment`],
    },
  ].slice(0, targetCount);
}

export function parseAndEnsureResearchPlan(
  rawText: string,
  userPrompt: string,
  maxTracks = 4,
  questionsPerTrack = 2,
): ResearchPlanSchemaOutput {
  const cleanPrompt = stripModelDirectivesFromPrompt(userPrompt) || userPrompt.trim();
  const cleanTopic = deriveCleanTopicTitle(cleanPrompt);
  const effectiveMaxTracks = Math.max(1, maxTracks);

  const parsedObj = parseJsonObjectSafely<Record<string, unknown>>(rawText);

  const root =
    parsedObj &&
    parsedObj.plan &&
    typeof parsedObj.plan === 'object' &&
    !Array.isArray(parsedObj.plan)
      ? (parsedObj.plan as Record<string, unknown>)
      : parsedObj;

  const rawReportTitle =
    typeof root?.reportTitle === 'string'
      ? root.reportTitle
      : typeof root?.report_title === 'string'
        ? root.report_title
        : typeof root?.title === 'string'
          ? root.title
          : '';
  const rawMainThesis =
    typeof root?.mainThesis === 'string'
      ? root.mainThesis
      : typeof root?.main_thesis === 'string'
        ? root.main_thesis
        : typeof root?.thesis === 'string'
          ? root.thesis
          : '';
  const rawThinkingSummary =
    typeof root?.thinkingSummary === 'string'
      ? root.thinkingSummary
      : typeof root?.thinking_summary === 'string'
        ? root.thinking_summary
        : typeof root?.summary === 'string'
          ? root.summary
          : '';

  const candidateArrays = [
    root?.branches,
    root?.tracks,
    root?.research_tracks,
    root?.researchTracks,
    root?.topics,
    root?.subtopics,
    root?.sections,
    root?.workstreams,
    Array.isArray(parsedObj?.plan) ? parsedObj.plan : undefined,
  ];
  const rawBranchArray = candidateArrays.find((arr) => Array.isArray(arr) && arr.length > 0) as
    | unknown[]
    | undefined;

  const normalizedBranches: ResearchPlanSchemaOutput['branches'] = [];
  if (Array.isArray(rawBranchArray)) {
    rawBranchArray.forEach((entry, idx) => {
      if (typeof entry === 'string' && entry.trim().length >= 3) {
        const topic = toTitleCaseClause(entry);
        normalizedBranches.push({
          slug: slugifyTrackTopic(topic, idx),
          topic,
          subtopics: [topic],
          researchQuestions: [
            `What verified 2025-2026 empirical evidence explains ${topic} in ${cleanTopic}?`,
            `What key trade-offs or constraints affect ${topic}?`,
          ],
          searchQueries: [`${cleanTopic} ${topic} 2026 data`, `${cleanTopic} ${topic} analysis`],
          academicQueries: [`${cleanTopic} ${topic}`],
        });
        return;
      }
      if (!entry || typeof entry !== 'object') return;
      const obj = entry as Record<string, unknown>;
      const rawTopic = String(obj.topic ?? obj.title ?? obj.name ?? obj.heading ?? '').trim();
      if (rawTopic.length < 3) return;
      const slug =
        typeof obj.slug === 'string' && obj.slug.trim()
          ? slugifyTrackTopic(obj.slug, idx)
          : slugifyTrackTopic(rawTopic, idx);
      const subtopics = toStringArray(obj.subtopics ?? obj.sub_topics ?? obj.focus_areas ?? obj.focusAreas);
      let researchQuestions = toStringArray(
        obj.researchQuestions ?? obj.research_questions ?? obj.questions,
      );
      if (researchQuestions.length === 0) {
        researchQuestions = [
          `What verified 2025-2026 data and benchmarks characterize ${rawTopic} in ${cleanTopic}?`,
          `What structural trade-offs, risks, or counter-evidence apply to ${rawTopic}?`,
        ];
      }
      let searchQueries = toStringArray(
        obj.searchQueries ?? obj.search_queries ?? obj.web_queries ?? obj.webQueries ?? obj.queries,
      );
      if (searchQueries.length === 0) {
        searchQueries = [
          `${cleanTopic} ${rawTopic} 2026 metrics report`,
          `${cleanTopic} ${rawTopic} analysis comparison`,
        ];
      }
      let academicQueries = toStringArray(
        obj.academicQueries ?? obj.academic_queries ?? obj.scholarly_queries ?? obj.scholarlyQueries,
      );
      if (academicQueries.length === 0) {
        academicQueries = [`${cleanTopic} ${rawTopic}`];
      }
      normalizedBranches.push({
        slug,
        topic: rawTopic,
        subtopics: subtopics.length > 0 ? subtopics : [rawTopic],
        researchQuestions,
        searchQueries,
        academicQueries,
        ...(typeof obj.providerHint === 'string' ? { providerHint: obj.providerHint } : {}),
      });
    });
  }

  const minAcceptedBranches = effectiveMaxTracks === 1 ? 1 : 2;
  const finalBranches =
    normalizedBranches.length >= minAcceptedBranches
      ? normalizedBranches.slice(0, effectiveMaxTracks)
      : buildDeterministicFallbackBranches(
          cleanPrompt,
          cleanTopic,
          effectiveMaxTracks,
          questionsPerTrack,
        );

  return {
    reportTitle: rawReportTitle.trim().length >= 4 ? rawReportTitle.trim() : cleanTopic,
    mainThesis:
      rawMainThesis.trim().length >= 12
        ? rawMainThesis.trim()
        : `Comprehensive evidence-backed analysis of ${cleanTopic}.`,
    thinkingSummary:
      rawThinkingSummary.trim().length >= 12
        ? rawThinkingSummary.trim()
        : `Decomposed "${cleanTopic}" into ${finalBranches.length} concrete research tracks (${finalBranches.map((b) => b.topic).join('; ')}).`,
    branches: finalBranches,
  };
}
