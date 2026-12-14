import type {
  EvidenceRecord,
  ResearchMode,
} from '../../src/council/types';
import {
  countMarkdownWords,
  deriveCleanTopicTitle,
} from '../../src/council/protocol';
import { stripModelDirectivesFromPrompt } from '../../src/council/intentRouter';
import {
  buildSubAgentRoster,
  parseSubAgentDirective,
  type AllocatableModel,
  type ParsedSubAgentDirective,
  type PlannedSubAgent,
  type SubAgentDirectiveInput,
} from './swarmAllocation';
import {
  executeBoundedWaves,
  type WaveCheckpoint,
} from './waveExecutor';
import { extractTopicClausesFromPrompt } from './researchPlan';
import { nowIso } from './engineUtils';

export type ResearchScopeTier = 'short' | 'standard' | 'long' | 'mega';

export interface MultiPartPlanPart {
  partNumber: number;
  id: string;
  title: string;
  topicScope: string;
  subtopics: string[];
  targetSectionOutline: string[];
  subAgents: PlannedSubAgent[];
  targetWordsMin: number;
  targetWordsMax: number;
}

export interface MultiPartResearchPlan {
  title: string;
  mainThesis: string;
  scopeTier: ResearchScopeTier;
  isMultiPart: boolean;
  targetedResearchMode: boolean;
  directive: ParsedSubAgentDirective;
  totalSubAgents: number;
  parts: MultiPartPlanPart[];
}

export interface BuildMultiPartPlanParams {
  prompt: string;
  availableModels: AllocatableModel[];
  explicitDirective?: SubAgentDirectiveInput;
  researchMode?: ResearchMode;
  explicitTopics?: string[];
  targetedResearchMode?: boolean;
  maxParts?: number;
}

export interface PartSubAgentEvidenceInput {
  localId?: string;
  title: string;
  url: string;
  snippet: string;
  provider?: EvidenceRecord['provider'];
  publishedDate?: string;
  doi?: string;
  authors?: string[];
  venue?: string;
  publicationYear?: number;
  citationCount?: number;
}

export interface PartSubAgentOutput {
  agentId: string;
  agentName: string;
  role: PlannedSubAgent['role'];
  modelUsed: string;
  topic: string;
  findings: string[];
  evidence: PartSubAgentEvidenceInput[];
  draftSnippet?: string;
}

export interface CompletedPartCheckpoint {
  partNumber: number;
  partId: string;
  title: string;
  topicScope: string;
  status: 'completed' | 'partial';
  completedAt: string;
  subAgentsTotal: number;
  subAgentsCompleted: number;
  subAgentsFailed: number;
  wavesExecuted: number;
  maxObservedConcurrency: number;
  evidenceIds: string[];
  evidenceSnapshot: EvidenceRecord[];
  draftedMarkdown: string;
  compactedSummary: string;
  durationMs: number;
}

export interface RollingContextEntry {
  partNumber: number;
  title: string;
  summary: string;
  citationIds: string[];
}

export interface ExecuteMultiPartResearchParams {
  plan: MultiPartResearchPlan;
  executeSubAgent: (ctx: {
    part: MultiPartPlanPart;
    agent: PlannedSubAgent;
    model: string;
    attempt: number;
    waveIndex: number;
    rollingContext: string;
    signal: AbortSignal;
  }) => Promise<PartSubAgentOutput>;
  synthesizePart?: (ctx: {
    part: MultiPartPlanPart;
    outputs: PartSubAgentOutput[];
    partEvidence: EvidenceRecord[];
    rollingContext: string;
    signal: AbortSignal;
  }) => Promise<string>;
  synthesizeExecutive?: (ctx: {
    plan: MultiPartResearchPlan;
    completedParts: CompletedPartCheckpoint[];
    allEvidence: EvidenceRecord[];
    signal: AbortSignal;
  }) => Promise<{ executiveMarkdown: string; closingMarkdown?: string }>;
  existingManuscript?: string;
  existingEvidence?: EvidenceRecord[];
  targetedResearchMode?: boolean;
  concurrency?: number;
  timeoutMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  rollingContextMaxChars?: number;
  signal?: AbortSignal;
  completedPartIds?: ReadonlySet<string>;
  previousCheckpoints?: ReadonlyMap<string, CompletedPartCheckpoint>;
  onPartStart?: (part: MultiPartPlanPart, totalParts: number) => void | Promise<void>;
  onWaveComplete?: (
    part: MultiPartPlanPart,
    checkpoint: WaveCheckpoint<PartSubAgentOutput>,
  ) => void | Promise<void>;
  onPartCheckpoint?: (
    checkpoint: CompletedPartCheckpoint,
    allCheckpoints: CompletedPartCheckpoint[],
  ) => void | Promise<void>;
}

export interface MultiPartExecutionResult {
  plan: MultiPartResearchPlan;
  completedParts: CompletedPartCheckpoint[];
  evidence: EvidenceRecord[];
  manuscript: string;
  wordCount: number;
  charCount: number;
  totalSubAgentsRun: number;
  totalSubAgentsCompleted: number;
  totalSubAgentsFailed: number;
  totalWavesExecuted: number;
  maxObservedConcurrency: number;
  rollingContextFinalChars: number;
  abortedEarly: boolean;
  targetedAppendApplied: boolean;
  durationMs: number;
}

export interface MergeTargetedResearchParams {
  existingManuscript: string;
  existingEvidence: EvidenceRecord[];
  newPartTitle: string;
  newPartMarkdown: string;
  newEvidence: EvidenceRecord[];
}

export interface MergeTargetedResearchResult {
  manuscript: string;
  evidence: EvidenceRecord[];
  appendedSectionHeading: string;
  addedEvidenceIds: string[];
}

const EXHAUSTIVE_PROMPT_PATTERN =
  /\b(exhaustive|comprehensive|monograph|multi-?part|deep[ -]?dive|book-?length|mega|very long|full[ -]?length|in-?depth|end-?to-?end|all aspects|thorough|complete guide|encyclopedic)\b/i;

function detectRequestedPartsFromPrompt(prompt: string): number | undefined {
  const match = prompt.match(/\b(\d{1,2})\s*(?:parts?|chapters?|modules?|volumes?|sections?)\b/i);
  if (!match) return undefined;
  const parsed = Number.parseInt(match[1], 10);
  if (!Number.isFinite(parsed) || parsed < 2) return undefined;
  return Math.min(20, parsed);
}

function classifyScopeTier(params: {
  prompt: string;
  topicCount: number;
  requestedSubAgents: number;
  researchMode: ResearchMode;
  targetedResearchMode: boolean;
}): ResearchScopeTier {
  if (params.targetedResearchMode) return 'short';
  const wordCount = params.prompt.trim().split(/\s+/).filter(Boolean).length;
  const isExhaustive = EXHAUSTIVE_PROMPT_PATTERN.test(params.prompt);
  if (
    params.topicCount >= 5 ||
    params.requestedSubAgents >= 25 ||
    (isExhaustive && params.topicCount >= 3) ||
    wordCount >= 120
  ) {
    return 'mega';
  }
  if (
    params.topicCount >= 3 ||
    params.requestedSubAgents >= 12 ||
    isExhaustive ||
    (params.researchMode === 'deep' && wordCount >= 45)
  ) {
    return 'long';
  }
  if (params.topicCount === 2 || params.researchMode === 'deep' || wordCount >= 18) {
    return 'standard';
  }
  return 'short';
}

function buildDefaultSubtopicsForTopic(topic: string): string[] {
  return [
    `${topic}: empirical benchmarks & quantitative baseline`,
    `${topic}: technical mechanisms & operational architecture`,
    `${topic}: structural risks, bottlenecks & counter-evidence`,
  ];
}

function buildTargetOutlineForPart(partNumber: number, topic: string, subtopics: string[]): string[] {
  const prefix = `Part ${partNumber}`;
  return [
    `## ${prefix}: ${topic}`,
    ...subtopics.slice(0, 4).map((st, idx) => `### ${partNumber}.${idx + 1} ${st}`),
    `### ${partNumber}.${Math.min(4, subtopics.length) + 1} Evidence Synthesis & Comparative Table`,
  ];
}

function distributeRosterAcrossParts(
  roster: PlannedSubAgent[],
  partCount: number,
  topics: string[],
): PlannedSubAgent[][] {
  const buckets: PlannedSubAgent[][] = Array.from({ length: partCount }, () => []);
  if (partCount <= 1) {
    buckets[0] = roster.map((agent) => ({
      ...agent,
      topic: agent.topic ?? topics[0],
      topicIndex: 0,
    }));
    return buckets;
  }

  const researchers = roster.filter((a) => a.role === 'researcher');
  const verifiers = roster.filter((a) => a.role === 'verifier');
  const monitors = roster.filter((a) => a.role === 'monitor');

  researchers.forEach((agent, idx) => {
    const partIdx = idx % partCount;
    buckets[partIdx].push({
      ...agent,
      topic: topics[partIdx] ?? agent.topic,
      topicIndex: partIdx,
    });
  });

  verifiers.forEach((agent, idx) => {
    const partIdx = idx % partCount;
    buckets[partIdx].push({
      ...agent,
      topic: topics[partIdx] ?? agent.topic,
      topicIndex: partIdx,
    });
  });

  monitors.forEach((agent, idx) => {
    const partIdx = idx % partCount;
    buckets[partIdx].push({
      ...agent,
      topic: topics[partIdx] ?? agent.topic,
      topicIndex: partIdx,
    });
  });

  for (let i = 0; i < partCount; i += 1) {
    if (buckets[i].length === 0 && roster.length > 0) {
      const template = roster[i % roster.length];
      buckets[i].push({
        ...template,
        id: `${template.id}-p${i + 1}`,
        topic: topics[i],
        topicIndex: i,
      });
    }
  }

  return buckets;
}

export function buildMultiPartResearchPlan(
  params: BuildMultiPartPlanParams,
): MultiPartResearchPlan {
  const cleanPrompt = stripModelDirectivesFromPrompt(params.prompt) || params.prompt.trim();
  const title = deriveCleanTopicTitle(cleanPrompt);
  const researchMode: ResearchMode = params.researchMode ?? 'deep';
  const targetedResearchMode = Boolean(params.targetedResearchMode);
  const maxParts = Math.max(1, Math.min(20, params.maxParts ?? 12));

  const directive = parseSubAgentDirective(params.prompt, params.explicitDirective);
  const extracted = extractTopicClausesFromPrompt(cleanPrompt);

  let rawTopics: string[] = [];
  if (Array.isArray(params.explicitTopics) && params.explicitTopics.length > 0) {
    rawTopics = params.explicitTopics.map((t) => t.trim()).filter(Boolean);
  } else if (extracted.clauses.length >= 2) {
    rawTopics = extracted.clauses;
  }

  const requestedPartsHint = detectRequestedPartsFromPrompt(cleanPrompt);
  const scopeTier = classifyScopeTier({
    prompt: cleanPrompt,
    topicCount: Math.max(1, rawTopics.length),
    requestedSubAgents: directive.requestedCount,
    researchMode,
    targetedResearchMode,
  });

  let partTopics: string[];
  if (targetedResearchMode) {
    partTopics = [rawTopics[0] || title];
  } else if (rawTopics.length >= 2) {
    partTopics = rawTopics.slice(0, maxParts);
  } else if (requestedPartsHint && requestedPartsHint >= 2) {
    const count = Math.min(maxParts, requestedPartsHint);
    const genericLenses = [
      'Empirical Baseline & Quantitative Landscape',
      'Core Technical Mechanisms & Architectures',
      'Economic, Industrial & Supply-Chain Dynamics',
      'Policy, Regulatory & Geopolitical Constraints',
      'Counter-Evidence, Failure Modes & Stress Scenarios',
      'Strategic Roadmap & 2026–2035 Outlook',
    ];
    partTopics = Array.from({ length: count }, (_, idx) =>
      `${title}: ${genericLenses[idx] ?? `Deep-Dive Dimension ${idx + 1}`}`,
    );
  } else if (scopeTier === 'mega' || (scopeTier === 'long' && EXHAUSTIVE_PROMPT_PATTERN.test(cleanPrompt))) {
    const count = scopeTier === 'mega' ? Math.min(maxParts, 4) : Math.min(maxParts, 3);
    const lenses = [
      'Quantitative Baseline & Empirical Evidence',
      'Technical Mechanisms, Models & Benchmarks',
      'Structural Risks, Counter-Evidence & Limits',
      'Strategic Outlook & Implementation Pathways',
    ];
    partTopics = lenses.slice(0, count).map((lens) => `${title} — ${lens}`);
  } else {
    partTopics = [title];
  }

  const roster = buildSubAgentRoster({
    directive,
    availableModels: params.availableModels,
    topics: partTopics,
  });

  const partBuckets = distributeRosterAcrossParts(roster, partTopics.length, partTopics);
  const wordsPerPartMin =
    scopeTier === 'mega' ? 1400 : scopeTier === 'long' ? 1100 : scopeTier === 'standard' ? 900 : 600;
  const wordsPerPartMax =
    scopeTier === 'mega' ? 2600 : scopeTier === 'long' ? 2000 : scopeTier === 'standard' ? 1600 : 1100;

  const parts: MultiPartPlanPart[] = partTopics.map((topic, idx) => {
    const partNumber = idx + 1;
    const subtopics = buildDefaultSubtopicsForTopic(topic);
    return {
      partNumber,
      id: `part-${partNumber}`,
      title: topic,
      topicScope: extracted.subjectPrefix
        ? `${extracted.subjectPrefix}: ${topic}`
        : topic,
      subtopics,
      targetSectionOutline: buildTargetOutlineForPart(partNumber, topic, subtopics),
      subAgents: partBuckets[idx],
      targetWordsMin: wordsPerPartMin,
      targetWordsMax: wordsPerPartMax,
    };
  });

  return {
    title,
    mainThesis: targetedResearchMode
      ? `Targeted evidence-backed expansion investigating ${partTopics[0]}.`
      : parts.length > 1
        ? `Multi-part evidence-backed synthesis of ${title} spanning ${parts.length} integrated analytical dimensions.`
        : `Evidence-backed analytical synthesis of ${title}.`,
    scopeTier,
    isMultiPart: parts.length > 1,
    targetedResearchMode,
    directive,
    totalSubAgents: roster.length,
    parts,
  };
}

export function compactRollingContext(
  entries: RollingContextEntry[],
  maxChars = 4_000,
): string {
  if (entries.length === 0) return '';
  const boundedMax = Math.max(400, maxChars);
  const perEntryBudget = Math.max(180, Math.floor((boundedMax - 120) / entries.length));
  const lines = entries.map((entry) => {
    const citePreview = entry.citationIds.slice(0, 8).map((id) => `[${id}]`).join(' ');
    const cleanSummary = entry.summary.replace(/\s+/g, ' ').trim();
    const header = `Part ${entry.partNumber} (${entry.title})${citePreview ? ` ${citePreview}` : ''}: `;
    const remaining = Math.max(60, perEntryBudget - header.length);
    const body =
      cleanSummary.length > remaining
        ? `${cleanSummary.slice(0, remaining - 1).trimEnd()}…`
        : cleanSummary;
    return `- ${header}${body}`;
  });
  const combined = `Prior Completed Parts Summary:\n${lines.join('\n')}`;
  return combined.length > boundedMax ? `${combined.slice(0, boundedMax - 1)}…` : combined;
}

function getMaxEvidenceNumber(evidence: EvidenceRecord[], markdown?: string): number {
  let maxNum = 0;
  for (const ev of evidence) {
    const match = ev.id.match(/^ev-(\d+)$/);
    if (match) {
      const n = Number.parseInt(match[1], 10);
      if (n > maxNum) maxNum = n;
    }
  }
  if (markdown) {
    const matches = markdown.matchAll(/\[ev-(\d+)\]/g);
    for (const m of matches) {
      const n = Number.parseInt(m[1], 10);
      if (n > maxNum) maxNum = n;
    }
  }
  return maxNum;
}

function remapLocalCitations(text: string, localToGlobal: Map<string, string>): string {
  if (!text || localToGlobal.size === 0) return text;
  return text.replace(/\[([a-zA-Z0-9_-]+)\]/g, (full, key: string) => {
    const mapped = localToGlobal.get(key);
    return mapped ? `[${mapped}]` : full;
  });
}

function formatReferenceLedgerLines(evidence: EvidenceRecord[]): string {
  return evidence
    .map((ev) => {
      const authors = ev.authors?.length ? `${ev.authors.slice(0, 3).join(', ')}` : '';
      const year = ev.publicationYear
        ? ` (${ev.publicationYear})`
        : ev.publishedDate
          ? ` (${ev.publishedDate})`
          : '';
      const doiStr = ev.doi ? ` · DOI: https://doi.org/${ev.doi}` : '';
      const venueStr = ev.venue ? ` · *${ev.venue}*` : '';
      return `- [${ev.id}] ${authors ? `${authors}${year} — ` : ''}"${ev.title}"${venueStr}${doiStr} — ${ev.url}`;
    })
    .join('\n');
}

function buildDefaultPartMarkdown(
  part: MultiPartPlanPart,
  outputs: PartSubAgentOutput[],
  partEvidence: EvidenceRecord[],
  localToGlobal: Map<string, string>,
): string {
  const citeTags = partEvidence.slice(0, 10).map((e) => `[${e.id}]`).join(' ');
  const findingsList = outputs
    .flatMap((o) => o.findings)
    .map((f) => remapLocalCitations(f.trim(), localToGlobal))
    .filter(Boolean);
  const draftSnippets = outputs
    .map((o) => (o.draftSnippet ? remapLocalCitations(o.draftSnippet.trim(), localToGlobal) : ''))
    .filter(Boolean);

  const tableRows = partEvidence.slice(0, 6).map((ev, idx) => {
    const cleanTitle = ev.title.replace(/\|/g, '/').slice(0, 72);
    const cleanSnippet = ev.rawSnippet.replace(/\|/g, '/').replace(/\s+/g, ' ').slice(0, 140);
    return `| ${idx + 1} | ${cleanTitle} | ${ev.provider} | ${cleanSnippet} [${ev.id}] |`;
  });

  const sections: string[] = [
    `## Part ${part.partNumber}: ${part.title}`,
    '',
    `Scope: ${part.topicScope}. Synthesized from ${outputs.length} sub-agent contribution(s) and ${partEvidence.length} grounded source(s) ${citeTags}.`,
    '',
  ];

  if (draftSnippets.length > 0) {
    sections.push(draftSnippets.join('\n\n'), '');
  }

  if (findingsList.length > 0) {
    sections.push(`### ${part.partNumber}.1 Key Verified Findings`, '');
    sections.push(findingsList.slice(0, 24).map((f) => `- ${f}`).join('\n'), '');
  }

  if (tableRows.length > 0) {
    sections.push(
      `### ${part.partNumber}.2 Empirical Evidence Matrix`,
      '',
      '| # | Source | Provider | Key Evidence |',
      '| --- | --- | --- | --- |',
      ...tableRows,
      '',
    );
  }

  return sections.join('\n').trim();
}

export function mergeTargetedResearchIntoManuscript(
  params: MergeTargetedResearchParams,
): MergeTargetedResearchResult {
  const existingMd = params.existingManuscript.trim();
  const baseEvidence = [...params.existingEvidence];
  const existingByUrl = new Map<string, EvidenceRecord>();
  for (const ev of baseEvidence) {
    if (ev.url) existingByUrl.set(ev.url.trim().toLowerCase(), ev);
  }

  let nextEvNum = getMaxEvidenceNumber(baseEvidence, existingMd) + 1;
  const localToGlobal = new Map<string, string>();
  const addedEvidence: EvidenceRecord[] = [];
  const addedEvidenceIds: string[] = [];

  for (const incoming of params.newEvidence) {
    const normUrl = incoming.url.trim().toLowerCase();
    const existing = normUrl ? existingByUrl.get(normUrl) : undefined;
    if (existing) {
      localToGlobal.set(incoming.id, existing.id);
      continue;
    }
    const newId = `ev-${nextEvNum}`;
    nextEvNum += 1;
    const assigned: EvidenceRecord = { ...incoming, id: newId };
    localToGlobal.set(incoming.id, newId);
    if (normUrl) existingByUrl.set(normUrl, assigned);
    baseEvidence.push(assigned);
    addedEvidence.push(assigned);
    addedEvidenceIds.push(newId);
  }

  const remappedSectionBody = remapLocalCitations(params.newPartMarkdown.trim(), localToGlobal);
  const headingMatch = remappedSectionBody.match(/^##\s+.+$/m);
  const appendedSectionHeading = headingMatch
    ? headingMatch[0].trim()
    : `## ${params.newPartTitle}`;
  const formattedNewSection = headingMatch
    ? remappedSectionBody
    : `${appendedSectionHeading}\n\n${remappedSectionBody}`;

  if (!existingMd) {
    const ledger = formatReferenceLedgerLines(baseEvidence);
    const full = ledger
      ? `# ${params.newPartTitle}\n\n${formattedNewSection}\n\n## Grounded Reference Ledger\n\n${ledger}`
      : `# ${params.newPartTitle}\n\n${formattedNewSection}`;
    return {
      manuscript: full.trim(),
      evidence: baseEvidence,
      appendedSectionHeading,
      addedEvidenceIds,
    };
  }

  const ledgerRegex = /^##\s+(?:Grounded\s+)?Reference(?:s|\s+Ledger)\b.*$/im;
  const ledgerMatch = ledgerRegex.exec(existingMd);
  const addedLedgerLines = formatReferenceLedgerLines(addedEvidence);

  let mergedManuscript: string;
  if (ledgerMatch && typeof ledgerMatch.index === 'number') {
    const beforeLedger = existingMd.slice(0, ledgerMatch.index).trimEnd();
    const ledgerSection = existingMd.slice(ledgerMatch.index).trimEnd();
    mergedManuscript = [
      beforeLedger,
      '',
      formattedNewSection,
      '',
      addedLedgerLines ? `${ledgerSection}\n${addedLedgerLines}` : ledgerSection,
    ].join('\n');
  } else {
    const parts = [existingMd, '', formattedNewSection];
    if (addedLedgerLines) {
      parts.push('', '## Grounded Reference Ledger', '', addedLedgerLines);
    }
    mergedManuscript = parts.join('\n');
  }

  return {
    manuscript: mergedManuscript.trim(),
    evidence: baseEvidence,
    appendedSectionHeading,
    addedEvidenceIds,
  };
}

export async function executeMultiPartResearch(
  params: ExecuteMultiPartResearchParams,
): Promise<MultiPartExecutionResult> {
  const startedAt = Date.now();
  const { plan, signal } = params;
  const targetedMode = Boolean(params.targetedResearchMode ?? plan.targetedResearchMode);
  const rollingContextMaxChars = Math.max(400, params.rollingContextMaxChars ?? 4_000);

  const allEvidence: EvidenceRecord[] = [...(params.existingEvidence ?? [])];
  const evidenceByUrl = new Map<string, EvidenceRecord>();
  for (const ev of allEvidence) {
    if (ev.url) evidenceByUrl.set(ev.url.trim().toLowerCase(), ev);
  }
  let nextEvidenceNumber = getMaxEvidenceNumber(allEvidence, params.existingManuscript) + 1;

  const completedParts: CompletedPartCheckpoint[] = [];
  const rollingEntries: RollingContextEntry[] = [];

  let totalSubAgentsRun = 0;
  let totalSubAgentsCompleted = 0;
  let totalSubAgentsFailed = 0;
  let totalWavesExecuted = 0;
  let maxObservedConcurrency = 0;
  let abortedEarly = false;

  for (const part of plan.parts) {
    if (signal?.aborted) {
      abortedEarly = true;
      break;
    }

    if (params.completedPartIds?.has(part.id) && params.previousCheckpoints?.has(part.id)) {
      const prior = params.previousCheckpoints.get(part.id)!;
      completedParts.push(prior);
      for (const ev of prior.evidenceSnapshot) {
        const key = ev.url.trim().toLowerCase();
        if (key && !evidenceByUrl.has(key)) {
          evidenceByUrl.set(key, ev);
          allEvidence.push(ev);
        }
      }
      nextEvidenceNumber = Math.max(
        nextEvidenceNumber,
        getMaxEvidenceNumber(allEvidence, params.existingManuscript) + 1,
      );
      rollingEntries.push({
        partNumber: prior.partNumber,
        title: prior.title,
        summary: prior.compactedSummary,
        citationIds: prior.evidenceIds,
      });
      continue;
    }

    await params.onPartStart?.(part, plan.parts.length);
    const partStartedAt = Date.now();
    const rollingContext = compactRollingContext(rollingEntries, rollingContextMaxChars);

    const waveSummary = await executeBoundedWaves<PlannedSubAgent, PartSubAgentOutput>({
      items: part.subAgents,
      getItemId: (agent) => `${part.id}:${agent.id}`,
      getInitialModel: (agent) => agent.model,
      getFallbackModels: (agent) => agent.fallbackModels,
      concurrency: params.concurrency ?? 6,
      timeoutMs: params.timeoutMs ?? 45_000,
      maxRetries: params.maxRetries ?? 2,
      baseBackoffMs: params.baseBackoffMs ?? 200,
      maxBackoffMs: params.maxBackoffMs ?? 4_000,
      signal,
      execute: (waveCtx) =>
        params.executeSubAgent({
          part,
          agent: waveCtx.item,
          model: waveCtx.model,
          attempt: waveCtx.attempt,
          waveIndex: waveCtx.waveIndex,
          rollingContext,
          signal: waveCtx.signal,
        }),
      onWaveComplete: async (waveCp) => {
        await params.onWaveComplete?.(part, waveCp);
      },
    });

    totalSubAgentsRun += waveSummary.totalItems;
    totalSubAgentsCompleted += waveSummary.completed.length;
    totalSubAgentsFailed += waveSummary.failed.length;
    totalWavesExecuted += waveSummary.totalWaves;
    if (waveSummary.maxObservedConcurrency > maxObservedConcurrency) {
      maxObservedConcurrency = waveSummary.maxObservedConcurrency;
    }
    if (waveSummary.abortedEarly) {
      abortedEarly = true;
    }

    const partOutputs = waveSummary.completed
      .map((o) => o.value)
      .filter((v): v is PartSubAgentOutput => Boolean(v));

    const partEvidence: EvidenceRecord[] = [];
    const partEvidenceIds: string[] = [];
    const localToGlobal = new Map<string, string>();

    for (const out of partOutputs) {
      for (const item of out.evidence) {
        const normUrl = item.url.trim().toLowerCase();
        const existing = normUrl ? evidenceByUrl.get(normUrl) : undefined;
        let assigned: EvidenceRecord;
        if (existing) {
          assigned = existing;
        } else {
          const evId = `ev-${nextEvidenceNumber}`;
          nextEvidenceNumber += 1;
          assigned = {
            id: evId,
            provider: item.provider ?? 'google_search',
            query: out.topic || part.title,
            url: item.url,
            title: item.title,
            rawSnippet: item.snippet,
            extractedFacts: out.findings.slice(0, 3),
            retrievedBy: out.agentName,
            retrievedAt: nowIso(),
            publishedDate: item.publishedDate,
            doi: item.doi,
            authors: item.authors,
            venue: item.venue,
            publicationYear: item.publicationYear,
            citationCount: item.citationCount,
          };
          if (normUrl) evidenceByUrl.set(normUrl, assigned);
          allEvidence.push(assigned);
        }
        if (item.localId) {
          localToGlobal.set(item.localId, assigned.id);
        }
        if (!partEvidenceIds.includes(assigned.id)) {
          partEvidenceIds.push(assigned.id);
          partEvidence.push(assigned);
        }
      }
    }

    let draftedMarkdown: string;
    if (params.synthesizePart && !signal?.aborted) {
      try {
        const customDraft = await params.synthesizePart({
          part,
          outputs: partOutputs,
          partEvidence,
          rollingContext,
          signal: signal ?? new AbortController().signal,
        });
        draftedMarkdown = customDraft.trim()
          ? remapLocalCitations(customDraft.trim(), localToGlobal)
          : buildDefaultPartMarkdown(part, partOutputs, partEvidence, localToGlobal);
      } catch {
        draftedMarkdown = buildDefaultPartMarkdown(part, partOutputs, partEvidence, localToGlobal);
      }
    } else {
      draftedMarkdown = buildDefaultPartMarkdown(part, partOutputs, partEvidence, localToGlobal);
    }

    const summaryBullets = partOutputs
      .flatMap((o) => o.findings)
      .slice(0, 4)
      .map((f) => remapLocalCitations(f, localToGlobal));
    const compactedSummary =
      summaryBullets.length > 0
        ? summaryBullets.join(' | ').slice(0, 600)
        : draftedMarkdown.replace(/\s+/g, ' ').slice(0, 500);

    const checkpoint: CompletedPartCheckpoint = {
      partNumber: part.partNumber,
      partId: part.id,
      title: part.title,
      topicScope: part.topicScope,
      status: waveSummary.failed.length === 0 ? 'completed' : 'partial',
      completedAt: nowIso(),
      subAgentsTotal: part.subAgents.length,
      subAgentsCompleted: waveSummary.completed.length,
      subAgentsFailed: waveSummary.failed.length,
      wavesExecuted: waveSummary.totalWaves,
      maxObservedConcurrency: waveSummary.maxObservedConcurrency,
      evidenceIds: partEvidenceIds,
      evidenceSnapshot: partEvidence,
      draftedMarkdown,
      compactedSummary,
      durationMs: Date.now() - partStartedAt,
    };

    completedParts.push(checkpoint);
    rollingEntries.push({
      partNumber: checkpoint.partNumber,
      title: checkpoint.title,
      summary: checkpoint.compactedSummary,
      citationIds: checkpoint.evidenceIds,
    });

    await params.onPartCheckpoint?.(checkpoint, [...completedParts]);

    if (abortedEarly) break;
  }

  let manuscript: string;
  let targetedAppendApplied = false;

  if (targetedMode && params.existingManuscript && params.existingManuscript.trim().length > 0) {
    const combinedNewMarkdown = completedParts.map((p) => p.draftedMarkdown).join('\n\n');
    const newEv = completedParts.flatMap((p) => p.evidenceSnapshot);
    const merged = mergeTargetedResearchIntoManuscript({
      existingManuscript: params.existingManuscript,
      existingEvidence: params.existingEvidence ?? [],
      newPartTitle: completedParts[0]?.title ?? plan.title,
      newPartMarkdown: combinedNewMarkdown,
      newEvidence: newEv,
    });
    manuscript = merged.manuscript;
    allEvidence.length = 0;
    allEvidence.push(...merged.evidence);
    targetedAppendApplied = true;
  } else {
    let executiveMarkdown = '';
    let closingMarkdown = '';

    if (params.synthesizeExecutive && completedParts.length > 0 && !signal?.aborted) {
      try {
        const execRes = await params.synthesizeExecutive({
          plan,
          completedParts,
          allEvidence,
          signal: signal ?? new AbortController().signal,
        });
        executiveMarkdown = execRes.executiveMarkdown.trim();
        closingMarkdown = execRes.closingMarkdown?.trim() ?? '';
      } catch {}
    }

    if (!executiveMarkdown) {
      const overviewRows = completedParts
        .map(
          (p) =>
            `| Part ${p.partNumber} | ${p.title.replace(/\|/g, '/')} | ${p.evidenceIds.length} | ${p.subAgentsCompleted}/${p.subAgentsTotal} | ${p.evidenceIds.slice(0, 4).map((id) => `[${id}]`).join(' ')} |`,
        )
        .join('\n');
      executiveMarkdown = [
        `# ${plan.title}`,
        '',
        `> [!IMPORTANT]`,
        `> **Central Thesis:** ${plan.mainThesis} Synthesized across **${completedParts.length} part(s)**, **${totalSubAgentsCompleted} completed sub-agent(s)**, and **${allEvidence.length} verified source(s)**.`,
        '',
        '## Executive Synthesis Matrix',
        '',
        '| Part | Research Scope | Sources | Sub-Agents | Key Citations |',
        '| --- | --- | --- | --- | --- |',
        overviewRows,
      ].join('\n');
    }

    const stitchedParts = completedParts.map((p) => p.draftedMarkdown).join('\n\n---\n\n');
    const ledgerLines = formatReferenceLedgerLines(allEvidence);
    const segments = [executiveMarkdown, stitchedParts];
    if (closingMarkdown) segments.push(closingMarkdown);
    if (ledgerLines && !/##\s+Grounded Reference Ledger/i.test(closingMarkdown)) {
      segments.push(`## Grounded Reference Ledger\n\n${ledgerLines}`);
    }
    manuscript = segments.filter(Boolean).join('\n\n').trim();
  }

  const finalRollingContext = compactRollingContext(rollingEntries, rollingContextMaxChars);

  return {
    plan,
    completedParts,
    evidence: allEvidence,
    manuscript,
    wordCount: countMarkdownWords(manuscript),
    charCount: manuscript.length,
    totalSubAgentsRun,
    totalSubAgentsCompleted,
    totalSubAgentsFailed,
    totalWavesExecuted,
    maxObservedConcurrency,
    rollingContextFinalChars: finalRollingContext.length,
    abortedEarly,
    targetedAppendApplied,
    durationMs: Date.now() - startedAt,
  };
}
